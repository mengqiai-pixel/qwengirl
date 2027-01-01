'use strict';
/* 回归测试：把「进度记录.md」里修过的每个 bug 变成自动防复发检查。
 * 用法：node core/regression.js
 * 纯函数直接单测；UI / 服务端行为用源码与样式断言（不联网、不碰真实数据）。
 */

const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const serverSrc = read('server.js');
const appSrc = read('public/app.js');
const cssSrc = read('public/style.css');
const htmlSrc = read('public/index.html');
const embedSrc = read('core/embed.js');

let pass = 0;
let fail = 0;
const failed = [];
function ok(name, cond, extra = '') {
  if (cond) { pass++; console.log('  ✓ ' + name + (extra ? '  ' + extra : '')); }
  else { fail++; failed.push(name); console.log('  ✗ ' + name + (extra ? '  ' + extra : '')); }
}
function has(name, re, src = serverSrc) { ok(name, re.test(src)); }
function block(src, startRe, endRe) {
  const i = src.search(startRe);
  if (i < 0) return '';
  const rest = src.slice(i);
  const j = rest.search(endRe);
  return j < 0 ? rest : rest.slice(0, j);
}

(async () => {
  console.log('回归测试（历史 bug 防复发）');

  console.log('\n[1] 日记：兜底按角色区分 / 旧模板迁移 / 写日记竞态');
  has('兜底日记按角色分流（林知夏保留咖啡店模板）', /const isZhixia = character\.name === '林知夏';[\s\S]{0,800}const pools = isZhixia \? \[/);
  has('非林知夏的兜底日记不含咖啡店/废杯', /: \[\s*`今天和TA聊了\$\{n\}句。\$\{lastUser \? `TA说「\$\{lastUser\}」，我一直在想这句话。`/);
  has('migrateDiary 只重写非林知夏的旧模板日记', /function migrateDiary\(\) \{\s*if \(character\.name === '林知夏'\) return;/);
  has('启动时调用 migrateDiary', /\nmigrateDiary\(\);\n/);
  has('切换角色时调用 migrateDiary', /migrateDiary\(\);\s*\n\s*autoPickOutfit\(\);\s*\n\s*enhAttach\(\);/);
  has('写日记前记住角色 id', /async function writeDiary\(dateStr\) \{[\s\S]{0,120}const charId = activeId;/);
  has('写日记期间切角色会写回原角色文件', /if \(activeId !== charId\) \{[\s\S]{0,200}charFiles\(charId\)/);

  console.log('\n[2] 朗读开关：stopSpeaking + speakSeq 守卫');
  has('stopSpeaking 会暂停并清空 currentAudio', /function stopSpeaking\(\) \{\s*speakSeq\+\+;\s*if \(currentAudio\) \{ try \{ currentAudio\.pause\(\); \} catch \{\} currentAudio = null; \}/, appSrc);
  has('stopSpeaking 会取消浏览器语音并去掉说话动画', /speechSynthesis\.cancel\(\);[\s\S]{0,120}classList\.remove\('speaking'\)/, appSrc);
  has('speak 拿到音频后检查序号，已关掉就丢弃', /if \(seq !== speakSeq\) return; \/\/ 等音频期间已经被关掉\/打断/, appSrc);
  has('speak 开头先停掉上一段', /async function speak\(text\) \{\s*stopSpeaking\(\);\s*const seq = speakSeq;/, appSrc);
  has('关闭自动朗读时调用 stopSpeaking', /if \(!ttsAuto\) stopSpeaking\(\);/, appSrc);
  has('手动点「▶ 读」走 speak（会先停上一段）', /sp\.onclick = \(\) => speak\(m\.text\)/, appSrc);

  console.log('\n[3] PC 端形象照看不到头 + 思考圆点太大');
  has('.photo-wrap 加 flex:none 不被衣橱压缩', /\.photo-wrap\{[^}]*flex:none/, cssSrc);
  has('.photo-wrap .photo-media 重心在上方', /\.photo-wrap \.photo-media\{object-position:center 20%\}/, cssSrc);
  has('.thinking-chip 缩小（padding 4px 7px）', /\.thinking-chip\{[^}]*padding:4px 7px/, cssSrc);
  has('.thinking-chip 圆点 4px', /\.thinking-chip span\{width:4px;height:4px/, cssSrc);

  console.log('\n[4] 角色设定隔离：小塞不混入夏夏的日程');
  has('只有林知夏用咖啡店日程，其他角色用通用日程', /return ch && ch\.name === '林知夏' \? DEFAULT_SCHEDULE_ZHIXIA : GENERIC_SCHEDULE;/);
  has('currentActivity 按当前角色取日程', /return hit\(scheduleOf\(character\)\) \|\| hit\(GENERIC_SCHEDULE\)/);
  const morning = (serverSrc.match(/proactive\('morning',\s*'([^']*)'\)/) || [])[1] || '';
  ok('早安主动消息提示不写死咖啡店/画画', morning.length > 0 && !/店|咖啡|画画|豆子/.test(morning), morning);
  has('没配模型时非林知夏走通用兜底回复', /if \(character\.name !== '林知夏'\) \{\s*if \(proactiveReason\) return '在忙吗？突然有点想跟你说说话。';/);

  console.log('\n[5] 衣橱：内置造型换图后可移除');
  has('替换造型图片后 builtin 置 false', /item\.builtin = false;/);
  const delRoute = block(serverSrc, /if \(p === '\/api\/wardrobe\/del'/, /if \(p\.startsWith\('\/data-image\/'\)\)/);
  ok('删除造型只在「至少保留一套」时拒绝，不再拦 builtin', delRoute.includes('look.wardrobe.length <= 1') && !delRoute.includes('builtin'), delRoute.includes('至少保留一套造型') ? '' : '缺少提示');
  const wardrobeRender = block(appSrc, /function renderWardrobe\(\)/, /function wearOutfit/);
  ok('前端每套造型都渲染 ✕ 移除按钮', wardrobeRender.includes('class="odel"') && !/o\.builtin\s*\?/.test(wardrobeRender));

  console.log('\n[6] 远程 502：超时 / 错误返回 / reqId 幂等 / 前端重试');
  has('callLLM 有 60s 超时', /signal: AbortSignal\.timeout\(60000\)/);
  has('/api/chat 失败返回 502 和具体错误', /return json\(res, 502, \{ error: '模型接口调用失败：' \+ \(\(e && e\.message\) \|\| '未知错误'\) \}\)/);
  has('/api/chat 支持 reqId 幂等缓存', /const key = reqId \? String\(reqId\)\.slice\(0, 64\) : '';[\s\S]{0,120}chatReqCache\.has\(key\)/);
  has('幂等缓存 2 分钟后清理', /chatReqCache\.set\(key, task\); setTimeout\(\(\) => chatReqCache\.delete\(key\), 120000\)/);
  has('前端发送带 reqId', /const reqId = 'r' \+ Date\.now\(\)/, appSrc);
  has('前端遇到隧道 502/网络错误重试 3 次', /for \(let attempt = 0; attempt < 3; attempt\+\+\)/, appSrc);
  has('服务端自己返回的 502 不重试', /if \(!serverErr && attempt < 2\)/, appSrc);

  console.log('\n[7] 相册：按钮 type="button" 不误关弹窗');
  for (const cls of ['g-edit', 'g-fav', 'g-cover', 'g-del', 'g-restore', 'g-purge']) {
    has('相册按钮 ' + cls + ' 带 type="button"', new RegExp('type="button" class="' + cls + '"'), appSrc);
  }
  has('角色列表按钮带 type="button"', /type="button" class="ci-cam"[\s\S]{0,400}type="button" class="ci-del"/, appSrc);
  has('表情包删除按钮带 type="button"', /type="button" class="sdel"/, appSrc);
  has('日记「读给我听」按钮带 type="button"', /type="button" data-a="read"/, appSrc);

  console.log('\n[8] 全局 [hidden] 规则');
  has('[hidden]{display:none!important} 存在', /\[hidden\]\{display:none!important\}/, cssSrc);

  console.log('\n[9] 相册封面比例与弹窗布局');
  has('封面容器固定 220px 高', /\.gallery-cover\{[^}]*height:220px/, cssSrc);
  has('封面图 object-fit:contain 不裁切', /\.gallery-cover img\{[^}]*object-fit:contain/, cssSrc);
  has('相册弹窗宽 520px', /#dlgGallery\{width:min\(520px,94vw\)\}/, cssSrc);
  has('相册每行 4 张', /\.gallery-grid\{[^}]*grid-template-columns:repeat\(4,1fr\)/, cssSrc);

  console.log('\n[10] 图片标注清理（单测）');
  const out = require('./outputkit');
  ok('清理「（发了一张照片：…）」', out.stripImageNote('看，今天穿这条。\n（发了一张照片：相册照片）') === '看，今天穿这条。');
  ok('清理「（系统记录：她发了一张照片「…」）」', out.stripImageNote('嗯。\n（系统记录：她发了一张照片「相册照片」）') === '嗯。');
  ok('清理「（发一张照片：…）」与「（图片：…）」', out.stripImageNote('（发一张照片：造型「雨天」）好。') === '好。' && out.stripImageNote('（图片：x.jpg）在吗') === '在吗');
  ok('不动正常括号动作', out.stripImageNote('（把杯子放下）好。') === '（把杯子放下）好。');
  has('server.js 复用 core/outputkit 的 stripImageNote', /const \{ stripImageNote \} = require\('\.\/core\/outputkit'\);/);
  ok('server.js 不再自带一份 stripImageNote', !/function stripImageNote\(/.test(serverSrc));
  has('历史里的图片标注用「系统记录」措辞', /（系统记录：她发了一张照片「/);

  console.log('\n[11] 默认深色 + 浅色背景遮罩');
  has('默认主题为 dark', /applyTheme\(localStorage\.getItem\('zx\.theme'\) \|\| 'dark'\)/, appSrc);
  has('浅色聊天背景遮罩 .52', /\.chat\.has-bg\{background-image:linear-gradient\(rgba\(255,253,248,\.52\),rgba\(255,253,248,\.52\)\),var\(--chat-bg\)/, cssSrc);
  has('深色聊天背景遮罩 .72', /\[data-theme="dark"\] \.chat\.has-bg\{background-image:linear-gradient\(rgba\(28,24,20,\.72\),rgba\(28,24,20,\.72\)\),var\(--chat-bg\)/, cssSrc);

  console.log('\n[12] 聊天背景跟随当前场景');
  has('applyChatBackground 存在', /function applyChatBackground\(\)/, appSrc);
  has('renderAll 里调用 applyChatBackground', /renderScenes\(\);\s*applyChatBackground\(\);/, appSrc);
  has('状态/场景 SSE 事件后刷新背景', /refreshState\(\)\.then\(\(\) => \{ renderNow\(\); applyChatBackground\(\); \}\)/, appSrc);
  has('背景开关用 zx.chatbg', /localStorage\.getItem\('zx\.chatbg'\) !== '0'/, appSrc);
  has('设置里有 #chkChatBg 开关', /id="chkChatBg"/, htmlSrc);

  console.log('\n[13] 故事支线：独立记忆 + 提示词槽位');
  has('支线聊天不写主线记忆（activeStoryId 提前 return）', /if \(activeStoryId\) return m;/);
  const pk = require('./promptkit');
  const bStory = pk.build({ persona: '你是夏夏。', story: '【故事支线：雨夜重逢】\n- 地点：老城区的咖啡店', budget: 9000 });
  ok('故事支线设定注入提示词', bStory.system.includes('【故事支线：雨夜重逢】') && bStory.blocks.some(b => b.name === 'story'));

  console.log('\n[14] 此刻的她：状态合并去重 + status 解析');
  has('状态没变化时不重复记足迹', /if \(!changed && cur\.at\) return false;/);
  has('连续相同的足迹只更新时间', /if \(last && last\.location === entry\.location && last\.activity === entry\.activity/);
  const stMeta = out.parse('（把杯子放下）好。\n{"affection_delta":0,"mood":"平静","status":{"location":"咖啡店","activity":"擦杯子","expression":"微笑"}}');
  ok('status 字段能解析', stMeta.meta && stMeta.meta.status && stMeta.meta.status.location === '咖啡店' && stMeta.meta.status.activity === '擦杯子');

  console.log('\n[15] 完整备份：zip 往返（单测）');
  const zipkit = require('./zipkit');
  const files = [
    { name: 'characters/zhixia/character.json', data: Buffer.from(JSON.stringify({ name: '林知夏' }), 'utf8') },
    { name: 'characters/zhixia/mem/vectors.f32', data: Buffer.from([0, 1, 2, 3, 255, 128]) },
    { name: '空文件.txt', data: Buffer.alloc(0) },
  ];
  const back = zipkit.extract(zipkit.create(files));
  ok('zip 往返：中文路径与二进制内容一致', back.length === 3 && back[0].name === files[0].name && back[0].data.equals(files[0].data) && back[1].data.equals(files[1].data) && back[2].data.length === 0);
  has('备份导出路由存在', /p === '\/api\/backup\/export'/);
  has('备份导入路由存在', /p === '\/api\/backup\/import'/);

  console.log('\n[16] 试听台 / 相处规则 / 角色资料扩展');
  has('试听台接口存在', /p === '\/api\/tts\/clip' && req\.method === 'POST'/);
  has('试听台预设接口存在', /p === '\/api\/tts\/presets'/);
  has('相处规则模板按钮存在', /id="btnRulesTemplate"/, htmlSrc);
  has('相处规则模板填入设置里的规则输入框', /btnRulesTemplate'\)\.onclick = \(\) => \{[\s\S]{0,160}\$\('cfgRules'\)/, appSrc);
  has('设置保存时把规则写进 character.rules', /rules: \$\('cfgRules'\)\.value/, appSrc);
  const enh = require('./index');
  const blockTxt = enh.characterBlock({
    name: '林知夏', nickname: '夏夏', role: '咖啡店店长', relationship: '恋人', callUser: '你',
    birthday: '5月20日', height: '165cm', city: '杭州', likes: '手冲咖啡', dislikes: '被敷衍',
  });
  ok('角色资料扩展字段都进档案块', ['身份：咖啡店店长', '与对方的关系：恋人', '怎么称呼对方：你', '生日：5月20日', '身高：165cm', '所在城市：杭州', '喜好：手冲咖啡', '忌讳：被敷衍'].every(s => blockTxt.includes(s)));
  const bRules = pk.build({ persona: '你是夏夏。', rules: '不要叫我宝贝', budget: 9000 });
  ok('相处规则槽位注入', bRules.system.includes('【相处规则') && bRules.system.includes('不要叫我宝贝'));
  const bScenes = pk.build({ persona: '你是夏夏。', scenes: ['咖啡店', '江边'], budget: 9000 });
  ok('场景清单进输出契约', bScenes.system.includes('可用的地点（场景）：咖啡店、江边'));

  console.log('\n[17] 设置弹窗手机适配 + 气泡内表情尺寸');
  has('设置弹窗列可收缩（min-width:0）', /\.dlg-grid>\.col\{min-width:0\}/, cssSrc);
  has('文件输入不撑宽弹窗', /\.dlg input\[type=file\]\{max-width:100%/, cssSrc);
  has('气泡内表情 20px 对齐文字', /\.bubble:not\(\.has-sticker\) \.sticker-img\{display:inline-block;width:20px;height:20px/, cssSrc);

  console.log('\n[18] 发图片：清单过滤 + 气泡样式');
  const imgOk = out.parse('看，今天穿的是这条。\n{"affection_delta":1,"mood":"开心","sticker":null,"image":"o:gold"}', { stickerIds: ['hug'], imageIds: ['o:gold', 'g:1'] });
  ok('图片字段：清单内通过', imgOk.meta.image === 'o:gold' && !imgOk.issues.some(x => x.includes('image')));
  const imgBad = out.parse('给你看。\n{"affection_delta":0,"mood":"平静","image":"o:nope"}', { imageIds: ['o:gold'] });
  ok('图片字段：清单外被拦下', imgBad.meta.image === undefined && imgBad.issues.some(x => x.includes('image 不在清单里')));
  has('相册回收站里的照片不会被发出去', /if \(g && g\.file && !g\.trashedAt\) out\.push/);
  has('视频造型不会当图片发出去', /if \(o\.kind === 'video' \|\| isVideoFile\(o\.file\)\) continue;/);
  has('对方要照片时有兜底挑图', /function pickImageForReply\(meta, userText\)/);
  has('气泡图片不溢出（max-width:100%）', /\.bubble \.msg-img\{[^}]*max-width:100%/, cssSrc);
  has('带图气泡放宽宽度', /\.bubble\.has-img\{max-width:100%/, cssSrc);

  console.log('\n[19] 角色卡导入：酒馆 HTML 清理');
  const strip = block(serverSrc, /function stStripHtml\(text\)/, /\n\}/);
  ok('stStripHtml 保留 <START> 分隔符', strip.includes('\\u0000START\\u0000'));
  ok('stStripHtml 把 <br> 与块级标签转成换行', strip.includes('<\\s*br') && strip.includes('details|summary'));
  ok('stStripHtml 解码常见实体与数字实体', strip.includes('&nbsp;') && strip.includes('&#(\\d+);'));

  console.log('\n[20] 提速：embedding 查询缓存 + 角色列表缓存');
  has('embed 默认超时缩短到 6s', /timeout = 6000/, embedSrc);
  has('embed 带查询向量 LRU 缓存', /const cache = new Map\(\);[\s\S]{0,400}cacheSize/, embedSrc);
  const origFetch = global.fetch;
  let calls = 0;
  global.fetch = async (url, opts) => {
    calls++;
    const body = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ data: body.input.map((t, i) => ({ embedding: [t.length, i + 1, 0.5] })) }) };
  };
  const { createEmbedder } = require('./embed');
  const emb = createEmbedder({ endpoint: 'http://test/v1', key: 'k', model: 'm' });
  const e1 = await emb.embed(['在吗']);
  const e2 = await emb.embed(['在吗']);
  ok('相同查询命中缓存，不再打接口', calls === 1 && e1[0][0] === e2[0][0] && e2[0][0] === 2, 'calls=' + calls);
  const e3 = await emb.embed(['在吗', '晚安']);
  ok('新查询只补打缺失的那条', calls === 2 && e3.length === 2 && e3[0][0] === 2 && e3[1][0] === 2, 'calls=' + calls);
  let failCalls = 0;
  global.fetch = async () => { failCalls++; throw new Error('boom'); };
  const emb2 = createEmbedder({ endpoint: 'http://test/v1', key: 'k', model: 'm' });
  const f1 = await emb2.embed(['a']);
  const f2 = await emb2.embed(['b']);
  ok('接口失败后降级为 BM25 且不再重试', f1.length === 0 && f2.length === 0 && emb2.disabled && failCalls === 1, 'calls=' + failCalls);
  global.fetch = origFetch;
  has('角色列表：当前角色用内存数据', /if \(id === activeId\) \{[\s\S]{0,300}active: true/);
  has('角色列表：其他角色读一次后缓存', /let row = charRowCache\.get\(id\);[\s\S]{0,700}charRowCache\.set\(id, row\)/);
  has('切换/新建/删除/导入角色时清空列表缓存', /function loadCharacterData\(id\) \{[\s\S]{0,120}invalidateCharRows\(\);/);
  has('自定义表情包读一次后缓存', /let customStickersCache = null;[\s\S]{0,160}if \(!customStickersCache\)/);

  console.log('\n[21] 每天自己随机换一套衣服');
  has('autoPickOutfit 按角色当地日期一天只换一次', /function autoPickOutfit\(force = false\) \{[\s\S]{0,400}const today = charNowParts\(\)\.date;[\s\S]{0,80}if \(!force && state\.outfitDate === today\) return null;/);
  has('随机挑一套且尽量不连着穿同一套', /let pool = list\.filter\(o => o\.id !== look\.currentOutfit\);[\s\S]{0,120}pool\[Math\.floor\(Math\.random\(\) \* pool\.length\)\]/);
  has('换装后更新形象照并记进足迹', /look\.currentOutfit = pick\.id;\s*look\.photo = pick\.file;\s*save\.look\(\);\s*pushStatusHistory\(\);/);
  has('换装后推送 look/status 事件', /broadcast\(\{ type: 'look', look \}\);\s*broadcast\(\{ type: 'status' \}\);/);
  has('设置开关关闭时不自动换', /if \(!force && !\(config\.autoOutfit && config\.autoOutfit\.enabled !== false\)\) return null;/);
  has('/api/state 会触发每日换装', /if \(p === '\/api\/state'\) \{\s*autoPickOutfit\(\);/);
  has('/api/state 返回 autoOutfit 开关', /autoOutfit: config\.autoOutfit \|\| \{ enabled: true \},/);
  has('定时 tick 会触发每日换装', /function scheduleTick\(\) \{\s*decayEmotion\(\);\s*autoPickOutfit\(\);/);
  has('切换角色时会触发每日换装', /migrateDiary\(\);\s*autoPickOutfit\(\);\s*enhAttach\(\);/);
  has('聊天前会触发每日换装', /async function doChat\(userText, extra = \{\}\) \{\s*autoPickOutfit\(\);/);
  has('启动时触发每日换装', /server\.listen\(PORT, HOST, \(\) => \{\s*autoPickOutfit\(\);/);
  has('手动随机换装接口存在', /p === '\/api\/wardrobe\/random' && req\.method === 'POST'/);
  has('配置保存包含 autoOutfit', /autoOutfit: config\.autoOutfit \|\| \{ enabled: true \},[\s\S]{0,120}media: config\.media \|\| \{\}, tts: config\.tts/);
  has('/api/config 支持 autoOutfit', /if \(d\.autoOutfit\) config\.autoOutfit = \{ enabled: d\.autoOutfit\.enabled !== false \};/);
  has('设置里有「每天自己随机换一套衣服」开关', /id="cfgAutoOutfit"/, htmlSrc);
  has('衣橱有「随机换一套」按钮', /id="btnRandomOutfit"/, htmlSrc);
  has('前端读取 autoOutfit 开关', /\$\('cfgAutoOutfit'\)\.checked = \(st\.autoOutfit \|\| \{\}\)\.enabled !== false;/, appSrc);
  has('前端保存 autoOutfit 开关', /autoOutfit: \{ enabled: \$\('cfgAutoOutfit'\)\.checked \},/, appSrc);
  has('前端随机换装按钮调用接口', /\$\('btnRandomOutfit'\)\.onclick = async \(\) => \{[\s\S]{0,120}\/api\/wardrobe\/random/, appSrc);

  console.log('\n[22] 场景 ↔ 动作：状态足迹里的动作跟着场景走');
  {
    const sk = require('./scenekit');
    ok('daypartKey 按时段分段', sk.daypartKey(8) === 'morning' && sk.daypartKey(12) === 'noon' && sk.daypartKey(16) === 'afternoon' && sk.daypartKey(20) === 'evening' && sk.daypartKey(2) === 'night');
    const bed = sk.sceneActivityFor('卧室', { hour: 8 });
    ok('卧室早上给出卧室里会做的事', /刚睡醒|床铺|换衣服/.test(bed), bed);
    const cafe = sk.sceneActivityFor('咖啡店', { hour: 10 });
    ok('咖啡店给出咖啡店里的动作', /吧台|咖啡|杯子|豆子/.test(cafe), cafe);
    const cem = sk.sceneActivityFor('墓园', { hour: 15 });
    ok('墓园给出墓园里的动作', /墓园|碑|花/.test(cem), cem);
    const off = sk.sceneActivityFor('办公室', { hour: 15 });
    ok('办公室给出办公动作', /工位|开会|文件|资料/.test(off), off);
    ok('未知场景按分类兜底', sk.sceneActivityFor('小花园', { hour: 15, scenes: [{ name: '小花园', category: 'home' }] }).length > 0);
    ok('动作与场景不符会被识别：墓园里换灯泡', sk.activityFitsScene('换灯泡点香，布置新房间', '墓园', []) === false);
    ok('动作与场景不符会被识别：卧室里做咖啡', sk.activityFitsScene('在吧台做咖啡', '卧室', []) === false);
    ok('动作与场景相符：卧室整理床铺 / 咖啡店吧台', sk.activityFitsScene('在整理床铺', '卧室', []) === true && sk.activityFitsScene('在吧台做咖啡', '咖啡店', []) === true);
    ok('换动作会避开当前动作', sk.sceneActivityFor('卧室', { hour: 8, exclude: '在整理床铺' }) !== '在整理床铺');
    ok('applyStatus 在地点变化/沿用旧动作/动作不符时按场景自动配动作', /const carriedOver = locationChanged && activityGiven && nextActivity === \(cur\.activity \|\| ''\);/.test(serverSrc) && /const mismatch = activityGiven && !!nextLocation && !scenekit\.activityFitsScene\(nextActivity, nextLocation, scenes\);/.test(serverSrc) && /if \(nextLocation && \(!activityGiven \|\| carriedOver \|\| mismatch\)\) \{/.test(serverSrc) && /nextActivity = scenekit\.sceneActivityFor\(nextLocation/.test(serverSrc));
    ok('/api/status/roll 按当前场景换动作', /p === '\/api\/status\/roll' && req\.method === 'POST'/.test(serverSrc) && /scenekit\.sceneActivityFor(loc, { hour: tp\.hour, exclude: cur\.activity || '', scenes })/.test(serverSrc));
    ok('提示词带上当前场景描述与场景动作示例', /你现在在：\$\{nw\.location\}/.test(serverSrc) && /这个场景里你会做的事：' \+ tips\.join\('、'\)/.test(serverSrc) && /都要和所在场景一致/.test(serverSrc));
    ok('有「此刻状态」时不再叠加日程活动（避免地点和动作打架）', /const sched = \(!st && !\(nw\.location \|\| nw\.activity\)\) \?/.test(serverSrc) && /故事支线的地点\/时间\/穿着由 storyPromptText 提供/.test(serverSrc));
    ok('输出契约要求 status.activity 跟着地点换、简短日常', /换了地点，activity 也要换成新地点里会做的事，不要沿用上一个地点的动作/.test(read('core/promptkit.js')) && /不超过 15 字/.test(read('core/promptkit.js')));
    ok('前端「此刻的她」有换个动作按钮并调用 /api/status/roll', /id="btnNowRoll"/.test(appSrc) && /\/api\/status\/roll/.test(appSrc));
    ok('前端切换场景后提示新动作', /已切换到 ' \+ sc\.name/.test(appSrc) && /showToast\('已切换到 '/.test(appSrc));
  }

  console.log('\n[23] 亲密模式：亲密度达到 80 才能开启');
  {
    ok('门槛常量 80', /const INTIMACY_MIN_AFFECTION = 80;/.test(serverSrc));
    ok('/api/config 低于门槛拒绝开启亲密模式', /if \(d\.intimacyMode === true && !config\.intimacyMode && state\.affection < INTIMACY_MIN_AFFECTION\) \{\s*return json\(res, 400, \{ error: '亲密度达到 ' \+ INTIMACY_MIN_AFFECTION \+ ' 才能开启亲密模式（当前 ' \+ Math\.round\(state\.affection\) \+ '）' \}\);\s*\}/.test(serverSrc));
    ok('已开启时保存其它设置不因低于门槛报错', /!config\.intimacyMode && state\.affection < INTIMACY_MIN_AFFECTION/.test(serverSrc));
    ok('导入存档也不能绕过门槛', /if \(d\.config\.intimacyMode !== undefined\) config\.intimacyMode = !!d\.config\.intimacyMode && state\.affection >= INTIMACY_MIN_AFFECTION;/.test(serverSrc));
    ok('/api/state 下发门槛值', /intimacyMin: INTIMACY_MIN_AFFECTION/.test(serverSrc));
    ok('前端低于门槛禁用开关并显示当前亲密度', /const intimacyMin = st\.intimacyMin \|\| 80;/.test(appSrc) && /\$\('cfgIntimacy'\)\.disabled = !st\.intimacyMode && affNow < intimacyMin;/.test(appSrc) && /亲密度达到 \$\{intimacyMin\} 才能开启（当前 \$\{affNow\}\/100/.test(appSrc));
    ok('前端保存失败会提示而不是静默关闭', /if \(!r\.ok\) \{ alert\(j\.error \|\| '保存失败'\); return; \}/.test(appSrc));
  }

  console.log('\n[24] 设置菜单：只展开选中的分组，其余折叠');
  {
    ok('设置弹窗按 h3 分组折叠', /function initSettingsAccordion\(\)/.test(appSrc) && /dlg\.querySelectorAll\('\.dlg-grid > \.col'\)/.test(appSrc) && /el\.tagName === 'H3'/.test(appSrc) && /s\.body\.hidden = !on;/.test(appSrc));
    ok('启动时初始化并默认展开第一节', /\ninitSettingsAccordion\(\);\n/.test(appSrc) && /open\(secs\[0\] \|\| null\);/.test(appSrc));
    ok('手风琴样式（标题可点、展开箭头、折叠隐藏）', /\.dlg \.set-sec>h3\.set-sec-head\{/.test(cssSrc) && /\.dlg \.set-sec\.open>h3\.set-sec-head::after\{transform:rotate\(90deg\)/.test(cssSrc) && /\.set-sec-body\[hidden\]\{display:none\}/.test(cssSrc));
  }

  console.log('\n[25] 场景发图：换场景后按场景描述生图或从相册发图片/视频');
  {
    const sm = require('./scenemedia');
    ok('默认几率 35%、开关默认开，几率限制在 0~100', sm.normalizeConfig(undefined).enabled === true && sm.normalizeConfig(undefined).chance === 35 && sm.normalizeConfig({ chance: 120 }).chance === 100 && sm.normalizeConfig({ chance: -5 }).chance === 0 && sm.normalizeConfig({ enabled: false }).enabled === false);
    ok('没换地点不发', sm.shouldSend({ prevLocation: '卧室', nextLocation: '卧室', config: { enabled: true, chance: 100 }, rand: () => 0 }) === false);
    ok('关闭开关不发', sm.shouldSend({ prevLocation: '卧室', nextLocation: '吧台', config: { enabled: false, chance: 100 }, rand: () => 0 }) === false);
    ok('几率 0 不发', sm.shouldSend({ prevLocation: '卧室', nextLocation: '吧台', config: { enabled: true, chance: 0 }, rand: () => 0 }) === false);
    ok('命中几率才发', sm.shouldSend({ prevLocation: '卧室', nextLocation: '吧台', config: { enabled: true, chance: 50 }, rand: () => 0.2 }) === true && sm.shouldSend({ prevLocation: '卧室', nextLocation: '吧台', config: { enabled: true, chance: 50 }, rand: () => 0.8 }) === false);
    ok('冷却期内不重复发', sm.shouldSend({ prevLocation: '卧室', nextLocation: '吧台', config: { enabled: true, chance: 100 }, rand: () => 0, nowMs: 100000, lastAt: new Date(60000).toISOString() }) === false && sm.shouldSend({ prevLocation: '卧室', nextLocation: '吧台', config: { enabled: true, chance: 100 }, rand: () => 0, nowMs: 300000, lastAt: new Date(60000).toISOString() }) === true);
    ok('生图接口没配好时不算可用（mock 占位不算）', sm.canGenerate({ media: { enabled: true, provider: 'mock', endpoint: 'http://x', model: 'm' } }) === false && sm.canGenerate({ media: { enabled: true, provider: 'openai', endpoint: '', model: 'm' } }) === false && sm.canGenerate({ media: { enabled: false, provider: 'openai', endpoint: 'http://x', model: 'm' } }) === false && sm.canGenerate({ media: { enabled: true, provider: 'openai', endpoint: 'http://x', model: 'm' } }) === true);
    ok('生图提示词优先用场景描述词', sm.scenePrompt({ scene: { name: '墓园', description: '(教堂后院墓园,黄昏薄雾:1.3), 风化石墓碑' }, location: '墓园' }) === '(教堂后院墓园,黄昏薄雾:1.3), 风化石墓碑');
    ok('没有场景描述时按地点 + 造型拼提示词', /^卧室，林知夏在这里的日常照片，穿着黑色直发，自然光，生活感$/.test(sm.scenePrompt({ scene: { name: '卧室', description: '' }, location: '卧室', character: { name: '林知夏' }, outfitLabel: '黑色直发' })));
    const pool = sm.mediaPool({ gallery: [{ id: 'g1', file: '/g1.jpg', label: '墓园照片' }, { id: 'g2', file: '/g2.jpg', trashedAt: '2026' }], wardrobe: [{ id: 'o1', file: '/o1.mp4', kind: 'video', label: '哥特长裙' }, { id: 'o2', file: '/o2.jpg', label: '日常' }], photo: '/photo.jpg' });
    ok('媒体池：跳过回收站、识别视频、含相册/衣橱/形象照', pool.length === 4 && pool.some(x => x.id === 'g:g1' && x.kind === 'image') && !pool.some(x => x.id === 'g:g2') && pool.some(x => x.id === 'o:o1' && x.kind === 'video') && pool.some(x => x.id === 'p:photo'));
    ok('生成与相册二选一', sm.pickSource({ canGen: true, hasMedia: true, rand: () => 0.1 }) === 'generate' && sm.pickSource({ canGen: true, hasMedia: true, rand: () => 0.9 }) === 'gallery' && sm.pickSource({ canGen: false, hasMedia: true, rand: () => 0 }) === 'gallery' && sm.pickSource({ canGen: false, hasMedia: false, rand: () => 0 }) === '');
    const items = [{ id: 'g1', file: '/a.jpg', label: '墓园照片', desc: '' }, { id: 'g3', file: '/b.jpg', label: '咖啡店', desc: '' }];
    ok('相册挑选优先和地点对得上的、避开上一条', sm.pickMediaItem({ items, location: '墓园', sceneName: '墓园', lastId: '', rand: () => 0 }).id === 'g1' && sm.pickMediaItem({ items, location: '墓园', sceneName: '墓园', lastId: 'g1', rand: () => 0 }).id === 'g3' && sm.pickMediaItem({ items: [], location: '墓园', rand: () => 0 }) === null);
    const cap = sm.captionFor({ location: '墓园', kind: 'image', rand: () => 0 });
    ok('文案带上地点、没有未替换占位符', cap.includes('墓园') && !cap.includes('{loc}'), cap);
    const capV = sm.captionFor({ location: '', kind: 'video', rand: () => 0 });
    ok('没地点也能给出自然文案', capV.length > 0 && !capV.includes('{loc}'), capV);
    ok('server 引入 scenemedia 并在换地点时触发', /const scenemedia = require\('\.\/core\/scenemedia'\);/.test(serverSrc) && /if \(locationChanged && nextLocation\) maybeSendSceneMedia\(cur\.location, nextLocation\);/.test(serverSrc));
    ok('场景发图函数：按场景描述生图或从相册/衣橱挑图片视频', /function maybeSendSceneMedia\(prevLocation, nextLocation\)/.test(serverSrc) && /scenemedia\.shouldSend\(\{ prevLocation: prev, nextLocation: next, config: config\.sceneMedia/.test(serverSrc) && /scenemedia\.scenePrompt\(\{ scene: sc, location: next, character, outfitLabel: currentOutfitLabel\(\) \}\)/.test(serverSrc) && /media\.enqueue\(\{ kind: 'image', prompt, deliver: 'chat', caption: scenemedia\.captionFor\(\{ location: next, kind: 'image' \}\), source: 'scene', scene: next \}\)/.test(serverSrc) && /scenemedia\.pickMediaItem\(\{ items, location: next, sceneName: sc && sc\.name, lastId \}\)/.test(serverSrc));
    ok('媒体任务带上文案与来源', /caption: String\(opts\.caption \|\| ''\)\.slice\(0, 80\),/.test(read('core/mediakit.js')) && /source: opts\.source === 'scene' \? 'scene' : '',/.test(read('core/mediakit.js')) && /const text = job\.caption \|\| \(job\.kind === 'video' \? '（视频做好了）' : '（画好了）'\);/.test(serverSrc));
    ok('生图接口可自定义输入并保存（地址/Key/模型/供应商）', /id="cfgMediaEndpoint"/.test(htmlSrc) && /id="cfgMediaKey"/.test(htmlSrc) && /id="cfgMediaModel"/.test(htmlSrc) && /id="cfgMediaProvider"/.test(htmlSrc) && /if \(d\.media\) \{/.test(serverSrc) && /nextM\.provider = nextM\.provider === 'openai' \? 'openai' : 'mock';/.test(serverSrc) && /endpoint: m\.endpoint \|\| ''/.test(serverSrc));
    ok('设置保存媒体接口与场景发图几率', /\$\('cfgMediaEndpoint'\)\.value = md\.endpoint \|\| '';/.test(appSrc) && /media: \{ enabled: \$\('cfgMediaEnabled'\)\.checked, provider: \$\('cfgMediaProvider'\)\.value, endpoint: \$\('cfgMediaEndpoint'\)\.value\.trim\(\), model: \$\('cfgMediaModel'\)\.value\.trim\(\), videoModel: \$\('cfgMediaVideoModel'\)\.value\.trim\(\) \}/.test(appSrc) && /sceneMedia: \{ enabled: \$\('cfgScenePhoto'\)\.checked, chance: Math\.max\(0, Math\.min\(100, parseInt\(\$\('cfgScenePhotoChance'\)\.value, 10\) \|\| 0\)\) \}/.test(appSrc) && /if \(d\.sceneMedia\) config\.sceneMedia = scenemedia\.normalizeConfig\(Object\.assign\(\{\}, config\.sceneMedia \|\| \{\}, d\.sceneMedia\)\);/.test(serverSrc));
    ok('留空不覆盖已保存的 Key（大模型 / 生图都能清除）', /else if \(!d\.api\.key\) nextApi\.key = cur\.key \|\| '';/.test(serverSrc) && /else if \(!d\.media\.key\) nextM\.key = curM\.key \|\| '';/.test(serverSrc) && /id="btnClearMediaKey"/.test(htmlSrc) && /id="btnClearLlmKey"/.test(htmlSrc));
    ok('场景发图失败不弹窗打扰（只有手动画图才提示）', /if \(j\.source !== 'scene'\) alert\('生成失败：'/.test(appSrc));
    ok('前端资源版本已升级', /v=20261252/.test(htmlSrc));
  }


  console.log('\n[26] 界面可访问性：触控目标 ≥44 / 小字对比度 AA / aria 语义');
  {
    const rgbOf = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const lumOf = h => {
      const c = rgbOf(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const contrastOf = (a, b) => { const l1 = lumOf(a), l2 = lumOf(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const tokensOf = (startRe) => {
      const m = startRe.exec(cssSrc); if (!m) return {};
      const seg = cssSrc.slice(m.index, cssSrc.indexOf('}', m.index));
      const o = {};
      seg.replace(/--([a-z0-9-]+):[ \t]*(#[0-9a-fA-F]{6})/g, (_, k, v) => { o[k] = v.toLowerCase(); });
      return o;
    };
    const L = tokensOf(/:root\{/);
    const D = tokensOf(/\[data-theme="dark"\]\{/);
    const cOn = (fg, bg) => contrastOf(fg, bg);

    // —— 触控目标 ——
    ok('全局 button 最小 44×44', /button\{[^}]*min-height:44px[^}]*min-width:44px/.test(cssSrc));
    ok('小按钮 button.small 最小 44', /button\.small\{[^}]*min-height:44px;min-width:44px/.test(cssSrc));
    ok('输入控件（含无 type 输入框）最小高度 44', /input:not\(\[type\]\),input\[type=text\][^{]*\{min-height:44px\}/.test(cssSrc) && /textarea\{[^}]*min-height:44px/.test(cssSrc));
    ok('衣橱操作条三个按钮 44×44', /\.outfit-ops button\{[^}]*min-width:44px;min-height:44px/.test(cssSrc));
    ok('相册操作按钮 44×44', /\.gallery-item \.g-edit,[^{]*\{[^}]*min-height:44px/.test(cssSrc) && /\.gallery-item \.g-fav/.test(cssSrc));
    ok('消息操作按钮视觉 28px、点击区用伪元素扩到 44', /\.msg \.speak\{[^}]*min-height:0;height:28px;min-width:44px/.test(cssSrc) && /\.msg \.mop::before,\.msg \.speak::before\{[^}]*height:44px;min-width:44px/.test(cssSrc));
    ok('消息操作按钮常显（不再只在 hover 出现）', /\.msg \.mop\{[^}]*opacity:1/.test(cssSrc));
    ok('表情删除按钮 44×44 且 hover 设备外常显', /\.sticker-cell \.sdel\{[^}]*width:44px;height:44px/.test(cssSrc) && /@media \(hover: none\)\{\.sticker-cell \.sdel\{opacity:1\}\}/.test(cssSrc) && /\.sticker-cell:hover \.sdel,\.sticker-cell:focus-within \.sdel\{opacity:1\}/.test(cssSrc));
    ok('故事收藏 / 场景收藏按钮 44×44', /\.story-card \.sc-fav\{[^}]*width:44px;height:44px/.test(cssSrc) && /\.scene-head \.scene-fav\{[^}]*width:44px;height:44px/.test(cssSrc));
    ok('大图查看器按钮 44×44', /\.img-viewer \.iv-btn\{[^}]*width:44px;height:44px/.test(cssSrc) && /\.img-viewer \.iv-close\{[^}]*width:44px;height:44px/.test(cssSrc));
    ok('手机顶栏按钮 44×44、抽屉关闭钮 44×44', /header \.ops button\{[^}]*width:44px;height:44px/.test(cssSrc) && /\.drawer-close\{display:grid;place-items:center;position:absolute;[^}]*width:44px;height:44px/.test(cssSrc));
    ok('设置手风琴标题最小高度 44', /h3\.set-sec-head\{[^}]*min-height:44px/.test(cssSrc));
    ok('角色行主按钮与删除钮不矮于 44', /\.char-item \.ci-main\{[^}]*min-height:44px/.test(cssSrc) && /\.char-item \.ci-cam\{[^}]*width:44px;height:44px/.test(cssSrc));

    // —— 对比度（WCAG AA：小字 4.5、大字/UI 3） ——
    ok('浅色 token 已加深（accent/muted/ink-2）', L.accent === '#96562b' && L.muted === '#6f5f4e' && L['ink-2'] === '#5a4d41' && L['accent-bg'] === '#96562b');
    ok('深色 token 已提亮（accent/muted）', D.accent === '#e09a6b' && D.muted === '#a8977f' && D['accent-bg'] === '#9a5a2e');
    ok('浅色小字 muted 在 cream/card/card-2/sand 上 ≥4.5', ['cream', 'card', 'card-2', 'sand'].every(k => cOn(L.muted, L[k]) >= 4.5), '最低 ' + Math.min(...['cream', 'card', 'card-2', 'sand'].map(k => cOn(L.muted, L[k]))).toFixed(2));
    ok('深色小字 muted 在 cream/card/card-2/sand 上 ≥4.5', ['cream', 'card', 'card-2', 'sand'].every(k => cOn(D.muted, D[k]) >= 4.5), '最低 ' + Math.min(...['cream', 'card', 'card-2', 'sand'].map(k => cOn(D.muted, D[k]))).toFixed(2));
    ok('浅色正文 ink-2 在 cream/card/sand 上 ≥4.5', ['cream', 'card', 'sand'].every(k => cOn(L['ink-2'], L[k]) >= 4.5));
    ok('浅色强调色文字 accent 在 cream/card 上 ≥4.5', cOn(L.accent, L.cream) >= 4.5 && cOn(L.accent, L.card) >= 4.5);
    ok('深色强调色文字 accent 在 card/card-2/sand 上 ≥4.5', ['card', 'card-2', 'sand'].every(k => cOn(D.accent, D[k]) >= 4.5));
    ok('白字在渐变两端（accent-2 / accent-bg）≥4.5（浅色）', cOn('#ffffff', L['accent-2']) >= 4.5 && cOn('#ffffff', L['accent-bg']) >= 4.5, cOn('#ffffff', L['accent-2']).toFixed(2));
    ok('白字在渐变两端（accent-2 / accent-bg）≥4.5（深色）', cOn('#ffffff', D['accent-2']) >= 4.5 && cOn('#ffffff', D['accent-bg']) >= 4.5, cOn('#ffffff', D['accent-2']).toFixed(2));
    ok('UI 组件边框 line-ctrl 对卡片 ≥3', cOn(L['line-ctrl'], L.card) >= 3 && cOn(D['line-ctrl'], D.card) >= 3);
    ok('主按钮 / 聊天自己的气泡用加深后的渐变', /button\.primary\{background:linear-gradient\(135deg,var\(--accent-2\),var\(--accent-bg\)\)/.test(cssSrc) && /\.msg\.me \.bubble\{[^}]*linear-gradient\(135deg,var\(--accent-2\),var\(--accent-bg\)\)/.test(cssSrc));

    // —— aria 语义 ——
    ok('标签页导航：tablist / tab / aria-selected / aria-controls / tabpanel', /role="tablist"/.test(htmlSrc) && /role="tab" aria-selected="true" aria-controls="tab-mem"/.test(htmlSrc) && /role="tab" aria-selected="false" aria-controls="tab-follow"/.test(htmlSrc) && /role="tabpanel" aria-labelledby="tabBtn-mem"/.test(htmlSrc));
    ok('顶栏纯图标按钮补齐 aria-label', ['btnLookMobile', 'btnMemMobile', 'btnTheme', 'btnSettings'].every(id => new RegExp('id="' + id + '"[^>]*aria-label=').test(htmlSrc)));
    ok('品牌区可键盘触发（role=button + tabindex + aria-label）', /id="brandBtn"[^>]*role="button" tabindex="0" aria-label="切换角色"/.test(htmlSrc));
    ok('抽屉关闭钮与输入区图标钮有 aria-label', ['closeLook', 'closeMem', 'btnSticker', 'btnMediaGen'].every(id => new RegExp('id="' + id + '"[^>]*aria-label=').test(htmlSrc)) && /aria-label="语音输入"[^>]*id="btnMic"/.test(htmlSrc));
    ok('语音开关同步 aria-pressed', /aria-pressed="false"/.test(htmlSrc) && /setAttribute\('aria-pressed', ttsAuto \? 'true' : 'false'\)/.test(appSrc));
    ok('状态区用 polite 而非 assertive', /id="offlineBar"[^>]*role="status" aria-live="polite"/.test(htmlSrc) && /id="nowCard"[^>]*aria-live="polite"/.test(htmlSrc) && /id="log" role="log" aria-live="polite"/.test(htmlSrc) && !/aria-live="assertive"/.test(htmlSrc + appSrc));
    ok('toast 用 role=status + aria-live=polite', /el\.setAttribute\('role', 'status'\)/.test(appSrc) && /el\.setAttribute\('aria-live', 'polite'\)/.test(appSrc) && /el\.setAttribute\('aria-atomic', 'true'\)/.test(appSrc));
    ok('弹窗有可读名称（aria-label / aria-labelledby）', /<dialog id="dlgSettings" aria-label="设置">/.test(htmlSrc) && /<dialog id="dlgOutfit" aria-labelledby="outfitTitle">/.test(htmlSrc) && /<dialog id="dlgGallery" aria-label="相册">/.test(htmlSrc));
    ok('动态生成图片有 alt（装饰头像 alt=""，内容图带名字）', /<img src="\$\{S\.look\.avatar\}" alt="">/.test(appSrc) && /<img src="\$\{g\.file\}" alt="\$\{esc\(g\.label \|\| '照片'\)\}"/.test(appSrc) && /<img src="\$\{sc\.image\}" alt="\$\{esc\(sc\.name\)\}"/.test(appSrc));
    ok('衣橱/相册/场景/表情可点区域有 role+tabindex+aria-label', /class="outfit-media" role="button" tabindex="0" aria-label="穿上「/.test(appSrc) && /role="button" tabindex="0" aria-label="查看大图：/.test(appSrc) && /aria-label="查看场景图：/.test(appSrc) && /class="sdel"[^>]*aria-label="删除表情包/.test(appSrc));
    ok('相册多选复选框语义（role=checkbox + aria-checked）', /class="g-check" role="checkbox" tabindex="0" aria-checked="\$\{gallerySelected\.has\(g\.id\) \? 'true' : 'false'\}" aria-label="选择这张照片"/.test(appSrc));
    ok('可点图片支持键盘 Enter/Space', /onkeydown = e => \{ if \(e\.key === 'Enter' \|\| e\.key === ' '\)/.test(appSrc) && /imgEl\.onkeydown/.test(appSrc) && /mediaEl\.onkeydown/.test(appSrc));
    ok('消息操作按钮带 aria-label', /aria-label="朗读这条消息"/.test(appSrc) && /aria-label="重新生成这条回复"/.test(appSrc) && /aria-label="删除这条消息"/.test(appSrc));
    ok('收藏/当前态用 aria-pressed / aria-current', /aria-pressed="\$\{g\.favorite \? 'true' : 'false'\}"/.test(appSrc) && /aria-current="true"/.test(appSrc) && /aria-pressed="\$\{s\.favorite \? 'true' : 'false'\}"/.test(appSrc));
    ok('大图查看器为 modal dialog 且按钮有 aria-label', /setAttribute\('role', 'dialog'\)/.test(appSrc) && /setAttribute\('aria-modal', 'true'\)/.test(appSrc) && /setAttribute\('aria-label', '查看图片'\)/.test(appSrc) && /aria-label="关闭大图"/.test(appSrc));
  }

  console.log('\n通过 ' + pass + ' / 失败 ' + fail);
  if (fail) console.log('失败项：\n  - ' + failed.join('\n  - '));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('回归测试异常：', e); process.exit(1); });
