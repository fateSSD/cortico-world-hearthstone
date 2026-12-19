/**
 * 复核返修专项：隐私白名单/run 隔离、建议对齐语义（游标时间矛盾、换牌回合 0、同名双持、顺序、目标、保留、自动施放）、
 * 分类器（对手回合/起手硬币/攻击时嘲讽）、策略 10/9 门控、单写者/写失败/坏档/滚动墓碑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LearningStore, aggregateLearning, buildLearningAdviceContext, classifyDecisions, correlateSuggestions,
  emptyLearningData, formatLearningEvidence, isTrustedSpokenSay, normalizeLearningSettings, parseSpokenPlan,
  validateLearningData, validatePlanRules,
} from '../src/learning.ts';

const settings = (o = {}) => normalizeLearningSettings({ enabled: true, minGames: 5, minShare: 0.70, minStrategyGames: 10, keepGames: 200, ...o });
const scope = (o = {}) => ({
  profileKey: 'local-user', mode: 'GT_RANKED:FT_STANDARD', deckFingerprint: 'deckA', myClass: '圣骑士', oppClass: '战士', versionKey: 'hs-1', ...o,
});
const visible = (o = {}) => ({
  turn: 16, isMyTurn: true, step: 'MAIN_ACTION',
  myMana: 9, myManaMax: 9, myHealth: 15, myArmor: 0, oppHealth: 7, oppArmor: 0,
  myHeroAttack: 0, myHeroCanAttack: false,
  myHand: [], myBoard: [{ id: 153, cardId: 'TIME_700t', name: '时序幼龙', atk: 4, health: 4, canAttack: true }],
  oppBoard: [{ id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6, taunt: true, canAttack: true }],
  oppHandCount: 1, myDeckCount: 10, oppDeckCount: 10, ...o,
});
const HAND = [
  { id: 49, cardId: 'BE_142', name: '投身战争', cost: 9 },
  { id: 59, cardId: 'EDR_258', name: '坚韧的托雷斯', cost: 5 },
  { id: 117, cardId: 'CATA_479', name: '飞龙机动', cost: 4 },
];
const T16STATE = visible({ myHand: HAND });
const ACTIONS = [
  { seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯', observedAt: '2026-12-19T15:33:56+08:00' },
  { seq: 8, turn: 16, who: 'me', kind: 'play', entityId: 117, cardId: 'CATA_479', cardName: '飞龙机动', observedAt: '2026-12-19T15:33:57+08:00' },
  { seq: 9, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙', targetEntityId: 158, targetKind: 'minion', targetName: '钢铁魔像', observedAt: '2026-12-19T15:33:58+08:00' },
];
const TURN_EVENT = {
  type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 119535, ts: '2026-12-19T15:33:49.114+08:00',
  text: '第 16 回合,轮到我。\n建议:不过对面有 1 个嘲讽挡着(共 6 血),你的攻击得先过墙,按费打:坚韧的托雷斯(5费 3/4 嘲讽 圣盾)、剑龙骑术(3费 +2/+6 召唤),剩 1 费(没有更便宜的了)。',
  delivered: true,
};
const SAY = {
  type: 'desktop-pet.self', source: 'desktop-pet', senderKey: 'desktop-pet.self', cursor: 119538, ts: '2026-12-19T15:33:54.824+08:00',
  origin: 'external', contextDelivery: 'archive-only',
  meta: { kind: 'say', beats: [{ text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。' }] },
  text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。',
};
const sayText = (text, extra = {}) => ({ ...SAY, ...extra, text, meta: { ...SAY.meta, beats: [{ text }] } });
const baseInput = (o = {}) => ({
  gameId: 'g', actions: ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
  deliveredEvents: [TURN_EVENT], says: [SAY], ...o,
});

/* ---------- ① 隐私 ---------- */

