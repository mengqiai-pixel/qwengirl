'use strict';
/* 离线自检：不联网、不碰真实数据，验证记忆库/提示词/输出契约三块的核心行为。
 * 用法：node core/selftest.js
 */

const os = require('os');
const fs = require('fs');
const path = require('path');
const { MemoryStore } = require('./memorykit');
const promptkit = require('./promptkit');
const outputkit = require('./outputkit');
const worldbook = require('./worldbook');
const cardkit = require('./cardkit');

let pass = 0;
let fail = 0;
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'qwengirl-test-')); }

const fakeLLM = async (messages) => {
  const sys = messages[0].content;
  if (sys.includes('记忆抽取员')) {
    return JSON.stringify([
      { category: 'Profile', text: '他叫周野，在滨江做建筑设计。', span: '我叫周野', importance: 4 },
      { category: 'Preference', text: '他喜欢浅烘的豆子，怕酸。', span: '我不太能吃酸', importance: 3 },
    ]);
  }
  if (sys.includes('记忆摘要员')) return '他在雨天进店，点了浅烘。\n聊到设计院的加班。';
  return '嗯，今天店里人不多。';
};

(async () => {
  const dir = tmpDir();
  console.log('测试目录：' + dir);

  console.log('\n[1] 记忆库：导入历史 + 检索 + 注入');
  const chat = [];
  for (let i = 0; i < 40; i++) {
    chat.push({ role: 'user', text: '第' + i + '句：今天下雨，我在滨江加班到九点。' });
    chat.push({ role: 'assistant', text: '第' + i + '句回复：下雨天路上慢点，豆子我给你留着。' });
  }
  chat.push({ role: 'user', text: '我不太能吃酸，浅烘的可以吗' });
  chat.push({ role: 'assistant', text: '给你换一支甜一点的，酸的那支我自己喝。' });

  const store = new MemoryStore(dir, { llm: fakeLLM, cfg: { extractEvery: 5, archiveKeepTurns: 10, archiveBatch: 5, decayEvery: 5 } });
  const imported = store.importChat(chat);
  ok('导入历史生成 chunks', imported === 41, 'chunks=' + imported);
  ok('BM25 索引建立', store.bm25.size === imported, 'docs=' + store.bm25.size);

  const hits = await store.search('浅烘 酸');
  ok('检索能命中相关片段', hits.length > 0 && hits[0].text.includes('浅烘'), 'top=' + (hits[0] ? hits[0].text.slice(0, 24) : '无'));

  const inj = await store.injectBlock('浅烘的豆子他喝得惯吗', { budget: 600 });
  ok('注入块非空且克制', inj.block.length > 0 && inj.block.length <= 620, 'chars=' + inj.block.length);

  console.log('\n[2] 抽取 / 归档 / 老化 / 遗忘');
  for (let i = 0; i < 25; i++) await store.afterTurn('第' + i + '条新消息', '第' + i + '条回复：嗯。');
  ok('自动抽取出事实', store.facts.length >= 1, 'facts=' + store.facts.length);
  ok('里程碑重要度保留 4 级', store.facts.some(f => f.importance >= 4));
  ok('骨架总述长出来了', store.skeleton.story.length > 0, 'story=' + store.skeleton.story.length);
  const before = store.facts.length;
  for (let i = 0; i < 60; i++) await store.afterTurn('闲话' + i, '嗯嗯' + i);
  ok('久远琐事被降级或遗忘', store.facts.length <= before + 12 && (store.forgetLog(10).length > 0 || store.facts.every(f => f.importance >= 2)), 'facts=' + store.facts.length);
  ok('遗忘流水有记录', store.forgetLog(5).length > 0, store.forgetLog(1)[0] || '（无）');

  console.log('\n[3] 世界书命中');
  const book = worldbook.normalize({ entries: [{ keys: ['知夏咖啡', '店里'], text: '只有十二个座位的小店，靠窗的位置光最好。', priority: 7 }] });
  const m1 = worldbook.match(book, '我今天去你店里坐一会儿');
  const m2 = worldbook.match(book, '今天天气不错');
  ok('命中词出现时注入', m1.block.includes('十二个座位'));
  ok('没命中词时不注入', m2.block === '');

  console.log('\n[3b] 角色书（酒馆式条目）');
  const book2 = worldbook.normalize({
    name: '测试书',
    entries: [
      { comment: '常驻设定', constant: true, keys: [], text: '她住在老城区。', order: 1 },
      { comment: '停用条目', enabled: false, keys: ['咖啡'], text: '这条不该出现。' },
      { comment: '次要关键词', keys: ['咖啡'], secondaryKeys: ['豆子'], text: '店里的豆子是自家浅烘。', order: 5 },
      { comment: '大小写', keys: ['Latte'], caseSensitive: true, text: '她拉花很稳。', order: 9 },
      { comment: '前置', keys: ['雨'], text: '下雨天店里人少。', position: 'before', order: 0 },
      { comment: '深度扫描', keys: ['加班'], depth: 2, text: '他常加班到很晚。', order: 3 },
    ],
  });
  ok('常驻条目不看关键词也注入', worldbook.match(book2, '随便说句话').block.includes('老城区'));
  ok('停用条目不注入', !worldbook.match(book2, '咖啡').block.includes('不该出现'));
  ok('次要关键词需同时命中', !worldbook.match(book2, '咖啡').block.includes('浅烘') && worldbook.match(book2, '咖啡 豆子').block.includes('浅烘'));
  ok('区分大小写生效', !worldbook.match(book2, 'latte').block.includes('拉花') && worldbook.match(book2, 'Latte').block.includes('拉花'));
  const mb = worldbook.match(book2, '下雨了');
  ok('position=before 单独成块', mb.beforeBlock.includes('下雨天') && !mb.afterBlock.includes('下雨天'));
  const md = worldbook.match(book2, '今天好累', { history: ['昨天加班到十点'] });
  ok('depth 扫描最近对话', md.block.includes('加班到很晚'));
  const mo = worldbook.match(worldbook.normalize({ entries: [{ keys: ['词'], text: '后', order: 20 }, { keys: ['词'], text: '前', order: 10 }] }), '词');
  ok('输出按 order 排序', mo.block.indexOf('前') < mo.block.indexOf('后'));
  const st = worldbook.toST(book2);
  const back = worldbook.normalize(st);
  ok('酒馆格式可导出再导入', back.entries.length === book2.entries.length && back.entries.some(e => e.constant && e.text.includes('老城区')));
  const merged = worldbook.importDoc(book2, { entries: [{ keys: ['新词'], text: '新条目' }, { keys: ['咖啡'], secondaryKeys: ['豆子'], text: '店里的豆子是自家浅烘。' }] }, 'merge');
  ok('合并导入会去重', merged.entries.length === book2.entries.length + 1);

  console.log('\n[4] 角色卡');
  const card = cardkit.derive({ name: '林知夏', nickname: '夏夏', persona: '说话风格：中文口语，简短自然。\n小习惯：每天开工前倒一杯「废杯」' });
  const cb = cardkit.toBlock(card, { affection: 50 });
  ok('从人设推出小动作', cb.includes('废杯'), cb.split('\n')[1] || '');
  ok('好感档位取到 45-65', cardkit.addressKey(50) === '45-65');

  console.log('\n[5] 提示词预算');
  const built = promptkit.build({
    persona: '你是林知夏。'.repeat(50),
    cardBlock: cb,
    worldbookBlock: m1.block,
    memoryBlock: inj.block,
    notes: [{ text: '他叫周野', pinned: true }],
    stateLines: ['好感度：50/100（亲近）', '心情：平静'],
    stickers: ['happy=开心'],
    intimacyMode: false,
    budget: 1200,
  });
  ok('超预算时被裁到预算内', built.totalChars <= 1200, 'chars=' + built.totalChars);
  ok('人设与契约不被裁掉', built.blocks.some(b => b.name === 'persona') && built.blocks.some(b => b.name === 'contract'));
  ok('块清单可用于诊断', built.blocks.length >= 5, built.blocks.map(b => b.name + ':' + b.chars).join(' '));
  const enh = require('./index');
  const pb = enh.characterBlock({ name: '林知夏', nickname: '夏夏', personality: '外冷内热', scenario: '老城区咖啡店', speechStyle: '短句口语', examples: '{{user}}：在吗\n{{char}}：在。' });
  ok('角色档案块拼装正确', pb.includes('外冷内热') && pb.includes('老城区咖啡店') && pb.includes('夏夏：在。'));
  const built2 = promptkit.build({ persona: '你是林知夏。', profileBlock: pb, worldbookBeforeBlock: mb.beforeBlock, worldbookBlock: m1.block, budget: 9000 });
  ok('档案块紧跟人设、前置世界书在最前', built2.system.indexOf('下雨天') < built2.system.indexOf('你是林知夏') && built2.system.indexOf('你是林知夏') < built2.system.indexOf('老城区咖啡店'));
  const built3 = promptkit.build({ persona: '你是林知夏。', story: '【故事支线：雨夜重逢】\n- 地点：老城区的咖啡店', budget: 9000 });
  ok('故事支线设定会注入提示词', built3.system.includes('【故事支线：雨夜重逢】') && built3.blocks.some(b => b.name === 'story'));

  console.log('\n[6] 输出契约');
  const good = outputkit.parse('嗯，路上慢点。\n{"affection_delta":1,"mood":"温柔","sticker":"hug"}', { stickerIds: ['hug'] });
  ok('正常解析出台词与 meta', good.text === '嗯，路上慢点。' && good.meta.affection_delta === 1 && good.meta.sticker === 'hug');
  const noMeta = outputkit.parse('今天店里人不多。');
  ok('缺 meta 时台词照常可用', noMeta.text === '今天店里人不多。' && noMeta.meta === null && noMeta.issues.includes('缺少末行 JSON'));
  const fence = outputkit.parse('```\n好啊。\n{"affection_delta":2,"mood":"开心","sticker":null}\n```');
  ok('代码块包裹也能解析', fence.text === '好啊。' && fence.meta.mood === '开心');
  const bad = outputkit.parse('好。\n{"affection_delta":"一点点","mood":"开心"}');
  ok('脏字段被识别并兜住', bad.issues.some(x => x.includes('不是整数')) && bad.text === '好。');
  const rep = outputkit.repairMessages([{ role: 'user', content: '在吗' }], '好。', ['缺少末行 JSON']);
  ok('纠错消息可组装', rep.length === 3 && rep[2].content.includes('输出契约'));
  const img = outputkit.parse('看，今天穿的是这条。\n{"affection_delta":1,"mood":"开心","sticker":null,"image":"o:gold"}', { stickerIds: ['hug'], imageIds: ['o:gold', 'g:1'] });
  ok('图片字段能解析并在清单内', img.text === '看，今天穿的是这条。' && img.meta.image === 'o:gold' && !img.issues.some(x => x.includes('image')));
  const imgBad = outputkit.parse('给你看。\n{"affection_delta":0,"mood":"平静","image":"o:nope"}', { imageIds: ['o:gold'] });
  ok('清单外的图片被识别并兜住', imgBad.text === '给你看。' && imgBad.meta.image === undefined && imgBad.issues.some(x => x.includes('image 不在清单里')));
  const stMeta = outputkit.parse('（把杯子放下）好。\n{"affection_delta":0,"mood":"平静","status":{"location":"咖啡店","activity":"擦杯子","expression":"微笑"}}');
  ok('status 字段能解析', stMeta.text === '（把杯子放下）好。' && stMeta.meta && stMeta.meta.status && stMeta.meta.status.location === '咖啡店' && stMeta.meta.status.activity === '擦杯子');

  console.log('\n[7] 诊断落盘');
  const diag = require('./diag');
  const f = diag.dump(dir, { turn: 3, api: { key: 'sk-1234567890' }, messages: [{ role: 'user', content: 'hi' }] });
  const raw = fs.readFileSync(f, 'utf8');
  ok('请求体已落盘且 key 被掩码', raw.includes('sk-1***') && !raw.includes('sk-1234567890'));
  ok('列表可读', diag.list(dir).length >= 1);

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('自检异常：', e); process.exit(1); });
