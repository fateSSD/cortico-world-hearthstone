import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PowerLogParser, classifySecretZoneEntity, renderSnapshot } from '../src/parser.ts';
import { buildTrackerSnapshot, renderTrackerForModel, renderTrackerForPrompt } from '../src/tracker.ts';
import { cardEffects } from '../src/effects.ts';
import { battlecriesInHand, planLethal } from '../src/lethal.ts';
import { detectAlerts, lethalText } from '../src/alerts.ts';
import { shouldAnnounceTurn, composeTurnEvent } from '../src/turn-event.ts';
import { briefAdvice, readHand } from '../src/advice.ts';

const TS = 'D 16:40:00.0000000 GameState.DebugPrintPower() - ';
const lines = (...xs) => xs.map((x) => TS + x);

function makeSnap(over = {}) {
  return {
    startedAt: '2026-12-26T16:40:00.000Z',
    turn: 10,
    activePlayerId: 1,
    firstPlayerId: 1,
    isMyTurn: true,
    step: 'MAIN_ACTION',
    ended: false,
    result: null,
    me: {
      playerId: 1, isLocal: true, heroClass: '战士', heroName: '加尔鲁什', heroCardId: 'HERO_01',
      health: 20, maxHealth: 30, armor: 0, heroAttack: 0, heroWindfury: false, fatigue: 0,
      mana: 10, manaMax: 10, overload: 0, handCount: 0, handCards: [], coinCount: 0, coinMana: 0,
      deckCount: 15, secrets: 0, auras: [], quests: [], sigils: [], objectives: [], spellPower: 0,
      minions: [], weapon: null, playState: 'PLAYING', mulliganState: 'DONE', comboActive: false, imbueCount: 0, heroPower: null,
      ...(over.me ?? {}),
    },
    opponent: {
      playerId: 2, isLocal: false, heroClass: '法师', heroName: '吉安娜', heroCardId: 'HERO_08',
      health: 30, maxHealth: 30, armor: 0, heroAttack: 0, heroWindfury: false, fatigue: 0,
      mana: 10, manaMax: 10, overload: 0, handCount: 5, handCards: [], coinCount: 0, coinMana: 0,
      deckCount: 15, secrets: 0, auras: [], quests: [], sigils: [], objectives: [], spellPower: 0,
      minions: [], weapon: null, playState: 'PLAYING', mulliganState: 'DONE', comboActive: false, imbueCount: 0, heroPower: null,
      ...(over.opponent ?? {}),
    },
    boardAttack: over.boardAttack ?? { mine: 0, theirs: 0 },
    localPlayerId: 1,
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'me' && k !== 'opponent' && k !== 'boardAttack')),
  };
}

