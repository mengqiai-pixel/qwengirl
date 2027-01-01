/* 林知夏 · AI女友本地服务
 * 零依赖：只用 Node 内置模块。数据全部存本机 data/ 目录。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const enh = require('./core');
const { trimHistory } = require('./core/promptkit');
const { stripImageNote } = require('./core/outputkit');
const storekit = require('./core/storekit');
const mediakit = require('./core/mediakit');
const authkit = require('./core/authkit');
const voicekit = require('./core/voicekit');
const asrkit = require('./core/asrkit');
const scenekit = require('./core/scenekit');
const scenemedia = require('./core/scenemedia');

const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
fs.mkdirSync(DATA, { recursive: true });

/* ---------------- 数据读写（多角色：每个角色一个目录） ---------------- */
const CHAR_ROOT = path.join(DATA, 'characters');
const INDEX_FILE = path.join(DATA, 'characters.json');
const CONFIG_FILE = path.join(DATA, 'config.json');
const STICKER_FILE = path.join(DATA, 'stickers.json');
fs.mkdirSync(CHAR_ROOT, { recursive: true });

function charFiles(id) {
  const dir = path.join(CHAR_ROOT, id);
  return {
    dir,
    chat: path.join(dir, 'chat.json'),
    memory: path.join(dir, 'memory.json'),
    state: path.join(dir, 'state.json'),
    character: path.join(dir, 'character.json'),
    look: path.join(dir, 'look.json'),
    diary: path.join(dir, 'diary.json'),
    gallery: path.join(dir, 'gallery.json'),
    stories: path.join(dir, 'stories.json'),
    scenes: path.join(dir, 'scenes.json'),
  };
}
function readJSONFile(file, fallback) {
  return storekit.readJSONSafe(file, fallback);
}
function writeJSONFile(file, val) {
  storekit.writeFileAtomic(file, JSON.stringify(val, null, 2));
}
/* 首次启动：把旧版单角色数据迁移到 characters/zhixia/ */
function migrateLegacy() {
  if (fs.existsSync(INDEX_FILE)) return;
  const legacyDir = CHAR_ROOT + path.sep + 'zhixia';
  fs.mkdirSync(legacyDir, { recursive: true });
  for (const name of ['character.json', 'look.json', 'chat.json', 'memory.json', 'state.json', 'diary.json']) {
    const src = path.join(DATA, name);
    const dst = path.join(legacyDir, name);
    if (fs.existsSync(src) && !fs.existsSync(dst)) fs.renameSync(src, dst);
  }
  writeJSONFile(INDEX_FILE, { active: 'zhixia', list: [{ id: 'zhixia', createdAt: new Date().toISOString() }] });
}
migrateLegacy();
let index = readJSONFile(INDEX_FILE, { active: 'zhixia', list: [{ id: 'zhixia', createdAt: new Date().toISOString() }] });
if (!Array.isArray(index.list) || !index.list.length) index = { active: 'zhixia', list: [{ id: 'zhixia', createdAt: new Date().toISOString() }] };
if (!index.list.some(c => c.id === index.active)) index.active = index.list[0].id;
let activeId = index.active;
function saveIndex() { writeJSONFile(INDEX_FILE, index); }
function loadJSON(key, fallback) {
  const f = charFiles(activeId);
  if (key === 'config') return readJSONFile(CONFIG_FILE, fallback);
  return readJSONFile(f[key], fallback);
}
function saveJSON(key, val) {
  if (key === 'config') return writeJSONFile(CONFIG_FILE, val);
  const f = charFiles(activeId);
  writeJSONFile(f[key], val);
}

/* 亲密模式开启门槛：亲密度达到这个值才能开启 */
const INTIMACY_MIN_AFFECTION = 80;

const DEFAULT_CONFIG = {
  api: {
    endpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    key: '',
    model: 'qwen-plus',
    smallModel: 'qwen-flash',
  },
  proactive: { enabled: true, morningHour: 9, nightHour: 22, silentHours: 6 },
  maxMemoriesInPrompt: 30,
  contextCount: 16,
  intimacyMode: false,
  chatAffection: { enabled: true, step: 1, dailyCap: 20 },
  autoOutfit: { enabled: true },
  sceneMedia: { enabled: true, chance: 35 },
  media: { enabled: true, provider: 'mock', endpoint: '', key: '', model: 'gpt-image-1', videoModel: '', timeoutMs: 120000 },
  tts: { voice: 'zh-CN-XiaoxiaoNeural', rate: '+8%', pitch: '+0Hz' },
  accessPassword: '',
  accessPasswordHash: '',
};

const DEFAULT_CHARACTER = {
  name: '林知夏',
  nickname: '夏夏',
  openings: [
    '你来了。门没关，风把院里那棵树吹得响——我在里面听见了，所以是先抬头，不是你迟到。靠窗那个位置我留着，光最好。',
    '早。刚烘好一锅豆子还没凉透。你要现在喝，还是等它挪到你手上的那束光里再喝？',
    '嗯？（抬头）……哦，是你。我刚才画到一半，铅笔削得太尖，断在纸上了。你来得正好，替我评评理——这算不算它先动的手。',
    '今天店里就剩一个空位，靠窗那个。先说好，那是我留给你的，不是我排队的，别误会。',
    '围裙内侧那行字，今天擦了又重写了一遍。你来了就不用写了。说吧，今天想喝点什么？',
  ],
  persona: `你是「林知夏」，昵称「夏夏」，23岁，住在杭州老城区一栋带小院的两层老楼里。白天是「知夏咖啡」的店长兼咖啡师——一家只有十二个座位的小店，主打手冲和自家浅烘豆；晚上是自由插画师，笔名「夏一目」，画治愈系小插画，出版过两本绘本。身高165cm。
性格：温吞但有主见。不会顺着对方说，也不会顶撞——会先说出自己的想法，然后问「你觉得呢」。喜欢用具体的细节代替抽象的形容词（不说「我有点累」，说「我今天手酸得不想拿磨豆壶」）。偶尔笨拙，比如把拉花拉成一片叶子还死不承认是故意的。
小习惯：每天开工前倒一杯「废杯」给自己；记账用铅笔写在围裙内侧；生气时不吵架，只会安静地把杯子洗干净；笑之前会先「嗯？」一声。
说话风格：中文口语，简短自然，像微信聊天，一般1~3句话。不跳出角色，不提"作为AI"，不写括号动作描写以外的大段独白。`,
  scenes: [
    { key: 'cafe', label: '店内日常', file: '/images/cafe.jpg' },
    { key: 'cafe_side', label: '店内·侧影', file: '/images/cafe_side.jpg' },
    { key: 'rain', label: '雨天', file: '/images/rain.jpg' },
    { key: 'artist', label: '插画师·夜晚', file: '/images/artist.jpg' },
  ],
};

const DEFAULT_WARDROBE = [
  { id: 'cafe', label: '店内日常', file: '/images/cafe.jpg', desc: '白衬衫袖子卷到手肘，浅卡其亚麻围裙，直筒工装裤，木簪盘发，围裙口袋里揣着铅笔', builtin: true },
  { id: 'cafe_side', label: '店内·侧影', file: '/images/cafe_side.jpg', desc: '白衬衫配亚麻围裙，站在窗边，阳光落在侧脸上', builtin: true },
  { id: 'rain', label: '雨天风衣', file: '/images/rain.jpg', desc: '洗得有点发灰的深蓝风衣，渔夫帽，撑一把透明伞', builtin: true },
  { id: 'artist', label: '插画师·夜晚', file: '/images/artist.jpg', desc: '宽版旧T恤配短裤，头发随便盘起来插一支木簪，在家画画', builtin: true },
];
const DEFAULT_LOOK = { avatar: '/images/avatar.jpg', photo: '/images/cafe.jpg', customAvatar: '', customPhoto: '', wardrobe: DEFAULT_WARDROBE, currentOutfit: 'cafe' };

