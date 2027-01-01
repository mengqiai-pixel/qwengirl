'use strict';
/* 场景 ↔ 动作：让角色在哪个场景就做那个场景里的事；状态足迹里的动作跟着场景走。
 * 纯函数，方便单测：daypartKey / sceneKindOf / activityCandidates / sceneActivityFor / activityFitsScene / pickActivity
 */

const ACTIVITY_RULES = [
  { key: 'bedroom', re: /(卧室|床|宿舍|寝室|房间|被窝)/, list: {
    morning: ['刚睡醒，还赖在床上', '在整理床铺', '在换衣服准备起床'],
    noon: ['靠在床头刷手机', '在收拾房间', '刚躺下歇一会儿'],
    afternoon: ['窝在床上看剧', '在收拾房间', '靠在床头刷手机'],
    evening: ['刚洗完澡，在擦头发', '窝在被子里看剧', '靠在床头刷手机'],
    night: ['关灯了，躺在床上刷手机', '准备睡了，窝在被子里', '已经睡着了'],
  } },
  { key: 'living', re: /(客厅|沙发|起居)/, list: {
    morning: ['在收拾客厅', '窝在沙发上刷手机'],
    noon: ['窝在沙发上刷手机', '在客厅看剧'],
    afternoon: ['窝在沙发上刷手机', '在客厅看剧', '在泡茶'],
    evening: ['窝在沙发上看剧', '在收拾客厅'],
    night: ['窝在沙发上刷手机', '准备关灯休息了'],
  } },
  { key: 'kitchen', re: /(厨房|饭厅|餐桌)/, list: {
    morning: ['在厨房弄早饭', '在煮咖啡'],
    noon: ['在做午饭', '在收拾餐桌'],
    afternoon: ['在厨房研究新菜', '在烤点小点心'],
    evening: ['在准备晚饭', '在收拾厨房'],
    night: ['在厨房倒水喝', '在收拾厨房'],
  } },
  { key: 'bath', re: /(浴室|卫生间|洗手间|澡堂)/, list: {
    morning: ['在洗漱', '刚洗完脸，在擦头发'],
    noon: ['在洗手', '在补妆'],
    afternoon: ['在洗手', '在整理头发'],
    evening: ['刚洗完澡，在擦头发', '在洗漱'],
    night: ['在洗漱准备睡觉', '刚刷完牙，在擦脸'],
  } },
  { key: 'balcony', re: /(阳台|露台|窗台)/, list: {
    morning: ['在阳台吹风', '在阳台收衣服'],
    noon: ['在阳台晒太阳', '在给花浇水'],
    afternoon: ['在阳台晒太阳', '在给花浇水'],
    evening: ['在阳台吹风', '在阳台看晚霞'],
    night: ['在阳台吹风', '在阳台看夜景'],
  } },
  { key: 'cafe', re: /(咖啡|吧台)/, list: {
    morning: ['在吧台做咖啡', '在擦杯子、整理豆子'],
    noon: ['在吧台招呼客人', '在整理豆子'],
    afternoon: ['在吧台做咖啡', '在擦杯子、整理豆子', '在给客人冲手冲'],
    evening: ['在吧台擦杯子', '在收拾吧台，准备打烊'],
    night: ['在收拾吧台，准备打烊', '在擦杯子、清点豆子'],
  } },
  { key: 'booth', re: /(卡座|座位区)/, list: {
    morning: ['坐在卡座上看窗外', '在卡座擦桌子'],
    noon: ['坐在卡座上刷手机', '在卡座吃午饭'],
    afternoon: ['坐在卡座上看书', '坐在卡座上刷手机'],
    evening: ['坐在卡座上看书', '在卡座等人'],
    night: ['坐在卡座上看书', '在卡座等消息'],
  } },
  { key: 'office', re: /(办公|公司|工位|会议室|写字楼)/, list: {
    morning: ['在工位整理今天的资料', '在开早会', '在泡咖啡'],
    noon: ['在吃午饭', '在工位摸鱼刷手机'],
    afternoon: ['在工位处理文件', '在开会', '在整理资料'],
    evening: ['在加班整理文件', '刚下班，在收拾东西'],
    night: ['在收拾东西准备下班', '在收尾今天的事'],
  } },
  { key: 'shop', re: /(服装店|商场|超市|逛街|试衣间)/, list: {
    morning: ['在挑衣服', '在逛超市'],
    noon: ['在逛街', '在试衣服'],
    afternoon: ['在挑衣服', '在逛街', '在试衣服'],
    evening: ['在逛街', '在挑衣服'],
    night: ['在逛便利店', '在挑衣服'],
  } },
  { key: 'record', re: /(唱片|音像|书店|图书馆)/, list: {
    morning: ['在翻唱片', '在整理唱片架'],
    noon: ['在翻唱片', '在听歌'],
    afternoon: ['在翻唱片', '在听歌', '在看书'],
    evening: ['在翻唱片', '在听歌'],
    night: ['在翻唱片', '在听歌'],
  } },
  { key: 'park', re: /(公园|江边|河边|海边|湖边|广场|操场)/, list: {
    morning: ['在散步', '在路边等车'],
    noon: ['在散步', '坐在长椅上看风景'],
    afternoon: ['在散步', '坐在长椅上看风景', '在吹风'],
    evening: ['在散步吹风', '坐在长椅上看风景'],
    night: ['在散步吹风', '在回家的路上'],
  } },
  { key: 'cemetery', re: /(墓园|墓地|陵园|公墓)/, list: {
    morning: ['在墓园里慢慢走', '站在碑前发呆', '在放一束花'],
    noon: ['在墓园里慢慢走', '站在碑前发呆'],
    afternoon: ['在墓园里慢慢走', '站在碑前发呆', '在放一束花'],
    evening: ['在墓园里慢慢走', '站在碑前发呆'],
    night: ['在墓园里慢慢走', '站在碑前发呆'],
  } },
  { key: 'restaurant', re: /(餐厅|饭店|食堂|小吃|火锅|烧烤)/, list: {
    morning: ['在吃早饭', '在点单'],
    noon: ['在吃午饭', '在点菜'],
    afternoon: ['在喝下午茶', '在吃点心'],
    evening: ['在吃晚饭', '在点菜'],
    night: ['在吃夜宵', '在结账'],
  } },
  { key: 'transit', re: /(地铁|车站|公交|路上|车里|高铁|机场|出租车)/, list: {
    morning: ['在等车', '在车上刷手机'],
    noon: ['在等车', '在车上刷手机'],
    afternoon: ['在等车', '在车上刷手机'],
    evening: ['在等车', '在回家的路上'],
    night: ['在回家的路上', '在等末班车'],
  } },
];

