import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCatalogEntries, lookupCardById, searchCardCatalog } from '../src/card-catalog.ts';
import { BattlegroundsEngine, renderBgBoard } from '../src/bg-engine.ts';
import { PowerLogParser } from '../src/parser.ts';
import { advise, briefAdvice, buildModelPrompt, drawShouldYield, renderAdvice } from '../src/advice.ts';

const minion = (o = {}) => ({
  id: 1, name: '', cardId: '', atk: 0, health: 1, maxHealth: 1,
  taunt: false, divineShield: false, frozen: false, stealth: false, windfury: false,
  canAttack: true, cantAttack: false, ...o,
});

const side = (o = {}) => ({
  playerId: 1, isLocal: true, heroClass: '圣骑士', heroName: '乌瑟尔', heroCardId: 'HERO_04',
  health: 30, maxHealth: 30, armor: 0, heroAttack: 0, fatigue: 0,
  mana: 5, manaMax: 5, overload: 0, handCount: 0, handCards: [], coinCount: 0, coinMana: 0,
  deckCount: 20, secrets: 0, auras: 0, minions: [], weapon: null, heroPower: null, playState: 'PLAYING', ...o,
});

const snap = (me, foe, turn = 10) => ({
  startedAt: '', turn, activePlayerId: 1, isMyTurn: true, step: '', ended: false, result: null,
  me, opponent: foe, boardAttack: { mine: 0, theirs: 0 },
});

test('双模式卡库查卡可直接带出所有测试战棋英雄与传统英雄的英雄技能', () => {
  const queries = [
    ['乐队经理精英牛头人酋长', 'battlegrounds'],
    ['挂机的阿凯', 'battlegrounds'],
    ['未来的假日诺兹多姆', 'battlegrounds'],
    ['阿兰娜·逐星', 'battlegrounds'],
    ['阮大师', 'battlegrounds'],
    ['乌瑟尔·光明使者', 'constructed'],
  ];
  for (const [q, activeMode] of queries) {
    const hits = searchCardCatalog(q, 'auto', activeMode, 3);
    assert.ok(hits.length > 0, `应查到 ${q}`);
    const out = formatCatalogEntries([hits[0]]);
    assert.match(out, /英雄技能「[^」]+」\(\d+费\)：.+/, `${q} 应带出完整英雄技能描述: ${out}`);
    assert.doesNotMatch(out, /本地卡库未收录该效果/, `${q} 不应返回未收录`);
  }
  const secretOldGod = lookupCardById('BG_OldGod', 'battlegrounds');
  assert.ok(secretOldGod);
  assert.doesNotMatch(secretOldGod.text, /130610|还剩\s*0\s*个/);
});

