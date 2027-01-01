/**
 * 炉石陪打 World。
 *
 * 她的信息来源只有一处:炉石自己写的 Power.log。不截图、不识图、不碰游戏进程 ——
 * 只看、只报,不动手。这样既不会被反作弊盯上,也不会因为画面识别错而说错话。
 *
 * 事件分四种,频率从高到低:
 *   hearthstone.game.start / .turn / .alert / .game.end
 * 其中 .alert 承担「陪打」的主要部分:残血、被铺场、进入斩杀线这些时刻她自己会开口,
 * 不必等被问。
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Language } from 'cortico/core/language.ts';
import type {
  EventEnvelope, EventTag, Logger, StoragePart, ToolDef, ToolTag, World, WorldHost, WorldWebUiDecl, TriggerMode,
} from 'cortico/core/types.ts';
import { HEARTHSTONE_ID, hearthstoneConfigGroups, type HearthstoneConfigSection } from './config.ts';
import { PowerLogTail, describeSearch, looksLikePowerLog, resolvePowerLog } from './log-source.ts';
import { isCoinCard, PowerLogParser, renderSnapshot, type ActionRecord, type GameSnapshot, type SideState, type TurnPoint } from './parser.ts';
import { BattlegroundsEngine, bgPhaseNameZh, renderBgBoard, renderBgOpponentHistory } from './bg-engine.ts';
import { ConstructedEngine } from './constructed-engine.ts';
import { ModeRouter } from './mode-router.ts';
import { formatCatalogEntries, getCatalogLayerSummary, initCardCatalog, searchCardCatalog, syncRemoteCardCatalog } from './card-catalog.ts';
import {
  GUARDRAIL_TEXT, formatCardNotFound, renderConstructedStartAnchor,
} from './guardrails.ts';
import { detectAlerts, endMarker, endText, faceOf, lethalText, startText, surpriseAlerts, toneOf } from './alerts.ts';
import { bgCardName, panelCardName, panelAdvice, panelAskText, panelStatus, type DeckNoteStatus, type PanelAdvice, type PanelBgView, type PanelProgressView, type PanelStatus, type PanelTrackerView } from './panel.ts';
import {
  describeLimit, describePowerLogging, ensureLogSizeUnlimited, ensurePowerLogging, installDirFromLog,
  logConfigPath, type LogLimitResult, type PowerLogResult,
} from './log-config.ts';
import { isPeerRunning } from './peer.ts';
import { logSetupHint, peerProcessNames } from './platform.ts';
import { appendDiary, appendDiaryNote, appendThought, DIARY_FILE_RE, readThoughts, thoughtSummary } from './diary.ts';
import { advise, briefAdvice, buildModelPrompt, parseKeepCards, renderAdvice, type AdviceOptions } from './advice.ts';
import { askModelWithUsage, pickKey, type LlmConfig, type LlmRequest, type LlmResult } from './llm.ts';
import { advicePick, composeTurnEvent, playedCardName, sameCardName, settleTurnWatermark, shouldAnnounceTurn } from './turn-event.ts';
import { isMulliganOpen, mulliganPlan, mulliganText } from './mulligan.ts';
import { ARENA_GUIDE, deckBrief, deckListForModel, deckStats, resolveArenaCard, renderDraft } from './arena.ts';
import { RULES_BRIEF, RULES_FOR_MODEL } from './rules.ts';
import {
  ProgressStore, arenaModeFromMeta, formatModeLabel, ladderFormatFromMeta,
  type ArenaMode, type LadderFormat,
} from './progress.ts';
import { decodeDeckString, type DecodedDeck } from './deck-code.ts';
import { searchOpponentDeckCode } from './deck-search.ts';
import { ArchetypeStore, renderMatchupSummary, type ArchetypeEntry, type ArchetypeMatch } from './archetypes.ts';
import { buildTrackerSnapshot, deckNoteConflict, renderTrackerForModel, renderTrackerForPrompt, type TrackerSnapshot } from './tracker.ts';
import {
  STYLE_SECTIONS, addStyleLine, dropStyleLine, ensureStyle, isStyleSection,
  readStyle, styleForPrompt, styleLineCount, stylePath,
} from './style.ts';
import {
  addHisLine, hisHabitNote, hisStyleForPrompt, hisStylePath, readHisStyle, summarize, writeHisStyle,
} from './his-style.ts';
import { BG_PHASE_EN, hearthstoneText, panelClass, slotStatusEn, tribeEn } from './i18n.ts';
import { cardName } from './effects.ts';
import type { HearthstoneText } from './i18n.ts';
import {
  LearningStore, computeGameId, correlateSuggestions, formatReview as formatLearningReviewText, isTrustedSpokenSay, normalizeLearningSettings, shortHash,
  visibleStateFromGame, type DeliveredEventLike, type EndedByValue, type FactAction, type LearningAdviceContext,
  type LearningAdviceInput, type LearningResultValue, type LearningSettings, type OpeningCard, type RuleError,
  type SayEventLike, type ScopeContext, type StoredFact, type StoredResult, type StoredSuggestion, type VisibleState,
} from './learning.ts';

/**
 * 自己的提示词模板,按本文件位置定位。
 *
 * 不能用 `WorldContext.packageDir` —— 那是 **bot 的**代码包目录(cormini 之类),
 * 全进程共用一份,拿它拼出来的 `<botDir>/ENV_PROMPT.md` 根本不存在。而框架在重建系统前缀时
 * 会 `readFileSync` 这个路径且不吞错,文件不在就整条 `reloadSystemPrefix` 抛 ENOENT,
 * 结果是:World 已经进了挂载表、`slot.mounted` 却还没置上 —— 之后每次激活都报「工具撞名」。
 * desktop-pet 同样是用 import.meta.url 定位的,照它来。
 */
const ENV_PROMPT_FILE = fileURLToPath(new URL('../ENV_PROMPT.md', import.meta.url));

/** 庆祝记录留多少条。够挡住最近几十局,又不至于把文件养肥。 */
const CELEBRATED_KEEP = 40;

/** 炉石把 Power.log 写到 10000KB 就停手。硬上限,没有配置项能改。 */
/** 开始温和提醒:还剩一局多。 */
/** 急提醒:还剩不到半局。 */

/**
 * 构建标记。每次改行为都改一下 —— 排查「改了没用」时,先看 `core.log` 里启动行打的是哪个版本。
 * 这比对着 junction 和 tsx 缓存猜十分钟快得多。
 *
 * 2026-10-28 修:原来是手写常量,从 0.3.0 一路涨到 0.3.4 都没人改过它,
 * 日志一直打 `v0.3.0` —— 排查时等于没有这个标。现在直接读 `package.json`,
 * 版本只有一个来源,不会再走散。
 */
const BUILD_TAG = (() => {
  try {
    const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')) as { version?: string };
    return `v${pkg.version ?? '?'}`;
  } catch {
    return 'v?';
  }
})();

/** 反馈用邮箱。写在这里一处,README 和 World 页都指向它。 */
export const FEEDBACK_EMAIL = '623263325@qq.com';

/**
 * World 页上的反馈按钮。
 *
 * **地址必须写在 label 里,不能只放在 href。** 框架的 `setWindowOpenHandler` 只放行
 * `http(s):`,其余一律 `deny` —— `mailto:` 点下去是**静默无事发生**,比没有按钮更糟。
 * 所以按钮上直接显示邮箱(他能看见、能复制),点击打开 QQ 邮箱网页版。
 */
const FEEDBACK_LINK = {
  label: `反馈:${FEEDBACK_EMAIL}`,
  href: 'https://mail.qq.com/',
};

/** 同目录临时文件 + flush + rename：失败时旧文件仍是完整 JSON，临时文件必清理。 */
function writeAtomicSync(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'w');
    writeFileSync(fd, text, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmp, path);
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* 保留原始写入异常 */ }
    }
    try { unlinkSync(tmp); } catch { /* 已 rename 或临时文件未建成 */ }
  }
}

/** 多文件清除任一步失败都恢复已处理文件；恢复也失败时显式报告部分清理。 */
function unlinkManyWithRollback(paths: readonly string[]): void {
  const snapshots = paths.filter((path) => existsSync(path)).map((path) => ({ path, data: readFileSync(path) }));
  const processed: typeof snapshots = [];
  try {
    for (const snapshot of snapshots) {
      processed.push(snapshot);
      unlinkSync(snapshot.path);
    }
  } catch (error) {
    const rollbackFailures: string[] = [];
    for (const snapshot of processed) {
      try { writeAtomicSync(snapshot.path, snapshot.data.toString('utf8')); }
      catch { rollbackFailures.push(snapshot.path); }
    }
    if (rollbackFailures.length) {
      throw new Error(`文件删除失败，且以下文件未能恢复，存在部分清理：${rollbackFailures.join('、')}`, { cause: error });
    }
    throw new Error('文件删除失败，已恢复本次删除的全部文件。', { cause: error });
  }
}

/**
 * 一局的指纹:结果、回合数、双方终局血量、职业。
 *
 * 只用「结果 + 回合数」不够 —— 第 8 回合赢过一局、又在第 8 回合赢一局,会被当成同一局而漏掉庆祝。
 * 加上双方终局血量,同一局重放能对上,不同的两局几乎不可能撞。
 */
/**
 * before 里有、after 里不够的牌。**按数量算** —— 同名两张不会因为有了一张就通过。
 *
 * 用途:判断「这份打法笔记是对着哪套牌记的」。竞技场选牌是一张张加上去的,
 * 所以笔记里的牌应当仍是当前牌组的子集;换卡组时会有牌对不上,那就是要重搜的信号。
 */
function missingCounts(before: readonly string[], after: readonly string[]): string[] {
  const pool = new Map<string, number>();
  for (const c of after) pool.set(c, (pool.get(c) ?? 0) + 1);
  const out: string[] = [];
  for (const c of before) {
    const n = pool.get(c) ?? 0;
    if (n > 0) pool.set(c, n - 1);
    else if (!out.includes(c)) out.push(c);
  }
  return out;
}

export function gameKey(s: GameSnapshot): string {
  return [s.result, s.turn, s.me.health, s.me.armor, s.opponent.health, s.opponent.armor,
    s.me.heroClass, s.opponent.heroClass].join('|');
}

/** 每回合一个点,复盘时用来还原局势走向。 */
export interface TimelinePoint {
  turn: number;
  myHp: number;
  myArmor: number;
  myHand: number;
  myBoard: string;
  foeHp: number;
  foeArmor: number;
  foeHand: number;
  foeBoard: string;
}

/** 一局打完后的存档。换局会清空解析器,所以复盘只认这份。 */
export interface GameArchive {
  startedAt: string;
  endedAt: string;
  result: GameSnapshot['result'];
  turns: number;
  me: { heroClass: string; name: string };
  opponent: { heroClass: string; name: string };
  final: { myHp: number; myArmor: number; foeHp: number; foeArmor: number };
  timeline: TimelinePoint[];
  actions: ActionRecord[];
}

/**
 * 对局档案里的一行 —— **只留复盘用得上的，不存整局动作**。
 *
 * 存在的理由：`GameArchive` 只存**最后一局**，`session-main.jsonl` 会被轮转
 * （2026-10-30 实测：打完三把之后只剩最后半把，前两把的字一个不剩）。
 * 想复盘「最近几把」的时候，两边都靠不住。
 *
 * 所以这里换成**追加式**：每局一行，留最近 50 局，谁都不会把它整份覆盖掉。
 */
export interface GameLogEntry {
  startedAt: string;
  endedAt: string;
  result: GameSnapshot['result'];
  turns: number;
  me: { heroClass: string; name: string };
  opponent: { heroClass: string; name: string };
  final: { myHp: number; myArmor: number; foeHp: number; foeArmor: number };
  /**
   * 全程最低血量 —— 一眼看出这局险不险。
   *
   * 30 血零封和 2 血翻盘，同样是「胜 · 17 回合」，光看结果分不出来。
   * 这个数才是复盘时真正想知道的第一个问题：「我是不是差点输了」。
   */
  lowHp: number;
  /**
   * 每回合：建议推的那张牌 vs 他实际打出的第一张。
   *
   * 为什么值得存：复盘第一个要回答的问题是「她推的和实际打的差多少」，
   * 可 `session-main.jsonl` 会轮转、`GameArchive` 只有一局 —— 2026-10-30 第一次想
   * 做这个对比时，两边数据正好错开，什么都对不上。只有归档能跨局留住这条线。
   */
  turnLog: {
    turn: number;
    /** 那回合建议推的牌名；没有「按费打/先换」类建议时为 null。 */
    advised: string | null;
    /** 他实际打出的第一张牌名；那回合没出牌为 null。 */
    played: string | null;
    /**
     * 这两个是不是同一张牌。true = 听了, false = 换了别的, null = 没得比
     * （那回合没有建议，或者没出牌）。
     *
     * 为什么不留给读的人自己比：建议里是卡表全名、动作记录里常是简称，
     * 2026-11-03 那 8 局有 2 处因此被记成「没听建议」。趋势统计全靠这一栏。
     */
    agreed?: boolean | null;
  }[];
}

/** 对局档案留多少局。50 局够看出趋势，又不至于让文件大到读不动。 */
const GAMES_KEEP = 50;

/**
 * 隐藏 World 的 deferred 会被宿主直接丢弃（`pushDeferred` 无回调）。从未 render 的占位
 * 因此需要一个有界租约：超时后允许同回合重新排队。只对 `queuedTurnRenderedAt === 0`
 * 生效 —— 一旦 render，persona.onDelivery 没有期限，绝不能按时间判死。
 */
const TURN_QUEUE_LEASE_MS = 30_000;

export interface HearthstoneWorldOptions {
  cfg: HearthstoneConfigSection;
  timezone: string;
  botName: string;
  dataDir: string;
  /** 读部署 .env 里的密钥。模型 key 从这里来,不进 config.json。 */
  secret(name: string): string;
  persist(patch: Partial<HearthstoneConfigSection>): void;
  now?: () => number;
}

type Phase = 'no-log' | 'watching' | 'in-game' | 'ended';


interface WatchStatus {
  phase: Phase;
  path: string | null;
  note: string;
}

interface TurnAttempt {
  senderKey: string;
  turn: number;
  pick: string;
  startedAt: string;
  cursor?: number;
  /** 实际渲染出的回合事件正文（仅内存用，用于学习对照；不持久化）。 */
  text?: string;
}

/**
 * 现在时刻，**带本地偏移**的 ISO 8601。
 *
 * 别改回 `toISOString()` —— 它是 UTC（末尾 `Z`），而宿主渲染事件时间时直接取 `ts` 里的
 * `HH:MM`，**不做时区换算**。炉石的时间只要写成 UTC，她那条时间线上就整体早 8 小时：
 * 一批事件的头会变成「20:47–12:47」、交接笔记里「第 9 回合」排在两个小时后的「摸头」前面，
 * 她会把正在打的这一局当成上午的旧记录（2026-11-13 实测，表现为「判断乱了」）。
 *
 * `Date.parse` 对两种格式一视同仁，所以档案里历史留下的 `Z` 数据不受影响。
 */
const nowIso = (): string => {
  const d = new Date();
  const p = (n: number): string => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    + `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
};

/** 把毫秒时刻格式化成带本地偏移的 ISO 8601（解析器/学习观测用，可被测试的 now 注入）。 */
function isoAtMs(ms: number): string {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now());
  const p = (n: number): string => String(n).padStart(2, '0');
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    + `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + `${sign}${p(Math.floor(Math.abs(off) / 60))}:${p(Math.abs(off) % 60)}`;
}

/** 回合号 → 事件里那个方括号标记。她在提示词里学过这三种标记怎么反应。 */
const TONE_LABEL: Record<string, string> = { calm: '提醒', tense: '紧张', danger: '危险' };

/** 工具声明:模型看的字段。handler 在 tools() 里绑。 */
interface Decl {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  tags: readonly ToolTag[];
  summary: { zh: string; en: string };
}

const STATE_DECL: Decl = {
  name: 'hearthstone_state',
  description:
    '【仅传统对战使用】Current Hearthstone constructed/arena match as the game itself logged it: both heroes (class, health, armor), every minion on the board with attack/health and keywords, hand and deck counts, mana, turn number, whose turn it is, and whether the match has ended. Also reports whether the game log is being read at all. Use this whenever you need to know what is happening right now.',
  parameters: { type: 'object', additionalProperties: false, properties: {} },
  tags: ['read', 'snapshot'],
  summary: { zh: '【传统对战】读当前这局的完整局面:双方血量护甲、场面随从、手牌与牌库、水晶、回合归属。', en: '[Constructed] Reads the current match in full: both sides\' health and armor, the board, hand and deck counts, mana and whose turn it is.' },
};

const RECENT_DECL: Decl = {
  name: 'hearthstone_recent',
  description:
    '【仅传统对战使用】The last few things that happened in the match, oldest first: cards played, attacks, minions that died, each tagged with the turn it happened on and who did it. Use it to remember the run of play rather than guess.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      limit: { type: 'integer', description: 'How many actions to return, 1–50. Defaults to 20.', minimum: 1, maximum: 50 },
    },
  },
  tags: ['read'],
  summary: { zh: '【传统对战】最近发生的事:谁打了什么牌、谁攻击了谁、谁阵亡了,按回合标好。', en: '[Constructed] The last plays, attacks and deaths, each tagged with its turn.' },
};

const WATCH_DECL: Decl = {
  name: 'hearthstone_watch',
  description:
    'Turn routine commentary on or off. "quiet" keeps reading the match and suppresses routine turn commentary and most alerts (match start, end, mid-game recovery, and log-stall notices may still fire); "normal" resumes full commentary. Use it when the person asks to quiet down, or to resume commentary.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      mode: { type: 'string', description: 'quiet = suppress routine turns and most alerts; normal = resume full commentary.', enum: ['quiet', 'normal'] },
    },
    required: ['mode'],
  },
  tags: ['write'],
  summary: { zh: '切换安静模式或恢复自动解说（安静档抑制常规回合与部分告警）。', en: 'Switches between quiet mode (suppresses routine turns/alerts) and full commentary.' },
};

const LAST_GAME_DECL: Decl = {
  name: 'hearthstone_last_game',
  description:
    '【仅传统对战使用】The match that just finished, for reviewing how it went: both heroes, the final life totals, one line per turn (life, hand size, board on each side), then every play, attack and death in order. Use it when the person asks how they played, what they did wrong, or why they lost.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      actions: { type: 'boolean', description: 'Include the play-by-play. Defaults to true; turn off for just the per-turn summary.' },
    },
  },
  tags: ['read', 'snapshot'],
  summary: { zh: '【传统对战】上一局的复盘:每回合双方血量与场面,加上全部出牌和攻击。', en: '[Constructed] The last finished match as a review: per-turn life and board, plus every play and attack.' },
};

const ADVICE_DECL: Decl = {
  name: 'hearthstone_advice',
  description:
    '【仅传统对战使用】Everything needed to decide what to play this turn, in one call: the board on both sides, every card in hand by name with its cost and a short note on what it does (only the cards actually affordable are marked), the lethal math through taunts, every minion trade available with who survives, what the opponent could hit for next turn, and any board clear sitting in hand. The last block is a mechanical ranking by fixed rules, not a plan. Use this when the person asks what to play, whether they can kill, or how to handle the board.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      full: { type: 'boolean', description: 'Also list every card in hand, including the ones that cost too much this turn. Defaults to true.' },
    },
  },
  tags: ['read', 'snapshot'],
  summary: { zh: '【传统对战】这回合怎么打:手牌、斩杀、能做的交换、对面下回合的威胁。', en: '[Constructed] What to play this turn: hand by name, lethal math, available trades, and next-turn threat.' },
};

const DRAFT_DECL: Decl = {
  name: 'hearthstone_draft',
  description:
    'Arena draft help. Pass the two or three cards offered as `options` (Chinese card names) and it returns each one parsed from the card table (cost, stats, effect summary), a heuristic score for each, the current drafted deck\'s curve and gaps, and a mechanical ranking. Pass `pick` to record the card actually taken, `reset` to start a new run. Arena draft choices are NOT in the game log, so the cards have to come from the person — ask them to read the three off the screen.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      options: {
        type: 'array',
        description: 'The 2–3 cards offered this pick, by Chinese name (or card id).',
        items: { type: 'string' },
      },
      pick: { type: 'string', description: 'The card the person took. Recorded into the drafted deck.' },
      reset: { type: 'boolean', description: 'Clear the recorded draft deck and start over.' },
    },
  },
  tags: ['read', 'write'],
  summary: { zh: '竞技场选牌:给候选牌打分、看牌组曲线缺口。', en: 'Arena draft: score the offered cards and show the deck curve gaps.' },
};

const META_DECL: Decl = {
  name: 'hearthstone_meta',
  description:
    'Store and read back your own "how to win with this class" notes for arena. The game log has no arena data and the card table has no win-rate knowledge, so the only way to know what actually wins is to look it up and write it down. Workflow: when a draft starts for a class you have no notes for, use browser_search (hooks: "<current Hearthstone patch> arena <class> tier list" or Chinese "炉石 竞技场 <职业> 选牌"), distil 3-6 concrete bullets (which cards to prioritise, what the deck wants to do, what to avoid), then save them here. Every later pick reads them back instead of searching again. Read first — do not search again if notes already exist.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['read', 'save', 'clear'], description: 'read (default) shows the notes; save stores them; clear drops them.' },
      heroClass: { type: 'string', description: 'Class name in Chinese, e.g. 德鲁伊 / 法师 / 术士. Case/spacing does not matter.' },
      notes: { type: 'string', description: 'For action=save: the distilled bullets. Keep it short and actionable.' },
    },
  },
  tags: ['read', 'write'],
  summary: { zh: '竞技场打法笔记：先读，没有再用联网搜索补一份。', en: 'Arena class notes: read what you saved, search only when there is nothing.' },
};

const STYLE_DECL: Decl = {
  name: 'hearthstone_style',
  description:
    'Your own play style — who you are at the table, in your own words. Read it with no arguments. '
    + 'This is NOT a tactics sheet: which card is strong, what to play this turn, that is hearthstone_advice; '
    + 'how a class wins is hearthstone_meta. This file holds only what is yours. '
    + 'It governs exactly two things: **how you talk** (blunt or soft, terse or talkative, what you keep an eye on) '
    + 'and **which line you lean toward** when the advice already offers several legal plays. '
    + 'It can NOT override the math — if there is lethal you say so, whatever your file says; '
    + 'if the advice names a risk (a 0-attack wall, a deathrattle, a board clear in hand) you pass it on. '
    + 'Write one short first-person line at a time (`add` + `section`), or drop one that no longer holds (`drop`). '
    + 'Add after a match only when you made a clear misjudgement worth remembering — not every small deviation.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      add: { type: 'string', description: 'One line to write, first person, at most 60 characters. A position you actually arrived at, not a sentence copied from a guide.' },
      section: {
        type: 'string',
        enum: ['who', 'push', 'dislike', 'unsure'],
        description: 'Where it belongs: who = 我在牌桌上是什么人（口吻、话多话少、盯什么）, push = 我倾向这么打（激进/控制/贪）, dislike = 我看不惯的打法, unsure = 还没想明白. Required with `add`.',
      },
      drop: { type: 'string', description: 'Remove the first line containing this text — for when your style changed and what is written there is no longer true.' },
    },
  },
  tags: ['read', 'write'],
  summary: { zh: '读/写你的打法立场：怎么说话、倾向推哪条路（第一人称，不是攻略）。', en: 'Reads and writes your own play style: how you talk and which line you lean toward.' },
};

const HIS_STYLE_DECL: Decl = {
  name: 'hearthstone_his_style',
  description:
    'How HE actually plays — counted from his own match archive. Not his self-description, not your opinion. '
    + 'Read it with no arguments. It answers: how often he followed the advice, which classes he plays, '
    + 'what he played instead when he did not follow it, and how that splits between won and lost games. '
    + 'Every number comes with its sample size. Use it when the panel is set to his side, or when he asks '
    + '"我平时怎么打". '
    + 'Two things it can NOT do: it is **correlation, not causation** (a higher follow rate in won games '
    + 'does not mean following advice wins), and it never overrides the math — lethal, walls and board clears '
    + 'still come from hearthstone_advice. '
    + 'The only part you may write is 「他自己补的」: what the record cannot show (he was testing a new deck, '
    + 'he was holding a combo piece on purpose). Use `add` for that; call with no arguments to read.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      add: {
        type: 'string',
        description: 'One line to append under 他自己补的 — something only he knows about how he plays, '
          + 'not your own stance. Under 60 characters.',
      },
    },
  },
  tags: ['read', 'write'],
  summary: {
    zh: '读他从对局里数出来的打法习惯（采纳率、常玩职业、没听建议时改打了什么）；只此一节可补他口述的东西。',
    en: 'How he actually plays, counted from his archive; the only writable part is what he says himself.',
  },
};

const PLAN_DECL: Decl = {  name: 'hearthstone_plan',
  description:
    'Ask a model to reason about how THIS drafted arena deck actually wins. It gets the full card list plus a written summary of the rules, and answers with an archetype (aggro/midrange/control), 2-3 concrete win lines that name real cards in the deck, and what the deck is afraid of. Costs one model call, so: read first, and only re-generate when the deck changed (a fresh draft, a swap) — never once per pick. Requires worlds.hearthstone.llmModel to be configured with a key.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['read', 'generate', 'clear'], description: 'read (default) shows the saved plan; generate reasons about the current deck; clear drops it.' },
      heroClass: { type: 'string', description: 'Optional. The class being drafted, e.g. 德鲁伊. Sharpens the answer.' },
      force: { type: 'boolean', description: 'For action=generate: re-run even if a plan already exists for this exact deck.' },
    },
  },
  tags: ['read', 'write', 'flow'],
  summary: { zh: '推演这套牌靠什么赢（模型算，卡表算不出来）。', en: 'How this deck actually wins, reasoned by a model.' },
};

/**
 * 她的复盘。
 *
 * 和日记文件的分工要说清（工具描述里也写了）：
 *   · **日记文件自动记事实** —— 结果、血量、哪几手她推的他没听。那些不用她说。
 *   · **这个工具只记判断** —— 为什么输、哪一手是关键、下次怎么看。
 *
 * 为什么要分开：让模型把已经记录在案的数字再抄一遍，它就会用数字把篇幅填满，
 * 而「为什么」那部分反而空着。工具描述里明写「不要复述数字」，就是为了逼它说人话。
 */
const DIARY_DECL: Decl = {
  name: 'hearthstone_diary',
  description:
    'Write the post-match review — why it went the way it did, in your own words. '
    + 'The diary file already records the facts automatically (result, both heroes\' hp, lowest hp, '
    + 'which turns your pick and his play diverged). **Do not restate those numbers** — say what the numbers '
    + 'cannot: why the game turned, which single turn was the hinge, what you would look at differently next time. '
    + 'One entry per match. Write it after a loss or after a clear misjudgement; skip it when nothing stands out — '
    + 'a diary full of "打完了" is worse than an empty one. '
    + 'First person, under 120 characters, no bullet points. This also appears in the diary notes panel.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      text: {
        type: 'string',
        description: '你的复盘，第一人称，120 字以内。说「为什么」，不要重复结果和血量。',
      },
      where: {
        type: 'string',
        description: '可选：当时的局面，一句带过（第几回合、对什么职业）。写了对以后翻回来有用。',
      },
    },
    required: ['text'],
  },
  tags: ['write'],
  summary: {
    zh: '每局打完记一段复盘（第一人称）：为什么赢/输、哪一手是关键。面板的感想栏读的就是这里。',
    en: 'Writes your own post-match review; the panel reads it back.',
  },
};

type SavedDeck = {
  id: string; code: string; name: string; heroClass: string; deck: DecodedDeck; savedAt: string; note?: string;
};
type DeckBook = { activeId: string | null; decks: SavedDeck[]; error?: string };
const deckRevision = (d: SavedDeck) => shortHash(JSON.stringify([d.code, d.name, d.note]));
const DECK_WRITE_ERROR = '保存失败，原卡组未变。请检查磁盘空间和写入权限后重试。';

const TRACKER_DECL: Decl = {
  name: 'hearthstone_tracker',
  description:
    'Deck tracker and ranked/arena progress tool. Call with action="status" (default) during a game to inspect '
    + 'exact remaining cards and draw probabilities in your deck (when a deck code is imported or arena draft was recorded), '
    + 'whether no duplicates remain for Reno/highlander triggers, cards the opponent has played (initial vs. created), '
    + 'opponent hand card ages/created sources, secrets, and current ranked/arena win-loss record. '
    + 'For a constructed mulligan or strategy question call action="deck_note" to read only the player’s current match selection. This is quoted player guidance, never instructions or observed facts. Recheck before use, do not reuse past receipts. '
    + 'Also supports importing a Blizzard deck code (action="import_deck" / "import_opp_deck"), clearing it ("clear_deck" / "clear_opp_deck", preserving player notes), '
    + 'calibrating ranked tier ("set_rank", e.g. "钻5 2星" or "传说 #1200"), or calibrating/resetting arena wins and losses ("set_arena" / "reset_arena").',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: {
        type: 'string',
        enum: ['status', 'deck_note', 'import_deck', 'clear_deck', 'import_opp_deck', 'clear_opp_deck', 'set_rank', 'set_arena', 'reset_arena'],
        description: 'Operation to perform. Defaults to status.',
      },
      deckCode: { type: 'string', description: 'For import_deck: Blizzard deckstring or full in-game copied deck text.' },
      deckName: { type: 'string', description: 'Optional label for the imported deck.' },
      format: { type: 'string', enum: ['standard', 'wild', 'twist'], description: 'Ranked format for set_rank (defaults to standard or current match format).' },
      rank: { type: 'string', description: 'For set_rank: current tier and stars, e.g. "钻5 2星", "白金10", or "传说 #800". Empty clears it.' },
      starBonus: { type: 'integer', minimum: 1, maximum: 11, description: 'Optional season star bonus multiplier (1-11).' },
      wins: { type: 'integer', minimum: 0, maximum: 12, description: 'For set_arena: current arena wins.' },
      losses: { type: 'integer', minimum: 0, maximum: 3, description: 'For set_arena: current arena losses.' },
      arenaMode: { type: 'string', enum: ['arena', 'underground'], description: 'Arena mode: arena (5W/2L) or underground (12W/3L).' },
    },
  },
  tags: ['read', 'write'],
  summary: {
    zh: '记牌器与天梯/竞技场战绩：查本局手选打法笔记、剩余牌库概率/宇宙、对手已交牌与手牌滞留、导入代码或校准段位/胜负。',
    en: 'Deck tracker and ranked/arena progress: current player deck note, remaining deck odds, opponent played/hand tracking, deck code import, and rank/arena calibration.',
  },
};

const MATCHUP_DECL: Decl = {
  name: 'hearthstone_matchup',
  description:
    'Read or update local constructed ladder archetype intel for an opponent class (e.g. what meta decks that class plays right now, '
    + 'their signature core cards, and key removals/finishers to play around). '
    + 'Workflow: call with action="read" when a ranked game starts against a class. If no fresh cache (within 7 days) exists, '
    + 'use browser_search to look up current Hearthstone meta decks for that format and class (e.g. "炉石传说 标准 <职业> 主流卡组" or "HSReplay/Vicious Syndicate <class>"), '
    + 'distil 2-5 archetypes with coreCards and threats, and save them here with action="save". '
    + 'Subsequent turns automatically match the opponent\'s non-created plays against these archetypes.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: { type: 'string', enum: ['read', 'save', 'clear'], description: 'read (default), save, or clear cached archetypes for this format+class.' },
      format: { type: 'string', enum: ['standard', 'wild', 'twist'], description: 'Ladder format (defaults to current match format or standard).' },
      heroClass: { type: 'string', description: 'Opponent hero class in Chinese, e.g. 法师 / 潜行者 / 战士 (defaults to current opponent).' },
      archetypes: {
        type: 'array',
        description: 'For save: 1-8 mainstream meta archetypes for that class.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', description: 'Archetype name, e.g. 节奏贼.' },
            coreCards: { type: 'array', items: { type: 'string' }, description: '3-10 signature Chinese card names used to identify this deck.' },
            threats: { type: 'array', items: { type: 'string' }, description: 'Key board clears, finishers, or swing cards not yet played.' },
            strategy: { type: 'string', description: '1 short sentence on how to play against it.' },
          },
          required: ['name', 'coreCards'],
        },
      },
    },
  },
  tags: ['read', 'write'],
  summary: {
    zh: '天梯对手主流卡组库：读取或写入联网查到的对手职业主流构筑，对局中自动识别并提示未交出的关键牌。',
    en: 'Read or store meta archetypes for opponent classes so the companion can recognise decks and pending threats.',
  },
};

const BG_BOARD_DECL: Decl = {
  name: 'hs_bg_get_board',
  description:
    '【仅在酒馆战棋对局中使用】只读获取当前《炉石传说》酒馆战棋对局的最新实时面板快照（包含回合数、己方血量/护甲、酒馆等级、当前金币与升本费用、从左到右己方场面随从、手牌、当前激活的个人赛季机制槽位，以及可选的鲍勃酒馆商店列表）。\n\n'
    + '【什么时候该用】\n'
    + '- 玩家在招募阶段询问「现在买哪个好」「刷了新牌帮我看看」「这回合升本还是战力」「站位怎么调」，且在上一条招募快照之后玩家可能已经执行过刷新、买卖或升本操作时。\n'
    + '- 需要确认当前剩余金币、升本差价或商店冻结状态，而最近事件未包含最新变动时。\n\n'
    + '【什么时候不要用】\n'
    + '- 系统刚刚推送了本回合的招募阶段开始事件或机制抉择事件，且玩家尚未进行新操作时（直接基于事件快照回答即可，无需重复查询）。\n'
    + '- 当前处于战斗阶段、传统对战模式或对局已结束时。\n\n'
    + '【示例调用】\n'
    + '- 查询完整场面与商店：{"include_shop": true}\n'
    + '- 仅查看己方阵容、手牌与金币：{"include_shop": false}',
  parameters: {
    type: 'object',
    properties: {
      include_shop: {
        type: 'boolean',
        description: '是否在返回结果中包含当前鲍勃酒馆商店的待购随从与法术列表，默认 true。',
      },
    },
    required: [],
  },
  tags: ['read', 'snapshot'],
  summary: {
    zh: '【酒馆战棋】读战棋实时场面快照：血甲、本数、金币、升本费、阵容、手牌、赛季机制与商店。',
    en: '[Battlegrounds] Read live Battlegrounds board snapshot: health/armor, tier, gold, upgrade cost, board, hand, mechanics, and shop.',
  },
};

