/**
 * 炉石陪打 · 传统对战本地学习与打法画像。
 *
 * 三类记录严格分开：
 *   1. 事实（facts）：每局从完整动作序列 + 当时可见局面推导，不含玩家名/账号/聊天全文。
 *   2. 建议（suggestions）：实际送达的扩展建议 + 真实播报（desktop-pet.self say）抽取出的结构化方案。
 *   3. 结果（results）：胜负/平局/认输/未知，只描述事实先后，不假设因果。
 *
 * 偏好与策略分开聚合；只从「学习启用后、从头观察到的完整新局」取样，
 * 绝不用旧 games.jsonl / last-game / 日记 / his-style 回灌历史。
 *
 * 本模块只做纯函数分类/聚合与一个独立本地原子存储 `join(dataDir, 'hearthstone-learning')/learning.json`。
 * 学习关闭、坏档、写失败都不得影响普通陪打。
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { cardName, cardNote } from './effects.ts';
import { lookupConstructedCard, searchCardCatalog } from './card-catalog.ts';
import type {
  ActionRecord, ActionSourceKind, DecisionState, GameSnapshot, VisibleHandCardState, VisibleMinionState,
} from './parser.ts';

export const LEARNING_SCHEMA_VERSION = 1;
export const LEARNING_TOOL_NAME = 'hearthstone_learning';

export type ChoiceCategory = 'mulligan' | 'trade_face' | 'resource';
export type LearningResultValue = 'won' | 'lost' | 'tied' | 'unknown';
export type EndedByValue = 'normal' | 'opponent_conceded' | 'self_conceded' | 'unknown';

export const LEARNING_DEFAULTS = {
  enabled: true,
  minGames: 5,
  minShare: 0.70,
  minStrategyGames: 10,
  keepGames: 200,
} as const;

export interface LearningSettings {
  enabled: boolean;
  minGames: number;
  minShare: number;
  minStrategyGames: number;
  keepGames: number;
}

export function normalizeLearningSettings(raw: Partial<LearningSettings> | undefined): LearningSettings {
  const minGames = Number.isFinite(raw?.minGames) ? Math.max(1, Math.floor(Number(raw?.minGames))) : LEARNING_DEFAULTS.minGames;
  const minShare = Number.isFinite(raw?.minShare) ? Math.min(1, Math.max(0, Number(raw?.minShare))) : LEARNING_DEFAULTS.minShare;
  const minStrategyGames = Number.isFinite(raw?.minStrategyGames) ? Math.max(1, Math.floor(Number(raw?.minStrategyGames))) : LEARNING_DEFAULTS.minStrategyGames;
  const keepGames = Number.isFinite(raw?.keepGames) ? Math.max(1, Math.floor(Number(raw?.keepGames))) : LEARNING_DEFAULTS.keepGames;
  return {
    enabled: raw?.enabled !== false,
    minGames,
    minShare,
    minStrategyGames,
    keepGames,
  };
}

/* ---------- 基础工具 ---------- */

export function shortHash(text: string, length = 16): string {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex').slice(0, length);
}

/** 稳定对局 id：只由日志内容指纹算出，不含玩家名。 */
export function computeGameId(seed: string): string {
  return `g-${shortHash(seed || 'empty-seed', 24)}`;
}

export function normalizeDimension(value: unknown): string {
  const s = typeof value === 'string' ? value.trim() : '';
  return s || 'unknown';
}

const clean = (s: string): string => s.replace(/[\s，,。.;；、:：()（）·【】\[\]]/g, '');

export function sameCardName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = clean(a ?? '');
  const y = clean(b ?? '');
  if (!x || !y) return false;
  if (x === y) return true;
  return x.length >= 2 && y.length >= 2 && (x.includes(y) || y.includes(x));
}

export function isCoinCardId(cardId: string | undefined | null): boolean {
  return /COIN|GAME_005/i.test(cardId ?? '');
}

/* ---------- 事实与结果模型 ---------- */

export interface VisibleState extends DecisionState {}

export interface FactAction {
  seq: number;
  turn: number;
  who: 'me' | 'opponent' | 'unknown';
  kind: ActionRecord['kind'];
  entityId?: number;
  cardId?: string;
  cardName?: string;
  targetEntityId?: number;
  targetCardId?: string;
  targetName?: string;
  targetKind?: 'hero' | 'minion' | 'other';
  cost?: number;
  atk?: number;
  health?: number;
  source?: ActionSourceKind;
  autoCast?: boolean;
  created?: boolean;
  creatorName?: string;
  logTime?: string;
  observedAt?: string;
  stateBefore?: VisibleState;
}

export interface OpeningCard {
  entityId: number;
  cardId: string;
  name: string;
  cost: number;
  kept: boolean | null;
  duplicate?: boolean;
  core?: boolean;
}

export interface StoredFact {
  gameId: string;
  schemaVersion: number;
  startedAt: string;
  endedAt: string;
  mode: string;
  versionKey: string;
  deckFingerprint: string;
  myClass: string;
  oppClass: string;
  localPlayerId: number | 'unknown';
  profileKey: string;
  eligible: boolean;
  excludedReason?: string;
  turns: number;
  first?: boolean;
  opening?: { first: boolean | null; cards: OpeningCard[] } | null;
  turnStates?: { turn: number; state: VisibleState }[];
  actions: FactAction[];
  recordedAt?: string;
}

export interface StoredResult {
  gameId: string;
  result: LearningResultValue;
  endedBy: EndedByValue;
  turns: number;
}

export interface AdvicePlan {
  kind: 'lethal' | 'danger' | 'trade' | 'develop' | 'hold' | 'idle' | 'unknown';
  cards: { name: string; cardId?: string; entityId?: number; ambiguous?: boolean; intent?: 'play' | 'hold' }[];
  actions: string[];
  /** 无法把留/打意图唯一分到每张牌（混合歧义）→ 对照 unknown、费用校验保守跳过。 */
  intentAmbiguous?: boolean;
  /** 播报里明确提到且当时可见场面确实存在的随从目标（实际卡名/实体/卡Id）；不匹配则丢弃。 */
  targetName?: string;
  targetEntityId?: number;
  targetCardId?: string;
  targetAmbiguous?: boolean;
}

export interface AdviceComparison {
  outcome: 'match' | 'partial' | 'different' | 'unknown';
  executed: { name: string; entityId?: number }[];
  unexecuted: { name: string }[];
  actual: { seq: number; turn: number; kind: string; cardName?: string; targetKind?: string; targetName?: string }[];
}

export interface StoredSuggestion {
  id: string;
  gameId: string;
  turn: number | null;
  source: 'extension' | 'speech';
  eventType?: string;
  plan: AdvicePlan;
  delivered: boolean;
  spoken: boolean;
  cursor?: number;
  ts?: string;
  spokenHash?: string;
  spokenCursor?: number;
  spokenTs?: string;
  associatedExtId?: string;
  /** delivered = 只证明扩展事件送达；spoken_before_action = 播报先于操作可用；late/unknown 不可用。 */
  association: 'delivered' | 'spoken_before_action' | 'late' | 'unknown';
  comparison?: AdviceComparison;
}

export interface RuleError {
  id: string;
  gameId: string;
  turn: number | null;
  source: 'extension' | 'speech';
  kind: 'insufficient_mana' | 'card_not_in_hand' | 'invalid_target';
  cardName?: string;
  cost?: number;
  mana?: number;
  detail: string;
}

export interface DecisionSample {
  category: ChoiceCategory;
  scenarioKey: string;
  choice: string;
  turn: number;
  seq: number;
}

export interface ScopeContext {
  profileKey: string;
  mode: string;
  deckFingerprint: string;
  myClass?: string;
  oppClass: string;
  versionKey: string;
}

export function scopeContextFromFact(fact: StoredFact): ScopeContext {
  return {
    // 新写事实用稳定本地用户键（不按座位）；旧存储里的 local:1/local:2 只做兼容读取。
    profileKey: normalizeDimension(fact.profileKey || 'unknown'),
    mode: normalizeDimension(fact.mode),
    deckFingerprint: normalizeDimension(fact.deckFingerprint),
    myClass: normalizeDimension(fact.myClass),
    oppClass: normalizeDimension(fact.oppClass),
    versionKey: normalizeDimension(fact.versionKey),
  };
}

export function scopeKeyOf(scope: ScopeContext): string {
  return [
    `user=${normalizeDimension(scope.profileKey)}`,
    `mode=${normalizeDimension(scope.mode)}`,
    `deck=${normalizeDimension(scope.deckFingerprint)}`,
    `my=${normalizeDimension(scope.myClass ?? 'unknown')}`,
    `opp=${normalizeDimension(scope.oppClass)}`,
    `ver=${normalizeDimension(scope.versionKey)}`,
  ].join('|');
}

export interface LearningData {
  schemaVersion: number;
  clearedAt?: string | null;
  /** 清空屏障：清空/局中清空时当前局与库内已见局都会持久记在这里，旧补报不复活。 */
  clearedIds: string[];
  /** 滚动淘汰/已见墓碑：被第 201 局淘汰的旧局 id，补报/回放不重新入库。 */
  retiredIds: string[];
  skippedIds: string[];
  excluded: string[];
  facts: StoredFact[];
  results: StoredResult[];
  suggestions: StoredSuggestion[];
  ruleErrors: RuleError[];
  derived?: DerivedState;
  updatedAt?: string;
}

export function emptyLearningData(): LearningData {
  return {
    schemaVersion: LEARNING_SCHEMA_VERSION,
    clearedAt: null,
    clearedIds: [],
    retiredIds: [],
    skippedIds: [],
    excluded: [],
    facts: [],
    results: [],
    suggestions: [],
    ruleErrors: [],
  };
}

/* ---------- 可信名称白名单 ---------- */

/** 只返回本地卡表可核实的规范卡名；未知 cardId/原始 entity.name/BattleTag 一律不返回。 */
export function trustedCardName(cardId?: string | null): string | undefined {
  if (!cardId) return undefined;
  const n = cardName(cardId);
  return n || undefined;
}

const cardTokenCache = new Map<string, { cardId: string; name: string } | null>();
export function resolveTrustedCardToken(raw: string): { cardId: string; name: string } | null {
  const token = String(raw ?? '').replace(/\s+/g, '').trim();
  if (!token) return null;
  if (cardTokenCache.has(token)) return cardTokenCache.get(token) ?? null;
  let found: { cardId: string; name: string } | null = null;
  const direct = /^[A-Za-z0-9_]+$/.test(token) ? lookupConstructedCard(token) : null;
  if (direct?.cardId && direct.name) found = { cardId: direct.cardId, name: direct.name };
  if (!found) {
    const hits = searchCardCatalog(token, 'constructed', null, 8);
    const exact = hits.find((e) => e.name === token || e.cardId === token)
      ?? hits.find((e) => e.name.replace(/\s+/g, '') === token);
    if (exact?.cardId && exact.name) found = { cardId: exact.cardId, name: exact.name };
  }
  cardTokenCache.set(token, found);
  return found;
}

/* ---------- 场景分类 ---------- */

export function costBucket(cost: number): string {
  if (cost <= 1) return '<=1';
  if (cost === 2) return '2';
  if (cost === 3) return '3';
  return '4+';
}

export function turnPhase(turn: number): string {
  if (turn <= 3) return 'early';
  if (turn <= 7) return 'mid';
  return 'late';
}

export function manaTier(mana: number): string {
  if (mana <= 2) return 'low';
  if (mana <= 5) return 'mid';
  return 'high';
}

export function boardAttackTier(atk: number): string {
  if (atk <= 0) return '0';
  if (atk <= 4) return '1-4';
  if (atk <= 9) return '5-9';
  return '10+';
}

/** 血量压力：danger = 对手场攻已够下回合打死；tense = 快被打死或残血；safe = 安全；未知不混算。 */
export function healthPressure(health: number, armor: number, enemyAttack: number): 'safe' | 'tense' | 'danger' | 'unknown' {
  if (![health, armor, enemyAttack].every((n) => Number.isFinite(n))) return 'unknown';
  if (health <= 0) return 'unknown';
  const eff = health + armor;
  if (enemyAttack >= eff) return 'danger';
  if (eff <= 10 || (enemyAttack > 0 && enemyAttack * 2 >= eff)) return 'tense';
  return 'safe';
}

function oppBoardAttack(board: readonly VisibleMinionState[] | undefined): number {
  return (board ?? []).reduce((sum, m) => sum + Math.max(0, Number(m.atk) || 0), 0);
}

export function mulliganScenarioKey(c: { first: boolean | null; cost: number; duplicate: boolean; core: boolean }): string {
  const first = c.first === null || c.first === undefined ? 'unknown' : c.first ? '1' : '0';
  return `first=${first}|cost=${costBucket(c.cost)}|dup=${c.duplicate ? 1 : 0}|core=${c.core ? 1 : 0}`;
}

export interface ScenarioStateInput {
  turn: number;
  myMana: number;
  myManaMax?: number;
  myHealth: number;
  myArmor: number;
  myHeroAttack?: number;
  myHeroCanAttack?: boolean;
  myHand?: VisibleHandCardState[];
  myBoard?: VisibleMinionState[];
  oppBoard?: VisibleMinionState[];
}

export function tradeFaceScenarioKey(state: ScenarioStateInput): string {
  const hp = healthPressure(state.myHealth, state.myArmor, oppBoardAttack(state.oppBoard));
  return [
    `phase=${turnPhase(state.turn)}`,
    `hp=${hp}`,
    `foeAtk=${boardAttackTier(oppBoardAttack(state.oppBoard))}`,
    `mana=${manaTier(state.myMana)}`,
  ].join('|');
}

export function resourceScenarioKey(state: ScenarioStateInput, resourceType: string): string {
  const hp = healthPressure(state.myHealth, state.myArmor, oppBoardAttack(state.oppBoard));
  return [
    `phase=${turnPhase(state.turn)}`,
    `hp=${hp}`,
    `foeAtk=${boardAttackTier(oppBoardAttack(state.oppBoard))}`,
    `mana=${manaTier(state.myMana)}`,
    `res=${resourceType}`,
  ].join('|');
}

/**
 * 资源牌白名单/判据（写清楚是为了可复核）：
 *   - coin：幸运币/活动币等加费硬币（cardId 命中 COIN/GAME_005）。
 *   - aoe：群伤/清场（卡面含「对所有随从/所有敌人/随机对…随从/群伤」等）。
 *   - removal：单解/控制（消灭、变形、沉默、冻结、造成伤害）。
 *   - heal：回血/护甲/吸血类回复。
 *   - draw：抽牌/发现/置入手牌（手牌资源）。
 *   - ramp：醒费/回费/减费/法力上限。
 * 仅作为「可操作的资源牌」判据，不代表牌一定该交。
 */
