'use strict';
/* 语音识别（ASR）：把 16k 单声道 16-bit PCM 交给识别接口，返回文字。
 * 默认用 Google speech-api v2（无需用户配置密钥），失败时抛错由调用方降级。
 *
 * 注意：下面的 DEFAULT_KEY 不是私人密钥，是 Chromium 开源项目里公开的 speech-api 演示 key
 * （Chrome 自带、开源项目 speech_recognition 也默认用它，公开多年；Google 随时可能停用）。
 * 它只能访问这个公开识别端点，不代表任何账号权限；想用自己的 key 用 ASR_KEY 环境变量
 * 或 config.asr.key 覆盖。tools/check-secrets.js 对这个公开 key 做了白名单，其它 AIza… 仍会被拦。
 */

const DEFAULT_URL = 'https://www.google.com/speech-api/v2/recognize';
const DEFAULT_KEY = 'AIzaSyBOti4mM-6x9WDnZIjIeyEU21OpBXqWBgw';

/* 响应是按行分隔的多个 JSON 对象；取置信度最高的 transcript */
function parseResponse(raw) {
  const lines = String(raw || '').split('\n').map(s => s.trim()).filter(Boolean);
  let best = { text: '', confidence: 0 };
  for (const line of lines) {
    let j;
    try { j = JSON.parse(line); } catch { continue; }
    const results = Array.isArray(j && j.result) ? j.result : [];
    for (const r of results) {
      const alts = Array.isArray(r && r.alternative) ? r.alternative : [];
      for (const a of alts) {
        const t = String((a && a.transcript) || '').trim();
        const c = typeof (a && a.confidence) === 'number' ? a.confidence : 0;
        if (t && (!best.text || c > best.confidence)) best = { text: t, confidence: c };
      }
    }
  }
  return best;
}

function createAsr({ url = DEFAULT_URL, key = DEFAULT_KEY, lang = 'zh-CN', timeoutMs = 20000, fetchImpl = null } = {}) {
  const doFetch = fetchImpl || ((...a) => fetch(...a));
  async function recognize(pcm, opts = {}) {
    const buf = Buffer.isBuffer(pcm) ? pcm : Buffer.from(pcm || []);
    if (buf.length < 1600) throw new Error('录音太短');
    const rate = Number(opts.rate) || 16000;
    const u = `${url}?output=json&lang=${encodeURIComponent(opts.lang || lang)}&key=${encodeURIComponent(key)}`;
    const r = await doFetch(u, {
      method: 'POST',
      headers: { 'Content-Type': 'audio/l16; rate=' + rate },
      body: buf,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error('识别接口 ' + r.status);
    const out = parseResponse(await r.text());
    if (!out.text) throw new Error('没听清');
    return out;
  }
  return { recognize };
}

module.exports = { createAsr, parseResponse, DEFAULT_URL, DEFAULT_KEY };
