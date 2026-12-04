import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import definition from '../src/index.ts';
import { HearthstoneWorld } from '../src/world.ts';
import { findLastCreateGameOffset } from '../src/log-source.ts';
import { GUARDRAIL_TEXT } from '../src/guardrails.ts';

function fakeContext(dir, nowRef) {
  const cfg = definition.defaults();
  cfg.enabled = true;
  return {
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
  };
}

function constructedGameStartLines() {
  return [
    'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 19:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
    'D 19:00:00.0000000 GameState.DebugPrintGame() - FormatType=FT_STANDARD',
    'D 19:00:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=玩家甲#1',
    'D 19:00:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=对手乙#2',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=64 CardID=HERO_08',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CLASS value=MAGE',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=1',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=66 CardID=HERO_01',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CLASS value=WARRIOR',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=MULLIGAN_STATE value=INPUT',
    'D 19:00:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=TURN value=1',
    'D 19:00:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=CURRENT_PLAYER value=1',
    'D 19:00:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STEP value=MAIN_ACTION',
  ];
}

function bgGameStartLines(turnGameVal = 1) {
  return [
    'D 19:12:07.5885666 GameState.DebugPrintPower() - CREATE_GAME',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - FormatType=FT_WILD',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - PlayerID=2, PlayerName=玩家甲#1',
    'D 19:12:07.5885666 GameState.DebugPrintGame() - PlayerID=10, PlayerName=鲍勃',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     GameEntity EntityID=1',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -         tag=BACON_SUBSET_BEAST value=1',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=144115211015832391 lo=99101792]',
    'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=85 CardID=TB_BaconShop_HERO_72',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=HERO_ENTITY value=85',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=RESOURCES value=5',
    `D 19:12:07.6000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=${turnGameVal}`,
    'D 19:12:07.6000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
    'D 19:12:07.6000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
  ];
}

function makeWorldWithSink(dir, nowRef) {
  const world = new HearthstoneWorld(fakeContext(dir, nowRef));
  const pushed = [];
  world.host = {
    log: { info: () => {}, warn: () => {}, error: () => {} },
    pushEvent: async (ev) => {
      pushed.push({ kind: 'event', ...ev });
      return { contextDelivery: 'delivered', cursor: pushed.length };
    },
    pushDeferred: (ev, opts) => {
      const rendered = ev.render();
      pushed.push({ kind: 'deferred', type: ev.type, senderKey: ev.senderKey, trigger: opts.trigger, text: rendered });
      return { cursor: pushed.length };
    },
  };
  return { world, pushed };
}

