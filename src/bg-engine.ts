/**
 * 酒馆战棋子引擎（BattlegroundsEngine）—— 只读解析 Power.log 的 GameState. 事件流。
 *
 * 严格遵循纯只读与赛季机制抽象槽位原则：
 * - 只读 GameState.DebugPrintPower / DebugPrintGame / DebugPrintEntityChoices / SendChoices；
 * - 三类通用机制槽位（globalRules / personalSlots / activeChoice）承载畸变、饰品、任务、伙伴、时空扭曲等；
 * - 战斗开战前精确截帧保存对手阵容至 opponentHistory，不受亡语/召唤物污染；
 * - 所有事件正文均为客观观察事实，不带命令口吻，缺失词条明确标记 textMissing。
 */
import {
  BACON_SUBSET_TO_TRIBE,
  BG_KEYWORD_TAGS,
  BG_MECHANIC_CARD_TYPES,
  BOB_OR_PLACEHOLDER_HERO_RE,
  CARDRACE_TO_ZH,
  MECHANIC_CHOICE_SOURCE_RE,
  TECH_UP_BUTTON_RE,
  TRIPLE_CHOICE_SOURCE_RE,
  bgRoundFromGameTurn,
} from './bg-tags.ts';
import {
  getSeasonRules,
  lookupBgCardByDbfId,
  lookupCardById,
  type BgChoiceSourceRuleSpec,
  type BgPersonalSlotRuleSpec,
} from './card-catalog.ts';
import { GUARDRAIL_TEXT, renderBgStartAnchor } from './guardrails.ts';
import { parseEntityRef } from './parser.ts';

function lookupBgOrShared(cardId: string) {
  return lookupCardById(cardId, 'battlegrounds');
}

export type BgPhase = 'HERO_SELECT' | 'RECRUIT' | 'COMBAT' | 'GAME_OVER';

export interface BgMinion {
  entityId: number;
  cardId: string;
  name: string;
  position: number;
  attack: number;
  health: number;
  tribe?: string;
  keywords: string[];
  isGolden: boolean;
  summary?: string;
}

export interface BgCardItem {
  entityId: number;
  cardId: string;
  name: string;
  cost?: number;
  tier?: number;
  cardType: string;
  textMissing?: boolean;
  summary?: string;
}

export interface BgSeasonMechanics {
  globalRules: Array<{
    cardId: string;
    name: string;
    summary: string;
    textMissing?: boolean;
  }>;
  personalSlots: Array<{
    slotId: string;
    category: 'TRINKET' | 'QUEST' | 'QUEST_REWARD' | 'BUDDY' | 'OTHER';
    cardId: string;
    name: string;
    statusText: string;
    summary?: string;
    textMissing?: boolean;
  }>;
  activeChoice: {
    choiceId: string;
    choiceType: 'TRIPLE_DISCOVER' | 'MECHANIC_CHOICE' | 'OTHER';
    title: string;
    options: Array<{
      cardId: string;
      name: string;
      cost?: number;
      tier?: number;
      summary: string;
      textMissing?: boolean;
    }>;
  } | null;
}

export interface BgOpponentSnapshot {
  heroName: string;
  playerId?: number;
  aliases?: string[];
  oldGodStats?: { atk: number; hp: number };
  lastMetTurn: number;
  tavernTier?: number;
  health?: number;
  board: BgMinion[];
}

export interface BgBoardState {
  matchId: string;
  turn: number;
  phase: BgPhase;
  availableTribes: string[];
  hero: {
    cardId: string;
    name: string;
    heroPowerName: string;
    heroPowerCost: number;
    heroPowerText?: string;
    health: number;
    armor: number;
  } | null;
  tavern: {
    tier: number;
    goldCurrent: number;
    goldMax: number;
    upgradeCost: number;
    isFrozen: boolean;
  };
  board: BgMinion[];
  hand: BgCardItem[];
  shop: BgCardItem[];
  nextOpponent: {
    cardId?: string;
    heroName: string;
    tavernTier?: number;
    health?: number;
    lastMetTurn?: number;
  } | null;
  seasonMechanics: BgSeasonMechanics;
  opponentHistory: Record<string, BgOpponentSnapshot>;
}

export interface BgEngineEvent {
  kind: 'hero_select' | 'recruit' | 'mechanic_choice' | 'mechanic_milestone' | 'combat' | 'end';
  type:
    | 'hearthstone.bg.hero_select'
    | 'hearthstone.bg.recruit'
    | 'hearthstone.bg.mechanic_choice'
    | 'hearthstone.bg.mechanic_milestone'
    | 'hearthstone.bg.combat'
    | 'hearthstone.bg.end';
  trigger: 'flush' | 'debounce' | 'piggyback';
  senderKey: string;
  round?: number;
  deferred?: boolean;
  text: string;
  tags?: Array<'snapshot'>;
}

interface RawEntity {
  id: number;
  cardId: string;
  name: string;
  tags: Record<string, string>;
}

interface RawPlayer {
  entityId: number;
  playerId: number;
  name: string;
  isBob: boolean;
  tags: Record<string, string>;
}

interface PendingChoice {
  id: string;
  playerName: string;
  choiceType: string;
  sourceCardId: string;
  sourceName: string;
  entityIds: number[];
}

const GS_POWER_RE = /^[A-Z] \d{2}:\d{2}:\d{2}\.\d+\s+GameState\.DebugPrintPower\(\) - ?(.*)$/;
const GS_GAME_RE = /^[A-Z] \d{2}:\d{2}:\d{2}\.\d+\s+GameState\.DebugPrintGame\(\) - ?(.*)$/;
const GS_CHOICES_RE = /^[A-Z] \d{2}:\d{2}:\d{2}\.\d+\s+GameState\.DebugPrintEntityChoices\(\) - ?(.*)$/;
const GS_SEND_CHOICE_RE = /^[A-Z] \d{2}:\d{2}:\d{2}\.\d+\s+GameState\.(?:SendChoices|DebugPrintEntityChosen)\(\) - ?(.*)$/;

const RE_GAME_ENTITY = /^GameEntity (?:Entity)?ID=(\d+)/;
const RE_PLAYER_ENTITY = /^Player EntityID=(\d+) PlayerID=(\d+)(?:\s+GameAccountId=\[([^\]]*)\])?/;
const RE_FULL_CREATE = /^FULL_ENTITY - Creating (?:ID=(\d+)|Entity=(\[[^\]]*\]|\S+))(?: CardID=(\S*))?/;
const RE_FULL_UPDATE = /^FULL_ENTITY - Updating Entity=(\[[^\]]*\]|\S+)(?: CardID=(\S*))?/;
const RE_SHOW = /^(?:SHOW_ENTITY|CHANGE_ENTITY) - Updating Entity=(\[[^\]]*\]|\S+)(?: CardID=(\S*))?/;
const RE_TAG_CHANGE = /^TAG_CHANGE Entity=(\[[^\]]*\]|\S+) tag=(\w+) value=(.*)$/;
const RE_TAG_LINE = /^tag=([A-Za-z0-9_]+) value=(.*)$/;
const RE_BLOCK_START = /^BLOCK_START (.*)$/;

