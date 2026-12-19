/**
 * 对局学习核心：三类选择分类、阈值/隔离、建议关联边界、存储生命周期。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LearningStore, aggregateLearning, buildLearningAdviceContext, buildReview, choiceText, classifyDecisions,
  computeGameId, correlateSuggestions, emptyLearningData, formatLearningEvidence, formatLearningStatus,
  formatReview, mulliganScenarioKey, normalizeLearningSettings, parseAdviceTextPlan, parseSpokenPlan,
  qualifiedPreference, resourceScenarioKey, resourceTypesOf, scopeContextFromFact, scopeKeyOf,
  tradeFaceScenarioKey, validatePlanRules,
} from '../src/learning.ts';

const settings = (o = {}) => normalizeLearningSettings({ enabled: true, minGames: 5, minShare: 0.70, minStrategyGames: 10, keepGames: 200, ...o });
const scope = (o = {}) => ({
  profileKey: 'local:2', mode: 'GT_RANKED:FT_STANDARD', deckFingerprint: 'deckA', myClass: '圣骑士', oppClass: '战士', versionKey: 'hs-1', ...o,
});

const visible = (o = {}) => ({
  turn: 8, isMyTurn: true, step: 'MAIN_ACTION',
  myMana: 4, myManaMax: 4, myHealth: 12, myArmor: 0, oppHealth: 20, oppArmor: 0,
  myHeroAttack: 0, myHeroCanAttack: false,
  myHand: [], myBoard: [{ id: 1, cardId: 'X1', name: '我方兵', atk: 5, health: 5, canAttack: true }],
  oppBoard: [{ id: 2, cardId: 'X2', name: '敌方兵', atk: 4, health: 4 }],
  oppHandCount: 1, myDeckCount: 20, oppDeckCount: 20, ...o,
});

function tradeFact(gameId, choice, opts = {}) {
  const st = visible(opts.state ?? {});
  const sc = opts.scope ?? scope();
  return {
    gameId,
    schemaVersion: 1,
    startedAt: '2026-12-19T15:00:00+08:00',
    endedAt: '2026-12-19T15:05:00+08:00',
    mode: sc.mode,
    versionKey: sc.versionKey,
    deckFingerprint: sc.deckFingerprint,
    myClass: '圣骑士',
    oppClass: sc.oppClass,
    localPlayerId: 2,
    profileKey: sc.profileKey,
    eligible: opts.eligible !== false,
    ...(opts.excludedReason ? { excludedReason: opts.excludedReason } : {}),
    turns: 8,
    opening: null,
    actions: [{
      seq: 10, turn: st.turn, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵',
      targetEntityId: choice === 'face' ? 99 : 2, targetKind: choice === 'face' ? 'hero' : 'minion', stateBefore: st,
    }],
  };
}

function resourceFact(gameId, choice, opts = {}) {
  const st = visible({
    myHand: [{ id: 7, cardId: 'CS2_024', name: '寒冰箭', cost: 2 }],
    turn: 4,
    myMana: 4,
    myManaMax: 4,
    ...(opts.state ?? {}),
  });
  const sc = opts.scope ?? scope();
  const actions = [{
    seq: 1, turn: st.turn, who: 'me', kind: choice === 'commit' ? 'play' : 'attack',
    ...(choice === 'commit'
      ? { entityId: 7, cardId: 'CS2_024', cardName: '寒冰箭', source: opts.autoCast ? 'auto_cast' : 'player_hand', autoCast: opts.autoCast === true, cost: 2 }
      : { entityId: 1, cardId: 'X1', cardName: '我方兵', targetKind: 'hero' }),
    stateBefore: st,
  }];
  return {
    gameId, schemaVersion: 1,
    startedAt: '2026-12-19T15:00:00+08:00', endedAt: '2026-12-19T15:05:00+08:00',
    mode: sc.mode, versionKey: sc.versionKey, deckFingerprint: sc.deckFingerprint,
    myClass: '圣骑士', oppClass: sc.oppClass, localPlayerId: 2, profileKey: sc.profileKey,
    eligible: opts.eligible !== false, turns: 4, opening: null, actions,
  };
}

function storeWith(facts, resOpts = {}, cfgOpts = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-'));
  const st = new LearningStore(dir, { getSettings: () => settings(cfgOpts), now: () => '2026-12-20T10:00:00+08:00' });
  for (const f of facts) {
    st.recordGame(f, { gameId: f.gameId, result: resOpts[f.gameId] ?? 'won', endedBy: 'normal', turns: f.turns });
  }
  return { dir, store: st };
}

function factWithId(id, choice = 'clear', opts = {}) {
  return tradeFact(id, choice, opts);
}

/* ---------- 分类与资源白名单 ---------- */

