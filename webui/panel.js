/**
 * 炉石陪打 · 面板（浏览器 bundle，手写，无构建步骤）。
 *
 * 契约：默认导出 { panels: { <id>: { mount(ctx) } } }。宿主用 `import()` 装它，
 * `ctx.root` 是唯一的 DOM 挂载点，`ctx.invoke(method, args)` 打到 world 的 webUi().invoke。
 *
 * 各页只挂载一次，布局交给容器查询，轮询只更新发生变化的内容。
 */

const TEXT = {
  zh: {
    helpTitle: '扩展名旁边那两盏灯怎么看？',
    helpOn: '绿',
    helpOnDesc: '上一次是好的，正常。',
    helpOff: '灰',
    helpOffDesc: '没启用，不是坏了 —— 比如模式调成了「安静」，或者这局已经打完了。不用管。',
    helpErr: '红',
    helpErrDesc: '读不到对局，要去处理。原因和怎么办，鼠标停在灯上能看到。',
    helpWhich: '两盏灯分别是：日志（读得到对局吗）、模式（自动解说还是安静档；安静档仍可能发开局/结算/中途恢复/停写提醒）。',
    turn: (n) => `第 ${n} 回合`,
    myTurn: '轮到己方',
    foeTurn: '对手回合',
    quietHint: '安静档（抑制常规回合与部分告警；开局/结算/中途恢复/停写仍可能提醒）',
    normalHint: '默认自主开口',
    me: '我方生命',
    foe: '对手生命',
    mana: '水晶',
    hand: '手牌',
    deck: '牌库',
    board: '场攻',
    ask: '分析这回合',
    asking: '问一下…',
    sent: '已发送分析请求',
    noGame: '现在没有进行中的对局',
    loadingMatch: '正在读取对局',
    waitingStats: '回合、英雄与水晶数据齐备后可分析',
    nameLimit: '请使用 60 字以内的单行名称。',
    damaged: '检测到不完整字符，请核对原稿。',
    selfPlayUnsupported: '当前为未支持模式，暂不支持代打操作。',
    ended: '这局已经结束',
    watch: '日志在跟进',
    noLog: '没找到对局日志',
    configFail: '日志配置失败',
    needRestart: '等待重启炉石',
    logStalled: '日志已上限停写',
    auto: '自动开口',
    turns: '轮到我时提一句',
    alerts: '关键节点开口',
    fail: '面板连不上服务端',
    empty: '点击上方按钮，查看这回合怎么打。',
    voice: '按谁的思路',
    voiceMine: '桌宠的',
    voiceHis: '你的',
    voiceEmpty: '这边还没数出来 —— 打完一局才会有',
    feedbackTip: '点一下复制邮箱 623263325@qq.com',
    feedbackCopied: '已复制 623263325@qq.com',
    feedbackFail: '复制失败 —— 手动抄一下：623263325@qq.com',
    selfPlayBtn: '这局你来打',
    selfPlayNote: '点击后桌宠会先发起确认，同意后再开始；需先开启「电脑操作」才能代为操作。',
    selfPlayBgNote: '酒馆战棋仅支持实时陪打与局面解读，不支持代打操作。',
    selfPlaySent: '已发起请求 —— 请在气泡中确认',
    selfPlayFail: '没叫到，面板连不上服务端',
    learningOn: '对局学习：开',
    learningOff: '对局学习：暂停',
    learningBtn: '查看学习依据',
    learningClear: '清空学习',
    learningConfirm: '再点一次确认清空',
    learningCleared: '已清空学习记录',
    learningStat: (n, p, st) => `已学 ${n} 局 · 达标偏好 ${p} · 策略 ${st}`,
    bgHero: '英雄',
    bgTier: '酒馆',
    bgCost: (tier, cost) => `${tier}本 (${cost}币)`,
    tribes: '种族：', mechanics: '机制：', revealed: '明牌', shuffled: '洗',
    bgGold: '金币',
    bgBoard: '阵容',
    bgOpp: '下轮',
    bgAskHint: '酒馆战棋仅提供局面解读与建议',
    idleAskHint: '开局后自动启用',
    endedAskHint: '对局已结束，开下一局后恢复',
    thoughts: '近期对局想法',
    thoughtsEmpty: '还没写过，打完一局可能会记一句。',
    feedback: '报 bug / 提需求',
    qqGroup: 'QQ 群 284525159',
    qqGroupTip: '点一下复制群号 284525159',
    qqGroupCopied: '群号已复制',
    qqGroupFail: '复制失败 —— 手动记一下：284525159',
    calibrateBtn: '校准',
    calibrateClose: '收起',
    ladderStandard: '标准',
    ladderWild: '狂野',
    ladderTwist: '幻变',
    rankPlaceholder: '如 钻5 2星 / 传说 #800',
    saveRank: '存段位',
    arenaUnder: '地下(12-3)',
    arenaNormal: '普通(5-2)',
    wins: '胜',
    losses: '负',
    saveArena: '设战绩',
    resetArena: '新开0-0',
    savedOk: '已更新',
    title: '炉石陪打', live: '本局', decks: '卡组', review: '复盘', preferences: '设置',
    trackerTitle: '双边记牌器', manage: '管理代码', stopCode: '停用', removeCode: '删除', confirmCode: '确认删除',
    remaining: '我方剩余', waiting: '等待对局日志', notLive: '本局已结束', unavailable: '此模式不提供构筑记牌',
    estimate: '按代码推算', arenaEstimate: '按选牌推算', publicCards: '仅计已见出牌', known: '只列已知牌',
    countDiff: '张数与日志未对齐', unknown: '等日志确认', noRows: '暂无可核对的牌名',
    manageHelp: '点卡组启用记牌，再点停用。代码跨局保留，请核对当前套牌。对手代码只用于推算。',
    rank: '战绩与校准', study: '对局学习', diagnosis: '日志与反馈', turnStyle: '陪打方式',
    threat: (n, a) => `对手有 ${n} 个随从，合计 ${a} 点场攻。`,
    details: '查看局面建议', logWait: '等待对局', oppGuess: '可能是硬币', drawOdds: '下抽概率',
    myTrackerTitle: '我方记牌器',
    library: {
      title: '我的卡组', add: '登记卡组', edit: '编辑打法', save: '保存笔记', cancel: '撤销修改',
      remove: '删除', confirm: '确认删除卡组和笔记', use: '设为本局参考', stop: '取消参考',
      ref: '本局参考', change: '换卡组', manageLib: '管理卡组库', manual: '本局手选', model: '模型可按需读取', full: '完整打法与参考设置',
      preview: '这里只显示已保存的本局手选笔记。陪打时，模型可按需读取这份参考。', empty: '尚未选择本局参考',
      newGame: '日志无法确认整套牌，每局要手选。', unsaved: '草稿', savedOnly: '保存到本机，不会自动选用或切换记牌器。',
      stale: '记录已变更，请复制草稿后撤销修改并重试。', unbind: '修改代码会停用此套的记牌和本局参考。',
      labels: ['起手留牌', '取胜思路', '对局调整'],
      using: '本局参考 · ', noNote: '未写笔记', name: '卡组名称', code: '卡组代码或分享全文',
      notes: '打法笔记', nameHint: '如 节奏法', codeHint: '粘贴一套含代码的游戏分享文本',
      example: '起手留牌 · 找两费随从\n取胜思路 · 靠铺场抢节奏，留直伤收尾\n对局调整 · 遇快攻先解场，打控制分批铺场',
      saved: '已保存', removed: '已删除',
      retry: '草稿还在，检查后可重试。', limit: '请精简到 1200 字以内', tracker: '切换记牌器',
    },
    oppTrackerTitle: '对手记牌器',
    importDeck: '导代码',
    allRows: n => `展开全部（${n} 项）`, lessRows: '折叠长表',
    deckNamePlaceholder: '可选：给这套牌起个名',
    deckPlaceholder: '粘贴炉石卡组代码(AAE...)或游戏内分享全文',
    doImport: '保存并启用',
    tabMy: '剩余牌库',
    tabMyPlayed: '我方已出',
    tabOpp: '对手已出',
    tabOppDeck: '对手牌库',
    tabHand: '对手手牌',
    noDeckHint: '未启用我方代码',
    noOppDeckHint: '未启用对手代码，只能核对已出和手牌来源。',
    mismatchHint: '已忽略与本局不符或无法核对的代码',
    deckEmpty: '牌库空了',
    noMyPlaysYet: '我方暂未出牌',
    noPlaysYet: '对手暂未出牌',
    deleteDeckTitle: '删除此卡组',
    searchOppDeck: '搜卡组',
    searchingOppDeck: '搜索中…',
    noOppHand: '暂无已知手牌来源',
    secretsCount: (n) => `奥秘 ${n} 个`,
    oppCreated: '衍生',
    oppDraw: '抽',
    heldTurns: (n) => `留${n}回合`,
    burstBadge: (dmg) => `余直伤 ${dmg}`,
    highlanderReady: '宇宙✓',
  },
  en: {
    helpTitle: 'What do the two dots next to the extension name mean?',
    helpOn: 'Green',
    helpOnDesc: 'last time worked. Normal.',
    helpOff: 'Grey',
    helpOffDesc: 'not enabled — that is not a fault. Quiet mode, or the match already ended. Nothing to do.',
    helpErr: 'Red',
    helpErrDesc: 'cannot read the match. Hover the dot for the reason and the fix.',
    helpWhich: 'The two are: log (can it read the match) and mode (full commentary or quiet mode; quiet may still send start/end/recovery/stall notices).',
    turn: (n) => `Turn ${n}`,
    myTurn: 'your turn',
    foeTurn: 'their turn',
    quietHint: 'Quiet (suppresses routine turns/alerts; start/end/recovery/stall notices may still fire)',
    normalHint: 'Speaks up automatically',
    me: 'you',
    foe: 'foe',
    mana: 'mana',
    hand: 'hand',
    deck: 'deck',
    board: 'atk',
    ask: 'Analyze this turn',
    asking: 'Asking…',
    sent: 'Request sent',
    noGame: 'No match in progress',
    loadingMatch: 'Reading match data',
    waitingStats: 'Analysis needs turn, hero and mana data',
    nameLimit: 'Use a single line of up to 60 characters.',
    damaged: 'Incomplete character detected. Check the original text.',
    selfPlayUnsupported: 'Auto-play is unavailable in this unsupported mode.',
    ended: 'Match over',
    watch: 'Watching the log',
    noLog: 'No game log found',
    configFail: 'Log config failed',
    needRestart: 'Restart Hearthstone',
    logStalled: 'Game log truncated',
    auto: 'Speak up automatically',
    turns: 'Say something each turn',
    alerts: 'Speak on key moments',
    fail: 'Panel cannot reach the server',
    empty: 'Hit the button above to hear what to play.',
    voice: 'Whose read',
    voiceMine: 'Companion',
    voiceHis: 'Yours',
    voiceEmpty: 'Nothing counted yet — it needs one finished match',
    feedbackTip: 'Click to copy 623263325@qq.com',
    feedbackCopied: 'Copied 623263325@qq.com',
    feedbackFail: 'Copy failed — the address is 623263325@qq.com',
    selfPlayBtn: 'You take this one',
    selfPlayNote: 'The companion will ask in a bubble first — nothing happens until you confirm. Computer use must be enabled to act.',
    selfPlayBgNote: 'Battlegrounds only supports live commentary and board advice — auto-play is disabled.',
    selfPlaySent: 'Request sent — confirm in the bubble',
    selfPlayFail: 'Could not reach the server',
    learningOn: 'Match learning: on',
    learningOff: 'Match learning: paused',
    learningBtn: 'View evidence',
    learningClear: 'Clear learning',
    learningConfirm: 'Click again to clear',
    learningCleared: 'Learning data cleared',
    learningStat: (n, p, st) => `${n} games learned · ${p} preferences · ${st} routes`,
    bgHero: 'Hero',
    bgTier: 'Tier',
    bgCost: (tier, cost) => `${tier} (${cost} gold)`,
    tribes: 'Tribes: ', mechanics: 'Mechanics: ', revealed: 'Revealed', shuffled: 'Shuffled',
    bgGold: 'Gold',
    bgBoard: 'Board',
    bgOpp: 'Next',
    bgAskHint: 'Board advice only in Battlegrounds',
    idleAskHint: 'Enables when a match starts',
    endedAskHint: 'Match ended — resumes next game',
    thoughts: 'Recent match thoughts',
    thoughtsEmpty: 'Nothing yet. A note may be added after a match.',
    feedback: 'Report a bug / ask for a feature',
    qqGroup: 'QQ group 284525159',
    qqGroupTip: 'Click to copy 284525159',
    qqGroupCopied: 'Group number copied',
    qqGroupFail: 'Copy failed — the number is 284525159',
    calibrateBtn: 'Calibrate',
    calibrateClose: 'Hide',
    ladderStandard: 'Standard',
    ladderWild: 'Wild',
    ladderTwist: 'Twist',
    rankPlaceholder: 'e.g. Diamond 5 2* / Legend #800',
    saveRank: 'Save rank',
    arenaUnder: 'Underground (12-3)',
    arenaNormal: 'Arena (5-2)',
    wins: 'W',
    losses: 'L',
    saveArena: 'Set record',
    resetArena: 'New 0-0',
    savedOk: 'Updated',
    title: 'Hearthstone', live: 'Game', decks: 'Decks', review: 'Review', preferences: 'Settings',
    trackerTitle: 'Deck tracker', manage: 'Manage codes', stopCode: 'Disable', removeCode: 'Delete', confirmCode: 'Confirm delete',
    remaining: 'My deck', waiting: 'Waiting for a game log', notLive: 'Game over', unavailable: 'No deck tracking in this mode',
    estimate: 'Estimated from code', arenaEstimate: 'Estimated from picks', publicCards: 'Observed plays only', known: 'Known cards only',
    countDiff: 'Count differs from log', unknown: 'Waiting for log', noRows: 'No known cards',
    manageHelp: 'Click a deck to use or disable it. Codes persist across games. Opponent lists are estimates.',
    rank: 'Rank & calibration', study: 'Learning', diagnosis: 'Log & feedback', turnStyle: 'Commentary',
    threat: (n, a) => `Enemy minions: ${n} · Board attack: ${a}`,
    details: 'Board advice', logWait: 'Waiting', oppGuess: 'Possible Coin', drawOdds: 'Next draw',
    myTrackerTitle: 'My Tracker',
    library: {
      title: 'My decks', add: 'Add deck', edit: 'Edit strategy', save: 'Save notes', cancel: 'Discard edits',
      ref: 'Game notes', change: 'Switch', manageLib: 'Manage decks', manual: 'Hand-picked', model: 'Available on request', full: 'Notes & selection',
      preview: 'Only the saved selection is shown here. The model may request it during play.', empty: 'No notes selected',
      newGame: 'Select again each game. Logs cannot verify your full deck.', unsaved: 'Draft', savedOnly: 'Saves locally. Game selection and tracking are separate.',
      stale: 'The deck changed. Copy your draft and discard edits to reload.', unbind: 'Changing the code disables tracking and game notes for this deck.',
      labels: ['Mulligan', 'Win condition', 'Matchup'],
      remove: 'Delete deck', confirm: 'Confirm delete deck and notes', use: 'Use this game', stop: 'Stop using',
      using: 'In use · ', noNote: 'No notes', name: 'Deck name', code: 'Deck code or export',
      notes: 'Strategy notes', nameHint: 'e.g. Tempo Mage', codeHint: 'Paste one code or game export with a code',
      example: 'Mulligan · Look for a two-drop\nWin condition · Build a board, save burn to finish\nMatchup · Trade vs aggro, stagger threats vs control',
      saved: 'Saved', removed: 'Deleted',
      retry: 'Your draft is still here. Check and retry.', limit: 'Shorten to 1200 characters', tracker: 'Switch tracker',
      reasons: {
        '等待构筑对局': 'Waiting for a constructed game', '本局未选择笔记': 'No notes selected this game',
        '等待确认我方身份和职业': 'Waiting for your side and class', '日志停写，已暂停参考': 'Paused · stale log',
        '这套牌还没有笔记': 'No notes on this deck yet', '本局牌面尚未确认': 'Board cards not confirmed yet',
        '职业尚未识别': 'Hero class not detected yet', '职业与本局不符': 'Deck class does not match this game',
        '赛制与本局不符': 'Deck format does not match this game', '本局已见牌与卡组不符或卡表不全': 'Observed cards conflict with this deck',
      },
    },
    oppTrackerTitle: 'Opp Tracker',
    importDeck: 'Import code',
    allRows: n => `Show all (${n})`, lessRows: 'Collapse list',
    deckNamePlaceholder: 'Optional deck name',
    deckPlaceholder: 'Paste Blizzard deckstring (AAE...) or full deck text',
    doImport: 'Save & Use',
    tabMy: 'Remaining',
    tabMyPlayed: 'My Played',
    tabOpp: 'Opp Played',
    tabOppDeck: 'Opp Deck',
    tabHand: 'Opp Hand',
    noDeckHint: 'No deck code imported (only known seen cards shown)',
    noOppDeckHint: 'No opponent deck code imported',
    mismatchHint: 'Imported deck class mismatches match, ignored',
    deckEmpty: 'Deck empty',
    noMyPlaysYet: 'No plays yet',
    noPlaysYet: 'No opponent plays yet',
    deleteDeckTitle: 'Delete deck',
    searchOppDeck: 'Auto Search',
    searchingOppDeck: 'Searching…',
    noOppHand: 'Empty hand or not in match',
    secretsCount: (n) => `${n} secrets`,
    oppCreated: 'Created',
    oppDraw: 'Draw',
    heldTurns: (n) => `held ${n}T`,
    burstBadge: (dmg) => `${dmg} dmg left`,
    highlanderReady: 'No Dupes',
  },
};

