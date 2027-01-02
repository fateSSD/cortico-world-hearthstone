import test from 'node:test';
import assert from 'node:assert/strict';
import { BattlegroundsEngine, renderBgBoard, renderBgChoiceEvent, renderBgOpponentHistory } from '../src/bg-engine.ts';
import { formatCatalogEntries, searchCardCatalog } from '../src/card-catalog.ts';
import { GUARDRAIL_TEXT, renderBgStartAnchor } from '../src/guardrails.ts';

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

test('战棋定价与文案纠偏：商店随从统一3币(含覆盖价)、手牌0币+本数、抉择区分付费与免费、种族未满5个、BlackMarket去静态倒计时与9回合后已结束', () => {
  // 1. renderBgStartAnchor 种族数分档
  assert.match(renderBgStartAnchor({ heroes: ['大帝'], tribes: [] }), /待第 1 回合读取/);
  assert.match(renderBgStartAnchor({ heroes: ['大帝'], tribes: ['龙'] }), /目前已读出种族：龙（完整 5 个可用种族待第 1 回合刷出后补全）/);
  assert.match(
    renderBgStartAnchor({ heroes: ['大帝'], tribes: ['龙', '野兽', '鱼人', '海盗', '元素'] }),
    /本局种族：龙、野兽、鱼人、海盗、元素。/,
  );

  // 2. 商店 3 币 vs 覆写价、手牌 0 币、BlackMarket 静态倒计时清洗 & Turn>9 已结束
  const bg = new BattlegroundsEngine();
  bg.reset('bg-pricing-fix');
  bg.feed([
    ...sampleBgGameLines(),
    'D 19:12:08.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BACON_ALT_TAVERN_SYSTEM_ACTIVE value=1',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=45 CardID=BG34_BlackMarket',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=ENCHANTMENT',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=TAG_SCRIPT_DATA_NUM_1 value=5',
    'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=HERO_ENTITY value=85',
    'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=ZONE value=PLAY',
    'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
    'D 19:13:18.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 19:13:18.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    'D 19:13:19.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=RESOURCES value=3',
    // 手牌 6 本龙（不应标注 6 费）
    'D 19:13:20.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=501 CardID=BG32_822',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
    'D 19:13:20.0000000 GameState.DebugPrintPower() -         tag=TECH_LEVEL value=6',
    // 商店：普通 1 本随从(3币) + 覆写减费随从(1币) + 2 币酒馆法术
    'D 19:13:21.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=502 CardID=BG28_590',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=TECH_LEVEL value=1',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ATK value=3',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=3',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=503 CardID=BGS_119',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=2',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=TECH_LEVEL value=1',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ATK value=2',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=1',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=BACON_OVERRIDE_BG_COST value=1',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CARD_ALTERNATE_COST value=1',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=504 CardID=BG28_503',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_SPELL',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=3',
    'D 19:13:21.0000000 GameState.DebugPrintPower() -         tag=COST value=2',
  ]);

  const snap1 = bg.snapshot();
  assert.equal(snap1.shop[0]?.cost, 3);
  assert.equal(snap1.shop[0]?.tier, 1);
  assert.equal(snap1.shop[1]?.cost, 1);
  assert.equal(snap1.shop[2]?.cost, 2);
  assert.equal(snap1.hand[0]?.cost, undefined);
  assert.equal(snap1.hand[0]?.tier, 6);

  const board1 = renderBgBoard(snap1, true);
  assert.match(board1, /\[1本·3币\]/);
  assert.match(board1, /\[1本·1币\]/);
  assert.match(board1, /\[酒馆法术·2币\]/);
  assert.match(board1, /手牌\(1，均0币免费打出\).*\(6本\)/);
  assert.doesNotMatch(board1, /\(6费\)/);
  assert.doesNotMatch(board1, /还剩3回合！/);

  // 3. 免费随从发现 vs 付费饰品/扭曲币抉择
  bg.feed([
    'D 19:14:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=601 CardID=BG21_015',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:14:00.0000000 GameState.DebugPrintPower() -         tag=TECH_LEVEL value=2',
    'D 19:14:01.0000000 GameState.DebugPrintEntityChoices() - id=11 Player=测试玩家#1234 TaskList=3 ChoiceType=GENERAL',
    'D 19:14:01.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName= id=601 zone=HAND zonePos=1 cardId=BG21_015 player=2]',
    'D 19:14:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
  ]);
  const freeChoiceText = renderBgChoiceEvent(bg.snapshot());
  assert.match(freeChoiceText, /\(2本·免费选\)/);
  assert.doesNotMatch(freeChoiceText, /\(2币\)/);

  bg.feed([
    'D 19:15:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=602 CardID=BG30_MagicItem_825',
    'D 19:15:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_TRINKET',
    'D 19:15:00.0000000 GameState.DebugPrintPower() -         tag=COST value=3',
    'D 19:15:00.1000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=603 CardID=BG37_Giant_306',
    'D 19:15:00.1000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:15:00.1000000 GameState.DebugPrintPower() -         tag=CARD_ALTERNATE_COST value=5',
    'D 19:15:00.1000000 GameState.DebugPrintPower() -         tag=BACON_OVERRIDE_BG_COST value=2',
    'D 19:15:01.0000000 GameState.DebugPrintEntityChoices() - id=12 Player=测试玩家#1234 TaskList=4 ChoiceType=GENERAL',
    'D 19:15:01.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName= id=602 zone=HAND zonePos=1 cardId=BG30_MagicItem_825 player=2]',
    'D 19:15:01.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName= id=603 zone=HAND zonePos=2 cardId=BG37_Giant_306 player=2]',
    'D 19:15:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
  ]);
  const paidChoiceText = renderBgChoiceEvent(bg.snapshot());
  assert.match(paidChoiceText, /\(3币\)/);
  assert.match(paidChoiceText, /\(2币\)/);
  assert.doesNotMatch(paidChoiceText, /\(5币\)/);

  // 4. 第 9 回合之后 BlackMarket 未进行时显示 已结束
  bg.feed([
    'D 19:20:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=19',
    'D 19:20:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
  ]);
  const snap10 = bg.snapshot();
  assert.equal(snap10.turn, 10);
  assert.equal(snap10.seasonMechanics.personalSlots.find((s) => s.cardId === 'BG34_BlackMarket')?.statusText, '已结束');
});

