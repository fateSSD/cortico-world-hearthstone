import test from 'node:test';
import assert from 'node:assert/strict';
import { BattlegroundsEngine, renderBgBoard, renderBgOpponentHistory } from '../src/bg-engine.ts';
import { formatCatalogEntries, searchCardCatalog } from '../src/card-catalog.ts';
import { GUARDRAIL_TEXT } from '../src/guardrails.ts';

function sampleBgGameLines() {
  return [
    'D 19:12:07.5885666 GameState.DebugPrintPower() - CREATE_GAME',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - FormatType=FT_WILD',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - PlayerID=2, PlayerName=测试玩家#1234',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - PlayerID=10, PlayerName=鲍勃',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     GameEntity EntityID=1',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -         tag=BACON_SUBSET_BEAST value=1',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -         tag=BACON_SUBSET_MURLOC value=1',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -         tag=BACON_SUBSET_PIRATE value=1',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=144115211015832391 lo=99101792]',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
    // 全局规则：畸变实体 + 未知机制实体
    'D 19:12:07.6000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=40 CardID=BG27_Anomaly_100',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_ANOMALY',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    // 选英雄弹窗
    'D 19:12:07.7000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=85 CardID=TB_BaconShop_HERO_72',
    'D 19:12:07.7000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:07.7000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:12:07.7000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=86 CardID=TB_BaconShop_HERO_50',
    'D 19:12:07.7000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:07.7000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:12:07.8000000 GameState.DebugPrintEntityChoices() - id=1 Player=测试玩家#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=1 CountMax=1',
    'D 19:12:07.8000000 GameState.DebugPrintEntityChoices() -   Source=GameEntity',
    'D 19:12:07.8000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=巴罗夫领主 id=85 zone=HAND zonePos=1 cardId=TB_BaconShop_HERO_72 player=2]',
    'D 19:12:07.8000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=苔丝·格雷迈恩 id=86 zone=HAND zonePos=2 cardId=TB_BaconShop_HERO_50 player=2]',
    // 选定英雄并进入第1回合招募
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=[entityName=巴罗夫领主 id=85 zone=HAND zonePos=1 cardId=TB_BaconShop_HERO_72 player=2] tag=ZONE value=PLAY',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=HEALTH value=30',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=ARMOR value=10',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=HERO_ENTITY value=85',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=PLAYER_TECH_LEVEL value=1',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=RESOURCES value=3',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=135 CardID=TB_BaconShop_HP_081',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO_POWER',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=COST value=1',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=301 CardID=TB_BaconShopTechUp02_Button',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=GAME_MODE_BUTTON',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -         tag=COST value=5',
    // 大厅另一对手英雄实体（PlayerID=7）
    'D 19:13:18.1000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=200 CardID=BG22_HERO_000',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -         tag=ZONE value=SETASIDE',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -         tag=PLAYER_ID value=7',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -         tag=PLAYER_TECH_LEVEL value=1',
    'D 19:13:18.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=NEXT_OPPONENT_PLAYER_ID value=7',
    'D 19:13:18.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
    'D 19:13:18.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 19:13:18.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
  ];
}

