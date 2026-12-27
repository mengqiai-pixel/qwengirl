'use strict';
/* 增强层的统一入口（给 server.js 只留一个 require 和几个调用）
 *
 * 用法：
 *   const enh = require('./core');
 *   enh.attach(charDir, { getConfig, getCharacter, getState, getStickers, callLLM });
 *   const { system, blocks } = await enh.buildSystem({ query, stateLines, notes, intimacyMode });
 *   const r = enh.parse(raw);
 *   enh.afterTurn(userText, replyText);   // 落 chunk + 抽取 + 归档 + 老化（不阻塞回复）
 */

const fs = require('fs');
const path = require('path');
const { MemoryStore } = require('./memorykit');
const promptkit = require('./promptkit');
const outputkit = require('./outputkit');
const worldbook = require('./worldbook');
const cardkit = require('./cardkit');
const diag = require('./diag');
const { createEmbedder } = require('./embed');

const DEFAULTS = {
  enabled: true,
  systemBudget: 9000,
  historyBudget: 6000,
  memory: {
    rag: true, k: 8, budgetChars: 1200, bm25Weight: 0.55, vecWeight: 0.45,
    extractEvery: 12, archiveKeepTurns: 40, archiveBatch: 10, decayEvery: 20, maxFacts: 400,
    embed: { enabled: 'auto', endpoint: '', key: '', model: 'text-embedding-v3', dim: 0 },
  },
  worldbook: { enabled: true, budgetChars: 600 },
  card: { enabled: true },
  contract: { repair: true },
  diag: { dump: true, keep: 60 },
};

let S = null;

