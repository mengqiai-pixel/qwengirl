'use strict';
/* 粗略死代码扫描：找出只出现一次（定义处）的函数名 / 顶层常量，以及 CSS 里没被引用的选择器 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..', 'app');

function scanJs(file) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const names = new Set();
  let m;
  const reFn = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/gm;
  while ((m = reFn.exec(src))) names.add(m[1]);
  const reVar = /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm;
  while ((m = reVar.exec(src))) names.add(m[1]);
  const unused = [];
  for (const n of names) {
    const re = new RegExp('\\b' + n.replace(/\$/g, '\\$') + '\\b', 'g');
    const c = (src.match(re) || []).length;
    if (c <= 1) unused.push(n);
  }
  return { file, defs: names.size, unused };
}

function scanCss() {
  const css = fs.readFileSync(path.join(root, 'public/style.css'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
  const all = html + '\n' + js;
  // 提取每个规则块的选择器
  const rules = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(css))) {
    const sel = m[1].trim();
    if (!sel || sel.startsWith('@') || sel.startsWith('/*')) continue;
    rules.push({ sel, body: m[2].trim() });
  }
  const unused = [];
  for (const r of rules) {
    const classes = [...r.sel.matchAll(/\.([A-Za-z_][\w-]*)/g)].map(x => x[1]);
    const ids = [...r.sel.matchAll(/#([A-Za-z_][\w-]*)/g)].map(x => x[1]);
    const tokens = [...classes, ...ids];
    if (!tokens.length) continue;
    // 只要有一个 class/id 在 html/js 里出现过就算用到（保守）
    const used = tokens.some(t => new RegExp('(^|[^\\w-])' + t.replace(/[-]/g, '\\-') + '($|[^\\w-])').test(all));
    if (!used) unused.push(r.sel.replace(/\s+/g, ' '));
  }
  return { rules: rules.length, unused };
}

const out = [scanJs('server.js'), scanJs('public/app.js')];
for (const o of out) console.log(o.file, 'defs', o.defs, 'unused:', o.unused.join(', ') || '(none)');
const c = scanCss();
console.log('style.css rules', c.rules, 'unused selectors:', c.unused.length);
for (const s of c.unused) console.log('  ' + s);