export function resourceTypesOf(card: { cardId?: string; name?: string; note?: string }): string[] {
  const cardId = card.cardId ?? '';
  if (isCoinCardId(cardId)) return ['coin'];
  // cardNote() 是真实紧凑摘要（如「伤害6」「冻结 伤害3」「伤害3群随机」「抽两张牌」「恢复所有生命值」
  // 「获得一个空的法力水晶」「奶2」）；同时兼容完整卡面摘要。
  const note = `${card.note ?? ''} ${cardNote(cardId) || ''}`.trim();
  if (!note) return [];
  // 随从/武器（摘要以「x/y」开头）只在有明确资源动作时才算（如战吼抽牌/回血），
  // 避免把水元素(冻结)/火元素(战吼伤害)这种纯站场身材误当解牌。
  const isBody = /^\s*\d+\s*\/\s*\d+/.test(note);
  if (isBody && !/奶\s*\d+|恢复[^。]*生命|回复[^。]*生命|抽[^。]*牌|抽\s*\d+|发现[^。]*牌|法力水晶|法力值消耗减少|消耗减少|临时法力|减[^。]*费/.test(note)) {
    return [];
  }
  const out: string[] = [];
  const isGroup = /伤害\s*\d+\s*点?\s*群|群随从|群随机|群伤|对所有(?:敌方)?随从|所有随从|对所有敌人|随机对[^。]*随从/.test(note);
  if (isGroup) out.push('aoe');
  // 单解/控制：任意点伤（含群伤）、冻结、消灭/摧毁/变形/沉默
  if (/伤害\s*\d+|造成\s*\d+\s*点?伤害|消灭|变形|沉默|冻结|摧毁/.test(note)) out.push('removal');
  if (/奶\s*\d+|恢复[^。]*生命|回复[^。]*生命|恢复所有生命|获得\s*\d+\s*点?护甲|生命值回复/.test(note)) out.push('heal');
  if (/抽[^。]*牌|抽\s*\d+|发现|置入[^。]*手牌|置入你的手牌/.test(note)) out.push('draw');
  if (/法力水晶|法力值消耗减少|消耗减少|临时法力|获得[^。]*法力|减[^。]*费/.test(note)) out.push('ramp');
  return out;
}

const RESOURCE_PRIORITY = ['aoe', 'removal', 'heal', 'draw', 'ramp', 'coin'];
export function primaryResourceType(card: { cardId?: string; name?: string; note?: string }): string | null {
  const types = resourceTypesOf(card);
  if (!types.length) return null;
  for (const t of RESOURCE_PRIORITY) if (types.includes(t)) return t;
  return types[0];
}

function stateAtTurn(actions: readonly FactAction[], turnStates: readonly { turn: number; state: VisibleState }[] | undefined, turn: number): VisibleState | null {
  // 优先取该回合我方第一条动作之前的可见局面（最接近决策起点，含起手/抽到的牌与场面）
  const mine = actions.find((a) => a.turn === turn && a.who === 'me' && a.stateBefore);
  if (mine?.stateBefore) return mine.stateBefore;
  const exact = turnStates?.find((t) => t.turn === turn);
  if (exact) return exact.state;
  const actionWith = actions.find((a) => a.turn === turn && a.stateBefore);
  return actionWith?.stateBefore ?? null;
}

function turnList(actions: readonly FactAction[], turnStates?: readonly { turn: number; state: VisibleState }[]): number[] {
  const set = new Set<number>();
  for (const t of turnStates ?? []) if (t.turn > 0) set.add(t.turn);
  for (const a of actions) if (a.turn > 0 && a.who === 'me') set.add(a.turn);
  return [...set].sort((a, b) => a - b);
}

/**
 * 从事实推导三类选择样本（纯函数，不改事实）。
 * 每类判据：
 *   1. mulligan：换牌窗口看到 INPUT 且起手实体事实可核；实际选择 = 换牌后仍在手=keep / 离开=toss。
 *   2. trade_face：我方当回合有可攻击者、对手场上有可攻击随从、且对手无嘲讽（无强制交换）；
 *      取当回合首个我方攻击目标：随从=clear / 英雄=face。
 *   3. resource：回合开始可见手牌里有付得起的资源牌（见 resourceTypesOf 白名单），排除衍生；
 *      实际选择 = 当回合主动打出同类资源牌=commit / 未打=hold。自动施放、衍生物不计。
 */
export function classifyDecisions(fact: StoredFact): DecisionSample[] {
  if (!fact.eligible) return [];
  const out: DecisionSample[] = [];
  const actions = fact.actions ?? [];

  // 1) 起手留换（硬币是后手补偿，不是可留换起手牌，防御性排除）
  if (fact.opening && Array.isArray(fact.opening.cards) && fact.opening.cards.length) {
    const openingCards = fact.opening.cards.filter((c) => !isCoinCardId(c.cardId));
    const counts = new Map<string, number>();
    for (const c of openingCards) counts.set(c.cardId, (counts.get(c.cardId) ?? 0) + 1);
    let seq = 0;
    for (const c of openingCards) {
      seq += 1;
      if (c.kept === null || c.kept === undefined) continue;
      const first = fact.opening.first === null || fact.opening.first === undefined ? null : fact.opening.first === true;
      const key = mulliganScenarioKey({
        first,
        cost: c.cost,
        duplicate: (counts.get(c.cardId) ?? 0) > 1 || c.duplicate === true,
        core: c.core === true,
      });
      out.push({ category: 'mulligan', scenarioKey: key, choice: c.kept ? 'keep' : 'toss', turn: 0, seq });
    }
  }

  // 2) 解场或打脸：必须以「首次攻击动作的 stateBefore」判定当时可见目标/嘲讽/我方回合；
  //    不能用更早出牌动作的快照（出牌后对手才有的嘲讽必须算强制交换，不算主动解场）。
  for (const turn of turnList(actions, fact.turnStates)) {
    const myAttacks = actions.filter((a) => a.who === 'me' && a.kind === 'attack' && a.turn === turn);
    if (!myAttacks.length) continue;
    const first = myAttacks
      .filter((a) => a.targetKind === 'hero' || a.targetKind === 'minion')
      .sort((a, b) => a.seq - b.seq)[0];
    if (!first) continue;
    const state = first.stateBefore ?? stateAtTurn(actions, fact.turnStates, turn);
    if (!state || !state.isMyTurn) continue;
    // 潜行随从不能被攻击；只剩潜行时打脸是唯一选择，不算主动解场/打脸偏好
    const oppMinions = (state.oppBoard ?? []).filter((m) => m && typeof m === 'object' && !m.stealth);
    if (!oppMinions.length) continue;
    // 攻击时对手有嘲讽：攻击被强制导向嘲讽/无法直接选脸，不计主动解场/打脸偏好
    if (oppMinions.some((m) => m.taunt)) continue;
    const myAttacker = (state.myBoard ?? []).some((m) => m && typeof m === 'object' && m.canAttack !== false && m.atk > 0)
      || (state.myHeroCanAttack === true && (state.myHeroAttack ?? 0) > 0);
    if (!myAttacker) continue;
    const choice = first.targetKind === 'hero' ? 'face' : 'clear';
    out.push({
      category: 'trade_face',
      scenarioKey: tradeFaceScenarioKey(state),
      choice,
      turn,
      seq: first.seq,
    });
  }

  // 3) 交资源或保留
  for (const turn of turnList(actions, fact.turnStates)) {
    const state = stateAtTurn(actions, fact.turnStates, turn);
    if (!state || !state.myHand?.length) continue;
    // 只统计我方回合（对手回合即使可见可操作牌也不产 hold 样本）；回合号对不上拒绝
    if (!state.isMyTurn) continue;
    if (state.turn !== turn) continue;
    // 硬币/已生成牌只要在手里也可能是可主动打出的资源牌，不按 created 排除（自动施放在出手动作上排除）。
    const hand = (state.myHand ?? []).filter((c) => c && typeof c === 'object').slice();
    const coins = hand.filter((c) => isCoinCardId(c.cardId) && c.cost <= 1).length;
    const budget = (Number(state.myMana) || 0) + coins;
    const affordable = hand
      .map((c) => ({ card: c, type: primaryResourceType({ cardId: c.cardId, name: c.name }) }))
      .filter((x): x is { card: VisibleHandCardState; type: string } => x.type !== null && x.card.cost <= budget);
    if (!affordable.length) continue;
    affordable.sort((a, b) => RESOURCE_PRIORITY.indexOf(a.type) - RESOURCE_PRIORITY.indexOf(b.type) || b.card.cost - a.card.cost || a.card.id - b.card.id);
    const pivot = affordable[0];
    const affordableTypes = new Set(affordable.map((x) => x.type));
    const affordableIds = new Set(affordable.map((x) => x.card.cardId).filter(Boolean));
    const myActivePlays = actions.filter((a) =>
      a.who === 'me' && a.turn === turn && (a.kind === 'play' || a.kind === 'weapon'));
    // 来源不明（缺失/unknown/非法 zone）的主动出牌无法判断是否交出资源牌 → 保守跳过该回合样本，不推定 hold
    const hasUnknownSourcePlay = myActivePlays.some((a) =>
      !a.autoCast && a.source !== 'player_hand' && a.source !== 'generated' && a.source !== 'auto_cast');
    if (hasUnknownSourcePlay) continue;
    const played = myActivePlays.filter((a) =>
      !a.autoCast && (a.source === 'player_hand' || a.source === 'generated'));
    const committed = played.some((a) => {
      if (a.cardId && affordableIds.has(a.cardId)) return true;
      if (affordable.some((x) => sameCardName(x.card.name, a.cardName))) return true;
      const t = primaryResourceType({ cardId: a.cardId, name: a.cardName });
      return t !== null && affordableTypes.has(t);
    });
    out.push({
      category: 'resource',
      scenarioKey: resourceScenarioKey(state, pivot.type),
      choice: committed ? 'commit' : 'hold',
      turn,
      seq: played[0]?.seq ?? (Math.max(0, ...actions.filter((a) => a.turn === turn).map((a) => a.seq)) + 1),
    });
  }

  return out;
}

/* ---------- 聚合（偏好 / 策略分开） ---------- */

export interface PreferenceStat {
  scopeKey: string;
  scope: ScopeContext;
  category: ChoiceCategory;
  scenarioKey: string;
  choice: string;
  games: number;
  totalGames: number;
  share: number;
  qualified: boolean;
}

export interface StrategyStat {
  scopeKey: string;
  scope: ScopeContext;
  category: ChoiceCategory;
  scenarioKey: string;
  route: string;
  games: number;
  wins: number;
  losses: number;
  ties: number;
  unknown: number;
  displayable: boolean;
}

export interface DerivedState {
  preferences: PreferenceStat[];
  strategies: StrategyStat[];
  eligibleGames: number;
  generatedAt: string;
}

export interface AggregateResult {
  preferences: PreferenceStat[];
  strategies: StrategyStat[];
  eligibleGames: number;
  /** 没有参与当前统计的排除/无效局数量。 */
  excludedGames: number;
}

function choiceLabel(category: ChoiceCategory, choice: string): string {
  if (category === 'mulligan') return choice === 'keep' ? '选择留牌' : '选择换掉';
  if (category === 'trade_face') return choice === 'clear' ? '先解场' : '先打脸';
  return choice === 'commit' ? '交出资源牌' : '保留资源牌';
}

export function choiceText(category: ChoiceCategory, choice: string): string {
  return choiceLabel(category, choice);
}

