/**
 * 模式路由与异常恢复层（ModeRouter）。
 *
 * 职责：
 * 1. 只读消费 Power.log 行流，识别传统对战（ACTIVE_CONSTRUCTED）、单人酒馆战棋（ACTIVE_BG）与不支持模式（UNSUPPORTED）；
 * 2. 严格区分「正常开局」「中途启动冷回放（MID_GAME_ATTACH）」「进程内重连（IN_PROCESS_RECONNECT）」
 *    「客户端重启重连（CLIENT_RESTART_RECONNECT）」与「缺少开局锚点降级（DEGRADED）」；
 * 3. 在 RECOVERING 期间屏蔽常规事件推送（emitEvents = false），防止历史刷屏与里程碑误报；
 * 4. 维护 lastLogAt，用于日志停写 >120 秒时给查询工具回执加注 stale_log_prefix。
 */
import { BG_SOLO_GAME_TYPES, CONSTRUCTED_GAME_TYPES, UNSUPPORTED_GAME_TYPES } from './bg-tags.ts';
import {
  BattlegroundsEngine,
  bgPhaseNameZh,
  coalesceBgDeferredEvents,
  renderBgBoard,
  type BgEngineEvent,
  type BgOpponentSnapshot,
} from './bg-engine.ts';
import { ConstructedEngine } from './constructed-engine.ts';
import {
  formatStaleLogPrefix,
  formatSyncPartialPrefix,
  renderClientRestartReconnectAnchor,
  renderDegradedAnchor,
  renderMidAttachAnchor,
  renderReconnectWithHistoryAnchor,
  renderUnsupportedModeAnchor,
} from './guardrails.ts';
import type { FeedDelta } from './parser.ts';

export type RouterState =
  | 'IDLE'
  | 'DETECTING'
  | 'RECOVERING'
  | 'ACTIVE_CONSTRUCTED'
  | 'ACTIVE_BG'
  | 'UNSUPPORTED';

export type SyncStatus =
  | 'FULL'
  | 'RECOVERED_PARTIAL'
  | 'DEGRADED';

export interface RecoveryMeta {
  syncStatus: SyncStatus;
  recoveryReason:
    | 'NONE'
    | 'MID_GAME_ATTACH'
    | 'IN_PROCESS_RECONNECT'
    | 'CLIENT_RESTART_RECONNECT'
    | 'MISSING_ANCHOR';
  historyGaps: string[];
  lastLogAt: number;
  matchFingerprint: string | null;
}

export interface ParsedLogEvent {
  raw: string;
}

export interface ModeRouterContext {
  state: RouterState;
  matchId: string | null;
  emitEvents: boolean;
  pendingEvents: ParsedLogEvent[];
  recovery: RecoveryMeta;
}

export interface LogSessionWatcherState {
  currentLogDir: string | null;
  currentLogPath: string | null;
  byteOffset: number;
  lastFileInodeOrSize: number;
}

export interface RouterEvent {
  type: 'hearthstone.router.status';
  trigger: 'flush' | 'piggyback';
  senderKey: string;
  text: string;
}

export interface RouterFeedOutput {
  state: RouterState;
  emitEvents: boolean;
  routerEvents: RouterEvent[];
  bgEvents: BgEngineEvent[];
  constructedDelta: FeedDelta | null;
  /** 本批是否刚刚完成中途接入或重连恢复并锁定了模式，调用方可补一条最新快照。 */
  recoveredMode: 'constructed' | 'battlegrounds' | null;
}

const CREATE_GAME_RE = /GameState\.DebugPrintPower\(\) - ?CREATE_GAME\b/;
const GAME_TYPE_RE = /GameState\.DebugPrintGame\(\) - GameType=(\S+)/;
const GAME_COMPLETE_RE = /GameState\.DebugPrintPower\(\) - .*TAG_CHANGE Entity=GameEntity tag=STATE value=COMPLETE\b/;
const STEP_GAMEOVER_RE = /GameState\.DebugPrintPower\(\) - .*TAG_CHANGE Entity=GameEntity tag=STEP value=FINAL_GAMEOVER\b/;
const GS_LINE_RE = /^[A-Z] \d{2}:\d{2}:\d{2}\.\d+\s+GameState\./;
const PTL_NAME_BIND_RE = /PowerTaskList\.DebugPrintPower\(\)\s*-\s*.*TAG_CHANGE Entity=\S*#\d+\s+tag=(?:CURRENT_PLAYER|FIRST_PLAYER) value=1\s*$/;
const GS_ACTIVE_CONTENT_RE = /GameState\.DebugPrintPower\(\) - .*(?:FULL_ENTITY|SHOW_ENTITY|CHANGE_ENTITY|TAG_CHANGE|BLOCK_START)/;

const DETECT_LINE_LIMIT = 1200;
const RECONNECT_WINDOW_MS = 30 * 60 * 1000;