function numTag(tags: Record<string, string>, key: string, fallback = 0): number {
  const raw = tags[key];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function splitLastTag(text: string): { name: string; value: string } | null {
  const at = text.lastIndexOf(' tag=');
  if (at < 0) return null;
  const m = /^tag=(\w+) value=([\s\S]*)$/.exec(text.slice(at + 1));
  return m ? { name: m[1], value: m[2].trim() } : null;
}

function takeRefValue(text: string, key: string): string | null {
  const at = text.indexOf(`${key}=`);
  if (at < 0) return null;
  const i = at + key.length + 1;
  if (text[i] === '[') {
    let depth = 0;
    for (let j = i; j < text.length; j += 1) {
      if (text[j] === '[') depth += 1;
      else if (text[j] === ']') {
        depth -= 1;
        if (depth === 0) return text.slice(i, j + 1);
      }
    }
    return text.slice(i);
  }
  const m = /^\S+/.exec(text.slice(i));
  return m ? m[0] : null;
}

const PHASE_ZH: Record<BgPhase, string> = {
  HERO_SELECT: '选英雄',
  RECRUIT: '招募阶段',
  COMBAT: '战斗阶段',
  GAME_OVER: '已结束',
};

export function bgPhaseNameZh(phase: BgPhase): string {
  return PHASE_ZH[phase];
}

export class BattlegroundsEngine {
  private matchId = '';
  private gameEntityId = 1;
  private gameTags: Record<string, string> = {};
  private entities = new Map<number, RawEntity>();
  private playersById = new Map<number, RawPlayer>();
  private playerIdByName = new Map<string, number>();
  private localPlayerId: number | null = null;
  private bobPlayerId: number | null = null;
  private localPlayerName = '';
  private curTarget: { kind: 'game' | 'player' | 'entity'; id: number } | null = null;
  private curChoice: PendingChoice | null = null;

  private phase: BgPhase = 'HERO_SELECT';
  private roundTurn = 0;
  private heroSelectOptions: number[] = [];
  private activeChoice: PendingChoice | null = null;
  private globalRulesCache: BgSeasonMechanics['globalRules'] = [];
  private observedTribes = new Set<string>();
  private opponentHistory: Record<string, BgOpponentSnapshot> = {};

  private currentCombatOppEntityId: number | null = null;
  private currentCombatOppPlayerId: number | null = null;
  private currentCombatOppLobbyName = '';
  private currentCombatOppName = '';
  private currentCombatOppTier: number | undefined;
  private currentCombatOppHealth: number | undefined;
  private currentCombatOppOldGod: { atk: number; hp: number } | null = null;
  private combatCapturedThisRound = false;
  private combatRoundTurn = 0;
  private seenBlackMarketTurn9 = false;
  private hpBeforeCombat = 0;

  private announcedHeroSelect = false;
  private announcedRecruitRounds = new Set<number>();
  private announcedChoices = new Set<string>();
  private announcedMilestones = new Set<string>();
  private announcedCombatRounds = new Set<number>();
  private announcedEnd = false;
  private pendingEvents: BgEngineEvent[] = [];

  private gameComplete = false;
  private pendingGameOver = false;
  private localPlayResult: 'WON' | 'LOST' | 'TIED' | null = null;
  private lastKnownPlace: number | null = null;
  private skippedHeroSelect = false;
  private seenInitialChoice = false;
  private heroLocked = false;
  private initialSyncFinished = false;

  reset(matchId = `bg-${Date.now().toString(36)}`): void {
    this.matchId = matchId;
    this.gameEntityId = 1;
    this.gameTags = {};
    this.entities.clear();
    this.playersById.clear();
    this.playerIdByName.clear();
    this.localPlayerId = null;
    this.bobPlayerId = null;
    this.localPlayerName = '';
    this.curTarget = null;
    this.curChoice = null;
    this.phase = 'HERO_SELECT';
    this.roundTurn = 0;
    this.heroSelectOptions = [];
    this.activeChoice = null;
    this.globalRulesCache = [];
    this.observedTribes.clear();
    this.opponentHistory = {};
    this.currentCombatOppEntityId = null;
    this.currentCombatOppPlayerId = null;
    this.currentCombatOppLobbyName = '';
    this.currentCombatOppName = '';
    this.currentCombatOppTier = undefined;
    this.currentCombatOppHealth = undefined;
    this.currentCombatOppOldGod = null;
    this.combatCapturedThisRound = false;
    this.combatRoundTurn = 0;
    this.seenBlackMarketTurn9 = false;
    this.hpBeforeCombat = 0;
    this.announcedHeroSelect = false;
    this.announcedRecruitRounds.clear();
    this.announcedChoices.clear();
    this.announcedMilestones.clear();
    this.announcedCombatRounds.clear();
    this.announcedEnd = false;
    this.pendingEvents = [];
    this.gameComplete = false;
    this.pendingGameOver = false;
    this.localPlayResult = null;
    this.lastKnownPlace = null;
    this.skippedHeroSelect = false;
    this.seenInitialChoice = false;
    this.heroLocked = false;
    this.initialSyncFinished = false;
  }

  /**
   * 进程内重连时只清空实时场面实体与弹窗，保留 matchId / 已发里程碑标记 / 可用种族，避免历史刷屏与幽灵随从。
   */
  resetForReconnect(matchId?: string): void {
    if (matchId) this.matchId = matchId;
    const savedHistory = this.exportOpponentHistory();
    const savedTribes = new Set(this.observedTribes);
    const savedMilestones = new Set(this.announcedMilestones);
    const savedHeroSelect = this.announcedHeroSelect;
    const savedRecruitRounds = new Set(this.announcedRecruitRounds);
    const savedCombatRounds = new Set(this.announcedCombatRounds);
    this.reset(this.matchId || `bg-${Date.now().toString(36)}`);
    this.opponentHistory = savedHistory;
    this.observedTribes = savedTribes;
    this.announcedMilestones = savedMilestones;
    this.announcedHeroSelect = savedHeroSelect;
    this.announcedRecruitRounds = savedRecruitRounds;
    this.announcedCombatRounds = savedCombatRounds;
  }

  exportOpponentHistory(): Record<string, BgOpponentSnapshot> {
    return structuredClone(this.opponentHistory);
  }

  restoreOpponentHistory(history: Record<string, BgOpponentSnapshot>): void {
    this.opponentHistory = structuredClone(history);
  }

  getMatchId(): string {
    return this.matchId;
  }

  getPhase(): BgPhase {
    return this.phase;
  }

  getTurn(): number {
    return this.roundTurn;
  }

  isEnded(): boolean {
    return this.announcedEnd || this.gameComplete;
  }

  hasSkippedHeroSelectOnAttach(): boolean {
    return this.skippedHeroSelect;
  }

  hasSeenHeroSelect(): boolean {
    return this.seenInitialChoice;
  }

  isInitialSyncSettled(): boolean {
    return this.initialSyncFinished;
  }

  getMatchFingerprint(): string | null {
    const snap = this.snapshot();
    const heroId = snap.hero?.cardId;
    if (!heroId || BOB_OR_PLACEHOLDER_HERO_RE.test(heroId)) return null;
    return `battlegrounds:${heroId}:${this.localPlayerName || String(this.localPlayerId ?? '')}`;
  }

  /** 将当前未完成的里程碑全部静默标记（重连吞吐结束时调用，防旧任务/饰品误报）。 */
  suppressExistingMilestones(): void {
    const state = this.snapshot();
    for (const slot of state.seasonMechanics.personalSlots) {
      if (this.isMilestoneReached(slot)) {
        this.announcedMilestones.add(`${slot.slotId}:${slot.cardId}`);
      }
    }
    this.announcedHeroSelect = true;
    if (this.roundTurn > 0) this.announcedRecruitRounds.add(this.roundTurn);
  }

  feed(lines: readonly string[]): BgEngineEvent[] {
    for (const line of lines) {
      this.feedLine(line);
    }
    return this.drainEvents();
  }

  flushChoices(): BgEngineEvent[] {
    if (this.curChoice && this.curChoice.entityIds.length > 0) {
      this.flushPendingChoice();
    } else {
      this.curChoice = null;
    }
    return this.drainEvents();
  }

  drainEvents(): BgEngineEvent[] {
    const events = coalesceBgDeferredEvents(this.pendingEvents);
    this.pendingEvents = [];
    return events;
  }

  private feedLine(raw: string): void {
    const mChoice = GS_CHOICES_RE.exec(raw);
    if (mChoice) {
      this.handleChoiceLine(mChoice[1].trim());
      return;
    }

    if (this.curChoice) {
      this.flushPendingChoice();
    }

    const mGame = GS_GAME_RE.exec(raw);
    if (mGame) {
      this.handleGameHeaderLine(mGame[1].trim());
      return;
    }

    const mSend = GS_SEND_CHOICE_RE.exec(raw);
    if (mSend) {
      if (this.activeChoice && /ChosenEntities|SendChoices/.test(raw)) {
        this.activeChoice = null;
      }
      return;
    }

    const mPower = GS_POWER_RE.exec(raw);
    if (!mPower) return;
    this.handlePowerLine(mPower[1].trim());
  }

  private handleGameHeaderLine(body: string): void {
    const mPlayer = /^PlayerID=(\d+),\s*PlayerName=(.+)$/.exec(body);
    if (!mPlayer) return;
    const pid = Number(mPlayer[1]);
    const name = mPlayer[2].trim();
    this.playerIdByName.set(name, pid);
    const existing = this.playersById.get(pid);
    if (existing) {
      existing.name = name;
    }
  }

  private handleChoiceLine(body: string): void {
    const mHead = /^id=(\d+)\s+Player=(.+?)\s+TaskList=\d+\s+ChoiceType=(\S+)/.exec(body);
    if (mHead) {
      if (this.curChoice) {
        this.flushPendingChoice();
      }
      const id = mHead[1];
      const playerName = mHead[2].trim();
      const choiceType = mHead[3];
      this.curChoice = { id, playerName, choiceType, sourceCardId: '', sourceName: '', entityIds: [] };
      const pid = this.playerIdByName.get(playerName);
      if (pid !== undefined && !this.playersById.get(pid)?.isBob) {
        this.localPlayerId = pid;
        this.localPlayerName = playerName;
      }
      return;
    }
    if (!this.curChoice) return;

    if (body.startsWith('Source=')) {
      const ref = parseEntityRef(body.slice('Source='.length));
      if (ref) {
        const ent = ref.id ? this.entities.get(ref.id) : undefined;
        this.curChoice.sourceCardId = ref.cardId || ent?.cardId || '';
        this.curChoice.sourceName = ref.name || ent?.name || '';
      }
      return;
    }

    const mEnt = /^Entities\[\d+\]=(\[[^\]]*\]|\S+)/.exec(body);
    if (mEnt) {
      const ref = parseEntityRef(mEnt[1]);
      if (ref?.id) {
        this.ensureEntity(ref.id, ref.cardId ?? '', ref.name ?? '');
        this.curChoice.entityIds.push(ref.id);
      }
      return;
    }

    if (/^CountMax=|^CountMin=/.test(body)) return;
    this.flushPendingChoice();
  }

  private flushPendingChoice(): void {
    const ch = this.curChoice;
    this.curChoice = null;
    if (!ch || ch.entityIds.length === 0) return;
    if (ch.choiceType === 'MULLIGAN') {
      this.seenInitialChoice = true;
      this.heroSelectOptions = [...ch.entityIds];
      this.phase = 'HERO_SELECT';
      if (!this.announcedHeroSelect && this.heroSelectOptions.length >= 2) {
        this.announcedHeroSelect = true;
        const selectableHeroes: string[] = [];
        const lockedHeroes: string[] = [];
        for (const id of this.heroSelectOptions) {
          const ent = this.entities.get(id);
          const name = this.resolveEntityName(id) || '未知英雄';
          if (ent?.tags.BACON_LOCKED_MULLIGAN_HERO === '1') {
            lockedHeroes.push(name);
            continue;
          }
          const cat = ent?.cardId ? lookupBgOrShared(ent.cardId) : null;
          if (cat?.heroPowerName) {
            const cost = `${cat.heroPowerCost ?? 0}费`;
            const desc = stripStaticCounter(cat.heroPowerText || '') || '无描述';
            selectableHeroes.push(`${name}（技能「${cat.heroPowerName}」${cost}：${desc}）`);
          } else {
            selectableHeroes.push(name);
          }
        }
        const state = this.snapshot();
        this.pendingEvents.push({
          kind: 'hero_select',
          type: 'hearthstone.bg.hero_select',
          trigger: 'flush',
          senderKey: `hs_bg:${this.matchId}:hero_select`,
          text: renderBgStartAnchor({
            heroes: selectableHeroes,
            lockedHeroes,
            tribes: state.availableTribes,
            globalRulesText: formatGlobalRulesBrief(state.seasonMechanics.globalRules),
          }),
        });
      }
      return;
    }

    if (ch.choiceType === 'GENERAL') {
      this.activeChoice = { ...ch, entityIds: [...ch.entityIds] };
      if (!this.announcedChoices.has(ch.id)) {
        this.announcedChoices.add(ch.id);
        const state = this.snapshot();
        if (state.seasonMechanics.activeChoice) {
          this.pushCoalescedEvent({
            kind: 'mechanic_choice',
            type: 'hearthstone.bg.mechanic_choice',
            trigger: 'debounce',
            senderKey: `hs_bg:${this.matchId}:mechanic_choice:t${Math.max(1, this.roundTurn)}`,
            deferred: true,
            tags: ['snapshot'],
            text: renderBgChoiceEvent(state),
          });
        }
      }
    }
  }

  private handlePowerLine(body: string): void {
    if (body === 'CREATE_GAME') {
      if (!this.matchId) this.matchId = `bg-${Date.now().toString(36)}`;
      this.curTarget = null;
      return;
    }

    const mGe = RE_GAME_ENTITY.exec(body);
    if (mGe) {
      this.gameEntityId = Number(mGe[1]);
      this.curTarget = { kind: 'game', id: this.gameEntityId };
      return;
    }

    const mPe = RE_PLAYER_ENTITY.exec(body);
    if (mPe) {
      const entityId = Number(mPe[1]);
      const playerId = Number(mPe[2]);
      const acct = mPe[3] ?? '';
      const isBob = /hi=0\s+lo=0/.test(acct);
      const existing = this.playersById.get(playerId);
      const name = existing?.name ?? '';
      const player: RawPlayer = {
        entityId,
        playerId,
        name: name || (isBob ? '鲍勃' : ''),
        isBob,
        tags: existing?.tags ?? {},
      };
      this.playersById.set(playerId, player);
      if (isBob) this.bobPlayerId = playerId;
      else if (this.localPlayerId === null) {
        this.localPlayerId = playerId;
        if (player.name) this.localPlayerName = player.name;
      }
      this.curTarget = { kind: 'player', id: playerId };
      return;
    }

    const mFullCreate = RE_FULL_CREATE.exec(body);
    if (mFullCreate) {
      const ref = mFullCreate[2] ? parseEntityRef(mFullCreate[2]) : null;
      const id = mFullCreate[1] ? Number(mFullCreate[1]) : (ref?.id ?? 0);
      if (id > 0) {
        const ent = this.ensureEntity(id, mFullCreate[3] || ref?.cardId || '', ref?.name || '');
        this.curTarget = { kind: 'entity', id: ent.id };
      }
      return;
    }

    const mFullUpd = RE_FULL_UPDATE.exec(body);
    if (mFullUpd) {
      const ref = parseEntityRef(mFullUpd[1]);
      if (ref?.id) {
        const ent = this.ensureEntity(ref.id, mFullUpd[2] || ref.cardId || '', ref.name || '');
        this.curTarget = { kind: 'entity', id: ent.id };
      }
      return;
    }

    const mShow = RE_SHOW.exec(body);
    if (mShow) {
      const ref = parseEntityRef(mShow[1]);
      if (ref?.id) {
        const ent = this.ensureEntity(ref.id, mShow[2] || ref.cardId || '', ref.name || '');
        this.curTarget = { kind: 'entity', id: ent.id };
      }
      return;
    }

    const mTagLine = RE_TAG_LINE.exec(body);
    if (mTagLine && this.curTarget) {
      this.applyTag(this.curTarget, mTagLine[1], mTagLine[2].trim());
      return;
    }

    if (RE_BLOCK_START.test(body)) {
      this.curTarget = null;
      if (/BlockType=ATTACK/.test(body) && this.phase === 'COMBAT' && !this.combatCapturedThisRound) {
        this.captureCombatOpponentBoard();
      }
      if (/BlockType=PLAY|BlockType=POWER/.test(body)) {
        this.initialSyncFinished = true;
      }
      return;
    }

    if (body.startsWith('BLOCK_END')) {
      this.curTarget = null;
      this.checkHeroLockedAndInitialSync();
      return;
    }

    const mTc = RE_TAG_CHANGE.exec(body);
    if (mTc) {
      this.curTarget = null;
      const rawRef = mTc[1];
      const tag = mTc[2];
      const val = mTc[3].trim();
      const ref = parseEntityRef(rawRef);
      if (rawRef === 'GameEntity' || ref?.id === this.gameEntityId) {
        this.applyGameTag(tag, val);
        return;
      }
      if (ref?.id) {
        const p = [...this.playersById.values()].find((x) => x.entityId === ref.id);
        if (p) {
          this.applyPlayerTag(p, tag, val);
        } else {
          const ent = this.ensureEntity(ref.id, ref.cardId ?? '', ref.name ?? '');
          this.applyEntityTag(ent, tag, val);
        }
        return;
      }
      // 玩家名形式：Entity=玩家名
      const pid = this.playerIdByName.get(rawRef);
      if (pid !== undefined) {
        const p = this.playersById.get(pid);
        if (p) this.applyPlayerTag(p, tag, val);
      } else if (!rawRef.startsWith('[') && !/^\d+$/.test(rawRef)) {
        // 实测 DebugPrintGame() 给 Bob 记的是旧名，而 TAG_CHANGE 用皮肤名（如「莉莉安·辛恩」）且不含战网 #tag
        const bob = this.getBobPlayer();
        const isBobAlias = Boolean(
          bob
          && rawRef !== this.localPlayerName
          && !rawRef.includes('#')
          && (tag === 'BACON_OLD_GOD_ATTACK' || tag === 'BACON_OLD_GOD_HEALTH'),
        );
        if (isBobAlias && bob) {
          this.playerIdByName.set(rawRef, bob.playerId);
          this.applyPlayerTag(bob, tag, val);
        } else {
          // 可能是还没在 Header 映射但已在 Player 实体出现过的本地玩家名
          const local = this.getLocalPlayer();
          if (local && !local.isBob && (!local.name || local.name === rawRef)) {
            local.name = rawRef;
            this.localPlayerName = rawRef;
            this.playerIdByName.set(rawRef, local.playerId);
            this.applyPlayerTag(local, tag, val);
          }
        }
      }
      return;
    }

    // 处理未命中 RE_TAG_CHANGE 的带实体行兜底
    const fallbackTag = splitLastTag(body);
    const entRaw = takeRefValue(body, 'Entity');
    if (fallbackTag && entRaw) {
      const ref = parseEntityRef(entRaw);
      if (ref?.id) {
        const ent = this.ensureEntity(ref.id, ref.cardId ?? '', ref.name ?? '');
        this.applyEntityTag(ent, fallbackTag.name, fallbackTag.value);
      }
    }
  }

  private ensureEntity(id: number, cardId = '', name = ''): RawEntity {
    let ent = this.entities.get(id);
    if (!ent) {
      ent = { id, cardId, name, tags: {} };
      this.entities.set(id, ent);
    } else {
      const cardChanged = Boolean(cardId && ent.cardId && ent.cardId !== cardId);
      if (cardChanged) {
        // CHANGE_ENTITY 等变身场景下，旧行仍携 entityName=旧名，换 CardID 时清空旧名以便重新查表
        ent.cardId = cardId;
        ent.name = '';
      } else if (cardId && !ent.cardId) {
        ent.cardId = cardId;
      }
      if (!cardChanged && name && !ent.name) {
        ent.name = name;
      }
    }
    return ent;
  }

  private applyTargetTag(target: { kind: 'game' | 'player' | 'entity'; id: number }, tag: string, val: string): void {
    if (target.kind === 'game') this.applyGameTag(tag, val);
    else if (target.kind === 'player') {
      const p = this.playersById.get(target.id);
      if (p) this.applyPlayerTag(p, tag, val);
    } else {
      const e = this.entities.get(target.id);
      if (e) this.applyEntityTag(e, tag, val);
    }
  }

  private applyTag(target: { kind: 'game' | 'player' | 'entity'; id: number }, tag: string, val: string): void {
    this.applyTargetTag(target, tag, val);
  }

  private applyGameTag(tag: string, val: string): void {
    const prev = this.gameTags[tag];
    this.gameTags[tag] = val;

    if (tag === 'TURN') {
      const gt = Number(val);
      const nextRound = bgRoundFromGameTurn(gt);
      if (nextRound > 0 && nextRound !== this.roundTurn) {
        this.roundTurn = nextRound;
        if (nextRound > 1 && !this.seenInitialChoice && !this.heroLocked) {
          this.skippedHeroSelect = true;
        }
      }
      return;
    }

    if (tag === 'BOARD_VISUAL_STATE') {
      if (val === '2' && prev !== '2') {
        // 进入战斗阶段
        this.phase = 'COMBAT';
        this.activeChoice = null;
        this.combatCapturedThisRound = false;
        this.combatRoundTurn = this.roundTurn;
        this.currentCombatOppEntityId = null;
        this.currentCombatOppPlayerId = null;
        this.currentCombatOppLobbyName = '';
        this.currentCombatOppName = '';
        this.currentCombatOppTier = undefined;
        this.currentCombatOppHealth = undefined;
        this.currentCombatOppOldGod = null;
        const hero = this.getLocalHeroEntity();
        this.hpBeforeCombat = hero ? this.entityTotalHp(hero) : 0;
        this.refreshNextOpponentFallbackForCombat();
      } else if (val === '1' && prev === '2') {
        // 战斗结束切回招募阶段
        this.settleCombatRound();
        this.phase = 'RECRUIT';
        this.emitRecruitEvent('debounce');
      } else if (val === '1' && this.phase === 'HERO_SELECT' && this.roundTurn >= 1) {
        this.phase = 'RECRUIT';
        this.emitRecruitEvent('debounce');
      }
      return;
    }

    if (tag === 'STEP') {
      if (val === 'MAIN_START' && this.phase === 'COMBAT' && !this.combatCapturedThisRound) {
        this.captureCombatOpponentBoard();
      }
      if (val === 'MAIN_ACTION' && this.phase === 'RECRUIT') {
        this.initialSyncFinished = true;
        this.emitRecruitEvent(this.announcedRecruitRounds.has(this.roundTurn) ? 'piggyback' : 'debounce');
      }
      if (val === 'MAIN_ACTION' && this.phase === 'HERO_SELECT' && this.roundTurn >= 1) {
        this.phase = 'RECRUIT';
        this.initialSyncFinished = true;
        this.emitRecruitEvent('debounce');
      }
      if (val === 'FINAL_GAMEOVER') {
        this.finalizeGameOver();
      }
      return;
    }

    if (tag === 'STATE' && val === 'COMPLETE') {
      this.gameComplete = true;
      this.finalizeGameOver();
    }

    if (tag === 'BACON_ALT_TAVERN_IN_PROGRESS' && val === '1' && this.roundTurn >= 9) {
      this.seenBlackMarketTurn9 = true;
    }
  }

  private applyPlayerTag(player: RawPlayer, tag: string, val: string): void {
    player.tags[tag] = val;
    if (!player.isBob) {
      if (this.localPlayerId === null) this.localPlayerId = player.playerId;
      if (player.name && !this.localPlayerName) this.localPlayerName = player.name;
    }

    if (!player.isBob && tag === 'HERO_ENTITY') {
      const heroId = Number(val);
      const ent = this.entities.get(heroId);
      if (ent && ent.cardId && !BOB_OR_PLACEHOLDER_HERO_RE.test(ent.cardId)) {
        this.heroLocked = true;
        if (this.phase === 'HERO_SELECT' && this.roundTurn >= 1) {
          this.phase = 'RECRUIT';
        }
      }
    }

    if (player.isBob && tag === 'HERO_ENTITY' && this.phase === 'COMBAT') {
      const heroEnt = this.entities.get(Number(val));
      if (heroEnt && !BOB_OR_PLACEHOLDER_HERO_RE.test(heroEnt.cardId)) {
        this.recordCombatOpponentHero(heroEnt);
      }
    }

    if (!player.isBob && (tag === 'RESOURCES' || tag === 'RESOURCES_USED' || tag === 'TEMP_RESOURCES' || tag === 'PLAYER_TECH_LEVEL')) {
      if (this.phase === 'RECRUIT' && this.roundTurn >= 1 && this.gameTags.STEP === 'MAIN_ACTION') {
        this.emitRecruitEvent('piggyback');
      }
    }

    if (player.isBob && (tag === 'BACON_OLD_GOD_ATTACK' || tag === 'BACON_OLD_GOD_HEALTH') && this.phase === 'COMBAT') {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        const cur = this.currentCombatOppOldGod ?? { atk: 0, hp: 0 };
        if (tag === 'BACON_OLD_GOD_ATTACK') cur.atk = n;
        else cur.hp = n;
        this.currentCombatOppOldGod = cur;
      }
    }

    if (!player.isBob && tag === 'PLAYSTATE' && (val === 'LOST' || val === 'WON' || val === 'TIED')) {
      this.localPlayResult = val;
      if (val === 'WON') {
        this.lastKnownPlace = 1;
        this.finalizeGameOver();
      } else {
        // 实测 Power.log 会先写 PLAYSTATE=LOST，16ms 后才写最终 PLAYER_LEADERBOARD_PLACE=2；
        // 此处先挂起结算，等名次行或 FINAL_GAMEOVER / STATE=COMPLETE 再收尾。
        this.pendingGameOver = true;
        this.phase = 'GAME_OVER';
      }
    }
  }

  private applyEntityTag(ent: RawEntity, tag: string, val: string): void {
    const prevZone = ent.tags.ZONE;
    const prevCompleted = ent.tags.QUEST_COMPLETED;
    ent.tags[tag] = val;
    if (ent.cardId === 'BG34_BlackMarket' && tag === 'BACON_ALT_TAVERN_IN_PROGRESS' && val === '1' && this.roundTurn >= 9) {
      this.seenBlackMarketTurn9 = true;
    }

    const subsetTribe = val === '1' ? BACON_SUBSET_TO_TRIBE[tag] : undefined;
    if (
      subsetTribe
      && this.observedTribes.size < 5
      && ent.tags.CARDRACE !== 'ALL'
      && ent.tags.BACON_TIMEWARPED !== '1'
      && (ent.tags.CARDTYPE === 'HERO' || ent.tags.CARDTYPE === 'MINION' || !ent.tags.CARDTYPE)
    ) {
      this.observedTribes.add(subsetTribe);
    }

    if (tag === 'PLAYER_LEADERBOARD_PLACE') {
      const localHero = this.getLocalHeroEntity();
      if (localHero && localHero.id === ent.id) {
        const place = Number(val);
        if (Number.isFinite(place) && place > 0) {
          this.lastKnownPlace = place;
          if (this.pendingGameOver && !this.announcedEnd && (this.localPlayResult !== 'LOST' || place > 1)) {
            this.finalizeGameOver();
          }
        }
      }
    }

    if (tag === 'BACON_COMBAT_PHASE_HERO' && val === '1' && this.phase === 'COMBAT') {
      if (!BOB_OR_PLACEHOLDER_HERO_RE.test(ent.cardId)) {
        this.recordCombatOpponentHero(ent);
      }
    }

    // 招募期商店冻结 / 随从买卖变动触发同回合 piggyback 覆盖
    if (this.phase === 'RECRUIT' && this.roundTurn >= 1 && this.gameTags.STEP === 'MAIN_ACTION') {
      const isBoardOrHandOrShop = ent.tags.ZONE === 'PLAY' || ent.tags.ZONE === 'HAND' || prevZone === 'PLAY' || prevZone === 'HAND';
      if (isBoardOrHandOrShop && (tag === 'ZONE' || tag === 'ZONE_POSITION' || tag === 'FROZEN')) {
        this.emitRecruitEvent('piggyback');
      }
    }

    // 机制里程碑（由 bg_season_rules.json 声明式驱动）
    const matchedRule = this.matchPersonalSlotRule(ent);
    if (matchedRule) {
      const doneTag = matchedRule.doneTag;
      const becameDoneByTag = Boolean(doneTag && tag === doneTag && val === '1' && prevCompleted !== '1');
      const becameDoneByZone = Boolean(matchedRule.milestoneOnZone && tag === 'ZONE' && val === matchedRule.milestoneOnZone && prevZone !== matchedRule.milestoneOnZone);
      if (becameDoneByTag || becameDoneByZone) {
        this.maybeEmitMilestone(ent);
      }
    }
  }

  private checkHeroLockedAndInitialSync(): void {
    const local = this.getLocalPlayer();
    if (local) {
      const heroId = numTag(local.tags, 'HERO_ENTITY', 0);
      const hero = heroId ? this.entities.get(heroId) : undefined;
      if (hero && hero.cardId && !BOB_OR_PLACEHOLDER_HERO_RE.test(hero.cardId)) {
        this.heroLocked = true;
      }
    }
  }

  private getLocalPlayer(): RawPlayer | undefined {
    if (this.localPlayerId !== null) return this.playersById.get(this.localPlayerId);
    for (const p of this.playersById.values()) {
      if (!p.isBob) return p;
    }
    return undefined;
  }

  private getBobPlayer(): RawPlayer | undefined {
    if (this.bobPlayerId !== null) return this.playersById.get(this.bobPlayerId);
    for (const p of this.playersById.values()) {
      if (p.isBob) return p;
    }
    return undefined;
  }

  private getLocalHeroEntity(): RawEntity | null {
    const local = this.getLocalPlayer();
    if (!local) return null;
    const heroId = numTag(local.tags, 'HERO_ENTITY', 0);
    if (heroId > 0) {
      const byTag = this.entities.get(heroId);
      if (byTag && !BOB_OR_PLACEHOLDER_HERO_RE.test(byTag.cardId)) return byTag;
    }
    const localPid = String(local.playerId);
    for (const e of this.entities.values()) {
      if (
        e.tags.CONTROLLER === localPid
        && e.tags.ZONE === 'PLAY'
        && e.tags.CARDTYPE === 'HERO'
        && e.cardId
        && !BOB_OR_PLACEHOLDER_HERO_RE.test(e.cardId)
      ) {
        return e;
      }
    }
    return null;
  }

  private resolveEntityName(id: number): string {
    const ent = this.entities.get(id);
    if (!ent) return '';
    if (ent.name) return ent.name;
    if (ent.cardId) return lookupBgOrShared(ent.cardId)?.name ?? '';
    return '';
  }

  private entityTotalHp(ent: RawEntity): number {
    const hp = Math.max(0, numTag(ent.tags, 'HEALTH', 0) - numTag(ent.tags, 'DAMAGE', 0));
    const armor = Math.max(0, numTag(ent.tags, 'ARMOR', 0));
    return hp + armor;
  }

  private refreshNextOpponentFallbackForCombat(): void {
    const local = this.getLocalPlayer();
    const localHero = this.getLocalHeroEntity();
    const nextPid = numTag(local?.tags ?? {}, 'NEXT_OPPONENT_PLAYER_ID', 0)
      || numTag(localHero?.tags ?? {}, 'NEXT_OPPONENT_PLAYER_ID', 0);
    if (nextPid > 0) {
      const oppHero = this.findLobbyHeroByPlayerId(nextPid);
      if (oppHero) {
        this.currentCombatOppEntityId = oppHero.id;
        this.currentCombatOppPlayerId = nextPid;
        const lobbyName = this.resolveEntityName(oppHero.id) || oppHero.cardId;
        this.currentCombatOppLobbyName = lobbyName;
        this.currentCombatOppName = lobbyName;
        this.currentCombatOppTier = numTag(oppHero.tags, 'PLAYER_TECH_LEVEL', 0) || undefined;
        this.currentCombatOppHealth = this.entityTotalHp(oppHero);
      }
    }
  }

  private recordCombatOpponentHero(heroEnt: RawEntity): void {
    const pId = numTag(heroEnt.tags, 'PLAYER_ID', 0) || this.currentCombatOppPlayerId || 0;
    const lobbyHero = pId > 0 ? this.findLobbyHeroByPlayerId(pId) : undefined;
    const lobbyName = lobbyHero ? this.resolveEntityName(lobbyHero.id) : '';
    if (pId > 0) this.currentCombatOppPlayerId = pId;
    if (lobbyName) this.currentCombatOppLobbyName = lobbyName;
    const resolved = this.resolveEntityName(heroEnt.id)
      || lobbyName
      || heroEnt.cardId
      || '未知对手';
    const isNewOppEntity = this.currentCombatOppEntityId !== heroEnt.id;
    if (isNewOppEntity) {
      this.currentCombatOppEntityId = heroEnt.id;
      const combatHp = this.entityTotalHp(heroEnt);
      const lobbyHp = lobbyHero ? this.entityTotalHp(lobbyHero) : 0;
      this.currentCombatOppHealth = combatHp || lobbyHp || this.currentCombatOppHealth;
    }
    this.currentCombatOppName = resolved;
    this.currentCombatOppTier = numTag(heroEnt.tags, 'PLAYER_TECH_LEVEL', 0)
      || (lobbyHero ? numTag(lobbyHero.tags, 'PLAYER_TECH_LEVEL', 0) : 0)
      || this.currentCombatOppTier
      || undefined;
  }

  private findLobbyHeroByPlayerId(lobbyPlayerId: number): RawEntity | undefined {
    const want = String(lobbyPlayerId);
    for (const e of this.entities.values()) {
      if (e.tags.CARDTYPE === 'HERO' && e.tags.PLAYER_ID === want && !BOB_OR_PLACEHOLDER_HERO_RE.test(e.cardId)) {
        return e;
      }
    }
    return undefined;
  }

  private buildMinionList(controllerPid: string): BgMinion[] {
    const list: BgMinion[] = [];
    for (const e of this.entities.values()) {
      if (e.tags.CONTROLLER !== controllerPid) continue;
      if (e.tags.ZONE !== 'PLAY') continue;
      if (e.tags.CARDTYPE !== 'MINION') continue;
      const catalog = e.cardId ? lookupBgOrShared(e.cardId) : null;
      const name = e.name || catalog?.name || '未知随从';
      const keywords: string[] = [];
      for (const [tag, zh] of BG_KEYWORD_TAGS) {
        if (numTag(e.tags, tag, 0) > 0) keywords.push(zh);
      }
      const rawRace = e.tags.CARDRACE ?? '';
      const tribe = (rawRace && CARDRACE_TO_ZH[rawRace]) || catalog?.tribe || undefined;
      list.push({
        entityId: e.id,
        cardId: e.cardId,
        name,
        position: numTag(e.tags, 'ZONE_POSITION', 0),
        attack: numTag(e.tags, 'ATK', 0),
        health: Math.max(0, numTag(e.tags, 'HEALTH', 0) - numTag(e.tags, 'DAMAGE', 0)),
        tribe,
        keywords,
        isGolden: numTag(e.tags, 'PREMIUM', 0) > 0,
        summary: compactCardSummary(catalog?.text),
      });
    }
    list.sort((a, b) => a.position - b.position || a.entityId - b.entityId);
    return list;
  }

  /** 在战斗第一个攻击与亡语前截帧记录对手阵容。 */
  private captureCombatOpponentBoard(): void {
    const bob = this.getBobPlayer();
    if (!bob) return;
    const oppBoard = this.buildMinionList(String(bob.playerId));
    if (!this.currentCombatOppName) {
      // 尝试从 PLAY 区寻找非鲍勃战斗英雄
      for (const e of this.entities.values()) {
        if (e.tags.CONTROLLER === String(bob.playerId) && e.tags.ZONE === 'PLAY' && e.tags.CARDTYPE === 'HERO' && !BOB_OR_PLACEHOLDER_HERO_RE.test(e.cardId)) {
          this.recordCombatOpponentHero(e);
          break;
        }
      }
    }
    if (!this.currentCombatOppName || oppBoard.length === 0) return;
    this.combatCapturedThisRound = true;
    const canonicalName = this.currentCombatOppLobbyName || this.currentCombatOppName;
    const prevKey = this.currentCombatOppPlayerId !== null
      ? Object.entries(this.opponentHistory).find(([, v]) => v.playerId === this.currentCombatOppPlayerId)?.[0]
      : undefined;
    const existing = this.opponentHistory[canonicalName] ?? (prevKey ? this.opponentHistory[prevKey] : undefined);
    const aliasSet = new Set<string>(existing?.aliases ?? []);
    if (this.currentCombatOppName && this.currentCombatOppName !== canonicalName) {
      aliasSet.add(this.currentCombatOppName);
    }
    if (prevKey && prevKey !== canonicalName) {
      aliasSet.add(prevKey);
      delete this.opponentHistory[prevKey];
    }
    this.opponentHistory[canonicalName] = {
      heroName: canonicalName,
      ...(this.currentCombatOppPlayerId !== null ? { playerId: this.currentCombatOppPlayerId } : {}),
      ...(aliasSet.size > 0 ? { aliases: [...aliasSet] } : {}),
      ...(this.currentCombatOppOldGod ? { oldGodStats: { ...this.currentCombatOppOldGod } } : {}),
      lastMetTurn: this.combatRoundTurn > 0 ? this.combatRoundTurn : this.roundTurn,
      tavernTier: this.currentCombatOppTier,
      health: this.currentCombatOppHealth,
      board: oppBoard,
    };
  }

  private settleCombatRound(): void {
    if (!this.combatCapturedThisRound) {
      this.captureCombatOpponentBoard();
    }
    const round = this.combatRoundTurn > 0
      ? this.combatRoundTurn
      : (this.roundTurn > 1 ? this.roundTurn - 1 : Math.max(1, this.roundTurn));
    this.combatRoundTurn = 0;
    if (this.announcedCombatRounds.has(round)) return;
    this.announcedCombatRounds.add(round);

    const hero = this.getLocalHeroEntity();
    const hpAfter = hero ? this.entityTotalHp(hero) : this.hpBeforeCombat;
    let damageTaken = Math.max(0, this.hpBeforeCombat - hpAfter);
    if (damageTaken === 0 && this.localPlayResult === 'LOST') {
      const lastDmg = numTag(this.getLocalPlayer()?.tags ?? {}, 'DAMAGE_DEALT_TO_HERO_LAST_TURN', 0);
      if (lastDmg > 0) damageTaken = lastDmg;
    }
    const canonicalName = this.currentCombatOppLobbyName || this.currentCombatOppName;
    const oppSnap = (canonicalName ? this.opponentHistory[canonicalName] : undefined)
      ?? (this.currentCombatOppName ? this.opponentHistory[this.currentCombatOppName] : undefined);
    if (oppSnap && this.currentCombatOppOldGod) {
      oppSnap.oldGodStats = { ...this.currentCombatOppOldGod };
    }
    const oppBefore = this.currentCombatOppHealth;
    let oppAfter = oppBefore;
    const trackedEnt = this.currentCombatOppEntityId !== null
      ? this.entities.get(this.currentCombatOppEntityId)
      : undefined;
    if (trackedEnt) {
      oppAfter = this.entityTotalHp(trackedEnt);
    } else if (canonicalName || this.currentCombatOppName) {
      for (const e of this.entities.values()) {
        const ename = e.name || lookupBgOrShared(e.cardId)?.name || '';
        if (e.tags.CARDTYPE === 'HERO' && !BOB_OR_PLACEHOLDER_HERO_RE.test(e.cardId) && (ename === canonicalName || ename === this.currentCombatOppName)) {
          oppAfter = this.entityTotalHp(e);
          break;
        }
      }
    }
    const oppDamage = oppBefore !== undefined && oppAfter !== undefined ? Math.max(0, oppBefore - oppAfter) : 0;
    const outcome = damageTaken > 0 || this.localPlayResult === 'LOST' ? '负' : oppDamage > 0 ? '胜' : '平或结果未知';
    const oppGod = this.currentCombatOppOldGod ?? oppSnap?.oldGodStats;
    const oppGodNote = oppGod && (oppGod.atk > 1 || oppGod.hp > 1) ? `（对手神明 ${oppGod.atk}/${oppGod.hp}）` : '';
    const oppBoardText = oppSnap && oppSnap.board.length
      ? oppSnap.board.map((m) => `${m.isGolden ? '金·' : ''}${m.name}(${m.attack}/${m.health}${m.keywords.length ? ' ' + m.keywords.join('/') : ''})`).join('、')
      : '未捕获到对手随从';

    this.pendingEvents.push({
      kind: 'combat',
      type: 'hearthstone.bg.combat',
      trigger: 'debounce',
      senderKey: `hs_bg:${this.matchId}:combat:t${round}`,
      text: `第 ${round} 回合战斗结束：${outcome}${damageTaken > 0 ? `（我方受 ${damageTaken} 点伤害，剩余血甲 ${hpAfter}）` : oppDamage > 0 ? `（对对手造成 ${oppDamage} 点伤害）` : ''}。对手「${this.currentCombatOppName || canonicalName || '未知对手'}」${oppGodNote}开战阵容：${oppBoardText}。`,
    });
  }

  private pushCoalescedEvent(ev: BgEngineEvent): void {
    const last = this.pendingEvents[this.pendingEvents.length - 1];
    if (ev.deferred && last && last.deferred && last.senderKey === ev.senderKey) {
      last.text = ev.text;
      if (ev.trigger === 'debounce') last.trigger = 'debounce';
      return;
    }
    this.pendingEvents.push(ev);
  }

  private emitRecruitEvent(trigger: 'debounce' | 'piggyback'): void {
    if (this.roundTurn <= 0 || this.isEnded()) return;
    this.announcedRecruitRounds.add(this.roundTurn);
    this.pushCoalescedEvent({
      kind: 'recruit',
      type: 'hearthstone.bg.recruit',
      trigger,
      senderKey: `hs_bg:${this.matchId}:recruit:t${this.roundTurn}`,
      round: this.roundTurn,
      deferred: true,
      tags: ['snapshot'],
      text: renderBgRecruitEvent(this.snapshot()),
    });
  }

  private matchPersonalSlotRule(ent: RawEntity): BgPersonalSlotRuleSpec | null {
    const localPid = this.getLocalPlayer()?.playerId;
    if (localPid === undefined || ent.tags.CONTROLLER !== String(localPid)) return null;
    if (ent.tags.ZONE === 'REMOVEDFROMGAME' || ent.tags.ZONE === 'GRAVEYARD') return null;

    const rules = getSeasonRules();
    const ct = ent.tags.CARDTYPE ?? '';
    const zone = ent.tags.ZONE ?? '';
    for (const rule of rules.personalSlotRules) {
      if (rule.matchCardIds?.length && !rule.matchCardIds.includes(ent.cardId)) continue;
      if (rule.matchCardTypes?.length && !rule.matchCardTypes.includes(ct)) continue;
      if (!rule.matchCardIds?.length && !rule.matchCardTypes?.length) continue;
      if (rule.matchCardIdPattern && !new RegExp(rule.matchCardIdPattern).test(ent.cardId)) continue;
      if (rule.excludeCardIdPattern && new RegExp(rule.excludeCardIdPattern).test(ent.cardId)) continue;
      if (rule.matchZones?.length && !rule.matchZones.includes(zone)) {
        if (!rule.requireSecretOrTag || numTag(ent.tags, rule.requireSecretOrTag, 0) <= 0) continue;
      }
      if (rule.requireSecretOrTag && zone !== 'SECRET' && numTag(ent.tags, rule.requireSecretOrTag, 0) <= 0) {
        continue;
      }
      return rule;
    }
    return null;
  }

  private renderPersonalSlotStatus(ent: RawEntity, rule: BgPersonalSlotRuleSpec): string {
    const total = rule.totalTag ? numTag(ent.tags, rule.totalTag, 0) : 0;
    const progress = rule.progressTag ? numTag(ent.tags, rule.progressTag, 0) : 0;
    const doneByTag = rule.doneTag ? numTag(ent.tags, rule.doneTag, 0) > 0 : false;
    const done = doneByTag || (total > 0 && progress >= total);
    if (ent.cardId === 'BG_OldGod') {
      const localTags = this.getLocalPlayer()?.tags ?? {};
      const ogAtk = numTag(localTags, 'BACON_OLD_GOD_ATTACK', 0);
      const ogHp = numTag(localTags, 'BACON_OLD_GOD_HEALTH', 0);
      const baseStatus = done && rule.doneStatus
        ? rule.doneStatus
        : total > 0
          ? `进度 ${progress}/${total}`
          : (rule.defaultStatus || '进行中');
      return (ogAtk > 0 || ogHp > 0) ? `身材 ${ogAtk}/${ogHp} · ${baseStatus}` : baseStatus;
    }
    if (done && rule.doneStatus) return rule.doneStatus;
    if (total > 0 && rule.statusTemplate) {
      return rule.statusTemplate
        .replace(/\{progress\}/g, String(progress))
        .replace(/\{total\}/g, String(total));
    }
    const inProg = (rule.inProgressTag && numTag(ent.tags, rule.inProgressTag, 0) > 0)
      || (ent.cardId === 'BG34_BlackMarket' && this.gameTags.BACON_ALT_TAVERN_IN_PROGRESS === '1');
    if (inProg && rule.inProgressTemplate) {
      if (ent.cardId === 'BG34_BlackMarket' && this.roundTurn >= 9) {
        this.seenBlackMarketTurn9 = true;
      }
      const entCoin = rule.coinTag ? numTag(ent.tags, rule.coinTag, -1) : -1;
      const localTags = this.getLocalPlayer()?.tags ?? {};
      const playerCoin = rule.coinTag ? numTag(localTags, rule.coinTag, 0) : 0;
      let coin: number;
      if (entCoin >= 0) {
        coin = entCoin;
      } else if (
        ent.cardId === 'BG34_BlackMarket'
        && (numTag(localTags, 'RESOURCES', 0) > 0 || numTag(localTags, 'RESOURCES_USED', 0) > 0)
      ) {
        // 实测 Player.BACON_ALT_TAVERN_COIN 是整局累计获取数，当前可用扭曲币是 RESOURCES + TEMP - USED。
        coin = Math.max(0, numTag(localTags, 'RESOURCES', 0) + numTag(localTags, 'TEMP_RESOURCES', 0) - numTag(localTags, 'RESOURCES_USED', 0));
      } else {
        coin = playerCoin;
      }
      return rule.inProgressTemplate.replace(/\{coin\}/g, String(coin));
    }
    if (ent.cardId === 'BG34_BlackMarket') {
      if (this.roundTurn > 9 || (this.roundTurn === 9 && this.seenBlackMarketTurn9)) {
        return '已结束';
      }
      if (this.roundTurn >= 1 && this.roundTurn < 6) {
        return `还剩 ${6 - this.roundTurn} 回合`;
      }
      if (this.roundTurn === 6) {
        return '还剩 3 回合';
      }
      if (this.roundTurn > 6 && this.roundTurn < 9) {
        return `还剩 ${9 - this.roundTurn} 回合`;
      }
      if (this.roundTurn === 9) {
        return '本回合开启';
      }
    }
    if (rule.inPlayStatus && ent.tags.ZONE === 'PLAY') {
      return rule.inPlayStatus;
    }
    if (rule.costTag) {
      const cost = numTag(ent.tags, rule.costTag, -1);
      if (cost >= 0 && rule.statusTemplate) {
        return rule.statusTemplate.replace(/\{cost\}/g, String(cost));
      }
    }
    if (rule.fallbackTag) {
      const fv = numTag(ent.tags, rule.fallbackTag, 0);
      if (fv > 0 && rule.fallbackTemplate) {
        return rule.fallbackTemplate.replace(/\{value\}/g, String(fv));
      }
    }
    if (rule.statusTemplate && !/\{(?:progress|total|cost|coin|value)\}/.test(rule.statusTemplate)) {
      return rule.statusTemplate;
    }
    return rule.defaultStatus || '已激活';
  }

  private isMilestoneReached(slot: BgSeasonMechanics['personalSlots'][number]): boolean {
    if (slot.category === 'QUEST_REWARD' || slot.category === 'TRINKET') return true;
    return /已完成|已装备|已解锁|已激活/.test(slot.statusText);
  }

  private maybeEmitMilestone(ent: RawEntity): void {
    const slotKey = `${ent.id}:${ent.cardId}`;
    if (this.announcedMilestones.has(slotKey)) return;
    this.announcedMilestones.add(slotKey);
    const catalog = ent.cardId ? lookupBgOrShared(ent.cardId) : null;
    const name = ent.name || catalog?.name || ent.cardId;
    const cleanedText = catalog?.text ? stripStaticCounter(catalog.text) : '';
    const summary = cleanedText ? `（${cleanedText}）` : '（本地卡库未收录词条）';
    this.pendingEvents.push({
      kind: 'mechanic_milestone',
      type: 'hearthstone.bg.mechanic_milestone',
      trigger: 'piggyback',
      senderKey: `hs_bg:${this.matchId}:mechanic_milestone:${ent.id}`,
      text: `赛季机制里程碑达成：「${name}」已激活/完成${summary}。`,
    });
  }

  private finalizeGameOver(): void {
    if (this.announcedEnd) return;
    if (this.combatRoundTurn > 0 && !this.announcedCombatRounds.has(this.combatRoundTurn)) {
      this.settleCombatRound();
    }
    this.phase = 'GAME_OVER';
    this.announcedEnd = true;
    this.pendingGameOver = false;
    const state = this.snapshot();
    const hero = this.getLocalHeroEntity();
    let place = this.lastKnownPlace
      ?? (hero ? numTag(hero.tags, 'PLAYER_LEADERBOARD_PLACE', 0) : 0);
    if (this.localPlayResult === 'WON') {
      place = 1;
    } else if (this.localPlayResult === 'LOST' && place === 1) {
      // 严禁把旧回合残留的第 1 名缓存当成落败后的最终排名
      place = 0;
    }
    const placeText = place > 0
      ? `第 ${place} 名`
      : (this.localPlayResult === 'LOST' ? '落败（名次待确认）' : '名次未知');
    const boardText = state.board.length
      ? state.board.map((m) => `${m.isGolden ? '金·' : ''}${m.name}(${m.attack}/${m.health})`).join('、')
      : '空场';
    this.pendingEvents.push({
      kind: 'end',
      type: 'hearthstone.bg.end',
      trigger: 'flush',
      senderKey: `hs_bg:${this.matchId}:end`,
      text: `酒馆战棋对局结束：最终排名 ${placeText}，共经历 ${state.turn} 回合。最终阵容：${boardText}。`,
    });
  }

  snapshot(): BgBoardState {
    const local = this.getLocalPlayer();
    const bob = this.getBobPlayer();
    const localPid = local ? String(local.playerId) : '';
    const bobPid = bob ? String(bob.playerId) : '';

    // 1. 可用种族池（优先 GameEntity / Player 的 BACON_SUBSET_*=1，其次开局大厅英雄实体采集的种族池）
    const tribeSet = new Set<string>();
    const scanTribes = (tags: Record<string, string>) => {
      for (const [tag, zh] of Object.entries(BACON_SUBSET_TO_TRIBE)) {
        if (tags[tag] === '1') tribeSet.add(zh);
      }
    };
    scanTribes(this.gameTags);
    if (local) scanTribes(local.tags);
    if (tribeSet.size === 0) {
      for (const t of this.observedTribes) tribeSet.add(t);
    }

    // 2. 己方英雄与技能
    const heroEnt = this.getLocalHeroEntity();
    let hero: BgBoardState['hero'] = null;
    if (heroEnt) {
      const hpEnt = localPid
        ? [...this.entities.values()].find((e) => e.tags.CONTROLLER === localPid && e.tags.ZONE === 'PLAY' && e.tags.CARDTYPE === 'HERO_POWER')
        : undefined;
      const heroCatalog = heroEnt.cardId ? lookupBgOrShared(heroEnt.cardId) : null;
      const hpCatalog = hpEnt?.cardId ? lookupBgOrShared(hpEnt.cardId) : null;
      const rawHpText = hpCatalog?.text || (hpCatalog ? '' : heroCatalog?.heroPowerText) || '';
      const heroPowerText = stripStaticCounter(rawHpText) || undefined;
      hero = {
        cardId: heroEnt.cardId,
        name: heroEnt.name || heroCatalog?.name || '未知英雄',
        heroPowerName: hpEnt?.name || hpCatalog?.name || heroCatalog?.heroPowerName || '英雄技能',
        heroPowerCost: hpEnt ? numTag(hpEnt.tags, 'COST', hpCatalog?.cost ?? heroCatalog?.heroPowerCost ?? 0) : (heroCatalog?.heroPowerCost ?? 0),
        ...(heroPowerText ? { heroPowerText } : {}),
        health: Math.max(0, numTag(heroEnt.tags, 'HEALTH', 0) - numTag(heroEnt.tags, 'DAMAGE', 0)),
        armor: Math.max(0, numTag(heroEnt.tags, 'ARMOR', 0)),
      };
    }

    // 3. 经济、酒馆等级与升本费
    const tier = Math.max(1, numTag(local?.tags ?? {}, 'PLAYER_TECH_LEVEL', 0) || numTag(heroEnt?.tags ?? {}, 'PLAYER_TECH_LEVEL', 1));
    const goldMax = Math.max(0, numTag(local?.tags ?? {}, 'RESOURCES', 0));
    const goldTemp = Math.max(0, numTag(local?.tags ?? {}, 'TEMP_RESOURCES', 0));
    const goldUsed = Math.max(0, numTag(local?.tags ?? {}, 'RESOURCES_USED', 0));
    const goldCurrent = Math.max(0, goldMax + goldTemp - goldUsed);
    const upgradeBtn = localPid
      ? [...this.entities.values()].find((e) => e.tags.CONTROLLER === localPid && e.tags.ZONE === 'PLAY' && TECH_UP_BUTTON_RE.test(e.cardId))
      : undefined;
    const upgradeCost = upgradeBtn ? numTag(upgradeBtn.tags, 'COST', 0) : 0;

    // 4. 己方场面与手牌
    const board = localPid ? this.buildMinionList(localPid) : [];
    const hand: BgCardItem[] = [];
    if (localPid) {
      for (const e of this.entities.values()) {
        if (e.tags.CONTROLLER !== localPid || e.tags.ZONE !== 'HAND') continue;
        if (e.tags.CARDTYPE === 'HERO') continue;
        const catalog = e.cardId ? lookupBgOrShared(e.cardId) : null;
        const isMinion = e.tags.CARDTYPE === 'MINION' || catalog?.rawType === 'MINION';
        const techTier = isMinion ? (numTag(e.tags, 'TECH_LEVEL', 0) || catalog?.tierOrCost || 0) : 0;
        hand.push({
          entityId: e.id,
          cardId: e.cardId,
          name: e.name || catalog?.name || '未知卡牌',
          cost: undefined,
          tier: techTier > 0 ? techTier : undefined,
          cardType: catalog?.cardType || e.tags.CARDTYPE || '卡牌',
          textMissing: e.cardId ? !catalog?.text : undefined,
          summary: compactCardSummary(catalog?.text),
        });
      }
      hand.sort((a, b) => a.entityId - b.entityId);
    }

    // 5. 鲍勃酒馆商店（仅招募期有意义）
    const shop: BgCardItem[] = [];
    let isFrozen = false;
    if (bobPid && this.phase === 'RECRUIT') {
      const shopEnts = [...this.entities.values()]
        .filter((e) => e.tags.CONTROLLER === bobPid && e.tags.ZONE === 'PLAY' && (e.tags.CARDTYPE === 'MINION' || e.tags.CARDTYPE === 'BATTLEGROUND_SPELL'))
        .sort((a, b) => numTag(a.tags, 'ZONE_POSITION', 0) - numTag(b.tags, 'ZONE_POSITION', 0) || a.id - b.id);
      for (const e of shopEnts) {
        if (numTag(e.tags, 'FROZEN', 0) > 0) isFrozen = true;
        const catalog = e.cardId ? lookupBgOrShared(e.cardId) : null;
        const isSpell = e.tags.CARDTYPE === 'BATTLEGROUND_SPELL';
        const techTier = numTag(e.tags, 'TECH_LEVEL', 0) || (!isSpell ? (catalog?.tierOrCost ?? 0) : 0);
        const rawAtk = numTag(e.tags, 'ATK', -1);
        const rawHp = numTag(e.tags, 'HEALTH', -1);
        const hasStats = !isSpell && (rawAtk >= 0 || rawHp > 0 || catalog?.attack !== undefined || catalog?.health !== undefined);
        const atkVal = rawAtk >= 0 ? rawAtk : (catalog?.attack ?? 0);
        const hpVal = rawHp >= 0
          ? Math.max(0, rawHp - numTag(e.tags, 'DAMAGE', 0))
          : (catalog?.health ?? 0);
        const statsSuffix = hasStats ? ` ${atkVal}/${hpVal}` : '';
        const overrideCost = numTag(e.tags, 'BACON_OVERRIDE_BG_COST', 0);
        let cost: number;
        if (isSpell) {
          cost = overrideCost > 0 ? overrideCost : numTag(e.tags, 'COST', catalog?.tierOrCost ?? 0);
        } else {
          const explicitCost = numTag(e.tags, 'COST', -1);
          cost = overrideCost > 0 ? overrideCost : explicitCost >= 0 ? explicitCost : 3;
        }
        shop.push({
          entityId: e.id,
          cardId: e.cardId,
          name: `${e.name || catalog?.name || '未知商品'}${statsSuffix}`,
          cost,
          tier: techTier > 0 ? techTier : undefined,
          cardType: isSpell ? '酒馆法术' : '随从',
          textMissing: e.cardId ? !catalog?.text : undefined,
          summary: compactCardSummary(catalog?.text),
        });
      }
    }

    // 6. 下轮对手
    let nextOpponent: BgBoardState['nextOpponent'] = null;
    const nextPid = numTag(local?.tags ?? {}, 'NEXT_OPPONENT_PLAYER_ID', 0)
      || numTag(heroEnt?.tags ?? {}, 'NEXT_OPPONENT_PLAYER_ID', 0);
    if (nextPid > 0) {
      const oppHero = this.findLobbyHeroByPlayerId(nextPid);
      if (oppHero) {
        const oppName = this.resolveEntityName(oppHero.id) || '未知对手';
        const met = Object.values(this.opponentHistory).find((v) => v.playerId === nextPid)
          ?? this.opponentHistory[oppName];
        nextOpponent = {
          cardId: oppHero.cardId,
          heroName: oppName,
          tavernTier: numTag(oppHero.tags, 'PLAYER_TECH_LEVEL', 0) || undefined,
          health: this.entityTotalHp(oppHero),
          lastMetTurn: met?.lastMetTurn,
        };
      }
    }

    // 7. 三类赛季机制槽位
    const seasonMechanics = this.buildSeasonMechanics(localPid);

    return {
      matchId: this.matchId,
      turn: this.roundTurn,
      phase: this.phase,
      availableTribes: [...tribeSet],
      hero,
      tavern: { tier, goldCurrent, goldMax, upgradeCost, isFrozen },
      board,
      hand,
      shop,
      nextOpponent,
      seasonMechanics,
      opponentHistory: this.exportOpponentHistory(),
    };
  }

  private buildSeasonMechanics(localPid: string): BgSeasonMechanics {
    const rules = getSeasonRules();

    // 1) 全局规则型（由 bg_season_rules.json globalRuleRules 声明式驱动）
    const globalRules: BgSeasonMechanics['globalRules'] = [];
    const seenGlobal = new Set<string>();
    for (const rule of rules.globalRuleRules) {
      const tagsOk = !rule.matchGameTags
        || Object.entries(rule.matchGameTags).every(([k, v]) => this.gameTags[k] === v);
      if (!tagsOk) continue;

      let matchedAnyEntity = false;
      for (const e of this.entities.values()) {
        if (!e.cardId) continue;
        if (rule.matchCardIds?.length && !rule.matchCardIds.includes(e.cardId)) continue;
        if (rule.matchCardTypes?.length && !rule.matchCardTypes.includes(e.tags.CARDTYPE ?? '')) continue;
        if (!rule.matchCardIds?.length && !rule.matchCardTypes?.length) continue;
        if (rule.matchZones?.length && e.tags.ZONE && !rule.matchZones.includes(e.tags.ZONE)) continue;
        matchedAnyEntity = true;
        if (seenGlobal.has(e.cardId)) continue;
        seenGlobal.add(e.cardId);
        const cat = lookupBgOrShared(e.cardId);
        const rawSummary = cat?.text || rule.defaultSummary || '';
        const summary = rawSummary ? stripStaticCounter(rawSummary) : '本地卡库未收录词条描述';
        globalRules.push({
          cardId: e.cardId,
          name: e.name || cat?.name || rule.defaultName || e.cardId,
          summary,
          textMissing: !(cat?.text || rule.defaultSummary),
        });
      }

      if (!matchedAnyEntity && rule.matchGameTags && rule.matchCardIds?.length) {
        const cardId = rule.matchCardIds[0];
        if (!seenGlobal.has(cardId)) {
          seenGlobal.add(cardId);
          const cat = lookupBgOrShared(cardId);
          const rawSummary = cat?.text || rule.defaultSummary || '';
          const summary = rawSummary ? stripStaticCounter(rawSummary) : '本地卡库未收录词条描述';
          globalRules.push({
            cardId,
            name: cat?.name || rule.defaultName || cardId,
            summary,
            textMissing: !(cat?.text || rule.defaultSummary),
          });
        }
      }
    }
    if (globalRules.length > 0) this.globalRulesCache = globalRules;

    // 1b) 全局上古之神规则（Power.log: GameEntity.BACON_GLOBAL_OLD_GOD_DBID / SUMMON_REQ）
    const resolveOldGod = () => {
      let dbid = numTag(this.gameTags, 'BACON_GLOBAL_OLD_GOD_DBID', 0);
      if (!dbid && localPid) {
        for (const e of this.entities.values()) {
          if (e.cardId === 'BG_OldGod' && e.tags.CONTROLLER === localPid) {
            const evo = numTag(e.tags, 'BACON_EVOLUTION_CARD_ID', 0);
            if (evo > 0) { dbid = evo; break; }
          }
        }
      }
      return dbid > 0 ? lookupBgCardByDbfId(dbid) : null;
    };
    const globalOldGod = resolveOldGod();
    const oldGodReq = numTag(this.gameTags, 'BACON_GLOBAL_OLD_GOD_SUMMON_REQ', 0);
    if (globalOldGod && !seenGlobal.has(globalOldGod.cardId)) {
      seenGlobal.add(globalOldGod.cardId);
      const godText = globalOldGod.text ? stripStaticCounter(globalOldGod.text) : '';
      const reqSuffix = oldGodReq > 0 ? `（战斗中死亡 ${oldGodReq} 个友方畸变怪唤醒）` : '';
      globalRules.push({
        cardId: globalOldGod.cardId,
        name: `全局神明·${globalOldGod.name}`,
        summary: godText ? `本局全员共享神明「${globalOldGod.name}」：${godText}${reqSuffix}` : `本局全员共享神明「${globalOldGod.name}」${reqSuffix}`,
        textMissing: !godText,
      });
    }

    // 2) 个人槽位与进度型（由 bg_season_rules.json personalSlotRules 声明式驱动）
    const personalSlots: BgSeasonMechanics['personalSlots'] = [];
    if (localPid) {
      for (const e of this.entities.values()) {
        const rule = this.matchPersonalSlotRule(e);
        if (!rule) continue;
        const cat = e.cardId ? lookupBgOrShared(e.cardId) : null;
        let name = e.name || cat?.name || e.cardId;
        let rawSummary = cat?.text ? stripStaticCounter(cat.text) : '';
        let textMissing = !cat?.text;
        if (e.cardId === 'BG_OldGod' && globalOldGod) {
          name = `秘密神明·${globalOldGod.name}`;
          if (globalOldGod.text) {
            rawSummary = stripStaticCounter(globalOldGod.text);
            textMissing = false;
          }
        }
        personalSlots.push({
          slotId: String(e.id),
          category: rule.category,
          cardId: e.cardId,
          name,
          statusText: this.renderPersonalSlotStatus(e, rule),
          summary: rawSummary || undefined,
          textMissing,
        });
      }
      const localTags = this.getLocalPlayer()?.tags ?? {};
      const bgAtk = numTag(localTags, 'BACON_BLOODGEMBUFFATKVALUE', 0);
      const bgHp = numTag(localTags, 'BACON_BLOODGEMBUFFHEALTHVALUE', 0);
      if (bgAtk > 0 || bgHp > 0) {
        personalSlots.push({
          slotId: 'bloodgem-buff',
          category: 'OTHER',
          cardId: 'BACON_BLOODGEMBUFF',
          name: '鲜血宝石全局加成',
          statusText: `+${1 + bgAtk}/+${1 + bgHp}`,
        });
      }
    }

    // 3) 关键抉择型（由 bg_season_rules.json choiceSourceRules 声明式驱动）
    let activeChoice: BgSeasonMechanics['activeChoice'] = null;
    const effectiveChoice = this.activeChoice ?? (this.curChoice?.choiceType === 'GENERAL' ? this.curChoice : null);
    if (effectiveChoice && effectiveChoice.entityIds.length > 0) {
      const ch = effectiveChoice;
      const sourceEnt = ch.sourceCardId ? lookupBgOrShared(ch.sourceCardId) : null;
      const sourceRawType = sourceEnt?.rawType ?? '';
      const optionTypes = new Set(ch.entityIds.map((id) => this.entities.get(id)?.tags.CARDTYPE ?? ''));

      let matchedChoiceRule: BgChoiceSourceRuleSpec | null = null;
      for (const cr of rules.choiceSourceRules) {
        const bySrcId = Boolean(cr.matchSourceCardIdPattern && new RegExp(cr.matchSourceCardIdPattern).test(ch.sourceCardId));
        const bySrcType = Boolean(cr.matchSourceTypes?.length && sourceRawType && cr.matchSourceTypes.includes(sourceRawType));
        const byOptType = Boolean(cr.matchOptionCardTypes?.length && cr.matchOptionCardTypes.some((t) => optionTypes.has(t)));
        if (bySrcId || bySrcType || byOptType) {
          matchedChoiceRule = cr;
          break;
        }
      }

      const fallbackTriple = TRIPLE_CHOICE_SOURCE_RE.test(ch.sourceCardId);
      const fallbackMech = MECHANIC_CHOICE_SOURCE_RE.test(ch.sourceCardId)
        || [...optionTypes].some((t) => BG_MECHANIC_CARD_TYPES.has(t));
      const choiceType: NonNullable<BgSeasonMechanics['activeChoice']>['choiceType'] =
        matchedChoiceRule?.choiceType ?? (fallbackTriple ? 'TRIPLE_DISCOVER' : fallbackMech ? 'MECHANIC_CHOICE' : 'OTHER');
      const title = ch.sourceName
        ? (matchedChoiceRule?.titleTemplate
            ? matchedChoiceRule.titleTemplate.replace(/\{sourceName\}/g, ch.sourceName)
            : (choiceType === 'TRIPLE_DISCOVER' ? '三连发现' : `${ch.sourceName}抉择`))
        : (matchedChoiceRule?.title ?? (choiceType === 'TRIPLE_DISCOVER' ? '三连发现' : '关键抉择'));

      activeChoice = {
        choiceId: ch.id,
        choiceType,
        title,
        options: ch.entityIds.map((id) => {
          const ent = this.entities.get(id);
          const cardId = ent?.cardId ?? '';
          const cat = cardId ? lookupBgOrShared(cardId) : null;
          const rawType = ent?.tags.CARDTYPE || cat?.rawType || '';
          const isTrinket = rawType === 'BATTLEGROUND_TRINKET';
          const overrideCost = ent ? numTag(ent.tags, 'BACON_OVERRIDE_BG_COST', 0) : 0;
          const altCurrency = ent ? numTag(ent.tags, 'CARD_ALTERNATE_COST', 0) : 0;
          const explicitCost = ent ? numTag(ent.tags, 'COST', -1) : -1;
          const cost = overrideCost > 0
            ? overrideCost
            : (isTrinket || altCurrency > 0)
              ? (explicitCost >= 0 ? explicitCost : cat?.tierOrCost)
              : undefined;
          const isMinion = rawType === 'MINION';
          const techTier = isMinion ? ((ent ? numTag(ent.tags, 'TECH_LEVEL', 0) : 0) || cat?.tierOrCost || 0) : 0;
          const cleanedSummary = cat?.text ? stripStaticCounter(cat.text) : '';
          return {
            cardId,
            name: ent?.name || cat?.name || cardId || `实体#${id}`,
            cost,
            tier: techTier > 0 ? techTier : undefined,
            summary: cleanedSummary || '本地卡库未收录词条描述',
            textMissing: !cat?.text,
          };
        }),
      };
    }

    return {
      globalRules: globalRules.length ? globalRules : this.globalRulesCache,
      personalSlots,
      activeChoice,
    };
  }
}

