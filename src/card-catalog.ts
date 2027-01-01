/**
 * 双模式统一卡牌与战棋赛季机制检索（三层分层覆写 + 轻量倒排索引 + 免发版热同步）。
 *
 * 三层优先级（高优先级覆写低优先级，严禁写入宿主安装目录）：
 *   层 1（最低）：扩展内嵌兜底包 src/data/{meta.json, cards_bg.min.json, cards_constructed.min.json, bg_season_rules.json}
 *   层 2（中）  ：{dataDir}/hearthstone-cards/cache/ 热更新缓存包
 *   层 3（最高）：{dataDir}/hearthstone-cards/mods/bg_season_override.json
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface CardCatalogEntry {
  cardId: string;
  name: string;
  mode: 'constructed' | 'battlegrounds' | 'shared';
  cardType: string;
  rawType?: string;
  tier?: number;
  cost?: number;
  tierOrCost?: number;
  tribe?: string;
  attack?: number;
  health?: number;
  text: string;
  goldenId?: string;
  normalId?: string;
  isGolden?: boolean;
  spellSchool?: string;
  slotHint?: 'GLOBAL_RULE' | 'PERSONAL_SLOT';
  category?: string;
  skinParentId?: string;
  heroPowerId?: string;
  heroPowerName?: string;
  heroPowerCost?: number;
  heroPowerText?: string;
}

export interface BgMinDictEntry {
  dbfId?: number;
  name: string;
  type: string;
  tier?: number;
  cost?: number;
  tribes?: string[];
  atk?: number;
  hp?: number;
  text?: string;
  goldenId?: string;
  normalId?: string;
  isGolden?: boolean;
  spellSchool?: string;
  slotHint?: 'GLOBAL_RULE' | 'PERSONAL_SLOT';
  category?: string;
  skinParentId?: string;
  isPool?: boolean;
  isBuddy?: boolean;
  isTimewarped?: boolean;
  isDuosOnly?: boolean;
  heroPowerId?: string;
  heroPowerName?: string;
  heroPowerCost?: number;
  heroPowerText?: string;
}

export interface ConstructedMinDictEntry {
  name: string;
  type: string;
  cost?: number;
  cardClass?: string;
  spellSchool?: string;
  atk?: number;
  hp?: number;
  text?: string;
  heroPowerId?: string;
  heroPowerName?: string;
  heroPowerCost?: number;
  heroPowerText?: string;
}

export interface CatalogMetaFileEntry {
  path: string;
  count?: number;
  sha256: string;
}

export interface CatalogMeta {
  schemaVersion: number;
  hsBuild: number;
  sourceEtag?: string;
  sourceLastModified?: string;
  locale: string;
  updatedAt: string;
  bgSeasonTag: string;
  files: {
    constructed?: CatalogMetaFileEntry;
    battlegrounds?: CatalogMetaFileEntry;
    seasonRules?: CatalogMetaFileEntry;
  };
}

export interface BgGlobalRuleSpec {
  matchCardTypes?: string[];
  matchCardIds?: string[];
  matchZones?: string[];
  matchGameTags?: Record<string, string>;
  defaultName?: string;
  defaultSummary?: string;
}

export interface BgPersonalSlotRuleSpec {
  category: 'TRINKET' | 'QUEST' | 'QUEST_REWARD' | 'BUDDY' | 'OTHER';
  matchCardTypes?: string[];
  matchCardIds?: string[];
  matchCardIdPattern?: string;
  excludeCardIdPattern?: string;
  matchZones?: string[];
  requireSecretOrTag?: string;
  progressTag?: string;
  totalTag?: string;
  doneTag?: string;
  doneStatus?: string;
  costTag?: string;
  inPlayStatus?: string;
  inProgressTag?: string;
  coinTag?: string;
  inProgressTemplate?: string;
  fallbackTag?: string;
  fallbackTemplate?: string;
  statusTemplate?: string;
  defaultStatus?: string;
  milestoneOnZone?: string;
}

export interface BgChoiceSourceRuleSpec {
  choiceType: 'TRIPLE_DISCOVER' | 'MECHANIC_CHOICE' | 'OTHER';
  title?: string;
  titleTemplate?: string;
  matchSourceCardIdPattern?: string;
  matchSourceTypes?: string[];
  matchOptionCardTypes?: string[];
}

export interface BgSeasonRules {
  seasonId: string;
  globalRuleRules: BgGlobalRuleSpec[];
  personalSlotRules: BgPersonalSlotRuleSpec[];
  choiceSourceRules: BgChoiceSourceRuleSpec[];
  aliases: Record<string, string>;
}

export interface BgSeasonOverride {
  battlegrounds?: Record<string, Partial<BgMinDictEntry> & { name: string }>;
  constructed?: Record<string, Partial<ConstructedMinDictEntry> & { name: string }>;
  seasonRules?: Partial<BgSeasonRules>;
  aliases?: Record<string, string>;
}

export interface CatalogLayerSummary {
  dataDir: string | null;
  layersLoaded: number[];
  hsBuild: number;
  bgSeasonTag: string;
  bgCount: number;
  constructedCount: number;
  aliasCount: number;
}

export interface SyncRemoteResult {
  updated: boolean;
  reason: 'updated' | 'up-to-date' | 'invalid-meta' | 'network-error' | 'sha-mismatch';
  hsBuild?: number;
  updatedFiles?: string[];
  error?: string;
}

type LegacyConstructedRow = [string, number, string, string, string?, string?, string?];

const VARIANT_PREFIX = /^(?:CORE_|VAN_|VANILLA_|TUTORIAL_)/;
const BUNDLED_DATA_DIR = fileURLToPath(new URL('./data', import.meta.url));

const CONSTRUCTED_TYPE_ZH: Record<string, string> = {
  MINION: '随从',
  SPELL: '法术',
  WEAPON: '武器',
  HERO: '英雄',
  HERO_POWER: '英雄技能',
  LOCATION: '地标',
  M: '随从',
  S: '法术',
  W: '武器',
  H: '英雄',
  L: '地标',
};

const CLASS_ZH: Record<string, string> = {
  DEATHKNIGHT: '死亡骑士',
  DEMONHUNTER: '恶魔猎手',
  DRUID: '德鲁伊',
  HUNTER: '猎人',
  MAGE: '法师',
  PALADIN: '圣骑士',
  PRIEST: '牧师',
  ROGUE: '潜行者',
  SHAMAN: '萨满祭司',
  WARLOCK: '术士',
  WARRIOR: '战士',
};

const SPELL_SCHOOL_ZH: Record<string, string> = {
  HOLY: '神圣',
  SHADOW: '暗影',
  FIRE: '火焰',
  FROST: '冰霜',
  NATURE: '自然',
  ARCANE: '奥术',
  FEL: '邪能',
};

const BG_TYPE_ZH: Record<string, string> = {
  MINION: '随从',
  SPELL: '法术',
  HERO: '英雄',
  HERO_POWER: '英雄技能',
  BATTLEGROUND_SPELL: '酒馆法术',
  BATTLEGROUND_TRINKET: '饰品',
  BATTLEGROUND_ANOMALY: '畸变',
  BATTLEGROUND_QUEST: '任务',
  BATTLEGROUND_QUEST_REWARD: '任务奖励',
  BATTLEGROUND_HERO_BUDDY: '伙伴',
  BATTLEGROUND_BUDDY_BUTTON: '伙伴按钮',
  GAME_MODE_BUTTON: '机制按钮',
  ENCHANTMENT: '机制系统',
};

const DEFAULT_SEASON_RULES: BgSeasonRules = {
  seasonId: 'DEFAULT',
  globalRuleRules: [
    { matchCardTypes: ['BATTLEGROUND_ANOMALY'], matchZones: ['PLAY', 'SETASIDE'] },
    {
      matchCardIds: ['BG34_BlackMarket'],
      matchGameTags: { BACON_ALT_TAVERN_SYSTEM_ACTIVE: '1' },
      matchZones: ['PLAY', 'SETASIDE'],
      defaultName: '时空扭曲酒馆系统',
      defaultSummary: '特定回合开启时空扭曲酒馆抉择',
    },
  ],
  personalSlotRules: [
    { category: 'TRINKET', matchCardTypes: ['BATTLEGROUND_TRINKET'], matchZones: ['PLAY'], statusTemplate: '已装备', milestoneOnZone: 'PLAY' },
    { category: 'QUEST_REWARD', matchCardTypes: ['BATTLEGROUND_QUEST_REWARD'], matchZones: ['PLAY'], statusTemplate: '已激活', milestoneOnZone: 'PLAY' },
    {
      category: 'BUDDY',
      matchCardTypes: ['BATTLEGROUND_HERO_BUDDY', 'BATTLEGROUND_BUDDY_BUTTON'],
      matchZones: ['PLAY', 'SETASIDE'],
      costTag: 'COST',
      inPlayStatus: '已在场',
      statusTemplate: '解锁需 {cost} 金币',
      defaultStatus: '未解锁',
    },
  ],
  choiceSourceRules: [
    { choiceType: 'TRIPLE_DISCOVER', title: '三连发现', matchSourceCardIdPattern: 'TB_BaconShop_Triples|Triples' },
  ],
  aliases: {
    铜须: '布莱恩·铜须',
    瑞文: '提图斯·瑞文戴尔',
  },
};

interface CatalogState {
  dataDir: string | null;
  layersLoaded: number[];
  meta: CatalogMeta;
  bgDict: Record<string, BgMinDictEntry>;
  conDict: Record<string, ConstructedMinDictEntry>;
  rules: BgSeasonRules;
  bgNameIndex: Map<string, string[]>;
  conNameIndex: Map<string, string[]>;
  bgDbfIndex: Map<number, string>;
  aliasIndex: Map<string, string>;
}

let activeCatalog: CatalogState | null = null;

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

export function normQuery(s: string): string {
  return s.replace(/[\s，,。.;；:：()（）·「」『』\[\]【】]/g, '').toLowerCase();
}

function loadLegacyConstructedFallback(dir: string): Record<string, ConstructedMinDictEntry> {
  const raw = readJsonSafe<{ cards?: Record<string, LegacyConstructedRow> }>(join(dir, 'cards.json'));
  if (!raw?.cards) return {};
  const out: Record<string, ConstructedMinDictEntry> = {};
  for (const [id, row] of Object.entries(raw.cards)) {
    const [name, cost, typeLetter, note, , cls] = row;
    let atk: number | undefined;
    let hp: number | undefined;
    const stats = /^(\d+)\/(\d+)/.exec(note);
    if (stats) {
      atk = Number(stats[1]);
      hp = Number(stats[2]);
    }
    out[id] = {
      name,
      type: typeLetter || 'MINION',
      cost,
      cardClass: cls,
      atk,
      hp,
      text: note || '',
    };
  }
  return out;
}

function mergeSeasonRules(base: BgSeasonRules, patch?: Partial<BgSeasonRules> | null): BgSeasonRules {
  if (!patch) return base;
  return {
    seasonId: patch.seasonId || base.seasonId,
    globalRuleRules: patch.globalRuleRules ? [...patch.globalRuleRules, ...base.globalRuleRules] : [...base.globalRuleRules],
    personalSlotRules: patch.personalSlotRules ? [...patch.personalSlotRules, ...base.personalSlotRules] : [...base.personalSlotRules],
    choiceSourceRules: patch.choiceSourceRules ? [...patch.choiceSourceRules, ...base.choiceSourceRules] : [...base.choiceSourceRules],
    aliases: { ...base.aliases, ...(patch.aliases ?? {}) },
  };
}

function buildNameIndex(dict: Record<string, { name?: string }>): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const [id, item] of Object.entries(dict)) {
    if (!item?.name) continue;
    const key = normQuery(item.name);
    if (!key) continue;
    let arr = index.get(key);
    if (!arr) {
      arr = [];
      index.set(key, arr);
    }
    arr.push(id);
  }
  return index;
}

function buildBgDbfIndex(dict: Record<string, BgMinDictEntry>): Map<number, string> {
  const index = new Map<number, string>();
  for (const [id, item] of Object.entries(dict)) {
    const dbfId = item?.dbfId;
    if (!Number.isFinite(dbfId) || (dbfId as number) <= 0) continue;
    const key = Number(dbfId);
    const prev = index.get(key);
    if (!prev || ((prev.endsWith('_G') || dict[prev]?.isGolden) && !id.endsWith('_G') && !item.isGolden)) {
      index.set(key, id);
    }
  }
  return index;
}

function buildCatalogState(dataDir?: string | null): CatalogState {
  const layersLoaded: number[] = [1];

  // 层 1：扩展内嵌兜底包
  const meta1 = readJsonSafe<CatalogMeta>(join(BUNDLED_DATA_DIR, 'meta.json')) ?? {
    schemaVersion: 1,
    hsBuild: 0,
    locale: 'zhCN',
    updatedAt: '',
    bgSeasonTag: 'DEFAULT',
    files: {},
  };
  let bgDict: Record<string, BgMinDictEntry> = readJsonSafe<Record<string, BgMinDictEntry>>(join(BUNDLED_DATA_DIR, 'cards_bg.min.json')) ?? {};
  let conDict: Record<string, ConstructedMinDictEntry> =
    readJsonSafe<Record<string, ConstructedMinDictEntry>>(join(BUNDLED_DATA_DIR, 'cards_constructed.min.json'))
    ?? loadLegacyConstructedFallback(BUNDLED_DATA_DIR);
  let rules: BgSeasonRules = readJsonSafe<BgSeasonRules>(join(BUNDLED_DATA_DIR, 'bg_season_rules.json')) ?? {
    ...DEFAULT_SEASON_RULES,
    aliases: { ...DEFAULT_SEASON_RULES.aliases },
  };
  let meta: CatalogMeta = { ...meta1 };

  // 层 2：用户 dataDir 热更新缓存包
  if (dataDir) {
    const cacheDir = join(dataDir, 'hearthstone-cards', 'cache');
    const meta2 = readJsonSafe<CatalogMeta>(join(cacheDir, 'meta.json'));
    const bg2 = readJsonSafe<Record<string, BgMinDictEntry>>(join(cacheDir, 'cards_bg.min.json'));
    const con2 = readJsonSafe<Record<string, ConstructedMinDictEntry>>(join(cacheDir, 'cards_constructed.min.json'));
    const rules2 = readJsonSafe<BgSeasonRules>(join(cacheDir, 'bg_season_rules.json'));
    if (meta2 || bg2 || con2 || rules2) {
      layersLoaded.push(2);
      if (meta2) meta = { ...meta, ...meta2 };
      if (bg2) bgDict = { ...bgDict, ...bg2 };
      if (con2) conDict = { ...conDict, ...con2 };
      if (rules2) rules = mergeSeasonRules(rules, rules2);
    }

    // 层 3：首日微补丁与个人外号覆写
    const modPrimary = join(dataDir, 'hearthstone-cards', 'mods', 'bg_season_override.json');
    const override = readJsonSafe<BgSeasonOverride>(modPrimary);
    if (override) {
      layersLoaded.push(3);
      if (override.battlegrounds) {
        for (const [id, patch] of Object.entries(override.battlegrounds)) {
          const prev = bgDict[id];
          bgDict[id] = {
            ...(prev ?? { type: 'MINION' }),
            ...patch,
          } as BgMinDictEntry;
        }
      }
      if (override.constructed) {
        for (const [id, patch] of Object.entries(override.constructed)) {
          const prev = conDict[id];
          conDict[id] = {
            ...(prev ?? { type: 'MINION', cost: 0, cardClass: 'NEUTRAL' }),
            ...patch,
          } as ConstructedMinDictEntry;
        }
      }
      if (override.seasonRules) {
        rules = mergeSeasonRules(rules, override.seasonRules);
      }
      if (override.aliases) {
        rules = { ...rules, aliases: { ...rules.aliases, ...override.aliases } };
      }
    }
  }

  const aliasIndex = new Map<string, string>();
  for (const [alias, canonical] of Object.entries(rules.aliases ?? {})) {
    const k = normQuery(alias);
    if (k && canonical) aliasIndex.set(k, canonical);
  }

  return {
    dataDir: dataDir ?? null,
    layersLoaded,
    meta,
    bgDict,
    conDict,
    rules,
    bgNameIndex: buildNameIndex(bgDict),
    conNameIndex: buildNameIndex(conDict),
    bgDbfIndex: buildBgDbfIndex(bgDict),
    aliasIndex,
  };
}

function ensureCatalog(): CatalogState {
  if (!activeCatalog) {
    activeCatalog = buildCatalogState(null);
  }
  return activeCatalog;
}

/**
 * 按三层优先级初始化或重载内存卡库索引。
 * 可在扩展 start() 或热更新/单元测试切换 dataDir 时反复调用。
 */
