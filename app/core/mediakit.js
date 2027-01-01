'use strict';
/* 媒体生成（生图 / 生视频）：独立模块。
 * 聊天服务只负责下单（enqueue）和展示结果（onUpdate 回调里推送事件），
 * 队列、供应商调用、结果落盘、失败重试都在这里。
 * 任务持久化在 data/media-jobs.json（原子写入），结果文件在 data/media-<id>.<ext>。
 */

const path = require('path');
const storekit = require('./storekit');

const KINDS = ['image', 'video'];
const MAX_JOBS = 100;

function escXml(s) {
  return String(s || '').replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
}

const providers = {
  /* 本地占位：不联网，生成一张写着提示词的 SVG，用来跑通流程和测试 */
  mock: async (job, c, { dataDir }) => {
    const file = 'media-' + job.id + '.svg';
    const lines = String(job.prompt || '').slice(0, 60).match(/.{1,14}/g) || [''];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">' +
      '<rect width="512" height="512" fill="#f6efe4"/>' +
      '<rect x="24" y="24" width="464" height="464" rx="24" fill="#fffaf2" stroke="#d9c7ae" stroke-width="2"/>' +
      '<text x="256" y="150" text-anchor="middle" font-size="22" fill="#8a6a4a">' + (job.kind === 'video' ? '视频占位' : '图片占位') + '</text>' +
      lines.map((l, i) => '<text x="256" y="' + (210 + i * 34) + '" text-anchor="middle" font-size="20" fill="#3f342a">' + escXml(l) + '</text>').join('') +
      '</svg>';
    storekit.writeFileAtomic(path.join(dataDir, file), svg, { backup: false });
    return { file: '/data-image/' + file, kind: 'image', width: 512, height: 512, provider: 'mock' };
  },
  /* OpenAI 兼容接口：/images/generations（生图）、/videos/generations（生视频） */
  openai: async (job, c, { dataDir, fetchImpl }) => {
    const endpoint = String(c.endpoint || '').replace(/\/+$/, '');
    if (!endpoint) throw new Error('未配置媒体生成接口地址');
    const model = job.kind === 'video' ? (c.videoModel || '') : (c.model || 'gpt-image-1');
    if (!model) throw new Error(job.kind === 'video' ? '未配置视频模型' : '未配置生图模型');
    const url = endpoint + (job.kind === 'video' ? '/videos/generations' : '/images/generations');
    const headers = { 'Content-Type': 'application/json' };
    if (c.key) headers.Authorization = 'Bearer ' + c.key;
    const payload = job.kind === 'video' ? { model, prompt: job.prompt } : { model, prompt: job.prompt, n: 1 };
    const timeout = Number(c.timeoutMs) || 120000;
    const r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(payload), signal: AbortSignal.timeout(timeout) });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      throw new Error('媒体接口 ' + r.status + '：' + t.slice(0, 160));
    }
    const j = await r.json();
    const item = (j.data && j.data[0]) || j;
    let buf = null;
    let ext = job.kind === 'video' ? 'mp4' : 'png';
    if (item.b64_json) buf = Buffer.from(item.b64_json, 'base64');
    else if (item.url) {
      const rr = await fetchImpl(item.url, { signal: AbortSignal.timeout(timeout) });
      if (!rr.ok) throw new Error('下载生成结果失败：' + rr.status);
      buf = Buffer.from(await rr.arrayBuffer());
      const m = /\.(png|jpe?g|webp|mp4|webm|mov)(\?|$)/i.exec(item.url);
      if (m) ext = m[1].toLowerCase().replace('jpeg', 'jpg');
    }
    if (!buf || !buf.length) throw new Error('媒体接口没有返回内容');
    const file = 'media-' + job.id + '.' + ext;
    storekit.writeFileAtomic(path.join(dataDir, file), buf, { backup: false });
    return { file: '/data-image/' + file, kind: job.kind, provider: 'openai', bytes: buf.length };
  },
};

function createMediaKit({ dataDir, getConfig, onUpdate, fetchImpl } = {}) {
  const jobsFile = path.join(dataDir, 'media-jobs.json');
  const cfg = () => ((getConfig && getConfig()) || {}).media || {};
  let jobs = storekit.readJSONSafe(jobsFile, []);
  if (!Array.isArray(jobs)) jobs = [];
  let running = false;
  let currentId = '';
  const nowIso = () => new Date().toISOString();

  function save() { storekit.writeFileAtomic(jobsFile, JSON.stringify(jobs.slice(0, MAX_JOBS), null, 2)); }
  function emit(job) { try { if (onUpdate) onUpdate(job); } catch {} }
  function list() { return jobs.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))); }
  function get(id) { return jobs.find(j => j.id === id) || null; }

  function enqueue(opts = {}) {
    const kind = opts.kind === 'video' ? 'video' : 'image';
    const prompt = String(opts.prompt || '').trim().slice(0, 500);
    if (!prompt) throw new Error('缺少提示词');
    const job = {
      id: 'mj' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      kind, prompt,
      provider: String(opts.provider || cfg().provider || 'mock'),
      status: 'queued',
      deliver: opts.deliver === 'none' ? 'none' : 'chat',
      chatId: String(opts.chatId || ''),
      caption: String(opts.caption || '').slice(0, 80),
      source: opts.source === 'scene' ? 'scene' : '',
      scene: String(opts.scene || '').slice(0, 40),
      result: null, error: '', attempts: 0,
      createdAt: nowIso(), updatedAt: nowIso(),
    };
    jobs.unshift(job);
    if (jobs.length > MAX_JOBS) jobs = jobs.slice(0, MAX_JOBS);
    save();
    emit(job);
    setImmediate(() => pump());
    return job;
  }

  async function runJob(job) {
    job.status = 'running';
    job.attempts++;
    job.updatedAt = nowIso();
    save();
    emit(job);
    try {
      const c = cfg();
      const name = job.provider || c.provider || 'mock';
      const fn = providers[name];
      if (!fn) throw new Error('未知的媒体供应商：' + name);
      const result = await fn(job, c, { dataDir, fetchImpl: fetchImpl || fetch });
      if (job.status === 'cancelled') return;
      job.result = result;
      job.status = 'done';
      job.error = '';
    } catch (e) {
      if (job.status === 'cancelled') return;
      job.status = 'failed';
      job.error = String((e && e.message) || e).slice(0, 200);
    }
    job.updatedAt = nowIso();
    save();
    emit(job);
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      for (;;) {
        const job = jobs.slice().reverse().find(j => j.status === 'queued');
        if (!job) break;
        currentId = job.id;
        await runJob(job);
        currentId = '';
      }
    } finally {
      running = false;
      currentId = '';
    }
  }

  function cancel(id) {
    const j = get(id);
    if (!j) return null;
    if (j.status === 'queued' || j.status === 'running') {
      j.status = 'cancelled';
      j.updatedAt = nowIso();
      save();
      emit(j);
    }
    return j;
  }

  function retry(id) {
    const j = get(id);
    if (!j || j.status !== 'failed') return null;
    j.status = 'queued';
    j.error = '';
    j.updatedAt = nowIso();
    save();
    emit(j);
    setImmediate(() => pump());
    return j;
  }

  function clear() {
    jobs = jobs.filter(j => j.status === 'queued' || j.status === 'running');
    save();
    return jobs.length;
  }

  return {
    enqueue, get, list, cancel, retry, clear, pump, providers,
    get running() { return currentId; },
  };
}

module.exports = { createMediaKit, KINDS, providers };
