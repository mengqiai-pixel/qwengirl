'use strict';
/* 访问密码 / 会话 / 登录限速测试：正确密码、错误密码、限速、过期会话、改密码后旧会话失效。
 * 用法：node core/authtest.js
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const authkit = require('./authkit');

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
function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qwengirl-auth-')); }

console.log('访问密码 / 会话 / 登录限速测试');

console.log('\n[1] 密码加盐慢哈希');
const h1 = authkit.hashPassword('xia-2026');
const h2 = authkit.hashPassword('xia-2026');
ok('哈希格式为 scrypt$N$r$p$salt$hash', /^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(h1), h1.slice(0, 24) + '…');
ok('同一密码两次哈希不同（随机盐）', h1 !== h2);
ok('哈希里不含明文密码', !h1.includes('xia-2026'));
ok('正确密码校验通过', authkit.verifyPassword('xia-2026', h1) === true);
ok('错误密码校验失败', authkit.verifyPassword('xia-2027', h1) === false && authkit.verifyPassword('', h1) === false);
ok('损坏的哈希不会误放行', authkit.verifyPassword('xia-2026', 'scrypt$bad') === false && authkit.verifyPassword('xia-2026', '') === false);
ok('旧版明文密码仍可校验（用于迁移）', authkit.verifyPassword('old-pass', 'old-pass') === true && authkit.isHashed('old-pass') === false);
ok('旧版明文错误密码被拒', authkit.verifyPassword('old-pas', 'old-pass') === false);

console.log('\n[2] 会话令牌：随机、可撤销、可过期');
const dir = tmpDir();
const sfile = path.join(dir, 'sessions.json');
let clock = 1000000;
const store = authkit.createSessionStore({ file: sfile, ttlMs: 60 * 1000, maxSessions: 3, now: () => clock });
const t1 = store.create({ ip: '192.0.2.10', ua: 'test' });
const t2 = store.create({ ip: '192.0.2.10', ua: 'test' });
ok('令牌随机且足够长', t1 !== t2 && t1.length >= 40);
ok('新令牌可验证', !!store.verify(t1) && !!store.verify(t2));
ok('会话文件不存明文令牌', !fs.readFileSync(sfile, 'utf8').includes(t1) && fs.readFileSync(sfile, 'utf8').includes('expiresAt'));
ok('撤销单个会话后失效', store.revoke(t1) === true && store.verify(t1) === null && !!store.verify(t2));
ok('撤销不存在的令牌返回 false', store.revoke('nope') === false);
const t3 = store.create({ ip: '192.0.2.10' });
const t4 = store.create({ ip: '192.0.2.10' });
ok('会话数量有上限（最多 3 个）', store.count() === 3, 'count=' + store.count());
const store2 = authkit.createSessionStore({ file: sfile, ttlMs: 60 * 1000, now: () => clock });
ok('重启后（新实例）旧会话仍可验证', !!store2.verify(t4));
clock += 61 * 1000;
ok('过期会话验证失败', store2.verify(t4) === null);
ok('过期会话被清理', store2.count() === 0);
const t5 = store2.create({ ip: '192.0.2.10' });
store2.revokeAll();
ok('revokeAll 后全部失效', store2.verify(t5) === null && store2.count() === 0);

console.log('\n[3] 登录限速');
let t = 5000000;
const lim = authkit.createRateLimiter({ maxFails: 5, windowMs: 10 * 60 * 1000, lockMs: 5 * 60 * 1000, delayStepMs: 400, now: () => t });
ok('初始不拦截', lim.check('198.51.100.9').blocked === false);
const f1 = lim.fail('198.51.100.9');
const f2 = lim.fail('198.51.100.9');
ok('前两次失败不延迟不锁定', !f1.blocked && f1.delayMs === 0 && !f2.blocked && f2.delayMs === 0);
const f3 = lim.fail('198.51.100.9');
const f4 = lim.fail('198.51.100.9');
ok('第 3、4 次失败开始递增延迟', f3.delayMs === 400 && f4.delayMs === 800, f3.delayMs + '/' + f4.delayMs);
const f5 = lim.fail('198.51.100.9');
ok('第 5 次失败触发锁定', f5.blocked === true && f5.retryAfterSec === 300);
ok('锁定期间 check 返回 blocked', lim.check('198.51.100.9').blocked === true && lim.check('198.51.100.9').retryAfterSec > 0);
ok('其他来源不受影响', lim.check('198.51.100.8').blocked === false);
t += 301 * 1000;
ok('锁定到期后自动解除', lim.check('198.51.100.9').blocked === false);
lim.fail('198.51.100.9');
lim.success('198.51.100.9');
ok('登录成功后失败计数清零', lim.check('198.51.100.9').fails === 0);
for (let i = 0; i < 4; i++) lim.fail('198.51.100.7');
t += 11 * 60 * 1000;
ok('窗口外的旧失败会过期', lim.check('198.51.100.7').fails === 0);

console.log('\n[4] Cookie 属性与来源识别');
const ck = authkit.cookieHeader('qw_auth', 'tok123', { maxAge: 3600, secure: false });
ok('Cookie 带 HttpOnly / SameSite / Max-Age', /HttpOnly/.test(ck) && /SameSite=Lax/.test(ck) && /Max-Age=3600/.test(ck) && /Path=\//.test(ck));
ok('HTTPS 下加 Secure', /; Secure/.test(authkit.cookieHeader('qw_auth', 'tok123', { maxAge: 3600, secure: true })));
ok('HTTP 下不加 Secure', !/Secure/.test(ck));
ok('清除 Cookie 用 Max-Age=0', /Max-Age=0/.test(authkit.cookieHeader('qw_auth', '', { maxAge: 0 })));
ok('isHttps 识别 x-forwarded-proto', authkit.isHttps({ headers: { 'x-forwarded-proto': 'https' } }) === true && authkit.isHttps({ headers: {} }) === false);
ok('isHttps 识别 TLS socket', authkit.isHttps({ socket: { encrypted: true }, headers: {} }) === true);
ok('clientIp 取 x-forwarded-for 第一段并去掉 ::ffff:', authkit.clientIp({ headers: { 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }, socket: { remoteAddress: '::ffff:127.0.0.1' } }) === '203.0.113.5' && authkit.clientIp({ headers: {}, socket: { remoteAddress: '::ffff:127.0.0.1' } }) === '127.0.0.1');
ok('parseCookies 解析多个 Cookie', authkit.parseCookies({ headers: { cookie: 'a=1; qw_auth=abc%3D; b=2' } }).qw_auth === 'abc=');

console.log('\n[5] 服务端接线检查');
ok('server.js 引入 authkit', /const authkit = require\('\.\/core\/authkit'\);/.test(serverSrc));
ok('配置只保存哈希，不再保存明文密码', /accessPasswordHash: config\.accessPasswordHash \|\| ''/.test(serverSrc) && !/accessPassword: config\.accessPassword \|\| ''/.test(serverSrc));
ok('启动时把旧明文密码迁移成哈希', /if \(config\.accessPassword && !config\.accessPasswordHash\) \{[\s\S]{0,200}authkit\.hashPassword/.test(serverSrc));
ok('登录用 verifyAccessPassword 校验', /if \(!verifyAccessPassword\(pw\)\) \{/.test(serverSrc));
ok('登录失败走限速并记日志', /const st = loginLimiter\.fail\(ip\);[\s\S]{0,200}logAuth\(st\.blocked \? 'locked' : 'fail'/.test(serverSrc));
ok('限速锁定返回 429 + Retry-After', /return json\(res, 429, \{ error: '尝试次数太多/.test(serverSrc) && /res\.setHeader\('Retry-After'/.test(serverSrc));
ok('登录成功创建服务端会话并下发 Cookie', /const token = sessions\.create\(\{ ip, ua: String\(req\.headers\['user-agent'\] \|\| ''\) \}\);/.test(serverSrc) && /authkit\.cookieHeader\(AUTH_COOKIE, token, \{ maxAge: sessions\.ttlSec, secure: authkit\.isHttps\(req\) \}\)/.test(serverSrc));
ok('鉴权查服务端会话（不再用密码派生固定 token）', /function isAuthed\(req\) \{[\s\S]{0,160}return !!sessions\.verify\(tok\);/.test(serverSrc) && !/function authToken\(\)/.test(serverSrc));
ok('退出登录撤销服务端会话', /if \(p === '\/api\/logout' && req\.method === 'POST'\) \{[\s\S]{0,200}sessions\.revoke\(tok\)/.test(serverSrc));
ok('支持退出全部设备', /p === '\/api\/logout-all'[\s\S]{0,160}sessions\.revokeAll\(\)/.test(serverSrc));
ok('改密码后旧会话全部失效并给当前设备发新会话', /config\.accessPasswordHash = pw \? authkit\.hashPassword\(pw\) : '';[\s\S]{0,400}sessions\.revokeAll\(\);[\s\S]{0,300}sessions\.create\(/.test(serverSrc));
ok('hasPassword 按哈希判断', /hasPassword: hasAccessPassword\(\),/.test(serverSrc));
ok('前端有退出登录按钮', /id="btnLogout"/.test(htmlSrc) && /\/api\/logout/.test(appSrc));

console.log('\n通过 ' + pass + ' / 失败 ' + fail);
if (fail) console.log('失败项：\n  - ' + failed.join('\n  - '));
process.exit(fail ? 1 : 0);