/** 从保留的事实 + 结果重新聚合。排除/不合法局不参与。 */
export function aggregateLearning(data: LearningData, settings: LearningSettings): AggregateResult {
  const ex = new Set<string>(Array.isArray(data.excluded) ? data.excluded : []);
  const results = new Map<string, StoredResult>();
  for (const r of data.results ?? []) if (r?.gameId) results.set(r.gameId, r);
  const seenFacts = new Set<string>();
  const facts: StoredFact[] = [];
  let excludedGames = 0;
  for (const f of data.facts ?? []) {
    if (!f?.gameId) continue;
    if (seenFacts.has(f.gameId)) continue;
    seenFacts.add(f.gameId);
    if (!f.eligible || f.schemaVersion !== LEARNING_SCHEMA_VERSION || ex.has(f.gameId)) {
      excludedGames += 1;
      continue;
    }
    facts.push(f);
  }

  // (scope|category|scenario) -> per-game choice (每局同类场景至多一次)
  const prefGames = new Map<string, { scopeKey: string; scope: ScopeContext; category: ChoiceCategory; scenarioKey: string; choiceGames: Map<string, Set<string>> }>();
  const stratGames = new Map<string, { scopeKey: string; scope: ScopeContext; category: ChoiceCategory; scenarioKey: string; route: string; games: Set<string>; wins: number; losses: number; ties: number; unknown: number }>();

  for (const fact of facts) {
    const scope = scopeContextFromFact(fact);
    const scopeKey = scopeKeyOf(scope);
    const decisions = classifyDecisions(fact);
    const perKey = new Map<string, DecisionSample>();
    decisions.sort((a, b) => a.turn - b.turn || a.seq - b.seq);
    for (const d of decisions) {
      const k = `${scopeKey}|${d.category}|${d.scenarioKey}`;
      if (perKey.has(k)) continue; // 每局同类场景只取确定性第一条
      perKey.set(k, d);
    }
    for (const [k, d] of perKey) {
      let pg = prefGames.get(k);
      if (!pg) {
        pg = { scopeKey, scope, category: d.category, scenarioKey: d.scenarioKey, choiceGames: new Map() };
        prefGames.set(k, pg);
      }
      let set = pg.choiceGames.get(d.choice);
      if (!set) { set = new Set(); pg.choiceGames.set(d.choice, set); }
      set.add(fact.gameId);

      const sk = `${k}|${d.choice}`;
      let sg = stratGames.get(sk);
      if (!sg) {
        sg = { scopeKey, scope, category: d.category, scenarioKey: d.scenarioKey, route: d.choice, games: new Set(), wins: 0, losses: 0, ties: 0, unknown: 0 };
        stratGames.set(sk, sg);
      }
      if (!sg.games.has(fact.gameId)) {
        sg.games.add(fact.gameId);
        const r = results.get(fact.gameId)?.result ?? 'unknown';
        if (r === 'won') sg.wins += 1;
        else if (r === 'lost') sg.losses += 1;
        else if (r === 'tied') sg.ties += 1;
        else sg.unknown += 1;
      }
    }
  }

  const preferences: PreferenceStat[] = [];
  for (const pg of prefGames.values()) {
    const total = new Set<string>();
    for (const set of pg.choiceGames.values()) for (const id of set) total.add(id);
    const totalGames = total.size;
    for (const [choice, set] of [...pg.choiceGames.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const games = set.size;
      const share = totalGames > 0 ? games / totalGames : 0;
      preferences.push({
        scopeKey: pg.scopeKey,
        scope: pg.scope,
        category: pg.category,
        scenarioKey: pg.scenarioKey,
        choice,
        games,
        totalGames,
        share,
        qualified: totalGames >= settings.minGames && share >= settings.minShare,
      });
    }
  }
  preferences.sort((a, b) => a.scopeKey.localeCompare(b.scopeKey) || a.category.localeCompare(b.category) || a.scenarioKey.localeCompare(b.scenarioKey) || b.games - a.games);

  const strategies: StrategyStat[] = [];
  for (const sg of stratGames.values()) {
    const games = sg.games.size;
    strategies.push({
      scopeKey: sg.scopeKey,
      scope: sg.scope,
      category: sg.category,
      scenarioKey: sg.scenarioKey,
      route: sg.route,
      games,
      wins: sg.wins,
      losses: sg.losses,
      ties: sg.ties,
      unknown: sg.unknown,
      displayable: games >= settings.minStrategyGames,
    });
  }
  // 同场景多条路线时，只有全部已观察路线都达到门槛才展示（10/9 两条都不展示，10/10 才可观察）
  const stratGroups = new Map<string, StrategyStat[]>();
  for (const st of strategies) {
    const k = `${st.scopeKey}|${st.category}|${st.scenarioKey}`;
    const list = stratGroups.get(k) ?? [];
    list.push(st);
    stratGroups.set(k, list);
  }
  for (const list of stratGroups.values()) {
    const allEnough = list.every((x) => x.games >= settings.minStrategyGames);
    for (const st of list) st.displayable = list.length === 1 ? st.games >= settings.minStrategyGames : allEnough;
  }
  strategies.sort((a, b) => a.scopeKey.localeCompare(b.scopeKey) || a.category.localeCompare(b.category) || a.scenarioKey.localeCompare(b.scenarioKey) || a.route.localeCompare(b.route));

  return { preferences, strategies, eligibleGames: facts.length, excludedGames };
}

export function scopeMatches(a: ScopeContext, b: ScopeContext): boolean {
  return scopeKeyOf(a) === scopeKeyOf(b);
}

export function qualifiedPreference(
  agg: AggregateResult,
  scope: ScopeContext,
  category: ChoiceCategory,
  scenarioKey: string,
): PreferenceStat | null {
  const sk = scopeKeyOf(scope);
  const hits = agg.preferences.filter((p) => p.scopeKey === sk && p.category === category && p.scenarioKey === scenarioKey && p.qualified);
  if (!hits.length) return null;
  return [...hits].sort((a, b) => b.games - a.games || b.share - a.share)[0];
}

export function strategyStatsFor(
  agg: AggregateResult,
  scope: ScopeContext,
  category: ChoiceCategory,
  scenarioKey: string,
): StrategyStat[] {
  const sk = scopeKeyOf(scope);
  return agg.strategies.filter((s) => s.scopeKey === sk && s.category === category && s.scenarioKey === scenarioKey);
}

/* ---------- 实战建议上下文 ---------- */

export interface LearningAdviceInput extends ScenarioStateInput {
  myMulligan?: { first: boolean; cards: OpeningCard[] };
}

export interface LearningAdviceScenario {
  category: ChoiceCategory;
  scenarioKey: string;
  qualified?: { choice: string; games: number; totalGames: number; share: number };
  strategies: StrategyStat[];
}

export interface LearningAdviceContext {
  enabled: boolean;
  scopeKey: string;
  scenarios: LearningAdviceScenario[];
  notes: string[];
}

/** 生成真实数字的短证据（最多 2 条），无达标样本时返回空。 */
export function preferenceEvidenceLine(p: { category: ChoiceCategory; choice: string; games: number; totalGames: number; share: number }): string {
  return `你近 ${p.totalGames} 局类似局面有 ${p.games} 局${choiceText(p.category, p.choice)}（${Math.round(p.share * 100)}%）`;
}

export function strategyEvidenceLine(s: { category: ChoiceCategory; route: string; games: number; wins: number; losses: number; ties: number; unknown: number }): string {
  const base = `${choiceText(s.category, s.route)}路线 ${s.games} 局 ${s.wins} 胜 ${s.losses} 负${s.ties ? ` ${s.ties} 平` : ''}${s.unknown ? ` ${s.unknown} 未知` : ''}`;
  return `${base}（仅观察、非因果、样本量 ${s.games}）`;
}

export function buildLearningAdviceContext(
  data: LearningData,
  settings: LearningSettings,
  scope: ScopeContext,
  input: LearningAdviceInput,
): LearningAdviceContext {
  if (!settings.enabled) return { enabled: false, scopeKey: scopeKeyOf(scope), scenarios: [], notes: [] };
  const agg = aggregateLearning(data, settings);
  const sk = scopeKeyOf(scope);
  const scenarios: LearningAdviceScenario[] = [];

  const pushScenario = (category: ChoiceCategory, key: string): void => {
    const pref = qualifiedPreference(agg, scope, category, key);
    const strategies = strategyStatsFor(agg, scope, category, key).filter((s) => s.displayable);
    if (!pref && !strategies.length) return;
    scenarios.push({
      category,
      scenarioKey: key,
      ...(pref ? { qualified: { choice: pref.choice, games: pref.games, totalGames: pref.totalGames, share: pref.share } } : {}),
      strategies,
    });
  };

  // trade_face 场景：潜行随从不可被攻击，只剩潜行时没有主动选择目标的机会
  const attackable = (input.oppBoard ?? []).filter((m) => m && typeof m === 'object' && !m.stealth);
  const hasOppMinions = attackable.length > 0;
  const hasTaunt = attackable.some((m) => m.taunt);
  const canAttack = (input.myBoard ?? []).some((m) => m && typeof m === 'object' && m.canAttack !== false && m.atk > 0)
    || (input.myHeroCanAttack === true && (input.myHeroAttack ?? 0) > 0);
  if (hasOppMinions && !hasTaunt && canAttack) {
    pushScenario('trade_face', tradeFaceScenarioKey(input));
  }

  // resource 场景
  const hand = (input.myHand ?? []).filter((c) => c && typeof c === 'object' && !c.created);
  const coins = hand.filter((c) => isCoinCardId(c.cardId) && c.cost <= 1).length;
  const budget = (Number(input.myMana) || 0) + coins;
  const affordable = hand
    .map((c) => ({ card: c, type: primaryResourceType({ cardId: c.cardId, name: c.name }) }))
    .filter((x): x is { card: VisibleHandCardState; type: string } => x.type !== null && x.card.cost <= budget);
  affordable.sort((a, b) => RESOURCE_PRIORITY.indexOf(a.type) - RESOURCE_PRIORITY.indexOf(b.type) || b.card.cost - a.card.cost);
  if (affordable.length) {
    pushScenario('resource', resourceScenarioKey(input, affordable[0].type));
  }

  // mulligan 场景（键由调用方给出多张候选）
  if (input.myMulligan) {
    const counts = new Map<string, number>();
    for (const c of input.myMulligan.cards) counts.set(c.cardId, (counts.get(c.cardId) ?? 0) + 1);
    const seen = new Set<string>();
    for (const c of input.myMulligan.cards) {
      const key = mulliganScenarioKey({
        first: input.myMulligan.first,
        cost: c.cost,
        duplicate: (counts.get(c.cardId) ?? 0) > 1 || c.duplicate === true,
        core: c.core === true,
      });
      if (seen.has(key)) continue;
      seen.add(key);
      pushScenario('mulligan', key);
    }
  }

  const notes: string[] = [];
  for (const s of scenarios) {
    if (notes.length >= 2) break;
    if (s.qualified) {
      const pref = agg.preferences.find((p) =>
        p.scopeKey === sk && p.category === s.category && p.scenarioKey === s.scenarioKey && p.choice === s.qualified!.choice);
      if (pref) notes.push(preferenceEvidenceLine(pref));
    }
  }
  for (const s of scenarios) {
    if (notes.length >= 2) break;
    for (const st of s.strategies) {
      if (notes.length >= 2) break;
      notes.push(strategyEvidenceLine(st));
    }
  }
  return { enabled: true, scopeKey: sk, scenarios, notes: notes.slice(0, 2) };
}

/* ---------- 播报/建议文本抽取与对照 ---------- */

const ADVICE_CARD_STOP = /^(?:剩下的|剩|没有|别的|费用|硬币|对面|场攻|我|你|他|这|那|还差|最多|不够|别)/;

function cleanCardToken(raw: string): string {
  let s = raw.trim();
  // 去掉括号里的费用/身材说明
  s = s.replace(/[（(].*$/, '').trim();
  s = s.replace(/^[：:,\s]+|[。；;,\s]+$/g, '');
  return s;
}

function trustedAdviceCard(rawToken: string): { name: string; cardId: string } | null {
  return resolveTrustedCardToken(rawToken);
}

function extractCardList(segment: string): { name: string; cardId: string }[] {
  const out: { name: string; cardId: string }[] = [];
  for (const part of segment.split(/[、,，]/)) {
    const token = cleanCardToken(part);
    if (!token || token.length < 2 || token.length > 24) continue;
    if (ADVICE_CARD_STOP.test(token)) continue;
    if (/^\d+\/\d+/.test(token)) continue;
    const trusted = trustedAdviceCard(token);
    if (!trusted) continue;
    if (!out.some((x) => x.cardId === trusted.cardId)) out.push(trusted);
  }
  return out;
}

export function parseAdviceTextPlan(text: string): AdvicePlan {
  const src = String(text ?? '');
  const cards: { name: string; cardId?: string }[] = [];
  const actions: string[] = [];
  let kind: AdvicePlan['kind'] = 'unknown';

  const after = /按费打[:：]\s*([^\n。]+)/.exec(src);
  if (after) {
    kind = 'develop';
    actions.push('resource');
    for (const n of extractCardList(after[1])) cards.push({ name: n.name, cardId: n.cardId });
  }
  const trade = /先换[:：]\s*([^\n。]+)/.exec(src);
  if (trade) {
    kind = kind === 'unknown' ? 'trade' : kind;
    actions.push('trade');
    const first = cleanCardToken(trade[1].split(/\s+打\s+|→|->/)[0] ?? '');
    if (first && first.length >= 2 && first.length <= 24 && !ADVICE_CARD_STOP.test(first) && !/^\d+\/\d+/.test(first)) { const n = trustedAdviceCard(first); if (n) cards.push({ name: n.name, cardId: n.cardId }); }
  }
  const clear = /清场[:：]\s*([^\n。]+)/.exec(src);
  if (clear) {
    if (kind === 'unknown') kind = 'trade';
    actions.push('trade');
    const first = cleanCardToken(clear[1].split(/[，,。]/)[0] ?? '');
    if (first && first.length >= 2 && first.length <= 24 && !ADVICE_CARD_STOP.test(first)) { const n = trustedAdviceCard(first); if (n) cards.push({ name: n.name, cardId: n.cardId }); }
  }
  if (/能斩杀/.test(src)) { kind = 'lethal'; actions.push('lethal'); }
  if (/危险[:：]/.test(src)) { if (kind === 'unknown') kind = 'danger'; actions.push('hold'); }
  if (/打脸|砸脸|走脸|抢脸/.test(src)) actions.push('face');
  if (/留着|别乱花|别急着|先别/.test(src)) { actions.push('hold'); if (kind === 'unknown') kind = 'hold'; }
  if (/换掉|换牌|留牌/.test(src)) actions.push('mulligan');
  const keepLine = /建议留\s*([^，。\n；]+)/.exec(src);
  if (keepLine) {
    kind = kind === 'unknown' ? 'hold' : kind;
    actions.push('mulligan');
    for (const n of extractCardList(keepLine[1])) cards.push({ name: n.name, cardId: n.cardId });
  }
  const tossLine = /换掉\s*([^，。\n；]+)/.exec(src);
  if (tossLine && /建议|换牌/.test(src)) {
    if (kind === 'unknown') kind = 'hold';
    actions.push('mulligan');
    for (const n of extractCardList(tossLine[1])) cards.push({ name: n.name, cardId: n.cardId });
  }
  if (/建议全换/.test(src)) { if (kind === 'unknown') kind = 'hold'; actions.push('mulligan'); }
  const uniqCards = cards.filter((c, i) => cards.findIndex((x) => x.name === c.name) === i);
  return { kind, cards: uniqCards, actions: [...new Set(actions)] };
}

function normSpokenText(x: string): string {
  return x.replace(/<[^>]*>/g, '').replace(/\s+/g, '');
}

/** 校验并返回已验证的 beats 文本（只允许用 beats 解析）；与顶层 text 不一致/空 beats 返回 null。 */
export function trustedSpokenText(s: {
  type?: string; source?: string; senderKey?: string; text?: string; origin?: string; contextDelivery?: string;
  meta?: Record<string, unknown>;
}): string | null {
  if (!s || typeof s.text !== 'string' || !s.text.trim()) return null;
  if (s.source !== 'desktop-pet') return null;
  if (s.type !== 'desktop-pet.self') return null;
  if (s.senderKey !== undefined && s.senderKey !== 'desktop-pet.self') return null;
  if (s.origin !== undefined && s.origin !== 'external') return null;
  if (s.contextDelivery !== undefined && s.contextDelivery !== 'archive-only') return null;
  const meta = s.meta;
  if (!meta || meta.kind !== 'say') return null;
  const beats = meta.beats;
  if (!Array.isArray(beats) || beats.length === 0) return null;
  const parts: string[] = [];
  for (const b of beats) {
    if (!b || typeof b !== 'object') return null;
    const text = (b as { text?: unknown }).text;
    if (typeof text !== 'string' || !text.trim()) return null;
    parts.push(text);
  }
  const joined = parts.join('');
  const nTop = normSpokenText(s.text);
  if (!nTop || normSpokenText(joined) !== nTop) return null;
  return joined;
}

/** 严格白名单：只接受本机桌宠自身发出的成功 say 播报（且 beats 与顶层文本一致）。 */
export function isTrustedSpokenSay(s: {
  type?: string; source?: string; senderKey?: string; text?: string; origin?: string; contextDelivery?: string;
  meta?: Record<string, unknown>;
}): boolean {
  return trustedSpokenText(s) !== null;
}

/**
 * 从真实播报文本抽结构化方案：只认当时可见手牌里的牌名/卡Id；目标必须能在当时可见场面找到对应随从，
 * 否则丢弃（任何任意原文/标记都不得落盘）。只保存结构化牌名/实体/卡Id/动作意图。
 */
const SPOKEN_HOLD_RE = /保留|留着|留手|留牌|先留|留住|留|先不打|别打|不要打|别急着打|别急着|省着|攒着|先别|别乱花|留着清场|留着等/g;
const SPOKEN_PLAY_RE = /打出|砸出去|丢出去|扔出去|拍出去|使用|换掉|解掉|清掉|撞|过墙|先打|再打|打(?!脸|头|出)|下(?!一)|出牌/g;

function clauseSpans(src: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  let start = 0;
  const sep = /[，,。；;！？!?\n：:]/g;
  let m: RegExpExecArray | null;
  while ((m = sep.exec(src))) {
    if (m.index > start) out.push({ start, end: m.index });
    start = m.index + 1;
  }
  if (start < src.length) out.push({ start, end: src.length });
  return out;
}

function clauseIntent(clause: string): { hold: boolean; play: boolean; holdRanges: [number, number][] } {
  const holds: [number, number][] = [];
  SPOKEN_HOLD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SPOKEN_HOLD_RE.exec(clause))) holds.push([m.index, m.index + m[0].length]);
  // 去掉 hold 短语后找 play，避免「不要打」里的「打」被当成打出意图
  let cleaned = clause;
  for (const [a, b] of holds) cleaned = cleaned.slice(0, a) + ' '.repeat(b - a) + cleaned.slice(b);
  const play = new RegExp(SPOKEN_PLAY_RE.source).test(cleaned);
  return { hold: holds.length > 0, play, holdRanges: holds };
}

function findSpokenTarget(src: string, visible?: { oppBoard?: readonly VisibleMinionState[]; myBoard?: readonly VisibleMinionState[] }) {
  const boards = [...(visible?.oppBoard ?? []), ...(visible?.myBoard ?? [])]
    .filter((m) => m && typeof m === 'object' && trustedCardName(m.cardId));
  if (!boards.length) return null;
  const byName = new Map<string, VisibleMinionState[]>();
  for (const m of boards) {
    const name = trustedCardName(m.cardId);
    if (!name || name.length < 2) continue;
    const list = byName.get(name) ?? [];
    list.push(m);
    byName.set(name, list);
  }
  const verbPositions: number[] = [];
  const verbRe = /撞|攻击|打(?!脸|头)|换掉|解掉|清掉|过墙/g;
  let vm: RegExpExecArray | null;
  while ((vm = verbRe.exec(src))) verbPositions.push(vm.index);
  if (!verbPositions.length) return null;
  const hits: { name: string; pos: number; dist: number }[] = [];
  for (const name of byName.keys()) {
    let from = 0;
    for (;;) {
      const pos = src.indexOf(name, from);
      if (pos < 0) break;
      const dist = verbPositions.length
        ? Math.min(...verbPositions.map((vp) => Math.abs(vp - pos)))
        : 100000 + pos;
      hits.push({ name, pos, dist });
      from = pos + name.length;
    }
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.dist - b.dist || a.pos - b.pos);
  const bestDist = hits[0].dist;
  const bestNames = [...new Set(hits.filter((h) => h.dist === bestDist).map((h) => h.name))];
  if (bestNames.length > 1) {
    const first = byName.get(bestNames[0])![0];
    return { targetName: bestNames[0], targetCardId: first.cardId, targetAmbiguous: true };
  }
  const name = bestNames[0];
  const entities = byName.get(name)!;
  const hit = entities[0];
  if (entities.length > 1) {
    return { targetName: name, targetCardId: hit.cardId, targetAmbiguous: true };
  }
  return { targetName: name, targetCardId: hit.cardId, targetEntityId: hit.id };
}

