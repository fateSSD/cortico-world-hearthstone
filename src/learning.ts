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
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { cardName, cardNote } from './effects.ts';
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
  cards: { name: string; cardId?: string; entityId?: number }[];
  actions: string[];
  /** 播报里明确提到的随从目标名（如「撞 6/6 的钢铁魔像」→ 钢铁魔像），用于核验目标是否在场。 */
  targetName?: string;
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
  oppClass: string;
  versionKey: string;
}

export function scopeContextFromFact(fact: StoredFact): ScopeContext {
  return {
    profileKey: normalizeDimension(fact.profileKey || (fact.localPlayerId !== 'unknown' ? `local:${fact.localPlayerId}` : 'unknown')),
    mode: normalizeDimension(fact.mode),
    deckFingerprint: normalizeDimension(fact.deckFingerprint),
    oppClass: normalizeDimension(fact.oppClass),
    versionKey: normalizeDimension(fact.versionKey),
  };
}

export function scopeKeyOf(scope: ScopeContext): string {
  return [
    `user=${normalizeDimension(scope.profileKey)}`,
    `mode=${normalizeDimension(scope.mode)}`,
    `deck=${normalizeDimension(scope.deckFingerprint)}`,
    `opp=${normalizeDimension(scope.oppClass)}`,
    `ver=${normalizeDimension(scope.versionKey)}`,
  ].join('|');
}