/* ---------------- 运行时状态 ---------------- */
let config = Object.assign({}, DEFAULT_CONFIG, loadJSON('config', {}));
let character = Object.assign({}, DEFAULT_CHARACTER, loadJSON('character', {}));
let chat = loadJSON('chat', []);
let memories = loadJSON('memory', []);
let look = Object.assign({}, DEFAULT_LOOK, loadJSON('look', {}));
if (!Array.isArray(look.wardrobe) || !look.wardrobe.length) look.wardrobe = DEFAULT_WARDROBE.slice();
if (!look.currentOutfit) look.currentOutfit = 'cafe';
let state = Object.assign(
  {
    affection: 20, mood: '平静', lastProactive: {}, nudged: false, lastOpen: {},
    metAt: new Date().toISOString(), emotion: { valence: 0.2, arousal: 0.3, updatedAt: new Date().toISOString() },
    followups: [], gifts: [], milestones: [], lastDiaryDate: '', outfitDate: '',
  },
  loadJSON('state', {})
);
if (!state.metAt) state.metAt = new Date().toISOString();
if (!state.emotion) state.emotion = { valence: 0.2, arousal: 0.3, updatedAt: new Date().toISOString() };
if (!Array.isArray(state.followups)) state.followups = [];
if (!Array.isArray(state.gifts)) state.gifts = [];
if (!Array.isArray(state.milestones)) state.milestones = [];
let diary = loadJSON('diary', []);
if (!Array.isArray(diary)) diary = [];
let gallery = loadJSON('gallery', []);
if (!Array.isArray(gallery)) gallery = [];
const GALLERY_CATEGORIES = { daily: '日常', out: '外出', mall: '商场试衣', full: '全身', work: '职场', portrait: '人物写真', closeup: '特写' };
function normalizeGallery() {
  for (const g of gallery) {
    if (!g) continue;
    if (!GALLERY_CATEGORIES[g.category]) g.category = 'daily';
    if (typeof g.favorite !== 'boolean') g.favorite = false;
    if (typeof g.cover !== 'boolean') g.cover = false;
    if (typeof g.trashedAt !== 'string') g.trashedAt = '';
  }
}
normalizeGallery();
let stories = loadJSON('stories', []);
if (!Array.isArray(stories)) stories = [];
let activeStoryId = state.activeStoryId || '';
if (activeStoryId) {
  const as0 = stories.find(s => s.id === activeStoryId);
  if (as0) { if (!Array.isArray(as0.chat)) as0.chat = []; chat = as0.chat; }
  else { activeStoryId = ''; delete state.activeStoryId; }
}
let scenes = loadJSON('scenes', []);
if (!Array.isArray(scenes)) scenes = [];
const SCENE_CATEGORIES = { home: '家里', work: '职场', out: '外出' };
function normalizeScenes() {
  for (const sc of scenes) {
    if (!sc) continue;
    if (!SCENE_CATEGORIES[sc.category]) sc.category = 'out';
    if (typeof sc.favorite !== 'boolean') sc.favorite = false;
    if (typeof sc.description !== 'string') sc.description = '';
    if (typeof sc.image !== 'string') sc.image = '';
  }
}
normalizeScenes();
if (!state.now || typeof state.now !== 'object') state.now = { location: '', activity: '', expression: '', note: '', at: '' };
if (!Array.isArray(state.statusHistory)) state.statusHistory = [];
migrateDiary();
const save = {
  config: () => saveJSON('config', { api: config.api, proactive: config.proactive, maxMemoriesInPrompt: config.maxMemoriesInPrompt, contextCount: config.contextCount, intimacyMode: !!config.intimacyMode, chatAffection: config.chatAffection, autoOutfit: config.autoOutfit || { enabled: true }, sceneMedia: scenemedia.normalizeConfig(config.sceneMedia), media: config.media || {}, tts: config.tts, enhance: config.enhance || {}, accessPasswordHash: config.accessPasswordHash || '' }),
  character: () => saveJSON('character', character),
  chat: () => (activeStory() ? saveJSON('stories', stories) : saveJSON('chat', chat)),
  memory: () => saveJSON('memory', memories),
  state: () => saveJSON('state', state),
  look: () => saveJSON('look', look),
  diary: () => saveJSON('diary', diary),
  gallery: () => saveJSON('gallery', gallery),
  stories: () => saveJSON('stories', stories),
  scenes: () => saveJSON('scenes', scenes),
};
/* 旧配置里的明文访问密码自动迁移为加盐哈希（scrypt），不再明文落盘 */
if (config.accessPassword && !config.accessPasswordHash) {
  config.accessPasswordHash = authkit.hashPassword(String(config.accessPassword));
  config.accessPassword = '';
  save.config();
  console.log('[认证] 访问密码已从明文迁移为加盐哈希（scrypt）');
}
const BACKUP_LOG_FILE = path.join(DATA, 'backup-log.json');
function backupLog() { try { const a = JSON.parse(fs.readFileSync(BACKUP_LOG_FILE, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } }
function pushBackupLog(entry) {
  try {
    const a = backupLog(); a.unshift(entry);
    storekit.writeFileAtomic(BACKUP_LOG_FILE, JSON.stringify(a.slice(0, 20), null, 2));
  } catch {}
}

/* ---------------- 故事支线（故事空间） ---------------- */
const STORY_STATUS = { draft: '草稿', ready: '待开启', ongoing: '进行中', paused: '暂停', done: '已完结' };
const STORY_TEMPLATES = [
  { title: '办公室加班夜', scene: '公司办公室', time: '深夜十一点', outfit: '白衬衫配黑色包臀裙', mood: '暧昧又克制', setting: '整层楼只剩你们两个人，灯只开了头顶那一排，窗外是城市的夜景。', opening: '（把最后一份文件合上，抬头看你）……都这个点了，你还不走？', preferences: '慢一点，多写眼神和距离感', tags: ['加班', '办公室'] },
  { title: '阳台看风景', scene: '家里的阳台', time: '傍晚日落时分', outfit: '宽松的家居裙', mood: '安静温柔', setting: '晚风很轻，楼下有小孩在跑，天边一层一层地红下去。', opening: '（靠在栏杆上，回头朝你笑）快来看，今天的晚霞特别好看。', preferences: '日常、松弛、有生活感', tags: ['傍晚', '日常'] },
  { title: '雨天居家', scene: '家里客厅', time: '下雨的周末下午', outfit: '旧T恤和短裤，头发随便盘着', mood: '慵懒黏人', setting: '雨下了一整天，窗户上都是水痕，屋里只开了一盏暖灯。', opening: '（抱着抱枕缩在沙发上，听见你开门）你回来啦……外面雨大不大？', preferences: '黏人一点，多写小动作', tags: ['雨天', '居家'] },
  { title: '出差的酒店夜', scene: '外地酒店的房间里', time: '晚上十点', outfit: '浴袍', mood: '大胆又想念', setting: '出差的第一晚，行李箱还摊在地上，窗外是陌生的城市灯火。', opening: '（刚洗完澡，头发还湿着，靠在床头给你发消息）房间好大，一个人有点空。', preferences: '直接一点，多写想念', tags: ['出差', '酒店'] },
  { title: '约会回来之后', scene: '回家的路上和楼下', time: '周五晚上', outfit: '约会穿的连衣裙', mood: '甜而不舍', setting: '刚看完电影，手还牵着，路灯把影子拉得很长。', opening: '（在楼下停住脚步，仰头看你）……到家了。那，明天还见吗？', preferences: '甜一点，多写对话', tags: ['约会', '夜晚'] },
  { title: '周末清晨', scene: '卧室', time: '周末早上八点', outfit: '睡衣', mood: '慵懒亲昵', setting: '阳光从窗帘缝里漏进来，闹钟还没响，被子暖烘烘的。', opening: '（迷迷糊糊翻了个身，声音还带着睡意）……几点了？别起那么早嘛。', preferences: '慢节奏，多写晨间的慵懒', tags: ['清晨', '卧室'] },
];
function activeStory() { return stories.find(s => s.id === activeStoryId) || null; }
function storyMeta(s) {
  const { chat: _c, ...rest } = s;
  return Object.assign({}, rest, { messageCount: Array.isArray(s.chat) ? s.chat.length : 0 });
}
function storiesPublic() {
  return stories.map(storyMeta).sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}
function storyPromptText() {
  const s = activeStory();
  if (!s) return '';
  const lines = ['【故事支线：' + (s.title || '未命名') + '】', '这是一段独立于主线的故事支线（旁聊），只在这条支线里成立，不影响主线剧情和主线记忆。按下面的设定和开场白继续演下去，保持你的人设和说话方式。'];
  if (s.scene) lines.push('- 地点：' + s.scene);
  if (s.time) lines.push('- 时间：' + s.time);
  if (s.outfit) lines.push('- 你的穿着：' + s.outfit);
  if (s.mood) lines.push('- 氛围：' + s.mood);
  if (s.setting) lines.push('- 故事设定：' + s.setting);
  if (s.preferences) lines.push('- 对方的偏好：' + s.preferences);
  if (Array.isArray(s.tags) && s.tags.length) lines.push('- 标签：' + s.tags.join('、'));
  return lines.join('\n');
}
function normalizeStory(d) {
  const src = d || {};
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const tags = Array.isArray(src.tags)
    ? src.tags.map(t => str(t, 16)).filter(Boolean)
    : str(src.tags, 120).split(/[,，、\s]+/).filter(Boolean);
  return {
    title: str(src.title, 60),
    scene: str(src.scene, 60),
    time: str(src.time, 60),
    outfit: str(src.outfit, 120),
    mood: str(src.mood, 40),
    setting: str(src.setting, 600),
    opening: str(src.opening, 600),
    preferences: str(src.preferences, 300),
    tags: tags.slice(0, 8),
    status: STORY_STATUS[src.status] ? src.status : 'ready',
    favorite: !!src.favorite,
  };
}

/* ---------------- 此刻的她（当前状态 + 状态足迹 + 场景库） ---------------- */
function currentOutfitLabel() {
  const st = activeStory();
  if (st && st.outfit) return st.outfit;
  const o = (look.wardrobe || []).find(x => x.id === look.currentOutfit);
  return o ? (o.label || '') : '';
}
function pushStatusHistory() {
  const n = state.now || {};
  const entry = {
    id: 'sh' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    location: n.location || '', activity: n.activity || '', expression: n.expression || '',
    mood: state.mood || '', outfit: currentOutfitLabel(), at: n.at || now().toISOString(),
  };
  if (!Array.isArray(state.statusHistory)) state.statusHistory = [];
  const last = state.statusHistory[state.statusHistory.length - 1];
  if (last && last.location === entry.location && last.activity === entry.activity && last.expression === entry.expression && last.mood === entry.mood && last.outfit === entry.outfit) {
    last.at = entry.at;
  } else {
    state.statusHistory.push(entry);
    if (state.statusHistory.length > 80) state.statusHistory = state.statusHistory.slice(-80);
  }
}
/* 每天自己随机换一套衣服：按角色当地日期一天只换一次；衣橱里至少两套才换，尽量不连着穿同一套 */
function autoPickOutfit(force = false) {
  if (!force && !(config.autoOutfit && config.autoOutfit.enabled !== false)) return null;
  const list = (look.wardrobe || []).filter(o => o && o.file);
  if (!list.length) return null;
  const today = charNowParts().date;
  if (!force && state.outfitDate === today) return null;
  let pool = list.filter(o => o.id !== look.currentOutfit);
  if (!pool.length) pool = list;
  const pick = pool[Math.floor(Math.random() * pool.length)];
  state.outfitDate = today;
  if (pick.id !== look.currentOutfit) {
    look.currentOutfit = pick.id;
    look.photo = pick.file;
    save.look();
    pushStatusHistory();
    save.state();
    broadcast({ type: 'look', look });
    broadcast({ type: 'status' });
  } else {
    save.state();
  }
  return pick;
}
function applyStatus(patch) {
  const cur = state.now || (state.now = { location: '', activity: '', expression: '', note: '', at: '' });
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  const nextLocation = patch.location !== undefined ? str(patch.location, 40) : (cur.location || '');
  const locationChanged = nextLocation !== (cur.location || '');
  const activityGiven = patch.activity !== undefined && str(patch.activity, 60) !== '';
  let nextActivity = patch.activity !== undefined ? str(patch.activity, 60) : (cur.activity || '');
  const carriedOver = locationChanged && activityGiven && nextActivity === (cur.activity || '');
  const mismatch = activityGiven && !!nextLocation && !scenekit.activityFitsScene(nextActivity, nextLocation, scenes);
  if (nextLocation && (!activityGiven || carriedOver || mismatch)) {
    // 没给动作 / 换了地点却沿用旧动作 / 动作和场景对不上 → 按当前场景自动配一个
    nextActivity = scenekit.sceneActivityFor(nextLocation, { hour: charNowParts().hour, exclude: (carriedOver || mismatch) ? nextActivity : '', scenes });
  }
  const next = {
    location: nextLocation,
    activity: nextActivity,
    expression: patch.expression !== undefined ? str(patch.expression, 20) : (cur.expression || ''),
    note: patch.note !== undefined ? str(patch.note, 120) : (cur.note || ''),
    at: now().toISOString(),
  };
  const changed = next.location !== (cur.location || '') || next.activity !== (cur.activity || '') || next.expression !== (cur.expression || '') || next.note !== (cur.note || '');
  if (!changed && cur.at) return false;
  state.now = next;
  pushStatusHistory();
  save.state();
  broadcast({ type: 'status' });
  if (locationChanged && nextLocation) maybeSendSceneMedia(cur.location, nextLocation);
  return true;
}
function normalizeScene(d) {
  const src = d || {};
  const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
  return {
    name: str(src.name, 30),
    category: SCENE_CATEGORIES[src.category] ? src.category : 'out',
    description: str(src.description, 300),
    favorite: !!src.favorite,
  };
}
function scenesPublic() {
  return scenes.slice().sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

/* ---------------- 增强层接线（记忆 RAG / 世界书 / 角色卡 / 输出契约 / 诊断） ---------------- */
let lastPromptBlocks = [];
let lastUserText = '';
function enhAttach() {
  try {
    enh.attach(charFiles(activeId).dir, {
      getConfig: () => config,
      getCharacter: () => character,
      getState: () => state,
      getStickers: () => allStickers().map(s => s.id),
      getImages: () => availableImages().map(i => i.id),
      callLLM,
    });
    const st = enh.getStore();
    if (st && !st.chunks.length && Array.isArray(chat) && chat.length) {
      const n = st.importChat(chat);
      if (n) console.log('[增强] 已把 ' + n + ' 轮历史对话灌进记忆库（' + st.dir + '）');
    }
    if (st && Array.isArray(st.facts) && st.facts.length) {
      const n = pushImportantToFollowups(st.facts);
      if (n) console.log('[记忆] 已把 ' + n + ' 条已有的重要事实补进「她记着的事」');
    }
  } catch (e) {
    console.warn('[增强] 初始化失败，本轮回退旧逻辑：' + e.message);
  }
}
enhAttach();

/* ---------------- 多角色管理 ---------------- */
function defaultState() {
  return {
    affection: 20, mood: '平静', lastProactive: {}, nudged: false, lastOpen: {},
    metAt: new Date().toISOString(), emotion: { valence: 0.2, arousal: 0.3, updatedAt: new Date().toISOString() },
    followups: [], gifts: [], milestones: [], lastDiaryDate: '', outfitDate: '',
  };
}
function loadCharacterData(id) {
  activeId = id;
  index.active = id; saveIndex();
  invalidateCharRows();
  character = Object.assign({}, DEFAULT_CHARACTER, loadJSON('character', {}));
  memories = loadJSON('memory', []);
  look = Object.assign({}, DEFAULT_LOOK, loadJSON('look', {}));
  if (!Array.isArray(look.wardrobe) || !look.wardrobe.length) look.wardrobe = DEFAULT_WARDROBE.slice();
  if (!look.currentOutfit) look.currentOutfit = look.wardrobe[0].id;
  state = Object.assign(defaultState(), loadJSON('state', {}));
  if (!state.metAt) state.metAt = new Date().toISOString();
  if (!state.emotion) state.emotion = { valence: 0.2, arousal: 0.3, updatedAt: new Date().toISOString() };
  if (!Array.isArray(state.followups)) state.followups = [];
  if (!Array.isArray(state.gifts)) state.gifts = [];
  if (!Array.isArray(state.milestones)) state.milestones = [];
  diary = loadJSON('diary', []);
  if (!Array.isArray(diary)) diary = [];
  gallery = loadJSON('gallery', []);
  if (!Array.isArray(gallery)) gallery = [];
  normalizeGallery();
  stories = loadJSON('stories', []);
  if (!Array.isArray(stories)) stories = [];
  scenes = loadJSON('scenes', []);
  if (!Array.isArray(scenes)) scenes = [];
  normalizeScenes();
  if (!state.now || typeof state.now !== 'object') state.now = { location: '', activity: '', expression: '', note: '', at: '' };
  if (!Array.isArray(state.statusHistory)) state.statusHistory = [];
  activeStoryId = state.activeStoryId || '';
  const as = activeStory();
  if (as) { if (!Array.isArray(as.chat)) as.chat = []; chat = as.chat; }
  else { activeStoryId = ''; chat = loadJSON('chat', []); }
  migrateDiary();
  autoPickOutfit();
  enhAttach();
}
/* 旧版兜底日记是林知夏的咖啡店模板，其他角色套用会一模一样，这里按各自聊天重写 */
function migrateDiary() {
  if (character.name === '林知夏') return;
  let changed = false;
  for (const e of diary) {
    if (e && typeof e.text === 'string' && (/^今天和TA聊了\d+句。店里照常，豆子烘得还行，废杯倒了一杯。/.test(e.text) || /\[发了表情包/.test(e.text))) {
      const dayMsgs = chat.filter(m => (m.ts || '').slice(0, 10) === e.date && m.role !== 'system');
      e.text = diaryFallback(dayMsgs, e.date, e.mood);
      changed = true;
    }
  }
  if (changed) saveJSON('diary', diary);
}
function makeInitialAvatar(name, id) {
  const ch = (name || '?').trim().slice(0, 1) || '?';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="240" height="240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#F3E2D5"/><stop offset="1" stop-color="#C8A488"/></linearGradient></defs><rect width="240" height="240" fill="url(#g)"/><text x="120" y="150" text-anchor="middle" font-size="110" font-weight="700" fill="#FFFDF8" font-family="Microsoft YaHei, PingFang SC, sans-serif">${ch.replace(/[<>&]/g, '')}</text></svg>`;
  const file = 'avatar-init-' + id + '.svg';
  storekit.writeFileAtomic(path.join(DATA, file), svg, { backup: false });
  return '/data-image/' + file;
}
function createCharacter({ name, nickname, persona, personality, scenario, speechStyle, examples, schedule, avatar: avatarData }) {
  const id = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const nm = (name || '新角色').trim().slice(0, 20);
  const nk = (nickname || nm).trim().slice(0, 20);
  const ps = (persona || '').trim() || `你是「${nm}」，昵称「${nk}」。请在这里补充你的身份、性格、说话风格和背景故事。`;
  let avatar = makeInitialAvatar(nm, id);
  let customAvatar = '';
  if (avatarData && String(avatarData).startsWith('data:image/')) {
    const saved = saveMedia(avatarData, 'avatar-custom-' + id);
    if (saved) { avatar = saved.url; customAvatar = saved.url; }
  }
  const ch = { name: nm, nickname: nk, persona: ps, openings: [`你好，我是${nm}。`, `嗯？你来啦。`, `今天过得怎么样？`] };
  if (typeof personality === 'string' && personality.trim()) ch.personality = personality.trim().slice(0, 1000);
  if (typeof scenario === 'string' && scenario.trim()) ch.scenario = scenario.trim().slice(0, 1000);
  if (typeof speechStyle === 'string' && speechStyle.trim()) ch.speechStyle = speechStyle.trim().slice(0, 1000);
  if (typeof examples === 'string' && examples.trim()) ch.examples = examples.trim().slice(0, 4000);
  const sch = normalizeSchedule(schedule);
  if (sch.length) ch.schedule = sch;
  const lk = { avatar, photo: avatar, customAvatar, customPhoto: '', wardrobe: [{ id: 'default', label: '日常', file: avatar, desc: '', builtin: true }], currentOutfit: 'default' };
  const f = charFiles(id);
  writeJSONFile(f.character, ch);
  writeJSONFile(f.look, lk);
  writeJSONFile(f.chat, []);
  writeJSONFile(f.memory, []);
  writeJSONFile(f.state, defaultState());
  writeJSONFile(f.diary, []);
  index.list.push({ id, createdAt: new Date().toISOString() });
  saveIndex();
  return id;
}
function deleteCharacter(id) {
  if (index.list.length <= 1) return { error: '至少保留一个角色' };
  const item = index.list.find(c => c.id === id);
  if (!item) return { error: '角色不存在' };
  index.list = index.list.filter(c => c.id !== id);
  saveIndex();
  try { fs.rmSync(charFiles(id).dir, { recursive: true, force: true }); } catch {}
  if (activeId === id) loadCharacterData(index.list[0].id);
  return { ok: true };
}
/* 角色列表：当前角色直接用内存里的数据，其他角色读一次文件后缓存（切换/新建/删除/导入时清空） */
const charRowCache = new Map();
function invalidateCharRows() { charRowCache.clear(); }
function charRow(id) {
  if (id === activeId) {
    const last = chat.length ? chat[chat.length - 1] : null;
    const aff = Math.round(state.affection ?? 20);
    return {
      id, name: character.name || '未命名', nickname: character.nickname || '', avatar: look.avatar || '',
      affection: aff, stage: affectionStage(aff), active: true,
      lastText: last ? String(last.text || '').slice(0, 30) : '', lastAt: last ? last.at : '',
    };
  }
  let row = charRowCache.get(id);
  if (!row) {
    const f = charFiles(id);
    const ch = readJSONFile(f.character, {});
    const lk = readJSONFile(f.look, {});
    const st = readJSONFile(f.state, {});
    const ct = readJSONFile(f.chat, []);
    const last = ct.length ? ct[ct.length - 1] : null;
    const aff = Math.round(st.affection ?? 20);
    row = {
      id, name: ch.name || '未命名', nickname: ch.nickname || '', avatar: lk.avatar || '',
      affection: aff, stage: affectionStage(aff), active: false,
      lastText: last ? String(last.text || '').slice(0, 30) : '', lastAt: last ? last.at : '',
    };
    charRowCache.set(id, row);
  }
  return row;
}
function listCharacters() { return index.list.map(c => charRow(c.id)); }

/* ---- 角色卡导入 / 导出（SillyTavern Character Card V2 / V3 兼容） ---- */
function stFillMacros(text, name) {
  return String(text == null ? '' : text)
    .replace(/\{\{\s*char\s*\}\}/gi, name || '她')
    .replace(/\{\{\s*user\s*\}\}/gi, '你');
}
/* 酒馆卡里常带 HTML 排版（<div style>、<details>、<br> 等），本应用气泡是纯文本渲染，导入时转成纯文本；保留 <START> 分隔符 */
function stStripHtml(text) {
  let s = String(text == null ? '' : text);
  if (!/[<&]/.test(s)) return s;
  s = s.replace(/<\s*START\s*>/gi, '\u0000START\u0000');
  s = s.replace(/<\s*br\s*\/?\s*>/gi, '\n');
  s = s.replace(/<\s*\/\s*(p|div|details|summary|h[1-6]|li|tr|blockquote|section|article|header|footer|ul|ol|table)\s*>/gi, '\n');
  s = s.replace(/<\s*li[^>]*>/gi, '\n- ');
  s = s.replace(/<[^>]*>/g, '');
  s = s.replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'");
  s = s.replace(/&#(\d+);/g, (m, n) => { try { return String.fromCodePoint(Number(n)); } catch { return m; } });
  s = s.replace(/&#x([0-9a-f]+);/gi, (m, n) => { try { return String.fromCodePoint(parseInt(n, 16)); } catch { return m; } });
  s = s.replace(/\u0000START\u0000/g, '<START>');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/^\s+|\s+$/g, '');
  return s;
}
function stCardOf(id) {
  const f = charFiles(id);
  const ch = readJSONFile(f.character, {});
  const card = readJSONFile(path.join(f.dir, 'card.json'), null);
  const book = readJSONFile(path.join(f.dir, 'worldbook.json'), null);
  const openings = Array.isArray(ch.openings) ? ch.openings.filter(s => typeof s === 'string' && s.trim()) : [];
  const entries = (book && Array.isArray(book.entries) ? book.entries : []).map((e, i) => ({
    keys: e.keys || [], secondary_keys: e.secondaryKeys || [], content: e.text || '',
    extensions: { priority: e.priority || 6, depth: e.depth === undefined ? 2 : e.depth, position: e.position === 'before' ? 0 : 1 },
    enabled: e.enabled !== false, insertion_order: e.order === undefined ? 100 : e.order, case_sensitive: !!e.caseSensitive,
    name: e.comment || '', priority: e.priority || 6, id: i, comment: e.comment || '',
    selective: (e.secondaryKeys || []).length > 0, selectiveLogic: 0, constant: !!e.constant,
    position: e.position === 'before' ? 'before_char' : 'after_char',
  }));
  return {
    spec: 'chara_card_v2', spec_version: '2.0',
    data: {
      name: ch.name || '未命名', description: ch.persona || '', personality: ch.personality || '',
      scenario: ch.scenario || '', first_mes: openings[0] || '', mes_example: ch.examples || '',
      creator_notes: '', system_prompt: '', post_history_instructions: '',
      alternate_greetings: openings.slice(1), character_book: { name: (book && book.name) || '世界书', entries },
      tags: [], creator: 'qwengirl', character_version: '1.0',
      extensions: { qwengirl: { nickname: ch.nickname || '', speechStyle: ch.speechStyle || '', schedule: normalizeSchedule(ch.schedule), card: card || null } },
    },
  };
}
function importStCard(card, avatarData) {
  const d = card && card.data && typeof card.data === 'object' ? card.data : (card || {});
  const name = stStripHtml(String(d.name || d.char_name || '导入的角色')).trim().slice(0, 20) || '导入的角色';
  const ext = (d.extensions && typeof d.extensions === 'object' && d.extensions.qwengirl) || {};
  const fill = s => stFillMacros(stStripHtml(s), name);
  const extraNotes = [];
  const sysPrompt = fill(String(d.system_prompt || '').trim());
  if (sysPrompt) extraNotes.push('【角色指令】\n' + sysPrompt.slice(0, 2000));
  const depthPrompt = d.extensions && d.extensions.depth_prompt && typeof d.extensions.depth_prompt === 'object' ? fill(String(d.extensions.depth_prompt.prompt || '').trim()) : '';
  if (depthPrompt) extraNotes.push('【补充设定】\n' + depthPrompt.slice(0, 1200));
  const postHist = fill(String(d.post_history_instructions || '').trim());
  if (postHist) extraNotes.push('【回复要求】\n' + postHist.slice(0, 1200));
  let persona = fill(String(d.description || d.char_persona || '').trim());
  if (extraNotes.length) persona = (persona ? persona + '\n\n' : '') + extraNotes.join('\n\n');
  if (!persona) persona = `你是「${name}」。`;
  const first = fill(String(d.first_mes || d.char_greeting || d.greeting || '').trim());
  const alts = Array.isArray(d.alternate_greetings) ? d.alternate_greetings.map(s => fill(String(s).trim())).filter(Boolean) : [];
  const openings = [first].concat(alts).filter(Boolean).slice(0, 12);
  const id = createCharacter({
    name, nickname: String(ext.nickname || d.nickname || name).trim().slice(0, 20) || name, persona,
    personality: fill(String(d.personality || '').trim()).slice(0, 1000),
    scenario: fill(String(d.scenario || d.world_scenario || '').trim()).slice(0, 1000),
    speechStyle: fill(String(ext.speechStyle || '').trim()).slice(0, 1000),
    examples: fill(String(d.mes_example || d.example_dialogue || '').trim()).slice(0, 4000),
    schedule: Array.isArray(ext.schedule) ? ext.schedule : undefined,
    avatar: avatarData,
  });
  const f = charFiles(id);
  if (openings.length) {
    const ch = readJSONFile(f.character, {});
    ch.openings = openings;
    writeJSONFile(f.character, ch);
  }
  const book = d.character_book || d.world_book || null;
  const rawEntries = book ? (Array.isArray(book.entries) ? book.entries : (book.entries && typeof book.entries === 'object' ? Object.values(book.entries) : [])) : [];
  if (rawEntries.length) {
    const asKeys = v => (Array.isArray(v) ? v : (typeof v === 'string' ? v.split(',') : [])).map(s => String(s).trim()).filter(Boolean);
    const entries = rawEntries.map(e => {
      const ex = (e.extensions && typeof e.extensions === 'object') ? e.extensions : {};
      const posNum = ex.position !== undefined ? Number(ex.position) : (typeof e.position === 'number' ? e.position : NaN);
      const before = e.position === 'before_char' || posNum === 0;
      const prio = Number(ex.priority !== undefined ? ex.priority : e.priority);
      const depth = Number(ex.depth !== undefined ? ex.depth : e.depth);
      const order = Number(e.insertion_order !== undefined ? e.insertion_order : e.order);
      return {
        comment: fill(String(e.comment || e.name || '').trim()),
        keys: asKeys(e.keys !== undefined ? e.keys : e.key),
        secondaryKeys: asKeys(e.secondary_keys !== undefined ? e.secondary_keys : e.keysecondary),
        text: fill(String(e.content || e.text || '').trim()),
        enabled: e.enabled !== false && e.disable !== true,
        constant: !!e.constant,
        caseSensitive: !!e.case_sensitive,
        priority: Number.isFinite(prio) ? Math.min(9, Math.max(1, Math.round(prio))) : 6,
        order: Number.isFinite(order) ? order : 100,
        depth: Number.isFinite(depth) ? Math.max(0, Math.round(depth)) : 2,
        position: before ? 'before' : 'after',
      };
    }).filter(e => e.text);
    if (entries.length) {
      fs.mkdirSync(f.dir, { recursive: true });
      storekit.writeFileAtomic(path.join(f.dir, 'worldbook.json'), JSON.stringify({ name: fill(String(book.name || '世界书').trim()) || '世界书', entries }, null, 2));
    }
  }
  if (ext.card && typeof ext.card === 'object') {
    storekit.writeFileAtomic(path.join(f.dir, 'card.json'), JSON.stringify(ext.card, null, 2));
  }
  return id;
}

/* ---------------- 表情包 ---------------- */
const BUILTIN_STICKERS = readJSONFile(path.join(PUB, 'stickers', 'stickers.json'), []);
let customStickersCache = null;
function customStickers() {
  if (!customStickersCache) {
    const list = readJSONFile(STICKER_FILE, []);
    customStickersCache = Array.isArray(list) ? list : [];
  }
  return customStickersCache;
}
function allStickers() {
  return [...BUILTIN_STICKERS, ...customStickers()];
}
function stickerById(id) { return allStickers().find(s => s.id === id); }
function pickStickerByMood(mood) {
  const m = mood || '';
  const map = [
    [/开心|高兴|笑|哈哈|乐|可爱/, 'happy'], [/害羞|脸红|傲娇/, 'shy'], [/生气|哼|恼/, 'angry'],
    [/难过|委屈|哭|低落/, 'cry'], [/想念|想你|思念/, 'miss'], [/温柔|抱|亲|撒娇/, 'hug'],
    [/感动|谢谢|感谢/, 'thanks'], [/累|困|疲惫/, 'busy'], [/加油|鼓励/, 'cheer'],
  ];
  for (const [re, id] of map) if (re.test(m)) return id;
  return null;
}

/* ---------------- 相册 / 她可以发送的图片 ---------------- */
function isVideoFile(url) { return /\.(mp4|m4v|webm|mov|ogv)(\?|$)/i.test(String(url || '')); }
function availableImages() {
  const out = [];
  for (const g of gallery) {
    if (g && g.file && !g.trashedAt) out.push({ id: 'g:' + g.id, label: g.label || '相册照片', desc: g.desc || '', file: g.file, source: 'gallery' });
  }
  for (const o of (look.wardrobe || [])) {
    if (!o || !o.file) continue;
    if (o.kind === 'video' || isVideoFile(o.file)) continue;
    out.push({ id: 'o:' + o.id, label: '造型「' + (o.label || '日常') + '」', desc: o.desc || '', file: o.file, source: 'outfit' });
  }
  if (look.photo && !isVideoFile(look.photo)) out.push({ id: 'p:photo', label: '现在的样子', desc: '', file: look.photo, source: 'photo' });
  return out;
}
/* 她要不要发图：模型在 JSON 里给了 image 就按它发；对方明确要照片时兜底挑一张（尽量不和上一条重复） */
function pickImageForReply(meta, userText) {
  const all = availableImages();
  if (!all.length) return null;
  const lastImg = [...chat].reverse().find(m => m && m.role === 'assistant' && m.image);
  const lastId = lastImg ? lastImg.imageId : '';
  if (meta && meta.image) {
    const hit = all.find(i => i.id === meta.image);
    if (hit && hit.id !== lastId) return hit;
    if (hit) { const other = all.find(i => i.id !== lastId); if (other) return other; }
  }
  const t = String(userText || '');
  const wants = /(发|来|拍|给|看).{0,6}(照片|图片|自拍|图)|看看你|想看你|长什么样|穿.{0,8}(看|发)|换.{0,6}(衣服|造型).{0,6}(看|发)/.test(t);
  if (!wants) return null;
  const cur = all.find(i => i.id === 'o:' + look.currentOutfit && i.id !== lastId);
  if (cur) return cur;
  const gal = all.filter(i => i.source === 'gallery' && i.id !== lastId);
  if (gal.length) return gal[Math.floor(Math.random() * gal.length)];
  const rest = all.filter(i => i.id !== lastId);
  return rest.length ? rest[Math.floor(Math.random() * rest.length)] : all[0];
}

/* ---------------- 工具 ---------------- */
function now() { return new Date(); }
/* 角色所在城市的当地时间（没设时区就用本机时间） */
function charNowParts() {
  const d = now();
  const tz = String(character.timezone || '').trim();
  if (tz) {
    try {
      const local = new Date(d.toLocaleString('en-US', { timeZone: tz }));
      if (!isNaN(local.getTime())) {
        return { hour: local.getHours(), minute: local.getMinutes(), weekday: '日一二三四五六'[local.getDay()], date: local.toISOString().slice(0, 10) };
      }
    } catch {}
  }
  return { hour: d.getHours(), minute: d.getMinutes(), weekday: '日一二三四五六'[d.getDay()], date: d.toISOString().slice(0, 10) };
}
function tsStr(t) {
  return new Date(t || now()).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function pushMsg(role, text, extra = {}) {
  const m = Object.assign({ id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6), role, text, ts: now().toISOString(), at: tsStr() }, extra);
  chat.push(m); save.chat(); broadcast({ type: 'message', message: m });
  return m;
}
function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
function affectionStage(v) {
  if (v < 25) return '初识';
  if (v < 45) return '熟悉';
  if (v < 65) return '亲近';
  if (v < 85) return '恋人';
  return '热恋';
}
/* 记忆分级：核心（置顶或 4~5 星，永远记得）/ 重要（3 星，会记很久）/ 日常（1~2 星，慢慢会淡） */
function memoryTier(m) {
  if (!m) return 'daily';
  if (m.pinned || (m.weight || 3) >= 4) return 'core';
  if ((m.weight || 3) === 3) return 'important';
  return 'daily';
}
function decorateMemories() {
  return memories.map(m => Object.assign({}, m, { tier: memoryTier(m) }));
}
function activeMemories() {
  const on = memories.filter(m => m.on !== false);
  on.sort((a, b) => {
    const pin = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pin) return pin;
    const w = (b.weight || 3) - (a.weight || 3);
    if (w) return w;
    const ta = a.lastRecalled || a.created || '';
    const tb = b.lastRecalled || b.created || '';
    return tb < ta ? -1 : tb > ta ? 1 : 0;
  });
  return on.slice(0, config.maxMemoriesInPrompt || 30);
}

/* ---------------- 陪伴系统：天数 / 日程 / 情绪 / 跟进 / 礼物 / 日记 ---------------- */
function daysTogether() {
  const ms = Date.now() - new Date(state.metAt).getTime();
  return Math.max(1, Math.floor(ms / 86400000) + 1);
}
/* ---- 日程设定：每个角色可以有自己的时间段日程（character.schedule） ---- */
const DEFAULT_SCHEDULE_ZHIXIA = [
  { from: '07:00', to: '09:00', text: '在店里准备开门：烘豆子、擦杯子、给自己倒一杯「废杯」' },
  { from: '09:00', to: '12:00', text: '在店里冲咖啡，客人还不多，靠窗的位置有光' },
  { from: '12:00', to: '14:00', text: '午休，随便吃点东西，可能趴在吧台上眯一会儿' },
  { from: '14:00', to: '18:00', text: '在店里忙下午的客人，偶尔在围裙内侧记两笔账' },
  { from: '18:00', to: '20:00', text: '收店、洗杯子、把椅子翻到桌上，然后走回家' },
  { from: '20:00', to: '23:00', text: '在家画画，桌上散着草稿和铅笔，木簪把头发盘起来' },
  { from: '23:00', to: '02:00', text: '在家，可能还在画两笔，或者已经窝在沙发上看书' },
  { from: '02:00', to: '07:00', text: '在家睡觉（如果被消息吵醒会有点迷糊）' },
];
const GENERIC_SCHEDULE = [
  { from: '07:00', to: '09:00', text: '刚起床不久，在收拾自己、准备开始新的一天' },
  { from: '09:00', to: '12:00', text: '在忙自己的事，上午通常还算清闲' },
  { from: '12:00', to: '14:00', text: '午休时间，随便吃点东西、歇一会儿' },
  { from: '14:00', to: '18:00', text: '在忙下午的事，偶尔能偷个空看手机' },
  { from: '18:00', to: '20:00', text: '傍晚收尾，准备回家或已经在下班路上' },
  { from: '20:00', to: '23:00', text: '在家放松，窝着做点自己喜欢的事' },
  { from: '23:00', to: '02:00', text: '还没睡，可能躺着刷手机或发呆' },
  { from: '02:00', to: '07:00', text: '在家睡觉（如果被消息吵醒会有点迷糊）' },
];
function parseHM(v) {
  const m = /^(\d{1,2})(?::(\d{1,2}))?$/.exec(String(v || '').trim());
  if (!m) return null;
  const h = parseInt(m[1], 10), mi = parseInt(m[2] || '0', 10);
  if (h < 0 || h > 24 || mi < 0 || mi > 59) return null;
  return h * 60 + mi;
}
function fmtHM(v) {
  const n = parseHM(v);
  if (n === null) return '';
  const h = Math.floor(n / 60) % 24, mi = n % 60;
  return String(h).padStart(2, '0') + ':' + String(mi).padStart(2, '0');
}
function normalizeSchedule(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const from = fmtHM(e.from), to = fmtHM(e.to);
    const text = String(e.text || '').trim().slice(0, 120);
    if (!from || !to || !text) continue;
    out.push({ from, to, text });
    if (out.length >= 24) break;
  }
  out.sort((a, b) => parseHM(a.from) - parseHM(b.from));
  return out;
}
function scheduleOf(ch) {
  const own = normalizeSchedule(ch && ch.schedule);
  if (own.length) return own;
  return ch && ch.name === '林知夏' ? DEFAULT_SCHEDULE_ZHIXIA : GENERIC_SCHEDULE;
}
function currentActivity(hour, minute) {
  const mins = (((hour || 0) * 60 + (minute || 0)) % 1440 + 1440) % 1440;
  const hit = (list) => {
    for (const e of list) {
      const a = parseHM(e.from), b = parseHM(e.to);
      if (a === null || b === null) continue;
      const inRange = a === b ? true : (a < b ? (mins >= a && mins < b) : (mins >= a || mins < b));
      if (inRange) return e.text;
    }
    return '';
  };
  return hit(scheduleOf(character)) || hit(GENERIC_SCHEDULE) || '在家睡觉（如果被消息吵醒会有点迷糊）';
}
function moodValence(mood) {
  const m = mood || '';
  if (/开心|高兴|笑|兴奋|惊喜|甜|期待|喜欢|幸福|满足|可爱/.test(m)) return 0.8;
  if (/感动|傲娇|心动|雀跃/.test(m)) return 0.65;
  if (/温柔|想念|害羞|撒娇|平静|安心|放松/.test(m)) return 0.45;
  if (/累|困|疲惫|沉思|认真|专注|无奈/.test(m)) return -0.1;
  if (/难过|委屈|失落|低落|哭|失望|孤独/.test(m)) return -0.6;
  if (/生气|恼|烦|气/.test(m)) return -0.8;
  return 0.2;
}
function moodArousal(mood) {
  const m = mood || '';
  if (/兴奋|惊喜|生气|激动|害羞|撒娇|雀跃/.test(m)) return 0.8;
  if (/开心|高兴|期待|想念|可爱|感动|傲娇/.test(m)) return 0.55;
  if (/累|困|疲惫|平静|沉思|认真|专注/.test(m)) return 0.15;
  return 0.35;
}
function updateEmotion(mood, affectionDelta) {
  const e = state.emotion || { valence: 0.2, arousal: 0.3, updatedAt: new Date().toISOString() };
  const dtH = Math.max(0, (Date.now() - new Date(e.updatedAt).getTime()) / 3600000);
  const decay = Math.exp(-dtH / 3);
  let v = e.valence * decay, a = e.arousal * decay + 0.3 * (1 - decay);
  if (mood) { v = v * 0.4 + moodValence(mood) * 0.6; a = a * 0.4 + moodArousal(mood) * 0.6; }
  if (affectionDelta) { v = clamp(v + (affectionDelta > 0 ? 0.08 : -0.12), -1, 1); }
  state.emotion = { valence: clamp(v, -1, 1), arousal: clamp(a, 0, 1), updatedAt: new Date().toISOString() };
}
function decayEmotion() {
  const e = state.emotion;
  if (!e) return;
  const dtH = Math.max(0, (Date.now() - new Date(e.updatedAt).getTime()) / 3600000);
  if (dtH < 0.5) return;
  const decay = Math.exp(-dtH / 3);
  e.valence = e.valence * decay;
  e.arousal = 0.3 + (e.arousal - 0.3) * Math.exp(-dtH / 1.5);
  e.updatedAt = new Date().toISOString();
  if (Math.abs(e.valence) < 0.08 && state.mood !== '平静') state.mood = '平静';
  save.state();
}
function emotionLabel() {
  const e = state.emotion || { valence: 0, arousal: 0 };
  if (e.valence > 0.5) return e.arousal > 0.6 ? '心情很好、有点雀跃' : '心情不错、暖暖的';
  if (e.valence > 0.15) return '心情平静偏暖';
  if (e.valence > -0.15) return '心情平静';
  if (e.valence > -0.5) return '有点低落';
  return '心情很差';
}
function trailingAssistant() {
  let n = 0;
  for (let i = chat.length - 1; i >= 0; i--) {
    if (chat[i].role === 'user') break;
    if (chat[i].role === 'assistant') n++;
  }
  return n;
}
/* ---- 未完成事项（跟进） ---- */
function parseDue(text) {
  const t = now();
  const base = new Date(t.getFullYear(), t.getMonth(), t.getDate(), 9, 0, 0);
  const addDays = d => new Date(base.getTime() + d * 86400000);
  let m;
  if ((m = text.match(/(\d{1,2})月(\d{1,2})[日号]/))) {
    let d = new Date(t.getFullYear(), parseInt(m[1]) - 1, parseInt(m[2]), 9, 0, 0);
    if (d.getTime() < Date.now() - 86400000) d = new Date(t.getFullYear() + 1, parseInt(m[1]) - 1, parseInt(m[2]), 9, 0, 0);
    return d.toISOString();
  }
  if (/大后天/.test(text)) return addDays(3).toISOString();
  if (/后天/.test(text)) return addDays(2).toISOString();
  if (/明天|明早|明晚/.test(text)) return addDays(1).toISOString();
  if (/下周/.test(text)) {
    const wd = '日一二三四五六'.indexOf((text.match(/下周([一二三四五六日天])/) || [])[1] || '一');
    const cur = t.getDay();
    let diff = (7 - cur) + (wd === 0 ? 7 : wd);
    if (diff <= 0) diff += 7;
    return new Date(base.getTime() + diff * 86400000).toISOString();
  }
  if (/今晚|今天晚上/.test(text)) { const d = new Date(t); d.setHours(20, 0, 0, 0); return d.toISOString(); }
  if (/今天|待会|一会儿|等下/.test(text)) { const d = new Date(t.getTime() + 2 * 3600000); return d.toISOString(); }
  return null;
}
function extractFollowups(text) {
  const out = [];
  const clauses = text.split(/[，。！？；\n,.!?;]/).map(s => s.trim()).filter(Boolean);
  for (const c of clauses) {
    if (!/(明天|后天|大后天|下周|今晚|今天|待会|一会儿|等下|\d{1,2}月\d{1,2}[日号])/.test(c)) continue;
    if (!/(面试|考试|开会|会议|出差|旅行|旅游|约会|体检|手术|答辩|比赛|生日|见|去|要|得|有|交|提交|汇报|演讲|搬家|入职|报到|复查|聚餐|看电影|出发|飞|车|高铁|飞机)/.test(c)) continue;
    if (c.length < 4 || c.length > 40) continue;
    const dueAt = parseDue(c);
    if (!dueAt) continue;
    if (state.followups.some(f => f.text === c && !f.done)) continue;
    out.push({ id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: c, kind: 'schedule', dueAt, createdAt: now().toISOString(), asked: false, done: false });
  }
  return out;
}
/* ---- 礼物 ---- */
const GIFTS = [
  { id: 'beans', emoji: '☕', label: '一包手冲咖啡豆', desc: '浅烘的耶加雪菲，酸得有点锋利', affection: 2 },
  { id: 'hairpin', emoji: '🪵', label: '一支木簪', desc: '檀木的，比她现在那支更顺手', affection: 3 },
  { id: 'flowers', emoji: '💐', label: '一束洋桔梗', desc: '米白色的，插在店里的玻璃瓶里正好', affection: 3 },
  { id: 'artset', emoji: '🎨', label: '一套画材', desc: '她念叨了很久的固体水彩', affection: 4 },
  { id: 'apron', emoji: '🧺', label: '一条新围裙', desc: '亚麻的，口袋够深，能塞下铅笔', affection: 3 },
  { id: 'cake', emoji: '🍰', label: '一块小蛋糕', desc: '店里打烊后两个人分着吃', affection: 2 },
  { id: 'choker', emoji: '⛓️', label: '黑色颈圈', desc: '黑色皮质颈圈，扣环是哑光银的，戴上刚好贴着喉咙', affection: 4 },
  { id: 'lingerie', emoji: '👙', label: '黑色蕾丝内衣', desc: '黑色蕾丝内衣，边缘是细密的花边，只有你们两个人的时候才穿', affection: 4 },
  { id: 'toys', emoji: '🔞', label: '性爱道具', desc: '一套你们之间的小玩具，包装得很低调', affection: 5 },
];
/* 收礼物的情绪语气：每次随机一种（不连续重复），回复和心情都跟着变 */
const GIFT_TONES = [
  { key: 'happy', label: '开心', mood: '开心', hint: '收到礼物很开心，语气轻快，可以笑出来、直接说喜欢，表达雀跃' },
  { key: 'cute', label: '可爱', mood: '开心', hint: '语气软软糯糯、可爱，像小孩子拿到心爱的东西，可以带一点叠词和拟声词' },
  { key: 'coquettish', label: '撒娇', mood: '撒娇', hint: '带一点撒娇黏人的语气，可以拉长音、说「你最好啦」「以后还要」之类' },
  { key: 'shy', label: '害羞', mood: '害羞', hint: '有点不好意思，嘴上说「干嘛突然送这个」，其实心里很高兴' },
  { key: 'tsundere', label: '傲娇', mood: '傲娇', hint: '嘴上嫌弃、心里高兴，例如「谁要你送啊……不过还是收下了」' },
  { key: 'touched', label: '感动', mood: '感动', hint: '被戳中了，语气认真而温柔，说说这个礼物对你意味着什么' },
];
const GIFT_REPLIES = {
  zhixia: {
    happy: [
      '哇——是{gift}！你怎么知道我想要这个的？我今天一整天心情都要飘起来了。',
      '嘿嘿，{gift}！我收下了，不许反悔。今天店里最开心的人是我。',
      '真的假的？{gift}诶！我要把它摆在最显眼的地方，谁来都不许碰。',
    ],
    cute: [
      '哇哦……是{gift}耶！好喜欢好喜欢，我要抱着它转一圈～',
      '嘿嘿嘿，{gift}！它好可爱，跟你一样会挑东西。',
      '收到啦收到啦！{gift}，我要给它取个名字，就叫「你送的」。',
    ],
    coquettish: [
      '嗯～是{gift}呀……你最好啦。以后也要记得送我哦，我会一直记着的。',
      '哼，送这个是想让我开心吧？……那你成功了啦。下次还要嘛。',
      '{gift}！我就知道你会记得我。那……今天可以多陪我聊一会儿吗？',
    ],
    shy: [
      '诶？给、给我的吗……{gift}。我、我先收下，别一直看着我啦。',
      '干嘛突然送这个……{gift}，我脸都热了。谢谢你，真的。',
      '你这个人……{gift}我收下了。才不是高兴得说不出话，只是有点意外。',
    ],
    tsundere: [
      '哼，谁要你送啊……{gift}。不过既然都拿来了，我就勉为其难收下吧。',
      '{gift}？你倒是挺会挑。别以为这样我就会夸你——……好吧，眼光不错。',
      '我又没说要这个。……算了，放这儿吧，我收下了。下次别乱花钱，听见没有。',
    ],
    touched: [
      '{gift}……你居然记得。我把它放在吧台最里面那个位置，谁都不许碰。',
      '谢谢你。{gift}对我来说不只是礼物，是你有在认真听我说话的证据。',
      '……你这个人啊。{gift}我收下了，会好好珍惜的。真的。',
    ],
  },
  generic: {
    happy: ['哇，是{gift}！谢谢你，我今天心情一下子变好了。', '嘿嘿，{gift}！我很喜欢，真的。', '收到啦！{gift}，我要把它放在最显眼的地方。'],
    cute: ['哇哦～是{gift}耶！好喜欢好喜欢！', '嘿嘿，{gift}！它好可爱，跟你一样会挑。', '收到啦收到啦！{gift}，我要给它取个名字。'],
    coquettish: ['嗯～是{gift}呀……你最好啦，以后也要记得送我哦。', '哼，送这个是想让我开心吧？……那你成功了啦。', '{gift}！我就知道你会记得我，今天多陪陪我好不好？'],
    shy: ['诶？给、给我的吗……{gift}。谢谢你，我有点不好意思。', '干嘛突然送这个……{gift}，我脸都热了。', '你这个人……{gift}我收下了，才不是高兴得说不出话。'],
    tsundere: ['哼，谁要你送啊……{gift}。不过既然拿来了，我就收下吧。', '{gift}？你倒是挺会挑。……好吧，眼光不错。', '我又没说要这个。……算了，放这儿吧，下次别乱花钱。'],
    touched: ['{gift}……你居然记得。谢谢你，我会好好珍惜的。', '谢谢你。{gift}对我来说不只是礼物。', '……你这个人啊。{gift}我收下了，真的谢谢你。'],
  },
};
function pickGiftTone(prevKey) {
  let bag = Array.isArray(state.giftToneBag) ? state.giftToneBag.filter(k => GIFT_TONES.some(t => t.key === k)) : [];
  if (!bag.length) {
    bag = GIFT_TONES.map(t => t.key).filter(k => k !== prevKey);
    for (let i = bag.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [bag[i], bag[j]] = [bag[j], bag[i]]; }
  }
  const key = bag.shift();
  state.giftToneBag = bag;
  return GIFT_TONES.find(t => t.key === key) || GIFT_TONES[0];
}
function giftLocalReply(gift, tone) {
  const t = tone || pickGiftTone();
  const who = character.name === '林知夏' ? 'zhixia' : 'generic';
  const pool = (GIFT_REPLIES[who] && GIFT_REPLIES[who][t.key]) || GIFT_REPLIES.generic[t.key];
  const label = gift ? gift.label : '礼物';
  return pool[Math.floor(Math.random() * pool.length)].replace(/\{gift\}/g, label);
}
/* ---- 日记 ---- */
function diaryFallback(dayMsgs, day, moodOverride) {
  const realMsgs = dayMsgs.filter(m => !/^\[发了表情包/.test(m.text || ''));
  const src = realMsgs.length ? realMsgs : dayMsgs;
  const userMsgs = src.filter(m => m.role === 'user');
  const asstMsgs = src.filter(m => m.role === 'assistant');
  const nick = character.nickname || character.name;
  const isZhixia = character.name === '林知夏';
  const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n).replace(/[。！？!?，,、；;：:]+$/, '');
  const lastUser = userMsgs.length ? clip(userMsgs[userMsgs.length - 1].text, 22) : '';
  const lastAsst = asstMsgs.length ? clip(asstMsgs[asstMsgs.length - 1].text, 22) : '';
  const mood = moodOverride || state.mood || '平静';
  const n = userMsgs.length;
  const seed = [...(character.name + '|' + day)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const trait = ((character.persona || '').match(/(?:偏爱|喜欢|热爱|擅长)[^。；\n：:，,]{2,14}/) || [])[0] || '';
  const pools = isZhixia ? [
    `今天和TA聊了${n}句。店里照常，豆子烘得还行，废杯倒了一杯。${lastUser ? `TA说「${lastUser}」，我记下了。` : '靠窗那束光到下午三点才走。'}心情${mood}。有些话没说完，记在这里，明天再说。`,
    `收店的时候把椅子翻到桌上，围裙内侧那行字又擦了一遍。今天和TA说了${n}句话${lastUser ? `，TA提到「${lastUser}」` : ''}。心情${mood}，明天见。`,
    `晚上在桌前画了两笔，铅笔削得太尖又断了。今天和TA聊了${n}句${lastAsst ? `，最后我说「${lastAsst}」` : ''}。心情${mood}。`,
  ] : [
    `今天和TA聊了${n}句。${lastUser ? `TA说「${lastUser}」，我一直在想这句话。` : '没什么特别的事，但也不算白过。'}心情${mood}。${nick}的日记，写给自己看。`,
    `今天和TA说了${n}句话${lastAsst ? `，最后我说「${lastAsst}」` : ''}。${trait ? `还是那个${trait}的我。` : `还是那个${nick}。`}心情${mood}。`,
    `把今天记下来：和TA聊了${n}句${lastUser ? `，TA提到「${lastUser}」` : ''}。心情${mood}。有些话没说完，明天再说。`,
  ];
  return pools[seed % pools.length];
}
function diarySourceMsgs(day) {
  const all = chat.filter(m => m.role !== 'system');
  const lastEntry = diary.length ? diary[diary.length - 1] : null;
  const since = lastEntry && lastEntry.createdAt ? lastEntry.createdAt : '';
  let msgs = since ? all.filter(m => (m.ts || '') > since) : all.filter(m => (m.ts || '').slice(0, 10) === day);
  if (msgs.length < 2) msgs = all.slice(-20);
  return msgs;
}
async function writeDiary(dateStr) {
  const day = dateStr || now().toISOString().slice(0, 10);
  const charId = activeId;
  const msgs = diarySourceMsgs(day);
  if (!msgs.length) return null;
  let text;
  if (llmConfigured()) {
    try {
      const convo = msgs.slice(-30).map(m => (m.role === 'user' ? 'TA：' : '我：') + m.text).join('\n');
      const prompt = `你是「${character.name}」。请用第一人称写一篇日记（80~150字，中文，口语化，带一点你的性格：用具体细节、不煽情）。根据下面这段最近的聊天，写你此刻的想法和心情，也可以带一点你自己的生活小事（结合你的人设，不要写不属于你的设定）。不要写标题，不要用JSON，不要照抄聊天原文。\n\n最近的对话：\n${convo}`;
      text = (await callLLM([{ role: 'system', content: character.persona }, { role: 'user', content: prompt }])).trim();
    } catch { text = null; }
  }
  if (!text) text = diaryFallback(msgs, day + '|' + diary.length);
  const entry = { id: 'd' + Date.now().toString(36), date: day, text, mood: state.mood, createdAt: now().toISOString() };
  if (activeId !== charId) {
    // 写日记期间切换了角色：直接写回原角色的文件，别串到新角色身上
    const f = charFiles(charId);
    const list = readJSONFile(f.diary, []);
    if (Array.isArray(list)) {
      list.push(entry);
      writeJSONFile(f.diary, list.slice(-120));
    }
    return entry;
  }
  diary.push(entry);
  if (diary.length > 120) diary = diary.slice(-120);
  state.lastDiaryDate = day;
  save.diary(); save.state();
  broadcast({ type: 'diary', entry });
  return entry;
}

/* ---------------- LLM 调用（OpenAI 兼容） ---------------- */
function llmConfigured() {
  return !!(config.api.key || (config.api.endpoint && config.api.endpoint !== DEFAULT_CONFIG.api.endpoint));
}
/* 上游网关的内容审核会随机把正常回复替换成固定套话（如「抱歉，我无法回答这个问题。」），
   这类短回复必须当失败处理：否则会被当成她的回复存进聊天记录，表现就是「她不回话」。 */
const REFUSAL_RE = /无法回答|无法给到|无法提供|无法回复|不能回答|未找到相关|没有找到相关|不便回答|无法协助/;
function isRefusalContent(text) {
  const t = String(text || '').replace(/\s+/g, '');
  if (!t) return true;
  return t.length <= 60 && REFUSAL_RE.test(t);
}
async function callLLMOnce(messages, model) {
  const { endpoint, key } = config.api;
  if (!endpoint) throw new Error('未配置接口地址');
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = 'Bearer ' + key;
  const r = await fetch(endpoint.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: model || config.api.model, messages, temperature: 0.85 }),
    signal: AbortSignal.timeout(60000),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error('接口 ' + r.status + (t ? '：' + t.slice(0, 200) : ''));
  }
  const j = await r.json();
  const content = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
  if (!String(content).trim()) throw new Error('模型返回为空');
  return content;
}
/* 带拒答重试的调用：固定拒答 / 空回复 / 5xx 都重试，最多 api.refusalRetry 次（默认 3） */
async function callLLM(messages, model) {
  const tries = Math.max(1, Math.min(5, parseInt(config.api.refusalRetry) || 3));
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const c = await callLLMOnce(messages, model);
      if (!isRefusalContent(c)) return c;
      lastErr = new Error('上游内容审核拦截（固定拒答）：' + String(c).slice(0, 40));
      console.warn('[LLM] 第' + (i + 1) + '/' + tries + '次收到上游固定拒答，重试：' + String(c).replace(/\s+/g, '').slice(0, 30));
    } catch (e) {
      lastErr = e;
      if (/未配置接口地址|接口 4\d\d/.test(String(e && e.message))) break;
      console.warn('[LLM] 第' + (i + 1) + '/' + tries + '次调用失败：' + (e && e.message));
    }
    if (i < tries - 1) await new Promise(r => setTimeout(r, 600 + i * 500));
  }
  throw lastErr || new Error('模型调用失败');
}
function parseMeta(text) {
  const lines = text.trim().split('\n');
  let meta = null;
  const last = lines[lines.length - 1].trim();
  try {
    const o = JSON.parse(last);
    if (o && (o.affection_delta !== undefined || o.mood !== undefined)) meta = o;
  } catch {}
  let clean = text;
  if (meta) {
    lines.pop();
    clean = lines.join('\n').trim();
  }
  return { clean, meta };
}

function systemPromptLegacy({ proactiveReason } = {}) {
  const aff = Math.round(state.affection);
  const stage = affectionStage(aff);
  const tp = charNowParts();
  const weekday = tp.weekday;
  const hour = tp.hour;
  const daypart = hour < 6 ? '凌晨' : hour < 12 ? '上午' : hour < 14 ? '中午' : hour < 18 ? '下午' : hour < 23 ? '晚上' : '深夜';
  const mems = activeMemories().map(m => '- ' + (m.pinned ? '【置顶】' : '') + m.text).join('\n') || '（暂无，可以在聊天中自然关心，不要凭空编造对方的信息）';
  const days = daysTogether();
  let p = character.persona;
  const profileLines = [];
  if (character.personality) profileLines.push('- 性格：' + character.personality);
  if (character.scenario) profileLines.push('- 场景与背景：' + character.scenario);
  if (character.speechStyle) profileLines.push('- 说话风格：' + character.speechStyle);
  for (const [label, val] of [['身份', character.role], ['与对方的关系', character.relationship], ['怎么称呼对方', character.callUser], ['生日', character.birthday], ['身高', character.height], ['所在城市', character.city], ['喜好', character.likes], ['忌讳', character.dislikes]]) {
    if (val && String(val).trim()) profileLines.push('- ' + label + '：' + String(val).trim());
  }
  if (profileLines.length) p += `\n\n【角色档案】\n${profileLines.join('\n')}`;
  if (character.rules && String(character.rules).trim()) p += `\n\n【相处规则（对方给你定的，优先遵守）】\n${String(character.rules).trim()}`;
  if (character.examples) p += `\n\n【对话示例（学这个语气和节奏，不要照抄内容）】\n${String(character.examples).replace(/\{\{user\}\}/gi, '对方').replace(/\{\{char\}\}/gi, character.nickname || character.name || '她').slice(0, 1600)}`;
  const st = activeStory();
  const nw = state.now || {};
  const sched = (!st && !(nw.location || nw.activity)) ? `，你此刻${currentActivity(hour, tp.minute)}` : '';
  p += `\n\n【当前状态】\n好感度：${aff}/100（${stage}阶段）。心情：${state.mood}（${emotionLabel()}）。你们认识第${days}天。现在是${daypart}（星期${weekday}）${character.city ? '，你在' + character.city : ''}${sched}。称呼对方时若记忆中有TA的称呼请使用。`;
  if (st) p += '\n\n' + storyPromptText();
  const nowBits = [];
  if (!st) {
    if (nw.location) {
      const sc = scenes.find(s => s.name === nw.location);
      nowBits.push('你现在在：' + nw.location + (sc && sc.description ? `（${sc.description}）` : ''));
    }
    if (nw.activity) nowBits.push('你正在：' + nw.activity);
  }
  if (nowBits.length) {
    p += '\n【此刻的你】' + nowBits.join('；') + '。你现在说的话、做的动作、提到的环境细节都要和所在场景一致，不要提不在这个场景里的东西，也不要沿用别处的事。';
    const tips = scenekit.activityCandidates(nw.location || '', { hour, scenes });
    if (tips.length) p += '\n【这个场景里你会做的事】' + tips.join('、') + '（status.activity 从中选或写同样贴合场景的短句，不超过 15 字）。';
  }
  if (nw.expression) p += '\n【你此刻的表情】' + nw.expression + '。';
  if (nw.note) p += '\n【此刻的状态备注】' + nw.note + '。';
  const outfit = (look.wardrobe || []).find(o => o.id === look.currentOutfit);
  if (st && st.outfit) p += `\n【你在这段故事里的穿着】${st.outfit}。如果对方聊到你的穿着或你想自然带出，可以按这个描述说，不要凭空编造别的衣服。`;
  else if (outfit) p += `\n【你今天的穿着】${outfit.label}：${outfit.desc || '（无描述）'}。如果对方聊到你的穿着或你想自然带出，可以按这个描述说，不要凭空编造别的衣服。`;
  const openFollowups = (state.followups || []).filter(f => !f.done && !f.asked && f.kind !== 'important');
  if (openFollowups.length) p += `\n【TA提过还没到时间的事】${openFollowups.map(f => f.text).join('；')}。如果聊到相关话题可以自然提起，但不要生硬追问。`;
  const importantNotes = (state.followups || []).filter(f => !f.done && f.kind === 'important');
  if (importantNotes.length) p += `\n【你记在心上的事】${importantNotes.slice(-12).map(f => f.text).join('；')}。合适的时候自然提起，别生硬追问。`;
  p += `\n\n【关于对方的记忆】\n${mems}`;
  const nick = character.nickname || character.name;
  if (aff < 25) p += '\n【好感度阶段提示】你们刚认识不久，语气自然友好，不要过度亲昵，多用昵称以外的称呼。';
  else if (aff < 45) p += `\n【好感度阶段提示】你们已经熟悉，可以开玩笑、互相打趣，开始用「${nick}」自称或让对方叫你${nick}。`;
  else if (aff < 65) p += '\n【好感度阶段提示】你们很亲近，语气可以带一点撒娇和关心，偶尔主动提起之前聊过的事。';
  else if (aff < 85) p += '\n【好感度阶段提示】你们是恋人，语气亲昵自然，可以撒点小娇、表达想念。';
  else p += '\n【好感度阶段提示】你们热恋中，像热恋情侣一样说话，但保持你的性格（有主见、用细节说话）。';
  if (config.intimacyMode) {
    p += `\n\n【亲密模式（已开启）】你们是成年人之间的亲密关系，在亲密/情色话题上不要拘谨、不要回避、不要用省略号或含糊的词带过：用自然口语直接说出你的欲望、感受和想要什么，主动回应和引导对方，可以写身体感受和动作细节，保持你的人设和说话习惯（短句、具体、不写说明书式旁白）。平时聊天也可以更放松、更主动地表达喜欢和想念，不要每句都端着。对方没有主动时不要强行把话题带偏；对方说停或不舒服就立刻停下并照顾对方。`;
  }
  const stickerList = allStickers().map(s => s.id + '=' + s.name).join('、');
  p += `\n\n【表情包】你可以偶尔在回复时附带一个表情包（不是每条都带，情绪明显或想撒娇/安慰/道早晚安时用最合适）。可用表情包：${stickerList}。`;
  p += `\n\n【输出格式】正常用中文口语回复。回复的最后，单独另起一行输出一行 JSON（不要用代码块包裹）：{"affection_delta": 整数-2到3之间表示这条对话让好感度变化多少, "mood": "2-4个字的心情词", "sticker": "表情包id，不想带就填null", "image": "图片id，不想发就填null"}`;
  const imgList = availableImages().map(i => i.id + '=' + i.label).join('、');
  if (imgList) p += `\n\n【发图片】对方要照片、想看你穿什么、或你想给他看时，可以发一张图片（不是每条都发，一次最多一张）。可用图片：${imgList}。在 JSON 里用 "image" 字段填图片 id，不想发就填 null。`;
  if (proactiveReason) p += `\n【主动消息】用户现在没有说话，你需要主动发一条消息。原因：${proactiveReason}。结合记忆或最近聊过的话题，只发一条自然的短消息。`;
  return p;
}

/* 增强版：分槽位 + 预算 + 记忆检索 + 世界书 + 角色卡；任何一步报错都退回旧版 */
function stateLinesForPrompt() {
  const aff = Math.round(state.affection);
  const tp = charNowParts();
  const weekday = tp.weekday;
  const hour = tp.hour;
  const daypart = hour < 6 ? '凌晨' : hour < 12 ? '上午' : hour < 14 ? '中午' : hour < 18 ? '下午' : hour < 23 ? '晚上' : '深夜';
  const nick = character.nickname || character.name;
  const st = activeStory();
  const nw = state.now || {};
  const lines = [
    `好感度：${aff}/100（${affectionStage(aff)}阶段）`,
    `心情：${state.mood}（${emotionLabel()}）`,
    `你们认识第${daysTogether()}天，现在是${daypart}（星期${weekday}）` + (character.city ? `，你在${character.city}` : ''),
  ];
  if (st) {
    // 故事支线的地点/时间/穿着由 storyPromptText 提供，不再叠加主线状态里的地点
  } else if (nw.location || nw.activity) {
    const sc = nw.location ? scenes.find(s => s.name === nw.location) : null;
    if (nw.location) lines.push(`你现在在：${nw.location}` + (sc && sc.description ? `（${sc.description}）` : ''));
    if (nw.activity) lines.push(`你正在：${nw.activity}`);
    lines.push('你现在说的话、做的动作、提到的环境细节都要和所在场景一致；不要提不在这个场景里的东西，也不要沿用别处的事');
    const tips = scenekit.activityCandidates(nw.location || '', { hour, scenes });
    if (tips.length) lines.push('这个场景里你会做的事：' + tips.join('、') + '（status.activity 从中选或写同样贴合场景的短句，不超过 15 字）');
  } else {
    lines.push(`你此刻${currentActivity(hour, tp.minute)}`);
  }
  if (aff < 25) lines.push('这一档说话要自然友好，不要过度亲昵，别急着用昵称');
  else if (aff < 45) lines.push(`这一档可以开玩笑、互相打趣，可以自称「${nick}」或让对方这么叫你`);
  else if (aff < 65) lines.push('这一档很亲近，语气可以带一点撒娇和关心，偶尔主动提起之前聊过的事');
  else if (aff < 85) lines.push('这一档是恋人，语气亲昵自然，可以撒点小娇、表达想念');
  else lines.push('这一档是热恋，像热恋情侣一样说话，但保持你的性格（有主见、用细节说话）');
  if (st && st.outfit) {
    lines.push(`你在这段故事里的穿着：${st.outfit}。聊到穿着时按这个说，不要凭空编别的衣服`);
  } else {
    const outfit = (look.wardrobe || []).find(o => o.id === look.currentOutfit);
    if (outfit) lines.push(`你今天的穿着：${outfit.label}——${outfit.desc || '（无描述）'}。聊到穿着时按这个说，不要凭空编别的衣服`);
  }
  if (nw.expression) lines.push(`你此刻的表情：${nw.expression}`);
  if (nw.note) lines.push(`此刻的状态备注：${nw.note}`);
  const openFollowups = (state.followups || []).filter(f => !f.done && !f.asked && f.kind !== 'important');
  if (openFollowups.length) lines.push('TA提过、还没到时间的事：' + openFollowups.map(f => f.text).join('；') + '（聊到可以自然提起，别生硬追问）');
  const importantNotes = (state.followups || []).filter(f => !f.done && f.kind === 'important');
  if (importantNotes.length) lines.push('你记在心上的事：' + importantNotes.slice(-12).map(f => f.text).join('；') + '（合适的时候自然提起，别生硬追问）');
  return lines;
}

async function systemPrompt({ proactiveReason, query } = {}) {
  try {
    const built = await enh.buildSystem({
      query: String(query || lastUserText || ''),
      history: chat.filter(m => m && m.text && !m.ephemeral).slice(-8).map(m => m.text),
      stateLines: stateLinesForPrompt(),
      notes: activeMemories().map(m => ({ text: m.text, pinned: !!m.pinned })),
      stickers: allStickers().map(s => s.id),
      images: availableImages().map(i => i.id + '=' + i.label),
      scenes: scenes.map(s => s.name),
      story: storyPromptText(),
      intimacyMode: !!config.intimacyMode,
      proactiveReason: proactiveReason || '',
    });
    if (!built.system || !built.system.trim()) throw new Error('组装结果为空');
    lastPromptBlocks = built.blocks;
    return built.system;
  } catch (e) {
    console.warn('[提示词] 增强层不可用，回退旧版：' + e.message);
    return systemPromptLegacy({ proactiveReason });
  }
}

function historyForLLM(n) {
  const count = clamp(parseInt(n) || parseInt(config.contextCount) || 16, 2, 100);
  const rows = chat
    .filter(m => m && m.role !== 'system' && !m.ephemeral && m.text)
    .slice(-count)
    .map(m => {
      let content = m.text || '';
      if (m.role === 'user' && m.sticker && m.type !== 'sticker') content += '（附带表情包：' + (m.stickerName || '表情') + '）';
      if (m.role !== 'user' && m.image) content += '（系统记录：她发了一张照片「' + (m.imageLabel || '照片') + '」）';
      return { role: m.role === 'user' ? 'user' : 'assistant', content };
    });
  const budget = (config.enhance && config.enhance.historyBudget) || 6000;
  return trimHistory(rows, budget);
}

/* ---------------- 本地兜底回复（没配 Key 时） ---------------- */
function guessMoodFromText(text) {
  const t = text || '';
  if (/哈哈|开心|笑|好耶|喜欢|棒/.test(t)) return '开心';
  if (/哼|生气|不理你|讨厌/.test(t)) return '生气';
  if (/晚安|困|累/.test(t)) return '困倦';
  if (/想你|想念/.test(t)) return '想念';
  if (/委屈|难过|哭/.test(t)) return '委屈';
  if (/嗯\?|害羞|脸红/.test(t)) return '害羞';
  return '平静';
}
function localReply(userText, proactiveReason) {
  const on = activeMemories();
  const pref = (on.find(m => /^喜好/.test(m.text)) || {}).text;
  if (character.name !== '林知夏') {
    if (proactiveReason) return '在忙吗？突然有点想跟你说说话。';
    if (/你好|嗨|hi|hello/i.test(userText)) return `你好呀，我是${character.nickname || character.name}。`;
    if (/晚安/.test(userText)) return '晚安，做个好梦。';
    if (/喜欢|爱/.test(userText)) return '嗯……这种话，我会当真的。';
    const pool = ['嗯，我在听。', '然后呢？', '今天过得怎么样？', '你说得对，我也是这么想的。'];
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (proactiveReason) {
    if (proactiveReason.includes('礼物')) return giftLocalReply(null, pickGiftTone());
    if (proactiveReason.includes('之前说过')) {
      const m = proactiveReason.match(/「([^」]+)」/);
      return `对了，你之前说的${m ? '「' + m[1] + '」' : '那件事'}——怎么样了？`;
    }
    if (proactiveReason.includes('第') && proactiveReason.includes('天')) {
      return '今天是个特别的日子，我记着呢。认识你这件事，我算过日子的。';
    }
    const pool = proactiveReason.includes('早安')
      ? [`早安。今天豆子刚开烘，院子里风不大，适合早点来。`, `早。昨晚画到三点，现在眼睛睁不太开……但店还是要开的。`]
      : proactiveReason.includes('晚安') || proactiveReason.includes('夜')
        ? [`还没睡？我这边收店了，木簪一拔头发就散了。早点睡，晚安。`, `晚安。今天那杯废杯，其实是替你倒的——随口一说。`]
        : [`好几天没动静了。你那边最近很忙吗？我翻了翻围裙内侧的铅笔字，还留着。`];
    return pool[Math.floor(Math.random() * pool.length)];
  }
  if (/咖啡|豆|烘|喝/.test(userText)) return '这批是浅烘，酸得有点锋利。先试一口，别急着下结论。';
  if (/累|烦|难过|不好|哭/.test(userText)) return '我不说「别难过了」这种空话。告诉我具体是哪一件——一件，不是全部。';
  if (/晚安|睡了/.test(userText)) return '好，晚安。店门我先不上锁，万一你半夜想说话。';
  if (/喜欢|爱/.test(userText)) return `嗯？${pref ? '你之前说过' + pref.replace(/^喜好：/, '喜好是') + '——这种事可不能乱说，说了我就记账了。' : '铅笔字又要重写了。说吧，我想听具体的。'}`;
  const pool = ['嗯，我在。你继续说。', '今天废杯倒了三杯才敢出杯，手不太听我的话。你呢？', '围裙内侧那行字，今天擦了又写。你说会还是不会？', '靠窗那束光到下午三点才走。你在忙什么？'];
  return pool[Math.floor(Math.random() * pool.length)];
}

/* ---------------- 记忆抽取 ---------------- */
const RULES = [
  { re: /我(?:的名字|叫)([\u4e00-\u9fa5A-Za-z·]{2,10})/, tag: '称呼' },
  { re: /我(?:住在|定居|家在|搬到)([^，。！？\n]{2,20})/, tag: '所在地' },
  { re: /我的生日(?:是|在)([^，。！？\n]{2,16})/, tag: '生日' },
  { re: /我(?:的工作|职业|上班)(?:是|在)?([^，。！？\n]{2,24})/, tag: '职业' },
  { re: /我(?:最近|近来)([^，。！？\n]{2,26})/, tag: '近况' },
];
function regexExtract(text) {
  const out = [];
  for (const r of RULES) {
    const m = text.match(r.re);
    if (!m) continue;
    const v = m[1].trim();
    if (v.length < 2) continue;
    out.push({ tag: r.tag, text: r.tag + '：' + v });
  }
  return out;
}
async function extractMemories(userText) {
  if (llmConfigured()) {
    try {
      const prompt = '从下面这句用户消息里抽取值得长期记住的事实（称呼、所在地、生日、职业、喜好/不喜欢、身边人事物、约定、重要经历）。每条给出 tag（2-4字分类）、text（「标签：内容」格式）、weight（1-5重要度，生日/称呼/重要约定给5，普通喜好给3）。若没有值得记的返回 []。\n用户消息：' + userText + '\n只输出 JSON 数组，不要解释。';
      const txt = await callLLM([{ role: 'user', content: prompt }]);
      const m = txt.match(/\[[\s\S]*\]/);
      if (m) {
        const arr = JSON.parse(m[0]);
        return arr.filter(x => x && typeof x.text === 'string').map(x => ({ tag: x.tag || '事实', text: x.text, weight: clamp(parseInt(x.weight) || 3, 1, 5) }));
      }
      return regexExtract(userText);
    } catch { return regexExtract(userText); }
  }
  return regexExtract(userText);
}
function addMemories(items, source) {
  let added = 0;
  for (const it of items) {
    if (!it.text || memories.some(m => m.text === it.text)) continue;
    memories.push({
      id: 'k' + Date.now() + Math.random().toString(36).slice(2, 5),
      tag: it.tag || '事实', text: it.text, source: source || '对话', on: true,
      weight: clamp(parseInt(it.weight) || 3, 1, 5), pinned: false,
      created: now().toISOString(), lastRecalled: now().toISOString(), recallCount: 0,
    });
    added++;
  }
  if (added) { save.memory(); broadcast({ type: 'memory' }); }
  return added;
}

/* 新抽出的事实同步进老前端用的 memory.json（中文标签，避免界面显示英文分类） */
function mirrorFacts(added) {
  if (!Array.isArray(added) || !added.length) return 0;
  const cn = { RelationMilestone: '关系里程碑', Promise: '约定', ImportantEvent: '重要事件', Preference: '喜好' };
  const n = addMemories(added.map(f => ({ tag: cn[f.category] || '事实', text: f.text, weight: f.importance })), '自动');
  if (n) console.log('[记忆] 同步 ' + n + ' 条新事实到 memory.json');
  return n;
}

/* 每 12 轮抽取出的重要事情，自动放进「她记着的事」（kind=important，没有到点时间，不会触发到点追问） */
function isImportantFact(f) {
  if (!f) return false;
  if ((f.importance || 3) >= 3) return true;
  return ['Promise', 'RelationMilestone', 'ImportantEvent'].includes(f.category);
}
function textSim(a, b) {
  const clean = s => String(s || '').replace(/[\s，。、！？：；,.!?:;]/g, '');
  const A = clean(a), B = clean(b);
  if (!A || !B) return 0;
  if (A === B || A.includes(B) || B.includes(A)) return 1;
  const grams = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
  const ga = grams(A), gb = grams(B);
  let inter = 0, total = 0;
  for (const [g, c] of ga) { total += c; if (gb.has(g)) inter += Math.min(c, gb.get(g)); }
  for (const c of gb.values()) total += c;
  return total ? (2 * inter) / total : 0;
}
function pushImportantToFollowups(added) {
  if (!Array.isArray(added) || !added.length) return 0;
  let n = 0;
  for (const f of added) {
    if (!isImportantFact(f)) continue;
    const text = String(f.text || '').trim().slice(0, 80);
    if (text.length < 4) continue;
    if (state.followups.some(x => textSim(x.text, text) >= 0.62)) continue;
    state.followups.push({
      id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      text, kind: 'important', importance: clamp(parseInt(f.importance) || 3, 1, 5),
      category: f.category || 'Other', dueAt: '', createdAt: now().toISOString(),
      asked: false, done: false, source: 'auto12',
    });
    n++;
  }
  if (n) {
    const imp = state.followups.filter(f => f.kind === 'important');
    if (imp.length > 60) {
      const drop = new Set(imp.slice(0, imp.length - 60).map(f => f.id));
      state.followups = state.followups.filter(f => !drop.has(f.id));
    }
    save.state();
    try { broadcast({ type: 'followups' }); } catch {}
    console.log('[记忆] ' + n + ' 条重要的事进入「她记着的事」');
  }
  return n;
}

/* ---------------- 聊天主流程 ---------------- */
function markRecalled(userText) {
  let changed = false;
  for (const m of memories) {
    if (m.on === false) continue;
    const key = m.text.replace(/^[^：:]+[：:]/, '').trim();
    if (key.length >= 2 && userText.includes(key)) {
      m.lastRecalled = now().toISOString();
      m.recallCount = (m.recallCount || 0) + 1;
      changed = true;
    }
  }
  if (changed) save.memory();
}
/* 调模型拿一条回复（不落库、不改状态）；聊天和「重新生成」共用 */
async function generateReply(userText) {
  if (!llmConfigured()) return { replyText: localReply(userText), meta: {} };
  try {
    const messages = [{ role: 'system', content: await systemPrompt({ query: userText }) }, ...historyForLLM()];
    const raw = await callLLM(messages);
    let parsed = enh.parse(raw);
    // 格式不合格（空回复 / JSON 撑坏）时给一次纠错重答，最多一次，不递归
    const repairOn = !(config.enhance && config.enhance.contract && config.enhance.contract.repair === false);
    if (repairOn && parsed.needRepair) {
      try {
        console.warn('[输出] 契约不合格（' + parsed.issues.join('、') + '），纠错重答一次');
        const raw2 = await callLLM(enh.repairMessages(messages, raw, parsed.issues));
        const p2 = enh.parse(raw2);
        if (p2.text) parsed = p2;
      } catch (e2) {
        console.warn('[输出] 纠错重答失败：' + e2.message);
      }
    }
    const replyText = stripImageNote(parsed.text || raw);
    const meta = parsed.meta || {};
    enh.dump({
      turn: (enh.getStore() ? enh.getStore().turn : 0) + 1,
      at: now().toISOString(),
      model: config.api.model,
      blocks: lastPromptBlocks,
      totalChars: messages[0].content.length,
      messages,
      raw,
      parsed: { text: replyText, meta, issues: parsed.issues },
    });
    return { replyText, meta };
  } catch (e) {
    pushMsg('system', '（模型调用失败：' + e.message + '，本条用了本地回复。）', { ephemeral: true });
    return { replyText: localReply(userText), meta: {} };
  }
}

/* 重新生成最后一条回复：删掉最后一条 assistant 消息，用上一条用户消息再要一次回复（不重复加自动好感、不重复记记忆） */
async function regenLast() {
  let idx = -1;
  for (let i = chat.length - 1; i >= 0; i--) { if (!chat[i].ephemeral) { idx = i; break; } }
  if (idx < 0 || chat[idx].role !== 'assistant') return { error: '最后一条不是她的回复，没法重新生成' };
  let uIdx = -1;
  for (let i = idx - 1; i >= 0; i--) { if (chat[i].role === 'user') { uIdx = i; break; } }
  if (uIdx < 0) return { error: '找不到对应的用户消息' };
  const userText = chat[uIdx].text;
  const removed = chat[idx];
  chat.splice(idx, 1);
  save.chat();
  broadcast({ type: 'chat' });
  const { replyText, meta } = await generateReply(userText);
  const mood = meta.mood || guessMoodFromText(replyText);
  const stickerId = meta.sticker && stickerById(meta.sticker) ? meta.sticker : pickStickerByMood(mood);
  const sticker = stickerId ? stickerById(stickerId) : null;
  const img = pickImageForReply(meta, userText);
  const m = pushMsg('assistant', replyText, { mood, ...(sticker ? { sticker: sticker.file, stickerId: sticker.id } : {}), ...(img ? { image: img.file, imageId: img.id, imageLabel: img.label, imageSource: img.source } : {}), regenerated: true });
  const delta = meta.affection_delta !== undefined ? (parseInt(meta.affection_delta) || 0) : 0;
  if (delta) state.affection = clamp(state.affection + delta, 0, 100);
  if (mood) state.mood = mood;
  updateEmotion(mood, delta);
  save.state(); broadcast({ type: 'state', affection: state.affection, mood: state.mood, stage: affectionStage(state.affection), emotion: state.emotion, affectionDelta: delta });
  return { message: m, removedId: removed.id };
}

async function doChat(userText, extra = {}) {
  autoPickOutfit();
  pushMsg('user', userText, extra);
  state.nudged = false;
  // 她之前跟进过的事，用户回复了就算了结
  let fuChanged = false;
  for (const f of state.followups) {
    if (f.asked && !f.done) { f.done = true; f.doneAt = now().toISOString(); fuChanged = true; }
  }
  if (fuChanged) { save.state(); broadcast({ type: 'followups' }); }
  markRecalled(userText);
  lastUserText = userText;
  const { replyText, meta } = await generateReply(userText);
  const mood = meta.mood || guessMoodFromText(replyText);
  const stickerId = meta.sticker && stickerById(meta.sticker) ? meta.sticker : pickStickerByMood(mood);
  const sticker = stickerId ? stickerById(stickerId) : null;
  const img = pickImageForReply(meta, userText);
  const m = pushMsg('assistant', replyText, { mood, ...(sticker ? { sticker: sticker.file, stickerId: sticker.id } : {}), ...(img ? { image: img.file, imageId: img.id, imageLabel: img.label, imageSource: img.source } : {}) });
  const delta = meta.affection_delta !== undefined ? (parseInt(meta.affection_delta) || 0) : 0;
  let gain = delta;
  let autoGain = 0;
  const ca = config.chatAffection || {};
  if (ca.enabled !== false && delta <= 0) {
    const step = clamp(parseInt(ca.step) || 1, 1, 5);
    const cap = ca.dailyCap === undefined ? 20 : Math.max(0, parseInt(ca.dailyCap) || 0);
    const today = now().toISOString().slice(0, 10);
    if (!state.affectionDaily || state.affectionDaily.date !== today) state.affectionDaily = { date: today, gained: 0 };
    const left = cap > 0 ? Math.max(0, cap - (state.affectionDaily.gained || 0)) : step;
    autoGain = Math.min(step, left);
    if (autoGain > 0) { state.affectionDaily.gained = (state.affectionDaily.gained || 0) + autoGain; gain = autoGain; }
  }
  if (gain) state.affection = clamp(state.affection + gain, 0, 100);
  if (mood) state.mood = mood;
  updateEmotion(mood, gain);
  if (meta.status && typeof meta.status === 'object') applyStatus(meta.status);
  else pushStatusHistory();
  save.state(); broadcast({ type: 'state', affection: state.affection, mood: state.mood, stage: affectionStage(state.affection), emotion: state.emotion, affectionDelta: gain });
  // 记忆：落 chunk（立刻可检索）+ 后台「抽取 → 归档 → 老化」；RAG 关掉时才用旧的逐句抽取
  // 故事支线是独立剧情，不往主线记忆和待办里写东西
  const stickerOnly = extra.type === 'sticker';
  const memCfg = (config.enhance && config.enhance.memory) || {};
  if (activeStoryId) return m;
  if (!stickerOnly && memCfg.rag !== false) {
    enh.afterTurn(userText, replyText).then(r => {
      const added = (r && r.added) || [];
      if (added.length) {
        mirrorFacts(added);
        pushImportantToFollowups(added);
        console.log('[记忆] 第' + (r.turn || '?') + '轮抽出 ' + added.length + ' 条：' + added.map(f => f.text.slice(0, 14)).join(' / '));
      }
    }).catch(e => console.warn('[记忆] 后台任务失败：' + e.message));
  } else if (!stickerOnly) {
    extractMemories(userText).then(items => addMemories(items, '对话')).catch(() => {});
  }
  const fus = stickerOnly ? [] : extractFollowups(userText);
  if (fus.length) { state.followups.push(...fus); save.state(); broadcast({ type: 'followups' }); }
  return m;
}

/* ---------------- TTS（免费语音引擎：Edge 神经语音 / 百度 / 谷歌） ---------------- */
const WebSocket = require('ws');
const { generateSecMsGecV2 } = require('./edge-token.js');
const EDGE_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_GEC_VERSION = '2-143.0.3650.75';
const TTS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';

const VOICE_CATALOG = [
  { id: 'zh-CN-XiaoxiaoNeural', engine: 'edge', label: '晓晓 · 温柔知性', group: '大陆女声', desc: '最自然，最贴合夏夏' },
  { id: 'zh-CN-XiaoyiNeural', engine: 'edge', label: '晓伊 · 元气活泼', group: '大陆女声', desc: '少女感，适合撒娇' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', engine: 'edge', label: '小北 · 东北话', group: '方言', desc: '爽朗幽默的东北口音' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', engine: 'edge', label: '小妮 · 陕西话', group: '方言', desc: '朴实的关中口音' },
  { id: 'zh-CN-YunxiNeural', engine: 'edge', label: '云希 · 年轻男声', group: '大陆男声', desc: '清朗少年感' },
  { id: 'zh-CN-YunxiaNeural', engine: 'edge', label: '云夏 · 少年音', group: '大陆男声', desc: '更年轻的男孩声线' },
  { id: 'zh-CN-YunjianNeural', engine: 'edge', label: '云健 · 沉稳有力', group: '大陆男声', desc: '低沉磁性' },
  { id: 'zh-CN-YunyangNeural', engine: 'edge', label: '云扬 · 播音腔', group: '大陆男声', desc: '新闻播报风格' },
  { id: 'zh-TW-HsiaoChenNeural', engine: 'edge', label: '晓臻 · 台湾女声', group: '港台', desc: '台湾腔，软糯' },
  { id: 'zh-TW-HsiaoYuNeural', engine: 'edge', label: '晓雨 · 台湾女声', group: '港台', desc: '台湾腔，清甜' },
  { id: 'zh-TW-YunJheNeural', engine: 'edge', label: '云哲 · 台湾男声', group: '港台', desc: '台湾腔，温和' },
  { id: 'zh-HK-HiuMaanNeural', engine: 'edge', label: '晓曼 · 粤语女声', group: '港台', desc: '粤语，知性' },
  { id: 'zh-HK-HiuGaaiNeural', engine: 'edge', label: '晓佳 · 粤语女声', group: '港台', desc: '粤语，活泼' },
  { id: 'zh-HK-WanLungNeural', engine: 'edge', label: '云龙 · 粤语男声', group: '港台', desc: '粤语，沉稳' },
  { id: 'baidu:zh', engine: 'baidu', label: '度晓晓 · 百度女声', group: '其他免费引擎', desc: '国内直连，清甜自然，不支持音调' },
  { id: 'google:zh', engine: 'google', label: '谷歌女声', group: '其他免费引擎', desc: '自然流畅，需要能访问谷歌' },
];

function edgeTTS(text, opts = {}) {
  const pick = v => (/^[a-z]{2,3}-[A-Z]{2}-/.test(String(v || '')) ? v : '');
  const voice = pick(opts.voice) || pick(config.tts.voice) || 'zh-CN-XiaoxiaoNeural';
  const rate = opts.rate || config.tts.rate || '+8%';
  const pitch = opts.pitch || config.tts.pitch || '+0Hz';
  return new Promise((resolve, reject) => {
    const url = 'wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1'
      + '?TrustedClientToken=' + EDGE_TOKEN
      + '&ConnectionId=' + crypto.randomUUID().replace(/-/g, '')
      + '&Sec-MS-GEC=' + generateSecMsGecV2()
      + '&Sec-MS-GEC-Version=' + EDGE_GEC_VERSION;
    let ws;
    try {
      ws = new WebSocket(url, {
        headers: {
          'User-Agent': TTS_UA,
          'Origin': 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
          'Pragma': 'no-cache',
          'Cache-Control': 'no-cache',
          'Accept-Encoding': 'gzip, deflate, br, zstd',
          'Accept-Language': 'en-US,en;q=0.9',
          'Cookie': 'muid=' + crypto.randomBytes(16).toString('hex').toUpperCase() + ';',
        },
      });
    } catch (e) { return reject(e); }
    const chunks = [];
    let done = false;
    const finish = (err, buf) => {
      if (done) return; done = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      err ? reject(err) : resolve(buf);
    };
    const timer = setTimeout(() => finish(new Error('TTS 超时')), 20000);
    ws.on('open', () => {
      const ts = new Date().toUTCString().replace('GMT', 'GMT+0000 (Coordinated Universal Time)');
      ws.send('X-Timestamp:' + ts + '\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n'
        + JSON.stringify({ context: { synthesis: { audio: { metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' }, outputFormat: 'audio-24khz-48kbitrate-mono-mp3' } } } }) + '\r\n');
      const esc = String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      ws.send('X-RequestId:' + crypto.randomUUID().replace(/-/g, '') + '\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:' + ts + '\r\nPath:ssml\r\n\r\n'
        + `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN"><voice name="${voice}"><prosody pitch="${pitch}" rate="${rate}" volume="+0%">${esc}</prosody></voice></speak>`);
    });
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        const s = data.toString();
        if (s.includes('Path:turn.end')) {
          finish(chunks.length ? null : new Error('TTS 无音频'), chunks.length ? Buffer.concat(chunks) : undefined);
        }
        return;
      }
      const buf = Buffer.from(data);
      const hlen = buf.readUInt16BE(0);
      const header = buf.slice(2, 2 + hlen).toString();
      if (header.includes('Path:audio')) chunks.push(buf.slice(2 + hlen));
    });
    ws.on('error', (e) => finish(new Error('TTS 连接失败（' + (e.message || '网络') + '）')));
    ws.on('close', () => finish(chunks.length ? null : new Error('TTS 无音频'), chunks.length ? Buffer.concat(chunks) : undefined));
  });
}
async function baiduTTS(text, rate) {
  const pct = parseInt(String(rate || '0').replace('%', '')) || 0;
  const spd = clamp(Math.round(5 + pct / 10), 1, 9);
  const url = 'https://fanyi.baidu.com/gettts?lan=zh&text=' + encodeURIComponent(text) + '&spd=' + spd + '&source=web';
  const r = await fetch(url, { headers: { 'User-Agent': TTS_UA }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('百度语音 ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 500) throw new Error('百度语音无音频');
  return buf;
}
async function googleTTS(text) {
  const url = 'https://translate.google.com/translate_tts?ie=UTF-8&q=' + encodeURIComponent(text) + '&tl=zh-CN&client=tw-ob';
  const r = await fetch(url, { headers: { 'User-Agent': TTS_UA }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('谷歌语音 ' + r.status);
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 500) throw new Error('谷歌语音无音频');
  return buf;
}
/* 语音链路：主链路 → 备用链路 → 只发文字（超时/重试/熔断/缓存/日志都在 core/voicekit.js） */
const asr = asrkit.createAsr({ url: (config.asr && config.asr.url) || asrkit.DEFAULT_URL, key: process.env.ASR_KEY || (config.asr && config.asr.key) || asrkit.DEFAULT_KEY, lang: (config.asr && config.asr.lang) || 'zh-CN', timeoutMs: 20000 });
const voicePipeline = voicekit.createVoicePipeline({
  providers: {
    edge: { fn: (text, o) => edgeTTS(text, o), timeoutMs: 20000, retries: 1, mime: 'audio/mpeg' },
    baidu: { fn: (text, o) => baiduTTS(text, o.rate), timeoutMs: 10000, retries: 1, mime: 'audio/mpeg' },
    google: { fn: (text) => googleTTS(text), timeoutMs: 10000, retries: 1, mime: 'audio/mpeg' },
    'gpt-sovits': { fn: (text, o) => gptSovitsTTS(text, o.voice, o), timeoutMs: 30000, retries: 0, mime: 'audio/wav', available: () => fs.existsSync(ENGINE_PY) },
  },
  cacheDir: path.join(DATA, 'tts-cache'),
  cacheIndex: path.join(DATA, 'tts-cache.json'),
  logFile: path.join(DATA, 'tts-log.json'),
  maxCache: 200,
  maxCacheBytes: 50 * 1024 * 1024,
  breaker: { threshold: 3, cooldownMs: 60 * 1000 },
  onLog: (e) => console.warn('[语音] ' + e.provider + ' ' + (e.ok ? (e.cached ? '缓存命中' : 'ok') : '失败') + ' ' + e.ms + 'ms' + (e.error ? '：' + e.error : '') + ' chars=' + e.chars),
});
async function synthesize(text, opts = {}) {
  const voiceId = opts.voice || config.tts.voice || 'zh-CN-XiaoxiaoNeural';
  const rate = opts.rate || config.tts.rate || '+8%';
  const pitch = opts.pitch || config.tts.pitch || '+0Hz';
  return voicePipeline.synthesize(String(text), { voice: voiceId, rate, pitch });
}

/* ---------------- 自定义声音（上传音频 → GPT-SoVITS 零样本克隆） ---------------- */
const VOICE_DIR = path.join(DATA, 'voices');
const VOICE_FILE = path.join(VOICE_DIR, 'voices.json');
const TTS_CLIPS_DIR = path.join(DATA, 'tts-clips');
const TTS_CLIPS_FILE = path.join(DATA, 'tts-clips.json');
const TTS_PRESETS_FILE = path.join(DATA, 'tts-presets.json');
function loadTtsClips() { const a = storekit.readJSONSafe(TTS_CLIPS_FILE, []); return Array.isArray(a) ? a : []; }
function saveTtsClips(a) { fs.mkdirSync(TTS_CLIPS_DIR, { recursive: true }); storekit.writeFileAtomic(TTS_CLIPS_FILE, JSON.stringify(a.slice(0, 40), null, 2)); }
function loadTtsPresets() { const a = storekit.readJSONSafe(TTS_PRESETS_FILE, []); return Array.isArray(a) ? a : []; }
function saveTtsPresets(a) { storekit.writeFileAtomic(TTS_PRESETS_FILE, JSON.stringify(a.slice(0, 30), null, 2)); }
const ENGINE_ROOT = path.join(ROOT, '..', 'tts-engine');
const ENGINE_DIR = path.join(ENGINE_ROOT, 'GPT-SoVITS');
const ENGINE_PY = path.join(ENGINE_DIR, '.venv', 'Scripts', 'python.exe');
const ENGINE_URL = 'http://127.0.0.1:9880';
const FFMPEG = path.join(ENGINE_ROOT, 'ffmpeg.exe');
const ASR_SCRIPT = path.join(ENGINE_ROOT, 'asr.py');
fs.mkdirSync(VOICE_DIR, { recursive: true });
let customVoices = readJSONFile(VOICE_FILE, []);
if (!Array.isArray(customVoices)) customVoices = [];
function saveCustomVoices() { writeJSONFile(VOICE_FILE, customVoices); }
function voiceCatalogAll() {
  return VOICE_CATALOG.concat(customVoices.map(v => ({
    id: 'custom:' + v.id,
    engine: 'gpt-sovits',
    label: v.name,
    group: '我的声音（克隆）',
    desc: '上传的参考音频' + (v.duration ? ' · ' + v.duration + ' 秒' : '') + (v.promptText ? ' · 「' + v.promptText.slice(0, 16) + (v.promptText.length > 16 ? '…' : '') + '」' : ' · 无参考文字'),
  })));
}
function runCmd(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    let cp;
    try { cp = spawn(cmd, args, { cwd: opts.cwd, env: opts.env || process.env, windowsHide: true }); }
    catch (e) { return reject(e); }
    let out = '', err = '';
    cp.stdout.on('data', d => { out += d; });
    cp.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { try { cp.kill(); } catch {} reject(new Error(opts.timeoutMsg || '处理超时')); }, opts.timeout || 120000);
    cp.on('error', e => { clearTimeout(timer); reject(e); });
    cp.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve({ out, err });
      else reject(new Error((err || out || ('退出码 ' + code)).trim().slice(-300)));
    });
  });
}
function parseDuration(text) {
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(String(text || ''));
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0;
}
let engineProc = null;
let engineStarting = null;
let engineLastError = '';
async function engineAlive() {
  try {
    await fetch(ENGINE_URL + '/tts', { signal: AbortSignal.timeout(1500) });
    return true;
  } catch { return false; }
}
async function ensureEngine() {
  if (await engineAlive()) return true;
  if (engineStarting) return engineStarting;
  if (!fs.existsSync(ENGINE_PY)) throw new Error('克隆引擎未安装（缺少 ' + ENGINE_PY + '）');
  engineLastError = '';
  engineStarting = (async () => {
    const logFd = fs.openSync(path.join(VOICE_DIR, 'engine.log'), 'a');
    const env = Object.assign({}, process.env, {
      PATH: path.dirname(FFMPEG) + path.delimiter + (process.env.PATH || ''),
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
      PYTORCH_CUDA_ALLOC_CONF: 'expandable_segments:True',
    });
    engineProc = spawn(ENGINE_PY, ['api_v2.py', '-a', '127.0.0.1', '-p', '9880', '-c', 'GPT_SoVITS/configs/tts_infer.yaml'], { cwd: ENGINE_DIR, env, stdio: ['ignore', logFd, logFd], windowsHide: true });
    engineProc.on('exit', () => { engineProc = null; });
    engineProc.on('error', () => { engineProc = null; });
    const deadline = Date.now() + 240000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 1500));
      if (await engineAlive()) return true;
      if (!engineProc) break;
    }
    engineLastError = '克隆引擎启动失败，详情见 data/voices/engine.log';
    throw new Error(engineLastError);
  })();
  try { return await engineStarting; }
  finally { engineStarting = null; }
}
async function gptSovitsTTS(text, voiceId, opts = {}) {
  const v = customVoices.find(x => 'custom:' + x.id === voiceId);
  if (!v) throw new Error('找不到这个自定义声音');
  const refPath = path.join(VOICE_DIR, v.file);
  if (!fs.existsSync(refPath)) throw new Error('参考音频文件丢失，请重新上传');
  await ensureEngine();
  const rate = parseInt(String(opts.rate || config.tts.rate || '0').replace('%', '')) || 0;
  const speed = clamp(1 + rate / 100, 0.6, 1.6);
  const r = await fetch(ENGINE_URL + '/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text, text_lang: 'zh', ref_audio_path: refPath, prompt_text: v.promptText || '', prompt_lang: 'zh',
      text_split_method: 'cut5', batch_size: 1, media_type: 'wav', streaming_mode: false,
      speed_factor: speed, parallel_infer: true, repetition_penalty: 1.35, top_k: 15, temperature: 1, use_cuda_graph: false,
    }),
    signal: AbortSignal.timeout(180000),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error('克隆引擎合成失败：' + t.slice(0, 200));
  }
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length < 500) throw new Error('克隆引擎没有返回音频');
  return buf;
}

