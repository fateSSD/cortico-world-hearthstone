/**
 * 学习接入实战建议（空画像 / 达标偏好 / 反向偏好 / 斩杀生存不被覆盖）+ World 端到端与生命周期。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import definition from '../src/index.ts';
import { HearthstoneWorld } from '../src/world.ts';
import { briefAdvice, renderAdvice, advise, tradeOptions } from '../src/advice.ts';
import { visibleStateFromSnapshot, PowerLogParser } from '../src/parser.ts';
import {
  LearningStore, aggregateLearning, buildLearningAdviceContext, classifyDecisions, emptyLearningData,
  normalizeLearningSettings, parseSpokenPlan, resourceScenarioKey, shortHash, tradeFaceScenarioKey,
} from '../src/learning.ts';
import { REPLAY_LINES } from './fixture-learning-2026-12-19.mjs';

/* ---------- 建议注入：同一局面三画像 ---------- */

const minion = (o = {}) => ({
  id: 1, name: '', cardId: '', atk: 0, health: 1, maxHealth: 1, taunt: false, divineShield: false, frozen: false,
  stealth: false, windfury: false, poisonous: false, lifesteal: false, reborn: false, rush: false, charge: false,
  spellPower: 0, cantAttack: false, canAttack: true, ...o,
});
const side = (o = {}) => ({
  playerId: 1, isLocal: true, heroClass: '', heroName: '', heroCardId: '',
  health: 20, maxHealth: 30, armor: 0, heroAttack: 0, heroWindfury: false, fatigue: 0,
  mana: 5, manaMax: 5, overload: 0, handCount: 0, handCards: [], coinCount: 0, coinMana: 0, deckCount: 20,
  secrets: 0, auras: [], spellPower: 0, minions: [], weapon: null, playState: 'PLAYING', mulliganState: '', ...o,
});
const snap = (me, foe, turn = 8) => ({
  startedAt: '', turn, activePlayerId: 1, firstPlayerId: 1, isMyTurn: true, step: 'MAIN_ACTION', ended: false, result: null,
  me, opponent: foe, boardAttack: { mine: 0, theirs: 0 },
});

const SNAP_TRADE = snap(
  side({ health: 12, mana: 4, manaMax: 4, minions: [minion({ id: 1, name: '我方兵', cardId: 'X1', atk: 5, health: 5 })] }),
  side({ isLocal: false, heroClass: '战士', health: 20, minions: [minion({ id: 2, name: '敌方兵', cardId: 'X2', atk: 4, health: 4 })] }),
);
const SNAP_LETHAL = snap(
  side({ health: 12, mana: 4, manaMax: 4, minions: [minion({ id: 1, name: '我方兵', cardId: 'X1', atk: 6, health: 6 })] }),
  side({ isLocal: false, heroClass: '战士', health: 4, minions: [minion({ id: 2, name: '敌方兵', cardId: 'X2', atk: 2, health: 2 })] }),
  10,
);
const SNAP_DANGER = snap(
  side({ health: 4, mana: 4, manaMax: 4, minions: [minion({ id: 1, name: '我方兵', cardId: 'X1', atk: 2, health: 2 })] }),
  side({ isLocal: false, heroClass: '战士', health: 20, minions: [minion({ id: 2, name: '敌方兵', cardId: 'X2', atk: 8, health: 8 })] }),
  8,
);

const SCOPE = {
  profileKey: 'local-user', mode: 'GT_RANKED:FT_STANDARD', deckFingerprint: 'deckA', myClass: '圣骑士', oppClass: '战士', versionKey: 'hs-1',
};
const SETTINGS = normalizeLearningSettings({ enabled: true, minGames: 5, minShare: 0.70, minStrategyGames: 10, keepGames: 200 });

function factsForSnapshot(snapshot, choice, n, results) {
  const state = visibleStateFromSnapshot(snapshot);
  const key = tradeFaceScenarioKey(state);
  return Array.from({ length: n }, (_, i) => ({
    gameId: `g-${choice}-${i}`,
    schemaVersion: 1,
    startedAt: '2026-12-19T15:00:00+08:00',
    endedAt: '2026-12-19T15:05:00+08:00',
    mode: SCOPE.mode,
    versionKey: SCOPE.versionKey,
    deckFingerprint: SCOPE.deckFingerprint,
    myClass: '圣骑士',
    oppClass: SCOPE.oppClass,
    localPlayerId: 1,
    profileKey: SCOPE.profileKey,
    eligible: true,
    turns: snapshot.turn,
    opening: null,
    actions: [{
      seq: 1, turn: snapshot.turn, who: 'me', kind: 'attack', entityId: 1, cardId: 'X1', cardName: '我方兵',
      targetKind: choice === 'face' ? 'hero' : 'minion', targetEntityId: choice === 'face' ? 9 : 2, stateBefore: state,
    }],
  })).map((f, i) => ({
    fact: f,
    result: { gameId: f.gameId, result: results?.[i] ?? 'won', endedBy: 'normal', turns: snapshot.turn },
    scenarioKey: key,
  }));
}

function dataWith(snapshot, choice, n = 5, results) {
  const data = emptyLearningData();
  const arr = factsForSnapshot(snapshot, choice, n, results);
  data.facts = arr.map((x) => x.fact);
  data.results = arr.map((x) => x.result);
  return data;
}

test('同场面三画像：空画像=旧输出；4/5 达标出现真实数字并改变建议；反向偏好随之反转', () => {
  const base = briefAdvice(SNAP_TRADE);
  assert.equal(base.kind, 'trade');
  assert.match(base.text, /^先换:/);

  // 空画像：不加载任何学习上下文 → 输出与旧版逐字一致
  const noData = emptyLearningData();
  const scope1 = { ...SCOPE };
  const ctxEmpty = buildLearningAdviceContext(noData, SETTINGS, scope1, visibleStateFromSnapshot(SNAP_TRADE));
  assert.deepEqual(ctxEmpty.notes, []);
  const withEmpty = briefAdvice(SNAP_TRADE, { learning: ctxEmpty });
  assert.equal(withEmpty.text, base.text);
  assert.equal(withEmpty.kind, base.kind);

  // 达标偏好：4/5 先解场
  const clearData = dataWith(SNAP_TRADE, 'clear', 5);
  // 把最后一局改成 face，得到 4/5=80%
  clearData.facts[4] = { ...clearData.facts[4], actions: [{ ...clearData.facts[4].actions[0], targetKind: 'hero' }] };
  const ctxClear = buildLearningAdviceContext(clearData, SETTINGS, scope1, visibleStateFromSnapshot(SNAP_TRADE));
  assert.equal(ctxClear.notes.length, 1);
  assert.match(ctxClear.notes[0], /你近 5 局类似局面有 4 局先解场（80%）/);
  const withClear = briefAdvice(SNAP_TRADE, { learning: ctxClear });
  assert.notEqual(withClear.text, base.text);
  assert.match(withClear.text, /先换/);
  assert.match(withClear.text, /你近 5 局类似局面有 4 局先解场/);

  // 反向偏好：4/5 先打脸 → 可行时改为打脸，且方向反转
  const faceData = dataWith(SNAP_TRADE, 'face', 5);
  faceData.facts[4] = { ...faceData.facts[4], actions: [{ ...faceData.facts[4].actions[0], targetKind: 'minion', targetEntityId: 2 }] };
  const ctxFace = buildLearningAdviceContext(faceData, SETTINGS, scope1, visibleStateFromSnapshot(SNAP_TRADE));
  assert.match(ctxFace.notes[0], /你近 5 局类似局面有 4 局先打脸（80%）/);
  const withFace = briefAdvice(SNAP_TRADE, { learning: ctxFace });
  assert.match(withFace.text, /直接打脸/);
  assert.match(withFace.text, /你近 5 局类似局面有 4 局先打脸/);
  assert.equal(withFace.pick, undefined);

  // 3/5（60%）不达标 → 不注入任何证据，输出保持旧版
  const belowData = dataWith(SNAP_TRADE, 'clear', 5);
  belowData.facts[3].actions[0] = { ...belowData.facts[3].actions[0], targetKind: 'hero' };
  belowData.facts[4].actions[0] = { ...belowData.facts[4].actions[0], targetKind: 'hero' };
  const ctxBelow = buildLearningAdviceContext(belowData, SETTINGS, scope1, visibleStateFromSnapshot(SNAP_TRADE));
  assert.deepEqual(ctxBelow.notes, []);
  assert.equal(briefAdvice(SNAP_TRADE, { learning: ctxBelow }).text, base.text);

  // 暂停：即使有达标数据也不引用
  const ctxPaused = buildLearningAdviceContext(clearData, { ...SETTINGS, enabled: false }, scope1, visibleStateFromSnapshot(SNAP_TRADE));
  assert.equal(ctxPaused.enabled, false);
  assert.equal(briefAdvice(SNAP_TRADE, { learning: ctxPaused }).text, base.text);
});

test('确定斩杀与生存危险优先：偏好冲突时写分歧但维持斩杀/危险结论', () => {
  const lethalBase = briefAdvice(SNAP_LETHAL);
  assert.equal(lethalBase.kind, 'lethal');
  assert.match(lethalBase.text, /^能斩杀:/);

  const faceData = dataWith(SNAP_LETHAL, 'face', 5);
  faceData.facts[4].actions[0] = { ...faceData.facts[4].actions[0], targetKind: 'minion', targetEntityId: 2 };
  const ctxLethal = buildLearningAdviceContext(faceData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_LETHAL));
  assert.ok(ctxLethal.notes[0]?.includes('先打脸'));
  const lethalFacePref = briefAdvice(SNAP_LETHAL, { learning: ctxLethal });
  assert.equal(lethalFacePref.kind, 'lethal');
  assert.match(lethalFacePref.text, /^能斩杀:/);
  assert.match(lethalFacePref.text, /但这回合能斩杀，先斩杀/);
  assert.ok(!lethalFacePref.text.startsWith('按你的习惯'));

  const clearData = dataWith(SNAP_LETHAL, 'clear', 5);
  const ctxLethalClear = buildLearningAdviceContext(clearData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_LETHAL));
  const lethalClearPref = briefAdvice(SNAP_LETHAL, { learning: ctxLethalClear });
  assert.equal(lethalClearPref.kind, 'lethal');
  assert.match(lethalClearPref.text, /^能斩杀:/);
  assert.match(lethalClearPref.text, /偏好不覆盖斩杀/);

  const dangerBase = briefAdvice(SNAP_DANGER);
  assert.equal(dangerBase.kind, 'danger');
  const dangerData = dataWith(SNAP_DANGER, 'face', 5);
  const ctxDanger = buildLearningAdviceContext(dangerData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_DANGER));
  const dangerPref = briefAdvice(SNAP_DANGER, { learning: ctxDanger });
  assert.equal(dangerPref.kind, 'danger');
  assert.match(dangerPref.text, /^危险:/);
  assert.match(dangerPref.text, /偏好不覆盖生存/);
});

