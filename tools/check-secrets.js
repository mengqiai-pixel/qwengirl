'use strict';
/* 公开仓库敏感信息扫描：node tools/check-secrets.js [--history]
 * 扫工作区所有文本文件；--history 额外扫 git 历史里的 diff。
 * 发现可疑内容时退出码 1，并打印 文件:行号 与命中类型（值会打码）。
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SELF = path.relative(ROOT, __filename).replace(/\\/g, '/');

const IP_RE = /(?<![\d.\-])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
const PLACEHOLDER_RE = /your-server|example\.com|your-server-ip|<[a-z][a-z-]*>/i;
function publicIp(line) {
  if (/Mozilla\/5\.0|Chrome\/|Edg\/|jdk-|Version\//.test(line)) return null;
  for (const m of line.matchAll(IP_RE)) {
    const parts = m[0].split('.').map(Number);
    if (parts.some(n => n > 255)) continue;
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) continue;
    if (parts[0] === 192 && parts[1] === 168) continue;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) continue;
    if (parts[0] === 192 && parts[1] === 0 && parts[2] === 2) continue;
    if (parts[0] === 198 && parts[1] === 51 && parts[2] === 100) continue;
    if (parts[0] === 203 && parts[1] === 0 && parts[2] === 113) continue;
    return m[0];
  }
  return null;
}

const RULES = [
  ['公网 IP', publicIp],
  ['隧道/沙箱域名', /\b(?:[a-z0-9-]+\.)*(?:altare\.global|altare\.gg|trycloudflare\.com|ngrok(?:-free)?\.(?:app|io)|loca\.lt)\b/i],
  ['SSH 连接命令', /\bssh\s+(?:-\S+\s+)*\S*@|\bscp\s+-P\s+\d+|\broot@[a-z0-9.-]+/i],
  ['本机绝对路径', /(?:^|[^A-Za-z0-9_])(?:[A-Za-z]:[\\/]Users[\\/]|\/root\/|\/home\/[a-z0-9_-]+\/|~\/\.capy|\$HOME\/\.capy)/],
  ['私钥', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/],
  ['API Key 字面量', /\bsk-[A-Za-z0-9_-]{16,}\b|\b(?:api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*['"][A-Za-z0-9_\-]{12,}['"]/i],
  ['Google API Key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['硬编码 Key/Token 字面量', /\b[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET)\s*[:=]\s*['"][A-Za-z0-9_+/=\-]{20,}['"]/],
  ['密码字面量', /\b(?:accessPassword|password|passwd|pwd)\s*[:=]\s*['"][^'"\s]{4,}['"]/i],
];

/* 明确属于公开资料、不是私人凭证的值（命中这些值不算泄露；其它同类 key 仍会被拦） */
const PUBLIC_VALUES = [
  'AIzaSyBOti4mM-6x9WDnZIjIeyEU21OpBXqWBgw', // Chromium 开源自带的公开 speech-api 演示 key（Chrome 内置、speech_recognition 默认值）
  '6A5AA1D4EAFF4E9FB37E23D68491D6F4', // Edge 神经语音的公开 Trusted Client Token（Edge 客户端内置，edge-tts 等开源库通用，不是账号凭证）
];
function isPublicValue(hit) {
  return PUBLIC_VALUES.some(v => hit && hit.includes(v));
}

function mask(s) {
  return s.length <= 6 ? '***' : s.slice(0, 3) + '***' + s.slice(-2);
}

function matchRule(rule, line) {
  if (typeof rule === 'function') return rule(line);
  const m = rule.exec(line);
  return m ? m[0] : null;
}

function scanText(text, label, findings) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length > 4000) continue;
    if (PLACEHOLDER_RE.test(line)) continue;
    for (const [name, rule] of RULES) {
      const hit = matchRule(rule, line);
      if (hit && !isPublicValue(hit)) findings.push({ label, line: i + 1, rule: name, hit: mask(hit) });
    }
  }
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    if (name === '.git' || name === 'node_modules') continue;
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (st.isFile()) out.push(p);
  }
}

function scanTree(findings) {
  const files = [];
  walk(ROOT, files);
  for (const f of files) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/');
    if (rel === SELF) continue;
    const buf = fs.readFileSync(f);
    if (buf.includes(0)) continue;
    if (/\.(png|jpe?g|webp|gif|ico|apk|zip|mp3|mp4|wav|ogg|woff2?|ttf)$/i.test(rel)) continue;
    scanText(buf.toString('utf8'), rel, findings);
  }
}

function scanHistory(findings) {
  let diff = '';
  try { diff = execSync('git log -p --all --no-color', { cwd: ROOT, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' }); }
  catch (e) { console.error('读取 git 历史失败：' + e.message); return; }
  let commit = '';
  let file = '';
  let lineNo = 0;
  for (const line of diff.split(/\r?\n/)) {
    const cm = /^commit ([0-9a-f]{7,40})/.exec(line);
    if (cm) { commit = cm[1].slice(0, 7); file = ''; lineNo = 0; continue; }
    const fm = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fm) { file = fm[1]; lineNo = 0; continue; }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      lineNo++;
      const body = line.slice(1);
      if (body.length > 4000 || PLACEHOLDER_RE.test(body)) continue;
      for (const [name, rule] of RULES) {
        const hit = matchRule(rule, body);
        if (hit && !isPublicValue(hit)) findings.push({ label: 'history ' + commit + ' ' + (file || '?'), line: lineNo, rule: name, hit: mask(hit) });
      }
    }
  }
}

const findings = [];
scanTree(findings);
if (process.argv.includes('--history')) scanHistory(findings);

if (!findings.length) {
  console.log('✓ 未发现敏感信息（' + (process.argv.includes('--history') ? '工作区 + git 历史' : '工作区') + '）');
  process.exit(0);
}
console.log('发现 ' + findings.length + ' 处可疑内容：');
for (const f of findings.slice(0, 80)) console.log('  ' + f.label + ':' + f.line + '  [' + f.rule + ']  ' + f.hit);
if (findings.length > 80) console.log('  … 还有 ' + (findings.length - 80) + ' 处');
process.exit(1);