test('BG Engine: 选英雄阶段附带全部候选英雄技能；招募阶段显示实时技能描述与部分种族提示', () => {
  const engine = new BattlegroundsEngine();
  engine.reset('bg-hp-test');
  const lines = [
    'D 17:08:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 17:08:00.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS',
    'D 17:08:00.0000000 GameState.DebugPrintGame() - PlayerID=1, PlayerName=测试玩家#1234',
    'D 17:08:00.0000000 GameState.DebugPrintGame() - PlayerID=2, PlayerName=鲍勃',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - GameEntity EntityID=1',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=GAME',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - Player EntityID=3 PlayerID=2 GameAccountId=[hi=0 lo=0]',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=10 CardID=TB_BaconShop_HERO_16',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=11 CardID=BG25_HERO_105',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=12 CardID=TB_BaconShop_HERO_57_SKIN_E',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=13 CardID=BG20_HERO_202',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=HAND',
    'D 17:08:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 17:08:00.0000000 GameState.DebugPrintEntityChoices() - id=1 Player=测试玩家#1234 TaskList=1 ChoiceType=MULLIGAN CountMin=1 CountMax=1',
    'D 17:08:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[0]=[entityName=挂机的阿凯 id=10 zone=HAND zonePos=1 cardId=TB_BaconShop_HERO_16 player=1]',
    'D 17:08:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[1]=[entityName=乐队经理精英牛头人酋长 id=11 zone=HAND zonePos=2 cardId=BG25_HERO_105 player=1]',
    'D 17:08:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[2]=[entityName=未来的假日诺兹多姆 id=12 zone=HAND zonePos=3 cardId=TB_BaconShop_HERO_57_SKIN_E player=1]',
    'D 17:08:00.0000000 GameState.DebugPrintEntityChoices() -   Entities[3]=[entityName=阮大师 id=13 zone=HAND zonePos=4 cardId=BG20_HERO_202 player=1]',
    'D 17:08:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=GameEntity tag=TURN value=1',
  ];
  const events = engine.feed(lines);
  const startEv = events.find((e) => e.kind === 'hero_select');
  assert.ok(startEv, '应产生 hero_select 事件');
  assert.match(startEv.text, /挂机成瘾/);
  assert.match(startEv.text, /签约新人/);
  assert.match(startEv.text, /洞察未来/);
  assert.match(startEv.text, /风暴之力/);

  const partialBoard = {
    matchId: 'm1',
    turn: 1,
    phase: 'RECRUIT',
    availableTribes: ['海盗', '野兽'],
    hero: {
      cardId: 'BG20_HERO_202',
      name: '阮大师',
      heroPowerName: '恶魔猎手训练',
      heroPowerCost: 0,
      heroPowerText: '在14个友方随从攻击后，每回合你购买的第一个随从免费。',
      health: 30,
      armor: 10,
    },
    tavern: { tier: 1, goldCurrent: 3, goldMax: 3, upgradeCost: 5, isFrozen: false },
    board: [],
    hand: [],
    shop: [],
    nextOpponent: null,
    opponentHistory: {},
    seasonMechanics: {
      globalRules: [{ entityId: 9, cardId: 'BG_OldGod', name: '秘密神明', category: 'OTHER', summary: '战斗中友方畸变怪死亡累积进度后唤醒畸变体', textMissing: false }],
      personalSlots: [],
      activeChoice: null,
    },
  };
  const rendered = renderBgBoard(partialBoard, false);
  assert.match(rendered, /技能「恶魔猎手训练」0费：在14个友方随从攻击后/);
  assert.match(rendered, /种族\(仅已读出 2\/5，其余随对局补全\)：海盗、野兽/);
  assert.doesNotMatch(rendered, /130610|还剩0个/);
});

test('Parser: 传统对战英雄技能描述从本地卡库兜底并在完整摘要展示', () => {
  const parser = new PowerLogParser(() => '2026-12-06T16:23:00Z');
  const lines = [
    'D 16:23:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
    'D 16:23:00.0000000 GameState.DebugPrintPower() - GameEntity EntityID=1',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=GAME',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=TURN value=1',
    'D 16:23:00.0000000 GameState.DebugPrintPower() - Player EntityID=2 PlayerID=1 GameAccountId=[hi=1 lo=1]',
    'D 16:23:00.0000000 GameState.DebugPrintPower() - Player EntityID=3 PlayerID=2 GameAccountId=[hi=2 lo=2]',
    'D 16:23:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=4 CardID=HERO_04',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=HEALTH value=30',
    'D 16:23:00.0000000 GameState.DebugPrintPower() - FULL_ENTITY - Creating ID=5 CardID=HERO_04bp',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=CONTROLLER value=1',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=ZONE value=PLAY',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=CARDTYPE value=HERO_POWER',
    'D 16:23:00.0000000 GameState.DebugPrintPower() -     tag=COST value=2',
    'D 16:23:00.0000000 GameState.DebugPrintPower() - TAG_CHANGE Entity=4 tag=MULLIGAN_STATE value=INPUT',
  ];
  parser.feed(lines);
  const s = parser.snapshot();
  assert.ok(s.me.heroPower);
  assert.equal(s.me.heroPower.name, '援军');
  assert.match(s.me.heroPower.note, /白银之手新兵/);
  assert.match(buildModelPrompt(s), /技能「援军」2费/);
  assert.match(renderAdvice(advise(s), s), /技能「援军」2费/);
});