export function parseSpokenPlan(
  text: string,
  visibleHand: readonly VisibleHandCardState[],
  visible?: { oppBoard?: readonly VisibleMinionState[]; myBoard?: readonly VisibleMinionState[] },
): AdvicePlan {
  const src = String(text ?? '');
  const cards: AdvicePlan['cards'] = [];
  const hand = [...visibleHand].filter((c) => c && typeof c === 'object' && c.cardId && !isCoinCardId(c.cardId) && trustedCardName(c.cardId));
  const seenNames = new Set<string>();
  const clauses = clauseSpans(src);
  const clauseOf = (pos: number) => clauses.find((c) => pos >= c.start && pos < c.end) ?? { start: 0, end: src.length };
  // 只信卡表规范名；按播报文本里首次出现位置排序（不再按名字长度降序）
  const groups: { name: string; pos: number; matches: VisibleHandCardState[]; clause: { start: number; end: number } }[] = [];
  for (const h of hand) {
    const display = trustedCardName(h.cardId) || '';
    if (!display || display.length < 2) continue;
    const key = display.replace(/\s+/g, '');
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    const pos = src.indexOf(display);
    if (pos < 0) continue;
    groups.push({
      name: display,
      pos,
      clause: clauseOf(pos),
      matches: hand.filter((x) => (trustedCardName(x.cardId) || '').replace(/\s+/g, '') === key),
    });
  }
  groups.sort((x, y) => x.pos - y.pos || y.name.length - x.name.length);

  // 每个子句内出现的牌；同句同时含留/打且有 ≥2 张牌 → 无法把意图唯一分到每张牌（intentAmbiguous）
  const cardsPerClause = new Map<string, number>();
  for (const g of groups) {
    const k = `${g.clause.start}:${g.clause.end}`;
    cardsPerClause.set(k, (cardsPerClause.get(k) ?? 0) + 1);
  }
  let intentAmbiguous = false;
  for (const g of groups) {
    const clauseText = src.slice(g.clause.start, g.clause.end);
    const ci = clauseIntent(clauseText);
    let intent: 'play' | 'hold' | undefined;
    if (ci.hold && ci.play) {
      if ((cardsPerClause.get(`${g.clause.start}:${g.clause.end}`) ?? 0) > 1) {
        intentAmbiguous = true;
        intent = undefined;
      } else {
        // 同一张牌同句同时出现留/打关键词：无法确定，按歧义处理
        intentAmbiguous = true;
        intent = undefined;
      }
    } else if (ci.hold) {
      intent = 'hold';
    } else if (ci.play) {
      intent = 'play';
    }
    if (cards.some((c) => sameCardName(c.name, g.name))) continue;
    if (g.matches.length > 1) {
      cards.push({ name: g.name, cardId: g.matches[0].cardId, ambiguous: true, ...(intent ? { intent } : {}) });
    } else {
      const h = g.matches[0];
      cards.push({ name: g.name, cardId: h.cardId, entityId: h.id, ...(intent ? { intent } : {}) });
    }
  }

  const hasHoldIntent = cards.some((c) => c.intent === 'hold');
  const hasPlayIntent = cards.some((c) => c.intent === 'play');
  const actions: string[] = [];
  if (/斩杀|秒了|够斩/.test(src)) actions.push('lethal');
  if (/打脸|打头|走脸|抢脸|踹脸|砸脸|脸上/.test(src)) actions.push('face');
  if (/撞|换掉|解掉|交换|过墙|清掉|解场/.test(src)) actions.push('trade');
  if (hasHoldIntent || /留着|保留|留|别乱花|先别|省着|攒着|留手|留牌|留住|先不打|别打|不要打|别急着/.test(src)) actions.push('hold');
  if (/换掉|换掉它|留牌/.test(src)) actions.push('mulligan');
  if (!actions.length && cards.length) actions.push('resource');
  let kind: AdvicePlan['kind'] = 'unknown';
  if (actions.includes('lethal')) kind = 'lethal';
  else if (hasHoldIntent && !hasPlayIntent) kind = 'hold';
  else if (actions.includes('trade')) kind = 'trade';
  else if (hasHoldIntent && hasPlayIntent) kind = 'develop';
  else if (actions.includes('hold') && !cards.length) kind = 'hold';
  else if (cards.length) kind = 'develop';

  // 目标：从当时可见场面按“贴近攻击意图动词”识别可信随从名（不依赖「的」字）；多目标/同名多只 → ambiguous
  const target = findSpokenTarget(src, visible);
  return {
    kind,
    cards,
    actions: [...new Set(actions)],
    ...(intentAmbiguous ? { intentAmbiguous: true } : {}),
    ...(target ? {
      targetName: target.targetName,
      targetCardId: target.targetCardId,
      ...(target.targetEntityId !== undefined ? { targetEntityId: target.targetEntityId } : {}),
      ...(target.targetAmbiguous ? { targetAmbiguous: true } : {}),
    } : {}),
  };
}

function enrichPlan(plan: AdvicePlan, state: VisibleState | null): AdvicePlan {
  if (!state) return plan;
  const hand = (state.myHand ?? []).filter((h) => h && typeof h === 'object' && trustedCardName(h.cardId));
  const cards: AdvicePlan['cards'] = [];
  for (const c of plan.cards) {
    // 未知牌名/任意标记一律丢弃；命中可见手牌或可信卡表的规范名/卡Id 才保留
    const trustedByState = hand.find((h) =>
      (c.entityId !== undefined && h.id === c.entityId)
      || (c.cardId && h.cardId === c.cardId)
      || (c.name && sameCardName(trustedCardName(h.cardId) || '', c.name)));
    const trustedByTable = trustedByState
      ? { cardId: trustedByState.cardId, name: trustedCardName(trustedByState.cardId)! }
      : (c.cardId ? (trustedCardName(c.cardId) ? { cardId: c.cardId, name: trustedCardName(c.cardId)! } : null)
        : c.name ? resolveTrustedCardToken(c.name) : null);
    if (!trustedByTable) continue;
    if (c.ambiguous) {
      cards.push({ name: trustedByTable.name, cardId: c.cardId ?? trustedByTable.cardId, ambiguous: true, ...(c.intent ? { intent: c.intent } : {}) });
      continue;
    }
    const matches = hand.filter((h) =>
      (c.entityId !== undefined && h.id === c.entityId)
      || h.cardId === trustedByTable.cardId
      || sameCardName(trustedCardName(h.cardId) || '', trustedByTable.name));
    if (matches.length > 1) {
      cards.push({ name: trustedByTable.name, cardId: trustedByTable.cardId, ambiguous: true, ...(c.intent ? { intent: c.intent } : {}) });
    } else if (matches.length === 1) {
      cards.push({ name: trustedByTable.name, cardId: trustedByTable.cardId, entityId: c.entityId ?? matches[0].id, ...(c.intent ? { intent: c.intent } : {}) });
    } else {
      cards.push({ name: trustedByTable.name, cardId: trustedByTable.cardId, ...(c.entityId !== undefined ? { entityId: c.entityId } : {}), ...(c.intent ? { intent: c.intent } : {}) });
    }
  }
  return { ...plan, cards };
}

export function validatePlanRules(plan: AdvicePlan, state: VisibleState | null, turn: number | null): Omit<RuleError, 'id' | 'gameId' | 'turn' | 'source'>[] {
  if (!state) return [];
  const out: Omit<RuleError, 'id' | 'gameId' | 'turn' | 'source'>[] = [];
  const hand = (state.myHand ?? []).filter((c) => c && typeof c === 'object');
  const coins = hand.filter((c) => isCoinCardId(c.cardId) && c.cost <= 1).length;
  const manaRaw = state.myMana as unknown;
  const maxRaw = state.myManaMax as unknown;
  const manaNum = typeof manaRaw === 'number' && Number.isFinite(manaRaw) ? manaRaw : NaN;
  const maxNum = typeof maxRaw === 'number' && Number.isFinite(maxRaw) ? maxRaw : NaN;
  const anyExplicitIntent = plan.cards.some((c) => c.intent === 'play' || c.intent === 'hold');
  const planHoldOnly = !anyExplicitIntent && (plan.kind === 'hold' || (plan.actions.includes('hold') && !plan.cards.some((c) => c.intent === 'play')));
  const budget = (Number.isFinite(manaNum) ? manaNum : 0) + coins;
  const manaKnown = !plan.intentAmbiguous && !planHoldOnly && turn !== 0
    && Number.isFinite(manaNum) && Number.isFinite(maxNum) && maxNum > 0 && state.turn === turn;
  for (const card of plan.cards) {
    if (card.ambiguous) continue;
    if (plan.intentAmbiguous) continue;
    if (card.intent === 'hold') continue;
    if (!anyExplicitIntent && planHoldOnly) continue;
    const inHand = hand.find((h) => (card.cardId && h.cardId === card.cardId) || (card.entityId !== undefined && h.id === card.entityId) || sameCardName(trustedCardName(h.cardId) || '', card.name));
    if (!inHand) continue;
    if (manaKnown && inHand.cost > budget && !isCoinCardId(inHand.cardId)) {
      out.push({
        kind: 'insufficient_mana',
        cardName: card.name,
        cost: inHand.cost,
        mana: budget,
        detail: `「${card.name}」需要 ${inHand.cost} 费，当时只有 ${budget} 费`,
      });
    }
  }
  if (plan.actions.includes('trade') && (state.oppBoard ?? []).length === 0) {
    out.push({ kind: 'invalid_target', detail: '建议解场/交换，但对手当时空场（无合法目标）' });
  }
  if (plan.targetName) {
    const onOppBoard = (state.oppBoard ?? []).some((m) => m && typeof m === 'object' && sameCardName(trustedCardName(m.cardId) || '', plan.targetName));
    const onMyBoard = (state.myBoard ?? []).some((m) => m && typeof m === 'object' && sameCardName(trustedCardName(m.cardId) || '', plan.targetName));
    if (!onOppBoard && !onMyBoard) {
      out.push({ kind: 'invalid_target', detail: '提到的目标不在当时可见场面里' });
    }
  }
  return out;
}

type Order = 'before' | 'after' | 'unknown';

function actionTimeCandidates(a: FactAction, gameDate?: string): number[] {
  if (a.logTime && gameDate) {
    const m = /^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/.exec(a.logTime);
    const dm = /^(\d{4}-\d{2}-\d{2})/.exec(gameDate);
    if (m && dm) {
      const offRaw = /(Z|[+-]\d{2}:\d{2})$/.exec(gameDate)?.[1] ?? '';
      const frac = (m[4] ?? '').slice(0, 3).padEnd(3, '0');
      const t = Date.parse(`${dm[1]}T${m[1]}:${m[2]}:${m[3]}.${frac}${offRaw}`);
      if (Number.isFinite(t)) {
        // 跨午夜：日志只有 HH:MM:SS，取与本局日期相邻三天中离播报时刻最近的一天
        return [t, t + 24 * 60 * 60 * 1000, t - 24 * 60 * 60 * 1000];
      }
    }
  }
  if (a.observedAt) {
    const t = Date.parse(a.observedAt);
    if (Number.isFinite(t)) return [t];
  }
  return [];
}

function compareTimes(sayTs: string | undefined, action: FactAction, gameDate?: string): Order {
  if (!sayTs) return 'unknown';
  const s = Date.parse(sayTs);
  if (!Number.isFinite(s)) return 'unknown';
  const cands = actionTimeCandidates(action, gameDate);
  if (!cands.length) return 'unknown';
  let a = cands[0];
  let bestDist = Math.abs(a - s);
  for (const t of cands.slice(1)) {
    const d = Math.abs(t - s);
    if (d < bestDist) { a = t; bestDist = d; }
  }
  // 等号不算 before：同一时刻按晚到处理
  return s < a ? 'before' : 'after';
}

export interface DeliveredEventLike {
  cursor?: number;
  ts?: string;
  type: string;
  senderKey?: string;
  text: string;
  delivered?: boolean;
  source?: string;
  meta?: Record<string, unknown>;
  run?: string;
  origin?: string;
  contextDelivery?: string;
}

export interface SayEventLike {
  cursor?: number;
  ts?: string;
  type?: string;
  source?: string;
  senderKey?: string;
  text: string;
  meta?: Record<string, unknown>;
  run?: string;
  origin?: string;
  contextDelivery?: string;
}

export interface CorrelateInput {
  gameId: string;
  actions: readonly FactAction[];
  turnStates?: readonly { turn: number; state: VisibleState }[];
  deliveredEvents: readonly DeliveredEventLike[];
  says: readonly SayEventLike[];
  /** 当前实例/本局事件所属 run 白名单；带 run 的播报必须命中，否则视为外实例丢弃。 */
  runs?: readonly string[];
  /** 本局日期/偏移（如 fact.startedAt），用于只有 logTime 时与播报绝对时刻对齐。 */
  gameDate?: string;
}

export interface CorrelateOutput {
  suggestions: StoredSuggestion[];
  ruleErrors: RuleError[];
}

function isActivePlay(a: FactAction): boolean {
  return a.who === 'me' && (a.kind === 'play' || a.kind === 'weapon')
    && !a.autoCast && a.source !== 'auto_cast';
}

function actualActionsForTurn(actions: readonly FactAction[], turn: number | null): FactAction[] {
  return actions
    .filter((a) => a.who === 'me'
      && (a.kind === 'play' || a.kind === 'weapon' || a.kind === 'attack' || a.kind === 'hero-power')
      && (turn === null || a.turn === turn))
    .sort((a, b) => a.seq - b.seq);
}

function cardPlayMatches(card: AdvicePlan['cards'][number], a: FactAction): boolean {
  if (card.entityId !== undefined) {
    return a.entityId !== undefined && a.entityId === card.entityId;
  }
  if (card.cardId && a.cardId) return card.cardId === a.cardId && (sameCardName(a.cardName, card.name) || a.cardId === card.cardId);
  return sameCardName(a.cardName, card.name);
}

