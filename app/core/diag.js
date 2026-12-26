'use strict';
/* 诊断留档：把每轮真正发给模型的请求体落盘，出问题直接看文件，不用猜。
 * 目录：data/_diag/requests/req_<轮次>_<时分秒>.json，保留最近 N 份。
 */

const fs = require('fs');
const path = require('path');

function ensureDir(d) { fs.mkdirSync(d, { recursive: true }); }

function hhmmss() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function mask(payload) {
  const s = JSON.stringify(payload, (k, v) => {
    if (/key|token|authorization|secret/i.test(k) && typeof v === 'string' && v.length > 6) return v.slice(0, 4) + '***';
    return v;
  });
  return JSON.parse(s);
}

function dump(root, payload, keep = 60) {
  try {
    const dir = path.join(root, '_diag', 'requests');
    ensureDir(dir);
    const turn = payload && payload.turn ? payload.turn : 0;
    const file = path.join(dir, 'req_' + String(turn).padStart(4, '0') + '_' + hhmmss() + '.json');
    fs.writeFileSync(file, JSON.stringify(mask(payload), null, 2), 'utf8');
    clean(dir, keep);
    return file;
  } catch { return ''; }
}

function clean(dir, keep = 60) {
  try {
    const files = fs.readdirSync(dir).filter(f => f.startsWith('req_')).sort();
    while (files.length > keep) {
      const f = files.shift();
      try { fs.unlinkSync(path.join(dir, f)); } catch {}
    }
  } catch {}
}

function list(root, limit = 20) {
  try {
    const dir = path.join(root, '_diag', 'requests');
    return fs.readdirSync(dir).filter(f => f.startsWith('req_')).sort().slice(-limit).reverse()
      .map(f => {
        const st = fs.statSync(path.join(dir, f));
        return { file: f, size: st.size, at: st.mtime.toISOString() };
      });
  } catch { return []; }
}

module.exports = { dump, list, clean };