interface PreservedBgSession {
  at: number;
  matchId: string;
  turn: number;
  fingerprint: string;
  history: Record<string, BgOpponentSnapshot>;
}

interface PreservedConstructedSession {
  at: number;
  matchId: string;
  turn: number;
  fingerprint: string;
}

export class ModeRouter {
  readonly context: ModeRouterContext;
  readonly bg: BattlegroundsEngine;
  readonly constructed: ConstructedEngine;
  private readonly nowMs: () => number;

  private matchSeq = 0;
  private reconnectSeq = 0;
  private detectingTarget: 'constructed' | 'battlegrounds' | 'unsupported' | null = null;
  private detectingFallback: 'battlegrounds' | null = null;
  private suppressedUnsupportedMatch = new Set<string>();
  private degradedNotifiedSession = false;

  private pendingReconnectMode: 'in_process' | 'client_restart' | null = null;
  private pendingPrevMode: 'battlegrounds' | 'constructed' | null = null;
  private preservedBg: PreservedBgSession | null = null;
  private preservedConstructed: PreservedConstructedSession | null = null;
  private switchedFileAwaitingGame = false;
  private seenCreateGameInFile = false;

  constructor(opts: {
    bg: BattlegroundsEngine;
    constructed: ConstructedEngine;
    nowMs?: () => number;
  }) {
    this.bg = opts.bg;
    this.constructed = opts.constructed;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.context = {
      state: 'IDLE',
      matchId: null,
      emitEvents: true,
      pendingEvents: [],
      recovery: {
        syncStatus: 'FULL',
        recoveryReason: 'NONE',
        historyGaps: [],
        lastLogAt: 0,
        matchFingerprint: null,
      },
    };
  }

  get state(): RouterState {
    return this.context.state;
  }

