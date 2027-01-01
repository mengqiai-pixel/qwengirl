'use strict';
/* 场景发图：角色换到新场景后，有一定几率发一条照片 / 视频。
 * 两种来源：按场景描述词调用生图接口生成一张图，或者从相册 / 衣橱里挑一张图片或视频。
 * 纯函数都在这里（方便单测），server.js 只负责接线和推送消息。
 */

const DEFAULT_CHANCE = 35;
const DEFAULT_COOLDOWN_MS = 120000;

const CAPTIONS = {
  image: ['给你看看{loc}这边。', '这边的样子，拍给你看。', '刚到{loc}，随手拍了一张。', '你看，我现在就在{loc}。', '这边的氛围还不错，拍给你看。'],
  video: ['给你看个小视频。', '{loc}这边挺有意思的，录了一小段给你。', '随手录了一段，你看看。'],
};

function normalizeConfig(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const raw = Number(c.chance);
  const chance = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : DEFAULT_CHANCE;
  return { enabled: c.enabled !== false, chance };
}

/* 这次换场景要不要发：地点真的变了、开关开着、命中几率、不在冷却期内 */
function shouldSend({ prevLocation, nextLocation, config, rand, nowMs, lastAt, cooldownMs } = {}) {
  const c = normalizeConfig(config);
  if (!c.enabled || c.chance <= 0) return false;
  const prev = String(prevLocation || '').trim();
  const next = String(nextLocation || '').trim();
  if (!next || next === prev) return false;
  const r = typeof rand === 'function' ? Number(rand()) : Math.random();
  if (!(r < c.chance / 100)) return false;
  const cd = cooldownMs === undefined ? DEFAULT_COOLDOWN_MS : Number(cooldownMs) || 0;
  if (lastAt && cd > 0) {
    const t = new Date(lastAt).getTime();
    if (!Number.isNaN(t) && (Number(nowMs) || Date.now()) - t < cd) return false;
  }
  return true;
}

/* 生图接口是否已配置好（mock 占位不算，免得把占位图发给对方） */
function canGenerate(config) {
  const m = (config && config.media) || {};
  if (m.enabled === false) return false;
  if (String(m.provider || 'mock') !== 'openai') return false;
  return !!(String(m.endpoint || '').trim() && String(m.model || '').trim());
}

/* 按场景描述词拼生图提示词：有场景描述就用描述，没有就按地点 + 造型拼一句 */
function scenePrompt({ scene, location, character, outfitLabel } = {}) {
  const s = scene || {};
  const desc = String(s.description || '').trim();
  if (desc) return desc.slice(0, 500);
  const loc = String(s.name || location || '').trim();
  const parts = [];
  if (loc) parts.push(loc);
  parts.push(character && character.name ? character.name + '在这里的日常照片' : '日常随手拍');
  if (outfitLabel) parts.push('穿着' + String(outfitLabel).slice(0, 20));
  parts.push('自然光，生活感');
  return parts.join('，').slice(0, 500);
}

function isVideoUrl(url) { return /\.(mp4|m4v|webm|mov|ogv)(\?|$)/i.test(String(url || '')); }

/* 可发送的图片 / 视频池：相册（不含回收站）+ 衣橱造型（图片或视频）+ 当前形象照 */
function mediaPool({ gallery, wardrobe, photo } = {}) {
  const out = [];
  for (const g of gallery || []) {
    if (!g || !g.file || g.trashedAt) continue;
    out.push({ id: 'g:' + g.id, source: 'gallery', kind: isVideoUrl(g.file) ? 'video' : 'image', file: g.file, label: g.label || '照片', desc: g.desc || '' });
  }
  for (const o of wardrobe || []) {
    if (!o || !o.file) continue;
    out.push({ id: 'o:' + o.id, source: 'outfit', kind: o.kind === 'video' || isVideoUrl(o.file) ? 'video' : 'image', file: o.file, label: o.label || '造型', desc: o.desc || '' });
  }
  if (photo) out.push({ id: 'p:photo', source: 'photo', kind: isVideoUrl(photo) ? 'video' : 'image', file: photo, label: '现在的样子', desc: '' });
  return out;
}

/* 生成和相册二选一：都可用时各占一半；只有一个就用那个；都没有就不发 */
function pickSource({ canGen, hasMedia, rand } = {}) {
  const opts = [];
  if (canGen) opts.push('generate');
  if (hasMedia) opts.push('gallery');
  if (!opts.length) return '';
  const r = typeof rand === 'function' ? Number(rand()) : Math.random();
  return opts[Math.min(opts.length - 1, Math.max(0, Math.floor(r * opts.length)))];
}

/* 从池子里挑一个：优先和当前地点/场景同名的，避开上一条发过的 */
function pickMediaItem({ items, location, sceneName, lastId, rand } = {}) {
  const all = (items || []).filter(it => it && it.file);
  if (!all.length) return null;
  const fresh = all.filter(it => it.id !== lastId);
  const usable = fresh.length ? fresh : all;
  const keys = [location, sceneName].map(x => String(x || '').trim()).filter(Boolean);
  const hits = keys.length ? usable.filter(it => keys.some(k => (String(it.label || '') + ' ' + String(it.desc || '')).includes(k))) : [];
  const pool = hits.length ? hits : usable;
  const r = typeof rand === 'function' ? Number(rand()) : Math.random();
  return pool[Math.min(pool.length - 1, Math.max(0, Math.floor(r * pool.length)))];
}

function captionFor({ location, kind, rand } = {}) {
  const loc = String(location || '').trim();
  const all = CAPTIONS[kind === 'video' ? 'video' : 'image'];
  const list = loc ? all : all.filter(t => !t.includes('{loc}'));
  const r = typeof rand === 'function' ? Number(rand()) : Math.random();
  const tpl = list[Math.min(list.length - 1, Math.max(0, Math.floor(r * list.length)))];
  return loc ? tpl.replace('{loc}', loc) : tpl;
}

module.exports = { DEFAULT_CHANCE, DEFAULT_COOLDOWN_MS, CAPTIONS, normalizeConfig, shouldSend, canGenerate, scenePrompt, mediaPool, pickSource, pickMediaItem, captionFor, isVideoUrl };