function stripStaticCounter(text: string): string {
  const s = text
    .replace(/[（(]\s*还剩\s*\d+\s*[回合个张次]+[！!]?\s*[）)]/g, '')
    .trim();
  if (/0个友方畸变怪|的\d{5,}/.test(s) && /畸变/.test(s)) {
    return '战斗中友方畸变怪死亡累积进度后唤醒畸变体';
  }
  return s.replace(/的\d{5,}/g, '的随从');
}

function compactCardSummary(rawText?: string, maxLen = 40): string | undefined {
  if (!rawText) return undefined;
  const s = stripStaticCounter(rawText).replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  // 纯关键词（如「嘲讽。」「圣盾。复生。」）已由 keywords 数组表达，跳过以免冗余
  const strippedKw = s.replace(/(?:嘲讽|圣盾|复生|剧毒|烈毒|超级风怒|风怒|磁力|潜行|圣洁|冻结|冲锋|突袭|[。，、；：.,;\s])/g, '');
  if (!strippedKw) return undefined;
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

export function coalesceBgDeferredEvents(events: BgEngineEvent[]): BgEngineEvent[] {
  if (events.length <= 1) return events;
  const out: BgEngineEvent[] = [];
  const deferredIdx = new Map<string, number>();
  for (const ev of events) {
    if (!ev.deferred) {
      out.push(ev);
      continue;
    }
    const key = ev.kind === 'recruit' ? '__recruit__' : ev.senderKey;
    const existing = deferredIdx.get(key);
    if (existing !== undefined) {
      const prev = out[existing];
      out[existing] = {
        ...ev,
        trigger: prev.trigger === 'debounce' || ev.trigger === 'debounce' ? 'debounce' : ev.trigger,
      };
    } else {
      deferredIdx.set(key, out.length);
      out.push({ ...ev });
    }
  }
  return out;
}

function formatGlobalRulesBrief(rules: BgSeasonMechanics['globalRules']): string {
  if (!rules.length) return '';
  const items = rules.map((r) => `${r.name}${r.textMissing ? '（词条未收录）' : `：${r.summary}`}`);
  return `本局全局规则：${items.join('；')}。`;
}

function formatMinionLine(m: BgMinion, includeSummary = false): string {
  const prefix = m.isGolden ? '金·' : '';
  const tribe = m.tribe ? `[${m.tribe}]` : '';
  const kw = m.keywords.length ? ` ${m.keywords.join('/')}` : '';
  const summary = includeSummary && m.summary ? `〔${m.summary}〕` : '';
  return `${m.position || '?'}.${prefix}${m.name}${tribe}(${m.attack}/${m.health}${kw})${summary}`;
}

export function renderBgBoard(state: BgBoardState, includeShop = true): string {
  const lines: string[] = [];
  const heroLine = state.hero
    ? `${state.hero.name}（血 ${state.hero.health}${state.hero.armor ? ` + 甲 ${state.hero.armor}` : ''}，技能「${state.hero.heroPowerName}」${state.hero.heroPowerCost}费${state.hero.heroPowerText ? `：${state.hero.heroPowerText}` : ''}）`
    : '英雄未锁定';
  const tribesLine = state.availableTribes.length >= 5
    ? `种族：${state.availableTribes.join('、')}`
    : state.availableTribes.length > 0
      ? `种族(仅已读出 ${state.availableTribes.length}/5，其余随对局补全)：${state.availableTribes.join('、')}`
      : '种族：待读取';
  lines.push(`酒馆战棋 第 ${state.turn} 回合（${bgPhaseNameZh(state.phase)}）· ${heroLine}`);
  lines.push(`酒馆 ${state.tavern.tier} 本 · 金币 ${state.tavern.goldCurrent}/${state.tavern.goldMax} · 升本需 ${state.tavern.upgradeCost} 币${state.tavern.isFrozen ? ' · 商店已冻结' : ''} · ${tribesLine}`);

  if (state.seasonMechanics.globalRules.length) {
    lines.push(`全局规则：${state.seasonMechanics.globalRules.map((r) => `${r.name}${r.textMissing ? '(未收录)' : `(${r.summary})`}`).join('；')}`);
  }
  if (state.seasonMechanics.personalSlots.length) {
    lines.push(`个人机制：${state.seasonMechanics.personalSlots.map((s) => `${s.name}[${s.statusText}]${s.textMissing ? '(词条未收录)' : s.summary ? `(${s.summary})` : ''}`).join('；')}`);
  }

  lines.push(`场面(${state.board.length}/7)：${state.board.length ? state.board.map((m) => formatMinionLine(m, true)).join(' | ') : '空场'}`);
  lines.push(`手牌(${state.hand.length}${state.hand.length ? '，均0币免费打出' : ''})：${state.hand.length ? state.hand.map((c) => `${c.name}${c.tier ? `(${c.tier}本)` : ''}${c.textMissing ? '[未收录]' : c.summary ? `〔${c.summary}〕` : ''}`).join('、') : '空'}`);

  if (includeShop) {
    lines.push(`商店(${state.shop.length})：${state.shop.length ? state.shop.map((c) => {
      const label = c.cardType === '酒馆法术' ? '酒馆法术' : (c.tier ? `${c.tier}本` : c.cardType);
      const sum = c.textMissing ? '(未收录)' : c.summary ? `〔${c.summary}〕` : '';
      return `${c.name}[${label}${c.cost !== undefined ? `·${c.cost}币` : ''}]${sum}`;
    }).join(' | ') : (state.phase === 'RECRUIT' ? '空' : '非招募阶段不可见')}`);
  }

  if (state.nextOpponent) {
    const metText = state.nextOpponent.lastMetTurn !== undefined
      ? `上次交手第 ${state.nextOpponent.lastMetTurn} 回合`
      : '本局尚未交手';
    const hpText = state.nextOpponent.health === 0
      ? '血甲 0·已阵亡幽灵'
      : `血甲 ${state.nextOpponent.health ?? '?'}`;
    lines.push(`下轮对手：${state.nextOpponent.heroName}（${state.nextOpponent.tavernTier ?? '?'}本，${hpText}，${metText}）`);
  }

  if (state.seasonMechanics.activeChoice) {
    const ch = state.seasonMechanics.activeChoice;
    lines.push(`当前弹窗「${ch.title}」：${ch.options.map((o, i) => `${i + 1}.${o.name}${o.textMissing ? '(词条未收录)' : `：${o.summary}`}`).join(' | ')}`);
  }

  return lines.join('\n');
}

export function renderBgRecruitEvent(state: BgBoardState): string {
  return renderBgBoard(state, true);
}

export function renderBgChoiceEvent(state: BgBoardState): string {
  const ch = state.seasonMechanics.activeChoice;
  if (!ch) return renderBgBoard(state, false);
  const opts = ch.options.map((o, i) => {
    const tag = o.cost !== undefined ? `(${o.cost}币)` : o.tier !== undefined ? `(${o.tier}本·免费选)` : '(免费选)';
    return `${i + 1}. ${o.name}${tag}：${o.textMissing ? '本地卡库未收录该词条描述' : o.summary}`;
  }).join('\n');
  return `酒馆战棋第 ${state.turn} 回合触发【${ch.title}】（当前剩余金币 ${state.tavern.goldCurrent}/${state.tavern.goldMax}，酒馆 ${state.tavern.tier} 本）：\n${opts}`;
}

export function renderBgOpponentHistory(state: BgBoardState, heroName?: string): string {
  const entries = Object.values(state.opponentHistory);
  if (heroName && heroName.trim()) {
    const q = heroName.trim().toLowerCase();
    const matched = entries.filter((e) =>
      e.heroName.toLowerCase().includes(q)
      || (e.aliases ?? []).some((a) => a.toLowerCase().includes(q)),
    );
    if (!matched.length) {
      return GUARDRAIL_TEXT.opponent_not_met;
    }
    return matched.map(formatOppHistoryLine).join('\n');
  }
  if (!entries.length) {
    return GUARDRAIL_TEXT.opponent_not_met;
  }
  entries.sort((a, b) => b.lastMetTurn - a.lastMetTurn);
  return entries.map(formatOppHistoryLine).join('\n');
}

function formatOppHistoryLine(opp: BgOpponentSnapshot): string {
  const board = opp.board.length ? opp.board.map((m) => formatMinionLine(m, false)).join(' | ') : '空场';
  const godNote = opp.oldGodStats && (opp.oldGodStats.atk > 1 || opp.oldGodStats.hp > 1)
    ? ` · 神明 ${opp.oldGodStats.atk}/${opp.oldGodStats.hp}`
    : '';
  return `${opp.heroName}（第 ${opp.lastMetTurn} 回合交战 · ${opp.tavernTier ?? '?'}本 · 血甲 ${opp.health ?? '?'}${godNote}）：${board}`;
}