test('BattlegroundsEngine：选英雄、招募、机制槽位与高频刷店/买卖折叠', () => {
  const bg = new BattlegroundsEngine();
  bg.reset('bg-test-1');
  const events = bg.feed(sampleBgGameLines());

  assert.equal(events.some((e) => e.kind === 'hero_select' && e.trigger === 'flush' && e.senderKey === 'hs_bg:bg-test-1:hero_select'), true);
  assert.equal(events.some((e) => e.kind === 'recruit' && e.senderKey === 'hs_bg:bg-test-1:recruit:t1' && e.deferred === true), true);

  // 注入一个个人任务槽位（未收录 cardId 测试 textMissing）+ 进度微调不发事件
  const progressLines = [
    'D 19:13:20.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=401 CardID=BG_UNKNOWN_QUEST_999',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=SPELL',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=ZONE value=SECRET',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=QUEST_PROGRESS value=1',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=QUEST_PROGRESS_TOTAL value=5',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=401 tag=QUEST_PROGRESS value=2',
    'D 19:13:22.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=401 tag=QUEST_PROGRESS value=3',
  ];
  const progEvents = bg.feed(progressLines);
  assert.equal(progEvents.some((e) => e.kind === 'mechanic_milestone'), false, '进度微调不该发里程碑事件');

  // 模拟同一回合内高频刷店/买卖 6 次：全部复用同回合 senderKey 且只出 piggyback
  const shopActionEvents = [];
  for (let i = 0; i < 6; i += 1) {
    const eid = 500 + i;
    const res = bg.feed([
      `D 19:13:25.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=${eid} CardID=BG_CFM_315`,
      'D 19:13:25.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
      'D 19:13:25.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
      'D 19:13:25.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
      `D 19:13:25.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=${(i % 3) + 1}`,
      'D 19:13:25.0000000 GameState.DebugPrintPower() -         tag=ATK value=1',
      'D 19:13:25.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=1',
      `D 19:13:25.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=${eid} tag=FROZEN value=${i % 2}`,
    ]);
    shopActionEvents.push(...res);
  }
  assert.ok(shopActionEvents.length > 0);
  for (const ev of shopActionEvents) {
    assert.equal(ev.senderKey, 'hs_bg:bg-test-1:recruit:t1');
    assert.equal(ev.trigger, 'piggyback');
    assert.equal(ev.deferred, true);
  }

  // 任务完成里程碑只触发一次
  const milestoneEvents = bg.feed([
    'D 19:13:30.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=401 tag=QUEST_COMPLETED value=1',
    'D 19:13:31.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=401 tag=QUEST_COMPLETED value=1',
  ]);
  assert.equal(milestoneEvents.filter((e) => e.kind === 'mechanic_milestone').length, 1);

  const snap = bg.snapshot();
  assert.equal(snap.turn, 1);
  assert.equal(snap.tavern.tier, 1);
  assert.equal(snap.tavern.goldCurrent, 3);
  assert.equal(snap.tavern.upgradeCost, 5);
  assert.deepEqual(snap.availableTribes, ['野兽', '鱼人', '海盗']);
  assert.equal(snap.seasonMechanics.personalSlots[0]?.textMissing, true);
  assert.match(renderBgBoard(snap, true), /词条未收录/);
  assert.equal(renderBgOpponentHistory(snap, '巫妖王'), GUARDRAIL_TEXT.opponent_not_met);
});

test('BattlegroundsEngine：开战前截帧不受亡语/衍生污染，结算记录对手阵容与最终排名', () => {
  const bg = new BattlegroundsEngine();
  bg.reset('bg-test-2');
  bg.feed(sampleBgGameLines());

  // 己方随从与对手战斗截帧
  const combatLines = [
    'D 19:14:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=601 CardID=BG_CFM_315',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=ATK value=3',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=4',
    // 进入第1轮战斗（TURN=2, BOARD_VISUAL_STATE=2）
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=2',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=2',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=700 CardID=BG22_HERO_000',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=PLAYER_ID value=7',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=700 tag=BACON_COMBAT_PHASE_HERO value=1',
    // 对手开战原生随从
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=701 CardID=BG32_860',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=ATK value=4',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=5',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -         tag=TAUNT value=1',
    // 首个攻击触发截帧
    'D 19:14:06.0000000 GameState.DebugPrintPower() - BLOCK_START BlockType=ATTACK Entity=601',
    // 攻击之后亡语召唤出来的衍生随从（不应污染开战快照）
    'D 19:14:06.1000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=799 CardID=BG_CFM_315t',
    'D 19:14:06.1000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:14:06.1000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:14:06.1000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:14:06.1000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=2',
    'D 19:14:06.1000000 GameState.DebugPrintPower() -         tag=ATK value=99',
    'D 19:14:06.1000000 GameState.DebugPrintPower() -         tag=HEALTH value=99',
    'D 19:14:06.2000000 GameState.DebugPrintPower() - BLOCK_END',
    // 掉血并切回第2回合招募
    'D 19:14:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=DAMAGE value=5',
    'D 19:14:08.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=3',
    'D 19:14:08.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
  ];
  const cevs = bg.feed(combatLines);
  const combatEv = cevs.find((e) => e.kind === 'combat');
  assert.ok(combatEv, '切回招募时应产生战斗结算事件');
  assert.match(combatEv.text, /负/);
  assert.match(combatEv.text, /5 点伤害/);
  assert.doesNotMatch(combatEv.text, /99\/99/, '亡语衍生随从不得污染对手开战快照');

  const oppHistory = renderBgOpponentHistory(bg.snapshot(), '塔维什');
  assert.match(oppHistory, /浅鳍秘法师/);
  assert.match(oppHistory, /嘲讽/);
  assert.doesNotMatch(oppHistory, /99\/99/);

  // 吃鸡结束排名第1
  const endEvs = bg.feed([
    'D 19:36:15.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=PLAYER_LEADERBOARD_PLACE value=1',
    'D 19:36:15.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=PLAYSTATE value=WON',
  ]);
  const endEv = endEvs.find((e) => e.kind === 'end');
  assert.ok(endEv);
  assert.match(endEv.text, /第 1 名/);
});

