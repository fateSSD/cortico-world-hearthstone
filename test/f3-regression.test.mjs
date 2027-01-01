import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as settle } from 'node:timers/promises';
import { appendThought, readRecentDiary, readThoughts, thoughtSummary } from '../src/diary.ts';
import { bgCardName, panelAdvice, panelCardName, panelStatus } from '../src/panel.ts';
import { BG_PHASE_EN, panelClass, slotStatusEn, tribeEn } from '../src/i18n.ts';
import { formatModeLabel, parseRankInput } from '../src/progress.ts';
import { ModeRouter } from '../src/mode-router.ts';
import mod from '../src/index.ts';
import panel from '../webui/panel.js';

function makeWorld(dir) {
  const cfg = mod.defaults();
  cfg.autoConfigureLogs = false;
  cfg.diaryDir = dir;
  const world = mod.create({
    id: mod.id, cfg, timezone: 'Asia/Shanghai', botName: 'Coo',
    botDir: dir, packageDir: process.cwd(), dataDir: dir, repoRoot: process.cwd(),
    secret: () => '', storeSecret: () => {}, persist: (p) => Object.assign(cfg, p), restart: async () => {},
  });
  return { world, cfg };
}

function mountPanel(lang, invoke) {
  const nodes = [];
  const timeouts = [];
  const ac = new AbortController();
  const makeNode = (tag) => {
    const cls = new Set();
    const attrs = new Map();
    const kids = [];
    const node = {
      tagName: tag.toUpperCase(),
      dataset: {},
      style: { setProperty() {} },
      value: '',
      children: kids,
      classList: {
        add(...xs) { for (const x of xs) if (x) cls.add(x); },
        remove(...xs) { for (const x of xs) cls.delete(x); },
        toggle(x, force) { const on = force ?? !cls.has(x); on ? cls.add(x) : cls.delete(x); return on; },
        contains(x) { return cls.has(x); },
      },
      get className() { return [...cls].join(' '); },
      set className(v) { cls.clear(); for (const x of String(v).split(/\s+/)) if (x) cls.add(x); },
      append(...xs) { kids.push(...xs); },
      appendChild(x) { kids.push(x); return x; },
      prepend(...xs) { kids.unshift(xs); },
      replaceChildren(...xs) { kids.length = 0; kids.push(...xs); },
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      removeAttribute(k) { attrs.delete(k); },
      addEventListener(type, fn) { this['on_' + type] = fn; },
      dispatchEvent(ev) { this['on_' + ev.type]?.(ev); },
      focus() {},
      closest() { return null; },
      scrollTop: 0,
      ...(tag === 'template' ? { content: { firstElementChild: { tagName: 'SVG' } } } : {}),
    };
    nodes.push(node);
    return node;
  };
  const root = makeNode('div');
  root.ownerDocument = {
    createElement: makeNode,
    createTextNode: (s) => ({ textContent: String(s) }),
    createElementNS: (_ns, tag) => makeNode(tag),
  };
  const timers = {
    timeout(fn, ms) {
      const entry = { fn, ms, disposed: false };
      timeouts.push(entry);
      return { dispose() { entry.disposed = true; } };
    },
    interval(fn, ms) {
      const entry = { fn, ms, disposed: false, kind: 'interval' };
      timeouts.push(entry);
      return { dispose() { entry.disposed = true; } };
    },
  };
  panel.panels.main.mount({ root, language: lang, signal: ac.signal, invoke, ...timers });
  return {
    nodes,
    timeouts,
    all: (cls) => nodes.filter((n) => n.classList.contains(cls)),
    last: (cls) => nodes.findLast((n) => n.classList.contains(cls)),
    dispose: () => ac.abort(),
  };
}