  /** 待识别阶段（DETECTING）从缓冲行只读提取 CREATE_GAME 时间戳与已出现的 GAME_SEED；不改变状态机。 */
  pendingConstructedStart(): { logTs: string; gameSeed: string } | null {
    if (this.context.state !== 'DETECTING') return null;
    let logTs = '';
    let gameSeed = '';
    of: for (const ev of this.context.pendingEvents) {
      const raw = typeof ev?.raw === 'string' ? ev.raw : '';
      if (!logTs) {
        const m = /^[A-Z]\s+(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s+.*?GameState\.DebugPrintPower\(\)\s*-\s*CREATE_GAME\b/.exec(raw);
        if (m) { logTs = m[1]; continue; }
        continue;
      }
      if (!gameSeed) {
        const sm = /tag=GAME_SEED\s+value=([^\s]+)/.exec(raw);
        if (sm && sm[1]) gameSeed = sm[1];
      }
      if (gameSeed) break of;
    }
    if (!logTs) return null;
    return { logTs, gameSeed };
  }

  get activeMode(): 'constructed' | 'battlegrounds' | null {
    if (this.context.state === 'ACTIVE_BG') return 'battlegrounds';
    if (this.context.state === 'ACTIVE_CONSTRUCTED') return 'constructed';
    return null;
  }

  /** 日志切换目录/文件（如炉石闪退重开）时调用，保留指纹与可继承对手历史。 */
  onLogSwitch(newPath: string | null): void {
    const now = this.nowMs();
    if (this.context.state === 'ACTIVE_BG') {
      const fp = this.bg.getMatchFingerprint();
      if (fp) {
        this.preservedBg = {
          at: now,
          matchId: this.bg.getMatchId(),
          turn: this.bg.getTurn(),
          fingerprint: fp,
          history: this.bg.exportOpponentHistory(),
        };
      }
      this.switchedFileAwaitingGame = Boolean(newPath);
    } else if (this.context.state === 'ACTIVE_CONSTRUCTED') {
      const fp = this.constructed.getMatchFingerprint();
      const snap = this.constructed.snapshot();
      if (fp && snap && !snap.ended) {
        this.preservedConstructed = {
          at: now,
          matchId: this.context.matchId ?? `con-${now}`,
          turn: snap.turn,
          fingerprint: fp,
        };
      }
      this.switchedFileAwaitingGame = Boolean(newPath);
    } else {
      this.switchedFileAwaitingGame = false;
    }
    this.degradedNotifiedSession = false;
    this.seenCreateGameInFile = false;
  }

  stalePrefixIfNeeded(thresholdSec = 120, en = false): string {
    const last = this.context.recovery.lastLogAt;
    if (!last) return '';
    const elapsedSec = (this.nowMs() - last) / 1000;
    if (elapsedSec > thresholdSec) {
      if (en) return `Last log update ${Math.round(elapsedSec)} s ago. Showing the last synced board.\n`;
      return formatStaleLogPrefix(elapsedSec);
    }
    return '';
  }

  syncPartialPrefixIfNeeded(en = false): string {
    if (this.context.recovery.syncStatus !== 'RECOVERED_PARTIAL') return '';
    if (en) {
      const gaps = this.context.recovery.historyGaps.map(gap => gap
        .replace(/^第 (\d+) 回合断线期间战斗记录缺失$/, 'Missing combat history for turn $1')
        .replace(/^第 (\d+) 回合断线期间出牌记录可能存在缺口$/, 'Possibly missing plays for turn $1')
        .replace(/^重连前历史交战与已出牌记录未采集$/, 'Earlier combats and plays not recorded')
        .replace(/^重连前已出牌记录未采集$/, 'Earlier plays not recorded'));
      return `Reconnected. ${gaps.join(' · ') || 'Some earlier history is unavailable'}.\n`;
    }
    return formatSyncPartialPrefix(this.context.recovery.historyGaps);
  }

  toolHeaderPrefixes(thresholdSec = 120, en = false): string {
    return `${this.syncPartialPrefixIfNeeded(en)}${this.stalePrefixIfNeeded(thresholdSec, en)}`;
  }

  feed(lines: readonly string[], initial = false): RouterFeedOutput {
    const routerEvents: RouterEvent[] = [];
    const bgEvents: BgEngineEvent[] = [];
    let constructedDelta: FeedDelta | null = null;
    let recoveredMode: 'constructed' | 'battlegrounds' | null = null;

    if (!lines.length) {
      if (this.context.state === 'IDLE' && this.constructed.snapshot()) {
        // 兼容单测直接 mock world.parser.feed / snapshot 后以空行调用 onLines([]) 的旧路径
        return {
          state: 'ACTIVE_CONSTRUCTED',
          emitEvents: true,
          routerEvents,
          bgEvents,
          constructedDelta: this.constructed.feed([]),
          recoveredMode,
        };
      }
      return { state: this.context.state, emitEvents: this.context.emitEvents, routerEvents, bgEvents, constructedDelta, recoveredMode };
    }

    const now = this.nowMs();
    if (lines.some((l) => GS_LINE_RE.test(l))) {
      this.context.recovery.lastLogAt = now;
    }

    // 中途启动冷回放路径（initial=true）：定位最后一次 CREATE_GAME，静默重建后仅推 1 锚点 + 1 快照
    if (initial) {
      return this.handleInitialBatch(lines);
    }

    for (const line of lines) {
      if (!GS_LINE_RE.test(line)) {
        if (PTL_NAME_BIND_RE.test(line)) {
          if (this.context.state === 'DETECTING') {
            this.context.pendingEvents.push({ raw: line });
          } else if (
            this.context.state === 'ACTIVE_CONSTRUCTED'
            || (this.context.state === 'RECOVERING' && this.detectingTarget === 'constructed')
          ) {
            this.constructed.feed([line]);
          }
        }
        continue;
      }

      // 捕获 CREATE_GAME
      if (CREATE_GAME_RE.test(line)) {
        this.seenCreateGameInFile = true;
        const wasActiveBg = this.context.state === 'ACTIVE_BG' && !this.bg.isEnded();
        const wasActiveCon = this.context.state === 'ACTIVE_CONSTRUCTED' && !(this.constructed.snapshot()?.ended ?? true);

        if (wasActiveBg) {
          // 进程内断线重连候选（未收到结束却再遇 CREATE_GAME，锁定模式后还会校验同模式+同局）
          const fp = this.bg.getMatchFingerprint();
          if (fp) {
            this.preservedBg = {
              at: now,
              matchId: this.bg.getMatchId(),
              turn: this.bg.getTurn(),
              fingerprint: fp,
              history: this.bg.exportOpponentHistory(),
            };
          }
          this.pendingReconnectMode = 'in_process';
          this.pendingPrevMode = 'battlegrounds';
        } else if (wasActiveCon) {
          const fp = this.constructed.getMatchFingerprint();
          const snap = this.constructed.snapshot();
          if (fp && snap) {
            this.preservedConstructed = {
              at: now,
              matchId: this.context.matchId ?? `con-${now}`,
              turn: snap.turn,
              fingerprint: fp,
            };
          }
          this.pendingReconnectMode = 'in_process';
          this.pendingPrevMode = 'constructed';
        } else if (this.switchedFileAwaitingGame) {
          this.pendingReconnectMode = 'client_restart';
          this.pendingPrevMode = this.preservedBg ? 'battlegrounds' : (this.preservedConstructed ? 'constructed' : null);
          this.switchedFileAwaitingGame = false;
        } else {
          this.pendingReconnectMode = null;
          this.pendingPrevMode = null;
          this.preservedBg = null;
          this.preservedConstructed = null;
        }

        this.matchSeq += 1;
        this.context.matchId = `m${this.matchSeq}-${now.toString(36)}`;
        this.context.state = 'DETECTING';
        this.context.emitEvents = false;
        this.context.pendingEvents = [{ raw: line }];
        this.detectingTarget = null;
        this.detectingFallback = null;
        this.degradedNotifiedSession = false;
        if (!this.pendingReconnectMode) {
          this.context.recovery.syncStatus = 'FULL';
          this.context.recovery.recoveryReason = 'NONE';
          this.context.recovery.historyGaps = [];
          this.context.recovery.matchFingerprint = null;
        }
        continue;
      }

      if (this.context.state === 'DETECTING') {
        this.context.pendingEvents.push({ raw: line });
        this.inspectDetectingLine(line);
        if (this.detectingTarget || this.context.pendingEvents.length >= DETECT_LINE_LIMIT) {
          const lockedRec = this.lockDetectedMode(routerEvents, bgEvents, (d) => { constructedDelta = mergeDelta(constructedDelta, d); });
          if (lockedRec) recoveredMode = lockedRec;
        }
        continue;
      }

      if (this.context.state === 'RECOVERING') {
        if (this.detectingTarget === 'battlegrounds') {
          this.bg.feed([line]);
          if (this.bg.isInitialSyncSettled()) {
            this.finishReconnectRecovery('battlegrounds', routerEvents, bgEvents);
            if (this.context.recovery.syncStatus !== 'FULL') recoveredMode = 'battlegrounds';
          }
        } else if (this.detectingTarget === 'constructed') {
          const d = this.constructed.feed([line]);
          const snap = this.constructed.snapshot();
          const fpReady = Boolean(this.constructed.getMatchFingerprint());
          if (snap && snap.turn > 0 && fpReady && d.turnChanged) {
            this.finishReconnectRecovery('constructed', routerEvents, bgEvents, d);
            if (this.context.recovery.syncStatus !== 'FULL') recoveredMode = 'constructed';
          }
        }
        continue;
      }

      if (this.context.state === 'ACTIVE_BG') {
        const evs = this.bg.feed([line]);
        if (this.context.emitEvents && evs.length) bgEvents.push(...evs);
        if (this.bg.isEnded()) {
          this.resetToIdle();
        }
        continue;
      }

      if (this.context.state === 'ACTIVE_CONSTRUCTED') {
        const d = this.constructed.feed([line]);
        constructedDelta = mergeDelta(constructedDelta, d);
        if (d.gameEnded || this.constructed.snapshot()?.ended) {
          this.resetToIdle();
          this.context.recovery.syncStatus = 'FULL';
          this.context.recovery.recoveryReason = 'NONE';
        }
        continue;
      }

      if (this.context.state === 'UNSUPPORTED') {
        if (GAME_COMPLETE_RE.test(line) || STEP_GAMEOVER_RE.test(line)) {
          this.resetToIdle();
        }
        continue;
      }

      // IDLE 状态但当前文件从未见过 CREATE_GAME 锚点却读到活跃对局行 → DEGRADED
      if (this.context.state === 'IDLE' && !this.seenCreateGameInFile && GS_ACTIVE_CONTENT_RE.test(line)) {
        if (!this.isPostGameTailLine(line)) {
          this.enterDegraded(routerEvents);
        }
      }
    }

    if (this.context.state === 'ACTIVE_BG') {
      const tailChoices = this.bg.flushChoices();
      if (this.context.emitEvents && tailChoices.length) {
        bgEvents.push(...tailChoices);
      }
    }

    // 若仍处于 RECOVERING（例如重连同步流刚好在本批最后结束），检查是否已拿到实时快照可收尾
    if (this.context.state === 'RECOVERING') {
      if (this.detectingTarget === 'battlegrounds' && (this.bg.getTurn() > 0 || this.bg.snapshot().hero !== null)) {
        this.finishReconnectRecovery('battlegrounds', routerEvents, bgEvents);
        if (this.context.recovery.syncStatus !== 'FULL') recoveredMode = 'battlegrounds';
      } else if (this.detectingTarget === 'constructed') {
        const snap = this.constructed.snapshot();
        if (snap && snap.turn > 0 && this.constructed.getMatchFingerprint()) {
          this.finishReconnectRecovery('constructed', routerEvents, bgEvents);
          if (this.context.recovery.syncStatus !== 'FULL') recoveredMode = 'constructed';
        }
      }
    }

    return {
      state: this.context.state,
      emitEvents: this.context.emitEvents,
      routerEvents,
      bgEvents: coalesceBgDeferredEvents(bgEvents),
      constructedDelta,
      recoveredMode,
    };
  }

  private handleInitialBatch(lines: readonly string[]): RouterFeedOutput {
    const routerEvents: RouterEvent[] = [];
    const bgEvents: BgEngineEvent[] = [];
    let constructedDelta: FeedDelta | null = null;
    let recoveredMode: 'constructed' | 'battlegrounds' | null = null;

    let lastCreateIdx = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (CREATE_GAME_RE.test(lines[i])) {
        lastCreateIdx = i;
        break;
      }
    }

    if (lastCreateIdx < 0) {
      // 无任何 CREATE_GAME：若全是噪音/空行保持 IDLE；若存在活跃局面行则进入 DEGRADED
      const hasActiveContent = lines.some((l) => GS_ACTIVE_CONTENT_RE.test(l));
      const hasEnd = lines.some((l) => GAME_COMPLETE_RE.test(l) || STEP_GAMEOVER_RE.test(l));
      if (hasActiveContent && !hasEnd) {
        this.enterDegraded(routerEvents);
      }
      return { state: this.context.state, emitEvents: true, routerEvents, bgEvents, constructedDelta, recoveredMode };
    }

    this.seenCreateGameInFile = true;
    const tailSlice = lines.slice(lastCreateIdx);
    const alreadyEnded = tailSlice.some((l) => GAME_COMPLETE_RE.test(l) || STEP_GAMEOVER_RE.test(l));
    if (alreadyEnded) {
      // 上一局已结束，若当前是传统对战则允许回放给 parser 供复盘/lastGame，但不主动外推事件，路由回到 IDLE
      const mode = this.detectModeFromSlice(tailSlice);
      if (mode === 'constructed') {
        this.constructed.reset();
        constructedDelta = this.constructed.feed(tailSlice);
      } else if (mode === 'battlegrounds') {
        this.bg.reset(`bg-${this.nowMs().toString(36)}`);
        this.bg.feed(tailSlice);
      }
      this.resetToIdle();
      return { state: this.context.state, emitEvents: true, routerEvents, bgEvents, constructedDelta, recoveredMode };
    }

    // 活跃对局中途接入：置 RECOVERING 静默回放追平 EOF
    const detected = this.detectModeFromSlice(tailSlice);
    this.matchSeq += 1;
    this.context.matchId = `m${this.matchSeq}-${this.nowMs().toString(36)}`;
    this.context.state = 'RECOVERING';
    this.context.emitEvents = false;
    this.context.pendingEvents = [];

    if (detected === 'unsupported') {
      this.context.state = 'UNSUPPORTED';
      this.context.emitEvents = true;
      routerEvents.push({
        type: 'hearthstone.router.status',
        trigger: 'piggyback',
        senderKey: `hs_router:${this.context.matchId}:unsupported`,
        text: renderUnsupportedModeAnchor(),
      });
      return { state: this.context.state, emitEvents: true, routerEvents, bgEvents, constructedDelta, recoveredMode };
    }

    if (detected === 'battlegrounds') {
      this.bg.reset(this.context.matchId);
      this.bg.feed(tailSlice);
      this.bg.suppressExistingMilestones();
      this.bg.drainEvents();

      const snap = this.bg.snapshot();
      const isClientRestart = this.switchedFileAwaitingGame || this.bg.hasSkippedHeroSelectOnAttach();
      if (isClientRestart) {
        this.finishInitialRestartRecovery('battlegrounds', routerEvents);
      } else {
        this.context.state = 'ACTIVE_BG';
        this.context.emitEvents = true;
        this.context.recovery.syncStatus = 'FULL';
        this.context.recovery.recoveryReason = 'MID_GAME_ATTACH';
        this.context.recovery.historyGaps = [];
        this.context.recovery.matchFingerprint = this.bg.getMatchFingerprint();
        routerEvents.push({
          type: 'hearthstone.router.status',
          trigger: 'flush',
          senderKey: `hs_router:${this.context.matchId}:mid_attach`,
          text: renderMidAttachAnchor('酒馆战棋', snap.turn, bgPhaseNameZh(snap.phase)),
        });
      }
      bgEvents.push({
        kind: 'recruit',
        type: 'hearthstone.bg.recruit',
        trigger: 'debounce',
        senderKey: `hs_bg:${this.context.matchId}:recruit:t${Math.max(1, snap.turn)}`,
        deferred: true,
        tags: ['snapshot'],
        text: renderBgBoard(snap, true),
      });
      recoveredMode = 'battlegrounds';
    } else {
      this.constructed.reset();
      constructedDelta = this.constructed.feed(tailSlice);
      this.constructed.drainMyTurns();
      const snap = this.constructed.snapshot();
      const turn = snap?.turn ?? 0;
      const phaseName = snap?.isMyTurn ? '我方行动' : '对手行动';
      this.context.state = 'ACTIVE_CONSTRUCTED';
      this.context.emitEvents = true;
      this.context.recovery.syncStatus = 'FULL';
      this.context.recovery.recoveryReason = 'MID_GAME_ATTACH';
      this.context.recovery.historyGaps = [];
      this.context.recovery.matchFingerprint = this.constructed.getMatchFingerprint();
      routerEvents.push({
        type: 'hearthstone.router.status',
        trigger: 'flush',
        senderKey: `hs_router:${this.context.matchId}:mid_attach`,
        text: renderMidAttachAnchor('传统对战', turn, phaseName),
      });
      recoveredMode = 'constructed';
    }

    this.switchedFileAwaitingGame = false;
    return { state: this.context.state, emitEvents: true, routerEvents, bgEvents, constructedDelta, recoveredMode };
  }