export function initCardCatalog(dataDir?: string | null): CatalogLayerSummary {
  activeCatalog = buildCatalogState(dataDir ?? null);
  return getCatalogLayerSummary();
}

export function getCatalogMeta(): CatalogMeta {
  return ensureCatalog().meta;
}

export function getSeasonRules(): BgSeasonRules {
  return ensureCatalog().rules;
}

export function getCatalogLayerSummary(): CatalogLayerSummary {
  const st = ensureCatalog();
  return {
    dataDir: st.dataDir,
    layersLoaded: [...st.layersLoaded],
    hsBuild: st.meta.hsBuild || 0,
    bgSeasonTag: st.meta.bgSeasonTag || st.rules.seasonId,
    bgCount: Object.keys(st.bgDict).length,
    constructedCount: Object.keys(st.conDict).length,
    aliasCount: st.aliasIndex.size,
  };
}

function bgDictToEntry(cardId: string, d: BgMinDictEntry): CardCatalogEntry {
  return {
    cardId,
    name: d.name,
    mode: 'battlegrounds',
    cardType: BG_TYPE_ZH[d.type] ?? d.type,
    rawType: d.type,
    ...(d.tier !== undefined ? { tier: d.tier } : {}),
    ...(d.cost !== undefined ? { cost: d.cost } : {}),
    tierOrCost: d.tier ?? d.cost,
    tribe: d.tribes?.length ? d.tribes.join('/') : undefined,
    attack: d.atk,
    health: d.hp,
    text: d.text || '',
    goldenId: d.goldenId,
    normalId: d.normalId,
    isGolden: d.isGolden,
    slotHint: d.slotHint,
    category: d.category,
    skinParentId: d.skinParentId,
    ...(d.heroPowerId ? { heroPowerId: d.heroPowerId } : {}),
    ...(d.heroPowerName ? { heroPowerName: d.heroPowerName } : {}),
    ...(d.heroPowerCost !== undefined ? { heroPowerCost: d.heroPowerCost } : {}),
    ...(d.heroPowerText ? { heroPowerText: d.heroPowerText } : {}),
  };
}