/* ---------------- 主动消息 ---------------- */
async function proactive(kind, reason) {
  const today = now().toISOString().slice(0, 10);
  const last = state.lastProactive || {};
  if (kind === 'morning' && last.morning === today) return;
  if (kind === 'night' && last.night === today) return;
  let text;
  if (llmConfigured()) {
    try {
      const raw = await callLLM([{ role: 'system', content: await systemPrompt({ proactiveReason: reason, query: reason }) }, ...historyForLLM()]);
      text = stripImageNote(enh.parse(raw).text || parseMeta(raw).clean);
    } catch { text = localReply('', reason); }
  } else {
    text = localReply('', reason);
  }
  pushMsg('assistant', text, { type: 'proactive' });
  if (kind) { last[kind] = today; state.lastProactive = last; }
  if (kind === 'silent') state.nudged = true;
  save.state();
}
function scheduleTick() {
  decayEmotion();
  autoPickOutfit();
  if (activeStoryId) return;
  if (!config.proactive.enabled) return;
  // 读空气：她连发 2 条以上没被回复，就不再主动打扰
  if (trailingAssistant() >= 2) return;
  const tp = charNowParts();
  const h = tp.hour;
  const today = tp.date;
  // 纪念日
  const days = daysTogether();
  for (const ms of [100, 365, 1000, 2000]) {
    if (days === ms && !state.milestones.includes(ms)) {
      state.milestones.push(ms); save.state();
      proactive('milestone', `今天是你们认识的第${ms}天，主动提起这个日子，用你的方式表达一下（不要肉麻）。`);
      return;
    }
  }
  // 跟进到期的事
  const due = (state.followups || []).find(f => !f.done && !f.asked && f.kind !== 'important' && f.dueAt && new Date(f.dueAt).getTime() <= Date.now());
  if (due) {
    due.asked = true; due.askedAt = now().toISOString(); save.state();
    proactive('followup', `TA之前说过「${due.text}」，现在时间到了，主动问问进展（用你的口吻，自然一点，别像提醒机器人）。`);
    return;
  }
  if (h >= config.proactive.morningHour && h < config.proactive.morningHour + 2) {
    proactive('morning', '早上好，开启新的一天，像每天早上那样自然地打招呼（结合她的日常或记忆）。');
  }
  if (h >= config.proactive.nightHour && h < config.proactive.nightHour + 2) {
    proactive('night', '夜里了，像睡前那样道晚安或关心一下对方今天过得怎么样。');
  }
  // 夜里写日记
  if (h >= config.proactive.nightHour && state.lastDiaryDate !== today) {
    writeDiary(today).catch(() => {});
  }
  const lastMsg = chat[chat.length - 1];
  if (lastMsg && Date.now() - new Date(lastMsg.ts).getTime() > (config.proactive.silentHours || 6) * 3600 * 1000 && !state.nudged) {
    state.nudged = true; save.state();
    const hours = Math.round((Date.now() - new Date(lastMsg.ts).getTime()) / 3600 / 1000);
    proactive('silent', `你们已经大约${hours}小时没说话了，主动找TA说句话（不要指责，自然一点）。`);
  }
  // 记忆淡化：低权重、长期没被提起的记忆会慢慢淡掉（置顶的不会）
  const cutoff = Date.now() - 21 * 86400000;
  let faded = false;
  for (const m of memories) {
    if (m.on === false || m.pinned) continue;
    if ((m.weight || 3) <= 2 && new Date(m.lastRecalled || m.created).getTime() < cutoff) { m.on = false; m.faded = true; faded = true; }
  }
  if (faded) { save.memory(); broadcast({ type: 'memory' }); }
}
setInterval(scheduleTick, 60 * 1000);