  private detectModeFromSlice(lines: readonly string[]): 'battlegrounds' | 'constructed' | 'unsupported' {
    let sawBgHint = false;
    for (const line of lines) {
      const m = GAME_TYPE_RE.exec(line);
      if (m) {
        const gt = m[1];
        if (BG_SOLO_GAME_TYPES.has(gt)) return 'battlegrounds';
        if (UNSUPPORTED_GAME_TYPES.has(gt)) return 'unsupported';
        if (CONSTRUCTED_GAME_TYPES.has(gt)) return 'constructed';
        return 'unsupported';
      }
      if (/TB_BaconShop|BACON_SUBSET_|PLAYER_TECH_LEVEL/.test(line)) sawBgHint = true;
    }
    return sawBgHint ? 'battlegrounds' : 'constructed';
  }

  private inspectDetectingLine(line: string): void {
    const m = GAME_TYPE_RE.exec(line);
    if (m) {
      const gt = m[1];
      if (BG_SOLO_GAME_TYPES.has(gt)) this.detectingTarget = 'battlegrounds';
      else if (UNSUPPORTED_GAME_TYPES.has(gt)) this.detectingTarget = 'unsupported';
      else if (CONSTRUCTED_GAME_TYPES.has(gt)) this.detectingTarget = 'constructed';
      else this.detectingTarget = 'unsupported';
      return;
    }
    // 只有 TB_BaconShop 等特征行时只记 fallback，必须等 GameType= 区分单人战棋与双打（GT_BATTLEGROUNDS_DUO）
    if (/TB_BaconShop|BACON_SUBSET_|PLAYER_TECH_LEVEL/.test(line)) {
      this.detectingFallback = 'battlegrounds';
    }
  }

