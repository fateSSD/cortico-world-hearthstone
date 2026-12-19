/**
 * 脱敏的 2026-12-19 学习测试回放（基于真实对局结构，不含真实 BattleTag/账号）。
 *
 * - 本地玩家 PLAYER_ID=2 圣骑士（我方乙#2222），对手 PLAYER_ID=1 战士（对手甲#1111）。
 * - 早期第 6 回合已打出过一张 投身战争(实体 64)；另一张同名 投身战争(实体 49, 9费)一直在手。
 * - 第 16 回合我方 9 费：真实动作是 坚韧的托雷斯(59) + 飞龙机动(117) + 时序幼龙(153) 攻击 钢铁魔像(158)。
 * - 第 17 回合对手打出一张牌后认输（CONCEDED，不是正常结算）。
 * - 所有日志行带真实顺序的时间戳：T16 动作 15:33:56~58，便于与播报 15:33:54 做先后对照。
 * - 只用于测试；没有真实玩家昵称/账号/聊天内容。
 */
const line = (ts, body) => `D ${ts} GameState.DebugPrintPower() - ${body}`;
const gameLine = (ts, body) => `D ${ts} GameState.DebugPrintGame() - ${body}`;

export const REPLAY_LINES = [
  line('15:18:00.0000000', 'CREATE_GAME'),
  gameLine('15:18:00.0000000', 'GameType=GT_RANKED'),
  gameLine('15:18:00.0000000', 'FormatType=FT_STANDARD'),
  gameLine('15:18:00.0000000', 'PlayerID=1, PlayerName=对手甲#1111'),
  gameLine('15:18:00.0000000', 'PlayerID=2, PlayerName=我方乙#2222'),
  line('15:18:00.0000001', '    GameEntity EntityID=1'),
  line('15:18:00.0000001', '        tag=STATE value=RUNNING'),
  line('15:18:00.0000001', '        tag=TURN value=1'),
  line('15:18:00.0000001', '        tag=CURRENT_PLAYER value=1'),
  line('15:18:00.0000001', '    Player EntityID=2 PlayerID=1'),
  line('15:18:00.0000001', '        tag=PLAYER_ID value=1'),
  line('15:18:00.0000001', '        tag=HERO_ENTITY value=68'),
  line('15:18:00.0000001', '    Player EntityID=3 PlayerID=2'),
  line('15:18:00.0000001', '        tag=PLAYER_ID value=2'),
  line('15:18:00.0000001', '        tag=HERO_ENTITY value=70'),
  line('15:18:00.0000002', 'FULL_ENTITY - Creating ID=68 CardID=HERO_01w'),
  line('15:18:00.0000002', '    tag=CARDTYPE value=HERO'),
  line('15:18:00.0000002', '    tag=CLASS value=WARRIOR'),
  line('15:18:00.0000002', '    tag=HEALTH value=30'),
  line('15:18:00.0000002', '    tag=DAMAGE value=24'),
  line('15:18:00.0000002', '    tag=ZONE value=PLAY'),
  line('15:18:00.0000002', '    tag=CONTROLLER value=1'),
  line('15:18:00.0000002', 'FULL_ENTITY - Creating ID=70 CardID=HERO_04'),
  line('15:18:00.0000002', '    tag=CARDTYPE value=HERO'),
  line('15:18:00.0000002', '    tag=CLASS value=PALADIN'),
  line('15:18:00.0000002', '    tag=HEALTH value=30'),
  line('15:18:00.0000002', '    tag=DAMAGE value=15'),
  line('15:18:00.0000002', '    tag=ZONE value=PLAY'),
  line('15:18:00.0000002', '    tag=CONTROLLER value=2'),
  line('15:18:00.0000003', 'TAG_CHANGE Entity=2 tag=FIRST_PLAYER value=1'),
  line('15:18:00.0000003', 'TAG_CHANGE Entity=对手甲#1111 tag=CURRENT_PLAYER value=1'),

  // 第 6 回合：早先那张同名 投身战争(id=64)已用掉
  line('15:20:00.0000000', 'TAG_CHANGE Entity=GameEntity tag=TURN value=6'),
  line('15:20:00.0000000', 'TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1'),
  line('15:20:00.0000000', 'FULL_ENTITY - Creating ID=64 CardID=BE_142'),
  line('15:20:00.0000000', '    tag=CARDTYPE value=SPELL'),
  line('15:20:00.0000000', '    tag=COST value=3'),
  line('15:20:00.0000000', '    tag=ZONE value=HAND'),
  line('15:20:00.0000000', '    tag=CONTROLLER value=2'),
  line('15:20:00.1000000', 'BLOCK_START BlockType=PLAY Entity=[entityName=投身战争 id=64 zone=HAND zonePos=2 cardId=BE_142 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 '),
  line('15:20:00.1000000', '    TAG_CHANGE Entity=[entityName=投身战争 id=64 zone=HAND zonePos=2 cardId=BE_142 player=2] tag=ZONE value=PLAY'),
  line('15:20:00.1000000', 'BLOCK_END'),

  // 另一张同名 投身战争(id=49, 9费)一直在手
  line('15:28:00.0000000', 'FULL_ENTITY - Creating ID=49 CardID=BE_142'),
  line('15:28:00.0000000', '    tag=CARDTYPE value=SPELL'),
  line('15:28:00.0000000', '    tag=COST value=9'),
  line('15:28:00.0000000', '    tag=ZONE value=HAND'),
  line('15:28:00.0000000', '    tag=CONTROLLER value=2'),
  line('15:28:00.3000000', 'TAG_CHANGE Entity=[entityName=投身战争 id=49 zone=DECK zonePos=1 cardId=BE_142 player=2] tag=ZONE value=HAND'),

  // 第 14 回合：挂了光环（也进 SECRET 区但不是奥秘）
  line('15:31:00.0000000', 'TAG_CHANGE Entity=GameEntity tag=TURN value=14'),
  line('15:31:00.0000000', 'TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1'),
  line('15:31:00.0000000', 'FULL_ENTITY - Creating ID=39 CardID=TIME_700'),
  line('15:31:00.0000000', '    tag=CARDTYPE value=SPELL'),
  line('15:31:00.0000000', '    tag=ZONE value=HAND'),
  line('15:31:00.0000000', '    tag=CONTROLLER value=2'),
  line('15:31:00.1000000', 'BLOCK_START BlockType=PLAY Entity=[entityName=时序光环 id=39 zone=HAND zonePos=1 cardId=TIME_700 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 '),
  line('15:31:00.1000000', '    TAG_CHANGE Entity=[entityName=时序光环 id=39 zone=HAND zonePos=1 cardId=TIME_700 player=2] tag=ZONE value=SECRET'),
  line('15:31:00.1000000', 'BLOCK_END'),
  line('15:31:00.2000000', 'FULL_ENTITY - Creating ID=55 CardID=END_011'),
  line('15:31:00.2000000', '    tag=CARDTYPE value=SPELL'),
  line('15:31:00.2000000', '    tag=ZONE value=HAND'),
  line('15:31:00.2000000', '    tag=CONTROLLER value=2'),
  line('15:31:00.3000000', 'BLOCK_START BlockType=PLAY Entity=[entityName=加速光环 id=55 zone=HAND zonePos=1 cardId=END_011 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 '),
  line('15:31:00.3000000', '    TAG_CHANGE Entity=[entityName=加速光环 id=55 zone=HAND zonePos=1 cardId=END_011 player=2] tag=ZONE value=SECRET'),
  line('15:31:00.3000000', 'BLOCK_END'),

  // 第 15 回合：对手动作
  line('15:32:30.0000000', 'TAG_CHANGE Entity=GameEntity tag=TURN value=15'),
  line('15:32:30.0000000', 'TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1'),
  line('15:32:30.1000000', 'FULL_ENTITY - Creating ID=180 CardID='),
  line('15:32:30.1000000', '    tag=CARDTYPE value=SPELL'),
  line('15:32:30.1000000', '    tag=ZONE value=HAND'),
  line('15:32:30.1000000', '    tag=CONTROLLER value=1'),
  line('15:32:30.1000000', 'TAG_CHANGE Entity=[entityName=灼热裂隙 id=180 zone=HAND zonePos=1 cardId= player=1] tag=ZONE value=PLAY'),
  line('15:32:30.2000000', 'FULL_ENTITY - Creating ID=181 CardID='),
  line('15:32:30.2000000', '    tag=CARDTYPE value=SPELL'),
  line('15:32:30.2000000', '    tag=ZONE value=HAND'),
  line('15:32:30.2000000', '    tag=CONTROLLER value=1'),
  line('15:32:30.3000000', 'TAG_CHANGE Entity=[entityName=起源熔炉 id=181 zone=HAND zonePos=1 cardId= player=1] tag=ZONE value=PLAY'),

  // 第 16 回合：我方 9 费；手牌：投身战争(49,9费)、坚韧的托雷斯(59,5费)、飞龙机动(117,4费)
  line('15:33:40.0000000', 'TAG_CHANGE Entity=GameEntity tag=TURN value=16'),
  line('15:33:40.0000000', 'TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1'),
  line('15:33:40.0000001', 'TAG_CHANGE Entity=3 tag=RESOURCES value=9'),
  line('15:33:40.0000001', 'TAG_CHANGE Entity=3 tag=RESOURCES_USED value=0'),
  line('15:33:40.0000002', 'TAG_CHANGE Entity=1 tag=CURRENT_PLAYER value=1'),
  line('15:33:40.1000000', 'FULL_ENTITY - Creating ID=59 CardID=EDR_258'),
  line('15:33:40.1000000', '    tag=CARDTYPE value=MINION'),
  line('15:33:40.1000000', '    tag=ATK value=3'),
  line('15:33:40.1000000', '    tag=HEALTH value=4'),
  line('15:33:40.1000000', '    tag=ZONE value=HAND'),
  line('15:33:40.1000000', '    tag=CONTROLLER value=2'),
  line('15:33:40.1100000', 'TAG_CHANGE Entity=[entityName=坚韧的托雷斯 id=59 zone=HAND zonePos=2 cardId=EDR_258 player=2] tag=COST value=5'),
  line('15:33:40.2000000', 'FULL_ENTITY - Creating ID=117 CardID=CATA_479'),
  line('15:33:40.2000000', '    tag=CARDTYPE value=SPELL'),
  line('15:33:40.2000000', '    tag=ZONE value=HAND'),
  line('15:33:40.2000000', '    tag=CONTROLLER value=2'),
  line('15:33:40.2100000', 'TAG_CHANGE Entity=[entityName=飞龙机动 id=117 zone=HAND zonePos=1 cardId=CATA_479 player=2] tag=COST value=4'),
  // 我方场面：时序幼龙(153,4/4)
  line('15:33:40.3000000', 'FULL_ENTITY - Creating ID=153 CardID=TIME_700t'),
  line('15:33:40.3000000', '    tag=CARDTYPE value=MINION'),
  line('15:33:40.3000000', '    tag=ATK value=4'),
  line('15:33:40.3000000', '    tag=HEALTH value=4'),
  line('15:33:40.3000000', '    tag=ZONE value=PLAY'),
  line('15:33:40.3000000', '    tag=CONTROLLER value=2'),
  // 对手场面：钢铁魔像(158,6/6 嘲讽)
  line('15:33:40.4000000', 'FULL_ENTITY - Creating ID=158 CardID=BE_561t'),
  line('15:33:40.4000000', '    tag=CARDTYPE value=MINION'),
  line('15:33:40.4000000', '    tag=ATK value=6'),
  line('15:33:40.4000000', '    tag=HEALTH value=6'),
  line('15:33:40.4000000', '    tag=TAUNT value=1'),
  line('15:33:40.4000000', '    tag=ZONE value=PLAY'),
  line('15:33:40.4000000', '    tag=CONTROLLER value=1'),

  // 实际动作：坚韧的托雷斯 → 飞龙机动 → 时序幼龙 攻击 钢铁魔像
  line('15:33:56.0000000', 'BLOCK_START BlockType=PLAY Entity=[entityName=坚韧的托雷斯 id=59 zone=HAND zonePos=2 cardId=EDR_258 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 '),
  line('15:33:56.0000000', '    TAG_CHANGE Entity=[entityName=坚韧的托雷斯 id=59 zone=HAND zonePos=2 cardId=EDR_258 player=2] tag=ZONE value=PLAY'),
  line('15:33:56.0000000', 'BLOCK_END'),
  line('15:33:57.0000000', 'BLOCK_START BlockType=PLAY Entity=[entityName=飞龙机动 id=117 zone=HAND zonePos=1 cardId=CATA_479 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 '),
  line('15:33:57.0000000', '    TAG_CHANGE Entity=[entityName=飞龙机动 id=117 zone=HAND zonePos=1 cardId=CATA_479 player=2] tag=ZONE value=PLAY'),
  line('15:33:57.0000000', 'BLOCK_END'),
  line('15:33:58.0000000', 'BLOCK_START BlockType=ATTACK Entity=[entityName=时序幼龙 id=153 zone=PLAY zonePos=1 cardId=TIME_700t player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=[entityName=钢铁魔像 id=158 zone=PLAY zonePos=2 cardId=BE_561t player=1] SubOption=-1 '),
  line('15:33:58.0000000', 'BLOCK_END'),

  // 第 17 回合：钢铁魔像随后还击（对手 钢铁魔像 攻击 时序幼龙），随后对手出牌并认输
  line('15:34:00.0000000', 'TAG_CHANGE Entity=GameEntity tag=TURN value=17'),
  line('15:34:00.0000000', 'TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1'),
  line('15:34:00.5000000', 'BLOCK_START BlockType=ATTACK Entity=[entityName=钢铁魔像 id=158 zone=PLAY zonePos=2 cardId=BE_561t player=1] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=[entityName=时序幼龙 id=153 zone=PLAY zonePos=1 cardId=TIME_700t player=2] SubOption=-1 '),
  line('15:34:00.5000000', 'BLOCK_END'),
  line('15:34:01.0000000', 'FULL_ENTITY - Creating ID=170 CardID='),
  line('15:34:01.0000000', '    tag=CARDTYPE value=MINION'),
  line('15:34:01.0000000', '    tag=ZONE value=HAND'),
  line('15:34:01.0000000', '    tag=CONTROLLER value=1'),
  line('15:34:01.1000000', 'TAG_CHANGE Entity=[entityName=时光领主埃博克 id=170 zone=HAND zonePos=1 cardId= player=1] tag=ZONE value=PLAY'),
  line('15:34:01.2000000', 'TAG_CHANGE Entity=对手甲#1111 tag=PLAYSTATE value=CONCEDED'),
  line('15:34:01.2100000', 'TAG_CHANGE Entity=对手甲#1111 tag=PLAYSTATE value=LOST'),
  line('15:34:01.2200000', 'TAG_CHANGE Entity=我方乙#2222 tag=PLAYSTATE value=WON'),
  line('15:34:01.3000000', 'TAG_CHANGE Entity=GameEntity tag=STEP value=FINAL_GAMEOVER'),
  line('15:34:01.3100000', 'TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE'),
];