test('资源牌白名单：硬币/寒冰箭归类，自动施放不算玩家主动交出资源', () => {
  assert.deepEqual(resourceTypesOf({ cardId: 'GAME_005', name: '幸运币' }), ['coin']);
  assert.ok(resourceTypesOf({ cardId: 'CS2_024', name: '寒冰箭' }).includes('removal'));
  const auto = resourceFact('g-auto', 'commit', { autoCast: true });
  const d = classifyDecisions(auto);
  const res = d.find((x) => x.category === 'resource');
  assert.ok(res);
  assert.equal(res.choice, 'hold', '自动施放不应被算成交出资源');
});

test('资源白名单覆盖真实紧凑 cardNote：火球术/寒冰箭/烈焰风暴/抽牌/回血/加速/硬币', () => {
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_029' }), ['removal'], '火球术=伤害6 单解');
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_024' }), ['removal'], '寒冰箭=冻结 伤害3');
  const blast = resourceTypesOf({ cardId: 'CS2_032' });
  assert.ok(blast.includes('aoe') && blast.includes('removal'), '烈焰风暴=伤害5群随从');
  assert.ok(resourceTypesOf({ cardId: 'EX1_277' }).includes('aoe'), '奥术飞弹=伤害3群随机 归群伤');
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_023' }), ['draw'], '奥术智慧=抽两张牌');
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_041' }), ['heal'], '先祖治疗=恢复所有生命值');
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_013' }), ['ramp'], '野性成长=获得一个空的法力水晶');
  assert.deepEqual(resourceTypesOf({ cardId: 'EX1_169' }), ['ramp'], '激活=本回合获得法力水晶');
  assert.deepEqual(resourceTypesOf({ cardId: 'GAME_005' }), ['coin']);
  assert.deepEqual(resourceTypesOf({ cardId: 'EX1_011' }), ['heal'], '巫医=2/1 战吼 奶2 → 回血资源');
  // 纯站场随从（有水元素冻结字眼/火元素战吼伤害）不因摘要误判为可交资源牌
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_033' }), []);
  assert.deepEqual(resourceTypesOf({ cardId: 'CS2_042' }), []);
});

test('多张资源牌：pivot 是群伤但实际打出另一张可用单解 → 交资源；硬币/已生成牌主动打出算 commit', () => {
  const mkFact = (gameId, hand, actions, turn = 8) => {
    const state = visible({ turn, myMana: 7, myManaMax: 7, myHand: hand, myBoard: [], oppBoard: [] });
    return {
      gameId, schemaVersion: 1, startedAt: '', endedAt: '', mode: 'm', versionKey: 'v', deckFingerprint: 'd',
      myClass: '法师', oppClass: '战士', localPlayerId: 2, profileKey: 'local:2', eligible: true, turns: turn,
      opening: null, turnStates: [{ turn, state }],
      actions: actions.map((a, i) => ({ seq: i + 1, turn, who: 'me', stateBefore: state, ...a })),
    };
  };
  const handAB = [
    { id: 1, cardId: 'CS2_032', name: '烈焰风暴', cost: 7 },
    { id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2 },
  ];
  const factPlayRemoval = mkFact('m1', handAB, [
    { kind: 'play', entityId: 2, cardId: 'CS2_024', cardName: '寒冰箭', source: 'player_hand', cost: 2 },
  ]);
  const res1 = classifyDecisions(factPlayRemoval).find((d) => d.category === 'resource');
  assert.ok(res1);
  assert.equal(res1.choice, 'commit', '打出同回合可用的另一张资源牌应算交资源，而不是因为 pivot 是 aoe 就判 hold');
  assert.match(res1.scenarioKey, /res=aoe/);

  const factHold = mkFact('m2', handAB, []);
  const res2 = classifyDecisions(factHold).find((d) => d.category === 'resource');
  assert.equal(res2?.choice, 'hold');

  // 衍生/已生成硬币在手里，由玩家主动打出（source=generated, created=true）→ commit
  const handCoin = [{ id: 3, cardId: 'GAME_005', name: '幸运币', cost: 0, created: true }];
  const factCoin = mkFact('m3', handCoin, [
    { kind: 'play', entityId: 3, cardId: 'GAME_005', cardName: '幸运币', source: 'generated', created: true, cost: 0 },
  ], 4);
  factCoin.turnStates[0].state.myMana = 0; factCoin.turnStates[0].state.myManaMax = 1;
  factCoin.actions[0].stateBefore = factCoin.turnStates[0].state;
  const resCoin = classifyDecisions(factCoin).find((d) => d.category === 'resource');
  assert.equal(resCoin?.choice, 'commit', '玩家主动打出的衍生硬币算交资源');
  assert.match(resCoin?.scenarioKey ?? '', /res=coin/);

  // 自动施放的硬币仍不算玩家选择
  const factAutoCoin = mkFact('m4', handCoin, [
    { kind: 'play', entityId: 3, cardId: 'GAME_005', cardName: '幸运币', source: 'auto_cast', autoCast: true, cost: 0 },
  ], 4);
  factAutoCoin.turnStates[0].state.myMana = 0; factAutoCoin.turnStates[0].state.myManaMax = 1;
  factAutoCoin.actions[0].stateBefore = factAutoCoin.turnStates[0].state;
  const resAuto = classifyDecisions(factAutoCoin).find((d) => d.category === 'resource');
  assert.equal(resAuto?.choice, 'hold');
});

