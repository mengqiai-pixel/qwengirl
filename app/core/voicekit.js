'use strict';
/* 语音链路编排：主链路 → 备用链路 → 只发文字。
 * 负责：超时、重试上限、熔断（连续失败暂时停用，过冷却期再试）、常用语音缓存、日志（不记录文本内容与密钥）。
 * 供应商实现由 server.js 注入：{ edge: { fn, timeoutMs, retries, mime }, baidu, google, 'gpt-sovits' }
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const storekit = require('./storekit');

const DEFAULT_EDGE_VOICE = 'zh-CN-XiaoxiaoNeural';

function createBreaker({ threshold = 3, cooldownMs = 60 * 1000, now = () => Date.now() } = {}) {
  const map = new Map();
  function get(name) {
    let s = map.get(name);
    if (!s) { s = { fails: 0, openUntil: 0 }; map.set(name, s); }
    return s;
  }
  return {
    check(name) {
      const s = map.get(name);
      if (!s) return { open: false };
      const t = now();
      if (s.openUntil && s.openUntil > t) return { open: true, retryAfterSec: Math.ceil((s.openUntil - t) / 1000) };
      if (s.openUntil && s.openUntil <= t) { s.openUntil = 0; s.fails = 0; }
      return { open: false };
    },
    fail(name) {
      const s = get(name);
      s.fails++;
      if (s.fails >= threshold) {
        s.openUntil = now() + cooldownMs;
        return { open: true, fails: s.fails, retryAfterSec: Math.ceil(cooldownMs / 1000) };
      }
      return { open: false, fails: s.fails };
    },
    success(name) { map.delete(name); },
    snapshot() {
      const t = now();
      return [...map.entries()].map(([name, s]) => ({
        name, fails: s.fails,
        open: !!(s.openUntil && s.openUntil > t),
        retryAfterSec: s.openUntil > t ? Math.ceil((s.openUntil - t) / 1000) : 0,
      }));
    },
  };
}

function createVoicePipeline({ providers, cacheDir, cacheIndex, logFile, maxCache = 200, maxCacheBytes = 50 * 1024 * 1024, breaker = {}, now = () => Date.now(), onLog = null } = {}) {
  const br = createBreaker(Object.assign({ now }, breaker));
  let index = cacheIndex ? storekit.readJSONSafe(cacheIndex, { entries: [] }) : { entries: [] };
  if (!index || !Array.isArray(index.entries)) index = { entries: [] };
  let logs = logFile ? storekit.readJSONSafe(logFile, []) : [];
  if (!Array.isArray(logs)) logs = [];

  function saveIndex() { if (cacheIndex) storekit.writeFileAtomic(cacheIndex, JSON.stringify(index, null, 2)); }
  function saveLogs() { if (logFile) storekit.writeFileAtomic(logFile, JSON.stringify(logs.slice(0, 100), null, 2)); }
  function record(entry) {
    logs.unshift(entry);
    if (logs.length > 100) logs = logs.slice(0, 100);
    try { saveLogs(); } catch {}
    try { if (onLog) onLog(entry); } catch {}
  }
  function cacheKey(voice, rate, pitch, text) {
    return crypto.createHash('sha256').update([voice, rate, pitch, text].join('|')).digest('hex').slice(0, 32);
  }
  function cacheGet(key) {
    const i = index.entries.findIndex(e => e.key === key);
    if (i < 0) return null;
    const e = index.entries[i];
    const file = path.join(cacheDir, e.file);
    if (!fs.existsSync(file)) { index.entries.splice(i, 1); saveIndex(); return null; }
    index.entries.splice(i, 1);
    index.entries.push(e);
    saveIndex();
    return { audio: fs.readFileSync(file), mime: e.mime, provider: e.provider };
  }
  function cacheSet(key, audio, mime, provider) {
    if (!cacheDir) return;
    fs.mkdirSync(cacheDir, { recursive: true });
    const ext = /wav/.test(mime) ? 'wav' : 'mp3';
    const file = key + '.' + ext;
    storekit.writeFileAtomic(path.join(cacheDir, file), audio, { backup: false });
    const old = index.entries.findIndex(e => e.key === key);
    if (old >= 0) index.entries.splice(old, 1);
    index.entries.push({ key, file, mime, provider, bytes: audio.length, at: new Date(now()).toISOString() });
    let total = index.entries.reduce((n, e) => n + (e.bytes || 0), 0);
    while (index.entries.length > maxCache || total > maxCacheBytes) {
      const ev = index.entries.shift();
      if (!ev) break;
      total -= ev.bytes || 0;
      try { fs.unlinkSync(path.join(cacheDir, ev.file)); } catch {}
    }
    saveIndex();
  }
  function cacheStats() {
    return { entries: index.entries.length, bytes: index.entries.reduce((n, e) => n + (e.bytes || 0), 0) };
  }
  function isEdgeVoice(v) { return /^[a-z]{2,3}-[A-Z]{2}-/.test(String(v || '')); }
  function chainFor(voice) {
    const v = String(voice || '');
    if (v.startsWith('custom:')) return ['gpt-sovits', 'edge', 'baidu', 'google'];
    if (v.startsWith('baidu:')) return ['baidu', 'edge', 'google'];
    if (v.startsWith('google:')) return ['google', 'edge', 'baidu'];
    return ['edge', 'baidu', 'google'];
  }
  function withTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('超时（' + ms + 'ms）')), ms); }),
    ]).finally(() => clearTimeout(timer));
  }

  async function synthesize(text, opts = {}) {
    const t = String(text || '').trim();
    if (!t) throw new Error('没有要朗读的文字');
    const voice = String(opts.voice || DEFAULT_EDGE_VOICE);
    const rate = String(opts.rate || '+0%');
    const pitch = String(opts.pitch || '+0Hz');
    const key = cacheKey(voice, rate, pitch, t);
    const hit = cacheGet(key);
    if (hit) {
      record({ at: new Date(now()).toISOString(), provider: hit.provider, ms: 0, ok: true, cached: true, chars: t.length, voice });
      return { audio: hit.audio, mime: hit.mime, provider: hit.provider, cached: true, attempts: [] };
    }
    const chain = chainFor(voice);
    const attempts = [];
    for (const name of chain) {
      const p = providers[name];
      if (!p) continue;
      if (p.available && !p.available()) { attempts.push({ provider: name, skipped: '不可用' }); continue; }
      const gate = br.check(name);
      if (gate.open) { attempts.push({ provider: name, skipped: '熔断中（' + gate.retryAfterSec + 's）' }); continue; }
      const stepOpts = Object.assign({}, opts, {
        voice: name === 'edge' ? (isEdgeVoice(voice) ? voice : DEFAULT_EDGE_VOICE) : voice,
        rate, pitch,
      });
      const maxAttempts = 1 + (p.retries || 0);
      for (let a = 0; a < maxAttempts; a++) {
        const t0 = now();
        try {
          const audio = await withTimeout(Promise.resolve().then(() => p.fn(t, stepOpts)), p.timeoutMs || 20000);
          if (!audio || audio.length < 200) throw new Error('没有返回音频');
          const ms = now() - t0;
          br.success(name);
          cacheSet(key, audio, p.mime || 'audio/mpeg', name);
          attempts.push({ provider: name, ok: true, ms });
          record({ at: new Date(now()).toISOString(), provider: name, ms, ok: true, cached: false, chars: t.length, voice });
          return { audio, mime: p.mime || 'audio/mpeg', provider: name, cached: false, attempts };
        } catch (e) {
          const ms = now() - t0;
          const msg = String((e && e.message) || e).slice(0, 120);
          attempts.push({ provider: name, ok: false, ms, error: msg });
          record({ at: new Date(now()).toISOString(), provider: name, ms, ok: false, error: msg, chars: t.length, voice });
        }
      }
      const b = br.fail(name);
      if (b.open) record({ at: new Date(now()).toISOString(), provider: name, ms: 0, ok: false, error: '连续失败 ' + b.fails + ' 次，熔断 ' + b.retryAfterSec + ' 秒', chars: t.length, voice });
    }
    const err = new Error('语音暂时不可用，已只显示文字');
    err.textOnly = true;
    err.attempts = attempts;
    record({ at: new Date(now()).toISOString(), provider: 'all', ms: 0, ok: false, error: '全部语音供应商失败', chars: t.length, voice });
    throw err;
  }

  return { synthesize, cacheStats, breakers: () => br.snapshot(), log: () => logs.slice(0, 50), chainFor, cacheKey };
}

module.exports = { createVoicePipeline, createBreaker, DEFAULT_EDGE_VOICE };