test('隐私白名单：普通消息/非 self/空 beats/internal/deliver 一律丢弃；目标不匹配丢弃且不落原文', () => {
  const secret = '私密标记_9f3a_PRIVATE';
  assert.equal(isTrustedSpokenSay(SAY), true);
  assert.equal(isTrustedSpokenSay({ ...SAY, type: 'desktop-pet.message' }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, source: 'desktop-pet-message' }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, senderKey: 'desktop-pet.other' }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, meta: { kind: 'say', beats: [] } }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, meta: { kind: 'say', beats: [{ text: '  ' }] } }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, meta: { kind: 'activity', beats: [{ text: 'x' }] } }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, origin: 'internal' }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, contextDelivery: 'deliver' }), false);
  assert.equal(isTrustedSpokenSay({ ...SAY, text: '' }), false);

  const out = correlateSuggestions({
    ...baseInput(),
    says: [
      { ...SAY, cursor: 100, type: 'desktop-pet.message', text: `普通消息 ${secret}` },
      { ...SAY, cursor: 101, source: 'other', text: `外部 ${secret}` },
      { ...SAY, cursor: 102, meta: { kind: 'say', beats: [] }, text: `未完成 ${secret}` },
      { ...SAY, cursor: 103, origin: 'internal', text: `内部 ${secret}` },
      { ...SAY, cursor: 104, contextDelivery: 'deliver', text: `未完成投递 ${secret}` },
      // 可信播报，但「撞…的<私密标记>」不在当时可见场面 → 目标丢弃，不得写入任意原文
      sayText(`投身战争 满 9 费砸出去，撞 6/6 的${secret}`, { cursor: 119539 }),
    ],
  });
  const speech = out.suggestions.filter((s) => s.source === 'speech');
  assert.equal(speech.length, 1);
  assert.equal(speech[0].plan.cards[0].name, '投身战争');
  assert.equal(speech[0].plan.targetName, undefined);
  const raw = JSON.stringify(out);
  assert.equal(raw.includes(secret), false, '不得落任何原文/私密标记');
  assert.equal(raw.includes('普通消息'), false);
  assert.equal(raw.includes('盾挡反伤'), false);
  assert.ok(speech[0].spokenHash && speech[0].spokenHash.length <= 16, '只留哈希');

  // 目标匹配可见场面时才保存结构化卡名/实体/卡Id
  const good = parseSpokenPlan('投身战争 撞 6/6 的钢铁魔像', HAND, { oppBoard: T16STATE.oppBoard });
  assert.equal(good.targetName, '钢铁魔像');
  assert.equal(good.targetEntityId, 158);
  assert.equal(good.targetCardId, 'BE_561t');
  const bad = parseSpokenPlan(`投身战争 撞 6/6 的${secret}`, HAND, { oppBoard: T16STATE.oppBoard });
  assert.equal(bad.targetName, undefined);
  assert.equal(JSON.stringify(bad).includes(secret), false);
});

test('外实例隔离：同窗口其他 run 的 desktop-pet.self say 不得关联/落盘；带 run 但无法匹配当前 run 也丢弃', () => {
  const out = correlateSuggestions({
    ...baseInput({
      deliveredEvents: [{ ...TURN_EVENT, run: 'runA' }],
      says: [
        sayText('投身战争 满 9 费砸出去', { cursor: 119540, run: 'runB' }),
        sayText('坚韧的托雷斯 打出去', { cursor: 119541, run: 'runC' }),
      ],
      runs: ['runA'],
    }),
  });
  assert.equal(out.suggestions.filter((s) => s.source === 'speech').length, 0);
  // 当前 run 未知（未给 runs）时，带 run 的事件同样不硬配
  const outUnknown = correlateSuggestions({
    ...baseInput({
      deliveredEvents: [{ ...TURN_EVENT, run: 'runA' }],
      says: [{ ...SAY, cursor: 119540, run: 'runB' }],
    }),
  });
  assert.equal(outUnknown.suggestions.filter((s) => s.source === 'speech').length, 0);
  // 匹配当前 run 的才接受
  const ok = correlateSuggestions({
    ...baseInput({
      deliveredEvents: [{ ...TURN_EVENT, run: 'runA' }],
      says: [{ ...SAY, cursor: 119540, run: 'runA' }],
      runs: ['runA'],
    }),
  });
  assert.equal(ok.suggestions.filter((s) => s.source === 'speech').length, 1);
});

/* ---------- ② 对齐与对照语义 ---------- */

