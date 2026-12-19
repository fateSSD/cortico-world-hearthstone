/**
 * 四验复核：活锁不抢+所有权/CAS、播报目标不依赖“的”、逐牌留/打意图与混合/费用、
 * 来源不明 PLAY 排除样本、跨日期局键/暂停即时屏障（world 测试在 learning-world）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  LearningStore, classifyDecisions, comparePlanToActions, correlateSuggestions, emptyLearningData,
  normalizeLearningSettings, parseSpokenPlan, validatePlanRules,
} from '../src/learning.ts';
import { PowerLogParser } from '../src/parser.ts';

const settings = (o = {}) => normalizeLearningSettings({ enabled: true, minGames: 5, minShare: 0.70, minStrategyGames: 10, keepGames: 200, ...o });
const visible = (o = {}) => ({
  turn: 16, isMyTurn: true, step: 'MAIN_ACTION', myMana: 4, myManaMax: 4, myHealth: 15, myArmor: 0, oppHealth: 7, oppArmor: 0,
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
const attack = (id, targetEntityId, targetCardId, targetName) => ({
  seq: 9, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙',
  targetEntityId, targetKind: 'minion', targetCardId, targetName, observedAt: '2026-12-19T15:33:58+08:00',
});

test('目标识别不依赖“的”：双敌无墙说撞冰风雪人实际撞钢铁魔像 → different；撞对 → match；多目标歧义 → unknown', () => {
  const oppBoard = [
    { id: 10, cardId: 'CS2_182', name: '冰风雪人', atk: 2, health: 2 },
    { id: 11, cardId: 'BE_561t', name: '钢铁魔像', atk: 6, health: 6 },
  ];
  const state = visible({ turn: 16, myHand: [], oppBoard });
  const ext = { type: 'hearthstone.turn', source: 'hearthstone', senderKey: 'hearthstone.turn:16', cursor: 1, ts: '2026-12-19T15:33:49.114+08:00', text: '第 16 回合\n建议:先撞冰风雪人', delivered: true };
  const say = sayText('对面双敌无墙，先撞冰风雪人。');
  const base = (actions) => correlateSuggestions({
    gameId: 'g-target', actions, turnStates: [{ turn: 16, state }], deliveredEvents: [ext], says: [say],
  });
  const wrong = base([attack(10, 11, 'BE_561t', '钢铁魔像')]);
  const spWrong = wrong.suggestions.find((s) => s.source === 'speech');
  assert.equal(spWrong.plan.targetName, '冰风雪人');
  assert.equal(spWrong.plan.targetEntityId, 10);
  assert.notEqual(spWrong.comparison.outcome, 'match', '说撞冰风雪人、实际撞钢铁魔像绝不能 match');
  assert.equal(spWrong.comparison.outcome, 'different');
  const right = base([attack(10, 10, 'CS2_182', '冰风雪人')]);
  assert.equal(right.suggestions.find((s) => s.source === 'speech').comparison.outcome, 'match');

  // 多个不同目标都贴近攻击动词 → 歧义 unknown
  const amb = parseSpokenPlan('先撞冰风雪人再打钢铁魔像', [], { oppBoard });
  assert.equal(amb.targetAmbiguous, true);
  const ambPlan = { ...amb, cards: [] };
  assert.equal(comparePlanToActions(ambPlan, [attack(10, 10, 'CS2_182', '冰风雪人')]).outcome, 'unknown');
});

test('逐牌意图：保留/留着高费牌不判费用错且未打=match；先打=play 按费用校验；混合留A打B逐项对照；歧义 mixed=unknown', () => {
  const state = (mana = 4) => visible({ turn: 16, myMana: mana, myManaMax: mana, myHand: HAND });
  const enemyAttack = { seq: 1, turn: 16, who: 'me', kind: 'attack', entityId: 153, cardId: 'TIME_700t', cardName: '时序幼龙', targetKind: 'hero', targetEntityId: 999, targetName: undefined };

  // 八费保留投身战争（卡费 9 > 8/4 都不应报 insufficient），未打 → match
  for (const text of ['八费保留投身战争', '留投身战争，别乱花。', '留着 投身战争，别乱花']) {
    const plan = parseSpokenPlan(text, HAND);
    assert.equal(plan.cards[0]?.intent, 'hold', text);
    assert.equal(plan.kind, 'hold');
    assert.equal(validatePlanRules(plan, state(8), 16).length, 0, `${text} 不应判费用错`);
    assert.equal(comparePlanToActions(plan, [enemyAttack]).outcome, 'match', `${text} 未主动打保留牌应一致`);
    const playedA = [{ seq: 2, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争' }];
    // 主动打出保留牌：hold 语义下不应算满足（即使该回合也动了别的）
    assert.notEqual(comparePlanToActions(plan, [...playedA, enemyAttack]).outcome, 'match');
  }

  // 先打/打出 = play：4 费打 9 费投身战争应报不足；实际打出才 match
  for (const text of ['先打投身战争', '打出 投身战争']) {
    const plan = parseSpokenPlan(text, HAND);
    assert.equal(plan.cards[0]?.intent, 'play', text);
    const errs = validatePlanRules(plan, state(4), 16);
    assert.ok(errs.some((e) => e.kind === 'insufficient_mana' && e.cardName === '投身战争'), `${text} 应校验 play 牌费用`);
    const playedA = [{ seq: 2, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争' }];
    assert.equal(comparePlanToActions(plan, playedA).outcome, 'match');
  }

  // 混合：保留投身战争，打坚韧的托雷斯
  const mixed = parseSpokenPlan('保留投身战争，打坚韧的托雷斯', HAND);
  assert.deepEqual(mixed.cards.map((c) => [c.name, c.intent]), [['投身战争', 'hold'], ['坚韧的托雷斯', 'play']]);
  assert.equal(validatePlanRules(mixed, state(8), 16).some((e) => e.kind === 'insufficient_mana'), false, 'hold 的投身战争(9费)跳过费用；托雷斯5费可付');
  const lowManaErrs = validatePlanRules(mixed, state(3), 16);
  assert.ok(lowManaErrs.some((e) => e.cardName === '坚韧的托雷斯'), 'play 牌仍按已知法力校验');
  assert.equal(lowManaErrs.some((e) => e.cardName === '投身战争'), false, 'hold 牌不得误报费用');
  const playB = { seq: 2, turn: 16, who: 'me', kind: 'play', entityId: 59, cardId: 'EDR_258', cardName: '坚韧的托雷斯' };
  const playA = { seq: 3, turn: 16, who: 'me', kind: 'play', entityId: 49, cardId: 'BE_142', cardName: '投身战争' };
  assert.equal(comparePlanToActions(mixed, [playB]).outcome, 'match', 'A 未打且 B 打出 → match');
  assert.equal(comparePlanToActions(mixed, [enemyAttack]).outcome, 'partial', 'A 保留满足、B 未打 → partial');
  assert.equal(comparePlanToActions(mixed, [playA]).outcome, 'different', 'A 被主动打且 B 没打 → 全不满足 different');
  assert.equal(comparePlanToActions(mixed, [playA, playB]).outcome, 'partial', 'A 违反、B 满足 → partial');

  // 歧义混合：留一个打一个无法拆分 → unknown 且不误报费用
  const ambiguous = parseSpokenPlan('投身战争和坚韧的托雷斯留一个打一个', HAND);
  assert.equal(ambiguous.intentAmbiguous, true);
  assert.equal(comparePlanToActions(ambiguous, [playB]).outcome, 'unknown');
  assert.equal(validatePlanRules(ambiguous, state(1), 16).length, 0, '意图歧义时保守跳过费用错');
});

test('来源不明 PLAY 排除 resource 样本：INVALID/缺失/unknown 不产 hold；player_hand/generated commit；auto_cast 仍 hold', () => {
  const state = visible({ turn: 8, isMyTurn: true, myMana: 4, myManaMax: 4, myHand: [{ id: 2, cardId: 'CS2_024', name: '寒冰箭', cost: 2 }] });
  const fact = (source, extra = {}) => ({
    gameId: 'g-src', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'm', versionKey: 'v', deckFingerprint: 'd',
    myClass: '圣骑士', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 8, opening: null,
    turnStates: [{ turn: 8, state }],
    actions: [{ seq: 1, turn: 8, who: 'me', kind: 'play', entityId: 2, cardId: 'CS2_024', cardName: '寒冰箭', ...(source !== undefined ? { source } : {}), ...extra, stateBefore: state }],
  });
  for (const [src, extra] of [[undefined, {}], ['unknown', {}]]) {
    assert.equal(classifyDecisions(fact(src, extra)).filter((d) => d.category === 'resource').length, 0, `source=${String(src)} auto=${Boolean(extra.autoCast)} 不明来源应跳过`);
  }
  assert.equal(classifyDecisions(fact('player_hand'))[0]?.choice, 'commit');
  assert.equal(classifyDecisions(fact('generated'))[0]?.choice, 'commit');
  assert.equal(classifyDecisions(fact('auto_cast'))[0]?.choice, 'hold', '明确自动施放不计 commit，按 hold');
  assert.equal(classifyDecisions(fact('player_hand', { autoCast: true }))[0]?.choice, 'hold', 'autoCast 标记的自动施放同样不计 commit');
  // 非玩家/未知来源的对手动作不影响
  const oppPlay = fact('player_hand');
  oppPlay.actions.push({ seq: 2, turn: 8, who: 'opponent', kind: 'play', entityId: 9, cardId: 'CS2_024', stateBefore: state });
  assert.equal(classifyDecisions(oppPlay)[0]?.choice, 'commit');
});

/* ---------- 跨进程锁：活进程寿命、所有权、CAS、死锁回收 ---------- */