export function comparePlanToActions(plan: AdvicePlan, actions: readonly FactAction[]): AdviceComparison {
  const myActions = actualActionsForTurn(actions, null);
  const actual = myActions.map((a) => ({
    seq: a.seq,
    turn: a.turn,
    kind: a.kind,
    ...(a.cardName ? { cardName: a.cardName } : {}),
    ...(a.targetKind ? { targetKind: a.targetKind } : {}),
    ...(a.targetName ? { targetName: a.targetName } : {}),
  }));
  if (!myActions.length) {
    return { outcome: 'unknown', executed: [], unexecuted: [], actual };
  }
  if (plan.cards.some((c) => c.ambiguous) || plan.targetAmbiguous) {
    return { outcome: 'unknown', executed: [], unexecuted: plan.cards.map((c) => ({ name: c.name })), actual };
  }
  const activePlays = myActions.filter(isActivePlay);
  const attacks = myActions.filter((a) => a.kind === 'attack');
  const executed: { name: string; entityId?: number }[] = [];
  const unexecuted: { name: string }[] = [];

  // 保留（hold）：看被建议保留的牌有没有被玩家主动打出；自动施放不算主动打出
  const targetMismatchOf = (): boolean => {
    if (plan.targetEntityId !== undefined || plan.targetName || plan.targetCardId) {
      const hitTarget = myActions.some((a) =>
        (a.kind === 'attack' || a.kind === 'play')
        && (plan.targetEntityId !== undefined
          ? a.targetEntityId === plan.targetEntityId
          : plan.targetCardId ? a.targetCardId === plan.targetCardId
            : Boolean(plan.targetName && sameCardName(a.targetName, plan.targetName))));
      return !hitTarget;
    }
    if (plan.actions.includes('face') && !plan.actions.includes('trade')) {
      return !attacks.some((a) => a.targetKind === 'hero');
    }
    return false;
  };

  const explicitIntent = plan.cards.some((c) => c.intent === 'play' || c.intent === 'hold');
  // 意图无法分到每张牌（混合歧义/none）→ unknown，不硬判
  if (plan.cards.length && (plan.intentAmbiguous || (explicitIntent && plan.cards.some((c) => !c.intent)))) {
    return { outcome: 'unknown', executed: [], unexecuted: plan.cards.map((c) => ({ name: c.name })), actual };
  }

  if (plan.cards.length) {
    const allHoldIntent = explicitIntent
      ? plan.cards.every((c) => c.intent === 'hold')
      : (plan.kind === 'hold' || plan.actions.includes('hold'));
    if (allHoldIntent) {
      for (const card of plan.cards) {
        const played = activePlays.some((a) => cardPlayMatches(card, a));
        if (played) executed.push({ name: card.name, ...(card.entityId !== undefined ? { entityId: card.entityId } : {}) });
        else unexecuted.push({ name: card.name });
      }
      return { outcome: executed.length ? 'different' : 'match', executed, unexecuted, actual };
    }

    const playCards = explicitIntent ? plan.cards.filter((c) => c.intent !== 'hold') : plan.cards;
    const holdCards = explicitIntent ? plan.cards.filter((c) => c.intent === 'hold') : [];
    // 顺序：play 牌按顺序匹配实际主动出牌（忽略硬币/自动施放）；hold 牌逐张核验未被主动打出
    let cursor = 0;
    for (const card of playCards) {
      let hitIdx = -1;
      for (let i = cursor; i < activePlays.length; i += 1) {
        const a = activePlays[i];
        if (isCoinCardId(a.cardId) && !isCoinCardId(card.cardId) && !sameCardName(a.cardName, card.name)) continue;
        if (cardPlayMatches(card, a)) { hitIdx = i; break; }
      }
      if (hitIdx >= 0) {
        const hit = activePlays[hitIdx];
        executed.push({ name: card.name, ...(hit.entityId !== undefined ? { entityId: hit.entityId } : {}) });
        cursor = hitIdx + 1;
      } else {
        unexecuted.push({ name: card.name });
      }
    }
    let holdSatisfied = 0;
    for (const card of holdCards) {
      const played = activePlays.some((a) => cardPlayMatches(card, a));
      if (played) executed.push({ name: card.name, ...(card.entityId !== undefined ? { entityId: card.entityId } : {}) });
      else { holdSatisfied += 1; unexecuted.push({ name: card.name }); }
    }
    const targetMismatch = targetMismatchOf();
    const playedSatisfied = playCards.length - unexecuted.filter((u) => playCards.some((c) => c.name === u.name)).length;
    const total = playCards.length + holdCards.length;
    const satisfied = playedSatisfied + holdSatisfied;
    let outcome: AdviceComparison['outcome'];
    if (targetMismatch) outcome = 'different';
    else if (satisfied === total) outcome = 'match';
    else if (satisfied > 0) outcome = 'partial';
    else outcome = 'different';
    return { outcome, executed, unexecuted, actual };
  }

  if (plan.actions.length) {
    if (plan.actions.includes('hold')) {
      // 只说了保留/空过、没有具体牌名：不编确定结论
      return { outcome: 'unknown', executed, unexecuted, actual };
    }
    const face = plan.actions.includes('face');
    const trade = plan.actions.includes('trade');
    if (face || trade) {
      if (!attacks.length) return { outcome: 'different', executed, unexecuted, actual };
      // 明确目标按实例/卡Id/名字核验；有 targetEntityId 必须同一实体，不拿同名替代
      if (plan.targetEntityId !== undefined || plan.targetCardId || plan.targetName) {
        const hit = attacks.some((a) => (plan.targetEntityId !== undefined
          ? a.targetEntityId === plan.targetEntityId
          : plan.targetCardId ? a.targetCardId === plan.targetCardId
            : Boolean(plan.targetName && sameCardName(a.targetName, plan.targetName))));
        if (!hit) return { outcome: 'different', executed, unexecuted, actual };
        return { outcome: 'match', executed, unexecuted, actual };
      }
      if (face && trade) return { outcome: 'unknown', executed, unexecuted, actual };
      const firstAttack = attacks[0];
      if (firstAttack.targetKind !== 'hero' && firstAttack.targetKind !== 'minion') {
        return { outcome: 'unknown', executed, unexecuted, actual };
      }
      const ok = face ? firstAttack.targetKind === 'hero' : firstAttack.targetKind === 'minion';
      return { outcome: ok ? 'match' : 'different', executed, unexecuted, actual };
    }
  }
  return { outcome: 'unknown', executed, unexecuted, actual };
}

function eventTurnOf(ev: DeliveredEventLike): number | null {
  const sk = ev.senderKey ?? '';
  const m = /hearthstone\.turn:(\d+)/.exec(sk);
  if (m) return Number(m[1]);
  if (ev.type === 'hearthstone.mulligan') return 0;
  const mm = /第\s*(\d+)\s*回合/.exec(ev.text ?? '');
  return mm ? Number(mm[1]) : null;
}

function eventBeforeSay(ext: StoredSuggestion, say: SayEventLike): Order {
  let cursorOrder: Order = 'unknown';
  if (ext.cursor !== undefined && say.cursor !== undefined) {
    cursorOrder = ext.cursor < say.cursor ? 'before' : 'after';
  }
  let timeOrder: Order = 'unknown';
  if (ext.ts && say.ts) {
    const a = Date.parse(ext.ts);
    const b = Date.parse(say.ts);
    if (Number.isFinite(a) && Number.isFinite(b)) timeOrder = a < b ? 'before' : 'after';
  }
  if (cursorOrder === 'after' || timeOrder === 'after') return 'after';
  if (cursorOrder === 'before' && (timeOrder === 'before' || timeOrder === 'unknown')) return 'before';
  if (timeOrder === 'before' && (cursorOrder === 'before' || cursorOrder === 'unknown')) return 'before';
  return 'unknown';
}

function precedingExtForSay(exts: readonly StoredSuggestion[], say: SayEventLike): StoredSuggestion | null {
  // 游标与时间顺序互相矛盾（任一维度早、另一维度不早）→ 歧义，不硬配任何候选
  const contradicts = exts.some((e) => {
    if (e.cursor === undefined || say.cursor === undefined || !e.ts || !say.ts) return false;
    const et = Date.parse(e.ts);
    const st = Date.parse(say.ts);
    if (!Number.isFinite(et) || !Number.isFinite(st)) return false;
    const cBefore = e.cursor < say.cursor;
    const tBefore = et < st;
    return cBefore !== tBefore;
  });
  if (contradicts) return null;
  const before = exts.filter((e) =>
    (e.eventType === 'hearthstone.turn' || e.eventType === 'hearthstone.mulligan')
    && eventBeforeSay(e, say) === 'before');
  if (!before.length) return null;
  // cursor 与 ts 双条件取最近；若两个维度指向不同候选 → 顺序矛盾，不硬配
  let latestCursor: StoredSuggestion | undefined;
  for (const e of before) {
    if (e.cursor === undefined) continue;
    if (!latestCursor || e.cursor > (latestCursor.cursor ?? -1)) latestCursor = e;
  }
  let latestTs: StoredSuggestion | undefined;
  let latestTsVal = -Infinity;
  for (const e of before) {
    if (!e.ts) continue;
    const t = Date.parse(e.ts);
    if (Number.isFinite(t) && t > latestTsVal) { latestTsVal = t; latestTs = e; }
  }
  if (latestCursor && latestTs && latestCursor.id !== latestTs.id) return null;
  return latestCursor ?? latestTs ?? null;
}

/** 关联扩展送达建议 + 真实播报 say → 结构化建议与逐条对照；绝不保存原文。 */
export function correlateSuggestions(input: CorrelateInput): CorrelateOutput {
  const { gameId, actions } = input;
  const suggestions: StoredSuggestion[] = [];
  const ruleErrors: RuleError[] = [];

  const gameTurns = new Set<number>();
  for (const t of input.turnStates ?? []) if (t.turn >= 0) gameTurns.add(t.turn);
  for (const a of actions) if (a.turn >= 0) gameTurns.add(a.turn);
  const exts: StoredSuggestion[] = [];
  const delivered = [...(input.deliveredEvents ?? [])]
    .filter((e) => e && e.type && e.type.startsWith('hearthstone.') && e.delivered !== false
      && (e.source === undefined || e.source === 'hearthstone'))
    .filter((e) => {
      const t = eventTurnOf(e);
      if (t === null) return true;
      if (t === 0) return e.type === 'hearthstone.mulligan'; // 换牌回合 0 必须保留
      return gameTurns.size === 0 || gameTurns.has(t);
    })
    .sort((a, b) => (a.cursor ?? 0) - (b.cursor ?? 0) || String(a.ts ?? '').localeCompare(String(b.ts ?? '')));

  for (const ev of delivered) {
    const turn = eventTurnOf(ev);
    const state = turn !== null && turn > 0 ? stateAtTurn(actions, input.turnStates, turn) : null;
    let plan = parseAdviceTextPlan(ev.text);
    if (state) plan = enrichPlan(plan, state);
    const rules = validatePlanRules(plan, state, turn);
    for (const r of rules) {
      ruleErrors.push({
        id: `${gameId}|rule|ext|${ev.cursor ?? ev.ts ?? ''}|${r.kind}|${r.cardName ?? ''}`,
        gameId,
        turn,
        source: 'extension',
        ...r,
      });
    }
    const id = `${gameId}|ext|${ev.type}|${turn ?? '?'}|${ev.cursor ?? ev.ts ?? shortHash(ev.senderKey ?? '')}`;
    const ext: StoredSuggestion = {
      id,
      gameId,
      turn,
      source: 'extension',
      eventType: ev.type,
      plan,
      delivered: true,
      spoken: false,
      ...(ev.cursor !== undefined ? { cursor: ev.cursor } : {}),
      ...(ev.ts ? { ts: ev.ts } : {}),
      association: 'delivered',
    };
    exts.push(ext);
    suggestions.push(ext);
  }

  const runs = new Set(input.runs ?? []);
  const says = [...(input.says ?? [])]
    .filter((s) => isTrustedSpokenSay(s))
    .filter((s) => {
      if (s.run === undefined) return true;
      // 已知/可确定当前 run 时丢弃其它实例；带 run 却匹配不到当前 run 同样丢弃
      return runs.size > 0 && runs.has(s.run);
    })
    .sort((a, b) => (a.cursor ?? 0) - (b.cursor ?? 0) || String(a.ts ?? '').localeCompare(String(b.ts ?? '')));

  interface RawSay {
    say: SayEventLike;
    ext: StoredSuggestion | null;
    turn: number | null;
    state: VisibleState | null;
    plan: AdvicePlan;
    trustedText: string;
  }
  const rawSays: RawSay[] = [];
  for (const say of says) {
    const ext = precedingExtForSay(exts, say);
    const turn = ext?.turn ?? null;
    const state = turn !== null && turn > 0 ? stateAtTurn(actions, input.turnStates, turn) : null;
    const trustedText = trustedSpokenText(say);
    if (trustedText === null) continue;
    const plan = parseSpokenPlan(trustedText, state?.myHand ?? [], {
      oppBoard: state?.oppBoard ?? [],
      myBoard: state?.myBoard ?? [],
    });
    if (!plan.cards.length && !plan.actions.length) continue;
    const enriched = state ? enrichPlan(plan, state) : plan;
    if (!enriched.cards.length && !enriched.actions.length) continue;
    rawSays.push({ say, ext, turn, state, plan: enriched, trustedText });
  }

  const byExt = new Map<string, RawSay[]>();
  for (const r of rawSays) {
    if (r.ext) {
      const list = byExt.get(r.ext.id) ?? [];
      list.push(r);
      byExt.set(r.ext.id, list);
    }
  }

  for (const r of rawSays) {
    const { say, ext, turn, state, plan, trustedText } = r;
    const myActions = actualActionsForTurn(actions, turn);
    let association: StoredSuggestion['association'];
    if (!ext) association = 'unknown';
    else {
      const group = byExt.get(ext.id) ?? [];
      if (group.length > 1) association = 'unknown';
      else if (turn === 0) association = 'unknown';
      else {
        const firstAction = myActions[0];
        if (!firstAction) association = 'unknown';
        else {
          const cmp = compareTimes(say.ts, firstAction, input.gameDate);
          if (cmp === 'before') association = 'spoken_before_action';
          else if (cmp === 'after') association = 'late';
          else association = 'unknown';
        }
      }
    }
    const rules = validatePlanRules(plan, state, turn);
    for (const rr of rules) {
      ruleErrors.push({
        id: `${gameId}|rule|say|${say.cursor ?? say.ts ?? ''}|${rr.kind}|${rr.cardName ?? ''}`,
        gameId,
        turn,
        source: 'speech',
        ...rr,
      });
    }
    const id = `${gameId}|say|${say.cursor ?? say.ts ?? ''}|${shortHash(JSON.stringify(plan), 8)}`;
    const suggestion: StoredSuggestion = {
      id,
      gameId,
      turn,
      source: 'speech',
      ...(say.type ? { eventType: say.type } : {}),
      plan,
      delivered: true,
      spoken: true,
      ...(say.cursor !== undefined ? { spokenCursor: say.cursor } : {}),
      ...(say.ts ? { spokenTs: say.ts } : {}),
      spokenHash: shortHash(trustedText, 16),
      ...(ext ? { associatedExtId: ext.id } : {}),
      association,
    };
    if (association === 'spoken_before_action' && turn !== null && turn > 0 && myActions.length) {
      suggestion.comparison = comparePlanToActions(plan, myActions);
    }
    suggestions.push(suggestion);
  }

  // 扩展建议在无播报时的对照：必须投递事件早于该回合首个我方动作；晚到/无法判断不算对照
  for (const ext of exts) {
    if (ext.comparison || ext.turn === null || ext.turn <= 0) continue;
    if (!ext.plan.cards.length && !ext.plan.actions.length) continue;
    const turnActions = actions.filter((a) => a.who === 'me' && a.turn === ext.turn);
    const myTurnActions = actualActionsForTurn(actions, ext.turn);
    if (!myTurnActions.length) continue;
    const hasSpoken = rawSays.some((r) => r.ext?.id === ext.id || r.turn === ext.turn || r.ext === null);
    if (hasSpoken) continue;
    const firstAction = myTurnActions[0];
    const cmp = compareTimes(ext.ts, firstAction, input.gameDate);
    if (cmp !== 'before') continue;
    ext.comparison = comparePlanToActions(ext.plan, turnActions);
  }

  return { suggestions, ruleErrors };
}

/* ---------- 聚合证据/复盘文本 ---------- */

export interface LearningStatusView {
  enabled: boolean;
  degraded: boolean;
  clearedAt: string | null;
  eligibleGames: number;
  totalFacts: number;
  excludedFacts: number;
  excludedIds: string[];
  preferenceCount: number;
  strategyCount: number;
  suggestionCount: number;
  ruleErrorCount: number;
  recent: { gameId: string; startedAt: string; endedAt: string; myClass: string; oppClass: string; result: LearningResultValue; endedBy: EndedByValue; turns: number; eligible: boolean; excludedReason?: string; excluded?: boolean }[];
  settings: LearningSettings;
}

