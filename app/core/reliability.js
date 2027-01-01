'use strict';
/* 数据可靠性与媒体模块测试：原子写入、损坏回退、备份轮换、恢复演练、媒体任务队列。
 * 用法：node core/reliability.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const storekit = require('./storekit');
const mediakit = require('./mediakit');
const zipkit = require('./zipkit');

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
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qwengirl-rel-')); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('数据可靠性与媒体模块测试');

  console.log('\n[1] 原子写入');
  const dir = tmpDir();
  const f = path.join(dir, 'state.json');
  storekit.writeFileAtomic(f, JSON.stringify({ a: 1 }));
  ok('写入后内容正确', JSON.parse(fs.readFileSync(f, 'utf8')).a === 1);
  storekit.writeFileAtomic(f, JSON.stringify({ a: 2 }));
  ok('覆盖后保留上一版 .bak', JSON.parse(fs.readFileSync(f + '.bak', 'utf8')).a === 1 && JSON.parse(fs.readFileSync(f, 'utf8')).a === 2);
  ok('没有残留临时文件', fs.readdirSync(dir).every(n => !/\.tmp-/.test(n)));
  fs.writeFileSync(f + '.tmp-99999-abc', '{"a":');
  ok('残留临时文件不影响读取', JSON.parse(fs.readFileSync(f, 'utf8')).a === 2);
  fs.unlinkSync(f + '.tmp-99999-abc');

  console.log('\n[2] 损坏回退');
  fs.writeFileSync(f, '{"a": 2');
  const recovered = storekit.readJSONSafe(f, { a: 0 });
  ok('主文件损坏时从 .bak 回退', recovered.a === 1);
  ok('回退后主文件被修好', JSON.parse(fs.readFileSync(f, 'utf8')).a === 1);
  fs.writeFileSync(f, '');
  ok('空文件也回退', storekit.readJSONSafe(f, { a: 0 }).a === 1);
  fs.unlinkSync(f); fs.unlinkSync(f + '.bak');
  ok('主文件和 .bak 都没有时用兜底值', storekit.readJSONSafe(f, { a: 9 }).a === 9);

  console.log('\n[3] 备份轮换');
  const dataDir = tmpDir();
  fs.mkdirSync(path.join(dataDir, 'characters', 'zhixia'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'config.json'), JSON.stringify({ api: { model: 'm' } }));
  fs.writeFileSync(path.join(dataDir, 'characters', 'zhixia', 'chat.json'), JSON.stringify([{ role: 'user', text: '你好' }]));
  fs.writeFileSync(path.join(dataDir, 'big.mp4'), Buffer.alloc(1024 * 64, 1));
  fs.mkdirSync(path.join(dataDir, 'tts-clips'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'tts-clips', 'a.mp3'), Buffer.alloc(1024, 2));
  for (let i = 0; i < 15; i++) storekit.snapshotDir(dataDir, { keep: 5, label: 't' + i });
  const backups = storekit.listBackups(path.join(dataDir, 'backups'));
  ok('只保留最近 5 份', backups.length === 5, 'count=' + backups.length);
  ok('最新一份排在最前', backups[0].name.includes('t14'));
  const entries = zipkit.extract(fs.readFileSync(path.join(dataDir, 'backups', backups[0].name)));
  const names = entries.map(e => e.name);
  ok('快照包含状态 JSON 与角色数据', names.includes('config.json') && names.includes('characters/zhixia/chat.json'));
  ok('快照不包含大媒体与语音目录', !names.some(n => n.endsWith('.mp4') || n.startsWith('tts-clips/')));

  console.log('\n[4] 恢复演练');
  fs.writeFileSync(path.join(dataDir, 'characters', 'zhixia', 'chat.json'), '{"broken":');
  const v1 = storekit.verifyDir(dataDir);
  ok('校验能发现损坏文件', !v1.ok && v1.bad.some(b => b.file.includes('chat.json')));
  const r = storekit.restoreBackup(path.join(dataDir, 'backups', backups[0].name), dataDir);
  ok('恢复写回文件', r.restored >= 2, 'restored=' + r.restored);
  const v2 = storekit.verifyDir(dataDir);
  ok('恢复后校验通过', v2.ok);
  ok('恢复后内容回到备份时', JSON.parse(fs.readFileSync(path.join(dataDir, 'characters', 'zhixia', 'chat.json'), 'utf8'))[0].text === '你好');
  const badZip = path.join(dataDir, 'bad.zip');
  fs.writeFileSync(badZip, zipkit.create([{ name: 'x.json', data: Buffer.from('{bad') }]));
  let threw = false;
  try { storekit.restoreBackup(badZip, dataDir); } catch { threw = true; }
  ok('损坏的备份包会被拒绝', threw);

  console.log('\n[5] 媒体生成模块（mock 供应商）');
  const mdir = tmpDir();
  const events = [];
  const mk = mediakit.createMediaKit({ dataDir: mdir, getConfig: () => ({ media: { provider: 'mock' } }), onUpdate: (j) => events.push(j.status) });
  const job = mk.enqueue({ kind: 'image', prompt: '雨天的咖啡店窗边', deliver: 'none' });
  ok('下单后进入队列', job.status === 'queued' && mk.get(job.id) === job);
  await sleep(300);
  const done = mk.get(job.id);
  ok('任务完成并产出文件', done.status === 'done' && done.result && done.result.file && fs.existsSync(path.join(mdir, path.basename(done.result.file))));
  ok('状态变化有回调', events.includes('running') && events.includes('done'));
  const persisted = JSON.parse(fs.readFileSync(path.join(mdir, 'media-jobs.json'), 'utf8'));
  ok('任务持久化到 media-jobs.json', persisted.length === 1 && persisted[0].id === job.id);
  const mk2 = mediakit.createMediaKit({ dataDir: mdir, getConfig: () => ({ media: { provider: 'nope' } }), onUpdate: () => {} });
  const bad = mk2.enqueue({ kind: 'image', prompt: 'x', deliver: 'none' });
  await sleep(200);
  ok('未知供应商会失败并记录错误', mk2.get(bad.id).status === 'failed' && /未知的媒体供应商/.test(mk2.get(bad.id).error));
  const retried = mk2.retry(bad.id);
  ok('失败任务可以重试', retried && retried.status === 'queued');
  await sleep(200);
  ok('重试后仍失败（供应商没变）', mk2.get(bad.id).status === 'failed' && mk2.get(bad.id).attempts === 2);
  const mk3 = mediakit.createMediaKit({ dataDir: mdir, getConfig: () => ({ media: { provider: 'mock' } }), onUpdate: () => {} });
  const c1 = mk3.enqueue({ kind: 'image', prompt: 'a', deliver: 'none' });
  const c2 = mk3.enqueue({ kind: 'image', prompt: 'b', deliver: 'none' });
  mk3.cancel(c2.id);
  await sleep(300);
  ok('取消排队中的任务', mk3.get(c2.id).status === 'cancelled' && mk3.get(c1.id).status === 'done');
  let emptyErr = false;
  try { mk3.enqueue({ prompt: '  ' }); } catch { emptyErr = true; }
  ok('空提示词被拒绝', emptyErr);
  mk3.clear();
  ok('清理已完成任务', mk3.list().length === 0);

  console.log('\n[6] 服务端接线检查');
  ok('server.js 用 storekit 做读写', /function readJSONFile\(file, fallback\) \{\s*return storekit\.readJSONSafe\(file, fallback\);/.test(serverSrc) && /function writeJSONFile\(file, val\) \{\s*storekit\.writeFileAtomic\(file, JSON\.stringify\(val, null, 2\)\);/.test(serverSrc));
  ok('媒体模块独立于 server.js', /const media = mediakit\.createMediaKit\(/.test(serverSrc) && fs.existsSync(path.join(ROOT, 'core', 'mediakit.js')));
  ok('媒体路由存在', ['/api/media/generate', '/api/media/jobs', '/api/media/cancel', '/api/media/retry'].every(x => serverSrc.includes(x)));
  ok('备份路由存在', ['/api/backups', '/api/backups/create', '/api/backups/restore', '/api/backups/verify'].every(x => serverSrc.includes(x)));
  ok('启动时自动备份 + 每 6 小时轮换', /storekit\.snapshotDir\(DATA, \{ keep: 12, label: 'auto' \}\)/.test(serverSrc) && /6 \* 3600 \* 1000/.test(serverSrc));
  ok('媒体任务完成后推送到聊天', /const text = job\.caption \|\| \(job\.kind === 'video' \? '（视频做好了）' : '（画好了）'\);/.test(serverSrc) && /pushMsg\('assistant', text, \{ video: job\.result\.file/.test(serverSrc) && /pushMsg\('assistant', text, \{ image: job\.result\.file/.test(serverSrc));
  ok('前端有生图按钮与视频消息渲染', /id="btnMediaGen"/.test(htmlSrc) && /video class="msg-img"/.test(appSrc));
  ok('前端有自动备份按钮', /id="btnBackupNow"/.test(htmlSrc) && /id="btnBackupRestore"/.test(htmlSrc) && /\/api\/backups\/create/.test(appSrc));

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  if (fail) console.log('失败项：\n  - ' + failed.join('\n  - '));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('可靠性测试异常：', e); process.exit(1); });