test('战棋真机顺序：先切 BOARD_VISUAL_STATE=1 再递增 TURN 时战斗回合号不丢 1，且 BlackMarket 逐回合倒计时准确', () => {
  const bg = new BattlegroundsEngine();
  bg.reset('bg-round-blackmarket');
  bg.feed([
    ...sampleBgGameLines(),
    'D 19:12:08.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BACON_ALT_TAVERN_SYSTEM_ACTIVE value=1',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=45 CardID=BG34_BlackMarket',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=ENCHANTMENT',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:12:08.0000000 GameState.DebugPrintPower() -         tag=TAG_SCRIPT_DATA_NUM_1 value=5',
    'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=HERO_ENTITY value=85',
    'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=ZONE value=PLAY',
  ]);

  const bmStatus = () => bg.snapshot().seasonMechanics.personalSlots.find((s) => s.cardId === 'BG34_BlackMarket')?.statusText;

  // 第 7 回合（TURN=13） -> 还剩 2 回合
  bg.feed(['D 19:16:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=13']);
  assert.equal(bmStatus(), '还剩 2 回合');

  // 第 8 回合（TURN=15） -> 还剩 1 回合
  bg.feed(['D 19:17:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=15']);
  assert.equal(bmStatus(), '还剩 1 回合');

  // 第 9 回合（TURN=17）：未开启前 -> 本回合开启；进行中 -> 进行中（扭曲币 2）；退出后当回合即 已结束
  bg.feed(['D 19:18:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=17']);
  assert.equal(bmStatus(), '本回合开启');

  bg.feed([
    'D 19:18:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=45 tag=BACON_ALT_TAVERN_IN_PROGRESS value=1',
    'D 19:18:05.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=45 tag=BACON_ALT_TAVERN_COIN value=2',
  ]);
  assert.equal(bmStatus(), '进行中（扭曲币 2）');

  bg.feed(['D 19:18:10.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=45 tag=BACON_ALT_TAVERN_IN_PROGRESS value=0']);
  assert.equal(bmStatus(), '已结束');

  // 进入第 9 回合战斗（TURN=18 -> BOARD_VISUAL_STATE=2 -> 先切回 BOARD_VISUAL_STATE=1，稍后才 TURN=19）
  const combatEvs = bg.feed([
    'D 19:18:30.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=18',
    'D 19:18:30.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=2',
    'D 19:18:30.2000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=700 CardID=BG22_HERO_000',
    'D 19:18:30.2000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:18:30.2000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:18:30.2000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:18:30.2000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:18:30.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=700 tag=BACON_COMBAT_PHASE_HERO value=1',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=701 CardID=BG32_860',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=10',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -         tag=ATK value=10',
    'D 19:18:30.4000000 GameState.DebugPrintPower() -         tag=HEALTH value=10',
    'D 19:18:31.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_START',
    'D 19:18:32.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 19:18:32.5000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=19',
  ]);
  const cEv = combatEvs.find((e) => e.kind === 'combat');
  assert.ok(cEv, '应产生战斗结算事件');
  assert.match(cEv.text, /第 9 回合战斗结束/, '战斗回合号应为 9 而非 8');
  assert.equal(bg.snapshot().opponentHistory['塔维什·雷矛']?.lastMetTurn, 9);
  assert.equal(bmStatus(), '已结束');
});