test('传统对战出牌优化: 满手牌防爆牌 & 残牌库防疲劳不推纯抽牌', () => {
  assert.equal(drawShouldYield({ note: '抽三张牌', enemyAttack: 2, myEffectiveHp: 30, handSize: 10, deckCount: 15 }), true);
  assert.equal(drawShouldYield({ note: '抽取两张法术牌', enemyAttack: 2, myEffectiveHp: 30, handSize: 9, deckCount: 15 }), true);
  assert.equal(drawShouldYield({ note: '抽一张牌', enemyAttack: 2, myEffectiveHp: 30, handSize: 5, deckCount: 3 }), true);

  const fullHand = snap(
    side({
      mana: 7, manaMax: 7, handCount: 10, deckCount: 12,
      handCards: [
        { id: 1, cardId: 'BE_154', cost: 3 },  // 谦恭审判(抽3)
        { id: 2, cardId: 'ICC_038', cost: 1 }, // 正义保护者
      ],
    }),
    side({ isLocal: false, minions: [minion({ id: 20, atk: 2, health: 2 })] }),
  );
  const b1 = briefAdvice(fullHand).text;
  assert.match(b1, /正义保护者/);
  assert.doesNotMatch(b1, /按费打:[^\n]*谦恭审判/);
});

test('传统对战出牌优化: 1/1+硬币不抢先烧硬币、光环AOE随从不抢占按费打、空场buff龙让位、avoid生效', () => {
  // 1) 1/1 + 硬币：有正经 1 费随从不烧硬币抢 2 费
  const t1Coin = snap(
    side({
      mana: 1, manaMax: 1, coinCount: 1, coinMana: 1, handCount: 3,
      handCards: [
        { id: 1, cardId: 'ICC_038', cost: 1 },  // 正义保护者
        { id: 2, cardId: 'ETC_COIN1', cost: 0 },
        { id: 3, cardId: 'JAIL_328', cost: 2 },   // 血色斗士 (2/2 亡语)
      ],
    }),
    side({ isLocal: false }),
    1,
  );
  const bCoin = briefAdvice(t1Coin).text;
  assert.match(bCoin, /按费打:正义保护者/);
  assert.doesNotMatch(bCoin, /要打硬币/);

  // 2) 时间流具象(战吼需光环+群伤3) 即使已挂光环，单怪场景不当作「按费打」抢位
  const auraBoard = snap(
    side({
      mana: 6, manaMax: 6, handCount: 3, auras: 1,
      handCards: [
        { id: 1, cardId: 'TIME_019', cost: 4 }, // 时间流具象 3/3 战吼伤害3群
        { id: 2, cardId: 'JAIL_328', cost: 2 },   // 血色斗士
      ],
    }),
    side({ isLocal: false, minions: [minion({ id: 21, atk: 2, health: 2 })] }),
  );
  const bAura = briefAdvice(auraBoard).text;
  assert.match(bAura, /按费打:血色斗士/);
  assert.doesNotMatch(bAura, /按费打:时间流具象/);

  // 3) 空场时群体圣盾/+3/+3随从(诺兹多姆，青铜守护巨龙)让位于同/接近费用正常站场随从
  const emptyBuff = snap(
    side({
      mana: 5, manaMax: 5, handCount: 2,
      handCards: [
        { id: 1, cardId: 'CATA_473', cost: 5 }, // 诺兹多姆 5费4/4
        { id: 2, cardId: 'EDR_258', cost: 5 },  // 坚韧的托雷斯
      ],
    }),
    side({ isLocal: false }),
  );
  const bBuff = briefAdvice(emptyBuff).text;
  assert.match(bBuff, /按费打:坚韧的托雷斯/);

  // 4) avoid 名单在 recommend() 生效
  const avoidTest = snap(
    side({
      mana: 5, manaMax: 5, handCount: 2,
      handCards: [
        { id: 1, cardId: 'EDR_258', cost: 5 },
        { id: 2, cardId: 'JAIL_328', cost: 2 },
      ],
    }),
    side({ isLocal: false }),
  );
  const bAvoid = briefAdvice(avoidTest, { avoid: ['托雷斯'] }).text;
  assert.match(bAvoid, /按费打:血色斗士/);
});