test('安全截断：239 甲接补充平面汉字零 U+FFFD，孤立代理拒写，损坏文件不覆写', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hs-f3-diary-'));
  try {
    const sample = '甲'.repeat(239) + '𠮷末';
    const clipped = thoughtSummary(sample);
    assert.equal(clipped, '甲'.repeat(239) + '…');
    assert.equal(clipped.isWellFormed(), true);
    assert.equal(clipped.includes('\uFFFD'), false);

    const { world } = makeWorld(dir);
    const diaryTool = world.tools().find((t) => t.name === 'hearthstone_diary');
    assert.ok(diaryTool);
    const res = await diaryTool.handler({ text: sample, where: '测试回合' });
    assert.match(res.text, /超过 240/);
    const jsonl = readFileSync(join(dir, '感想.jsonl'), 'utf8');
    assert.equal(jsonl.isWellFormed(), true);
    assert.equal(jsonl.includes('\uFFFD'), false);
    const thoughts = readThoughts(dir, 5);
    assert.equal(thoughts[0].text, '甲'.repeat(239) + '…');
    const mdName = readdirSync(dir).find((f) => f.endsWith('.md'));
    assert.ok(mdName);
    const md = readFileSync(join(dir, mdName), 'utf8');
    assert.equal(md.isWellFormed(), true);
    assert.equal(md.includes('\uFFFD'), false);
    assert.ok(readRecentDiary(dir, 40).isWellFormed());

    const badRes = await diaryTool.handler({ text: '坏\uD842字' });
    assert.match(badRes.text, /不完整字符/);
    assert.equal(readThoughts(dir, 5).length, 1);

    const badDir = mkdtempSync(join(tmpdir(), 'hs-f3-bad-'));
    try {
      const badFile = join(badDir, '感想.jsonl');
      const broken = Buffer.from([0x7b, 0xff, 0xfe, 0x7d]);
      writeFileSync(badFile, broken);
      const out = appendThought(badDir, { at: new Date().toISOString(), text: '新感想' });
      assert.equal(out.ok, false);
      assert.deepEqual(readFileSync(badFile), broken);
      assert.equal(existsSync(badFile), true);
    } finally {
      rmSync(badDir, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('8 条缺失占位仅在显示层替换，不误伤合法问号和自定义名', () => {
  const missing = ['BAR_730', 'BAR_731', 'BAR_732', 'BAR_741', 'BAR_742', 'BAR_746', 'BAR_752', 'BAR_762'];
  const raw = JSON.parse(readFileSync(new URL('../src/data/cards.json', import.meta.url), 'utf8'));
  for (const id of missing) {
    assert.equal(raw.cards[id][0], '???');
    assert.equal(panelCardName(id, '???', false), `名称未提供 (${id})`);
    assert.equal(panelCardName(id, '???', true), `Name unavailable (${id})`);
    assert.equal(panelCardName(id, '自定义?', true), '自定义?');
  }
  assert.equal(panelCardName('BCON_004', '变形术：??', false), '变形术：??');
  assert.equal(panelCardName('BCON_004', '变形术：??', true), '变形术：??');
  assert.equal(bgCardName('BAR_999', '未知英雄', true), 'Unknown hero');
  assert.equal(bgCardName('BAR_999', '未知对手', true), 'Unknown opponent');
  assert.equal(bgCardName('BAR_999', '未知随从', true), 'Unknown minion');
  assert.equal(bgCardName('BACON_BLOODGEMBUFF', '鲜血宝石全局加成', true), 'Blood Gem bonus');
  assert.equal(bgCardName('BG34_BlackMarket', '时空扭曲酒馆系统', true), 'Timewarped Tavern');
  assert.equal(bgCardName('BG_OldGod', '全局神明·亚煞极', true), 'Global Old God: 亚煞极');
  assert.equal(bgCardName('BG_OldGod', '秘密神明·亚煞极', true), 'Secret Old God: 亚煞极');
});

test('英文战棋/构筑枚举、诊断与进度纯英文，早到首包无假零值，未支持模式提示正确', async () => {
  assert.equal(panelClass('法师', true), 'Mage');
  assert.equal(tribeEn('野兽'), 'Beast');
  assert.equal(BG_PHASE_EN.RECRUIT, 'Recruit');
  assert.equal(slotStatusEn('身材 4/6 · 进度 2/5'), 'Stats 4/6 · Progress 2/5');
  assert.equal(slotStatusEn('进行中（扭曲币 3）'), 'In progress (3 Timewarped Coins)');
  assert.equal(slotStatusEn('解锁需 11 金币'), 'Unlock for 11 gold');
  assert.equal(formatModeLabel({ gameType: 'GT_RANKED', formatType: 'FT_WILD' }, true), 'Wild Ranked');
  assert.ok(parseRankInput('Diamond 5 2*'));
  assert.ok(parseRankInput('Legend #800'));

  const router = new ModeRouter(() => 200_000);
  router.context.recovery.lastLogAt = 10_000;
  router.context.recovery.syncStatus = 'RECOVERED_PARTIAL';
  router.context.recovery.historyGaps = ['第 3 回合断线期间战斗记录缺失'];
  const header = router.toolHeaderPrefixes(120, true);
  assert.equal(/[\u4e00-\u9fff]/.test(header), false);

  const dir = mkdtempSync(join(tmpdir(), 'hs-f3-world-'));
  try {
    const { world } = makeWorld(dir);
    // 早到残缺 CREATE_GAME 首包：尚无英雄与法力，不应输出假 0 血 / 0/0 水晶或建议
    world.onLines([
      'D 18:00:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 18:00:00.0000000 GameState.DebugPrintGame() - GameType=GT_RANKED',
      'D 18:00:00.0000000 GameState.DebugPrintGame() - FormatType=FT_STANDARD',
    ], false);
    const earlyEn = await world.webUi('en').invoke('main', 'status', []);
    assert.equal(earlyEn.status.gameMode, 'constructed');
    assert.equal(earlyEn.status.me, null);
    assert.equal(earlyEn.status.foe, null);
    assert.equal(earlyEn.status.turn, null);
    assert.equal(earlyEn.advice, null);
    assert.equal(/[\u4e00-\u9fff]/.test(earlyEn.status.note), false);
    assert.equal(/[\u4e00-\u9fff]/.test(earlyEn.status.progress.brief), false);
    assert.equal(/[\u4e00-\u9fff]/.test(earlyEn.status.modeLabel || ''), false);
    assert.equal(panelStatus(world.parser.snapshot(), { phase: 'in-game', path: 'x', note: '' }, {
      mode: 'quiet', speakTurns: false, speakAlerts: false, keepCards: '', voice: 'mine',
    }).me, null);
    assert.equal(panelAdvice(world.parser.snapshot(), ''), null);

    // 未支持模式 selfplay 返回对应语言提示
    world.onLines([
      'D 18:01:00.0000000 GameState.DebugPrintPower() - CREATE_GAME',
      'D 18:01:00.0000000 GameState.DebugPrintGame() - GameType=GT_BATTLEGROUNDS_DUO',
      'D 18:01:00.0000000 GameState.DebugPrintGame() - FormatType=FT_WILD',
    ], false);
    const unsupZh = await world.webUi('zh').invoke('main', 'selfplay', []);
    const unsupEn = await world.webUi('en').invoke('main', 'selfplay', []);
    assert.equal(unsupZh.ok, false);
    assert.match(unsupZh.message, /未支持模式/);
    assert.equal(unsupEn.ok, false);
    assert.match(unsupEn.message, /unsupported mode/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('面板回归：0 张手牌、5s 冷却防轮询解禁、未支持提示、损坏感想标示与超限保稿', async () => {
  let selfPlayCalls = 0;
  let state = {
    status: {
      phase: 'in-game', logFound: true, note: 'Turn 3.', turn: 3, myTurn: true, ended: false,
      gameMode: 'constructed',
      me: { cls: 'Mage', hp: 30, armor: 0, mana: 3, manaMax: 3, hand: 4, deck: 25 },
      foe: { cls: 'Warrior', hp: 30, armor: 0, boardAttack: 0, minions: 0 },
      auto: { mode: 'quiet', speakTurns: false, speakAlerts: false },
      voice: 'mine', hisReady: false,
      thoughts: [{ at: '2027-01-01T12:00:00Z', text: '旧损坏\uFFFD片段' }],
      tracker: {
        inGame: true, gameKey: 'g1', deckSource: 'none', deckName: '', deckMismatch: false,
        oppDeckSource: 'none', oppDeckName: '', oppDeckMismatch: false,
        myRemainingCount: 25, myRemaining: [], myPlayed: [],
        oppClass: 'Warrior', oppDeckCount: 25, oppHandCount: 0, oppRemaining: [], oppPlayed: [], oppHand: [],
        oppSecrets: 0, remainingBurstDamage: 0, remainingBurstCount: 0,
        savedDecks: [], oppSavedDecks: [],
        deckNote: { matchKey: null, referenceId: null, reason: '等待构筑对局' },
      },
    },
    advice: { kind: 'ok', text: 'Play curve', face: null },
  };
  const ui = mountPanel('en', async (method) => {
    if (method === 'status') return state;
    if (method === 'selfplay') { selfPlayCalls += 1; return { ok: true }; }
    return state;
  });
  try {
    await settle();
    assert.match(ui.last('hs-thoughts-text').textContent, /\uFFFD/);
    assert.ok(ui.all('hs-note').some((n) => /Incomplete character/.test(n.textContent)));

    // 切换到对手页签验证合法 0 张手牌显示 0 而非 —
    const oppTab = ui.nodes.find((n) => n.dataset?.tab === 'opp');
    oppTab.dispatchEvent({ type: 'click' });
    assert.match(ui.last('hs-tracker-title').textContent, /hand 0 \/ deck 25/);

    // 5s 冷却期内 2s 轮询与重复点击不得解禁或重发
    const spBtn = ui.last('hs-selfplay-btn');
    const poll = ui.timeouts.find((t) => t.kind === 'interval');
    assert.ok(poll);
    spBtn.dispatchEvent({ type: 'click' });
    await settle();
    assert.equal(selfPlayCalls, 1);
    assert.equal(spBtn.disabled, true);
    await poll.fn();
    await settle();
    assert.equal(spBtn.disabled, true);
    spBtn.dispatchEvent({ type: 'click' });
    await settle();
    assert.equal(selfPlayCalls, 1);

    // 冷却期内切到未支持模式：按钮禁用且显示未支持提示
    state = { ...state, status: { ...state.status, gameMode: 'unsupported' } };
    await poll.fn();
    await settle();
    assert.equal(spBtn.disabled, true);
    assert.match(ui.last('hs-selfplay-note').textContent, /unsupported mode/i);

    // 冷却结束且回到构筑模式后才恢复可点
    state = { ...state, status: { ...state.status, gameMode: 'constructed' } };
    await poll.fn();
    await settle();
    assert.equal(spBtn.disabled, true);
    const cooldown = ui.timeouts.find((t) => !t.kind && t.ms === 5000);
    assert.ok(cooldown);
    cooldown.fn();
    assert.equal(spBtn.disabled, false);

    // 导入表单卡组名超 60 码元不截断、保稿并禁用提交
    const nameInput = ui.all('hs-input').find((n) => n.placeholder === 'Optional deck name');
    assert.ok(nameInput);
    assert.equal(nameInput.maxLength, undefined);
    const longName = '甲'.repeat(61);
    nameInput.value = longName;
    nameInput.dispatchEvent({ type: 'input' });
    assert.equal(nameInput.value, longName);
    assert.ok(ui.all('hs-form-msg').some((m) => /60 characters/.test(m.textContent)));
    assert.ok(ui.all('hs-mini-btn').some((b) => b.textContent === 'Save & Use' && b.disabled === true));
  } finally {
    ui.dispose();
  }
});
