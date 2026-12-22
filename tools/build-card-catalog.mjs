/**
 * 上游 HearthstoneJSON 裁剪流水线：生成双模式瘦身 JSON 词典与版本校验锚点（meta.json）。
 *
 * 输出目录（默认 src/data/）：
 *   - cards_bg.min.json          酒馆战棋专用词典（含 goldenId/normalId、slotHint、category）
 *   - cards_constructed.min.json 传统对战精简词典（剥离 flavor/artist/playRequirements 等）
 *   - meta.json                  构建号、ETag、文件数量与 sha256 校验锚点
 *
 * 注意：必须拉取全量 /v1/latest/zhCN/cards.json（不能用 cards.collectible.json，
 *       否则会丢失战棋随从、英雄技能、饰品、畸变等非收藏实体）。
 *
 * 用法：
 *   node tools/build-card-catalog.mjs [--force] [--src <cards.json>] [--out-dir <dir>] [--season-tag <tag>]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LATEST_CARDS_URL = 'https://api.hearthstonejson.com/v1/latest/zhCN/cards.json';
const VERSIONS_INDEX_URL = 'https://api.hearthstonejson.com/v1/';

const RACE_ZH = {
  ALL: '全部',
  BEAST: '野兽',
  DEMON: '恶魔',
  DRAGON: '龙',
  ELEMENTAL: '元素',
  MECHANICAL: '机械',
  MURLOC: '鱼人',
  NAGA: '纳迦',
  PIRATE: '海盗',
  QUILBOAR: '野猪人',
  UNDEAD: '亡灵',
  TOTEM: '图腾',
};

const BG_TYPES = new Set([
  'MINION',
  'SPELL',
  'HERO',
  'HERO_POWER',
  'BATTLEGROUND_SPELL',
  'BATTLEGROUND_TRINKET',
  'BATTLEGROUND_ANOMALY',
  'BATTLEGROUND_QUEST_REWARD',
  'BATTLEGROUND_HERO_BUDDY',
  'GAME_MODE_BUTTON',
  'ENCHANTMENT',
]);

const EXTRA_MECHANIC_IDS = new Set([
  'BG34_BlackMarket',
  'BG_OldGod',
]);

const CONSTRUCTED_TYPES = new Set(['MINION', 'SPELL', 'WEAPON', 'HERO', 'HERO_POWER', 'LOCATION']);
const EXCLUDED_SETS = new Set(['LETTUCE', 'MERCENARIES_DEV', 'PLACEHOLDER_202204', 'CHEAT', 'CREDITS']);

function parseArgs(argv) {
  const opts = { force: false, src: '', outDir: resolve(ROOT, 'src/data'), seasonTag: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--force') opts.force = true;
    else if (a === '--src' && argv[i + 1]) opts.src = resolve(argv[++i]);
    else if (a === '--out-dir' && argv[i + 1]) opts.outDir = resolve(argv[++i]);
    else if (a === '--season-tag' && argv[i + 1]) opts.seasonTag = argv[++i];
  }
  return opts;
}

function sha256Of(textOrBuf) {
  return createHash('sha256').update(textOrBuf).digest('hex');
}

function readJsonSafe(filePath) {
  try {
    if (!existsSync(filePath)) return null;
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function cleanCardText(raw) {
  let s = String(raw ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/\[x\]/gi, '')
    .replace(/\r?\n/g, ' ')
    .replace(/[#$@]/g, '')
    .replace(/[（(]\s*还剩\s*\d+\s*[回合个张次]+[！!]?\s*[）)]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // HearthstoneJSON 部分战棋牌中文文本存在多状态拼接（如「…获得+1攻击力。1每当你施放…」）
  const multiMatch = /([。！？）」])[0-9](?=[\u4e00-\u9fa5])/.exec(s);
  if (multiMatch) {
    const idx = multiMatch.index;
    const left = s.slice(0, idx + 1).trim();
    const right = s.slice(idx + 2).trim();
    const norm = (x) => x.replace(/[^\u4e00-\u9fa5A-Za-z]/g, '');
    const nLeft = norm(left);
    const nRight = norm(right);
    const sameHead = nLeft.length >= 3 && nRight.length >= 3 && nLeft.slice(0, 3) === nRight.slice(0, 3);
    const tailMarker = /（已完成！）|（已获取！）|（已就绪！）|\+0\/|\/\+0/.test(right);
    if (sameHead || tailMarker) {
      s = left;
    }
  }
  if (s.length >= 16) {
    const mid = Math.floor(s.length / 2);
    for (const offset of [0, 1, -1]) {
      const idx = mid + offset;
      if (idx > 6 && idx < s.length - 6) {
        const a = s.slice(0, idx).replace(/^\d+/, '').trim();
        const b = s.slice(idx).replace(/^\d+/, '').trim();
        if (a && a === b) {
          s = a;
          break;
        }
      }
    }
  }
  return s;
}

function sanitizeCardText(id, text) {
  if (!text) return text;
  if (id === 'BG_OldGod' && /0个友方畸变怪|的\d{5,}/.test(text)) {
    return '战斗中友方畸变怪死亡累积进度后唤醒畸变体';
  }
  if (/^HERO_\d+[a-z]*bp2?$/i.test(id)) {
    return text.replace(/\{0\}/g, '1/1').replace(/([+\u4e00-\u9fa5])[ad](\d+)/g, '$1$2');
  }
  return text.replace(/的\d{5,}/g, '的随从');
}

function formatTribes(c) {
  const arr = Array.isArray(c.races) && c.races.length ? c.races : (c.race ? [c.race] : []);
  const mapped = arr.map((r) => RACE_ZH[r]).filter(Boolean);
  return mapped;
}

function isBgCard(c, referencedBgHpIds) {
  if (!c || !c.id || !c.name) return false;
  if (EXCLUDED_SETS.has(String(c.set ?? ''))) return false;
  if (EXTRA_MECHANIC_IDS.has(c.id)) return true;
  if (referencedBgHpIds?.has(c.id)) return true;
  if (c.type === 'ENCHANTMENT' || c.type === 'MOVE_MINION_HOVER_TARGET' || c.type === 'LETTUCE_ABILITY') return false;
  if (String(c.name).includes('[DNT]')) return false;
  if (!BG_TYPES.has(c.type)) return false;
  if (c.set === 'BATTLEGROUNDS' || c.set === 'BATTLEGROUNDS_EVENT') return true;
  if (c.isBattlegroundsPoolMinion || c.isBattlegroundsPoolSpell || c.battlegroundsHero) return true;
  if (Number.isFinite(c.techLevel) && c.techLevel > 0) return true;
  if (/^BATTLEGROUND_/.test(String(c.type))) return true;
  return false;
}

const STANDARD_HERO_POWER_SETS = new Set([
  'CORE', 'EXPERT1', 'LEGACY', 'BASIC',
  'THE_SUNKEN_CITY', 'REVENDRETH', 'RETURN_OF_THE_LICH_KING', 'PATH_OF_ARTHAS',
  'FESTIVAL_OF_LEGENDS', 'TITANS', 'WILD_WEST', 'WHIZBANGS_WORKSHOP',
  'ISLAND_VACATION', 'SPACE', 'EMERALD_DREAM', 'EVENT',
]);

function isConstructedCard(c, referencedConHpIds) {
  if (!c || !c.id || !c.name) return false;
  if (EXCLUDED_SETS.has(String(c.set ?? ''))) return false;
  if (c.set === 'BATTLEGROUNDS' || c.set === 'BATTLEGROUNDS_EVENT') return false;
  if (c.set === 'HERO_SKINS') {
    return c.type === 'HERO' && /^HERO_\d{2}$/.test(c.id);
  }
  if (!CONSTRUCTED_TYPES.has(String(c.type ?? ''))) return false;
  if (String(c.name).includes('[DNT]')) return false;
  if (c.type === 'HERO_POWER') {
    if (referencedConHpIds?.has(c.id)) return true;
    if (/^HERO_\d+[a-z]*bp2?$/i.test(c.id)) return true;
    if (c.collectible === true) return true;
    if (STANDARD_HERO_POWER_SETS.has(String(c.set ?? '')) && !/(?:_[0-9]+H|BOSS|NAX|BRM|LOE|KARA|ICC|LOOT|GILA|BOT|TRL|DAL|ULD|DRG|BTA|SCH|DMF|BOM|BFA|AV_|TB_)/i.test(c.id)) {
      return true;
    }
    return false;
  }
  if (c.collectible === true) return true;
  return /^(?:EX1_|CS2_|CORE_|GAME_005)/.test(c.id) && !c.battlegroundsHero;
}

function resolveHeroPower(c, byDbfId, byId) {
  if (!c || c.type !== 'HERO') return null;
  let hpDbfId = c.heroPowerDbfId;
  if (!hpDbfId && c.battlegroundsSkinParentId && byDbfId.has(c.battlegroundsSkinParentId)) {
    hpDbfId = byDbfId.get(c.battlegroundsSkinParentId)?.heroPowerDbfId;
  }
  if (!hpDbfId && c.skinParentId) {
    const parent = byId.get(c.skinParentId);
    hpDbfId = parent?.heroPowerDbfId;
  }
  if (!hpDbfId) return null;
  const hp = byDbfId.get(hpDbfId);
  if (!hp || !hp.id || !hp.name) return null;
  const text = sanitizeCardText(hp.id, cleanCardText(hp.text));
  return {
    id: String(hp.id),
    name: String(hp.name),
    cost: Number.isFinite(hp.cost) ? hp.cost : 0,
    text,
  };
}

function inferBgSlotHint(c) {
  const t = String(c.type ?? '');
  if (t === 'BATTLEGROUND_ANOMALY' || c.id === 'BG34_BlackMarket') {
    return { slotHint: 'GLOBAL_RULE', category: t === 'BATTLEGROUND_ANOMALY' ? 'ANOMALY' : 'OTHER' };
  }
  if (t === 'BATTLEGROUND_TRINKET') return { slotHint: 'PERSONAL_SLOT', category: 'TRINKET' };
  if (t === 'BATTLEGROUND_QUEST_REWARD') return { slotHint: 'PERSONAL_SLOT', category: 'QUEST_REWARD' };
  if (t === 'BATTLEGROUND_HERO_BUDDY' || c.isBattlegroundsBuddy) return { slotHint: 'PERSONAL_SLOT', category: 'BUDDY' };
  if (t === 'SPELL' && /Quest/i.test(c.id)) return { slotHint: 'PERSONAL_SLOT', category: 'QUEST' };
  return null;
}

async function inspectRemoteHead() {
  const res = await fetch(LATEST_CARDS_URL, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(15000) });
  const loc = res.headers.get('location') ?? '';
  const buildFromLoc = /\/v1\/(\d+)\//.exec(loc);
  const etag = res.headers.get('etag') ?? '';
  const lastModified = res.headers.get('last-modified') ?? '';
  let hsBuild = buildFromLoc ? Number(buildFromLoc[1]) : 0;
  if (!hsBuild) {
    try {
      const idxRes = await fetch(VERSIONS_INDEX_URL, { signal: AbortSignal.timeout(15000) });
      if (idxRes.ok) {
        const html = await idxRes.text();
        const nums = [...html.matchAll(/href="(?:\/v1\/)?(\d{5,7})\/?"/g)].map((m) => Number(m[1]));
        if (nums.length) hsBuild = Math.max(...nums);
      }
    } catch {
      // 忽略版本页拉取失败
    }
  }
  return { status: res.status, hsBuild, etag, lastModified };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  mkdirSync(opts.outDir, { recursive: true });
  const metaPath = resolve(opts.outDir, 'meta.json');
  const existingMeta = readJsonSafe(metaPath);
  const rulesPath = resolve(opts.outDir, 'bg_season_rules.json');
  const existingRules = readJsonSafe(rulesPath);
  const bgSeasonTag = opts.seasonTag || existingRules?.seasonId || existingMeta?.bgSeasonTag || 'S12_TIMEWARPED_TRINKETS';

  let headInfo = { status: 0, hsBuild: existingMeta?.hsBuild || 0, etag: '', lastModified: '' };
  let rawCards;

  if (opts.src && existsSync(opts.src)) {
    rawCards = JSON.parse(readFileSync(opts.src, 'utf8'));
  } else {
    headInfo = await inspectRemoteHead();
    const sameBuild = headInfo.hsBuild > 0 && existingMeta?.hsBuild === headInfo.hsBuild;
    const sameEtag = Boolean(headInfo.etag && existingMeta?.sourceEtag && existingMeta.sourceEtag === headInfo.etag);
    const sameLm = Boolean(headInfo.lastModified && existingMeta?.sourceLastModified && existingMeta.sourceLastModified === headInfo.lastModified);
    if (!opts.force && existingMeta && ((sameBuild && !headInfo.etag) || sameEtag || sameLm)) {
      console.log(`远程卡库无变化（build=${headInfo.hsBuild || existingMeta.hsBuild}，etag=${headInfo.etag || 'none'}），跳过下载。`);
      return;
    }
    const res = await fetch(LATEST_CARDS_URL, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) {
      throw new Error(`拉取 HearthstoneJSON 失败: HTTP ${res.status}`);
    }
    if (!headInfo.etag) headInfo.etag = res.headers.get('etag') ?? '';
    if (!headInfo.lastModified) headInfo.lastModified = res.headers.get('last-modified') ?? '';
    rawCards = await res.json();
  }

  const idSet = new Set();
  const dbfToId = new Map();
  const byDbfId = new Map();
  const byId = new Map();
  for (const c of rawCards) {
    if (c?.id) {
      idSet.add(c.id);
      byId.set(c.id, c);
    }
    if (c?.dbfId && c?.id) {
      dbfToId.set(c.dbfId, c.id);
      byDbfId.set(c.dbfId, c);
    }
  }

  const referencedBgHpIds = new Set();
  const referencedConHpIds = new Set();
  for (const c of rawCards) {
    if (!c || c.type !== 'HERO') continue;
    const hp = resolveHeroPower(c, byDbfId, byId);
    if (!hp) continue;
    if (isBgCard(c)) referencedBgHpIds.add(hp.id);
    if (isConstructedCard(c)) referencedConHpIds.add(hp.id);
  }

  const bgDict = {};
  const conDict = {};
  let bgCount = 0;
  let conCount = 0;

  for (const c of rawCards) {
    if (isBgCard(c, referencedBgHpIds)) {
      const entry = {
        name: String(c.name),
        type: String(c.type),
      };
      if (Number.isFinite(c.dbfId)) entry.dbfId = c.dbfId;
      if (Number.isFinite(c.techLevel) && c.techLevel > 0) entry.tier = c.techLevel;
      else if (Number.isFinite(c.cost)) entry.cost = c.cost;
      const tribes = formatTribes(c);
      if (tribes.length) entry.tribes = tribes;
      if (Number.isFinite(c.attack)) entry.atk = c.attack;
      if (Number.isFinite(c.health)) entry.hp = c.health;
      const text = sanitizeCardText(c.id, cleanCardText(c.text));
      if (text) entry.text = text;
      const hp = resolveHeroPower(c, byDbfId, byId);
      if (hp) {
        entry.heroPowerId = hp.id;
        entry.heroPowerName = hp.name;
        entry.heroPowerCost = hp.cost;
        if (hp.text) entry.heroPowerText = hp.text;
      }

      const premiumId = c.battlegroundsPremiumDbfId ? dbfToId.get(c.battlegroundsPremiumDbfId) : undefined;
      const normalId = c.battlegroundsNormalDbfId ? dbfToId.get(c.battlegroundsNormalDbfId) : undefined;
      if (premiumId && premiumId !== c.id) {
        entry.goldenId = premiumId;
      } else if (!normalId && !/_G$/.test(c.id) && idSet.has(`${c.id}_G`)) {
        entry.goldenId = `${c.id}_G`;
      }
      if (normalId && normalId !== c.id) {
        entry.normalId = normalId;
        entry.isGolden = true;
      } else if (/_G$/.test(c.id) && idSet.has(c.id.slice(0, -2))) {
        entry.normalId = c.id.slice(0, -2);
        entry.isGolden = true;
      }

      const hint = inferBgSlotHint(c);
      if (hint) {
        entry.slotHint = hint.slotHint;
        entry.category = hint.category;
      }
      if (c.battlegroundsSkinParentId && dbfToId.has(c.battlegroundsSkinParentId)) {
        entry.skinParentId = dbfToId.get(c.battlegroundsSkinParentId);
      }
      if (c.isBattlegroundsPoolMinion || c.isBattlegroundsPoolSpell) entry.isPool = true;
      if (c.isBattlegroundsBuddy) entry.isBuddy = true;
      if (c.battlegroundsTimewarpCard) entry.isTimewarped = true;
      if (c.isBattlegroundsDuosExclusive) entry.isDuosOnly = true;

      bgDict[c.id] = entry;
      bgCount += 1;
    }

    if (isConstructedCard(c, referencedConHpIds)) {
      const entry = {
        name: String(c.name),
        type: String(c.type),
        cost: Number.isFinite(c.cost) ? c.cost : 0,
        cardClass: String(c.cardClass ?? 'NEUTRAL'),
      };
      if (c.spellSchool) entry.spellSchool = String(c.spellSchool);
      if (Number.isFinite(c.attack)) entry.atk = c.attack;
      if (Number.isFinite(c.health)) entry.hp = c.health;
      const text = sanitizeCardText(c.id, cleanCardText(c.text));
      if (text) entry.text = text;
      const hp = resolveHeroPower(c, byDbfId, byId);
      if (hp) {
        entry.heroPowerId = hp.id;
        entry.heroPowerName = hp.name;
        entry.heroPowerCost = hp.cost;
        if (hp.text) entry.heroPowerText = hp.text;
      }
      conDict[c.id] = entry;
      conCount += 1;
    }
  }

  const bgJson = JSON.stringify(bgDict);
  const conJson = JSON.stringify(conDict);
  const bgPath = resolve(opts.outDir, 'cards_bg.min.json');
  const conPath = resolve(opts.outDir, 'cards_constructed.min.json');
  writeFileSync(bgPath, bgJson, 'utf8');
  writeFileSync(conPath, conJson, 'utf8');

  const files = {
    constructed: { path: 'cards_constructed.min.json', count: conCount, sha256: sha256Of(conJson) },
    battlegrounds: { path: 'cards_bg.min.json', count: bgCount, sha256: sha256Of(bgJson) },
  };
  if (existsSync(rulesPath)) {
    const rulesRaw = readFileSync(rulesPath, 'utf8');
    files.seasonRules = { path: 'bg_season_rules.json', sha256: sha256Of(rulesRaw) };
  }

  const meta = {
    schemaVersion: 1,
    hsBuild: headInfo.hsBuild || existingMeta?.hsBuild || 0,
    sourceEtag: headInfo.etag || undefined,
    sourceLastModified: headInfo.lastModified || undefined,
    locale: 'zhCN',
    updatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
    bgSeasonTag,
    files,
  };
  writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  const bgKb = Math.round(Buffer.byteLength(bgJson, 'utf8') / 1024);
  const conKb = Math.round(Buffer.byteLength(conJson, 'utf8') / 1024);
  console.log(`双模式瘦身卡库构建完成（build=${meta.hsBuild}）：战棋 ${bgCount} 张(${bgKb} KB) + 传统 ${conCount} 张(${conKb} KB) -> ${opts.outDir}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