function merge(base, patch) {
  if (!patch || typeof patch !== 'object') return base;
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = merge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function cfgOf(opts) {
  const cfg = (opts && opts.getConfig && opts.getConfig()) || {};
  return merge(DEFAULTS, cfg.enhance || {});
}

function makeEmbedder(cfg) {
  const m = cfg.memory || {};
  const e = m.embed || {};
  if (e.enabled === false) return null;
  const api = cfg.api || {};
  // 没单独指定 embeddings 接口时，复用主接口与主 key（同一个服务商就不用填两遍）
  const endpoint = String(e.endpoint || api.endpoint || '').trim();
  const key = e.key || (e.endpoint ? '' : (api.key || ''));
  if (!endpoint) return null;
  if (e.enabled !== true && !key) return null; // auto：没配 key 就不开语义，只走 BM25
  return createEmbedder({ endpoint, key, model: e.model || 'qwen/qwen3-embedding-8b', dim: e.dim || 0 });
}

function makeLlm(fullCfg, opts) {
  const api = fullCfg.api || {};
  const small = api.smallModel || '';
  const main = api.model || '';
  return async (messages, model) => {
    if (!opts.callLLM) throw new Error('没有 LLM 适配器');
    const want = model || small || undefined;
    try {
      return await opts.callLLM(messages, want);
    } catch (e) {
      // 小模型不存在 / 没权限（常见 401、model_not_found）时，退回主模型再来一次，
      // 否则抽取和归档会永远静默失败，记忆库再也不长东西
      if (want && main && want !== main) {
        console.warn('[增强] 小模型 ' + want + ' 调用失败（' + e.message + '），改用主模型 ' + main + ' 重试');
        return opts.callLLM(messages, main);
      }
      throw e;
    }
  };
}

function attach(charDir, opts = {}) {
  const fullCfg = (opts.getConfig && opts.getConfig()) || {};
  const cfg = cfgOf(opts);
  const cfgKey = JSON.stringify(cfg);
  if (S && S.charDir === charDir) {
    // 同一个角色重复 attach：只把新配置与向量器换进去，不丢已经加载的记忆
    S.opts = opts;
    if (S.cfgKey !== cfgKey && S.store) {
      S.cfg = cfg;
      S.cfgKey = cfgKey;
      S.store.cfg = Object.assign({}, cfg.memory, { smallModel: (fullCfg.api || {}).smallModel || '' });
      S.store.embedder = makeEmbedder(fullCfg);
      S.store.llm = opts.callLLM ? makeLlm(fullCfg, opts) : null;
    }
    return S;
  }
  const store = new MemoryStore(charDir, {
    llm: opts.callLLM ? makeLlm(fullCfg, opts) : null,
    embedder: makeEmbedder(fullCfg),
    cfg: Object.assign({}, cfg.memory, { smallModel: (fullCfg.api || {}).smallModel || '' }),
  });
  const card = cardkit.load(charDir, (opts.getCharacter && opts.getCharacter()) || {});
  const book = worldbook.load(charDir);
  S = { charDir, store, card, book, opts, cfg, cfgKey };
  return S;
}

function need() {
  if (!S) throw new Error('增强层还没 attach');
  return S;
}

function getStore() { return S ? S.store : null; }

function getCard() { return S ? S.card : null; }
function setCard(card) {
  const s = need();
  s.card = cardkit.save(s.charDir, card);
  return s.card;
}

function getBook() { return S ? S.book : null; }
function setBook(doc) {
  const s = need();
  s.book = worldbook.save(s.charDir, doc);
  return s.book;
}

function fillMacros(text, nick) {
  return String(text == null ? '' : text)
    .replace(/\{\{\s*char\s*\}\}/gi, nick || '她')
    .replace(/\{\{\s*user\s*\}\}/gi, '你');
}

/* 角色档案块：把性格 / 场景背景 / 说话风格 / 对话示例 这些细化设定拼成一块 */
function characterBlock(character = {}) {
  const c = character || {};
  const nick = c.nickname || c.name || '她';
  const lines = [];
  const personality = fillMacros(c.personality, nick).trim();
  const scenario = fillMacros(c.scenario, nick).trim();
  const speechStyle = fillMacros(c.speechStyle, nick).trim();
  if (personality) lines.push('- 性格：' + personality);
  if (scenario) lines.push('- 场景与背景：' + scenario);
  if (speechStyle) lines.push('- 说话风格：' + speechStyle);
  const extra = [
    ['身份', c.role], ['与对方的关系', c.relationship], ['怎么称呼对方', c.callUser],
    ['生日', c.birthday], ['身高', c.height], ['所在城市', c.city],
    ['喜好', c.likes], ['忌讳', c.dislikes],
  ];
  for (const [label, val] of extra) {
    const v = fillMacros(val, nick).trim();
    if (v) lines.push(`- ${label}：${v}`);
  }
  const examples = String(c.examples || '').trim();
  let block = lines.length ? '【角色档案】\n' + lines.join('\n') : '';
  if (examples) {
    const ex = examples.replace(/\{\{user\}\}/gi, '对方').replace(/\{\{char\}\}/gi, nick).slice(0, 1600);
    block += (block ? '\n\n' : '') + '【对话示例（学这个语气和节奏，不要照抄内容）】\n' + ex;
  }
  return block;
}

async function buildSystem(opts = {}) {
  const s = need();
  const cfg = cfgOf(s.opts);
  const query = String(opts.query || '');
  const character = (s.opts.getCharacter && s.opts.getCharacter()) || {};
  const state = (s.opts.getState && s.opts.getState()) || {};
  const mem = s.store ? await s.store.injectBlock(query, { budget: (cfg.memory || {}).budgetChars || 1200, k: (cfg.memory || {}).k || 8 }) : { block: '', hits: [] };

  let wb = { block: '', beforeBlock: '', afterBlock: '', hits: [] };
  if ((cfg.worldbook || {}).enabled !== false) {
    wb = worldbook.match(s.book, [query, opts.extraText || ''].join('\n'), {
      budget: (cfg.worldbook || {}).budgetChars || 600,
      history: opts.history || [],
    });
  }

  const cardBlock = (cfg.card || {}).enabled === false ? '' : cardkit.toBlock(s.card, { affection: state.affection, intimacy: !!opts.intimacyMode });

  // 用户笔记里如果已经在记忆块里出现，就不重复塞一遍
  const notes = (opts.notes || []).filter(n => n && n.text && !mem.block.includes(n.text));

  const built = promptkit.build({
    persona: fillMacros(character.persona || '', character.nickname || character.name || '她'),
    profileBlock: characterBlock(character),
    cardBlock,
    worldbookBeforeBlock: wb.beforeBlock || '',
    worldbookBlock: wb.afterBlock || wb.block || '',
    memoryBlock: (cfg.memory || {}).rag === false ? '' : mem.block,
    notes,
    stateLines: opts.stateLines || [],
    stickers: opts.stickers || [],
    images: opts.images || [],
    scenes: opts.scenes || [],
    rules: fillMacros(character.rules || '', character.nickname || character.name || '她'),
    story: opts.story || '',
    intimacyMode: !!opts.intimacyMode,
    proactiveReason: opts.proactiveReason || '',
    budget: cfg.systemBudget || 9000,
  });

  return { ...built, memoryHits: mem.hits, worldbookHits: wb.hits };
}

async function afterTurn(userText, replyText) {
  const s = need();
  if (!s.store) return 0;
  return s.store.afterTurn(userText, replyText);
}

function parse(raw) {
  const s = S;
  const stickerIds = s && s.opts && s.opts.getStickers ? s.opts.getStickers() : null;
  const imageIds = s && s.opts && s.opts.getImages ? s.opts.getImages() : null;
  return outputkit.parse(raw, { stickerIds, imageIds });
}

function repairMessages(messages, raw, issues) {
  return outputkit.repairMessages(messages, raw, issues);
}

function dump(payload) {
  const s = S;
  if (!s) return '';
  const cfg = cfgOf(s.opts);
  if ((cfg.diag || {}).dump === false) return '';
  return diag.dump(s.charDir, payload, (cfg.diag || {}).keep || 60);
}

function summary() {
  const s = need();
  const cfg = cfgOf(s.opts);
  return {
    profile: path.basename(s.charDir),
    cfg,
    memory: s.store ? s.store.digest() : null,
    forgetLog: s.store ? s.store.forgetLog(20) : [],
    card: s.card,
    worldbook: {
      name: s.book.name,
      entries: s.book.entries.length,
      enabled: s.book.entries.filter(e => e.enabled !== false).length,
      constant: s.book.entries.filter(e => e.constant).length,
    },
    diag: diag.list(s.charDir, 10),
    dirs: s.store ? s.store.dir : '',
  };
}

async function search(q, k = 8) {
  const s = need();
  if (!s.store) return [];
  return s.store.search(q, { k });
}

async function rebuild(chat) {
  const s = need();
  if (!s.store) return 0;
  // 清空重建：只重建 chunks（facts 保留，避免丢已经抽取的东西）
  s.store.chunks = [];
  s.store.turn = 0;
  s.store.meta.lastExtractTurn = 0;
  s.store.meta.lastArchiveTurn = 0;
  try { fs.writeFileSync(s.store.files.chunks, '', 'utf8'); } catch {}
  try { fs.writeFileSync(s.store.files.canon, '', 'utf8'); } catch {}
  s.store._reindex();
  const n = s.store.importChat(chat);
  return n;
}

async function forceExtract() {
  const s = need();
  if (!s.store) return [];
  return s.store.extract({ force: true });
}

async function ensureVectors(limit = 300) {
  const s = need();
  if (!s.store) return 0;
  return s.store.ensureVectors(limit);
}

async function generateCard() {
  const s = need();
  const fullCfg = (s.opts.getConfig && s.opts.getConfig()) || {};
  const character = (s.opts.getCharacter && s.opts.getCharacter()) || {};
  if (!s.opts.callLLM) throw new Error('没有可用的模型接口');
  const raw = await s.opts.callLLM(cardkit.generatePrompt(character), (fullCfg.api || {}).smallModel || undefined);
  const card = cardkit.parseGenerated(raw);
  if (!card) throw new Error('模型没有按 JSON 返回，未改动原卡');
  return setCard(card);
}

function importBook(doc, mode = 'replace') {
  const s = need();
  const merged = worldbook.importDoc(s.book, doc, mode);
  return setBook(merged);
}

module.exports = {
  DEFAULTS, attach, getStore, getCard, setCard, getBook, setBook, importBook,
  buildSystem, afterTurn, parse, needsRepair: outputkit.needsRepair, repairMessages,
  dump, summary, search, rebuild, forceExtract, ensureVectors, generateCard, cfgOf, characterBlock,
};
