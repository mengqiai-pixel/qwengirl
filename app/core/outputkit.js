'use strict';
/* 输出契约：解析「台词 + 末行 JSON」两段式回复，不合格就给一次纠错重答的提示词。
 * 解析永远是「尽力而为」：拿不到 meta 也不影响把台词显示出来，只是不更新好感。
 */

function stripFence(s) {
  return String(s || '').replace(/```(?:json)?/gi, '').replace(/```/g, '');
}

/* 模型常见毛病：末尾单独一行写 shy / love / hug 这种英文标签，而不是约定好的 JSON。
 * 剥掉它，能对上表情包 id 就当表情包，能认出来就当心情词，认不出就只删掉，不污染台词。 */
const TAG_MOOD = {
  shy: '害羞', love: '心动', happy: '开心', smile: '愉快', sad: '难过', cry: '委屈',
  angry: '生气', hug: '想念', kiss: '心动', sleepy: '困倦', calm: '平静', excited: '兴奋',
  nervous: '紧张', lonely: '想念', pout: '赌气', laugh: '开心',
};
function lastTagLine(s) {
  const lines = String(s || '').split(/\r?\n/);
  if (lines.length < 2) return null;
  const last = (lines[lines.length - 1] || '').trim();
  if (!/^[A-Za-z][A-Za-z0-9_+#-]{1,15}$/.test(last)) return null;
  lines.pop();
  return { text: lines.join('\n').trim(), word: last.toLowerCase() };
}

/* 从尾部找一个完整的 JSON 对象（括号配平，忽略字符串里的括号） */function lastJsonObject(text) {
  const s = String(text || '');
  for (let end = s.length - 1; end >= 0; end--) {
    if (s[end] !== '}') continue;
    let depth = 0;
    let start = -1;
    for (let i = end; i >= 0; i--) {
      if (s[i] === '}') depth++;
      else if (s[i] === '{') {
        depth--;
        if (depth === 0) { start = i; break; }
      }
    }
    if (start < 0) continue;
    const cand = s.slice(start, end + 1);
    if (cand.length > 500) continue;
    try {
      const o = JSON.parse(cand);
      if (o && typeof o === 'object' && (o.affection_delta !== undefined || o.mood !== undefined || o.sticker !== undefined || o.image !== undefined || o.status !== undefined)) {
        return { obj: o, start, end: end + 1 };
      }
    } catch {}
  }
  return null;
}

function normalizeMeta(o, stickerIds, imageIds) {
  const meta = {};
  const issues = [];
  if (o.affection_delta !== undefined) {
    const v = parseInt(o.affection_delta, 10);
    if (Number.isFinite(v)) meta.affection_delta = Math.max(-3, Math.min(3, v));
    else issues.push('affection_delta 不是整数');
  }
  if (o.mood !== undefined && o.mood !== null) {
    const m = String(o.mood).trim();
    if (m && m.length <= 12) meta.mood = m;
    else if (m) issues.push('mood 过长');
  }
  if (o.sticker !== undefined) {
    const s = o.sticker === null ? null : String(o.sticker).trim();
    if (!s || s === 'null' || s === 'none') meta.sticker = null;
    else if (!stickerIds || stickerIds.includes(s)) meta.sticker = s;
    else issues.push('sticker 不在清单里：' + s);
  }
  if (o.image !== undefined) {
    const s = o.image === null ? null : String(o.image).trim();
    if (!s || s === 'null' || s === 'none') meta.image = null;
    else if (!imageIds || imageIds.includes(s)) meta.image = s;
    else issues.push('image 不在清单里：' + s);
  }
  if (o.status !== undefined) {
    if (o.status === null || o.status === 'null' || o.status === 'none' || o.status === '') meta.status = null;
    else if (o.status && typeof o.status === 'object') {
      const st = {};
      for (const k of ['location', 'activity', 'expression']) {
        if (o.status[k] !== undefined && o.status[k] !== null) {
          const v = String(o.status[k]).trim().slice(0, 40);
          if (v) st[k] = v;
        }
      }
      meta.status = Object.keys(st).length ? st : null;
    } else issues.push('status 格式不对');
  }
  return { meta, issues };
}

function parse(raw, opts = {}) {
  const stickerIds = opts.stickerIds || null;
  const imageIds = opts.imageIds || null;
  let text = stripFence(raw).trim();
  const issues = [];
  let meta = null;
  let tagWord = '';

  if (!text) return { text: '', meta: null, issues: ['空回复'], needRepair: true };

  // 先剥末尾的英文情绪标签（shy/love/hug…）
  const tagged = lastTagLine(text);
  if (tagged) { text = tagged.text; tagWord = tagged.word; }

  // 先试「末行就是 JSON」
  const lines = text.split(/\r?\n/);
  const lastLine = (lines[lines.length - 1] || '').trim();
  if (lastLine.startsWith('{') && lastLine.endsWith('}')) {
    try {
      const o = JSON.parse(lastLine);
      if (o && typeof o === 'object' && (o.affection_delta !== undefined || o.mood !== undefined || o.sticker !== undefined || o.image !== undefined || o.status !== undefined)) {
        const r = normalizeMeta(o, stickerIds, imageIds);
        meta = r.meta;
        issues.push(...r.issues);
        lines.pop();
        text = lines.join('\n').trim();
      }
    } catch {}
  }

  // 再试「尾部任意位置有 JSON」
  if (!meta) {
    const found = lastJsonObject(text);
    if (found) {
      const r = normalizeMeta(found.obj, stickerIds, imageIds);
      meta = r.meta;
      issues.push(...r.issues);
      text = (text.slice(0, found.start) + text.slice(found.end)).trim();
    } else {
      issues.push('缺少末行 JSON');
    }
  }

  // 清理残留的孤行 JSON 片段 / 代码块围栏
  text = text.replace(/\n{3,}/g, '\n\n').trim();
  if (!text) issues.push('去掉 JSON 后没有台词');

  // 只有英文标签、没有 JSON 时，用它当弱信号（不覆盖已经解析到的 meta）
  if (tagWord) {
    const m = Object.assign({}, meta || {});
    if (stickerIds && stickerIds.includes(tagWord)) m.sticker = tagWord;
    if (m.mood === undefined && TAG_MOOD[tagWord]) m.mood = TAG_MOOD[tagWord];
    meta = Object.keys(m).length ? m : meta;
  }

  const needRepair = !text || (text.length < 40 && /^\s*[{[]/.test(text));
  return { text, meta, issues, needRepair };
}

function needsRepair(result) {
  return !!(result && (result.needRepair || (result.issues || []).some(x => x.includes('不是整数') || x.includes('过长'))));
}

/* 纠错重答：把原对话原样带上，再补一条强约束，只重发一次 */
function repairMessages(originalMessages, raw, issues = []) {
  const why = issues.length ? issues.join('；') : '格式不符合契约';
  return [
    ...(originalMessages || []),
    { role: 'assistant', content: String(raw || '').slice(0, 2000) },
    {
      role: 'user',
      content: '（系统提示，不是对方说的话）你上一条回复不符合输出契约：' + why +
        '。请重发一次：正文用中文口语，最后单独一行输出 {"affection_delta":整数-2到3,"mood":"2-4字","sticker":"表情包id或null","image":"图片id或null","status":{"location":"地点","activity":"在做什么","expression":"表情"}或null}，' +
        '不要解释、不要代码块、不要重复刚才的内容。',
    },
  ];
}

/* 模型有时会模仿历史里的「（发了一张照片：…）」标注，把它写进台词里；发图本身由 image 字段控制，这里把这种标注从台词里清掉 */
function stripImageNote(text) {
  return String(text || '')
    .replace(/[（(]\s*系统记录[：:][^）)]*[）)]/g, '')
    .replace(/[（(]\s*(?:她)?发(?:了)?一?张?照片[：:][^）)]*[）)]/g, '')
    .replace(/[（(]\s*(?:发送|发了)?图片[：:][^）)]*[）)]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { parse, needsRepair, repairMessages, lastJsonObject, stripImageNote };