function conDictToEntry(cardId: string, d: ConstructedMinDictEntry): CardCatalogEntry {
  const cls = d.cardClass ? (CLASS_ZH[d.cardClass] ?? (d.cardClass === 'NEUTRAL' ? undefined : d.cardClass)) : undefined;
  const spellSchool = d.spellSchool ? (SPELL_SCHOOL_ZH[d.spellSchool] ?? d.spellSchool) : undefined;
  return {
    cardId,
    name: d.name,
    mode: 'constructed',
    cardType: CONSTRUCTED_TYPE_ZH[d.type] ?? (d.type || '卡牌'),
    rawType: d.type,
    ...(d.cost !== undefined ? { cost: d.cost } : {}),
    tierOrCost: d.cost,
    tribe: cls && cls !== '中立' ? cls : undefined,
    attack: d.atk,
    health: d.hp,
    text: d.text || '',
    ...(spellSchool ? { spellSchool } : {}),
    ...(d.heroPowerId ? { heroPowerId: d.heroPowerId } : {}),
    ...(d.heroPowerName ? { heroPowerName: d.heroPowerName } : {}),
    ...(d.heroPowerCost !== undefined ? { heroPowerCost: d.heroPowerCost } : {}),
    ...(d.heroPowerText ? { heroPowerText: d.heroPowerText } : {}),
  };
}