test('游标/时间矛盾不硬配；晚到含等号；换牌回合 0 保留且不硬算不同', () => {
  // 游标在 ext 之后，但时间早于 ext → 顺序矛盾，不配 ext，turn/association unknown，不生成对照
  const contradiction = correlateSuggestions(baseInput({
    says: [{ ...SAY, cursor: 119540, ts: '2026-12-19T15:33:40.000+08:00' }],
  }));
  const sp1 = contradiction.suggestions.find((s) => s.source === 'speech');
  assert.ok(sp1);
  assert.equal(sp1.association, 'unknown');
  assert.equal(sp1.comparison, undefined);
  const ext1 = contradiction.suggestions.find((s) => s.source === 'extension');
  assert.equal(ext1.comparison, undefined, '存在未唯一关联播报时扩展建议也不生成对照');

  // 晚到等号：say 时刻 == 首条我方动作时刻 → 不算 before
  const equal = correlateSuggestions(baseInput({
    says: [sayText('坚韧的托雷斯 打出去', { ts: '2026-12-19T15:33:56.000+08:00' })],
  }));
  const sp2 = equal.suggestions.find((s) => s.source === 'speech');
  assert.equal(sp2.association, 'late');
  assert.equal(sp2.comparison, undefined);

  // 换牌回合 0：delivered hearthstone.mulligan 必须记录，无牌局动作不硬算不同
  const mull = {
    type: 'hearthstone.mulligan', source: 'hearthstone', senderKey: 'hearthstone.mulligan:abc', cursor: 50, ts: '2026-12-19T15:26:50.000+08:00',
    text: '换牌阶段：我先手，起手 2 张 —— 冰风雪人（2 费）、寒冰箭（2 费）。\n建议留 冰风雪人（2 费），换掉 寒冰箭（2 费）。',
  };
  const outMull = correlateSuggestions({
    gameId: 'g-mul', actions: ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [mull], says: [],
  });
  const extM = outMull.suggestions.find((s) => s.source === 'extension');
  assert.ok(extM, '换牌回合 0 不得被 gameTurns 过滤');
  assert.equal(extM.turn, 0);
  assert.equal(extM.eventType, 'hearthstone.mulligan');
  assert.ok(extM.plan.cards.length >= 2);
  assert.equal(extM.comparison, undefined, '回合 0 无牌局动作不硬算 different');
});

test('同名双持：播报只有名字且手牌有 ≥2 同名实体 → ambiguous，不硬配 entityId，对照 unknown', () => {
  const dupState = visible({ myHand: [...HAND, { id: 64, cardId: 'BE_142', name: '投身战争', cost: 9 }] });
  const out = correlateSuggestions(baseInput({
    turnStates: [{ turn: 16, state: dupState }],
    says: [sayText('投身战争 满 9 费砸出去')],
  }));
  const sp = out.suggestions.find((s) => s.source === 'speech');
  assert.ok(sp);
  assert.equal(sp.plan.cards[0].ambiguous, true);
  assert.equal(sp.plan.cards[0].entityId, undefined);
  assert.equal(sp.comparison.outcome, 'unknown');
});