export function buildStatusView(data: LearningData, settings: LearningSettings, degraded = false): LearningStatusView {
  const agg = aggregateLearning(data, settings);
  const excludedIds = data.excluded ?? [];
  const excludedSet = new Set(excludedIds);
  const resultById = new Map((data.results ?? []).map((r) => [r.gameId, r]));
  const facts = [...(data.facts ?? [])];
  const prefCount = new Set(agg.preferences.filter((p) => p.qualified).map((p) => `${p.scopeKey}|${p.category}|${p.scenarioKey}`)).size;
  const stratCount = agg.strategies.filter((s) => s.displayable).length;
  return {
    enabled: settings.enabled,
    degraded,
    clearedAt: data.clearedAt ?? null,
    eligibleGames: agg.eligibleGames,
    totalFacts: facts.length,
    excludedFacts: agg.excludedGames + excludedIds.filter((id) => !facts.some((f) => f.gameId === id)).length,
    excludedIds,
    preferenceCount: prefCount,
    strategyCount: stratCount,
    suggestionCount: (data.suggestions ?? []).length,
    ruleErrorCount: (data.ruleErrors ?? []).length,
    recent: facts.slice(-12).reverse().map((f) => {
      const r = resultById.get(f.gameId);
      return {
        gameId: f.gameId,
        startedAt: f.startedAt,
        endedAt: f.endedAt,
        myClass: f.myClass,
        oppClass: f.oppClass,
        result: r?.result ?? 'unknown',
        endedBy: r?.endedBy ?? 'unknown',
        turns: r?.turns ?? f.turns,
        eligible: f.eligible,
        ...(f.excludedReason ? { excludedReason: f.excludedReason } : {}),
        excluded: excludedSet.has(f.gameId),
      };
    }),
    settings,
  };
}

function resultLabel(r: LearningResultValue): string {
  if (r === 'won') return '胜';
  if (r === 'lost') return '负';
  if (r === 'tied') return '平';
  return '未知';
}

function endedByLabel(e: EndedByValue): string {
  if (e === 'opponent_conceded') return '对方认输';
  if (e === 'self_conceded') return '我方认输';
  if (e === 'normal') return '正常结束';
  return '结束方式未知';
}

export function formatLearningStatus(data: LearningData, settings: LearningSettings, degraded = false): string {
  if (!settings.enabled) return '对局学习：已暂停（不采集、不引用；已有记录保留但不参与建议、复盘或面板统计；恢复后只学新开局）。';
  const v = buildStatusView(data, settings, degraded);
  const lines: string[] = [];
  lines.push(`对局学习：${v.enabled ? '已启用' : '已暂停（不采集、不引用；已有记录保留但不参与建议）'}`);
  if (v.degraded) lines.push('⚠ 学习存储读取失败，本次从空数据开始（不影响普通陪打）；下次写入会重建。');
  if (v.clearedAt) lines.push(`上次清空：${v.clearedAt}（清空前旧对局补报不会复活）`);
  lines.push(`可用于学习的完整局数：${v.eligibleGames} 局；保留事实 ${v.totalFacts} 局；排除/不可用 ${v.excludedFacts} 局。`);
  lines.push(`达标偏好 ${v.preferenceCount} 条（门槛：同类 ≥${settings.minGames} 局且同一选择占比 ≥${Math.round(settings.minShare * 100)}%）；可展示策略路线 ${v.strategyCount} 条（门槛 ≥${settings.minStrategyGames} 局）。`);
  lines.push(`已记录建议 ${v.suggestionCount} 条；规则错误建议 ${v.ruleErrorCount} 条（单独归档，不回灌）。`);
  if (v.recent.length) {
    lines.push('最近识别到的对局（仅时间/职业/结果/回合，不含昵称）：');
    for (const g of v.recent) {
      const when = (g.startedAt || g.endedAt || '').slice(0, 16).replace('T', ' ');
      const flags = !g.eligible ? ` · 不计学习${g.excludedReason ? `(${g.excludedReason})` : ''}` : g.excluded ? ' · 已排除' : '';
      lines.push(`- ${g.gameId} · ${when} · ${g.myClass || '未知'} vs ${g.oppClass || '未知'} · ${resultLabel(g.result)} · ${g.turns} 回合 · ${endedByLabel(g.endedBy)}${flags}`);
    }
  } else {
    lines.push('还没有识别到对局记录。');
  }
  if (!v.enabled) lines.push('关闭开关期间不会采集新对局，也不会把学习证据注入建议。');
  return lines.join('\n');
}

export function formatLearningEvidence(data: LearningData, settings: LearningSettings, currentScope: ScopeContext): string {
  if (!settings.enabled) return '对局学习已暂停：不展示旧依据、旧偏好或旧策略结论。';
  const agg = aggregateLearning(data, settings);
  const curKey = scopeKeyOf(currentScope);
  const lines: string[] = [];
  lines.push(`当前分组：用户=${normalizeDimension(currentScope.profileKey)} · 模式=${normalizeDimension(currentScope.mode)} · 卡组=${normalizeDimension(currentScope.deckFingerprint)} · 对手职业=${normalizeDimension(currentScope.oppClass)} · 版本=${normalizeDimension(currentScope.versionKey)}`);
  lines.push(`偏好门槛：同类 ≥${settings.minGames} 局且同一选择占比 ≥${Math.round(settings.minShare * 100)}%；策略展示门槛：每条实际路线 ≥${settings.minStrategyGames} 局（仅观察、非因果）。`);

  const currentPrefs = agg.preferences.filter((p) => p.scopeKey === curKey);
  const qualified = currentPrefs.filter((p) => p.qualified);
  const below = currentPrefs.filter((p) => !p.qualified);
  if (qualified.length) {
    lines.push('达标偏好（仅作为相近可行方案的排序/解释，不覆盖斩杀与生存）：');
    for (const p of qualified) {
      lines.push(`- [${p.category}] ${p.scenarioKey}：近 ${p.totalGames} 局中 ${p.games} 局${choiceText(p.category, p.choice)}（${Math.round(p.share * 100)}%）`);
    }
  } else {
    lines.push('当前分组暂无达标偏好。');
  }
  if (below.length) {
    const sample = below.slice(0, 6).map((p) => `${p.category}/${p.scenarioKey}: ${p.games}/${p.totalGames}`).join('；');
    lines.push(`未达阈值（不展示为规律）：${sample}${below.length > 6 ? ' 等' : ''}`);
  }

  const currentStrat = agg.strategies.filter((s) => s.scopeKey === curKey);
  const shown = currentStrat.filter((s) => s.displayable);
  if (shown.length) {
    lines.push('实际路线观察（只统计实际走过的路线；仅观察、非因果、样本量如下；平局/未知单列）：');
    for (const s of shown) lines.push(`- [${s.category}] ${s.scenarioKey} · ${choiceText(s.category, s.route)}：${strategyEvidenceLine(s)}`);
  } else {
    lines.push('当前分组暂无达到展示门槛的策略路线（样本不足不推胜率优劣）。');
  }

  const anyOther = agg.preferences.some((p) => p.scopeKey !== curKey);
  if (anyOther || agg.strategies.some((s) => s.scopeKey !== curKey)) {
    lines.push('其他版本/卡组/对手职业/模式或缺失维度的记录单独成桶，不参与当前统计；可在这次依据里查看其存在：');
    const otherScopes = new Map<string, number>();
    for (const s of [...agg.preferences, ...agg.strategies]) {
      if (s.scopeKey !== curKey) otherScopes.set(s.scopeKey, (otherScopes.get(s.scopeKey) ?? 0) + 1);
    }
    for (const [key, n] of otherScopes) lines.push(`- ${key}（${n} 条统计，仅供查看，不混算）`);
  }
  return lines.join('\n');
}

export interface ReviewView {
  gameId: string | null;
  result: LearningResultValue;
  endedBy: EndedByValue;
  turns: number;
  hasReading: boolean;
  divergence: string | null;
  nextTry: string;
}

/** 生成复盘：一个关键分歧 + 一条下次可试；只用先后事实，不断言采纳/因果。 */
export function buildReview(data: LearningData, settings: LearningSettings, scope: ScopeContext, gameId?: string): ReviewView {
  if (!settings.enabled) return { gameId: null, result: 'unknown', endedBy: 'unknown', turns: 0, hasReading: false, divergence: null, nextTry: '对局学习已暂停，不复盘旧记录。' };
  const facts = data.facts ?? [];
  const target = gameId ? facts.find((f) => f.gameId === gameId) : facts[facts.length - 1];
  if (!target) {
    return { gameId: null, result: 'unknown', endedBy: 'unknown', turns: 0, hasReading: false, divergence: null, nextTry: '还没有可复盘的对局记录。' };
  }
  const res = (data.results ?? []).find((r) => r.gameId === target.gameId);
  const result = res?.result ?? 'unknown';
  const endedBy = res?.endedBy ?? 'unknown';
  const turns = res?.turns ?? target.turns;
  const sugg = (data.suggestions ?? []).filter((s) => s.gameId === target.gameId && s.comparison && s.comparison.outcome !== 'unknown');
  // 优先用先于操作的真实播报；其次才是已投递的扩展建议（明确措辞）
  const usableSpoken = sugg.filter((s) => s.source === 'speech' && s.association === 'spoken_before_action');
  const usableExt = sugg.filter((s) => s.source === 'extension' && s.association === 'delivered');
  const pick = usableSpoken.find((s) => s.comparison!.outcome !== 'match')
    ?? usableExt.find((s) => s.comparison!.outcome !== 'match')
    ?? usableSpoken[0]
    ?? usableExt[0];
  let divergence: string | null = null;
  if (pick?.comparison) {
    const comp = pick.comparison;
    const who = pick.source === 'speech' ? '播报建议' : '已投递建议（未确认播报）';
    const planCards = pick.plan.cards.map((c) => `「${c.name}」`).join('、');
    const intent = planCards || pick.plan.actions.map((a) => ({
      face: '打脸', trade: '解场/交换', resource: '交资源', hold: '保留', lethal: '斩杀', mulligan: '留换牌',
    } as Record<string, string>)[a] ?? a).join('/');
    const actualText = comp.actual.length
      ? comp.actual.map((a) => {
        if (a.kind === 'attack') return `${a.cardName ?? '随从'} 攻击 ${a.targetName ?? (a.targetKind === 'hero' ? '英雄' : '目标')}`;
        return `打出 ${a.cardName ?? '未知牌'}`;
      }).join('、')
      : '无我方动作记录';
    const outcomeText = comp.outcome === 'match' ? '一致' : comp.outcome === 'partial' ? '部分一致' : comp.outcome === 'different' ? '不同/未执行' : '无法判断';
    const unexec = comp.unexecuted.length ? `；未在此后动作记录中出现的建议牌：${comp.unexecuted.map((u) => `「${u.name}」`).join('、')}` : '';
    divergence = `${pick.turn !== null ? `第 ${pick.turn} 回合` : '当时'}${who}${intent ? `（${intent}）` : ''}，随后实际动作为：${actualText}${unexec}（对照：${outcomeText}；仅记录先后顺序，不推断动机或胜负因果）。`;
  } else if (sugg.length === 0) {
    divergence = null;
  }

  // 下次可试：仅基于达标偏好或达到展示门槛的策略；不足就明说
  const agg = aggregateLearning(data, settings);
  const factScope = scopeContextFromFact(target);
  // 显式传旧 gameId 时必须用该事实自己的分组查询，不能用当前版本/卡组 scope 误查。
  const useScope = gameId ? factScope : (scopeKeyOf(scope) ? scope : factScope);
  const prefs = agg.preferences.filter((p) => p.scopeKey === scopeKeyOf(useScope) && p.qualified);
  const strat = agg.strategies.filter((s) => s.scopeKey === scopeKeyOf(useScope) && s.displayable);
  let nextTry: string;
  if (!settings.enabled) nextTry = '对局学习已暂停，暂不引用学习结论。';
  else if (prefs.length) {
    const p = prefs.sort((a, b) => b.games - a.games)[0];
    nextTry = `可试：${preferenceEvidenceLine(p)}；下次遇到同类场面可优先考虑${choiceText(p.category, p.choice)}（仅在合法且无斩杀/生存冲突时参考）。`;
  } else if (strat.length) {
    nextTry = `可试观察：${strategyEvidenceLine(strat.sort((a, b) => b.games - a.games)[0])}。`;
  } else {
    nextTry = `样本不足（当前分组可用局数 ${agg.eligibleGames} 局，偏好门槛 ${settings.minGames} 局、策略门槛 ${settings.minStrategyGames} 局），尚无足够统计支持下一步调整。`;
  }
  return {
    gameId: target.gameId,
    result,
    endedBy,
    turns,
    hasReading: Boolean(divergence),
    divergence,
    nextTry,
  };
}

export function formatReview(v: ReviewView): string {
  if (!v.gameId) return v.nextTry;
  const lines = [
    `复盘对照 ${v.gameId}：结果 ${resultLabel(v.result)}（${endedByLabel(v.endedBy)}）· ${v.turns} 回合。`,
  ];
  if (v.divergence) lines.push(`关键分歧：${v.divergence}`);
  else lines.push('关键分歧：本局没有可核实的建议→动作先后对照（无播报/无已送达建议证据，或证据不足）。');
  lines.push(`下次可试：${v.nextTry}`);
  return lines.join('\n');
}

/* ---------- 本地存储（独立目录、原子写、坏档降级） ---------- */

