'use strict';
/* 中文友好的轻量分词 + BM25 检索
 * 零依赖、纯内存：几百到几千条记忆片段足够快（毫秒级）。
 * 分词策略：汉字单字（兜底召回）+ 汉字双字（主要信号）+ 拉丁词/数字。
 */

function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  const latin = s.match(/[a-z0-9_]{2,}/g);
  if (latin) for (const w of latin) out.push(w);
  const runs = s.match(/[\u4e00-\u9fff]+/g);
  if (runs) {
    for (const run of runs) {
      for (let i = 0; i < run.length; i++) {
        out.push(run[i]);
        if (i + 1 < run.length) out.push(run.slice(i, i + 2));
      }
    }
  }
  return out;
}

class BM25 {
  constructor({ k1 = 1.2, b = 0.75 } = {}) {
    this.k1 = k1;
    this.b = b;
    this.docs = new Map(); // id -> { tf: Map, len: number }
    this.df = new Map();
    this.totalLen = 0;
  }

  get size() { return this.docs.size; }

  add(id, text) {
    this.remove(id);
    const toks = tokenize(text);
    if (!toks.length) return;
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    this.docs.set(id, { tf, len: toks.length });
    this.totalLen += toks.length;
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) || 0) + 1);
  }

  remove(id) {
    const d = this.docs.get(id);
    if (!d) return;
    this.docs.delete(id);
    this.totalLen -= d.len;
    for (const t of d.tf.keys()) {
      const n = this.df.get(t) || 0;
      if (n <= 1) this.df.delete(t); else this.df.set(t, n - 1);
    }
  }

  search(query, limit = 20) {
    const q = [...new Set(tokenize(query))];
    if (!q.length || !this.docs.size) return [];
    const N = this.docs.size;
    const avg = this.totalLen / N || 1;
    // 单个汉字只是兜底召回（「好」「今」几乎每条都有），权重压低，双字词才是主要信号
    const wOf = t => (/[\u4e00-\u9fff]/.test(t) && t.length === 1 ? 0.3 : 1);
    const hits = [];
    for (const [id, d] of this.docs) {
      let s = 0;
      for (const t of q) {
        const f = d.tf.get(t);
        if (!f) continue;
        const df = this.df.get(t) || 0;
        const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
        s += wOf(t) * idf * (f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + this.b * d.len / avg));
      }
      if (s > 0) hits.push({ id, score: s });
    }
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit);
  }
}

module.exports = { tokenize, BM25 };
