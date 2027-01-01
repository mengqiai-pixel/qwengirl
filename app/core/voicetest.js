'use strict';
/* 语音链路测试：主链路、备用链路、全部失败、超时、重试上限、熔断、缓存命中、克隆声音不可用、日志脱敏。
 * 用法：node core/voicetest.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const voicekit = require('./voicekit');
const asrkit = require('./asrkit');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const serverSrc = read('server.js');
const appSrc = read('public/app.js');
const htmlSrc = read('public/index.html');

let pass = 0;
let fail = 0;
const failed = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; failed.push(name); console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qwengirl-voice-')); }
const AUDIO = Buffer.alloc(1200, 7);

function makePipeline(overrides = {}, opts = {}) {
  const dir = tmpDir();
  const calls = [];
  const mk = (name, behavior) => ({
    fn: async (text, o) => { calls.push({ name, text, voice: o.voice }); return behavior(text, o); },
    timeoutMs: opts.timeoutMs || 200,
    retries: 0,
    mime: name === 'gpt-sovits' ? 'audio/wav' : 'audio/mpeg',
  });
  const providers = Object.assign({
    edge: mk('edge', () => AUDIO),
    baidu: mk('baidu', () => AUDIO),
    google: mk('google', () => AUDIO),
    'gpt-sovits': mk('gpt-sovits', () => AUDIO),
  }, overrides);
  const pipeline = voicekit.createVoicePipeline({
    providers,
    cacheDir: path.join(dir, 'cache'),
    cacheIndex: path.join(dir, 'cache.json'),
    logFile: path.join(dir, 'log.json'),
    breaker: { threshold: 3, cooldownMs: 60000 },
    now: opts.now || (() => Date.now()),
  });
  return { pipeline, calls, dir };
}

(async () => {
  console.log('语音链路测试');

  console.log('\n[1] 主链路');
  {
    const { pipeline, calls } = makePipeline();
    const r = await pipeline.synthesize('你来了。靠窗那个位置我留着。', { voice: 'zh-CN-XiaoxiaoNeural', rate: '+8%', pitch: '+0Hz' });
    ok('主链路成功返回音频', r.audio.length === 1200 && r.provider === 'edge' && r.cached === false);
    ok('主链路成功不调用备用供应商', calls.length === 1 && calls[0].name === 'edge');
  }

  console.log('\n[2] 备用链路');
  {
    const { pipeline, calls } = makePipeline({
      edge: { fn: async () => { throw new Error('edge 连接失败'); }, timeoutMs: 200, retries: 0, mime: 'audio/mpeg' },
    });
    const r = await pipeline.synthesize('今天店里人不多。', { voice: 'zh-CN-XiaoxiaoNeural' });
    ok('主链路失败后自动降级到备用', r.provider === 'baidu' && r.audio.length === 1200);
    ok('尝试记录包含失败与成功', r.attempts.length === 2 && r.attempts[0].provider === 'edge' && r.attempts[0].ok === false && r.attempts[1].provider === 'baidu' && r.attempts[1].ok === true);
    ok('备用成功时不再调用更后面的供应商', !calls.some(c => c.name === 'google'));
  }

  console.log('\n[3] 全部失败 → 只发文字');
  {
    const boom = { fn: async () => { throw new Error('挂了'); }, timeoutMs: 200, retries: 0, mime: 'audio/mpeg' };
    const { pipeline } = makePipeline({ edge: boom, baidu: boom, google: boom });
    let err = null;
    try { await pipeline.synthesize('晚安。', { voice: 'zh-CN-XiaoxiaoNeural' }); } catch (e) { err = e; }
    ok('全部失败时抛出 textOnly 错误', !!err && err.textOnly === true && /只显示文字/.test(err.message));
    ok('错误里带每个供应商的尝试记录', err.attempts.length === 3 && err.attempts.every(a => a.ok === false));
    const log = pipeline.log();
    ok('日志记录全部失败', log[0].provider === 'all' && log[0].ok === false);
  }

  console.log('\n[4] 超时');
  {
    const { pipeline, calls } = makePipeline({
      edge: { fn: () => new Promise(() => {}), timeoutMs: 60, retries: 0, mime: 'audio/mpeg' },
    });
    const t0 = Date.now();
    const r = await pipeline.synthesize('超时测试', { voice: 'zh-CN-XiaoxiaoNeural' });
    const ms = Date.now() - t0;
    ok('主链路超时后自动降级', r.provider === 'baidu' && ms < 1500, 'ms=' + ms);
    ok('超时原因写进尝试记录', /超时/.test(r.attempts[0].error || ''));
    ok('超时后备用链路正常调用', calls.some(c => c.name === 'baidu'));
  }

  console.log('\n[5] 重试上限与熔断');
  {
    let clock = 1000000;
    let edgeCalls = 0;
    const { pipeline } = makePipeline({
      edge: { fn: async () => { edgeCalls++; throw new Error('edge 失败'); }, timeoutMs: 200, retries: 1, mime: 'audio/mpeg' },
    }, { now: () => clock });
    await pipeline.synthesize('第一次', { voice: 'zh-CN-XiaoxiaoNeural' });
    ok('单次请求内重试上限生效（1 次重试 = 共 2 次）', edgeCalls === 2, 'calls=' + edgeCalls);
    await pipeline.synthesize('第二次', { voice: 'zh-CN-XiaoxiaoNeural' });
    await pipeline.synthesize('第三次', { voice: 'zh-CN-XiaoxiaoNeural' });
    const snap = pipeline.breakers().find(p => p.name === 'edge');
    ok('连续失败 3 次后熔断', !!snap && snap.open === true && snap.retryAfterSec > 0, JSON.stringify(snap));
    const before = edgeCalls;
    const r = await pipeline.synthesize('熔断期间', { voice: 'zh-CN-XiaoxiaoNeural' });
    ok('熔断期间跳过该供应商，直接走备用', edgeCalls === before && r.provider === 'baidu' && r.attempts[0].skipped && /熔断/.test(r.attempts[0].skipped));
    clock += 61000;
    const r2 = await pipeline.synthesize('冷却后', { voice: 'zh-CN-XiaoxiaoNeural' });
    ok('冷却期过后重新尝试该供应商', edgeCalls > before && r2.attempts[0].provider === 'edge' && !r2.attempts[0].skipped);
  }

  console.log('\n[6] 缓存命中');
  {
    const { pipeline, calls } = makePipeline();
    const a = await pipeline.synthesize('缓存测试文本', { voice: 'zh-CN-XiaoxiaoNeural', rate: '+8%', pitch: '+0Hz' });
    const b = await pipeline.synthesize('缓存测试文本', { voice: 'zh-CN-XiaoxiaoNeural', rate: '+8%', pitch: '+0Hz' });
    ok('相同文本/声音/语速第二次命中缓存', a.cached === false && b.cached === true && b.provider === a.provider && b.audio.equals(a.audio));
    ok('缓存命中不再调用供应商', calls.length === 1, 'calls=' + calls.length);
    const c = await pipeline.synthesize('缓存测试文本', { voice: 'zh-CN-XiaoxiaoNeural', rate: '+20%', pitch: '+0Hz' });
    ok('语速不同不命中缓存', c.cached === false && calls.length === 2);
    const d = await pipeline.synthesize('缓存测试文本', { voice: 'zh-CN-XiaoyiNeural', rate: '+8%', pitch: '+0Hz' });
    ok('声音不同不命中缓存', d.cached === false && calls.length === 3);
    ok('缓存统计正确', pipeline.cacheStats().entries === 3 && pipeline.cacheStats().bytes > 0);
  }

  console.log('\n[7] 克隆声音不可用（GPT-SoVITS 仅本地）');
  {
    const { pipeline, calls } = makePipeline({
      'gpt-sovits': { fn: async () => { throw new Error('不该被调用'); }, timeoutMs: 200, retries: 0, mime: 'audio/wav', available: () => false },
    });
    const r = await pipeline.synthesize('克隆声音测试', { voice: 'custom:abc123', rate: '-10%', pitch: '-12Hz' });
    ok('克隆引擎不可用时跳过并降级到 Edge', r.provider === 'edge' && r.attempts[0].provider === 'gpt-sovits' && r.attempts[0].skipped === '不可用');
    ok('降级到 Edge 时用合法默认声音（不是 custom: 前缀）', calls[0].name === 'edge' && calls[0].voice === 'zh-CN-XiaoxiaoNeural', calls[0].voice);
    ok('克隆声音链路顺序正确', JSON.stringify(pipeline.chainFor('custom:abc123')) === JSON.stringify(['gpt-sovits', 'edge', 'baidu', 'google']));
    ok('Edge 声音链路顺序正确', JSON.stringify(pipeline.chainFor('zh-CN-XiaoxiaoNeural')) === JSON.stringify(['edge', 'baidu', 'google']));
  }

  console.log('\n[8] 日志脱敏');
  {
    const { pipeline, dir } = makePipeline();
    const secretText = '这是一段很私人的对话内容不应该出现在日志里';
    await pipeline.synthesize(secretText, { voice: 'zh-CN-XiaoxiaoNeural' });
    const log = pipeline.log();
    const raw = fs.readFileSync(path.join(dir, 'log.json'), 'utf8');
    ok('日志记录供应商、耗时、结果、字数', log[0].provider === 'edge' && typeof log[0].ms === 'number' && log[0].ok === true && log[0].chars === secretText.length);
    ok('日志不记录完整文本内容', !raw.includes(secretText) && !raw.includes('私人的对话'));
    ok('日志不记录密钥字段', !/key|token|secret/i.test(raw));
  }

  console.log('\n[9] 服务端与前端接线检查');
  ok('server.js 引入 voicekit 并创建链路', /const voicekit = require\('\.\/core\/voicekit'\);/.test(serverSrc) && /const voicePipeline = voicekit\.createVoicePipeline\(/.test(serverSrc));
  ok('主链路/备用链路/克隆仅本地配置在 server.js', /edge: \{ fn: \(text, o\) => edgeTTS\(text, o\), timeoutMs: 20000, retries: 1/.test(serverSrc) && /'gpt-sovits': \{[\s\S]{0,160}available: \(\) => fs\.existsSync\(ENGINE_PY\)/.test(serverSrc));
  ok('/api/tts 返回供应商与缓存头，失败返回 textOnly', /'X-TTS-Provider': out\.provider, 'X-TTS-Cached': out\.cached \? '1' : '0'/.test(serverSrc) && /textOnly: true/.test(serverSrc) && /X-TTS-Fallback/.test(serverSrc));
  ok('/api/tts/status 暴露熔断/缓存/日志', /p === '\/api\/tts\/status'/.test(serverSrc) && /voicePipeline\.breakers\(\), cache: voicePipeline\.cacheStats\(\), log: voicePipeline\.log\(\)/.test(serverSrc));
  ok('/api/tts/voices 返回当前链路', /chain: voicePipeline\.chainFor\(config\.tts\.voice\)/.test(serverSrc));
  ok('前端有 toast 与语音不可用节流提示', /function showToast\(text\)/.test(appSrc) && /function ttsUnavailableToast\(\)/.test(appSrc) && /ttsUnavailableToast\(\)/.test(appSrc));
  ok('前端语音失败时回退浏览器朗读，再不行只显示文字', /if \(!speakLocal\(text\)\) ttsUnavailableToast\(\);/.test(appSrc));
  ok('前端语音输入有权限/网络/无麦克风等错误提示', /MIC_ERRORS/.test(appSrc) && /not-allowed/.test(appSrc) && /audio-capture/.test(appSrc) && /'network'/.test(appSrc) && /onnomatch/.test(appSrc));
  ok('语音输入按钮始终可见（不支持时给提示而不是隐藏）', /id="btnMic" title="语音输入">🎤/.test(htmlSrc) && !/id="btnMic"[^>]*hidden/.test(htmlSrc) && /\$\('btnMic'\)\.hidden = false;/.test(appSrc));
  ok('WebView 语音输入走原生桥（SpeechRecognizer）', /ZhixiaNative/.test(appSrc) && /onNativeVoiceResult/.test(appSrc) && /onNativeVoiceError/.test(appSrc) && /onNativeVoiceStart/.test(appSrc) && /startVoiceInput/.test(appSrc) && /'unavailable'/.test(appSrc));
  ok('原生桥优先于浏览器识别，且无响应时有超时提示', /if \(NATIVE_VOICE\) \{/.test(appSrc) && /语音输入没有响应，请直接用文字输入/.test(appSrc) && /onNativeVoiceStart = \(\) =>/.test(appSrc));
  ok('原生桥握手与旧版 App 诊断提示', /window\.ZhixiaNative\.ping\(\) === 'zhixia-bridge'/.test(appSrc) && /当前 App 版本过旧，请安装新版 APK/.test(appSrc) && /桥接无响应/.test(appSrc) && /浏览器识别无响应/.test(appSrc) && /function renderClientInfo\(/.test(appSrc) && /id="clientInfo"/.test(htmlSrc));
  ok('原生录音兜底（AudioRecord 桥）与降级链', /RECORD_BRIDGE/.test(appSrc) && /function startNativeRecord\(/.test(appSrc) && /function stopNativeRecord\(/.test(appSrc) && /window\.onNativeRecDone = /.test(appSrc) && /window\.onNativeRecError = /.test(appSrc) && /window\.ZhixiaNative\.startRecord\(\)/.test(appSrc) && /原生录音可用/.test(appSrc));
  ok('断网发送保护与自动恢复', /function isNetError\(/.test(appSrc) && /function checkRecovered\(/.test(appSrc) && /setInterval\(checkRecovered, 4000\)/.test(appSrc) && /if \(isNetError\(err\)\)/.test(appSrc) && /if \(!input\.value\.trim\(\)\) input\.value = t;/.test(appSrc));
  ok('前端断网提示条与恢复逻辑', /id="offlineBar"/.test(htmlSrc) && /function setOffline\(/.test(appSrc) && /addEventListener\('offline'/.test(appSrc) && /addEventListener\('online'/.test(appSrc) && /网络已断开，恢复后再发送/.test(appSrc));
  const androidDir = path.join(ROOT, '..', 'android');
  const mainPath = path.join(androidDir, 'java', 'com', 'qwengirl', 'zhixia', 'MainActivity.java');
  if (fs.existsSync(mainPath)) {
    const mainSrc = fs.readFileSync(mainPath, 'utf8');
    ok('安卓原生语音桥：JS 接口 + SpeechRecognizer + 权限', /addJavascriptInterface\(new VoiceBridge\(this\), "ZhixiaNative"\)/.test(mainSrc) && /public static final class VoiceBridge/.test(mainSrc) && /public String ping\(\)/.test(mainSrc) && /zhixia-bridge/.test(mainSrc) && /public boolean voiceReady\(\)/.test(mainSrc) && /SpeechRecognizer\.createSpeechRecognizer/.test(mainSrc) && /RECORD_AUDIO/.test(mainSrc) && /onNativeVoiceResult/.test(mainSrc) && /onNativeVoiceError/.test(mainSrc) && /onNativeVoiceStart/.test(mainSrc));
    ok('安卓原生录音兜底：AudioRecord + base64 回传', /public void startRecord\(\)/.test(mainSrc) && /public void stopRecord\(\)/.test(mainSrc) && /new AudioRecord\(/.test(mainSrc) && /onNativeRecStart/.test(mainSrc) && /onNativeRecDone/.test(mainSrc) && /onNativeRecError/.test(mainSrc) && /Base64\.encodeToString/.test(mainSrc) && /pendingRecordStart/.test(mainSrc));
    ok('安卓离线提示与恢复：离线覆盖层 + 网络回调 + 重试', /buildOfflineView\(\)/.test(mainSrc) && /registerDefaultNetworkCallback/.test(mainSrc) && /showOffline\("网络已断开，恢复后会自动重连"\)/.test(mainSrc) && /retryLoad\(\)/.test(mainSrc));
    ok('安卓清单声明语音识别服务查询', /android\.speech\.RecognitionService/.test(fs.readFileSync(path.join(androidDir, 'AndroidManifest.xml'), 'utf8')));
  }

  console.log('\n[10] 语音识别（录音上传 /api/asr）');
  {
    const raw = '{"result":[]}\n{"result":[{"alternative":[{"transcript":"低置信度","confidence":0.3}],"final":true}],"result_index":0}\n{"result":[{"alternative":[{"transcript":"今天天气真不错","confidence":0.91}],"final":true}],"result_index":0}\n';
    const parsed = asrkit.parseResponse(raw);
    ok('解析响应取置信度最高的文字', parsed.text === '今天天气真不错' && Math.abs(parsed.confidence - 0.91) < 1e-6);
    ok('解析空响应返回空文字', asrkit.parseResponse('{"result":[]}\n').text === '' && asrkit.parseResponse('').text === '');
    const calls = [];
    const asr = asrkit.createAsr({
      key: 'TESTKEY',
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200, text: async () => raw };
      },
    });
    const pcm = Buffer.alloc(3200, 1);
    const out = await asr.recognize(pcm, { rate: 16000, lang: 'zh-CN' });
    ok('识别请求地址与请求头正确', calls.length === 1 && /speech-api\/v2\/recognize\?output=json&lang=zh-CN&key=TESTKEY/.test(calls[0].url) && calls[0].init.headers['Content-Type'] === 'audio/l16; rate=16000' && calls[0].init.method === 'POST');
    ok('识别请求体是 PCM 原始字节', Buffer.isBuffer(calls[0].init.body) && calls[0].init.body.length === 3200);
    ok('识别返回文字与置信度', out.text === '今天天气真不错' && out.confidence > 0.9);
    let shortErr = '';
    try { await asr.recognize(Buffer.alloc(100)); } catch (e) { shortErr = e.message; }
    ok('录音太短会被拒绝', /录音太短/.test(shortErr));
    let noSpeech = '';
    try {
      const emptyAsr = asrkit.createAsr({ fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{"result":[]}\n' }) });
      await emptyAsr.recognize(Buffer.alloc(3200));
    } catch (e) { noSpeech = e.message; }
    ok('识别结果为空时报没听清', /没听清/.test(noSpeech));
    let httpErr = '';
    try {
      const badAsr = asrkit.createAsr({ fetchImpl: async () => ({ ok: false, status: 503, text: async () => '' }) });
      await badAsr.recognize(Buffer.alloc(3200));
    } catch (e) { httpErr = e.message; }
    ok('识别接口非 200 时报错', /503/.test(httpErr));
    ok('server.js 接入 /api/asr', /const asrkit = require\('\.\/core\/asrkit'\);/.test(serverSrc) && /const asr = asrkit\.createAsr\(/.test(serverSrc) && /p === '\/api\/asr' && req\.method === 'POST'/.test(serverSrc) && /asr\.recognize\(pcm, \{ rate: Number\(d\.rate\) \|\| 16000/.test(serverSrc));
    ok('前端有录音上传识别与降级链', /function encodePcm16\(/.test(appSrc) && /async function startWebAsr\(/.test(appSrc) && /function stopWebAsr\(/.test(appSrc) && /fetch\('\/api\/asr'/.test(appSrc) && /VOICE_FALLBACK_CODES/.test(appSrc) && /CAN_WEB_ASR/.test(appSrc));
  }

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  if (fail) console.log('失败项：\n  - ' + failed.join('\n  - '));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('语音测试异常：', e); process.exit(1); });
