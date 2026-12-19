/**
 * 三轮复核：名称/原文隐私白名单、播报 beats 一致性、解析顺序、纯攻击/目标歧义、跨午夜、
 * 规则费用未知、分类器潜行/来源/myClass、嵌套坏档与跨进程锁。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LearningStore, aggregateLearning, buildLearningAdviceContext, classifyDecisions, comparePlanToActions,
  correlateSuggestions, emptyLearningData, isTrustedSpokenSay, normalizeLearningSettings, parseAdviceTextPlan,
  parseSpokenPlan, qualifiedPreference, sanitizeVisibleState, trustedSpokenText, validateLearningData,
  validatePlanRules,
} from '../src/learning.ts';
import { visibleStateFromSnapshot, PowerLogParser } from '../src/parser.ts';
import { REPLAY_LINES } from './fixture-learning-2026-12-19.mjs';

const settings = (o = {}) => normalizeLearningSettings({ enabled: true, minGames: 5, minShare: 0.70, minStrategyGames: 10, keepGames: 200, ...o });
const scope = (o = {}) => ({
  profileKey: 'local-user', mode: 'GT_RANKED:FT_STANDARD', deckFingerprint: 'deckA', myClass: '圣骑士', oppClass: '战士', versionKey: 'hs-1', ...o,
});
const visible = (o = {}) => ({
  turn: 16, isMyTurn: true, step: 'MAIN_ACTION', myMana: 9, myManaMax: 9, myHealth: 15, myArmor: 0, oppHealth: 7, oppArmor: 0,
  myHeroAttack: 0, myHeroCanAttack: false, myHand: [], myBoard: [], oppBoard: [],
  oppHandCount: 1, myDeckCount: 10, oppDeckCount: 10, ...o,
});
const HAND = [
  { id: 49, cardId: 'BE_142', name: '投身战争', cost: 9 },
  { id: 59, cardId: 'EDR_258', name: '坚韧的托雷斯', cost: 5 },
  { id: 117, cardId: 'CATA_479', name: '飞龙机动', cost: 4 },
];
const sayText = (text, extra = {}) => ({
  type: 'desktop-pet.self', source: 'desktop-pet', senderKey: 'desktop-pet.self', origin: 'external', contextDelivery: 'archive-only',
  cursor: 2, ts: '2026-12-19T15:33:54.824+08:00', meta: { kind: 'say', beats: [{ text }] }, text, ...extra,
});
const secret = 'PRIVATE_MARK_9f3a';

test('隐私：toFactActions/可见状态/扩展与播报解析只留可信规范名，任何合成标记不进入落盘对象', () => {
  const rawAction = {
    seq: 1, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: secret, targetEntityId: 158,
    targetCardId: 'BE_561t', targetName: secret, targetKind: 'minion', creatorName: secret, text: `打出 ${secret}`,
    stateBefore: {
      turn: 16, isMyTurn: true, step: 'MAIN_ACTION', myMana: 9, myManaMax: 9, myHealth: 15, myArmor: 0, oppHealth: 7, oppArmor: 0,
      myHeroAttack: 0, myHeroCanAttack: false, oppHandCount: 1, myDeckCount: 10, oppDeckCount: 10,
      myHand: [null, { id: 49, cardId: 'BE_142', name: secret, cost: 9 }, { id: 5, cardId: 'UNKNOWN_ID', name: secret, cost: 1 }],
      myBoard: [null, { id: 1, cardId: 'CS2_182', name: secret, atk: 4, health: 5, canAttack: false }],
      oppBoard: [null, { id: 2, cardId: 'BE_561t', name: secret, atk: 6, health: 6, taunt: true }],
    },
  };
  const facts = LearningStore.toFactActions([rawAction]);
  const json = JSON.stringify(facts);
  assert.equal(json.includes(secret), false, '原始实体名/昵称不得进入事实动作');
  assert.equal(facts[0].cardName, '坚韧的托雷斯');
  assert.equal(facts[0].targetName, '钢铁魔像');
  assert.equal(facts[0].creatorName, undefined);
  const sb = facts[0].stateBefore;
  assert.equal(sb.myHand.length, 2, 'null 手牌元素被过滤');
  assert.equal(sb.myHand[0].name, '投身战争');
  assert.equal(sb.myHand[1].cardId, 'UNKNOWN_ID');
  assert.equal(sb.myHand[1].name, '', '未知卡只留 cardId，不留任意原文');
  assert.equal(sb.myBoard[0].name, '冰风雪人');
  assert.equal(sb.myBoard[0].canAttack, false, 'canAttack=false 必须保留');
  assert.equal(sb.oppBoard[0].name, '钢铁魔像');

  // 扩展建议解析：未知标记牌丢弃，可信牌用规范卡名
  const extPlan = parseAdviceTextPlan(`按费打:${secret}(4费 伤害6)、火球术(4费 伤害6)、寒冰箭(2费 冻结 伤害3)`);
  assert.deepEqual(extPlan.cards.map((c) => c.name), ['火球术', '寒冰箭']);
  assert.equal(JSON.stringify(extPlan).includes(secret), false);

  // 播报解析：手牌 raw 名不可信，只认 cardId 规范名；未知卡/未知目标丢弃
  const spoken = parseSpokenPlan(
    `投身战争 撞 6/6 的${secret}`,
    [{ id: 1, cardId: 'BE_142', name: secret, cost: 9 }, { id: 2, cardId: 'UNKNOWN_CARD', name: secret, cost: 1 }],
    { oppBoard: [{ id: 9, cardId: 'UNKNOWN_MINION', name: secret, atk: 6, health: 6 }] },
  );
  assert.deepEqual(spoken.cards.map((c) => c.name), ['投身战争']);
  assert.equal(spoken.targetName, undefined);
  assert.equal(JSON.stringify(spoken).includes(secret), false);

  // parser 可见状态同样白名单化并保留 canAttack:false
  const p = new PowerLogParser(() => '2026-12-19T15:33:59+08:00');
  p.setLocalPlayerId(2);
  p.feed(REPLAY_LINES);
  const vs = visibleStateFromSnapshot(p.snapshot());
  const vsJson = JSON.stringify(vs);
  assert.ok(vs.myHand.length > 0);
  assert.equal(vsJson.includes('对手甲'), false);
  assert.equal(vsJson.includes('#'), false);
  assert.equal(vs.myHand.every((c) => !c.name || c.name === p.constructor.name || typeof c.name === 'string'), true);
  const sanitized = sanitizeVisibleState({ ...visible(), myHand: [null, { id: 1, cardId: 'CS2_024', name: secret, cost: 2 }], oppBoard: [null] });
  assert.equal(sanitized.myHand.length, 1);
  assert.equal(sanitized.myHand[0].name, '寒冰箭');
  assert.equal(JSON.stringify(sanitized).includes(secret), false);
});

test('隐私：播报 beats 必须与顶层 text 一致，只用 beats 解析；不一致/无关 beats 丢弃且不落原文', () => {
  assert.equal(isTrustedSpokenSay(sayText(`投身战争 满 9 费砸出去 ${secret}`)), true);
  const unrelated = { ...sayText(`投身战争 满 9 费砸出去 ${secret}`), meta: { kind: 'say', beats: [{ text: '无关文本' }] } };
  assert.equal(isTrustedSpokenSay(unrelated), false);
  assert.equal(trustedSpokenText(unrelated), null);
  // 多段 beats 拼接（空白规范化）一致时通过
  const multi = { ...sayText('投身战争 满 9 费砸出去'), meta: { kind: 'say', beats: [{ text: '投身战争 满 9 费' }, { text: '砸出去' }] } };
  assert.equal(trustedSpokenText(multi), '投身战争 满 9 费砸出去');

  const state = visible({ myHand: HAND, oppBoard: [{ id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6, taunt: true }] });
  const actions = [{ seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯', observedAt: '2026-12-19T15:33:56+08:00' }];
  const ext = { type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 1, ts: '2026-12-19T15:33:49.114+08:00', text: '第 16 回合\n建议:按费打:坚韧的托雷斯(5费)', delivered: true };
  const out = correlateSuggestions({
    gameId: 'g-beats', actions, turnStates: [{ turn: 16, state }], deliveredEvents: [ext],
    says: [{ ...unrelated, cursor: 2, ts: '2026-12-19T15:33:54.824+08:00' }],
  });
  assert.equal(out.suggestions.filter((s) => s.source === 'speech').length, 0);
  assert.equal(JSON.stringify(out).includes(secret), false);
});

test('播报牌序按文本首次出现（不按名字长度），倒序计划不算一致', () => {
  const hand = [
    { id: 1, cardId: 'CS2_024', name: '寒冰箭', cost: 2 },
    { id: 2, cardId: 'EDR_258', name: '坚韧的托雷斯', cost: 5 },
  ];
  const plan = parseSpokenPlan('先打 寒冰箭，再打 坚韧的托雷斯。', hand);
  assert.deepEqual(plan.cards.map((c) => c.name), ['寒冰箭', '坚韧的托雷斯']);
  const reversed = [{ seq: 8, turn: 16, who: 'me', kind: 'play', entityId: 2, cardId: 'EDR_258', cardName: '坚韧的托雷斯' }];
  const cmp = comparePlanToActions(plan, [
    reversed[0],
  ]);
  assert.notEqual(cmp.outcome, 'match', '只执行后一张且倒序不能算一致');
});

test('纯攻击计划与目标：按实际攻击目标判定；同名目标歧义 unknown；targetEntityId 必须同一实体', () => {
  const attack = (targetKind) => [{ seq: 1, turn: 16, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵', targetKind }];
  const facePlan = { kind: 'trade', cards: [], actions: ['face'] };
  const tradePlan = { kind: 'trade', cards: [], actions: ['trade'] };
  assert.equal(comparePlanToActions(facePlan, attack('hero')).outcome, 'match');
  assert.equal(comparePlanToActions(facePlan, attack('minion')).outcome, 'different');
  assert.equal(comparePlanToActions(facePlan, attack(undefined)).outcome, 'unknown');
  assert.equal(comparePlanToActions(tradePlan, attack('hero')).outcome, 'different');
  assert.equal(comparePlanToActions(tradePlan, attack('minion')).outcome, 'match');
  assert.equal(comparePlanToActions(tradePlan, []).outcome, 'unknown');

  const state = visible({ myHand: HAND, oppBoard: [{ id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6 }] });
  const planBase = { kind: 'trade', cards: [{ name: '投身战争', cardId: 'BE_142', entityId: 49 }], actions: ['trade'], targetName: '钢铁魔像', targetEntityId: 158, targetCardId: 'BE_561t' };
  const playCard = { seq: 1, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争' };
  const hit158 = { seq: 2, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙', targetEntityId: 158, targetCardId: 'BE_561t', targetKind: 'minion', targetName: '钢铁魔像' };
  const hitOtherSame = { ...hit158, seq: 3, targetEntityId: 159, targetCardId: 'BE_561t' };
  assert.equal(comparePlanToActions(planBase, [playCard, hit158]).outcome, 'match');
  assert.equal(comparePlanToActions(planBase, [playCard, hitOtherSame]).outcome, 'different', '有 targetEntityId 时同卡Id同名的另一实例不能 match');

  // 场上两只同名随从 → targetAmbiguous，unknown
  const twinBoard = [
    { id: 10, cardId: 'CS2_182', name: '冰风雪人', atk: 4, health: 5, canAttack: true },
    { id: 11, cardId: 'CS2_182', name: '冰风雪人', atk: 4, health: 5, canAttack: true },
  ];
  const ambiguous = parseSpokenPlan('投身战争 撞 6/6 的冰风雪人', HAND, { oppBoard: twinBoard });
  assert.equal(ambiguous.targetAmbiguous, true);
  assert.equal(ambiguous.targetEntityId, undefined);
  const ambPlan = { ...ambiguous, cards: [{ name: '投身战争', cardId: 'BE_142', entityId: 49 }] };
  const amb = comparePlanToActions(ambPlan, [playCard, { ...hit158, targetEntityId: 10, targetCardId: 'CS2_182', targetName: '冰风雪人' }]);
  assert.equal(amb.outcome, 'unknown');
  assert.equal(state.oppBoard.length, 1);
});

test('跨午夜：开局 23:50 动作 00:01 播报 23:59 → before（不是 late）', () => {
  const state = visible({ turn: 16, myHand: HAND });
  const actions = [{ seq: 7, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯', logTime: '00:01:00.0000000' }];
  const ext = { type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 1, ts: '2026-12-19T23:58:00.000+08:00', text: '第 16 回合\n建议:按费打:坚韧的托雷斯(5费)', delivered: true };
  const say = sayText('坚韧的托雷斯 打出去。', { cursor: 2, ts: '2026-12-19T23:59:00.000+08:00' });
  const out = correlateSuggestions({
    gameId: 'g-midnight', actions, turnStates: [{ turn: 16, state }], deliveredEvents: [ext], says: [say],
    gameDate: '2026-12-19T23:50:00.000+08:00',
  });
  const sp = out.suggestions.find((s) => s.source === 'speech');
  assert.equal(sp.association, 'spoken_before_action');
  assert.equal(sp.turn, 16);
  assert.ok(sp.comparison);
  assert.equal(sp.comparison.outcome, 'match');
});

test('规则错误：未知 mana / turn 不匹配 / hold 保留牌 / 换牌回合 0 不判费用错；已知不足仍报', () => {
  const mkState = (o = {}) => visible({ turn: 4, myMana: 4, myManaMax: 4, myHand: [{ id: 1, cardId: 'CS2_029', name: '火球术', cost: 6 }], ...o });
  const plan = { kind: 'develop', cards: [{ name: '火球术', cardId: 'CS2_029' }], actions: ['resource'] };
  const errs = (state, p = plan, turn = 4) => validatePlanRules(p, state, turn);
  assert.equal(errs(mkState()).some((r) => r.kind === 'insufficient_mana'), true, '已知 4 费打 6 费仍应报');
  assert.equal(errs(mkState({ myMana: undefined, myManaMax: 4 })).some((r) => r.kind === 'insufficient_mana'), false, '仅 manaMax 不算已知');
  assert.equal(errs(mkState({ myMana: Number.NaN })).some((r) => r.kind === 'insufficient_mana'), false);
  assert.equal(errs(mkState({ turn: 6 })).some((r) => r.kind === 'insufficient_mana'), false, 'state.turn 与建议回合不符不判');
  assert.equal(errs(mkState(), { kind: 'hold', cards: [{ name: '火球术', cardId: 'CS2_029' }], actions: ['hold'] }, 4).some((r) => r.kind === 'insufficient_mana'), false, 'hold 保留牌不是打出');
  assert.equal(errs(mkState(), plan, 0).some((r) => r.kind === 'insufficient_mana'), false, '换牌回合 0 不校验费用');
});

test('分类器：全潜行不计 trade_face；来源未知不算 commit；deck unknown 跨自身职业不合并', () => {
  const stealthState = visible({ turn: 8, isMyTurn: true, myBoard: [{ id: 1, cardId: 'X1', name: '我方兵', atk: 3, health: 3, canAttack: true }], oppBoard: [{ id: 2, cardId: 'CS2_182', name: '冰风雪人', atk: 2, health: 2, stealth: true }] });
  const baseFact = (o = {}) => ({
    gameId: 'g', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'GT_RANKED:FT_STANDARD', versionKey: 'hs-1',
    deckFingerprint: 'deckA', myClass: '圣骑士', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user',
    eligible: true, turns: 8, opening: null, ...o,
  });
  const stealthFact = baseFact({ actions: [{ seq: 1, turn: 8, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵', targetKind: 'hero', stateBefore: stealthState }] });
  assert.equal(classifyDecisions(stealthFact).some((d) => d.category === 'trade_face'), false, '对手全潜行时打脸是唯一选择，不算偏好样本');

  const st = visible({ turn: 8, isMyTurn: true, myMana: 4, myManaMax: 4, myHand: [{ id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2 }] });
  const resFact = (source) => baseFact({
    actions: [{ seq: 1, turn: 8, who: 'me', kind: 'play', entityId: 2, cardId: 'CS2_024', cardName: '寒冰箭', ...(source !== undefined ? { source } : {}), stateBefore: st }],
    turnStates: [{ turn: 8, state: st }],
  });
  assert.equal(classifyDecisions(resFact(undefined)).filter((d) => d.category === 'resource').length, 0, '来源缺失神秘出牌跳过资源样本');
  assert.equal(classifyDecisions(resFact('unknown')).filter((d) => d.category === 'resource').length, 0, '来源 unknown 不推定 hold');
  assert.equal(classifyDecisions(resFact('player_hand'))[0]?.choice, 'commit');
  assert.equal(classifyDecisions(resFact('generated'))[0]?.choice, 'commit');
  assert.equal(classifyDecisions(resFact('auto_cast'))[0]?.choice, 'hold');

  // deck unknown 跨 myClass 不合并
  const facts = [];
  for (let i = 0; i < 4; i += 1) {
    facts.push(tradeBase(`u${i}`, 'clear', '圣骑士', 'unknown'));
  }
  for (let i = 0; i < 4; i += 1) {
    facts.push(tradeBase(`v${i}`, 'face', '法师', 'unknown'));
  }
  const data = emptyLearningData();
  data.facts = facts;
  data.results = facts.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: 8 }));
  const agg = aggregateLearning(data, settings());
  const scMine = scope({ myClass: '圣骑士', deckFingerprint: 'unknown' });
  const p = agg.preferences.find((x) => x.scopeKey && x.category === 'trade_face' && x.scope.myClass === '圣骑士');
  assert.ok(p);
  assert.equal(p.totalGames, 4);
  assert.equal(qualifiedPreference(agg, scMine, 'trade_face', p.scenarioKey), null, '跨职业不得凑满 5 局');
  const ctx = buildLearningAdviceContext(data, settings(), scMine, visible({ turn: 8, myMana: 4, myManaMax: 4, myHealth: 25, oppBoard: [{ id: 2, cardId: 'X2', name: '敌', atk: 4, health: 4 }] }));
  assert.equal(ctx.scenarios.length, 0);
});

function tradeBase(gameId, choice, myClass, deckFingerprint) {
  const st = visible({ turn: 8, isMyTurn: true, myMana: 4, myManaMax: 4, myHealth: 25, myBoard: [{ id: 1, cardId: 'X1', name: '我方兵', atk: 5, health: 5, canAttack: true }], oppBoard: [{ id: 2, cardId: 'X2', name: '敌方兵', atk: 4, health: 4 }] });
  return {
    gameId, schemaVersion: 1, startedAt: '', endedAt: '', mode: 'GT_RANKED:FT_STANDARD', versionKey: 'hs-1',
    deckFingerprint, myClass, oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 8, opening: null,
    actions: [{ seq: 1, turn: 8, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵', targetKind: choice === 'face' ? 'hero' : 'minion', targetEntityId: choice === 'face' ? 99 : 2, stateBefore: st }],
  };
}

test('嵌套坏档：actions[].stateBefore.myHand=[null] 整档降级，不抛错且新局可重建', () => {
  const bad = {
    ...emptyLearningData(),
    facts: [{
      gameId: 'bad-1', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'm', versionKey: 'v', deckFingerprint: 'd',
      myClass: '圣骑士', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 8, opening: null,
      actions: [{ seq: 1, turn: 8, who: 'me', kind: 'play', stateBefore: { turn: 8, isMyTurn: true, myHand: [null], myBoard: [], oppBoard: [] } }],
    }],
  };
  assert.throws(() => validateLearningData(bad));
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-nested3-'));
  try {
    writeFileSync(join(dir, 'learning.json'), JSON.stringify(bad), 'utf8');
    const store = new LearningStore(dir, { getSettings: () => settings() });
    assert.doesNotThrow(() => store.status());
    assert.equal(store.isDegraded, true);
    assert.doesNotThrow(() => store.formatEvidence(scope()));
    assert.doesNotThrow(() => store.review(scope()));
    const fact = tradeBase('new-1', 'clear', '圣骑士', 'deckA');
    assert.equal(store.recordGame(fact, { gameId: 'new-1', result: 'won', endedBy: 'normal', turns: 8 }), 'recorded');
    assert.equal(store.status().totalFacts, 1);
    assert.doesNotThrow(() => JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/* ---------- ⑤ 跨进程互斥 ---------- */

