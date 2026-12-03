import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import definition from '../src/index.ts';

function fakeContext(dir) {
  const cfg = {
    ...definition.defaults(),
    mode: 'normal',
  };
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
  };
}

test('HearthstoneWorld: 战棋同回合招募快照跨轮询去重与无变化抑制', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-bg-dedup-'));
  try {
    const world = definition.create(fakeContext(dir));
    const deferred = [];
    world.host = {
      pushEvent: async () => ({}),
      pushDeferred: (spec, opts) => deferred.push({ spec, opts }),
    };
    world.log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

    // 1. 开局进入战棋第 1 回合招募
    world.onLines([
      'D 19:12:07.5885666 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:12:07.5885666 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
      'D 19:12:07.5885666 GameState.DebugPrintGame() - FormatType=FT_WILD',
      'D 19:12:07.5885666 GameState.DebugPrintGame() - PlayerID=2, PlayerName=测试玩家#1234',
      'D 19:12:07.5885666 GameState.DebugPrintGame() - PlayerID=10, PlayerName=鲍勃',
      'D 19:12:07.5885666 GameState.DebugPrintPower() -     GameEntity EntityID=1',
      'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=144115211015832391 lo=99101792]',
      'D 19:12:07.5885666 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
      'D 19:12:07.7000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=85 CardID=TB_BaconShop_HERO_72',
      'D 19:12:07.7000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=HERO',
      'D 19:12:07.7000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=HERO_ENTITY value=85',
      'D 19:12:21.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=85 tag=ZONE value=PLAY',
      'D 19:13:18.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
      'D 19:13:18.1000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=BOARD_VISUAL_STATE value=1',
      'D 19:13:18.2000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=STEP value=MAIN_ACTION',
      'D 19:13:19.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=RESOURCES value=3',
    ]);

    const recruitsAfterInit = deferred.filter((d) => d.spec.type === 'hearthstone.bg.recruit');
    assert.equal(recruitsAfterInit.length, 1, '第 1 回合开局应只入队 1 条 recruit');

    // 2. 连续 10 次独立轮询（买/刷新/资源抖动）未消费前，应继续合并在同一条待渲染占位里
    for (let k = 1; k <= 10; k++) {
      world.onLines([
        `D 19:13:${20 + k}.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=RESOURCES_USED value=${k % 3}`,
      ]);
    }
    const recruitsBeforeRender = deferred.filter((d) => d.spec.type === 'hearthstone.bg.recruit');
    assert.equal(recruitsBeforeRender.length, 1, '尚未 render() 时跨轮询重复触发不得堆叠多条 recruit');

    // 3. 首次 render() 吐出最新状态并清空 pending
    const rendered1 = recruitsBeforeRender[0].spec.render();
    assert.ok(rendered1 && rendered1.includes('酒馆战棋 第 1 回合'));

    // 4. 消费完后若再推无可见变化（例如 TEMP_RESOURCES 从 0 变 0 / 未改画面文本的同态更新），再次入队后 render() 应返回 null
    world.onLines([
      'D 19:13:40.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=TEMP_RESOURCES value=0',
    ]);
    const recruitsAfterNoop = deferred.filter((d) => d.spec.type === 'hearthstone.bg.recruit');
    assert.equal(recruitsAfterNoop.length, 2);
    assert.equal(recruitsAfterNoop[1].spec.render(), null, '可见文本无变化时不应重复输出相同快照');

    // 5. 真正花钱导致剩余金币变化后，可再次入队并渲染新快照
    world.onLines([
      'D 19:13:45.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=测试玩家#1234 tag=RESOURCES_USED value=2',
    ]);
    const recruitsAfterChange = deferred.filter((d) => d.spec.type === 'hearthstone.bg.recruit');
    assert.equal(recruitsAfterChange.length, 3);
    const rendered2 = recruitsAfterChange[2].spec.render();
    assert.ok(rendered2 && rendered2.includes('金币 1/3'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
