import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { BattlegroundsEngine } from '../src/bg-engine.ts';
import {
  formatCatalogEntries,
  getCatalogLayerSummary,
  getCatalogMeta,
  getSeasonRules,
  initCardCatalog,
  lookupBgCard,
  lookupBgCardByDbfId,
  lookupCardById,
  lookupConstructedCard,
  searchCardCatalog,
  syncRemoteCardCatalog,
} from '../src/card-catalog.ts';

const DATA_DIR = resolve(import.meta.dirname, '..', 'src', 'data');

afterEach(() => {
  initCardCatalog(null);
});

test('内嵌 4 份瘦身 JSON 校验通过且支持普金卡双向关联', () => {
  const summary = initCardCatalog(null);
  assert.deepEqual(summary.layersLoaded, [1]);
  assert.ok(summary.bgCount >= 4000);
  assert.ok(summary.constructedCount >= 7000);

  const meta = getCatalogMeta();
  assert.equal(meta.schemaVersion, 1);
  assert.equal(meta.locale, 'zhCN');
  for (const entry of [meta.files.battlegrounds, meta.files.constructed, meta.files.seasonRules]) {
    assert.ok(entry?.path && entry?.sha256);
    const raw = readFileSync(join(DATA_DIR, entry.path), 'utf8');
    const actualSha = createHash('sha256').update(raw, 'utf8').digest('hex');
    assert.equal(actualSha, entry.sha256, `${entry.path} sha256 必须与 meta.json 一致`);
  }

  const hooktail = lookupBgCard('BG27_005');
  assert.ok(hooktail);
  assert.equal(hooktail.goldenId, 'BG27_005_G');
  const hooktailGold = lookupBgCard('BG27_005_G');
  assert.ok(hooktailGold);
  assert.equal(hooktailGold.normalId, 'BG27_005');
  assert.equal(hooktailGold.isGolden, true);

  const leeroy = lookupConstructedCard('EX1_116');
  assert.ok(leeroy);
  assert.equal(leeroy.name, '火车王里诺艾');

  // 缺失卡不猜测、不造假
  assert.equal(lookupBgCard('NON_EXISTENT_BG_999'), null);
  assert.equal(lookupCardById('NON_EXISTENT_BG_999', 'battlegrounds'), null);

  // dbfId 反查全局神明 + 传统法术派系标注
  const yshaarj = lookupBgCardByDbfId(132532);
  assert.ok(yshaarj);
  assert.equal(yshaarj.name, '亚煞极');
  const judgement = lookupConstructedCard('BE_154');
  assert.ok(judgement);
  assert.match(formatCatalogEntries([judgement]), /无派系/);
  const holySpell = searchCardCatalog('生而平等', 'constructed', 'constructed', 2)[0];
  assert.ok(holySpell);
  assert.match(formatCatalogEntries([holySpell]), /神圣派系/);

  // 战棋酒馆法术按数据字段区分「本」与「费」：自然祝福(BG28_845)仅带 tier=4，应显示「4本」而非「4费」；鲜血宝石(BG20_GEM)带 cost=0，应显示「0费」
  const bgTavernSpell = lookupBgCard('BG28_845');
  assert.ok(bgTavernSpell);
  const bgSpellLine = formatCatalogEntries([bgTavernSpell]);
  assert.match(bgSpellLine, /4本/, `自然祝福应显示 4本，实际：${bgSpellLine}`);
  assert.doesNotMatch(bgSpellLine, /4费/, `自然祝福不应误标为 4费，实际：${bgSpellLine}`);
  const bloodGem = lookupBgCard('BG20_GEM');
  assert.ok(bloodGem);
  assert.match(formatCatalogEntries([bloodGem]), /0费/);
});