const ACTIVITY_BY_CAT = {
  home: {
    morning: ['刚起床，在收拾房间', '在厨房弄早饭', '在换衣服'],
    noon: ['在做午饭', '窝在沙发上刷手机', '在收拾餐桌'],
    afternoon: ['在整理房间', '窝在沙发上看剧', '在阳台晒太阳'],
    evening: ['在准备晚饭', '刚洗完澡，在擦头发', '窝在沙发上看剧'],
    night: ['在洗漱准备睡觉', '关灯了，躺在床上刷手机', '已经睡着了'],
  },
  work: {
    morning: ['在工位整理今天的资料', '在开早会', '在泡咖啡'],
    noon: ['在吃午饭', '在工位摸鱼刷手机'],
    afternoon: ['在工位处理文件', '在开会', '在整理资料'],
    evening: ['在加班整理文件', '刚下班，在收拾东西'],
    night: ['在收拾东西准备下班', '在收尾今天的事'],
  },
  out: {
    morning: ['在买早饭', '在路边等车', '在散步'],
    noon: ['在找地方吃午饭', '在逛街'],
    afternoon: ['在逛街', '在咖啡店坐着看书', '在公园散步'],
    evening: ['在外面吃饭', '在散步吹风', '在回家的路上'],
    night: ['在回家的路上', '在楼下便利店买东西'],
  },
};

