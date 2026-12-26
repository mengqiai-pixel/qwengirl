'use strict';
/* 角色书 / 世界书：参考 SillyTavern World Info 的条目形式，关键词命中才注入。
 * 条目字段（都可选，缺了用默认值）：
 *   id, comment(备注), keys[](主关键词), secondaryKeys[](次要关键词，非空时需同时命中其一),
 *   text(注入内容), enabled(默认 true), constant(常驻，不看关键词每轮都带),
 *   caseSensitive(默认 false), priority(1-9，越大越优先，用于预算取舍),
 *   order(注入顺序，小的在前，默认 100), depth(扫描最近几条对话，0=只看当前这句，默认 2),
 *   position('before'|'after'，默认 after：before 放在人设之前)
 * 文件：data/characters/<id>/worldbook.json；没有就用 data/worldbook.json 兜底。
 * 兼容旧格式 {id, keys, text, priority, source} 与酒馆导出格式 {entries: {"0": {key, keysecondary, content, ...}}}。
 */

const fs = require('fs');
const path = require('path');

function readJSON(file, fb) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return typeof fb === 'function' ? fb() : fb; }
}
function writeJSON(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v, null, 2), 'utf8');
}

function keyList(v) {
  if (Array.isArray(v)) return v.map(String).map(s => s.trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.split(/[,，、\n]/).map(s => s.trim()).filter(Boolean);
  return [];
}
function intIn(v, min, max, fb) {
  const n = parseInt(v, 10);
  if (!Number.isFinite(n)) return fb;
  return Math.max(min, Math.min(max, n));
}

function normalizeEntry(e, i) {
  const src = e && typeof e === 'object' ? e : {};
  const keys = keyList(src.keys !== undefined ? src.keys : src.key);
  const secondaryKeys = keyList(src.secondaryKeys !== undefined ? src.secondaryKeys : src.keysecondary);
  const text = String(src.text !== undefined ? src.text : (src.content || '')).trim();
  const constant = !!src.constant;
  const enabled = src.enabled !== undefined ? !!src.enabled : src.disable !== true;
  const id = src.id ? String(src.id) : (src.uid !== undefined && src.uid !== null ? 'w' + src.uid : 'w' + i);
  return {
    id,
    comment: String(src.comment || src.name || src['备注'] || '').trim().slice(0, 60),
    keys,
    secondaryKeys,
    text,
    enabled,
    constant,
    caseSensitive: !!src.caseSensitive,
    priority: intIn(src.priority, 1, 9, 6),
    order: intIn(src.order, -1000, 1000, 100),
    depth: intIn(src.depth, 0, 20, 2),
    position: src.position === 'before' ? 'before' : 'after',
    source: src.source || src['来源'] || 'manual',
  };
}

function normalize(doc) {
  const d = doc && typeof doc === 'object' ? doc : {};
  let raw = [];
  if (Array.isArray(d.entries)) raw = d.entries;
  else if (d.entries && typeof d.entries === 'object') raw = Object.values(d.entries);
  else if (Array.isArray(d)) raw = d;
  const entries = raw
    .map((e, i) => normalizeEntry(e, i))
    .filter(e => e.text && (e.keys.length || e.constant));
  return { name: String(d.name || '世界书').trim().slice(0, 40) || '世界书', entries };
}

function load(charDir) {
  const local = path.join(charDir, 'worldbook.json');
  const globalFile = path.join(path.dirname(path.dirname(charDir)), 'worldbook.json'); // data/worldbook.json
  const doc = readJSON(local, null) || readJSON(globalFile, null) || { name: '世界书', entries: [] };
  return normalize(doc);
}

function save(charDir, doc) {
  const norm = normalize(doc);
  writeJSON(path.join(charDir, 'worldbook.json'), norm);
  return norm;
}

function includesKey(hay, k, cs) {
  if (!k) return false;
  if (cs) return hay.includes(k);
  return hay.includes(k.toLowerCase());
}

/* 命中：常驻条目直接进；其余看主关键词（任一命中），有次要关键词时还要再命中其一。
 * 扫描文本 = 当前这句 + 最近 depth 条对话（opts.history 从旧到新）。
 * 预算按 priority 取舍，输出按 order 排序；position=before 的条目单独成块。 */
function match(book, text, opts = {}) {
  const budget = opts.budget || 600;
  const history = Array.isArray(opts.history) ? opts.history.filter(Boolean).map(String) : [];
  const src = String(text || '');
  if (!book || !Array.isArray(book.entries) || !book.entries.length) return { block: '', beforeBlock: '', afterBlock: '', hits: [] };
  if (!src && !history.length) return { block: '', beforeBlock: '', afterBlock: '', hits: [] };
  const hits = [];
  for (const e of book.entries) {
    if (e.enabled === false) continue;
    if (e.constant) { hits.push({ ...e, score: 10000 + e.priority * 10, matched: ['(常驻)'] }); continue; }
    const depth = e.depth === undefined ? 2 : e.depth;
    const recent = depth > 0 ? history.slice(-depth) : [];
    const rawScan = [src].concat(recent).join('\n');
    const scan = e.caseSensitive ? rawScan : rawScan.toLowerCase();
    let best = 0; const matched = [];
    for (const k of e.keys) {
      if (includesKey(scan, k, e.caseSensitive)) { best = Math.max(best, k.length); matched.push(k); }
    }
    if (!best) continue;
    if (e.secondaryKeys && e.secondaryKeys.length) {
      let sec = 0;
      for (const k of e.secondaryKeys) {
        if (includesKey(scan, k, e.caseSensitive)) { sec = Math.max(sec, k.length); matched.push(k); }
      }
      if (!sec) continue;
      best += sec;
    }
    hits.push({ ...e, score: e.priority * 10 + best, matched });
  }
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  const picked = [];
  let len = 0;
  for (const h of hits) {
    if (picked.length && len + h.text.length > budget) continue;
    picked.push(h);
    len += h.text.length;
  }
  picked.sort((a, b) => a.order - b.order || b.priority - a.priority);
  const fmt = (list) => list.length ? '【这个世界（提到才用得上）】\n' + list.map(h => '· ' + h.text).join('\n') : '';
  const before = picked.filter(h => h.position === 'before');
  const after = picked.filter(h => h.position !== 'before');
  const beforeBlock = fmt(before);
  const afterBlock = fmt(after);
  const block = [beforeBlock, afterBlock].filter(Boolean).join('\n');
  return { block, beforeBlock, afterBlock, hits: picked };
}

/* 酒馆 World Info 导出格式（可被 SillyTavern 直接导入） */
function toST(book) {
  const b = normalize(book);
  const entries = {};
  b.entries.forEach((e, i) => {
    entries[String(i)] = {
      uid: i,
      key: e.keys,
      keysecondary: e.secondaryKeys,
      comment: e.comment || e.keys[0] || ('条目 ' + (i + 1)),
      content: e.text,
      constant: e.constant,
      vectorized: false,
      selective: e.secondaryKeys.length > 0,
      selectiveLogic: 0,
      order: e.order,
      position: e.position === 'before' ? 0 : 1,
      disable: !e.enabled,
      excludeRecursion: false,
      preventRecursion: false,
      delayUntilRecursion: false,
      probability: 100,
      useProbability: true,
      depth: e.depth,
      group: '',
      caseSensitive: e.caseSensitive,
      matchWholeWords: false,
      displayIndex: i,
    };
  });
  return { name: b.name, entries };
}

/* 导入：酒馆格式或本程序格式都吃；mode=merge 时按「同备注+同内容」去重后追加 */
function importDoc(current, doc, mode = 'replace') {
  const incoming = normalize(doc);
  if (mode !== 'merge') return incoming;
  const cur = normalize(current);
  const seen = new Set(cur.entries.map(e => e.text));
  const merged = cur.entries.slice();
  for (const e of incoming.entries) {
    if (seen.has(e.text)) continue;
    seen.add(e.text);
    merged.push({ ...e, id: 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) });
  }
  return { name: cur.name || incoming.name, entries: merged };
}

module.exports = { load, save, match, normalize, toST, importDoc };