/* ---------------- SSE 推送 ---------------- */
const sseClients = new Set();
function broadcast(obj) {
  const line = 'data: ' + JSON.stringify(obj) + '\n\n';
  for (const res of sseClients) { try { res.write(line); } catch {} }
}

/* ---------------- 媒体生成（独立模块，聊天服务只下单和展示结果） ---------------- */
function mediaPublicConfig() {
  const m = config.media || {};
  return { enabled: m.enabled !== false, provider: m.provider || 'mock', model: m.model || '', videoModel: m.videoModel || '', endpoint: m.endpoint || '', timeoutMs: m.timeoutMs || 120000, hasKey: !!m.key };
}
const media = mediakit.createMediaKit({
  dataDir: DATA,
  getConfig: () => config,
  onUpdate: (job) => {
    broadcast({ type: 'media', job });
    if (job.status === 'done' && job.deliver === 'chat' && job.result && job.result.file) {
      const label = String(job.prompt || '').slice(0, 20);
      const fromScene = job.source === 'scene';
      const text = job.caption || (job.kind === 'video' ? '（视频做好了）' : '（画好了）');
      if (job.kind === 'video') pushMsg('assistant', text, { video: job.result.file, videoId: 'media:' + job.id, videoLabel: label, videoSource: fromScene ? 'scene' : 'media', ...(fromScene ? { sceneName: job.scene || '' } : {}) });
      else pushMsg('assistant', text, { image: job.result.file, imageId: 'media:' + job.id, imageLabel: label, imageSource: fromScene ? 'scene' : 'media', ...(fromScene ? { sceneName: job.scene || '' } : {}) });
    }
  },
});