/* 明显不属于该场景的动作关键词：命中就说明动作和场景对不上 */
const FOREIGN = {
  bedroom: /(咖啡|吧台|卡座|工位|办公室|公司|开会|客户|上班|加班|逛街|商场|超市|地铁|公交|车站|公园|江边|海边|墓园|餐厅|饭店|厨房|阳台|路上)/,
  living: /(工位|办公室|公司|开会|客户|上班|加班|咖啡|吧台|卡座|墓园|地铁|公交|车站|厨房|阳台)/,
  kitchen: /(工位|办公室|公司|开会|客户|上班|加班|逛街|商场|超市|地铁|公园|墓园|卧室|床上|被窝)/,
  bath: /(工位|办公室|开会|逛街|商场|超市|地铁|公园|墓园|咖啡|吧台|厨房)/,
  balcony: /(工位|办公室|开会|逛街|商场|超市|地铁|公园|墓园|咖啡|吧台|厨房)/,
  cafe: /(卧室|床上|被窝|睡衣|工位|办公室|公司|开会|客户|逛街|商场|超市|地铁|公园|墓园|厨房)/,
  booth: /(卧室|床上|被窝|睡衣|工位|办公室|公司|开会|客户|逛街|商场|超市|地铁|公园|墓园|厨房)/,
  office: /(卧室|床上|被窝|睡衣|沙发|逛街|商场|超市|公园|散步|墓园|咖啡|吧台|卡座|厨房)/,
  shop: /(卧室|床上|被窝|睡衣|工位|办公室|开会|上班|墓园|咖啡|吧台|卡座|厨房)/,
  record: /(卧室|床上|被窝|睡衣|工位|办公室|开会|上班|墓园|咖啡|吧台|卡座|厨房|逛街|商场|超市)/,
  park: /(卧室|床上|被窝|睡衣|工位|办公室|开会|上班|咖啡|吧台|卡座|墓园|厨房|商场|超市)/,
  cemetery: /(咖啡|吧台|卡座|办公室|工位|开会|卧室|床上|被窝|睡衣|逛街|商场|超市|厨房|阳台|上班)/,
  restaurant: /(卧室|床上|被窝|睡衣|工位|办公室|开会|墓园|咖啡|吧台|卡座|厨房|阳台)/,
  transit: /(卧室|床上|被窝|睡衣|工位|办公室|开会|墓园|咖啡|吧台|卡座|厨房|阳台|逛街|商场|超市)/,
  home: /(咖啡店|咖啡厅|吧台|工位|办公室|公司|开会|客户|上班|加班|逛街|商场|超市|地铁|公交|车站|公园|江边|海边|墓园|餐厅|饭店|路上|出差|机场)/,
  work: /(卧室|床上|被窝|睡衣|沙发|逛街|商场|超市|公园|散步|墓园|回家路上|海边|江边)/,
  out: /(卧室|床上|被窝|睡衣|工位|办公室|开会|上班)/,
};

/* 家务类动作只可能发生在家里（卧室/客厅/厨房/阳台/浴室） */
const HOME_CHORE = /(换灯泡|布置新|装修|打扫|拖地|洗碗|做饭|煮饭|洗衣|晾衣服|收拾房间|铺床|擦桌子|浇花)/;
const HOME_KINDS = ['bedroom', 'living', 'kitchen', 'bath', 'balcony', 'home'];

function daypartKey(hour) {
  const h = ((Number(hour) || 0) % 24 + 24) % 24;
  if (h < 5) return 'night';
  if (h < 11) return 'morning';
  if (h < 14) return 'noon';
  if (h < 18) return 'afternoon';
  if (h < 23) return 'evening';
  return 'night';
}

function sceneKindOf(location, scenes) {
  const loc = String(location || '').trim();
  if (!loc) return '';
  for (const r of ACTIVITY_RULES) if (r.re.test(loc)) return r.key;
  const list = Array.isArray(scenes) ? scenes : [];
  const sc = list.find(s => s && s.name === loc) || list.find(s => s && s.name && (s.name.includes(loc) || loc.includes(s.name)));
  if (sc && (sc.category === 'home' || sc.category === 'work' || sc.category === 'out')) return sc.category;
  return 'out';
}

function activityCandidates(location, opts = {}) {
  const loc = String(location || '').trim();
  const dp = daypartKey(opts.hour);
  const kind = sceneKindOf(loc, opts.scenes);
  const rule = ACTIVITY_RULES.find(r => r.key === kind);
  if (rule) return (rule.list[dp] || rule.list.afternoon || []).slice();
  const cat = (kind === 'home' || kind === 'work' || kind === 'out') ? kind : 'out';
  const table = ACTIVITY_BY_CAT[cat] || ACTIVITY_BY_CAT.out;
  return (table[dp] || table.afternoon || []).slice();
}

function pickActivity(list, exclude) {
  const arr = (list || []).filter(x => x && x !== exclude);
  const pool = arr.length ? arr : (list || []);
  if (!pool.length) return '';
  return pool[Math.floor(Math.random() * pool.length)];
}

function sceneActivityFor(location, opts = {}) {
  return pickActivity(activityCandidates(location, opts), opts.exclude || '');
}

function activityFitsScene(activity, location, scenes) {
  const a = String(activity || '').trim();
  if (!a) return false;
  const kind = sceneKindOf(location, scenes);
  if (!kind) return true;
  const re = FOREIGN[kind];
  if (re && re.test(a)) return false;
  if (!HOME_KINDS.includes(kind) && HOME_CHORE.test(a)) return false;
  return true;
}

module.exports = { daypartKey, sceneKindOf, activityCandidates, pickActivity, sceneActivityFor, activityFitsScene, ACTIVITY_RULES, ACTIVITY_BY_CAT, FOREIGN, HOME_CHORE };