const workerPath = join(import.meta.dirname, 'learning-store-worker.mjs');
function runWorker(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

test('真实多进程：两进程各写 40 局并发，成功数=最终事实数（理想 80），文件有效无残留 tmp', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-mp-'));
  try {
    const [a, b] = await Promise.all([
      runWorker(['record', dir, 'A', '40']),
      runWorker(['record', dir, 'B', '40']),
    ]);
    assert.equal(a.code, 0, a.err);
    assert.equal(b.code, 0, b.err);
    const pa = JSON.parse(a.out.trim().split(/\r?\n/).filter(Boolean).pop());
    const pb = JSON.parse(b.out.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.equal(pa.errors.length, 0, JSON.stringify(pa.errors));
    assert.equal(pb.errors.length, 0, JSON.stringify(pb.errors));
    const data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    const ids = new Set(data.facts.map((f) => f.gameId));
    assert.equal(pa.ok + pb.ok, ids.size, '成功回执数必须等于最终落盘事实数');
    assert.equal(ids.size, 80, '两个写者各 40 局全部保留，无覆盖丢失');
    assert.equal(readdirSync(dir).some((f) => f.includes('.tmp-')), false, '无残留临时文件');
    assert.equal(existsSync(join(dir, 'learning.lock')), false, '正常结束已释放锁文件');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('真实多进程：旧写者持锁阻塞时第二写者 clear 明确失败，不复活旧局；放行后重试清空且屏障有效', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-mp-lock-'));
  try {
    const ready = join(dir, 'ready-old1.flag');
    const release = join(dir, 'release-old1.flag');
    const oldP = runWorker(['blocked', dir, 'old1']);
    const start = Date.now();
    while (!existsSync(ready) && Date.now() - start < 5000) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    assert.equal(existsSync(ready), true, '旧写者应持锁进入 now 回调并阻塞');
    // 第二进程 clear：锁被占用，超时后明确失败（不报成功、不覆盖）
    const blockedClear = await runWorker(['clear', dir]);
    assert.equal(blockedClear.code, 0, blockedClear.err);
    const clearRes = JSON.parse(blockedClear.out.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.equal(clearRes.ok, false, '持锁期间 clear 必须明确失败');
    // 放行旧写者 → 写入成功
    writeFileSync(release, 'go', 'utf8');
    const oldRes = await oldP;
    assert.equal(oldRes.code, 0, oldRes.err);
    const oldOut = JSON.parse(oldRes.out.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.equal(oldOut.outcome, 'recorded');
    assert.ok(JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8')).facts.some((f) => f.gameId === 'old1'));
    // 重试 clear 成功，旧局被清空并写墓碑
    const okClear = await runWorker(['clear', dir]);
    const okRes = JSON.parse(okClear.out.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.equal(okRes.ok, true);
    let data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.equal(data.facts.length, 0);
    assert.ok(data.clearedIds.includes('old1'));
    // 旧写者再补报同一局：不得复活
    const replay = await runWorker(['recordOne', dir, 'old1']);
    const replayRes = JSON.parse(replay.out.trim().split(/\r?\n/).filter(Boolean).pop());
    assert.equal(replayRes.outcome, 'cleared');
    data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.equal(data.facts.length, 0);
    assert.ok(data.clearedIds.includes('old1'));
    assert.equal(readdirSync(dir).some((f) => f.includes('.tmp-')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