test('P0-1: RESET_GAME 无 Entity= 前缀的 FULL_ENTITY - Updating 绝不串写前实体且无重复 setLocalPlayerId', () => {
  const parserSrc = readFileSync(new URL('../src/parser.ts', import.meta.url), 'utf8');
  const setLocalDefs = parserSrc.match(/^\s*setLocalPlayerId\s*\(/gm) ?? [];
  assert.equal(setLocalDefs.length, 1, 'PowerLogParser 只能保留一个 setLocalPlayerId 定义');

  const p = new PowerLogParser(() => '2026-12-26T16:41:30.000Z');
  p.setLocalPlayerId(1);
  p.feed(lines(
    'CREATE_GAME',
    '    GameEntity EntityID=1',
    '        tag=TURN value=4',
    '    Player EntityID=2 PlayerID=1',
    '        tag=HERO_ENTITY value=64',
    '    Player EntityID=3 PlayerID=2',
    '        tag=HERO_ENTITY value=66',
    'FULL_ENTITY - Creating ID=64 CardID=HERO_01',
    '    tag=CARDTYPE value=HERO',
    '    tag=HEALTH value=30',
    '    tag=ZONE value=PLAY',
    '    tag=CONTROLLER value=1',
    'FULL_ENTITY - Creating ID=66 CardID=HERO_08',
    '    tag=CARDTYPE value=HERO',
    '    tag=HEALTH value=30',
    '    tag=ZONE value=PLAY',
    '    tag=CONTROLLER value=2',
    'TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1',
    'TAG_CHANGE Entity=愤怒的食人魔#57312 tag=CURRENT_PLAYER value=1',
    'FULL_ENTITY - Creating ID=106 CardID=TIME_000tb',
    '    tag=CONTROLLER value=1',
    '    tag=CARDTYPE value=SPELL',
    '    tag=ZONE value=HAND',
    // 模拟 RESET_GAME：无 Entity= 前缀 + 未知玩家名 + 括弧引用
    'FULL_ENTITY - Updating 愤怒的食人魔 CardID=',
    '    tag=CONTROLLER value=1',
    '    tag=CARDTYPE value=PLAYER',
    '    tag=PLAYER_ID value=1',
    '    tag=TURN value=4',
    '    tag=CURRENT_PLAYER value=1',
    '    tag=RESOURCES value=4',
    'FULL_ENTITY - Updating 未知神秘人 CardID=',
    '    tag=ZONE value=SECRET',
    '    tag=PLAYER_ID value=2',
    '    tag=CURRENT_PLAYER value=0',
    'FULL_ENTITY - Updating [entityName=围攻城门 id=24 zone=SECRET zonePos=0 cardId=TLC_EVENT_400 player=1] CardID=TLC_EVENT_400',
    '    tag=CONTROLLER value=1',
    '    tag=CARDTYPE value=SPELL',
    '    tag=ZONE value=SECRET',
    '    tag=SIDE_QUEST value=1',
    '    tag=QUEST_PROGRESS_TOTAL value=3',
    '    tag=QUEST_PROGRESS value=1',
  ));
  const snap = p.snapshot();
  assert.ok(snap);
  assert.equal(snap.me.secrets, 0, 'TIME_000tb 与 围攻城门 都绝不能计入 secrets');
  assert.equal(snap.me.quests?.length, 1);
  assert.equal(snap.me.quests?.[0].name, '围攻城门');
  assert.equal(snap.me.quests?.[0].kind, 'side_quest');
  assert.equal(snap.me.quests?.[0].progress, 1);
  assert.equal(snap.me.quests?.[0].total, 3);
  const rendered = renderSnapshot(snap);
  assert.match(rendered, /支线任务:围攻城门 1\/3/);
  assert.doesNotMatch(rendered, /奥秘 \d+ 个/);
});

test('P0-2: classifySecretZoneEntity 全矩阵覆盖', () => {
  assert.equal(classifySecretZoneEntity({ cardId: 'EX1_287', name: '法术反制', tags: { SECRET: '1' } }), 'secret');
  assert.equal(classifySecretZoneEntity({ cardId: '', name: '', tags: {} }), 'secret', '未揭示暗牌奥秘');
  assert.equal(classifySecretZoneEntity({ cardId: 'TLC_EVENT_400', name: '围攻城门', tags: { SIDE_QUEST: '1', QUEST_PROGRESS_TOTAL: '3', SECRET: '0' } }), 'side_quest');
  assert.equal(classifySecretZoneEntity({ cardId: 'UNG_940', name: '打开时空之门', tags: { QUEST: '1', QUEST_PROGRESS_TOTAL: '8' } }), 'quest');
  assert.equal(classifySecretZoneEntity({ cardId: 'SW_450', name: '巫师的计策', tags: { QUESTLINE: '1', QUEST_PROGRESS_TOTAL: '3' } }), 'questline');
  assert.equal(classifySecretZoneEntity({ cardId: 'DEEP_013t', name: '邪能陷隙', tags: { SIGIL: '1' } }), 'sigil');
  assert.equal(classifySecretZoneEntity({ cardId: 'BE_726', name: '克苏恩仪式', tags: { OBJECTIVE: '1', OBJECTIVE_COUNTDOWN: '1', QUEST_PROGRESS_TOTAL: '2' } }), 'ritual');
  assert.equal(classifySecretZoneEntity({ cardId: 'BE_146', name: '誓缚光环', tags: { OBJECTIVE: '1' } }), 'aura');
  assert.equal(classifySecretZoneEntity({ cardId: 'CUSTOM_OBJ', name: '神秘印记', tags: { OBJECTIVE: '1' } }), 'objective');
  assert.notEqual(classifySecretZoneEntity({ cardId: 'CUSTOM_NEG', name: '未知卡牌', tags: { SECRET: '0' } }), 'secret', 'SECRET=0 绝不可判为奥秘');
  assert.notEqual(classifySecretZoneEntity({ cardId: 'CUSTOM_QP', name: '未知任务牌', tags: { QUEST_PROGRESS_TOTAL: '4' } }), 'secret', 'QUEST_PROGRESS_TOTAL>0 绝不可判为奥秘');
});

test('P0-3: 自伤/对称战吼绝不误报敌方斩杀（含全库自伤 bN 校验与 G2 T18 烈焰小鬼复现）', () => {
  const selfIds = [
    'BAR_745', 'BOT_447', 'CORE_EX1_319', 'EX1_319', 'VAN_EX1_319',
    'CORE_LOOT_013', 'LOOT_013', 'DEEP_030', 'EX1_313', 'VAN_EX1_313',
    'LOOT_014', 'NX2_021', 'RLK_921', 'TIME_025', 'TRL_543', 'TRL_546', 'TTN_832', 'VAC_940',
    'BAR_069', 'BOT_448', 'CATA_304', 'CORE_ULD_271', 'ULD_271', 'VAC_934',
  ];
  for (const id of selfIds) {
    const fx = cardEffects(id);
    assert.equal(fx.battlecryTarget, 'self', `${id} 必须归类为 self 自伤战吼`);
    const bc = battlecriesInHand([{ id: 1, cardId: id, name: '', cost: 1 }], { weapon: false, minionCount: 0 });
    assert.equal(bc.length, 0, `${id} 不得进入敌方斩杀战吼列表`);
  }

  // G2 T18 复现：场攻 12 + 烈焰小鬼（3 自伤），对面 14 血，绝不能报成 15 斩杀！
  const g2t18 = makeSnap({
    turn: 18,
    me: {
      mana: 10, manaMax: 10, health: 10,
      minions: [{ id: 10, name: '随从', cardId: 'TEST', atk: 12, health: 6, maxHealth: 6, taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false, cantAttack: false, spellPower: 0, canAttack: true }],
      handCount: 1,
      handCards: [{ id: 20, cardId: 'CORE_EX1_319', name: '烈焰小鬼', cost: 1, prepared: false, poweredUp: false }],
    },
    opponent: { health: 14, maxHealth: 30, armor: 0 },
    boardAttack: { mine: 12, theirs: 0 },
  });
  const plan = planLethal(g2t18);
  assert.equal(plan.battlecryDamage, 0);
  assert.equal(plan.total, 12);
  assert.ok(plan.total < 14);

  // 对称全场战吼：会打死自己时绝不计入斩杀，且 caveats 明确提示
  const symIds = ['AT_012', 'WON_058', 'DMF_066', 'GVG_009', 'UNG_803', 'WON_062', 'CFM_751', 'CORE_CFM_751', 'CS2_064', 'CORE_CS2_064', 'VAN_CS2_064', 'DRG_201'];
  for (const id of symIds) {
    assert.equal(cardEffects(id).battlecryTarget, 'symmetric', `${id} 必须归类为 symmetric`);
  }
  const suicideSym = makeSnap({
    me: {
      mana: 5, manaMax: 5, health: 3, armor: 0, handCount: 1,
      handCards: [{ id: 30, cardId: 'DMF_066', name: '小刀商贩', cost: 4, prepared: false, poweredUp: false }],
    },
    opponent: { health: 4, maxHealth: 30, armor: 0 },
  });
  const symPlan = planLethal(suicideSym);
  assert.equal(symPlan.battlecryDamage, 0);
  assert.equal(symPlan.total, 0);
  assert.ok(symPlan.caveats.some((c) => c.includes('同归于尽')));

  // 真敌方直伤战吼正常工作
  const trueFace = makeSnap({
    me: {
      mana: 5, manaMax: 5, health: 20, handCount: 1,
      handCards: [{ id: 40, cardId: 'EX1_593', name: '夜刃刺客', cost: 5, prepared: false, poweredUp: false }],
    },
    opponent: { health: 3, maxHealth: 30, armor: 0 },
  });
  const truePlan = planLethal(trueFace);
  assert.equal(truePlan.battlecryDamage, 3);
  assert.equal(truePlan.total, 3);
});

test('P1-1: 回合状态机防双 1 竞态、额外回合识别与开局 T1 防抢发', () => {
  assert.equal(shouldAnnounceTurn({ turn: 1, isMyTurn: true, ended: false, firstPlayerId: 0, step: 'MAIN_READY', me: { manaMax: 0 } }, -1, 'default'), false);
  assert.equal(shouldAnnounceTurn({ turn: 1, isMyTurn: true, ended: false, firstPlayerId: 1, step: 'MAIN_READY', me: { manaMax: 0 } }, -1, 'hand'), false);
  assert.equal(shouldAnnounceTurn({ turn: 1, isMyTurn: true, ended: false, firstPlayerId: 1, step: 'MAIN_ACTION', me: { manaMax: 1 } }, -1, 'hand'), true);

  const deferT1 = composeTurnEvent(
    { turn: 1, myHp: 30, myArmor: 0, myHand: 3, myBoard: '空场', foeHp: 30, foeArmor: 0, foeHand: 4, foeBoard: '空场' },
    makeSnap({ turn: 1, step: 'BEGIN_MULLIGAN', me: { mana: 0, manaMax: 0 } }),
    true,
  );
  assert.equal(deferT1.defer, true);

  // 对手 CURRENT_PLAYER=1 先于我方 0 到达时，立即切换且不出现双 1 卡死；额外回合正常切换
  const p = new PowerLogParser(() => '2026-12-26T16:40:00.000Z');
  p.setLocalPlayerId(1);
  p.feed(lines(
    'CREATE_GAME',
    '    GameEntity EntityID=1',
    '        tag=TURN value=1',
    '    Player EntityID=2 PlayerID=1',
    '        tag=HERO_ENTITY value=64',
    '    Player EntityID=3 PlayerID=2',
    '        tag=HERO_ENTITY value=66',
    'TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1',
    'TAG_CHANGE Entity=2 tag=FIRST_PLAYER value=1',
    'TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1', // 对手 1 先到，无我方 0
  ));
  assert.equal(p.snapshot()?.isMyTurn, false);
  p.feed(lines(
    'TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=0',
    'TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1',
    'TAG_CHANGE Entity=GameEntity tag=TURN value=2',
    'TAG_CHANGE Entity=2 tag=IS_CURRENT_TURN_AN_EXTRA_TURN value=1',
  ));
  assert.equal(p.snapshot()?.isMyTurn, true);
});

test('P1-2: 告警与 lethalText 严格区分对手回合时态', () => {
  const oppTurn = makeSnap({
    turn: 36,
    isMyTurn: false,
    me: { health: 10, armor: 0 },
    opponent: {
      minions: [{ id: 1, name: '大怪', cardId: 'TEST', atk: 12, health: 10, maxHealth: 10, taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false, cantAttack: false, spellPower: 0, canAttack: true }],
    },
    boardAttack: { mine: 0, theirs: 12 },
  });
  const alertsOpp = detectAlerts({ before: null, now: oppTurn, alertHealth: 10, swarmCount: 5 });
  const threatOpp = alertsOpp.find((a) => a.id === 'lethal-threat');
  assert.ok(threatOpp);
  assert.match(threatOpp.text, /他此刻就够斩杀/);
  assert.doesNotMatch(threatOpp.text, /下回合/);
  const lTextOpp = lethalText(oppTurn);
  assert.match(lTextOpp, /当前是对手回合，无法操作；以下仅作我方下回合参考/);

  const myTurn = makeSnap({ ...oppTurn, turn: 37, isMyTurn: true });
  const threatMy = detectAlerts({ before: null, now: myTurn, alertHealth: 10, swarmCount: 5 }).find((a) => a.id === 'lethal-threat');
  assert.ok(threatMy);
  assert.match(threatMy.text, /若这回合不解场\/架墙，他下回合够斩杀/);
});

test('P1-3: 记牌器 entityId 去重与同名饮料法术（银樽海韵）聚合', () => {
  const makeEv = (entityId, cardId) => ({ entityId, cardId, name: '银樽海韵', cost: 1, turn: 35, isCreated: cardId !== 'VAC_520' });
  const snap = buildTrackerSnapshot({
    turn: 35,
    localPlayerId: 1,
    meta: { gameType: 'GT_RANKED', formatType: 'FT_STANDARD', scenarioId: 2 },
    me: { heroClass: '战士', deckCount: 10, drawnFromDeck: [], playedCards: [], graveyardCards: [], knownInDeck: [], handCards: [] },
    opponent: {
      heroClass: '法师',
      deckCount: 10,
      playedCards: [makeEv(101, 'VAC_520'), makeEv(102, 'VAC_520t'), makeEv(103, 'VAC_520t2')],
      graveyardMinions: [],
      graveyardSpells: [makeEv(101, 'VAC_520'), makeEv(102, 'VAC_520t'), makeEv(103, 'VAC_520t2')],
      secrets: [],
      revealedSecrets: [],
      quests: [{ entityId: 24, cardId: 'TLC_EVENT_400', name: '围攻城门', kind: 'side_quest', progress: 1, total: 3, enteredTurn: 2 }],
      sigils: [{ entityId: 180, cardId: 'DEEP_013t', name: '邪能陷隙', kind: 'sigil' }],
      objectives: [{ entityId: 111, cardId: 'BE_726', name: '克苏恩仪式', kind: 'ritual', progress: 1, total: 2, countdown: 1 }],
      handCards: [],
    },
  });
  const silver = snap.opponent.keyCardsUsed.filter((x) => x.name === '银樽海韵');
  assert.equal(silver.length, 1, '银樽海韵变体必须聚合成一条');
  assert.equal(silver[0].count, 3, 'entityId 去重后精确计 3 次而非 6 次');
  const m = renderTrackerForModel(snap);
  assert.match(m, /银樽海韵×3/);
  assert.doesNotMatch(m, /银樽海韵×2、银樽海韵×2/);
  assert.match(m, /支线任务：围攻城门 1\/3/);
  assert.match(m, /邪能陷隙\(咒符\)/);
  assert.match(m, /克苏恩仪式 1\/2/);
  assert.match(renderTrackerForPrompt(snap), /支线任务：围攻城门 1\/3/);
});

test('P2-1: advice.ts 五项高频垃圾建议清理（空场单解/突袭重复/高血补刀/锻造/地标与负面铺敌预警）', () => {
  // 1) 地标赤红岩床保留「限受伤随从·休眠一回合」
  const locHand = readHand({
    mana: 4, coinCount: 0, coinMana: 0,
    handCards: [{ id: 1, cardId: 'DEEP_019', name: '赤红岩床', cost: 4, prepared: false, poweredUp: false }],
  });
  assert.match(locHand[0].note, /限受伤随从/);
  assert.match(locHand[0].note, /休眠一回合/);

  // 2) 空场不推无目标随从法术
  const emptyFoeSpell = makeSnap({
    me: {
      mana: 5, manaMax: 5, handCount: 1,
      handCards: [{ id: 2, cardId: 'AT_001', name: '炎枪术', cost: 5, prepared: false, poweredUp: false }],
    },
    opponent: { minions: [], health: 30 },
  });
  assert.equal(briefAdvice(emptyFoeSpell).kind, 'hold');

  // 3) 锻造余费 >= 2 提示可先花 2 费锻造
  const forgeSnap = makeSnap({
    me: {
      mana: 6, manaMax: 6, handCount: 2,
      handCards: [
        { id: 3, cardId: 'TTN_042', name: '独眼突击者', cost: 3, prepared: false, poweredUp: false },
        { id: 4, cardId: 'CS2_182', name: '冰风雪人', cost: 4, prepared: false, poweredUp: false },
      ],
    },
    opponent: { minions: [], health: 30 },
  });
  const forgeBrief = briefAdvice(forgeSnap);
  assert.match(forgeBrief.text, /可先花 2 费锻造 独眼突击者/);
  assert.doesNotMatch(forgeBrief.text, /没有更便宜的了/);

  // 4) 负面铺敌战吼（不败冠军）预警
  const champSnap = makeSnap({
    me: {
      mana: 8, manaMax: 8, handCount: 1,
      handCards: [{ id: 5, cardId: 'TIME_872', name: '不败冠军', cost: 8, prepared: false, poweredUp: false }],
    },
    opponent: { minions: [], health: 30 },
  });
  assert.match(briefAdvice(champSnap).text, /为对手铺场\/送随从/);

  // 5) 危险分支突袭牌不重复引用主线同一实体，且高血量对手不乱喊补刀
  const rushSnap = makeSnap({
    me: {
      mana: 5, manaMax: 5, health: 10, handCount: 1,
      handCards: [{ id: 60, cardId: 'TTN_042', name: '独眼突击者', cost: 3, prepared: false, poweredUp: false }],
    },
    opponent: {
      health: 40, maxHealth: 40, armor: 0,
      minions: [{ id: 70, name: '大怪', cardId: 'TEST', atk: 12, health: 3, maxHealth: 3, taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false, cantAttack: false, spellPower: 0, canAttack: true }],
    },
    boardAttack: { mine: 0, theirs: 12 },
  });
  const rushBrief = briefAdvice(rushSnap);
  const count = (rushBrief.text.match(/独眼突击者/g) ?? []).length;
  assert.ok(count <= 1, `主线已引用独眼突击者时不应重复引用: ${rushBrief.text}`);
  assert.doesNotMatch(rushBrief.text, /补刀/);

  // 6) 过载牌提示锁下回合水晶
  const ovSnap = makeSnap({
    me: {
      mana: 3, manaMax: 3, handCount: 1,
      handCards: [{ id: 80, cardId: 'EX1_238', name: '闪电箭', cost: 1, prepared: false, poweredUp: false }],
    },
    opponent: { minions: [], health: 30 },
  });
  assert.match(briefAdvice(ovSnap).text, /过载 1/);
});

test('返修 P1-1: 14 张任务/支线任务/任务线及 DEEP_013t 无标签兜底 0 误判，且全库真奥秘 0 漏判', () => {
  const missedSide = ['DRG_008', 'DRG_051', 'DRG_251', 'DRG_255', 'DRG_258', 'DRG_323'];
  const missedLine = ['SW_091', 'SW_313'];
  const missedQuest = ['ULD_140', 'ULD_155', 'ULD_724', 'UNG_116', 'UNG_940', 'UNG_942'];
  for (const id of missedSide) assert.equal(classifySecretZoneEntity({ cardId: id, tags: {} }), 'side_quest', `${id} 应兜底为 side_quest`);
  for (const id of missedLine) assert.equal(classifySecretZoneEntity({ cardId: id, tags: {} }), 'questline', `${id} 应兜底为 questline`);
  for (const id of missedQuest) assert.equal(classifySecretZoneEntity({ cardId: id, tags: {} }), 'quest', `${id} 应兜底为 quest`);
  assert.equal(classifySecretZoneEntity({ cardId: 'DEEP_013t', tags: {} }), 'sigil', 'DEEP_013t 邪能陷隙应兜底为 sigil');

  const cards = JSON.parse(readFileSync(new URL('../src/data/cards.json', import.meta.url), 'utf8')).cards;
  const full = JSON.parse(readFileSync(new URL('../src/data/cards_constructed.min.json', import.meta.url), 'utf8'));
  for (const [id, entry] of Object.entries(cards)) {
    const txt = ((full[id] && full[id].text) || '').replace(/<[^>]+>/g, '');
    if (/^(?:支线任务|任务线|任务)[：:]/m.test(txt)) {
      assert.notEqual(classifySecretZoneEntity({ cardId: id, tags: {} }), 'secret', `任务卡 ${id} 绝不可误判为 secret`);
    }
    if (/^奥秘(?:\s|$)/.test(entry[3] || '')) {
      assert.equal(classifySecretZoneEntity({ cardId: id, tags: {} }), 'secret', `真奥秘 ${id} 绝不可漏判`);
    }
  }
});

test('返修 P1-2: RLK_079/LEG_RLK_079 混合对称自伤与 ETC_334 过量治疗剥离', () => {
  for (const id of ['RLK_079', 'LEG_RLK_079']) {
    const fx = cardEffects(id);
    assert.equal(fx.battlecryTarget, 'symmetric', `${id} 应归为 symmetric`);
    assert.equal(fx.selfHeroDamage, 2, `${id} 自伤应为 2`);

    const lowSnap = makeSnap({
      me: { mana: 5, manaMax: 5, health: 2, armor: 0, handCount: 1, handCards: [{ id: 1, cardId: id, name: '喷毒尸骸', cost: 1, prepared: false, poweredUp: false }] },
      opponent: { health: 2, maxHealth: 30, armor: 0 },
    });
    assert.equal(planLethal(lowSnap).battlecryDamage, 0, `${id} 残血 2 不得报斩杀`);

    const okSnap = makeSnap({
      me: { mana: 5, manaMax: 5, health: 10, armor: 0, handCount: 1, handCards: [{ id: 1, cardId: id, name: '喷毒尸骸', cost: 1, prepared: false, poweredUp: false }] },
      opponent: { health: 2, maxHealth: 30, armor: 0 },
    });
    const okPlan = planLethal(okSnap);
    assert.equal(okPlan.battlecryDamage, 2);
    assert.match(okPlan.battlecries[0].tag ?? '', /自伤2/);
  }

  assert.equal(cardEffects('ETC_334').battlecryTarget, 'self', 'ETC_334 剥离过量治疗子句后必须归为 self');
  const etcSnap = makeSnap({
    me: { mana: 5, manaMax: 5, health: 20, handCount: 1, handCards: [{ id: 2, cardId: 'ETC_334', name: '碎心歌手赫达尼斯', cost: 4, prepared: false, poweredUp: false }] },
    opponent: { health: 4, maxHealth: 30, armor: 0 },
  });
  assert.equal(planLethal(etcSnap).battlecryDamage, 0, 'ETC_334 战吼打本随从绝不得算敌方斩杀');
});

test('返修 P1-3: 模拟 L134262-134264 换回合 MAIN_NEXT 瞬态不触发错位 T36·我的回合 告警', () => {
  const before = makeSnap({
    turn: 36, isMyTurn: false, step: 'MAIN_ACTION',
    me: { health: 10, armor: 0 },
    opponent: { minions: [{ id: 1, name: '大怪', cardId: 'TEST', atk: 5, health: 5, maxHealth: 5, taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false, cantAttack: false, spellPower: 0, canAttack: true }] },
    boardAttack: { mine: 0, theirs: 5 },
  });
  const transient = makeSnap({
    ...before, turn: 36, isMyTurn: true, step: 'MAIN_NEXT',
    opponent: { minions: [{ id: 1, name: '大怪', cardId: 'TEST', atk: 12, health: 5, maxHealth: 5, taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false, cantAttack: false, spellPower: 0, canAttack: true }] },
    boardAttack: { mine: 0, theirs: 12 },
  });
  assert.deepEqual(detectAlerts({ before, now: transient, alertHealth: 10, swarmCount: 5 }), [], 'MAIN_NEXT 瞬态帧不得产出错位告警');

  const settled = makeSnap({ ...transient, turn: 37, isMyTurn: true, step: 'MAIN_READY' });
  const alerts = detectAlerts({ before, now: settled, alertHealth: 10, swarmCount: 5 });
  assert.ok(alerts.some((a) => a.id === 'lethal-threat'), '进入 T37 MAIN_READY 后应正常触发 lethal-threat');
});

test('返修 P2-1/P2-2: danger 分支不败冠军附带填场风险提示且 ENV_PROMPT 回合归属措辞一致', () => {
  const dangerSnap = makeSnap({
    turn: 35,
    me: {
      mana: 10, manaMax: 10, health: 16, armor: 0, handCount: 1,
      handCards: [{ id: 90, cardId: 'TIME_872', name: '不败冠军', cost: 8, prepared: false, poweredUp: false }],
    },
    opponent: {
      health: 40, maxHealth: 40, armor: 0,
      minions: [{ id: 91, name: '大怪', cardId: 'TEST', atk: 17, health: 20, maxHealth: 20, taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false, cantAttack: false, spellPower: 0, canAttack: true }],
    },
    boardAttack: { mine: 0, theirs: 17 },
  });
  const brief = briefAdvice(dangerSnap);
  assert.equal(brief.kind, 'danger');
  assert.match(brief.text, /不败冠军/);
  assert.match(brief.text, /注意战吼会为对手填场，防送嘲讽\/频率/);

  const envPrompt = readFileSync(new URL('../ENV_PROMPT.md', import.meta.url), 'utf8');
  assert.match(envPrompt, /【我方行动\/对手行动】/);
  assert.match(envPrompt, /〔T·我的回合\/对手回合〕/);
});