export interface LearningData {
  schemaVersion: number;
  clearedAt?: string | null;
  clearedIds: string[];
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
    excluded: [],
    facts: [],
    results: [],
    suggestions: [],
    ruleErrors: [],
  };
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

  // 1) 起手留换
  if (fact.opening && Array.isArray(fact.opening.cards) && fact.opening.cards.length) {
    const counts = new Map<string, number>();
    for (const c of fact.opening.cards) counts.set(c.cardId, (counts.get(c.cardId) ?? 0) + 1);
    let seq = 0;
    for (const c of fact.opening.cards) {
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

  // 2) 解场或打脸
  for (const turn of turnList(actions, fact.turnStates)) {
    const myAttacks = actions.filter((a) => a.who === 'me' && a.kind === 'attack' && a.turn === turn);
    if (!myAttacks.length) continue;
    const state = stateAtTurn(actions, fact.turnStates, turn);
    if (!state) continue;
    const oppMinions = state.oppBoard ?? [];
    if (!oppMinions.length) continue;
    // 对手有嘲讽：攻击被强制导向嘲讽/无法直接选脸，不计偏好样本
    if (oppMinions.some((m) => m.taunt)) continue;
    const myAttacker = (state.myBoard ?? []).some((m) => m.canAttack !== false && m.atk > 0)
      || (state.myHeroCanAttack === true && (state.myHeroAttack ?? 0) > 0);
    if (!myAttacker) continue;
    const first = myAttacks.find((a) => a.targetKind === 'hero' || a.targetKind === 'minion');
    if (!first) continue;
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
    // 只有我方回合的行动快照才作为回合起点；state.turn 对不上时不超过 1 回合误差也拒绝
    if (state.turn !== turn) continue;
    // 硬币/已生成牌只要在手里也可能是可主动打出的资源牌，不按 created 排除（自动施放在出手动作上排除）。
    const hand = state.myHand.slice();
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
    // 只排除自动施放；玩家主动打出的硬币/衍生物/已生成牌照算「交资源」。
    const played = actions.filter((a) =>
      a.who === 'me' && a.turn === turn && (a.kind === 'play' || a.kind === 'weapon')
      && !a.autoCast && a.source !== 'auto_cast');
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

  // trade_face 场景
  const hasOppMinions = (input.oppBoard ?? []).length > 0;
  const hasTaunt = (input.oppBoard ?? []).some((m) => m.taunt);
  const canAttack = (input.myBoard ?? []).some((m) => m.canAttack !== false && m.atk > 0)
    || (input.myHeroCanAttack === true && (input.myHeroAttack ?? 0) > 0);
  if (hasOppMinions && !hasTaunt && canAttack) {
    pushScenario('trade_face', tradeFaceScenarioKey(input));
  }

  // resource 场景
  const hand = (input.myHand ?? []).filter((c) => !c.created);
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

function extractCardList(segment: string): string[] {
  const out: string[] = [];
  for (const part of segment.split(/[、,，]/)) {
    const token = cleanCardToken(part);
    if (!token || token.length < 2 || token.length > 24) continue;
    if (ADVICE_CARD_STOP.test(token)) continue;
    if (/^\d+\/\d+/.test(token)) continue;
    if (!out.includes(token)) out.push(token);
  }
  return out;
}

export function parseAdviceTextPlan(text: string): AdvicePlan {
  const src = String(text ?? '');
  const cards: { name: string }[] = [];
  const actions: string[] = [];
  let kind: AdvicePlan['kind'] = 'unknown';

  const after = /按费打[:：]\s*([^\n。]+)/.exec(src);
  if (after) {
    kind = 'develop';
    actions.push('resource');
    for (const n of extractCardList(after[1])) cards.push({ name: n });
  }
  const trade = /先换[:：]\s*([^\n。]+)/.exec(src);
  if (trade) {
    kind = kind === 'unknown' ? 'trade' : kind;
    actions.push('trade');
    const first = cleanCardToken(trade[1].split(/\s+打\s+|→|->/)[0] ?? '');
    if (first && first.length >= 2 && first.length <= 24 && !ADVICE_CARD_STOP.test(first) && !/^\d+\/\d+/.test(first)) cards.push({ name: first });
  }
  const clear = /清场[:：]\s*([^\n。]+)/.exec(src);
  if (clear) {
    if (kind === 'unknown') kind = 'trade';
    actions.push('trade');
    const first = cleanCardToken(clear[1].split(/[，,。]/)[0] ?? '');
    if (first && first.length >= 2 && first.length <= 24 && !ADVICE_CARD_STOP.test(first)) cards.push({ name: first });
  }
  if (/能斩杀/.test(src)) { kind = 'lethal'; actions.push('lethal'); }
  if (/危险[:：]/.test(src)) { if (kind === 'unknown') kind = 'danger'; actions.push('hold'); }
  if (/打脸|砸脸|走脸|抢脸/.test(src)) actions.push('face');
  if (/留着|别乱花|别急着|先别/.test(src)) actions.push('hold');
  if (/换掉|换牌|留牌/.test(src)) actions.push('mulligan');
  const keepLine = /建议留\s*([^，。\n；]+)/.exec(src);
  if (keepLine) {
    kind = kind === 'unknown' ? 'hold' : kind;
    actions.push('mulligan');
    for (const n of extractCardList(keepLine[1])) cards.push({ name: n });
  }
  const tossLine = /换掉\s*([^，。\n；]+)/.exec(src);
  if (tossLine && /建议|换牌/.test(src)) {
    if (kind === 'unknown') kind = 'hold';
    actions.push('mulligan');
    for (const n of extractCardList(tossLine[1])) cards.push({ name: n });
  }
  if (/建议全换/.test(src)) { if (kind === 'unknown') kind = 'hold'; actions.push('mulligan'); }
  const uniqCards = cards.filter((c, i) => cards.findIndex((x) => x.name === c.name) === i);
  return { kind, cards: uniqCards, actions: [...new Set(actions)] };
}

/** 从真实播报文本抽结构化方案：只认当时可见手牌里的牌名 + 动作意图；不保留原文。 */
export function parseSpokenPlan(text: string, visibleHand: readonly VisibleHandCardState[]): AdvicePlan {
  const src = String(text ?? '');
  const cards: { name: string; cardId?: string; entityId?: number }[] = [];
  const hand = [...visibleHand]
    .filter((c) => c.cardId && !isCoinCardId(c.cardId))
    .sort((a, b) => (b.name?.length ?? 0) - (a.name?.length ?? 0));
  for (const h of hand) {
    const name = h.name || cardName(h.cardId) || '';
    if (!name || name.length < 2) continue;
    if (!src.includes(name)) continue;
    if (cards.some((c) => sameCardName(c.name, name))) continue;
    cards.push({ name, cardId: h.cardId, entityId: h.id });
  }
  const actions: string[] = [];
  if (/斩杀|秒了|够斩/.test(src)) actions.push('lethal');
  if (/打脸|打头|走脸|抢脸|踹脸|砸脸|脸上/.test(src)) actions.push('face');
  if (/撞|换掉|解掉|交换|过墙|清掉|解场/.test(src)) actions.push('trade');
  if (/留着|别乱花|先别|省着|留着清场/.test(src)) actions.push('hold');
  if (/换掉|换掉它|留牌/.test(src)) actions.push('mulligan');
  if (!actions.length && cards.length) actions.push('resource');
  let kind: AdvicePlan['kind'] = 'unknown';
  if (actions.includes('lethal')) kind = 'lethal';
  else if (actions.includes('trade')) kind = 'trade';
  else if (actions.includes('hold')) kind = 'hold';
  else if (cards.length) kind = 'develop';
  // 目标名：明确「撞…的 X」时记下，供目标合法性核验（不存整段文本）
  let targetName: string | undefined;
  const tm = /撞[^，。,.]*?的\s*([^\s，。,.、；;]{2,12})/.exec(src);
  if (tm && tm[1]) targetName = tm[1].replace(/[，。,.、；;]$/g, '');
  return { kind, cards, actions: [...new Set(actions)], ...(targetName ? { targetName } : {}) };
}

function enrichPlan(plan: AdvicePlan, state: VisibleState | null): AdvicePlan {
  if (!state) return plan;
  const hand = state.myHand ?? [];
  const board = [...(state.myBoard ?? []), ...(state.oppBoard ?? [])];
  return {
    ...plan,
    cards: plan.cards.map((c) => {
      if (c.entityId !== undefined || !c.name) return c;
      const inHand = hand.find((h) => (h.cardId && c.cardId && h.cardId === c.cardId) || sameCardName(h.name || cardName(h.cardId), c.name));
      if (inHand) return { ...c, cardId: c.cardId ?? inHand.cardId, entityId: inHand.id };
      const onBoard = board.find((m) => (m.cardId && c.cardId && m.cardId === c.cardId) || sameCardName(m.name || cardName(m.cardId), c.name));
      if (onBoard) return { ...c, cardId: c.cardId ?? onBoard.cardId };
      return c;
    }),
  };
}

export function validatePlanRules(plan: AdvicePlan, state: VisibleState | null, turn: number | null): Omit<RuleError, 'id' | 'gameId' | 'turn' | 'source'>[] {
  if (!state) return [];
  const out: Omit<RuleError, 'id' | 'gameId' | 'turn' | 'source'>[] = [];
  const hand = state.myHand ?? [];
  const board = state.myBoard ?? [];
  const coins = hand.filter((c) => isCoinCardId(c.cardId) && c.cost <= 1).length;
  const budget = (Number(state.myMana) || 0) + coins;
  const manaKnown = Number(state.myManaMax) > 0 || Number(state.myMana) > 0;
  for (const card of plan.cards) {
    const inHand = hand.find((h) => (card.cardId && h.cardId === card.cardId) || (card.entityId !== undefined && h.id === card.entityId) || sameCardName(h.name || cardName(h.cardId), card.name));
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
    const onOppBoard = (state.oppBoard ?? []).some((m) => sameCardName(m.name || cardName(m.cardId), plan.targetName));
    const onMyBoard = (state.myBoard ?? []).some((m) => sameCardName(m.name || cardName(m.cardId), plan.targetName));
    if (!onOppBoard && !onMyBoard) {
      out.push({ kind: 'invalid_target', detail: `提到的目标「${plan.targetName}」不在当时可见场面里` });
    }
  }
  return out;
}

function actionTimeOf(a: FactAction): { iso?: number; tod?: number } {
  let iso: number | undefined;
  if (a.observedAt) {
    const t = Date.parse(a.observedAt);
    if (Number.isFinite(t)) iso = t;
  }
  let tod: number | undefined;
  if (a.logTime) {
    const m = /^(\d{2}):(\d{2}):(\d{2})/.exec(a.logTime);
    if (m) tod = (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000;
  }
  return { iso, tod };
}

function sayTimeOf(ts: string | undefined): { iso?: number; tod?: number } {
  if (!ts) return {};
  const iso = Date.parse(ts);
  let tod: number | undefined;
  const m = /T(\d{2}):(\d{2}):(\d{2})/.exec(ts);
  if (m) tod = (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000;
  return { ...(Number.isFinite(iso) ? { iso } : {}), ...(tod !== undefined ? { tod } : {}) };
}

type Order = 'before' | 'after' | 'unknown';

function compareTimes(sayTs: string | undefined, action: FactAction): Order {
  const s = sayTimeOf(sayTs);
  const a = actionTimeOf(action);
  if (s.iso !== undefined && a.iso !== undefined) {
    return s.iso <= a.iso ? 'before' : 'after';
  }
  if (s.tod !== undefined && a.tod !== undefined) {
    return s.tod <= a.tod ? 'before' : 'after';
  }
  return 'unknown';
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
}

export interface SayEventLike {
  cursor?: number;
  ts?: string;
  type?: string;
  source?: string;
  text: string;
  meta?: Record<string, unknown>;
}

export interface CorrelateInput {
  gameId: string;
  actions: readonly FactAction[];
  turnStates?: readonly { turn: number; state: VisibleState }[];
  deliveredEvents: readonly DeliveredEventLike[];
  says: readonly SayEventLike[];
}

export interface CorrelateOutput {
  suggestions: StoredSuggestion[];
  ruleErrors: RuleError[];
}

function actualActionsForTurn(actions: readonly FactAction[], turn: number | null): FactAction[] {
  return actions.filter((a) => a.who === 'me'
    && (a.kind === 'play' || a.kind === 'weapon' || a.kind === 'attack' || a.kind === 'hero-power')
    && (turn === null || a.turn === turn));
}

export function comparePlanToActions(plan: AdvicePlan, actions: readonly FactAction[]): AdviceComparison {
  const actual = actualActionsForTurn(actions, null).map((a) => ({
    seq: a.seq,
    turn: a.turn,
    kind: a.kind,
    ...(a.cardName ? { cardName: a.cardName } : {}),
    ...(a.targetKind ? { targetKind: a.targetKind } : {}),
    ...(a.targetName ? { targetName: a.targetName } : {}),
  }));
  const plays = actions.filter((a) => a.who === 'me' && (a.kind === 'play' || a.kind === 'weapon'));
  const attacks = actions.filter((a) => a.who === 'me' && a.kind === 'attack');
  const executed: { name: string; entityId?: number }[] = [];
  const unexecuted: { name: string }[] = [];
  for (const card of plan.cards) {
    const hit = plays.find((a) => {
      if (card.entityId !== undefined && a.entityId !== undefined) return a.entityId === card.entityId;
      if (card.cardId && a.cardId) return card.cardId === a.cardId && (!card.cardId || sameCardName(a.cardName, card.name) || (a.cardId === card.cardId));
      return sameCardName(a.cardName, card.name);
    });
    if (hit) executed.push({ name: card.name, ...(hit.entityId !== undefined ? { entityId: hit.entityId } : {}) });
    else unexecuted.push({ name: card.name });
  }
  let outcome: AdviceComparison['outcome'];
  if (plan.cards.length) {
    if (executed.length === plan.cards.length) outcome = 'match';
    else if (executed.length > 0) outcome = 'partial';
    else outcome = 'different';
  } else if (plan.actions.length) {
    const firstAttack = attacks[0];
    if (plan.actions.includes('face') || plan.actions.includes('trade')) {
      if (!firstAttack) outcome = actual.length ? 'different' : 'unknown';
      else {
        const wantFace = plan.actions.includes('face') && !plan.actions.includes('trade');
        const isFace = firstAttack.targetKind === 'hero';
        outcome = wantFace ? (isFace ? 'match' : 'different') : (!isFace ? 'match' : 'different');
      }
    } else outcome = 'unknown';
  } else outcome = 'unknown';
  return { outcome, executed, unexecuted, actual };
}

function eventTurnOf(ev: DeliveredEventLike): number | null {
  const sk = ev.senderKey ?? '';
  const m = /hearthstone\.turn:(\d+)/.exec(sk);
  if (m) return Number(m[1]);
  if (ev.type === 'hearthstone.mulligan') return 0;
  const mm = /第\s*(\d+)\s*回合/.exec(ev.text ?? '');
  return mm ? Number(mm[1]) : null;
}

/** 关联扩展送达建议 + 真实播报 say → 结构化建议与逐条对照；绝不保存原文。 */
export function correlateSuggestions(input: CorrelateInput): CorrelateOutput {
  const { gameId, actions } = input;
  const suggestions: StoredSuggestion[] = [];
  const ruleErrors: RuleError[] = [];

  const gameTurns = new Set<number>();
  for (const t of input.turnStates ?? []) gameTurns.add(t.turn);
  for (const a of actions) if (a.turn > 0) gameTurns.add(a.turn);
  const exts: StoredSuggestion[] = [];
  const delivered = [...(input.deliveredEvents ?? [])]
    .filter((e) => e && e.type && e.type.startsWith('hearthstone.') && e.delivered !== false)
    .filter((e) => {
      const t = eventTurnOf(e);
      return t === null || gameTurns.size === 0 || gameTurns.has(t);
    })
    .sort((a, b) => (a.cursor ?? 0) - (b.cursor ?? 0) || String(a.ts ?? '').localeCompare(String(b.ts ?? '')));

  for (const ev of delivered) {
    const turn = eventTurnOf(ev);
    const state = turn !== null ? stateAtTurn(actions, input.turnStates, turn) : null;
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

  // 先收集可识别播报，按「前面最近一条已投递扩展建议」分组判断歧义
  const says = [...(input.says ?? [])]
    .filter((s) => {
      if (!s?.text) return false;
      const kind = s.meta && typeof s.meta.kind === 'string' ? s.meta.kind : undefined;
      if (s.type && s.type !== 'desktop-pet.self' && s.source !== 'desktop-pet') return false;
      if (kind && kind !== 'say') return false;
      if (!s.type && !s.source) return false;
      return true;
    })
    .sort((a, b) => (a.cursor ?? 0) - (b.cursor ?? 0) || String(a.ts ?? '').localeCompare(String(b.ts ?? '')));

  interface RawSay {
    say: SayEventLike;
    ext: StoredSuggestion | null;
    turn: number | null;
    state: VisibleState | null;
    plan: AdvicePlan;
  }
  const rawSays: RawSay[] = [];
  for (const say of says) {
    let ext: StoredSuggestion | null = null;
    for (const e of exts) {
      if (e.eventType !== 'hearthstone.turn' && e.eventType !== 'hearthstone.mulligan') continue;
      if (say.cursor !== undefined && e.cursor !== undefined) {
        if (e.cursor <= say.cursor) ext = e;
      } else if (say.ts && e.ts && e.ts <= say.ts) {
        ext = e;
      }
    }
    let turn = ext?.turn ?? null;
    const state = turn !== null ? stateAtTurn(actions, input.turnStates, turn) : null;
    const plan = parseSpokenPlan(say.text, state?.myHand ?? []);
    if (!plan.cards.length && !plan.actions.length) continue;
    const enriched = state ? enrichPlan(plan, state) : plan;
    rawSays.push({ say, ext, turn, state, plan: enriched });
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
    const { say, ext, turn, state, plan } = r;
    const myActions = actualActionsForTurn(actions, turn);
    let association: StoredSuggestion['association'];
    if (!ext) association = 'unknown';
    else {
      const group = byExt.get(ext.id) ?? [];
      if (group.length > 1) association = 'unknown';
      else {
        // 比较播报时刻与当回合第一条我方动作
        const firstAction = [...myActions].sort((a, b) => a.seq - b.seq)[0];
        if (!firstAction) association = 'unknown';
        else {
          const cmp = compareTimes(say.ts, firstAction);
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
      spokenHash: shortHash(say.text, 16),
      ...(ext ? { associatedExtId: ext.id } : {}),
      association,
    };
    if (association === 'spoken_before_action' && turn !== null) {
      suggestion.comparison = comparePlanToActions(plan, myActions);
    }
    // 晚到/多候选/无法判断的播报不生成对照，也不改用播报 plan 去算扩展建议的对照。
    suggestions.push(suggestion);
  }

  // 扩展建议在无播报情况下的对照（同一回合按时序）
  for (const ext of exts) {
    if (ext.comparison || ext.turn === null) continue;
    const turnActions = actions.filter((a) => a.who === 'me' && a.turn === ext.turn);
    if (!ext.plan.cards.length && !ext.plan.actions.length) continue;
    // 若该回合已有播报建议，则不在扩展建议上另算对照，避免误导为已播报
    const hasSpoken = rawSays.some((r) => r.ext?.id === ext.id && r.turn === ext.turn);
    if (hasSpoken) continue;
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

function writeAtomic(path: string, text: string): void {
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
}

export type RecordGameOutcome = 'recorded' | 'duplicate' | 'cleared' | 'invalid';

export class LearningStore {
  readonly dir: string;
  readonly filePath: string;
  private data: LearningData = emptyLearningData();
  private degraded = false;
  private loaded = false;
  private readonly log?: LearningLogger;
  private readonly getSettings: () => LearningSettings;
  private readonly now: () => string;

  constructor(dir: string, opts: LearningStoreOptions = {}) {
    this.dir = dir;
    this.filePath = join(dir, 'learning.json');
    this.log = opts.log;
    this.getSettings = opts.getSettings ?? (() => normalizeLearningSettings({}));
    this.now = opts.now ?? (() => new Date().toISOString());
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    try {
      if (!existsSync(this.filePath)) { this.data = emptyLearningData(); return; }
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<LearningData>;
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.facts) || !Array.isArray(raw.results)) {
        throw new Error('结构不完整');
      }
      this.data = {
        schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : LEARNING_SCHEMA_VERSION,
        clearedAt: typeof raw.clearedAt === 'string' ? raw.clearedAt : null,
        clearedIds: Array.isArray(raw.clearedIds) ? raw.clearedIds.filter((x): x is string => typeof x === 'string') : [],
        facts: raw.facts as StoredFact[],
        results: Array.isArray(raw.results) ? raw.results as StoredResult[] : [],
        suggestions: Array.isArray(raw.suggestions) ? raw.suggestions as StoredSuggestion[] : [],
        ruleErrors: Array.isArray(raw.ruleErrors) ? raw.ruleErrors as RuleError[] : [],
        ...(raw.derived ? { derived: raw.derived as DerivedState } : {}),
        ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
        excluded: Array.isArray(raw.excluded) ? raw.excluded.filter((x): x is string => typeof x === 'string') : [],
      };
    } catch (error) {
      this.degraded = true;
      this.data = emptyLearningData();
      this.log?.warn(`学习记录读取失败，已降级为空数据（不影响普通陪打）：${(error as Error).message}`);
    }
  }

  get isDegraded(): boolean {
    this.ensureLoaded();
    return this.degraded;
  }

  private excludedIds(): string[] {
    return (this.data.excluded ?? []).slice();
  }

  private setExcludedIds(ids: string[]): void {
    this.data.excluded = [...new Set(ids)];
  }

  private recomputeAndSave(): boolean {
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
      return true;
    } catch (error) {
      this.log?.warn(`学习记录写盘失败，已忽略本次落盘（内存记录继续，陪打不受影响）：${(error as Error).message}`);
      return false;
    }
  }

  snapshotData(): LearningData {
    this.ensureLoaded();
    return JSON.parse(JSON.stringify(this.data)) as LearningData;
  }

  recordGame(fact: StoredFact, result: StoredResult): RecordGameOutcome {
    this.ensureLoaded();
    if (!fact || typeof fact.gameId !== 'string' || !fact.gameId) return 'invalid';
    if (this.data.clearedIds.includes(fact.gameId)) return 'cleared';
    if (this.data.facts.some((f) => f.gameId === fact.gameId)) return 'duplicate';
    const settings = this.getSettings();
    this.data.facts.push({ ...fact, schemaVersion: LEARNING_SCHEMA_VERSION, recordedAt: this.now() });
    this.data.results = this.data.results.filter((r) => r.gameId !== fact.gameId);
    this.data.results.push({ ...result, gameId: fact.gameId, turns: result.turns ?? fact.turns });
    // 超过滚动上限：淘汰最旧事实及关联记录，再重算统计
    const keep = Math.max(1, settings.keepGames);
    if (this.data.facts.length > keep) {
      const removed = this.data.facts.slice(0, this.data.facts.length - keep);
      const removedIds = new Set(removed.map((f) => f.gameId));
      this.data.facts = this.data.facts.slice(-keep);
      this.data.results = this.data.results.filter((r) => !removedIds.has(r.gameId));
      this.data.suggestions = this.data.suggestions.filter((s) => !removedIds.has(s.gameId));
      this.data.ruleErrors = this.data.ruleErrors.filter((r) => !removedIds.has(r.gameId));
    }
    this.recomputeAndSave();
    return 'recorded';
  }

  recordSuggestions(gameId: string, suggestions: StoredSuggestion[], ruleErrors: RuleError[] = []): void {
    this.ensureLoaded();
    if (!this.data.facts.some((f) => f.gameId === gameId)) return;
    const seen = new Set(this.data.suggestions.map((s) => s.id));
    let changed = false;
    for (const s of suggestions) {
      if (!s || seen.has(s.id)) continue;
      seen.add(s.id);
      this.data.suggestions.push({ ...s, gameId });
      changed = true;
    }
    const seenErr = new Set(this.data.ruleErrors.map((r) => r.id));
    for (const r of ruleErrors) {
      if (!r || seenErr.has(r.id)) continue;
      seenErr.add(r.id);
      this.data.ruleErrors.push({ ...r, gameId });
      changed = true;
    }
    if (changed) this.recomputeAndSave();
  }

  exclude(gameId: string): boolean {
    this.ensureLoaded();
    if (!this.data.facts.some((f) => f.gameId === gameId)) return false;
    const ids = new Set(this.excludedIds());
    ids.add(gameId);
    this.setExcludedIds([...ids]);
    this.recomputeAndSave();
    return true;
  }

  include(gameId: string): boolean {
    this.ensureLoaded();
    const ids = new Set(this.excludedIds());
    if (!ids.has(gameId)) return false;
    ids.delete(gameId);
    this.setExcludedIds([...ids]);
    this.recomputeAndSave();
    return true;
  }

  rebuild(): DerivedState {
    this.ensureLoaded();
    this.recomputeAndSave();
    return this.data.derived!;
  }

  clear(): void {
    this.ensureLoaded();
    const ts = this.now();
    const tomb = new Set<string>([...(this.data.clearedIds ?? []), ...this.data.facts.map((f) => f.gameId), ...this.data.results.map((r) => r.gameId)]);
    this.data = {
      ...emptyLearningData(),
      clearedAt: ts,
      clearedIds: [...tomb].slice(-500),
    };
    this.recomputeAndSave();
    this.log?.info?.(`已清空对局学习记录（${ts}），保留清空屏障防止旧补报复活。`);
  }

  status(): LearningStatusView {
    this.ensureLoaded();
    return buildStatusView(this.data, this.getSettings(), this.degraded);
  }

  formatStatus(): string {
    this.ensureLoaded();
    return formatLearningStatus(this.data, this.getSettings(), this.degraded);
  }

  formatEvidence(scope: ScopeContext): string {
    this.ensureLoaded();
    return formatLearningEvidence(this.data, this.getSettings(), scope);
  }

  adviceContext(scope: ScopeContext, input: LearningAdviceInput): LearningAdviceContext {
    this.ensureLoaded();
    return buildLearningAdviceContext(this.data, this.getSettings(), scope, input);
  }

  review(scope: ScopeContext, gameId?: string): ReviewView {
    this.ensureLoaded();
    return buildReview(this.data, this.getSettings(), scope, gameId);
  }

  formatReview(scope: ScopeContext, gameId?: string): string {
    this.ensureLoaded();
    return formatReview(this.review(scope, gameId));
  }

  aggregate(): AggregateResult {
    this.ensureLoaded();
    return aggregateLearning(this.data, this.getSettings());
  }

  storageStat(zh: boolean): string {
    this.ensureLoaded();
    const enabled = this.getSettings().enabled;
    const facts = this.data.facts.length;
    const prefs = this.data.derived?.preferences?.filter((p) => p.qualified).length ?? 0;
    const strats = this.data.derived?.strategies?.filter((s) => s.displayable).length ?? 0;
    if (zh) return `${facts} 局事实 · ${prefs} 条偏好 · ${enabled ? '开' : '暂停'}`;
    return `${facts} match facts · ${prefs} preferences · ${enabled ? 'on' : 'paused'}`;
  }

  /** 推出给事实构建器：把 parser ActionRecord 转成轻量事实动作（不含全文/玩家名）。 */
  static toFactActions(actions: readonly ActionRecord[]): FactAction[] {
    return actions.map((a) => ({
      seq: a.seq,
      turn: a.turn,
      who: a.who,
      kind: a.kind,
      ...(a.entityId !== undefined ? { entityId: a.entityId } : {}),
      ...(a.cardId ? { cardId: a.cardId } : {}),
      ...(a.cardName ? { cardName: a.cardName } : {}),
      ...(a.targetEntityId !== undefined ? { targetEntityId: a.targetEntityId } : {}),
      ...(a.targetCardId ? { targetCardId: a.targetCardId } : {}),
      ...(a.targetName ? { targetName: a.targetName } : {}),
      ...(a.targetKind ? { targetKind: a.targetKind } : {}),
      ...(a.cost !== undefined ? { cost: a.cost } : {}),
      ...(a.atk !== undefined ? { atk: a.atk } : {}),
      ...(a.health !== undefined ? { health: a.health } : {}),
      ...(a.actionSource ? { source: a.actionSource } : {}),
      ...(a.autoCast ? { autoCast: true } : {}),
      ...(a.created ? { created: true } : {}),
      ...(a.creatorName ? { creatorName: a.creatorName } : {}),
      ...(a.logTime ? { logTime: a.logTime } : {}),
      ...(a.observedAt ? { observedAt: a.observedAt } : {}),
      ...(a.stateBefore ? { stateBefore: a.stateBefore } : {}),
    }));
  }
}

/** 构建事实时从 GameSnapshot 抽可见局面。 */
export function visibleStateFromGame(s: GameSnapshot): VisibleState {
  const minionView = (m: GameSnapshot['me']['minions'][number]): VisibleMinionState => ({
    id: m.id,
    cardId: m.cardId,
    name: m.name || cardName(m.cardId) || '',
    atk: m.atk,
    health: m.health,
    ...(m.taunt ? { taunt: true } : {}),
    ...(m.canAttack ? { canAttack: true } : {}),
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
    myHand: (s.me.handCards ?? []).map((c) => ({
      id: c.id,
      cardId: c.cardId,
      name: c.name || cardName(c.cardId) || '',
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