  private lockDetectedMode(
    routerEvents: RouterEvent[],
    bgEvents: BgEngineEvent[],
    onConstructedDelta: (d: FeedDelta) => void,
  ): 'battlegrounds' | 'constructed' | null {
    const target = this.detectingTarget ?? this.detectingFallback ?? 'constructed';
    this.detectingTarget = target;
    this.detectingFallback = null;
    const buffered = this.context.pendingEvents.map((p) => p.raw);
    this.context.pendingEvents = [];

    if (target === 'unsupported') {
      this.pendingReconnectMode = null;
      this.pendingPrevMode = null;
      this.preservedBg = null;
      this.preservedConstructed = null;
      this.context.state = 'UNSUPPORTED';
      this.context.emitEvents = true;
      this.context.recovery.syncStatus = 'FULL';
      this.context.recovery.recoveryReason = 'NONE';
      this.context.recovery.historyGaps = [];
      this.context.recovery.matchFingerprint = null;
      const mid = this.context.matchId ?? 'unsupported';
      if (!this.suppressedUnsupportedMatch.has(mid)) {
        this.suppressedUnsupportedMatch.add(mid);
        routerEvents.push({
          type: 'hearthstone.router.status',
          trigger: 'piggyback',
          senderKey: `hs_router:${mid}:unsupported`,
          text: renderUnsupportedModeAnchor(),
        });
      }
      return null;
    }

    // 跨模式切换（如传统对战未打完直接切酒馆战棋，或战棋切天梯）属于正常新开一局，绝不走重连分支
    if (this.pendingPrevMode && this.pendingPrevMode !== target) {
      this.pendingReconnectMode = null;
      this.pendingPrevMode = null;
      this.preservedBg = null;
      this.preservedConstructed = null;
      this.context.recovery.syncStatus = 'FULL';
      this.context.recovery.recoveryReason = 'NONE';
      this.context.recovery.historyGaps = [];
      this.context.recovery.matchFingerprint = null;
    }

    if (this.pendingReconnectMode) {
      // 同模式重连候选：先切 RECOVERING 静默吞吐，再用指纹 + 回合判定是否真重连还是新开局
      this.context.state = 'RECOVERING';
      this.context.emitEvents = false;
      if (target === 'battlegrounds') {
        this.bg.reset(this.context.matchId ?? undefined);
        this.bg.feed(buffered);
        if (this.bg.isInitialSyncSettled() || this.bg.getTurn() > 0) {
          this.finishReconnectRecovery('battlegrounds', routerEvents, bgEvents);
          return this.context.recovery.syncStatus !== 'FULL' ? 'battlegrounds' : null;
        }
      } else {
        this.constructed.reset();
        const d = this.constructed.feed(buffered);
        onConstructedDelta(d);
        const snap = this.constructed.snapshot();
        // 仅 turn0/无指纹的快照不能判新局或重连：保持 RECOVERING，继续吃后续真实日志到可信回合/指纹
        if (snap && snap.turn > 0 && this.constructed.getMatchFingerprint()) {
          this.finishReconnectRecovery('constructed', routerEvents, bgEvents, d);
          return this.context.recovery.syncStatus !== 'FULL' ? 'constructed' : null;
        }
      }
      return null;
    }

    // 正常开局锁定并按序重放 pendingEvents
    this.pendingPrevMode = null;
    this.context.emitEvents = true;
    if (target === 'battlegrounds') {
      this.context.state = 'ACTIVE_BG';
      this.bg.reset(this.context.matchId ?? undefined);
      const evs = this.bg.feed(buffered);
      if (evs.length) bgEvents.push(...evs);
    } else {
      this.context.state = 'ACTIVE_CONSTRUCTED';
      this.constructed.reset();
      const d = this.constructed.feed(buffered);
      onConstructedDelta(d);
    }
    return null;
  }