// shortcut: 旧浏览器按码点回退，最低版本支持 Segmenter 后可移除回退。
function clipMessage(value, limit) {
  if (value.length <= limit) return value;
  const parts = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(value) : value;
  let end = 0;
  for (const part of parts) {
    const length = (typeof part === 'string' ? part : part.segment).length;
    if (end + length > limit) break;
    end += length;
  }
  return value.slice(0, end);
}

function text(lang) {
  return lang && String(lang).startsWith('en') ? TEXT.en : TEXT.zh;
}

/**
 * 复制一段文字。
 *
 * 两级：先试 `navigator.clipboard`，不行再用 `execCommand` 兜底。
 * 为什么要有兜底：宿主的 webview 里剪贴板 API 可能因为权限策略被拒，
 * 而 `execCommand('copy')` 在选中文本框时是能用的 —— 这条是给那种情况留的。
 */
async function copyText(doc, text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 落到下面兜底 */ }
  try {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    doc.body.appendChild(ta);
    ta.select();
    const ok = doc.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function el(doc, tag, cls, content) {
  const node = doc.createElement(tag);
  if (cls) node.className = cls;
  if (content !== undefined) node.textContent = content;
  return node;
}

/**
 * 「灯怎么看」。默认折叠。
 *
 * 灯是宿主画在扩展名旁边的，原因只在悬停时出现 —— **没人知道要悬停**。
 * 面板里得有块能查的地方。
 *
 * 颜色一律走宿主的变量（这个文件的规矩是「不写死任何颜色」）：
 * `--ok` / `--ink-dim` / `--danger` 正好是三态。
 */
function lampsHelp(doc, t) {
  const box = el(doc, 'details', 'hs-help');
  box.append(el(doc, 'summary', null, t.helpTitle));

  const ul = el(doc, 'ul');
  for (const [color, k, d] of [
    ['var(--ok)', 'helpOn', 'helpOnDesc'],
    ['var(--ink-dim)', 'helpOff', 'helpOffDesc'],
    ['var(--danger)', 'helpErr', 'helpErrDesc'],
  ]) {
    const li = el(doc, 'li');
    const dot = el(doc, 'span', 'hs-help-dot');
    dot.style.background = color;
    li.append(dot, el(doc, 'b', null, t[k]), doc.createTextNode('　' + t[d]));
    ul.append(li);
  }
  box.append(ul, el(doc, 'p', 'hs-help-which', t.helpWhich));
  return box;
}

// 山湖和书封取自本次设计稿。仅解析扩展内的固定 SVG，用户数据一律使用 textContent。
const icons = {
  star:'M10 3l1.8 6.1L18 11l-6.2 1.9L10 19l-1.9-6.1L2 11l6.1-1.9Z M19 2v5m-2.5-2.5h5M19 16v5m-2.5-2.5h5',
  mark:'M2.5 13l5.2-8 4.8 7 2.8-4.3 6 9.2H3.5M6.5 20.5h12M16.8 1.5v4M14.8 3.5h4',
  clock:'M3 11a9 9 0 1 1 2 7M3 5v6h5M12 7v5l3 2',
  tune:'M3 6h4m5 0h9M3 18h10m5 0h3M7 6a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 18a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  heart:'M12 21l-8-8.5C-2 5 7 0 12 6.5 17 0 26 5 20 12.5z',
  armor:'M4 5l8-3 8 3v6q0 7-8 11-8-4-8-11z',
  mana:'M12 2l8 10-8 10-8-10zM12 2v20M4 12h16',
  cards:'M8 4h12v16H8z M5 6l-3 1 3 14 5-1',
  focus:'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M12 1v5m0 12v5M1 12h5m12 0h5M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  pin:'M6 3h12v18l-6-4-6 4z',
  plus:'M5 12h14M12 5v14',
  swap:'M3 8h17l-4-4M21 16H4l4 4',
  right:'M9 5l7 7-7 7',
  down:'M5 9l7 7 7-7',
  check:'M4 13l5 5L20 6',
  eye:'M1.5 12Q12-4 22.5 12 12 28 1.5 12z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
  trash:'M3 6h18M9 3h6M6 6l1 15h10l1-15M10 10v7m4-7v7'
};
let sceneId = 0;
function landscape(){
 const id = 'hs-sky-' + (++sceneId);
 let r=83;
 const rnd=()=>((r=r*16807%2147483647)/2147483647);
 const many=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
 const trees=(x,y,h)=>`<path transform="translate(${x} ${y}) scale(${h/100})" d="M0 0l-9 24 4-1-12 21 8-3-14 24 10-4-17 29 27-6v16h6V84l24 4-14-27 9 3-13-23 7 2-12-21 4 2Z"/>`;
 return `<svg aria-hidden="true" class="hs-landscape" viewBox="0 0 960 222" preserveAspectRatio="xMaxYMid slice">
 <defs>
 <linearGradient id="${id}" x2="0" y2="1"><stop stop-color="var(--hs-h1)"/><stop offset=".32" stop-color="var(--hs-h2)"/><stop offset=".57" stop-color="var(--hs-h3)"/><stop offset=".76" stop-color="var(--hs-h4)"/><stop offset="1" stop-color="var(--hs-h7)"/></linearGradient>
 <linearGradient id="${id}w" x2="0" y2="1"><stop stop-color="var(--hs-h3)"/><stop offset="1" stop-color="var(--hs-h7)"/></linearGradient>
 <radialGradient id="${id}g"><stop stop-color="var(--hs-sun)" stop-opacity=".65"/><stop offset=".55" stop-color="var(--hs-sun)" stop-opacity=".17"/><stop offset="1" stop-color="var(--hs-sun)" stop-opacity="0"/></radialGradient>
 <linearGradient id="${id}r"><stop stop-color="var(--hs-lav)" stop-opacity="0"/><stop offset="1" stop-color="var(--hs-skytext)"/></linearGradient>
 </defs>
 <path fill="url(#${id})" d="M0 0h960v222H0z"/>
 <circle cx="754" cy="94" r="148" fill="url(#${id}g)"/>
 <g fill="var(--hs-skytext)">${many(102,()=>`<circle cx="${(rnd()*685+274).toFixed(1)}" cy="${(rnd()*102).toFixed(1)}" r="${(rnd()*.85+.26).toFixed(2)}" opacity="${(.2+rnd()*.8).toFixed(1)}"/>`)}
 ${[[565,65],[814,31],[663,77],[898,57],[705,23]].map(([x,y])=>`<path transform="translate(${x},${y})" d="M0-6L1-1 5 0 1 1 0 6-1 1-5 0-1-1Z"/>`).join('')}</g>
 <g stroke="var(--hs-sun)" fill="none"><circle cx="754" cy="94" r="52" opacity=".37" stroke-dasharray="1 4"/><circle cx="754" cy="94" r="70" opacity=".2" stroke-width=".75"/>
 <path opacity=".3" d="M410 122Q670 -46 894 53M505 107Q731 -10 994 30" stroke-dasharray="3 7"/></g>
 <circle cx="754" cy="94" r="36" fill="var(--hs-sun)"/><circle cx="754" cy="94" r="32" fill="none" stroke="var(--hs-skytext)" opacity=".52"/>
 <g fill="var(--hs-skytext)" opacity=".42"><path d="M640 110q83-9 123-4l-63 3 45 1zM778 93l133-5-70 6zM620 97l97-2-22 3zM747 117l126-5-23 4z"/></g>
 <path d="M515 91L651 7" stroke="url(#${id}r)" stroke-width="1.7" transform="rotate(180 583 49)"/><circle cx="515" cy="91" r="2.3" fill="var(--hs-skytext)"/>
 <path d="M305 150L507 98 529 104 600 70 655 119 672 110 718 135 743 129 760 134 829 99 843 104 887 73 925 115 970 95V211H349Z" fill="var(--hs-h7)"/>
 <path d="M600 70l-15 36 18-10 18 17-8-18 42 24zM887 73l-29 33 22-11 8 12 1-14 17 11zM829 99l-46 30 34-11 6 5z" fill="var(--hs-lav)" opacity=".8"/>
 <path d="M300 172L411 129l55-24 34 9 55-30 57 47 27-18 49 30 35-3 25 7 37-10 48-20 31 5 67-53 40 10v119H400Z" fill="var(--hs-h5)" opacity=".87"/>
 <path d="M555 84l6 26 51 21zM639 113l4 17 45 13zM931 69l-17 40-23-1-26 16z" fill="var(--hs-h2)"/>
 <path d="M208 158H960V222H208Z" fill="url(#${id}w)"/>
 <g fill="var(--hs-sun)" opacity=".8">${many(21,i=>`<rect x="${(756+rnd()*42-24-i).toFixed(1)}" y="${159+i*2.5}" width="${(rnd()*32+9).toFixed(1)}" height="1" rx=".5"/>`)}</g>
 <g fill="var(--hs-lav)" opacity=".43">${many(43,()=>`<rect x="${(565+rnd()*360).toFixed(1)}" y="${(158+rnd()*62).toFixed(1)}" width="${(rnd()*66+5).toFixed(1)}" height=".9"/>`)}</g>
 <g fill="var(--hs-h6)"><path d="M0 152L265 111 324 115 380 119 427 94 490 111l82 27 89 16 55 6-85 4-71 13-195 7zM960 92l-63 17-52 30-56 14 67 7 108-3z"/>
 ${many(64,()=>{const x=805+155*rnd(),h=6+(x-805)*rnd()*.24;return trees(x.toFixed(1),(146-(x-805)*.35-h*.6).toFixed(1),h)})}
 ${many(44,()=>{const x=420+239*rnd(),h=9+(662-x)*rnd()*.16;return trees(x.toFixed(1),(167-(662-x)*.25-h*.86).toFixed(1),h)})}</g>
 <g fill="var(--hs-night)"><path d="M0 93L321 131 418 128 447 144 550 165 633 179 673 199 758 222H0zM781 222l67-19 62-28 51-9v56z"/>
 ${many(51,()=>{const x=849+118*rnd(),h=9+(x-849)*rnd()*.68;return trees(x.toFixed(1),(210-(x-849)*.34-h*.8).toFixed(1),h)})}
 ${trees(928,77,132)}${trees(952,38,161)}${trees(899,124,88)}
 ${many(32,()=>{const x=456+198*rnd(),h=17+(655-x)*rnd()*.4;return trees(x.toFixed(1),(199-(655-x)*.26-h*.8).toFixed(1),h)})}
 <path d="M698 185l25 0-4 4h-16zM711 183v-20l-10 20zM713 169l7 14h-7z"/></g></svg>`;
}
function cover(art){
 const [sky,sun,ridge,near]=[['--hs-h2','--hs-sun','--hs-lilac','--hs-h5'],['--hs-sunset','--hs-sun','--hs-gold','--hs-h5'],['--hs-sea','--hs-sun','--hs-green','--hs-h6'],['--hs-h7','--hs-lav','--hs-lilac','--hs-h6']][art%4];
 return `<svg class="hs-cover" viewBox="0 0 108 84" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><path fill="var(${sky})" d="M0 0h108v84H0z"/>
 <g fill="var(${sun})"><circle cx="66" cy="30" r="14"/><path d="M25 13l1 5 6 1-6 1-1 5-1-5-6-1 6-1zM39 9l.8 3 4 1-4 1-.8 3-.8-3-3-1 3-1z"/></g>
 <path fill="var(${ridge})" d="M0 44l32-15 27 21 30-15 21 8v42H0z"/>
 <path fill="var(${near})" d="M0 41q33-2 54 18 36-28 55-13v40H0z"/>
 <path fill="none" stroke="var(${sun})" opacity=".65" stroke-width="1.5" d="M11 60q18-7 48 9 19-15 50-15M32 71h14m15 3h10m-28 5h11"/></svg>`;
}

function artNode(doc, svg) {
  const template = doc.createElement('template');
  template.innerHTML = svg;
  return template.content.firstElementChild;
}

function icon(doc, name) {
  return artNode(doc, `<svg class="hs-icon" aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[name]}"/></svg>`);
}

function control(doc, cls, title, glyph) {
  const b = el(doc, 'button', cls, title);
  b.type = 'button';
  if (glyph) b.prepend(icon(doc, glyph));
  return b;
}

function createDeckLibrary(ctx, invoke, apply, showPage) {
  const doc = ctx.root.ownerDocument;
  const words = text(ctx.language);
  const t = words.library;
  const box = (cls, content) => el(doc, 'div', cls, content);
  const button = (action, label, style = 'hs-link', glyph) => {
    const b = control(doc, style, label, glyph);
    b.dataset.action = action;
    return b;
  };
  const root = box('hs-library');
  const sidebar = box('hs-sidebar');
  const count = el(doc, 'span', 'hs-badge');
  const heading = box('hs-between');
  heading.append(el(doc, 'strong', null, t.title), count);
  const list = box('hs-library-list');
  const add = button('add', t.add, 'hs-add', 'plus');
  const manageCode = button('manage', words.manage, 'hs-link', 'cards');
  sidebar.append(heading, list, add, box('hs-caption', t.newGame), manageCode);

  const editor = box('hs-library-editor');
  const editorHead = box('hs-between');
  const remove = button('delete', t.remove, 'hs-link is-danger', 'trash');
  const title = el(doc, 'strong');
  editorHead.append(title, remove);
  const field = (caption, input) => {
    const label = el(doc, 'label');
    label.append(caption, input);
    return label;
  };
  const name = el(doc, 'input', 'hs-input');
  name.placeholder = t.nameHint;
  const code = el(doc, 'textarea', 'hs-input hs-deck-ta');
  code.placeholder = t.codeHint;
  code.rows = 2;
  code.spellcheck = false;
  const note = el(doc, 'textarea', 'hs-input hs-deck-ta');
  note.rows = 6;
  note.placeholder = t.example;
  const meter = el(doc, 'span', 'hs-library-meter');
  const caption = el(doc, 'span', 'hs-between', t.notes);
  caption.append(meter);
  const tags = box('hs-form-row');
  for (const label of t.labels) tags.append(button('tag', label, 'hs-tag', 'plus'));
  const save = button('save', t.save, 'hs-mini-btn is-primary', 'check');
  const revert = button('cancel', t.cancel);
  const actions = box('hs-between');
  actions.append(revert, save);
  const msg = box('hs-form-msg');
  msg.setAttribute('role', 'status');
  const notice = box('hs-caption');
  const use = button('reference', t.use, 'hs-mini-btn');
  const selection = box('hs-between hs-ref-action');
  const selectionInfo = box('hs-caption');
  selection.append(selectionInfo, use);
  editor.append(editorHead, field(t.name, name), field(t.code, code), caption, tags, note, notice, actions, msg, selection);
  note.setAttribute('aria-label', t.notes);

  const preview = box('hs-preview');
  const previewHead = box('hs-heading', t.model);
  previewHead.prepend(icon(doc, 'eye'));
  const previewText = box('hs-preview-text');
  preview.append(previewHead, previewText, box('hs-caption', t.preview));
  root.append(sidebar, editor, preview);

  const current = box('hs-reference hs-surface');
  const refTitle = box('hs-heading hs-ref-title', t.ref);
  refTitle.prepend(icon(doc, 'pin'));
  const refHeadActions = box('hs-ref-head-actions');
  const addQuick = button('add', t.add, 'hs-link', 'plus');
  const change = button('change', t.manageLib, 'hs-link', 'cards');
  refHeadActions.append(addQuick, change);
  const summary = box('hs-ref-summary');
  const detail = box('hs-ref-detail');
  const fold = button('expand', t.full, 'hs-link hs-fold', 'down');
  const refActions = box('hs-between hs-ref-footer');
  refActions.append(button('change', t.model, 'hs-link', 'eye'), button('stop', t.stop));
  const refMsg = box('hs-form-msg');
  refMsg.setAttribute('role', 'status');
  current.append(refTitle, refHeadActions, summary, fold, detail, refActions, refMsg);

  const drafts = new Map();
  let decks = [];
  let state = {};
  let gameMode = '';
  let selected;
  let draft;
  let pending = false;
  let previewKey = '';
  let bookKey = '';
  let reading = 0;
  const dirty = () => draft && (draft.name !== name.value || draft.code !== code.value || draft.note !== note.value);
  const saved = () => decks.find((d) => d.id === draft?.id);
  const feedback = (message, error = false) => {
    for (const node of [msg, refMsg]) {
      node.textContent = message;
      node.className = `hs-form-msg ${error ? 'is-err' : 'is-ok'}`;
    }
  };
  const badge = (label, active) => el(doc, 'span', `hs-badge${active ? ' is-good' : ''}`, label);
  const coverFor = (deck) => artNode(doc, cover([...(deck.heroClass + deck.name)].reduce((n, c) => n + c.charCodeAt(0), 3)));
  const reason = () => t.reasons?.[state.reason] || state.reason || t.empty;
  const header = (deck) => {
    const row = box('hs-deck-line');
    const info = box('hs-deck-info');
    info.append(el(doc, 'strong', null, deckLabel(deck)), badge(deck.heroClass), badge(t.manual, true));
    row.append(coverFor(deck), info);
    return row;
  };

  function renderNote(value) {
    detail.replaceChildren();
    previewText.replaceChildren();
    summary.replaceChildren();
    const on = Boolean(selected);
    current.classList.toggle('has-selection', on);
    addQuick.hidden = on;
    fold.hidden = detail.hidden = refActions.hidden = !on;
    if (!on) {
      summary.append(
        box('hs-empty-title', reason()),
        ...(state.matchKey ? [box('hs-caption', t.newGame)] : []),
      );
      previewText.append(box('hs-empty-title', reason()));
      return;
    }
    summary.append(header(selected), box('hs-caption', t.newGame));
    previewText.append(header(selected));
    // 任意文本照原样展示，只为可识别的小标题增加层次。
    for (const line of value.split('\n')) {
      const label = t.labels.find((word) => line.startsWith(word) && /^[ ·：:]/.test(line.slice(word.length)));
      const row = box('hs-note-line');
      if (label) row.append(el(doc, 'b', null, label), line.slice(label.length).replace(/^[ ·：:]+/, ''));
      else row.textContent = line;
      if (label === t.labels[2]) row.classList.add('is-tip');
      previewText.append(row.cloneNode(true));
      detail.append(row);
    }
  }

  async function previewSaved() {
    const key = JSON.stringify([state, selected?.revision]);
    if (previewKey === key) return;
    previewKey = key;
    feedback('');
    current.classList.remove('is-expanded');
    fold.setAttribute('aria-expanded', 'false');
    renderNote('…');
    if (!selected) return;
    try {
      const res = await invoke('readDeck', [selected.id]);
      if (ctx.signal.aborted || key !== previewKey) return;
      if (!res?.ok || res.revision !== selected.revision) throw new Error(res?.error || t.stale);
      renderNote(res.note);
    } catch (err) {
      if (key !== previewKey) return;
      renderNote(err.message || words.fail);
      previewKey = '';
    }
  }

  function update() {
    const record = saved();
    const stale = draft?.id && draft.revision !== record?.revision;
    const active = record && record === selected;
    const longName = name.value.trim().length > 60;
    const long = note.value.length > 1200;
    const warning = [longName && words.nameLimit, long && t.limit].filter(Boolean).join(' · ');
    const edited = dirty();
    meter.textContent = `${warning ? warning + ' · ' : edited ? t.unsaved + ' · ' : ''}${note.value.length} / 1200`;
    meter.classList.toggle('is-over', Boolean(warning));
    save.disabled = !draft || Boolean(warning) || !edited || Boolean(stale);
    revert.disabled = !edited && !stale;
    remove.hidden = !record;
    remove.disabled = Boolean(stale);
    title.textContent = draft?.id ? t.edit : t.add;
    notice.textContent = stale ? t.stale : (record && (active || record.active) && code.value !== draft.code) ? t.unbind : t.savedOnly;
    use.textContent = active ? t.stop : t.use;
    use.hidden = !record || !state.matchKey || !record.hasNote;
    use.disabled = !active && (edited || Boolean(stale));
    selectionInfo.textContent = active ? t.manual : !state.matchKey ? reason() : !record?.hasNote ? t.noNote : t.newGame;
    const canSwitchRef = Boolean(state.matchKey) && gameMode !== 'battlegrounds';
    change.replaceChildren(icon(doc, canSwitchRef ? 'swap' : 'cards'), canSwitchRef ? t.change : t.manageLib);
    for (const item of [add, ...list.children]) {
      const id = item.dataset.id || '';
      item.setAttribute('aria-pressed', String(draft?.id === id));
      item.classList.toggle('has-draft', draft?.id === id ? Boolean(edited) : drafts.has(id));
    }
  }

  function remember() {
    if (!draft) return;
    if (dirty()) drafts.set(draft.id, { base: draft, name: name.value, code: code.value, note: note.value });
    else drafts.delete(draft.id);
  }

  async function open(id, focus = false) {
    const ticket = ++reading;
    if (id === undefined && draft) return;
    id ??= selected?.id ?? decks[0]?.id ?? '';
    const cached = drafts.get(id);
    try {
      const base = cached?.base ?? (id ? await invoke('readDeck', [id]) : { id, revision: '', name: '', code: '', note: '' });
      if (ticket !== reading || ctx.signal.aborted) return;
      if (id && !base.ok) throw new Error(base.error || words.fail);
      draft = base;
      name.value = (cached ?? base).name;
      code.value = (cached ?? base).code;
      note.value = (cached ?? base).note;
      remove.textContent = t.remove;
      update();
      if (focus && !root.hidden) name.focus();
    } catch (err) {
      feedback(err.message || words.fail, true);
    }
  }

  editor.addEventListener('input', () => {
    feedback('');
    remove.textContent = t.remove;
    remember();
    update();
  }, { signal: ctx.signal });

  async function click(event) {
    const target = event.target.closest('button[data-action]');
    if (!target || pending || target.disabled) return;
    const { action, id } = target.dataset;
    feedback('');
    if (action === 'manage') return showPage('live', 'manage');
    if (action === 'change') return showPage('decks', selected?.id);
    if (action === 'expand') {
      fold.setAttribute('aria-expanded', String(current.classList.toggle('is-expanded')));
      return;
    }
    if (action === 'add') return showPage('decks', '');
    if (action === 'edit') return open(id);
    if (action === 'cancel') {
      drafts.delete(draft.id);
      return open(saved()?.id ?? '');
    }
    if (action === 'tag') {
      const prefix = note.selectionStart && note.value[note.selectionStart - 1] !== '\n' ? '\n' : '';
      note.setRangeText(prefix + target.textContent + ' · ', note.selectionStart, note.selectionEnd, 'end');
      note.focus();
      note.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    if (action === 'delete' && remove.textContent !== t.confirm) {
      remove.textContent = t.confirm;
      return;
    }

    ++reading;
    pending = true;
    root.inert = true;
    try {
      let res;
      if (action === 'stop' || action === 'reference') {
        const pick = action === 'stop' || selected === saved() ? null : saved();
        res = await invoke('referenceDeck', [pick?.id || '', state.matchKey, pick?.revision || '']);
      } else if (action === 'delete') {
        res = await invoke('deleteDeck', [draft.id, draft.revision]);
      } else if (action === 'save') {
        res = await invoke('saveDeck', [{
          id: draft.id, revision: draft.revision, name: name.value, code: code.value, note: note.value,
        }]);
      }
      if (ctx.signal.aborted) return;
      apply(res);
      if (!res?.ok) throw new Error(res?.error || words.fail);
      if (action === 'save' || action === 'delete') {
        drafts.delete(draft.id);
        feedback(action === 'save' ? t.saved : t.removed);
        await open(action === 'save' ? res.id : decks[0]?.id ?? '');
      }
    } catch (err) {
      feedback(`${err.message || words.fail} ${dirty() ? t.retry : ''}`, true);
    } finally {
      root.inert = pending = false;
    }
  }
  for (const section of [root, current]) section.addEventListener('click', click, { signal: ctx.signal });

  function render(book, mode = '') {
    manageCode.hidden = !book || book.inGame === undefined;
    const key = JSON.stringify([book?.savedDecks, book?.deckNote, mode]);
    if (bookKey === key) {
      if (!previewKey) void previewSaved();
      return;
    }
    bookKey = key;
    gameMode = mode;
    decks = book?.savedDecks || [];
    state = book?.deckNote || {};
    selected = decks.find((d) => d.id === state.referenceId);
    count.textContent = String(decks.length);
    list.replaceChildren();
    for (const d of decks) {
      const item = button('edit', '', 'hs-library-row');
      item.dataset.id = d.id;
      const nameBlock = box('hs-library-name');
      nameBlock.append(el(doc, 'strong', null, deckLabel(d)),
        el(doc, 'span', null, [d.heroClass, d === selected && t.ref, !d.hasNote && t.noNote].filter(Boolean).join(' · ')));
      item.append(coverFor(d), nameBlock, icon(doc, 'right'));
      list.append(item);
    }
    update();
    void previewSaved();
    if (!root.hidden && !draft && !pending) void open();
  }
  return { root, current, render, open };
}

function deckLabel(d) {
  return d.codeTag ? `${d.name} · #${d.codeTag}` : d.name;
}

function mount(ctx) {
  const doc = ctx.root.ownerDocument;
  const t = text(ctx.language);
  let previousGame;
  // 保存等动作可能晚于下一局的轮询返回。保留操作结果，不再展示过期局面。
  const invoke = async (method, args) => {
    const game = previousGame;
    const res = await ctx.invoke(method, args);
    return res?.status && game !== previousGame ? { ...res, status: undefined } : res;
  };
  const wrap = el(doc, 'div', 'hs-panel');
  ctx.root.appendChild(wrap);

  const head = el(doc, 'header', 'hs-head');
  const mark = el(doc, 'span', 'hs-mark');
  mark.append(icon(doc, 'mark'));
  const title = el(doc, 'strong', 'hs-title', t.title);
  const statusChip = el(doc, 'span', 'hs-chip');
  const nav = el(doc, 'nav', 'hs-nav');
  const buttons = {};
  for (const [key, glyph] of [['live', 'focus'], ['decks', 'book'], ['review', 'clock'], ['preferences', 'tune']]) {
    const tab = control(doc, 'hs-nav-btn', t[key], glyph);
    tab.dataset.page = key;
    tab.addEventListener('click', () => showPage(key), { signal: ctx.signal });
    buttons[key] = tab;
    if (key !== 'preferences') nav.append(tab);
  }
  head.append(mark, title, statusChip, nav, buttons.preferences);
  const live = el(doc, 'div', 'hs-page hs-live');
  const hero = el(doc, 'div', 'hs-hero');
  const mode = el(doc, 'div', 'hs-mode');
  const headText = el(doc, 'div', 'hs-head-text');
  const turn = el(doc, 'strong');
  const who = el(doc, 'span');
  headText.append(turn, who);
  const threat = el(doc, 'div', 'hs-threat');
  const threatText = el(doc, 'span');
  threat.append(icon(doc, 'focus'), threatText);
  const library = createDeckLibrary(ctx, invoke, (res) => apply(res), showPage);
  const review = el(doc, 'div', 'hs-page hs-review');
  const preferences = el(doc, 'div', 'hs-page hs-preferences');
  const pages = { live, decks: library.root, review, preferences };
  const banner = el(doc, 'div', 'hs-banner');
  const brief = el(doc, 'strong');
  const back = control(doc, 'hs-link', t.live, 'right');
  back.addEventListener('click', () => showPage('live'), { signal: ctx.signal });
  banner.append(artNode(doc, landscape()), brief, back);
  const errorMsg = el(doc, 'div', 'hs-form-msg is-err');
  errorMsg.setAttribute('role', 'alert');

  // 模式与战绩进度条（可折叠校准）
  const progWrap = el(doc, 'div', 'hs-progress');
  const progBar = el(doc, 'div', 'hs-progress-bar');
  const progBrief = el(doc, 'span', 'hs-progress-brief', '—');
  const calToggle = el(doc, 'button', 'hs-mini-btn', t.calibrateBtn);
  calToggle.type = 'button';
  progBar.append(progBrief, calToggle);

  const calForm = el(doc, 'div', 'hs-prog-form');
  calForm.hidden = true;
  const rankRow = el(doc, 'div', 'hs-form-row');
  const rankFmt = el(doc, 'select', 'hs-input hs-select');
  for (const [val, lbl] of [['standard', t.ladderStandard], ['wild', t.ladderWild], ['twist', t.ladderTwist]]) {
    const opt = el(doc, 'option', null, lbl);
    opt.value = val;
    rankFmt.append(opt);
  }
  const rankInput = el(doc, 'input', 'hs-input hs-rank-input');
  rankInput.type = 'text';
  rankInput.placeholder = t.rankPlaceholder;
  const rankBtn = el(doc, 'button', 'hs-mini-btn is-primary', t.saveRank);
  rankBtn.type = 'button';
  rankRow.append(rankFmt, rankInput, rankBtn);

  const arenaRow = el(doc, 'div', 'hs-form-row');
  const arenaModeSel = el(doc, 'select', 'hs-input hs-select');
  for (const [val, lbl] of [['underground', t.arenaUnder], ['arena', t.arenaNormal]]) {
    const opt = el(doc, 'option', null, lbl);
    opt.value = val;
    arenaModeSel.append(opt);
  }
  const arenaWins = el(doc, 'input', 'hs-input hs-num-input');
  arenaWins.type = 'number';
  arenaWins.min = '0';
  arenaWins.max = '12';
  arenaWins.value = '0';
  const arenaLosses = el(doc, 'input', 'hs-input hs-num-input');
  arenaLosses.type = 'number';
  arenaLosses.min = '0';
  arenaLosses.max = '3';
  arenaLosses.value = '0';
  const arenaSaveBtn = el(doc, 'button', 'hs-mini-btn', t.saveArena);
  arenaSaveBtn.type = 'button';
  const arenaResetBtn = el(doc, 'button', 'hs-mini-btn', t.resetArena);
  arenaResetBtn.type = 'button';
  arenaRow.append(
    arenaModeSel,
    arenaWins, el(doc, 'span', 'hs-form-unit', t.wins),
    arenaLosses, el(doc, 'span', 'hs-form-unit', t.losses),
    arenaSaveBtn, arenaResetBtn,
  );
  const calMsg = el(doc, 'div', 'hs-form-msg');
  calForm.append(rankRow, arenaRow, calMsg);
  progWrap.append(progBar, calForm);

  calToggle.addEventListener('click', () => {
    calForm.hidden = !calForm.hidden;
    calToggle.textContent = calForm.hidden ? t.calibrateBtn : t.calibrateClose;
  }, { signal: ctx.signal });

  const stats = el(doc, 'div', 'hs-stats');

  const button = control(doc, 'hs-ask', t.ask, 'star');
  button.disabled = true;
  const card = el(doc, 'div', 'hs-card');
  const adviceBox = el(doc, 'details', 'hs-advice');
  adviceBox.append(el(doc, 'summary', null, t.details), card);

  const createDeckImporter = (importMethod) => {
    const actions = el(doc, 'div', 'hs-tracker-actions');
    const importBtn = control(doc, 'hs-mini-btn', t.importDeck);
    actions.append(importBtn);
    const bar = el(doc, 'div', 'hs-deck-bar');
    const form = el(doc, 'div', 'hs-deck-form');
    form.hidden = true;
    const nameInput = el(doc, 'input', 'hs-input');
    nameInput.placeholder = t.deckNamePlaceholder;
    const ta = el(doc, 'textarea', 'hs-input hs-deck-ta');
    ta.rows = 3;
    ta.placeholder = t.deckPlaceholder;
    const btns = el(doc, 'div', 'hs-form-row');
    const submitBtn = control(doc, 'hs-mini-btn is-primary', t.doImport);
    const msg = el(doc, 'div', 'hs-form-msg');
    btns.append(submitBtn, msg);
    form.append(nameInput, ta, btns);

    importBtn.addEventListener('click', () => {
      form.hidden = !form.hidden;
      if (!submitBtn.disabled) msg.textContent = '';
      if (!form.hidden) nameInput.focus();
    }, { signal: ctx.signal });

    nameInput.addEventListener('input', () => {
      const long = nameInput.value.trim().length > 60;
      setMsg(msg, long ? t.nameLimit : '', long);
      submitBtn.disabled = long;
    }, { signal: ctx.signal });

    submitBtn.addEventListener('click', async () => {
      submitBtn.disabled = true;
      setMsg(msg, '');
      try {
        const res = await invoke(importMethod, [ta.value, nameInput.value]);
        apply(res);
        if (res && res.ok === false) {
          setMsg(msg, res.error || t.fail, true);
        } else {
          ta.value = '';
          nameInput.value = '';
          form.hidden = true;
        }
      } catch (err) {
        setMsg(msg, err instanceof Error ? err.message : String(err), true);
      } finally {
        submitBtn.disabled = false;
      }
    }, { signal: ctx.signal });

    return { actions, bar, form, importBtn };
  };

  // 两个首屏入口直接打开同一份牌表，分页和代码管理共用本局快照。
  const trackersGrid = el(doc, 'section', 'hs-trackers hs-surface');
  const trackerHead = el(doc, 'div', 'hs-between');
  const trackerTitle = el(doc, 'div', 'hs-heading', t.trackerTitle);
  trackerTitle.prepend(icon(doc, 'cards'));
  const manage = control(doc, 'hs-link', t.manage);
  trackerHead.append(trackerTitle, manage);
  const codes = el(doc, 'div', 'hs-codes');
  const myDeckUi = createDeckImporter('importDeck');
  const oppDeckUi = createDeckImporter('importOppDeck');
  const searchOppBtn = control(doc, 'hs-mini-btn', t.searchOppDeck);
  oppDeckUi.actions.prepend(searchOppBtn);
  function codeSection(title, ui) {
    const row = el(doc, 'div', 'hs-between');
    row.append(el(doc, 'strong', null, title), ui.actions);
    codes.append(row, ui.bar, ui.form);
  }
  codes.append(el(doc, 'div', 'hs-caption', t.manageHelp));
  codeSection(t.myTrackerTitle, myDeckUi);
  codeSection(t.oppTrackerTitle, oppDeckUi);
  const setManage = (open) => {
    codes.hidden = !open;
    manage.setAttribute('aria-expanded', String(open));
  };
  setManage(false);
  manage.addEventListener('click', () => setManage(codes.hidden), { signal: ctx.signal });
  const oppSearchMsg = el(doc, 'div', 'hs-form-msg');
  oppSearchMsg.hidden = true;
  searchOppBtn.addEventListener('click', async () => {
    if (searchOppBtn.disabled) return;
    searching = searchOppBtn.disabled = true;
    searchOppBtn.textContent = t.searchingOppDeck;
    oppSearchMsg.hidden = true;
    try {
      const res = await invoke('searchOppDeck', []);
      apply(res);
      if (res && res.ok === false) {
        oppSearchMsg.hidden = false;
        setMsg(oppSearchMsg, res.error || t.fail, true);
      } else if (res && res.message) {
        oppSearchMsg.hidden = false;
        setMsg(oppSearchMsg, res.message, false);
        ctx.timeout(() => { oppSearchMsg.hidden = true; }, 4500);
      }
    } catch (err) {
      oppSearchMsg.hidden = false;
      setMsg(oppSearchMsg, err instanceof Error ? err.message : String(err), true);
    } finally {
      searchOppBtn.textContent = t.searchOppDeck;
      searching = false;
      searchOppBtn.disabled = !latestTracker?.inGame || !latestTracker.oppClass;
    }
  }, { signal: ctx.signal });

  codes.append(oppSearchMsg);

  const sides = el(doc, 'div', 'hs-sides');
  const myCount = el(doc, 'strong');
  const oppCount = el(doc, 'strong');
  const trackerDetail = el(doc, 'div', 'hs-tracker');
  const tabs = el(doc, 'div', 'hs-tabs');
  const trackerInfo = el(doc, 'div', 'hs-tracker-title');
  const trackerList = el(doc, 'div', 'hs-tracker-list');
  trackerList.tabIndex = 0;
  const expandList = control(doc, 'hs-link hs-more', '');
  const expanded = new Set();
  expandList.addEventListener('click', () => {
    if (expanded.has(activeTab)) expanded.delete(activeTab);
    else expanded.add(activeTab);
    renderCards();
  }, { signal: ctx.signal });
  const matchupRow = el(doc, 'div', 'hs-tracker-matchup');
  const trackerHint = el(doc, 'div', 'hs-tr-hint');
  const groups = { me: ['rem', 'played'], foe: ['opp', 'deck', 'hand'] };
  const tabLabels = { rem: t.tabMy, played: t.tabMyPlayed, opp: t.tabOpp, deck: t.tabOppDeck, hand: t.tabHand };
  let activeTab = 'rem';
  let trackerSig = '';
  for (const [side, keys] of Object.entries(groups)) {
    const mine = side === 'me';
    const sideBtn = control(doc, 'hs-side', mine ? t.remaining : t.tabOpp);
    sideBtn.append(mine ? myCount : oppCount, icon(doc, 'down'));
    sideBtn.dataset.side = side;
    sideBtn.addEventListener('click', () => {
      setManage(false);
      activeTab = activeTab === keys[0] ? '' : keys[0];
      renderCards();
    }, { signal: ctx.signal });
    sides.append(sideBtn);
    for (const key of keys) {
      const b = control(doc, 'hs-tab', tabLabels[key]);
      b.dataset.tab = key;
      b.addEventListener('click', () => {
        activeTab = key;
        renderCards();
      }, { signal: ctx.signal });
      tabs.append(b);
    }
  }
  trackerDetail.append(tabs, trackerInfo, trackerList, expandList, matchupRow);
  trackersGrid.append(trackerHead, sides, trackerHint, codes, trackerDetail);
  const switches = el(doc, 'div', 'hs-switches');

  // 对局学习：可见开关 + 查看依据 + 二次确认清空（仅传统对战本地保存）。
  const learningRow = el(doc, 'div', 'hs-learning');
  const learningToggleBtn = el(doc, 'button', 'hs-mini-btn', '');
  learningToggleBtn.type = 'button';
  const learningEvidenceBtn = el(doc, 'button', 'hs-mini-btn', t.learningBtn);
  learningEvidenceBtn.type = 'button';
  const learningClearBtn = el(doc, 'button', 'hs-mini-btn', t.learningClear);
  learningClearBtn.type = 'button';
  const learningMsg = el(doc, 'span', 'hs-form-msg', '');
  learningRow.append(learningToggleBtn, learningEvidenceBtn, learningClearBtn, learningMsg);

  // 「按谁的思路」单独一行,不进开关组:那三个是「是否自动开口」,
  // 这一行是「站在谁的立场」—— 安静模式下照样有意义。
  const voiceRow = el(doc, 'div', 'hs-voice');

  // 「这局你来打」：按钮只是**发起确认请求**，不是开关。
  // 真正的授权在桌宠那边的气泡问答里 —— 宿主的规矩只认那边的回答。
  const selfPlayRow = el(doc, 'div', 'hs-selfplay');
  const selfPlayBtn = el(doc, 'button', 'hs-selfplay-btn', t.selfPlayBtn);
  selfPlayBtn.type = 'button';
  const selfPlayNote = el(doc, 'div', 'hs-selfplay-note', t.selfPlayNote);
  selfPlayRow.append(selfPlayBtn, selfPlayNote);

  // 感想栏：跨对局的东西，放在「这局怎么样」那一堆下面。
  const thoughtsRow = el(doc, 'div', 'hs-thoughts');

  // 反馈入口放最底下，不打扰上面那块。
  const footer = el(doc, 'div', 'hs-footer');
  // 反馈入口：**点击复制邮箱**，不是 mailto。
  //
  // 原来写成 <a href="mailto:...">，点了没反应 —— 宿主的面板是 webview，
  // 里面没有注册 mailto 的处理器，点了等于点在一块死链接上。
  // 复制到剪贴板这条路在 webview 里是可靠的，而且他粘到哪儿都行。
  const feedback = el(doc, 'button', 'hs-feedback', t.feedback);
  feedback.type = 'button';
  feedback.title = t.feedbackTip;
  feedback.addEventListener('click', async () => {
    const ok = await copyText(doc, '623263325@qq.com');
    feedback.textContent = ok ? t.feedbackCopied : t.feedbackFail;
    feedback.disabled = true;
    ctx.timeout(() => {
      feedback.textContent = t.feedback;
      feedback.disabled = false;
    }, 2200);
  }, { signal: ctx.signal });
  footer.append(feedback);

  /* 群号跟邮箱并排：邮箱适合「写清楚了再发」，群里适合「问一句有人答」。 */
  const group = el(doc, 'button', 'hs-feedback', t.qqGroup);
  group.type = 'button';
  group.title = t.qqGroupTip;
  group.addEventListener('click', async () => {
    const ok = await copyText(doc, '284525159');
    group.textContent = ok ? t.qqGroupCopied : t.qqGroupFail;
    group.disabled = true;
    ctx.timeout(() => {
      group.textContent = t.qqGroup;
      group.disabled = false;
    }, 2200);
  }, { signal: ctx.signal });
  footer.append(group);

  let selfPlayPending = false;
  let selfPlayResult;
  function renderSelfPlay() {
    const blocked = latestGameMode === 'unsupported' ? t.selfPlayUnsupported
      : latestGameMode === 'battlegrounds' ? t.selfPlayBgNote : '';
    selfPlayBtn.disabled = selfPlayPending || Boolean(blocked);
    selfPlayNote.textContent = blocked || selfPlayResult?.message || t.selfPlayNote;
    selfPlayNote.classList.toggle('is-ok', !blocked && selfPlayResult?.ok === true);
    selfPlayNote.classList.toggle('is-bad', !blocked && selfPlayResult?.ok === false);
  }
  selfPlayBtn.addEventListener('click', async () => {
    if (selfPlayBtn.disabled) return;
    selfPlayPending = true;
    renderSelfPlay();
    try {
      const res = await invoke('selfplay', []);
      selfPlayResult = res?.ok === false ? { ok: false, message: res.message || t.selfPlayFail }
        : { ok: true, message: t.selfPlaySent };
    } catch {
      selfPlayResult = { ok: false, message: t.selfPlayFail };
    }
    renderSelfPlay();
    ctx.timeout(() => {
      selfPlayPending = false;
      selfPlayResult = null;
      renderSelfPlay();
    }, 5000);
  }, { signal: ctx.signal });

  /* 灯说明放在最底下 —— 用户是「看到灰点、滚下来找答案」才需要它。 */
  const helpBox = lampsHelp(doc, t);

  const askRow = el(doc, 'div', 'hs-ask-row');
  askRow.append(threat, button);
  const split = el(doc, 'div', 'hs-split');
  split.append(library.current, trackersGrid);
  hero.append(artNode(doc, landscape()), mode, headText, stats);
  live.append(hero, askRow, adviceBox, split);
  const section = (label, ...nodes) => {
    const node = el(doc, 'section', 'hs-surface');
    node.append(el(doc, 'div', 'hs-heading', label), ...nodes);
    return node;
  };
  const evidence = el(doc, 'div', 'hs-evidence');
  const rank = section(t.rank, progWrap);
  const study = section(t.study, learningRow, evidence);
  review.append(rank, study, thoughtsRow);
  const logNote = el(doc, 'div', 'hs-caption');
  preferences.append(section(t.turnStyle, voiceRow, switches, selfPlayRow),
    section(t.diagnosis, logNote, helpBox, footer));
  wrap.append(head, errorMsg, banner, ...Object.values(pages));
  const focusByPage = new Map();
  for (const [key, page] of Object.entries(pages)) {
    page.addEventListener('focusin', (event) => {
      if (event.target.matches('input,textarea,select,[data-tab],.hs-side,.hs-more,.hs-tracker-list')) focusByPage.set(key, event.target);
    }, { signal: ctx.signal });
  }
  wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (!myDeckUi.form.hidden) {
      myDeckUi.form.hidden = true;
      myDeckUi.importBtn.focus();
      event.preventDefault();
    } else if (!oppDeckUi.form.hidden) {
      oppDeckUi.form.hidden = true;
      oppDeckUi.importBtn.focus();
      event.preventDefault();
    } else if (!codes.hidden) {
      setManage(false);
      manage.focus();
      event.preventDefault();
    } else if (!calForm.hidden) {
      calForm.hidden = true;
      calToggle.textContent = t.calibrateBtn;
      calToggle.focus();
      event.preventDefault();
    } else if (adviceBox.open) {
      adviceBox.open = false;
      adviceBox.querySelector('summary')?.focus();
      event.preventDefault();
    } else if (helpBox.open) {
      helpBox.open = false;
      helpBox.querySelector('summary')?.focus();
      event.preventDefault();
    } else if (library.current.classList.contains('is-expanded')) {
      library.current.classList.remove('is-expanded');
      const foldBtn = library.current.querySelector('.hs-fold');
      foldBtn?.setAttribute('aria-expanded', 'false');
      foldBtn?.focus();
      event.preventDefault();
    }
  }, { signal: ctx.signal });
  function showPage(key, target) {
    for (const [id, page] of Object.entries(pages)) {
      page.hidden = id !== key;
      buttons[id].setAttribute('aria-pressed', String(id === key));
    }
    banner.hidden = key === 'live';
    if (key === 'decks') void library.open(target, target === '');
    if (key === 'live' && target === 'manage') {
      setManage(true);
      manage.focus();
    } else if (target === undefined) {
      focusByPage.get(key)?.focus({ preventScroll: true });
    }
  }
  showPage('live');

  let busy = false;
  let lastKey = '';
  let latestGameMode = 'idle';
  let latestTracker = null;
  let searching = false;
  let myDeckBarSig = '';
  let oppDeckBarSig = '';

  const setMsg = (node, msg, isErr = false) => {
    node.textContent = msg || '';
    node.className = `hs-form-msg${isErr ? ' is-err' : msg ? ' is-ok' : ''}`;
  };

  rankBtn.addEventListener('click', async () => {
    rankBtn.disabled = true;
    setMsg(calMsg, '');
    try {
      const res = await invoke('setRank', [rankFmt.value, rankInput.value]);
      apply(res);
      if (res && res.ok === false) setMsg(calMsg, res.error || t.fail, true);
      else setMsg(calMsg, t.savedOk);
    } catch (err) {
      setMsg(calMsg, err instanceof Error ? err.message : String(err), true);
    } finally {
      rankBtn.disabled = false;
    }
  }, { signal: ctx.signal });

  arenaSaveBtn.addEventListener('click', async () => {
    arenaSaveBtn.disabled = true;
    setMsg(calMsg, '');
    try {
      const res = await invoke('setArena', [Number(arenaWins.value) || 0, Number(arenaLosses.value) || 0, arenaModeSel.value]);
      apply(res);
      setMsg(calMsg, t.savedOk);
    } catch (err) {
      setMsg(calMsg, err instanceof Error ? err.message : String(err), true);
    } finally {
      arenaSaveBtn.disabled = false;
    }
  }, { signal: ctx.signal });

  arenaResetBtn.addEventListener('click', async () => {
    arenaResetBtn.disabled = true;
    setMsg(calMsg, '');
    try {
      const res = await invoke('resetArena', [arenaModeSel.value]);
      arenaWins.value = '0';
      arenaLosses.value = '0';
      apply(res);
      setMsg(calMsg, t.savedOk);
    } catch (err) {
      setMsg(calMsg, err instanceof Error ? err.message : String(err), true);
    } finally {
      arenaResetBtn.disabled = false;
    }
  }, { signal: ctx.signal });

  const chip = (state) => {
    statusChip.dataset.state = state;
  };

  const cell = (label, value, glyph, armor) => {
    const box = el(doc, 'div', 'hs-cell');
    const stat = el(doc, 'span', 'hs-cell-value', value);
    if (glyph) stat.prepend(icon(doc, glyph));
    if (armor) {
      const shield = el(doc, 'small', null, armor);
      shield.prepend(icon(doc, 'armor'));
      stat.append(shield);
    }
    box.append(el(doc, 'span', 'hs-cell-label', label), stat);
    return box;
  };

  const renderStats = (status) => {
    stats.replaceChildren();
    stats.classList.toggle('is-bg', Boolean(status.bg));
    threat.classList.remove('is-danger', 'is-muted');
    if (status.bg) {
      threat.hidden = false;
      threatText.textContent = t.bgAskHint;
      threat.classList.add('is-muted');
      const bg = status.bg;
      const hpText = bg.phase === 'HERO_SELECT' && !bg.hp ? '—' : bg.armor ? `${bg.hp}+${bg.armor}` : String(bg.hp);
      stats.append(
        cell(bg.heroName || t.bgHero, hpText),
        cell(t.bgTier, t.bgCost(bg.tier, bg.upgradeCost)),
        cell(t.bgGold, `${bg.goldCurrent}/${bg.goldMax}`),
        cell(t.bgBoard, `${bg.boardCount}/7`),
      );
      if (bg.nextOpponent) {
        stats.append(cell(t.bgOpp, bg.nextOpponent));
      }
      const metaBits = [
        bg.tribes?.length ? t.tribes + bg.tribes.join(' · ') : '',
        bg.boardSummary,
        bg.mechanics?.length ? t.mechanics + bg.mechanics.join(' · ') : '',
        bg.syncWarning || '',
        status.stalledReason || '',
      ].filter(Boolean);
      if (metaBits.length) {
        stats.append(el(doc, 'div', 'hs-note hs-note-full', metaBits.join(' | ')));
      }
      return;
    }
    if (!status.me || !status.foe) {
      threat.hidden = false;
      threatText.textContent = status.ended ? t.endedAskHint : status.gameMode === 'constructed' ? t.waitingStats : t.idleAskHint;
      threat.classList.add('is-muted');
      const msg = status.gameMode === 'unsupported'
        ? [t.unavailable, status.stalledReason, status.configProblem].filter(Boolean).join('\n')
        : status.stalledReason
          ? status.stalledReason
          : (status.phase === 'no-log' || status.configProblem || status.waitingRestart) && (status.note || status.configProblem)
            ? (status.note || status.configProblem)
            : (status.note || '');
      if (msg && msg !== turn.textContent) {
        stats.append(el(doc, 'div', 'hs-note hs-note-full', msg));
      }
      return;
    }
    const me = status.me;
    const foe = status.foe;
    threat.hidden = false;
    threatText.textContent = status.ended ? t.endedAskHint : me.mana == null ? t.waitingStats : t.threat(foe.minions, foe.boardAttack);
    threat.classList.toggle('is-danger', !status.ended && foe.boardAttack >= me.hp + me.armor);
    threat.classList.toggle('is-muted', Boolean(status.ended));
    stats.append(
      cell(t.me, me.hp, 'heart', me.armor),
      cell(t.foe, foe.hp, 'heart', foe.armor),
      cell(t.mana, me.mana == null ? '—' : `${me.mana}/${me.manaMax}`, 'mana'),
      cell(t.hand, me.hand, 'cards'),
    );
    if (status.stalledReason) {
      stats.append(el(doc, 'div', 'hs-note hs-note-full', status.stalledReason));
    }
  };

  const renderHead = (status) => {
    const active = status.turn !== null;
    const vs = status.me?.cls && status.foe?.cls ? [status.me.cls, status.foe.cls].join('  /  ') : '';
    const missingFile = status.logFound === false
      || (status.logFound === undefined && status.phase === 'no-log' && !status.configProblem && !status.waitingRestart);
    const idleTitle = missingFile
      ? t.noLog
      : status.configProblem
        ? t.configFail
        : status.waitingRestart
          ? t.needRestart
          : status.stalledReason
            ? t.logStalled
            : t.noGame;
    const idleLabel = missingFile
      ? t.noLog
      : status.configProblem
        ? t.configFail
        : status.waitingRestart
          ? t.needRestart
          : status.stalledReason
            ? t.logStalled
            : t.logWait;
    const label = status.modeLabel || (active ? t.live : idleLabel);
    const headline = active ? t.turn(status.turn)
      : status.gameMode === 'constructed' ? t.loadingMatch : status.gameMode === 'unsupported' ? label : idleTitle;
    const modeParts = [];
    if (label && label !== headline && (active || status.gameMode === 'unsupported' || Boolean(status.modeLabel))) {
      modeParts.push(label);
    }
    if (vs) modeParts.push(vs);
    const modeLine = modeParts.join('　·　');
    mode.textContent = modeLine;
    mode.hidden = !modeLine;
    turn.textContent = headline;
    who.textContent = !active ? '' : status.ended ? t.ended : status.bg?.phaseLabel || status.bg?.phaseZh || (status.myTurn ? t.myTurn : t.foeTurn);
    chip(!active || status.ended ? 'off' : status.myTurn ? 'on' : 'idle');
    const hasAlert = Boolean(status.stalledReason || status.configProblem || status.waitingRestart || missingFile);
    statusChip.textContent = status.stalledReason
      ? t.logStalled
      : status.configProblem
        ? t.configFail
        : status.waitingRestart
          ? t.needRestart
          : missingFile
            ? t.noLog
            : label;
    statusChip.dataset.alert = hasAlert ? '1' : '0';
    // 正常对局时模式已放在横幅中，顶栏状态胶囊仅在异常/告警时显现，避免重复标题。
    statusChip.hidden = !hasAlert;
    brief.textContent = [turn.textContent, who.textContent, status.me?.mana != null && t.mana + ' ' + status.me.mana + ' / ' + status.me.manaMax].filter(Boolean).join('  ·  ');

    // 诊断区：停写原因优先、保留正常回合文案、单独去重展示 configProblem，绝不被回合文案覆盖。
    const diagParts = [];
    const pushDiag = (raw) => {
      const val = String(raw || '').trim();
      if (!val) return;
      if (diagParts.some((p) => p.includes(val))) return;
      for (let i = diagParts.length - 1; i >= 0; i -= 1) {
        if (val.includes(diagParts[i])) diagParts.splice(i, 1);
      }
      diagParts.push(val);
    };
    if (status.stalledReason) pushDiag(status.stalledReason);
    pushDiag(status.note || label);
    if (status.configProblem) pushDiag(status.configProblem);
    logNote.textContent = diagParts.join('\n');
  };

  let switchSig = '';
  const renderSwitches = (auto) => {
    const sig = JSON.stringify(auto);
    if (sig === switchSig) return;
    switchSig = sig;
    switches.replaceChildren();
    const row = (key, label, value, kind) => {
      const item = el(doc, 'label', 'hs-switch');
      const input = el(doc, 'input');
      input.type = 'checkbox';
      input.checked = Boolean(value);
      input.addEventListener('change', async () => {
        const next = input.checked;
        input.disabled = true;
        try {
          const payload = await invoke('auto', [key, next]);
          apply(payload);
        } catch (err) {
          input.checked = !next;
          showError(err);
        } finally {
          input.disabled = false;
        }
      }, { signal: ctx.signal });
      item.append(input, el(doc, 'span', '', label));
      if (kind) item.dataset.kind = kind;
      return item;
    };
    // 主开关别写成「自动开口：自动」这种同义反复 —— 直接说清勾上等于什么:
    // 勾上 = 默认自主开口;不勾 = 只看不说,等用户点上方按钮。
    const quiet = auto.mode === 'quiet';
    switches.append(
      row('mode', quiet ? t.quietHint : t.normalHint, !quiet, 'primary'),
      row('speakTurns', t.turns, auto.speakTurns),
      row('speakAlerts', t.alerts, auto.speakAlerts),
    );
  };

  /**
   * 「按谁的思路」。
   *
   * 两个按钮而不是一个开关：开关只能表达「开 / 关」，而这里两边都是有内容的状态，
   * 没有「关掉」这个选项 —— 写成勾选框，他每次都要想一下「不勾是什么」。
   *
   * 切到他那边时如果还没数出来，把话说在脸上。点了没反应会被当成按钮坏了。
   *
   * **只在状态真的变了才重绘。** 面板每 2 秒轮询一次，每次都 replaceChildren 的话，
   * 他手指按下去那一瞬按钮正好被换掉，这次点击就没了 —— 表现是「点了没反应，再点就好了」。
   */
  let voiceSig = '';
  /**
   * 近期对局想法。
   *
   * 没有就显示一句空态 —— 空着一块什么都没有的框，会让人以为坏了。
   * 每条只给时刻 + 正文：正文已自带局面（「第 12 回合，对面空场」），
   * 面板再拼一遍「第几回合」是重复。
   */
  const renderThoughts = (list) => {
    thoughtsRow.replaceChildren();
    thoughtsRow.append(el(doc, 'div', 'hs-thoughts-title', t.thoughts));
    if (!list || !list.length) {
      thoughtsRow.append(el(doc, 'div', 'hs-thoughts-empty', t.thoughtsEmpty));
      return;
    }
    const ul = el(doc, 'ul', 'hs-thoughts-list');
    for (const item of list) {
      const li = el(doc, 'li');
      const at = (item.at || '').slice(11, 16);
      li.append(el(doc, 'span', 'hs-thoughts-at', at));
      li.append(el(doc, 'span', 'hs-thoughts-text', item.text || ''));
      if (/[\uD800-\uDFFF\uFFFD]/u.test(item.text)) li.append(el(doc, 'span', 'hs-note', t.damaged));
      ul.append(li);
    }
    thoughtsRow.append(ul);
  };

  const renderVoice = (status) => {
    // voice 缺省时（旧版 Core、或页面拿到的是旧数据）当成 mine ——
    // 不加这一句，两个按钮都不亮，看着像坏了。
    const cur = status.voice === 'his' ? 'his' : 'mine';
    const sig = `${cur}|${Boolean(status.hisReady)}|${busy}`;
    if (sig === voiceSig) return;
    voiceSig = sig;

    voiceRow.replaceChildren();
    voiceRow.append(el(doc, 'span', 'hs-voice-label', t.voice));
    const seg = el(doc, 'div', 'hs-seg');
    const pick = (key, label, active, hint) => {
      const b = el(doc, 'button', `hs-seg-btn${active ? ' is-on' : ''}`, label);
      b.type = 'button';
      b.disabled = active || busy;
      if (hint) b.title = hint;
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          apply(await invoke('voice', [key]));
        } catch (err) {
          showError(err);
          b.disabled = false;
        }
      }, { signal: ctx.signal });
      return b;
    };
    seg.append(
      pick('mine', t.voiceMine, cur === 'mine', t.voiceMine),
      pick('his', t.voiceHis, cur === 'his', status.hisReady ? t.voiceHis : t.voiceEmpty),
    );
    voiceRow.append(seg);
    if (cur === 'his' && !status.hisReady) {
      voiceRow.append(el(doc, 'span', 'hs-voice-note', t.voiceEmpty));
    }
  };

  const renderAdvice = (advice) => {
    adviceBox.hidden = !advice;
    if (!advice) {
      card.className = 'hs-card hs-empty';
      card.textContent = t.empty;
      return;
    }
    card.className = `hs-card hs-kind-${advice.kind}`;
    card.textContent = advice.text;
    // 建议换了才动一下,避免每 2 秒闪一次（尊重减弱动效偏好）
    if (advice.text !== lastKey) {
      lastKey = advice.text;
      if (!doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        card.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220 });
      }
    }
  };

  const renderProgress = (status) => {
    const p = status.progress;
    if (!p) { progWrap.hidden = true; return; }
    progWrap.hidden = false;
    progBrief.textContent = p.brief || '—';
    const editing = Boolean(doc?.activeElement && calForm.contains?.(doc.activeElement));
    if (!editing && calForm.hidden) {
      if (p.ladderFormat) rankFmt.value = p.ladderFormat;
      if (p.arenaMode) arenaModeSel.value = p.arenaMode;
    }
  };

  const rowNode = (cost, name, right, extraCls) => {
    const r = el(doc, 'div', `hs-tr-row${extraCls ? ` ${extraCls}` : ''}`);
    if (cost !== null && cost !== undefined) r.append(el(doc, 'span', 'hs-tr-cost', String(cost)));
    r.append(el(doc, 'span', 'hs-tr-name', name), el(doc, 'span', 'hs-tr-right', right));
    return r;
  };

  function renderCards() {
    const tr = latestTracker;
    const open = Boolean(activeTab && tr?.inGame);
    trackerDetail.hidden = !open;
    const mine = groups.me.includes(activeTab);
    const side = mine ? 'me' : 'foe';
    for (const b of sides.children) {
      const on = open && b.dataset.side === side;
      b.disabled = !tr?.inGame;
      b.setAttribute('aria-expanded', String(on));
    }
    if (!open) {
      trackerSig = '';
      trackerInfo.textContent = matchupRow.textContent = '';
      trackerList.replaceChildren();
      return;
    }
    for (const tab of tabs.children) {
      tab.hidden = !groups[side].includes(tab.dataset.tab);
      tab.setAttribute('aria-pressed', String(activeTab === tab.dataset.tab));
    }
    trackerList.setAttribute('aria-label', tabLabels[activeTab]);
    matchupRow.hidden = mine || !tr.matchupBrief;
    matchupRow.textContent = mine ? '' : (tr.matchupBrief || '');
    const remaining = activeTab === 'rem' || activeTab === 'deck';
    const hand = activeTab === 'hand';
    const rows = (remaining ? mine ? tr.myRemaining : tr.oppRemaining : hand ? tr.oppHand : mine ? tr.myPlayed : tr.oppPlayed) || [];
    const source = mine ? tr.deckSource : tr.oppDeckSource;
    const mismatch = mine ? tr.deckMismatch : tr.oppDeckMismatch;
    const total = mine ? tr.myRemainingCount : tr.oppDeckCount;
    const full = expanded.has(activeTab);
    expandList.hidden = rows.length <= 6 || (remaining && !(total > 0));
    expandList.textContent = full ? t.lessRows : t.allRows(rows.length);
    expandList.setAttribute('aria-expanded', String(full));
    trackerList.classList.toggle('is-full', full);
    const tags = [];
    if (remaining) {
      if (total == null) {
        tags.push(t.unknown);
      } else if (source === 'none' || !source) {
        tags.push(mismatch ? t.mismatchHint : mine ? t.noDeckHint : t.noOppDeckHint);
        if (rows.length) tags.push(t.known);
      } else {
        tags.push(mine ? tr.deckName : tr.oppDeckName, source === 'arena' ? t.arenaEstimate : t.estimate);
        if (mine && tr.remainingBurstDamage > 0) tags.push(t.burstBadge(tr.remainingBurstDamage));
        if (mine && tr.hasDuplicates === false) tags.push(t.highlanderReady);
      }
    } else if (!hand) tags.push(t.publicCards);
    if (!mine) {
      tags.push(`${t.hand} ${tr.oppHandCount ?? '—'} / ${t.deck} ${tr.oppDeckCount ?? '—'}`);
      if (tr.oppSecrets > 0) tags.push(t.secretsCount(tr.oppSecrets));
    }
    const differs = remaining && source !== 'none' && total != null && rows.reduce((sum, row) => sum + row.left, 0) !== total;
    if (differs) tags.push(t.countDiff);
    trackerInfo.textContent = tags.filter(Boolean).join(' · ');
    const sig = JSON.stringify([tr.gameKey, activeTab, rows, total, differs]);
    if (sig === trackerSig) return;
    const scroll = trackerList.dataset.view === activeTab ? trackerList.scrollTop : 0;
    trackerList.dataset.view = activeTab;
    trackerSig = sig;
    trackerList.replaceChildren();
    if (!rows.length || (remaining && !(total > 0))) {
      const hint = remaining ? total === 0 ? t.deckEmpty : t.noRows : hand ? t.noOppHand : mine ? t.noMyPlaysYet : t.noPlaysYet;
      trackerList.append(el(doc, 'div', 'hs-tr-hint', hint));
      return;
    }
    for (const p of rows) {
      if (hand) {
        // 暗牌只有槽位、来源和滞留。推断的硬币不能标成明牌。
        const sourceText = p.created ? t.oppCreated + (p.creatorName ? ` (${p.creatorName})` : '') : t.oppDraw;
        const label = p.revealedName ? `${p.revealedName} [${t.revealed}]` : p.isCoin ? t.oppGuess : `T${p.enteredTurn} ${sourceText}`;
        trackerList.append(rowNode(null, `#${p.slot} ${label}`, t.heldTurns(p.age)));
      } else if (remaining) {
        const node = rowNode(p.cost, p.extraCreated ? `${p.name} [${t.shuffled}]` : p.name, `×${p.left}`);
        if (!differs && p.prob > 0 && total > 0) {
          const odds = el(doc, 'span', 'hs-odds', `${Math.round(p.prob * 100)}%`);
          odds.title = t.drawOdds;
          const line = el(doc, 'span');
          line.style.setProperty('--prob', Math.min(100, p.prob * 100) + '%');
          odds.prepend(line);
          node.append(odds);
        }
        trackerList.append(node);
      } else {
        trackerList.append(rowNode(p.cost, p.name + (p.created ? ' · ' + t.oppCreated : ''), `×${p.count}`, p.created ? 'is-created' : ''));
      }
    }
    trackerList.scrollTop = scroll;
  }

  const renderDeckBarNodes = (bar, rawList, selectMethod, deleteMethod, prevSig) => {
    const list = Array.isArray(rawList) ? rawList : [];
    const sig = JSON.stringify(list);
    if (sig === prevSig) return prevSig;
    bar.replaceChildren();
    if (!list.length) { bar.hidden = true; return sig; }
    bar.hidden = false;
    for (const d of list) {
      const chipWrap = el(doc, 'div', `hs-deck-chip${d.active ? ' is-on' : ''}`);
      const pickBtn = el(doc, 'button', 'hs-deck-chip-btn', d.heroClass ? `${d.heroClass}·${deckLabel(d)}` : deckLabel(d));
      pickBtn.type = 'button';
      pickBtn.title = `${t.library.tracker} · ${deckLabel(d)}`;
      pickBtn.setAttribute('aria-pressed', String(d.active));
      if (d.active) pickBtn.append(' · ' + t.stopCode);
      pickBtn.addEventListener('click', async () => {
        try {
          const res = await invoke(selectMethod, [d.active ? '' : d.id]);
          if (!res.ok) throw new Error(res.error || t.fail);
          apply(res);
        } catch (err) {
          showError(err);
        }
      }, { signal: ctx.signal });
      bar.append(chipWrap);
      chipWrap.append(pickBtn);
      if (!deleteMethod) continue;
      const delBtn = el(doc, 'button', 'hs-deck-chip-del', t.removeCode);
      delBtn.type = 'button';
      delBtn.title = t.deleteDeckTitle;
      delBtn.addEventListener('click', async () => {
        if (delBtn.textContent !== t.confirmCode) {
          delBtn.textContent = t.confirmCode;
          return;
        }
        try {
          const res = await invoke(deleteMethod, [d.id, d.revision]);
          if (!res.ok) throw new Error(res.error || t.fail);
          apply(res);
        } catch (err) {
          showError(err);
        }
      }, { signal: ctx.signal });
      chipWrap.append(delBtn);
    }
    return sig;
  };

  const renderTracker = (status) => {
    const tr = status.tracker;
    library.render(tr || status.library, latestGameMode);
    latestTracker = tr || null;
    const gameKey = tr?.gameKey ?? status.gameMode;
    if (previousGame !== gameKey) {
      previousGame = gameKey;
      expanded.clear();
      button.replaceChildren(icon(doc, 'star'), t.ask);
      adviceBox.open = false;
      activeTab = 'rem';
      trackerList.scrollTop = 0;
      oppSearchMsg.hidden = true;
      oppSearchMsg.textContent = '';
      setManage(false);
    }
    trackersGrid.hidden = !tr;
    sides.hidden = !tr?.inGame && (!status.me || status.ended);
    trackerHint.hidden = Boolean(tr?.inGame);
    trackerHint.textContent = status.ended ? t.notLive : status.me ? t.unknown : t.waiting;
    myCount.textContent = tr?.inGame ? (tr.myRemainingCount ?? '—') : '—';
    oppCount.textContent = tr?.inGame && tr.oppPlayed?.length ? tr.oppPlayed.reduce((sum, p) => sum + p.count, 0) : '—';
    renderCards();
    if (!tr) return;
    searchOppBtn.disabled = searching || !tr.inGame || !tr.oppClass;
    myDeckBarSig = renderDeckBarNodes(myDeckUi.bar, tr.savedDecks, 'selectDeck', null, myDeckBarSig);
    oppDeckBarSig = renderDeckBarNodes(oppDeckUi.bar, tr.oppSavedDecks, 'selectOppDeck', 'deleteOppDeck', oppDeckBarSig);
  };

  let refreshSeq = 0;
  const apply = (payload) => {
    if (!payload || !payload.status) return;
    refreshSeq++;
    latestGameMode = payload.status.gameMode || (payload.status.bg ? 'battlegrounds' : 'idle');
    renderHead(payload.status);
    renderProgress(payload.status);
    rank.hidden = progWrap.hidden;
    renderStats(payload.status);
    renderSwitches(payload.status.auto);
    renderLearning(payload.status.learning);
    study.hidden = learningRow.hidden;
    renderTracker(payload.status);
    renderVoice(payload.status);
    renderThoughts(payload.status.thoughts);
    if (payload.advice !== undefined) renderAdvice(payload.advice);
    canAsk = !payload.status.ended && Boolean((payload.status.tracker?.inGame && payload.advice) || payload.status.bg);
    button.disabled = busy || !canAsk;
    renderSelfPlay();
  };

  let learningClearArmed = false;
  let learningClearTimer = null;
  const renderLearning = (lv) => {
    if (!lv) { learningRow.hidden = true; return; }
    learningRow.hidden = false;
    learningToggleBtn.textContent = lv.enabled ? t.learningOn : t.learningOff;
    learningMsg.textContent = t.learningStat(lv.eligibleGames, lv.preferenceCount, lv.strategyCount);
    if (!learningClearArmed) learningClearBtn.textContent = t.learningClear;
  };
  learningToggleBtn.addEventListener('click', async () => {
    try {
      const cur = learningToggleBtn.textContent === t.learningOn;
      apply(await invoke('learning', [!cur]));
    } catch (err) { showError(err); }
  }, { signal: ctx.signal });
  learningEvidenceBtn.addEventListener('click', async () => {
    try {
      const res = await invoke('learningEvidence', []);
      if (res && res.message) evidence.textContent = String(res.message);
    } catch (err) { showError(err); }
  }, { signal: ctx.signal });
  learningClearBtn.addEventListener('click', async () => {
    // 首击也调用服务端 arm（服务端要求 30 秒内二次确认才真正清空），不依赖前端本地状态。
    try {
      const res = await invoke('learningClear', [true]);
      apply(res);
      if (res && res.ok) {
        evidence.textContent = '';
        learningClearArmed = false;
        learningClearTimer?.dispose();
        learningClearBtn.textContent = t.learningClear;
        learningMsg.textContent = t.learningCleared;
        return;
      }
      if (res && res.needConfirm) {
        learningClearArmed = true;
        learningClearBtn.textContent = t.learningConfirm;
        if (res.message) learningMsg.textContent = clipMessage(String(res.message), 160);
        learningClearTimer?.dispose();
        learningClearTimer = ctx.timeout(() => { learningClearArmed = false; learningClearBtn.textContent = t.learningClear; }, 30000);
      }
    } catch (err) { showError(err); }
  }, { signal: ctx.signal });

  const showError = (err) => {
    errorMsg.textContent = `${t.fail} · ${err instanceof Error ? err.message : String(err)}`;
  };

  const refresh = async () => {
    const seq = ++refreshSeq;
    try {
      const payload = await ctx.invoke('status', []);
      if (seq === refreshSeq) {
        errorMsg.textContent = '';
        apply(payload);
      }
    } catch (err) {
      if (seq === refreshSeq) showError(err);
    }
  };

  let canAsk = false;
  button.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    button.disabled = true;
    const game = previousGame;
    button.textContent = t.asking;
    try {
      const payload = await invoke('ask', []);
      if (game !== previousGame || ctx.signal.aborted) return;
      apply(payload);
      if (game !== previousGame || !canAsk) return;
      button.textContent = t.sent;
      ctx.timeout(() => { button.replaceChildren(icon(doc, 'star'), t.ask); }, 1400);
    } catch (err) {
      showError(err);
    } finally {
      busy = false;
      if (button.textContent === t.asking) button.replaceChildren(icon(doc, 'star'), t.ask);
      button.disabled = !canAsk;
    }
  }, { signal: ctx.signal });

  void refresh();
  // 2 秒一轮:日志那边的轮询是 400ms,面板不需要跟着抖;
  // 他盯着的是「回合/血量/场攻」这类会停几秒的数。
  ctx.interval(refresh, 2000);
}

export default {
  panels: {
    main: { mount },
  },
};