test('最多注入 2 条短证据；策略 9 局不展示、10 局展示且注明仅观察非因果', () => {
  // 10 局：6 胜 3 负 1 平；其中 6 局 clear / 4 局 face → pref clear 6/10 不达标，策略 10 局 clear 展示
  const data = dataWith(SNAP_TRADE, 'clear', 10, ['won', 'won', 'won', 'won', 'won', 'lost', 'lost', 'lost', 'tied', 'unknown']);
  // 让 4 局改成 face：clear 6/10=60% 不达标；clear 路线 6 局、face 路线 4 局均 <10 不展示
  for (let i = 6; i < 10; i += 1) data.facts[i].actions[0] = { ...data.facts[i].actions[0], targetKind: 'hero' };
  const ctx10 = buildLearningAdviceContext(data, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  assert.ok(!ctx10.notes.some((n) => n.includes('路线')), '单条路线不足 10 局不展示');
  assert.ok(ctx10.notes.length <= 2);

  // 10 局全是先解场：偏好达标 + 路线 10 局展示，但总证据最多 2 条
  const allClear = dataWith(SNAP_TRADE, 'clear', 10, ['won', 'won', 'won', 'won', 'won', 'won', 'lost', 'lost', 'tied', 'unknown']);
  const ctxAll = buildLearningAdviceContext(allClear, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  assert.ok(ctxAll.notes.length >= 2);
  assert.ok(ctxAll.notes.length <= 2);
  assert.ok(ctxAll.notes.some((n) => /10 局 6 胜 2 负 1 平 1 未知（仅观察、非因果、样本量 10）/.test(n)));
  const text = briefAdvice(SNAP_TRADE, { learning: ctxAll }).text;
  assert.ok((text.match(/你近 5 局|你近 10 局/g) ?? []).length <= 1, '偏好证据只出现一次');
  const full = advise(SNAP_TRADE, { learning: ctxAll });
  assert.ok(full.learningLead && /你近 10 局/.test(full.learningLead) && /先解场路线/.test(full.learningLead));
  assert.equal((full.learningNotes ?? []).length, 0, 'lead 已用满 2 条短证据，依据区不重复');
  const fullRendered = renderAdvice(full, SNAP_TRADE);
  assert.equal((fullRendered.match(/你近 10 局/g) ?? []).length, 1, '同一偏好句只出现一次');
  assert.equal((fullRendered.match(/先解场路线/g) ?? []).length, 1, '同一策略句只出现一次');

  // 9 局同路线：即使偏好达标也不展示路线
  const nine = dataWith(SNAP_TRADE, 'clear', 9);
  const ctx9 = buildLearningAdviceContext(nine, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  assert.ok(!ctx9.notes.some((n) => n.includes('路线')));
});

const SNAP_RESOURCE = snap(
  side({
    health: 25, mana: 4, manaMax: 4,
    handCards: [
      { id: 1, cardId: 'CS2_182', name: '冰风雪人', cost: 2, prepared: false, poweredUp: false },
      { id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2, prepared: false, poweredUp: false },
    ],
  }),
  side({ isLocal: false, heroClass: '战士', health: 20 }),
);

function resourceFacts(snapshot, choice, n = 5) {
  const state = visibleStateFromSnapshot(snapshot);
  return Array.from({ length: n }, (_, i) => ({
    gameId: `res-${choice}-${i}`,
    schemaVersion: 1,
    startedAt: '2026-12-19T15:00:00+08:00',
    endedAt: '2026-12-19T15:05:00+08:00',
    mode: SCOPE.mode,
    versionKey: SCOPE.versionKey,
    deckFingerprint: SCOPE.deckFingerprint,
    myClass: '圣骑士',
    oppClass: SCOPE.oppClass,
    localPlayerId: 1,
    profileKey: SCOPE.profileKey,
    eligible: true,
    turns: snapshot.turn,
    opening: null,
    actions: [{
      seq: 1, turn: snapshot.turn, who: 'me',
      kind: choice === 'commit' ? 'play' : 'attack',
      ...(choice === 'commit'
        ? { entityId: 2, cardId: 'CS2_024', cardName: '寒冰箭', source: 'player_hand', cost: 2 }
        : { entityId: 9, cardId: 'X9', cardName: '我方兵', targetKind: 'hero' }),
      stateBefore: state,
    }],
  }));
}

function dataWithResource(snapshot, choice, n = 5) {
  const data = emptyLearningData();
  const facts = resourceFacts(snapshot, choice, n);
  data.facts = facts;
  data.results = facts.map((f) => ({ gameId: f.gameId, result: 'won', endedBy: 'normal', turns: snapshot.turn }));
  return data;
}

test('资源偏好接线：commit 时可行资源牌前置，hold 时资源牌靠后/不先交；绝不把非资源牌叫资源牌', () => {
  const base = briefAdvice(SNAP_RESOURCE);
  assert.equal(base.kind, 'develop');
  assert.ok(base.text.indexOf('冰风雪人') < base.text.indexOf('寒冰箭'), '空画像保持旧版顺序');

  const emptyCtx = buildLearningAdviceContext(emptyLearningData(), SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  assert.equal(briefAdvice(SNAP_RESOURCE, { learning: emptyCtx }).text, base.text);
  const pausedCtx = buildLearningAdviceContext(dataWithResource(SNAP_RESOURCE, 'commit'), { ...SETTINGS, enabled: false }, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  assert.equal(briefAdvice(SNAP_RESOURCE, { learning: pausedCtx }).text, base.text);

  // 4/5 commit
  const commitData = dataWithResource(SNAP_RESOURCE, 'commit');
  commitData.facts[4] = { ...commitData.facts[4], actions: [{ ...commitData.facts[4].actions[0], kind: 'attack', cardId: 'X9', cardName: '我方兵', entityId: 9 }] };
  const ctxCommit = buildLearningAdviceContext(commitData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  assert.match(ctxCommit.notes[0], /你近 5 局类似局面有 4 局交出资源牌（80%）/);
  const withCommit = briefAdvice(SNAP_RESOURCE, { learning: ctxCommit });
  assert.equal(withCommit.kind, 'develop');
  assert.ok(withCommit.text.indexOf('寒冰箭') < withCommit.text.indexOf('冰风雪人'), 'commit 时资源牌寒冰箭应排在冰风雪人前');
  assert.match(withCommit.text, /按费打:寒冰箭/);
  assert.doesNotMatch(withCommit.text, /冰风雪人[^。]*资源牌|资源牌[^。]*冰风雪人/);
  assert.equal(withCommit.text.includes('先交出资源牌「冰风雪人」'), false);

  // 4/5 hold
  const holdData = dataWithResource(SNAP_RESOURCE, 'hold');
  holdData.facts[4] = { ...holdData.facts[4], actions: [{ ...holdData.facts[4].actions[0], kind: 'play', cardId: 'CS2_024', cardName: '寒冰箭', entityId: 2, source: 'player_hand' }] };
  const ctxHold = buildLearningAdviceContext(holdData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  assert.match(ctxHold.notes[0], /你近 5 局类似局面有 4 局保留资源牌（80%）/);
  const withHold = briefAdvice(SNAP_RESOURCE, { learning: ctxHold });
  assert.equal(withHold.kind, 'develop');
  assert.match(withHold.text, /按费打:冰风雪人/);
  assert.equal(withHold.text.includes('寒冰箭'), false, 'hold 且有非资源可出时不应把寒冰箭排进按费打');
  assert.match(withHold.text, /偏好参考：.*保留资源牌/);

  // 手里唯一可打的只有资源牌 + hold：明确说按习惯保留资源牌 X（不写没牌可打），完整工具候选/lead 一致
  const onlyRes = snap(
    side({ health: 25, mana: 4, manaMax: 4, handCards: [{ id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2, prepared: false, poweredUp: false }] }),
    side({ isLocal: false, heroClass: '战士', health: 20 }),
  );
  const onlyData = dataWithResource(onlyRes, 'hold');
  onlyData.facts[4] = { ...onlyData.facts[4], actions: [{ ...onlyData.facts[4].actions[0], kind: 'play', cardId: 'CS2_024', cardName: '寒冰箭', entityId: 2, source: 'player_hand' }] };
  const ctxOnlyHold = buildLearningAdviceContext(onlyData, SETTINGS, SCOPE, visibleStateFromSnapshot(onlyRes));
  const onlyHold = briefAdvice(onlyRes, { learning: ctxOnlyHold });
  assert.equal(onlyHold.kind, 'hold');
  assert.equal(onlyHold.text.includes('按费打:寒冰箭'), false);
  assert.equal(onlyHold.text.includes('没牌可打'), false, '手里有可打资源牌，只是偏好保留，不能说没牌可打');
  assert.match(onlyHold.text, /保留资源牌 寒冰箭/);
  assert.equal(onlyHold.text.includes('除非斩杀/生存必需'), true);
  const fullOnlyHold = advise(onlyRes, { learning: ctxOnlyHold });
  assert.match(fullOnlyHold.learningLead ?? '', /保留资源牌「寒冰箭」/);
  assert.equal((fullOnlyHold.learningLead ?? '').includes('除非斩杀/生存必需'), true);
  assert.equal(fullOnlyHold.candidates.some((c) => c.startsWith('打得出的牌')), false, '唯一可打的是资源牌时不得列成可出推荐');
  const renderOnlyHold = renderAdvice(fullOnlyHold, onlyRes);
  assert.equal(renderOnlyHold.includes('打得出的牌'), false);
  assert.equal(renderOnlyHold.includes('没牌可打'), false);
  assert.match(renderOnlyHold, /保留资源牌「寒冰箭」/);
  // 资源 hold + 斩杀/危险仍不被覆盖（见下方 lethal/danger 断言）

  // 斩杀/危险仍不被资源偏好覆盖
  const dangerRes = snap(
    side({
      health: 4, mana: 4, manaMax: 4,
      handCards: [{ id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2, prepared: false, poweredUp: false }],
    }),
    side({ isLocal: false, heroClass: '战士', health: 20, minions: [minion({ id: 2, name: '敌方兵', cardId: 'X2', atk: 8, health: 8 })] }),
  );
  const dangerData = dataWithResource(dangerRes, 'commit');
  dangerData.facts[4] = { ...dangerData.facts[4], actions: [{ ...dangerData.facts[4].actions[0], kind: 'attack', cardId: 'X9', cardName: '我方兵', entityId: 9 }] };
  const ctxDangerRes = buildLearningAdviceContext(dangerData, SETTINGS, SCOPE, visibleStateFromSnapshot(dangerRes));
  const dangerWithRes = briefAdvice(dangerRes, { learning: ctxDangerRes });
  assert.equal(dangerWithRes.kind, 'danger');
  assert.match(dangerWithRes.text, /^危险:/);
  assert.match(dangerWithRes.text, /偏好不覆盖生存/);
  const lethalRes = snap(
    side({
      health: 12, mana: 4, manaMax: 4,
      minions: [minion({ id: 1, name: '我方兵', cardId: 'X1', atk: 6, health: 6 })],
      handCards: [{ id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2, prepared: false, poweredUp: false }],
    }),
    side({ isLocal: false, heroClass: '战士', health: 4, minions: [minion({ id: 2, name: '敌方兵', cardId: 'X2', atk: 2, health: 2 })] }),
    10,
  );
  const lethalData = dataWithResource(lethalRes, 'hold');
  lethalData.facts[4] = { ...lethalData.facts[4], actions: [{ ...lethalData.facts[4].actions[0], kind: 'play', cardId: 'CS2_024', cardName: '寒冰箭', entityId: 2, source: 'player_hand' }] };
  const ctxLethalRes = buildLearningAdviceContext(lethalData, SETTINGS, SCOPE, visibleStateFromSnapshot(lethalRes));
  const lethalWithRes = briefAdvice(lethalRes, { learning: ctxLethalRes });
  assert.equal(lethalWithRes.kind, 'lethal');
  assert.match(lethalWithRes.text, /^能斩杀:/);
  assert.match(lethalWithRes.text, /偏好不覆盖斩杀/);
});

/* ---------- World 端到端 ---------- */

function makeWorld(dataDir, overrides = {}) {
  const nowRef = { t: Date.parse('2026-12-19T15:33:59+08:00') };
  const cfg = {
    ...definition.defaults(), enabled: true, mode: 'normal', localPlayerId: '2', ...(overrides.cfg ?? {}),
  };
  const world = new HearthstoneWorld({
    id: definition.id, cfg, timezone: 'Asia/Shanghai', botName: 'Coo',
    botDir: dataDir, packageDir: dataDir, dataDir, repoRoot: dataDir,
    secret: () => '', storeSecret: () => {}, persist: (patch) => Object.assign(cfg, patch),
    restart: async () => {}, now: () => nowRef.t,
  });
  return { world, cfg, nowRef };
}

const STORE_EVENTS = [
  {
    type: 'hearthstone.turn', ts: '2026-12-19T15:33:49.114+08:00', source: 'hearthstone', senderKey: 'hearthstone.turn:16',
    cursor: 119535, contextDelivery: 'deliver', meta: {},
    text: '第 16 回合,轮到我。我 15 血、手牌 4 张、9/8 水晶;对手 7 血,1 个随从(攻 6 / 血 6 合计,1 个嘲讽)。\n建议:不过对面有 1 个嘲讽挡着(共 6 血),你的攻击得先过墙,按费打:坚韧的托雷斯(5费 3/4 嘲讽 圣盾)、剑龙骑术(3费 +2/+6 召唤),剩 1 费(没有更便宜的了)。',
  },
  {
    type: 'desktop-pet.self', ts: '2026-12-19T15:33:54.824+08:00', source: 'desktop-pet', senderKey: 'desktop-pet.self',
    cursor: 119538, contextDelivery: 'archive-only', meta: { kind: 'say', beats: [{ text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。' }] },
    text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。',
  },
  { type: 'desktop-pet.self', ts: '2026-12-19T15:33:55.000+08:00', source: 'desktop-pet', cursor: 119540, meta: { kind: 'activity', steps: ['end_turn'] }, text: '做了:end_turn' },
];

function attachHost(world, events = STORE_EVENTS, storeOverrides = {}) {
  const pushed = [];
  const instanceEvents = events.map((e) => e && e.type === 'hearthstone.turn' && e.meta && !('hearthstoneTurnInstance' in e.meta)
    ? { ...e, meta: { ...e.meta, hearthstoneTurnInstance: world.turnInstanceId } }
    : e);
  world.host = {
    log: { info: () => {}, warn: () => {}, error: () => {} },
    pushEvent: async (ev) => {
      pushed.push({ kind: 'event', ...ev });
      return { contextDelivery: 'deliver', cursor: 200 + pushed.length, ts: ev.ts, text: ev.text };
    },
    pushDeferred: (ev, opts) => {
      pushed.push({ kind: 'deferred', type: ev.type, senderKey: ev.senderKey, trigger: opts?.trigger, spec: ev });
    },
    store: {
      range: (q) => instanceEvents.filter((e) => !q.source || e.source === q.source),
      get: () => undefined,
      latestCursor: () => 119550,
      around: () => [],
      grep: () => [],
      ...storeOverrides,
    },
  };
  return pushed;
}

test('World 端到端重放 12-19：事实/动作/建议对照/复盘/落盘隐私与防虚构', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-world-'));
  try {
    const { world } = makeWorld(dir);
    attachHost(world);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const st = world.learning.status();
    assert.equal(st.totalFacts, 1);
    assert.equal(st.eligibleGames, 1);
    const data = world.learning.snapshotData();
    const fact = data.facts[0];
    assert.equal(fact.eligible, true);
    assert.equal(fact.oppClass, '战士');
    assert.equal(fact.myClass, '圣骑士');
    assert.equal(data.results[0].result, 'won');
    assert.equal(data.results[0].endedBy, 'opponent_conceded');
    // 第 16 回合起动作不含投身战争；早期第 6 回合有一张 id=64
    const t16Plus = fact.actions.filter((a) => a.turn >= 16);
    assert.equal(t16Plus.some((a) => a.cardName === '投身战争' || a.cardId === 'BE_142'), false);
    const early = fact.actions.filter((a) => a.cardName === '投身战争');
    assert.equal(early.length, 1);
    assert.equal(early[0].turn, 6);
    assert.equal(early[0].entityId, 64);
    assert.ok(t16Plus.some((a) => a.cardName === '坚韧的托雷斯'));
    assert.ok(t16Plus.some((a) => a.cardName === '飞龙机动'));
    assert.ok(t16Plus.some((a) => a.cardName === '时序幼龙' && a.targetName === '钢铁魔像'));

    // 建议对照：spoken=投身战争(id49)，实际不同/未执行；工具回执不作为播报
    const spoken = data.suggestions.find((s) => s.source === 'speech');
    assert.ok(spoken, '应记录真实播报对照');
    assert.equal(spoken.association, 'spoken_before_action');
    assert.equal(spoken.plan.cards[0].name, '投身战争');
    assert.equal(spoken.plan.cards[0].entityId, 49);
    assert.equal(spoken.comparison.outcome, 'different');
    assert.deepEqual(spoken.comparison.unexecuted, [{ name: '投身战争' }]);
    assert.equal(data.suggestions.some((s) => s.spoken === false && s.plan.cards.some((c) => c.name === '坚韧的托雷斯')), true);

    // 复盘与 last_game：有对照、无虚拟归因
    const learnTool = world.tools().find((t) => t.name === 'hearthstone_learning');
    const review = (await learnTool.handler({ action: 'review' }, { log: console })).text;
    assert.match(review, /关键分歧/);
    assert.match(review, /投身战争/);
    assert.match(review, /未在此后动作记录中出现的建议牌/);
    assert.match(review, /下次可试/);
    assert.doesNotMatch(review, /因.*投身战争.*(赢|胜)|满费士兵|破墙|投身战争撞魔像/);
    assert.doesNotMatch(review, /听从|采纳|没听|建议错/);
    const lastGame = (await world.tools().find((t) => t.name === 'hearthstone_last_game').handler({}, { log: console })).text;
    assert.match(lastGame, /动作\(7 条/);
    assert.match(lastGame, /第 16 回合 · 我 · 打出 坚韧的托雷斯/);
    assert.match(lastGame, /第 17 回合 · 对手 · 钢铁魔像 攻击 时序幼龙/);
    assert.match(lastGame, /关键分歧/);
    assert.doesNotMatch(lastGame, /满费士兵|破墙|因.*投身战争.*赢|投身战争撞魔像/);
    // 动作顺序：我方 T16 三动作之后，对手 钢铁魔像 随后还攻击
    const myT16 = fact.actions.filter((a) => a.turn === 16 && a.who === 'me');
    assert.equal(myT16.length, 3);
    const lastMyT16Seq = Math.max(...myT16.map((a) => a.seq));
    const golemAttack = fact.actions.find((a) =>
      a.seq > lastMyT16Seq && a.turn === 17 && a.who === 'opponent'
      && a.kind === 'attack' && a.cardName === '钢铁魔像' && a.targetName === '时序幼龙');
    assert.ok(golemAttack, '第 17 回合应有对手 钢铁魔像 攻击 时序幼龙');
    assert.equal(golemAttack.cardId, 'BE_561t');
    assert.equal(golemAttack.targetKind, 'minion');

    // 下局建议注入：1 局样本不足，不出现学习依据/投身战争
    const state = visibleStateFromSnapshot(world.lastSnapshot);
    const ctx = world.learning.adviceContext(world.learningScope(world.lastSnapshot), state);
    assert.deepEqual(ctx.notes, []);

    // 落盘隐私：不得含玩家名/完整播报/聊天
    const file = join(dir, 'hearthstone-learning', 'learning.json');
    const raw = readFileSync(file, 'utf8');
    assert.equal(raw.includes('对手甲'), false);
    assert.equal(raw.includes('我方乙'), false);
    assert.equal(/#/.test(raw), false, '学习文件不得包含 # 玩家名');
    assert.equal(raw.includes('盾挡反伤'), false, '不得保存播报全文');
    assert.equal(raw.includes('钢铁魔像 盾'), false);

    // 工具 status/evidence
    const status = (await learnTool.handler({}, { log: console })).text;
    assert.match(status, /可用于学习的完整局数：1 局/);
    assert.match(status, /对方认输/);
    assert.equal(status.includes('对手甲'), false);
    const evidence = (await learnTool.handler({ action: 'evidence' }, { log: console })).text;
    assert.match(evidence, /当前分组/);
    assert.match(evidence, /暂无达标偏好/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('World 生命周期：重复回放去重、暂停不采集不引用、恢复只学新局', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-life-'));
  try {
    const { world, cfg } = makeWorld(dir);
    attachHost(world);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 1);

    // 重启（新实例同目录）补报/重放同一局：gameId 稳定 → 不重复累加，保留原记录
    const { world: w2, cfg: cfg2 } = makeWorld(dir);
    attachHost(w2);
    w2.onLines(REPLAY_LINES, false);
    await w2.chain;
    const st2 = w2.learning.status();
    assert.equal(st2.totalFacts, 1, '同一局回放不得累加');
    assert.equal(st2.eligibleGames, 1);

    // 暂停：不采集、不建议引用
    cfg2.learningEnabled = false;
    const pausedReplay = REPLAY_LINES.map((l) => l.replace(/15:18:00/g, '15:16:00'));
    w2.onLines(pausedReplay, false);
    await w2.chain;
    assert.equal(w2.learning.status().totalFacts, 1, '暂停期间不采集新局');
    const snapNow = w2.lastSnapshot;
    assert.equal(w2.learningAdviceContext(snapNow), undefined, '暂停期间不引用学习上下文');
    assert.match(w2.learning.formatStatus(), /已暂停/);

    // 恢复后只学新局（且不重新算入暂停期间那局）
    cfg2.learningEnabled = true;
    const newGame = REPLAY_LINES.map((l) => l.replace(/15:18:00/g, '15:10:00'));
    w2.onLines(newGame, false);
    await w2.chain;
    assert.equal(w2.learning.status().totalFacts, 2, '恢复后只学启用后的新局');

    // 补历史（initial=true）只留可核事实并标不可用于学习
    const histGame = REPLAY_LINES.map((l) => l.replace(/15:18:00/g, '15:05:00'));
    w2.onLines(histGame, true);
    await w2.chain;
    const s3 = w2.learning.status();
    assert.equal(s3.totalFacts, 3);
    assert.equal(s3.eligibleGames, 2, '补历史不计学习样本');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('World 坏档降级与旧档案不参与；存储清理/工具清空二次确认/排除/面板与设置入口', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-store-'));
  try {
    // 预置旧档案假数据 + 坏学习档
    writeFileSync(join(dir, 'hearthstone-games.jsonl'), JSON.stringify({
      startedAt: 'A', endedAt: 'B', result: 'won', turns: 8, me: { heroClass: '圣骑士' }, opponent: { heroClass: '战士' },
      final: { myHp: 20, myArmor: 0, foeHp: 0, foeArmor: 0 }, lowHp: 20, turnLog: [{ turn: 5, advised: '投身战争', played: '投身战争', agreed: true }],
    }) + '\n', 'utf8');
    mkdirSync(join(dir, 'hearthstone-learning'), { recursive: true });
    writeFileSync(join(dir, 'hearthstone-learning', 'learning.json'), '{broken', 'utf8');

    const { world, cfg } = makeWorld(dir);
    attachHost(world);
    const learnTool = world.tools().find((t) => t.name === 'hearthstone_learning');
    const status0 = (await learnTool.handler({}, { log: console })).text;
    assert.match(status0, /读取失败|空数据/);
    assert.equal(world.learning.status().eligibleGames, 0, '旧 games.jsonl 不推断历史');
    // 普通工具仍工作
    const stateTool = world.tools().find((t) => t.name === 'hearthstone_state');
    const stateOut = (await stateTool.handler({}, { log: console })).text;
    assert.match(stateOut, /Power\.log|没有进行中的对局/);

    // 喂新局 → 坏档被新数据覆盖重建
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 1);
    assert.equal(world.learning.isDegraded, false);

    // 学习工具 clear 无 confirm 只提示
    const prompt = (await learnTool.handler({ action: 'clear' }, { log: console })).text;
    assert.match(prompt, /confirm=true/);
    assert.equal(world.learning.status().totalFacts, 1, '无 confirm 不得清空');

    // 面板/设置入口：默认配置含学习开关；面板 learning 热更；清空二次确认
    assert.equal(definition.defaults().learningEnabled, true);
    assert.ok(world.webUi('zh').config.some((g) => g.id === 'hearthstone.learning' &&
      g.schema.properties['worlds.hearthstone.learningEnabled']));
    const toggled = await world.panelInvoke('main', 'learning', [false]);
    assert.equal(toggled.ok, true);
    assert.equal(cfg.learningEnabled, false);
    assert.equal(toggled.status.learning.enabled, false);
    await world.panelInvoke('main', 'learning', [true]);
    assert.equal(cfg.learningEnabled, true);
    const evidencePanel = await world.panelInvoke('main', 'learningEvidence', []);
    assert.match(evidencePanel.message, /当前分组/);

    const noConfirm = await world.panelInvoke('main', 'learningClear', []);
    assert.equal(noConfirm.ok, false);
    assert.equal(noConfirm.needConfirm, true);
    assert.equal(world.learning.status().totalFacts, 1);
    // 首击 confirm=true 只进入待确认，不得直接清空；第二次确认才清空
    const armedPanel = await world.panelInvoke('main', 'learningClear', [true]);
    assert.equal(armedPanel.ok, false);
    assert.equal(armedPanel.needConfirm, true);
    assert.equal(world.learning.status().totalFacts, 1, '面板首次确认不得绕过二次确认');
    const cleared = await world.panelInvoke('main', 'learningClear', [true]);
    assert.equal(cleared.ok, true);
    assert.equal(world.learning.status().totalFacts, 0);

    // 清空后旧补报同一局不复活
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 0, '清空屏障挡住旧回放');

    // 存储清理入口 + 英文回执不含中文
    const newDir = mkdtempSync(join(tmpdir(), 'hs-learn-store-en-'));
    try {
      const { world: wEn } = makeWorld(newDir);
      const zh = wEn.webUi('zh').storage.find((s) => s.key === 'hearthstone-learning');
      const en = wEn.webUi('en').storage.find((s) => s.key === 'hearthstone-learning');
      assert.ok(zh && en);
      assert.equal(zh.danger, true);
      assert.match(zh.location, /hearthstone-learning/);
      assert.match(zh.note, /学习/);
      assert.doesNotMatch(en.label + en.note + en.stat(), /[\u3400-\u9fff]/);
      assert.doesNotMatch(String(await en.clear()), /[\u3400-\u9fff]/);
    } finally { rmSync(newDir, { recursive: true, force: true }); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('解析器：光环/仪式/咒符与真奥秘混场回归；自动施放/衍生物标来源；同名不同实例留手可核', () => {
  const p = new PowerLogParser(() => '2026-12-19T15:33:59+08:00');
  p.setLocalPlayerId(2);
  p.feed(REPLAY_LINES);
  const s = p.snapshot();
  assert.equal(s.me.secrets, 0, '光环不算奥秘');
  assert.equal(s.me.auras?.length, 2, '两个光环单独记');
  assert.equal(s.endedBy, 'opponent_conceded');
  assert.equal(s.concededBy, 'opponent');
  const actions = p.recent(60);
  const t16 = actions.filter((a) => a.turn >= 16 && a.who === 'me');
  assert.equal(t16.some((a) => a.cardName === '投身战争'), false);
  assert.ok(t16.every((a) => a.stateBefore?.turn === 16));
  const t6 = actions.find((a) => a.turn === 6 && a.kind === 'play');
  assert.equal(t6.entityId, 64);
  assert.equal(t6.actionSource, 'player_hand');
  const t16first = t16[0];
  assert.ok(t16first.stateBefore.myHand.some((c) => c.id === 49 && c.name === '投身战争'), '9费同名投身战争仍留在手');

  // 自动施放（实体不在 HAND 而是 PLAY/SETASIDE）与衍生物来源标注
  const autoLines = [
    'D 16:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 16:00:00.0000000 GameState.DebugPrintPower() - GameEntity EntityID=1',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=STATE value=RUNNING',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=1',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CURRENT_PLAYER value=1',
    'D 16:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=2 PlayerID=1',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=HERO_ENTITY value=68',
    'D 16:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=3 PlayerID=2',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=HERO_ENTITY value=70',
    'D 16:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=68 CardID=HERO_01w',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CLASS value=WARRIOR',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 16:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=70 CardID=HERO_04',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CLASS value=PALADIN',
    'D 16:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
    'D 16:00:00.1000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=88 CardID=CS2_029',
    'D 16:00:00.1000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL',
    'D 16:00:00.1000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
    'D 16:00:00.1000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
    'D 16:00:00.2000000 GameState.DebugPrintPower() - BLOCK_START BlockType=PLAY Entity=[entityName=火球术 id=88 zone=PLAY zonePos=1 cardId=CS2_029 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 ',
    'D 16:00:00.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=[entityName=火球术 id=88 zone=PLAY zonePos=1 cardId=CS2_029 player=2] tag=ZONE value=GRAVEYARD',
    'D 16:00:00.2000000 GameState.DebugPrintPower() - BLOCK_END',
  ];
  const p2 = new PowerLogParser(() => '2026-12-19T16:00:01+08:00');
  p2.setLocalPlayerId(2);
  p2.feed(autoLines);
  const auto = p2.recent(10).find((a) => a.kind === 'play');
  assert.ok(auto);
  assert.equal(auto.autoCast, true);
  assert.equal(auto.actionSource, 'auto_cast');
});

test('事件库按当前对局时间窗隔离：连续两局同回合号不串建议/规则错误', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-window-'));
  try {
    const { world, nowRef } = makeWorld(dir);
    const shiftHour = (lines) => lines.map((line) => {
      const m = /^([A-Z]) (\d{2}):(\d{2}):(\d{2}(?:\.\d+)?) (.*)$/.exec(line);
      if (!m) return line;
      const hh = (Number(m[2]) + 1) % 24;
      return `${m[1]} ${String(hh).padStart(2, '0')}:${m[3]}:${m[4]} ${m[5]}`;
    });
    const mkTurn = (ts, cursor, text) => ({ type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor, ts, contextDelivery: 'deliver', meta: {}, text });
    const mkSay = (ts, cursor, text) => ({ type: 'desktop-pet.self', source: 'desktop-pet', senderKey: 'desktop-pet.self', cursor, ts, meta: { kind: 'say', beats: [{ text }] }, text });
    const events = [
      // 上一局（14:33，同回合号 16）
      mkTurn('2026-12-19T14:33:49.114+08:00', 4001, '第 16 回合,轮到我。\n建议:按费打:火球术(4费 伤害6)'),
      mkSay('2026-12-19T14:33:54.824+08:00', 4002, '火球术 打出去。'),
      // 当前第一局（15:33，回合 16）
      mkTurn('2026-12-19T15:33:49.114+08:00', 5001, STORE_EVENTS[0].text),
      mkSay('2026-12-19T15:33:54.824+08:00', 5002, STORE_EVENTS[1].text),
      // 当前第二局（16:33，同回合号 16）
      mkTurn('2026-12-19T16:33:49.114+08:00', 6001, '第 16 回合,轮到我。\n建议:按费打:飞龙机动(4费 召唤)'),
      mkSay('2026-12-19T16:33:54.824+08:00', 6002, '飞龙机动 打出去，两条幼龙站场。'),
      // 下一局（17:33，同回合号 16）
      mkTurn('2026-12-19T17:33:49.114+08:00', 7001, '第 16 回合,轮到我。\n建议:按费打:火球术(4费 伤害6)'),
      mkSay('2026-12-19T17:33:54.824+08:00', 7002, '火球术 打出去。'),
    ];
    attachHost(world, events);

    nowRef.t = Date.parse('2026-12-19T15:34:01.500+08:00');
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const firstId = world.learning.snapshotData().facts[0]?.gameId;
    assert.ok(firstId);

    nowRef.t = Date.parse('2026-12-19T16:34:01.500+08:00');
    const nextGame = shiftHour(REPLAY_LINES);
    world.onLines(nextGame, false);
    await world.chain;

    const data = world.learning.snapshotData();
    assert.equal(data.facts.length, 2);
    const [f1, f2] = data.facts;
    assert.notEqual(f1.gameId, f2.gameId);
    const s1 = data.suggestions.filter((s) => s.gameId === f1.gameId);
    const s2 = data.suggestions.filter((s) => s.gameId === f2.gameId);
    const cursors = (list) => list.map((s) => (s.source === 'extension' ? s.cursor : s.spokenCursor)).sort((a, b) => a - b);
    assert.deepEqual(cursors(s1), [5001, 5002], '第一局只记自己局内时间窗的扩展建议/播报');
    assert.deepEqual(cursors(s2), [6001, 6002], '第二局（同回合号）只记自己局内时间窗，不串第一局/下一局');
    assert.equal(s1.some((s) => s.plan.cards.some((c) => c.name === '火球术')), false, '上一局/下一局建议不混入');
    assert.equal(s2.some((s) => s.plan.cards.some((c) => c.name === '火球术' || c.name === '投身战争')), false);
    const spoken2 = s2.find((s) => s.source === 'speech');
    assert.equal(spoken2.plan.cards[0].name, '飞龙机动');
    assert.equal(spoken2.plan.cards[0].entityId, 117);
    assert.equal(spoken2.association, 'spoken_before_action');
    assert.equal(spoken2.comparison.outcome, 'match', '实际确实打出飞龙机动');
    assert.equal(data.ruleErrors.filter((r) => r.gameId === f1.gameId || r.gameId === f2.gameId).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('学习 allActions 不受 historySize 截断：>200 动作长局仍保留首回合与末动作及决策样本', () => {
  const lines = [
    'D 20:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 20:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
    'D 20:00:00.0000000 GameState.DebugPrintGame() - FormatType=FT_STANDARD',
    'D 20:00:00.0000000 GameState.DebugPrintPower() - GameEntity EntityID=1',
    'D 20:00:00.0000000 GameState.DebugPrintPower() -     tag=STATE value=RUNNING',
    'D 20:00:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=1',
    'D 20:00:00.0000000 GameState.DebugPrintPower() -     tag=CURRENT_PLAYER value=1',
    'D 20:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=2 PlayerID=1',
    'D 20:00:00.0000000 GameState.DebugPrintPower() -     tag=PLAYER_ID value=1',
    'D 20:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=3 PlayerID=2',
    'D 20:00:00.0000000 GameState.DebugPrintPower() -     tag=PLAYER_ID value=2',
    'D 20:00:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1',
    'D 20:00:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=RESOURCES value=4',
    'D 20:00:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=RESOURCES_USED value=0',
    'D 20:00:00.1000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=68 CardID=CS2_024',
    'D 20:00:00.1000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL',
    'D 20:00:00.1000000 GameState.DebugPrintPower() -     tag=COST value=2',
    'D 20:00:00.1000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
    'D 20:00:00.1000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
  ];
  for (let i = 1; i <= 250; i += 1) {
    lines.push(`D 20:00:00.2000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=${i}`);
    lines.push('D 20:00:00.3000000 GameState.DebugPrintPower() - BLOCK_START BlockType=PLAY Entity=[entityName=寒冰箭 id=68 zone=HAND zonePos=1 cardId=CS2_024 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 ');
    lines.push('D 20:00:00.3000000 GameState.DebugPrintPower() - BLOCK_END');
  }
  const p = new PowerLogParser(() => '2026-12-19T20:00:10+08:00');
  p.setLocalPlayerId(2);
  p.setHistoryLimit(50);
  p.feed(lines);
  assert.equal(p.recent(300).length, 50, 'recent 仍遵守 historySize');
  const all = p.allActions(2000);
  assert.equal(all.length, 250, '学习动作不被 historySize 截断');
  assert.equal(all[0].turn, 1);
  assert.equal(all[0].seq, 1);
  assert.equal(all[all.length - 1].turn, 250);
  assert.equal(all[all.length - 1].seq, 250);
  const fact = {
    gameId: 'long-game', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'GT_RANKED', versionKey: 'v',
    deckFingerprint: 'd', myClass: '法师', oppClass: '战士', localPlayerId: 2, profileKey: 'local:2',
    eligible: true, turns: 250, opening: null, turnStates: [],
    actions: LearningStore.toFactActions(all),
  };
  assert.equal(fact.actions.length, 250);
  const decisions = classifyDecisions(fact).filter((d) => d.category === 'resource');
  assert.ok(decisions.some((d) => d.turn === 1 && d.choice === 'commit'), '第 1 回合决策样本不能因截断丢失');
  assert.ok(decisions.some((d) => d.turn === 250 && d.choice === 'commit'), '末回合决策样本仍保留');
});

test('World 隐私：仅本实例可信 desktop-pet.self say 落盘；普通消息/外 run/未完成/私密标记不入库', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-priv-'));
  try {
    const { world } = makeWorld(dir);
    const secret = 'PRIVACY_MARKER_8c1d';
    const goodSay = {
      type: 'desktop-pet.self', source: 'desktop-pet', senderKey: 'desktop-pet.self', cursor: 9002,
      ts: '2026-12-19T15:33:54.824+08:00', origin: 'external', contextDelivery: 'archive-only',
      meta: { kind: 'say', beats: [{ text: `投身战争 满 9 费砸出去：让它去撞 6/6 的钢铁魔像。${secret} 时序幼龙再打脸 3 点` }] },
      text: `投身战争 满 9 费砸出去：让它去撞 6/6 的钢铁魔像。${secret} 时序幼龙再打脸 3 点`,
    };
    const events = [
      { type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 9001, run: 'runA', ts: '2026-12-19T15:33:49.114+08:00', contextDelivery: 'deliver', meta: {}, text: STORE_EVENTS[0].text },
      goodSay,
      { ...goodSay, cursor: 9003, run: 'runB', ts: '2026-12-19T15:33:55.000+08:00', text: '投身战争 满 9 费砸出去' },
      { type: 'desktop-pet.message', source: 'desktop-pet', senderKey: 'desktop-pet.message', cursor: 9004, ts: '2026-12-19T15:33:55.100+08:00', meta: { kind: 'say', beats: [{ text: 'say' }] }, text: `普通消息 ${secret}` },
      { ...goodSay, cursor: 9005, ts: '2026-12-19T15:33:55.200+08:00', meta: { kind: 'say', beats: [] }, text: `未完成 ${secret}` },
      { ...goodSay, cursor: 9006, ts: '2026-12-19T15:33:55.300+08:00', contextDelivery: 'deliver', text: `未完成投递 ${secret}` },
    ];
    attachHost(world, events);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const data = world.learning.snapshotData();
    const speech = data.suggestions.filter((s) => s.source === 'speech');
    assert.equal(speech.length, 1, '只接受本实例可信 self/say 播报');
    assert.equal(speech[0].spokenCursor, 9002);
    assert.equal(speech[0].plan.cards[0].name, '投身战争');
    assert.equal(speech[0].plan.cards[0].entityId, 49);
    const raw = JSON.stringify(data);
    assert.equal(raw.includes(secret), false);
    assert.equal(raw.includes('普通消息'), false);
    assert.equal(raw.includes('未完成'), false);
    assert.equal(raw.includes('盾挡反伤'), false);
    const file = readFileSync(join(dir, 'hearthstone-learning', 'learning.json'), 'utf8');
    assert.equal(file.includes(secret), false);
    assert.equal(file.includes('投身战争 满 9 费砸出去'), false, '播报原文不落盘，仅哈希');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('稳定局键：起手 5 张（含捕获）与无起手捕获/重启回放得到同一 gameId 并去重', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-id-'));
  try {
    const insertAt = REPLAY_LINES.findIndex((l) => l.includes('TAG_CHANGE Entity=对手甲#1111 tag=CURRENT_PLAYER value=1')) + 1;
    const mull = [
      ...Array.from({ length: 5 }, (_, i) => [
        `D 15:19:00.100000${i} GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=${201 + i} CardID=CS2_182`,
        `D 15:19:00.100000${i} GameState.DebugPrintPower() -     tag=CARDTYPE value=MINION`,
        `D 15:19:00.100000${i} GameState.DebugPrintPower() -     tag=COST value=2`,
        `D 15:19:00.100000${i} GameState.DebugPrintPower() -     tag=ZONE value=HAND`,
        `D 15:19:00.100000${i} GameState.DebugPrintPower() -     tag=CONTROLLER value=2`,
      ]).flat(),
      "D 15:19:00.9000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=MULLIGAN_STATE value=INPUT",
    ];
    const prefix = [...REPLAY_LINES.slice(0, insertAt), ...mull];
    const rest = ["D 15:19:01.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=MULLIGAN_STATE value=DONE", ...REPLAY_LINES.slice(insertAt)];
    const variant = [...prefix, ...rest];
    const { world: w1 } = makeWorld(dir);
    attachHost(w1, []);
    w1.onLines(prefix, false);
    await w1.chain;
    w1.onLines(rest, false);
    await w1.chain;
    assert.equal(w1.learning.status().totalFacts, 1);
    const fact1 = w1.learning.snapshotData().facts[0];
    assert.equal(fact1.opening?.cards.length, 5, '实时捕获到 5 张非硬币起手');

    // 重启回放：整批喂不带起手捕获的同局日志（起手捕获为空/无）→ gameId 必须与实时一致并去重
    const { world: w2 } = makeWorld(dir);
    attachHost(w2, []);
    w2.onLines(REPLAY_LINES, false);
    await w2.chain;
    assert.equal(w2.learning.status().totalFacts, 1, '同局重启回放必须去重，不因起手捕获不同而累加');
    const fact2 = w2.learning.snapshotData().facts[0];
    assert.equal(fact2.gameId, fact1.gameId);
    assert.equal(w2.parser.mulliganFacts(), null, '无起手窗口回放不伪造起手捕获');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('竞技场卡组指纹隔离：竞技场只跟 arenaDeck，无则 unknown，绝不拿导入构造码覆盖', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-arena-'));
  try {
    const { world } = makeWorld(dir);
    world.myDecks = { activeId: 'd1', decks: [{ id: 'd1', code: 'IMPORTED_CONSTRUCTED_CODE', name: '测试', heroClass: '战士', deck: {}, savedAt: '' }] };
    world.arenaDeck = ['CS2_029', 'CS2_024', 'CS2_023'];
    const arenaSnap = { meta: { gameType: 'GT_ARENA', formatType: '' }, me: { heroClass: '法师' }, opponent: { heroClass: '战士' } };
    const arenaScope = world.learningScope(arenaSnap);
    assert.equal(arenaScope.deckFingerprint, shortHash('CS2_029,CS2_024,CS2_023', 16));
    assert.notEqual(arenaScope.deckFingerprint, shortHash('IMPORTED_CONSTRUCTED_CODE', 16));
    world.arenaDeck = [];
    assert.equal(world.learningScope(arenaSnap).deckFingerprint, 'unknown', '竞技场无 arenaDeck 时 unknown，不用导入码');
    const rankedSnap = { meta: { gameType: 'GT_RANKED', formatType: 'FT_STANDARD' }, me: { heroClass: '法师' }, opponent: { heroClass: '战士' } };
    assert.equal(world.learningScope(rankedSnap).deckFingerprint, shortHash('IMPORTED_CONSTRUCTED_CODE', 16));
    const unknownSnap = { meta: { gameType: 'UNKNOWN', formatType: '' }, me: { heroClass: '法师' }, opponent: { heroClass: '战士' } };
    assert.equal(world.learningScope(unknownSnap).deckFingerprint, 'unknown');
    // 同一用户不同座位同桶（profileKey 用稳定本地用户键，不含 local:1/2）
    assert.equal(arenaScope.profileKey, 'local-user');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('未知结局不参与学习；断线/重连粘性污染后即使结束恢复也不计样本（同批/分批）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-unknown-'));
  try {
    const { world } = makeWorld(dir);
    attachHost(world, []);
    const noResult = REPLAY_LINES.filter((l) => !l.includes('tag=PLAYSTATE'));
    world.onLines(noResult, false);
    await world.chain;
    const data = world.learning.snapshotData();
    assert.equal(data.facts.length, 1);
    assert.equal(data.facts[0].eligible, false);
    assert.equal(data.facts[0].excludedReason, 'unknown_result');
    assert.equal(data.results[0].result, 'unknown');
    assert.equal(world.learning.status().eligibleGames, 0, '未知结局不计学习样本');
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 重连锚点（进程内重连 / 同批出现 router 恢复事件）：即使本批结束 context 已 FULL/NONE 也不得计学习
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-reconnect-'));
  try {
    const { world, nowRef } = makeWorld(dir2);
    attachHost(world, []);
    // 先正常进入一局中段；中间分批出现重连恢复状态，随后恢复 FULL/NONE 再结算（分批/同批粘性都要保持污染）
    const cut1 = REPLAY_LINES.findIndex((l) => l.includes('TAG_CHANGE Entity=GameEntity tag=TURN value=14'));
    const cut2 = REPLAY_LINES.findIndex((l) => l.includes('TAG_CHANGE Entity=GameEntity tag=TURN value=17'));
    world.onLines(REPLAY_LINES.slice(0, cut1), false);
    await world.chain;
    world.router.context.recovery.syncStatus = 'RECOVERED_PARTIAL';
    world.router.context.recovery.recoveryReason = 'IN_PROCESS_RECONNECT';
    world.onLines(REPLAY_LINES.slice(cut1, cut2), false);
    await world.chain;
    // 即使结束时 context 已恢复 FULL/NONE，本局仍保持不可学（粘性）
    world.router.context.recovery.syncStatus = 'FULL';
    world.router.context.recovery.recoveryReason = 'NONE';
    world.onLines(REPLAY_LINES.slice(cut2), false);
    await world.chain;
    const data = world.learning.snapshotData();
    const last = data.facts[data.facts.length - 1];
    assert.ok(last, '应留下可核事实');
    assert.equal(last.eligible, false, '重连/中途恢复后的局不得计学习样本');
    assert.match(last.excludedReason ?? '', /recovery|reconnect|partial|mid_game|unknown/, '标明不可用原因');
    assert.equal(world.learning.status().eligibleGames, 0);
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('清空二次确认：首次 confirm=true 只待确认、30 秒内第二次才清空、超时失效；局中清空重启不回填', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-confirm-'));
  try {
    const { world, nowRef } = makeWorld(dir);
    attachHost(world, []);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const learnTool = world.tools().find((t) => t.name === 'hearthstone_learning');
    // 首次 inspect confirm=true 不得直接清空
    const first = (await learnTool.handler({ action: 'clear', confirm: true }, { log: console })).text;
    assert.match(first, /二次确认/);
    assert.equal(world.learning.status().totalFacts, 1, '首次 confirm=true 不得绕过二次确认');
    // 超时失效（30s 窗口）：超时后再次 confirm=true 仅重新待确认
    nowRef.t += 31_000;
    const expired = (await learnTool.handler({ action: 'clear', confirm: true }, { log: console })).text;
    assert.match(expired, /二次确认/);
    assert.equal(world.learning.status().totalFacts, 1, '超时后需重新两次确认');
    // 30 秒内第二次才清空
    const second = (await learnTool.handler({ action: 'clear', confirm: true }, { log: console })).text;
    assert.match(second, /已清空/);
    assert.equal(world.learning.status().totalFacts, 0);

    // 面板首击同样只待确认，第二次才清空（独立目录新实例）
    const dirPanel = mkdtempSync(join(tmpdir(), 'hs-learn-confirm-panel-'));
    try {
      const { world: wp } = makeWorld(dirPanel);
      attachHost(wp, []);
      wp.onLines(REPLAY_LINES, false);
      await wp.chain;
      const p1 = await wp.panelInvoke('main', 'learningClear', [true]);
      assert.equal(p1.ok, false);
      assert.equal(p1.needConfirm, true);
      assert.equal(wp.learning.status().totalFacts, 1, '面板首击 confirm 不得直接清空');
      const p2 = await wp.panelInvoke('main', 'learningClear', [true]);
      assert.equal(p2.ok, true);
      assert.equal(wp.learning.status().totalFacts, 0);
    } finally { rmSync(dirPanel, { recursive: true, force: true }); }
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 局中清空后重启：当前进行中局 id 必须写入持久清空屏障，重放结束后不复活；新开局仍可学
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-midclear-'));
  try {
    const { world: w1 } = makeWorld(dir2);
    attachHost(w1, []);
    const cut = REPLAY_LINES.findIndex((l) => l.includes('TAG_CHANGE Entity=GameEntity tag=TURN value=17'));
    w1.onLines(REPLAY_LINES.slice(0, cut), false);
    await w1.chain;
    assert.equal(w1.parser.inGame, true);
    const activeId = w1.currentLearningGameId();
    assert.ok(activeId);
    const learnTool = w1.tools().find((t) => t.name === 'hearthstone_learning');
    await learnTool.handler({ action: 'clear', confirm: true }, { log: console });
    const second = (await learnTool.handler({ action: 'clear', confirm: true }, { log: console })).text;
    assert.match(second, /已清空/);
    assert.ok(w1.learning.snapshotData().clearedIds.includes(activeId), '局中清空把当前局 id 写入清空屏障');

    // 重启后重放完整同一局：不得复活任何事实/建议
    const { world: w2 } = makeWorld(dir2);
    attachHost(w2, []);
    w2.onLines(REPLAY_LINES, false);
    await w2.chain;
    const d2 = w2.learning.snapshotData();
    assert.equal(d2.facts.length, 0, '局中清空后重启回放同一局不得复活');
    assert.equal(d2.suggestions.length, 0);
    assert.equal(w2.learning.status().totalFacts, 0);

    // 清空后的新开局（不同 CREATE_GAME 时间戳）仍可学习
    const shifted = REPLAY_LINES.map((l) => {
      const m = /^([A-Z]) (\d{2}):(\d{2}):(\d{2}(?:\.\d+)?) (.*)$/.exec(l);
      if (!m) return l;
      const hh = (Number(m[2]) + 1) % 24;
      return `${m[1]} ${String(hh).padStart(2, '0')}:${m[3]}:${m[4]} ${m[5]}`;
    });
    w2.onLines(shifted, false);
    await w2.chain;
    assert.equal(w2.learning.status().totalFacts, 1, '清空后新开局仍可学');
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('暂停：不采集不引用不写学习快照；工具/面板不展示旧统计；恢复只学新局、局中暂停恢复仍跳过', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-pause-'));
  try {
    const { world, cfg, nowRef } = makeWorld(dir);
    attachHost(world, []);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const file = join(dir, 'hearthstone-learning', 'learning.json');
    const beforeBytes = readFileSync(file, 'utf8');
    const gameId1 = world.learning.snapshotData().facts[0].gameId;

    cfg.learningEnabled = false;
    // 工具/面板/复盘都不展示旧统计或旧复盘
    const learnTool = world.tools().find((t) => t.name === 'hearthstone_learning');
    const status = (await learnTool.handler({}, { log: console })).text;
    assert.match(status, /已暂停/);
    assert.equal(status.includes(gameId1), false, '暂停状态不读取/展示旧对局列表');
    assert.equal(status.includes('达标偏好'), false);
    assert.match((await learnTool.handler({ action: 'evidence' }, { log: console })).text, /已暂停/);
    assert.match((await learnTool.handler({ action: 'review' }, { log: console })).text, /已暂停/);
    const panel = await world.panelInvoke('main', 'status', []);
    assert.equal(panel.status.learning.enabled, false);
    assert.equal(panel.status.learning.eligibleGames, 0);
    assert.equal(panel.status.learning.preferenceCount, 0);
    assert.equal(panel.status.learning.strategyCount, 0);
    assert.equal(panel.advice === null || !panel.advice.text.includes('学习依据'), true);
    const lastGame = (await world.tools().find((t) => t.name === 'hearthstone_last_game').handler({}, { log: console })).text;
    assert.equal(lastGame.includes('复盘对照'), false, '暂停不读旧学习复盘');
    assert.equal(world.learningAdviceContext(world.lastSnapshot), undefined);

    const shiftHour = (lines) => lines.map((l) => {
      const m = /^([A-Z]) (\d{2}):(\d{2}):(\d{2}(?:\.\d+)?) (.*)$/.exec(l);
      if (!m) return l;
      const hh = (Number(m[2]) + 1) % 24;
      return `${m[1]} ${String(hh).padStart(2, '0')}:${m[3]}:${m[4]} ${m[5]}`;
    });
    // 暂停期间完成一局：不写任何学习快照、文件字节不变
    nowRef.t += 3_600_000;
    world.onLines(shiftHour(REPLAY_LINES), false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 1, '暂停期间不采集新局');
    assert.equal(readFileSync(file, 'utf8'), beforeBytes, '暂停期间学习文件字节不变');

    // 恢复后只学新开局
    cfg.learningEnabled = true;
    const g3 = shiftHour(shiftHour(REPLAY_LINES));
    world.onLines(g3, false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 2, '恢复后只学恢复后的新局');

    // 局中暂停→恢复→结束：整局仍不得补记
    cfg.learningEnabled = true;
    const g4 = shiftHour(shiftHour(shiftHour(REPLAY_LINES)));
    const cut = g4.findIndex((l) => l.includes('tag=TURN value=17'));
    world.onLines(g4.slice(0, cut), false);
    await world.chain;
    await world.panelInvoke('main', 'learning', [false]);
    assert.equal(cfg.learningEnabled, false);
    await world.panelInvoke('main', 'learning', [true]);
    assert.equal(cfg.learningEnabled, true);
    world.onLines(g4.slice(cut), false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 2, '暂停中的局恢复后不得补记');
    const ids = world.learning.snapshotData().facts.map((f) => f.gameId);
    assert.equal(ids.length, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('完整建议工具与简报一致：空画像不变；相反偏好调整候选/首选；资源 commit/hold 顺序；斩杀生存优先', () => {
  const emptyCtx = buildLearningAdviceContext(emptyLearningData(), SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  const fullBase = advise(SNAP_TRADE);
  const fullEmpty = advise(SNAP_TRADE, { learning: emptyCtx });
  assert.deepEqual(fullEmpty.candidates, fullBase.candidates);
  assert.equal(renderAdvice(fullEmpty, SNAP_TRADE), renderAdvice(fullBase, SNAP_TRADE));
  assert.equal(fullEmpty.learningLead, undefined);

  // 4/5 先打脸偏好：完整工具候选首选打脸，renderAdvice 把偏好方案前置，简报同步
  const faceData = dataWith(SNAP_TRADE, 'face', 5);
  faceData.facts[4] = { ...faceData.facts[4], actions: [{ ...faceData.facts[4].actions[0], targetKind: 'minion', targetEntityId: 2 }] };
  const ctxFace = buildLearningAdviceContext(faceData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  const briefFace = briefAdvice(SNAP_TRADE, { learning: ctxFace });
  const fullFace = advise(SNAP_TRADE, { learning: ctxFace });
  assert.match(briefFace.text, /直接打脸/);
  assert.match(fullFace.candidates[0], /按你的习惯.*直接打脸/);
  assert.ok(fullFace.learningLead && /直接打脸/.test(fullFace.learningLead));
  assert.ok((fullFace.learningNotes ?? []).length <= 2);
  const renderedFace = renderAdvice(fullFace, SNAP_TRADE);
  assert.match(renderedFace, /【按你的习惯优先】/);
  assert.ok(renderedFace.indexOf('直接打脸') < renderedFace.indexOf('有利交换'), '偏好打脸方案必须排在交换候选前');
  assert.equal(fullFace.candidates[0].startsWith('先换'), false);
  assert.equal((fullFace.learningNotes ?? []).length, 0, '偏好句已进入 lead，notes 不再重复');
  assert.equal((renderedFace.match(/你近 5 局类似局面/g) ?? []).length, 1, '同一偏好证据句子只出现一次');

  // 4/5 先解场偏好：完整工具首选先换
  const clearData = dataWith(SNAP_TRADE, 'clear', 5);
  clearData.facts[4] = { ...clearData.facts[4], actions: [{ ...clearData.facts[4].actions[0], targetKind: 'hero' }] };
  const ctxClear = buildLearningAdviceContext(clearData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  const briefClear = briefAdvice(SNAP_TRADE, { learning: ctxClear });
  const fullClear = advise(SNAP_TRADE, { learning: ctxClear });
  assert.match(briefClear.text, /先换/);
  assert.match(fullClear.candidates[0], /按你的习惯.*先换/);
  assert.match(renderAdvice(fullClear, SNAP_TRADE), /【按你的习惯优先】[\s\S]*先换/);

  // 资源偏好：commit 候选顺序把寒冰箭前置、hold 把冰风雪人前置，不把非资源叫资源
  const commitData = dataWithResource(SNAP_RESOURCE, 'commit');
  commitData.facts[4] = { ...commitData.facts[4], actions: [{ ...commitData.facts[4].actions[0], kind: 'attack', cardId: 'X9', cardName: '我方兵', entityId: 9 }] };
  const ctxCommit = buildLearningAdviceContext(commitData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  const fullCommit = advise(SNAP_RESOURCE, { learning: ctxCommit });
  const commitList = fullCommit.candidates.find((c) => c.startsWith('打得出的牌')) ?? '';
  assert.ok(commitList.indexOf('寒冰箭') < commitList.indexOf('冰风雪人'), 'commit 候选列表资源牌前置');
  assert.match(fullCommit.learningLead ?? '', /交出资源牌「寒冰箭」/);
  assert.doesNotMatch(fullCommit.learningLead ?? '', /冰风雪人/);

  const holdData = dataWithResource(SNAP_RESOURCE, 'hold');
  holdData.facts[4] = { ...holdData.facts[4], actions: [{ ...holdData.facts[4].actions[0], kind: 'play', cardId: 'CS2_024', cardName: '寒冰箭', entityId: 2, source: 'player_hand' }] };
  const ctxHold = buildLearningAdviceContext(holdData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  const fullHold = advise(SNAP_RESOURCE, { learning: ctxHold });
  const holdList = fullHold.candidates.find((c) => c.startsWith('打得出的牌') || c.startsWith('打得出的牌 ')) ?? '';
  assert.ok(holdList.includes('冰风雪人'), 'hold 且有非资源可打时仍列非资源');
  assert.equal(holdList.includes('寒冰箭'), false, 'hold 且非资源可打时不再把资源牌列进可出推荐');
  assert.match(fullHold.learningLead ?? '', /保留资源牌「寒冰箭」/);

  // 斩杀优先：偏好不覆盖斩杀
  const lethalFace = dataWith(SNAP_LETHAL, 'face', 5);
  lethalFace.facts[4] = { ...lethalFace.facts[4], actions: [{ ...lethalFace.facts[4].actions[0], targetKind: 'minion', targetEntityId: 2 }] };
  const ctxLethal = buildLearningAdviceContext(lethalFace, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_LETHAL));
  const fullLethal = advise(SNAP_LETHAL, { learning: ctxLethal });
  assert.match(fullLethal.candidates[0], /^可以斩杀/);
  assert.equal(fullLethal.learningLead, undefined);
  assert.ok((fullLethal.learningNotes ?? []).some((n) => /偏好不覆盖斩杀/.test(n)));
  assert.match(briefAdvice(SNAP_LETHAL, { learning: ctxLethal }).text, /^能斩杀:/);

  // 生存危险优先：偏好不覆盖危险处理
  const dangerFace = dataWith(SNAP_DANGER, 'face', 5);
  const ctxDanger = buildLearningAdviceContext(dangerFace, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_DANGER));
  const fullDanger = advise(SNAP_DANGER, { learning: ctxDanger });
  assert.match(fullDanger.candidates[0], /^危险:/);
  assert.equal(fullDanger.learningLead, undefined);
  assert.ok((fullDanger.learningNotes ?? []).some((n) => /偏好不覆盖生存/.test(n)));
  assert.match(briefAdvice(SNAP_DANGER, { learning: ctxDanger }).text, /^危险:/);
});

test('advise 证据去重与上限：lead 已含偏好/策略则 notes 过滤，render 同一句只出现一次且合计 ≤2；额外证据只补 1 条', () => {
  // 10 局全先解场：偏好 + 策略都进 lead，notes 为空，合计 2 条短证据且各出现一次
  const data = dataWith(SNAP_TRADE, 'clear', 10, ['won', 'won', 'won', 'won', 'won', 'won', 'lost', 'lost', 'tied', 'unknown']);
  const ctx = buildLearningAdviceContext(data, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  assert.equal(ctx.notes.length, 2);
  const full = advise(SNAP_TRADE, { learning: ctx });
  assert.ok(full.learningLead && full.learningLead.includes('你近 10 局') && full.learningLead.includes('先解场路线'));
  assert.equal((full.learningNotes ?? []).length, 0);
  const rendered = renderAdvice(full, SNAP_TRADE);
  assert.equal((rendered.match(/你近 10 局类似局面/g) ?? []).length, 1);
  assert.equal((rendered.match(/先解场路线/g) ?? []).length, 1);
  const evidenceLines = `${full.learningLead ?? ''}\n${(full.learningNotes ?? []).join('\n')}`
    .split(/\n|；/).filter((s) => /你近 \d+ 局类似局面|路线 \d+ 局/.test(s));
  assert.ok(evidenceLines.length <= 2, 'learningLead + learningNotes 合计短证据不超过 2 条');

  // 偏好 5 局（无策略）只占 1 条预算：ctx 如果多带 1 条证据，notes 最多再补 1 条，且偏好句不重复
  const faceData = dataWith(SNAP_TRADE, 'face', 5);
  faceData.facts[4] = { ...faceData.facts[4], actions: [{ ...faceData.facts[4].actions[0], targetKind: 'minion', targetEntityId: 2 }] };
  const ctxFace = buildLearningAdviceContext(faceData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  const ctxExtra = { ...ctxFace, notes: [...ctxFace.notes, '额外观察证据：仅观察、非因果、样本量 10'] };
  const fullExtra = advise(SNAP_TRADE, { learning: ctxExtra });
  assert.ok(fullExtra.learningLead?.includes('先打脸'));
  assert.equal((fullExtra.learningNotes ?? []).length, 1, 'lead 用 1 条，notes 最多补 1 条（合计 ≤2）');
  assert.equal(fullExtra.learningNotes[0], '额外观察证据：仅观察、非因果、样本量 10');
  const renderExtra = renderAdvice(fullExtra, SNAP_TRADE);
  assert.equal((renderExtra.match(/你近 5 局类似局面/g) ?? []).length, 1);
  assert.equal(renderExtra.includes('额外观察证据'), true);
  assert.equal(renderExtra.includes('【学习依据】'), true);

  // 资源 10 局 commit：偏好与策略标签严格对齐，策略句也只在 lead 出现一次
  const resData = dataWithResource(SNAP_RESOURCE, 'commit', 10);
  const ctxRes = buildLearningAdviceContext(resData, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_RESOURCE));
  const fullRes = advise(SNAP_RESOURCE, { learning: ctxRes });
  assert.ok(fullRes.learningLead?.includes('你近 10 局') && fullRes.learningLead?.includes('交出资源牌路线 10 局'));
  assert.equal((fullRes.learningNotes ?? []).length, 0);
  const renderRes = renderAdvice(fullRes, SNAP_RESOURCE);
  assert.equal((renderRes.match(/你近 10 局类似局面/g) ?? []).length, 1);
  assert.equal((renderRes.match(/交出资源牌路线 10 局/g) ?? []).length, 1);

  // 暂停：即使带着达标上下文，完整工具输出也与无学习旧版逐字一致
  const pausedCtx = { ...ctx, enabled: false };
  const fullPaused = advise(SNAP_TRADE, { learning: pausedCtx });
  assert.deepEqual(fullPaused, advise(SNAP_TRADE));
  assert.equal(renderAdvice(fullPaused, SNAP_TRADE), renderAdvice(advise(SNAP_TRADE), SNAP_TRADE));
  assert.equal(fullPaused.learningLead, undefined);
  assert.equal(fullPaused.learningNotes, undefined);
});

const SNAP_MULTI_TRADE = snap(
  side({
    health: 25, mana: 4, manaMax: 4,
    minions: [
      minion({ id: 1, name: '甲兵', cardId: 'M1', atk: 2, health: 2 }),
      minion({ id: 2, name: '乙兵', cardId: 'M2', atk: 5, health: 5 }),
    ],
  }),
  side({
    isLocal: false, heroClass: '战士', health: 20,
    minions: [
      minion({ id: 2, name: '小卒', cardId: 'E1', atk: 1, health: 1 }),
      minion({ id: 3, name: '大怪', cardId: 'E2', atk: 4, health: 4 }),
    ],
  }),
);

test('交易偏好 clear 选牌一致：多笔可行交换时 brief 与 advise.learningLead 指向同一笔（同一 helper 门槛与排序）', () => {
  const trades = tradeOptions(SNAP_MULTI_TRADE);
  const passing = trades.filter((t) => t.kills && t.score >= 8 && t.score > 0);
  assert.ok(passing.length >= 2, '场景应有多笔达分交换');
  const expected = [...passing].sort((a, b) => b.score - a.score)[0];
  assert.ok(expected?.text);
  const data = dataWith(SNAP_MULTI_TRADE, 'clear', 5);
  data.facts[4] = { ...data.facts[4], actions: [{ ...data.facts[4].actions[0], targetKind: 'hero', targetEntityId: 99 }] };
  const ctx = buildLearningAdviceContext(data, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_MULTI_TRADE));
  const brief = briefAdvice(SNAP_MULTI_TRADE, { learning: ctx });
  const full = advise(SNAP_MULTI_TRADE, { learning: ctx });
  assert.equal(brief.kind === 'trade' || brief.text.includes('先换'), true);
  assert.equal(brief.text.includes(expected.text), true, 'brief clear 偏好应指向统一 helper 选出的最高分交换');
  assert.equal((full.learningLead ?? '').includes(expected.text), true, 'advise.learningLead 应指向同一笔交换');
  assert.match(brief.text, /按你的习惯/);
  assert.match(full.learningLead ?? '', /按你的习惯/);
});

test('三轮隐私：Power.log 原始实体名/玩家昵称里的标记不进入学习事实/建议/落盘，store turn 需本实例且不授权旧 run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-priv3-'));
  try {
    const { world } = makeWorld(dir);
    const marker = 'RAW_SECRET_NAME_3f9c';
    const lines = REPLAY_LINES.map((l) => l
      .replaceAll('对手甲#1111', `${marker}#1111`)
      .replaceAll('对手甲', marker)
      .replaceAll('entityName=钢铁魔像', `entityName=${marker}`)
      .replaceAll('entityName=坚韧的托雷斯', `entityName=${marker}`));
    attachHost(world, []);
    world.onLines(lines, false);
    await world.chain;
    const data = world.learning.snapshotData();
    assert.equal(data.facts.length, 1);
    assert.equal(JSON.stringify(data).includes(marker), false, '学习数据不得出现任何 raw 实体名/玩家标记');
    const file = readFileSync(join(dir, 'hearthstone-learning', 'learning.json'), 'utf8');
    assert.equal(file.includes(marker), false, '落盘 learning.json 不得出现合成标记');
    assert.equal(existsSync(join(dir, 'hearthstone-learning', 'barrier.json')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // store turn 缺少/错误 hearthstoneTurnInstance 直接跳过，且不能授权同 run 的旧播报
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-instance-'));
  try {
    const { world } = makeWorld(dir2);
    const turnText = STORE_EVENTS[0].text;
    const sayFull = sayTextWithFull('投身战争 满 9 费砸出去');
    const events = [
      { type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 7001, run: 'runOld', ts: '2026-12-19T15:33:49.114+08:00', contextDelivery: 'deliver', meta: { hearthstoneTurnInstance: 'stale-instance' }, text: turnText },
      { ...sayFull, cursor: 7002, run: 'runOld', ts: '2026-12-19T15:33:54.824+08:00' },
    ];
    attachHost(world, events);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const data = world.learning.snapshotData();
    assert.equal(data.suggestions.filter((s) => s.source === 'extension').length, 0, '错 instance 的 turn 不得记扩展建议');
    assert.equal(data.suggestions.filter((s) => s.source === 'speech').length, 0, '错 instance turn 不得授权其 run 的播报');
  } finally { rmSync(dir2, { recursive: true, force: true }); }

  // turn 属于本实例但带一个本实例 live 未确认的 run：turn 可记，但该 run 的 say 不得被它授权
  const dir3 = mkdtempSync(join(tmpdir(), 'hs-learn-instance2-'));
  try {
    const { world } = makeWorld(dir3);
    const events = [
      { type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 7101, run: 'runArchive', ts: '2026-12-19T15:33:49.114+08:00', contextDelivery: 'deliver', meta: { hearthstoneTurnInstance: world.turnInstanceId }, text: STORE_EVENTS[0].text },
      { ...sayTextWithFull('投身战争 满 9 费砸出去'), cursor: 7102, run: 'runArchive', ts: '2026-12-19T15:33:54.824+08:00' },
    ];
    attachHost(world, events);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const data = world.learning.snapshotData();
    assert.equal(data.suggestions.filter((s) => s.source === 'extension').length, 1, '本实例 turn 正常记扩展建议');
    assert.equal(data.suggestions.filter((s) => s.source === 'speech').length, 0, '归档/存储 turn 的 run 不得授权桌面播报');
  } finally { rmSync(dir3, { recursive: true, force: true }); }
});

function sayTextWithFull(text) {
  return {
    type: 'desktop-pet.self', source: 'desktop-pet', senderKey: 'desktop-pet.self', origin: 'external', contextDelivery: 'archive-only',
    meta: { kind: 'say', beats: [{ text }] }, text,
  };
}

test('三轮暂停跳过屏障：暂停局结束→恢复/重启 initial 与非 initial 均 0 事实；新开局可学；局中暂停恢复同样零事实', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-skip-'));
  try {
    const { world: w1, cfg } = makeWorld(dir);
    attachHost(w1, []);
    cfg.learningEnabled = false;
    w1.onLines(REPLAY_LINES, false);
    await w1.chain;
    assert.equal(w1.learning.status().totalFacts, 0);
    assert.equal(existsSync(join(dir, 'hearthstone-learning', 'learning.json')), false, '暂停期间不写 learning.json');
    assert.equal(existsSync(join(dir, 'hearthstone-learning', 'barrier.json')), true, '暂停局写入仅哈希的跳过屏障');
    assert.equal(readFileSync(join(dir, 'hearthstone-learning', 'barrier.json'), 'utf8').includes('对手甲'), false);

    // 恢复后重启：initial 与非 initial 回放同一暂停局都必须是 0 事实
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dir);
      attachHost(w2, []);
      w2.onLines(REPLAY_LINES, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0, `暂停局重启 initial=${initial} 不得复活/写不可学事实`);
      assert.equal(w2.learning.snapshotData().facts.length, 0);
    }

    // 恢复后新开局（不同 CREATE_GAME 时间戳）正常学习
    const { world: w3 } = makeWorld(dir);
    attachHost(w3, []);
    const shifted = shiftHour(REPLAY_LINES);
    w3.onLines(shifted, false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 1);
    assert.equal(w3.learning.status().eligibleGames, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 局中暂停→恢复→结束→重启：整局仍零事实
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-skip-mid-'));
  try {
    const { world: w1, cfg } = makeWorld(dir2);
    attachHost(w1, []);
    const cut = REPLAY_LINES.findIndex((l) => l.includes('tag=TURN value=17'));
    w1.onLines(REPLAY_LINES.slice(0, cut), false);
    await w1.chain;
    await w1.panelInvoke('main', 'learning', [false]);
    await w1.panelInvoke('main', 'learning', [true]);
    w1.onLines(REPLAY_LINES.slice(cut), false);
    await w1.chain;
    assert.equal(w1.learning.status().totalFacts, 0);
    const { world: w2 } = makeWorld(dir2);
    attachHost(w2, []);
    for (const initial of [false, true]) {
      w2.onLines(REPLAY_LINES, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0, `局中暂停局 initial=${initial} 重启仍应零事实`);
    }
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

function shiftHour(lines) {
  return lines.map((l) => {
    const m = /^([A-Z]) (\d{2}):(\d{2}):(\d{2}(?:\.\d+)?) (.*)$/.exec(l);
    if (!m) return l;
    const hh = (Number(m[2]) + 1) % 24;
    return `${m[1]} ${String(hh).padStart(2, '0')}:${m[3]}:${m[4]} ${m[5]}`;
  });
}

test('三轮局键：仅 CREATE_GAME 就清空当前局，后续完整局（含重启补报）零事实；新开局可学', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-early-clear-'));
  try {
    const { world } = makeWorld(dir);
    attachHost(world, []);
    const gameTypeIdx = REPLAY_LINES.findIndex((l) => l.includes('GameType=GT_RANKED'));
    const early = REPLAY_LINES.slice(0, gameTypeIdx + 1);
    world.onLines(early, false);
    await world.chain;
    assert.equal(world.parser.inGame, true);
    const earlyId = world.currentLearningGameId();
    assert.ok(earlyId);
    const tool = world.tools().find((t) => t.name === 'hearthstone_learning');
    await tool.handler({ action: 'clear', confirm: true }, { log: console });
    const done = (await tool.handler({ action: 'clear', confirm: true }, { log: console })).text;
    assert.match(done, /已清空/);
    assert.ok(world.learning.snapshotData().clearedIds.includes(earlyId));
    // 继续同一局到结束（英雄/先手/起手之后才到）→ 屏障必须命中同一 gameId
    world.onLines(REPLAY_LINES.slice(gameTypeIdx + 1), false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 0, 'CREATE_GAME 即清空，完整局不得写入');
    // 重启非 initial / initial 回放同一局也零事实
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dir);
      attachHost(w2, []);
      w2.onLines(REPLAY_LINES, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0, `重启 initial=${initial} 同一局不得复活`);
    }
    // 同日志后续新开局（不同 CREATE_GAME 时间戳）正常可学
    const { world: w3 } = makeWorld(dir);
    attachHost(w3, []);
    w3.onLines(shiftHour(REPLAY_LINES), false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 1);
    assert.equal(w3.learning.status().eligibleGames, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('三轮路由：真实事件流 T6→CREATE_GAME 到 T14 同英雄判 RECOVERED_PARTIAL；换英雄同 T1 新局判 FULL', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-router-'));
  try {
    const t14 = REPLAY_LINES.findIndex((l) => l.includes('tag=TURN value=14'));
    const first6 = REPLAY_LINES.slice(0, t14);
    const reconnectBatch = REPLAY_LINES.slice(0, t14 + 1);
    const { world } = makeWorld(dir);
    attachHost(world, []);
    world.onLines(first6, false);
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
    world.onLines(reconnectBatch, false);
    assert.equal(world.router.context.recovery.syncStatus, 'RECOVERED_PARTIAL');
    assert.equal(world.router.context.recovery.recoveryReason, 'IN_PROCESS_RECONNECT');
    assert.ok(world.router.context.recovery.historyGaps.some((g) => /第 6 回合|断线/.test(g)));
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-router-new-'));
  try {
    const t14 = REPLAY_LINES.findIndex((l) => l.includes('tag=TURN value=14'));
    const first6 = REPLAY_LINES.slice(0, t14);
    const newGameLines = REPLAY_LINES.slice(0, t14 + 1).map((l) => l.replaceAll('HERO_04', 'HERO_02'));
    const { world } = makeWorld(dir2);
    attachHost(world, []);
    world.onLines(first6, false);
    world.onLines(newGameLines, false);
    assert.equal(world.router.context.recovery.syncStatus, 'FULL');
    assert.equal(world.router.context.recovery.recoveryReason, 'NONE');
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('三轮自动身份 default 不可学；显式 localPlayerId 或按手牌检测可正常学', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-auto-'));
  try {
    const { world, cfg } = makeWorld(dir);
    cfg.localPlayerId = 'auto';
    attachHost(world, []);
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    // fixture 有可见手牌会按手牌识别为 hand；构造成无本地手牌的日志验证 default
    const p = new PowerLogParser(() => '2026-12-19T21:00:10+08:00');
    p.setLocalPlayerId(null);
    const mini = [
      'D 21:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 21:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
      'D 21:00:00.0000000 GameState.DebugPrintGame() - FormatType=FT_STANDARD',
      'D 21:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=2 PlayerID=1',
      'D 21:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=3 PlayerID=2',
      'D 21:00:00.0000000 GameState.DebugPrintPower() - GameEntity EntityID=1',
      'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=STATE value=RUNNING',
      'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=1',
      'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=CURRENT_PLAYER value=1',
      'D 21:00:00.1000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=68 CardID=HERO_01w',
      'D 21:00:00.1000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
      'D 21:00:00.1000000 GameState.DebugPrintPower() -     tag=CLASS value=WARRIOR',
      'D 21:00:00.1000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
      'D 21:00:00.1000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=70 CardID=HERO_04',
      'D 21:00:00.1000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
      'D 21:00:00.1000000 GameState.DebugPrintPower() -     tag=CLASS value=PALADIN',
      'D 21:00:00.1000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
      'D 21:00:00.2000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=2 tag=PLAYSTATE value=LOST',
      'D 21:00:00.2000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=PLAYSTATE value=WON',
      'D 21:00:00.3000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=FINAL_GAMEOVER',
      'D 21:00:00.3000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE',
    ];
    // 用无手牌的日志验证：自动身份仍 default → identity_unresolved
    const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-auto2-'));
    try {
      const { world: w2, cfg: cfg2 } = makeWorld(dir2);
      cfg2.localPlayerId = 'auto';
      attachHost(w2, []);
      w2.onLines(mini, false);
      await w2.chain;
      const d = w2.learning.snapshotData();
      assert.equal(d.facts.length, 1);
      assert.equal(d.facts[0].eligible, false);
      assert.equal(d.facts[0].excludedReason, 'identity_unresolved');
      assert.equal(w2.learning.status().eligibleGames, 0);
      // 显式 localPlayerId 1 后同样日志可学
      const dir3 = mkdtempSync(join(tmpdir(), 'hs-learn-auto3-'));
      try {
        const { world: w3, cfg: cfg3 } = makeWorld(dir3);
        cfg3.localPlayerId = '1';
        attachHost(w3, []);
        w3.onLines(mini, false);
        await w3.chain;
        const d3 = w3.learning.snapshotData();
        assert.equal(d3.facts.length, 1);
        assert.equal(d3.facts[0].eligible, true);
        assert.equal(w3.learning.status().eligibleGames, 1);
      } finally { rmSync(dir3, { recursive: true, force: true }); }
    } finally { rmSync(dir2, { recursive: true, force: true }); }
    assert.equal(world.learning.status().totalFacts, 1, '按可见手牌识别为 hand 时正常学习');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('三轮全耗尽无墙不称嘲讽：visible state 保留 canAttack:false；face 偏好文本区分无攻击力与有嘲讽', () => {
  // parser 可见状态保留 canAttack:false
  const base = SNAP_TRADE;
  const exhausted = {
    ...base,
    me: { ...base.me, minions: base.me.minions.map((m) => ({ ...m, canAttack: false })), heroAttack: 0, weapon: null },
    opponent: { ...base.opponent, minions: base.opponent.minions.map((m) => ({ ...m, taunt: false })) },
  };
  const vs = visibleStateFromSnapshot(exhausted);
  assert.equal(vs.myBoard[0].canAttack, false);
  // 用全可用场面建 face 偏好上下文（scenarioKey 同血缘），再喂全耗尽快照
  const faceData = dataWith(base, 'face', 5);
  faceData.facts[4] = { ...faceData.facts[4], actions: [{ ...faceData.facts[4].actions[0], targetKind: 'minion', targetEntityId: 2 }] };
  const ctx = buildLearningAdviceContext(faceData, SETTINGS, SCOPE, visibleStateFromSnapshot(base));
  const briefNoTaunt = briefAdvice(exhausted, { learning: ctx });
  assert.equal(briefNoTaunt.text.includes('对面有嘲讽'), false, '全耗尽且对手无嘲讽绝不能说对面有嘲讽挡脸');
  assert.match(briefNoTaunt.text, /没有可用攻击力|无法主动打脸/);
  const fullNoTaunt = advise(exhausted, { learning: ctx });
  assert.equal((fullNoTaunt.learningLead ?? '').includes('对面有嘲讽'), false);
  assert.match(fullNoTaunt.learningLead ?? '', /没有可用攻击力|无法主动打脸/);
  // 对手真有嘲讽时才说嘲讽
  const withTaunt = { ...base, me: { ...base.me, minions: base.me.minions.map((m) => ({ ...m, canAttack: false })) }, opponent: { ...base.opponent, minions: base.opponent.minions.map((m) => ({ ...m, taunt: true })) } };
  const briefTaunt = briefAdvice(withTaunt, { learning: ctx });
  assert.match(briefTaunt.text, /对面有嘲讽挡脸/);
});

test('四验暂停即时屏障：局中暂停当场写 barrier，未结算重启 initial/非 initial 均 0 事实；外部 cfg 检测同效；下一局可学', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r4-pause-now-'));
  try {
    const { world: w1 } = makeWorld(dir);
    attachHost(w1, []);
    const cut = REPLAY_LINES.findIndex((l) => l.includes('tag=TURN value=17'));
    w1.onLines(REPLAY_LINES.slice(0, cut), false);
    await w1.chain;
    await w1.panelInvoke('main', 'learning', [false]);
    assert.equal(existsSync(join(dir, 'hearthstone-learning', 'barrier.json')), true, '局中暂停当场持久标记');
    assert.equal(existsSync(join(dir, 'hearthstone-learning', 'learning.json')), false, '暂停只写屏障不写学习快照');
    assert.equal(w1.learning.status().totalFacts, 0);
    // 不结算即重启：initial 与非 initial 完整回放同一局均 0
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dir);
      attachHost(w2, []);
      w2.onLines(REPLAY_LINES, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0, `即时暂停未结算重启 initial=${initial} 应 0 事实`);
      assert.equal(w2.learning.snapshotData().facts.length, 0);
    }
    // 下一新局（不同 CREATE_GAME 时间戳）仍可学
    const { world: w3 } = makeWorld(dir);
    attachHost(w3, []);
    w3.onLines(shiftHour(REPLAY_LINES), false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 1);
    assert.equal(w3.learning.status().eligibleGames, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 外部直接改 cfg.learningEnabled=false：下一次 onLines 立即检测并持久标记当前局；恢复后结束不补记
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-r4-pause-cfg-'));
  try {
    const { world, cfg } = makeWorld(dir2);
    attachHost(world, []);
    const cutA = REPLAY_LINES.findIndex((l) => l.includes('tag=TURN value=15'));
    const cutB = REPLAY_LINES.findIndex((l) => l.includes('tag=TURN value=17'));
    world.onLines(REPLAY_LINES.slice(0, cutA), false);
    await world.chain;
    cfg.learningEnabled = false;
    world.onLines(REPLAY_LINES.slice(cutA, cutB), false); // onLines 入口检测 disabled → 当场写屏障
    await world.chain;
    assert.equal(existsSync(join(dir2, 'hearthstone-learning', 'barrier.json')), true);
    cfg.learningEnabled = true;
    world.onLines(REPLAY_LINES.slice(cutB), false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 0, '外部暂停恢复后本局不得补记');
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dir2);
      attachHost(w2, []);
      w2.onLines(REPLAY_LINES, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0);
    }
    const { world: w3 } = makeWorld(dir2);
    attachHost(w3, []);
    w3.onLines(shiftHour(REPLAY_LINES), false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 1, '恢复后新局正常可学');
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

function withGameSeed(lines, seed) {
  const idx = lines.findIndex((l) => l.includes('GameEntity EntityID=1'));
  return [
    ...lines.slice(0, idx + 1),
    `D 15:18:00.0000001 GameState.DebugPrintPower() -         tag=GAME_SEED value=${seed}`,
    ...lines.slice(idx + 1),
  ];
}

test('四验跨日期局键：GAME_SEED/日志会话目录区分两天同 15:18:00；早清空别名提升不误挡次日；同局重放仍去重', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r4-date-seed-'));
  try {
    const day1 = withGameSeed(REPLAY_LINES, '139609681');
    const day2 = withGameSeed(REPLAY_LINES, '139609682');
    const { world: w1 } = makeWorld(dir);
    attachHost(w1, []);
    w1.onLines(day1, false);
    await w1.chain;
    assert.equal(w1.learning.status().totalFacts, 1);
    const id1 = w1.learning.snapshotData().facts[0].gameId;
    // 同日同 GAME_SEED 重启回放去重
    const { world: w1b } = makeWorld(dir);
    attachHost(w1b, []);
    w1b.onLines(day1, false);
    await w1b.chain;
    assert.equal(w1b.learning.status().totalFacts, 1, '同局同日同 seed 重放必须去重');
    // 次日同时间不同 GAME_SEED：可入库、不同 gameId、不被前日挡
    const { world: w2 } = makeWorld(dir);
    attachHost(w2, []);
    w2.onLines(day2, false);
    await w2.chain;
    const data = w2.learning.snapshotData();
    assert.equal(data.facts.length, 2);
    assert.notEqual(id1, data.facts[1].gameId);
    assert.equal(w2.learning.status().eligibleGames, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 仅喂 CREATE_GAME/GameType（GAME_SEED 尚未出现）就早清空：同局后续 complete 必须被挡；
  // startKey 别名提升到该局 finalId 后，次日同时间另一局不被 alias 误挡。
  const dirEarly = mkdtempSync(join(tmpdir(), 'hs-learn-r4-date-early-'));
  try {
    const day1 = withGameSeed(REPLAY_LINES, '139609681');
    const day2 = withGameSeed(REPLAY_LINES, '139609682');
    const gt = day1.findIndex((l) => l.includes('GameType=GT_RANKED'));
    const { world: w1 } = makeWorld(dirEarly);
    attachHost(w1, []);
    w1.onLines(day1.slice(0, gt + 1), false);
    await w1.chain;
    const tool = w1.tools().find((t) => t.name === 'hearthstone_learning');
    await tool.handler({ action: 'clear', confirm: true }, { log: console });
    assert.match((await tool.handler({ action: 'clear', confirm: true }, { log: console })).text, /已清空/);
    // 继续同一日局（GAME_SEED 随后才到）并到结束：barrier 命中 0 事实
    w1.onLines(day1.slice(gt + 1), false);
    await w1.chain;
    assert.equal(w1.learning.status().totalFacts, 0, '早清空后补到 GAME_SEED 的同一局仍必须被挡');
    // 同日重启 replay（initial/非 initial）仍零事实
    for (const initial of [false, true]) {
      const { world: wr } = makeWorld(dirEarly);
      attachHost(wr, []);
      wr.onLines(day1, initial);
      await wr.chain;
      assert.equal(wr.learning.status().totalFacts, 0, `早清空局 initial=${initial} 不复活`);
    }
    // 次日同时间不同 seed：旧 startKey 别名已提升/清理，不得误挡
    const { world: w2 } = makeWorld(dirEarly);
    attachHost(w2, []);
    w2.onLines(day2, false);
    await w2.chain;
    assert.equal(w2.learning.status().totalFacts, 1, '次日同时间另一局不被前日 startKey 别名误挡');
    assert.equal(w2.learning.status().eligibleGames, 1);
  } finally { rmSync(dirEarly, { recursive: true, force: true }); }

  // 日志会话目录（Hearthstone_YYYY_MM_DD_...）同时间两天不同键；同文件重启去重
  const dirPath = mkdtempSync(join(tmpdir(), 'hs-learn-r4-date-path-'));
  try {
    const day1Path = join(dirPath, 'Hearthstone_2026_12_19_15_18_00', 'Power.log');
    const day2Path = join(dirPath, 'Hearthstone_2026_12_20_15_18_00', 'Power.log');
    const { world: w1 } = makeWorld(dirPath);
    w1.status.path = day1Path;
    attachHost(w1, []);
    w1.onLines(REPLAY_LINES, false);
    await w1.chain;
    const id1 = w1.learning.snapshotData().facts[0]?.gameId;
    assert.ok(id1);
    const { world: w2 } = makeWorld(dirPath);
    w2.status.path = day2Path;
    attachHost(w2, []);
    w2.onLines(REPLAY_LINES, false);
    await w2.chain;
    const d2 = w2.learning.snapshotData();
    assert.equal(d2.facts.length, 2, '两天同 15:18:00 应存两局');
    assert.notEqual(d2.facts[1].gameId, id1);
    const { world: w3 } = makeWorld(dirPath);
    w3.status.path = day1Path;
    attachHost(w3, []);
    w3.onLines(REPLAY_LINES, false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 2, '同一路径同局重启回放仍去重');
  } finally { rmSync(dirPath, { recursive: true, force: true }); }
});

function delayGameType(lines, fillerCount = 600) {
  const gtIdx = lines.findIndex((l) => l.includes('GameType=GT_RANKED'));
  const gtLine = lines[gtIdx];
  const rest = lines.filter((_, i) => i !== gtIdx);
  const fillers = Array.from({ length: fillerCount }, (_, i) =>
    `D 15:18:00.0000001 GameState.DebugPrintPower() -     tag=NOISE_${i} value=1`);
  return [rest[0], ...fillers, gtLine, ...rest.slice(1)];
}

test('五验复现一：路径已设但 GAME_SEED 晚到，CREATE_GAME+GameType 清空/暂停后 initial/非 initial 重启均 0 事实；次局/跨日可学', async () => {
  const day1Path = join(tmpdir(), 'Hearthstone_2026_12_19_15_18_00', 'Power.log');
  const day2Path = join(tmpdir(), 'Hearthstone_2026_12_20_15_18_00', 'Power.log');

  // 清空早于 GAME_SEED
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r5-early-path-'));
  try {
    const day1 = withGameSeed(REPLAY_LINES, '139609681');
    const day2 = withGameSeed(REPLAY_LINES, '139609682');
    const gt = day1.findIndex((l) => l.includes('GameType=GT_RANKED'));
    const { world: w1 } = makeWorld(dir);
    w1.status.path = day1Path;
    attachHost(w1, []);
    w1.onLines(day1.slice(0, gt + 1), false);
    await w1.chain;
    assert.equal(w1.parser.inGame, true);
    const tool = w1.tools().find((t) => t.name === 'hearthstone_learning');
    await tool.handler({ action: 'clear', confirm: true }, { log: console });
    assert.match((await tool.handler({ action: 'clear', confirm: true }, { log: console })).text, /已清空/);
    const startKeyId = w1.parser.inGame ? (await import('../src/learning.ts')).computeGameId(w1.parser.startKey()) : '';
    assert.ok(w1.learning.snapshotData().clearedIds.includes(startKeyId), '路径已存在但 seed 未到，必须保留 startKey 别名');
    w1.onLines(day1.slice(gt + 1), false);
    await w1.chain;
    assert.equal(w1.learning.status().totalFacts, 0, '补到 GAME_SEED 的同局必须命中别名屏障');
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dir);
      w2.status.path = day1Path;
      attachHost(w2, []);
      w2.onLines(day1, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0, `早清空局重启 initial=${initial} 不得复活`);
      assert.equal(w2.learning.snapshotData().facts.length, 0);
    }
    // 次日同时间不同路径/seed 新局正常可学
    const { world: w3 } = makeWorld(dir);
    w3.status.path = day2Path;
    attachHost(w3, []);
    w3.onLines(day2, false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 1);
    assert.equal(w3.learning.status().eligibleGames, 1);
    // 同局之后的新开局（不同 CREATE_GAME 时间戳）正常可学
    const { world: w4 } = makeWorld(dir);
    w4.status.path = day1Path;
    attachHost(w4, []);
    w4.onLines(shiftHour(day1), false);
    await w4.chain;
    assert.equal(w4.learning.status().totalFacts, 2);
    assert.equal(w4.learning.status().eligibleGames, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // 暂停早于 GAME_SEED（路径已设），未结算即重启 initial/非 initial 都 0；同世界续完也 0
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-r5-early-pause-path-'));
  try {
    const day1 = withGameSeed(REPLAY_LINES, '139609683');
    const day2 = withGameSeed(REPLAY_LINES, '139609684');
    const gt = day1.findIndex((l) => l.includes('GameType=GT_RANKED'));
    const { world: w1 } = makeWorld(dir2);
    w1.status.path = day1Path;
    attachHost(w1, []);
    w1.onLines(day1.slice(0, gt + 1), false);
    await w1.chain;
    await w1.panelInvoke('main', 'learning', [false]);
    assert.equal(existsSync(join(dir2, 'hearthstone-learning', 'barrier.json')), true);
    await w1.panelInvoke('main', 'learning', [true]);
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dir2);
      w2.status.path = day1Path;
      attachHost(w2, []);
      w2.onLines(day1, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0, `早暂停未结算重启 initial=${initial} 应 0 事实`);
    }
    // 续完同一局（在另一个世界以非 initial 追加剩余行）也 0
    const { world: w3 } = makeWorld(dir2);
    w3.status.path = day1Path;
    attachHost(w3, []);
    w3.onLines(day1.slice(0, gt + 1), false);
    await w3.chain;
    w3.onLines(day1.slice(gt + 1), false);
    await w3.chain;
    assert.equal(w3.learning.status().totalFacts, 0);
    // 次日同时间新局可学
    const { world: w4 } = makeWorld(dir2);
    w4.status.path = day2Path;
    attachHost(w4, []);
    w4.onLines(day2, false);
    await w4.chain;
    assert.equal(w4.learning.status().totalFacts, 1);
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('五验复现二：DETECTING 缓冲 7/500 行时清空或暂停也立即写屏障；续完/立即重启/续完再重启均 0，新局/跨日可学', async () => {
  const day1Path = join(tmpdir(), 'Hearthstone_2026_12_19_15_18_00', 'Power.log');
  const day2Path = join(tmpdir(), 'Hearthstone_2026_12_20_15_18_00', 'Power.log');
  const delayedDay1 = delayGameType(withGameSeed(REPLAY_LINES, '139609685'), 600);
  const delayedDay2 = delayGameType(withGameSeed(REPLAY_LINES, '139609686'), 600);
  assert.ok(delayedDay1.slice(0, 7).every((l) => !l.includes('GameType=')));
  assert.ok(delayedDay1.slice(0, 500).every((l) => !l.includes('GameType=')));

  // 各在 7 行/500 行处清空：续完再重启 + 立即重启两种
  for (const prefixLen of [7, 500]) {
    const dir = mkdtempSync(join(tmpdir(), `hs-learn-r5-detect-clear-${prefixLen}-`));
    try {
      const { world: w1 } = makeWorld(dir);
      w1.status.path = day1Path;
      attachHost(w1, []);
      w1.onLines(delayedDay1.slice(0, prefixLen), false);
      await w1.chain;
      assert.equal(w1.router.state, 'DETECTING');
      assert.ok(w1.router.pendingConstructedStart()?.logTs === '15:18:00.0000000');
      const tool = w1.tools().find((t) => t.name === 'hearthstone_learning');
      await tool.handler({ action: 'clear', confirm: true }, { log: console });
      assert.match((await tool.handler({ action: 'clear', confirm: true }, { log: console })).text, /已清空/);
      assert.ok(w1.learning.snapshotData().clearedIds.length > 0, 'DETECTING 阶段也必须有键写入屏障');
      // 续完再重启
      w1.onLines(delayedDay1.slice(prefixLen), false);
      await w1.chain;
      assert.equal(w1.learning.status().totalFacts, 0, `${prefixLen} 行清空续完应 0 事实`);
      for (const initial of [false, true]) {
        const { world: wr } = makeWorld(dir);
        wr.status.path = day1Path;
        attachHost(wr, []);
        wr.onLines(delayedDay1, initial);
        await wr.chain;
        assert.equal(wr.learning.status().totalFacts, 0, `${prefixLen} 行清空后续完重启 initial=${initial} 应 0`);
      }
      // 次日同时间不同路径新局可学
      const { world: wd } = makeWorld(dir);
      wd.status.path = day2Path;
      attachHost(wd, []);
      wd.onLines(delayedDay2, false);
      await wd.chain;
      assert.equal(wd.learning.status().totalFacts, 1);
    } finally { rmSync(dir, { recursive: true, force: true }); }

    // 立即重启路径（不先在旧世界续完）
    const dirNow = mkdtempSync(join(tmpdir(), `hs-learn-r5-detect-clear-now-${prefixLen}-`));
    try {
      const { world: w1 } = makeWorld(dirNow);
      w1.status.path = day1Path;
      attachHost(w1, []);
      w1.onLines(delayedDay1.slice(0, prefixLen), false);
      await w1.chain;
      const tool = w1.tools().find((t) => t.name === 'hearthstone_learning');
      await tool.handler({ action: 'clear', confirm: true }, { log: console });
      assert.match((await tool.handler({ action: 'clear', confirm: true }, { log: console })).text, /已清空/);
      for (const initial of [false, true]) {
        const { world: w2 } = makeWorld(dirNow);
        w2.status.path = day1Path;
        attachHost(w2, []);
        w2.onLines(delayedDay1, initial);
        await w2.chain;
        assert.equal(w2.learning.status().totalFacts, 0, `${prefixLen} 行清空立即重启 initial=${initial} 应 0`);
      }
      const { world: w3 } = makeWorld(dirNow);
      w3.status.path = day1Path;
      attachHost(w3, []);
      w3.onLines(shiftHour(delayedDay1), false);
      await w3.chain;
      assert.equal(w3.learning.status().totalFacts, 1, '清空后新开局仍可学');
    } finally { rmSync(dirNow, { recursive: true, force: true }); }
  }

  // 在 7/500 行 DETECTING 处暂停（面板），续完/立即重启/新局
  for (const prefixLen of [7, 500]) {
    const dir = mkdtempSync(join(tmpdir(), `hs-learn-r5-detect-pause-${prefixLen}-`));
    try {
      const { world: w1 } = makeWorld(dir);
      w1.status.path = day1Path;
      attachHost(w1, []);
      w1.onLines(delayedDay1.slice(0, prefixLen), false);
      await w1.chain;
      await w1.panelInvoke('main', 'learning', [false]);
      assert.equal(existsSync(join(dir, 'hearthstone-learning', 'barrier.json')), true, 'DETECTING 暂停应立即持久屏障');
      await w1.panelInvoke('main', 'learning', [true]);
      w1.onLines(delayedDay1.slice(prefixLen), false);
      await w1.chain;
      assert.equal(w1.learning.status().totalFacts, 0, `${prefixLen} 行暂停续完应 0`);
    } finally { rmSync(dir, { recursive: true, force: true }); }

    const dir2 = mkdtempSync(join(tmpdir(), `hs-learn-r5-detect-pause-now-${prefixLen}-`));
    try {
      const { world: w1 } = makeWorld(dir2);
      w1.status.path = day1Path;
      attachHost(w1, []);
      w1.onLines(delayedDay1.slice(0, prefixLen), false);
      await w1.chain;
      await w1.panelInvoke('main', 'learning', [false]);
      // 立即重启（仍暂停中）与恢复后重启 initial/noninitial
      const cfgStillPaused = makeWorld(dir2, { cfg: { learningEnabled: false } });
      attachHost(cfgStillPaused.world, []);
      cfgStillPaused.world.status.path = day1Path;
      cfgStillPaused.world.onLines(delayedDay1, false);
      await cfgStillPaused.world.chain;
      assert.equal(cfgStillPaused.world.learning.status().totalFacts, 0);
      const cfgStillPausedInit = makeWorld(dir2, { cfg: { learningEnabled: false } });
      attachHost(cfgStillPausedInit.world, []);
      cfgStillPausedInit.world.status.path = day1Path;
      cfgStillPausedInit.world.onLines(delayedDay1, true);
      await cfgStillPausedInit.world.chain;
      assert.equal(cfgStillPausedInit.world.learning.status().totalFacts, 0);
      for (const initial of [false, true]) {
        const { world: w2 } = makeWorld(dir2);
        w2.status.path = day1Path;
        attachHost(w2, []);
        w2.onLines(delayedDay1, initial);
        await w2.chain;
        assert.equal(w2.learning.status().totalFacts, 0, `${prefixLen} 行暂停立即重启 initial=${initial} 应 0`);
      }
      const { world: w3 } = makeWorld(dir2);
      w3.status.path = day2Path;
      attachHost(w3, []);
      w3.onLines(delayedDay2, false);
      await w3.chain;
      assert.equal(w3.learning.status().totalFacts, 1, '待识别暂停后跨日同时间新局可学');
    } finally { rmSync(dir2, { recursive: true, force: true }); }
  }

  // 外部 cfg=false 在首次喂入 CREATE_GAME 进入 DETECTING 时（onLines 的 router.feed 后）立即写屏障
  const dirExt = mkdtempSync(join(tmpdir(), 'hs-learn-r5-detect-ext-'));
  try {
    const { world, cfg } = makeWorld(dirExt);
    world.status.path = day1Path;
    attachHost(world, []);
    cfg.learningEnabled = false;
    world.onLines(delayedDay1.slice(0, 7), false);
    await world.chain;
    assert.equal(world.router.state, 'DETECTING');
    assert.equal(existsSync(join(dirExt, 'hearthstone-learning', 'barrier.json')), true, 'DETECTING 阶段外部暂停也立即写屏障');
    cfg.learningEnabled = true;
    world.onLines(delayedDay1.slice(7), false);
    await world.chain;
    assert.equal(world.learning.status().totalFacts, 0);
    for (const initial of [false, true]) {
      const { world: w2 } = makeWorld(dirExt);
      w2.status.path = day1Path;
      attachHost(w2, []);
      w2.onLines(delayedDay1, initial);
      await w2.chain;
      assert.equal(w2.learning.status().totalFacts, 0);
    }
    const { world: wNew } = makeWorld(dirExt);
    wNew.status.path = day1Path;
    attachHost(wNew, []);
    wNew.onLines(shiftHour(delayedDay1), false);
    await wNew.chain;
    assert.equal(wNew.learning.status().totalFacts, 1, '待识别外部暂停后新局可学');
  } finally { rmSync(dirExt, { recursive: true, force: true }); }
});

test('解析播报方案不泄漏原文：只抽结构化牌名/动作/目标名', () => {
  const plan = parseSpokenPlan(
    '投身战争 满 9 费砸出去，让它去撞 6/6 的钢铁魔像，然后时序幼龙再打脸。',
    [{ id: 49, cardId: 'BE_142', name: '投身战争', cost: 9 }],
    { oppBoard: [{ id: 158, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6 }] },
  );
  assert.deepEqual(plan.cards, [{ name: '投身战争', cardId: 'BE_142', entityId: 49, intent: 'play' }]);
  assert.ok(plan.actions.includes('trade'));
  assert.ok(plan.actions.includes('face'));
  assert.equal(plan.targetName, '钢铁魔像');
  assert.equal(plan.targetEntityId, 158);
  assert.equal(plan.targetCardId, 'BE_561t');
  assert.equal(JSON.stringify(plan).includes('满 9 费砸出去'), false);
});