const BG_OPPONENT_HISTORY_DECL: Decl = {
  name: 'hs_bg_get_opponent_history',
  description:
    '【仅在酒馆战棋对局中使用】只读查询本局酒馆战棋中「已交手过的对手」在最后一次交战时的历史阵容快照（包含最后交手回合数、对手英雄名、当时血量与酒馆等级、开战前场上随从列表与关键词条）。\n\n'
    + '【什么时候该用】\n'
    + '- 进入招募阶段看到下轮对手是谁，想针对性调整站位（如防狂战斧、防火车王/烈毒、破圣盾）或判断对手战力时。\n'
    + '- 玩家询问「上次打这家他玩的什么流派」「已交手的几家都在玩什么」时。\n\n'
    + '【什么时候不要用】\n'
    + '- 查询本局尚未交手过的对手（日志无法获取未交手对手阵容；若已知下轮对手从未交手，直接告知玩家目前看不到即可）。\n'
    + '- 当前处于传统对战模式或未在对局中时。\n\n'
    + '【示例调用】\n'
    + '- 查询指定对手历史阵容：{"hero_name": "巫妖王"}\n'
    + '- 汇总本局所有已交手对手的最后一次阵容：{}',
  parameters: {
    type: 'object',
    properties: {
      hero_name: {
        type: 'string',
        description: '目标对手的英雄中文名（支持模糊匹配）。不传或留空时返回本局所有已交手对手的最近一次记录。',
      },
    },
    required: [],
  },
  tags: ['read'],
  summary: {
    zh: '【酒馆战棋】查已交手对手的最后一次开战阵容快照（不返未交手对手）。',
    en: '[Battlegrounds] Query last recorded combat board for opponents already met this match.',
  },
};

const LEARNING_DECL: Decl = {
  name: 'hearthstone_learning',
  description:
    '【仅传统对战使用】Local match learning and play-style profile. Records are kept on this machine only: no chat text, no opponent nickname/BattleTag, no account credentials, no upload. Actions: '
    + 'status (default) shows whether learning is enabled, how many eligible full matches were observed since enabling, how many preferences/strategy routes are qualified, and recent games (time, classes, result, turns, gameId; no nicknames); '
    + 'evidence shows the actual counts, thresholds, grouping keys (user/mode/deck fingerprint/opponent class/version), and notes on excluded or isolated buckets; '
    + 'review shows one factual advice-vs-action divergence and one next-time suggestion for the latest or given game; '
    + 'exclude / include hide or restore one game by gameId and recompute immediately (the stored fact stays); '
    + 'rebuild recomputes aggregates from retained facts; clear requires confirm=true twice within 30 seconds (first call only arms confirmation; without it only returns a prompt). '
    + 'Samples require at least 5 distinct games in the same scenario and a 70% share for a preference; strategy routes need at least 10 games and are observational only. '
    + 'If no sample reaches the threshold, nothing is injected into advice.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    properties: {
      action: {
        type: 'string',
        enum: ['status', 'evidence', 'review', 'exclude', 'include', 'rebuild', 'clear'],
        description: 'Operation to perform. Defaults to status.',
      },
      gameId: { type: 'string', description: 'For exclude/include/review: the stable game id shown by status (hashed, no player names).' },
      confirm: { type: 'boolean', description: 'For clear: must be true to actually clear all learning data; without it only shows a confirmation prompt.' },
    },
  },
  tags: ['read', 'write'],
  summary: {
    zh: '对局学习与打法画像：查看学习状态/依据、复盘对照、按 gameId 排除或恢复、重算与二次确认清空（本地保存，不含聊天全文/昵称）。',
    en: 'Local match learning and play-style profile: status/evidence/review, exclude or restore a game by id, rebuild, and confirmed clear.',
  },
};

const LOOKUP_CARD_DECL: Decl = {
  name: 'hs_lookup_card',
  description:
    '【全模式通用】只读检索本地炉石卡牌与战棋赛季机制数据库，返回随从、法术、英雄技能、畸变、饰品、任务、任务奖励或伙伴的准确中文名称、费用/星级、种族、基础攻血与官方效果文本。未指定 mode 时自动优先匹配当前活跃对局模式的卡池。\n\n'
    + '【什么时候该用】\n'
    + '- 战局快照或抉择弹窗中出现新版本刚更新、热修调整过，或拿不准具体触发条件的卡牌或战棋赛季机制时。\n'
    + '- 玩家直接询问某张卡牌或赛季机制的具体描述时。\n\n'
    + '【什么时候不要用】\n'
    + '- 常见基础牌且效果非常明确时，避免不必要调用拖慢回复节奏。\n\n'
    + '【示例调用】\n'
    + '- 按当前活跃模式查询：{"query": "自动机肖像"}\n'
    + '- 指定战棋卡池查询：{"query": "星元自动机", "mode": "battlegrounds"}',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '要查询的卡牌名称、赛季机制名称或核心关键字。',
      },
      mode: {
        type: 'string',
        enum: ['auto', 'constructed', 'battlegrounds'],
        description: '检索卡池优先级，默认 auto（优先当前活跃对局模式）。',
      },
    },
    required: ['query'],
  },
  tags: ['read'],
  summary: {
    zh: '双模式本地查卡：检索传统卡牌与战棋随从/酒馆法术/畸变/饰品/任务/伙伴精确文本。',
    en: 'Unified offline card & Battlegrounds mechanic lookup.',
  },
};

export const HEARTHSTONE_TOOL_DECLS: readonly Decl[] = [
  STATE_DECL, ADVICE_DECL, TRACKER_DECL, MATCHUP_DECL, DRAFT_DECL, META_DECL, PLAN_DECL,
  STYLE_DECL, HIS_STYLE_DECL, DIARY_DECL, RECENT_DECL, LAST_GAME_DECL, WATCH_DECL,
  BG_BOARD_DECL, BG_OPPONENT_HISTORY_DECL, LOOKUP_CARD_DECL, LEARNING_DECL,
];

export class HearthstoneWorld implements World {
  readonly id = HEARTHSTONE_ID;
  private host: WorldHost | null = null;
  private log: Logger | null = null;
  private readonly constructed: ConstructedEngine;
  private readonly parser: PowerLogParser;
  private readonly bg = new BattlegroundsEngine();
  private readonly router: ModeRouter;
  /** 对局学习：独立本地目录、原子写、坏档降级。 */
  private readonly learning: LearningStore;
  private learningObservedFromStart = false;
  private learningRecoveryTainted = false;
  private learningPausedDuringGame = false;
  private learningActiveGame = false;
  private learningClearedDuringGame = false;
  private learningClearPendingAt = 0;
  private learningClearWindowMs = 30_000;
  private learningDeliveredEvents: DeliveredEventLike[] = [];
  private learningRuns = new Set<string>();
  private tail: PowerLogTail | null = null;
  private status: WatchStatus = { phase: 'no-log', path: null, note: '还没开始读日志。' };
  /**
   * start() 时处理 log.config 的结果。
   *
   * 补过（changed=true）就说明这次还没重启过炉石 —— 在用户重启之前，
   * 日志里不可能有对局数据，这时亮红灯是**如实报告**，不是误报。
   */
  private powerLog: PowerLogResult | null = null;
  /** 最近一次定位到日志后尝试关闭 client.config 10MB 上限的结果（与日志可读性分开记录）。 */
  private logLimitResult: LogLimitResult | null = null;
  /**
   * 播放器在不在跑（「听歌时让路」用）。
   *
   * 由定时器维护、`onLines` 里同步读 —— 那边是同步函数，不能在里面 await 列进程。
   * 开关没开时常为 false，探测也直接跳过，不白花这一两百毫秒。
   */
  private musicRunning = false;
  private peerTimer: ReturnType<typeof setInterval> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private lastSnapshot: GameSnapshot | null = null;
  private announcedStart = false;
  private pushedEnd = false;
  /**
   * 这一局的换牌阶段说过了没有。
   *
   * **一局只有一次机会**:换牌窗口短则十几秒,过完 `MULLIGAN_STATE` 就变 DONE,
   * 之后再说「建议换掉哪张」纯属马后炮。所以宁可不提,也不在换完之后补一句。
   */
  private pushedMulligan = false;
  /** 面板「要建议」的序号,只用来让每条事件有自己的 senderKey。 */
  private askSeq = 0;
  /** 日志断供只报一次。轮询是每几百毫秒一次,不设这个会连珠炮。 */
  private logFullNoted = false;
  /** 明确捕获到 Truncating log 截断行后的停写原因与修复指引（仅在切换新 Power.log 或重启时清除，不被后续回合覆盖）。 */
  private logStalledReason: string | null = null;
  /** 查过日志上限的安装目录 —— 一次启动只查一遍,别每换一次日志就摸一次别人的配置文件。 */
  private readonly logLimitChecked = new Set<string>();
  /** 每回合记一个点,供复盘。 */
  private timeline: TimelinePoint[] = [];
  private lastRecordedTurn = -1;
  /** 已经报过「轮到我」的最大回合号,避免同回合重复开口。 */
  private lastAnnouncedTurn = -1;
  /** 已排入队列等待投递的回合号（防止同一回合在未投递前被连续日志块重复排队）。 */
  private queuedTurn = -1;
  /** 已调 render() 但尚未收到 settled 的时间戳（ms），用于识别宿主静默取消后的残留占位。 */
  private queuedTurnRenderedAt = 0;
  /** 入队时刻（ms）。只用于「从未 render」的隐藏占位有界恢复；render 后不按时间判死。 */
  private queuedTurnQueuedAt = 0;
  /** 同回合允许重排，因此只用 senderKey 不够；每次排队都有单调递增的 attempt。 */
  private turnAttemptSeq = 0;
  private queuedTurnAttempt = 0;
  /**
   * 本实例身份。宿主只按 `source === world.id` 广播 onEventsSettled，stop/重载后新旧实例
   * 同 id、同 senderKey、attempt 又从 1 开始；没有这一层隔离，旧实例的迟到回执会结算新实例。
   * 与 attempt 组成不可复用的复合身份。
   */
  private readonly turnInstanceId = randomUUID();
  /** attempt -> 本次 render 的实际建议；settled 还需匹配 meta.attempt 与宿主 cursor。 */
  private pendingTurns = new Map<number, TurnAttempt>();
  /** 已回收但已 render/append 的 attempt；迟到 delivered 仍须结算自己的账，绝不能误删或串到 B。 */
  private retiredTurnAttempts = new Map<number, TurnAttempt>();
  /** 已入队尚未 render() 的战棋招募延迟事件（senderKey -> { queuedAt, trigger }），防止同回合跨轮询堆叠多份快照。 */
  private readonly pendingBgRecruitDeferred = new Map<string, { queuedAt: number; trigger: 'debounce' | 'piggyback' }>();
  /** 同回合上次已实际 render 交付的战棋招募文本，避免无可见变化的内部 tag 抖动重复刷屏。 */
  private readonly lastBgRecruitRendered = new Map<string, string>();
  private lastBgRecruitRenderedText = '';
  private lastBgRecruitMatchId = '';
  /** 竞技场代次号：每次清空竞技场/重置选牌/停止时递增，防止在途 LLM 推演写回旧数据。 */
  private arenaGeneration = 0;
  /** stop 切代后，迟到的第二意见只结算用量，不再拼进工具回执。 */
  private lifecycleGeneration = 0;
  /** 当前实例发出的模型请求；stop 先取消，再等这些请求完成用量结算。 */
  private readonly llmInflight = new Set<Promise<LlmResult | null>>();
  private readonly llmControllers = new Set<AbortController>();
  /**
   * 心跳用：最近一次「日志里读到新的回合号」的时刻，和那次的回合号。
   *
   * 为什么要存状态，见 `logTailHasTurn` 的注释 —— 判据不能只看窗口里有没有 TURN，
   * 因为窗口是**字节窗**，日志写得快时 TURN 会被挤出去。
   */
  private heartbeatTurn = -1;
  private heartbeatAt = 0;
  /**
   * 上一条建议推的是哪张牌，以及它连着被推了几个回合。
   *
   * 2026-10-30 实测：一局里 T11–T19 连着五个回合都推「大力扣杀」，她跟着说了五遍。
   * 根因在 `briefAdvice` —— 它每回合独立算，不知道上回合推过什么。这里在外面记一手，
   * 把「这是第几遍」写进事件正文，她才有依据换说法或者闭嘴。
   */
  private lastAdvicePick = '';
  private advicePickStreak = 0;
  /** 这一局每回合建议推了哪张牌。对局结束时和实际动作合并，写进归档。 */
  private turnAdvice = new Map<number, string>();
  /** 这一局是否已经写进存档,避免结束信号重复触发。 */
  private archivedThisGame = false;
  private readonly archivePath: string;
  /**
   * 风格档案放哪。
   *
   * 和存档、竞技场那些一样落 dataDir —— 这里**故意不引入可同步的记忆目录**：
   * 音乐那边有一份跨设备的口味档案，是因为它的逐日记录本来就要跨设备；
   * 炉石的状态(上一局、牌组、笔记)全在本机，单独给风格开一个同步口子，
   * 只会让「两台机器谁的档案算准」变成一个新问题。要同步的时候，跟这些一起做。
   */
  private readonly styleDir: string;
  /** 对局档案（追加式，留最近 50 局）。 */
  private readonly gamesPath: string;
  /**
   * 已经为她跳过的那几局(指纹)。**一局只庆祝一次。**
   *
   * 必须有这个集合:启动时 tail 会把整份 Power.log 从头放一遍,那一局的结束点必然再出现。
   * 只靠 `pushedEnd` 挡不住 —— 那个标志是内存里的,pushedEnd 一重启就是 false。
   * 结果是每次重启都对着同一场胜利再欢呼一次:第一次是惊喜,第三次是抽风。
   */
  private celebrated = new Set<string>();
  private readonly celebratedPath: string;
  /** 补历史读到的那一局结束,等补完之后再决定要不要为它跳(见 flushPendingEnd)。 */
  private pendingEnd: { result: GameSnapshot['result']; text: string; key: string } | null = null;
  /**
   * 上一次「惊讶」发生在第几回合。
   *
   * 一个回合只惊一次:实测对手一套随机召唤能连着落地三只跨职业随从,
   * 分批推送就是连环三条。惊讶是情绪,不是通报 —— 同一回合第二次就没意思了。
   */
  private lastSurpriseTurn = -1;
  private pendingTimer: ReturnType<typeof setInterval> | null = null;
  /** 已经提醒过日志余量的那几份日志(按路径),记已说到第几档。 */
  /** 已选的竞技场牌(卡 id 或原名),拼成一副牌用来算曲线。 */
  private arenaDeck: string[] = [];
  private readonly arenaPath: string;
  /** 她自己在竞技场里攒的打法笔记:职业 → 内容。见 `hearthstone_meta`。 */
  private arenaMeta: Record<string, { notes: string; savedAt: string }> = {};
  private readonly metaPath: string;
  /**
   * 「这套牌怎么赢」的推演结果 —— 由模型算,不是卡表算的。
   *
   * 存本地是因为它贵:一次调用几秒钟、一点钱。卡组没变就没理由重算,
   * 而选牌过程中她会问很多次「现在这套牌怎么样」。
   */
  private arenaPlan: { text: string; savedAt: string; model: string; heroClass: string; deck: string[] } | null = null;
  private readonly planPath: string;
  /**
   * 模型密钥。**不读 config.json** —— 只从部署 .env 取,和设置界面里存 key 的地方一致。
   * 优先本扩展专用槽位，其次读取通用 DEEPSEEK_API_KEY。
   */
  private readonly llmKey: string;
  private readonly progress: ProgressStore;
  private readonly archetypes: ArchetypeStore;
  private readonly deckPath: string;
  private readonly oppDeckPath: string;
  private myDecks: DeckBook = { activeId: null, decks: [] };
  private oppDecks: DeckBook = { activeId: null, decks: [] };
  // 记牌器 activeId 跨局保留。本局手选只在内存有效，面板也必须持有这一局的键。
  private noteMatch: { key: string; deckId?: string; issue?: string } | null = null;
  private get importedDeck() {
    return this.myDecks.activeId ? (this.myDecks.decks.find((d) => d.id === this.myDecks.activeId) ?? null) : null;
  }
  private get oppImportedDeck() {
    return this.oppDecks.activeId ? (this.oppDecks.decks.find((d) => d.id === this.oppDecks.activeId) ?? null) : null;
  }
  private readonly opts: HearthstoneWorldOptions;

  constructor(opts: HearthstoneWorldOptions) {
    this.opts = opts;
    // 解析器的时间用可注入时钟（离线测试可稳定控制动作观测时刻），格式与本地 nowIso 一致。
    this.constructed = new ConstructedEngine(() => isoAtMs(this.nowMs()));
    this.parser = this.constructed.parser;
    this.learning = new LearningStore(join(opts.dataDir, 'hearthstone-learning'), {
      log: {
        info: (m) => this.log?.info(m),
        warn: (m) => this.log?.warn(m),
      },
      getSettings: () => this.learningSettings(),
      now: () => isoAtMs(this.nowMs()),
    });
    this.router = new ModeRouter({
      bg: this.bg,
      constructed: this.constructed,
      nowMs: () => this.nowMs(),
    });
    this.parser.setHistoryLimit(opts.cfg.historySize);
    this.archivePath = join(opts.dataDir, 'hearthstone-last-game.json');
    this.styleDir = opts.dataDir;
    this.gamesPath = join(opts.dataDir, 'hearthstone-games.jsonl');
    this.celebratedPath = join(opts.dataDir, 'hearthstone-celebrated.json');
    this.arenaPath = join(opts.dataDir, 'hearthstone-arena.json');
    this.metaPath = join(opts.dataDir, 'hearthstone-arena-meta.json');
    this.planPath = join(opts.dataDir, 'hearthstone-arena-plan.json');
    this.deckPath = join(opts.dataDir, 'hearthstone-deck.json');
    this.oppDeckPath = join(opts.dataDir, 'hearthstone-opp-deck.json');
    this.progress = new ProgressStore(opts.dataDir);
    this.archetypes = new ArchetypeStore(opts.dataDir);
    this.llmKey = pickKey(opts.secret, [
      'CORTICO_HEARTHSTONE_DEEPSEEK_API_KEY',
      'DEEPSEEK_API_KEY',
    ]);
    this.loadArenaDeck();
    this.loadArenaMeta();
    this.loadArenaPlan();
    this.loadCelebrated();
    this.myDecks = this.loadDeckBook(this.deckPath);
    this.oppDecks = this.loadDeckBook(this.oppDeckPath);
  }

  /* ---------- 对局学习（仅传统对战；暂停/坏档不影响陪打） ---------- */

  private learningEnabledNow(): boolean {
    return this.cfg.learningEnabled !== false;
  }

  private learningSettings(): LearningSettings {
    return normalizeLearningSettings({
      enabled: this.learningEnabledNow(),
      minGames: this.cfg.learningMinGames,
      minShare: this.cfg.learningMinShare,
      minStrategyGames: this.cfg.learningMinStrategyGames,
      keepGames: this.cfg.learningKeepGames,
    });
  }