test('2026-12-22 战棋真机回归：终局 LOST 延后等名次、全局神明亚煞极、扭曲币余额、0攻身材与词条摘要、皮肤对手按 playerId 归并及跨回合去重', () => {
  const bg = new BattlegroundsEngine();
  bg.reset('bg-20261222');

  const initEvs = bg.feed([
    'D 22:30:31.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 22:30:31.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
    'D 22:30:31.0000000 GameState.DebugPrintGame() - FormatType=FT_WILD',
    'D 22:30:31.0000000 GameState.DebugPrintGame() - PlayerID=5, PlayerName=中津静流#51151',
    'D 22:30:31.0000000 GameState.DebugPrintGame() - PlayerID=13, PlayerName=莉莉安·辛恩',
    'D 22:30:31.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=13',
    'D 22:30:31.0000000 GameState.DebugPrintPower() -         tag=BACON_ALT_TAVERN_SYSTEM_ACTIVE value=1',
    'D 22:30:31.0000000 GameState.DebugPrintPower() -         tag=BACON_GLOBAL_OLD_GOD_DBID value=132532',
    'D 22:30:31.0000000 GameState.DebugPrintPower() -         tag=BACON_GLOBAL_OLD_GOD_SUMMON_REQ value=4',
    'D 22:30:31.0000000 GameState.DebugPrintPower() -     Player EntityID=14 PlayerID=5 GameAccountId=[hi=144115211015832391 lo=99101792]',
    'D 22:30:31.0000000 GameState.DebugPrintPower() -     Player EntityID=15 PlayerID=13 GameAccountId=[hi=0 lo=0]',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=90 CardID=TB_BaconShop_HERO_70',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=5',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -         tag=ARMOR value=19',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=91 CardID=BG26_HERO_104',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 22:30:31.5000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=5',
    'D 22:30:32.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=中津静流#51151 TaskList=7 ChoiceType=MULLIGAN CountMin=1 CountMax=1',
    'D 22:30:32.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=比格沃斯先生 id=90 zone=HAND zonePos=1 cardId=TB_BaconShop_HERO_70 player=5]',
    'D 22:30:32.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=摇滚教父沃恩 id=91 zone=HAND zonePos=2 cardId=BG26_HERO_104 player=5]',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=HERO_ENTITY value=90',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=90 tag=ZONE value=PLAY',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=90 tag=PLAYER_LEADERBOARD_PLACE value=1',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=325 CardID=BG34_BlackMarket',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=ENCHANTMENT',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=5',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=326 CardID=BG_OldGod',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=SPELL',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=5',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=ZONE value=SECRET',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=QUEST_PROGRESS_TOTAL value=4',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=QUEST_PROGRESS value=0',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=BACON_OLD_GOD_ATTACK value=3',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=BACON_OLD_GOD_HEALTH value=2',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=115 CardID=TB_BaconShop_HERO_95',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=13',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=ZONE value=SETASIDE',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=PLAYER_ID value=3',
    'D 22:31:27.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=501 CardID=BG28_590',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=13',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=TECH_LEVEL value=1',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=3',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=502 CardID=BG36_245',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=5',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=ATK value=2',
    'D 22:31:28.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=4',
    'D 22:31:29.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
    'D 22:31:29.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 22:31:29.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
  ]);
  const hs = initEvs.find((e) => e.kind === 'hero_select');
  assert.ok(hs);
  assert.match(hs.text, /全局神明·亚煞极/);
  assert.equal(initEvs.filter((e) => e.kind === 'recruit').length, 1);

  const board1 = renderBgBoard(bg.snapshot(), true);
  assert.match(board1, /全局神明·亚煞极/);
  assert.match(board1, /秘密神明·亚煞极\[身材 3\/2 · 进度 0\/4\]/);
  assert.match(board1, /翡翠始祖雏龙 0\/3\[1本·3币\]〔.*回合结束.*〕/);
  assert.match(board1, /符文奥术师\[龙\]\(2\/4\)〔.*闪亮的戒指.*〕/);

  bg.feed([
    'D 22:43:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=17',
    'D 22:43:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BACON_ALT_TAVERN_IN_PROGRESS value=1',
    'D 22:43:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=RESOURCES value=2',
    'D 22:43:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=RESOURCES_USED value=0',
    'D 22:43:07.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=BACON_ALT_TAVERN_COIN value=4',
  ]);
  const bm = bg.snapshot().seasonMechanics.personalSlots.find((s) => s.cardId === 'BG34_BlackMarket');
  assert.equal(bm?.statusText, '进行中（扭曲币 2）');

  const boundaryEvs = bg.feed([
    'D 22:44:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=18',
    'D 22:44:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=2',
    'D 22:44:00.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=NEXT_OPPONENT_PLAYER_ID value=3',
    'D 22:44:00.3000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=990 CardID=BG20_HERO_283_SKIN_H',
    'D 22:44:00.3000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 22:44:00.3000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=13',
    'D 22:44:00.3000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 22:44:00.3000000 GameState.DebugPrintPower() -         tag=PLAYER_ID value=3',
    'D 22:44:00.3000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 22:44:00.4000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=990 tag=BACON_COMBAT_PHASE_HERO value=1',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=991 CardID=BG32_860',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=MINION',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=13',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -         tag=ZONE_POSITION value=1',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -         tag=ATK value=10',
    'D 22:44:00.5000000 GameState.DebugPrintPower() -         tag=HEALTH value=10',
    'D 22:44:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_START',
    'D 22:44:02.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 22:44:02.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=19',
    'D 22:44:02.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    'D 22:44:02.3000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=115 tag=HEALTH value=0',
  ]);
  assert.equal(boundaryEvs.filter((e) => e.kind === 'recruit').length, 1, '跨回合边界只应推 1 条 recruit');
  const nextSnap = bg.snapshot();
  assert.equal(nextSnap.nextOpponent?.lastMetTurn, 9, '按 PLAYER_ID 归并皮肤对手历史');
  assert.match(renderBgBoard(nextSnap, false), /已阵亡幽灵/);

  bg.feed([
    'D 22:53:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=24',
    'D 22:53:00.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=2',
    'D 22:53:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=莉莉安·辛恩 tag=BACON_OLD_GOD_ATTACK value=699',
    'D 22:53:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=莉莉安·辛恩 tag=BACON_OLD_GOD_HEALTH value=351',
    'D 22:53:01.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=DAMAGE_DEALT_TO_HERO_LAST_TURN value=32',
    'D 22:53:31.6612366 GameState.DebugPrintPower() -     TAG_CHANGE Entity=中津静流#51151 tag=PLAYSTATE value=LOST',
  ]);
  assert.equal(bg.isEnded(), false, 'LOST 先到时必须继续等名次行，不得抢跑重置');
  const endEvs = bg.feed([
    'D 22:53:31.6777121 GameState.DebugPrintPower() -     TAG_CHANGE Entity=[entityName=比格沃斯先生 id=90 zone=PLAY zonePos=0 cardId=TB_BaconShop_HERO_70 player=5] tag=PLAYER_LEADERBOARD_PLACE value=2',
  ]);
  assert.equal(bg.isEnded(), true);
  const cEnd = endEvs.find((e) => e.kind === 'combat');
  assert.ok(cEnd, '阵亡收尾前必须补发决胜回合战报');
  assert.match(cEnd.text, /神明 699\/351/);
  assert.match(cEnd.text, /32 点伤害/);
  const endEv = endEvs.find((e) => e.kind === 'end');
  assert.ok(endEv);
  assert.match(endEv.text, /最终排名 第 2 名/);
  assert.doesNotMatch(endEv.text, /第 1 名/);
});