  private finishInitialRestartRecovery(mode: 'battlegrounds' | 'constructed', routerEvents: RouterEvent[]): void {
    this.pendingReconnectMode = 'client_restart';
    this.finishReconnectRecovery(mode, routerEvents);
  }

  private finishReconnectRecovery(
    mode: 'battlegrounds' | 'constructed',
    routerEvents: RouterEvent[],
    bgEvents?: BgEngineEvent[],
    _constructedDelta?: FeedDelta,
  ): void {
    if (mode === 'constructed') {
      const readySnap = this.constructed.snapshot();
      // 回合 0 / 无英雄指纹时绝不能提前判新局或重连，保留 preserved 与 pending 继续等待真实回合
      if (!readySnap || readySnap.turn <= 0 || !this.constructed.getMatchFingerprint()) return;
    }
    const now = this.nowMs();
    const recKind = this.pendingReconnectMode ?? 'in_process';
    this.pendingReconnectMode = null;
    this.pendingPrevMode = null;
    this.reconnectSeq += 1;

    if (mode === 'battlegrounds') {
      const fp = this.bg.getMatchFingerprint();
      const turn = this.bg.getTurn();
      const prev = this.preservedBg;
      const turnRegressed = prev !== null && turn > 0 && turn < prev.turn;
      const isFreshNewGame =
        this.bg.hasSeenHeroSelect()
        || (!this.bg.hasSkippedHeroSelectOnAttach() && turnRegressed);
      const sameMatch = Boolean(
        !isFreshNewGame
        && prev
        && fp
        && prev.fingerprint === fp
        && now - prev.at <= RECONNECT_WINDOW_MS
        && turn >= prev.turn,
      );

      this.preservedBg = null;

      // 正常全新战棋对局（同英雄重开或回合回退）：清空 FULL，不挂假缺口，不迁入旧对手历史
      const isGenuineReconnect =
        !isFreshNewGame
        && (sameMatch || ((recKind === 'client_restart' || this.bg.hasSkippedHeroSelectOnAttach()) && turn > 1));

      if (!isGenuineReconnect) {
        this.context.state = 'ACTIVE_BG';
        this.context.emitEvents = true;
        this.context.recovery.matchFingerprint = fp;
        this.context.recovery.syncStatus = 'FULL';
        this.context.recovery.recoveryReason = 'NONE';
        this.context.recovery.historyGaps = [];
        const bufferedEvs = this.bg.drainEvents();
        if (bgEvents && bufferedEvs.length) bgEvents.push(...bufferedEvs);
        return;
      }

      this.bg.suppressExistingMilestones();
      this.bg.drainEvents();
      this.context.state = 'ACTIVE_BG';
      this.context.emitEvents = true;
      this.context.recovery.matchFingerprint = fp;
      this.context.recovery.syncStatus = 'RECOVERED_PARTIAL';
      this.context.recovery.recoveryReason = recKind === 'client_restart' ? 'CLIENT_RESTART_RECONNECT' : 'IN_PROCESS_RECONNECT';

      if (sameMatch && prev) {
        this.bg.restoreOpponentHistory(prev.history);
        const gapTurn = Math.max(1, prev.turn);
        const gap = `第 ${gapTurn} 回合断线期间战斗记录缺失`;
        if (!this.context.recovery.historyGaps.includes(gap)) {
          this.context.recovery.historyGaps.push(gap);
        }
        routerEvents.push({
          type: 'hearthstone.router.status',
          trigger: 'flush',
          senderKey: `hs_router:${this.context.matchId ?? prev.matchId}:reconnect:${this.reconnectSeq}`,
          text: renderReconnectWithHistoryAnchor(this.context.recovery.historyGaps),
        });
      } else {
        this.context.recovery.historyGaps = ['重连前历史交战与已出牌记录未采集'];
        routerEvents.push({
          type: 'hearthstone.router.status',
          trigger: 'flush',
          senderKey: `hs_router:${this.context.matchId}:reconnect:${this.reconnectSeq}`,
          text: renderClientRestartReconnectAnchor('酒馆战棋', turn),
        });
      }
      return;
    }

    const snap = this.constructed.snapshot();
    const fp = this.constructed.getMatchFingerprint();
    const prev = this.preservedConstructed;
    const turn = snap?.turn ?? 0;
    const sameMatch = Boolean(
      prev
      && fp
      && prev.fingerprint === fp
      && now - prev.at <= RECONNECT_WINDOW_MS
      && turn >= prev.turn,
    );
    this.preservedConstructed = null;

    const isGenuineConReconnect =
      sameMatch || (recKind === 'client_restart' && turn > 1);

    if (!isGenuineConReconnect) {
      this.context.state = 'ACTIVE_CONSTRUCTED';
      this.context.emitEvents = true;
      this.context.recovery.matchFingerprint = fp;
      this.context.recovery.syncStatus = 'FULL';
      this.context.recovery.recoveryReason = 'NONE';
      this.context.recovery.historyGaps = [];
      return;
    }

    this.constructed.drainMyTurns();
    this.context.state = 'ACTIVE_CONSTRUCTED';
    this.context.emitEvents = true;
    this.context.recovery.matchFingerprint = fp;
    this.context.recovery.syncStatus = 'RECOVERED_PARTIAL';
    this.context.recovery.recoveryReason = recKind === 'client_restart' ? 'CLIENT_RESTART_RECONNECT' : 'IN_PROCESS_RECONNECT';

    if (sameMatch && prev) {
      const gap = `第 ${Math.max(1, prev.turn)} 回合断线期间出牌记录可能存在缺口`;
      if (!this.context.recovery.historyGaps.includes(gap)) {
        this.context.recovery.historyGaps.push(gap);
      }
      routerEvents.push({
        type: 'hearthstone.router.status',
        trigger: 'flush',
        senderKey: `hs_router:${this.context.matchId ?? prev.matchId}:reconnect:${this.reconnectSeq}`,
        text: renderReconnectWithHistoryAnchor(this.context.recovery.historyGaps),
      });
    } else {
      this.context.recovery.historyGaps = ['重连前已出牌记录未采集'];
      routerEvents.push({
        type: 'hearthstone.router.status',
        trigger: 'flush',
        senderKey: `hs_router:${this.context.matchId}:reconnect:${this.reconnectSeq}`,
        text: renderClientRestartReconnectAnchor('传统对战', turn),
      });
    }
  }

