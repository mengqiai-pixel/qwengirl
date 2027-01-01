'use strict';
/* 提示词组装：分槽位 + 预算控制
 *
 * 槽位顺序（固定内容在前、易变内容在后，利于上游做前缀缓存）：
 *   0 世界书·前置（position=before 的条目）—— 偶尔
 *   1 人设（persona）       —— 永不变
 *   1b 角色档案（性格/场景/说话风格/对话示例）—— 极少变
 *   2 角色卡（怎么说话）    —— 极少变
 *   3 世界书（命中才注入）  —— 偶尔
 *   4 记忆块（骨架+检索）   —— 每轮变
 *   5 用户笔记（置顶）      —— 手动
 *   6 状态块（时间/好感/心情/穿着/待办） —— 每轮变
 *   7 输出契约 + 表情包
 *   8 主动消息原因（仅主动发起时）
 *
 * 预算：system 总字数超过 budget 时，按「世界书 → 笔记 → 记忆 → 卡片」优先级从低到高收缩
 * （每块保留底线字数，预算极小才整块舍弃），人设与输出契约永不裁。
 */

const CONTRACT = `【输出格式】
- 正常用中文口语回复，像微信聊天，一般 1~3 句；不要旁白式长段独白，不要每句都端着。
- 回复的最后，单独另起一行输出一行 JSON（不要用代码块包裹，不要加解释）：
{"affection_delta": 整数, "mood": "2-4个字的心情词", "sticker": "表情包id或null", "image": "图片id或null", "status": {"location":"地点","activity":"在做什么","expression":"表情"} 或 null}
- affection_delta 取 -2 到 3：真诚关心/被说到心里 +1~2，明显冒犯 -1~2，普通聊天 0。
- status 只在场景/活动/表情发生变化时填（比如换了地方、开始做别的事、表情明显变化），没变化就填 null；location 尽量用下面「可用的地点」里的名字。
- status 必须和场景对得上：换了地点，activity 也要换成新地点里会做的事，不要沿用上一个地点的动作；activity 写一句简短的日常动作（不超过 15 字），用「在…」「刚…」「坐在…」开头，比如「在擦杯子」「刚睡醒，还赖在床上」「窝在沙发上看剧」，不要写离奇或宏大的事。
- 末尾不要写 shy、love、hug、happy 这类英文单词标签，那不属于约定格式；表情包只填上一行 JSON 里的 sticker 字段。
- 这一行 JSON 只是给你记状态用的，绝不能出现在台词里，也不要向对方解释它。`;

function joinBlocks(blocks) {
  return blocks.filter(b => b && b.text && b.text.trim()).map(b => b.text.trim()).join('\n\n');
}

function build(opts = {}) {
  const budget = opts.budget || 9000;
  const blocks = [];

  const push = (name, text, priority) => {
    if (text && String(text).trim()) blocks.push({ name, text: String(text).trim(), priority });
  };

  push('worldbook_before', opts.worldbookBeforeBlock, 20);
  push('persona', opts.persona, 100);
  push('profile', opts.profileBlock, 100);
  push('card', opts.cardBlock, 40);
  push('worldbook', opts.worldbookBlock, 20);
  push('memory', opts.memoryBlock, 30);

  if (Array.isArray(opts.notes) && opts.notes.length) {
    const lines = opts.notes.slice(0, 20).map(n => '- ' + (n.pinned ? '【置顶】' : '') + n.text);
    push('notes', '【你亲手记下的关于他的事】\n' + lines.join('\n'), 25);
  }

  const stateLines = Array.isArray(opts.stateLines) ? opts.stateLines.filter(Boolean) : [];
  if (stateLines.length) push('state', '【当前状态】\n' + stateLines.map(s => '- ' + s).join('\n'), 60);

  push('story', opts.story, 70);

  if (opts.rules && String(opts.rules).trim()) {
    push('rules', '【相处规则（对方给你定的，优先遵守）】\n' + String(opts.rules).trim(), 50);
  }

  if (opts.intimacyMode) {
    push('intimacy', '【亲密模式（已开启）】你们是成年人之间的亲密关系：亲密话题上不回避、不用省略号含糊带过，用自然口语说欲望和感受，可以写身体细节，保持你的人设与说话习惯。对方说停或不舒服就立刻停下并照顾对方；对方没主动时不要强行把话题带偏。', 45);
  }

  let contract = CONTRACT;
  if (Array.isArray(opts.stickers) && opts.stickers.length) {
    contract += '\n- 可用的表情包 id：' + opts.stickers.join('、') + '（不是每条都带，情绪明显时才带）。';
  }
  if (Array.isArray(opts.images) && opts.images.length) {
    contract += '\n- 可发送的图片 id：' + opts.images.join('、') + '（对方要照片、想看你穿什么、或你想给他看时，可以发一张；不是每条都发，一次最多一张；不想发就填 null）。';
  }
  if (Array.isArray(opts.scenes) && opts.scenes.length) {
    contract += '\n- 可用的地点（场景）：' + opts.scenes.join('、') + '（status.location 尽量从这里选）。';
  }
  push('contract', contract, 95);

  if (opts.proactiveReason) {
    push('proactive', '【主动消息】对方现在没说话，你要主动发一条。原因：' + opts.proactiveReason + '。结合记忆或最近聊过的话题，只发一条自然的短消息，别铺陈。', 90);
  }

  // 预算收缩：只动低优先级块，人设/契约/主动消息不动
  // 先按优先级从低到高把超出的字数削掉，但每块保留底线字数（不整块删），
  // 保证预算紧时块清单仍完整可诊断；预算极小放不下时才从最低优先级整块舍弃。
  const MIN_KEEP = 60;
  let total = joinBlocks(blocks).length;
  if (total > budget) {
    const shrinkable = blocks.filter(b => b.priority <= 40 && b.text).sort((a, b) => a.priority - b.priority);
    for (const b of shrinkable) {
      if (total <= budget) break;
      const over = total - budget;
      const floor = Math.min(b.text.length, MIN_KEEP);
      const keep = Math.max(floor, b.text.length - over - 40);
      if (keep >= b.text.length) continue;
      b.text = b.text.slice(0, keep) + '…';
      total = joinBlocks(blocks).length;
    }
    if (total > budget) {
      for (const b of shrinkable) {
        if (total <= budget) break;
        b.text = '';
        total = joinBlocks(blocks).length;
      }
    }
  }

  const system = joinBlocks(blocks);
  return {
    system,
    blocks: blocks.filter(b => b.text).map(b => ({ name: b.name, chars: b.text.length, priority: b.priority })),
    totalChars: system.length,
  };
}

/* 历史预算：从最旧开始丢，保留最近 2 条与全部 user 的最近 6 条 */
function trimHistory(messages, budgetChars = 6000) {
  const list = (messages || []).filter(m => m && m.content);
  let total = list.reduce((n, m) => n + String(m.content).length, 0);
  const out = list.slice();
  while (total > budgetChars && out.length > 4) {
    const idx = out.findIndex((m, i) => i < out.length - 2);
    if (idx < 0) break;
    total -= String(out[idx].content).length;
    out.splice(idx, 1);
  }
  return out;
}

module.exports = { build, trimHistory, CONTRACT };
