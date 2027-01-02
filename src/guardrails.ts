/**
 * 跨模式软护栏文案、同步状态前缀与模式切换/恢复事件正文模板（规格书 §3.2 & §3.4）。
 */

export const GUARDRAIL_TEXT = {
  bg_tool_in_constructed: '当前处于【传统对战】模式，酒馆战棋专用工具无有效数据；如需核查对局状态，请改用传统对战查询工具。',
  constructed_tool_in_bg: '当前处于【酒馆战棋】模式，传统对战查询工具无有效数据；如需查看战棋实时场面，请调用 hs_bg_get_board。',
  tool_in_idle_or_unsupported: '当前未处于支持解析的炉石对局中（大厅待机或未支持模式），无实时战局数据。',
  opponent_not_met: '本局尚未与该对手交战，无历史阵容记录。',
  card_not_found: '本地卡库未收录「{query}」的词条描述，无法确认其具体效果。',
  sync_partial_prefix: '【同步提示：当前为重连恢复状态，实时场面准确，但存在以下历史缺口：{historyGapsJoined}】\n',
  sync_degraded_reply: '当前日志缺少完整开局记录，处于降级状态，无法提供可靠的实时面板数据；待下一局开始后将自动恢复。',
  stale_log_prefix: '【时效提示：距离最近一次游戏日志更新已过去 {elapsedSec} 秒，期间可能存在断线或停顿，以下为最后一次同步到的局面快照】\n',
} as const;

export function formatCardNotFound(query: string): string {
  return GUARDRAIL_TEXT.card_not_found.replace('{query}', query);
}

export function formatSyncPartialPrefix(historyGaps: readonly string[]): string {
  const joined = historyGaps.length ? historyGaps.join('；') : '重连前部分历史未采集';
  return GUARDRAIL_TEXT.sync_partial_prefix.replace('{historyGapsJoined}', joined);
}

export function formatStaleLogPrefix(elapsedSec: number): string {
  return GUARDRAIL_TEXT.stale_log_prefix.replace('{elapsedSec}', String(Math.max(1, Math.round(elapsedSec))));
}

export function renderBgStartAnchor(opts: {
  heroes: readonly string[];
  lockedHeroes?: readonly string[];
  tribes: readonly string[];
  globalRulesText?: string;
}): string {
  const hasSkills = opts.heroes.some((h) => h.includes('技能「'));
  const locked = opts.lockedHeroes ?? [];
  let heroesBlock: string;
  if (!locked.length) {
    heroesBlock = !opts.heroes.length
      ? '候选英雄：待读取。'
      : hasSkills
        ? `候选英雄：\n${opts.heroes.map((h) => `- ${h}`).join('\n')}`
        : `候选英雄：${opts.heroes.join('、')}。`;
  } else if (!opts.heroes.length) {
    heroesBlock = `候选英雄（日志均标为未解锁，请以游戏界面为准）：${locked.join('、')}。`;
  } else {
    const openBlock = hasSkills
      ? `可选英雄（仅限以下可选，请只从中推荐）：\n${opts.heroes.map((h) => `- ${h}`).join('\n')}`
      : `可选英雄（仅限以下可选，请只从中推荐）：${opts.heroes.join('、')}。`;
    heroesBlock = `${openBlock}\n未解锁英雄（需战棋通行证，本局无法选择，请勿推荐）：${locked.join('、')}。`;
  }
  const tribesSentence = opts.tribes.length >= 5
    ? `本局种族：${opts.tribes.join('、')}。`
    : opts.tribes.length > 0
      ? `目前已读出种族：${opts.tribes.join('、')}（完整 5 个可用种族待第 1 回合刷出后补全）。`
      : '本局种族：待第 1 回合读取。';
  const rules = opts.globalRulesText ? `\n${opts.globalRulesText}` : '';
  return `【模式切换：酒馆战棋】本局为 8 人自走棋（看不到未交手对手的实时阵容、排行榜连胜/三连明细与精确胜率模拟）。\n选英雄阶段开始。${heroesBlock}\n${tribesSentence}${rules}`.trim();
}

export function renderConstructedStartAnchor(originalStartText: string): string {
  return `【模式切换：传统对战】本局为双人卡牌对战（看不到对手暗牌与未抽牌序）。\n${originalStartText}`.trim();
}

export function renderMidAttachAnchor(modeName: string, turn: number, phaseName: string): string {
  return `【模式切换：${modeName}（中途接入）】扩展在对局中途启动，已通过本局历史日志静默重建当前战局与历史记录。当前第 ${turn} 回合（${phaseName}）。`;
}

export function renderReconnectWithHistoryAnchor(historyGaps: readonly string[]): string {
  const joined = historyGaps.length ? historyGaps.join('；') : '断线期间记录存在缺口';
  return `【状态同步：断线重连】检测到对局断线重连，己方场面、手牌、商店与赛季机制已按服务器最新状态重建。已知信息缺口：${joined}。`;
}

export function renderClientRestartReconnectAnchor(modeName: string, turn: number): string {
  return `【状态同步：客户端重启重连】检测到重新连入进行中的【${modeName}】对局（当前第 ${turn} 回合），当前实时场面已同步；重连前的历史交战与已出牌记录未采集。`;
}

export function renderUnsupportedModeAnchor(): string {
  return '【模式提示：未支持模式】检测到当前进入的不是传统对战或酒馆战棋单人模式，已暂停实时战局解析。';
}

export function renderDegradedAnchor(): string {
  return '【状态提示：日志不完整】扩展在对局中途启动，但当前日志缺少完整开局记录，暂时无法可靠解析本局场面与模式；将在下一局开始时自动恢复完整同步。';
}