test('被迫交换（对手有嘲讽）不计解场偏好；自动/衍生物出牌不计入资源选择', () => {
  const forced = tradeFact('g-taunt', 'clear', { state: { oppBoard: [{ id: 2, cardId: 'X2', name: '嘲讽墙', atk: 2, health: 6, taunt: true, canAttack: true }] } });
  assert.equal(classifyDecisions(forced).some((d) => d.category === 'trade_face'), false);
  const commit = resourceFact('g-commit', 'commit');
  const d = classifyDecisions(commit).find((x) => x.category === 'resource');
  assert.equal(d.choice, 'commit');
  const createdPlay = resourceFact('g-created', 'commit', { autoCast: true });
  assert.equal(createdPlay.actions[0].autoCast, true);
});

/* ---------- 偏好阈值与数字 ---------- */

test('偏好阈值：4/5 通过、3/5 不通过；占比与场次来自真实样本', () => {
  const facts = [
    factWithId('g1', 'clear'), factWithId('g2', 'clear'), factWithId('g3', 'clear'), factWithId('g4', 'clear'), factWithId('g5', 'face'),
  ];
  const data = emptyLearningData();
  data.facts = facts;
  data.results = facts.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }));
  const agg = aggregateLearning(data, settings());
  const pref = qualifiedPreference(agg, scope(), 'trade_face', tradeFaceScenarioKey(visible()));
  assert.ok(pref, '4/5 应达标');
  assert.equal(pref.choice, 'clear');
  assert.equal(pref.games, 4);
  assert.equal(pref.totalGames, 5);
  assert.equal(Math.round(pref.share * 100), 80);

  const data3 = emptyLearningData();
  const facts3 = [
    factWithId('h1', 'clear'), factWithId('h2', 'clear'), factWithId('h3', 'clear'), factWithId('h4', 'face'), factWithId('h5', 'face'),
  ];
  data3.facts = facts3;
  data3.results = facts3.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }));
  const agg3 = aggregateLearning(data3, settings());
  assert.equal(qualifiedPreference(agg3, scope(), 'trade_face', tradeFaceScenarioKey(visible())), null, '3/5=60% 不通过');
  assert.ok(agg3.preferences.some((p) => p.games === 3 && p.totalGames === 5 && !p.qualified));
});

test('策略：每条实际路线 9 局不展示、10 局展示；平局/未知单列，不混胜率', () => {
  const mk = (n) => Array.from({ length: n }, (_, i) => factWithId(`s${n}-${i}`, 'clear'));
  const d9 = emptyLearningData();
  d9.facts = mk(9);
  d9.results = d9.facts.map((f, i) => ({ gameId: f.gameId, result: i < 6 ? 'won' : 'lost', endedBy: 'normal', turns: 8 }));
  const a9 = aggregateLearning(d9, settings());
  const s9 = a9.strategies.find((s) => s.category === 'trade_face' && s.route === 'clear');
  assert.equal(s9.games, 9);
  assert.equal(s9.displayable, false, '9 局不展示');

  const d10 = emptyLearningData();
  d10.facts = mk(10);
  d10.results = d10.facts.map((f, i) => ({
    gameId: f.gameId,
    result: i < 5 ? 'won' : i < 8 ? 'lost' : i === 8 ? 'tied' : 'unknown',
    endedBy: 'normal', turns: 8,
  }));
  const a10 = aggregateLearning(d10, settings());
  const s10 = a10.strategies.find((s) => s.category === 'trade_face' && s.route === 'clear');
  assert.equal(s10.games, 10);
  assert.equal(s10.displayable, true, '10 局展示');
  assert.equal(s10.wins, 5);
  assert.equal(s10.losses, 3);
  assert.equal(s10.ties, 1);
  assert.equal(s10.unknown, 1);
  assert.equal(s10.wins + s10.losses + s10.ties + s10.unknown, 10);
  // 没走过的路线不虚构反事实
  assert.equal(a10.strategies.some((s) => s.route === 'face'), false);
});

