/**
 * 酒馆战棋 Power.log（GameState. 流）实测 Tag 常量表。
 *
 * 依据本地真实战棋日志（Build 258741）核对固化；换赛季时只需在此补齐新增机制 Tag/CardID 映射。
 */

export const BG_SOLO_GAME_TYPES = new Set([
  'GT_BATTLEGROUNDS',
  'GT_BATTLEGROUNDS_FRIENDLY',
  'GT_BATTLEGROUNDS_AI_VS_AI',
]);

export const CONSTRUCTED_GAME_TYPES = new Set([
  'GT_RANKED',
  'GT_CASUAL',
  'GT_ARENA',
  'GT_UNDERGROUND_ARENA',
  'GT_VS_FRIEND',
  'GT_VS_AI',
  'GT_TAVERNBRAWL',
  'GT_FSG_BRAWL',
  'GT_FSG_BRAWL_1P_VS_AI',
  'GT_FSG_BRAWL_2P_COOP',
  'GT_FSG_BRAWL_VS_FRIEND',
]);

export const UNSUPPORTED_GAME_TYPES = new Set([
  'GT_BATTLEGROUNDS_DUO',
  'GT_BATTLEGROUNDS_DUO_VS_AI',
  'GT_BATTLEGROUNDS_DUO_FRIENDLY',
  'GT_BATTLEGROUNDS_DUO_AI_VS_AI',
  'GT_MERCENARIES_PVE',
  'GT_MERCENARIES_PVP',
  'GT_MERCENARIES_PVE_COOP',
  'GT_MERCENARIES_FRIENDLY',
]);

/** 开局可用随从种族池标签（tag=BACON_SUBSET_* value=1）。 */
export const BACON_SUBSET_TO_TRIBE: Record<string, string> = {
  BACON_SUBSET_BEAST: '野兽',
  BACON_SUBSET_DEMON: '恶魔',
  BACON_SUBSET_DRAGON: '龙',
  BACON_SUBSET_ELEMENTALS: '元素',
  BACON_SUBSET_MECH: '机械',
  BACON_SUBSET_MURLOC: '鱼人',
  BACON_SUBSET_NAGA: '纳迦',
  BACON_SUBSET_PIRATE: '海盗',
  BACON_SUBSET_QUILBOAR: '野猪人',
  BACON_SUBSET_UNDEAD: '亡灵',
};

export const CARDRACE_TO_ZH: Record<string, string> = {
  ALL: '全部',
  BEAST: '野兽',
  DEMON: '恶魔',
  DRAGON: '龙',
  ELEMENTAL: '元素',
  MECHANICAL: '机械',
  MURLOC: '鱼人',
  NAGA: '纳迦',
  PIRATE: '海盗',
  QUILBOAR: '野猪人',
  UNDEAD: '亡灵',
  ABERRATION: '畸变怪',
  TOTEM: '图腾',
};

export const BG_KEYWORD_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['TAUNT', '嘲讽'],
  ['DIVINE_SHIELD', '圣盾'],
  ['REBORN', '复生'],
  ['POISONOUS', '剧毒'],
  ['VENOMOUS', '烈毒'],
  ['MEGA_WINDFURY', '超级风怒'],
  ['WINDFURY', '风怒'],
  ['MAGNETIC', '磁力'],
  ['STEALTH', '潜行'],
  ['DEATHRATTLE', '亡语'],
  ['AURA', '光环'],
];

/** 升本按钮 CardID（例如 TB_BaconShopTechUp02_Button）。 */
export const TECH_UP_BUTTON_RE = /^TB_BaconShopTechUp\d+_Button/i;

/** 鲍勃与战棋虚拟控制英雄，不作为交战对手写入历史。 */
export const BOB_OR_PLACEHOLDER_HERO_RE = /^(?:TB_BaconShopBob|TB_BaconShop_HERO_PH|TB_BaconShop_HERO_KelThuzad)/i;

/** 选英雄弹窗或三连发现来源识别。 */
export const TRIPLE_CHOICE_SOURCE_RE = /TB_BaconShop_Triples/i;

export const MECHANIC_CHOICE_SOURCE_RE = /(?:Trinket|Quest|Anomaly|Prize|Darkmoon|BlackMarket|Timewarp|Buddy)/i;

export const BG_MECHANIC_CARD_TYPES = new Set([
  'BATTLEGROUND_TRINKET',
  'BATTLEGROUND_ANOMALY',
  'BATTLEGROUND_QUEST_REWARD',
  'BATTLEGROUND_HERO_BUDDY',
]);

/** 将日志 GameEntity.TURN（招募奇数、战斗偶数）折算为战棋第几回合（1 起）。 */
export function bgRoundFromGameTurn(gameTurn: number): number {
  if (!Number.isFinite(gameTurn) || gameTurn <= 0) return 0;
  return Math.max(1, Math.floor((gameTurn + 1) / 2));
}