export function lookupBgCard(cardId: string): CardCatalogEntry | null {
  if (!cardId) return null;
  const { bgDict } = ensureCatalog();
  const baseSkin = cardId.replace(/_SKIN_[A-Za-z0-9_]+$/, '');
  const d = bgDict[cardId] ?? bgDict[cardId.replace(VARIANT_PREFIX, '')] ?? (baseSkin !== cardId ? bgDict[baseSkin] : undefined);
  if (d) return bgDictToEntry(cardId, d);
  return null;
}

export function lookupBgCardByDbfId(dbfId: number): CardCatalogEntry | null {
  if (!Number.isFinite(dbfId) || dbfId <= 0) return null;
  const { bgDbfIndex, bgDict } = ensureCatalog();
  const cardId = bgDbfIndex.get(Math.floor(dbfId));
  if (!cardId) return null;
  const d = bgDict[cardId];
  return d ? bgDictToEntry(cardId, d) : null;
}

export function lookupConstructedCard(cardId: string): CardCatalogEntry | null {
  if (!cardId) return null;
  const { conDict } = ensureCatalog();
  const bare = cardId.replace(VARIANT_PREFIX, '');
  const d = conDict[cardId] ?? conDict[bare] ?? conDict[`CORE_${bare}`] ?? conDict[`VAN_${bare}`];
  return d ? conDictToEntry(cardId, d) : null;
}

