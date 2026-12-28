'use strict';
/* 访问密码与会话：加盐慢哈希（scrypt）、服务端可撤销会话、登录限速、Cookie 属性。
 * 不依赖第三方库；会话文件只存 token 的 sha256，不存明文 token。
 */

const crypto = require('crypto');
const storekit = require('./storekit');

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 32;
const HASH_PREFIX = 'scrypt';

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return [HASH_PREFIX, SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString('hex'), hash.toString('hex')].join('$');
}

function isHashed(stored) {
  return typeof stored === 'string' && stored.startsWith(HASH_PREFIX + '$');
}

function verifyPassword(pw, stored) {
  const s = String(stored || '');
  if (!s) return false;
  if (!isHashed(s)) {
    const a = Buffer.from(String(pw || ''));
    const b = Buffer.from(s);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  const parts = s.split('$');
  if (parts.length !== 6) return false;
  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  try {
    const salt = Buffer.from(parts[4], 'hex');
    const want = Buffer.from(parts[5], 'hex');
    const got = crypto.scryptSync(String(pw || ''), salt, want.length, { N, r, p });
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch { return false; }
}

function tokenHash(tok) {
  return crypto.createHash('sha256').update(String(tok)).digest('hex');
}

/* 会话：随机 token，服务端存 sha256(token) → { createdAt, expiresAt, ip, ua }，可撤销、可过期 */
function createSessionStore({ file, ttlMs = 30 * 24 * 3600 * 1000, maxSessions = 50, now = () => Date.now() } = {}) {
  let data = file ? storekit.readJSONSafe(file, {}) : {};
  if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};

  function save() { if (file) storekit.writeFileAtomic(file, JSON.stringify(data, null, 2)); }
  function prune() {
    const t = now();
    let changed = false;
    for (const [k, s] of Object.entries(data)) {
      if (!s || !s.expiresAt || s.expiresAt <= t) { delete data[k]; changed = true; }
    }
    if (changed) save();
  }
  function create({ ip = '', ua = '' } = {}) {
    prune();
    const token = crypto.randomBytes(32).toString('base64url');
    const t = now();
    data[tokenHash(token)] = { createdAt: t, expiresAt: t + ttlMs, ip: String(ip || '').slice(0, 64), ua: String(ua || '').slice(0, 120) };
    const keys = Object.keys(data);
    if (keys.length > maxSessions) {
      keys.sort((a, b) => (data[a].createdAt || 0) - (data[b].createdAt || 0));
      for (const k of keys.slice(0, keys.length - maxSessions)) delete data[k];
    }
    save();
    return token;
  }
  function verify(token) {
    if (!token) return null;
    const k = tokenHash(token);
    const s = data[k];
    if (!s) return null;
    if (!s.expiresAt || s.expiresAt <= now()) { delete data[k]; save(); return null; }
    return s;
  }
  function revoke(token) {
    if (!token) return false;
    const k = tokenHash(token);
    if (!data[k]) return false;
    delete data[k];
    save();
    return true;
  }
  function revokeAll() { data = {}; save(); return true; }
  function list() {
    prune();
    return Object.entries(data).map(([k, s]) => ({ id: k.slice(0, 8), createdAt: s.createdAt, expiresAt: s.expiresAt, ip: s.ip, ua: s.ua }));
  }
  function count() { prune(); return Object.keys(data).length; }

  return { create, verify, revoke, revokeAll, prune, list, count, ttlMs, ttlSec: Math.floor(ttlMs / 1000) };
}

/* 登录限速：同一来源窗口内失败到阈值后锁定；未到阈值时按失败次数递增延迟 */
function createRateLimiter({ maxFails = 5, windowMs = 10 * 60 * 1000, lockMs = 5 * 60 * 1000, delayStepMs = 400, now = () => Date.now() } = {}) {
  const map = new Map();
  function entry(ip) {
    let e = map.get(ip);
    if (!e) { e = { fails: [], lockedUntil: 0 }; map.set(ip, e); }
    return e;
  }
  function check(ip) {
    const e = entry(ip);
    const t = now();
    if (e.lockedUntil && e.lockedUntil > t) return { blocked: true, retryAfterSec: Math.ceil((e.lockedUntil - t) / 1000), fails: e.fails.length };
    if (e.lockedUntil && e.lockedUntil <= t) { e.lockedUntil = 0; e.fails = []; }
    e.fails = e.fails.filter(x => t - x < windowMs);
    return { blocked: false, retryAfterSec: 0, fails: e.fails.length };
  }
  function fail(ip) {
    const e = entry(ip);
    const t = now();
    e.fails = e.fails.filter(x => t - x < windowMs);
    e.fails.push(t);
    const fails = e.fails.length;
    if (fails >= maxFails) {
      e.lockedUntil = t + lockMs;
      return { fails, blocked: true, retryAfterSec: Math.ceil(lockMs / 1000), delayMs: 0 };
    }
    return { fails, blocked: false, retryAfterSec: 0, delayMs: fails >= 3 ? delayStepMs * (fails - 2) : 0 };
  }
  function success(ip) { map.delete(ip); }
  function reset() { map.clear(); }
  return { check, fail, success, reset, get size() { return map.size; } };
}

function parseCookies(req) {
  const out = {};
  String((req && req.headers && req.headers.cookie) || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
      catch { out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
    }
  });
  return out;
}

function cookieHeader(name, value, { maxAge, secure = false, sameSite = 'Lax', httpOnly = true } = {}) {
  const parts = [name + '=' + encodeURIComponent(value), 'Path=/', 'SameSite=' + sameSite];
  if (httpOnly) parts.push('HttpOnly');
  if (maxAge !== undefined) parts.push('Max-Age=' + Math.max(0, Math.floor(maxAge)));
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

function isHttps(req) {
  if (req && req.socket && req.socket.encrypted) return true;
  const xf = String((req && req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim().toLowerCase();
  return xf === 'https';
}

function clientIp(req) {
  const xf = String((req && req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || '').split(',')[0].trim();
  const ip = xf || (req && req.socket && req.socket.remoteAddress) || '';
  return String(ip).replace(/^::ffff:/, '').slice(0, 64);
}

module.exports = { hashPassword, verifyPassword, isHashed, createSessionStore, createRateLimiter, parseCookies, cookieHeader, isHttps, clientIp };