test('双模式连续切换（传统 → 大厅 → 战棋 → 大厅 → 传统）与跨模式工具软护栏', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-switch-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    const tools = Object.fromEntries(world.tools().map((t) => [t.name, t]));

    // 1. 传统对战开局
    world.onLines(constructedGameStartLines(), false);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
    assert.match((await tools.hs_bg_get_board.handler({})).text, new RegExp(GUARDRAIL_TEXT.bg_tool_in_constructed.slice(0, 12)));
    assert.match((await tools.hearthstone_state.handler({})).text, /法师/);
    assert.equal(pushed.some((e) => e.type === 'hearthstone.game.start' && e.text.includes('【模式切换：传统对战】')), true);

    // 2. 传统对战结束回 IDLE
    world.onLines([
      'D 19:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=PLAYSTATE value=WON',
      'D 19:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=STATE value=COMPLETE',
    ], false);
    await world.chain;
    assert.equal(world.router.state, 'IDLE');
    assert.equal((await tools.hs_bg_get_board.handler({})).text, GUARDRAIL_TEXT.tool_in_idle_or_unsupported);

    // 3. 进入酒馆战棋
    world.onLines(bgGameStartLines(1), false);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_BG');
    assert.equal((await tools.hearthstone_state.handler({})).text, GUARDRAIL_TEXT.constructed_tool_in_bg);
    assert.equal((await tools.hearthstone_advice.handler({})).text, GUARDRAIL_TEXT.constructed_tool_in_bg);
    assert.match((await tools.hs_bg_get_board.handler({})).text, /巴罗夫领主/);

    // 4. 战棋结束回 IDLE，再切回传统对战
    world.onLines([
      'D 19:20:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=PLAYER_LEADERBOARD_PLACE value=2',
      'D 19:20:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=PLAYSTATE value=LOST',
      'D 19:20:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE',
    ], false);
    await world.chain;
    assert.equal(world.router.state, 'IDLE');

    world.onLines(constructedGameStartLines(), false);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('未支持模式锁定 UNSUPPORTED 且只提醒一次；日志停写超 120s 附带 stale_log_prefix', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-unsup-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    const tools = Object.fromEntries(world.tools().map((t) => [t.name, t]));

    world.onLines([
      'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS_DUO',
      'D 19:00:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
    ], false);
    await world.chain;
    assert.equal(world.router.state, 'UNSUPPORTED');
    assert.equal(pushed.filter((e) => e.type === 'hearthstone.router.status').length, 1);
    assert.equal((await tools.hs_bg_get_board.handler({})).text, GUARDRAIL_TEXT.tool_in_idle_or_unsupported);

    // 结束并切回战棋，推进时钟 130 秒检查 stale_log_prefix
    world.onLines(['D 19:02:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE'], false);
    world.onLines(bgGameStartLines(1), false);
    await world.chain;
    nowRef.t += 130_000;
    const boardText = (await tools.hs_bg_get_board.handler({})).text;
    assert.match(boardText, /距离最近一次游戏日志更新已过去 130 秒/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('中途启动冷回放（第 6 回合战棋）：仅推 1 锚点 + 1 最新快照，0 历史刷屏', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-mid-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    const lines = [
      // 前一局已结束
      ...bgGameStartLines(1),
      'D 19:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE',
      // 新一局打到第 6 回合（TURN=11）
      ...bgGameStartLines(11),
    ];
    world.onLines(lines, true);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_BG');
    assert.equal(world.router.context.recovery.recoveryReason, 'MID_GAME_ATTACH');
    assert.equal(pushed.length, 2, `中途启动只允许 1 锚点 + 1 快照，实际 ${pushed.length} 条`);
    const anchor = pushed.find((e) => e.type === 'hearthstone.router.status');
    const snapEv = pushed.find((e) => e.type === 'hearthstone.bg.recruit');
    assert.ok(anchor, '必须有中途接入锚点事件');
    assert.ok(snapEv, '必须有最新回合快照事件');
    assert.match(anchor.text, /中途接入/);
    assert.match(anchor.text, /第 6 回合/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('进程内断线重连与无锚点 DEGRADED 恢复', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-reconn-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    const tools = Object.fromEntries(world.tools().map((t) => [t.name, t]));

    // 1. 截断无 CREATE_GAME 进入 DEGRADED，之后新局自动恢复 FULL
    world.onLines([
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=5',
    ], true);
    await world.chain;
    assert.equal(world.router.context.recovery.syncStatus, 'DEGRADED');
    assert.equal((await tools.hs_bg_get_board.handler({})).text, GUARDRAIL_TEXT.sync_degraded_reply);

    // 2. 正常开局恢复 FULL，注入一条交手记录，然后触发进程内重连
    pushed.length = 0;
    world.onLines(bgGameStartLines(5), false);
    await world.chain;
    assert.equal(world.router.context.recovery.syncStatus, 'FULL');

    world.bg.restoreOpponentHistory({
      巫妖王: { heroName: '巫妖王', lastMetTurn: 2, tavernTier: 2, health: 32, board: [] },
    });

    // 同文件未见结束却再遇 CREATE_GAME（相同英雄 TB_BaconShop_HERO_72）
    nowRef.t += 10_000;
    world.onLines(bgGameStartLines(7), false);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_BG');
    assert.equal(world.router.context.recovery.syncStatus, 'RECOVERED_PARTIAL');
    assert.equal(world.router.context.recovery.recoveryReason, 'IN_PROCESS_RECONNECT');
    assert.match((await tools.hs_bg_get_opponent_history.handler({ hero_name: '巫妖王' })).text, /同步提示.*断线期间战斗记录缺失/);
    assert.match((await tools.hs_bg_get_opponent_history.handler({ hero_name: '巫妖王' })).text, /巫妖王（第 2 回合交战/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('findLastCreateGameOffset：跨块反向检索精准定位最后一个 CREATE_GAME 行首', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-backscan-'));
  try {
    const file = join(dir, 'Power.log');
    const pad = 'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=1 tag=ATK value=1\n'.repeat(1200);
    const first = 'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME\n';
    const second = 'D 19:10:00.0000000 GameState.DebugPrintPower() - CREATE_GAME\n';
    const content = first + pad + second + pad;
    writeFileSync(file, content, 'utf8');
    const size = Buffer.byteLength(content, 'utf8');
    const expectedOffset = Buffer.byteLength(first + pad, 'utf8');
    // 故意传入较小的 chunk（4KB），验证跨多块反向查找准确性
    const got = findLastCreateGameOffset(file, size, 4096);
    assert.equal(got, expectedOffset);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('多局清理行不再误报 DEGRADED；客户端重启重连分场景保留或诚实披露缺失历史', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-client-reconn-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    const tools = Object.fromEntries(world.tools().map((t) => [t.name, t]));

    // 1. 正常对局完成后出现任意清理行（如 TAG_CHANGE ATK/DAMAGE）不得误报 DEGRADED
    world.onLines([
      ...bgGameStartLines(1),
      'D 19:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE',
      'D 19:05:00.5000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=999 tag=ATK value=1',
      'D 19:05:00.6000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=999 tag=ZONE value=GRAVEYARD',
    ], false);
    await world.chain;
    assert.equal(world.router.state, 'IDLE');
    assert.equal(world.router.context.recovery.syncStatus, 'FULL');
    assert.equal(pushed.filter((e) => (e.text ?? '').includes('DEGRADED') || (e.text ?? '').includes('丢失开局锚点')).length, 0);

    // 2. 启动第 2 局并记录交战历史，再模拟切目录重启客户端且同局指纹匹配 -> 保留对手历史
    pushed.length = 0;
    world.onLines(bgGameStartLines(5), false);
    await world.chain;
    world.bg.restoreOpponentHistory({
      凯尔萨斯: { heroName: '凯尔萨斯', lastMetTurn: 3, tavernTier: 3, health: 28, board: [] },
    });

    nowRef.t += 30_000;
    world.router.onLogSwitch(join(dir, 'Hearthstone_2', 'Power.log'));
    world.onLines(bgGameStartLines(11), true);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_BG');
    assert.equal(world.router.context.recovery.syncStatus, 'RECOVERED_PARTIAL');
    assert.equal(world.router.context.recovery.recoveryReason, 'CLIENT_RESTART_RECONNECT');
    const oppHit = (await tools.hs_bg_get_opponent_history.handler({ hero_name: '凯尔萨斯' })).text;
    assert.match(oppHit, /凯尔萨斯（第 3 回合交战/);

    // 3. 无内存历史直接冷启动重启重连（跳过选英雄直接跳到第 6 回合）-> 诚实标注未采集重连前历史
    const { world: worldCold, pushed: pushedCold } = makeWorldWithSink(dir, nowRef);
    const coldTools = Object.fromEntries(worldCold.tools().map((t) => [t.name, t]));
    const skippedHeroLines = [
      'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=1 lo=2]',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=11',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=85 CardID=TB_BaconShop_HERO_72',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=HERO_ENTITY value=85',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    ];
    worldCold.onLines(skippedHeroLines, true);
    await worldCold.chain;
    assert.equal(worldCold.router.state, 'ACTIVE_BG');
    assert.equal(worldCold.router.context.recovery.syncStatus, 'RECOVERED_PARTIAL');
    assert.equal(worldCold.router.context.recovery.recoveryReason, 'CLIENT_RESTART_RECONNECT');
    assert.ok(pushedCold.some((e) => /未采集/.test(e.text)));
    assert.match((await coldTools.hs_bg_get_board.handler({})).text, /重连前历史交战与已出牌记录未采集/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('传统对战 MID_GAME_ATTACH 与已结束对局跳过回 IDLE', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-con-mid-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    // 1. 已结束日志 initial=true 回 IDLE，不推恢复锚点
    const { world: endedWorld, pushed: endedPushed } = makeWorldWithSink(dir, nowRef);
    endedWorld.onLines([
      'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE',
    ], true);
    await endedWorld.chain;
    assert.equal(endedWorld.router.state, 'IDLE');
    assert.equal(endedPushed.filter((e) => e.type === 'hearthstone.router.status').length, 0);

    // 2. 传统对战中途接入 -> ACTIVE_CONSTRUCTED + 1 条 mid_attach 锚点
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    world.onLines([
      'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=67',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=66 CardID=HERO_08',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=67 CardID=HERO_01',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=7',
    ], true);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
    assert.equal(world.router.context.recovery.recoveryReason, 'MID_GAME_ATTACH');
    assert.equal(pushed.filter((e) => e.type === 'hearthstone.router.status').length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P0/P1/P2/DUO 回归：战棋点「这局你来打」不崩且面板不残留传统数据；换模式重开与同英雄重开不误判重连；DUO 迟到 GameType 不误锁战棋', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-p0p1p2-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    const { world, pushed } = makeWorldWithSink(dir, nowRef);
    const ui = world.webUi('zh');

    // 1. P1-1 + P1-2：传统对战未结束 -> 直接开战棋
    world.onLines(constructedGameStartLines(), false);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
    const conStatus = await ui.invoke('main', 'status', []);
    assert.equal(conStatus.status.gameMode, 'constructed');
    assert.ok(conStatus.status.me, '传统对战下 status.me 非空');

    pushed.length = 0;
    nowRef.t += 5_000;
    world.onLines(bgGameStartLines(1), false);
    await world.chain;

    assert.equal(world.router.state, 'ACTIVE_BG');
    assert.equal(world.router.context.recovery.syncStatus, 'FULL', '跨模式切战棋不得误判为重连 RECOVERED_PARTIAL');
    assert.equal(world.router.context.recovery.recoveryReason, 'NONE');
    assert.deepEqual(world.router.context.recovery.historyGaps, []);
    assert.equal(
      pushed.filter((e) => e.type === 'hearthstone.router.status' && /重连/.test(e.text ?? '')).length,
      0,
      '跨模式切换不得推送假重连锚点',
    );

    // P1-2：面板切换到战棋专用状态，清空传统残影
    const bgStatus = await ui.invoke('main', 'status', []);
    assert.equal(bgStatus.status.gameMode, 'battlegrounds');
    assert.equal(bgStatus.status.me, null, '战棋下 status.me 必须清空');
    assert.equal(bgStatus.status.foe, null, '战棋下 status.foe 必须清空');
    assert.equal(bgStatus.advice, null, '战棋下传统 advice 必须为 null');
    assert.ok(bgStatus.status.bg, '战棋下必须输出 status.bg');
    assert.equal(bgStatus.status.bg.heroName, '巴罗夫领主');
    assert.equal(bgStatus.status.bg.hp, 30);

    // 战棋下点「让她看这回合」照常可用
    pushed.length = 0;
    await ui.invoke('main', 'ask', []);
    await world.chain;
    assert.ok(pushed.some((e) => e.type === 'hearthstone.ask' && /酒馆战棋/.test(e.text ?? '')));

    // P0 + P2-2：战棋下点「这局你来打」绝不抛 ReferenceError: host is not defined，且返回禁用原因、不推 handoff
    pushed.length = 0;
    const spRes = await ui.invoke('main', 'selfplay', []);
    assert.equal(spRes.ok, false);
    assert.match(spRes.message ?? '', /不支持代打/);
    assert.equal(pushed.filter((e) => e.type === 'hearthstone.handoff').length, 0);

    // 真实交接结束钩子 onHandoffEnded() 在战棋下正常入队 hearthstone.handoff
    world.onHandoffEnded();
    assert.equal(pushed.filter((e) => e.type === 'hearthstone.handoff').length, 1);

    // 2. P2-1：第 5 回合战棋未写结束 -> 30 分钟内同一英雄重新开启第 1 回合（带 MULLIGAN）
    nowRef.t += 60_000;
    world.onLines([
      'D 19:20:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=9',
    ], false);
    world.bg.restoreOpponentHistory({
      巫妖王: { heroName: '巫妖王', lastMetTurn: 4, tavernTier: 4, health: 25, board: [] },
    });
    assert.equal(Object.keys(world.bg.snapshot().opponentHistory).length, 1);

    pushed.length = 0;
    nowRef.t += 10_000;
    const sameHeroFreshGame = [
      'D 19:25:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:25:00.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
      'D 19:25:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=玩家甲#1',
      'D 19:25:00.0000000 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=144115211015832391 lo=99101792]',
      'D 19:25:00.0000000 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
      'D 19:25:01.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=85 CardID=TB_BaconShop_HERO_72',
      'D 19:25:01.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
      'D 19:25:01.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      'D 19:25:01.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
      'D 19:25:02.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=玩家甲#1 TaskList=1 ChoiceType=MULLIGAN',
      'D 19:25:02.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=巴罗夫领主 id=85 zone=HAND zonePos=1 cardId=TB_BaconShop_HERO_72 player=2]',
      'D 19:25:03.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=玩家甲#1 tag=HERO_ENTITY value=85',
      'D 19:25:03.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=ZONE value=PLAY',
      'D 19:25:04.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
      'D 19:25:04.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
      'D 19:25:04.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    ];
    world.onLines(sameHeroFreshGame, false);
    await world.chain;
    assert.equal(world.router.state, 'ACTIVE_BG');
    assert.equal(world.router.context.recovery.syncStatus, 'FULL', '同英雄重开第 1 回合必须是 FULL，不能沿用上局重连态');
    assert.deepEqual(Object.keys(world.bg.snapshot().opponentHistory), [], '新局不得继承上一局同英雄的对手历史');

    // 3. DUO 迟到 GameType=：TB_BaconShop 在前、260 行后才出现 GT_BATTLEGROUNDS_DUO，不得抢先误判为单人战棋
    world.onLines(['D 19:29:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE'], false);
    const duoLateLines = [
      'D 19:30:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:30:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=10 CardID=TB_BaconShop_HERO_PH',
      ...Array.from({ length: 260 }, () => 'D 19:30:00.0000000 GameState.DebugPrintPower() -         tag=ATK value=0'),
      'D 19:30:00.1000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS_DUO',
    ];
    world.onLines(duoLateLines, false);
    await world.chain;
    assert.equal(world.router.state, 'UNSUPPORTED', '双打模式即使前面出现 TB_BaconShop 也必须锁定 UNSUPPORTED');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ModeRouter 传统对战先手/后手名字绑定不颠倒（含 PowerTaskList 先手名 + 无 PowerTaskList 兜底）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-router-names-'));
  const nowRef = { t: 1_700_000_000_000 };
  try {
    for (const withPtl of [true, false]) {
      const { world } = makeWorldWithSink(dir, nowRef);
      const secondPlayerGame = [
        'D 21:00:34.6800000 GameState.DebugPrintPower() - CREATE_GAME',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     GameEntity EntityID=1',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=TURN value=1',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=64',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=HERO_ENTITY value=66',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=64 CardID=HERO_01',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=CONTROLLER value=1',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=66 CardID=HERO_03',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -         tag=HEALTH value=30',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=CURRENT_PLAYER value=1',
        'D 21:00:34.6800000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=2 tag=FIRST_PLAYER value=1',
        'D 21:00:34.6800000 GameState.DebugPrintGame() - GameType=GT_UNDERGROUND_ARENA',
        'D 21:00:34.6800000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=UNKNOWN HUMAN PLAYER',
        'D 21:00:34.6800000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=本地我方#51151',
        // 起手手牌在 Player 2（且后手至少 4 张）
        'D 21:00:35.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=11 CardID=CS2_029',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=12 CardID=CS2_024',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=13 CardID=GAME_005',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
        'D 21:00:35.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
        ...(withPtl ? [
          'D 21:00:38.0000000 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=对手先手#51434 tag=CURRENT_PLAYER value=1',
          'D 21:00:38.0000000 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=对手先手#51434 tag=FIRST_PLAYER value=1',
        ] : []),
        'D 21:01:03.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
      ];
      world.onLines(secondPlayerGame, false);
      await world.chain;
      assert.equal(world.router.state, 'ACTIVE_CONSTRUCTED');
      assert.equal(world.constructed.snapshot()?.isMyTurn, false, `withPtl=${withPtl}: 对手先手第1回合不能判成我的回合`);

      // 第2回合：轮到本地我方（偶数回合）
      world.onLines([
        'D 21:01:19.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=对手先手#51434 tag=CURRENT_PLAYER value=0',
        'D 21:01:19.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=本地我方#51151 tag=CURRENT_PLAYER value=1',
        'D 21:01:19.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=2',
        'D 21:01:19.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=本地我方#51151 tag=RESOURCES value=1',
        'D 21:01:19.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
      ], false);
      await world.chain;
      assert.equal(world.constructed.snapshot()?.turn, 2);
      assert.equal(world.constructed.snapshot()?.isMyTurn, true, `withPtl=${withPtl}: 第2回合必须是我的回合`);

      // 第3回合：轮回对手（奇数回合）
      world.onLines([
        'D 21:01:25.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=本地我方#51151 tag=CURRENT_PLAYER value=0',
        'D 21:01:25.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=对手先手#51434 tag=CURRENT_PLAYER value=1',
        'D 21:01:25.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=3',
      ], false);
      await world.chain;
      assert.equal(world.constructed.snapshot()?.isMyTurn, false, `withPtl=${withPtl}: 第3回合必须是对手回合`);

      // 本地投降认负，绝不能反报成 won
      world.onLines([
        'D 21:02:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=本地我方#51151 tag=PLAYSTATE value=CONCEDED',
        'D 21:02:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=对手先手#51434 tag=PLAYSTATE value=WON',
        'D 21:02:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=本地我方#51151 tag=PLAYSTATE value=LOST',
        'D 21:02:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE',
      ], false);
      await world.chain;
      assert.equal(world.constructed.snapshot()?.result, 'lost', `withPtl=${withPtl}: 本地投降必须判 lost`);
    }

    // 再验本地先手局（PlayerID=2 且 Entity=3 FIRST_PLAYER=1）
    const { world: wFirst } = makeWorldWithSink(dir, nowRef);
    wFirst.onLines([
      'D 21:05:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     GameEntity EntityID=1',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -         tag=TURN value=1',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     Player EntityID=3 PlayerID=2 GameAccountId=[hi=1 lo=2]',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=3 tag=CURRENT_PLAYER value=1',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=3 tag=FIRST_PLAYER value=1',
      'D 21:05:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
      'D 21:05:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=UNKNOWN HUMAN PLAYER',
      'D 21:05:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=本地我方#51151',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=11 CardID=CS2_029',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=12 CardID=CS2_024',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      'D 21:05:00.0000000 GameState.DebugPrintPower() -         tag=ZONE value=HAND',
      'D 21:05:01.0000000 PowerTaskList.DebugPrintPower() -     TAG_CHANGE Entity=本地我方#51151 tag=CURRENT_PLAYER value=1',
      'D 21:05:02.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
    ], false);
    await wFirst.chain;
    assert.equal(wFirst.constructed.snapshot()?.isMyTurn, true, '本地先手第1回合必须是我的回合');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