test('card-catalog：统一检索传统与战棋卡牌，支持机制类型检索与多状态去重', () => {
  const bgHits = searchCardCatalog('聚集的奴隶主', 'battlegrounds', null, 3);
  assert.ok(bgHits.length >= 1);
  assert.equal(bgHits[0].mode, 'battlegrounds');
  assert.equal(bgHits[0].tierOrCost, 1);
  assert.doesNotMatch(bgHits[0].text, /1使命：/);

  const hooktail = searchCardCatalog('时空船长钩尾', 'battlegrounds', null, 2);
  assert.ok(hooktail.length >= 1);
  assert.doesNotMatch(hooktail[0].text, /1每当/);

  const conHits = searchCardCatalog('火球术', 'constructed', null, 3);
  assert.ok(conHits.length >= 1);
  assert.equal(conHits[0].mode, 'constructed');

  const autoBg = searchCardCatalog('指引之杖', 'auto', 'battlegrounds', 3);
  assert.ok(autoBg.length >= 1);
  assert.match(formatCatalogEntries(autoBg), /任务奖励/);
});

test('战棋真机回归：5 种族收集、完整 4 英雄与 3 选项块、CHANGE_ENTITY 换英雄改名、皮肤对手胜负与同批事件合并', () => {
  const bg = new BattlegroundsEngine();
  bg.reset('bg-reg-1');

  const setupLines = [
    'D 19:12:07.5885666 GameState.DebugPrintPower() - CREATE_GAME',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=144115211015832391 lo=99101792]',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
    'D 19:12:08.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=测试玩家#51151',
    // 大厅英雄挂着 5 个 BACON_SUBSET_*=1
    'D 19:12:10.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=185 CardID=BG37_HERO_300',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=BACON_SUBSET_MURLOC value=1',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=BACON_SUBSET_PIRATE value=1',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=BACON_SUBSET_ELEMENTALS value=1',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=200 CardID=BG25_HERO_103',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=BACON_SUBSET_BEAST value=1',
    'D 19:12:10.0000000 GameState.DebugPrintPower() -         tag=BACON_SUBSET_UNDEAD value=1',
    // 4 个候选英雄（包含将在选后 CHANGE_ENTITY 的 ID=97）
    'D 19:12:11.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=97 CardID=BG23_HERO_305',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=98 CardID=TB_BaconShop_HERO_72',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=99 CardID=TB_BaconShop_HERO_35',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=100 CardID=TB_BaconShop_HERO_22',
    'D 19:12:11.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    // MULLIGAN 块：4 个实体，末尾由非 Choices 行闭合
    'D 19:12:12.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=测试玩家#51151 TaskList=1 ChoiceType=MULLIGAN',
    'D 19:12:12.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=劫匪之王托瓦格尔 id=97 zone=HAND zonePos=1 cardId=BG23_HERO_305 player=2]',
    'D 19:12:12.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=巴罗夫领主 id=98 zone=HAND zonePos=2 cardId=TB_BaconShop_HERO_72 player=2]',
    'D 19:12:12.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=尤格-萨隆 id=99 zone=HAND zonePos=3 cardId=TB_BaconShop_HERO_35 player=2]',
    'D 19:12:12.0000000 GameState.DebugPrintEntityChoices() -   Entities[3]=[entityName=巫妖王 id=100 zone=HAND zonePos=4 cardId=TB_BaconShop_HERO_22 player=2]',
    // 换英雄成巫妖巴兹亚尔并进入第 1 回合招募 + 多次买卖事件（应合并为 1 条 recruit）
    'D 19:12:20.0000000 GameState.DebugPrintPower() - CHANGE_ENTITY - Updating Entity=[entityName=劫匪之王托瓦格尔 id=97 zone=HAND zonePos=1 cardId=BG23_HERO_305 player=2] CardID=TB_BaconShop_HERO_25',
    'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#51151 tag=HERO_ENTITY value=97',
    'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=97 tag=ZONE value=PLAY',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 19:13:18.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#51151 tag=RESOURCES value=3',
    'D 19:13:22.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#51151 tag=RESOURCES_USED value=3',
  ];

  const evs1 = bg.feed(setupLines);
  const heroSelectEv = evs1.find((e) => e.kind === 'hero_select');
  assert.ok(heroSelectEv, '选英雄结束后应推送 hero_select');
  assert.match(heroSelectEv.text, /巫妖王/, '应包含第 4 个候选英雄而非只抓前 2 个');
  assert.match(heroSelectEv.text, /鱼人、海盗、元素、野兽、亡灵/);

  const recruitEvs = evs1.filter((e) => e.kind === 'recruit');
  assert.equal(recruitEvs.length, 1, '同批次多次 recruit 更新应合并为 1 条');
  assert.equal(bg.snapshot().hero?.name, '巫妖巴兹亚尔', 'CHANGE_ENTITY 换英雄后不得残留旧名字');

  // 第 2 回合 3 选 1 饰品抉择 + 皮肤对手战斗获胜
  const choiceAndCombat = [
    'D 19:14:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=3',
    'D 19:14:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    'D 19:14:02.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=301 CardID=BG30_Trinket_100',
    'D 19:14:02.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_TRINKET',
    'D 19:14:02.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=302 CardID=BG30_Trinket_101',
    'D 19:14:02.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_TRINKET',
    'D 19:14:02.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=303 CardID=BG30_Trinket_102',
    'D 19:14:02.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_TRINKET',
    'D 19:14:03.0000000 GameState.DebugPrintEntityChoices() - id=9 Player=测试玩家#51151 TaskList=2 ChoiceType=GENERAL',
    'D 19:14:03.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName= id=301 zone=HAND zonePos=1 cardId=BG30_Trinket_100 player=2]',
    'D 19:14:03.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName= id=302 zone=HAND zonePos=2 cardId=BG30_Trinket_101 player=2]',
    'D 19:14:03.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName= id=303 zone=HAND zonePos=3 cardId=BG30_Trinket_102 player=2]',
    // 皮肤对手进入第 2 回合战斗
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=4',
    'D 19:14:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=2',
    'D 19:14:05.2000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=980 CardID=BG20_HERO_280_SKIN_C3',
    'D 19:14:05.2000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:14:05.2000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:14:05.2000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:14:05.2000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:14:05.2000000 GameState.DebugPrintPower() -         tag=ARMOR value=5',
    'D 19:14:05.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=980 tag=BACON_COMBAT_PHASE_HERO value=1',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=986 CardID=BG31_149',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -         tag=ATK value=3',
    'D 19:14:05.4000000 GameState.DebugPrintPower() -         tag=HEALTH value=4',
    'D 19:14:06.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_START',
    'D 19:14:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=980 tag=DAMAGE value=7',
    'D 19:14:08.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=5',
    'D 19:14:08.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
  ];
  const evs2 = bg.feed(choiceAndCombat);
  const mechEv = evs2.find((e) => e.kind === 'mechanic_choice');
  assert.ok(mechEv, '应产生 3 选项机械抉择事件');
  assert.match(mechEv.text, /3\./, '必须包含全部 3 个选项');

  const combatEv2 = evs2.find((e) => e.kind === 'combat');
  assert.ok(combatEv2);
  assert.match(combatEv2.text, /胜/);
  assert.match(combatEv2.text, /7 点伤害/);
  assert.match(combatEv2.text, /陨烬/);
});
