/**
 * 2026-12-19 回归：game.end 必须附带本局实际动作记录与「别把建议当已出牌」约束，
 * 重启补报路径也要带；hearthstone_state 最近动作标题同步点明「非建议」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import definition from '../src/index.ts';
import { HearthstoneWorld } from '../src/world.ts';
import { PowerLogParser } from '../src/parser.ts';
import { endText, pickEndActions } from '../src/alerts.ts';
import { REPLAY_LINES } from './fixture-2026-12-19.mjs';

function replayParser() {
  const p = new PowerLogParser(() => '2026-12-19T15:30:00.000Z');
  p.setLocalPlayerId(2);
  p.feed(REPLAY_LINES);
  return p;
}

function makeWorld() {
  const dir = mkdtempSync(join(tmpdir(), 'hs-end-actions-'));
  const nowRef = { t: 1_700_000_000_000 };
  const cfg = {
    ...definition.defaults(),
    enabled: true,
    mode: 'normal',
    localPlayerId: '2',
    autoPatchHost: false,
  };
  const world = new HearthstoneWorld({
    id: definition.id,
    cfg,
    timezone: 'Asia/Shanghai',
    botName: 'Coo',
    botDir: dir,
    packageDir: dir,
    dataDir: dir,
    repoRoot: dir,
    secret: () => '',
    storeSecret: () => {},
    persist: (patch) => Object.assign(cfg, patch),
    restart: async () => {},
    now: () => nowRef.t,
  });
  const pushed = [];
  world.host = {
    log: { info: () => {}, warn: () => {}, error: () => {} },
    pushEvent: async (ev) => {
      pushed.push({ kind: 'event', ...ev });
      return { contextDelivery: 'delivered', cursor: pushed.length };
    },
    pushDeferred: (ev, opts) => {
      const text = ev.render();
      pushed.push({ kind: 'deferred', type: ev.type, senderKey: ev.senderKey, trigger: opts.trigger, text });
      return { cursor: pushed.length };
    },
  };
  return { world, pushed, dir };
}

test('game.end 正文附带实际动作记录与防误归因提示，不把旧同名投身战争写进来', () => {
  const p = replayParser();
  const s = p.snapshot();
  const text = endText(s, '标准天梯', p.recent(60));
  assert.match(text, /这局赢了:第 17 回合,我 15 血 \/ 对手 6 血\(他没打完就退了\)/);
  assert.match(text, /实际动作记录（只认这些，别把之前的建议当已出牌）:/);
  assert.match(text, /第 16 回合 · 我方 打出 坚韧的托雷斯/);
  assert.match(text, /第 16 回合 · 我方 打出 飞龙机动/);
  assert.match(text, /第 16 回合 · 我方 时序幼龙 攻击 钢铁魔像/);
  assert.match(text, /第 17 回合 · 对手 打出 时光领主埃博克/);
  assert.doesNotMatch(text, /投身战争/, text);
  // 防误归因约束（复盘/月记/播报/胜因/认输/同名实体）
  assert.match(text, /写复盘\/月记\/播报只认上面的实际动作记录/);
  assert.match(text, /别把之前的建议当成已出牌/);
  assert.match(text, /同名多张按实体实例区分/);
  assert.match(text, /对手认输就只说结果/);
  assert.match(text, /胜因/);
  // 约束里不能出现「退了」之类改变旧 endText 断言的字（alerts.test 检查输赢文案）
  assert.equal((text.match(/退/g) ?? []).length, 1, '整段只有「没打完就退了」里那一个退');
});

test('尾段全是对手动作时，仍补上本回合我方的出牌/攻击', () => {
  const actions = [
    { seq: 1, turn: 10, who: 'me', kind: 'play', text: '打出 关键牌' },
    { seq: 2, turn: 10, who: 'me', kind: 'attack', text: '时序幼龙 攻击 钢铁魔像' },
    ...Array.from({ length: 12 }, (_, i) => ({
      seq: i + 3, turn: 11, who: 'opponent', kind: 'attack', text: `随从${i} 攻击 英雄`,
    })),
  ];
  const picked = pickEndActions(actions);
  assert.ok(picked.some((a) => a.text === '打出 关键牌'), '最后回合我方出牌不能丢');
  assert.ok(picked.some((a) => a.text === '时序幼龙 攻击 钢铁魔像'), '最后回合我方攻击不能丢');
  assert.ok(picked.some((a) => a.text === '随从11 攻击 英雄'), '尾段对手动作仍在');
  const snap = replayParser().snapshot();
  const text = endText(snap, undefined, actions);
  assert.match(text, /第 10 回合 · 我方 打出 关键牌/);
  assert.match(text, /第 11 回合 · 对手 随从11 攻击 英雄/);
  assert.match(text, /别把之前的建议当成已出牌/);
});

test('正常结束：hearthstone.game.end 事件正文带实际动作；hearthstone_state 最近动作标注非建议', async () => {
  const { world, pushed, dir } = makeWorld();
  try {
    world.onLines(REPLAY_LINES, false);
    await world.chain;
    const end = pushed.find((e) => e.type === 'hearthstone.game.end' && e.kind === 'event');
    assert.ok(end, `应推送 game.end，实际推送: ${pushed.map((e) => e.type).join(',')}`);
    assert.match(end.text, /^<happy, jump>这局赢了/);
    assert.match(end.text, /实际动作记录（只认这些，别把之前的建议当已出牌）:/);
    assert.match(end.text, /第 16 回合 · 我方 打出 坚韧的托雷斯/);
    assert.match(end.text, /第 16 回合 · 我方 打出 飞龙机动/);
    assert.match(end.text, /第 16 回合 · 我方 时序幼龙 攻击 钢铁魔像/);
    assert.match(end.text, /第 17 回合 · 对手 打出 时光领主埃博克/);
    assert.doesNotMatch(end.text, /投身战争/);
    assert.match(end.text, /写复盘\/月记\/播报只认上面的实际动作记录/);
    assert.match(end.text, /对手认输就只说结果/);

    const state = world.tools().find((t) => t.name === 'hearthstone_state');
    const out = await state.handler({}, { role: 'test', log: console });
    const stateText = typeof out === 'string' ? out : out.text;
    assert.match(stateText, /最近动作（实际打出\/攻击，非建议）:/);
    assert.match(stateText, /第 16 回合 · 打出 坚韧的托雷斯/);
    assert.match(stateText, /光环 2 个/);
    assert.doesNotMatch(stateText, /我:[^\n]*奥秘/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('重启补报：initial 补历史暂存的 game.end 正文同样带实际动作与约束', async () => {
  const { world, pushed, dir } = makeWorld();
  try {
    world.onLines(REPLAY_LINES, true);
    await world.chain;
    const pending = world.pendingEnd;
    assert.ok(pending, '补历史路径应暂存待补报的结束事件');
    assert.match(pending.text, /实际动作记录（只认这些，别把之前的建议当已出牌）:/);
    assert.match(pending.text, /第 16 回合 · 我方 打出 坚韧的托雷斯/);
    assert.match(pending.text, /第 16 回合 · 我方 打出 飞龙机动/);
    assert.doesNotMatch(pending.text, /投身战争/);
    assert.match(pending.text, /别把之前的建议当成已出牌/);
    assert.match(pending.text, /对手认输就只说结果/);

    // 让 logIsFresh() 通过：指向刚写的临时文件，再触发补报
    const freshLog = join(dir, 'Power.log');
    writeFileSync(freshLog, 'x');
    world.status = { ...world.status, path: freshLog };
    world.flushPendingEnd();
    await world.chain;
    const late = pushed.find((e) => e.type === 'hearthstone.game.end' && String(e.senderKey ?? '').endsWith(':late'));
    assert.ok(late, '重启补报应推 :late 的 game.end');
    assert.match(late.text, /我刚重新连上日志,补一句:.*这局赢了/);
    assert.match(late.text, /实际动作记录（只认这些，别把之前的建议当已出牌）:/);
    assert.doesNotMatch(late.text, /投身战争/);
    assert.match(late.text, /别把之前的建议当成已出牌/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ENV_PROMPT：复盘/月记/播报只认动作记录，不把建议当实际打出，认输不编胜因', () => {
  const env = readFileSync(new URL('../ENV_PROMPT.md', import.meta.url), 'utf8');
  assert.match(env, /写复盘、月记、播报或谈胜因只认动作记录/);
  assert.match(env, /hearthstone_state` 的最近动作/);
  assert.match(env, /hearthstone\.game\.end` 附带动作/);
  assert.match(env, /hearthstone_last_game/);
  assert.match(env, /不把上一句建议或以卡牌名推断的牌当成实际打出/);
  assert.match(env, /同名多张按实体实例区分/);
  assert.match(env, /对手认输时没有动作依据不编关键牌或胜因/);
  assert.match(env, /hearthstone\.game\.end`（不许沉默，赢局把 `<happy, jump>` 放句首；正文附带本局实际动作记录/);
});