let tmpWriteSeq = 0;
function writeAtomic(path: string, text: string): void {
  tmpWriteSeq += 1;
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${tmpWriteSeq}-${Math.random().toString(36).slice(2, 8)}`;
  let fd: number | null = null;
  try {
    fd = openSync(tmp, 'w');
    writeFileSync(fd, text, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    let renamed = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { renameSync(tmp, path); renamed = true; break; }
      catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 + attempt * 20);
      }
    }
    if (!renamed) throw new Error('原子替换失败（rename 重试耗尽）');
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* ignore */ } }
    try { unlinkSync(tmp); } catch { /* ignore */ }
  }
}

export interface LearningLogger {
  info?(msg: string): void;
  warn?(msg: string): void;
}

export interface LearningStoreOptions {
  log?: LearningLogger;
  getSettings?: () => LearningSettings;
  now?: () => string;
  /** 仅测试可延长/缩短锁等待上限；正式默认 2s。 */
  lockTimeoutMs?: number;
}

export type RecordGameOutcome = 'recorded' | 'duplicate' | 'cleared' | 'skipped' | 'invalid';

const LOCK_TIMEOUT_MS = 2000;
/** 无主/不可解析锁的短容忍窗口（写锁文件过程中的正常空窗不得当死锁抢走）。 */
const LOCK_UNPARSEABLE_GRACE_MS = 5000;
let lockTokenSeq = 0;

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

function validVisibleStateRuntime(st: unknown): boolean {
  if (!isObj(st)) return false;
  if (typeof st.turn !== 'number' || typeof st.isMyTurn !== 'boolean') return false;
  for (const key of ['myHand', 'myBoard', 'oppBoard'] as const) {
    const arr = st[key];
    if (arr === undefined) continue;
    if (!Array.isArray(arr)) return false;
    for (const item of arr) {
      if (!isObj(item) || typeof item.cardId !== 'string') return false;
      if (typeof item.id !== 'number') return false;
    }
  }
  return true;
}

/** 运行期防御性清洗可见局面：过滤 null/坏元素，名称只留可信卡表规范名，保留 canAttack:false。 */
export function sanitizeVisibleState(state: unknown): VisibleState | undefined {
  if (!isObj(state)) return undefined;
  const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const rawNums = {
    myMana: (state as Record<string, unknown>).myMana as unknown,
    myManaMax: (state as Record<string, unknown>).myManaMax as unknown,
  };
  const hand = (Array.isArray(state.myHand) ? state.myHand : [])
    .filter((x): x is Record<string, unknown> => isObj(x) && typeof x.cardId === 'string')
    .map((c) => ({
      id: num(c.id),
      cardId: String(c.cardId),
      name: trustedCardName(String(c.cardId)) || '',
      cost: num(c.cost),
      ...(c.created === true ? { created: true } : {}),
    }));
  const minion = (m: Record<string, unknown>): VisibleMinionState => ({
    id: num(m.id),
    cardId: String(m.cardId ?? ''),
    name: trustedCardName(String(m.cardId ?? '')) || '',
    atk: num(m.atk),
    health: num(m.health),
    ...(m.taunt === true ? { taunt: true } : {}),
    canAttack: m.canAttack !== false,
    ...(m.stealth === true ? { stealth: true } : {}),
  });
  const board = (arr: unknown): VisibleMinionState[] => (Array.isArray(arr) ? arr : [])
    .filter((x): x is Record<string, unknown> => isObj(x) && typeof x.cardId === 'string')
    .map(minion);
  return {
    turn: num(state.turn),
    isMyTurn: state.isMyTurn === true,
    step: typeof state.step === 'string' ? state.step : '',
    myMana: (typeof rawNums.myMana === 'number' ? rawNums.myMana : rawNums.myMana as never),
    myManaMax: (typeof rawNums.myManaMax === 'number' ? rawNums.myManaMax : rawNums.myManaMax as never),
    myHealth: num(state.myHealth),
    myArmor: num(state.myArmor),
    oppHealth: num(state.oppHealth),
    oppArmor: num(state.oppArmor),
    myHeroAttack: num(state.myHeroAttack),
    myHeroCanAttack: state.myHeroCanAttack === true,
    myHand: hand,
    myBoard: board(state.myBoard),
    oppBoard: board(state.oppBoard),
    oppHandCount: num(state.oppHandCount),
    myDeckCount: num(state.myDeckCount),
    oppDeckCount: num(state.oppDeckCount),
  };
}

/** 深度校验磁盘档：任何嵌套 null/坏对象/非数组都判坏档（降级为空并从下一局重建），不抛到调用方。 */
export function validateLearningData(raw: unknown): LearningData {
  if (!isObj(raw)) throw new Error('根结构不是对象');
  const rawFacts = raw.facts;
  const rawResults = raw.results;
  if (!Array.isArray(rawFacts)) throw new Error('facts 不是数组');
  if (!Array.isArray(rawResults)) throw new Error('results 不是数组');
  for (const f of rawFacts) {
    if (!isObj(f) || typeof f.gameId !== 'string' || !f.gameId) throw new Error('facts 元素缺 gameId');
    if (!Array.isArray(f.actions)) throw new Error('facts.actions 结构无效');
    for (const act of f.actions) {
      if (!isObj(act) || typeof act.seq !== 'number' || typeof act.turn !== 'number' || typeof act.kind !== 'string') {
        throw new Error('facts.actions 结构无效');
      }
      if (act.stateBefore !== undefined && !validVisibleStateRuntime(act.stateBefore)) {
        throw new Error('facts.actions.stateBefore 结构无效');
      }
    }
    if (f.turnStates !== undefined && (!Array.isArray(f.turnStates) || !f.turnStates.every((x) => isObj(x) && typeof x.turn === 'number' && isObj(x.state)))) {
      throw new Error('facts.turnStates 结构无效');
    }
    if (f.turnStates !== undefined) {
      for (const ts of f.turnStates as unknown[]) {
        const st = (ts as { state?: unknown }).state;
        if (!validVisibleStateRuntime(st)) throw new Error('facts.turnStates.state 结构无效');
      }
    }
    if (f.opening !== undefined && f.opening !== null) {
      if (!isObj(f.opening) || !Array.isArray(f.opening.cards)) throw new Error('facts.opening 结构无效');
      for (const c of f.opening.cards as unknown[]) {
        if (!isObj(c) || typeof c.cardId !== 'string' || (c.kept !== null && typeof c.kept !== 'boolean')) throw new Error('facts.opening.cards 结构无效');
      }
    }
    if (typeof f.eligible !== 'boolean') throw new Error('facts.eligible 结构无效');
  }
  for (const r of rawResults) {
    if (!isObj(r) || typeof r.gameId !== 'string' || typeof r.result !== 'string' || typeof r.endedBy !== 'string') {
      throw new Error('results 元素结构无效');
    }
  }
  const rawSuggestions = raw.suggestions ?? [];
  if (!Array.isArray(rawSuggestions)) throw new Error('suggestions 不是数组');
  for (const x of rawSuggestions) {
    if (!isObj(x) || typeof x.id !== 'string' || typeof x.gameId !== 'string' || !isObj(x.plan)
      || !Array.isArray(x.plan.cards) || !Array.isArray(x.plan.actions) || typeof x.association !== 'string') {
      throw new Error('suggestions 元素结构无效');
    }
    for (const c of x.plan.cards as unknown[]) {
      if (!isObj(c) || typeof c.name !== 'string') throw new Error('suggestions.plan.cards 结构无效');
    }
    if (!(x.plan.actions as unknown[]).every((a) => typeof a === 'string')) throw new Error('suggestions.plan.actions 结构无效');
    if (x.comparison !== undefined) {
      if (!isObj(x.comparison) || typeof x.comparison.outcome !== 'string' || !Array.isArray(x.comparison.actual)
        || !(x.comparison.actual as unknown[]).every((a) => isObj(a))) {
        throw new Error('suggestions.comparison 结构无效');
      }
    }
  }
  const rawErrors = raw.ruleErrors ?? [];
  if (!Array.isArray(rawErrors)) throw new Error('ruleErrors 不是数组');
  for (const x of rawErrors) {
    if (!isObj(x) || typeof x.id !== 'string' || typeof x.gameId !== 'string' || typeof x.kind !== 'string' || typeof x.detail !== 'string') {
      throw new Error('ruleErrors 元素结构无效');
    }
  }
  for (const key of ['clearedIds', 'retiredIds', 'skippedIds', 'excluded'] as const) {
    if (raw[key] !== undefined && !isStringArray(raw[key])) throw new Error(`${key} 不是字符串数组`);
  }
  if (raw.derived !== undefined) {
    if (!isObj(raw.derived) || !Array.isArray(raw.derived.preferences) || !Array.isArray(raw.derived.strategies)
      || !(raw.derived.preferences as unknown[]).every((x) => isObj(x)) || !(raw.derived.strategies as unknown[]).every((x) => isObj(x))) {
      throw new Error('derived 结构无效');
    }
  }
  return {
    schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : LEARNING_SCHEMA_VERSION,
    clearedAt: typeof raw.clearedAt === 'string' ? raw.clearedAt : null,
    clearedIds: (raw.clearedIds as string[] | undefined) ?? [],
    retiredIds: (raw.retiredIds as string[] | undefined) ?? [],
    skippedIds: (raw.skippedIds as string[] | undefined) ?? [],
    excluded: (raw.excluded as string[] | undefined) ?? [],
    facts: rawFacts as StoredFact[],
    results: rawResults as StoredResult[],
    suggestions: rawSuggestions as StoredSuggestion[],
    ruleErrors: rawErrors as RuleError[],
    ...(raw.derived ? { derived: raw.derived as DerivedState } : {}),
    ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
  };
}

export class LearningStore {
  readonly dir: string;
  readonly filePath: string;
  readonly barrierPath: string;
  private data: LearningData = emptyLearningData();
  private degraded = false;
  private loaded = false;
  private readonly log?: LearningLogger;
  private readonly getSettings: () => LearningSettings;
  private readonly now: () => string;
  private readonly lockTimeoutMs: number;

  constructor(dir: string, opts: LearningStoreOptions = {}) {
    this.dir = dir;
    this.filePath = join(dir, 'learning.json');
    this.barrierPath = join(dir, 'barrier.json');
    this.log = opts.log;
    this.getSettings = opts.getSettings ?? (() => normalizeLearningSettings({}));
    this.now = opts.now ?? (() => new Date().toISOString());
    const envTimeout = Number(process.env.HEARTHSTONE_LEARNING_LOCK_TIMEOUT_MS
      ?? process.env.COOPANION_LEARNING_LOCK_TIMEOUT_MS);
    this.lockTimeoutMs = Number.isFinite(opts.lockTimeoutMs) && Number(opts.lockTimeoutMs) > 0
      ? Number(opts.lockTimeoutMs)
      : (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : LOCK_TIMEOUT_MS);
  }

  private readBarrierLocked(): string[] {
    try {
      if (!existsSync(this.barrierPath)) return [];
      const raw = JSON.parse(readFileSync(this.barrierPath, 'utf8')) as unknown;
      if (!isObj(raw)) return [];
      const ids = raw.skippedIds;
      if (ids !== undefined && !isStringArray(ids)) return [];
      return (ids as string[] | undefined) ?? [];
    } catch {
      return [];
    }
  }

  private writeBarrierLocked(ids: string[]): void {
    mkdirSync(this.dir, { recursive: true });
    writeAtomic(this.barrierPath, JSON.stringify({ version: 1, skippedIds: [...new Set(ids)].slice(-5000) }, null, 2));
  }

  /** 每次操作前从磁盘重载（锁内读写合并最新；读路径看到原子替换后的完整文件）。 */
  private loadLatest(): void {
    try {
      let base = emptyLearningData();
      if (existsSync(this.filePath)) {
        const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as unknown;
        base = validateLearningData(raw);
      }
      const barrierSkipped = this.readBarrierLocked();
      // skipped 屏障以 barrier.json 为唯一权威（旧 learning.json 里的 skippedIds 不复活已清理的 startKey 别名）
      base.skippedIds = [...new Set(barrierSkipped)];
      this.data = base;
      this.loaded = true;
      this.degraded = false;
    } catch (error) {
      if (!this.degraded) this.log?.warn(`学习记录读取失败，已降级为空数据（不影响普通陪打）：${(error as Error).message}`);
      this.data = emptyLearningData();
      const barrierSkipped = this.readBarrierLocked();
      if (barrierSkipped.length) this.data.skippedIds = barrierSkipped;
      this.loaded = true;
      this.degraded = true;
    }
  }

  private readOptionalText(path: string): string | null {
    try { return readFileSync(path, 'utf8'); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      return `<err:${(error as NodeJS.ErrnoException).code ?? 'unknown'}>`;
    }
  }

  private diskSnapshot(): { learning: string | null; barrier: string | null } {
    return { learning: this.readOptionalText(this.filePath), barrier: this.readOptionalText(this.barrierPath) };
  }

  private assertLockOwned(lock: { path: string; token: string }): void {
    let raw: string;
    try { raw = readFileSync(lock.path, 'utf8'); } catch {
      throw new Error('学习记录锁已丢失（可能被外部清理），本次写入已中止');
    }
    try {
      const info = JSON.parse(raw) as { pid?: unknown; token?: unknown };
      if (info.pid !== process.pid || info.token !== lock.token) {
        throw new Error('学习记录锁已被其他写者替换，本次写入已中止');
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('锁已被其他写者替换')) throw error;
      throw new Error('学习记录锁内容无效（可能被替换），本次写入已中止');
    }
  }

  private releaseLock(lock: { path: string; token: string }): void {
    try {
      const raw = readFileSync(lock.path, 'utf8');
      const info = JSON.parse(raw) as { pid?: unknown; token?: unknown };
      // 只释放自己的锁：绝不删除被替换后的他人锁
      if (info.pid === process.pid && info.token === lock.token) unlinkSync(lock.path);
    } catch { /* 锁已丢失/被替换：保留他人文件，不删 */ }
  }

  private acquireLock(): { path: string; token: string } {
    mkdirSync(this.dir, { recursive: true });
    const lockPath = join(this.dir, 'learning.lock');
    const deadline = Date.now() + this.lockTimeoutMs;
    for (;;) {
      const token = `${process.pid}-${Date.now()}-${++lockTokenSeq}-${Math.random().toString(36).slice(2, 10)}`;
      try {
        const fd = openSync(lockPath, 'wx');
        try {
          writeFileSync(fd, JSON.stringify({ pid: process.pid, token, at: Date.now() }), 'utf8');
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        return { path: lockPath, token };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'EEXIST' && code !== 'EPERM' && code !== 'EACCES') throw error;
      }
      // 只有确认持有进程已死才可回收；PID 存活（含 EPERM）无论锁龄多大都不抢活锁。
      // 无主/不可解析的锁只在短容忍窗口后回收，避免把刚 open 尚未写完的活锁当死锁。
      try {
        const raw = readFileSync(lockPath, 'utf8');
        let info: { pid?: unknown; token?: unknown } | null = null;
        try { info = JSON.parse(raw) as { pid?: unknown; token?: unknown }; } catch { info = null; }
        const pid = info && typeof info.pid === 'number' && Number.isSafeInteger(info.pid) && info.pid > 0 ? info.pid : null;
        if (pid !== null) {
          let alive = true;
          if (pid !== process.pid) {
            try { process.kill(pid, 0); alive = true; }
            catch (e) { alive = (e as NodeJS.ErrnoException).code === 'EPERM'; }
          }
          if (!alive) {
            // 仅当文件仍写着这把死锁的 token 才条件回收，防误删别人刚拿到的新锁
            try {
              const current = JSON.parse(readFileSync(lockPath, 'utf8')) as { pid?: unknown; token?: unknown };
              if (current.pid === pid && current.token === info.token) unlinkSync(lockPath);
            } catch { /* 已被他人回收/替换 */ }
            continue;
          }
          // 活锁：只能等它释放或超时明确失败，绝不按锁龄回收
        } else {
          const age = Date.now() - statSync(lockPath).mtimeMs;
          if (age > LOCK_UNPARSEABLE_GRACE_MS) {
            try {
              const again = readFileSync(lockPath, 'utf8');
              let parsedAgain: unknown = null;
              try { parsedAgain = JSON.parse(again); } catch { parsedAgain = null; }
              if (!isObj(parsedAgain) || typeof parsedAgain.pid !== 'number') unlinkSync(lockPath);
            } catch { /* 被替换成有效锁或已删 */ }
            continue;
          }
        }
      } catch {
        // 锁文件不存在（刚释放）或正在替换：短暂重试
      }
      if (Date.now() >= deadline) {
        throw new Error('学习记录锁等待超时（另一写者占用中，本次操作未执行）');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 12);
    }
  }

  private persistOrThrow(lock: { path: string; token: string }): void {
    this.assertLockOwned(lock);
    const settings = this.getSettings();
    const agg = aggregateLearning(this.data, settings);
    this.data.derived = {
      preferences: agg.preferences,
      strategies: agg.strategies,
      eligibleGames: agg.eligibleGames,
      generatedAt: this.now(),
    };
    this.data.updatedAt = this.now();
    this.data.schemaVersion = LEARNING_SCHEMA_VERSION;
    try {
      mkdirSync(this.dir, { recursive: true });
      writeAtomic(this.filePath, JSON.stringify(this.data, null, 2));
      this.degraded = false;
    } catch (error) {
      this.log?.warn(`学习记录写盘失败：${(error as Error).message}`);
      throw new Error(`学习记录写盘失败：${(error as Error).message}`);
    }
  }

  /** 跨进程互斥的读-改-写事务：锁内重载最新盘、修改、写前校验锁所有权与盘上版本、写盘/回滚。 */
  private mutate<T>(fn: (data: LearningData) => T, shouldSave: (result: T) => boolean = () => true): T {
    const lock = this.acquireLock();
    try {
      this.loadLatest();
      const before = this.diskSnapshot();
      const backup = JSON.stringify(this.data);
      try {
        const result = fn(this.data);
        if (shouldSave(result)) {
          this.assertLockOwned(lock);
          const now = this.diskSnapshot();
          if (now.learning !== before.learning || now.barrier !== before.barrier) {
            throw new Error('学习记录在事务期间被外部修改，已中止写入（不覆盖新状态）');
          }
          this.persistOrThrow(lock);
        }
        return result;
      } catch (error) {
        this.data = JSON.parse(backup) as LearningData;
        throw error;
      }
    } finally {
      this.releaseLock(lock);
    }
  }

  get isDegraded(): boolean {
    this.loadLatest();
    return this.degraded;
  }

  snapshotData(): LearningData {
    this.loadLatest();
    return JSON.parse(JSON.stringify(this.data)) as LearningData;
  }

  recordGame(fact: StoredFact, result: StoredResult): RecordGameOutcome {
    if (!fact || typeof fact.gameId !== 'string' || !fact.gameId) return 'invalid';
    return this.mutate((data) => {
      if (data.clearedIds.includes(fact.gameId)) return 'cleared';
      if ((data.skippedIds ?? []).includes(fact.gameId)) return 'skipped';
      if (data.retiredIds.includes(fact.gameId)) return 'duplicate';
      if (data.facts.some((f) => f.gameId === fact.gameId)) return 'duplicate';
      data.facts.push({ ...fact, schemaVersion: LEARNING_SCHEMA_VERSION, recordedAt: this.now() });
      data.results = data.results.filter((r) => r.gameId !== fact.gameId);
      data.results.push({ ...result, gameId: fact.gameId, turns: result.turns ?? fact.turns });
      const keep = Math.max(1, this.getSettings().keepGames);
      if (data.facts.length > keep) {
        const removed = data.facts.slice(0, data.facts.length - keep);
        const removedIds = new Set(removed.map((f) => f.gameId));
        data.facts = data.facts.slice(-keep);
        data.results = data.results.filter((r) => !removedIds.has(r.gameId));
        data.suggestions = data.suggestions.filter((s) => !removedIds.has(s.gameId));
        data.ruleErrors = data.ruleErrors.filter((r) => !removedIds.has(r.gameId));
        // 持久墓碑：淘汰旧局补报/回放不得重新入库或挤掉新局
        const retired = new Set([...data.retiredIds, ...removedIds]);
        data.retiredIds = [...retired].slice(-5000);
      }
      return 'recorded';
    }, (outcome) => outcome === 'recorded');
  }

  /** 暂停局跳过屏障：只写 barrier.json（哈希 gameId/别名），不改 learning.json。 */
  skipGame(gameId: string, aliases: readonly string[] = []): boolean {
    const wanted = [gameId, ...aliases].filter((x) => typeof x === 'string' && x);
    if (!wanted.length) return false;
    const lock = this.acquireLock();
    try {
      const beforeBarrier = this.readOptionalText(this.barrierPath);
      const ids = this.readBarrierLocked();
      let changed = false;
      for (const id of wanted) {
        if (!ids.includes(id)) { ids.push(id); changed = true; }
      }
      if (changed) {
        this.assertLockOwned(lock);
        if (this.readOptionalText(this.barrierPath) !== beforeBarrier) {
          throw new Error('暂停跳过屏障在事务期间被外部修改，已中止写入');
        }
        this.writeBarrierLocked(ids);
      }
      if (this.loaded) this.data.skippedIds = [...new Set([...(this.data.skippedIds ?? []), ...wanted])];
      return true;
    } catch (error) {
      this.log?.warn(`暂停局跳过屏障写入失败：${(error as Error).message}`);
      return false;
    } finally {
      this.releaseLock(lock);
    }
  }

  isSkippedGame(gameId: string): boolean {
    this.loadLatest();
    return (this.data.skippedIds ?? []).includes(gameId);
  }

  /**
   * 解析清空/暂停屏障命中（含 early startKey 别名），并把别名提升为最终 gameId：
   * 同一局 Final/Start 都受挡，但清理别名后次日同时间另一局不会被误挡。
   */
  resolveLearningBlock(gameId: string, aliases: readonly string[] = []): { blocked: boolean; reason: 'cleared' | 'skipped' | null } {
    const lock = this.acquireLock();
    try {
      this.loadLatest();
      const als = aliases.filter((x) => typeof x === 'string' && x && x !== gameId);
      const directCleared = (this.data.clearedIds ?? []).includes(gameId);
      const directSkipped = (this.data.skippedIds ?? []).includes(gameId);
      const aliasCleared = als.filter((a) => (this.data.clearedIds ?? []).includes(a));
      const aliasSkipped = als.filter((a) => (this.data.skippedIds ?? []).includes(a));
      if (!directCleared && !directSkipped && !aliasCleared.length && !aliasSkipped.length) {
        return { blocked: false, reason: null };
      }
      const reason: 'cleared' | 'skipped' = (directCleared || aliasCleared.length) ? 'cleared' : 'skipped';
      const before = this.diskSnapshot();
      const barrierIds = this.readBarrierLocked();
      const cleaned = barrierIds.filter((id) => !als.includes(id));
      if (directSkipped || aliasSkipped.length) {
        if (!cleaned.includes(gameId)) cleaned.push(gameId);
      }
      const barrierChanged = JSON.stringify(cleaned) !== JSON.stringify(barrierIds);
      if (barrierChanged) {
        this.assertLockOwned(lock);
        if (this.readOptionalText(this.barrierPath) !== before.barrier) {
          throw new Error('跳过屏障在事务期间被外部修改，已中止写入');
        }
        this.writeBarrierLocked(cleaned);
        if (this.loaded) this.data.skippedIds = [...cleaned];
      }
      const needClearedPromote = (directCleared || aliasCleared.length) && aliasCleared.length > 0;
      const needClearedClean = (this.data.clearedIds ?? []).some((id) => als.includes(id));
      if (needClearedPromote || needClearedClean) {
        const backup = JSON.stringify(this.data);
        try {
          if (needClearedPromote) {
            this.data.clearedIds = [...new Set([
              ...(this.data.clearedIds ?? []).filter((id) => !als.includes(id)), gameId,
            ])];
          } else if (needClearedClean) {
            this.data.clearedIds = (this.data.clearedIds ?? []).filter((id) => !als.includes(id));
          }
          this.data.skippedIds = (this.data.skippedIds ?? []).filter((id) => !als.includes(id));
          this.assertLockOwned(lock);
          const expectedBarrier = barrierChanged ? this.readOptionalText(this.barrierPath) : before.barrier;
          const now = this.diskSnapshot();
          if (now.learning !== before.learning || now.barrier !== expectedBarrier) {
            throw new Error('学习记录在事务期间被外部修改，已中止写入（不覆盖新状态）');
          }
          this.persistOrThrow(lock);
        } catch (error) {
          this.data = JSON.parse(backup) as LearningData;
          throw error;
        }
      }
      return { blocked: true, reason };
    } finally {
      this.releaseLock(lock);
    }
  }

  /** 清空/暂停屏障是否命中（支持 startKey/finalKey 别名）。 */
  isGameBlocked(gameId: string, aliases: readonly string[] = []): boolean {
    this.loadLatest();
    const all = [gameId, ...aliases].filter(Boolean);
    return all.some((id) => (this.data.clearedIds ?? []).includes(id) || (this.data.skippedIds ?? []).includes(id));
  }

  recordSuggestions(gameId: string, suggestions: StoredSuggestion[], ruleErrors: RuleError[] = []): void {
    this.mutate((data) => {
      if (!data.facts.some((f) => f.gameId === gameId)) return false;
      let changed = false;
      const seen = new Set(data.suggestions.map((s) => s.id));
      for (const s of suggestions) {
        if (!s || seen.has(s.id)) continue;
        seen.add(s.id);
        data.suggestions.push({ ...s, gameId });
        changed = true;
      }
      const seenErr = new Set(data.ruleErrors.map((r) => r.id));
      for (const r of ruleErrors) {
        if (!r || seenErr.has(r.id)) continue;
        seenErr.add(r.id);
        data.ruleErrors.push({ ...r, gameId });
        changed = true;
      }
      return changed;
    }, (changed) => changed);
  }

  exclude(gameId: string): boolean {
    return this.mutate((data) => {
      if (!data.facts.some((f) => f.gameId === gameId)) return false;
      data.excluded = [...new Set([...data.excluded, gameId])];
      return true;
    }, (changed) => changed);
  }

  include(gameId: string): boolean {
    return this.mutate((data) => {
      if (!data.excluded.includes(gameId)) return false;
      data.excluded = data.excluded.filter((x) => x !== gameId);
      return true;
    }, (changed) => changed);
  }

  rebuild(): DerivedState {
    return this.mutate((data) => {
      const agg = aggregateLearning(data, this.getSettings());
      data.derived = {
        preferences: agg.preferences,
        strategies: agg.strategies,
        eligibleGames: agg.eligibleGames,
        generatedAt: this.now(),
      };
      return data.derived;
    });
  }

  /** 清空；写盘失败返回 false 且回滚（不报成功、不丢旧数据）。extraIds 可带当前进行中对局 id 作屏障。 */
  clear(extraIds: readonly string[] = []): boolean {
    try {
      return this.mutate((data) => {
        const ts = this.now();
        const tomb = new Set<string>([
          ...data.clearedIds,
          ...data.facts.map((f) => f.gameId),
          ...data.results.map((r) => r.gameId),
          ...extraIds.filter(Boolean),
        ]);
        const retired = data.retiredIds.slice(-5000);
        const skipped = [...new Set([...(data.skippedIds ?? []), ...this.readBarrierLocked()])].slice(-5000);
        this.data = {
          ...emptyLearningData(),
          clearedAt: ts,
          clearedIds: [...tomb].slice(-5000),
          retiredIds: retired,
          skippedIds: skipped,
        };
        return true;
      }, (ok) => ok);
    } catch {
      return false;
    }
  }

  status(): LearningStatusView {
    this.loadLatest();
    const settings = this.getSettings();
    const view = buildStatusView(this.data, settings, this.degraded);
    if (!settings.enabled) {
      // 暂停不引用旧统计/旧复盘：展示层一律置零
      return { ...view, eligibleGames: 0, preferenceCount: 0, strategyCount: 0, suggestionCount: 0, ruleErrorCount: 0, recent: [] };
    }
    return view;
  }

  formatStatus(): string {
    this.loadLatest();
    const settings = this.getSettings();
    if (!settings.enabled) return '对局学习：已暂停（不采集、不引用；已有记录保留但不参与建议、复盘或面板统计；恢复后只学新开局）。';
    return formatLearningStatus(this.data, settings, this.degraded);
  }

  formatEvidence(scope: ScopeContext): string {
    this.loadLatest();
    const settings = this.getSettings();
    if (!settings.enabled) return '对局学习已暂停：不展示旧依据、旧偏好或旧策略结论。';
    return formatLearningEvidence(this.data, settings, scope);
  }

  adviceContext(scope: ScopeContext, input: LearningAdviceInput): LearningAdviceContext {
    this.loadLatest();
    return buildLearningAdviceContext(this.data, this.getSettings(), scope, input);
  }

  review(scope: ScopeContext, gameId?: string): ReviewView {
    this.loadLatest();
    if (!this.getSettings().enabled) {
      return { gameId: null, result: 'unknown', endedBy: 'unknown', turns: 0, hasReading: false, divergence: null, nextTry: '对局学习已暂停，不复盘旧记录。' };
    }
    return buildReview(this.data, this.getSettings(), scope, gameId);
  }

  formatReview(scope: ScopeContext, gameId?: string): string {
    this.loadLatest();
    if (!this.getSettings().enabled) return '对局学习已暂停：不复盘旧记录，也不引用旧偏好或策略。';
    return formatReview(buildReview(this.data, this.getSettings(), scope, gameId));
  }

  aggregate(): AggregateResult {
    this.loadLatest();
    return aggregateLearning(this.data, this.getSettings());
  }

  storageStat(zh: boolean): string {
    this.loadLatest();
    const enabled = this.getSettings().enabled;
    if (!enabled) return zh ? '已暂停（记录保留但不引用）' : 'Paused (records kept, not used)';
    const facts = this.data.facts.length;
    const prefs = this.data.derived?.preferences?.filter((p) => p.qualified).length ?? 0;
    const strats = this.data.derived?.strategies?.filter((s) => s.displayable).length ?? 0;
    if (zh) return `${facts} 局事实 · ${prefs} 条偏好 · 开`;
    return `${facts} match facts · ${prefs} preferences · on`;
  }

  static toFactActions(actions: readonly ActionRecord[]): FactAction[] {
    return actions.map((a) => {
      const trustedName = trustedCardName(a.cardId);
      const targetKind = a.targetKind;
      const trustedTarget = targetKind && targetKind !== 'hero' && !/^HERO_/i.test(a.targetCardId ?? '') ? trustedCardName(a.targetCardId) : undefined;
      const creatorToken = a.creatorName ? resolveTrustedCardToken(a.creatorName) : null;
      const creatorName = creatorToken && creatorToken.name === a.creatorName ? creatorToken.name : undefined;
      const stateBefore = a.stateBefore ? sanitizeVisibleState(a.stateBefore) : undefined;
      return {
        seq: a.seq,
        turn: a.turn,
        who: a.who,
        kind: a.kind,
        ...(a.entityId !== undefined ? { entityId: a.entityId } : {}),
        ...(a.cardId ? { cardId: a.cardId } : {}),
        ...(trustedName ? { cardName: trustedName } : {}),
        ...(a.targetEntityId !== undefined ? { targetEntityId: a.targetEntityId } : {}),
        ...(a.targetCardId ? { targetCardId: a.targetCardId } : {}),
        ...(trustedTarget ? { targetName: trustedTarget } : {}),
        ...(targetKind ? { targetKind } : {}),
        ...(a.cost !== undefined ? { cost: a.cost } : {}),
        ...(a.atk !== undefined ? { atk: a.atk } : {}),
        ...(a.health !== undefined ? { health: a.health } : {}),
        ...(a.actionSource ? { source: a.actionSource } : {}),
        ...(a.autoCast ? { autoCast: true } : {}),
        ...(a.created ? { created: true } : {}),
        ...(creatorName ? { creatorName } : {}),
        ...(a.logTime ? { logTime: a.logTime } : {}),
        ...(a.observedAt ? { observedAt: a.observedAt } : {}),
        ...(stateBefore ? { stateBefore } : {}),
      };
    });
  }
}

/** 构建事实时从 GameSnapshot 抽可见局面。 */
export function visibleStateFromGame(s: GameSnapshot): VisibleState {
  const minionView = (m: GameSnapshot['me']['minions'][number]): VisibleMinionState => ({
    id: m.id,
    cardId: m.cardId,
    name: trustedCardName(m.cardId) || '',
    atk: m.atk,
    health: m.health,
    ...(m.taunt ? { taunt: true } : {}),
    canAttack: m.canAttack !== false,
    ...(m.stealth ? { stealth: true } : {}),
  });
  return {
    turn: s.turn,
    isMyTurn: s.isMyTurn,
    step: s.step,
    myMana: s.me.mana,
    myManaMax: s.me.manaMax,
    myHealth: s.me.health,
    myArmor: s.me.armor,
    oppHealth: s.opponent.health,
    oppArmor: s.opponent.armor,
    myHeroAttack: Math.max(s.me.heroAttack, s.me.weapon?.atk ?? 0),
    myHeroCanAttack: Math.max(s.me.heroAttack, s.me.weapon?.atk ?? 0) > 0,
    myHand: (s.me.handCards ?? []).filter((c) => c && typeof c === 'object').map((c) => ({
      id: c.id,
      cardId: c.cardId,
      name: trustedCardName(c.cardId) || '',
      cost: c.cost,
      ...(c.created ? { created: true } : {}),
    })),
    myBoard: s.me.minions.map(minionView),
    oppBoard: s.opponent.minions.map(minionView),
    oppHandCount: s.opponent.handCount,
    myDeckCount: s.me.deckCount,
    oppDeckCount: s.opponent.deckCount,
  };
}
