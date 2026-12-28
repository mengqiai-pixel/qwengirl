'use strict';
/* 数据可靠性：原子写入、损坏回退、自动备份轮换、恢复与校验。
 * 用法（CLI）：node core/storekit.js snapshot|list|verify|restore <dataDir> [keep|zipName]
 */

const fs = require('fs');
const path = require('path');
const zipkit = require('./zipkit');

const TMP_RE = /\.tmp-\d+-[a-z0-9]+$/i;
const SKIP_DIRS = new Set(['backups', 'tts-clips', 'voices', 'node_modules']);
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.m4v', '.webm', '.mov', '.ogv', '.mp3', '.wav', '.ogg', '.apk']);

/* 只替换目标文件，不碰 .bak（恢复时用，避免把损坏的主文件盖到备份上） */
function atomicReplace(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, data);
    try { fs.fsyncSync(fd); } catch {}
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return file;
}

/* 原子写入：先写临时文件并 fsync，再把上一版留成 .bak，最后 rename 覆盖（断电/崩溃不会留下半个文件） */
function writeFileAtomic(file, data, { backup = true } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8);
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, data);
    try { fs.fsyncSync(fd); } catch {}
  } finally {
    fs.closeSync(fd);
  }
  if (backup) {
    try { if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak'); } catch {}
  }
  fs.renameSync(tmp, file);
  return file;
}

/* 读 JSON：主文件缺失/损坏时回退到 .bak，并把修好的内容写回主文件 */
function readJSONSafe(file, fallback) {
  let err = null;
  try {
    const raw = fs.readFileSync(file, 'utf8');
    if (raw.trim()) return JSON.parse(raw);
    err = new Error('文件为空');
  } catch (e) { err = e; }
  try {
    const raw = fs.readFileSync(file + '.bak', 'utf8');
    if (raw.trim()) {
      const val = JSON.parse(raw);
      if (err && err.code !== 'ENOENT') console.warn('[数据] ' + path.basename(file) + ' 损坏，已从 .bak 回退：' + err.message);
      try { atomicReplace(file, JSON.stringify(val, null, 2)); } catch {}
      return val;
    }
  } catch {}
  return typeof fallback === 'function' ? fallback() : fallback;
}

function walk(dir, out) {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const name of names) {
    if (TMP_RE.test(name) || name.endsWith('.bak')) continue;
    const p = path.join(dir, name);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (st.isDirectory()) {
      if (SKIP_DIRS.has(name)) continue;
      walk(p, out);
    } else if (st.isFile()) {
      if (SKIP_EXT.has(path.extname(name).toLowerCase())) continue;
      out.push(p);
    }
  }
}

function listBackups(backupsDir) {
  try {
    return fs.readdirSync(backupsDir)
      .filter(n => /^backup-.*\.zip$/.test(n))
      .map(n => {
        const st = fs.statSync(path.join(backupsDir, n));
        return { name: n, size: st.size, at: st.mtime.toISOString() };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch { return []; }
}

function rotate(backupsDir, keep = 12) {
  const list = listBackups(backupsDir);
  const removed = [];
  for (const b of list.slice(Math.max(1, keep))) {
    try { fs.unlinkSync(path.join(backupsDir, b.name)); removed.push(b.name); } catch {}
  }
  return removed;
}

/* 快照：把状态类文件（JSON / 记忆 / 角色数据）打成 zip，保留最近 keep 份 */
function snapshotDir(dir, { keep = 12, label = '' } = {}) {
  const backupsDir = path.join(dir, 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });
  const files = [];
  walk(dir, files);
  const entries = files.map(f => ({ name: path.relative(dir, f).replace(/\\/g, '/'), data: fs.readFileSync(f) }));
  const zip = zipkit.create(entries);
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  const stamp = d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + '-' + String(d.getMilliseconds()).padStart(3, '0');
  const name = 'backup-' + stamp + (label ? '-' + label : '') + '.zip';
  const file = path.join(backupsDir, name);
  writeFileAtomic(file, zip, { backup: false });
  const removed = rotate(backupsDir, keep);
  return { name, file, files: entries.length, bytes: zip.length, removed };
}

/* 恢复：先校验整包（JSON 能解析、路径不越界），再逐个原子写回 */
function restoreBackup(zipFile, dir) {
  const entries = zipkit.extract(fs.readFileSync(zipFile));
  const root = path.resolve(dir) + path.sep;
  for (const e of entries) {
    if (e.name.endsWith('.json')) JSON.parse(e.data.toString('utf8'));
    const fp = path.resolve(dir, e.name);
    if (!fp.startsWith(root)) throw new Error('备份里有非法路径：' + e.name);
  }
  for (const e of entries) writeFileAtomic(path.resolve(dir, e.name), e.data);
  return { restored: entries.length };
}

/* 校验：所有 JSON 文件都能解析 */
function verifyDir(dir) {
  const files = [];
  walk(dir, files);
  const bad = [];
  let checked = 0;
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    checked++;
    try { JSON.parse(fs.readFileSync(f, 'utf8')); }
    catch (e) { bad.push({ file: path.relative(dir, f).replace(/\\/g, '/'), error: e.message }); }
  }
  return { ok: bad.length === 0, checked, bad };
}

module.exports = { atomicReplace, writeFileAtomic, readJSONSafe, snapshotDir, listBackups, rotate, restoreBackup, verifyDir };

if (require.main === module) {
  const [cmd, dir, arg] = process.argv.slice(2);
  if (!cmd || !dir) {
    console.log('用法：node core/storekit.js snapshot|list|verify|restore <dataDir> [keep|zipName]');
    process.exit(1);
  }
  const backupsDir = path.join(dir, 'backups');
  if (cmd === 'snapshot') console.log(JSON.stringify(snapshotDir(dir, { keep: parseInt(arg, 10) || 12 }), null, 2));
  else if (cmd === 'list') console.log(JSON.stringify(listBackups(backupsDir), null, 2));
  else if (cmd === 'verify') { const r = verifyDir(dir); console.log(JSON.stringify(r, null, 2)); process.exit(r.ok ? 0 : 1); }
  else if (cmd === 'restore') {
    const name = arg || (listBackups(backupsDir)[0] || {}).name;
    if (!name) { console.error('没有可恢复的备份'); process.exit(1); }
    console.log(JSON.stringify(restoreBackup(path.join(backupsDir, name), dir), null, 2));
  } else { console.error('未知命令：' + cmd); process.exit(1); }
}