const workerPath = join(import.meta.dirname, 'learning-store-worker.mjs');
function runWorker(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err }));
  });
}
const lastJson = (out) => JSON.parse(out.trim().split(/\r?\n/).filter(Boolean).pop());
function waitFile(path, ms = 5000) {
  const start = Date.now();
  while (!existsSync(path) && Date.now() - start < ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
  }
}

test('活锁即使 mtime 超过旧 30s 阈值也不得被抢：第二进程 clear 明确 busy 失败；放行后旧写成功、重试清空且旧局不复活', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r4-live-'));
  try {
    const ready = join(dir, 'ready-old1.flag');
    const release = join(dir, 'release-old1.flag');
    const oldP = runWorker(['blocked', dir, 'old1']);
    waitFile(ready);
    assert.equal(existsSync(ready), true);
    const lockPath = join(dir, 'learning.lock');
    const lockInfo = JSON.parse(readFileSync(lockPath, 'utf8'));
    // 把活锁 mtime 改老到超过旧陈旧阈值（30s+），验证不凭锁龄抢活锁
    const oldTime = new Date(Date.now() - 120_000);
    utimesSync(lockPath, oldTime, oldTime);
    const blocked = await runWorker(['clear', dir], { HEARTHSTONE_LEARNING_LOCK_TIMEOUT_MS: '250' });
    const clearRes = lastJson(blocked.out);
    assert.equal(clearRes.ok, false, '活进程持锁时 clear 必须明确 busy 失败');
    const stillLock = JSON.parse(readFileSync(lockPath, 'utf8'));
    assert.equal(stillLock.token, lockInfo.token, '活锁未被抢走/替换');
    assert.equal(stillLock.pid, lockInfo.pid);
    writeFileSync(release, 'go', 'utf8');
    const oldRes = await oldP;
    assert.equal(lastJson(oldRes.out).outcome, 'recorded');
    const okClear = await runWorker(['clear', dir]);
    assert.equal(lastJson(okClear.out).ok, true);
    const data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.equal(data.facts.length, 0);
    assert.ok(data.clearedIds.includes('old1'));
    assert.equal(existsSync(lockPath), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('延长等待上限的安全串行：旧写者先落盘，clear 等锁释放后读到旧局并清空墓碑，新局保留、旧局不复活', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r4-serial-'));
  try {
    const ready = join(dir, 'ready-old2.flag');
    const release = join(dir, 'release-old2.flag');
    const oldP = runWorker(['blocked', dir, 'old2']);
    waitFile(ready);
    const clearP = runWorker(['clear', dir], { HEARTHSTONE_LEARNING_LOCK_TIMEOUT_MS: '3000' });
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120);
    writeFileSync(release, 'go', 'utf8');
    const oldRes = await oldP;
    assert.equal(lastJson(oldRes.out).outcome, 'recorded');
    const clearRes = lastJson((await clearP).out);
    assert.equal(clearRes.ok, true, '等待旧写者释放后可安全串行清空');
    let data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.equal(data.facts.length, 0);
    assert.ok(data.clearedIds.includes('old2'));
    const newRes = await runWorker(['recordOne', dir, 'new2']);
    assert.equal(lastJson(newRes.out).outcome, 'recorded');
    data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.deepEqual(data.facts.map((f) => f.gameId), ['new2']);
    const replayOld = await runWorker(['recordOne', dir, 'old2']);
    assert.equal(lastJson(replayOld.out).outcome, 'cleared');
    data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.deepEqual(data.facts.map((f) => f.gameId), ['new2']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('锁丢失/替换与磁盘 CAS：旧写者放行后不覆盖新状态、不删除他人锁；同 token 被改盘也中止', async () => {
  // A) 锁被替换为他人 token：旧写者中止且绝不删除他人锁
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r4-own-'));
  try {
    const ready = join(dir, 'ready-old3.flag');
    const release = join(dir, 'release-old3.flag');
    const oldP = runWorker(['blocked', dir, 'old3']);
    waitFile(ready);
    const lockPath = join(dir, 'learning.lock');
    const oldLock = JSON.parse(readFileSync(lockPath, 'utf8'));
    unlinkSync(lockPath);
    const newP = await runWorker(['recordOne', dir, 'new3']);
    assert.equal(lastJson(newP.out).outcome, 'recorded');
    const otherLock = { pid: process.pid, token: 'other-writer-token', at: Date.now() };
    writeFileSync(lockPath, JSON.stringify(otherLock), 'utf8');
    writeFileSync(release, 'go', 'utf8');
    const oldRes = await oldP;
    const oldOut = lastJson(oldRes.out);
    assert.notEqual(oldOut.outcome, 'recorded', '锁被替换后旧写者必须中止');
    assert.match(String(oldOut.outcome), /error/);
    const afterLock = JSON.parse(readFileSync(lockPath, 'utf8'));
    assert.deepEqual(afterLock, otherLock, '绝不删除他人锁');
    let data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.deepEqual(data.facts.map((f) => f.gameId), ['new3'], '旧写者不得覆盖新状态');
    unlinkSync(lockPath);
    void oldLock;
  } finally { rmSync(dir, { recursive: true, force: true }); }

  // B) 锁 token 被恢复成旧 token，但盘上新状态已变化 → 写前 CAS 指纹校验中止
  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-r4-cas-'));
  try {
    const ready = join(dir2, 'ready-old4.flag');
    const release = join(dir2, 'release-old4.flag');
    const oldP = runWorker(['blocked', dir2, 'old4']);
    waitFile(ready);
    const lockPath = join(dir2, 'learning.lock');
    const oldLockRaw = readFileSync(lockPath, 'utf8');
    unlinkSync(lockPath);
    const newP = await runWorker(['recordOne', dir2, 'new4']);
    assert.equal(lastJson(newP.out).outcome, 'recorded');
    writeFileSync(lockPath, oldLockRaw, 'utf8');
    writeFileSync(release, 'go', 'utf8');
    const oldRes = await oldP;
    const oldOut = lastJson(oldRes.out);
    assert.match(String(oldOut.outcome), /error/);
    const data = JSON.parse(readFileSync(join(dir2, 'learning.json'), 'utf8'));
    assert.deepEqual(data.facts.map((f) => f.gameId), ['new4'], '旧写者不能因锁 token 恢复而覆盖已更新的盘');
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('死进程遗留锁可回收；新创建但未写完的不可解析锁有短容忍窗口不立即抢', async () => {
  // 死 PID
  const dir = mkdtempSync(join(tmpdir(), 'hs-learn-r4-dead-'));
  try {
    const dead = spawnSync(process.execPath, ['-e', '']);
    const deadPid = dead.pid;
    const lockPath = join(dir, 'learning.lock');
    writeFileSync(lockPath, JSON.stringify({ pid: deadPid, token: 'dead-token', at: Date.now() }), 'utf8');
    const res = await runWorker(['recordOne', dir, 'after-dead'], { HEARTHSTONE_LEARNING_LOCK_TIMEOUT_MS: '1200' });
    assert.equal(lastJson(res.out).outcome, 'recorded');
    const data = JSON.parse(readFileSync(join(dir, 'learning.json'), 'utf8'));
    assert.deepEqual(data.facts.map((f) => f.gameId), ['after-dead']);
    assert.equal(existsSync(lockPath), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }

  const dir2 = mkdtempSync(join(tmpdir(), 'hs-learn-r4-grace-'));
  try {
    const lockPath = join(dir2, 'learning.lock');
    writeFileSync(lockPath, '', 'utf8'); // 模拟刚 open 尚未写完
    const busy = await runWorker(['recordOne', dir2, 'grace-1'], { HEARTHSTONE_LEARNING_LOCK_TIMEOUT_MS: '150' });
    assert.match(String(lastJson(busy.out).outcome), /error/, '短容忍窗口内不抢无主锁');
    const old = new Date(Date.now() - 20_000);
    utimesSync(lockPath, old, old);
    const ok = await runWorker(['recordOne', dir2, 'grace-2'], { HEARTHSTONE_LEARNING_LOCK_TIMEOUT_MS: '1000' });
    assert.equal(lastJson(ok.out).outcome, 'recorded');
    const data = JSON.parse(readFileSync(join(dir2, 'learning.json'), 'utf8'));
    assert.deepEqual(data.facts.map((f) => f.gameId), ['grace-2']);
  } finally { rmSync(dir2, { recursive: true, force: true }); }
});

test('parser INVALID zone 的 PLAY 来源=unknown，classifyDecisions 排除该回合 resource 样本（不当 hold）', () => {
  const lines = [
    'D 21:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 21:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
    'D 21:00:00.0000000 GameState.DebugPrintGame() - FormatType=FT_STANDARD',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=2 PlayerID=1',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - Player EntityID=3 PlayerID=2',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - GameEntity EntityID=1',
    'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=STATE value=RUNNING',
    'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=4',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=RESOURCES value=4',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=3 tag=RESOURCES_USED value=0',
    'D 21:00:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=68 CardID=CS2_029',
    'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=SPELL',
    'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=COST value=4',
    'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
    'D 21:00:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=2',
    'D 21:00:00.5000000 GameState.DebugPrintPower() - BLOCK_START BlockType=PLAY Entity=[entityName=火球术 id=68 zone=INVALID zonePos=1 cardId=CS2_029 player=2] EffectCardId=System.Collections.Generic.List`1[System.String] EffectIndex=0 Target=0 SubOption=-1 ',
    'D 21:00:00.5000000 GameState.DebugPrintPower() - BLOCK_END',
  ];
  const p = new PowerLogParser(() => '2026-12-19T21:00:05+08:00');
  p.setLocalPlayerId(2);
  p.feed(lines);
  const acts = p.recent(20).filter((a) => a.turn === 4 && a.kind === 'play');
  assert.equal(acts.length, 1);
  assert.equal(acts[0].actionSource, 'unknown');
  const fact = {
    gameId: 'g-invalid-zone', schemaVersion: 1, startedAt: '', endedAt: '', mode: 'GT_RANKED:FT_STANDARD', versionKey: 'v',
    deckFingerprint: 'd', myClass: '法师', oppClass: '战士', localPlayerId: 2, profileKey: 'local-user', eligible: true, turns: 4,
    opening: null, turnStates: [], actions: acts.map((a) => ({
      seq: a.seq, turn: a.turn, who: a.who, kind: a.kind, entityId: a.entityId, cardId: a.cardId,
      ...(a.cardName ? { cardName: a.cardName } : {}), ...(a.actionSource ? { source: a.actionSource } : {}),
      ...(a.stateBefore ? { stateBefore: a.stateBefore } : {}),
    })),
  };
  assert.equal(classifyDecisions(fact).filter((d) => d.category === 'resource').length, 0, '来源 INVALID/unknown 的 PLAY 不得推定 hold');
});