test('战棋终局兜底：LOST 后无名次更新直接 FINAL_GAMEOVER 时绝不误报第 1 名', () => {
  const bg = new BattlegroundsEngine();
  bg.reset('bg-lost-fallback');
  bg.feed([
    ...sampleBgGameLines(),
    'D 19:20:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=PLAYER_LEADERBOARD_PLACE value=1',
    'D 19:30:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=PLAYSTATE value=LOST',
  ]);
  assert.equal(bg.isEnded(), false);
  const endEvs = bg.feed([
    'D 19:30:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=FINAL_GAMEOVER',
  ]);
  const endEv = endEvs.find((e) => e.kind === 'end');
  assert.ok(endEv);
  assert.doesNotMatch(endEv.text, /第 1 名/);
  assert.match(endEv.text, /落败（名次待确认）/);
});

test('战棋选英雄锁定：BACON_LOCKED_MULLIGAN_HERO 解析、内联写法、解锁覆盖、兜底与换局隔离', () => {
  const heroDefs = [
    { id: 104, cardId: 'TB_BaconShop_HERO_52', name: '死亡之翼', zonePos: 4 },
    { id: 101, cardId: 'TB_BaconShop_HERO_15', name: '堕落的乔治', zonePos: 1 },
    { id: 103, cardId: 'BG31_HERO_802', name: '阿塔尼斯', zonePos: 3 },
    { id: 102, cardId: 'TB_BaconShop_HERO_90', name: '希拉斯·暗月', zonePos: 2 },
  ];

  function buildMulliganLines({ lockedIds = [], inlineLockedIds = [], extraTagChanges = [], heroes = heroDefs } = {}) {
    const lines = [
      'D 19:16:40.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:16:40.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
      'D 19:16:40.0000000 GameState.DebugPrintGame() - FormatType=FT_WILD',
      'D 19:16:40.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=测试玩家#0001',
      'D 19:16:40.0000000 GameState.DebugPrintGame() - PlayerID=10, PlayerName=鲍勃',
      'D 19:16:40.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1',
      'D 19:16:40.0000000 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=144115211015832391 lo=1]',
      'D 19:16:40.0000000 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
    ];
    for (const h of heroes) {
      lines.push(
        `D 19:16:40.1000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=${h.id} CardID=${h.cardId}`,
        'D 19:16:40.1000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
        'D 19:16:40.1000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      );
      if (inlineLockedIds.includes(h.id)) {
        lines.push('D 19:16:40.1000000 GameState.DebugPrintPower() -         tag=BACON_LOCKED_MULLIGAN_HERO value=1');
      }
    }
    for (const id of lockedIds) {
      lines.push(
        `D 19:16:40.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=${id} tag=BACON_LOCKED_MULLIGAN_HERO value=1`,
        `D 19:16:40.2000000 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=[id=${id}] tag=BACON_LOCKED_MULLIGAN_HERO value=1`,
      );
    }
    lines.push(...extraTagChanges);
    lines.push(
      'D 19:16:40.3000000 GameState.DebugPrintEntityChoices() - id=1 Player=测试玩家#0001 TaskList=1 ChoiceType=MULLIGAN CountMin=1 CountMax=1',
      'D 19:16:40.3000000 GameState.DebugPrintEntityChoices() -   Source=GameEntity',
      ...heroes.map((h, i) => `D 19:16:40.3000000 GameState.DebugPrintEntityChoices() -   Entities[${i}]=[entityName=${h.name} id=${h.id} zone=HAND zonePos=${h.zonePos} cardId=${h.cardId} player=2]`),
    );
    return lines;
  }

  function runMulligan(bg, lines) {
    const events = bg.feed(lines);
    events.push(...bg.flushChoices());
    const hs = events.find((e) => e.type === 'hearthstone.bg.hero_select');
    assert.ok(hs, '应产生 hearthstone.bg.hero_select 事件');
    return hs;
  }

  // 1. 真实脱敏样本（2 锁 2 开，TAG_CHANGE 形态，zonePos 乱序）
  const bg1 = new BattlegroundsEngine();
  bg1.reset('bg-lock-tag-change');
  const hs1 = runMulligan(bg1, buildMulliganLines({ lockedIds: [104, 102] }));
  assert.equal(hs1.trigger, 'flush');
  assert.match(hs1.text, /可选英雄（仅限以下可选，请只从中推荐）：\n- 堕落的乔治（技能「圣光恩泽」/);
  assert.match(hs1.text, /- 阿塔尼斯（技能「折跃门」/);
  assert.match(hs1.text, /未解锁英雄（需战棋通行证，本局无法选择，请勿推荐）：死亡之翼、希拉斯·暗月。/);
  assert.doesNotMatch(hs1.text, /万物尽焚！|热闹非凡/);

  // 2. FULL_ENTITY 内联写法形态
  const bg2 = new BattlegroundsEngine();
  bg2.reset('bg-lock-inline');
  const hs2 = runMulligan(bg2, buildMulliganLines({ inlineLockedIds: [104, 102] }));
  assert.equal(hs2.text, hs1.text);

  // 3. 解锁覆盖（value=0）：先单解一个，再全解退回原格式
  const bg3a = new BattlegroundsEngine();
  bg3a.reset('bg-unlock-partial');
  const hs3a = runMulligan(bg3a, buildMulliganLines({
    lockedIds: [104, 102],
    extraTagChanges: ['D 19:16:40.2500000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=104 tag=BACON_LOCKED_MULLIGAN_HERO value=0'],
  }));
  assert.match(hs3a.text, /- 死亡之翼（技能「万物尽焚！」/);
  assert.match(hs3a.text, /未解锁英雄（需战棋通行证，本局无法选择，请勿推荐）：希拉斯·暗月。/);

  const bg3b = new BattlegroundsEngine();
  bg3b.reset('bg-unlock-all');
  const hs3b = runMulligan(bg3b, buildMulliganLines({
    lockedIds: [104, 102],
    extraTagChanges: [
      'D 19:16:40.2500000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=104 tag=BACON_LOCKED_MULLIGAN_HERO value=0',
      'D 19:16:40.2500000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=102 tag=BACON_LOCKED_MULLIGAN_HERO value=0',
    ],
  }));
  assert.match(hs3b.text, /选英雄阶段开始。候选英雄：\n- 死亡之翼（技能「万物尽焚！」/);
  assert.doesNotMatch(hs3b.text, /未解锁英雄|可选英雄/);

  // 4. 全未锁定（4 英雄与 2 英雄无标签）与既有格式一致；直调无技能部分锁定分支也对齐
  const bg4a = new BattlegroundsEngine();
  bg4a.reset('bg-all-open-4');
  const hs4a = runMulligan(bg4a, buildMulliganLines());
  assert.equal(hs4a.text, hs3b.text);
  assert.doesNotMatch(hs4a.text, /未解锁英雄/);

  const bg4b = new BattlegroundsEngine();
  bg4b.reset('bg-all-open-2');
  const hs4b = runMulligan(bg4b, buildMulliganLines({ heroes: heroDefs.slice(1, 3) }));
  assert.match(hs4b.text, /选英雄阶段开始。候选英雄：\n- 堕落的乔治/);
  assert.doesNotMatch(hs4b.text, /未解锁英雄/);

  assert.match(
    renderBgStartAnchor({ heroes: ['堕落的乔治', '阿塔尼斯'], lockedHeroes: ['死亡之翼', '希拉斯·暗月'], tribes: [] }),
    /可选英雄（仅限以下可选，请只从中推荐）：堕落的乔治、阿塔尼斯。\n未解锁英雄（需战棋通行证，本局无法选择，请勿推荐）：死亡之翼、希拉斯·暗月。/,
  );

  // 5. 异常全锁定兜底（4 个全 value=1）
  const bg5 = new BattlegroundsEngine();
  bg5.reset('bg-all-locked');
  const hs5 = runMulligan(bg5, buildMulliganLines({ lockedIds: [104, 101, 103, 102] }));
  assert.match(hs5.text, /候选英雄（日志均标为未解锁，请以游戏界面为准）：死亡之翼、堕落的乔治、阿塔尼斯、希拉斯·暗月。/);
  assert.doesNotMatch(hs5.text, /待读取|万物尽焚！|圣光恩泽|折跃门|热闹非凡/);

  // 6. 换局清空隔离：复用相同实体 ID=104 且第 2 局无锁定标签
  const bg6 = new BattlegroundsEngine();
  bg6.reset('bg-isolation-1');
  const first = runMulligan(bg6, buildMulliganLines({ lockedIds: [104] }));
  assert.match(first.text, /未解锁英雄（需战棋通行证，本局无法选择，请勿推荐）：死亡之翼。/);

  bg6.reset('bg-isolation-2');
  const second = runMulligan(bg6, buildMulliganLines());
  assert.match(second.text, /选英雄阶段开始。候选英雄：\n- 死亡之翼（技能「万物尽焚！」/);
  assert.doesNotMatch(second.text, /未解锁英雄/);
});
