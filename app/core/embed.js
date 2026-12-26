'use strict';
/* 语义向量：OpenAI 兼容 /embeddings 客户端（DashScope、inferway、Ollama、llama.cpp 都兼容）
 * 没配 key / 接口不通时自动降级为「只用 BM25」，不影响主流程。
 */

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

function createEmbedder({ endpoint, key, model, dim, timeout = 20000, batch = 16 } = {}) {
  if (!endpoint || !model) return null;
  const url = endpoint.replace(/\/+$/, '') + '/embeddings';

  async function request(input) {
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    const payload = { model, input };
    if (dim) payload.dimensions = dim;
    const r = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeout),
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      throw new Error('embeddings ' + r.status + '：' + t.slice(0, 160));
    }
    const j = await r.json();
    const arr = (j.data || []).map(x => x && x.embedding).filter(Array.isArray);
    if (arr.length !== input.length) throw new Error('embeddings 返回条数不符（' + arr.length + '/' + input.length + '）');
    return arr;
  }

  let broken = false;
  return {
    model,
    get disabled() { return broken; },
    async embed(texts) {
      if (broken) return [];
      const out = [];
      try {
        for (let i = 0; i < texts.length; i += batch) {
          const part = texts.slice(i, i + batch).map(t => String(t || ' ').slice(0, 2000));
          out.push(...await request(part));
        }
        return out;
      } catch (e) {
        broken = true; // 一次失败就不再反复打接口（省额度、省超时）
        console.warn('[记忆] 语义向量不可用，已降级为 BM25：' + e.message);
        return [];
      }
    },
  };
}

module.exports = { cosine, createEmbedder };
