'use strict';
/* 角色卡：把「她怎么说话」从一段人设散文里拆成可执行字段。
 * 字段都是可选：缺了就跳过，不影响运行。
 * 文件：data/characters/<id>/card.json
 *
 * 结构：
 *   selfCall    自称：{陌生人, 日常, 只两人时, 生气时}
 *   address     她怎么称呼你，按好感档：{"0-25":"", "25-45":"", ...}
 *   catchphrase 口头禅 / 语气词（数组）
 *   gestures    小动作、习惯性反应（数组）
 *   neverSay    绝不会说的腔调（数组，防走形）
 *   bottomLine  底线禁忌（多行）
 *   careStyle   她表达关心的方式
 *   intimate    亲密场景的用语基准（开了亲密模式才用）
 */

const fs = require('fs');
const path = require('path');

function readJSON(file, fb) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return typeof fb === 'function' ? fb() : fb; }
}
function writeJSON(file, v) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v, null, 2), 'utf8');
}
function arr(v) {
  if (Array.isArray(v)) return v.map(String).map(s => s.trim()).filter(Boolean).slice(0, 8);
  if (typeof v === 'string' && v.trim()) return v.split(/[,，、\n]/).map(s => s.trim()).filter(Boolean).slice(0, 8);
  return [];
}
function normalize(c) {
  const d = c && typeof c === 'object' ? c : {};
  return {
    selfCall: Object.assign({ 陌生人: '', 日常: '', 只两人时: '', 生气时: '' }, d.selfCall || {}),
    address: Object.assign({ '0-25': '', '25-45': '', '45-65': '', '65-85': '', '85-100': '' }, d.address || {}),
    catchphrase: arr(d.catchphrase),
    gestures: arr(d.gestures),
    neverSay: arr(d.neverSay),
    bottomLine: String(d.bottomLine || '').trim(),
    careStyle: String(d.careStyle || '').trim(),
    intimate: String(d.intimate || '').trim(),
    generatedAt: d.generatedAt || '',
  };
}

function load(charDir, character = {}) {
  const file = path.join(charDir, 'card.json');
  const saved = readJSON(file, null);
  if (saved) return normalize(saved);
  return derive(character);
}

function save(charDir, card) {
  const norm = normalize(card);
  writeJSON(path.join(charDir, 'card.json'), norm);
  return norm;
}

/* 没卡时从人设散文里做保守推断：只取写得明白的，绝不编造新设定 */
function derive(character = {}) {
  const persona = String(character.persona || '');
  const nick = character.nickname || character.name || '';
  const pick = (label) => {
    const m = persona.match(new RegExp(label + '[：:]\\s*([^\\n]+)'));
    return m ? m[1].trim() : '';
  };
  const style = pick('说话风格') || pick('说话方式') || '';
  const habits = pick('小习惯') || pick('习惯') || '';
  const card = normalize({});
  card.selfCall.日常 = nick ? '我（朋友叫她「' + nick + '」）' : '我';
  card.gestures = arr(habits);
  card.neverSay = ['「作为AI」「作为一个语言模型」这类自曝身份的句子', '客服式道歉与免责声明'];
  if (style) card.careStyle = style.slice(0, 120);
  return card;
}

function addressKey(affection) {
  const a = Math.max(0, Math.min(100, Math.round(Number(affection) || 0)));
  if (a < 25) return '0-25';
  if (a < 45) return '25-45';
  if (a < 65) return '45-65';
  if (a < 85) return '65-85';
  return '85-100';
}

function toBlock(card, opts = {}) {
  if (!card) return '';
  const lines = [];
  const sc = card.selfCall || {};
  const self = [];
  if (sc.日常) self.push('平时自称「' + sc.日常 + '」');
  if (sc.只两人时) self.push('只有你们两人时「' + sc.只两人时 + '」');
  if (sc.生气时) self.push('生气时「' + sc.生气时 + '」');
  if (sc.陌生人) self.push('对生人「' + sc.陌生人 + '」');
  if (self.length) lines.push('- 自称：' + self.join('；'));

  const ak = addressKey(opts.affection);
  const addr = (card.address || {})[ak];
  if (addr) lines.push('- 这一档关系下你怎么称呼他：' + addr);

  if (card.catchphrase.length) lines.push('- 口头禅／语气词：' + card.catchphrase.join('、') + '（别每句都用，用多了像复读）');
  if (card.gestures.length) lines.push('- 小动作与习惯反应：' + card.gestures.join('；'));
  if (card.careStyle) lines.push('- 你表达关心的方式：' + card.careStyle);
  if (card.neverSay.length) lines.push('- 绝不会出现的腔调：' + card.neverSay.join('；'));
  if (card.bottomLine) lines.push('- 底线禁忌（任何场景都不破）：' + card.bottomLine);
  if (opts.intimacy && card.intimate) lines.push('- 亲密场景的用语基准：' + card.intimate);

  return lines.length ? '【你说话的样子】\n' + lines.join('\n') : '';
}

const GEN_SYSTEM = `你是角色设定分析师。根据下面给的【角色人设】，为这个角色产出一份「角色卡」，只输出严格 JSON，不要 markdown、不要解释：
{
  "selfCall": {"陌生人":"","日常":"","只两人时":"","生气时":""},
  "address": {"0-25":"","25-45":"","45-65":"","65-85":"","85-100":""},
  "catchphrase": ["口头禅或语气词，3到5条"],
  "gestures": ["小动作、习惯性反应，3到5条，写成「什么情况→怎么动」"],
  "neverSay": ["她绝不会说的腔调，3到5条"],
  "bottomLine": "她绝不接受的事，一两句",
  "careStyle": "她表达关心的具体方式，一句",
  "intimate": "亲密场景里的用语基准（含蓄/直白/极致），一句"
}
要求：
- 只依据人设里写明的信息与合理推断，不许新增重大设定（身份、职业、家庭关系不许编）。
- 口吻要具体到能直接指导写台词，不写「温柔善良」这类空话。
- address 每一档写她这个阶段怎么称呼对方（可以是称呼、也可以是一句招呼方式）。
- 全部用中文。`;

function generatePrompt(character = {}) {
  const extra = [];
  if (character.personality) extra.push('性格：' + character.personality);
  if (character.scenario) extra.push('场景与背景：' + character.scenario);
  if (character.speechStyle) extra.push('说话风格：' + character.speechStyle);
  if (character.examples) extra.push('对话示例：\n' + String(character.examples).slice(0, 800));
  return [{ role: 'system', content: GEN_SYSTEM }, {
    role: 'user',
    content: '【角色人设】\n名字：' + (character.name || '') + '\n昵称：' + (character.nickname || '') + '\n\n' + String(character.persona || '').slice(0, 3000) + (extra.length ? '\n\n' + extra.join('\n') : ''),
  }];
}

function parseGenerated(raw) {
  const m = String(raw || '').replace(/```(?:json)?/gi, '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const o = JSON.parse(m[0]);
    o.generatedAt = new Date().toISOString();
    return normalize(o);
  } catch { return null; }
}

module.exports = { load, save, derive, normalize, toBlock, addressKey, generatePrompt, parseGenerated };