test('每局同类场景至多贡献一次：同局两回合同键只算 1 局', () => {
  const st4 = visible({ turn: 4 });
  const st5 = visible({ turn: 5 });
  assert.equal(tradeFaceScenarioKey(st4), tradeFaceScenarioKey(st5), '同阶段场景键相同');
  const fact = tradeFact('one-game', 'clear', { state: st4 });
  fact.actions.push({
    seq: 11, turn: 5, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵',
    targetKind: 'minion', targetEntityId: 2, stateBefore: st5,
  });
  const ds = classifyDecisions(fact).filter((d) => d.category === 'trade_face');
  assert.ok(ds.length >= 2, '分类器能看到两个决策点');
  const data = emptyLearningData();
  data.facts = [fact];
  data.results = [{ gameId: 'one-game', result: 'won', endedBy: 'normal', turns: 8 }];
  const agg = aggregateLearning(data, settings());
  const p = agg.preferences.find((x) => x.category === 'trade_face');
  assert.equal(p.totalGames, 1);
  assert.equal(p.games, 1);
});

test('buildReview 显式传旧 gameId：下次可试用该事实自己的 scope，不被当前版本/卡组误查', () => {
  const oldScope = scope({ versionKey: 'hs-old', deckFingerprint: 'deckOld' });
  const facts = [
    tradeFact('old-1', 'clear', { scope: oldScope }),
    tradeFact('old-2', 'clear', { scope: oldScope }),
    tradeFact('old-3', 'clear', { scope: oldScope }),
    tradeFact('old-4', 'clear', { scope: oldScope }),
    tradeFact('old-5', 'face', { scope: oldScope }),
  ];
  const data = emptyLearningData();
  data.facts = facts;
  data.results = facts.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }));
  const currentScope = scope({ versionKey: 'hs-new', deckFingerprint: 'deckNew' });
  const viewOld = buildReview(data, settings(), currentScope, 'old-1');
  assert.equal(viewOld.gameId, 'old-1');
  assert.match(viewOld.nextTry, /你近 5 局类似局面有 4 局先解场（80%）/, '应命中旧事实自己的版本/卡组分组');
  assert.doesNotMatch(viewOld.nextTry, /样本不足/);
  // 不传 gameId 时仍按当前分组查询（新版本无样本 → 样本不足）
  const viewCurrent = buildReview(data, settings(), currentScope);
  assert.match(viewCurrent.nextTry, /样本不足/);
});

test('跨版本/卡组/对手职业/模式/缺失维度不混算，旧记录可查看但默认视图不引用', () => {
  const facts = [];
  // scope A：5 局 clear 达标
  for (let i = 0; i < 5; i += 1) facts.push(tradeFact(`a${i}`, 'clear', {}));
  // 只有 4 局 face 的另一版本，不达 minGames 且不污染 A
  for (let i = 0; i < 4; i += 1) facts.push(tradeFact(`v${i}`, 'face', { scope: scope({ versionKey: 'hs-2' }) }));
  // 另一卡组/另一对手职业/另一模式各有 1 局
  facts.push(tradeFact('d1', 'face', { scope: scope({ deckFingerprint: 'deckB' }) }));
  facts.push(tradeFact('o1', 'face', { scope: scope({ oppClass: '法师' }) }));
  facts.push(tradeFact('m1', 'face', { scope: scope({ mode: 'GT_ARENA:FT_UNKNOWN' }) }));
  const data = emptyLearningData();
  data.facts = facts;
  data.results = facts.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }));
  const agg = aggregateLearning(data, settings());
  const keyA = scopeKeyOf(scope());
  const aPrefs = agg.preferences.filter((p) => p.scopeKey === keyA);
  assert.equal(aPrefs.find((p) => p.choice === 'clear').qualified, true);
  assert.equal(aPrefs.some((p) => p.choice === 'face'), false, '旧版本/其他维度不进入 A 的统计');

  const keyV2 = scopeKeyOf(scope({ versionKey: 'hs-2' }));
  const vPrefs = agg.preferences.filter((p) => p.scopeKey === keyV2);
  assert.equal(vPrefs.find((p) => p.choice === 'face').totalGames, 4);
  assert.equal(vPrefs.find((p) => p.choice === 'face').qualified, false);

  const evText = formatLearningEvidence(data, settings(), scope());
  assert.match(evText, /近 5 局中 5 局先解场|近 5 局中 5 局/);
  assert.match(evText, /其他版本\/卡组\/对手职业\/模式或缺失维度的记录单独成桶/);
  assert.match(evText, /hs-2/);
});