test('顺序：计划两张实际倒序出牌 → partial 不是 match；打错目标不是 match；自动施放不算执行', () => {
  const reverseSay = sayText('先打 坚韧的托雷斯，再打 飞龙机动。');
  const reverseActions = [
    { seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 117, cardId: 'CATA_479', cardName: '飞龙机动', observedAt: '2026-12-19T15:33:56+08:00' },
    { seq: 8, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯', observedAt: '2026-12-19T15:33:57+08:00' },
  ];
  const rev = correlateSuggestions(baseInput({ actions: reverseActions, says: [reverseSay] }));
  const spRev = rev.suggestions.find((s) => s.source === 'speech');
  assert.equal(spRev.comparison.outcome, 'partial', '倒序执行不得算 match');

  // 目标错误：播报投身战争撞钢铁魔像，实际攻击打别的随从
  const wrongTargetState = visible({
    myHand: HAND,
    oppBoard: [
      { id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6, taunt: true, canAttack: true },
      { id: 159, cardId: 'X9', name: '别的随从', atk: 2, health: 2, canAttack: true },
    ],
  });
  const wrongTargetActions = [
    { seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争', observedAt: '2026-12-19T15:33:56+08:00' },
    { seq: 8, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙', targetEntityId: 159, targetKind: 'minion', targetName: '别的随从', observedAt: '2026-12-19T15:33:57+08:00' },
  ];
  const wrong = correlateSuggestions(baseInput({
    actions: wrongTargetActions, turnStates: [{ turn: 16, state: wrongTargetState }], says: [SAY],
  }));
  const spWrong = wrong.suggestions.find((s) => s.source === 'speech');
  assert.notEqual(spWrong.comparison.outcome, 'match', '打错目标不算 match');

  // 自动施放不算玩家执行
  const autoActions = [
    { seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯', autoCast: true, source: 'auto_cast', observedAt: '2026-12-19T15:33:56+08:00' },
  ];
  const auto = correlateSuggestions(baseInput({
    actions: autoActions, says: [sayText('坚韧的托雷斯 打出去。')],
  }));
  const spAuto = auto.suggestions.find((s) => s.source === 'speech');
  assert.equal(spAuto.comparison.outcome, 'different', '自动施放不能让建议牌算已执行');
});

test('保留（hold）：主动打出被建议保留的牌=不同；未打/自动施放=一致；无具体牌名不编结论', () => {
  const holdSay = sayText('留着 投身战争，别乱花。');
  const attackOnly = [{ seq: 7, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙', targetEntityId: 158, targetKind: 'minion', targetName: '钢铁魔像', observedAt: '2026-12-19T15:33:56+08:00' }];
  const ok = correlateSuggestions(baseInput({ actions: attackOnly, says: [holdSay] }));
  const spOk = ok.suggestions.find((s) => s.source === 'speech');
  assert.equal(spOk.plan.kind, 'hold');
  assert.equal(spOk.comparison.outcome, 'match');

  const played = [{ seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争', observedAt: '2026-12-19T15:33:56+08:00' }];
  const bad = correlateSuggestions(baseInput({ actions: played, says: [holdSay] }));
  assert.equal(bad.suggestions.find((s) => s.source === 'speech').comparison.outcome, 'different');

  const autoHold = [{ seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争', autoCast: true, source: 'auto_cast', observedAt: '2026-12-19T15:33:56+08:00' }];
  const still = correlateSuggestions(baseInput({ actions: autoHold, says: [holdSay] }));
  assert.equal(still.suggestions.find((s) => s.source === 'speech').comparison.outcome, 'match', '自动施放不等于主动打出保留牌');

  const vague = correlateSuggestions(baseInput({ actions: attackOnly, says: [sayText('这回合先别乱花，留着。')] }));
  const spVague = vague.suggestions.find((s) => s.source === 'speech');
  assert.equal(spVague.comparison.outcome, 'unknown', '只有 hold 没有具体牌名不编确定结论');
});

test('无播报时扩展建议：投递时间早于首动作才用 ext.plan 对照；晚到/无法比较不算对照', () => {
  const ok = correlateSuggestions(baseInput({ says: [] }));
  const extOk = ok.suggestions.find((s) => s.source === 'extension');
  assert.equal(extOk.comparison.outcome, 'partial');
  const late = correlateSuggestions(baseInput({
    says: [],
    deliveredEvents: [{ ...TURN_EVENT, ts: '2026-12-19T15:34:05.000+08:00' }],
  }));
  const extLate = late.suggestions.find((s) => s.source === 'extension');
  assert.equal(extLate.comparison, undefined, '扩展投递晚于动作不算对照');
});

/* ---------- ④ 分类器与策略门控 ---------- */

function tradeFact(gameId, choice, state, opts = {}) {
  const sc = scope(opts.scope ?? {});
  return {
    gameId, schemaVersion: 1, startedAt: '', endedAt: '', mode: sc.mode, versionKey: sc.versionKey,
    deckFingerprint: sc.deckFingerprint, myClass: '圣骑士', oppClass: sc.oppClass, localPlayerId: 2,
    profileKey: sc.profileKey, eligible: opts.eligible !== false, turns: 8, opening: null,
    actions: [{ seq: 1, turn: state.turn, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵',
      targetKind: choice === 'face' ? 'hero' : 'minion', targetEntityId: choice === 'face' ? 99 : 2, stateBefore: state }],
  };
}

function resourceData(n, choice, opts = {}) {
  const hand = opts.hand ?? [
    { id: 1, cardId: 'CS2_182', name: '冰风雪人', cost: 2 },
    { id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2 },
  ];
  const state = visible({ turn: 8, myMana: 4, myManaMax: 4, myHand: hand, myBoard: [], oppBoard: [], ...(opts.state ?? {}) });
  const facts = Array.from({ length: n }, (_, i) => ({
    gameId: `res-${choice}-${i}`, schemaVersion: 1, startedAt: '', endedAt: '', mode: scope().mode,
    versionKey: 'hs-1', deckFingerprint: 'deckA', myClass: '法师', oppClass: '战士', localPlayerId: 2,
    profileKey: 'local-user', eligible: true, turns: 8, opening: null,
    turnStates: [{ turn: 8, state }],
    actions: [{
      seq: 1, turn: 8, who: 'me',
      kind: choice === 'commit' ? 'play' : 'attack',
      ...(choice === 'commit' ? { entityId: 2, cardId: 'CS2_024', cardName: '寒冰箭', source: 'player_hand' } : { entityId: 9, cardId: 'X9', cardName: '我方兵', targetKind: 'hero' }),
      stateBefore: state,
    }],
  }));
  return { facts, state };
}

test('分类器：对手回合不产 hold 样本；硬币不算起手留牌；出牌后攻击时敌人有嘲讽不记主动解场', () => {
  // 对手回合：state.isMyTurn=false 即使有资源可操作也不产 resource 样本
  const { facts } = resourceData(1, 'hold', { state: { isMyTurn: false } });
  assert.equal(classifyDecisions(facts[0]).some((d) => d.category === 'resource'), false);

  // 起手含硬币：opening 里硬币不算留换样本
  const openingFact = {
    gameId: 'coin-opening', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'm', versionKey: 'v', deckFingerprint: 'd',
    myClass: '圣骑士', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 1,
    opening: { first: false, cards: [
      { entityId: 1, cardId: 'CS2_182', name: '冰风雪人', cost: 2, kept: true },
      { entityId: 2, cardId: 'BE_142', name: '投身战争', cost: 9, kept: false },
      { entityId: 3, cardId: 'GAME_005', name: '幸运币', cost: 0, kept: true },
    ] },
    actions: [],
  };
  const md = classifyDecisions(openingFact).filter((d) => d.category === 'mulligan');
  assert.equal(md.length, 2, '硬币不得计入起手留牌样本');

  // 出牌前快照无嘲讽，但首次攻击动作 stateBefore 对手已有嘲讽 → 被迫攻击嘲讽不计主动解场
  const playState = visible({ turn: 8, myMana: 4, myManaMax: 4, myHealth: 25, oppBoard: [{ id: 2, cardId: 'X2', name: '敌方兵', atk: 4, health: 4 }] });
  const attackState = visible({ turn: 8, myMana: 4, myManaMax: 4, myHealth: 25, oppBoard: [{ id: 2, cardId: 'X2', name: '嘲讽墙', atk: 2, health: 6, taunt: true }] });
  const forced = {
    gameId: 'forced', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'm', versionKey: 'v', deckFingerprint: 'd',
    myClass: '圣骑士', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 8,
    opening: null,
    actions: [
      { seq: 1, turn: 8, who: 'me', kind: 'play', entityId: 5, cardId: 'X5', cardName: '出牌', stateBefore: playState },
      { seq: 2, turn: 8, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵', targetKind: 'minion', targetEntityId: 2, stateBefore: attackState },
    ],
  };
  assert.equal(classifyDecisions(forced).some((d) => d.category === 'trade_face'), false);
  // 正常无嘲讽首攻 → 有明确解场样本
  const normal = { ...forced, actions: [forced.actions[1]] };
  const normalAttackState = { ...attackState, oppBoard: [{ id: 2, cardId: 'X2', name: '敌方兵', atk: 4, health: 4 }] };
  normal.actions[0].stateBefore = normalAttackState;
  assert.equal(classifyDecisions(normal).find((d) => d.category === 'trade_face')?.choice, 'clear');
});

test('策略门控：同场景两路线 10/9 都不展示也不注入；10/10 才展示并带各自胜负平未知与样本量', () => {
  const state = visible({ turn: 8, myMana: 4, myManaMax: 4, myHealth: 25, oppBoard: [{ id: 2, cardId: 'X2', name: '敌方兵', atk: 4, health: 4 }] });
  const mk = (prefix, n, choice) => Array.from({ length: n }, (_, i) => tradeFact(`${prefix}-${i}`, choice, state));
  const makeData = (a, b) => {
    const facts = [...mk('clear', a, 'clear'), ...mk('face', b, 'face')];
    const data = emptyLearningData();
    data.facts = facts;
    data.results = facts.map((f, i) => ({ gameId: f.gameId, result: i % 4 === 0 ? 'tied' : i % 5 === 0 ? 'unknown' : i % 2 ? 'lost' : 'won', endedBy: 'normal', turns: 8 }));
    return data;
  };
  const d109 = makeData(10, 9);
  const agg109 = aggregateLearning(d109, settings());
  assert.equal(agg109.strategies.every((s) => s.displayable === false), true, '10/9 两条路线都不展示');
  const ev109 = formatLearningEvidence(d109, settings(), scope());
  assert.equal(/先解场路线|先打脸路线/.test(ev109), false, '未达门控不展示路线观察');
  assert.match(ev109, /样本不足不推胜率优劣/);
  const ctx109 = buildLearningAdviceContext(d109, settings(), scope(), state);
  assert.equal(ctx109.notes.some((n) => n.includes('先解场路线') || n.includes('先打脸路线')), false, '10/9 不注入路线观察');

  const d1010 = makeData(10, 10);
  const agg1010 = aggregateLearning(d1010, settings());
  const shown = agg1010.strategies.filter((s) => s.displayable);
  assert.equal(shown.length, 2);
  const sClear = shown.find((s) => s.route === 'clear');
  const sFace = shown.find((s) => s.route === 'face');
  assert.equal(sClear.games, 10);
  assert.equal(sFace.games, 10);
  assert.equal(sClear.wins + sClear.losses + sClear.ties + sClear.unknown, 10);
  assert.ok(sClear.ties > 0 && sClear.unknown > 0, '平局/未知单列');
  const ev1010 = formatLearningEvidence(d1010, settings(), scope());
  assert.match(ev1010, /先解场路线 10 局 .*（仅观察、非因果、样本量 10）/);
  assert.match(ev1010, /先打脸路线 10 局 .*（仅观察、非因果、样本量 10）/);
  const ctx1010 = buildLearningAdviceContext(d1010, settings(), scope(), state);
  assert.ok(ctx1010.notes.length <= 2);
  assert.ok(ctx1010.notes.some((n) => /先解场路线|先打脸路线/.test(n)));
});

/* ---------- ③ 存储：写失败/坏档/单写者/墓碑 ---------- */

function simpleFact(id) {
  const sc = scope();
  const state = visible({ turn: 8, myMana: 4, myManaMax: 4, myHand: [{ id: 7, cardId: 'CS2_024', name: '寒冰箭', cost: 2 }], myBoard: [], oppBoard: [] });
  return {
    gameId: id, schemaVersion: 1, startedAt: '', endedAt: '', mode: sc.mode, versionKey: sc.versionKey,
    deckFingerprint: sc.deckFingerprint, myClass: '法师', oppClass: sc.oppClass, localPlayerId: 2, profileKey: sc.profileKey,
    eligible: true, turns: 8, opening: null, turnStates: [{ turn: 8, state }],
    actions: [{ seq: 1, turn: 8, who: 'me', kind: 'play', entityId: 7, cardId: 'CS2_024', cardName: '寒冰箭', source: 'player_hand', stateBefore: state }],
  };
}

test('写失败：clear 不报成功且回滚旧数据；滚动淘汰旧局后补报不复活；两个实例交替写不互相覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-store2-'));
  try {
    const store = new LearningStore(dir, { getSettings: () => settings({ keepGames: 3 }) });
    store.recordGame(simpleFact('a'), { gameId: 'a', result: 'won', endedBy: 'normal', turns: 8 });
    const fileBefore = readFileSync(store.filePath, 'utf8');
    // 制造写盘失败：保留 filePath 可读旧档，把 dir 指向一个已存在文件使 mkdirSync 失败
    const blocked = join(dir, 'blocked');
    writeFileSync(blocked, 'not-a-dir');
    const originalDir = store.dir;
    store.dir = blocked;
    assert.equal(store.clear(), false, '写失败不得报清空成功');
    assert.deepEqual(store.snapshotData().facts.map((f) => f.gameId), ['a'], '失败后内存回滚保留旧数据');
    assert.equal(readFileSync(store.filePath, 'utf8'), fileBefore, '磁盘旧档未被破坏');
    store.dir = originalDir;

    // 滚动上限 3：写入 4 局后淘汰 a，补报 a 不得复活/挤掉新局
    for (const id of ['b', 'c', 'd']) store.recordGame(simpleFact(id), { gameId: id, result: 'won', endedBy: 'normal', turns: 8 });
    assert.deepEqual(store.snapshotData().facts.map((f) => f.gameId), ['b', 'c', 'd']);
    assert.equal(store.recordGame(simpleFact('a'), { gameId: 'a', result: 'won', endedBy: 'normal', turns: 8 }), 'duplicate');
    assert.deepEqual(store.snapshotData().facts.map((f) => f.gameId), ['b', 'c', 'd']);
    assert.ok(store.snapshotData().retiredIds.includes('a'), '淘汰旧局写入持久墓碑');

    // 单写者：两个独立实例交替写，写前重载合并，不丢更新、无残留 tmp
    const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-two-'));
    try {
      const s1 = new LearningStore(dir2, { getSettings: () => settings() });
      const s2 = new LearningStore(dir2, { getSettings: () => settings() });
      s1.recordGame(simpleFact('x1'), { gameId: 'x1', result: 'won', endedBy: 'normal', turns: 8 });
      s2.recordGame(simpleFact('x2'), { gameId: 'x2', result: 'lost', endedBy: 'normal', turns: 8 });
      for (let i = 0; i < 8; i += 1) {
        const st = i % 2 === 0 ? s1 : s2;
        const id = `t${i}`;
        assert.equal(st.recordGame(simpleFact(id), { gameId: id, result: 'won', endedBy: 'normal', turns: 8 }), 'recorded');
      }
      const ids1 = s1.snapshotData().facts.map((f) => f.gameId);
      const ids2 = s2.snapshotData().facts.map((f) => f.gameId);
      assert.equal(ids1.length, 10);
      assert.deepEqual(ids1, ids2);
      assert.deepEqual(ids1.slice(0, 2), ['x1', 'x2']);
      const files = readdirSync(dir2);
      assert.equal(files.some((f) => f.includes('.tmp-')), false, '不得残留临时文件');
      assert.doesNotThrow(() => JSON.parse(readFileSync(join(dir2, 'learning.json'), 'utf8')));
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('嵌套坏档深度校验：多种嵌套 null/坏对象/非数组均降级空数据不抛错，新局可重建', () => {
  const bads = [
    { ...emptyLearningData(), facts: [null] },
    { ...emptyLearningData(), facts: [{ gameId: 'g', eligible: true, actions: [null] }] },
    { ...emptyLearningData(), facts: [{ gameId: 'g', eligible: true, actions: [], opening: { first: true, cards: [null] } }] },
    { ...emptyLearningData(), facts: [{ gameId: 'g', eligible: true, actions: [], turnStates: [{ turn: 1, state: null }] }] },
    { ...emptyLearningData(), results: [null] },
    { ...emptyLearningData(), suggestions: [{ id: 's', gameId: 'g', plan: { cards: [null], actions: [] }, association: 'delivered' }] },
    { ...emptyLearningData(), suggestions: [{ id: 's', gameId: 'g', plan: { cards: [], actions: [] }, association: 'delivered', comparison: null }] },
    { ...emptyLearningData(), ruleErrors: [null] },
    { ...emptyLearningData(), excluded: [1] },
    { ...emptyLearningData(), clearedIds: {} },
    { ...emptyLearningData(), derived: { preferences: [null], strategies: [] } },
  ];
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-badnested-'));
  try {
    for (let i = 0; i < bads.length; i += 1) {
      writeFileSync(join(dir, 'learning.json'), JSON.stringify(bads[i]), 'utf8');
      const store = new LearningStore(dir, { getSettings: () => settings() });
      assert.doesNotThrow(() => store.status());
      assert.equal(store.isDegraded, true, `坏档 #${i} 应降级`);
      assert.equal(store.status().totalFacts, 0);
      assert.doesNotThrow(() => store.formatEvidence(scope()));
      assert.doesNotThrow(() => store.formatReview(scope()));
      assert.doesNotThrow(() => store.aggregate());
      assert.doesNotThrow(() => store.rebuild());
      assert.equal(store.recordGame(simpleFact(`recovered-${i}`), { gameId: `recovered-${i}`, result: 'won', endedBy: 'normal', turns: 8 }), 'recorded');
      assert.equal(store.status().totalFacts, 1, '坏档后新局可重建');
      assert.doesNotThrow(() => JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8')));
    }
    assert.throws(() => validateLearningData({ facts: [null], results: [] }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