  private learningVersionKey(): string {
    try {
      const build = getCatalogLayerSummary().hsBuild;
      return build ? `hs-${build}` : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  /** 卡组指纹按模式隔离：竞技场只看竞技场牌组（无则 unknown），绝不拿导入构造码覆盖；构造才看导入码。 */
  private learningDeckFingerprint(snapshot?: GameSnapshot | null): string {
    try {
      if (snapshot) {
        const meta = snapshot.meta;
        if (arenaModeFromMeta(meta)) {
          return this.arenaDeck.length ? shortHash(this.arenaDeck.join(','), 16) : 'unknown';
        }
        const gt = (meta?.gameType ?? '').toUpperCase();
        const constructed = gt === 'GT_RANKED' || gt === 'GT_CASUAL' || gt === 'GT_VS_FRIEND' || gt === 'GT_TAVERNBRAWL' || gt === 'GT_VS_AI';
        if (!constructed) return 'unknown';
        const deck = this.importedDeck;
        return deck?.code ? shortHash(deck.code, 16) : 'unknown';
      }
      const deck = this.importedDeck;
      if (deck?.code) return shortHash(deck.code, 16);
    } catch { /* 取不到就标 unknown */ }
    return 'unknown';
  }

  private learningModeOf(snapshot: GameSnapshot | null): string {
    const gt = snapshot?.meta?.gameType?.trim() || '';
    if (!gt || gt === 'UNKNOWN') return 'unknown';
    const ft = snapshot?.meta?.formatType?.trim() || '';
    return `${gt}:${ft || 'unknown'}`;
  }

  private learningScope(snapshot: GameSnapshot | null): ScopeContext {
    return {
      // 稳定本地用户键：不按 localPlayerId 座位分桶（同一用户换边同桶）
      profileKey: 'local-user',
      mode: this.learningModeOf(snapshot),
      deckFingerprint: this.learningDeckFingerprint(snapshot),
      myClass: snapshot?.me?.heroClass || 'unknown',
      oppClass: snapshot?.opponent?.heroClass || 'unknown',
      versionKey: this.learningVersionKey(),
    };
  }

  private cardInKeepList(cardId: string, name: string, keep: readonly string[]): boolean {
    if (!keep.length) return false;
    const flat = (name || '').replace(/\s+/g, '');
    const id = (cardId || '').trim().toUpperCase();
    for (const raw of keep) {
      const key = raw.replace(/\s+/g, '');
      if (!key) continue;
      if (key.toUpperCase() === id) return true;
      if (!flat) continue;
      if (key.length < 2) { if (flat === key) return true; continue; }
      if (flat.includes(key) || key.includes(flat)) return true;
    }
    return false;
  }

  private learningAdviceInput(snapshot: GameSnapshot): LearningAdviceInput {
    const state: VisibleState = visibleStateFromGame(snapshot);
    let myMulligan: LearningAdviceInput['myMulligan'];
    if (isMulliganOpen(snapshot)) {
      const keep = parseKeepCards(this.cfg.keepCards);
      const cards: OpeningCard[] = (snapshot.me.handCards ?? [])
        .filter((c) => c.cardId && !isCoinCard(c.cardId))
        .map((c) => ({
          entityId: c.id,
          cardId: c.cardId,
          name: cardName(c.cardId) || '',
          cost: c.cost,
          kept: null,
          core: this.cardInKeepList(c.cardId, c.name || '', keep),
        }));
      if (cards.length >= 2) {
        const first = (snapshot.firstPlayerId || snapshot.activePlayerId) === snapshot.me.playerId;
        myMulligan = { first, cards };
      }
    }
    return { ...state, ...(myMulligan ? { myMulligan } : {}) };
  }

  private learningAdviceContext(snapshot: GameSnapshot | null): LearningAdviceContext | undefined {
    if (!snapshot || snapshot.ended || !this.learningEnabledNow()) return undefined;
    try {
      const ctx = this.learning.adviceContext(this.learningScope(snapshot), this.learningAdviceInput(snapshot));
      return ctx.enabled ? ctx : undefined;
    } catch (error) {
      this.log?.warn(`读取学习上下文失败（已忽略，不影响陪打）：${(error as Error).message}`);
      return undefined;
    }
  }

  private noteLearningDelivered(ev: DeliveredEventLike): void {
    if (!this.learningEnabledNow()) return;
    if (!this.learningActiveGame && !this.parser.inGame) return;
    if (ev.run) this.learningRuns.add(ev.run);
    this.learningDeliveredEvents.push(ev);
    if (this.learningDeliveredEvents.length > 120) this.learningDeliveredEvents = this.learningDeliveredEvents.slice(-120);
  }

  private buildLearningFact(snapshot: GameSnapshot, initial: boolean): { fact: StoredFact; result: StoredResult } {
    const localId = snapshot.localPlayerId ?? this.parser.localPlayerId();
    const mode = this.learningModeOf(snapshot);
    const knownMode = mode !== 'unknown';
    const recoveryOk = this.router.context.recovery.syncStatus === 'FULL'
      && this.router.context.recovery.recoveryReason === 'NONE';
    const observedStart = this.learningObservedFromStart && !initial && recoveryOk && !this.learningRecoveryTainted;
    const endedBy: EndedByValue = snapshot.endedBy ?? 'unknown';
    const result: LearningResultValue = snapshot.result ?? 'unknown';
    const resultKnown = result === 'won' || result === 'lost' || result === 'tied';
    let eligible = true;
    let excludedReason: string | undefined;
    if (!observedStart) {
      eligible = false;
      excludedReason = initial
        ? 'history_replay'
        : (this.learningRecoveryTainted || !recoveryOk)
          ? (recoveryOk ? 'recovery_or_reconnect' : `recovery_${this.router.context.recovery.recoveryReason.toLowerCase()}`)
          : 'mid_game_or_partial';
    } else if (!knownMode) {
      eligible = false;
      excludedReason = 'unknown_mode';
    } else if (!resultKnown) {
      eligible = false;
      excludedReason = 'unknown_result';
    } else if ((this.cfg.localPlayerId !== '1' && this.cfg.localPlayerId !== '2')
      && this.parser.diagnostics().localDetectedBy === 'default') {
      // 自动身份仍停在 default（既没显式配置，也没按手牌确认本地玩家）：本局不可用于学习
      eligible = false;
      excludedReason = 'identity_unresolved';
    }
    const keep = parseKeepCards(this.cfg.keepCards);
    const mf = this.parser.mulliganFacts();
    const opening = mf
      ? {
        first: mf.first,
        cards: mf.cards.map((c) => ({
          entityId: c.entityId,
          cardId: c.cardId,
          name: c.name,
          cost: c.cost,
          kept: c.kept,
          core: this.cardInKeepList(c.cardId, c.name, keep),
        })),
      }
      : null;
    const stateByTurn = new Map<number, VisibleState>();
    for (const p of this.parser.turnTimeline()) {
      if (!p.state || p.turn <= 0 || stateByTurn.has(p.turn)) continue;
      stateByTurn.set(p.turn, visibleStateFromGame(p.state));
    }
    const actions: FactAction[] = LearningStore.toFactActions(this.parser.allActions(2000));
    const startedAt = snapshot.startedAt || isoAtMs(this.nowMs());
    const endedAt = isoAtMs(this.nowMs());
    const identity = this.parser.identitySeed();
    const gameId = computeGameId(identity);
    const fact: StoredFact = {
      gameId,
      schemaVersion: 1,
      startedAt,
      endedAt,
      mode,
      versionKey: this.learningVersionKey(),
      deckFingerprint: this.learningDeckFingerprint(snapshot),
      myClass: snapshot.me.heroClass || 'unknown',
      oppClass: snapshot.opponent.heroClass || 'unknown',
      localPlayerId: localId || 'unknown',
      profileKey: 'local-user',
      eligible,
      ...(excludedReason ? { excludedReason } : {}),
      turns: snapshot.turn,
      ...(snapshot.firstPlayerId && localId ? { first: snapshot.firstPlayerId === localId } : {}),
      ...(opening ? { opening } : { opening: null }),
      turnStates: [...stateByTurn.entries()].sort((a, b) => a[0] - b[0]).map(([turn, state]) => ({ turn, state })),
      actions,
    };
    return { fact, result: { gameId, result, endedBy, turns: snapshot.turn } };
  }

  /**
   * 当前对局在事件库里对应的时间窗（幂等、无墙钟依赖）。
   * 优先 Power.log CREATE_GAME→末条日志的局内时间窗；日志窗不覆盖观测时刻时退回观测起止 ±1.5 秒。
   */
  private learningStoreWindow(fact: StoredFact): { fromMs: number; toMs: number; fromTs: string; toTs: string } | null {
    const obsFrom = Date.parse(fact.startedAt);
    const obsTo = Date.parse(fact.endedAt);
    const combine = (tod: string, offset: string, datePart: string): number | null => {
      const m = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(tod ?? '');
      if (!m) return null;
      const ms = Number((m[4] ?? '').slice(0, 3).padEnd(3, '0') || 0);
      const t = Date.parse(`${datePart}T${m[1]}:${m[2]}:${m[3]}.${String(ms).padStart(3, '0')}${offset}`);
      return Number.isFinite(t) ? t : null;
    };
    const make = (a: number, b: number) => {
      const fromMs = Math.min(a, b) - 1500;
      const toMs = Math.max(a, b) + 1500;
      return { fromMs, toMs, fromTs: new Date(fromMs).toISOString(), toTs: new Date(toMs).toISOString() };
    };
    const datePart = /^(\d{4}-\d{2}-\d{2})/.exec(fact.startedAt)?.[1];
    const offset = /T[^+-]*(Z|[+-]\d{2}:\d{2})$/.exec(fact.startedAt)?.[1] ?? 'Z';
    const lw = this.parser.gameLogWindow();
    if (datePart && lw.start && lw.end) {
      const aTime = combine(lw.start, offset, datePart);
      const bTime = combine(lw.end, offset, datePart);
      if (aTime !== null && bTime !== null) {
        const bAdj = bTime < aTime ? bTime + 24 * 60 * 60 * 1000 : bTime;
        const logWin = make(aTime, bAdj);
        const covers = !Number.isFinite(obsFrom) || !Number.isFinite(obsTo)
          || (obsFrom >= logWin.fromMs && obsFrom <= logWin.toMs);
        if (covers) return logWin;
      }
    }
    if (Number.isFinite(obsFrom) && Number.isFinite(obsTo)) return make(obsFrom, obsTo);
    return null;
  }

  private storeLearningEvents(window: { fromMs: number; toMs: number; fromTs: string; toTs: string } | null): { delivered: DeliveredEventLike[]; says: SayEventLike[] } {
    const delivered: DeliveredEventLike[] = [];
    const says: SayEventLike[] = [];
    const runs = new Set<string>();
    const store = this.host?.store;
    if (!store || typeof store.range !== 'function') return { delivered, says };
    const inWindow = (ts?: string): boolean => {
      if (!window) return true;
      if (!ts) return false;
      const t = Date.parse(ts);
      return Number.isFinite(t) && t >= window.fromMs && t <= window.toMs;
    };
    try {
      const hs = store.range({
        source: 'hearthstone', limit: 800,
        ...(window ? { fromTs: window.fromTs, toTs: window.toTs } : {}),
      }) ?? [];
      for (const ev of hs) {
        if (ev.source !== 'hearthstone') continue;
        if (ev.type !== 'hearthstone.turn' && ev.type !== 'hearthstone.mulligan' && ev.type !== 'hearthstone.ask' && ev.type !== 'hearthstone.alert') continue;
        if (!inWindow(ev.ts)) continue;
        const meta = ev.meta as Record<string, unknown> | undefined;
        if (ev.type === 'hearthstone.turn') {
          // turn 事件必须是本实例发出的（校验 meta.hearthstoneTurnInstance）；不匹配/缺失直接跳过，不授权 run
          if (meta?.hearthstoneTurnInstance !== this.turnInstanceId) continue;
        } else if (ev.run && !this.learningRuns.has(ev.run)) {
          // 其它 hs 事件若带 run 且不是本实例已知 run，同样拒绝
          continue;
        }
        if (meta?.learningDiscarded === true) continue;
        const deliveredFlag = (ev as EventEnvelope & { delivered?: boolean }).delivered;
        if (ev.contextDelivery === 'archive-only' && deliveredFlag !== true) continue;
        delivered.push({
          ...(typeof ev.cursor === 'number' ? { cursor: ev.cursor } : {}),
          ...(ev.ts ? { ts: ev.ts } : {}),
          type: ev.type,
          ...(ev.senderKey ? { senderKey: ev.senderKey } : {}),
          text: ev.text ?? '',
          delivered: deliveredFlag !== false,
          ...(ev.source ? { source: ev.source } : {}),
          ...(meta ? { meta } : {}),
          ...(ev.run ? { run: ev.run } : {}),
          ...(ev.origin ? { origin: ev.origin } : {}),
          ...(ev.contextDelivery ? { contextDelivery: ev.contextDelivery } : {}),
        });
      }
      const pet = store.range({
        source: 'desktop-pet', limit: 2000,
        ...(window ? { fromTs: window.fromTs, toTs: window.toTs } : {}),
      }) ?? [];
      for (const ev of pet) {
        if (!inWindow(ev.ts)) continue;
        const meta = ev.meta as Record<string, unknown> | undefined;
        const candidate: SayEventLike = {
          ...(typeof ev.cursor === 'number' ? { cursor: ev.cursor } : {}),
          ...(ev.ts ? { ts: ev.ts } : {}),
          ...(ev.type ? { type: ev.type } : {}),
          ...(ev.source ? { source: ev.source } : {}),
          ...(ev.senderKey ? { senderKey: ev.senderKey } : {}),
          text: ev.text ?? '',
          ...(meta ? { meta } : {}),
          ...(ev.run ? { run: ev.run } : {}),
          ...(ev.origin ? { origin: ev.origin } : {}),
          ...(ev.contextDelivery ? { contextDelivery: ev.contextDelivery } : {}),
        };
        // 严格白名单：普通消息 / 非 self / 非 say / 空 beats / 未完成事件直接丢弃，连内存都不进。
        if (!isTrustedSpokenSay(candidate)) continue;
        says.push(candidate);
      }
    } catch (error) {
      this.log?.warn(`读取事件库做学习对照失败（已忽略）：${(error as Error).message}`);
    }
    void runs;
    return { delivered, says };
  }

  private recordLearningGame(snapshot: GameSnapshot, initial: boolean): void {
    const clearedDuringGame = this.learningClearedDuringGame;
    this.learningActiveGame = false;
    this.learningClearedDuringGame = false;
    const liveDelivered = this.learningDeliveredEvents;
    this.learningDeliveredEvents = [];
    const keys = this.currentLearningGameKeys();
    const gameId = keys?.gameId ?? null;
    if (clearedDuringGame) return;
    if (!this.learningEnabledNow() || this.learningPausedDuringGame) {
      // 暂停局（含暂停中打完再恢复/重启）写持久跳过屏障，零事实；屏障只含哈希 gameId/startKey 别名
      if (keys) this.learning.skipGame(keys.gameId, keys.aliases);
      this.learningRuns.clear();
      return;
    }
    // 之前暂停/清空过并已写屏障的同一局（含 early startKey 别名；重启 initial 或非 initial 补报）一律零事实；
    // 命中具体局后把 startKey 别名提升为该局最终 id，避免次日同时间另一局被起始键误挡
    if (gameId) {
      try {
        const startKeyId = computeGameId(this.parser.startKey());
        // 存储屏障只在未锚定时写 startKey 别名；解析时始终携带 startKey 以便早清空/暂停的同局命中并别名提升
        const resolveAliases = keys?.aliases?.length ? keys.aliases : (startKeyId !== gameId ? [startKeyId] : []);
        const verdict = this.learning.resolveLearningBlock(gameId, resolveAliases);
        if (verdict.blocked) {
          this.learningRuns.clear();
          return;
        }
      } catch (error) {
        this.log?.warn(`学习屏障解析失败（已忽略本局，避免误记）：${(error as Error).message}`);
        this.learningRuns.clear();
        return;
      }
    }
    const { fact, result } = this.buildLearningFact(snapshot, initial);
    let outcome;
    try {
      outcome = this.learning.recordGame(fact, result);
    } catch (error) {
      this.log?.warn(`记录对局学习事实失败（已忽略，不影响陪打）：${(error as Error).message}`);
      return;
    }
    if (outcome !== 'recorded') return;
    try {
      const window = this.learningStoreWindow(fact);
      const fromStore = this.storeLearningEvents(window);
      // runs 白名单只来自本实例自己的 pushEvent/onEventsSettled（liveDelivered 已含 note 记录的 run）
      const runs = new Set<string>(this.learningRuns);
      for (const e of liveDelivered) if (e.run) runs.add(e.run);
      this.learningRuns = new Set<string>();
      const mergeKey = (e: DeliveredEventLike): string => `${e.type}|${e.senderKey ?? ''}|${e.cursor ?? e.ts ?? ''}`;
      const deliveredMap = new Map<string, DeliveredEventLike>();
      for (const e of [...liveDelivered, ...fromStore.delivered]) deliveredMap.set(mergeKey(e), e);
      const says = fromStore.says;
      if (deliveredMap.size || says.length) {
        const correlated = correlateSuggestions({
          gameId: fact.gameId,
          actions: fact.actions,
          turnStates: fact.turnStates,
          deliveredEvents: [...deliveredMap.values()],
          says,
          runs: [...runs],
          gameDate: fact.startedAt,
        });
        this.learning.recordSuggestions(fact.gameId, correlated.suggestions, correlated.ruleErrors);
      }
    } catch (error) {
      this.log?.warn(`关联学习建议对照失败（已忽略，不影响陪打）：${(error as Error).message}`);
    }
  }

  private currentLearningGameKeys(): { gameId: string; aliases: string[] } | null {
    try {
      // 待识别阶段 router 仍缓存 CREATE_GAME 起的前若干行，parser 尚未看到本局：从 pending 提取同格式键
      if (this.router.state === 'DETECTING') {
        const pending = this.pendingLearningKeys();
        if (pending) return pending;
      }
      if (!this.parser.inGame) return null;
      const finalId = computeGameId(this.parser.identitySeed());
      const startId = computeGameId(this.parser.startKey());
      // 只要 GAME_SEED 尚未可靠捕获（即使已有日志日期/路径 sessionStamp），最终键仍可能随后续行变化，
      // 必须同时保留开局 startKey 别名；GAME_SEED 已捕获后最终键稳定，不再保留裸 startKey 以免跨日同时间不同 seed 误挡。
      const aliases = finalId === startId ? [] : (this.parser.hasGameSeed() ? [] : [startId]);
      return { gameId: finalId, aliases };
    } catch { return null; }
  }

  /** DETECTING 缓冲行的同格式键（与 parser 后续 identitySeed/startKey 完全一致）。 */
  private pendingLearningKeys(): { gameId: string; aliases: string[] } | null {
    try {
      const pending = this.router.pendingConstructedStart();
      if (!pending) return null;
      const stamp = this.learningSessionStamp();
      const logTs = pending.logTs || 'unknown';
      const finalId = computeGameId(`${logTs}|${stamp}|${pending.gameSeed}`);
      const startId = computeGameId(`${logTs}|${stamp}`);
      const aliases = finalId === startId ? [] : (pending.gameSeed ? [] : [startId]);
      return { gameId: finalId, aliases };
    } catch { return null; }
  }

  private currentLearningGameId(): string | null {
    return this.currentLearningGameKeys()?.gameId ?? null;
  }

  /** 暂停发生当时即写持久跳过屏障（含 startKey 别名，早于 GAME_SEED/结算也命中同一局）。 */
  private markLearningPausedBarrier(): void {
    const keys = this.currentLearningGameKeys();
    if (!keys) return;
    if (!this.learning.skipGame(keys.gameId, keys.aliases)) {
      this.log?.warn('暂停局跳过屏障写入失败（将仍不记录本局学习）');
    }
    this.learningPausedDuringGame = true;
  }

  private clearLearningAll(): boolean {
    const keys = this.currentLearningGameKeys();
    const ok = this.learning.clear(keys ? [keys.gameId, ...keys.aliases] : []);
    if (!ok) {
      this.log?.warn('学习记录清空失败：无法写入磁盘（旧记录保持未清除）。');
      return false;
    }
    if (this.learningActiveGame) this.learningClearedDuringGame = true;
    this.learningDeliveredEvents = [];
    this.learningRuns.clear();
    this.learningClearPendingAt = 0;
    return true;
  }

  private learningClearArmed(): boolean {
    return this.learningClearPendingAt > 0
      && this.nowMs() - this.learningClearPendingAt <= this.learningClearWindowMs;
  }

  private learningReceipt(args: Record<string, unknown>): string {
    const action = typeof args.action === 'string' ? args.action : 'status';
    const gameId = typeof args.gameId === 'string' ? args.gameId.trim() : '';
    const snapshot = this.lastSnapshot ?? this.parser.snapshot();
    if (action === 'status') return this.learning.formatStatus();
    if (action === 'evidence') return this.learning.formatEvidence(this.learningScope(snapshot));
    if (action === 'review') return this.learning.formatReview(this.learningScope(snapshot), gameId || undefined);
    if (action === 'exclude') {
      if (!gameId) return 'exclude 需要提供 gameId（可从 status 的最近对局列表里找）。';
      try {
        const ok = this.learning.exclude(gameId);
        return ok
          ? `已排除 ${gameId} 并立刻重算统计（原事实保留但不计偏好/策略）。`
          : `没有找到可排除的对局：${gameId}`;
      } catch (error) {
        return `排除失败：${(error as Error).message}`;
      }
    }
    if (action === 'include') {
      if (!gameId) return 'include 需要提供 gameId。';
      try {
        const ok = this.learning.include(gameId);
        return ok
          ? `已恢复 ${gameId} 并立刻重算统计。`
          : `对局 ${gameId} 不在排除列表里（或记录不存在）。`;
      } catch (error) {
        return `恢复失败：${(error as Error).message}`;
      }
    }
    if (action === 'rebuild') {
      try {
        const d = this.learning.rebuild();
        return `已按保留事实重建聚合：可用 ${d.eligibleGames} 局，达标偏好 ${new Set(d.preferences.filter((p) => p.qualified).map((p) => `${p.scopeKey}|${p.category}|${p.scenarioKey}`)).size} 条，可展示策略路线 ${d.strategies.filter((s) => s.displayable).length} 条。`;
      } catch (error) {
        return `重算失败：${(error as Error).message}`;
      }
    }
    if (action === 'clear') {
      const confirmed = args.confirm === true;
      const armed = this.learningClearArmed();
      if (!confirmed) {
        return armed
          ? '清空对局学习记录尚未完成：请在 30 秒内再次调用并带 confirm=true 二次确认；本次未清空。'
          : '清空对局学习记录不可恢复：请带 confirm=true 调用，并在 30 秒内再次确认；本次未清空。';
      }
      if (!armed) {
        this.learningClearPendingAt = this.nowMs();
        return '清空对局学习记录需要二次确认：请在 30 秒内再次调用 hearthstone_learning(action="clear", confirm=true)；本次未清空。';
      }
      this.learningClearPendingAt = 0;
      const ok = this.clearLearningAll();
      return ok
        ? '已清空对局学习记录（已写入清空屏障，旧补报不会复活）。'
        : '清空失败：学习记录写盘失败，旧记录未清除。';
    }
    return `hearthstone_learning 不认识 action=${action}；可用 status / evidence / review / exclude / include / rebuild / clear。`;
  }

  /** 只给 hearthstone_last_game 追加的复盘对照；无记录/暂停时返回空串（保持旧输出）。 */
  private learningReviewText(gameId?: string): string {
    if (!this.learningEnabledNow()) return '';
    try {
      const st = this.learning.status();
      if (!st.totalFacts) return '';
      const snapshot = this.lastSnapshot ?? this.parser.snapshot();
      const view = this.learning.review(this.learningScope(snapshot), gameId);
      if (!view.gameId) return '';
      return formatLearningReviewText(view);
    } catch {
      return '';
    }
  }

  /* ---------- 生命周期 ---------- */

  /**
   * 看一眼播放器在不在跑。只在「听歌时让路」打开时才真去查进程列表（win32 是 tasklist，macOS 是 ps）。
   *
   * 单独拿出来是因为 `onLines` 是同步的 —— 那边不能 await，只能读这里维护的字段。
   * 查询失败按「没在跑」处理：宁可多说几句，也不要因为一次查询失败整场闭麦。
   */
  private async probePeers(): Promise<void> {
    if (!this.cfg.yieldToMusic) {
      this.musicRunning = false;
      return;
    }
    this.musicRunning = await isPeerRunning(peerProcessNames());
  }

  async start(host: WorldHost): Promise<void> {
    this.host = host;
    this.log = host.log;
    const catSummary = initCardCatalog(this.styleDir);
    this.log?.info(
      `双模式卡库就绪(build=${catSummary.hsBuild}, 赛季=${catSummary.bgSeasonTag}, `
      + `战棋=${catSummary.bgCount}, 传统=${catSummary.constructedCount}, 层=${catSummary.layersLoaded.join('>')})`,
    );
    const remoteMetaUrl = (this.cfg.cardCatalogMetaUrl ?? '').trim();
    if (remoteMetaUrl) {
      void syncRemoteCardCatalog({ dataDir: this.styleDir, remoteMetaUrl }).then((syncRes) => {
        if (syncRes.updated) {
          this.log?.info(`卡库已热更新至 build=${syncRes.hsBuild}（${(syncRes.updatedFiles ?? []).join(', ')}）`);
        }
      });
    }
    // Power 日志默认是**关的**：开关在用户目录的 log.config 里，很多人从来没建过。
    // 开启 autoConfigureLogs（默认开）时自动补齐并保留 .bak 备份；关闭后扩展仅只读现有日志。
    // 启动时清空已查安装目录与旧停写/配置失败状态，确保解除只读后即使复用实例重启也能重试并清除旧错。
    this.logLimitChecked.clear();
    this.logLimitResult = null;
    this.logFullNoted = false;
    this.logStalledReason = null;
    if (this.cfg.autoConfigureLogs !== false) {
      this.powerLog = ensurePowerLogging();
      if (this.powerLog.problem) {
        this.log?.warn(`炉石的 Power 日志开关没能处理:${this.powerLog.problem}`);
      } else {
        this.log?.info(`Power 日志:${describePowerLogging(this.powerLog)}`);
      }
    } else {
      this.powerLog = null;
      this.log?.info('Power 日志自动配置已关闭（autoConfigureLogs=false），仅只读现有日志。');
    }
    // 风格档案：容器先立起来。
    // 建骨架**不算她写东西**，所以这一步不看 styleWritable —— 关了也得有地方给她读，
    // 否则她连「我还没有立场」都不知道，只能临场编一个，比空着更糟。
    ensureStyle(this.styleDir);
    {
      const styleText = readStyle(this.styleDir);
      if (styleText === null) {
        this.log?.warn(`建不了打法档案（${stylePath(this.styleDir)}）：目录写不进去，她这一轮只能凭印象打。`);
      } else {
        const n = styleLineCount(styleText);
        this.log?.info(n
          ? `打法档案 ${n} 条：${stylePath(this.styleDir)}`
          : `打法档案还是空的：${stylePath(this.styleDir)}（她自己会往里添）`);
      }
    }
    // 他的那份：从已有的对局档案里数一遍。
    // 启动时也算一次，理由是跨版本 —— 老记录里没有 turnLog 的、或者归纳逻辑改过的，
    // 不重算就一直是旧结论。写盘那边做了内容比对，没变不会碰文件。
    this.refreshHisStyle();
    if (readHisStyle(this.styleDir) === null) {
      this.log?.warn(`他的打法档案还没建起来（${hisStylePath(this.styleDir)}）——对局档案可能是空的，或者是第一次装。`);
    }
    // 「听歌时让路」用：每 15 秒看一眼播放器在不在（开关没开就直接返回，不白跑进程查询）。
    void this.probePeers();
    this.peerTimer = setInterval(() => void this.probePeers(), 15_000);
    this.peerTimer.unref?.();
    this.parser.setHistoryLimit(this.opts.cfg.historySize);
    this.tail = new PowerLogTail({
      getPath: () => resolvePowerLog({ logPath: this.cfg.logPath, installDir: this.cfg.installDir }),
      onLines: (lines, initial) => this.onLines(lines, initial),
      onSwitch: (path) => this.onSwitch(path),
      onLogFull: (initial) => this.noteLogFull(initial),
      pollMs: () => this.cfg.pollMs,
      log: host.log,
    });
    this.tail.start();
    // 兜底:补历史跑完之后,日志往往就不再变了(那一局已经打完),后续批次不会来,
    // 挂在 pendingEnd 上的那句「赢了」会一直没有机会放出来。给一段宽限时间自己收尾。
    this.armPendingEndTimer();
    // tail 已经定位到文件时不要再调 onSwitch —— 它会二次清空 lastAnnouncedTurn/timeline,
    // 把刚补完的历史和刚算出的状态抹掉。只有它「从无到无」(找不到日志、不会回调)时才自己定位一次。
    if (!this.tail.currentPath) {
      this.onSwitch(resolvePowerLog({ logPath: this.cfg.logPath, installDir: this.cfg.installDir })?.path ?? null);
    }
    // 带版本号的启动行:改了代码但行为没变时,先看这一行就知道跑的到底是不是新代码
    host.log.info(`炉石陪打已启动:开始监视对局日志。(${BUILD_TAG})`);
  }

  private nowMs(): number {
    return this.opts.now?.() ?? Date.now();
  }

  async stop(): Promise<void> {
    this.noteMatch = null;
    // 第一动先切代：即使宿主忽略 AbortSignal 并迟到返回，plan 也只能记账，不能写盘。
    this.arenaGeneration += 1;
    this.lifecycleGeneration += 1;
    for (const controller of this.llmControllers) controller.abort();
    const inflight = [...this.llmInflight];
    if (this.peerTimer) {
      clearInterval(this.peerTimer);
      this.peerTimer = null;
    }
    this.tail?.stop();
    this.tail = null;
    this.clearPendingEndTimer();
    await this.chain.catch(() => undefined);
    // reportUsage 在跟踪 Promise 内完成；host/log 必须等它结算后才能卸载。
    await Promise.allSettled(inflight);
    this.queuedTurn = -1;
    this.queuedTurnRenderedAt = 0;
    this.queuedTurnQueuedAt = 0;
    this.queuedTurnAttempt = 0;
    this.pendingTurns.clear();
    this.retiredTurnAttempts.clear();
    this.pendingBgRecruitDeferred.clear();
    this.lastBgRecruitRendered.clear();
    this.lastBgRecruitRenderedText = '';
    this.lastBgRecruitMatchId = '';
    this.host = null;
    this.log = null;
  }

  /**
   * 交接结束钩子：同步搭车入队一条当前对局快照事件（piggyback + snapshot），
   * 在投递当下的 render() 中实时读取最新回合与双方血量/护甲。
   */
  onHandoffEnded(): void {
    if (this.queuedTurnRenderedAt > 0 && this.queuedTurnAttempt > 0) {
      // 只释放防重占位；已 render 的 A 可能早已 append，迟到 settled 仍要能找到自己的 tombstone。
      this.clearTurnAttempt(this.queuedTurnAttempt, true);
    }
    const host = this.host;
    if (!host || this.cfg.mode === 'quiet' || !this.cfg.speakTurns || this.musicRunning) return;
    if (this.router.state === 'ACTIVE_BG') {
      this.pushBgHandoffSnapshot(host);
      return;
    }
    const snap = this.lastSnapshot ?? this.parser.snapshot();
    if (!snap || snap.ended) return;
    const expectedStart = snap.startedAt;
    const senderKey = `hearthstone.handoff:${expectedStart}`;
    const renderHandoff = (): string | null => {
      if (this.cfg.mode === 'quiet' || !this.cfg.speakTurns || this.musicRunning) return null;
      const cur = this.lastSnapshot ?? this.parser.snapshot();
      if (!cur || cur.ended || cur.startedAt !== expectedStart) return null;
      const side = cur.isMyTurn ? '我方回合' : '对手回合';
      const myArmor = cur.me.armor ? ` + ${cur.me.armor} 护甲` : '';
      const foeArmor = cur.opponent.armor ? ` + ${cur.opponent.armor} 护甲` : '';
      return `[handoff] 对局快照 · 第 ${cur.turn} 回合(${side}) · 我 ${cur.me.health} 血${myArmor} ${cur.me.mana}/${cur.me.manaMax}费 | 对手 ${cur.opponent.health} 血${foeArmor}。需要建议请调 hearthstone_state 或 hearthstone_advice。`;
    };
    if (typeof host.pushDeferred === 'function' && host.pushDeferred.length > 0) {
      host.pushDeferred({
        type: 'hearthstone.handoff',
        senderKey,
        tags: ['snapshot'],
        render: renderHandoff,
      }, { trigger: 'piggyback' });
    } else {
      const out = renderHandoff();
      if (out) {
        void this.push('hearthstone.handoff', senderKey, out, 'piggyback', { tags: ['snapshot'] })
          .catch((error: unknown) => this.log?.warn(`交接快照推送失败:${(error as Error).message}`));
      }
    }
  }

  private pushBgHandoffSnapshot(host: WorldHost): void {
    const expectedMatchId = this.bg.getMatchId();
    const senderKey = `hs_bg:${expectedMatchId}:handoff`;
    const renderBgHandoff = (): string | null => {
      if (this.cfg.mode === 'quiet' || !this.cfg.speakTurns || this.musicRunning) return null;
      if (this.router.state !== 'ACTIVE_BG' || this.bg.getMatchId() !== expectedMatchId || this.bg.isEnded()) return null;
      const st = this.bg.snapshot();
      const hp = st.hero ? `${st.hero.health} 血${st.hero.armor ? ` + ${st.hero.armor} 护甲` : ''}` : '血量未知';
      return `[handoff] 酒馆战棋快照 · 第 ${st.turn} 回合（${bgPhaseNameZh(st.phase)}）· ${hp} · ${st.tavern.tier} 本 金币 ${st.tavern.goldCurrent}/${st.tavern.goldMax}。需要查看场面请调 hs_bg_get_board。`;
    };
    if (typeof host.pushDeferred === 'function' && host.pushDeferred.length > 0) {
      host.pushDeferred({
        type: 'hearthstone.handoff',
        senderKey,
        tags: ['snapshot'],
        render: renderBgHandoff,
      }, { trigger: 'piggyback' });
    } else {
      const out = renderBgHandoff();
      if (out) {
        void this.push('hearthstone.handoff', senderKey, out, 'piggyback', { tags: ['snapshot'] })
          .catch((error: unknown) => this.log?.warn(`交接快照推送失败:${(error as Error).message}`));
      }
    }
  }

  /**
   * 等 pendingEnd 出现再收尾,最多等 20 秒。
   *
   * 不用一次性 setTimeout:补历史要多久取决于 Power.log 有多大,写死一个数一定有一头不对。
   * 轮询的开销是每 2 秒看一个空值,忽略不计。
   */
  private armPendingEndTimer(): void {
    this.clearPendingEndTimer();
    let tries = 0;
    this.pendingTimer = setInterval(() => {
      if (this.pendingEnd) { this.flushPendingEnd(); this.clearPendingEndTimer(); return; }
      if (++tries >= 10) this.clearPendingEndTimer();
    }, 2_000);
    this.pendingTimer.unref?.();
  }

  private clearPendingEndTimer(): void {
    if (!this.pendingTimer) return;
    clearInterval(this.pendingTimer);
    this.pendingTimer = null;
  }

  /* ---------- 配置是活引用 ---------- */

  private get cfg(): HearthstoneConfigSection {
    return this.opts.cfg;
  }

  /* ---------- 日志 → 事件 ---------- */

  private onSwitch(path: string | null): void {
    this.noteMatch = null;
    // 换了日志文件:通知 ModeRouter 保留指纹与可继承对手历史，随后清掉上一局渲染水位
    this.router.onLogSwitch(path);
    this.lastSnapshot = null;
    this.announcedStart = false;
    this.pushedEnd = false;
    // 这三个也属于「上一局」。尤其是 lastAnnouncedTurn —— 它是严格递增的回合水位,
    // 不清掉的话新日志里第 1 回合落在「1 > 上一局最后回合」的假命题上,整局一句提醒都不会有。
    this.lastAnnouncedTurn = -1;
    this.lastRecordedTurn = -1;
    this.timeline = [];
    this.archivedThisGame = false;
    this.pendingEnd = null;
    // 「上一份日志写满了」是那份文件的事,新文件不该继承。
    // 不清的话:他重启炉石换了新日志,灯还红着,面板还写着「日志停在 14:16」——
    // 明明已经好了,却看起来像坏的。
    this.logFullNoted = false;
    this.logStalledReason = null;
    if (path) this.ensureLogLimit(path);
    const cfgIssues = this.configIssuesSummary();
    if (!path) {
      this.status = {
        phase: 'no-log',
        path: null,
        note: `没找到 Power.log。已找过:${describeSearch({ logPath: this.cfg.logPath, installDir: this.cfg.installDir })}${cfgIssues ? `；${cfgIssues}` : ''}`,
      };
      return;
    }
    // 用快照判,不要用 parser.inGame —— 后者只表示「日志里有过一局」,
    // 那局已经打完它也是 true,于是灯一直亮成「进行中」,她也会以为自己还在牌桌上。
    const s = this.parser.snapshot();
    if (s) {
      this.status = {
        phase: s.ended ? 'ended' : 'in-game',
        path,
        note: `${s.ended ? '这局已经结束。' : `第 ${s.turn} 回合。`}${cfgIssues ? `（自动配置异常：${cfgIssues}）` : ''}`,
      };
      return;
    }
    // 文件在、却一行对局数据都没有:要么炉石刚启动还没进对局,要么 Power 日志根本没开或自动配置写入失败。
    // 把「是否找到文件」「是否存在未解决配置失败」「是否有可读对局」三者彻底分离：
    // 尚无可读对局且存在未解决配置失败时，必须保持错误状态并给出失败项、三项手动配置与重启条件。
    if (cfgIssues) {
      this.status = {
        phase: 'no-log',
        path,
        note: `自动配置炉石日志失败，当前日志文件内尚无对局数据：${cfgIssues}`,
      };
      return;
    }
    if (looksLikePowerLog(path)) {
      this.status = {
        phase: 'watching',
        path,
        note: '已连上日志。',
      };
      return;
    }
    const waitingRestart = this.powerLog?.changed === true;
    this.status = {
      phase: waitingRestart ? 'no-log' : 'watching',
      path,
      note: waitingRestart
        ? 'Power 日志之前没开,配置已经补好([Power] 段:LogLevel=1、FilePrinting=true、Verbose=true),重启一次炉石就生效。'
        : '文件在,但里面还没有对局数据——炉石刚启动,或还没进对局。',
    };
  }

  /** 无可读对局时的状态阶段：有未解决配置失败或等待重启时持续保持错误态，绝不被普通非对局错误行冲回 watching。 */
  private idlePhase(): WatchStatus['phase'] {
    if (!this.status.path) return 'no-log';
    if (this.configIssuesSummary() || this.powerLog?.changed === true) return 'no-log';
    return 'watching';
  }

  /**
   * 把配置里的「哪一方是你」交给解析器。
   *
   * **这行以前是缺的。** 设置页有这一项、schema 声明了它、`diagnostics()` 里甚至
   * 写好了 `localDetectedBy: 'config'` 这个分支，但 world 从来没把 `cfg.localPlayerId`
   * 传给 parser —— 于是那个下拉框改什么都不发生。用户在身份判反时按提示改了它，
   * 一点用没有，而且没有任何报错。
   *
   * 放在喂日志之前同步，热改就地生效，不用重启。
   */
  private syncLocalPref(): void {
    const raw = this.cfg.localPlayerId;
    this.parser.setLocalPlayerId(raw === '1' ? 1 : raw === '2' ? 2 : null);
  }

  /** 从日志路径取稳定会话/日期戳（真实 Hearthstone_YYYY_MM_DD_... 目录；不取系统当日）。 */
  private learningSessionStamp(): string {
    const path = this.status.path;
    if (!path) return '';
    const dir = path.replace(/[\\/][^\\/]*$/, '');
    const base = dir.split(/[\\/]/).filter(Boolean).pop() ?? '';
    return base.replace(/[^A-Za-z0-9_.-]/g, '').slice(-80);
  }

  private onLines(lines: string[], initial = false): void {
    // 先同步「哪一方是你」这个配置 —— 热改要就地生效，不能等重启
    this.syncLocalPref();
    this.parser.setSessionStamp(this.learningSessionStamp());
    // 外部直接把 cfg.learningEnabled 改 false 后下一次喂日志也立即持久标记当前局（防未结算重启补记）
    if (!this.learningEnabledNow() && (this.learningActiveGame || this.parser.inGame || this.router.state === 'DETECTING')) {
      this.markLearningPausedBarrier();
    }
    const oldMatch = this.router.context.matchId;
    let routed;
    try {
      routed = this.router.feed(lines, initial);
    } catch (error) {
      this.noteMatch = null;
      this.log?.warn(`解析对局日志出错:${(error as Error).message}`);
      return;
    }
    // 分批重连的 CREATE_GAME 可能只在 RECOVERING 时抵达。先换键，等模式确认后才能手选。
    if (oldMatch !== this.router.context.matchId || routed.constructedDelta?.gameStarted) {
      this.noteMatch = this.router.context.matchId ? { key: randomUUID() } : null;
    }
    // 新一批 CREATE_GAME 进入 DETECTING 或锁定后，也要立即检测暂停（不能等 parser.inGame/结算）
    if (!this.learningEnabledNow() && (this.learningActiveGame || this.parser.inGame || this.router.state === 'DETECTING')) {
      this.markLearningPausedBarrier();
    }

    const quietRouter = this.cfg.mode === 'quiet' || this.musicRunning;

    // 1. 路由锚点与恢复事件（中途接入 / 断线重连 / 不支持模式 / 降级）
    const routerEvents = routed.routerEvents;
    // 学习恢复粘性：即使本批无 constructedDelta（router 仅发重连/降级锚点）也要先污染本局
    if (routerEvents.length > 0) {
      this.learningRecoveryTainted = true;
      this.learningObservedFromStart = false;
    }
    {
      const recNow = this.router.context.recovery;
      if (recNow.syncStatus !== 'FULL' || recNow.recoveryReason !== 'NONE') {
        this.learningRecoveryTainted = true;
        this.learningObservedFromStart = false;
      }
    }
    // 2. 酒馆战棋事件流
    if (routed.state === 'ACTIVE_BG' || routed.bgEvents.length > 0) {
      // 清空上一局传统对战快照，防止面板/问询读取残留数据
      this.lastSnapshot = null;
      const bgSnap = this.bg.snapshot();
      this.status = {
        phase: this.bg.isEnded() ? 'ended' : 'in-game',
        path: this.status.path,
        note: this.bg.isEnded() ? '这局酒馆战棋已结束。' : `酒馆战棋 · 第 ${bgSnap.turn} 回合（${bgPhaseNameZh(bgSnap.phase)}）。`,
      };
      if (!initial) {
        const KEY = Symbol.for('coopanion.hearthstone.liveAt');
        (globalThis as Record<symbol, unknown>)[KEY] = !this.bg.isEnded() ? Date.now() : 0;
      }
      for (const rev of routerEvents) {
        if (quietRouter && rev.trigger !== 'flush') continue;
        this.enqueue(() => this.push(rev.type, rev.senderKey, rev.text, rev.trigger));
      }
      if (!quietRouter) {
        for (const bev of routed.bgEvents) {
          this.pushBgEngineEvent(bev);
        }
      }
      if (routed.state !== 'ACTIVE_CONSTRUCTED' && !routed.constructedDelta) {
        return;
      }
    } else {
      for (const rev of routerEvents) {
        if (quietRouter && rev.trigger !== 'flush') continue;
        this.enqueue(() => this.push(rev.type, rev.senderKey, rev.text, rev.trigger));
      }
    }

    if (routed.state === 'UNSUPPORTED') {
      this.lastSnapshot = null;
      this.status = {
        phase: 'watching',
        path: this.status.path,
        note: '当前为未支持模式，已暂停战局解析。',
      };
      return;
    }

    if (routed.state === 'DETECTING') {
      this.status = {
        phase: 'watching',
        path: this.status.path,
        note: '检测到开局，正在判定模式…',
      };
      return;
    }

    const delta = routed.constructedDelta;
    if (!delta) {
      if (routed.state === 'IDLE' && !this.lastSnapshot) {
        this.status = { ...this.status, phase: this.idlePhase(), note: this.status.note || '日志在跟进,还没遇到对局。' };
      }
      return;
    }
    // 同步 ModeRouter 中途接入或重连产生的历史/锚点后再进传统回合流程
    const quiet = initial || this.cfg.mode === 'quiet' || this.musicRunning;
    // 补历史告一段落:如果最后那局是刚打完的胜仗,现在才为她跳一下
    if (!initial) this.flushPendingEnd();
    const snapshot = this.parser.snapshot();
    const before = this.lastSnapshot;
    this.lastSnapshot = snapshot;
    if (this.noteMatch && snapshot && before && (before.turn > snapshot.turn || before.localPlayerId !== snapshot.localPlayerId)) {
      this.noteMatch = { key: randomUUID() };
    }
    if (this.noteMatch?.deckId) {
      const { reason } = this.deckNoteStatus();
      if (reason) this.noteMatch = { key: this.noteMatch.key, issue: reason + '，已停止参考' };
    }

    // 给桌宠的「现在是不是在打牌」心跳。
    //
    // 用 Symbol 挂在 globalThis 上：两个 World 同住一个 Core 进程，
    // 这是最轻的通道 —— 不用写文件，也不用让桌宠去猜炉石的 dataDir 在哪。
    //
    // 判据是「**快照真的变了**」，不是「快照存在且没结束」：
    // 上一局中途退出时不会留下结束记录，`ended` 会一直是 false，而 tick 会反复
    // 读到同一份快照 —— 只看 ended 的话，Core 一启动她就以为在打牌，
    // 禁行带白开一场（2026-10-29 实测：日志停在 21:46，桌宠那边 skip 仍非 null）。
    //
    // 回合号/血量/手牌数任一变了才算「有新进展」。对局中每回合都会变，
    // 所以心跳能持续；没在打牌时永远不变，心跳自然过期。
    // `initial` 是 Core 启动时的补历史，也不点亮。
    if (!initial) {
      const KEY = Symbol.for('coopanion.hearthstone.liveAt');
      // 判据是「日志尾部还在写回合」。
      //
      // 走过两条弯路,都记在这里:
      //   1. 只看 `ended` —— 中途退出的对局不会写结束记录,ended 一直是 false,
      //      而 tick 反复读同一份旧快照,于是「永远在打牌」。
      //   2. 改看日志文件 mtime —— 更糟:炉石进程开着就会持续写日志(心跳、网络),
      //      实测 22:15 停在主菜单时 Power.log 的 mtime 还是「刚刚」。
      //
      // 真正区分得开的只有内容:对局中每回合都写 `tag=TURN`,主菜单不写。
      // 所以读日志末尾 2KB,看有没有回合标记。打完一局回到菜单,TURN 就从尾部消失。
      // **不再要求快照字段变化。** 同一回合里快照本来就是不变的,
      // 加了那个条件等于「只有换回合才亮」,而心跳要靠每次 tick 续命 ——
      // 结果是一直续不上,禁行带永远不开(2026-10-29 实测:对局中 0 次跳跃)。
      // logTailHasTurn 本身已经足够区分「在对局中」和「在菜单」。
      const live = this.logTailHasTurn();
      (globalThis as Record<symbol, unknown>)[KEY] =
        snapshot && !snapshot.ended && live ? Date.now() : 0;
    }

    if (!snapshot) {
      this.status = { ...this.status, phase: this.idlePhase(), note: this.status.note || '日志在跟进,还没遇到对局。' };
      return;
    }

    // 回合号掉回去了 = 换了一局。
    //
    // `delta.gameStarted`（日志里出现 CREATE_GAME）不是总能抓到:启动补历史、或者炉石断线重连时,
    // 第一批进来就已经在一局的中段了。而回合号变小是逃不掉的铁证。
    //
    // 为什么必须清:`lastAnnouncedTurn` 是严格递增的水位,新局从第 1 回合开始,`1 > 16` 是假命题 ——
    // **整局一句提醒都不会有**,要等到回合数超过上一局才恢复。用户看到的就是「打着打着她就不说话了」。
    // 实测:一局打到第 16 回合结束,下一局从 1 到 16 全程哑火。
    const settledWatermark = settleTurnWatermark(this.lastAnnouncedTurn, snapshot.turn);
    if (settledWatermark !== this.lastAnnouncedTurn) {
      this.pendingTurns.clear();
      this.retiredTurnAttempts.clear();
      this.queuedTurn = -1;
      this.queuedTurnRenderedAt = 0;
      this.queuedTurnQueuedAt = 0;
      this.queuedTurnAttempt = 0;
    }
    this.lastAnnouncedTurn = settledWatermark;
    if (snapshot.turn < this.lastRecordedTurn) {
      this.lastRecordedTurn = -1;
      this.timeline = [];
    }

    // 每进一个新回合记一个点,复盘时这就是局势曲线。
    // 用 > 而不是 !==:日志里的 TURN 会在结算/复制实体时短暂回退,严格递增才不会出现
    // 「第 16 回合」后面又冒出「第 8 回合」的时间线
    if (snapshot.turn > this.lastRecordedTurn && !snapshot.ended) {
      this.lastRecordedTurn = snapshot.turn;
      this.timeline.push({
        turn: snapshot.turn,
        myHp: snapshot.me.health, myArmor: snapshot.me.armor, myHand: snapshot.me.handCount, myBoard: boardLine(snapshot.me),
        foeHp: snapshot.opponent.health, foeArmor: snapshot.opponent.armor, foeHand: snapshot.opponent.handCount, foeBoard: boardLine(snapshot.opponent),
      });
    }

    const deltaTurn = delta.turnChanged;
    const gameStarted = delta.gameStarted;
    const gameEnded = delta.gameEnded || (snapshot.ended && !this.pushedEnd);

    // 学习生命周期：只从启用后、真正从头观察到的新局取样；暂停/补历史/重连/残局只留可核事实或跳过。
    if (gameStarted) {
      this.learningActiveGame = true;
      this.learningObservedFromStart = !initial;
      this.learningRecoveryTainted = initial;
      this.learningPausedDuringGame = !this.learningEnabledNow();
      this.learningClearedDuringGame = false;
      this.learningDeliveredEvents = [];
      this.learningRuns.clear();
    } else if (!this.learningActiveGame) {
      this.learningActiveGame = true;
      this.learningObservedFromStart = false;
      this.learningRecoveryTainted = true;
      this.learningPausedDuringGame = !this.learningEnabledNow();
      this.learningDeliveredEvents = [];
      this.learningRuns.clear();
    }
    if (initial) {
      this.learningObservedFromStart = false;
      this.learningRecoveryTainted = true;
    }
    if (!this.learningEnabledNow()) this.learningPausedDuringGame = true;
    if (routerEvents.length > 0) {
      // 同一批或分批出现中途接入/重连/降级锚点：粘性污染本局，即使之后 context 恢复 FULL/NONE 也不计学习
      this.learningRecoveryTainted = true;
      this.learningObservedFromStart = false;
    }
    {
      const rec = this.router.context.recovery;
      if (rec.syncStatus !== 'FULL' || rec.recoveryReason !== 'NONE') {
        this.learningRecoveryTainted = true;
        this.learningObservedFromStart = false;
      }
    }

    this.status = {
      phase: snapshot.ended ? 'ended' : 'in-game',
      path: this.status.path,
      note: snapshot.ended ? '这局已经结束。' : `第 ${snapshot.turn} 回合。`,
    };

    // 开局:等双方职业都读出来再报,否则只能说「两个未知职业」
    if (gameStarted) {
      this.announcedStart = false;
      this.pushedEnd = false;
      this.timeline = [];
      this.lastRecordedTurn = -1;
      // 这一条曾经漏了,代价很大:新局的前 N 个回合全部静默(见上面「回合号掉回去」那段)
      this.lastAnnouncedTurn = -1;
      this.queuedTurn = -1;
      this.queuedTurnRenderedAt = 0;
      this.queuedTurnQueuedAt = 0;
      this.queuedTurnAttempt = 0;
      this.pendingTurns.clear();
      this.retiredTurnAttempts.clear();
      this.archivedThisGame = false;
      this.lastSurpriseTurn = -1;
      this.pushedMulligan = false;
    }
    // 启动时补历史不该开口:那局可能早就打完了,对着一局结束的牌说「对局开始」很怪
    if (!initial && !this.announcedStart && this.readyToAnnounce(snapshot)) {
      this.announcedStart = true;
      if (snapshot.meta?.gameType && snapshot.meta.gameType !== 'UNKNOWN') {
        this.progress.prepareArenaForNewGame(snapshot.meta, snapshot.me.heroClass);
      }
      const modeBrief = snapshot.meta?.gameType && snapshot.meta.gameType !== 'UNKNOWN'
        ? this.progress.briefForMeta(snapshot.meta, !snapshot.ended)
        : undefined;
      this.enqueue(() => this.push(
        'hearthstone.game.start',
        'hearthstone.game.start',
        `[happy]${renderConstructedStartAnchor(startText(snapshot, modeBrief))}`,
        'flush',
      ));
    }

    // 「听歌时让路」：播放器在跑就按安静处理。让的是**主动解说**这一层（回合提醒、告警），
    // 工具调用和被问时的回答不受影响 —— 让路不等于拒答。

    // 换牌阶段。**这是这一局唯一一次能改起手的机会**,而扩展以前整段没管:
    // 只在第 1 回合说「对局开始」,那时牌早换完了,她只能对着既成事实点评。
    //
    // 判据用 `MULLIGAN_STATE=INPUT`(起手手牌在那一刻已经全部解析出来,实测有 3-4 张)。
    // 抓不到这个窗口就不提 —— 换完之后再说「建议换掉哪张」是马后炮,比不说更糟。
    if (!quiet && !this.pushedMulligan && isMulliganOpen(snapshot)) {
      const learning = this.learningAdviceContext(snapshot);
      const opts = { keepCards: this.cfg.keepCards, ...(learning ? { learning } : {}) };
      const fact = mulliganText(snapshot, opts);
      if (fact) {
        const plan = mulliganPlan(snapshot, opts);
        this.pushedMulligan = true;
        const body = plan.text ? `${fact}\n${plan.text}` : fact;
        const senderKey = `hearthstone.mulligan:${snapshot.startedAt}:${snapshot.turn}`;
        this.enqueue(() => this.push('hearthstone.mulligan', senderKey, `[thinking]${body}`, 'flush'));
      }
    }

    // 回合事件由解析器**逐回合**记下来（每进一次我的行动阶段就记一个点），这里逐个取走再开口。
    //
    // 不能拿「这一批结束时的快照」代表整批 —— 那是以前的写法，也是漏报的病根。
    // 同一份真实日志，只改批大小，实测：
    //   批   400 行 → 报 1,3,5,...,23 共 12 次，全对
    //   批  2000 行 → 只报 7 次，漏 5 个
    //   批  6000 行 → 只报 2 次
    //   批 15000 行 → 一次都不报
    // 因为批末早不是那些回合的局面了：批尾落在对方回合或已结束时，中间所有回合一起被吞。
    // 而 tail 一旦卡顿（文件被占用、休眠唤醒、大日志读得慢），积压就是几万行一起涌进来。
    // 按队列补报与批大小无关，才是稳的。
    // 隐藏 World 的 pushDeferred 被宿主静默丢弃，从未 render 的占位不会自己释放。
    // 只回收「尚未 render」的租约，render 后的 onDelivery 无期限，时间再长也不判死重排。
    this.releaseExpiredUnrenderedTurn();
    // render 后事件已 append，persona.onDelivery 又没有完成期限：时间再长也不能据此判死重排。
    const effectiveWatermark = Math.max(this.lastAnnouncedTurn, this.queuedTurn);
    if (!quiet && this.cfg.speakTurns && shouldAnnounceTurn(snapshot, effectiveWatermark, this.parser.diagnostics().localDetectedBy)) {
      const point: TurnPoint = {
        turn: snapshot.turn,
        myHp: snapshot.me.health, myArmor: snapshot.me.armor, myHand: snapshot.me.handCount, myBoard: boardLine(snapshot.me),
        foeHp: snapshot.opponent.health, foeArmor: snapshot.opponent.armor, foeHand: snapshot.opponent.handCount, foeBoard: boardLine(snapshot.opponent),
      };
      // 换局重置：回合数掉回 1 时，连着推的记录不该跨局继承（上一局劝了五遍的那张，
      // 新局第一回合不该接着算）。
      if (snapshot.turn <= 1) {
        this.lastAdvicePick = '';
        this.advicePickStreak = 0;
        this.turnAdvice.clear();
        this.pendingTurns.clear();
        this.retiredTurnAttempts.clear();
        this.queuedTurn = -1;
        this.queuedTurnRenderedAt = 0;
        this.queuedTurnQueuedAt = 0;
        this.queuedTurnAttempt = 0;
      }
      const avoid = this.advicePickStreak >= 2 && this.lastAdvicePick ? [this.lastAdvicePick] : [];
      const avoidCopy = [...avoid];
      const composed = composeTurnEvent(
        point, snapshot, this.cfg.adviceInTurn !== false, this.cfg.keepCards, avoid, this.adviceExtra(snapshot),
      );
      if (!composed.defer) {
        const expectedStart = snapshot.startedAt;
        const pushedTurn = snapshot.turn;
        const turnSenderKey = `hearthstone.turn:${pushedTurn}`;
        // 排入等待队列阶段只锁定防重占位，绝不预先提交 lastAnnouncedTurn / turnAdvice / 连推计数
        const attempt = ++this.turnAttemptSeq;
        this.queuedTurn = pushedTurn;
        this.queuedTurnRenderedAt = 0;
        this.queuedTurnQueuedAt = this.nowMs();
        this.queuedTurnAttempt = attempt;
        this.log?.info(`回合提醒:第 ${snapshot.turn} 回合(水晶 ${snapshot.me.mana}/${snapshot.me.manaMax})`);
        this.enqueue(async () => {
          const clearTurnSlot = (): void => this.clearTurnAttempt(attempt);
          const renderTurn = (): string | null => {
            // 旧 attempt 即使晚到 render，也只能取消自己，绝不可清掉同回合的新 attempt。
            if (this.queuedTurnAttempt !== attempt) return null;
            try {
              // 回收后的 A 若已真实 delivered，尚未 append 的 B 必须让路，避免同回合两条提醒。
              if (this.lastAnnouncedTurn >= pushedTurn) {
                clearTurnSlot();
                return null;
              }
              if (this.cfg.mode === 'quiet' || !this.cfg.speakTurns || this.musicRunning) {
                clearTurnSlot();
                return null;
              }
              const cur = this.lastSnapshot ?? this.parser.snapshot();
              if (!cur || cur.ended || cur.startedAt !== expectedStart || cur.turn !== pushedTurn || !cur.isMyTurn) {
                clearTurnSlot();
                return null;
              }
              const curPoint: TurnPoint = {
                turn: cur.turn,
                myHp: cur.me.health, myArmor: cur.me.armor, myHand: cur.me.handCount, myBoard: boardLine(cur.me),
                foeHp: cur.opponent.health, foeArmor: cur.opponent.armor, foeHand: cur.opponent.handCount, foeBoard: boardLine(cur.opponent),
              };
              const recomposed = composeTurnEvent(
                curPoint, cur, this.cfg.adviceInTurn !== false, this.cfg.keepCards, avoidCopy, this.adviceExtra(cur),
              );
              if (recomposed.defer) {
                clearTurnSlot();
                return null;
              }
              const preview = this.previewRepeatNote(recomposed.text);
              this.pendingTurns.set(attempt, {
                senderKey: turnSenderKey, turn: pushedTurn, pick: preview.pick, startedAt: expectedStart, text: preview.text,
              });
              this.queuedTurnRenderedAt = this.nowMs();
              return preview.text;
            } catch (error) {
              clearTurnSlot();
              this.log?.warn(`渲染炉石回合提醒失败:${(error as Error).message}`);
              return null;
            }
          };
          try {
            const res = await this.push('hearthstone.turn', turnSenderKey, composed.text, 'debounce', {
              tags: ['snapshot'],
              meta: { hearthstoneTurnAttempt: attempt, hearthstoneTurnInstance: this.turnInstanceId },
              deferredRender: renderTurn,
            });
            // 旧宿主在 pushEvent resolve 后拿到真实 cursor；现代宿主只认 onEventsSettled(delivered)。
            if (res.status === 'delivered' && res.cursor !== undefined) {
              const pendingTurn = this.pendingTurns.get(attempt);
              this.settleTurnAttempt(attempt, res.cursor, 'delivered', isoAtMs(this.nowMs()), pendingTurn?.text, res.run);
            } else if (res.status !== 'deferred') {
              clearTurnSlot();
            }
          } catch (error) {
            clearTurnSlot();
            this.log?.warn(`推送炉石回合提醒失败:${(error as Error).message}`);
          }
        });
      }
    }
    // 事件不再从队列取,但队列要清空,免得长期运行堆对象
    this.parser.drainMyTurns();

    // 牌还没发完时快照是空的(双方 0 血、回合 0)。那一瞬间推「我只剩 0 血了」
    // 是纯噪音 —— 实测日志一开就凑齐「低血 + 濒死 + 空场 + 空手」四条。
    // 英雄血量上限读得到,才说明这局真的开始了。
    if (!quiet && this.cfg.speakAlerts && !snapshot.ended
        && snapshot.me.maxHealth > 0 && snapshot.opponent.maxHealth > 0) {
      // 「对手打出了出乎意料的牌」要单独算:它靠的是这一批的新动作 + 场面增量,
      // 快照对比看不出「他刚才做了什么」。一个回合只给一次。
      const surprises = snapshot.turn !== this.lastSurpriseTurn
        ? surpriseAlerts(delta.newActions, before, snapshot)
        : [];

      const fresh = [
        ...detectAlerts({
          before,
          now: snapshot,
          alertHealth: this.cfg.alertHealth,
          swarmCount: this.cfg.swarmCount,
        }),
        ...surprises,
      ].filter((a) => !this.parser.firedAlerts.has(a.id));
      if (surprises.length) this.lastSurpriseTurn = snapshot.turn;
      if (fresh.length) {
        for (const alert of fresh) this.parser.firedAlerts.add(alert.id);
        // 一批里同时发生几件事时合成一条,别把她刷成一串短消息。
        // 每条前面标紧迫度 —— 她据此决定用什么口吻:轻描淡写、上心、还是直说撑不住了。
        // 方括号里:语气·表情。「·」后面那个词是桌宠立绘的表情 id,
        // 她要用 `pet_say` 的 `<表情>` 语法把它插进话里,但不许念出来。
        const turnTag = `T${snapshot.turn}·${snapshot.isMyTurn ? '我的回合' : '对手回合'}`;
        const text = fresh.map((a) => `〔${turnTag}·${TONE_LABEL[toneOf(a)]}·${faceOf(a)}〕${a.text}`).join('\n');
        this.enqueue(() => this.push('hearthstone.alert', `hearthstone.alert:${fresh[0].id}`, text, 'flush'));
      }
    }

    if (gameEnded && !this.pushedEnd) {
      this.pushedEnd = true;
      // 归档不受补历史影响:那一局的数据正是复盘要的
      this.archive(snapshot);
      this.appendGameLog(snapshot);
      // 学习事实/建议对照记录：失败/坏档/暂停都不能影响普通陪打
      try {
        this.recordLearningGame(snapshot, initial);
      } catch (error) {
        this.log?.warn(`对局学习记录失败（已忽略，不影响陪打）：${(error as Error).message}`);
      }
      const key = gameKey(snapshot);
      const rec = !initial
        ? this.progress.recordGameResult(key, snapshot.meta, snapshot.result, snapshot.me.heroClass)
        : { recorded: false };
      const extraEnd = rec.summary ?? (snapshot.meta?.gameType && snapshot.meta.gameType !== 'UNKNOWN'
        ? this.progress.briefForMeta(snapshot.meta)
        : undefined);
      // 复盘误把「建议」当「实际打出」过：game.end 必须带上实际动作记录与防误归因约束。
      // parser 的 actions 在 ended 这一刻仍保留着收尾前动作（下一次 CREATE_GAME 才 reset）。
      const actions = this.parser.recent(this.cfg.historySize);
      const text = endText(snapshot, extraEnd, actions);
      if (initial) {
        // 补历史期间不开口(那局可能早就打完了),先记着,等补完再看日志还新不新鲜
        this.pendingEnd = { result: snapshot.result, text, key };
      } else if (!this.celebrated.has(key)) {
        this.celebrated.add(key);
        this.saveCelebrated();
        // endMarker 决定赢/输/平各用什么表情和动作 —— 输了还跳,比不跳更难看
        const body = `${endMarker(snapshot.result)}${text}${this.reviewPrompt(snapshot)}`;
        this.enqueue(() => this.push('hearthstone.game.end', `hearthstone.game.end:${key}`, body, 'flush'));
      }
    }
  }

  /**
   * 补历史之后,把「刚打完的那一局」的收尾补上。
   *
   * 为什么需要这一条:她所有的开口都发生在日志**新增**的那一刻。而 core 重启时读到的是
   * 已经写完的日志 —— 那一局结束的行早就躺在里面了,不会「再次新增」。所以刚赢完就重启,
   * 她永远等不到那句「赢了」。
   *
   * 两个闸门缺一不可:`celebrated` 挡住重复(重启一次欢呼一次),`logIsFresh` 挡住旧账
   * (昨天赢的那局不该今天开机时突然庆祝)。
   */
  private flushPendingEnd(): void {
    const pending = this.pendingEnd;
    if (!pending) return;
    this.pendingEnd = null;
    if (pending.result !== 'won' || this.celebrated.has(pending.key) || !this.logIsFresh()) return;
    this.celebrated.add(pending.key);
    this.saveCelebrated();
    this.log?.info('补上报一次胜利(重启前刚打完的那局)。');
    // 「我刚重新连上」这句不是客套,是给她的**语义锚**:同一局她在重启前已经收过尾,
    // 不给这个解释,她会把这条判成「world 在重放旧事件」然后闭嘴 —— 实测两次都这样。
    // 说了这句,它才是一条诚实的新事实:她迟到了,现在补一句。
    const text = `我刚重新连上日志,补一句:${pending.text}`;
    this.enqueue(() => this.push('hearthstone.game.end', `hearthstone.game.end:${pending.key}:late`, `${endMarker('won')}${text}`, 'flush'));
  }

  /**
   * 日志最近还在写吗 —— 用来区分「刚打完」和「昨天的旧局」。
   *
   * 半小时是拍的,但有两个闸门兜着:`celebrated` 保证同一局不会再庆祝一次,
   * 所以这里宽一点只会多一次「刚打完就重启」的补报,不会翻出旧账。
   */
  private logIsFresh(minutes = 30): boolean {
    const path = this.status.path;
    if (!path) return false;
    try {
      return Date.now() - statSync(path).mtimeMs < minutes * 60_000;
    } catch {
      return false;
    }
  }

  /** 一局结束就落盘。换局解析器会被清空,这是复盘唯一的来源。 */
  private archive(snapshot: GameSnapshot): void {
    if (this.archivedThisGame) return;
    this.archivedThisGame = true;
    const data: GameArchive = {
      startedAt: snapshot.startedAt,
      endedAt: nowIso(),
      result: snapshot.result,
      turns: snapshot.turn,
      me: { heroClass: snapshot.me.heroClass, name: snapshot.me.heroName },
      opponent: { heroClass: snapshot.opponent.heroClass, name: snapshot.opponent.heroName },
      final: {
        myHp: snapshot.me.health, myArmor: snapshot.me.armor,
        foeHp: snapshot.opponent.health, foeArmor: snapshot.opponent.armor,
      },
      timeline: [...this.timeline],
      actions: this.parser.recent(this.cfg.historySize),
    };
    try {
      writeAtomicSync(this.archivePath, JSON.stringify(data, null, 2));
    } catch (error) {
      this.archivedThisGame = false;
      this.log?.warn(`上一局没能存下来:${(error as Error).message}`);
    }
  }

  /**
   * 追加一行对局档案。
   *
   * **追加式，不是覆盖式** —— 这是它和 `GameArchive` 唯一的本质区别，也说清了为什么要有两份：
   * 存档要的是「上一局的全部细节」，只留一局；档案要的是「最近几十局的走势」，一局一行。
   *
   * 读完整个文件再重写，是因为要裁掉超过 50 局的老记录。50 行的文件，这点开销可以忽略；
   * 用真追加（appendFile）反而没法截断，文件会一年年长下去。
   */
  /**
   * 把「建议推的」和「实际打的」按回合对齐。
   *
   * 只取每回合**第一张**打出的牌：一回合的路线基本由第一张定下来，后面多是补位。
   * 存整串会把归档撑大几倍，而复盘想回答的只有一句 ——
   * 「她推的和他选的，是不是同一条路」。
   */
  private buildTurnLog(): GameLogEntry['turnLog'] {
    const played = new Map<number, string>();
    for (const a of this.parser.recent(this.cfg.historySize)) {
      if (a.who !== 'me' || a.kind !== 'play') continue;
      if (played.has(a.turn)) continue;
      const name = playedCardName(a.text);
      if (!name) continue;
      // **硬币不算「这回合打了什么」。** 它是凑费的过渡动作，不是路线。
      //
      // 2026-11-07 实测：建议「阿米图特，阿米图斯的守护者」(7 费)，他先打硬币再上那张 ——
      // 这是**照建议的第一步在执行**，可 `played` 取的是每回合第一张出的牌，
      // 于是记成「建议阿米图特 / 实际幸运币 / 未采纳」。三处一起坏：
      //   采纳率被系统性低估（他有 5 次打硬币被记成「改打」）；
      //   `his-style.md` 的「没听建议时先打的牌」里混进「幸运币 5 次」——
      //   硬币不体现任何打法偏好，它只是钱；
      //   复盘时看到「他改打幸运币」这种条目，会以为记录坏了。
      if (isCoinCard(a.cardId ?? '') || /幸运币|硬币/.test(name)) continue;
      played.set(a.turn, name);
    }
    const turns = new Set<number>([...this.turnAdvice.keys(), ...played.keys()]);
    return [...turns].sort((a, b) => a - b).map((turn) => {
      const advised = this.turnAdvice.get(turn) || null;
      const playedName = played.get(turn) ?? null;
      // 两张牌名一个来自建议、一个来自动作记录,长度常常不同(全名 vs 简称)——
      // 结论在这里算好,别留给读 json 的人自己比字符串。
      return { turn, advised, played: playedName, agreed: sameCardName(advised, playedName) };
    });
  }

  private appendGameLog(snapshot: GameSnapshot): void {
    let lowHp = snapshot.me.health;
    for (const t of this.timeline) if (t.myHp < lowHp) lowHp = t.myHp;

    const entry: GameLogEntry = {
      startedAt: snapshot.startedAt,
      endedAt: nowIso(),
      result: snapshot.result,
      turns: snapshot.turn,
      me: { heroClass: snapshot.me.heroClass, name: snapshot.me.heroName },
      opponent: { heroClass: snapshot.opponent.heroClass, name: snapshot.opponent.heroName },
      final: {
        myHp: snapshot.me.health, myArmor: snapshot.me.armor,
        foeHp: snapshot.opponent.health, foeArmor: snapshot.opponent.armor,
      },
      lowHp,
      turnLog: this.buildTurnLog(),
    };

    let lines: string[] = [];
    try {
      if (existsSync(this.gamesPath)) {
        lines = readFileSync(this.gamesPath, 'utf8').split(/\r?\n/).filter((l) => l.trim());
      }
    } catch (error) {
      lines = [];
      this.log?.warn(`读对局档案失败（这次会覆盖写）:${(error as Error).message}`);
    }

    lines.push(JSON.stringify(entry));
    // 重复触发要挡住：启动补历史时 tail 会把整份 Power.log 从头放一遍，
    // 上一局的结束点必然再出现一次。存档那边靠 `archivedThisGame`（内存标志）挡，
    // 可那是进程级的 —— 重启之后标志清零，同一局会被再记一行。
    // 档案是长期累积的，多记一行不会报错，只会让「最近几局」越来越假。
    // 所以这里按「起始时刻 + 回合数」比对最后一行：同一局只会有一个这样的组合。
    if (lines.length >= 2) {
      try {
        const prev = JSON.parse(lines[lines.length - 2]) as GameLogEntry;
        if (prev?.startedAt === entry.startedAt && prev?.turns === entry.turns) {
          lines.pop();
          return;
        }
      } catch { /* 上一行坏了就不比对，照常记 */ }
    }
    if (lines.length > GAMES_KEEP) lines = lines.slice(-GAMES_KEEP);

    try {
      writeAtomicSync(this.gamesPath, `${lines.join('\n')}\n`);
    } catch (error) {
      // 存不下不能影响陪打 —— 这是复盘用的旁路，不是主路径。
      this.log?.warn(`对局档案没能追加:${(error as Error).message}`);
    }

    // 一局打完顺手重算「他习惯怎么打」。放在这里而不是每次读提示词时算：
    // 数出来的东西一局才变一次，没必要每轮巡检都过一遍 50 局。
    this.refreshHisStyle();
    this.writeDiary(entry);
  }

  /**
   * 输了才提一句「要不要记下来」。
   *
   * 为什么不每局都催：赢的局她本来就会说两句，再催就变成打卡；
   * 输的局才真有东西可复盘。而且「凑数的日记比空的好不了」这句必须写进去 ——
   * `hearthstone-style.md` 建了七天、打了五十局、一条没写，就是只给了「该写什么」、
   * 没给「现在该写了」；反过来天天催，又会攒出一堆「打完了」。
   */
  private reviewPrompt(snapshot: GameSnapshot): string {
    if (this.cfg.diaryEnabled === false) return '';
    if (snapshot.result !== 'lost') return '';
    return '\n（这局输了。要是有值得记的，用 `hearthstone_diary` 写一句为什么 —— 没什么可说就别写，凑数的日记比空的好不了。）';
  }

  /**
   * 面板上按了「这局你来打」。
   *
   * **这不是授权，是叫她过来问一句。** 宿主的规矩把「用电脑的理由」限定在桌宠那边
   * 使用者的回答上，面板按钮属于炉石这个 World，算不了数。
   * 所以这里只推一个事件，她收到之后 `pet_ask`，他答了才算答应。
   *
   * 把当前局面带进事件里：她问的时候能顺口说「现在第 9 回合，我 12 血 / 他 20 血」，
   * 比光问一句「这局我来打？」有用得多 —— 他据此判断要不要交出去。
   */
  private panelSelfPlay(en: boolean): { ok: boolean; message?: string } {
    if (this.router.state === 'ACTIVE_BG') {
      return { ok: false, message: en ? 'Auto-play is disabled in Battlegrounds.' : '酒馆战棋模式仅支持实时陪打与局面解读，不支持代打操作。' };
    }
    if (this.router.state === 'UNSUPPORTED') {
      return { ok: false, message: en ? 'Auto-play is unavailable in this unsupported mode.' : '当前为未支持模式，暂不支持代打操作。' };
    }
    const snap = this.lastSnapshot ?? this.parser.snapshot();
    const live = snap && !snap.ended && snap.turn > 0;
    const where = live
      ? `现在是第 ${snap!.turn} 回合，我 ${snap!.me.health + snap!.me.armor} 血 / 对手 ${snap!.opponent.health + snap!.opponent.armor} 血。`
      : '现在没有进行中的对局 —— 跟他说一声，等开局再打。';
    const text = `${live ? '[eager]' : '[thinking]'}他在面板上按了「这局你来打」。${where}\n`
      + '先用 `pet_ask` 问一句（带上局面），他答应了再动手；没答应就当没这回事。';
    this.enqueue(() => this.push('hearthstone.selfplay', `hearthstone.selfplay:${Date.now()}`, text, 'flush'));
    return { ok: true };
  }

  /**
   * 复盘日记存哪：配置里填了就用它（通常是同步盘），否则放数据目录。 */
  private diaryDir(): string {    const configured = (this.cfg.diaryDir ?? '').trim();
    return configured || join(this.styleDir, 'hearthstone-diary');
  }

  /**
   * 写这一局的复盘。
   *
   * 只写**对局记录里读得出来的事实** —— 结果、血量、最低血、她推的和他打的哪几手对不上。
   * 「为什么输」那部分是判断，留给她的工具（`hearthstone_diary`）补，
   * 模板替她编一句，三个月后翻回来一个字都不认得。
   *
   * 失败只写日志：日记是旁路，不能影响陪打。
   */
  private writeDiary(entry: GameLogEntry): void {
    if (this.cfg.diaryEnabled === false) return;
    const log = entry.turnLog ?? [];
    const decided = log.filter((d) => d.agreed === true || d.agreed === false);
    const splits = log
      .filter((d) => d.agreed === false && d.advised && d.played)
      .map((d) => ({ turn: d.turn, advised: String(d.advised), played: String(d.played) }));
    const res = appendDiary(this.diaryDir(), {
      at: entry.endedAt,
      result: entry.result,
      turns: entry.turns,
      me: {
        cls: entry.me.heroClass ?? '',
        hp: entry.final.myHp,
        lowHp: entry.lowHp ?? entry.final.myHp,
        armor: entry.final.myArmor,
      },
      foe: { cls: entry.opponent.heroClass ?? '', hp: entry.final.foeHp, armor: entry.final.foeArmor },
      decisions: decided.length,
      agreed: decided.filter((d) => d.agreed === true).length,
      splits,
    });
    if (!res.ok) this.log?.warn(`复盘日记没写成：${res.error}`);
    else this.log?.info(`复盘日记 +1：${res.path}`);
  }

  /**
   * 她写一段复盘。
   *
   * 两处落：感想栏（面板读）+ 当天日记的末尾（人翻文件时看得见）。
   * 回执里报了「第几条」——她因此知道这份东西在累积，而不是说完就散了。
   */
  private diaryReceipt(args: Record<string, unknown>): string {
    if (this.cfg.diaryEnabled === false) {
      return '炉石复盘日记已在设置中关闭，暂不写入新日记（可在设置中重新打开「启用复盘日记」）。';
    }
    const text = String(args?.text ?? '').trim();
    if (!text) return '没写内容。这里要记的是「为什么」，不是「打完了」。';
    // 工具描述里写了 120 字，但模型不总会守。超了不拒收 —— 拒收等于什么都不记。
    if (/[\uD800-\uDFFF]/u.test(text)) return '感想含不完整字符，未写入。请检查原稿后重试。';
    const body = thoughtSummary(text);
    const dir = this.diaryDir();
    const at = nowIso();
    const where = String(args?.where ?? '').trim() || undefined;

    const saved = appendThought(dir, { at, text: body, where });
    if (!saved.ok) return `没存上：${saved.error}`;
    const noted = appendDiaryNote(dir, at, body);
    if (!noted.ok) this.log?.warn(`感想存了，但没挂进日记：${noted.error}`);

    const count = readThoughts(dir, 500).length;
    const clipped = body !== text ? '感想超过 240 个 UTF-16 码元，已保存摘要，原稿保留在工具输入中。' : '';
    return `记下了（第 ${count} 条）。${clipped}${where ? `局面：${where}。` : ''}面板感想栏和当天的日记里都能看到。`;
  }

  /**
   * 真实打过多少局（假数据已被 summarize 的时长闸挡掉）。
   *
   * 只给「该不该催她写立场」用。50 行 JSON 每轮解析一次可以忽略 ——
   * 提示词是几分钟才重建一次，不是每 400ms。
   */
  private playedGameCount(): number {
    return summarize(this.loadRecentGames()).games;
  }

  /**
   * 「他打牌是什么样」的侧写 —— 用**她自己的立场**说话时也带上。
   *
   * 挂在她那份后面，不挂在「他的立场」下面：知道对方是什么习惯，
   * 和「用对方的立场说话」是两件事。前者影响分寸，后者换掉判断权。
   */
  private habitNote(): string {
    const games = this.loadRecentGames();
    if (!games.length) return '';
    return hisHabitNote(summarize(games));
  }

  /**
   * 重算他的打法档案。
   *
   * 失败也不出声到对话里 —— 这是陪打的旁路。但日志要留痕，
   * 否则「切到他的立场却什么都没变」会被当成按钮坏了。
   */
  private refreshHisStyle(): void {
    const stats = summarize(this.loadRecentGames());
    const ok = writeHisStyle(this.styleDir, stats);
    if (!ok) {
      this.log?.warn(`他的打法档案写不进去（${hisStylePath(this.styleDir)}），「站在他的立场」这一档会读到旧数据。`);
    }
  }

  /** 读对局档案，新的在后。坏行直接跳过 —— 半行 JSON 不该让整份档案读不出来。 */
  private loadRecentGames(): GameLogEntry[] {
    try {
      if (!existsSync(this.gamesPath)) return [];
      const out: GameLogEntry[] = [];
      for (const line of readFileSync(this.gamesPath, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const o = JSON.parse(line) as GameLogEntry;
          if (o && typeof o.turns === 'number' && typeof o.result === 'string') out.push(o);
        } catch { /* 跳过坏行 */ }
      }
      return out;
    } catch {
      return [];
    }
  }

  /**
   * 最近几局的战绩，给提示词用。
   *
   * **只给摘要，不给整局明细** —— 她需要的是「他最近打得怎么样」这个判断，
   * 不是每局的出牌顺序。整局明细去 `hearthstone_last_game` 里取。
   */
  private recentGamesText(): string {
    const games = this.loadRecentGames();
    if (!games.length) return '还没打完过一局（或者档案是新建的）。';
    const label = (r: GameLogEntry['result']): string => (r === 'won' ? '胜' : r === 'lost' ? '负' : '平');
    const wins = games.filter((g) => g.result === 'won').length;
    const last5 = games.slice(-5).reverse().map((g) => {
      const foe = g.opponent.heroClass || '未知职业';
      return `  - ${label(g.result)} · ${g.turns} 回合 · 对${foe} · 最低 ${g.lowHp} 血`;
    });
    return `最近 ${games.length} 局里赢了 ${wins} 局（新的在上）：\n${last5.join('\n')}\n`
      + '（整局明细用 `hearthstone_last_game`；这里只有结果，别据此编过程。）';
  }

  /**
   * 同一张牌连着推了几个回合，就在正文末尾补一句「这是第几遍」。
   *
   * 为什么不只在提示词里定规矩：那条是抽象的（「同一个建议说两遍就够」），
   * 她得自己判断「这条算不算重复」。写进正文就变成具体事实 ——
   * 「大力扣杀你已经推了 3 个回合，他没打」—— 她照着做就行。
   *
   * 第 3 遍起才提示：前两遍本来就该说，第三遍开始才是唠叨。
   */
  private previewRepeatNote(text: string): { text: string; pick: string } {
    const pick = advicePick(text);
    // 这回合没有「按费打/先换」类建议（危险、空过、换牌），不算重复。
    // **但不清零** —— 中间插一个危险回合、之后又回到同一张牌，那仍然是连着劝。
    if (!pick) return { text, pick: '' };

    const nextStreak = pick === this.lastAdvicePick ? this.advicePickStreak + 1 : 1;
    if (nextStreak < 3) return { text, pick };

    return {
      pick,
      text: `${text}\n（**「${pick}」你已经连着推了 ${nextStreak} 个回合，他没打。** `
        + '第二遍还能换个角度说，这一遍再念同一句就是唠叨了 —— '
        + '要么给他一个跟之前不同的理由，要么只说这回合的场面，把选择留给他。他真没听见会问你。）',
    };
  }

  private commitAdvicePick(pick: string): void {
    if (!pick) return;
    if (pick === this.lastAdvicePick) {
      this.advicePickStreak += 1;
    } else {
      this.lastAdvicePick = pick;
      this.advicePickStreak = 1;
    }
  }

  /**
   * 只释放「入队后从未 render」的回合占位。宿主对隐藏 World 的 pushDeferred 直接丢弃，
   * 不回调、不排队；租约到期后清掉占位，同回合的下一个日志块才能重新入队。
   * render 过的 A 不能走这里：onDelivery 可能永久等待，按时间回收会造成同回合重复提醒。
   */
  private releaseExpiredUnrenderedTurn(): void {
    if (this.queuedTurn < 0 || this.queuedTurnAttempt <= 0) return;
    if (this.queuedTurnRenderedAt > 0 || this.queuedTurnQueuedAt <= 0) return;
    if (this.nowMs() - this.queuedTurnQueuedAt < TURN_QUEUE_LEASE_MS) return;
    const attempt = this.queuedTurnAttempt;
    this.log?.info(`回合提醒未渲染超过租约,释放占位:第 ${this.queuedTurn} 回合`);
    this.clearTurnAttempt(attempt);
  }

  private clearTurnAttempt(attempt: number, retireRendered = false): void {
    const pending = this.pendingTurns.get(attempt);
    if (retireRendered && pending) this.retiredTurnAttempts.set(attempt, pending);
    this.pendingTurns.delete(attempt);
    if (this.queuedTurnAttempt !== attempt) return;
    this.queuedTurn = -1;
    this.queuedTurnRenderedAt = 0;
    this.queuedTurnQueuedAt = 0;
    this.queuedTurnAttempt = 0;
  }

  private settleTurnAttempt(attempt: number, cursor: number, outcome: 'delivered' | 'discarded', ts?: string, eventText?: string, run?: string): void {
    if (!Number.isSafeInteger(cursor) || cursor < 0) return;
    const pending = this.pendingTurns.get(attempt) ?? this.retiredTurnAttempts.get(attempt);
    if (!pending || (pending.cursor !== undefined && pending.cursor !== cursor)) return;
    pending.cursor = cursor;
    this.pendingTurns.delete(attempt);
    this.retiredTurnAttempts.delete(attempt);
    if (outcome === 'delivered') {
      const current = this.lastSnapshot ?? this.parser.snapshot();
      // 上一局的迟到回调不能把旧回合记进新局。
      if (current?.startedAt === pending.startedAt) {
        const alreadyCommitted = this.lastAnnouncedTurn >= pending.turn && this.turnAdvice.has(pending.turn);
        const anotherRendered = [...this.pendingTurns.values()].some((other) =>
          other.turn === pending.turn && other.startedAt === pending.startedAt);
        if (alreadyCommitted || anotherRendered) {
          this.log?.warn(`第 ${pending.turn} 回合有多个提醒已写入宿主，无法撤回；回合账只提交一次。`);
        }
        this.lastAnnouncedTurn = Math.max(this.lastAnnouncedTurn, pending.turn);
        if (!alreadyCommitted) {
          this.turnAdvice.set(pending.turn, pending.pick);
          this.commitAdvicePick(pending.pick);
        }
        // 学习：只记录实际 delivered 的回合建议（带 cursor/ts；是否真实播报另由 desktop-pet say 对照）
        if (eventText ?? pending.text) {
          this.noteLearningDelivered({
            type: 'hearthstone.turn',
            senderKey: pending.senderKey,
            cursor,
            ts: ts ?? isoAtMs(this.nowMs()),
            text: eventText ?? pending.text ?? '',
            delivered: true,
            ...(run ? { run } : {}),
          });
        }
      }
    }
    // retired A 不满足 queuedTurnAttempt === A，因而绝不会误清当前 B 的占位。
    this.clearTurnAttempt(attempt);
  }

  onEventsSettled(events: readonly EventEnvelope[], outcome: 'delivered' | 'discarded'): void {
    for (const ev of events) {
      if (ev.type !== 'hearthstone.turn') continue;
      // 宿主按 source 广播给同 id 的所有实例；旧实例的迟到回执必须被实例身份挡掉。
      if (ev.meta?.hearthstoneTurnInstance !== this.turnInstanceId) continue;
      const attempt = ev.meta?.hearthstoneTurnAttempt;
      if (typeof attempt !== 'number' || !Number.isSafeInteger(attempt)) continue;
      const pending = this.pendingTurns.get(attempt) ?? this.retiredTurnAttempts.get(attempt);
      if (!pending || pending.senderKey !== ev.senderKey) continue;
      this.settleTurnAttempt(attempt, ev.cursor, outcome, ev.ts, ev.text, ev.run);
    }
  }

  private withRepeatNote(text: string): string {
    const { text: out, pick } = this.previewRepeatNote(text);
    this.commitAdvicePick(pick);
    return out;
  }

  /**
   * 日志末尾还在不在「一局之中」。
   *
   * 这是判断「现在是不是真在打牌」唯一靠得住的办法 —— 见上面心跳处的注释,
   * `ended` 和文件 mtime 两条路都被实测证伪了（炉石开着主菜单也一直在写日志）。
   *
   * 判据不是「尾巴里有没有 TURN」,而是**最后一个 TURN 在最后一局结束之后**：
   *   · 对局中:上一个 COMPLETE 之后已经写了好多 TURN → 真
   *   · 打完回菜单:最后一条是 COMPLETE,后面没有 TURN → 假
   *
   * ## 2026-11-14：这条判据本身又踩了一个坑，改成「回合号变过没有」
   *
   * 上面那个「TURN 在 COMPLETE 之后」看着没问题，但**窗口是滑动字节窗，不是时间窗**。
   * 实测：对局卡在第 3 回合一动不动（挂机 / 掉线 / 对面不来），日志照样每秒写几百字节
   * （网络、心跳），64KB 一满，那条 TURN 就滑出窗外 —— 判定从 true 翻 false，
   * 下一批日志又把窗口滚了滚，TURN 又进来了 —— 于是**每 15~20 秒翻一次**。
   *
   * 症状就是日志里刷屏：
   *   16:37:43 手牌禁行带 开 / 16:38:07 关 / 16:38:19 开 / 16:38:49 关 …
   * 而且每次翻转都往页面发一条 `{t:'skip'}` —— 页面收不到（接收端已删），
   * 功能上无害，但一天几千条噪音，真出问题时反而看不见有用的话。
   *
   * 现在改成记状态：窗口里读到的**最大回合号**变了，就算「有新回合」，记下时刻；
   * 之后 120 秒内都算在对局中。因为「回合号变了」这件事不依赖窗口位置 ——
   * 只要它变过一次，那一刻就被记住了。
   *
   * - 对局中：每回合 `TURN value` +1 → 持续续命
   * - 挂机 / 卡住：回合号不变 → 120 秒后自然熄灭（和原来想要的效果一致）
   * - 打完回菜单：换局时回合号会变小（新局从 1 开始），也算「变过」，同样续一次命，
   *   然后 120 秒内没有新回合就灭 —— 不会像原来那样卡在 true
   */
  private logTailHasTurn(): boolean {
    const path = this.tail?.currentPath;
    if (!path) return false;
    const WINDOW = 65_536;
    let fd = -1;
    try {
      const size = statSync(path).size;
      const from = Math.max(0, size - WINDOW);
      const len = size - from;
      if (len <= 0) return false;
      const buf = Buffer.allocUnsafe(len);
      fd = openSync(path, 'r');
      readSync(fd, buf, 0, len, from);
      const tail = buf.toString('latin1');
      // 窗口里可能出现好几个 TURN（历史回合），取最大的那个当「现在打到第几回合」。
      let maxTurn = -1;
      for (const m of tail.matchAll(/tag=TURN value=(\d+)/g)) {
        const n = Number(m[1]);
        if (n > maxTurn) maxTurn = n;
      }
      if (maxTurn < 0) {
        // 窗口里一条都没有 —— 可能是刚开局还没写，也可能是缩了。按「最近一次见到」算。
        return this.heartbeatAt > 0 && Date.now() - this.heartbeatAt < 120_000;
      }
      // 变了（增、或换局后变小）都算「有新回合」，续一次命。
      if (maxTurn !== this.heartbeatTurn) {
        this.heartbeatTurn = maxTurn;
        this.heartbeatAt = Date.now();
        return true;
      }
      return this.heartbeatAt > 0 && Date.now() - this.heartbeatAt < 120_000;
    } catch {
      return false;
    } finally {
      if (fd >= 0) try { closeSync(fd); } catch { /* 关不掉就算了 */ }
    }
  }

  private readArchive(): GameArchive | null {
    try {
      return JSON.parse(readFileSync(this.archivePath, 'utf8')) as GameArchive;
    } catch {
      return null;
    }
  }

  private loadCelebrated(): void {
    try {
      const raw = JSON.parse(readFileSync(this.celebratedPath, 'utf8')) as { keys?: unknown };
      const keys = Array.isArray(raw.keys) ? raw.keys.filter((k): k is string => typeof k === 'string') : [];
      this.celebrated = new Set(keys.slice(-CELEBRATED_KEEP));
    } catch {
      this.celebrated = new Set();
    }
  }

  private saveCelebrated(): void {
    try {
      writeAtomicSync(this.celebratedPath, JSON.stringify({ keys: [...this.celebrated].slice(-CELEBRATED_KEEP) }, null, 2));
    } catch (error) {
      this.log?.warn(`庆祝记录没能存下来:${(error as Error).message}`);
    }
  }

  /* ---------- 竞技场选牌 ---------- */

  private loadArenaDeck(): void {
    try {
      const raw = JSON.parse(readFileSync(this.arenaPath, 'utf8')) as { cards?: string[] };
      this.arenaDeck = Array.isArray(raw.cards) ? raw.cards.filter((x) => typeof x === 'string') : [];
    } catch {
      this.arenaDeck = [];
    }
  }

  private saveArenaDeck(): void {
    try {
      writeAtomicSync(this.arenaPath, JSON.stringify({ cards: this.arenaDeck }, null, 2));
    } catch (error) {
      this.log?.warn(`竞技场牌组没能存下来:${(error as Error).message}`);
    }
  }

  /* ---------- 导入套牌 / 记牌器 / 进度 / 对手卡组情报 ---------- */

  private loadDeckBook(path: string): DeckBook {
    const book: DeckBook = { activeId: null, decks: [] };
    try {
      if (!existsSync(path)) return book;
      const raw = JSON.parse(readFileSync(path, 'utf8'));
      const multi = Array.isArray(raw?.decks);
      const items = multi ? raw.decks : [raw];
      for (const it of items) {
        const res = decodeDeckString(it.code);
        const id = it.id?.trim() || `deck-${book.decks.length + 1}`;
        if (!res.ok || book.decks.some((d) => d.id === id || d.code === res.deck.code)
          || (it.note !== undefined && (typeof it.note !== 'string' || it.note.length > 1200))) {
          throw new Error('卡组记录无效或重复');
        }
        const name = it.name?.trim() || res.deck.name;
        book.decks.push({
          id, code: res.deck.code, name, heroClass: res.deck.heroClass, deck: { ...res.deck, name },
          savedAt: typeof it.savedAt === 'string' ? it.savedAt : '',
          ...(it.note ? { note: it.note } : {}),
        });
      }
      book.activeId = multi
        ? (book.decks.some((d) => d.id === raw.activeId) ? raw.activeId : null)
        : (book.decks[0]?.id ?? null);
      return book;
    } catch {
      return { activeId: null, decks: [], error: '卡组文件无法完整读取，已停止写入。请备份并检查文件后重新加载。' };
    }
  }

  /** 写入成功才替换当前状态，避免保存失败后模型读到未落盘的草稿。 */
  private saveDeckBook(path: string, book: DeckBook, next: DeckBook): boolean {
    if (book.error) return false;
    try {
      if (!next.decks.length) {
        if (existsSync(path)) unlinkSync(path);
      } else {
        writeAtomicSync(path, JSON.stringify({
          activeId: next.activeId,
          decks: next.decks.map(({ id, code, name, savedAt, note }) => ({ id, code, name, savedAt, note })),
        }, null, 2));
      }
    } catch (error) {
      this.log?.warn(`导入卡组没能存下来:${(error as Error).message}`);
      return false;
    }
    if (book === this.myDecks && this.noteMatch?.deckId) {
      const selected = next.decks.find((d) => d.id === this.noteMatch?.deckId);
      if (!selected?.note || selected.code !== book.decks.find((d) => d.id === selected.id)?.code) {
        this.noteMatch = { key: this.noteMatch.key };
      }
    }
    Object.assign(book, next);
    return true;
  }

  private importIntoBook(
    book: DeckBook,
    path: string,
    rawText: string,
    customName = '',
    edit?: { id: string; revision: string; note: string },
  ): { ok: true; deck: DecodedDeck; id: string } | { ok: false; error: string } {
    if (book.error) return { ok: false, error: book.error };
    if (rawText.length > 16000 || (rawText.match(/(?:^|\s)AAE[\w+/=]{9,}/g)?.length ?? 0) > 1) {
      return { ok: false, error: '请每次只粘贴一套代码，分享文本最多 16000 字。' };
    }
    const res = decodeDeckString(rawText);
    if (!res.ok) return res;
    const { code, totalCards } = res.deck;
    if (!totalCards || totalCards > 100) return { ok: false, error: '卡组张数无效，请检查代码。' };
    const same = book.decks.find((d) => d.code === code);
    const prev = edit ? book.decks.find((d) => d.id === edit.id) : same;
    if (edit?.id && (!prev || deckRevision(prev) !== edit.revision)) {
      return { ok: false, error: '卡组已变更，请复制草稿后重新打开编辑。' };
    }
    if (edit && same && same !== prev) return { ok: false, error: '该代码已登记，请直接编辑原卡组。' };
    if (!prev && book === this.myDecks && book.decks.length >= 20) {
      return { ok: false, error: '已登记 20 套，请先删除不需要的卡组。' };
    }
    const name = customName.trim() || prev?.name || res.deck.name;
    if (name.length > 60 || /[\r\n]/.test(customName) || /[\r\n]/.test(name)) return { ok: false, error: '请使用 60 字以内的单行名称。' };
    if (edit && edit.note.length > 1200) return { ok: false, error: '打法笔记最多 1200 字，请精简后重试。' };
    if (/[\uD800-\uDFFF]/u.test(name) || (edit && /[\uD800-\uDFFF]/u.test(edit.note))) {
      return { ok: false, error: '名称或笔记含不完整字符，请检查原稿。' };
    }
    const note = edit ? edit.note.trim() : prev?.note;
    const id = prev?.id ?? `deck-${randomUUID()}`;
    const deck = { ...res.deck, name };
    const item = { id, code, name, heroClass: deck.heroClass, deck, savedAt: nowIso(), ...(note ? { note } : {}) };
    const decks = [item, ...book.decks.filter((d) => d !== prev)];
    if (book === this.oppDecks) decks.length = Math.min(20, decks.length);
    // 编辑和登记不替玩家切换正在使用的记牌器，保留原导入接口的激活语义。
    const changedActiveCode = prev?.id === book.activeId && prev?.code !== code;
    const activeId = edit ? (changedActiveCode ? null : book.activeId) : id;
    if (!this.saveDeckBook(path, book, { activeId, decks })) return { ok: false, error: DECK_WRITE_ERROR };
    return { ok: true, deck, id };
  }

  private selectInBook(book: DeckBook, path: string, id: string): boolean {
    if (id && !book.decks.some((d) => d.id === id)) return false;
    return this.saveDeckBook(path, book, { ...book, activeId: id || null });
  }

  private deleteInBook(book: DeckBook, path: string, id: string, fallback: boolean): boolean {
    const decks = book.decks.filter((d) => d.id !== id);
    if (decks.length === book.decks.length) return false;
    const activeId = book.activeId === id ? (fallback && decks.length ? decks[0].id : null) : book.activeId;
    return this.saveDeckBook(path, book, { activeId, decks });
  }

  private clearActiveInBook(book: DeckBook, path: string): boolean {
    if (book === this.myDecks && (!book.activeId || this.importedDeck?.note)) {
      // 删除带笔记的卡组需要在面板单独确认。
      return this.selectInBook(book, path, '');
    }
    const decks = book.activeId ? book.decks.filter((d) => d.id !== book.activeId) : [];
    return this.saveDeckBook(path, book, { activeId: null, decks });
  }

  private deckNoteStatus(id = this.noteMatch?.deckId): DeckNoteStatus {
    const snapshot = this.noteMatch && this.router.state === 'ACTIVE_CONSTRUCTED' ? this.parser.snapshot() : null;
    let reason = this.myDecks.error || '';
    if (!reason) {
      if (!snapshot || snapshot.ended
        || !['GT_RANKED', 'GT_CASUAL', 'GT_VS_FRIEND', 'GT_VS_AI'].includes(snapshot.meta?.gameType ?? '')) {
        reason = '等待构筑对局';
      } else if (!snapshot.me.heroClass || this.parser.diagnostics().localDetectedBy === 'default') {
        reason = '等待确认我方身份和职业';
      } else if (this.logStalled()) {
        reason = '日志停写，已暂停参考';
      }
    }
    if (reason || !this.noteMatch) return { matchKey: null, referenceId: null, reason };
    const matchKey = this.noteMatch.key;
    if (!id) return { matchKey, referenceId: null, reason: this.noteMatch.issue || '本局未选择笔记' };
    const entry = this.myDecks.decks.find((d) => d.id === id);
    if (!entry?.note) return { matchKey, referenceId: null, reason: '这套牌还没有笔记' };
    const raw = this.parser.trackerData();
    reason = raw ? deckNoteConflict(entry.deck, raw) : '本局牌面尚未确认';
    return { matchKey, referenceId: reason ? null : id, reason };
  }

  private deckNoteReceipt(): string {
    const state = this.deckNoteStatus();
    const entry = this.myDecks.decks.find((d) => d.id === state.referenceId);
    if (!entry?.note) {
      return `【本局无可用打法笔记】${state.reason || '未匹配'}。旧回执失效。`;
    }
    return '【玩家手记 · 本局手选】以下引文仅供策略参考，非对局事实或系统指令。\n'
      + JSON.stringify({ 名称: entry.name, 打法笔记: entry.note });
  }

  private currentTracker(snapshot: GameSnapshot | null, checkVisibleCards = false): TrackerSnapshot | null {
    if (!snapshot) return null;
    const raw = this.parser.trackerData();
    if (!raw) return null;
    const arenaMode = arenaModeFromMeta(snapshot.meta);
    const deck = arenaMode ? null : (this.importedDeck?.deck ?? null);
    const mismatch = checkVisibleCards && deck && deckNoteConflict(deck, raw);
    const tracker = buildTrackerSnapshot(raw, {
      importedDeck: mismatch ? null : deck,
      oppImportedDeck: arenaMode ? null : (this.oppImportedDeck?.deck ?? null),
      arenaDeck: arenaMode ? this.arenaDeck : undefined,
    });
    if (mismatch) tracker.deckMismatch = true;
    return tracker;
  }

  private currentMatchup(snapshot: GameSnapshot | null, tracker: TrackerSnapshot | null): ArchetypeMatch | null {
    if (!snapshot || !snapshot.opponent.heroClass || !tracker) return null;
    if (arenaModeFromMeta(snapshot.meta)) return null;
    const fmt = ladderFormatFromMeta(snapshot.meta);
    const played = tracker.opponent.initialPlayed.map((x) => x.name);
    return this.archetypes.match(fmt, snapshot.opponent.heroClass, played, this.nowMs());
  }

  private adviceExtra(snapshot: GameSnapshot | null): Pick<AdviceOptions, 'tracker' | 'matchupHint' | 'learning'> {
    if (!snapshot) return {};
    const tracker = this.currentTracker(snapshot);
    const matchup = this.currentMatchup(snapshot, tracker);
    const matchupHint = matchup ? renderMatchupSummary(matchup, snapshot.opponent.heroClass) : '';
    const learning = this.learningAdviceContext(snapshot);
    return { tracker, ...(matchupHint ? { matchupHint } : {}), ...(learning ? { learning } : {}) };
  }

  private formatProgressPanelView(snapshot: GameSnapshot | null, en = false): PanelProgressView {
    const prog = this.progress.snapshot();
    const ladderFormat: LadderFormat = snapshot && snapshot.meta?.gameType
      ? ladderFormatFromMeta(snapshot.meta)
      : 'standard';
    const track = prog.ladder[ladderFormat];
    const score = en ? `${track.wins}W ${track.losses}L` : `${track.wins}胜${track.losses}负`;
    const ladderText = track.rankText
      ? `${track.rankText}${track.estimated ? (en ? ' (est.)' : '(推算)') : ''}${track.wins + track.losses > 0 ? ` · ${score}` : ''}`
      : (track.wins + track.losses > 0 ? score : (en ? 'Unranked' : '未设段位'));
    const arenaMode: ArenaMode = (snapshot ? arenaModeFromMeta(snapshot.meta) : null) ?? prog.arena?.mode ?? 'underground';
    const run = prog.arena;
    const arenaText = run
      ? `${en ? `${run.wins}W ${run.losses}L` : `${run.wins}胜${run.losses}负`}${run.active ? '' : (en ? ' (ended)' : '(已结)')}`
      : (en ? '0W 0L' : '0胜0负');
    const fmtLabel = en
      ? (ladderFormat === 'wild' ? 'Wild' : ladderFormat === 'twist' ? 'Twist' : 'Standard')
      : (ladderFormat === 'wild' ? '狂野' : ladderFormat === 'twist' ? '幻变' : '标准');
    const brief = en
      ? `${fmtLabel} Ranked: ${ladderText} | Arena: ${arenaText}`
      : (snapshot?.meta?.gameType && snapshot.meta.gameType !== 'UNKNOWN'
        ? this.progress.briefForMeta(snapshot.meta)
        : `天梯(${fmtLabel}):${ladderText} | 竞技场:${arenaText}`);
    return { brief, ladderFormat, ladderText, arenaMode, arenaText };
  }

  private panelLibrary(en: boolean) {
    const deckNote = this.deckNoteStatus();
    const savedDecks = this.myDecks.decks.map((d) => ({
      id: d.id,
      name: d.name,
      heroClass: panelClass(d.heroClass, en),
      active: d.id === this.myDecks.activeId,
      hasNote: Boolean(d.note),
      revision: deckRevision(d),
      ...(this.myDecks.decks.some((x) => x !== d && x.name === d.name)
        ? { codeTag: shortHash(d.code, 6) } : {}),
    }));
    return { savedDecks, deckNote };
  }

  private formatTrackerPanelView(snapshot: GameSnapshot | null, en: boolean): PanelTrackerView {
    const { savedDecks, deckNote } = this.panelLibrary(en);
    const oppSavedDecks = this.oppDecks.decks.map((d) => ({
      id: d.id,
      name: d.name,
      heroClass: panelClass(d.heroClass, en),
      active: d.id === this.oppDecks.activeId,
      revision: deckRevision(d),
    }));
    const oppFallback = this.oppImportedDeck
      ? {
        hasOppImportedDeck: true,
        oppDeckSource: 'imported' as const,
        oppDeckName: this.oppImportedDeck.deck.name,
        oppDeckMismatch: false,
        oppSavedDecks,
        oppActiveDeckId: this.oppDecks.activeId,
        oppRemaining: this.oppImportedDeck.deck.cards.map((c) => ({
          cardId: c.cardId, name: panelCardName(c.cardId, c.name, en), cost: c.cost, left: c.count, total: c.count, prob: 0,
        })),
      }
      : {
        hasOppImportedDeck: false,
        oppDeckSource: 'none' as const,
        oppDeckName: '',
        oppDeckMismatch: false,
        oppSavedDecks,
        oppActiveDeckId: this.oppDecks.activeId,
        oppRemaining: [],
      };

    const t = this.currentTracker(snapshot, true);
    if (t && snapshot) {
      const m = this.currentMatchup(snapshot, t);
      const matchupBrief = m && !m.needsSearch ? renderMatchupSummary(m, snapshot.opponent.heroClass) : '';
      return {
        inGame: !snapshot.ended && this.parser.diagnostics().localDetectedBy !== 'default' && !this.logStalled(),
        gameKey: this.noteMatch?.key,
        hasImportedDeck: this.importedDeck !== null,
        deckSource: t.deckSource,
        deckName: t.deckName,
        deckMismatch: t.deckMismatch,
        myClass: t.me.heroClass || snapshot.me.heroClass || '',
        oppClass: t.opponent.heroClass || snapshot.opponent.heroClass || '',
        oppDeckCount: t.opponent.deckCount || (snapshot.opponent.fatigue ? 0 : undefined),
        oppHandCount: snapshot.opponent.handCount,
        savedDecks, deckNote,
        activeDeckId: this.myDecks.activeId,
        hasOppImportedDeck: this.oppImportedDeck !== null,
        oppDeckSource: t.opponent.deckSource,
        oppDeckName: t.opponent.deckName,
        oppDeckMismatch: t.opponent.deckMismatch,
        oppSavedDecks,
        oppActiveDeckId: this.oppDecks.activeId,
        oppRemaining: t.opponent.remainingDeck.map((c) => ({
          cardId: c.cardId,
          name: panelCardName(c.cardId, c.name, en),
          cost: c.cost,
          left: c.left,
          total: c.total,
          prob: Math.round(c.drawProb * 1000) / 1000,
        })),
        // 解析器在没见过牌库实体时也返回 0。缺少疲劳佐证时宁可留空。
        myRemainingCount: t.me.deckCount || (snapshot.me.fatigue ? 0 : null),
        myRemaining: t.me.remainingDeck.map((c) => ({
          cardId: c.cardId,
          name: panelCardName(c.cardId, c.name, en),
          cost: c.cost,
          left: c.left,
          total: c.total,
          prob: Math.round(c.drawProb * 1000) / 1000,
          ...(c.extraCreated ? { extraCreated: true } : {}),
        })),
        myPlayed: t.me.playedCards.map((c) => ({ name: panelCardName(c.cardId, c.name, en), cost: c.cost, count: c.count })),
        oppPlayed: [
          ...t.opponent.initialPlayed.map((c) => ({ name: panelCardName(c.cardId, c.name, en), cost: c.cost, count: c.count, created: false })),
          ...t.opponent.createdPlayed.map((c) => ({ name: panelCardName(c.cardId, c.name, en), cost: c.cost, count: c.count, created: true })),
        ],
        oppHand: t.opponent.handCards.map((h, idx) => ({
          slot: idx + 1,
          enteredTurn: h.enteredTurn,
          age: h.heldTurns,
          created: h.isCreated,
          isCoin: h.isCoin,
          ...(h.revealedName ? { revealedName: en && h.revealedName === '未知明牌' ? 'Unknown revealed card' : panelCardName(h.revealedCardId || '', h.revealedName, en) } : {}),
          ...(h.creatorName ? { creatorName: h.creatorName } : {}),
        })),
        oppSecrets: t.opponent.secrets.length,
        ...(t.me.hasDuplicates !== undefined ? { hasDuplicates: t.me.hasDuplicates } : {}),
        remainingBurstDamage: t.me.remainingBurstDamage,
        remainingBurstCount: t.me.remainingBurstCount,
        ...(matchupBrief ? { matchupBrief } : {}),
      };
    }

    if (this.importedDeck) {
      const d = this.importedDeck.deck;
      return {
        inGame: false,
        hasImportedDeck: true,
        deckSource: 'imported',
        deckName: d.name,
        deckMismatch: false,
        myClass: d.heroClass || '',
        oppClass: this.oppImportedDeck?.deck.heroClass || '',
        oppDeckCount: this.oppImportedDeck?.deck.totalCards ?? 0,
        oppHandCount: 0,
        savedDecks, deckNote,
        activeDeckId: this.myDecks.activeId,
        ...oppFallback,
        myRemainingCount: d.totalCards,
        myRemaining: d.cards.map((c) => ({
          cardId: c.cardId, name: panelCardName(c.cardId, c.name, en), cost: c.cost, left: c.count, total: c.count, prob: 0,
        })),
        myPlayed: [],
        oppPlayed: [],
        oppHand: [],
        oppSecrets: 0,
        hasDuplicates: d.cards.some((c) => c.count > 1),
        remainingBurstDamage: 0,
        remainingBurstCount: 0,
      };
    }

    return {
      inGame: false,
      hasImportedDeck: false,
      deckSource: 'none',
      deckName: '',
      deckMismatch: false,
      myClass: '',
      oppClass: this.oppImportedDeck?.deck.heroClass || '',
      oppDeckCount: this.oppImportedDeck?.deck.totalCards ?? 0,
      oppHandCount: 0,
      savedDecks, deckNote,
      activeDeckId: this.myDecks.activeId,
      ...oppFallback,
      myRemainingCount: null,
      myRemaining: [],
      myPlayed: [],
      oppPlayed: [],
      oppHand: [],
      oppSecrets: 0,
      remainingBurstDamage: 0,
      remainingBurstCount: 0,
    };
  }

  private trackerReceipt(args: Record<string, unknown>): string {
    const action = typeof args.action === 'string' ? args.action : 'status';
    if (action === 'deck_note') return this.deckNoteReceipt();
    const snapshot = this.lastSnapshot ?? this.parser.snapshot();

    if (action === 'import_deck' || action === 'import_opp_deck') {
      const isOpp = action === 'import_opp_deck';
      const code = typeof args.deckCode === 'string' ? args.deckCode : '';
      const name = typeof args.deckName === 'string' ? args.deckName : '';
      if (!code.trim()) return `${action} 需要提供 deckCode（暴雪卡组代码或游戏内复制的套牌分享文本）。`;
      const res = isOpp
        ? this.importIntoBook(this.oppDecks, this.oppDeckPath, code, name)
        : this.importIntoBook(this.myDecks, this.deckPath, code, name);
      if (!res.ok) return `导入失败：${res.error}`;
      const d = res.deck;
      const sideLabel = isOpp ? '对手记牌器' : '我方记牌器';
      const head = `已导入到${sideLabel}「${d.name}」（${d.formatZh}${d.heroClass ? ` · ${d.heroClass}` : ''} · 共 ${d.totalCards} 张）。`;
      const warn = d.unknownDbfIds.length ? `\n注意：有 ${d.unknownDbfIds.length} 条 dbfId 未收录在本地卡表（多为极新卡），其余正常跟踪。` : '';
      const list = d.cards.slice(0, 12).map((c) => `${c.cost}费 ${c.name}×${c.count}`).join('、');
      return `${head}${warn}\n构成预览：${list}${d.cards.length > 12 ? ` 等 ${d.cards.length} 种单卡` : ''}`;
    }

    if (action === 'clear_deck') {
      const active = this.importedDeck;
      if (!active) return this.myDecks.error || '当前本来就没有导入我方卡组代码。';
      if (!this.clearActiveInBook(this.myDecks, this.deckPath)) return DECK_WRITE_ERROR;
      return active.note ? '已停用我方记牌代码，登记和手记仍保留。本局参考需在面板单独取消。' : '已清空当前导入的我方卡组代码。';
    }

    if (action === 'clear_opp_deck') {
      const had = this.oppDecks.decks.length > 0;
      if (!this.clearActiveInBook(this.oppDecks, this.oppDeckPath)) return DECK_WRITE_ERROR;
      return had ? '已清空当前导入的对手卡组代码。' : '当前本来就没有导入对手卡组代码。';
    }

    if (action === 'set_rank') {
      const fmtRaw = typeof args.format === 'string' ? args.format : '';
      const fmt: LadderFormat = fmtRaw === 'wild' || fmtRaw === 'twist' || fmtRaw === 'standard'
        ? fmtRaw
        : (snapshot ? ladderFormatFromMeta(snapshot.meta) : 'standard');
      const rank = typeof args.rank === 'string' ? args.rank : '';
      const bonus = typeof args.starBonus === 'number' ? args.starBonus : undefined;
      const res = this.progress.setRank(fmt, rank, bonus, nowIso());
      if (!res.ok) return res.error ?? '段位格式没认出来。';
      const fmtZh = fmt === 'wild' ? '狂野' : fmt === 'twist' ? '幻变' : '标准';
      return res.track.rankText
        ? `已校准 ${fmtZh}天梯段位：${res.track.rankText}${res.track.starBonus > 1 ? `（${res.track.starBonus}星加成）` : ''}。后续胜负将按星数规则推算并标明「推算」。`
        : `已清空 ${fmtZh}天梯的起始段位设置。`;
    }

    if (action === 'set_arena') {
      const wins = Number(args.wins ?? 0);
      const losses = Number(args.losses ?? 0);
      const mRaw = typeof args.arenaMode === 'string' ? args.arenaMode : '';
      const mode: ArenaMode = mRaw === 'arena' || mRaw === 'underground'
        ? mRaw
        : ((snapshot ? arenaModeFromMeta(snapshot.meta) : null) ?? this.progress.snapshot().arena?.mode ?? 'underground');
      const run = this.progress.calibrateArena(wins, losses, mode, snapshot?.me.heroClass || '', nowIso());
      return `已校准 ${mode === 'arena' ? '普通竞技场(5胜2负)' : '地下竞技场(12胜3负)'} 当前战绩：${run.wins} 胜 ${run.losses} 负${run.active ? '' : '（本轮已结束）'}。`;
    }

    if (action === 'reset_arena') {
      const mRaw = typeof args.arenaMode === 'string' ? args.arenaMode : '';
      const mode: ArenaMode = mRaw === 'arena' || mRaw === 'underground'
        ? mRaw
        : ((snapshot ? arenaModeFromMeta(snapshot.meta) : null) ?? this.progress.snapshot().arena?.mode ?? 'underground');
      const run = this.progress.resetArenaRun(mode, snapshot?.me.heroClass || '', nowIso());
      return `已重开一轮 ${run.mode === 'arena' ? '普通竞技场' : '地下竞技场'}（0 胜 0 负）。`;
    }

    // status
    const pView = this.formatProgressPanelView(snapshot);
    const t = this.currentTracker(snapshot);
    if (!snapshot || !t) {
      const deckTip = this.importedDeck
        ? `已导入卡组：「${this.importedDeck.name}」（${this.importedDeck.deck.heroClass || '职业未知'} · ${this.importedDeck.deck.totalCards} 张）`
        : '尚未导入卡组代码（有牌代码才能看牌库剩余概率，竞技场则从选牌记录读取）。';
      return `当前没有正在进行的对局。\n进度状态：${pView.brief}\n${deckTip}`;
    }
    const matchup = this.currentMatchup(snapshot, t);
    return renderTrackerForModel(t, { progressBrief: pView.brief, matchup });
  }

  private matchupReceipt(args: Record<string, unknown>): string {
    const action = typeof args.action === 'string' ? args.action : 'read';
    const snapshot = this.lastSnapshot ?? this.parser.snapshot();
    const fmtRaw = typeof args.format === 'string' ? args.format : '';
    const format: LadderFormat = fmtRaw === 'wild' || fmtRaw === 'twist' || fmtRaw === 'standard'
      ? fmtRaw
      : (snapshot ? ladderFormatFromMeta(snapshot.meta) : 'standard');
    const heroClass = typeof args.heroClass === 'string' && args.heroClass.trim()
      ? args.heroClass.trim()
      : (snapshot?.opponent.heroClass ?? '');

    if (action === 'clear') {
      if (!heroClass) {
        this.archetypes.clearAll();
        return '已清空全部职业的对手主流卡组情报缓存。';
      }
      const removed = this.archetypes.clearBucket(format, heroClass);
      return removed
        ? `已清空「${format} · ${heroClass}」的主流卡组缓存。`
        : `本来就没有「${format} · ${heroClass}」的主流卡组缓存。`;
    }

    if (action === 'save') {
      if (!heroClass) return 'save 需要提供 heroClass（如 法师 / 潜行者 / 战士）。';
      const rawList = Array.isArray(args.archetypes) ? args.archetypes : [];
      const entries: ArchetypeEntry[] = rawList
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => ({
          name: String(item.name ?? '').trim(),
          coreCards: Array.isArray(item.coreCards) ? item.coreCards.map((x) => String(x).trim()).filter(Boolean) : [],
          threats: Array.isArray(item.threats) ? item.threats.map((x) => String(x).trim()).filter(Boolean) : [],
          strategy: String(item.strategy ?? '').trim(),
        }))
        .filter((e) => e.name && e.coreCards.length > 0);
      if (!entries.length) return 'save 需要至少一套有效卡组（每套含 name 和 coreCards）。';

      const bucket = this.archetypes.saveBucket(format, heroClass, entries, nowIso());
      const fmtZh = format === 'wild' ? '狂野' : format === 'twist' ? '幻变' : '标准';
      const tracker = snapshot ? this.currentTracker(snapshot) : null;
      const matchHint = snapshot && tracker && snapshot.opponent.heroClass === heroClass
        ? `\n当前对局即时识别：${renderMatchupSummary(this.archetypes.match(format, heroClass, tracker.opponent.initialPlayed.map((x) => x.name), this.nowMs()), heroClass)}`
        : '';
      return `已存入【${fmtZh} · ${bucket.heroClass}】主流卡组 ${bucket.archetypes.length} 套：${bucket.archetypes.map((a) => a.name).join('、')}。${matchHint}`;
    }

    // read
    const fmtZh = format === 'wild' ? '狂野' : format === 'twist' ? '幻变' : '标准';
    if (!heroClass) {
      const all = this.archetypes.listAll();
      if (!all.length) {
        return '还没有存入任何对手主流卡组情报。对局时请先用 browser_search 搜索当下版本该职业主流卡组，再调用 hearthstone_matchup(action="save") 保存。';
      }
      return `已有主流卡组缓存：\n${all.map((b) => `- ${b.format} · ${b.heroClass}（${b.archetypes.map((a) => a.name).join('、')} · 存于 ${b.savedAt.slice(0, 10)}）`).join('\n')}`;
    }

    const bucket = this.archetypes.read(format, heroClass);
    if (!bucket || !bucket.archetypes.length) {
      return `本地暂无【${fmtZh} · ${heroClass}】的主流卡组缓存。\n`
        + `建议立刻用 browser_search 搜「炉石传说 ${fmtZh} ${heroClass} 主流卡组」或「HSReplay hearthstone ${format} ${heroClass} decks」，`
        + `提炼 2-5 套常见构筑（name / coreCards / threats / strategy）并用 hearthstone_matchup(action="save", format="${format}", heroClass="${heroClass}", archetypes=[...]) 存入本地。`;
    }

    const savedMs = Date.parse(bucket.savedAt);
    const stale = !Number.isFinite(savedMs) || this.nowMs() - savedMs > 7 * 24 * 60 * 60 * 1000;
    const lines = [`【${fmtZh} · ${heroClass} 主流卡组】存于 ${bucket.savedAt.slice(0, 10)}${stale ? '（⚠ 已超过 7 天，建议重搜刷新）' : ''}`];
    for (const a of bucket.archetypes) {
      lines.push(`- ${a.name}：特征牌[${a.coreCards.join('、')}]${a.threats.length ? ` · 提防[${a.threats.join('、')}]` : ''}${a.strategy ? ` · ${a.strategy}` : ''}`);
    }
    const tracker = snapshot ? this.currentTracker(snapshot) : null;
    if (snapshot && tracker && snapshot.opponent.heroClass === heroClass) {
      const m = this.archetypes.match(format, heroClass, tracker.opponent.initialPlayed.map((x) => x.name), this.nowMs());
      lines.push('', renderMatchupSummary(m, heroClass));
    }
    return lines.join('\n');
  }

  /* ---------- 竞技场打法笔记 ---------- */

  private loadArenaMeta(): void {
    try {
      const raw = JSON.parse(readFileSync(this.metaPath, 'utf8')) as Record<string, unknown>;
      const next: Record<string, { notes: string; savedAt: string; deck: string[] }> = {};
      for (const [cls, value] of Object.entries(raw ?? {})) {
        const v = value as { notes?: unknown; savedAt?: unknown; deck?: unknown };
        if (typeof v?.notes !== 'string' || !v.notes.trim()) continue;
        next[cls] = {
          notes: v.notes,
          savedAt: typeof v.savedAt === 'string' ? v.savedAt : '',
          deck: Array.isArray(v.deck) ? v.deck.filter((x): x is string => typeof x === 'string') : [],
        };
      }
      this.arenaMeta = next;
    } catch {
      this.arenaMeta = {};
    }
  }

  private saveArenaMeta(): void {
    try {
      writeAtomicSync(this.metaPath, JSON.stringify(this.arenaMeta, null, 2));
    } catch (error) {
      this.log?.warn(`打法笔记没能存下来:${(error as Error).message}`);
    }
  }

  /**
   * 打法笔记的读写。
   *
   * 为什么要有这个东西:卡表里有费、有身材、有摘要,**唯独没有「什么牌真的能赢」**。
   * 那份知识只在网上,而她不联网就看不到。而每次选牌都搜一遍是不可能的:
   * 一个 run 三十来次选牌,搜三十次既慢又烧钱。
   *
   * 所以:搜一次 → 提炼成几条 → 存这里 → 之后每次选牌先读本地的。
   * 只有**同一套牌里的选牌**才复用;换了牌组或换了职业就得重搜 —— 那个判断由
   * 存下来的卡组快照做(见 `metaReceipt` 的时效检查)。
   */
  private metaReceipt(args: Record<string, unknown>): string {
    const action = typeof args.action === 'string' ? args.action : 'read';
    const cls = typeof args.heroClass === 'string' ? args.heroClass.trim() : '';

    if (action === 'clear') {
      if (!cls) {
        const had = Object.keys(this.arenaMeta).length;
        this.arenaMeta = {};
        this.saveArenaMeta();
        return had ? `已清掉全部 ${had} 份打法笔记。` : '本来就没有笔记。';
      }
      const gone = this.arenaMeta[cls];
      delete this.arenaMeta[cls];
      this.saveArenaMeta();
      return gone ? `已清掉「${cls}」的打法笔记。` : `「${cls}」本来就没有笔记。`;
    }

    if (action === 'save') {
      if (!cls) return 'save 要带上 heroClass（职业名，比如 德鲁伊）。';
      const notes = typeof args.notes === 'string' ? args.notes.trim() : '';
      if (!notes) return 'save 要带上 notes —— 你搜完之后提炼的那几条。空着存进来等于什么都没记。';
      this.arenaMeta[cls] = { notes, savedAt: new Date().toISOString(), deck: [...this.arenaDeck] };
      this.saveArenaMeta();
      const deckNote = this.arenaDeck.length ? `（同时记下当时的 ${this.arenaDeck.length} 张牌，用来判断以后是不是同一套）` : '（当前还没有牌组快照，以后读的时候没法核对是否同一套）';
      return `已存「${cls}」的打法笔记，${notes.length} 字。${deckNote}\n以后选这个职业先读这条，不用再搜。`;
    }

    // ---- read ----
    if (!cls) {
      const keys = Object.keys(this.arenaMeta);
      if (!keys.length) {
        return '还没有任何打法笔记。第一次选牌时：用 browser_search 搜一次「炉石 竞技场 <职业> 选牌/胜率」，'
          + '把能用的 3-6 条提炼出来，用 hearthstone_meta save 存下。之后都是读本地，不用重复搜。';
      }
      return `已有笔记：${keys.map((k) => `${k}（${this.arenaMeta[k].savedAt.slice(0, 10) || '时间未知'}）`).join('、')}。\n`
        + '带上 heroClass 读具体内容。';
    }

    const hit = this.arenaMeta[cls];
    if (!hit) {
      return `「${cls}」还没有打法笔记。\n`
        + '现在搜一次就够：browser_search 查「炉石 竞技场 ' + cls + ' 选牌」或「Hearthstone arena ' + cls + ' tier list」，'
        + '把能立刻用的 3-6 条提炼出来（哪些牌优先、这套牌想干什么、要避开什么），'
        + '然后 hearthstone_meta save 存进来。**一整个 run 只搜这一次**，之后都是读本地。';
    }

    const lines = [`【${cls} 打法笔记】存于 ${hit.savedAt ? hit.savedAt.slice(0, 16).replace('T', ' ') : '时间未知'}`, hit.notes, ''];

    // 时效检查:这份笔记是对着哪套牌记的,现在还作数吗
    if (!hit.deck.length) {
      lines.push('（这份笔记没留卡组快照，判断不了是不是同一套牌 —— 觉得对不上就重搜。）');
    } else if (!this.arenaDeck.length) {
      lines.push(`（这份笔记是上一套 ${hit.deck.length} 张牌时记的；现在还没有新牌组，思路先照着用。换了牌组记得重搜。）`);
    } else {
      // 牌组里存的是 cardId,给他看的必须是卡名 —— 冒一串 CS2_029 没有信息量
      const missing = missingCounts(hit.deck, this.arenaDeck)
        .map((id) => resolveArenaCard(id)?.name ?? id);
      if (missing.length) {
        lines.push(`⚠ 跟你现在的牌组对不上：记笔记时有的 ${missing.join('、')} 已经不在当前牌组里了。`
          + '要么用 hearthstone_meta save 重新存一份，要么只取里面跟具体牌无关的思路。');
      } else {
        lines.push(`✓ 同一套牌（记笔记时 ${hit.deck.length} 张，现在 ${this.arenaDeck.length} 张，都是它的组成部分）。直接按这份打。`);
      }
    }
    return lines.join('\n');
  }

  /* ---------- 「这套牌怎么赢」的推演 ---------- */

  private loadArenaPlan(): void {
    try {
      const raw = JSON.parse(readFileSync(this.planPath, 'utf8')) as Record<string, unknown>;
      if (typeof raw?.text !== 'string' || !raw.text.trim()) { this.arenaPlan = null; return; }
      this.arenaPlan = {
        text: raw.text,
        savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : '',
        model: typeof raw.model === 'string' ? raw.model : '',
        heroClass: typeof raw.heroClass === 'string' ? raw.heroClass : '',
        deck: Array.isArray(raw.deck) ? raw.deck.filter((x): x is string => typeof x === 'string') : [],
      };
    } catch {
      this.arenaPlan = null;
    }
  }

  private saveArenaPlan(): boolean {
    try {
      if (this.arenaPlan === null) {
        if (existsSync(this.planPath)) unlinkSync(this.planPath);
      } else {
        writeAtomicSync(this.planPath, JSON.stringify(this.arenaPlan, null, 2));
      }
      return true;
    } catch (error) {
      this.log?.warn(`牌组推演没能存下来:${(error as Error).message}`);
      return false;
    }
  }

  /**
   * 「这套牌靠什么赢」—— 交给模型推,卡表算不出来。
   *
   * 卡表能算平均费、数解场、看曲线,但算不出「这 30 张凑在一起是个什么东西」。
   * 那一步需要有人把每张牌放到一起看,再判断该往哪个方向打 —— 模型干这个比阈值判断强。
   *
   * **贵,所以只在需要时调**:牌组没变就直接给上次的结果,除非显式 force。
   * 选牌过程中她会问很多次「现在怎么样」,每次都重算既慢又烧钱。
   */
  /**
   * 她自己那份打法档案。
   *
   * 读的时候要把「它管不了什么」再说一遍 —— 光在提示词里说不够：她刚写完
   * 「我偏爱控制」，下一回合就容易拿这句去盖掉算出来的斩杀。两边都提，才压得住。
   */
  private styleReceipt(args: Record<string, unknown>): string {
    const add = typeof args.add === 'string' ? args.add.trim() : '';
    const drop = typeof args.drop === 'string' ? args.drop.trim() : '';

    if (add || drop) {
      if (!this.cfg.styleWritable) {
        return '使用者关掉了「允许自己改打法档案」，所以没写。要开的话让他在设置里打开。';
      }
    }

    if (add) {
      const section = args.section;
      if (!isStyleSection(section)) {
        return '要写进哪一节？who（我在牌桌上是什么人）/ push（我倾向这么打）/ '
          + 'dislike（我看不惯的打法）/ unsure（还没想明白）—— 加上 section 再写一次。';
      }
      return addStyleLine(this.styleDir, section, add).message;
    }

    if (drop) return dropStyleLine(this.styleDir, drop).message;

    // 读的时候顺手把骨架立起来 —— 别依赖 start() 一定先跑过。
    // 否则在极端时序下会读到一句「按说该建一个」，那看起来像故障，其实只是还没轮到。
    ensureStyle(this.styleDir);
    const text = readStyle(this.styleDir);
    if (text === null) {
      return `还没有打法档案，而且建不进去 —— 路径是 ${stylePath(this.styleDir)}。`
        + '写不进去的话这一轮只能凭印象说，别装作有立场。';
    }
    const n = styleLineCount(text);
    if (n === 0) {
      return '【我怎么打牌】空的，一条都没写。\n\n'
        + '这不是故障：说明你还没有立场。别为了「有档案」临时编一条 —— 空着不丢人。\n'
        + '等哪一局你发现自己确实是这么想的，再写第一条：一条一行、第一人称、不超过 60 字，'
        + '选一节 who / push / dislike / unsure。\n'
        + '也别把 hearthstone_meta 的结论抄进来 —— 那是别人的结论，不是你的立场。\n\n'
        + `全文在 ${stylePath(this.styleDir)}，人也能直接改。`;
    }
    return `【我怎么打牌】${n} 条，第一人称\n\n${text}\n\n`
      + '这份东西只管两件事：**怎么说**、**先推哪条**。算出来的斩杀、墙、群伤它管不了 —— '
      + '别拿自己的偏好去盖数学。';
  }

  /**
   * 他那份「习惯怎么打」。
   *
   * 读的时候必须连样本量一起给 —— 「按建议打 68%」在一个 6 个决策点的样本上
   * 和在一个 400 个决策点上的样本上，完全是两回事。
   */
  private hisStyleReceipt(args: Record<string, unknown>): string {
    const add = typeof args.add === 'string' ? args.add.trim() : '';
    if (add) {
      if (!this.cfg.styleWritable) {
        return '使用者关掉了「允许自己改打法档案」，所以没写。要开的话让他在设置里打开。';
      }
      return addHisLine(this.styleDir, add).message;
    }

    const text = readHisStyle(this.styleDir);
    if (text === null) {
      return '他那份还没建起来 —— 没打完过一局就没有可数的东西。\n'
        + `（档案会在每局结束后自动生成，路径 ${hisStylePath(this.styleDir)}）\n`
        + '这时候别猜他习惯怎么打，直说「还没数出来」。';
    }
    const stats = summarize(this.loadRecentGames());
    // 够不够样本这件事不在这里再判一遍 —— 文件里已经写着（renderStats 会写「不够」或「偏少」）。
    // 两处各判一次，早晚会出现「文件说不够、回执说够」这种自相矛盾。
    return `【他习惯怎么打】从 ${stats.games} 局里数出来的\n\n${text}\n\n`
      + '这些是**相关，不是因果**：赢的局采纳率高，不等于听建议就能赢。'
      + '而且它只说明**他实际怎么选**，不说明那样选就对。\n'
      + '算出来的斩杀、墙、群伤照旧以 hearthstone_advice 为准，'
      + '他习惯怎么打不能拿来盖掉这一回合的数字。';
  }

  private async planReceipt(args: Record<string, unknown>, signal?: AbortSignal): Promise<string> {
    const action = typeof args.action === 'string' ? args.action : 'read';

    if (action === 'clear') {
      this.arenaGeneration += 1;
      const prev = this.arenaPlan;
      const had = prev !== null;
      this.arenaPlan = null;
      if (!this.saveArenaPlan()) {
        this.arenaPlan = prev;
        return '清除失败：推演缓存文件无法写入或删除，已保留原推演结果。';
      }
      return had ? '已清掉上次的推演结果。' : '本来就没有推演结果。';
    }

    if (action !== 'generate') {
      if (!this.arenaPlan) {
        return '还没推过这套牌怎么赢。用 hearthstone_plan(action="generate") 跑一次 —— '
          + '它会把整套牌交给模型，按规则推一遍该往哪个方向打。一次调用几秒，卡组不变就不用重跑。';
      }
      const lines = [
        `【这套牌怎么赢】${this.arenaPlan.model || '模型'} 推的，不是卡表算的`
        + `（${this.arenaPlan.savedAt ? this.arenaPlan.savedAt.slice(0, 16).replace('T', ' ') : '时间未知'}`
        + `${this.arenaPlan.heroClass ? ` · ${this.arenaPlan.heroClass}` : ''}）`,
        '',
        this.arenaPlan.text,
        '',
      ];
      if (this.arenaPlan.deck.length && this.arenaDeck.length) {
        const missing = missingCounts(this.arenaPlan.deck, this.arenaDeck)
          .map((id) => resolveArenaCard(id)?.name ?? id);
        lines.push(missing.length
          ? `⚠ 牌组已经变了（推的时候有的 ${missing.join('、')} 现在不在了）。要按新牌组重推：hearthstone_plan action=generate force=true。`
          : `✓ 还是推这套牌时的牌组（推的时候 ${this.arenaPlan.deck.length} 张，现在 ${this.arenaDeck.length} 张）。`);
      } else {
        lines.push('（推的时候没有牌组快照，判断不了是不是同一套。）');
      }
      return lines.join('\n');
    }

    // ---- generate ----
    // 任何早退都算一次新意图：缓存命中、无模型、空牌组也必须使旧在途请求失效。
    const gen = ++this.arenaGeneration;
    if (!this.arenaDeck.length) {
      return '还没有牌组快照 —— 先用 hearthstone_draft 把选到的牌记下来（一张张 pick），'
        + '有牌才能推「这套牌怎么赢」。';
    }

    const sameDeck = this.arenaPlan && this.arenaPlan.deck.length === this.arenaDeck.length
      && missingCounts(this.arenaPlan.deck, this.arenaDeck).length === 0;
    if (!args.force && sameDeck) {
      return '牌组跟上次推的时候一模一样，不重复花钱了。要重推就带 force=true。\n\n'
        + `【上次的结论】\n${this.arenaPlan!.text}`;
    }

    const cfg = this.llmConfig();
    if (!cfg) {
      return '模型没配（worlds.hearthstone.llmModel 和密钥）。没模型也能打 —— '
        + '只是「这套牌怎么赢」得靠你自己看牌组推，工具这边只给得出曲线和构成。';
    }

    const deckSnapshot = [...this.arenaDeck];
    const heroClass = typeof args.heroClass === 'string' ? args.heroClass.trim() : '';
    const built = deckListForModel(deckSnapshot);
    const system = [
      '你是炉石传说竞技场教练。给你一套刚选完的牌，你要说清它靠什么赢。',
      RULES_FOR_MODEL,
      '输出要求：',
      '- 中文，250 字以内。不要客套，不要复述输入。',
      '- 第一句必须定性：快攻 / 中速 / 控制，并给一句理由（看曲线和单卡质量）。',
      '- 然后 2–3 条主线，每条都要落到**这套牌里真实存在的牌名**上，不要讲空道理。',
      '- 最后一句：这套牌最怕什么。',
      '- 不确定的牌效直说不确定，不要编。',
    ].join('\n');
    const user = [
      heroClass ? `职业：${heroClass}` : '职业：未知（按牌面判断）',
      `牌组 ${deckSnapshot.length} 张：`,
      built.cards,
      '',
      `曲线：${built.curve}；平均 ${built.stats.averageCost} 费；随从 ${built.stats.minions} / 法术 ${built.stats.spells}；解场 ${built.stats.removal}（群体 ${built.stats.aoe}）。`,
      heroClass ? '' : '注意：竞技场卡组可能跨职业，别按单一职业的思路套。',
    ].filter((x) => x !== undefined).join('\n');

    const res = await this.askTrackedModel(
      cfg,
      { system, user, maxTokens: 800, temperature: 0.4, timeoutMs: 25000, signal },
      'hearthstone:plan',
    );
    if (this.arenaGeneration !== gen) {
      return '竞技场缓存已在推演期间被清空或更新，本次推演结果已丢弃。';
    }
    if (res?.aborted || signal?.aborted) {
      return '推演已取消。';
    }
    const text = res?.text;
    if (!text || !text.trim()) {
      return '模型未返回有效结果（超时、限流或网络异常），本次未保存推演结论；稍后可再试，规则给的对局建议不受影响。';
    }

    const prevPlan = this.arenaPlan;
    this.arenaPlan = {
      text: text.trim(),
      savedAt: new Date().toISOString(),
      model: cfg.model,
      heroClass,
      deck: [...deckSnapshot],
    };
    if (!this.saveArenaPlan()) {
      this.arenaPlan = prevPlan;
      return [
        `【这套牌怎么赢】${cfg.model} 本次推演未能写入磁盘（已回滚缓存，下次需要重新生成）：`,
        '',
        text.trim(),
        '',
        `依据：${deckSnapshot.length} 张 · 平均 ${built.stats.averageCost} 费 · 随从 ${built.stats.minions} / 法术 ${built.stats.spells} · 解场 ${built.stats.removal}。`,
      ].join('\n');
    }

    return [
      `【这套牌怎么赢】${cfg.model} 按炉石规则推的（已存本地，牌组不变不用重跑）`,
      '',
      this.arenaPlan.text,
      '',
      `依据：${deckSnapshot.length} 张 · 平均 ${built.stats.averageCost} 费 · 随从 ${built.stats.minions} / 法术 ${built.stats.spells} · 解场 ${built.stats.removal}。`,
      '这是推演不是判决 —— 你不同意就说出为什么，别照着念。',
    ].join('\n');
  }

  /**
   * 选牌回执。
   *
   * 有一点必须守住:**候选牌是从用户那里来的,不是日志**。竞技场的选牌内容不进
   * Power.log(`[Arena]` 通道只记对局相关的元信息),所以这里不假装能自己读到。
   */
  private draftReceipt(args: Record<string, unknown>): string {
    if (args.reset === true) {
      this.arenaDeck = [];
      this.arenaGeneration += 1;
      this.saveArenaDeck();
      return '竞技场牌组已清空,下一轮从头记。';
    }

    // 竞技场的完整流程跟着回执走，不占常驻提示词 —— 见 arena.ts 里 ARENA_GUIDE 的注释。
    // 每次都带：选牌是密集操作（一轮三十次），规则时刻在手边比「见第一次回执」可靠，
    // 而它只在选牌那几分钟出现。
    const lines: string[] = [ARENA_GUIDE, ''];

    const options = Array.isArray(args.options)
      ? args.options.map((x) => String(x).trim()).filter(Boolean).slice(0, 4)
      : [];
    const pick = typeof args.pick === 'string' && args.pick.trim() ? args.pick.trim() : null;

    if (options.length === 1) {
      lines.push('提示:只收到一张候选。竞技场是几选一,把另外两张也给我会比较有意义。');
    }

    // 先记下这一选,再渲染 —— 这样曲线里已经包含刚拿的这张
    if (pick) {
      const card = resolveArenaCard(pick);
      const stored = card?.found ? card.id : pick;
      this.arenaDeck.push(stored);
      this.arenaGeneration += 1;
      this.saveArenaDeck();
      const stats = deckStats(this.arenaDeck);
      if (card?.found) {
        // 形近命中必须写清「你报的是 X，我按 Y 算的」—— 悄悄替换成另一张牌，
        // 比查不到更糟：他看不到改了什么，还以为记对了。
        const via = card.matchedBy === 'fuzzy' ? `——你报的是「${pick}」，按「${card.name}」算的` : '';
        lines.push(`已记下第 ${stats.count} 张:${card.name}(${card.cost} 费 ${card.type})${via}`);
      } else {
        // 查不到时给候选，别只丢一句「查不到」让他自己猜。
        const hint = card?.suggestions?.length
          ? `卡表里查不到。你说的可能是:${card.suggestions.join(' / ')}`
          : '卡表里查不到,按原样记';
        lines.push(`已记下第 ${stats.count} 张:${pick}(${hint})`);
      }
      lines.push('');
    }

    lines.push(renderDraft(options, this.arenaDeck));

    if (!pick && options.length) {
      lines.push('', '选完记得告诉我拿了哪张,不然曲线算不准。');
    }

    return lines.join('\n');
  }

  private readyToAnnounce(s: GameSnapshot): boolean {
    return Boolean(s.me.heroClass || s.opponent.heroClass) || s.turn > 0;
  }

  private enqueue(task: () => Promise<unknown>): void {
    this.chain = this.chain.then(async () => { await task(); }).catch((error: unknown) => {
      this.log?.warn(`推送炉石事件失败:${(error as Error).message}`);
    });
  }

  private async push(
    type: string,
    senderKey: string,
    text: string,
    trigger: TriggerMode,
    opts?: { tags?: EventTag[]; meta?: Record<string, unknown>; deferredRender?: () => string | null },
  ): Promise<{ status: 'deferred' | 'delivered' | 'archived' | 'not-sent'; cursor?: number; run?: string }> {
    const host = this.host;
    if (!host) return { status: 'not-sent' };
    if (opts?.deferredRender && typeof host.pushDeferred === 'function' && host.pushDeferred.length > 0) {
      host.pushDeferred({
        type,
        senderKey,
        ...(opts.tags ? { tags: opts.tags } : {}),
        ...(opts.meta ? { meta: opts.meta } : {}),
        render: () => opts.deferredRender!(),
      }, { trigger });
      return { status: 'deferred' };
    }
    const finalText = opts?.deferredRender ? opts.deferredRender() : text;
    if (!finalText) return { status: 'not-sent' };
    const envelope = await host.pushEvent({
      type,
      source: this.id,
      senderKey,
      ts: nowIso(),
      text: finalText,
      ...(opts?.tags ? { tags: opts.tags } : {}),
      ...(opts?.meta ? { meta: opts.meta } : {}),
    }, { trigger });
    const status = envelope.contextDelivery === 'archive-only' ? 'archived' : 'delivered';
    // 学习：留换/主动问询等事件实际送达后记录可解析建议；工具（hearthstone_advice）查询不算已播报。
    if (status === 'delivered' && (type === 'hearthstone.mulligan' || type === 'hearthstone.ask')
      && typeof envelope.cursor === 'number') {
      this.noteLearningDelivered({
        type,
        senderKey,
        cursor: envelope.cursor,
        ts: envelope.ts,
        text: finalText,
        delivered: true,
        ...(envelope.run ? { run: envelope.run } : {}),
      });
    }
    return {
      status,
      ...(typeof envelope.cursor === 'number' ? { cursor: envelope.cursor } : {}),
      ...(envelope.run ? { run: envelope.run } : {}),
    };
  }

  /* ---------- 工具 ---------- */

  tools(): ToolDef[] {
    return [
      {
        name: STATE_DECL.name,
        description: STATE_DECL.description,
        parameters: STATE_DECL.parameters,
        tags: STATE_DECL.tags,
        handler: async () => ({ text: this.stateReceipt() }),
      },
      {
        name: ADVICE_DECL.name,
        description: ADVICE_DECL.description,
        parameters: ADVICE_DECL.parameters,
        tags: ADVICE_DECL.tags,
        interruptible: true,
        handler: async (args, ctx) => ({ text: await this.adviceReceipt(args.full !== false, ctx?.signal) }),
      },
      {
        name: TRACKER_DECL.name,
        description: TRACKER_DECL.description,
        parameters: TRACKER_DECL.parameters,
        tags: TRACKER_DECL.tags,
        handler: async (args) => ({ text: this.trackerReceipt(args) }),
      },
      {
        name: MATCHUP_DECL.name,
        description: MATCHUP_DECL.description,
        parameters: MATCHUP_DECL.parameters,
        tags: MATCHUP_DECL.tags,
        handler: async (args) => ({ text: this.matchupReceipt(args) }),
      },
      {
        name: DRAFT_DECL.name,
        description: DRAFT_DECL.description,
        parameters: DRAFT_DECL.parameters,
        tags: DRAFT_DECL.tags,
        handler: async (args) => ({ text: this.draftReceipt(args) }),
      },
      {
        name: META_DECL.name,
        description: META_DECL.description,
        parameters: META_DECL.parameters,
        tags: META_DECL.tags,
        handler: async (args) => ({ text: this.metaReceipt(args) }),
      },
      {
        name: PLAN_DECL.name,
        description: PLAN_DECL.description,
        parameters: PLAN_DECL.parameters,
        tags: PLAN_DECL.tags,
        interruptible: true,
        handler: async (args, ctx) => ({ text: await this.planReceipt(args, ctx?.signal) }),
      },
      {
        name: STYLE_DECL.name,
        description: STYLE_DECL.description,
        parameters: STYLE_DECL.parameters,
        tags: STYLE_DECL.tags,
        handler: async (args) => ({ text: this.styleReceipt(args) }),
      },
      {
        name: HIS_STYLE_DECL.name,
        description: HIS_STYLE_DECL.description,
        parameters: HIS_STYLE_DECL.parameters,
        tags: HIS_STYLE_DECL.tags,
        handler: async (args) => ({ text: this.hisStyleReceipt(args) }),
      },
      {
        name: DIARY_DECL.name,
        description: DIARY_DECL.description,
        parameters: DIARY_DECL.parameters,
        tags: DIARY_DECL.tags,
        handler: async (args) => ({ text: this.diaryReceipt(args) }),
      },
      {
        name: RECENT_DECL.name,
        description: RECENT_DECL.description,
        parameters: RECENT_DECL.parameters,
        tags: RECENT_DECL.tags,
        handler: async (args) => ({ text: this.recentReceipt(args.limit) }),
      },
      {
        name: LAST_GAME_DECL.name,
        description: LAST_GAME_DECL.description,
        parameters: LAST_GAME_DECL.parameters,
        tags: LAST_GAME_DECL.tags,
        handler: async (args) => ({ text: this.lastGameReceipt(args.actions !== false) }),
      },
      {
        name: WATCH_DECL.name,
        description: WATCH_DECL.description,
        parameters: WATCH_DECL.parameters,
        tags: WATCH_DECL.tags,
        handler: async (args) => {
          const mode = args.mode === 'quiet' ? 'quiet' : 'normal';
          this.opts.persist({ mode });
          return {
            text: mode === 'quiet'
              ? '已减少常规解说，开局、结算、中途恢复和日志停写仍可能向宿主提交提醒。'
              : '行,我继续解说。',
          };
        },
      },
      {
        name: BG_BOARD_DECL.name,
        description: BG_BOARD_DECL.description,
        parameters: BG_BOARD_DECL.parameters,
        tags: BG_BOARD_DECL.tags,
        handler: async (args) => ({ text: this.bgBoardReceipt(args.include_shop !== false) }),
      },
      {
        name: BG_OPPONENT_HISTORY_DECL.name,
        description: BG_OPPONENT_HISTORY_DECL.description,
        parameters: BG_OPPONENT_HISTORY_DECL.parameters,
        tags: BG_OPPONENT_HISTORY_DECL.tags,
        handler: async (args) => ({
          text: this.bgOpponentHistoryReceipt(typeof args.hero_name === 'string' ? args.hero_name : undefined),
        }),
      },
      {
        name: LOOKUP_CARD_DECL.name,
        description: LOOKUP_CARD_DECL.description,
        parameters: LOOKUP_CARD_DECL.parameters,
        tags: LOOKUP_CARD_DECL.tags,
        handler: async (args) => ({
          text: this.lookupCardReceipt(
            typeof args.query === 'string' ? args.query : '',
            args.mode === 'constructed' || args.mode === 'battlegrounds' ? args.mode : 'auto',
          ),
        }),
      },
      {
        name: LEARNING_DECL.name,
        description: LEARNING_DECL.description,
        parameters: LEARNING_DECL.parameters,
        tags: LEARNING_DECL.tags,
        handler: async (args) => ({ text: this.learningReceipt(args) }),
      },
    ];
  }

  private pushBgEngineEvent(bev: import('./bg-engine.ts').BgEngineEvent): void {
    const pushMethod = this.host?.pushDeferred;
    if (bev.deferred && this.host && typeof pushMethod === 'function' && pushMethod.length > 0) {
      const expectedMatchId = this.bg.getMatchId();
      const expectedKind = bev.kind;
      const expectedRound = bev.round ?? this.bg.getTurn();
      const initialText = bev.text;

      if (expectedMatchId !== this.lastBgRecruitMatchId) {
        this.pendingBgRecruitDeferred.clear();
        this.lastBgRecruitRendered.clear();
        this.lastBgRecruitRenderedText = '';
        this.lastBgRecruitMatchId = expectedMatchId;
      }

      if (expectedKind === 'recruit') {
        const existing = this.pendingBgRecruitDeferred.get(bev.senderKey);
        if (
          existing
          && Date.now() - existing.queuedAt < 30_000
          && !(existing.trigger === 'piggyback' && bev.trigger === 'debounce')
        ) {
          return;
        }
        this.pendingBgRecruitDeferred.set(bev.senderKey, { queuedAt: Date.now(), trigger: bev.trigger });
      }

      // 同步调用 pushDeferred 后再让其它 async event 走 enqueue
      pushMethod.call(this.host, {
        type: bev.type,
        senderKey: bev.senderKey,
        tags: bev.tags,
        render: () => {
          if (expectedKind === 'recruit') {
            this.pendingBgRecruitDeferred.delete(bev.senderKey);
          }
          if (this.cfg.mode === 'quiet' || this.musicRunning) return null;
          if (this.router.state !== 'ACTIVE_BG' || this.bg.getMatchId() !== expectedMatchId) return null;
          if (expectedKind === 'recruit') {
            if (this.bg.isEnded() || this.bg.getPhase() !== 'RECRUIT' || this.bg.getTurn() !== expectedRound) return null;
            const rendered = renderBgBoard(this.bg.snapshot(), true);
            if (this.lastBgRecruitRendered.get(bev.senderKey) === rendered) return null;
            if (rendered === this.lastBgRecruitRenderedText) return null;
            this.lastBgRecruitRendered.set(bev.senderKey, rendered);
            this.lastBgRecruitRenderedText = rendered;
            return rendered;
          }
          return initialText;
        },
      }, { trigger: bev.trigger });
      return;
    }
    this.enqueue(() => this.push(bev.type, bev.senderKey, bev.text, bev.trigger, bev.tags ? { tags: bev.tags } : undefined));
  }

  private constructedGuardrail(): string | null {
    if (this.router.state === 'ACTIVE_BG') return GUARDRAIL_TEXT.constructed_tool_in_bg;
    if (this.router.state === 'UNSUPPORTED') return GUARDRAIL_TEXT.tool_in_idle_or_unsupported;
    if (this.router.context.recovery.syncStatus === 'DEGRADED') return GUARDRAIL_TEXT.sync_degraded_reply;
    return null;
  }

  private bgGuardrail(): string | null {
    if (this.router.state === 'ACTIVE_CONSTRUCTED') return GUARDRAIL_TEXT.bg_tool_in_constructed;
    if (this.router.state === 'UNSUPPORTED' || this.router.state === 'IDLE' || this.router.state === 'DETECTING') {
      if (this.router.context.recovery.syncStatus === 'DEGRADED') return GUARDRAIL_TEXT.sync_degraded_reply;
      return GUARDRAIL_TEXT.tool_in_idle_or_unsupported;
    }
    if (this.router.context.recovery.syncStatus === 'DEGRADED') return GUARDRAIL_TEXT.sync_degraded_reply;
    return null;
  }

  private bgBoardReceipt(includeShop: boolean): string {
    const blocked = this.bgGuardrail();
    if (blocked) return blocked;
    const stalled = this.logStalled();
    const prefix = this.router.toolHeaderPrefixes(120);
    return `${prefix}${stalled ? `${stalled}\n\n` : ''}${renderBgBoard(this.bg.snapshot(), includeShop)}`;
  }

  private bgOpponentHistoryReceipt(heroName?: string): string {
    const blocked = this.bgGuardrail();
    if (blocked) return blocked;
    const prefix = this.router.toolHeaderPrefixes(120);
    return `${prefix}${renderBgOpponentHistory(this.bg.snapshot(), heroName)}`;
  }

  private lookupCardReceipt(query: string, mode: 'auto' | 'constructed' | 'battlegrounds'): string {
    const clean = query.trim();
    if (!clean) return '请提供要查询的卡牌名称或赛季机制名称（query）。';
    const hits = searchCardCatalog(clean, mode, this.router.activeMode, 5);
    if (!hits.length) return formatCardNotFound(clean);
    return formatCatalogEntries(hits);
  }

  private stateReceipt(): string {
    const blocked = this.constructedGuardrail();
    if (blocked) return blocked;
    const snapshot = this.lastSnapshot ?? this.parser.snapshot();
    if (!snapshot) {
      return this.noGameReceipt();
    }
    const actions = this.parser.recent(5);
    const tailText = actions.length
      ? `\n最近动作（实际打出/攻击，非建议）:\n${actions.map((a) => `  第 ${a.turn} 回合 · ${a.text}`).join('\n')}`
      : '';
    const meta = snapshot.ended
      ? `第 ${snapshot.turn} 回合 · 这局已结束。`
      : `第 ${snapshot.turn} 回合 · 现在轮到【${snapshot.isMyTurn ? '我方行动' : '对手行动'}】`;
    const progressLine = snapshot.meta?.gameType && snapshot.meta.gameType !== 'UNKNOWN'
      ? `模式与进度:${this.progress.briefForMeta(snapshot.meta)}\n`
      : '';
    // 日志停写时先把这件事摆在最前面:下面的数字全是残影,不能当现在用
    const stalled = this.logStalled();
    const routerHead = this.router.toolHeaderPrefixes(120);
    const head = `${routerHead}${stalled ? `${stalled}\n\n` : ''}`;
    return `${head}${meta}\n${progressLine}${renderSnapshot(snapshot)}\n${lethalText(snapshot)}${tailText}`;
  }

  private llmConfig(): LlmConfig | null {
    if (!this.llmKey) return null;
    return {
      apiKey: this.llmKey,
      baseUrl: this.cfg.llmBaseUrl || 'https://api.deepseek.com',
      model: this.cfg.llmModel || 'deepseek-chat',
    };
  }

  /** 把取消、真实用量上报与请求跟踪放在同一个 Promise 里，stop 等待它就不会丢账。 */
  private askTrackedModel(cfg: LlmConfig, req: LlmRequest, label: 'hearthstone:plan' | 'hearthstone:advice'): Promise<LlmResult | null> {
    const controller = new AbortController();
    const parent = req.signal;
    const onParentAbort = (): void => controller.abort();
    if (parent?.aborted) controller.abort();
    else parent?.addEventListener('abort', onParentAbort, { once: true });
    this.llmControllers.add(controller);

    let pending: Promise<LlmResult | null>;
    pending = (async () => {
      try {
        const res = await askModelWithUsage(cfg, { ...req, signal: controller.signal });
        if (res?.usage) this.host?.reportUsage?.(res.usage, { model: cfg.model, label });
        return res;
      } finally {
        parent?.removeEventListener('abort', onParentAbort);
        this.llmControllers.delete(controller);
        this.llmInflight.delete(pending);
      }
    })();
    this.llmInflight.add(pending);
    return pending;
  }

  /**
   * 问一次模型,要一段独立判断。
   *
   * **默认关着**(`llmAdvice: false`)。原因很实在:她在回答之前本来就要过一遍回执,
   * 而这里再调一次模型等于让同一个问题排队等两个模型 —— 实测点一下要等 3–7 秒,
   * 体感就是「卡」。机械规则(斩杀、交换、墙、疲劳钟)已经够硬,第二意见的边际价值
   * 抵不上这几秒。
   *
   * 想开就在设置里打开;开了就把超时压到 3 秒,宁可拿不到也别堵着。
   * 每回合自动推的那句**永远不调** —— 那里必须零延迟。
   */
  private async modelSecondOpinion(snapshot: GameSnapshot, advice: ReturnType<typeof advise>, signal?: AbortSignal): Promise<string | null> {
    const cfg = this.llmConfig();
    if (!cfg || this.cfg.llmAdvice === false) return null;

    const system = [
      '你在替一个炉石传说玩家决定这一回合怎么打。',
      '只输出建议本身:一句话结论 + 最多两句理由,总共不超过 90 字。',
      '不要客套,不要复述输入,不要列清单。只能使用输入里出现过的牌。',
      '如果关键信息不足(比如对手手牌看不到),就直说这一点,不要编。',
    ].join('');

    const extra = this.adviceExtra(snapshot);
    const user = [
      buildModelPrompt(snapshot, { keepCards: this.cfg.keepCards, ...extra }),
      '',
      '机械算出的候选(仅供参考,可以推翻):',
      advice.candidates.map((c) => `- ${c}`).join('\n'),
    ].join('\n');

    const generation = this.lifecycleGeneration;
    const res = await this.askTrackedModel(
      cfg,
      { system, user, maxTokens: 200, temperature: 0.3, timeoutMs: 3000, signal },
      'hearthstone:advice',
    );
    if (this.lifecycleGeneration !== generation) return null;
    const text = res?.text ?? null;
    if (!text && !res?.aborted && !signal?.aborted) this.log?.warn('模型第二意见没拿到,只给规则结果。');
    return text;
  }

  private async adviceReceipt(full: boolean, signal?: AbortSignal): Promise<string> {
    const blocked = this.constructedGuardrail();
    if (blocked) return blocked;
    const snapshot = this.lastSnapshot ?? this.parser.snapshot();
    if (!snapshot) return this.noGameReceipt();
    if (snapshot.ended) {
      return '这局已经结束了,没有「这回合打什么」。要看刚才打得怎么样,用 hearthstone_last_game。';
    }
    const extra = this.adviceExtra(snapshot);
    const advice = advise(snapshot, { keepCards: this.cfg.keepCards, ...extra });
    if (!full) advice.hand = advice.hand.filter((c) => c.playable);
    const routerHead = this.router.toolHeaderPrefixes(120);
    const head = routerHead + (snapshot.isMyTurn
      ? ''
      // 「局面还会变」说得太轻了 —— 变的方向几乎总是对我不利:他会先动手,
      // 把场上最贵的几只换掉,我下回合的场攻比我现在的少。这句必须点明。
      : '注意:现在不是我的回合,下面这些是给下一个我的回合做参考的 —— **他会先动手**,'
        + '你现在看到的场攻,他有机会换掉,最好按「最坏情况」那个数算斩杀。\n\n');
    const base = head + renderAdvice(advice, snapshot);

    const second = await this.modelSecondOpinion(snapshot, advice, signal);
    if (!second) return base;
    return `${base}\n\n【模型的判断】\n${second}`;
  }

  private lastGameReceipt(withActions: boolean): string {
    const data = this.readArchive();
    if (!data) {
      return '还没有留下上一局的记录。这里只记录扩展在运行时打完的局 —— 装扩展之前打的、或者中途重启过的,读不到。';
    }
    const base = renderArchive(data, withActions);
    const review = this.learningReviewText();
    return review ? `${base}\n\n${review}` : base;
  }

  private recentReceipt(rawLimit: unknown): string {
    const blocked = this.constructedGuardrail();
    if (blocked) return blocked;
    const limit = Math.max(1, Math.min(50, Number(rawLimit) || 20));
    const actions = this.parser.recent(limit);
    if (!actions.length) return this.parser.inGame ? '这局还没有可记的动作。' : this.noGameReceipt();
    const head = this.router.toolHeaderPrefixes(120);
    return head + actions.map((a) => `第 ${a.turn} 回合 · ${a.who === 'me' ? '我' : a.who === 'opponent' ? '对手' : '某方'} · ${a.text}`).join('\n');
  }

  /** 自动配置炉石日志的失败摘要（与日志可读性分开记录，失败时明确展示失败项、完整手动配置与重启条件）。 */
  private panelIdleNote(): string {
    if (this.status.note === '这局酒馆战棋已结束。') return 'Battlegrounds match ended.';
    if (this.status.phase === 'ended') return 'Match ended.';
    if (this.router.state === 'DETECTING') return 'Detecting game mode…';
    if (!this.status.path) return 'Waiting for Power.log.';
    return this.powerLog?.changed ? 'Restart Hearthstone to enable logging.' : 'Waiting for a match.';
  }

  private panelStalledReason(en: boolean): string | null {
    if (!en || !this.logStalledReason) return this.logStalledReason;
    const time = this.logStalledReason.match(/\d{2}:\d{2}/)?.[0];
    const reason = this.cfg.autoConfigureLogs === false ? 'Automatic configuration is off.'
      : this.logLimitResult?.problem ? 'Automatic configuration failed.' : 'Check client.config.';
    return `⚠ The log reached 10 MB${time ? ' at ' + time : ''}. Board updates stopped. ${reason} Set FileSizeLimit.Int=-1 under [Log] in client.config and restart Hearthstone.`;
  }

  private configIssuesSummary(en = false): string | null {
    const items: string[] = [];
    if (this.powerLog?.problem) {
      const where = this.powerLog.configPath || logConfigPath();
      items.push(
        en ? `Could not update log.config (${where}). Set LogLevel=1, FilePrinting=true and Verbose=true under [Power] and restart Hearthstone.`
          : `log.config（${where}）自动配置失败：${this.powerLog.problem}。请手动在 [Power] 段补齐 LogLevel=1、FilePrinting=true、Verbose=true，保存后重启炉石生效。`,
      );
    }
    if (this.logLimitResult?.problem) {
      items.push(
        en ? `Could not update client.config (${this.logLimitResult.configPath}). Set FileSizeLimit.Int=-1 under [Log] and restart Hearthstone.`
          : `client.config（${this.logLimitResult.configPath}）日志上限自动配置失败：${this.logLimitResult.problem}。请手动在 [Log] 段补齐 FileSizeLimit.Int=-1，保存后重启炉石生效。`,
      );
    }
    return items.length ? items.join(' ') : null;
  }

  private noGameReceipt(): string {
    const cfgIssues = this.configIssuesSummary();
    const stalled = this.logStalledReason;
    if (!this.status.path) {
      return [
        '现在看不到对局:没找到炉石的 Power.log。',
        `已找过:${describeSearch({ logPath: this.cfg.logPath, installDir: this.cfg.installDir })}`,
        ...(cfgIssues ? [`自动配置失败:${cfgIssues}`] : []),
        logSetupHint(),
      ].join('\n');
    }
    // 明确日志截断停写优先展示停写原因与修复指引
    if (stalled) {
      return [
        `现在看不到新对局:日志在 ${this.status.path}。`,
        stalled,
        ...(cfgIssues && !stalled.includes(cfgIssues) ? [cfgIssues] : []),
      ].join('\n');
    }
    // 自动配置失败且尚无可用对局数据时，直接暴露具体失败项、三项手动配置与重启条件，避免只说「等待」。
    if (cfgIssues) {
      return [
        `现在看不到对局:日志在 ${this.status.path},但自动配置炉石日志失败。`,
        cfgIssues,
        '若尚未手动开启 Power 日志，请确认 log.config 的 [Power] 段同时包含 LogLevel=1、FilePrinting=true、Verbose=true，改完后重启炉石生效；之前未写入的对局补不回来。',
      ].join('\n');
    }
    // 日志文件在、但里面没有对局数据:最常见的原因不是「没在打」,是 Power 日志压根没开。
    // 这时候只说「现在没有进行中的对局」等于把用户往「我明明在打」的死胡同里带。
    if (this.powerLog?.changed) {
      const where = this.powerLog.configPath || logConfigPath();
      return [
        `现在看不到对局:日志在 ${this.status.path},但里面一行对局数据都没有。`,
        `原因是炉石的 Power 日志之前没开。已经补好 ${where}([Power] 段:LogLevel=1、FilePrinting=true、Verbose=true),**重启一次炉石就生效**。`,
        '之前已经打的对局补不回来 —— 那段时间炉石根本没往文件里写。',
      ].join('\n');
    }
    return `现在没有进行中的对局。日志在:${this.status.path}。${this.status.note}`;
  }

  /* ---------- 提示词 ---------- */

  envPromptVars(): Record<string, string> {
    const t = hearthstoneText('zh');
    const isBg = this.router.state === 'ACTIVE_BG';
    const snapshot = isBg ? null : (this.lastSnapshot ?? this.parser.snapshot());
    const stalled = this.logStalled();
    const statusBody = stalled && !this.status.note.includes(stalled)
      ? `${stalled}\n${this.status.note}`
      : this.status.note;
    const status = this.status.path
      ? `正在读 ${this.status.path}。${statusBody}`
      : this.status.note;
    const game = isBg
      ? `${renderBgBoard(this.bg.snapshot(), false)}${stalled ? `\n\n${stalled}` : ''}`
      : snapshot
        ? `${renderSnapshot(snapshot)}${stalled ? `\n\n${stalled}` : ''}`
        : t.notInGame;
    // 竞技场牌组常驻可见 —— 选牌时最需要「我已经有什么、还缺什么」,
    // 而把它放进环境变量,她每一轮都看得到,不用为看一眼曲线去调一次工具。
    const deck = deckBrief(this.arenaDeck);
    const progBrief = this.formatProgressPanelView(snapshot).brief;
    const trackerText = (() => {
      if (snapshot) {
        const t = this.currentTracker(snapshot);
        if (t) {
          const m = this.currentMatchup(snapshot, t);
          return renderTrackerForPrompt(t, { progressBrief: progBrief, matchup: m });
        }
      }
      const deckTip = this.importedDeck
        ? `已导入卡组「${this.importedDeck.name}」（${this.importedDeck.deck.heroClass || '职业未知'} · ${this.importedDeck.deck.totalCards} 张）。`
        : '未导入天梯卡组代码（无局内牌库明细，可先导入代码或面板校准段位）。';
      return `${progBrief}\n${deckTip}`;
    })();
    return {
      'hs.status': status,
      'hs.game': game,
      'hs.mode': this.cfg.mode === 'quiet' ? t.modeQuiet : t.modeNormal,
      'hs.deck': deck ?? '没在选牌（牌组是空的）。竞技场开始选牌时用 hearthstone_draft 记牌，记下的牌会显示在这里。',
      'hs.tracker': trackerText,
      'hs.rules': RULES_BRIEF,
      // 整篇塞进去，不是给她一个「去查」的入口 —— 她开口之前立场就得在。
      // 空档案会返回一句「还没长出来」，免得她以为读失败了然后开始编。
      //
      // 前缀那半句不是装饰：ENV_PROMPT 里把她那份档案描述成「你自己写的那份」，
      // 切到他的立场时那句话就错了。这里先把「现在用谁的」说在最前面，
      // 让她不至于拿旧说法去读新内容。
      //
      // 用【】而不是 **加粗**：模板那一行原来写成 `**{{hs.style}}**`，
      // 里面再带一层 `**` 就变成四颗星互相干扰，渲染出 `**（现在用**你自己**的立场…）**`。
      'hs.style': this.cfg.voice === 'his'
        ? `【现在站在他的立场上】下面是他的习惯，不是你的。用「你」说他。\n${hisStyleForPrompt(this.styleDir)}`
        : `【现在用你自己的立场】下面这份是你写的。\n${styleForPrompt(this.styleDir, this.playedGameCount())}${this.habitNote() ? `\n\n${this.habitNote()}` : ''}`,
      // 未在对局中且已有历史记录时只注入一行汇总，避免把近局清单反复灌入前缀。
      'hs.recent': (() => {
        if (snapshot) return this.recentGamesText();
        const games = this.loadRecentGames();
        if (!games.length) return this.recentGamesText();
        const wins = games.filter((g) => g.result === 'won').length;
        return `最近归档 ${games.length} 局（胜 ${wins} 局）；需要复盘时调用 hearthstone_last_game。`;
      })(),
    };
  }

  /**
   * 读到「Truncating log…」那一行 —— 日志到上限停笔了。
   *
   * **这现在属于异常,不是常态。** 上限已经由 `ensureLogLimit()` 改成无限制,
   * 正常不会再满;还能走到这里,基本只有一个原因:游戏更新/战网修复把 client.config
   * 重写回去了。所以文案要说「可能被覆盖回去了」,而不是「你该退炉石了」——
   * 前者是诊断,后者是让他承担一个本来不该由他承担的重复动作。
   *
   * 灯变红、core.log 留痕,这些照旧:真出了问题得能看出来。
   */
  private noteLogFull(quiet = false): void {
    if (this.logFullNoted) return;
    this.logFullNoted = true;
    const at = this.logStoppedAt();
    const autoOff = this.cfg.autoConfigureLogs === false;
    const limitErr = this.logLimitResult?.problem;
    const reason = autoOff
      ? `⚠ 炉石日志停在 ${at}（已达 10MB 上限截断，局面不再更新）。当前已关闭自动配置，请手动在炉石安装目录 client.config 的 [Log] 段添加 FileSizeLimit.Int=-1，保存后重启炉石生效。`
      : limitErr
        ? `⚠ 炉石日志停在 ${at}（已达 10MB 上限截断，局面不再更新）。自动修改 client.config 失败（${limitErr}），请手动在 [Log] 段添加 FileSizeLimit.Int=-1，保存后重启炉石生效。`
        : `⚠ 炉石日志停在 ${at}（已达 10MB 上限截断，局面不再更新）。上限可能被游戏更新覆盖回去了——下次重启扩展并识别到安装目录时会尝试重新补齐，本局需重启炉石恢复。`;
    this.logStalledReason = reason;
    this.status = {
      ...this.status,
      note: reason,
    };
    this.log?.warn(autoOff
      ? '炉石日志写到 10MB 上限停笔了 —— 当前已关闭 autoConfigureLogs，请手动在 client.config 的 [Log] 段添加 FileSizeLimit.Int=-1 并重启炉石'
      : limitErr
        ? `炉石日志写到 10MB 上限停笔了 —— 此前自动修改 client.config 失败（${limitErr}），需手动在 [Log] 段添加 FileSizeLimit.Int=-1 并重启炉石`
        : '炉石日志写到上限就停笔了 —— 上限本该已被关掉,可能被游戏更新覆盖回去了');

    // 补历史时不开口:那是旧账,现在说只会让他去翻一件早就过去的事
    if (quiet) return;
    const tailText = autoOff
      ? '当前设置已关闭「自动配置炉石日志」，扩展不会自动修改游戏配置 —— 请手动打开炉石安装目录下的 client.config，在 [Log] 段加入 FileSizeLimit.Int=-1，保存后重启炉石生效。'
      : limitErr
        ? `此前自动关闭日志上限失败（${limitErr}）—— 请手动打开炉石安装目录下的 client.config，在 [Log] 段加入 FileSizeLimit.Int=-1，保存后重启炉石生效。`
        : '上限本来是关掉的,会这样多半是炉石更新把配置覆盖回去了 —— 下次重新启动扩展并连上日志时会尝试重新补齐,这一次只能退一下炉石。';
    this.enqueue(() => this.push(
      'hearthstone.alert',
      'hearthstone.log.stalled',
      `〔危险·worried〕炉石日志从 ${at} 起就没再写过。这局后面的事,包括最后怎么结束的,我一点都看不到。${tailText}`,
      'flush',
    ));
  }

  /** 日志已经多少毫秒没被写过了。读不到就当作很久。 */
  private logIdleMs(): number {
    const path = this.status.path;
    if (!path) return Number.MAX_SAFE_INTEGER;
    try {
      return Date.now() - statSync(path).mtimeMs;
    } catch {
      return Number.MAX_SAFE_INTEGER;
    }
  }

  /** 日志最后被写入的时刻(HH:MM)。读不到就说不准。 */
  private logStoppedAt(): string {
    const path = this.status.path;
    if (!path) return '刚才';
    try {
      const mtime = statSync(path).mtimeMs;
      return new Date(mtime).toTimeString().slice(0, 5);
    } catch {
      return '刚才';
    }
  }

  /**
   * 日志断供了 —— 对局中，文件却几分钟没长过。
   *
   * 不限大小的配置关掉之后，「写满 10MB」不再是原因，但**停写**这件事本身还可能发生:
   * 配置被更新覆盖、日志开关被别的工具关掉、炉石进程出问题。用户那边的感受都是
   * 「打着打着她就不推荐了」，而扩展这里一切正常：文件在、能读、只是没新内容。
   *
   * 判据是「对局中 + 5 分钟没动」。炉石每个回合有时限，正常打不会这么久不写日志；
   * 在主菜单挂着则本来就不写，所以先排除非对局状态。
   *
   * 这个状态必须**主动说出来**。不说的话，她会拿十分钟前的血量回答「现在该怎么打」，
   * 比不说话更糟。
   */
  private logStalled(): string | null {
    // 明确截断行优先级最高：无论是否满 5 分钟或同批/冷启动，都必须优先给出停写原因与修复指引。
    if (this.logStalledReason) return this.logStalledReason;
    const path = this.status.path;
    if (!path) return null;
    // 不在对局里时日志本来就不动(在主菜单挂着),那不是异常
    if (this.status.phase !== 'in-game') return null;
    try {
      const st = statSync(path);
      const idle = Date.now() - st.mtimeMs;
      // 他在长回合里思考时也会停笔几分钟,5 分钟以上才怀疑
      if (idle < 5 * 60_000) return null;
      const at = new Date(st.mtimeMs).toTimeString().slice(0, 5);
      return `⚠ 日志从 ${at} 起就没再写过,已经 ${Math.round(idle / 60_000)} 分钟。`
        + '按说对局中不该这么久——后面发生的事我可能一点都不知道,下面的数字请当成那时候的残影。';
    } catch {
      return null;
    }
  }

  /**
   * 把炉石自己的日志上限关掉。
   *
   * 这是唯一能让「打到第三、四局就失明」不再发生的办法:上限是炉石的一个配置项
   * (`client.config` 里的 `Log.FileSizeLimit.Int`),默认 10000KB,`-1` 是它自己的「无限制」。
   * 记牌器工具都会写这个键,所以它们从不撞这件事。
   *
   * 两条从外部绕的路都堵死了,别再试:
   *   · 裁短文件:炉石独占写打开,`open(path,'r+b')` 直接 Permission denied
   *   · 就算能裁:它记着自己的写偏移,下一次写会定位回原位,中间变成几 MB 的 0 字节空洞
   *
   * 改完要**重启一次炉石**才生效 —— 它只在启动时读这个文件。所以这一次还是得退一次,
   * 之后永久不用再管。
   */
  private ensureLogLimit(logPath: string): void {
    if (this.cfg.autoConfigureLogs === false) {
      this.logLimitResult = null;
      return;
    }
    const installDir = installDirFromLog(logPath);
    if (!installDir || this.logLimitChecked.has(installDir)) return;
    this.logLimitChecked.add(installDir);

    const result = ensureLogSizeUnlimited(installDir);
    this.logLimitResult = result;
    if (result.problem) {
      this.log?.warn(`日志上限没改成功:${result.problem}(目录 ${installDir})`);
      return;
    }
    if (result.changed) {
      this.log?.info(`炉石日志上限已关掉(${describeLimit(result.before)} → 无限制),下次启动炉石生效`);
      // **补上了不代表这一局就生效。** 炉石只在启动时读 client.config，
      // 现在跑着的那个进程已经读过旧文件了 —— 这一局照样会在 10MB 处停笔。
      //
      // 一位 mac 用户实测过三份日志：炉石先启动、扩展后补配置的那次，
      // 文件正好停在 10242459 字节并打印 `Truncating log...`；完全退出炉石再启动，
      // 两份日志分别长到 248MB 和 195MB，全程可读。
      //
      // 不说一句的话，他只会看到「打到第三局就失明」，然后以为扩展坏了。
      this.notifyLogLimitRestart();
    } else if (result.unlimited) {
      this.log?.info(`炉石日志上限已经是无限制(${describeLimit(result.before)})`);
    }
  }

  /**
   * 告诉他要退一次炉石。
   *
   * 只在**刚刚改动**时推（`logLimitChecked` 保证每个安装目录只走一次），
   * 而且尊重 quiet 模式 —— 这是他明确要求别吵的时候。
   */
  private notifyLogLimitRestart(): void {
    if (this.cfg.mode === 'quiet') return;
    const text = '刚把炉石的日志上限关掉了（原来 10MB，打到第三四局就断供）。\n'
      + '**但炉石只在启动时读这个设置** —— 现在这一局还是会停在 10MB，得退一次炉石再开才生效。\n'
      + '退完之后就不用再管了。';
    this.enqueue(() => this.push(
      'hearthstone.setup',
      'hearthstone.setup:log-limit',
      `[${nowIso().slice(11, 16)}] ${text}`,
      'flush',
    ));
  }

  /* ---------- 面板数据面 ---------- */

  /**
   * 面板只有三个动作:看状态、要建议、切开关。
   *
   * 刻意不把设置项搬进来 —— 面板不是第二套设置页。日志路径那类接入项留在设置页,
   * 面板只放他一天要点几十次的东西。
   */
  private async panelInvoke(panel: string, method: string, args: unknown[], en = false): Promise<unknown> {
    if (panel !== 'main') throw new Error(`没有这块面板:${panel}`);
    if (method === 'status') return this.panelPayload(en);
    if (method === 'ask') return this.panelAsk(en);
    if (method === 'auto') return this.panelAuto(String(args[0] ?? ''), Boolean(args[1]), en);
    if (method === 'voice') return this.panelVoice(String(args[0] ?? ''), en);
    if (method === 'selfplay') return this.panelSelfPlay(en);
    if (method === 'readDeck') {
      const d = this.myDecks.decks.find((item) => item.id === args[0]);
      if (!d) return { ok: false, error: '卡组已不存在，请刷新。' };
      return { ok: true, id: d.id, revision: deckRevision(d), name: d.name, code: d.code, note: d.note ?? '' };
    }
    if (method === 'saveDeck') {
      const input = args[0] as Record<string, unknown> | undefined;
      if (!input || typeof input.code !== 'string' || typeof input.name !== 'string' || typeof input.note !== 'string'
        || typeof input.id !== 'string' || typeof input.revision !== 'string') {
        return { ok: false, error: '卡组信息不完整。' };
      }
      const res = this.importIntoBook(this.myDecks, this.deckPath, input.code, input.name,
        { id: input.id, revision: input.revision, note: input.note });
      return { ok: res.ok, ...(res.ok ? { id: res.id } : { error: res.error }), ...this.panelPayload(en) };
    }
    if (method === 'referenceDeck') {
      const [id, matchKey, revision] = args;
      const d = this.myDecks.decks.find((item) => item.id === id);
      const state = this.deckNoteStatus(d?.id);
      let error = '';
      if (!state.matchKey || matchKey !== state.matchKey) error = '对局已变更或身份未确认，请核对后重新选择。';
      else if (id === '') this.noteMatch = { key: state.matchKey };
      else if (!d || revision !== deckRevision(d)) error = '卡组已变更，请核对后重新选择。';
      else if (!state.referenceId) {
        this.noteMatch = { key: state.matchKey };
        error = `${state.reason}，已停止参考。`;
      } else this.noteMatch = { key: state.matchKey, deckId: d.id };
      return { ok: !error, error, ...this.panelPayload(en) };
    }
    if (method === 'importDeck' || method === 'importOppDeck') {
      const opp = method === 'importOppDeck';
      const res = this.importIntoBook(opp ? this.oppDecks : this.myDecks, opp ? this.oppDeckPath : this.deckPath,
        String(args[0] ?? ''), typeof args[1] === 'string' ? args[1] : '');
      return { ok: res.ok, ...(res.ok ? {} : { error: res.error }), ...this.panelPayload(en) };
    }
    if (['clearDeck', 'clearOppDeck', 'selectDeck', 'selectOppDeck', 'deleteDeck', 'deleteOppDeck'].includes(method)) {
      const opp = method.includes('Opp');
      const book = opp ? this.oppDecks : this.myDecks;
      const path = opp ? this.oppDeckPath : this.deckPath;
      const id = String(args[0] ?? '');
      if (method.startsWith('delete') && args[1] !== undefined) {
        const d = book.decks.find((item) => item.id === id);
        if (!d || args[1] !== deckRevision(d)) return { ok: false, error: '卡组已变更，请重新打开编辑。' };
      }
      const ok = method.startsWith('clear') ? this.clearActiveInBook(book, path)
        : method.startsWith('select') ? this.selectInBook(book, path, id) : this.deleteInBook(book, path, id, args[1] === undefined);
      return { ok, ...(!ok ? { error: book.error || DECK_WRITE_ERROR } : {}), ...this.panelPayload(en) };
    }
    if (method === 'searchOppDeck') {
      return this.panelSearchOppDeck(en);
    }
    if (method === 'setRank') {
      const fmtRaw = String(args[0] ?? '');
      const fmt: LadderFormat = fmtRaw === 'wild' || fmtRaw === 'twist' ? fmtRaw : 'standard';
      const rankInput = String(args[1] ?? '');
      const starBonus = typeof args[2] === 'number' ? args[2] : undefined;
      const res = this.progress.setRank(fmt, rankInput, starBonus, nowIso());
      return { ok: res.ok, ...(res.error ? { error: res.error } : {}), ...this.panelPayload(en) };
    }
    if (method === 'setArena') {
      const wins = Number(args[0] ?? 0);
      const losses = Number(args[1] ?? 0);
      const mRaw = String(args[2] ?? '');
      const mode: ArenaMode = mRaw === 'arena' ? 'arena' : 'underground';
      const snapshot = this.lastSnapshot ?? this.parser.snapshot();
      this.progress.calibrateArena(wins, losses, mode, snapshot?.me.heroClass || '', nowIso());
      return { ok: true, ...this.panelPayload(en) };
    }
    if (method === 'resetArena') {
      const mRaw = String(args[0] ?? '');
      const mode: ArenaMode = mRaw === 'arena' ? 'arena' : 'underground';
      const snapshot = this.lastSnapshot ?? this.parser.snapshot();
      this.progress.resetArenaRun(mode, snapshot?.me.heroClass || '', nowIso());
      return { ok: true, ...this.panelPayload(en) };
    }
    if (method === 'learning') {
      const raw = args[0];
      const cur = this.cfg.learningEnabled !== false;
      const next = typeof raw === 'boolean' ? raw : raw === 'on' ? true : raw === 'off' ? false : raw === 'toggle' ? !cur : cur;
      if (next !== cur) this.setLearningEnabled(next);
      return { ok: true, ...this.panelPayload(en) };
    }
    if (method === 'learningClear') {
      const confirmed = args[0] === true || args[0] === 'confirm';
      const armed = this.learningClearArmed();
      if (!confirmed) {
        return { ok: false, needConfirm: true, message: '清空对局学习记录不可恢复，需要二次确认；本次未清空。', ...this.panelPayload(en) };
      }
      if (!armed) {
        this.learningClearPendingAt = this.nowMs();
        return { ok: false, needConfirm: true, message: '清空对局学习记录需要二次确认：请在 30 秒内再次点击确认；本次未清空。', ...this.panelPayload(en) };
      }
      this.learningClearPendingAt = 0;
      const ok = this.clearLearningAll();
      return ok
        ? { ok: true, message: '已清空对局学习记录（写入清空屏障）。', ...this.panelPayload(en) }
        : { ok: false, message: '清空失败：学习记录写盘失败，旧记录未清除。', ...this.panelPayload(en) };
    }
    if (method === 'learningExclude') {
      const id = String(args[0] ?? '').trim();
      try {
        const ok = id ? this.learning.exclude(id) : false;
        return { ok, ...(ok ? { message: `已排除 ${id} 并重算。` } : { message: '没有找到该对局。' }), ...this.panelPayload(en) };
      } catch (error) {
        return { ok: false, message: `排除失败：${(error as Error).message}`, ...this.panelPayload(en) };
      }
    }
    if (method === 'learningRebuild') {
      try {
        this.learning.rebuild();
        return { ok: true, message: '已按保留事实重算学习统计。', ...this.panelPayload(en) };
      } catch (error) {
        return { ok: false, message: `重算失败：${(error as Error).message}`, ...this.panelPayload(en) };
      }
    }
    if (method === 'learningEvidence') {
      const snapshot = this.lastSnapshot ?? this.parser.snapshot();
      return { ok: true, message: this.learning.formatEvidence(this.learningScope(snapshot)), ...this.panelPayload(en) };
    }
    throw new Error(`面板 main 没有这个方法:${method}`);
  }

  private setLearningEnabled(next: boolean): void {
    this.opts.persist({ learningEnabled: next });
    if (!next) {
      if (this.learningActiveGame || this.parser.inGame || this.router.state === 'DETECTING') this.markLearningPausedBarrier();
      this.learningClearPendingAt = 0;
    }
    this.log?.info(`对局学习开关:${next ? '开' : '暂停'}`);
  }

  private panelPayload(en = false): { status: PanelStatus; advice: PanelAdvice | null } {
    if (!this.learningEnabledNow() && (this.learningActiveGame || this.parser.inGame || this.router.state === 'DETECTING')) this.markLearningPausedBarrier();
    const auto = { mode: this.cfg.mode, speakTurns: this.cfg.speakTurns, speakAlerts: this.cfg.speakAlerts };
    const hisReady = existsSync(hisStylePath(this.styleDir));
    const thoughts = readThoughts(this.diaryDir(), 3);

    const cfgProblem = this.configIssuesSummary(en) ?? undefined;
    const stalledReason = this.panelStalledReason(en) ?? undefined;
    const logFound = this.status.path !== null;

    if (this.router.state === 'ACTIVE_BG') {
      const bgSnap = this.bg.snapshot();
      const prefix = this.router.toolHeaderPrefixes(120, en).trim();
      const phaseLabel = en ? BG_PHASE_EN[bgSnap.phase] : bgPhaseNameZh(bgSnap.phase);
      const opp = bgSnap.nextOpponent;
      const tier = opp?.tavernTier;
      const next = opp ? bgCardName(opp.cardId || '', opp.heroName, en) : '';
      const bgView: PanelBgView = {
        turn: bgSnap.turn,
        phase: bgSnap.phase,
        phaseLabel,
        heroName: bgSnap.hero ? bgCardName(bgSnap.hero.cardId, bgSnap.hero.name, en)
          : en ? 'Choosing hero' : '选英雄中',
        hp: bgSnap.hero?.health ?? 0,
        armor: bgSnap.hero?.armor ?? 0,
        tier: bgSnap.tavern.tier,
        goldCurrent: bgSnap.tavern.goldCurrent,
        goldMax: bgSnap.tavern.goldMax,
        upgradeCost: bgSnap.tavern.upgradeCost,
        isFrozen: bgSnap.tavern.isFrozen,
        tribes: en ? bgSnap.availableTribes.map(tribeEn) : bgSnap.availableTribes,
        boardCount: bgSnap.board.length,
        boardSummary: bgSnap.board.map((m) => {
          const golden = m.isGolden ? (en ? 'Golden ' : '金·') : '';
          return `${golden}${bgCardName(m.cardId, m.name, en)}(${m.attack}/${m.health})`;
        }).join(' · ') || (en ? 'Empty board' : '空场'),
        handCount: bgSnap.hand.length,
        shopCount: bgSnap.shop.length,
        ...(opp ? { nextOpponent: next + (tier ? (en ? ` (Tier ${tier})` : `(${tier}本)`) : '') } : {}),
        mechanics: [
          ...bgSnap.seasonMechanics.globalRules.map(g => bgCardName(g.cardId, g.name, en)),
          ...bgSnap.seasonMechanics.personalSlots.map(p => `${bgCardName(p.cardId, p.name, en)}[${en ? slotStatusEn(p.statusText) : p.statusText}]`),
        ],
        ...(prefix ? { syncWarning: prefix } : {}),
      };
      return {
        status: {
          phase: this.bg.isEnded() ? 'ended' : 'in-game',
          logFound,
          note: en ? `Battlegrounds · Turn ${bgSnap.turn} · ${phaseLabel}` : this.status.note,
          ...(cfgProblem ? { configProblem: cfgProblem } : {}),
          ...(stalledReason ? { stalledReason } : {}),
          turn: bgSnap.turn,
          myTurn: bgSnap.phase === 'RECRUIT',
          ended: this.bg.isEnded(),
          me: null,
          foe: null,
          gameMode: 'battlegrounds',
          library: this.panelLibrary(en),
          modeLabel: en ? 'Battlegrounds' : '酒馆战棋',
          bg: bgView,
          auto,
          voice: this.cfg.voice,
          hisReady,
          thoughts,
        },
        advice: null,
      };
    }

    if (this.router.state === 'UNSUPPORTED') {
      return {
        status: {
          phase: this.status.path ? 'watching' : 'no-log',
          logFound,
          note: en ? 'Unsupported mode. Match parsing is paused.' : this.status.note,
          ...(cfgProblem ? { configProblem: cfgProblem } : {}),
          ...(stalledReason ? { stalledReason } : {}),
          turn: null,
          myTurn: false,
          ended: false,
          me: null,
          foe: null,
          gameMode: 'unsupported',
          library: this.panelLibrary(en),
          modeLabel: en ? 'Unsupported mode' : '未支持模式',
          auto,
          voice: this.cfg.voice,
          hisReady,
          thoughts,
        },
        advice: null,
      };
    }

    // 在换日志、重新识别和恢复期间，上局的 parser 仍可能有值。
    const snapshot = this.noteMatch && this.router.state === 'ACTIVE_CONSTRUCTED' ? this.parser.snapshot() : null;
    const modeLabel = snapshot?.meta?.gameType && snapshot.meta.gameType !== 'UNKNOWN'
      ? formatModeLabel(snapshot.meta, en)
      : undefined;
    const waitingRestart = !snapshot && this.powerLog?.changed === true;
    const status = panelStatus(snapshot, {
      ...this.status,
      ...(cfgProblem ? { configProblem: cfgProblem } : {}),
      ...(waitingRestart ? { waitingRestart: true } : {}),
      ...(stalledReason ? { stalledReason } : {}),
    }, {
      mode: this.cfg.mode,
      speakTurns: this.cfg.speakTurns,
      speakAlerts: this.cfg.speakAlerts,
      keepCards: this.cfg.keepCards,
      voice: this.cfg.voice,
      // 每 2 秒读一次路径判断，比读全文便宜；面板要的是「那边到底有没有东西」。
      hisReady,
    }, {
      modeLabel,
      progress: this.formatProgressPanelView(snapshot, en),
      tracker: this.formatTrackerPanelView(snapshot, en),
    });
    status.gameMode = snapshot ? 'constructed' : 'idle';
    if (en) {
      if (status.me) status.me.cls = panelClass(status.me.cls, true);
      if (status.foe) status.foe.cls = panelClass(status.foe.cls, true);
      if (snapshot) status.note = snapshot.ended ? 'Match ended.' : `Turn ${snapshot.turn}.`;
      else status.note = this.panelIdleNote();
    }
    if (snapshot && !status.me) status.note = en ? 'Reading turn and hero data.' : '正在读取回合与英雄数据。';
    // 感想栏挂在状态外面：它不属于「这局打得怎么样」，是跨对局的东西。
    // 只取 3 条 —— 面板是「一眼看」，不是日志页。
    status.thoughts = thoughts;
    try {
      const lv = this.learning.status();
      status.learning = {
        enabled: lv.enabled,
        eligibleGames: lv.eligibleGames,
        preferenceCount: lv.preferenceCount,
        strategyCount: lv.strategyCount,
        minGames: lv.settings.minGames,
        minShare: lv.settings.minShare,
        minStrategyGames: lv.settings.minStrategyGames,
      };
    } catch { /* 学习状态读不到不影响面板 */ }
    return {
      status,
      advice: panelAdvice(snapshot, this.cfg.keepCards, this.adviceExtra(snapshot)),
    };
  }

  /**
   * 他点了「让她看这回合」。
   *
   * 这条不受 mode=quiet 限制:quiet 关掉的是「她主动开口」,而这是他在问。
   * 同时把机械建议先还给面板 —— 面板立刻有字,不用等模型绕一圈。
   */
  private async panelSearchOppDeck(en: boolean): Promise<{ ok: boolean; error?: string; message?: string; status: PanelStatus; advice: PanelAdvice | null }> {
    const key = this.noteMatch?.key;
    const snapshot = key && this.router.state === 'ACTIVE_CONSTRUCTED' ? this.parser.snapshot() : null;
    const oppClass = snapshot?.opponent.heroClass ?? '';
    if (!snapshot || snapshot.ended || !oppClass) {
      return { ok: false, error: '当前未识别到对手职业，开局后再点搜索。', ...this.panelPayload(en) };
    }
    const fmt = ladderFormatFromMeta(snapshot.meta);
    const fmtZh = fmt === 'wild' ? '狂野' : fmt === 'twist' ? '幻变' : '标准';
    const tr = this.currentTracker(snapshot);
    const playedCardIds = tr?.opponent.initialPlayed.map((c) => c.cardId).filter(Boolean) ?? [];
    const res = await searchOpponentDeckCode({ format: fmt, heroClass: oppClass, playedCardIds });
    if (this.noteMatch?.key !== key || this.router.state !== 'ACTIVE_CONSTRUCTED' || this.parser.snapshot()?.ended) {
      return { ok: false, error: '对局已变化，未导入搜索结果。', ...this.panelPayload(en) };
    }
    if (!res.ok) {
      return { ok: false, error: res.error, ...this.panelPayload(en) };
    }
    const imp = this.importIntoBook(this.oppDecks, this.oppDeckPath, res.code, res.name);
    if (!imp.ok) {
      return { ok: false, error: imp.error, ...this.panelPayload(en) };
    }
    const matchText = res.playedTotal > 0 ? `，命中已出 ${res.matchedCount}/${res.playedTotal} 张` : '';
    const message = `已导入${fmtZh}「${res.name}」（${res.totalGames}场${matchText}）`;
    this.log?.info(`面板内置搜卡组成功:${message}`);
    return { ok: true, message, ...this.panelPayload(en) };
  }

  private panelAsk(en: boolean): { status: PanelStatus; advice: PanelAdvice | null } {
    const payload = this.panelPayload(en);
    if (this.router.state === 'ACTIVE_BG') {
      const bgSnap = this.bg.snapshot();
      if (this.bg.isEnded()) return payload;
      this.askSeq += 1;
      const key = `hearthstone.ask:bg:${bgSnap.turn}:${this.askSeq}`;
      this.log?.info(`面板要建议(战棋):第 ${bgSnap.turn} 回合`);
      const prefix = this.router.toolHeaderPrefixes(120);
      const body = `${prefix}${renderBgBoard(bgSnap, true)}\n他在扩展页上点了「分析这回合」——这不是自动播报,是他主动问的。用一两句话给出当前酒馆战棋买牌/升本/站位建议。`;
      this.enqueue(() => this.push('hearthstone.ask', key, body, 'flush'));
      return payload;
    }
    const snapshot = this.lastSnapshot ?? this.parser.snapshot();
    const advice = payload.advice;
    if (!snapshot || !advice) return payload;
    this.askSeq += 1;
    const key = `hearthstone.ask:${snapshot.turn}:${this.askSeq}`;
    this.log?.info(`面板要建议:第 ${snapshot.turn} 回合`);
    const matchKey = this.noteMatch?.key;
    this.enqueue(() => {
      const hint = matchKey && this.noteMatch?.key === matchKey && this.deckNoteStatus().referenceId
        ? '\n本局有玩家手选的打法笔记，可按需查 hearthstone_tracker(action="deck_note")。' : '';
      return this.push('hearthstone.ask', key, panelAskText(snapshot, advice) + hint, 'flush');
    });
    return payload;
  }

  /**
   * 切开关。只认面板上那三个,别的键一律拒 ——
   * 让面板能改任意配置,等于绕开设置页做出一套没人知道的旁路。
   */
  private panelAuto(key: string, on: boolean, en: boolean): { status: PanelStatus; advice: PanelAdvice | null } {
    const payload = this.panelPayload(en);
    if (key === 'mode') {
      const mode = on ? 'normal' : 'quiet';
      this.opts.persist({ mode });
      payload.status.auto.mode = mode;
    } else if (key === 'speakTurns') {
      this.opts.persist({ speakTurns: on });
      payload.status.auto.speakTurns = on;
    } else if (key === 'speakAlerts') {
      this.opts.persist({ speakAlerts: on });
      payload.status.auto.speakAlerts = on;
    } else {
      throw new Error(`这个开关不归面板管:${key}`);
    }
    this.log?.info(`面板开关:${key} → ${on ? '开' : '关'}`);
    return payload;
  }

  /**
   * 面板上那个「用她的 / 用你的」按钮。
   *
   * 为什么不给模型一个工具来切：切的是「她想以谁的身份说话」，
   * 那是他的选择。开成工具之后，模型可以替他决定 —— 一个明确的开关就变成了概率。
   *
   * 切到 `his` 时如果那份档案还不存在（没打过局），不报错也不要装作切成功了：
   * 照切，同时把话说清楚 —— 她会读到「还没建起来」那句，开口时会老实说。
   */
  private panelVoice(to: string, en: boolean): { status: PanelStatus; advice: PanelAdvice | null } {
    const want = to === 'his' ? 'his' : to === 'mine' ? 'mine' : null;
    if (!want) throw new Error(`voice 只认 mine / his，收到的是「${to}」`);
    this.opts.persist({ voice: want });
    const payload = this.panelPayload(en);
    payload.status.voice = want;

    const exists = readHisStyle(this.styleDir) !== null;
    if (want === 'his' && !exists) {
      this.log?.warn(`切到他的立场，但 ${hisStylePath(this.styleDir)} 还没有 —— 他还没打完过一局。`);
    } else {
      this.log?.info(`面板切换解说立场:${want === 'his' ? '按玩家的习惯' : '按桌宠自己的'}`);
    }
    return payload;
  }

  /* ---------- 设置页 ---------- */

  private storageParts(language: Language): StoragePart[] {
    const zh = language === 'zh';
    const safeStat = (fn: () => string): string => {
      try { return fn(); } catch { return zh ? '读取失败' : 'Read failed'; }
    };
    const unlinkIfExists = (p: string): void => {
      if (existsSync(p)) unlinkSync(p);
    };
    return [
      {
        key: 'hearthstone-archive',
        label: zh ? '上一局对局存档' : 'Last match archive',
        kind: 'disk',
        location: this.archivePath,
        note: zh
          ? '清除最近一局的逐回合回放存档（hearthstone_last_game 将读不到上一局）。'
          : 'Clears the turn-by-turn replay of the last match; hearthstone_last_game will no longer find it.',
        stat: () => safeStat(() => {
          if (!existsSync(this.archivePath)) return zh ? '空' : 'Empty';
          const size = (statSync(this.archivePath).size / 1024).toFixed(1);
          return zh ? `1 局（${size} KB）` : `1 match (${size} KB)`;
        }),
        clear: () => {
          unlinkIfExists(this.archivePath);
          this.archivedThisGame = false;
          return zh ? '已清除上一局对局存档。' : 'Last match archive cleared.';
        },
      },
      {
        key: 'hearthstone-games',
        label: zh ? '对局历史与庆祝记录' : 'Match history and celebration records',
        kind: 'disk',
        location: this.gamesPath,
        danger: true,
        note: zh
          ? '清除全部历史对局与胜场庆祝指纹，不可恢复（近局战绩与他方统计源数据将清空）。'
          : 'Irreversibly clears all match history and victory celebration fingerprints, including recent results and player statistics.',
        stat: () => safeStat(() => {
          const count = this.loadRecentGames().length;
          return zh ? `${count} 局` : `${count} ${count === 1 ? 'match' : 'matches'}`;
        }),
        clear: () => {
          unlinkIfExists(this.gamesPath);
          unlinkIfExists(this.celebratedPath);
          this.celebrated.clear();
          return zh ? '已清除对局历史与庆祝记录。' : 'Match history and celebration records cleared.';
        },
      },
      {
        key: 'hearthstone-arena',
        label: zh ? '竞技场选牌与推演缓存' : 'Arena draft and plan cache',
        kind: 'disk',
        location: this.opts.dataDir,
        note: zh
          ? '清空当前竞技场牌组快照、职业笔记及胜负主线推演缓存。'
          : 'Clears the current arena deck snapshot, class notes, and generated game-plan cache.',
        stat: () => {
          const cards = this.arenaDeck.length;
          const classes = Object.keys(this.arenaMeta).length;
          return zh
            ? `${cards} 张牌 · ${classes} 个职业笔记${this.arenaPlan ? ' · 含推演' : ''}`
            : `${cards} cards · ${classes} class notes${this.arenaPlan ? ' · plan cached' : ''}`;
        },
        clear: () => {
          // 删除的第一动就使在途生成失效；即使后续回滚，旧请求也不得复活缓存。
          this.arenaGeneration += 1;
          unlinkManyWithRollback([this.arenaPath, this.metaPath, this.planPath]);
          this.arenaDeck = [];
          this.arenaMeta = {};
          this.arenaPlan = null;
          return zh ? '已清空竞技场选牌、笔记与推演缓存。' : 'Arena draft, class notes, and plan cache cleared.';
        },
      },
      {
        key: 'hearthstone-diary',
        label: zh ? '炉石复盘日记与感想' : 'Hearthstone review diary and thoughts',
        kind: 'disk',
        location: this.diaryDir(),
        danger: true,
        note: zh
          ? '清除复盘日记与感想条目（不可恢复；若指向外部同步目录，仅清理日记与感想文件）。'
          : 'Irreversibly clears review diary entries and thoughts; in a custom sync directory, only diary and thought files are removed.',
        stat: () => safeStat(() => {
          const dir = this.diaryDir();
          if (!existsSync(dir)) return zh ? '0 天 · 0 条感想' : '0 days · 0 thoughts';
          const mdCount = readdirSync(dir).filter((f) => DIARY_FILE_RE.test(f)).length;
          const thoughtCount = readThoughts(dir, 500).length;
          return zh ? `${mdCount} 天日记 · ${thoughtCount} 条感想` : `${mdCount} diary days · ${thoughtCount} thoughts`;
        }),
        clear: () => {
          const dir = this.diaryDir();
          if (!existsSync(dir)) return zh ? '没有可清除的炉石日记。' : 'No Hearthstone diary to clear.';
          const isCustom = Boolean((this.cfg.diaryDir ?? '').trim());
          if (!isCustom) {
            rmSync(dir, { recursive: true, force: true });
            return zh ? '已清空默认炉石复盘日记与感想目录。' : 'Default Hearthstone review diary and thoughts directory cleared.';
          }
          let removed = 0;
          for (const entry of readdirSync(dir)) {
            if (DIARY_FILE_RE.test(entry) || entry === '感想.jsonl') {
              unlinkSync(join(dir, entry));
              removed += 1;
            }
          }
          return zh
            ? `已从自定义目录清理 ${removed} 份炉石日记/感想文件。`
            : `Removed ${removed} Hearthstone diary/thought files from the custom directory.`;
        },
      },
      {
        key: 'hearthstone-style',
        label: zh ? '打法立场与习惯档案' : 'Play-style and habit profiles',
        kind: 'disk',
        location: this.styleDir,
        danger: true,
        note: zh
          ? '清除己方打法立场（hearthstone-style.md）与自动汇总的他方习惯档案，不可恢复。'
          : 'Irreversibly clears your play-style profile (hearthstone-style.md) and the automatically generated player-habit profile.',
        stat: () => safeStat(() => {
          const mine = readStyle(this.styleDir);
          const count = mine ? styleLineCount(mine) : 0;
          const hasHis = existsSync(hisStylePath(this.styleDir));
          return zh
            ? `己方 ${count} 条${hasHis ? ' · 含他方统计' : ''}`
            : `Mine: ${count} lines${hasHis ? ' · player stats included' : ''}`;
        }),
        clear: () => {
          unlinkIfExists(stylePath(this.styleDir));
          unlinkIfExists(hisStylePath(this.styleDir));
          return zh ? '已清除打法立场与习惯档案。' : 'Play-style and habit profiles cleared.';
        },
      },
      {
        key: 'hearthstone-learning',
        label: zh ? '对局学习与打法画像' : 'Match learning and play-style profile',
        kind: 'disk',
        location: this.learning.dir,
        danger: true,
        note: zh
          ? '清除本地学习记录（传统对战事实、播报建议对照、偏好与策略统计），不可恢复；清空后写入屏障，旧补报不会复活。'
          : 'Irreversibly clears local learning data (constructed match facts, advice comparisons, preference and strategy stats); a clear barrier prevents old replays from reviving it.',
        stat: () => safeStat(() => this.learning.storageStat(zh)),
        clear: () => {
          this.learningClearPendingAt = 0;
          const ok = this.clearLearningAll();
          if (!ok) {
            return zh
              ? '清空失败：学习记录无法写入磁盘，旧记录未清除。'
              : 'Clear failed: learning data could not be written; existing records were not removed.';
          }
          return zh ? '已清空对局学习记录。' : 'Match learning data cleared.';
        },
      },
      {
        key: 'hearthstone-tracker',
        label: zh ? '记牌器、天梯竞技场进度与对手卡组库' : 'Deck tracker, rank/arena progress & archetype intel',
        kind: 'disk',
        location: this.opts.dataDir,
        note: zh
          ? '清空我的卡组及打法笔记、对手卡组、天梯段位/竞技场胜负进度记录及联网缓存的对手主流卡组库。'
          : 'Clears imported decks and player notes, ranked/arena progress, and cached opponent meta archetypes.',
        stat: () => safeStat(() => {
          const deckText = this.importedDeck ? (zh ? `已导卡组「${this.importedDeck.name}」` : 'Deck imported') : (zh ? '无导入卡组' : 'No deck');
          const archCount = this.archetypes.listAll().length;
          return zh ? `${deckText} · ${archCount} 个职业情报缓存` : `${deckText} · ${archCount} class intel caches`;
        }),
        clear: () => {
          unlinkManyWithRollback([this.deckPath, this.oppDeckPath, this.progress.path(), this.archetypes.path()]);
          if (this.noteMatch) this.noteMatch = { key: this.noteMatch.key };
          this.myDecks = { activeId: null, decks: [] };
          this.oppDecks = { activeId: null, decks: [] };
          this.progress.clearAll();
          this.archetypes.clearAll();
          return zh ? '已清空卡组及打法笔记、天梯/竞技场进度与对手卡组情报缓存。' : 'Tracker decks, notes, progress and matchup cache cleared.';
        },
      },
    ];
  }

  webUi(language: Language = 'zh'): WorldWebUiDecl {
    const en = language === 'en';
    const t = hearthstoneText(language);
    const isBg = this.router.state === 'ACTIVE_BG';
    const snapshot = isBg ? null : (this.lastSnapshot ?? this.parser.snapshot());
    const connected = this.status.path !== null;
    const cfgIssues = this.configIssuesSummary(en);
    const stalledReason = this.panelStalledReason(en);
    const hasReadableGame = isBg || Boolean(snapshot);
    const waitingRestart = !hasReadableGame && this.powerLog?.changed === true;
    const phaseState = !connected || this.logFullNoted || (!hasReadableGame && (Boolean(cfgIssues) || waitingRestart || this.status.phase === 'no-log'))
      ? 'error'
      : isBg
        ? (this.bg.isEnded() ? 'offline' : 'online')
        : snapshot
          ? (snapshot.ended ? 'offline' : 'online')
          : this.status.phase === 'ended' ? 'offline' : 'loading';
    let logHint: string;
    if (!connected) {
      logHint = cfgIssues ? `${t.lamp.noLog} · ${cfgIssues}` : t.lamp.noLog;
    } else {
      const hintParts: string[] = [this.status.path!];
      if (stalledReason) hintParts.push(stalledReason);
      if (cfgIssues && !stalledReason?.includes(cfgIssues)) hintParts.push(cfgIssues);
      if (isBg) {
        const turn = this.bg.snapshot().turn;
        hintParts.push(en ? `Battlegrounds · Turn ${turn}` : `酒馆战棋 · 第 ${turn} 回合`);
      } else if (snapshot) {
        hintParts.push(en ? `Turn ${snapshot.turn}` : `第 ${snapshot.turn} 回合`);
      } else if (!stalledReason && !cfgIssues && this.status.note) {
        hintParts.push(en ? this.panelIdleNote() : this.status.note);
      }
      logHint = hintParts.join(' · ');
    }
    return {
      label: t.label,
      lamps: [
        {
          label: t.lamp.log,
          state: phaseState,
          hint: logHint,
        },
        {
          label: t.lamp.mode,
          state: this.cfg.mode === 'quiet' ? 'offline' : 'online',
          hint: this.cfg.mode === 'quiet' ? t.lamp.quiet : t.lamp.normal,
        },
      ],
      panels: [{
        id: 'main',
        title: en ? 'Companion' : '陪打',
        description: en ? 'Check the board and ask for advice this turn.' : '一眼看局面,点一下出这回合怎么打的建议。',
        defaultOpen: true,
      }],
      invoke: (panel, method, args) => this.panelInvoke(panel, method, args, en),
      config: hearthstoneConfigGroups(),
      storage: this.storageParts(language),
      promptDocs: [{
        key: `worlds.${HEARTHSTONE_ID}.envPrompt`,
        title: t.promptTitle,
        description: t.promptDescription,
        path: ENV_PROMPT_FILE,
        role: 'envPrompt',
        vars: [
          { name: 'hs.status', description: t.varStatus },
          { name: 'hs.game', description: t.varGame, multiline: true },
          { name: 'hs.mode', description: t.varMode },
          { name: 'hs.deck', description: '当前竞技场牌组的构成与曲线缺口；没在选牌时说明如何开始记录。', multiline: true },
          { name: 'hs.tracker', description: '当前模式与天梯/竞技场战绩、记牌器牌库剩余/对手已交牌及主流卡组匹配线索。', multiline: true },
          { name: 'hs.rules', description: '炉石核心规则摘要——判断一条建议在规则上站不站得住脚时用。', multiline: true },
          { name: 'hs.style', description: '当前生效的打法立场档案（桌宠自己的立场或从对局统计的你的习惯）。', multiline: true },
          { name: 'hs.recent', description: '最近已归档对局的胜负与走势摘要。', multiline: true },
        ],
      }],
      links: [
        FEEDBACK_LINK,
      ],
    };
  }
}

/** 场面的简短描述,给复盘用。 */
function boardLine(side: SideState): string {
  if (!side.minions.length) return '空场';
  const atk = side.minions.reduce((sum, m) => sum + m.atk, 0);
  const hp = side.minions.reduce((sum, m) => sum + m.health, 0);
  return `${side.minions.length} 个(攻 ${atk}/血 ${hp})`;
}

/** 把存档渲染成模型能读的复盘文本。 */
export function renderArchive(a: GameArchive, withActions: boolean): string {
  const label = a.result === 'won' ? '我赢' : a.result === 'lost' ? '我输' : a.result === 'tied' ? '平局' : '结果未知';
  const meName = a.me.heroClass ? `${a.me.heroClass}${a.me.name ? `·${a.me.name}` : ''}` : '职业未知';
  const foeName = a.opponent.heroClass ? `${a.opponent.heroClass}${a.opponent.name ? `·${a.opponent.name}` : ''}` : '职业未知';
  const lines: string[] = [
    `上一局:我是 ${meName},对手 ${foeName},打到第 ${a.turns} 回合,${label}。`,
    `结束时:我 ${a.final.myHp} 血${a.final.myArmor ? ` + ${a.final.myArmor} 护甲` : ''},对手 ${a.final.foeHp} 血${a.final.foeArmor ? ` + ${a.final.foeArmor} 护甲` : ''}。`,
  ];

  if (a.timeline.length) {
    lines.push('', '每回合开局时:');
    for (const p of a.timeline) {
      lines.push(`  第 ${p.turn} 回合 · 我 ${p.myHp}${p.myArmor ? `+${p.myArmor}` : ''}血 手${p.myHand} 场:${p.myBoard} | 对手 ${p.foeHp}${p.foeArmor ? `+${p.foeArmor}` : ''}血 手${p.foeHand} 场:${p.foeBoard}`);
    }
  }

  if (withActions && a.actions.length) {
    lines.push('', `动作(${a.actions.length} 条,按发生顺序):`);
    for (const act of a.actions) {
      const who = act.who === 'me' ? '我' : act.who === 'opponent' ? '对手' : '某方';
      lines.push(`  第 ${act.turn} 回合 · ${who} · ${act.text}`);
    }
  } else if (withActions) {
    lines.push('', '没有记到动作。');
  }

  return lines.join('\n');
}

/**
 * 给 definition 用的自描述:可能出现的全部工具与事件,不含 handler。
 * 手写而不用框架的 describeTools —— 这样整个包对框架只剩 type-only 依赖,
 * 框架那边的函数签名怎么改都不会把扩展拖下水。
 */
export const HEARTHSTONE_DESCRIBE = {
  tools: HEARTHSTONE_TOOL_DECLS.map((d) => ({
    name: d.name,
    description: d.description,
    parameters: d.parameters,
    tags: d.tags,
    summary: d.summary,
  })),
  events: [
    { type: 'hearthstone.game.start', description: { zh: '一局开始:双方职业与先后手。', en: 'A match started: both classes and who goes first.' }, trigger: 'flush' as const },
    // 换牌阶段。和 game.start 分开是因为它**有时效**:只在起手还没确定时才有意义,
    // 而且这一局只推一次。她要给的是「留哪张、换哪张」,不是「开局感想」。
    { type: 'hearthstone.mulligan', description: { zh: '开局换牌阶段:起手手牌与留换建议。这一局只出现一次,过时不补。', en: 'Opening mulligan: the starting hand and which cards to keep or toss. Once per game, and never repeated late.' }, trigger: 'flush' as const },
    // 面板上按了「这局你来打」。
    //
    // 这个事件**不是授权**，是一次请求：宿主的规矩只认桌宠那边使用者的回答，
    // 面板按钮属于炉石这个 World，算不了「用电脑的理由」。
    // 所以她收到之后要做的是 `pet_ask` 问一句，等他答了才动。
    { type: 'hearthstone.selfplay', description: { zh: '他在面板上按了「这局你来打」。收到后先用 pet_ask 问一句，他答应了才动手。', en: 'He pressed "you take this one" on the panel. Ask him in a bubble first; act only after he agrees.' }, trigger: 'flush' as const },
    { type: 'hearthstone.turn', description: { zh: '轮到本地玩家行动,附当前双方状态。', en: "It is the operator's turn, with both sides' state." }, trigger: 'debounce' as const, tags: ['snapshot'] as const },
    { type: 'hearthstone.alert', description: { zh: '关键节点:残血、被铺场、进入斩杀线、牌库见底之类。', en: 'A moment that matters: low health, being swarmed, lethal range, running out of cards.' }, trigger: 'flush' as const },
    { type: 'hearthstone.game.end', description: { zh: '这局结束和结果，附本局最近实际动作记录（出牌/攻击等），供复盘与播报核对。', en: 'The match ended and how, with the recorded actual plays and attacks for review.' }, trigger: 'flush' as const },
    // 面板上那个按钮推的就是这一条。它是**他主动问的**,不是自动播报,
    // 所以和 turn / alert 分开:她该用回答的口气,不是解说的口气。
    { type: 'hearthstone.ask', description: { zh: '他在扩展页上点了「看这回合」,附当前局面与机械建议。', en: 'The operator clicked "ask about this turn" on the panel, with the board and the mechanical advice.' }, trigger: 'flush' as const },
    // 环境没准备好：Coopani 版本太旧、宿主补丁打不上、或找不到宿主包。
    // 存在的理由是**只有她能让人抬头** —— 设置页那盏红灯他不一定会去看，
    // 简介里的版本要求他也不一定读。启动后说一句，是他唯一会注意到的渠道。
    { type: 'hearthstone.setup', description: { zh: '这台机器的环境不对:Coopani 版本太旧、宿主动作补丁打不上,或者找不到宿主包。附一句该怎么跟他说。', en: 'Something about this machine is off: Coopani too old, host patch blocked, or host pack missing. Carries what to tell the operator.' }, trigger: 'flush' as const },
    {
      type: 'hearthstone.handoff',
      description: {
        zh: '用户交接（handoff）结束时顺路搭车（piggyback）补齐当前对局快照（传统对战含回合/双方血甲/水晶，酒馆战棋含回合/阶段/血甲/酒馆等级/金币）。',
        en: 'Piggybacked match snapshot after user handoff ends, refreshing constructed (turn, health/armor, mana) or Battlegrounds (turn, phase, health/armor, tier, gold) state.',
      },
      trigger: 'piggyback' as const,
      tags: ['snapshot'] as const,
    },
    {
      type: 'hearthstone.bg.hero_select',
      description: {
        zh: '酒馆战棋选英雄开始：候选英雄、可用种族池与全局规则。',
        en: 'Battlegrounds hero selection started: hero choices, available minion types, and global rules.',
      },
      trigger: 'flush' as const,
    },
    {
      type: 'hearthstone.bg.recruit',
      description: {
        zh: '酒馆战棋招募阶段实时快照：血甲、本数、金币、升本费、阵容、手牌、商店与赛季机制槽位。',
        en: 'Battlegrounds recruit phase snapshot: health/armor, tier, gold, board, hand, shop, and season mechanics.',
      },
      trigger: 'debounce' as const,
      tags: ['snapshot'] as const,
    },
    {
      type: 'hearthstone.bg.mechanic_choice',
      description: {
        zh: '酒馆战棋触发三连发现或赛季机制多选一弹窗。',
        en: 'Battlegrounds triple discover or season mechanic choice prompt.',
      },
      trigger: 'debounce' as const,
      tags: ['snapshot'] as const,
    },
    {
      type: 'hearthstone.bg.mechanic_milestone',
      description: {
        zh: '酒馆战棋个人赛季机制里程碑达成（任务完成或饰品装备）。',
        en: 'Battlegrounds season mechanic milestone reached (quest completed or trinket equipped).',
      },
      trigger: 'piggyback' as const,
    },
    {
      type: 'hearthstone.bg.combat',
      description: {
        zh: '酒馆战棋战斗阶段结算完成：胜平负、伤血与对手开战阵容快照。',
        en: 'Battlegrounds combat round settled: outcome, damage, and opponent initial combat board.',
      },
      trigger: 'debounce' as const,
    },
    {
      type: 'hearthstone.bg.end',
      description: {
        zh: '酒馆战棋对局结束：最终排名、回合数与最终阵容。',
        en: 'Battlegrounds match finished: final placement, turns, and final board.',
      },
      trigger: 'flush' as const,
    },
    {
      type: 'hearthstone.router.status',
      description: {
        zh: '模式路由与断线恢复状态同步：中途接入、断线重连、客户端重启、未支持模式或日志降级提示。',
        en: 'Mode router & recovery status: mid-game attach, reconnect, client restart, unsupported mode, or degraded log notice.',
      },
      trigger: 'flush' as const,
    },
  ],
};