export function lookupCardById(
  cardId: string,
  preferredMode?: 'constructed' | 'battlegrounds',
): CardCatalogEntry | null {
  if (!cardId) return null;
  if (preferredMode === 'battlegrounds') {
    return lookupBgCard(cardId) ?? lookupConstructedCard(cardId);
  }
  if (preferredMode === 'constructed') {
    return lookupConstructedCard(cardId) ?? lookupBgCard(cardId);
  }
  return lookupBgCard(cardId) ?? lookupConstructedCard(cardId);
}

export function searchCardCatalog(
  query: string,
  mode: 'auto' | 'constructed' | 'battlegrounds' = 'auto',
  activeMode: 'constructed' | 'battlegrounds' | null = null,
  limit = 5,
): CardCatalogEntry[] {
  const clean = query.trim();
  if (!clean) return [];
  const norm = normQuery(clean);
  if (!norm) return [];

  const st = ensureCatalog();
  const aliasCanonical = st.aliasIndex.get(norm);
  const aliasNorm = aliasCanonical ? normQuery(aliasCanonical) : null;

  const resolvedMode: 'battlegrounds' | 'constructed' | 'both' =
    mode === 'battlegrounds'
      ? 'battlegrounds'
      : mode === 'constructed'
        ? 'constructed'
        : activeMode ?? 'both';

  const candidates = new Map<string, { entry: CardCatalogEntry; rank: number }>();

  const consider = (entry: CardCatalogEntry, rank: number) => {
    const dedupe = `${entry.mode}:${entry.name}:${entry.cardType}:${entry.text}`;
    const existing = candidates.get(dedupe);
    const adjusted = rank - (entry.isGolden || entry.cardId.endsWith('_G') ? 2 : 0);
    if (!existing || adjusted > existing.rank) {
      candidates.set(dedupe, { entry, rank: adjusted });
    }
  };

  const searchInMode = (m: 'battlegrounds' | 'constructed', modeBase: number) => {
    const nameIndex = m === 'battlegrounds' ? st.bgNameIndex : st.conNameIndex;
    const dict = m === 'battlegrounds' ? st.bgDict : st.conDict;
    const toEntry = m === 'battlegrounds'
      ? (id: string) => bgDictToEntry(id, st.bgDict[id])
      : (id: string) => conDictToEntry(id, st.conDict[id]);

    // 1. 别名精确命中倒排表
    if (aliasNorm) {
      for (const id of nameIndex.get(aliasNorm) ?? []) {
        consider(toEntry(id), modeBase + 150);
      }
    }

    // 2. ID 或全名精确命中（O(1)）
    if (dict[clean]) {
      consider(toEntry(clean), modeBase + 120);
    }
    for (const id of nameIndex.get(norm) ?? []) {
      consider(toEntry(id), modeBase + 100);
    }

    // 3. 前缀/子串名命中倒排键
    const targetKey = aliasNorm ?? norm;
    for (const [k, ids] of nameIndex.entries()) {
      if (k === targetKey) continue;
      let score = 0;
      if (k.startsWith(targetKey)) score = 75;
      else if (k.includes(targetKey)) score = 50;
      if (!score) continue;
      for (const id of ids) {
        consider(toEntry(id), modeBase + score);
      }
    }

    // 4. 若精确与名字均未命中或少于 limit，再按词条正文子串兜底
    if (norm.length >= 2 && candidates.size < limit) {
      for (const [id, raw] of Object.entries(dict)) {
        if (raw.text && normQuery(raw.text).includes(norm)) {
          consider(toEntry(id), modeBase + 20);
        }
      }
    }
  };

  if (resolvedMode === 'battlegrounds') {
    searchInMode('battlegrounds', 1000);
    if (candidates.size === 0 && mode === 'auto') searchInMode('constructed', 0);
  } else if (resolvedMode === 'constructed') {
    searchInMode('constructed', 1000);
    if (candidates.size === 0 && mode === 'auto') searchInMode('battlegrounds', 0);
  } else {
    searchInMode('constructed', 500);
    searchInMode('battlegrounds', 500);
  }

  const sorted = [...candidates.values()].sort(
    (a, b) => b.rank - a.rank || a.entry.name.length - b.entry.name.length,
  );
  return sorted.slice(0, Math.max(1, limit)).map((x) => x.entry);
}