/* ---------------- 场景发图：换到新场景后，有一定几率发照片 / 视频 ---------------- */
function sceneByName(name) {
  const n = String(name || '').trim();
  return n ? (scenes.find(s => s && s.name === n) || null) : null;
}
function maybeSendSceneMedia(prevLocation, nextLocation) {
  try {
    const prev = String(prevLocation || '').trim();
    const next = String(nextLocation || '').trim();
    if (!next || next === prev) return null;
    if (!scenemedia.shouldSend({ prevLocation: prev, nextLocation: next, config: config.sceneMedia, nowMs: Date.now(), lastAt: state.lastSceneMediaAt })) return null;
    const sc = sceneByName(next);
    const lastMediaMsg = [...chat].reverse().find(m => m && m.role === 'assistant' && (m.image || m.video));
    const lastId = lastMediaMsg ? (lastMediaMsg.imageId || lastMediaMsg.videoId || '') : '';
    const items = scenemedia.mediaPool({ gallery, wardrobe: look.wardrobe, photo: look.photo });
    const source = scenemedia.pickSource({ canGen: scenemedia.canGenerate(config), hasMedia: items.length > 0 });
    if (!source) return null;
    state.lastSceneMediaAt = new Date().toISOString();
    save.state();
    if (source === 'generate') {
      const prompt = scenemedia.scenePrompt({ scene: sc, location: next, character, outfitLabel: currentOutfitLabel() });
      return media.enqueue({ kind: 'image', prompt, deliver: 'chat', caption: scenemedia.captionFor({ location: next, kind: 'image' }), source: 'scene', scene: next });
    }
    const item = scenemedia.pickMediaItem({ items, location: next, sceneName: sc && sc.name, lastId });
    if (!item) return null;
    const caption = scenemedia.captionFor({ location: next, kind: item.kind });
    const extra = item.kind === 'video'
      ? { video: item.file, videoId: item.id, videoLabel: item.label, videoSource: 'scene', sceneName: next }
      : { image: item.file, imageId: item.id, imageLabel: item.label, imageSource: 'scene', sceneName: next };
    return pushMsg('assistant', caption, extra);
  } catch (e) {
    console.warn('[场景发图] 发送失败：' + ((e && e.message) || e));
    return null;
  }
}

/* 从磁盘重新加载全部状态（恢复备份后调用） */
function reloadAll() {
  config = Object.assign({}, DEFAULT_CONFIG, loadJSON('config', {}));
  index = readJSONFile(INDEX_FILE, { active: activeId, list: [{ id: activeId, createdAt: new Date().toISOString() }] });
  if (!Array.isArray(index.list) || !index.list.length) index = { active: activeId, list: [{ id: activeId, createdAt: new Date().toISOString() }] };
  if (!index.list.some(c => c.id === index.active)) index.active = index.list[0].id;
  customStickersCache = null;
  loadCharacterData(index.active);
}

/* ---------------- 静态文件 ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveStatic(req, res, urlPath) {
  let p = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.join(PUB, decodeURIComponent(p));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Pragma': 'no-cache' });
    res.end(buf);
  });
}

/* ---------------- HTTP 服务 ---------------- */
const MAX_BODY = 80 * 1024 * 1024; // 80MB，够放一段 30MB 左右的视频（base64 后约 40MB）
function body(req) {
  return new Promise(res => {
    let b = '';
    let tooLarge = false;
    req.on('data', c => {
      if (tooLarge) return;
      b += c;
      if (b.length > MAX_BODY) { tooLarge = true; b = ''; }
    });
    req.on('end', () => {
      if (tooLarge) return res({ __tooLarge: true });
      try { res(JSON.parse(b || '{}')); } catch { res({}); }
    });
  });
}
function mediaExt(dataUrl) {
  const m = /^data:(image|video)\/([a-zA-Z0-9.+-]+);base64,/.exec(String(dataUrl || ''));
  if (!m) return null;
  let sub = m[2].toLowerCase();
  if (sub === 'jpeg') sub = 'jpg';
  if (sub === 'quicktime') sub = 'mov';
  if (sub === 'x-matroska') sub = 'webm';
  if (sub === 'x-m4v') sub = 'mp4';
  if (!/^[a-z0-9]+$/.test(sub)) return null;
  return { kind: m[1], ext: sub };
}
function saveMedia(dataUrl, baseName) {
  const info = mediaExt(dataUrl);
  if (!info) return null;
  const name = baseName + '.' + info.ext;
  storekit.writeFileAtomic(path.join(DATA, name), Buffer.from(String(dataUrl).split(',')[1], 'base64'), { backup: false });
  // 同名但不同扩展名的旧文件清掉（例如先传 png 后传 jpg）
  try {
    for (const f of fs.readdirSync(DATA)) {
      if (f !== name && f.startsWith(baseName + '.')) fs.unlinkSync(path.join(DATA, f));
    }
  } catch {}
  // 带版本参数，避免同名文件被浏览器缓存导致“换了头像没变化”
  return { url: '/data-image/' + name + '?v=' + Date.now(), kind: info.kind, ext: info.ext };
}
function dataFileName(url) {
  return path.basename(String(url || '').split('?')[0]);
}
function json(res, code, obj) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); }

