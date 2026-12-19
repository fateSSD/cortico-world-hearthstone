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
import { briefAdvice, renderAdvice, advise } from '../src/advice.ts';
import { visibleStateFromSnapshot, PowerLogParser } from '../src/parser.ts';
import {
  aggregateLearning, buildLearningAdviceContext, emptyLearningData, normalizeLearningSettings, parseSpokenPlan,
  resourceScenarioKey, tradeFaceScenarioKey,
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
  profileKey: 'local:1', mode: 'GT_RANKED:FT_STANDARD', deckFingerprint: 'deckA', oppClass: '战士', versionKey: 'hs-1',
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
  const scope1 = { ...SCOPE, profileKey: 'local:1' };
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
  assert.ok((full.learningNotes ?? []).length <= 2);
  assert.match(renderAdvice(full, SNAP_TRADE), /【学习依据】/);

  // 9 局同路线：即使偏好达标也不展示路线
  const nine = dataWith(SNAP_TRADE, 'clear', 9);
  const ctx9 = buildLearningAdviceContext(nine, SETTINGS, SCOPE, visibleStateFromSnapshot(SNAP_TRADE));
  assert.ok(!ctx9.notes.some((n) => n.includes('路线')));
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
    cursor: 119538, contextDelivery: 'archive-only', meta: { kind: 'say', beats: [{ text: '' }] },
    text: '投身战争 满 9 费砸出去：9/9 带圣盾。让它去撞 6/6 的钢铁魔像，盾挡反伤、魔像直接没了；时序幼龙 再打脸 3 点，他就剩 4 血。',
  },
  { type: 'desktop-pet.self', ts: '2026-12-19T15:33:55.000+08:00', source: 'desktop-pet', cursor: 119540, meta: { kind: 'activity', steps: ['end_turn'] }, text: '做了:end_turn' },
];

function attachHost(world, events = STORE_EVENTS, storeOverrides = {}) {
  const pushed = [];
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
      range: (q) => events.filter((e) => !q.source || e.source === q.source),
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
    assert.match(lastGame, /动作\(6 条/);
    assert.match(lastGame, /第 16 回合 · 我 · 打出 坚韧的托雷斯/);
    assert.match(lastGame, /关键分歧/);
    assert.doesNotMatch(lastGame, /满费士兵|破墙|因.*投身战争.*赢|投身战争撞魔像/);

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

test('解析播报方案不泄漏原文：只抽结构化牌名/动作/目标名', () => {
  const plan = parseSpokenPlan(
    '投身战争 满 9 费砸出去，让它去撞 6/6 的钢铁魔像，然后时序幼龙再打脸。',
    [{ id: 49, cardId: 'BE_142', name: '投身战争', cost: 9 }],
  );
  assert.deepEqual(plan.cards, [{ name: '投身战争', cardId: 'BE_142', entityId: 49 }]);
  assert.ok(plan.actions.includes('trade'));
  assert.ok(plan.actions.includes('face'));
  assert.equal(plan.targetName, '钢铁魔像');
  assert.equal(JSON.stringify(plan).includes('满 9 费砸出去'), false);
});
