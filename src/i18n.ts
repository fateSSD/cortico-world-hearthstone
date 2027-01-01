/**
 * 界面文案。简体中文以外的语言一律给英文(与框架的约定一致:DescribeText 只分 zh / en)。
 */
export interface HearthstoneText {
  label: string;
  lamp: {
    log: string;
    noLog: string;
    mode: string;
    quiet: string;
    normal: string;
  };
  promptTitle: string;
  promptDescription: string;
  varStatus: string;
  varGame: string;
  varMode: string;
  notInGame: string;
  modeQuiet: string;
  modeNormal: string;
}

const ZH: HearthstoneText = {
  label: '炉石陪打',
  lamp: {
    log: '对局日志',
    noLog: '没找到 Power.log——要么没开炉石日志,要么安装目录填错了',
    mode: '解说',
    quiet: '安静模式（抑制常规回合与部分告警；开局、结算、中途恢复与日志停写仍可能提醒）',
    normal: '该开口时自己开口',
  },
  promptTitle: '炉石陪打',
  promptDescription: '怎么看对局、什么时候开口、哪些事只说事实不做判断。',
  varStatus: '日志连接状态一句话',
  varGame: '当前这局的局面摘要;不在局中时是一句说明',
  varMode: '现在是自动解说还是安静模式',
  notInGame: '现在不在局中。',
  modeQuiet: '安静模式:抑制常规回合解说和部分告警，开局、结算、中途恢复与日志停写仍可能提醒；其余等你问再答。',
  modeNormal: '解说模式:该开口时自己开口。',
};

const EN: HearthstoneText = {
  label: 'Hearthstone Companion',
  lamp: {
    log: 'Game log',
    noLog: 'Power.log not found — the game log is off, or the install folder is wrong',
    mode: 'Commentary',
    quiet: 'Quiet mode (suppresses routine turns/alerts; start, end, recovery & log-stall notices may still fire)',
    normal: 'Speaks up on its own',
  },
  promptTitle: 'Hearthstone companion',
  promptDescription: 'How to read matches, when to speak up, and what to state as fact rather than judgement.',
  varStatus: 'One line on the log connection',
  varGame: 'The current match summary; a note when no match is running',
  varMode: 'Whether full commentary or quiet mode is active',
  notInGame: 'No match is running right now.',
  modeQuiet: 'Quiet: suppresses routine turn commentary and some alerts; start, end, mid-game recovery, and log-stall notices may still fire.',
  modeNormal: 'Commentary: speak up when something happens.',
};

const CLASSES: Record<string, string> = {
  德鲁伊: 'Druid', 猎人: 'Hunter', 法师: 'Mage', 圣骑士: 'Paladin', 牧师: 'Priest', 潜行者: 'Rogue',
  萨满: 'Shaman', 术士: 'Warlock', 战士: 'Warrior', 恶魔猎手: 'Demon Hunter', 死亡骑士: 'Death Knight', 中立: 'Neutral',
};
export function panelClass(cls: string, en: boolean): string {
  return en && Object.hasOwn(CLASSES, cls) ? CLASSES[cls] : cls;
}

export const BG_PHASE_EN = {
  HERO_SELECT: 'Hero selection', RECRUIT: 'Recruit', COMBAT: 'Combat', GAME_OVER: 'Game over',
};

const TRIBES: Record<string, string> = {
  野兽: 'Beast', 恶魔: 'Demon', 龙: 'Dragon', 元素: 'Elemental', 机械: 'Mech', 鱼人: 'Murloc',
  纳迦: 'Naga', 海盗: 'Pirate', 野猪人: 'Quilboar', 亡灵: 'Undead', 全部: 'All',
};
export function tribeEn(tribe: string): string {
  return Object.hasOwn(TRIBES, tribe) ? TRIBES[tribe] : tribe;
}

const SLOT_STATUS: Record<string, string> = {
  已装备: 'Equipped', 已激活: 'Active', 已在场: 'On board', 未解锁: 'Locked', 已完成: 'Complete',
  进行中: 'In progress', 已就绪: 'Ready', 已结束: 'Ended', 本回合开启: 'Opens this turn',
};
export function slotStatusEn(status: string): string {
  if (Object.hasOwn(SLOT_STATUS, status)) return SLOT_STATUS[status];
  const stats = /^身材 (\d+\/\d+) · (.+)$/.exec(status);
  if (stats) return `Stats ${stats[1]} · ${slotStatusEn(stats[2])}`;
  return status.replace(/^解锁需 (\d+) 金币$/, 'Unlock for $1 gold')
    .replace(/^进度 (\d+\/\d+)$/, 'Progress $1').replace(/^剩余 (\d+)$/, 'Remaining $1')
    .replace(/^进行中（扭曲币 (\d+)）$/, 'In progress ($1 Timewarped Coins)')
    .replace(/^还剩 (\d+) 回合$/, 'Turns left $1');
}

export function hearthstoneText(language?: string): HearthstoneText {
  return language === 'zh' ? ZH : EN;
}