function sha256Text(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function atomicWriteUtf8(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp-${process.pid}`;
  writeFileSync(tmpPath, content, 'utf8');
  renameSync(tmpPath, targetPath);
}

/**
 * 免发版热同步：仅先拉取远程 meta.json，按 hsBuild / sha256 增量拉取并校验落盘至 {dataDir}/hearthstone-cards/cache/。
 * 断网或校验失败时绝对不损坏已有缓存，也不抛错阻塞陪打。
 */
export async function syncRemoteCardCatalog(opts: {
  dataDir: string;
  remoteMetaUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<SyncRemoteResult> {
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15000;
  try {
    const metaRes = await doFetch(opts.remoteMetaUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!metaRes.ok) {
      return { updated: false, reason: 'network-error', error: `HTTP ${metaRes.status}` };
    }
    const remoteMeta = (await metaRes.json()) as CatalogMeta;
    if (!remoteMeta || typeof remoteMeta !== 'object' || !remoteMeta.files) {
      return { updated: false, reason: 'invalid-meta' };
    }

    const cur = getCatalogMeta();
    const fileEntries = [
      remoteMeta.files.battlegrounds,
      remoteMeta.files.constructed,
      remoteMeta.files.seasonRules,
    ].filter((x): x is CatalogMetaFileEntry => Boolean(x?.path && x?.sha256));

    const allSameSha = fileEntries.length > 0 && fileEntries.every((f) => {
      const localEntry = Object.values(cur.files ?? {}).find((lf) => lf?.path === f.path);
      return localEntry?.sha256 === f.sha256;
    });

    if (remoteMeta.hsBuild && cur.hsBuild && remoteMeta.hsBuild <= cur.hsBuild && allSameSha) {
      return { updated: false, reason: 'up-to-date', hsBuild: cur.hsBuild };
    }
    if (!fileEntries.length) {
      return { updated: false, reason: 'invalid-meta' };
    }

    const downloaded: Array<{ path: string; raw: string }> = [];
    for (const f of fileEntries) {
      const fileUrl = new URL(f.path, opts.remoteMetaUrl).toString();
      const res = await doFetch(fileUrl, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) {
        return { updated: false, reason: 'network-error', error: `${f.path}: HTTP ${res.status}` };
      }
      const raw = await res.text();
      if (sha256Text(raw) !== f.sha256) {
        return { updated: false, reason: 'sha-mismatch', error: `${f.path} sha256 不匹配` };
      }
      JSON.parse(raw);
      downloaded.push({ path: f.path, raw });
    }

    const cacheDir = join(opts.dataDir, 'hearthstone-cards', 'cache');
    mkdirSync(cacheDir, { recursive: true });
    for (const d of downloaded) {
      atomicWriteUtf8(join(cacheDir, d.path), d.raw);
    }
    atomicWriteUtf8(join(cacheDir, 'meta.json'), `${JSON.stringify(remoteMeta, null, 2)}\n`);
    initCardCatalog(opts.dataDir);
    return {
      updated: true,
      reason: 'updated',
      hsBuild: remoteMeta.hsBuild,
      updatedFiles: downloaded.map((d) => d.path),
    };
  } catch (err) {
    return {
      updated: false,
      reason: 'network-error',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function formatCatalogEntries(entries: readonly CardCatalogEntry[]): string {
  return entries
    .map((e) => {
      const modeZh = e.mode === 'battlegrounds' ? '战棋' : '传统';
      const headBits = [`[${modeZh}·${e.cardType}]`, e.name, `(${e.cardId})`];
      if (e.rawType !== 'HERO') {
        if (e.mode === 'battlegrounds') {
          if (e.tier !== undefined) headBits.push(`${e.tier}本`);
          if (e.cost !== undefined) headBits.push(`${e.cost}费`);
          if (e.tier === undefined && e.cost === undefined && e.tierOrCost !== undefined) {
            headBits.push(e.cardType === '随从' ? `${e.tierOrCost}本` : `${e.tierOrCost}费`);
          }
        } else if (e.tierOrCost !== undefined) {
          headBits.push(`${e.tierOrCost}费`);
        }
      }
      if (e.tribe) headBits.push(e.tribe);
      if (e.mode === 'constructed' && e.rawType === 'SPELL') {
        headBits.push(e.spellSchool ? `${e.spellSchool}派系` : '无派系');
      }
      if (e.attack !== undefined && e.health !== undefined) headBits.push(`${e.attack}/${e.health}`);
      if (e.rawType === 'HERO' && e.heroPowerName) {
        const hpCost = `${e.heroPowerCost ?? 0}费`;
        const hpText = e.heroPowerText ? `：${e.heroPowerText}` : (e.text ? `：${e.text}` : '');
        return `${headBits.join(' ')} · 英雄技能「${e.heroPowerName}」(${hpCost})${hpText}`;
      }
      const body = e.text ? `：${e.text}` : '（本地卡库未收录该效果）';
      return `${headBits.join(' ')}${body}`;
    })
    .join('\n');
}