/* ---------- 建议关联与对照 ---------- */

const HAND = [
  { id: 49, cardId: 'BE_142', name: '投身战争', cost: 9 },
  { id: 59, cardId: 'EDR_258', name: '坚韧的托雷斯', cost: 5 },
  { id: 117, cardId: 'CATA_479', name: '飞龙机动', cost: 4 },
];
const T16STATE = visible({
  turn: 16, myMana: 9, myManaMax: 9, myHealth: 15, oppHealth: 7,
  myHand: HAND, myBoard: [{ id: 153, cardId: 'TIME_700t', name: '时序幼龙', atk: 4, health: 4, canAttack: true }],
  oppBoard: [{ id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6, taunt: true, canAttack: true }],
});

const SAMPLE_ACTIONS = [
  { seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯', logTime: '15:33:56.0000000', observedAt: '2026-12-19T15:33:56+08:00' },
  { seq: 8, turn: 16, who: 'me', kind: 'play', entityId: 117, cardId: 'CATA_479', cardName: '飞龙机动', logTime: '15:33:57.0000000', observedAt: '2026-12-19T15:33:57+08:00' },
  { seq: 9, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙', targetEntityId: 158, targetKind: 'minion', targetName: '钢铁魔像', logTime: '15:33:58.0000000', observedAt: '2026-12-19T15:33:58+08:00' },
];

const TURN_EVENT = {
  type: 'hearthstone.turn', senderKey: 'hearthstone.turn:16', cursor: 119535, ts: '2026-12-19T15:33:49.114+08:00',
  text: '第 16 回合,轮到我。\n建议:不过对面有 1 个嘲讽挡着(共 6 血),你的攻击得先过墙,按费打:坚韧的托雷斯(5费 3/4 嘲讽 圣盾)、剑龙骑术(3费 +2/+6 召唤),剩 1 费(没有更便宜的了)。',
  delivered: true,
};
const sayWith = (text, extra = {}) => ({ ...SAY_EVENT, ...extra, text, meta: { kind: 'say', beats: [{ text }] } });
const SAY_EVENT = {
  type: 'desktop-pet.self', source: 'desktop-pet', senderKey: 'desktop-pet.self', cursor: 119538, ts: '2026-12-19T15:33:54.824+08:00',
  meta: { kind: 'say', beats: [{ text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。' }] },
  text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。',
};

test('12-19 对照：spoken 建议=投身战争(id=49)，实际=托雷斯/机动/攻击，结果不同/未执行；不存全文', () => {
  const out = correlateSuggestions({
    gameId: 'g-real', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [SAY_EVENT],
  });
  const ext = out.suggestions.find((s) => s.source === 'extension');
  assert.ok(ext);
  assert.equal(ext.plan.cards[0].name, '坚韧的托雷斯');
  const spoken = out.suggestions.find((s) => s.source === 'speech');
  assert.ok(spoken);
  assert.equal(spoken.association, 'spoken_before_action');
  assert.equal(spoken.plan.cards.length, 1);
  assert.equal(spoken.plan.cards[0].name, '投身战争');
  assert.equal(spoken.plan.cards[0].entityId, 49, '要靠本回合可见手牌解析到 id=49 的同名实例');
  assert.equal(spoken.comparison.outcome, 'different');
  assert.deepEqual(spoken.comparison.unexecuted, [{ name: '投身战争' }]);
  assert.deepEqual(spoken.comparison.actual.map((a) => a.cardName), ['坚韧的托雷斯', '飞龙机动', '时序幼龙']);
  assert.equal(JSON.stringify(out).includes('盾挡反伤'), false, '不得保存播报原文');
  assert.equal(out.ruleErrors.length, 0, '9 费投身战争在 9 费时合法');
});

test('建议晚到：say 在动作之后 → late，不算先于操作', () => {
  const lateSay = sayWith('坚韧的托雷斯 现在打出去', { cursor: 119600, ts: '2026-12-19T15:34:05.000+08:00' });
  const out = correlateSuggestions({
    gameId: 'g-late', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [lateSay],
  });
  const spoken = out.suggestions.find((s) => s.source === 'speech');
  assert.ok(spoken);
  assert.equal(spoken.association, 'late');
  assert.equal(spoken.comparison, undefined);
  // 晚到播报不生成对照，也不能让扩展建议借晚到播报的 plan 生成可疑对照
  const ext = out.suggestions.find((s) => s.source === 'extension');
  assert.equal(ext.comparison, undefined);
});

test('建议部分一致：说两张实际只出一张 → partial', () => {
  const say = sayWith('先打 坚韧的托雷斯，再打 飞龙机动，两张都下。', { cursor: 119539 });
  const out = correlateSuggestions({
    gameId: 'g-partial', actions: SAMPLE_ACTIONS.slice(0, 1), turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [say],
  });
  const spoken = out.suggestions.find((s) => s.source === 'speech');
  assert.ok(spoken.plan.cards.length >= 2);
  assert.equal(spoken.comparison.outcome, 'partial');
  assert.equal(spoken.comparison.executed.length, 1);
  assert.equal(spoken.comparison.unexecuted.length, 1);
});

test('同名不同实例：播报的投身战争是 id=49，实际打出 id=99 同名不算已执行', () => {
  const actions = [
    { seq: 6, turn: 6, who: 'me', kind: 'play', entityId: 64, cardId: 'BE_142', cardName: '投身战争' },
    ...SAMPLE_ACTIONS,
    { seq: 10, turn: 16, who: 'me', kind: 'play', entityId: 99, cardId: 'BE_142', cardName: '投身战争' },
  ];
  const out = correlateSuggestions({
    gameId: 'g-same-name', actions, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [SAY_EVENT],
  });
  const spoken = out.suggestions.find((s) => s.source === 'speech');
  assert.equal(spoken.plan.cards[0].entityId, 49);
  assert.equal(spoken.comparison.outcome, 'different', '同名的另一个实例不能算执行了建议');
});

test('无回执：只有工具候选/只有 say 没有扩展送达 → spoken 关联 unknown，不冒充已播报', () => {
  const noExt = correlateSuggestions({
    gameId: 'g-noext', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [], says: [SAY_EVENT],
  });
  const spoken = noExt.suggestions.find((s) => s.source === 'speech');
  assert.ok(spoken);
  assert.equal(spoken.association, 'unknown');
  assert.equal(spoken.comparison, undefined);

  const noSay = correlateSuggestions({
    gameId: 'g-nosay', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [],
  });
  assert.ok(noSay.suggestions.every((s) => s.source === 'extension'));
  assert.equal(noSay.suggestions.some((s) => s.spoken), false);
});

test('多条播报歧义 → unknown；无播报时扩展建议只作机械建议对照，不称已播报', () => {
  const sayA = sayWith('投身战争 满 9 费砸出去', { cursor: 119538 });
  const sayB = sayWith('坚韧的托雷斯 先下', { cursor: 119539 });
  const amb = correlateSuggestions({
    gameId: 'g-amb', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [sayA, sayB],
  });
  const spoken = amb.suggestions.filter((s) => s.source === 'speech');
  assert.equal(spoken.length, 2);
  assert.ok(spoken.every((s) => s.association === 'unknown' && s.comparison === undefined));
  assert.equal(amb.suggestions.find((s) => s.source === 'extension').comparison, undefined,
    '多候选播报不生成对照，也不误把播报 plan 套给扩展建议');
});

test('无明显播报时：扩展已送达建议只记录 delivered，并可对实际做机械建议对照', () => {
  const out = correlateSuggestions({
    gameId: 'g-ext-only', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [],
  });
  const ext = out.suggestions.find((s) => s.source === 'extension');
  assert.equal(ext.association, 'delivered');
  assert.equal(ext.spoken, false);
  assert.equal(ext.comparison.outcome, 'partial'); // 托雷斯执行、剑龙骑术未执行 → 部分一致
  assert.equal(ext.comparison.executed.length, 1);
});

test('规则错误单独归档：费用不够/目标非法（直接校验）；不匹配播报目标被丢弃；合法未执行不算错误', () => {
  const state = visible({
    turn: 16, myMana: 3, myManaMax: 3, myHand: [{ id: 49, cardId: 'BE_142', name: '投身战争', cost: 9 }],
    myBoard: [], oppBoard: [{ id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6 }],
  });
  const say = sayWith('投身战争 撞 不存在的怪物，满 9 费砸出去：9/9 带圣盾<PRIVATE_MARKER>');
  const out = correlateSuggestions({
    gameId: 'g-rules', actions: [], turnStates: [{ turn: 16, state }],
    deliveredEvents: [TURN_EVENT], says: [say],
  });
  const kinds = out.ruleErrors.map((r) => r.kind);
  assert.ok(kinds.includes('insufficient_mana'));
  // 播报里目标必须先匹配当时可见场面；不匹配则丢弃，不落任意原文
  const spoken = out.suggestions.find((s) => s.source === 'speech');
  assert.equal(spoken.plan.targetName, undefined);
  assert.equal(JSON.stringify(out).includes('PRIVATE_MARKER'), false);
  // 目标非法由 validatePlanRules 单独可核（直接喂结构化方案）
  const invalid = validatePlanRules({
    kind: 'trade', cards: [], actions: ['trade'], targetName: '不存在的怪物',
  }, state, 16);
  assert.ok(invalid.some((r) => r.kind === 'invalid_target'));
  // 合法但未执行：不产生规则错误
  const legal = correlateSuggestions({
    gameId: 'g-legal', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [SAY_EVENT],
  });
  assert.equal(legal.ruleErrors.length, 0);
  assert.equal(legal.suggestions.find((s) => s.source === 'speech').comparison.outcome, 'different');
});

/* ---------- 聚合/复盘/工具文本 ---------- */

test('复盘：一个关键分歧 + 一条下次可试；一致也不断言跟从，不编胜负因果', () => {
  const data = emptyLearningData();
  const revFact = tradeFact('g-rev', 'clear');
  revFact.actions = SAMPLE_ACTIONS;
  revFact.turnStates = [{ turn: 16, state: T16STATE }];
  data.facts = [revFact];
  data.results = [{ gameId: 'g-rev', result: 'won', endedBy: 'opponent_conceded', turns: 17 }];
  const out = correlateSuggestions({
    gameId: 'g-rev', actions: SAMPLE_ACTIONS, turnStates: [{ turn: 16, state: T16STATE }],
    deliveredEvents: [TURN_EVENT], says: [SAY_EVENT],
  });
  data.suggestions = out.suggestions;
  const text = formatReview(buildReview(data, settings(), scope(), 'g-rev'));
  assert.match(text, /关键分歧/);
  assert.match(text, /投身战争/);
  assert.match(text, /未在此后动作记录中出现的建议牌/);
  assert.match(text, /下次可试/);
  assert.match(text, /样本不足/);
  assert.doesNotMatch(text, /听从|采纳|没听|建议错/);
  assert.doesNotMatch(text, /因.*投身战争.*(赢|胜)|投身战争.*(破墙|撞魔像)/);
});

/* ---------- 生命周期与隔离 ---------- */

test('重复 game.end / 同局重复记录只记一次并保留原记录', () => {
  const { dir, store } = storeWith([factWithId('dup-1', 'clear')]);
  try {
    const again = store.recordGame(factWithId('dup-1', 'face'), { gameId: 'dup-1', result: 'lost', endedBy: 'self_conceded', turns: 8 });
    assert.equal(again, 'duplicate');
    assert.equal(store.status().totalFacts, 1);
    const data = store.snapshotData();
    assert.equal(data.results.find((r) => r.gameId === 'dup-1').result, 'won', '保留原记录');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('坏档降级：非法 JSON 不抛错、空数据开始、普通状态仍可读', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-bad-'));
  try {
    mkdirSync(join(dir, 'hearthstone-learning'), { recursive: true });
    writeFileSync(join(dir, 'hearthstone-learning', 'learning.json'), '{bad json', 'utf8');
    const store = new LearningStore(join(dir, 'hearthstone-learning'), { getSettings: () => settings() });
    assert.doesNotThrow(() => store.status());
    assert.equal(store.isDegraded, true);
    assert.equal(store.status().eligibleGames, 0);
    assert.match(store.formatStatus(), /读取失败|空数据/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('单局 exclude/include 立即重算；rebuild 与增量一致；排除后保留事实', () => {
  const facts = [
    factWithId('e1', 'clear'), factWithId('e2', 'clear'), factWithId('e3', 'clear'), factWithId('e4', 'clear'), factWithId('e5', 'face'),
  ];
  const { dir, store } = storeWith(facts);
  try {
    assert.ok(store.aggregate().preferences.find((p) => p.qualified));
    assert.equal(store.exclude('e1'), true);
    assert.equal(store.aggregate().preferences.find((p) => p.qualified), undefined, '排除一局后 3/4 不足门槛');
    assert.equal(store.status().totalFacts, 5, '排除不删事实');
    assert.equal(store.status().excludedIds.includes('e1'), true);
    assert.equal(store.include('e1'), true);
    assert.ok(store.aggregate().preferences.find((p) => p.qualified));
    const inc = store.aggregate();
    const built = store.rebuild();
    assert.deepEqual(
      { p: built.preferences, s: built.strategies, n: built.eligibleGames },
      { p: inc.preferences, s: inc.strategies, n: inc.eligibleGames },
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('clear：无 confirm 只提示不清空；confirm 清空并写入屏障，旧补报同局不复活、新局可继续学', () => {
  const { dir, store } = storeWith([factWithId('c1', 'clear'), factWithId('c2', 'face')]);
  try {
    assert.equal(store.recordGame(factWithId('c1', 'clear'), { gameId: 'c1', result: 'won', endedBy: 'normal', turns: 8 }), 'duplicate');
    store.clear();
    assert.equal(store.status().totalFacts, 0);
    assert.equal(store.snapshotData().clearedIds.includes('c1'), true);
    assert.equal(store.snapshotData().clearedAt !== null, true);
    assert.equal(store.recordGame(factWithId('c1', 'clear'), { gameId: 'c1', result: 'won', endedBy: 'normal', turns: 8 }), 'cleared');
    assert.equal(store.status().totalFacts, 0);
    assert.equal(store.recordGame(factWithId('c3', 'clear'), { gameId: 'c3', result: 'won', endedBy: 'normal', turns: 8 }), 'recorded');
    assert.equal(store.status().totalFacts, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('滚动保留最近 200 局：淘汰最旧并同步重算，旧建议/规则错误一起清理', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-roll-'));
  try {
    const store = new LearningStore(dir, { getSettings: () => settings({ keepGames: 200 }) });
    for (let i = 0; i < 205; i += 1) {
      const f = factWithId(`r${i}`, i < 200 ? 'clear' : 'face');
      assert.equal(store.recordGame(f, { gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }), 'recorded');
    }
    const data = store.snapshotData();
    assert.equal(data.facts.length, 200);
    assert.equal(data.facts[0].gameId, 'r5', '最旧 5 局被淘汰');
    assert.equal(data.facts[data.facts.length - 1].gameId, 'r204');
    assert.equal(store.status().eligibleGames, 200);
    assert.equal(data.results.length, 200);
    // 被淘汰的第 1 局补报/回放不得复活或挤掉新局
    assert.equal(store.recordGame(factWithId('r0', 'clear'), { gameId: 'r0', result: 'won', endedBy: 'normal', turns: 8 }), 'duplicate');
    assert.equal(store.snapshotData().facts.length, 200);
    assert.equal(store.snapshotData().facts.some((f) => f.gameId === 'r0'), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('不读取旧 hearthstone-games.jsonl / 日记推断历史：预置旧假数据仍 0 样本', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-old-'));
  try {
    writeFileSync(join(dir, 'hearthstone-games.jsonl'), JSON.stringify({
      startedAt: 'A', endedAt: 'B', result: 'won', turns: 8, me: { heroClass: '圣骑士' }, opponent: { heroClass: '战士' },
      final: { myHp: 20, myArmor: 0, foeHp: 0, foeArmor: 0 }, lowHp: 20,
      turnLog: [{ turn: 5, advised: '投身战争', played: '投身战争', agreed: true }],
    }) + '\n', 'utf8');
    writeFileSync(join(dir, 'hearthstone-last-game.json'), '{"result":"won","turns":8}', 'utf8');
    const store = new LearningStore(join(dir, 'hearthstone-learning'), { getSettings: () => settings() });
    assert.equal(store.status().eligibleGames, 0);
    assert.equal(store.status().totalFacts, 0);
    const data = store.snapshotData();
    assert.equal(data.facts.length, 0);
    assert.deepEqual(data.suggestions, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('暂停：学习关闭时建议上下文为空（不引用已有统计）', () => {
  const facts = Array.from({ length: 5 }, (_, i) => factWithId(`p${i}`, 'clear'));
  const data = emptyLearningData();
  data.facts = facts;
  data.results = facts.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }));
  const st = visible();
  const on = buildLearningAdviceContext(data, settings(), scope(), st);
  assert.ok(on.notes.length > 0);
  const off = buildLearningAdviceContext(data, settings({ enabled: false }), scope(), st);
  assert.equal(off.enabled, false);
  assert.deepEqual(off.notes, []);
  assert.deepEqual(off.scenarios, []);
  const aggOff = aggregateLearning(data, settings({ enabled: false }));
  assert.ok(aggOff.preferences.length > 0, '数据仍在，只是不引用');
});