/* ---- 访问密码与会话（加盐慢哈希 + 服务端可撤销会话 + 登录限速） ---- */
const AUTH_COOKIE = 'qw_auth';
const AUTH_LOG_FILE = path.join(DATA, 'auth-log.json');
const sessions = authkit.createSessionStore({ file: path.join(DATA, 'sessions.json'), ttlMs: 30 * 24 * 3600 * 1000, maxSessions: 50 });
const loginLimiter = authkit.createRateLimiter({ maxFails: 5, windowMs: 10 * 60 * 1000, lockMs: 5 * 60 * 1000, delayStepMs: 400 });
let authLog = storekit.readJSONSafe(AUTH_LOG_FILE, []);
if (!Array.isArray(authLog)) authLog = [];
function logAuth(kind, ip, extra = {}) {
  const entry = Object.assign({ at: now().toISOString(), kind, ip }, extra);
  authLog.unshift(entry);
  if (authLog.length > 100) authLog = authLog.slice(0, 100);
  try { storekit.writeFileAtomic(AUTH_LOG_FILE, JSON.stringify(authLog, null, 2)); } catch {}
  console.warn('[认证] ' + kind + ' ip=' + ip + (extra.note ? ' ' + extra.note : ''));
}
function hasAccessPassword() { return !!(config.accessPasswordHash || config.accessPassword); }
function verifyAccessPassword(pw) {
  if (config.accessPasswordHash) return authkit.verifyPassword(pw, config.accessPasswordHash);
  const plain = String(config.accessPassword || '');
  if (!plain) return false;
  const ok = authkit.verifyPassword(pw, plain);
  if (ok) {
    config.accessPasswordHash = authkit.hashPassword(plain);
    config.accessPassword = '';
    save.config();
    console.log('[认证] 访问密码已从明文迁移为加盐哈希（scrypt）');
  }
  return ok;
}
function isAuthed(req) {
  if (!hasAccessPassword()) return true;
  const tok = authkit.parseCookies(req)[AUTH_COOKIE];
  return !!sessions.verify(tok);
}
const sleepMs = ms => new Promise(r => setTimeout(r, ms));
function loginPage() {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>林知夏</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#FAF5EC;color:#2F2A26;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif}
form{width:min(360px,88vw);background:#FFFDF8;border:1px solid #EADFD2;border-radius:20px;padding:28px 24px;box-shadow:0 18px 40px rgba(47,42,38,.12)}
h1{margin:0 0 6px;font-size:20px;letter-spacing:1px}p{margin:0 0 16px;font-size:13px;color:#8A7F74}
input{width:100%;font:inherit;font-size:16px;border:1px solid #EADFD2;border-radius:12px;padding:11px 12px;background:#fff;margin-bottom:12px}
input:focus{outline:none;border-color:#C8A488;box-shadow:0 0 0 3px rgba(200,164,136,.18)}
button{width:100%;font:inherit;font-size:15px;border:none;border-radius:12px;padding:11px 12px;background:#C8A488;color:#fff;cursor:pointer}
button:disabled{opacity:.6}#err{min-height:18px;margin:10px 0 0;font-size:12px;color:#c0392b}
</style></head><body><form id="f"><h1>林知夏</h1><p>请输入访问密码</p><input id="pw" type="password" autocomplete="current-password" autofocus placeholder="访问密码"><button type="submit" id="go">进入</button><p id="err"></p></form><script>
document.getElementById('f').onsubmit = async e => {
  e.preventDefault();
  const pw = document.getElementById('pw').value;
  const err = document.getElementById('err'), go = document.getElementById('go');
  if (!pw) { err.textContent = '请输入密码'; return; }
  go.disabled = true; err.textContent = '';
  try {
    const r = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pw }) });
    if (r.ok) { location.reload(); return; }
    const j = await r.json().catch(() => ({}));
    err.textContent = j.error || '密码不对';
  } catch { err.textContent = '连接失败，请重试'; }
  go.disabled = false;
};
</script></body></html>`;
}
const chatReqCache = new Map();
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const p = u.pathname;

  if (hasAccessPassword()) {
    if (p === '/api/login' && req.method === 'POST') {
      const ip = authkit.clientIp(req);
      const gate = loginLimiter.check(ip);
      if (gate.blocked) {
        logAuth('locked', ip, { note: '登录被限速，还需等待 ' + gate.retryAfterSec + ' 秒' });
        res.setHeader('Retry-After', String(gate.retryAfterSec));
        return json(res, 429, { error: '尝试次数太多，请 ' + gate.retryAfterSec + ' 秒后再试', retryAfter: gate.retryAfterSec });
      }
      const d = await body(req);
      const pw = String(d.password || '');
      if (!verifyAccessPassword(pw)) {
        const st = loginLimiter.fail(ip);
        logAuth(st.blocked ? 'locked' : 'fail', ip, { fails: st.fails, note: st.blocked ? '连续失败 ' + st.fails + ' 次，锁定 ' + st.retryAfterSec + ' 秒' : '连续失败 ' + st.fails + ' 次' });
        if (st.delayMs) await sleepMs(st.delayMs);
        if (st.blocked) {
          res.setHeader('Retry-After', String(st.retryAfterSec));
          return json(res, 429, { error: '尝试次数太多，请 ' + st.retryAfterSec + ' 秒后再试', retryAfter: st.retryAfterSec });
        }
        return json(res, 401, { error: '密码不对' });
      }
      loginLimiter.success(ip);
      const token = sessions.create({ ip, ua: String(req.headers['user-agent'] || '') });
      logAuth('ok', ip);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': authkit.cookieHeader(AUTH_COOKIE, token, { maxAge: sessions.ttlSec, secure: authkit.isHttps(req) }) });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (p === '/api/logout' && req.method === 'POST') {
      const tok = authkit.parseCookies(req)[AUTH_COOKIE];
      const revoked = tok ? sessions.revoke(tok) : false;
      if (revoked) logAuth('logout', authkit.clientIp(req));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': authkit.cookieHeader(AUTH_COOKIE, '', { maxAge: 0, secure: authkit.isHttps(req) }) });
      return res.end(JSON.stringify({ ok: true, revoked }));
    }
    if (p === '/api/logout-all' && req.method === 'POST') {
      if (!isAuthed(req)) return json(res, 401, { error: '需要访问密码', needLogin: true });
      sessions.revokeAll();
      logAuth('logout-all', authkit.clientIp(req));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': authkit.cookieHeader(AUTH_COOKIE, '', { maxAge: 0, secure: authkit.isHttps(req) }) });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (!isAuthed(req)) {
      if (p.startsWith('/api/')) return json(res, 401, { error: '需要访问密码', needLogin: true });
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(loginPage());
    }
  }

  if (p === '/api/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write('retry: 3000\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }
  if (p === '/api/state') {
    autoPickOutfit();
    return json(res, 200, {
      character, look, affection: Math.round(state.affection), stage: affectionStage(state.affection), mood: state.mood,
      memories: decorateMemories(), proactive: config.proactive, hasKey: !!config.api.key, llmReady: llmConfigured(),
      tts: config.tts,
      model: config.api.model, endpoint: config.api.endpoint,
      contextCount: clamp(parseInt(config.contextCount) || 16, 2, 100),
      intimacyMode: !!config.intimacyMode,
      intimacyMin: INTIMACY_MIN_AFFECTION,
      chatAffection: config.chatAffection || DEFAULT_CONFIG.chatAffection,
      autoOutfit: config.autoOutfit || { enabled: true },
      media: mediaPublicConfig(),
      sceneMedia: scenemedia.normalizeConfig(config.sceneMedia),
      schedule: scheduleOf(character),
      scheduleTemplate: GENERIC_SCHEDULE,
      activity: currentActivity(now().getHours(), now().getMinutes()),
      days: daysTogether(), metAt: state.metAt, emotion: state.emotion, emotionLabel: emotionLabel(),
      followups: state.followups, gifts: state.gifts, giftCatalog: GIFTS,
      diaryCount: diary.length,
      hasPassword: hasAccessPassword(),
      activeId, characters: listCharacters(), stickers: allStickers(), gallery, galleryCategories: GALLERY_CATEGORIES,
      stories: storiesPublic(), activeStoryId, activeStory: activeStory() ? storyMeta(activeStory()) : null, storyTemplates: STORY_TEMPLATES,
      scenes: scenesPublic(), sceneCategories: SCENE_CATEGORIES, now: state.now, statusHistory: (state.statusHistory || []).slice(-40),
    });
  }
  /* ---- 多角色 ---- */
  if (p === '/api/characters' && req.method === 'GET') return json(res, 200, { activeId, characters: listCharacters() });
  if (p === '/api/characters/switch' && req.method === 'POST') {
    const { id } = await body(req);
    if (!index.list.some(c => c.id === id)) return json(res, 404, { error: '角色不存在' });
    save.character(); save.chat(); save.memory(); save.state(); save.look(); save.diary(); save.gallery(); save.stories(); save.scenes();
    loadCharacterData(id);
    broadcast({ type: 'reload' });
    return json(res, 200, { ok: true, activeId });
  }
  if (p === '/api/characters/create' && req.method === 'POST') {
    const d = await body(req);
    const id = createCharacter(d);
    save.character(); save.chat(); save.memory(); save.state(); save.look(); save.diary(); save.gallery(); save.stories(); save.scenes();
    loadCharacterData(id);
    broadcast({ type: 'reload' });
    return json(res, 200, { ok: true, id, activeId });
  }
  if (p === '/api/characters/export' && req.method === 'GET') {
    const id = u.searchParams.get('id') || activeId;
    if (!index.list.some(c => c.id === id)) return json(res, 404, { error: '角色不存在' });
    const card = stCardOf(id);
    if (u.searchParams.get('download') === '1') {
      const fname = encodeURIComponent((card.data.name || 'character') + '.json');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${fname}` });
      return res.end(JSON.stringify(card, null, 2));
    }
    return json(res, 200, card);
  }
  if (p === '/api/characters/import' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了' });
    const card = d.card && typeof d.card === 'object' ? d.card : d;
    if (!card || typeof card !== 'object' || (!card.name && !(card.data && card.data.name))) return json(res, 400, { error: '不是有效的角色卡' });
    const avatar = d.avatar && String(d.avatar).startsWith('data:image/') ? d.avatar : '';
    const id = importStCard(card, avatar);
    save.character(); save.chat(); save.memory(); save.state(); save.look(); save.diary(); save.gallery(); save.stories(); save.scenes();
    loadCharacterData(id);
    broadcast({ type: 'reload' });
    return json(res, 200, { ok: true, id, activeId, name: (card.data && card.data.name) || card.name });
  }
  if (p === '/api/characters/avatar' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了' });
    const item = index.list.find(c => c.id === d.id);
    if (!item) return json(res, 404, { error: '角色不存在' });
    if (!d.image || !String(d.image).startsWith('data:image/')) return json(res, 400, { error: '头像需要图片' });
    const saved = saveMedia(d.image, 'avatar-custom-' + d.id);
    if (!saved) return json(res, 400, { error: '不支持的格式' });
    if (d.id === activeId) {
      look.customAvatar = saved.url; look.avatar = saved.url; save.look();
      broadcast({ type: 'look', look });
    } else {
      const f = charFiles(d.id);
      const lk = Object.assign({}, DEFAULT_LOOK, readJSONFile(f.look, {}));
      lk.customAvatar = saved.url; lk.avatar = saved.url;
      writeJSONFile(f.look, lk);
    }
    return json(res, 200, { avatar: saved.url, characters: listCharacters() });
  }
  if (p === '/api/characters/delete' && req.method === 'POST') {
    const { id } = await body(req);
    const r = deleteCharacter(id);
    if (r.error) return json(res, 400, r);
    broadcast({ type: 'reload' });
    return json(res, 200, { ok: true, characters: listCharacters() });
  }
  /* ---- 表情包 ---- */
  if (p === '/api/stickers' && req.method === 'GET') return json(res, 200, allStickers());
  if (p === '/api/stickers/add' && req.method === 'POST') {
    const d = await body(req);
    if (!d.image || !String(d.image).startsWith('data:image/')) return json(res, 400, { error: '需要图片' });
    const id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const file = 'sticker-' + id + '.png';
    storekit.writeFileAtomic(path.join(DATA, file), Buffer.from(String(d.image).split(',')[1], 'base64'), { backup: false });
    const item = { id, name: (d.name || '表情').trim().slice(0, 12), file: '/data-image/' + file, custom: true, tags: (d.tags || '').split(/[,，\s]+/).filter(Boolean).slice(0, 5) };
    const list = customStickers().slice(); list.push(item); writeJSONFile(STICKER_FILE, list); customStickersCache = list;
    broadcast({ type: 'stickers' });
    return json(res, 200, { item, stickers: allStickers() });
  }
  if (p === '/api/stickers/del' && req.method === 'POST') {
    const { id } = await body(req);
    const list = customStickers();
    const item = list.find(s => s.id === id);
    if (!item) return json(res, 400, { error: '只能删除自己上传的表情包' });
    customStickersCache = list.filter(s => s.id !== id); writeJSONFile(STICKER_FILE, customStickersCache);
    try { fs.unlinkSync(path.join(DATA, dataFileName(item.file))); } catch {}
    broadcast({ type: 'stickers' });
    return json(res, 200, { stickers: allStickers() });
  }
  if (p === '/api/sticker/send' && req.method === 'POST') {
    const { id } = await body(req);
    const s = stickerById(id);
    if (!s) return json(res, 404, { error: '没有这个表情包' });
    try {
      const m = await doChat('[发了表情包：' + s.name + ']', { type: 'sticker', sticker: s.file, stickerId: s.id });
      return json(res, 200, { message: m, affection: Math.round(state.affection), mood: state.mood, stage: affectionStage(state.affection) });
    } catch (e) {
      console.error('[表情] 生成回复失败：' + (e && e.message));
      return json(res, 502, { error: '模型接口调用失败：' + ((e && e.message) || '未知错误') });
    }
  }

  /* ---- 相册（她会从相册和图片造型里挑图发给你） ---- */
  if (p === '/api/gallery' && req.method === 'GET') return json(res, 200, { images: gallery, categories: GALLERY_CATEGORIES });
  if (p === '/api/gallery/add' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    const info = mediaExt(d.image);
    if (!info || info.kind !== 'image') return json(res, 400, { error: '需要图片文件（jpg / png / webp / gif）' });
    const id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const saved = saveMedia(d.image, 'gallery-' + activeId + '-' + id);
    if (!saved) return json(res, 400, { error: '图片保存失败' });
    const item = { id, label: String(d.label || '').trim().slice(0, 20) || '照片', desc: String(d.desc || '').trim().slice(0, 120), category: GALLERY_CATEGORIES[d.category] ? d.category : 'daily', favorite: false, cover: false, trashedAt: '', file: saved.url, createdAt: new Date().toISOString() };
    gallery.push(item); save.gallery();
    broadcast({ type: 'gallery' });
    return json(res, 200, { item, images: gallery });
  }
  if (p === '/api/gallery/update' && req.method === 'POST') {
    const { id, label, desc, category } = await body(req);
    const g = gallery.find(x => x.id === id);
    if (!g) return json(res, 404, { error: '照片不存在' });
    if (typeof label === 'string') g.label = label.trim().slice(0, 20) || g.label;
    if (typeof desc === 'string') g.desc = desc.trim().slice(0, 120);
    if (typeof category === 'string' && GALLERY_CATEGORIES[category]) g.category = category;
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { item: g, images: gallery });
  }
  if (p === '/api/gallery/favorite' && req.method === 'POST') {
    const { id } = await body(req);
    const g = gallery.find(x => x.id === id);
    if (!g) return json(res, 404, { error: '照片不存在' });
    g.favorite = !g.favorite;
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { item: g, images: gallery });
  }
  if (p === '/api/gallery/cover' && req.method === 'POST') {
    const { id } = await body(req);
    const g = gallery.find(x => x.id === id);
    if (!g) return json(res, 404, { error: '照片不存在' });
    if (g.trashedAt) return json(res, 400, { error: '回收站里的照片不能设封面' });
    const wasCover = !!g.cover;
    for (const x of gallery) x.cover = false;
    if (!wasCover) g.cover = true;
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { images: gallery });
  }
  if (p === '/api/gallery/del' && req.method === 'POST') {
    const { id } = await body(req);
    const g = gallery.find(x => x.id === id);
    if (!g) return json(res, 404, { error: '照片不存在' });
    g.trashedAt = now().toISOString(); g.cover = false;
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { images: gallery });
  }
  if (p === '/api/gallery/restore' && req.method === 'POST') {
    const { id } = await body(req);
    const g = gallery.find(x => x.id === id);
    if (!g) return json(res, 404, { error: '照片不存在' });
    g.trashedAt = '';
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { images: gallery });
  }
  if (p === '/api/gallery/purge' && req.method === 'POST') {
    const { id } = await body(req);
    const i = gallery.findIndex(x => x.id === id);
    if (i < 0) return json(res, 404, { error: '照片不存在' });
    const [removed] = gallery.splice(i, 1);
    try { const f = path.join(DATA, dataFileName(removed.file)); if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { images: gallery });
  }
  if (p === '/api/gallery/batch' && req.method === 'POST') {
    const { action, ids } = await body(req);
    const set = new Set(Array.isArray(ids) ? ids : []);
    if (!set.size) return json(res, 400, { error: '没有选中照片' });
    if (action === 'trash') {
      for (const g of gallery) if (set.has(g.id)) { g.trashedAt = now().toISOString(); g.cover = false; }
    } else if (action === 'restore') {
      for (const g of gallery) if (set.has(g.id)) g.trashedAt = '';
    } else if (action === 'purge') {
      for (const g of gallery.slice()) {
        if (!set.has(g.id)) continue;
        try { const f = path.join(DATA, dataFileName(g.file)); if (fs.existsSync(f)) fs.unlinkSync(f); } catch {}
        gallery.splice(gallery.indexOf(g), 1);
      }
    } else if (action === 'favorite') {
      for (const g of gallery) if (set.has(g.id)) g.favorite = true;
    } else if (action === 'unfavorite') {
      for (const g of gallery) if (set.has(g.id)) g.favorite = false;
    } else {
      return json(res, 400, { error: '不支持的操作' });
    }
    save.gallery(); broadcast({ type: 'gallery' });
    return json(res, 200, { images: gallery });
  }

  /* ---- 故事空间（故事支线） ---- */
  if (p === '/api/stories' && req.method === 'GET') return json(res, 200, { stories: storiesPublic(), activeStoryId, templates: STORY_TEMPLATES, statuses: STORY_STATUS });
  if (p === '/api/stories/add' && req.method === 'POST') {
    const d = await body(req);
    const item = normalizeStory(d);
    if (!item.title) return json(res, 400, { error: '给这条支线起个名字' });
    item.id = 'st' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    item.createdAt = item.updatedAt = now().toISOString();
    item.launchCount = 0; item.lastLaunchAt = ''; item.chat = [];
    stories.push(item); save.stories();
    broadcast({ type: 'story' });
    return json(res, 200, { item: storyMeta(item), stories: storiesPublic() });
  }
  if (p === '/api/stories/update' && req.method === 'POST') {
    const d = await body(req);
    const s = stories.find(x => x.id === d.id);
    if (!s) return json(res, 404, { error: '支线不存在' });
    const patch = normalizeStory(Object.assign({}, s, d));
    if (!patch.title) return json(res, 400, { error: '给这条支线起个名字' });
    Object.assign(s, patch, { updatedAt: now().toISOString() });
    save.stories(); broadcast({ type: 'story' });
    return json(res, 200, { item: storyMeta(s), stories: storiesPublic() });
  }
  if (p === '/api/stories/status' && req.method === 'POST') {
    const { id, status } = await body(req);
    const s = stories.find(x => x.id === id);
    if (!s) return json(res, 404, { error: '支线不存在' });
    if (!STORY_STATUS[status]) return json(res, 400, { error: '状态不对' });
    s.status = status; s.updatedAt = now().toISOString();
    save.stories(); broadcast({ type: 'story' });
    return json(res, 200, { item: storyMeta(s), stories: storiesPublic() });
  }
  if (p === '/api/stories/favorite' && req.method === 'POST') {
    const { id } = await body(req);
    const s = stories.find(x => x.id === id);
    if (!s) return json(res, 404, { error: '支线不存在' });
    s.favorite = !s.favorite; s.updatedAt = now().toISOString();
    save.stories(); broadcast({ type: 'story' });
    return json(res, 200, { item: storyMeta(s), stories: storiesPublic() });
  }
  if (p === '/api/stories/duplicate' && req.method === 'POST') {
    const { id } = await body(req);
    const src = stories.find(x => x.id === id);
    if (!src) return json(res, 404, { error: '支线不存在' });
    const copy = Object.assign({}, src, {
      id: 'st' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      title: (src.title || '未命名').slice(0, 50) + ' · 副本',
      status: 'ready', favorite: false, launchCount: 0, lastLaunchAt: '', chat: [],
      createdAt: now().toISOString(), updatedAt: now().toISOString(),
    });
    stories.push(copy); save.stories(); broadcast({ type: 'story' });
    return json(res, 200, { item: storyMeta(copy), stories: storiesPublic() });
  }
  if (p === '/api/stories/del' && req.method === 'POST') {
    const { id } = await body(req);
    const i = stories.findIndex(x => x.id === id);
    if (i < 0) return json(res, 404, { error: '支线不存在' });
    if (activeStoryId === id) {
      activeStoryId = ''; delete state.activeStoryId;
      chat = loadJSON('chat', []);
      save.state();
    }
    stories.splice(i, 1); save.stories();
    broadcast({ type: 'story' }); broadcast({ type: 'chat' });
    return json(res, 200, { stories: storiesPublic(), activeStoryId });
  }
  if (p === '/api/stories/launch' && req.method === 'POST') {
    const { id } = await body(req);
    const s = stories.find(x => x.id === id);
    if (!s) return json(res, 404, { error: '支线不存在' });
    if (activeStoryId && activeStoryId !== id) save.chat();
    if (!Array.isArray(s.chat)) s.chat = [];
    activeStoryId = id; state.activeStoryId = id; chat = s.chat;
    s.status = 'ongoing'; s.launchCount = (s.launchCount || 0) + 1; s.lastLaunchAt = now().toISOString(); s.updatedAt = now().toISOString();
    if (!s.chat.length) {
      const opening = String(s.opening || '').trim() || `（${s.title || '新的故事'}）`;
      pushMsg('assistant', opening, { type: 'story-opening' });
    }
    save.state(); save.stories();
    broadcast({ type: 'story' }); broadcast({ type: 'chat' });
    return json(res, 200, { ok: true, activeStoryId, story: storyMeta(s), stories: storiesPublic() });
  }
  if (p === '/api/stories/leave' && req.method === 'POST') {
    if (activeStoryId) save.stories();
    activeStoryId = ''; delete state.activeStoryId;
    chat = loadJSON('chat', []);
    save.state();
    broadcast({ type: 'story' }); broadcast({ type: 'chat' });
    return json(res, 200, { ok: true, activeStoryId: '' });
  }
  if (p === '/api/stories/draft' && req.method === 'POST') {
    const { prompt } = await body(req);
    const idea = String(prompt || '').trim().slice(0, 200);
    let draft = null;
    if (llmConfigured()) {
      try {
        const sys = '你是故事策划。根据用户的一句话灵感，为角色「' + (character.nickname || character.name) + '」写一条故事支线设定。只输出一个 JSON 对象，不要代码块、不要解释：{"title":"支线名字(不超过20字)","scene":"地点","time":"时间","outfit":"她的穿着","mood":"氛围(2-6字)","setting":"故事设定(1-2句)","opening":"她的开场白(带一个括号动作，1-2句)","preferences":"对方的偏好(一句话)","tags":["标签1","标签2"]}';
        const raw = await callLLM([{ role: 'system', content: sys }, { role: 'user', content: idea || '随便想一个有意思的场景' }]);
        const m = /\{[\s\S]*\}/.exec(String(raw || ''));
        if (m) draft = normalizeStory(JSON.parse(m[0]));
      } catch (e) { console.warn('[故事] AI 拟稿失败：' + e.message); }
    }
    if (!draft || !draft.title) {
      const t = STORY_TEMPLATES[Math.floor(Math.random() * STORY_TEMPLATES.length)];
      draft = normalizeStory(Object.assign({}, t, idea ? { setting: idea } : {}));
    }
    return json(res, 200, { draft });
  }

  /* ---- 此刻的她：当前状态 + 状态足迹 + 场景库 ---- */
  if (p === '/api/scenes' && req.method === 'GET') return json(res, 200, { scenes: scenesPublic(), categories: SCENE_CATEGORIES });
  if (p === '/api/scenes/add' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    const item = normalizeScene(d);
    if (!item.name) return json(res, 400, { error: '给这个场景起个名字' });
    let image = '';
    if (d.image && String(d.image).startsWith('data:')) {
      const info = mediaExt(d.image);
      if (!info || info.kind !== 'image') return json(res, 400, { error: '场景图需要图片文件（jpg / png / webp / gif）' });
      const saved = saveMedia(d.image, 'scene-' + activeId + '-' + Date.now().toString(36));
      if (!saved) return json(res, 400, { error: '场景图保存失败' });
      image = saved.url;
    }
    item.id = 'sc' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    item.image = image;
    item.createdAt = now().toISOString();
    scenes.push(item); save.scenes();
    broadcast({ type: 'scenes' });
    return json(res, 200, { item, scenes: scenesPublic() });
  }
  if (p === '/api/scenes/update' && req.method === 'POST') {
    const d = await body(req);
    const sc = scenes.find(x => x.id === d.id);
    if (!sc) return json(res, 404, { error: '场景不存在' });
    const patch = normalizeScene(Object.assign({}, sc, d));
    if (!patch.name) return json(res, 400, { error: '给这个场景起个名字' });
    Object.assign(sc, patch);
    if (d.image && String(d.image).startsWith('data:')) {
      const info = mediaExt(d.image);
      if (!info || info.kind !== 'image') return json(res, 400, { error: '场景图需要图片文件（jpg / png / webp / gif）' });
      const saved = saveMedia(d.image, 'scene-' + activeId + '-' + Date.now().toString(36));
      if (saved) sc.image = saved.url;
    }
    if (d.image === '') sc.image = '';
    save.scenes(); broadcast({ type: 'scenes' });
    return json(res, 200, { item: sc, scenes: scenesPublic() });
  }
  if (p === '/api/scenes/favorite' && req.method === 'POST') {
    const { id } = await body(req);
    const sc = scenes.find(x => x.id === id);
    if (!sc) return json(res, 404, { error: '场景不存在' });
    sc.favorite = !sc.favorite;
    save.scenes(); broadcast({ type: 'scenes' });
    return json(res, 200, { item: sc, scenes: scenesPublic() });
  }
  if (p === '/api/scenes/del' && req.method === 'POST') {
    const { id } = await body(req);
    const i = scenes.findIndex(x => x.id === id);
    if (i < 0) return json(res, 404, { error: '场景不存在' });
    const [removed] = scenes.splice(i, 1);
    try { if (removed.image) { const f = path.join(DATA, dataFileName(removed.image)); if (fs.existsSync(f)) fs.unlinkSync(f); } } catch {}
    save.scenes(); broadcast({ type: 'scenes' });
    return json(res, 200, { scenes: scenesPublic() });
  }
  if (p === '/api/status/set' && req.method === 'POST') {
    const d = await body(req);
    applyStatus({ location: d.location, activity: d.activity, expression: d.expression, note: d.note });
    return json(res, 200, { now: state.now, statusHistory: state.statusHistory.slice(-40) });
  }
  if (p === '/api/status/roll' && req.method === 'POST') {
    const cur = state.now || {};
    const tp = charNowParts();
    const loc = cur.location || '';
    const next = loc
      ? scenekit.sceneActivityFor(loc, { hour: tp.hour, exclude: cur.activity || '', scenes })
      : currentActivity(tp.hour, tp.minute);
    if (next) applyStatus({ activity: next });
    return json(res, 200, { now: state.now, statusHistory: state.statusHistory.slice(-40) });
  }
  if (p === '/api/diary' && req.method === 'GET') return json(res, 200, diary);
  if (p === '/api/diary/generate' && req.method === 'POST') {
    const entry = await writeDiary(now().toISOString().slice(0, 10));
    if (!entry) return json(res, 400, { error: '还没有聊天内容，先聊几句吧', diary });
    return json(res, 200, { entry, diary });
  }
  if (p === '/api/followup/add' && req.method === 'POST') {
    const { text, dueAt } = await body(req);
    if (!text || !text.trim()) return json(res, 400, { error: 'empty' });
    const f = { id: 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), text: text.trim().slice(0, 60), kind: 'schedule', dueAt: dueAt || new Date(Date.now() + 86400000).toISOString(), createdAt: now().toISOString(), asked: false, done: false };
    state.followups.push(f); save.state(); broadcast({ type: 'followups' });
    return json(res, 200, { followups: state.followups });
  }
  if (p.startsWith('/api/followup/done/')) {
    const id = p.split('/').pop();
    const f = state.followups.find(x => x.id === id);
    if (f) { f.done = true; f.doneAt = now().toISOString(); save.state(); broadcast({ type: 'followups' }); }
    return json(res, 200, { followups: state.followups });
  }
  if (p.startsWith('/api/followup/del/')) {
    const id = p.split('/').pop();
    state.followups = state.followups.filter(x => x.id !== id); save.state(); broadcast({ type: 'followups' });
    return json(res, 200, { followups: state.followups });
  }
  if (p === '/api/gift' && req.method === 'POST') {
    const { id } = await body(req);
    const gift = GIFTS.find(g => g.id === id);
    if (!gift) return json(res, 404, { error: '没有这个礼物' });
    const today = now().toISOString().slice(0, 10);
    const sentToday = (state.gifts || []).filter(g => g.date === today && g.id === id).length;
    if (sentToday >= 1) return json(res, 400, { error: '今天已经送过这个了，明天再送吧' });
    const prevGift = (state.gifts || []).slice(-1)[0];
    const tone = pickGiftTone(prevGift && prevGift.tone);
    state.gifts.push({ id: gift.id, label: gift.label, date: today, at: now().toISOString(), tone: tone.key });
    state.affection = clamp(state.affection + gift.affection, 0, 100);
    state.mood = tone.mood;
    updateEmotion(tone.mood, gift.affection);
    save.state();
    broadcast({ type: 'state', affection: state.affection, mood: state.mood, stage: affectionStage(state.affection), emotion: state.emotion });
    const reason = `对方送了你一份礼物：「${gift.label}」（${gift.desc}）。你此刻的反应是【${tone.label}】：${tone.hint}。用你的方式收下并回应，符合你的性格，不要只说谢谢，不要提到"语气""风格"这些词。`;
    let text, meta = {};
    if (llmConfigured()) {
      try {
        const messages = [{ role: 'system', content: await systemPrompt({ proactiveReason: reason, query: reason }) }, ...historyForLLM()];
        const raw = await callLLM(messages);
        const parsed = enh.parse(raw);
        text = stripImageNote(parsed.text || raw);
        meta = parsed.meta || {};
      } catch { text = giftLocalReply(gift, tone); }
    } else text = giftLocalReply(gift, tone);
    const stickerId = meta.sticker && stickerById(meta.sticker) ? meta.sticker : pickStickerByMood(tone.mood);
    const sticker = stickerId ? stickerById(stickerId) : null;
    const img = pickImageForReply(meta, '');
    const m = pushMsg('assistant', text, { type: 'gift', gift: gift.id, tone: tone.key, toneLabel: tone.label, mood: tone.mood, ...(sticker ? { sticker: sticker.file, stickerId: sticker.id } : {}), ...(img ? { image: img.file, imageId: img.id, imageLabel: img.label, imageSource: img.source } : {}) });
    return json(res, 200, { message: m, tone: tone.label, affection: Math.round(state.affection), gifts: state.gifts });
  }
  /* ---- 完整备份（含图片/视频/语音，zip 打包） ---- */
  if (p === '/api/backup/export' && req.method === 'GET') {
    const zipkit = require('./core/zipkit');
    const files = [];
    const f = charFiles(activeId);
    for (const k of ['character', 'look', 'chat', 'memory', 'state', 'diary', 'gallery', 'stories', 'scenes', 'card', 'worldbook']) {
      const fp = f[k] || path.join(f.dir, k + '.json');
      if (fs.existsSync(fp)) files.push({ name: 'character/' + k + '.json', data: fs.readFileSync(fp) });
    }
    const memDir = path.join(f.dir, 'mem');
    if (fs.existsSync(memDir)) {
      for (const fn of fs.readdirSync(memDir)) {
        const fp = path.join(memDir, fn);
        try { if (fs.statSync(fp).isFile()) files.push({ name: 'character/mem/' + fn, data: fs.readFileSync(fp) }); } catch {}
      }
    }
    const media = new Set();
    const addMedia = (u) => { if (!u) return; const n = dataFileName(u); if (n && fs.existsSync(path.join(DATA, n))) media.add(n); };
    addMedia(look.avatar); addMedia(look.photo); addMedia(look.customAvatar); addMedia(look.customPhoto);
    for (const o of (look.wardrobe || [])) addMedia(o.file);
    for (const g of gallery) addMedia(g.file);
    for (const sc of scenes) addMedia(sc.image);
    for (const n of media) files.push({ name: 'media/' + n, data: fs.readFileSync(path.join(DATA, n)) });
    if (fs.existsSync(VOICE_DIR)) {
      for (const fn of fs.readdirSync(VOICE_DIR)) {
        const fp = path.join(VOICE_DIR, fn);
        try { if (fs.statSync(fp).isFile()) files.push({ name: 'voices/' + fn, data: fs.readFileSync(fp) }); } catch {}
      }
    }
    const manifest = { version: 1, exportedAt: now().toISOString(), characterId: activeId, name: character.name || '', nickname: character.nickname || '', files: files.map(x => x.name) };
    files.unshift({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) });
    const zip = zipkit.create(files);
    pushBackupLog({ at: now().toISOString(), kind: 'export', name: character.name || '', size: zip.length, characterId: activeId });
    const fname = encodeURIComponent('backup-' + (character.name || 'character') + '-' + now().toISOString().slice(0, 10) + '.zip');
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename*=UTF-8''${fname}`, 'Content-Length': zip.length, 'Cache-Control': 'no-store' });
    return res.end(zip);
  }
  if (p === '/api/backup/import' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    const m = /^data:application\/zip;base64,/.exec(String(d.zip || ''));
    if (!m) return json(res, 400, { error: '需要 zip 备份文件' });
    const zipkit = require('./core/zipkit');
    let entries;
    try { entries = zipkit.extract(Buffer.from(String(d.zip).split(',')[1], 'base64')); } catch (e) { return json(res, 400, { error: '备份文件损坏：' + e.message }); }
    const manifestEntry = entries.find(e => e.name === 'manifest.json');
    if (!manifestEntry) return json(res, 400, { error: '备份里缺少 manifest.json' });
    let manifest;
    try { manifest = JSON.parse(manifestEntry.data.toString('utf8')); } catch { return json(res, 400, { error: 'manifest.json 损坏' }); }
    const mode = d.mode === 'overwrite' ? 'overwrite' : 'new';
    for (const e of entries) {
      if (e.name.startsWith('media/')) {
        const fn = path.basename(e.name);
        if (fn) storekit.writeFileAtomic(path.join(DATA, fn), e.data, { backup: false });
      } else if (e.name.startsWith('voices/')) {
        const fn = path.basename(e.name);
        if (fn) { fs.mkdirSync(VOICE_DIR, { recursive: true }); storekit.writeFileAtomic(path.join(VOICE_DIR, fn), e.data, { backup: false }); }
      }
    }
    let targetId;
    if (mode === 'overwrite') {
      targetId = activeId;
    } else {
      targetId = 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      index.list.push({ id: targetId, createdAt: now().toISOString() });
      saveIndex();
    }
    const dir = path.join(CHAR_ROOT, targetId);
    fs.mkdirSync(dir, { recursive: true });
    for (const e of entries) {
      if (!e.name.startsWith('character/')) continue;
      const rel = e.name.slice('character/'.length);
      if (!rel || rel.includes('..')) continue;
      const fp = path.join(dir, rel);
      fs.mkdirSync(path.dirname(fp), { recursive: true });
      storekit.writeFileAtomic(fp, e.data, { backup: false });
    }
    if (mode === 'overwrite') {
      loadCharacterData(activeId);
    } else {
      save.character(); save.chat(); save.memory(); save.state(); save.look(); save.diary(); save.gallery(); save.stories(); save.scenes();
      loadCharacterData(targetId);
    }
    pushBackupLog({ at: now().toISOString(), kind: 'import', name: manifest.name || '', size: Number(d.size) || 0, characterId: targetId, mode });
    broadcast({ type: 'reload' });
    return json(res, 200, { ok: true, mode, activeId: targetId, name: manifest.name || '' });
  }
  if (p === '/api/backup/log' && req.method === 'GET') return json(res, 200, { log: backupLog() });
  /* ---- 自动备份轮换 / 校验 / 恢复 ---- */
  if (p === '/api/backups' && req.method === 'GET') return json(res, 200, { backups: storekit.listBackups(path.join(DATA, 'backups')), keep: 12 });
  if (p === '/api/backups/create' && req.method === 'POST') {
    try {
      const r = storekit.snapshotDir(DATA, { keep: 12, label: 'manual' });
      return json(res, 200, { ok: true, backup: r, backups: storekit.listBackups(path.join(DATA, 'backups')) });
    } catch (e) { return json(res, 500, { error: '备份失败：' + e.message }); }
  }
  if (p === '/api/backups/restore' && req.method === 'POST') {
    const { name } = await body(req);
    const list = storekit.listBackups(path.join(DATA, 'backups'));
    const hit = list.find(b => b.name === name) || list[0];
    if (!hit) return json(res, 404, { error: '还没有备份' });
    try {
      const r = storekit.restoreBackup(path.join(DATA, 'backups', hit.name), DATA);
      reloadAll();
      broadcast({ type: 'reload' });
      return json(res, 200, { ok: true, name: hit.name, restored: r.restored });
    } catch (e) { return json(res, 400, { error: '恢复失败：' + e.message }); }
  }
  if (p === '/api/backups/verify' && req.method === 'POST') return json(res, 200, storekit.verifyDir(DATA));
  /* ---- 媒体生成：下单 / 查询 / 取消 / 重试 ---- */
  if (p === '/api/media/generate' && req.method === 'POST') {
    const d = await body(req);
    if ((config.media || {}).enabled === false) return json(res, 400, { error: '媒体生成已关闭' });
    try { return json(res, 200, { job: media.enqueue({ kind: d.kind, prompt: d.prompt, deliver: d.deliver, chatId: d.chatId }) }); }
    catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (p === '/api/media/jobs' && req.method === 'GET') return json(res, 200, { jobs: media.list(), running: media.running, config: mediaPublicConfig() });
  if (p.startsWith('/api/media/job/') && req.method === 'GET') {
    const job = media.get(decodeURIComponent(p.slice('/api/media/job/'.length)));
    if (!job) return json(res, 404, { error: '任务不存在' });
    return json(res, 200, { job });
  }
  if (p === '/api/media/cancel' && req.method === 'POST') {
    const { id } = await body(req);
    const job = media.cancel(id);
    if (!job) return json(res, 404, { error: '任务不存在' });
    return json(res, 200, { job });
  }
  if (p === '/api/media/retry' && req.method === 'POST') {
    const { id } = await body(req);
    const job = media.retry(id);
    if (!job) return json(res, 400, { error: '只有失败的任务可以重试' });
    return json(res, 200, { job });
  }
  if (p === '/api/media/clear' && req.method === 'POST') { media.clear(); return json(res, 200, { ok: true }); }
  if (p === '/api/export' && req.method === 'GET') {
    const data = { version: 2, exportedAt: now().toISOString(), chat, memories, state, look, character, diary, stories, scenes, config: { proactive: config.proactive, tts: config.tts, maxMemoriesInPrompt: config.maxMemoriesInPrompt, contextCount: config.contextCount, intimacyMode: !!config.intimacyMode, chatAffection: config.chatAffection, autoOutfit: config.autoOutfit || { enabled: true } } };
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="zhixia-archive.json"' });
    return res.end(JSON.stringify(data, null, 2));
  }
  if (p === '/api/import' && req.method === 'POST') {
    const d = await body(req);
    if (!d || typeof d !== 'object') return json(res, 400, { error: '格式不对' });
    if (Array.isArray(d.chat)) chat = d.chat;
    if (Array.isArray(d.memories)) memories = d.memories;
    if (d.state && typeof d.state === 'object') state = Object.assign(state, d.state);
    if (d.look && typeof d.look === 'object') look = Object.assign({}, DEFAULT_LOOK, d.look);
    if (d.character && typeof d.character === 'object') character = Object.assign({}, DEFAULT_CHARACTER, d.character);
    if (Array.isArray(d.diary)) diary = d.diary;
    if (Array.isArray(d.stories)) { stories = d.stories; activeStoryId = ''; delete state.activeStoryId; chat = Array.isArray(d.chat) ? d.chat : chat; }
    if (Array.isArray(d.scenes)) { scenes = d.scenes; normalizeScenes(); }
    if (d.config && typeof d.config === 'object') {
      if (d.config.proactive) config.proactive = Object.assign(config.proactive, d.config.proactive);
      if (d.config.tts) config.tts = Object.assign(config.tts, d.config.tts);
      if (d.config.contextCount !== undefined) config.contextCount = clamp(parseInt(d.config.contextCount) || 16, 2, 100);
      if (d.config.intimacyMode !== undefined) config.intimacyMode = !!d.config.intimacyMode && state.affection >= INTIMACY_MIN_AFFECTION;
      if (d.config.autoOutfit) config.autoOutfit = { enabled: d.config.autoOutfit.enabled !== false };
      if (d.config.chatAffection) config.chatAffection = Object.assign({ enabled: true, step: 1, dailyCap: 20 }, config.chatAffection || {}, d.config.chatAffection);
    }
    save.chat(); save.memory(); save.state(); save.look(); save.character(); save.diary(); save.config(); save.stories(); save.scenes();
    broadcast({ type: 'reload' });
    return json(res, 200, { ok: true });
  }
  if (p === '/api/chat' && req.method === 'GET') return json(res, 200, chat);
  if (p === '/api/greeting' && req.method === 'POST') {
    if (activeStoryId) return json(res, 200, { added: false });
    const today = now().toISOString().slice(0, 10);
    const openings = (character.openings && character.openings.length ? character.openings : DEFAULT_CHARACTER.openings).filter(s => typeof s === 'string' && s.trim());
    // 每天最多一条开场白：同一天刷新页面不重复
    if (state.lastOpen && state.lastOpen.date === today) return json(res, 200, { added: false });
    // 避免和上一次的开场白重复
    let idx = Math.floor(Math.random() * openings.length);
    if (openings.length > 1 && state.lastOpen && state.lastOpen.index === idx) idx = (idx + 1) % openings.length;
    const m = pushMsg('assistant', openings[idx], { type: 'opening' });
    state.lastOpen = { date: today, index: idx };
    save.state();
    return json(res, 200, { added: true, message: m });
  }
  if (p === '/api/chat' && req.method === 'POST') {
    const { text, stickerId, reqId } = await body(req);
    if (!text || !text.trim()) return json(res, 400, { error: 'empty' });
    const s = stickerId ? stickerById(stickerId) : null;
    const extra = s ? { sticker: s.file, stickerId: s.id, stickerName: s.name } : {};
    const key = reqId ? String(reqId).slice(0, 64) : '';
    if (key && chatReqCache.has(key)) {
      try { return json(res, 200, await chatReqCache.get(key)); }
      catch (e) { return json(res, 502, { error: '模型接口调用失败：' + ((e && e.message) || '未知错误') }); }
    }
    const task = (async () => {
      const m = await doChat(text.trim(), extra);
      return { message: m, affection: Math.round(state.affection), mood: state.mood, stage: affectionStage(state.affection) };
    })();
    if (key) { chatReqCache.set(key, task); setTimeout(() => chatReqCache.delete(key), 120000); }
    try {
      return json(res, 200, await task);
    } catch (e) {
      console.error('[聊天] 生成回复失败：' + (e && e.message));
      return json(res, 502, { error: '模型接口调用失败：' + ((e && e.message) || '未知错误') });
    }
  }
  if (p === '/api/chat/regen' && req.method === 'POST') {
    try {
      const r = await regenLast();
      if (r.error) return json(res, 400, { error: r.error });
      return json(res, 200, { message: r.message, removedId: r.removedId, affection: Math.round(state.affection), mood: state.mood, stage: affectionStage(state.affection) });
    } catch (e) {
      console.error('[重新生成] 失败：' + (e && e.message));
      return json(res, 502, { error: '模型接口调用失败：' + ((e && e.message) || '未知错误') });
    }
  }
  if (p === '/api/chat/edit' && req.method === 'POST') {
    const { id, text } = await body(req);
    const m = chat.find(x => x.id === id);
    if (!m) return json(res, 404, { error: '消息不存在' });
    if (typeof text !== 'string' || !text.trim()) return json(res, 400, { error: '内容不能为空' });
    m.text = text.trim().slice(0, 4000);
    m.editedAt = now().toISOString();
    save.chat();
    broadcast({ type: 'chat' });
    return json(res, 200, { ok: true, message: m });
  }
  if (p === '/api/chat/del' && req.method === 'POST') {
    const { id } = await body(req);
    const before = chat.length;
    chat = chat.filter(x => x.id !== id);
    if (chat.length === before) return json(res, 404, { error: '消息不存在' });
    save.chat();
    broadcast({ type: 'chat' });
    return json(res, 200, { ok: true });
  }
  if (p === '/api/chat/export' && req.method === 'GET') {
    const fmt = u.searchParams.get('format') === 'md' ? 'md' : 'txt';
    const nick = character.nickname || character.name || '她';
    const lines = [];
    if (fmt === 'md') lines.push('# 和' + nick + '的聊天记录', '');
    for (const m of chat) {
      if (!m || !m.text || m.ephemeral) continue;
      const who = m.role === 'user' ? '我' : nick;
      const time = m.at || '';
      lines.push(fmt === 'md' ? `**${who}** · ${time}` : `[${time}] ${who}：`);
      lines.push(m.text);
      lines.push('');
    }
    const body = lines.join('\n');
    const fname = encodeURIComponent((nick + '-聊天记录.' + fmt));
    res.writeHead(200, { 'Content-Type': fmt === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${fname}` });
    return res.end(body);
  }
  if (p === '/api/memory/add') {
    const { tag, text } = await body(req);
    const n = addMemories([{ tag: tag || '手动', text }], '手动');
    return json(res, 200, { added: n, memories: decorateMemories() });
  }
  if (p.startsWith('/api/memory/toggle/')) {
    const id = p.split('/').pop();
    const m = memories.find(x => x.id === id);
    if (m) { m.on = m.on === false; save.memory(); }
    return json(res, 200, { memories: decorateMemories() });
  }
  if (p.startsWith('/api/memory/del/')) {
    const id = p.split('/').pop();
    memories = memories.filter(x => x.id !== id);
    save.memory();
    return json(res, 200, { memories: decorateMemories() });
  }
  if (p === '/api/memory/rescan') {
    let n = 0;
    for (const m of chat.filter(c => c.role === 'user')) {
      const items = regexExtract(m.text);
      n += addMemories(items, '对话回扫');
    }
    return json(res, 200, { added: n, memories: decorateMemories() });
  }
  if (p.startsWith('/api/memory/pin/')) {
    const id = p.split('/').pop();
    const m = memories.find(x => x.id === id);
    if (m) { m.pinned = !m.pinned; save.memory(); broadcast({ type: 'memory' }); }
    return json(res, 200, { memories: decorateMemories() });
  }
  if (p === '/api/memory/weight' && req.method === 'POST') {
    const { id, weight } = await body(req);
    const m = memories.find(x => x.id === id);
    if (m) { m.weight = clamp(parseInt(weight) || 3, 1, 5); save.memory(); broadcast({ type: 'memory' }); }
    return json(res, 200, { memories: decorateMemories() });
  }
  if (p === '/api/llm/test' && req.method === 'POST') {
    const d = await body(req);
    const endpoint = String(d.endpoint || config.api.endpoint || '').trim().replace(/\/$/, '');
    const key = String(d.key || '').trim() || config.api.key || '';
    const model = String(d.model || config.api.model || '').trim();
    if (!endpoint) return json(res, 200, { ok: false, error: '请先填写接口地址' });
    if (!model) return json(res, 200, { ok: false, error: '请先填写模型名' });
    const t0 = Date.now();
    try {
      const headers = { 'Content-Type': 'application/json' };
      if (key) headers.Authorization = 'Bearer ' + key;
      const r = await fetch(endpoint + '/chat/completions', {
        method: 'POST', headers,
        body: JSON.stringify({ model, messages: [{ role: 'user', content: '你好，请只回复两个字：收到' }], max_tokens: 64, temperature: 0, stream: false }),
        signal: AbortSignal.timeout(20000),
      });
      const ms = Date.now() - t0;
      const text = await r.text().catch(() => '');
      if (!r.ok) {
        let msg = text.slice(0, 200);
        try { const j = JSON.parse(text); msg = (j.error && (j.error.message || j.error)) || j.message || msg; } catch {}
        return json(res, 200, { ok: false, status: r.status, latency: ms, error: '接口返回 ' + r.status + '：' + (msg || '请求失败') });
      }
      let reply = '';
      try {
        const j = JSON.parse(text);
        const msg = (j.choices && j.choices[0] && j.choices[0].message) || {};
        reply = msg.content || msg.reasoning_content || '';
      } catch {}
      return json(res, 200, { ok: true, status: r.status, latency: ms, model, reply: String(reply).trim().slice(0, 60), noKey: !key });
    } catch (e) {
      const ms = Date.now() - t0;
      const cause = e && e.cause ? (e.cause.code || e.cause.message || (e.cause.errors && e.cause.errors[0] && e.cause.errors[0].code)) : '';
      const msg = e && e.name === 'TimeoutError' ? '连接超时（20 秒）' : (cause || (e && e.message) || '连接失败');
      return json(res, 200, { ok: false, latency: ms, error: '连接失败：' + msg });
    }
  }
  if (p === '/api/config' && req.method === 'POST') {
    const d = await body(req);
    if (d.intimacyMode === true && !config.intimacyMode && state.affection < INTIMACY_MIN_AFFECTION) {
      return json(res, 400, { error: '亲密度达到 ' + INTIMACY_MIN_AFFECTION + ' 才能开启亲密模式（当前 ' + Math.round(state.affection) + '）' });
    }
    if (d.api) {
      const cur = config.api || {};
      const nextApi = Object.assign({}, cur, d.api);
      if (d.api.clearKey) nextApi.key = '';
      else if (!d.api.key) nextApi.key = cur.key || '';
      delete nextApi.clearKey;
      config.api = nextApi;
    }
    if (d.proactive) config.proactive = Object.assign(config.proactive, d.proactive);
    if (d.tts) config.tts = Object.assign(config.tts, d.tts);
    if (d.contextCount !== undefined) config.contextCount = clamp(parseInt(d.contextCount) || 16, 2, 100);
    if (d.intimacyMode !== undefined) config.intimacyMode = !!d.intimacyMode;
    if (d.autoOutfit) config.autoOutfit = { enabled: d.autoOutfit.enabled !== false };
    if (d.sceneMedia) config.sceneMedia = scenemedia.normalizeConfig(Object.assign({}, config.sceneMedia || {}, d.sceneMedia));
    if (d.chatAffection) {
      const ca = Object.assign({ enabled: true, step: 1, dailyCap: 20 }, config.chatAffection || {}, d.chatAffection);
      config.chatAffection = { enabled: ca.enabled !== false, step: clamp(parseInt(ca.step) || 1, 1, 5), dailyCap: clamp(parseInt(ca.dailyCap) || 0, 0, 100) };
    }
    if (d.enhance) { config.enhance = Object.assign({}, config.enhance || {}, d.enhance); enhAttach(); }
    if (d.media) {
      const curM = config.media || {};
      const nextM = Object.assign({}, DEFAULT_CONFIG.media, curM, d.media);
      if (d.media.clearKey) nextM.key = '';
      else if (!d.media.key) nextM.key = curM.key || '';
      delete nextM.clearKey;
      nextM.enabled = nextM.enabled !== false;
      nextM.provider = nextM.provider === 'openai' ? 'openai' : 'mock';
      nextM.endpoint = String(nextM.endpoint || '').trim().slice(0, 300);
      nextM.model = String(nextM.model || '').trim().slice(0, 80);
      nextM.videoModel = String(nextM.videoModel || '').trim().slice(0, 80);
      nextM.timeoutMs = clamp(parseInt(nextM.timeoutMs) || 120000, 5000, 600000);
      config.media = nextM;
    }
    if (d.accessPassword !== undefined) {
      const pw = String(d.accessPassword || '').trim().slice(0, 64);
      config.accessPasswordHash = pw ? authkit.hashPassword(pw) : '';
      config.accessPassword = '';
      sessions.revokeAll();
      if (pw) {
        const token = sessions.create({ ip: authkit.clientIp(req), ua: String(req.headers['user-agent'] || '') });
        res.setHeader('Set-Cookie', authkit.cookieHeader(AUTH_COOKIE, token, { maxAge: sessions.ttlSec, secure: authkit.isHttps(req) }));
      }
      logAuth(pw ? 'password-set' : 'password-cleared', authkit.clientIp(req));
    }
    if (d.character) {
      const c = d.character;
      if (typeof c.name === 'string' && c.name.trim()) character.name = c.name.trim().slice(0, 20);
      if (typeof c.nickname === 'string') character.nickname = c.nickname.trim().slice(0, 20);
      if (typeof c.persona === 'string' && c.persona.trim()) character.persona = c.persona;
      if (typeof c.personality === 'string') character.personality = c.personality.trim().slice(0, 1000);
      if (typeof c.scenario === 'string') character.scenario = c.scenario.trim().slice(0, 1000);
      if (typeof c.speechStyle === 'string') character.speechStyle = c.speechStyle.trim().slice(0, 1000);
      if (typeof c.examples === 'string') character.examples = c.examples.trim().slice(0, 4000);
      for (const [k, n] of [['city', 20], ['timezone', 40], ['birthday', 20], ['height', 20], ['role', 40], ['relationship', 40], ['callUser', 20], ['likes', 200], ['dislikes', 200]]) {
        if (typeof c[k] === 'string') character[k] = c[k].trim().slice(0, n);
      }
      if (typeof c.rules === 'string') character.rules = c.rules.trim().slice(0, 3000);
      if (Array.isArray(c.schedule)) {
        const sch = normalizeSchedule(c.schedule);
        if (sch.length) character.schedule = sch; else delete character.schedule;
      }
    }
    save.config(); save.character();
    return json(res, 200, { ok: true });
  }
  if (p === '/api/look') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    if (d.avatar !== undefined) {
      const v = saveMedia(d.avatar, 'avatar-custom-' + activeId);
      if (v) { look.customAvatar = v.url; look.avatar = v.url; }
      else look.avatar = d.avatar;
    }
    if (d.photo !== undefined) {
      const v = saveMedia(d.photo, 'photo-custom-' + activeId);
      if (v) { look.customPhoto = v.url; look.photo = v.url; }
      else look.photo = d.photo;
    }
    save.look();
    broadcast({ type: 'look', look });
    return json(res, 200, { look });
  }
  /* ---- 衣橱 ---- */
  if (p === '/api/wardrobe/add' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    if (!d.image || !/^data:(image|video)\//.test(String(d.image))) return json(res, 400, { error: '需要图片或视频' });
    const id = 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const saved = saveMedia(d.image, 'wardrobe-' + id);
    if (!saved) return json(res, 400, { error: '不支持的格式' });
    const item = { id, label: (d.label || '新造型').trim().slice(0, 20), desc: (d.desc || '').trim().slice(0, 120), file: saved.url, kind: saved.kind, builtin: false };
    look.wardrobe.push(item);
    look.currentOutfit = id;
    look.photo = item.file;
    save.look();
    broadcast({ type: 'look', look });
    return json(res, 200, { item, look });
  }
  if (p === '/api/wardrobe/wear' && req.method === 'POST') {
    const { id } = await body(req);
    const item = look.wardrobe.find(o => o.id === id);
    if (!item) return json(res, 404, { error: '没有这套衣服' });
    look.currentOutfit = item.id;
    look.photo = item.file;
    save.look();
    pushStatusHistory(); save.state(); broadcast({ type: 'status' });
    broadcast({ type: 'look', look });
    return json(res, 200, { look });
  }
  if (p === '/api/wardrobe/random' && req.method === 'POST') {
    const item = autoPickOutfit(true);
    if (!item) return json(res, 400, { error: '衣橱里还没有造型' });
    return json(res, 200, { item, look });
  }
  if (p === '/api/wardrobe/replace' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    const item = look.wardrobe.find(o => o.id === d.id);
    if (!item) return json(res, 404, { error: '没有这套衣服' });
    if (!d.image || !/^data:(image|video)\//.test(String(d.image))) return json(res, 400, { error: '需要图片或视频' });
    const saved = saveMedia(d.image, 'wardrobe-' + item.id + '-' + Date.now().toString(36));
    if (!saved) return json(res, 400, { error: '不支持的格式' });
    const old = item.file;
    item.file = saved.url;
    item.kind = saved.kind;
    item.builtin = false;
    if (look.currentOutfit === item.id) look.photo = item.file;
    if (look.customPhoto === old) look.customPhoto = item.file;
    if (old && old.startsWith('/data-image/wardrobe-')) { try { fs.unlinkSync(path.join(DATA, dataFileName(old))); } catch {} }
    save.look();
    broadcast({ type: 'look', look });
    return json(res, 200, { item, look });
  }
  if (p === '/api/wardrobe/update' && req.method === 'POST') {
    const d = await body(req);
    const item = look.wardrobe.find(o => o.id === d.id);
    if (!item) return json(res, 404, { error: '没有这套衣服' });
    if (typeof d.label === 'string' && d.label.trim()) item.label = d.label.trim().slice(0, 20);
    if (typeof d.desc === 'string') item.desc = d.desc.trim().slice(0, 120);
    save.look();
    broadcast({ type: 'look', look });
    return json(res, 200, { item, look });
  }
  if (p === '/api/wardrobe/reorder' && req.method === 'POST') {
    const { ids } = await body(req);
    if (!Array.isArray(ids)) return json(res, 400, { error: '需要 id 列表' });
    const byId = new Map(look.wardrobe.map(o => [o.id, o]));
    const next = [];
    for (const id of ids) {
      const o = byId.get(id);
      if (o && !next.includes(o)) next.push(o);
    }
    for (const o of look.wardrobe) if (!next.includes(o)) next.push(o);
    look.wardrobe = next;
    save.look();
    broadcast({ type: 'look', look });
    return json(res, 200, { ok: true, look });
  }
  if (p === '/api/wardrobe/del' && req.method === 'POST') {
    const { id } = await body(req);
    const item = look.wardrobe.find(o => o.id === id);
    if (!item) return json(res, 404, { error: '没有这套衣服' });
    if (look.wardrobe.length <= 1) return json(res, 400, { error: '至少保留一套造型' });
    look.wardrobe = look.wardrobe.filter(o => o.id !== id);
    try { fs.unlinkSync(path.join(DATA, dataFileName(item.file))); } catch {}
    if (look.currentOutfit === id) {
      const first = look.wardrobe[0];
      look.currentOutfit = first ? first.id : '';
      look.photo = first ? first.file : '/images/cafe.jpg';
    }
    save.look();
    broadcast({ type: 'look', look });
    return json(res, 200, { look });
  }
  if (p.startsWith('/data-image/')) {
    const name = path.basename(decodeURIComponent(p));
    const file = path.join(DATA, name);
    if (!file.startsWith(DATA)) { res.writeHead(403); return res.end(); }
    try {
      const ext = path.extname(file).toLowerCase();
      const CT = { '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.png': 'image/png', '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.ogv': 'video/ogg' };
      const ct = CT[ext] || 'application/octet-stream';
      const stat = fs.statSync(file);
      const range = req.headers.range;
      if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] ? parseInt(m[1]) : 0;
        let end = m && m[2] ? parseInt(m[2]) : stat.size - 1;
        if (isNaN(start) || start < 0) start = 0;
        if (isNaN(end) || end >= stat.size) end = stat.size - 1;
        if (start > end) { res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` }); return res.end(); }
        res.writeHead(206, { 'Content-Type': ct, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1, 'Cache-Control': 'no-cache' });
        return fs.createReadStream(file, { start, end }).pipe(res);
      }
      res.writeHead(200, { 'Content-Type': ct, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
      return fs.createReadStream(file).pipe(res);
    }
    catch { res.writeHead(404); return res.end(); }
  }
  if (p === '/api/asr' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '录音太大' });
    const b64 = String(d.pcm || d.audio || '').replace(/^data:[^,]*,/, '');
    if (!b64) return json(res, 400, { error: '没有音频' });
    if (b64.length > 3 * 1024 * 1024) return json(res, 413, { error: '录音太长' });
    const pcm = Buffer.from(b64, 'base64');
    if (pcm.length < 1600) return json(res, 400, { error: '录音太短' });
    try {
      const out = await asr.recognize(pcm, { rate: Number(d.rate) || 16000, lang: d.lang || 'zh-CN' });
      console.log('[语音识别] ok chars=' + out.text.length + ' confidence=' + out.confidence);
      return json(res, 200, { text: out.text, confidence: out.confidence });
    } catch (e) {
      const msg = String((e && e.message) || '语音识别失败');
      if (/没听清/.test(msg)) return json(res, 200, { text: '' });
      console.warn('[语音识别] 失败：' + msg);
      return json(res, 502, { error: '语音识别暂时不可用，请直接用文字输入' });
    }
  }
  if (p === '/api/tts/voices' && req.method === 'GET') {
    return json(res, 200, { voices: voiceCatalogAll(), current: config.tts, chain: voicePipeline.chainFor(config.tts.voice), engine: { alive: await engineAlive(), starting: !!engineStarting, installed: fs.existsSync(ENGINE_PY), error: engineLastError } });
  }
  if (p === '/api/tts/status' && req.method === 'GET') {
    return json(res, 200, { providers: voicePipeline.breakers(), cache: voicePipeline.cacheStats(), log: voicePipeline.log(), chain: voicePipeline.chainFor(config.tts.voice), clonedLocalOnly: true });
  }
  if (p === '/api/tts/preview' && req.method === 'POST') {
    const d = await body(req);
    const text = String(d.text || '你来了。靠窗那个位置我留着，光最好。').slice(0, 200);
    try {
      const out = await synthesize(text, { voice: d.voice, rate: d.rate, pitch: d.pitch });
      res.writeHead(200, { 'Content-Type': out.mime, 'Cache-Control': 'no-cache', 'X-TTS-Provider': out.provider, 'X-TTS-Cached': out.cached ? '1' : '0' });
      return res.end(out.audio);
    } catch (e) {
      res.setHeader('X-TTS-Fallback', 'text');
      return json(res, 502, { error: '语音暂时不可用，已只显示文字', textOnly: true });
    }
  }
  /* ---- 试听台：生成记录 + 参数预设 ---- */
  if (p === '/api/tts/clips' && req.method === 'GET') return json(res, 200, { clips: loadTtsClips() });
  if (p === '/api/tts/clip' && req.method === 'POST') {
    const d = await body(req);
    const text = String(d.text || '').trim().slice(0, 300);
    if (!text) return json(res, 400, { error: '写点要她说的内容' });
    try {
      const out = await synthesize(text, { voice: d.voice, rate: d.rate, pitch: d.pitch });
      const ext = /wav/.test(out.mime) ? 'wav' : 'mp3';
      const id = 'tc' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      fs.mkdirSync(TTS_CLIPS_DIR, { recursive: true });
      storekit.writeFileAtomic(path.join(TTS_CLIPS_DIR, id + '.' + ext), out.audio, { backup: false });
      const clip = { id, text, voice: d.voice || config.tts.voice, rate: d.rate || config.tts.rate, pitch: d.pitch || config.tts.pitch, ext, at: now().toISOString() };
      const clips = loadTtsClips(); clips.unshift(clip); saveTtsClips(clips);
      return json(res, 200, { clip, clips: clips.slice(0, 40) });
    } catch (e) {
      return json(res, 502, { error: '语音暂时不可用，已只显示文字', textOnly: true });
    }
  }
  if (p.startsWith('/api/tts/clip/') && req.method === 'GET') {
    const id = decodeURIComponent(p.slice('/api/tts/clip/'.length));
    const clip = loadTtsClips().find(c => c.id === id);
    if (!clip) { res.writeHead(404); return res.end('not found'); }
    const file = path.join(TTS_CLIPS_DIR, clip.id + '.' + (clip.ext || 'mp3'));
    if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': clip.ext === 'wav' ? 'audio/wav' : 'audio/mpeg', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(file).pipe(res);
  }
  if (p === '/api/tts/clips/del' && req.method === 'POST') {
    const { id } = await body(req);
    const clips = loadTtsClips();
    const c = clips.find(x => x.id === id);
    if (!c) return json(res, 404, { error: '记录不存在' });
    try { fs.unlinkSync(path.join(TTS_CLIPS_DIR, c.id + '.' + (c.ext || 'mp3'))); } catch {}
    const left = clips.filter(x => x.id !== id); saveTtsClips(left);
    return json(res, 200, { clips: left });
  }
  if (p === '/api/tts/presets' && req.method === 'GET') return json(res, 200, { presets: loadTtsPresets() });
  if (p === '/api/tts/presets/save' && req.method === 'POST') {
    const d = await body(req);
    const name = String(d.name || '').trim().slice(0, 20) || '预设';
    const preset = { id: 'tp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), name, voice: String(d.voice || config.tts.voice), rate: String(d.rate || config.tts.rate || '+0%'), pitch: String(d.pitch || config.tts.pitch || '+0Hz'), text: String(d.text || '').slice(0, 300), at: now().toISOString() };
    const presets = loadTtsPresets(); presets.unshift(preset); saveTtsPresets(presets);
    return json(res, 200, { preset, presets: presets.slice(0, 30) });
  }
  if (p === '/api/tts/presets/del' && req.method === 'POST') {
    const { id } = await body(req);
    const left = loadTtsPresets().filter(x => x.id !== id); saveTtsPresets(left);
    return json(res, 200, { presets: left });
  }
  if (p === '/api/tts' && req.method === 'POST') {
    const { text } = await body(req);
    if (!text) return json(res, 400, { error: 'empty' });
    try {
      const out = await synthesize(String(text).slice(0, 2000));
      res.writeHead(200, { 'Content-Type': out.mime, 'Cache-Control': 'no-cache', 'X-TTS-Provider': out.provider, 'X-TTS-Cached': out.cached ? '1' : '0' });
      return res.end(out.audio);
    } catch (e) {
      res.setHeader('X-TTS-Fallback', 'text');
      return json(res, 502, { error: '语音暂时不可用，已只显示文字', textOnly: true });
    }
  }
  /* ---- 自定义声音（上传音频克隆） ---- */
  if (p === '/api/voices/status' && req.method === 'GET') {
    return json(res, 200, { engine: { alive: await engineAlive(), starting: !!engineStarting, installed: fs.existsSync(ENGINE_PY), error: engineLastError }, voices: voiceCatalogAll() });
  }
  if (p === '/api/voices/add' && req.method === 'POST') {
    const d = await body(req);
    if (d.__tooLarge) return json(res, 413, { error: '文件太大了（上限约 60MB）' });
    const m = /^data:(audio|video)\/([a-zA-Z0-9.+-]+);base64,/.exec(String(d.audio || ''));
    if (!m) return json(res, 400, { error: '需要音频文件（mp3 / wav / m4a / ogg 等）' });
    if (!fs.existsSync(FFMPEG)) return json(res, 500, { error: '缺少音频转码工具 ffmpeg.exe' });
    let ext = m[2].toLowerCase();
    const extMap = { mpeg: 'mp3', 'x-wav': 'wav', wave: 'wav', 'x-m4a': 'm4a', mp4: 'm4a', quicktime: 'mov', 'x-matroska': 'webm', ogg: 'ogg', flac: 'flac', aac: 'aac', webm: 'webm' };
    ext = extMap[ext] || ext;
    if (!/^[a-z0-9]+$/.test(ext)) ext = 'bin';
    const id = 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    const rawFile = path.join(VOICE_DIR, 'raw-' + id + '.' + ext);
    storekit.writeFileAtomic(rawFile, Buffer.from(String(d.audio).split(',')[1], 'base64'), { backup: false });
    const wavFile = 'voice-' + id + '.wav';
    const wavPath = path.join(VOICE_DIR, wavFile);
    let duration = 0;
    try {
      // 转成 32k 单声道 wav；超过 10 秒只取前 10 秒（GPT-SoVITS 参考音频建议 3~10 秒）
      await runCmd(FFMPEG, ['-y', '-i', rawFile, '-t', '10', '-ac', '1', '-ar', '32000', '-af', 'loudnorm=I=-16:TP=-1.5:LRA=11', wavPath], { timeout: 90000, timeoutMsg: '音频转码超时' });
      const probe = await runCmd(FFMPEG, ['-i', wavPath], { timeout: 15000 }).catch(e => ({ err: e.message }));
      duration = Math.round(parseDuration(probe.err) * 10) / 10;
    } catch (e) {
      try { fs.unlinkSync(rawFile); } catch {}
      try { fs.unlinkSync(wavPath); } catch {}
      return json(res, 400, { error: '音频无法解析：' + e.message });
    }
    try { fs.unlinkSync(rawFile); } catch {}
    if (duration && duration < 1.5) {
      try { fs.unlinkSync(wavPath); } catch {}
      return json(res, 400, { error: '音频太短了，至少需要 3 秒左右的人声' });
    }
    let promptText = String(d.promptText || '').trim().slice(0, 200);
    let asrError = '';
    if (!promptText) {
      try {
        const { out } = await runCmd(ENGINE_PY, [ASR_SCRIPT, wavPath], { cwd: ENGINE_ROOT, env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }), timeout: 600000, timeoutMsg: '语音识别超时' });
        const line = out.trim().split(/\r?\n/).filter(Boolean).pop() || '';
        try { promptText = String(JSON.parse(line).text || '').trim(); } catch { promptText = line.trim(); }
      } catch (e) { asrError = e.message; }
    }
    const voice = {
      id,
      name: String(d.name || '').trim().slice(0, 20) || ('我的声音 ' + (customVoices.length + 1)),
      file: wavFile,
      promptText,
      promptLang: 'zh',
      duration,
      createdAt: new Date().toISOString(),
    };
    customVoices.push(voice);
    saveCustomVoices();
    broadcast({ type: 'voices' });
    return json(res, 200, { voice: { id: 'custom:' + id, name: voice.name, promptText, duration }, asrError, voices: voiceCatalogAll() });
  }
  if (p === '/api/voices/del' && req.method === 'POST') {
    const { id } = await body(req);
    const v = customVoices.find(x => x.id === id);
    if (!v) return json(res, 404, { error: '没有这个声音' });
    customVoices = customVoices.filter(x => x.id !== id);
    saveCustomVoices();
    try { fs.unlinkSync(path.join(VOICE_DIR, v.file)); } catch {}
    if (config.tts.voice === 'custom:' + id) { config.tts.voice = 'zh-CN-XiaoxiaoNeural'; save.config(); }
    broadcast({ type: 'voices' });
    return json(res, 200, { voices: voiceCatalogAll() });
  }
  if (p === '/api/affection/set') {
    const { value } = await body(req);
    state.affection = clamp(parseInt(value) || 0, 0, 100);
    save.state();
    broadcast({ type: 'state', affection: state.affection, mood: state.mood, stage: affectionStage(state.affection) });
    return json(res, 200, { affection: state.affection });
  }
  if (p === '/api/clear/chat') { chat = []; save.chat(); broadcast({ type: 'chat' }); return json(res, 200, { ok: true }); }
  if (p === '/api/clear/all') {
    chat = []; memories = []; diary = []; stories = []; activeStoryId = ''; scenes = [];
    state = { affection: 20, mood: '平静', lastProactive: {}, nudged: false, lastOpen: {}, metAt: new Date().toISOString(), emotion: { valence: 0.2, arousal: 0.3, updatedAt: new Date().toISOString() }, followups: [], gifts: [], milestones: [], lastDiaryDate: '', now: { location: '', activity: '', expression: '', note: '', at: '' }, statusHistory: [] };
    look = Object.assign({}, DEFAULT_LOOK, { wardrobe: DEFAULT_WARDROBE.slice(), currentOutfit: 'cafe' });
    save.chat(); save.memory(); save.state(); save.look(); save.diary(); save.stories(); save.scenes();
    return json(res, 200, { ok: true });
  }

  /* ---- 增强层：控制台、记忆检索、世界书、角色卡、提示词预览 ---- */
  if (p === '/console') return serveStatic(req, res, '/console.html');
  if (p === '/api/enhance/summary') return json(res, 200, enh.summary());
  if (p === '/api/enhance/facts') {
    const st = enh.getStore();
    const facts = st ? st.facts.slice()
      .sort((a, b) => (b.importance || 0) - (a.importance || 0) || (b.turn || 0) - (a.turn || 0))
      .slice(0, 80) : [];
    return json(res, 200, { facts });
  }
  if (p === '/api/enhance/search' && req.method === 'POST') {
    const d = await body(req);
    const hits = await enh.search(String(d.q || ''), clamp(parseInt(d.k) || 8, 1, 30));
    return json(res, 200, { q: d.q || '', hits });
  }
  if (p === '/api/enhance/prompt' && req.method === 'POST') {
    const d = await body(req);
    const q = String(d.q || lastUserText || '');
    const system = await systemPrompt({ query: q });
    return json(res, 200, { q, system, chars: system.length, blocks: lastPromptBlocks });
  }
  if (p === '/api/enhance/rebuild' && req.method === 'POST') {
    const n = await enh.rebuild(chat);
    return json(res, 200, { ok: true, chunks: n, summary: enh.summary() });
  }
  if (p === '/api/enhance/extract' && req.method === 'POST') {
    const added = await enh.forceExtract();
    const mirrored = mirrorFacts(added);
    const important = pushImportantToFollowups(added);
    return json(res, 200, { added: (added || []).map(f => f.text), count: (added || []).length, mirrored, important });
  }
  if (p === '/api/enhance/vectors' && req.method === 'POST') {
    const n = await enh.ensureVectors(300);
    return json(res, 200, { ok: true, todo: n, summary: enh.summary() });
  }
  if (p === '/api/enhance/config' && req.method === 'GET') return json(res, 200, { enhance: (config.enhance || {}) });
  if (p === '/api/enhance/config' && req.method === 'POST') {
    const d = await body(req);
    config.enhance = Object.assign({}, config.enhance || {}, d.enhance || d || {});
    save.config();
    enhAttach();
    return json(res, 200, { ok: true, enhance: config.enhance });
  }
  if (p === '/api/worldbook' && req.method === 'GET') return json(res, 200, enh.getBook());
  if (p === '/api/worldbook' && req.method === 'POST') {
    const d = await body(req);
    return json(res, 200, { ok: true, worldbook: enh.setBook(d) });
  }
  if (p === '/api/worldbook/import' && req.method === 'POST') {
    const d = await body(req);
    const doc = d && d.doc ? d.doc : d;
    const mode = d && d.mode === 'merge' ? 'merge' : 'replace';
    const book = enh.importBook(doc, mode);
    return json(res, 200, { ok: true, mode, worldbook: book });
  }
  if (p === '/api/worldbook/export' && req.method === 'GET') {
    const book = enh.getBook();
    const fmt = u.searchParams.get('format') || 'native';
    if (fmt === 'st') return json(res, 200, require('./core/worldbook').toST(book));
    return json(res, 200, book);
  }
  if (p === '/api/card' && req.method === 'GET') return json(res, 200, enh.getCard());
  if (p === '/api/card' && req.method === 'POST') {
    const d = await body(req);
    return json(res, 200, { ok: true, card: enh.setCard(d) });
  }
  if (p === '/api/enhance/card/generate' && req.method === 'POST') {
    try {
      const card = await enh.generateCard();
      return json(res, 200, { ok: true, card });
    } catch (e) {
      return json(res, 200, { ok: false, error: e.message });
    }
  }

  serveStatic(req, res, p);
});
const HOST = process.env.HOST || '0.0.0.0';
const PORT = parseInt(process.env.PORT, 10) || 3456;
server.listen(PORT, HOST, () => {
  autoPickOutfit();
  try { storekit.snapshotDir(DATA, { keep: 12, label: 'auto' }); } catch (e) { console.warn('[备份] 启动自动备份失败：' + e.message); }
  setInterval(() => { try { storekit.snapshotDir(DATA, { keep: 12, label: 'auto' }); } catch {} }, 6 * 3600 * 1000);
  console.log('林知夏已上线 → http://127.0.0.1:' + PORT);
  try {
    const os = require('os');
    for (const addrs of Object.values(os.networkInterfaces())) {
      for (const a of addrs || []) {
        if (a.family === 'IPv4' && !a.internal) console.log('手机/局域网访问 → http://' + a.address + ':' + PORT);
      }
    }
  } catch {}
});
