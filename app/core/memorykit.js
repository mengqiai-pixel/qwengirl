'use strict';
/* 长期记忆库：原文分段 → 关键事实 → 骨架总述 → 遗忘
 *
 * 目录结构（每个角色一份，放在 data/characters/<id>/mem/）：
 *   canon.jsonl      原始对话轮次（只追加，用于审计与回扫）
 *   chunks.jsonl     检索用片段（一轮一个 chunk，可被归档但保留）
 *   facts.json       结构化事实（含 importance / age / lastSeenTurn）
 *   skeleton.txt     骨架总述：[关系] / [过往总述] / [处境]
 *   遗忘纪录.log      老化降级的审计流水
 *   meta.json        轮次与各任务的上次执行位置
 *   vectors.f32 + vectors.idx.json  语义向量（可选，没配 embedding 就只有 BM25）
 *
 * 设计原则与「不问凡尘」一致：只注入最相关的几块，不是每轮全塞；
 * 久远的琐事会降级、最终遗忘，关系里程碑（importance>=4）永不删。
 */

const fs = require('fs');
const path = require('path');
const { BM25 } = require('./bm25');
const { cosine } = require('./embed');

const EXTRACT_SYSTEM = `你是长期记忆抽取员。下面是一段「用户」和「角色」的对话原文。
请抽出值得跨越很多轮还记得的事实。只输出严格 JSON 数组，不要解释、不要代码块、不要多余文字。
每条格式：{"category":"分类","text":"角色第一人称的一句完整短句","span":"最能支撑这条的原话片段","importance":1到5的整数}

category 只能取这六种：
- Profile：对方的身份/称呼/所在地/职业/生日/家庭
- Preference：喜好、厌恶、习惯、口头禅
- Promise：约定、承诺、要办的事
- RelationMilestone：关系里程碑（表白、在一起、见家长、重大冲突、和解）
- ImportantEvent：有意义的事、情节推进、关键转折
- Other：其余值得记的

要求：
- text 用角色第一人称，写成一句能独立看懂的话，不要出现「用户」两个字，用「他」或对方的名字。
- span 抄一句原话，不超过 30 字。
- importance：1 琐事（一次寒暄、一个普通动作）；2 日常偏好、普通见闻；3 有意义的事、情节推进、关系小进展；
  只有这四种才给 4：影响关系走向的重大承诺、关键剧情转折、付出重大代价、明确的关系升级；
  5 只给刻骨铭心的事（正式在一起、名分、生死相托）。
- 日常小约定（几点来、带什么、吃什么）最多给 3，绝不给 4。
- 没有值得记的就输出 []。最多 6 条。`;