test('倒排检索与高优先级三层覆写（层3 > 层2 > 层1）及外号别名映射', () => {
  const root = mkdtempSync(join(tmpdir(), 'hs-cat-layers-'));
  try {
    // 默认内嵌层外号检索：「铜须」「瑞文」
    const bronzebeard = searchCardCatalog('铜须', 'battlegrounds', 'battlegrounds', 5);
    assert.ok(bronzebeard.some((c) => c.name.includes('布莱恩·铜须')));
    const rivendare = searchCardCatalog('瑞文', 'battlegrounds', 'battlegrounds', 5);
    assert.ok(rivendare.some((c) => c.name.includes('提图斯·瑞文戴尔')));

    // 层 2：热更新缓存包覆写卡文本
    const cacheDir = join(root, 'hearthstone-cards', 'cache');
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(join(cacheDir, 'meta.json'), JSON.stringify({
      schemaVersion: 1,
      hsBuild: 999001,
      locale: 'zhCN',
      updatedAt: '2026-12-03T14:00:00Z',
      bgSeasonTag: 'S13_CACHE_TEST',
      files: {},
    }), 'utf8');
    writeFileSync(join(cacheDir, 'cards_bg.min.json'), JSON.stringify({
      BG27_005: {
        name: '时空船长钩尾',
        type: 'MINION',
        tier: 4,
        tribes: ['龙', '海盗'],
        atk: 2,
        hp: 6,
        text: '层2缓存热更新词条',
      },
    }), 'utf8');

    // 层 3：首日微补丁再覆写同卡，并加外号与首日机制新卡
    const modsDir = join(root, 'hearthstone-cards', 'mods');
    mkdirSync(modsDir, { recursive: true });
    writeFileSync(join(modsDir, 'bg_season_override.json'), JSON.stringify({
      battlegrounds: {
        BG27_005: {
          name: '时空船长钩尾',
          type: 'MINION',
          tier: 4,
          text: '层3首日补丁词条（最高优先级）',
        },
        BG99_DAY1_RELIC: {
          name: '星界测试圣物',
          type: 'BATTLEGROUND_NEW_SEASON_RELIC',
          cost: 2,
          text: '新赛季首日免发版应急词条。',
        },
      },
      aliases: {
        星圣: '星界测试圣物',
      },
    }), 'utf8');

    const summary = initCardCatalog(root);
    assert.deepEqual(summary.layersLoaded, [1, 2, 3]);
    assert.equal(summary.hsBuild, 999001);
    assert.equal(lookupBgCard('BG27_005')?.text, '层3首日补丁词条（最高优先级）');
    assert.equal(lookupBgCard('BG99_DAY1_RELIC')?.name, '星界测试圣物');

    const aliasHits = searchCardCatalog('星圣', 'battlegrounds', 'battlegrounds', 3);
    assert.equal(aliasHits[0]?.cardId, 'BG99_DAY1_RELIC');
    assert.match(formatCatalogEntries(aliasHits), /星界测试圣物/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('换赛季零改核心代码：通过 bg_season_override.json 注入全新赛季 CardType 自动接入槽位与里程碑', () => {
  const root = mkdtempSync(join(tmpdir(), 'hs-cat-zero-code-'));
  try {
    const modsDir = join(root, 'hearthstone-cards', 'mods');
    mkdirSync(modsDir, { recursive: true });
    writeFileSync(join(modsDir, 'bg_season_override.json'), JSON.stringify({
      battlegrounds: {
        BG99_RELIC_01: {
          name: '远古符文匣',
          type: 'BATTLEGROUND_NEW_SEASON_RELIC',
          text: '你的战斗阶段圣盾碎裂后重新激活。',
        },
      },
      seasonRules: {
        seasonId: 'S99_RELICS',
        personalSlotRules: [
          {
            category: 'OTHER',
            matchCardTypes: ['BATTLEGROUND_NEW_SEASON_RELIC'],
            matchZones: ['PLAY', 'SETASIDE'],
            doneTag: 'RELIC_AWAKENED',
            doneStatus: '已觉醒',
            statusTemplate: '充能 {progress}/{total}',
            progressTag: 'RELIC_CHARGE',
            totalTag: 'RELIC_CHARGE_MAX',
          },
        ],
      },
    }), 'utf8');

    initCardCatalog(root);
    assert.equal(getSeasonRules().seasonId, 'S99_RELICS');

    const bg = new BattlegroundsEngine();
    bg.reset('bg-s99');
    bg.feed([
      'D 19:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=5 PlayerID=2 GameAccountId=[hi=1 lo=2]',
      'D 19:00:00.0000000 GameState.DebugPrintPower() -     Player EntityID=6 PlayerID=10 GameAccountId=[hi=0 lo=0]',
      'D 19:00:01.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=GameEntity tag=TURN value=1',
      'D 19:00:02.0000000 GameState.DebugPrintPower() -     FULL_ENTITY - Creating ID=501 CardID=BG99_RELIC_01',
      'D 19:00:02.0000000 GameState.DebugPrintPower() -         tag=CARDTYPE value=BATTLEGROUND_NEW_SEASON_RELIC',
      'D 19:00:02.0000000 GameState.DebugPrintPower() -         tag=CONTROLLER value=2',
      'D 19:00:02.0000000 GameState.DebugPrintPower() -         tag=ZONE value=PLAY',
      'D 19:00:02.0000000 GameState.DebugPrintPower() -         tag=RELIC_CHARGE value=2',
      'D 19:00:02.0000000 GameState.DebugPrintPower() -         tag=RELIC_CHARGE_MAX value=4',
    ]);

    const beforeDone = bg.snapshot().seasonMechanics.personalSlots.find((s) => s.cardId === 'BG99_RELIC_01');
    assert.ok(beforeDone, '新赛季实体无需改代码即纳入 personalSlots');
    assert.equal(beforeDone.name, '远古符文匣');
    assert.equal(beforeDone.statusText, '充能 2/4');

    const evs = bg.feed([
      'D 19:00:10.0000000 GameState.DebugPrintPower() -     TAG_CHANGE Entity=501 tag=RELIC_AWAKENED value=1',
    ]);
    const milestone = evs.find((e) => e.kind === 'mechanic_milestone');
    assert.ok(milestone, '声明 doneTag 后自动触发里程碑推送');
    assert.match(milestone.text, /远古符文匣/);
    assert.equal(bg.snapshot().seasonMechanics.personalSlots[0]?.statusText, '已觉醒');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('syncRemoteCardCatalog：sha256 校验、原子写入与断网/篡改保护', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hs-cat-sync-'));
  try {
    const newBgRaw = JSON.stringify({
      BG_SYNC_01: { name: '同步新牌', type: 'MINION', tier: 5, text: '热更新验证词条' },
    });
    const newConRaw = JSON.stringify({
      EX1_116: { name: '火车王里诺艾', type: 'MINION', cost: 5, cardClass: 'NEUTRAL', atk: 6, hp: 2, text: '同步传统词条' },
    });
    const rulesRaw = readFileSync(join(DATA_DIR, 'bg_season_rules.json'), 'utf8');
    const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');

    const remoteMeta = {
      schemaVersion: 1,
      hsBuild: 999888,
      locale: 'zhCN',
      updatedAt: '2026-12-03T15:00:00Z',
      bgSeasonTag: 'S13_SYNC',
      files: {
        battlegrounds: { path: 'cards_bg.min.json', count: 1, sha256: sha(newBgRaw) },
        constructed: { path: 'cards_constructed.min.json', count: 1, sha256: sha(newConRaw) },
        seasonRules: { path: 'bg_season_rules.json', sha256: sha(rulesRaw) },
      },
    };

    // 1. 被篡改 sha256 的远端文件 -> 拒绝落盘，保留本地状态
    const badFetch = async (url) => {
      const u = String(url);
      if (u.endsWith('meta.json')) return new Response(JSON.stringify(remoteMeta), { status: 200 });
      if (u.endsWith('cards_bg.min.json')) return new Response('{"corrupted":true}', { status: 200 });
      if (u.endsWith('cards_constructed.min.json')) return new Response(newConRaw, { status: 200 });
      return new Response(rulesRaw, { status: 200 });
    };
    const badRes = await syncRemoteCardCatalog({
      dataDir: root,
      remoteMetaUrl: 'https://example.test/cards/meta.json',
      fetchImpl: badFetch,
    });
    assert.equal(badRes.updated, false);
    assert.equal(badRes.reason, 'sha-mismatch');
    assert.equal(existsSync(join(root, 'hearthstone-cards', 'cache', 'meta.json')), false);

    // 2. 断网不抛错
    const netRes = await syncRemoteCardCatalog({
      dataDir: root,
      remoteMetaUrl: 'https://example.test/cards/meta.json',
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    });
    assert.equal(netRes.updated, false);
    assert.equal(netRes.reason, 'network-error');

    // 3. 合法更新 -> 原子写盘并平滑重建内存索引
    const okFetch = async (url) => {
      const u = String(url);
      if (u.endsWith('meta.json')) return new Response(JSON.stringify(remoteMeta), { status: 200 });
      if (u.endsWith('cards_bg.min.json')) return new Response(newBgRaw, { status: 200 });
      if (u.endsWith('cards_constructed.min.json')) return new Response(newConRaw, { status: 200 });
      return new Response(rulesRaw, { status: 200 });
    };
    const okRes = await syncRemoteCardCatalog({
      dataDir: root,
      remoteMetaUrl: 'https://example.test/cards/meta.json',
      fetchImpl: okFetch,
    });
    assert.equal(okRes.updated, true);
    assert.equal(okRes.hsBuild, 999888);
    assert.equal(lookupBgCard('BG_SYNC_01')?.name, '同步新牌');
    assert.deepEqual(getCatalogLayerSummary().layersLoaded, [1, 2]);

    // 4. 同版本再查 -> up-to-date 跳过
    const skipRes = await syncRemoteCardCatalog({
      dataDir: root,
      remoteMetaUrl: 'https://example.test/cards/meta.json',
      fetchImpl: okFetch,
    });
    assert.equal(skipRes.updated, false);
    assert.equal(skipRes.reason, 'up-to-date');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