  private enterDegraded(routerEvents: RouterEvent[]): void {
    this.context.recovery.syncStatus = 'DEGRADED';
    this.context.recovery.recoveryReason = 'MISSING_ANCHOR';
    this.context.recovery.historyGaps = ['缺少 CREATE_GAME 开局锚点'];
    if (!this.degradedNotifiedSession) {
      this.degradedNotifiedSession = true;
      routerEvents.push({
        type: 'hearthstone.router.status',
        trigger: 'piggyback',
        senderKey: `hs_router:${this.context.matchId ?? 'session'}:degraded`,
        text: renderDegradedAnchor(),
      });
    }
  }

  private isPostGameTailLine(line: string): boolean {
    return /tag=(?:STATE|STEP|PLAYSTATE|PLAYER_LEADERBOARD_PLACE|GOLD_REWARD_STATE|FINAL_WRAPUP|FINAL_GAMEOVER)\b/.test(line);
  }

  private resetToIdle(): void {
    this.context.state = 'IDLE';
    this.context.matchId = null;
    this.context.emitEvents = true;
    this.context.pendingEvents = [];
    this.detectingTarget = null;
    this.detectingFallback = null;
    this.pendingReconnectMode = null;
    this.pendingPrevMode = null;
    this.preservedBg = null;
    this.preservedConstructed = null;
    this.switchedFileAwaitingGame = false;
    this.degradedNotifiedSession = false;
  }
}

function mergeDelta(prev: FeedDelta | null, next: FeedDelta): FeedDelta {
  if (!prev) return next;
  return {
    gameStarted: prev.gameStarted || next.gameStarted,
    gameEnded: prev.gameEnded || next.gameEnded,
    turnChanged: prev.turnChanged || next.turnChanged,
    newActions: [...prev.newActions, ...next.newActions],
    unmatched: prev.unmatched + next.unmatched,
  };
}