const SUMMARY_SYSTEM = `你是记忆摘要员。下面是一段较早的对话原文。
请把它压缩成若干条摘要句，只输出正文：一行一条，不要编号、不要标题、不要解释、不要空行。
要求：每条不超过 40 字，用角色第一人称，保留人物、地点、关键动作和结果，不写心理分析，不编造原文没有的事。
输出 3 到 6 条。`;

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }
function readJSON(file, fb) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return typeof fb === 'function' ? fb() : fb; }
}
function writeJSON(file, v) { ensureDir(path.dirname(file)); fs.writeFileSync(file, JSON.stringify(v, null, 2), 'utf8'); }
function appendLine(file, line) { ensureDir(path.dirname(file)); fs.appendFileSync(file, line + '\n', 'utf8'); }
function stamp() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function pickJSON(text, kind) {
  const s = String(text || '').replace(/```(?:json)?/gi, '');
  const re = kind === 'array' ? /\[[\s\S]*\]/ : /\{[\s\S]*\}/;
  const m = s.match(re);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
function short(s, n) { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; }

const CATS = new Set(['Profile', 'Preference', 'Promise', 'RelationMilestone', 'ImportantEvent', 'Other']);

class MemoryStore {
  constructor(charDir, opts = {}) {
    this.charDir = charDir;
    this.dir = path.join(charDir, 'mem');
    this.llm = opts.llm || null;               // (messages, model) => Promise<string>
    this.embedder = opts.embedder || null;     // { embed(texts), model }
    this.cfg = Object.assign(
      {
        bm25Weight: 0.55, vecWeight: 0.45, k: 8, budgetChars: 1200,
        extractEvery: 12, archiveKeepTurns: 40, archiveBatch: 10,
        decayEvery: 20, maxFacts: 400, maxChunks: 3000, smallModel: '',
      },
      opts.cfg || {}
    );
    this.turn = 0;
    this.chunks = [];
    this.facts = [];
    this.skeleton = { relation: '', story: [], situation: '' };
    this.meta = { schemaVersion: 1, turn: 0, lastExtractTurn: 0, lastArchiveTurn: 0, lastDecayTurn: 0 };
    this.vectors = new Map();
    this.vecMeta = { model: '', dim: 0 };
    this.docs = new Map();
    this.bm25 = new BM25();
    this.files = {
      canon: path.join(this.dir, 'canon.jsonl'),
      chunks: path.join(this.dir, 'chunks.jsonl'),
      facts: path.join(this.dir, 'facts.json'),
      skeleton: path.join(this.dir, 'skeleton.txt'),
      forget: path.join(this.dir, '遗忘纪录.log'),
      meta: path.join(this.dir, 'meta.json'),
      vecBin: path.join(this.dir, 'vectors.f32'),
      vecIdx: path.join(this.dir, 'vectors.idx.json'),
    };
    ensureDir(this.dir);
    this.load();
  }

  /* ---------------- 读写 ---------------- */
  load() {
    this.meta = Object.assign(this.meta, readJSON(this.files.meta, {}));
    this.turn = this.meta.turn || 0;

    this.chunks = [];
    try {
      for (const line of fs.readFileSync(this.files.chunks, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try { this.chunks.push(JSON.parse(line)); } catch {}
      }
    } catch {}
    this.facts = readJSON(this.files.facts, []);
    if (!Array.isArray(this.facts)) this.facts = [];
    let sk = '';
    try { sk = fs.readFileSync(this.files.skeleton, 'utf8'); } catch {}
    this.skeleton = this._parseSkeleton(sk);
    this._loadVectors();
    this._reindex();
  }

  _parseSkeleton(text) {
    const out = { relation: '', story: [], situation: '' };
    let sec = '';
    for (const raw of String(text || '').split(/\r?\n/)) {
      const t = raw.trim();
      if (!t) continue;
      const m = t.match(/^\[(.+?)\]$/);
      if (m) { sec = m[1]; continue; }
      if (sec === '关系') out.relation = out.relation ? out.relation + '；' + t : t;
      else if (sec === '过往总述') {
        const mm = t.match(/^\|(\d+)\|(.*)$/);
        out.story.push(mm ? { turn: parseInt(mm[1], 10) || 0, text: mm[2] } : { turn: 0, text: t });
      } else if (sec === '处境') out.situation = out.situation ? out.situation + '；' + t : t;
    }
    return out;
  }

  _writeSkeleton() {
    const sk = this.skeleton;
    const lines = [];
    if (sk.relation) lines.push('[关系]', sk.relation, '');
    if (sk.story.length) {
      lines.push('[过往总述]');
      for (const s of sk.story) lines.push('|' + (s.turn || 0) + '|' + s.text);
      lines.push('');
    }
    if (sk.situation) lines.push('[处境]', sk.situation, '');
    fs.writeFileSync(this.files.skeleton, lines.join('\n'), 'utf8');
  }

  _logForget(what, text) { appendLine(this.files.forget, `${stamp()}  ${what}  「${short(text, 80)}」`); }

  _saveMeta() { this.meta.turn = this.turn; writeJSON(this.files.meta, this.meta); }
  _saveFacts() { writeJSON(this.files.facts, this.facts); }
  _saveChunks() {
    ensureDir(this.dir);
    fs.writeFileSync(this.files.chunks, this.chunks.map(c => JSON.stringify(c)).join('\n') + '\n', 'utf8');
  }

  /* ---------------- 向量 ---------------- */
  _loadVectors() {
    const idx = readJSON(this.files.vecIdx, null);
    if (!idx || !Array.isArray(idx.ids) || !idx.dim) return;
    try {
      const buf = fs.readFileSync(this.files.vecBin);
      const dim = idx.dim | 0;
      const n = Math.min(idx.ids.length, Math.floor(buf.length / (4 * dim)));
      for (let i = 0; i < n; i++) {
        const off = i * dim * 4;
        const v = new Float32Array(dim);
        for (let j = 0; j < dim; j++) v[j] = buf.readFloatLE(off + j * 4);
        this.vectors.set(idx.ids[i], v);
      }
      this.vecMeta = { model: idx.model || '', dim };
    } catch {}
  }

  _saveVectors() {
    const ids = [...this.vectors.keys()];
    const dim = this.vecMeta.dim || (ids.length ? this.vectors.get(ids[0]).length : 0);
    if (!dim) return;
    const buf = Buffer.alloc(ids.length * dim * 4);
    ids.forEach((id, i) => {
      const v = this.vectors.get(id) || [];
      for (let j = 0; j < dim; j++) buf.writeFloatLE(v[j] || 0, (i * dim + j) * 4);
    });
    ensureDir(this.dir);
    fs.writeFileSync(this.files.vecBin, buf);
    writeJSON(this.files.vecIdx, { model: this.vecMeta.model, dim, ids });
  }

  /* ---------------- 索引 ---------------- */
  _docOfFact(f) {
    return { kind: 'fact', text: f.text, span: f.span || '', category: f.category || 'Other', importance: f.importance || 3, turn: f.createdTurn || 0 };
  }

  _reindex() {
    this.docs.clear();
    this.bm25 = new BM25();
    for (const f of this.facts) {
      const id = 'f:' + f.id;
      const d = this._docOfFact(f);
      this.docs.set(id, d);
      this.bm25.add(id, [f.text, f.span, f.category, (f.tags || []).join(' ')].filter(Boolean).join(' '));
    }
    for (const c of this.chunks) {
      const id = 'c:' + c.id;
      this.docs.set(id, { kind: 'chunk', text: c.text, turn: c.turn || 0, archived: !!c.archived });
      this.bm25.add(id, c.text);
    }
  }

  /* ---------------- 写入 ---------------- */
  addChunk(text, turn) {
    const t = String(text || '').trim();
    if (!t) return null;
    const id = String(turn || this.turn || this.chunks.length + 1);
    const chunk = { id, turn: turn || this.turn, ts: Date.now(), text: short(t, 600), archived: false };
    const i = this.chunks.findIndex(c => c.id === id);
    if (i >= 0) this.chunks[i] = chunk; else this.chunks.push(chunk);
    if (this.chunks.length > this.cfg.maxChunks) this.chunks = this.chunks.slice(-this.cfg.maxChunks);
    appendLine(this.files.canon, JSON.stringify({ turn: chunk.turn, ts: chunk.ts, text: chunk.text }));
    this._saveChunks();
    this.docs.set('c:' + id, { kind: 'chunk', text: chunk.text, turn: chunk.turn, archived: false });
    this.bm25.add('c:' + id, chunk.text);
    this._embedLater(['c:' + id]);
    return chunk;
  }

  addFacts(items, turn) {
    const addedFacts = [];
    for (const it of items || []) {
      const text = String(it.text || '').trim();
      if (text.length < 4) continue;
      const norm = text.replace(/[\s，。、！？：；,.!?:;]/g, '');
      const dup = this.facts.some(f => f.text.replace(/[\s，。、！？：；,.!?:;]/g, '') === norm);
      if (dup) continue;
      const cat = CATS.has(it.category) ? it.category : 'Other';
      const f = {
        id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        category: cat,
        text,
        span: short(it.span || '', 60),
        importance: Math.max(1, Math.min(5, parseInt(it.importance, 10) || 3)),
        age: 0,
        createdTurn: turn || this.turn,
        lastSeenTurn: turn || this.turn,
        source: it.source || 'api',
      };
      this.facts.push(f);
      addedFacts.push(f);
    }
    if (addedFacts.length) {
      if (this.facts.length > this.cfg.maxFacts) {
        this.facts.sort((a, b) => (b.importance - a.importance) || (b.lastSeenTurn - a.lastSeenTurn));
        this.facts = this.facts.slice(0, this.cfg.maxFacts);
      }
      this._saveFacts();
      this._reindex();
      this._embedLater(addedFacts.map(f => 'f:' + f.id));
    }
    return addedFacts;
  }

  /* 兼容旧版 chat.json：首次接管时把历史对话灌进 canon + chunks */
  importChat(chat) {
    if (!Array.isArray(chat) || !chat.length) return 0;
    if (this.chunks.length) return 0;
    let turn = 0;
    let pendingUser = '';
    const rows = [];
    for (const m of chat) {
      if (!m || !m.text) continue;
      if (m.role === 'user') { pendingUser = m.text; continue; }
      if (m.role !== 'assistant') continue;
      turn++;
      rows.push({ turn, text: '用户：' + short(pendingUser, 300) + '\n角色：' + short(m.text, 400) });
      pendingUser = '';
    }
    for (const r of rows) {
      this.chunks.push({ id: String(r.turn), turn: r.turn, ts: Date.now(), text: r.text, archived: false });
      appendLine(this.files.canon, JSON.stringify({ turn: r.turn, ts: Date.now(), text: r.text }));
    }
    this.turn = Math.max(this.turn, turn);
    this.meta.lastExtractTurn = Math.max(this.meta.lastExtractTurn || 0, 0);
    this._saveChunks();
    this._saveMeta();
    this._reindex();
    if (rows.length) this._embedLater(this.chunks.map(c => 'c:' + c.id));
    return rows.length;
  }

  /* ---------------- 语义向量（尽力而为，失败不影响主流程） ---------------- */
  async _embedLater(ids) {
    if (!this.embedder) return;
    const todo = ids.filter(id => !this.vectors.has(id) && this.docs.has(id)).slice(0, 200);
    if (!todo.length) return;
    const texts = todo.map(id => this.docs.get(id).text);
    const arr = await this.embedder.embed(texts);
    if (!arr.length) return;
    todo.forEach((id, i) => { if (arr[i]) this.vectors.set(id, Float32Array.from(arr[i])); });
    this.vecMeta = { model: this.embedder.model, dim: arr[0].length };
    this._saveVectors();
  }

  async ensureVectors(limit = 300) {
    if (!this.embedder) return 0;
    const ids = [...this.docs.keys()].filter(id => !this.vectors.has(id)).slice(0, limit);
    await this._embedLater(ids);
    return ids.length;
  }

  /* ---------------- 检索 ---------------- */
  async search(query, opts = {}) {
    const k = opts.k || this.cfg.k || 8;
    const q = String(query || '').trim();
    if (!q || !this.docs.size) return [];
    const base = this.bm25.search(q, Math.max(24, k * 3));
    const bmMax = base.length ? base[0].score : 1;

    let qv = null;
    if (this.embedder && this.vectors.size) {
      const arr = await this.embedder.embed([q]);
      if (arr && arr[0]) qv = arr[0];
    }

    const scored = new Map();
    for (const hit of base) {
      const doc = this.docs.get(hit.id);
      if (!doc) continue;
      let s = (hit.score / bmMax) * (this.cfg.bm25Weight || 0.55);
      const v = this.vectors.get(hit.id);
      if (qv && v) s += Math.max(0, cosine(qv, v)) * (this.cfg.vecWeight || 0.45);
      scored.set(hit.id, { id: hit.id, score: s, ...doc });
    }
    // 向量单独召回（关键词没命中但语义接近）
    if (qv && this.vectors.size) {
      for (const [id, v] of this.vectors) {
        if (scored.has(id)) continue;
        const doc = this.docs.get(id);
        if (!doc) continue;
        const c = cosine(qv, v);
        if (c > 0.42) scored.set(id, { id, score: c * (this.cfg.vecWeight || 0.45), ...doc });
      }
    }
    const out = [...scored.values()];
    for (const it of out) {
      if (it.kind === 'fact') it.score += 0.05 + 0.10 * ((it.importance || 3) / 5);
      if (it.turn) it.score += 0.03 * Math.exp(-(this.turn - it.turn) / 200);
    }
    out.sort((a, b) => b.score - a.score);
    // 噪声地板：跟头名差一个数量级的，基本都是撞了常用字，不往提示词里塞
    const top = out.length ? out[0].score : 0;
    return out.filter(h => h.score >= top * 0.18).slice(0, k);
  }

  /* ---------------- 组装注入块 ---------------- */
  async injectBlock(query, opts = {}) {
    const budget = opts.budget || this.cfg.budgetChars || 1200;
    const hits = await this.search(query, { k: opts.k || this.cfg.k || 8 });
    const lines = [];
    const sk = this.skeleton;

    if (sk.relation) lines.push('【关系】' + sk.relation);
    if (sk.situation) lines.push('【眼下的处境】' + sk.situation);
    const story = sk.story.slice(-3);
    if (story.length) lines.push('【过往总述】\n' + story.map(s => '· ' + s.text).join('\n'));

    // 里程碑必进（不受检索影响）
    const milestones = this.facts
      .filter(f => (f.importance || 3) >= 4)
      .sort((a, b) => (b.importance - a.importance) || (b.createdTurn - a.createdTurn))
      .slice(0, 6);
    if (milestones.length) lines.push('【刻在心里的】\n' + milestones.map(f => '· ' + f.text).join('\n'));

    const factHits = hits.filter(h => h.kind === 'fact' && !milestones.some(m => m.text === h.text));
    const chunkHits = hits.filter(h => h.kind === 'chunk');
    if (factHits.length) lines.push('【她记得的事】\n' + factHits.map(h => '· ' + h.text).join('\n'));
    if (chunkHits.length) lines.push('【可能相关的往事片段】\n' + chunkHits.map(h => '· （第' + (h.turn || '?') + '轮）' + short(h.text.replace(/\n/g, ' '), 90)).join('\n'));

    let block = lines.join('\n');
    if (block.length > budget) block = block.slice(0, budget) + '…';

    // 被检索到的记忆 = 这次真的用上了，刷新「最近被想起」
    for (const h of hits) {
      if (h.kind !== 'fact' || h.score < 0.35) continue;
      const f = this.facts.find(x => 'f:' + x.id === h.id);
      if (f) { f.lastSeenTurn = this.turn; f.age = 0; }
    }
    this._saveFacts();

    return { block, hits };
  }

  /* ---------------- 抽取 / 归档 / 老化 ---------------- */
  _recentTranscript(sinceTurn, maxChunks = 20) {
    const rows = this.chunks.filter(c => (c.turn || 0) > sinceTurn).slice(-maxChunks);
    return rows.map(c => c.text).join('\n---\n');
  }

  async extract({ force = false } = {}) {
    if (!this.llm) return [];
    const every = this.cfg.extractEvery || 12;
    if (!force && this.turn - (this.meta.lastExtractTurn || 0) < every) return [];
    const since = force ? Math.max(0, this.turn - 20) : (this.meta.lastExtractTurn || 0);
    const transcript = this._recentTranscript(since);
    if (!transcript.trim()) return [];
    let raw = '';
    try {
      raw = await this.llm(
        [{ role: 'system', content: EXTRACT_SYSTEM }, { role: 'user', content: transcript }],
        this.cfg.smallModel || undefined
      );
    } catch (e) {
      console.warn('[记忆] 抽取调用失败，本轮跳过：' + e.message);
      return [];
    }
    const arr = pickJSON(raw, 'array');
    this.meta.lastExtractTurn = this.turn;
    this._saveMeta();
    if (!Array.isArray(arr) || !arr.length) return [];
    return this.addFacts(arr.slice(0, 6).map(x => ({
      category: x.category, text: x.text, span: x.span, importance: x.importance, source: 'api',
    })), this.turn);
  }

  async archive({ force = false } = {}) {
    const keep = this.cfg.archiveKeepTurns || 40;
    const batchSize = this.cfg.archiveBatch || 10;
    const pending = this.chunks.filter(c => !c.archived && (this.turn - (c.turn || 0)) > keep);
    if (!pending.length) return 0;
    const batch = pending.slice(0, batchSize);
    if (!force && batch.length < 3) return 0;

    let lines = [];
    if (this.llm) {
      try {
        const raw = await this.llm(
          [{ role: 'system', content: SUMMARY_SYSTEM }, { role: 'user', content: batch.map(c => c.text).join('\n---\n') }],
          this.cfg.smallModel || undefined
        );
        lines = String(raw || '').split(/\r?\n/).map(s => s.replace(/^[\s\-·\d.、|]+/, '').trim()).filter(s => s.length >= 4).slice(0, 6);
      } catch (e) {
        console.warn('[记忆] 归档摘要失败，改用摘句式压缩：' + e.message);
      }
    }
    if (!lines.length) {
      // 没有模型时用摘句式压缩，保证骨架仍能生长
      lines = batch.map(c => short(c.text.replace(/^用户：|^角色：/gm, '').replace(/\n/g, ' '), 36));
    }
    for (const line of lines) this.skeleton.story.push({ turn: batch[batch.length - 1].turn || this.turn, text: line });
    if (this.skeleton.story.length > 240) this.skeleton.story = this.skeleton.story.slice(-240);
    for (const c of batch) c.archived = true;
    this.meta.lastArchiveTurn = this.turn;
    this._saveChunks();
    this._saveMeta();
    this._writeSkeleton();
    return batch.length;
  }

  decay({ force = false } = {}) {
    const every = this.cfg.decayEvery || 20;
    if (!force && this.turn - (this.meta.lastDecayTurn || 0) < every) return 0;
    this.meta.lastDecayTurn = this.turn;
    let changed = 0;
    const keep = [];
    for (const f of this.facts) {
      if ((f.importance || 3) >= 4) { keep.push(f); continue; }
      const idle = this.turn - (f.lastSeenTurn ?? f.createdTurn ?? 0);
      // 1~2 级的琐事淡忘得快；3 级（有意义的事）慢一倍，给关系留缓冲
      const limit = (f.importance || 3) <= 2 ? every * 2 : every * 3;
      if (idle >= limit) {
        const before = f.importance || 3;
        f.importance = before - 1;
        if (f.importance < 1) {
          this._logForget('fact 遗忘', f.text);
          changed++;
          continue;
        }
        f.age = (f.age || 0) + 1;
        this._logForget(`fact 老化降级  降级到 ${f.importance} 级`, f.text);
        changed++;
      }
      keep.push(f);
    }
    if (changed) { this.facts = keep; this._saveFacts(); this._reindex(); }
    this._saveMeta();
    return changed;
  }

  /* 一轮完整记录 + 后台任务 */
  async afterTurn(userText, replyText) {
    this.turn += 1;
    const text = '用户：' + short(userText, 300) + '\n角色：' + short(replyText, 400);
    this.addChunk(text, this.turn);
    this._saveMeta();
    let added = [];
    try { added = await this.extract(); } catch {}
    try { await this.archive(); } catch {}
    try { this.decay(); } catch {}
    return { turn: this.turn, added: Array.isArray(added) ? added : [] };
  }

  digest() {
    return {
      turn: this.turn,
      chunks: this.chunks.length,
      archived: this.chunks.filter(c => c.archived).length,
      facts: this.facts.length,
      vectors: this.vectors.size,
      vecModel: this.vecMeta.model,
      vecDim: this.vecMeta.dim,
      importance: this.facts.reduce((acc, f) => { acc[f.importance] = (acc[f.importance] || 0) + 1; return acc; }, {}),
      skeleton: { relation: this.skeleton.relation, situation: this.skeleton.situation, story: this.skeleton.story.slice(-6) },
      meta: this.meta,
    };
  }

  forgetLog(limit = 30) {
    try {
      return fs.readFileSync(this.files.forget, 'utf8').split(/\r?\n/).filter(Boolean).slice(-limit);
    } catch { return []; }
  }
}

module.exports = { MemoryStore, stamp };
