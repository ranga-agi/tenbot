/**
 * Remembers who has partnered with (and played against) whom recently, as well
 * as monthly court ball-bringing duty ("Ball Duty"), so matchup generation can
 * steer away from repeated pairings and distribute bringing balls fairly.
 *
 * Stored per group under `data/pair-history/<chatId>.json` (same per-group layout
 * as `data/scores/<chatId>.json`, `data/names/<chatId>.json`, and
 * `data/player-activity/<chatId>.json`). Legacy monolithic `data/pair-history.json`
 * is automatically migrated into per-group files. Losing a file is harmless --
 * it just means draws for that group go back to being unbiased.
 *
 * Draws are stored raw (one entry per generated session) rather than as
 * running totals, because that lets us do two things totals can't:
 *   - prune anything older than the freshness window, so the bias fades
 *   - replace a single poll's entry when "!rematch" regenerates it, instead
 *     of counting that poll's pairings and ball duty twice
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
let stats = null;
try {
  stats = require('./stats');
} catch (_) {}

let ratings = null;
try {
  ratings = require('./ratings');
} catch (_) {}

let namesStore = null;
try {
  namesStore = require('./names');
} catch (_) {}

let groupsConfig = null;
try {
  groupsConfig = require('./groupsConfig');
} catch (_) {}

const HISTORY_FILE = path.join(DATA_DIR, 'pair-history.json');
const HISTORY_DIR = path.join(DATA_DIR, 'pair-history');
const DEFAULT_SCOPE = 'default';

// A pairing's weight halves every this-many days, so last week's pairing
// matters more than one from three weeks ago rather than counting the same.
const RECENCY_HALF_LIFE_DAYS = 7;

// Rolling window used when distributing & reporting ball duty fairness.
const BALL_DUTY_WINDOW_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

let failedLegacyMigrationMtime = null;

function emptyHistory() {
  return { draws: [] };
}

function isDirectMessageJid(chatId) {
  if (!chatId || typeof chatId !== 'string') return false;
  const c = chatId.trim().toLowerCase();
  return c.endsWith('@s.whatsapp.net') || c.endsWith('@lid') || c === 'status@broadcast';
}

function normalizeScopeId(chatId = null) {
  if (!chatId || typeof chatId !== 'string') return DEFAULT_SCOPE;
  const clean = chatId.trim();
  if (!clean || isDirectMessageJid(clean)) return DEFAULT_SCOPE;
  return clean;
}

function sanitizeChatId(chatId = null) {
  const scope = normalizeScopeId(chatId);
  return scope.replace(/[/\\:*?"<>|]/g, '_');
}

function getGroupFilePath(chatId = null) {
  return path.join(HISTORY_DIR, `${sanitizeChatId(chatId)}.json`);
}

function ensureHistoryDir() {
  if (!fs.existsSync(HISTORY_DIR)) {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
  }
}

function readHistoryFileRaw(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return emptyHistory();
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    const draws = Array.isArray(parsed?.draws) ? parsed.draws : [];
    return { draws };
  } catch (err) {
    console.error(`⚠️  Failed to read ${path.basename(filePath)}, starting fresh:`, err.message);
    return emptyHistory();
  }
}

/**
 * One-time migration from legacy flat `data/pair-history.json` into per-group
 * files under `data/pair-history/<chatId>.json`.
 */
function migrateLegacyHistoryFile({ removeLegacy = true } = {}) {
  if (!fs.existsSync(HISTORY_FILE)) {
    failedLegacyMigrationMtime = null;
    return { migrated: false, groups: 0, draws: 0 };
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
    failedLegacyMigrationMtime = null;
  } catch (err) {
    try {
      failedLegacyMigrationMtime = fs.statSync(HISTORY_FILE).mtimeMs;
    } catch (_) {
      failedLegacyMigrationMtime = Date.now();
    }
    console.error('⚠️  Failed to read legacy pair-history.json for migration:', err.message);
    return { migrated: false, groups: 0, draws: 0 };
  }

  const rawDraws = Array.isArray(parsed?.draws) ? parsed.draws : [];
  ensureHistoryDir();

  const buckets = new Map();
  let migratedDraws = 0;

  for (const draw of rawDraws) {
    if (!draw || typeof draw !== 'object') continue;
    const scopeId = normalizeScopeId(draw.chatId);
    if (!buckets.has(scopeId)) buckets.set(scopeId, []);
    const normalizedDraw = {
      ...draw,
      chatId: scopeId !== DEFAULT_SCOPE ? scopeId : (draw.chatId || null)
    };
    buckets.get(scopeId).push(normalizedDraw);
    migratedDraws += 1;
  }

  let allWritesOk = true;
  const drawKey = (d) => `${d?.pollId || ''}::${d?.at || ''}`;

  for (const [scopeId, incoming] of buckets.entries()) {
    const filePath = getGroupFilePath(scopeId);
    const existing = readHistoryFileRaw(filePath).draws;
    const merged = [...existing];
    const seen = new Set(existing.map(drawKey));
    for (const d of incoming) {
      const k = drawKey(d);
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(d);
      }
    }
    merged.sort((a, b) => (Date.parse(a?.at) || 0) - (Date.parse(b?.at) || 0));
    try {
      fs.writeFileSync(filePath, JSON.stringify({ draws: merged }, null, 2));
    } catch (err) {
      allWritesOk = false;
      console.error(`⚠️  Failed to write migrated pair history for ${scopeId}:`, err.message);
    }
  }

  if (removeLegacy && allWritesOk) {
    try {
      fs.unlinkSync(HISTORY_FILE);
    } catch (err) {
      console.error('⚠️  Failed to remove legacy pair-history.json after migration:', err.message);
    }
  }

  if (migratedDraws > 0) {
    console.log(`[pairHistory] Migrated ${migratedDraws} draw(s) across ${buckets.size} group(s) into data/pair-history/.`);
  }

  return { migrated: true, groups: buckets.size, draws: migratedDraws };
}

function migrateLegacyHistoryIfNeeded() {
  if (!fs.existsSync(HISTORY_FILE)) {
    failedLegacyMigrationMtime = null;
    return;
  }
  if (failedLegacyMigrationMtime !== null) {
    try {
      const currentMtime = fs.statSync(HISTORY_FILE).mtimeMs;
      if (currentMtime === failedLegacyMigrationMtime) return;
    } catch (_) {
      return;
    }
  }
  migrateLegacyHistoryFile();
}

/** Extracts a clean player identifier string from a string or player object. */
function getPlayerId(p) {
  if (!p) return null;
  if (typeof p === 'string') {
    const s = p.trim();
    return s || null;
  }
  if (typeof p === 'object') {
    const s = String(p.id || p.name || '').trim();
    return s || null;
  }
  return null;
}

function getPlayerDisplayName(p, chatId = null) {
  if (!p) return null;
  if (typeof p === 'object' && p.name && String(p.name).trim()) {
    return String(p.name).trim();
  }
  const id = getPlayerId(p);
  if (!id) return null;
  if (namesStore && typeof namesStore.getName === 'function') {
    const known = namesStore.getName(id, chatId);
    if (known) return known;
  }
  return id;
}

/**
 * Resolves a canonical lowercase lookup key so a player recorded once as a LID
 * and once by display name/alias shares the same Ball Duty history bucket.
 */
function canonicalPlayerKey(p, chatId = null) {
  const id = getPlayerId(p);
  if (!id) return null;

  if (namesStore && typeof namesStore.resolveCanonicalId === 'function') {
    const canon = namesStore.resolveCanonicalId(id);
    if (canon && canon !== id) {
      return String(canon).trim().toLowerCase();
    }
  }

  if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
    try {
      const found = namesStore.findIdByNameOrAlias(id, chatId) ||
        (typeof p === 'object' && p.name ? namesStore.findIdByNameOrAlias(p.name, chatId) : null);
      if (found?.id) {
        const canon = typeof namesStore.resolveCanonicalId === 'function'
          ? (namesStore.resolveCanonicalId(found.id) || found.id)
          : found.id;
        return String(canon).trim().toLowerCase();
      }
    } catch (_) {}
  }

  if (ratings && typeof ratings.keyFor === 'function') {
    const k = ratings.keyFor(id);
    if (k) return k;
  }
  return id.toLowerCase();
}

function isPlaceholderPlayerId(idOrPlayer) {
  const id = getPlayerId(idOrPlayer);
  if (!id) return true;
  if (ratings && typeof ratings.isPlaceholder === 'function' && ratings.isPlaceholder(id)) {
    return true;
  }
  return /^(?:tbd|tba|unknown|open|someone|me|creator|player(?:\s*\d+\*?|\s*\(\d+\))?|\?+|_+)$/i.test(id);
}

/** Validates and standardizes a pair entry [a, b]. Returns null if invalid or self-pairing. */
function sanitizePair(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const a = getPlayerId(pair[0]);
  const b = getPlayerId(pair[1]);
  if (!a || !b || a === b) return null;
  return [a, b];
}

function sanitizeBallDutyItem(item) {
  if (!item || typeof item !== 'object') return null;
  const playerId = getPlayerId(item.playerId || item.player || item.playerName);
  if (!playerId) return null;
  const playerName = String(item.playerName || item.name || playerId).trim() || playerId;
  const rawCourt = item.court !== undefined && item.court !== null ? String(item.court).trim() : '';
  return {
    court: rawCourt || 'Court 1',
    playerId,
    playerName
  };
}

/** Sanitizes partner/opponent pairs and optional ballDuty entries in a draw. */
function sanitizeDraw(draw) {
  if (!draw || typeof draw !== 'object') return null;
  const partners = (Array.isArray(draw.partners) ? draw.partners : [])
    .map(sanitizePair)
    .filter(Boolean);
  const opponents = (Array.isArray(draw.opponents) ? draw.opponents : [])
    .map(sanitizePair)
    .filter(Boolean);
  const cleanBallDuty = Array.isArray(draw.ballDuty)
    ? draw.ballDuty.map(sanitizeBallDutyItem).filter(Boolean)
    : null;

  const out = {
    ...draw,
    partners,
    opponents
  };
  if (cleanBallDuty && cleanBallDuty.length > 0) {
    out.ballDuty = cleanBallDuty;
  } else {
    delete out.ballDuty;
  }
  return out;
}

function shouldRetainDrawAt(atMs, chatId = null, now = Date.now()) {
  if (!Number.isFinite(atMs) || atMs <= 0) return false;
  if (stats && typeof stats.shouldRetainTimestampByScorePolicy === 'function') {
    return stats.shouldRetainTimestampByScorePolicy(atMs, chatId, now);
  }
  return true;
}

/**
 * Drops draws that have aged out of the scores retention window
 * (calendar months + leaderboard publish policy) or have no valid pairings/duty.
 */
function prune(draws, now = Date.now(), chatId = null) {
  return (draws || [])
    .map(sanitizeDraw)
    .filter((d) => {
      if (!d) return false;
      const at = Date.parse(d.at);
      const targetChatId = d.chatId || chatId || null;
      const hasContent = d.partners.length > 0 ||
        d.opponents.length > 0 ||
        (Array.isArray(d.ballDuty) && d.ballDuty.length > 0);
      return shouldRetainDrawAt(at, targetChatId, now) && hasContent;
    });
}

function load(now = Date.now(), chatId = null) {
  migrateLegacyHistoryIfNeeded();
  const filePath = getGroupFilePath(chatId);
  const rawDraws = readHistoryFileRaw(filePath).draws;
  return { draws: prune(rawDraws, now, chatId) };
}

function pruneExpiredDraws(now = Date.now(), chatId = null) {
  migrateLegacyHistoryIfNeeded();

  if (chatId) {
    const filePath = getGroupFilePath(chatId);
    if (!fs.existsSync(filePath)) return 0;
    const rawDraws = readHistoryFileRaw(filePath).draws;
    const retained = prune(rawDraws, now, chatId);
    const prunedCount = rawDraws.length - retained.length;
    if (prunedCount > 0) {
      save({ draws: retained }, chatId);
      console.log(`[pairHistory] Pruned ${prunedCount} expired draw(s) past scores retention window.`);
    }
    return prunedCount;
  }

  if (!fs.existsSync(HISTORY_DIR)) return 0;
  let totalPruned = 0;
  try {
    const files = fs.readdirSync(HISTORY_DIR).filter((f) => f.endsWith('.json'));
    for (const file of files) {
      const filePath = path.join(HISTORY_DIR, file);
      const gid = file.slice(0, -'.json'.length);
      const targetChatId = gid === DEFAULT_SCOPE ? null : gid;
      const rawDraws = readHistoryFileRaw(filePath).draws;
      const retained = prune(rawDraws, now, targetChatId);
      const prunedCount = rawDraws.length - retained.length;
      if (prunedCount > 0) {
        fs.writeFileSync(filePath, JSON.stringify({ draws: retained }, null, 2));
        totalPruned += prunedCount;
      }
    }
  } catch (err) {
    console.error('⚠️  Failed to prune pair history files:', err.message);
  }

  if (totalPruned > 0) {
    console.log(`[pairHistory] Pruned ${totalPruned} expired draw(s) past scores retention window.`);
  }
  return totalPruned;
}

function save(history, chatId = null) {
  const cleanDraws = Array.isArray(history?.draws) ? history.draws : [];
  try {
    ensureHistoryDir();

    if (typeof chatId === 'string' && chatId.trim()) {
      fs.writeFileSync(getGroupFilePath(chatId), JSON.stringify({ draws: cleanDraws }, null, 2));
      return;
    }

    if (cleanDraws.length === 0) {
      fs.writeFileSync(getGroupFilePath(DEFAULT_SCOPE), JSON.stringify(emptyHistory(), null, 2));
      return;
    }

    const buckets = new Map();
    for (const draw of cleanDraws) {
      if (!draw || typeof draw !== 'object') continue;
      const scopeId = normalizeScopeId(draw.chatId);
      if (!buckets.has(scopeId)) buckets.set(scopeId, []);
      buckets.get(scopeId).push(draw);
    }
    for (const [scopeId, draws] of buckets.entries()) {
      fs.writeFileSync(getGroupFilePath(scopeId), JSON.stringify({ draws }, null, 2));
    }
  } catch (err) {
    console.error('⚠️  Failed to save pair history:', err.message);
  }
}

function reset(chatId = null) {
  if (typeof chatId === 'string' && chatId.trim()) {
    const filePath = getGroupFilePath(chatId);
    if (fs.existsSync(filePath)) {
      try { fs.unlinkSync(filePath); } catch (_) {}
    }
    return;
  }
  if (fs.existsSync(HISTORY_DIR)) {
    try {
      for (const file of fs.readdirSync(HISTORY_DIR)) {
        if (file.endsWith('.json')) {
          try { fs.unlinkSync(path.join(HISTORY_DIR, file)); } catch (_) {}
        }
      }
    } catch (_) {}
  }
}

/** Stable key for an unordered pair of player ids. */
function pairKey(a, b) {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

/**
 * Collects every partner pair and opponent pair in a generated schedule.
 * Singles courts have one player per side, so they contribute an opponent
 * pair and no partner pair -- the .length checks below handle that.
 */
function pairsInSchedule(schedule) {
  const partners = [];
  const opponents = [];

  for (const set of schedule?.sets || []) {
    for (const court of set.courts || []) {
      const teams = [court.teamA || [], court.teamB || []];
      for (const team of teams) {
        for (let i = 0; i < team.length; i++) {
          for (let j = i + 1; j < team.length; j++) {
            const idA = getPlayerId(team[i]);
            const idB = getPlayerId(team[j]);
            if (idA && idB && idA !== idB && !isPlaceholderPlayerId(idA) && !isPlaceholderPlayerId(idB)) {
              partners.push([idA, idB]);
            }
          }
        }
      }
      for (const a of teams[0]) {
        for (const b of teams[1]) {
          const idA = getPlayerId(a);
          const idB = getPlayerId(b);
          if (idA && idB && idA !== idB && !isPlaceholderPlayerId(idA) && !isPlaceholderPlayerId(idB)) {
            opponents.push([idA, idB]);
          }
        }
      }
    }
  }

  return { partners, opponents };
}

function extractBallDutyFromSchedule(schedule) {
  const result = [];
  if (Array.isArray(schedule?.ballDuty) && schedule.ballDuty.length > 0) {
    for (const item of schedule.ballDuty) {
      const clean = sanitizeBallDutyItem(item);
      if (clean) result.push(clean);
    }
    if (result.length > 0) return result;
  }

  const firstSetCourts = schedule?.sets?.[0]?.courts || [];
  for (let i = 0; i < firstSetCourts.length; i++) {
    const court = firstSetCourts[i];
    if (court?.ballDuty) {
      const clean = sanitizeBallDutyItem({
        court: court.court ?? `Court ${i + 1}`,
        ...court.ballDuty
      });
      if (clean) result.push(clean);
    }
  }
  return result;
}

/**
 * Recency-weighted pair counts across the freshness window, for the matchup
 * scheduler to use as a cost. Returns Maps keyed by pairKey(); a pair that's
 * missing simply hasn't happened recently and costs nothing.
 */
function getPairWeights(now = Date.now(), chatId = null) {
  const partner = new Map();
  const opponent = new Map();

  const bump = (map, [a, b], weight) => {
    if (!a || !b || a === b) return;
    const key = pairKey(a, b);
    map.set(key, (map.get(key) || 0) + weight);
  };

  for (const draw of load(now, chatId).draws) {
    // If chatId is provided, ignore historical pairings from other groups
    if (chatId && draw.chatId && draw.chatId !== chatId) {
      continue;
    }
    const ageDays = (now - Date.parse(draw.at)) / MS_PER_DAY;
    const weight = 0.5 ** (ageDays / RECENCY_HALF_LIFE_DAYS);
    for (const pair of draw.partners || []) bump(partner, pair, weight);
    for (const pair of draw.opponents || []) bump(opponent, pair, weight);
  }

  return { partner, opponent };
}

/**
 * Aggregates ball-duty counts & sessions played across the trailing 30-day
 * window for a chat (from per-group `data/pair-history/<chatId>.json` draws).
 */
function getBallDutyStats(chatId = null, options = {}) {
  const now = Number.isFinite(options?.now) ? options.now : Date.now();
  const windowDays = Number.isFinite(options?.windowDays) && options.windowDays > 0
    ? options.windowDays
    : BALL_DUTY_WINDOW_DAYS;
  const excludePollId = options?.excludePollId || null;
  const cutoffMs = now - windowDays * MS_PER_DAY;

  const players = new Map();
  let totalSessions = 0;
  let totalAssignedCans = 0;
  let latestDraw = null;

  const ensureEntry = (ref, displayNameHint = null) => {
    const rawId = getPlayerId(ref);
    const key = canonicalPlayerKey(ref, chatId);
    if (!key) return null;
    let entry = players.get(key);
    const resolvedName = (displayNameHint && String(displayNameHint).trim()) || getPlayerDisplayName(ref, chatId) || rawId || key;
    if (!entry) {
      entry = {
        key,
        playerId: rawId || key,
        playerName: resolvedName,
        ballCount: 0,
        sessionsPlayed: 0,
        lastBroughtAt: null,
        lastPlayedAt: null,
        history: []
      };
      players.set(key, entry);
    } else if (resolvedName && !/@(lid|s\.whatsapp\.net)$/i.test(resolvedName) && /^(@|\d+@)/.test(entry.playerName)) {
      entry.playerName = resolvedName;
    } else if (displayNameHint && String(displayNameHint).trim() && entry.playerName === entry.playerId && resolvedName !== entry.playerId) {
      entry.playerName = resolvedName;
    }
    return entry;
  };

  const draws = load(now, chatId).draws
    .filter((d) => {
      if (chatId && d.chatId && d.chatId !== chatId) return false;
      if (excludePollId && d.pollId === excludePollId) return false;
      const atMs = Date.parse(d.at);
      if (!Number.isFinite(atMs) || atMs < cutoffMs || atMs > now + 60000) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  for (const draw of draws) {
    totalSessions += 1;
    const atMs = Date.parse(draw.at);
    const sessionKeys = new Set();

    for (const pair of [...(draw.partners || []), ...(draw.opponents || [])]) {
      for (const ref of pair) {
        const entry = ensureEntry(ref);
        if (entry) sessionKeys.add(entry.key);
      }
    }

    for (const duty of draw.ballDuty || []) {
      const entry = ensureEntry(duty.playerId || duty.playerName, duty.playerName);
      if (entry) {
        sessionKeys.add(entry.key);
        entry.ballCount += 1;
        totalAssignedCans += 1;
        if (!entry.lastBroughtAt || atMs > entry.lastBroughtAt) {
          entry.lastBroughtAt = atMs;
        }
        entry.history.push({
          at: draw.at,
          court: duty.court || 'Court 1',
          pollId: draw.pollId || null
        });
      }
    }

    for (const k of sessionKeys) {
      const entry = players.get(k);
      if (entry && (!entry.lastPlayedAt || atMs > entry.lastPlayedAt)) {
        entry.lastPlayedAt = atMs;
      }
      if (entry) entry.sessionsPlayed += 1;
    }

    if (!latestDraw || atMs >= Date.parse(latestDraw.at)) {
      latestDraw = draw;
    }
  }

  const sortedPlayers = [...players.values()].sort((a, b) => {
    if (b.ballCount !== a.ballCount) return b.ballCount - a.ballCount;
    if (b.sessionsPlayed !== a.sessionsPlayed) return b.sessionsPlayed - a.sessionsPlayed;
    return String(a.playerName).localeCompare(String(b.playerName));
  });

  return {
    windowDays,
    totalSessions,
    totalAssignedCans,
    players,
    sortedPlayers,
    latestDraw
  };
}

function normalizeCourtTitleForMatch(c) {
  return String(c || '')
    .trim()
    .toLowerCase()
    .replace(/^ct\s*(\d+)$/, 'court $1')
    .replace(/^(\d+)$/, 'court $1')
    .replace(/\s+/g, ' ');
}

function buildCourtBookerMap(prebookedCourts = [], chatId = null) {
  const map = new Map();
  const list = Array.isArray(prebookedCourts) ? prebookedCourts : (prebookedCourts ? [prebookedCourts] : []);
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const courtName = item.court || item.courtName || item.name;
    const owner = item.player || item.defaultPlayer || item.fullName;
    if (!courtName || !owner) continue;
    const courtKey = normalizeCourtTitleForMatch(courtName);
    const playerKey = canonicalPlayerKey(owner, chatId);
    if (courtKey && playerKey) {
      map.set(courtKey, playerKey);
    }
  }
  return map;
}

/**
 * Picks 1 player per Set 1 court to bring tennis balls for the match, minimizing
 * 30-day ball duty count, then sessions played without bringing / ratio, then
 * oldest last-brought date, with gentle deference away from the court booker on ties.
 * Annotates `court.ballDuty` on Set 1 courts and `schedule.ballDuty`.
 */
function assignBallDutyForSchedule(schedule, options = {}) {
  if (!schedule || !Array.isArray(schedule.sets) || schedule.sets.length === 0) {
    return [];
  }
  const set1 = schedule.sets[0];
  if (!set1 || !Array.isArray(set1.courts) || set1.courts.length === 0) {
    return [];
  }

  const chatId = options?.chatId || null;
  const now = Number.isFinite(options?.now) ? options.now : Date.now();
  const excludePollId = options?.excludePollId || null;
  const windowDays = options?.windowDays || BALL_DUTY_WINDOW_DAYS;
  const preserveExisting = Boolean(options?.preserveExisting);

  const statsSummary = getBallDutyStats(chatId, { now, excludePollId, windowDays });
  const statsMap = statsSummary.players;
  const courtBookers = buildCourtBookerMap(options?.prebookedCourts, chatId);
  const assignedKeys = new Set();
  const assignments = [];

  if (preserveExisting) {
    for (const c of set1.courts) {
      if (c?.ballDuty?.playerName || c?.ballDuty?.playerId) {
        const existingKey = canonicalPlayerKey(c.ballDuty.playerId || c.ballDuty.playerName, chatId);
        if (existingKey) assignedKeys.add(existingKey);
      }
    }
  }

  for (let i = 0; i < set1.courts.length; i++) {
    const court = set1.courts[i];
    const courtLabel = String(court.court !== undefined && court.court !== null ? court.court : `Court ${i + 1}`);
    if (preserveExisting && court.ballDuty?.playerName) {
      const existingDuty = court.ballDuty;
      const existingKey = canonicalPlayerKey(existingDuty.playerId || existingDuty.playerName, chatId);
      if (existingKey) assignedKeys.add(existingKey);
      const st = (existingKey && statsMap.get(existingKey)) || { ballCount: 0, sessionsPlayed: 0 };
      court.ballDuty = {
        ...existingDuty,
        court: courtLabel,
        playerId: existingDuty.playerId || existingDuty.playerName,
        playerName: existingDuty.playerName,
        monthlyCountBefore: existingDuty.monthlyCountBefore !== undefined ? existingDuty.monthlyCountBefore : st.ballCount,
        monthlyCountAfter: existingDuty.monthlyCountAfter !== undefined ? existingDuty.monthlyCountAfter : (st.ballCount + 1),
        sessionsPlayed: existingDuty.sessionsPlayed !== undefined ? existingDuty.sessionsPlayed : (st.sessionsPlayed + 1)
      };
      assignments.push({
        court: courtLabel,
        playerId: court.ballDuty.playerId,
        playerName: court.ballDuty.playerName
      });
      continue;
    }
    const courtKey = normalizeCourtTitleForMatch(courtLabel);
    const bookerKey = courtBookers.get(courtKey) || null;

    const rawCandidates = [...(court.teamA || []), ...(court.teamB || [])].filter((p) => Boolean(p) && !isPlaceholderPlayerId(p));
    if (rawCandidates.length === 0) continue;

    // Shuffle tie-break seed so slot 0 isn't deterministically chosen every session
    const scored = rawCandidates.map((p) => {
      const pId = getPlayerId(p);
      const pName = (typeof p === 'object' && p.name ? String(p.name).trim() : null) || getPlayerDisplayName(p, chatId) || pId;
      const key = canonicalPlayerKey(p, chatId) || String(pId || pName).toLowerCase();
      const st = statsMap.get(key) || {
        ballCount: 0,
        sessionsPlayed: 0,
        lastBroughtAt: null
      };
      const isBooker = Boolean(bookerKey && key === bookerKey);
      const ratio = st.ballCount / Math.max(1, st.sessionsPlayed);
      return {
        player: p,
        playerId: pId || pName,
        playerName: pName || pId,
        key,
        ballCount: st.ballCount,
        sessionsPlayed: st.sessionsPlayed,
        lastBroughtAt: st.lastBroughtAt ?? -Infinity,
        ratio,
        isBooker,
        tieRand: Math.random()
      };
    });

    const eligible = scored.filter((c) => !assignedKeys.has(c.key));
    const pool = eligible.length > 0 ? eligible : scored;

    pool.sort((a, b) => {
      // 1. Fewest balls brought in trailing 30 days
      if (a.ballCount !== b.ballCount) return a.ballCount - b.ballCount;
      // 2. If both have brought 0 cans, pick who played MORE sessions without bringing;
      //    otherwise pick lower cans-per-session ratio
      if (a.ballCount === 0) {
        if (b.sessionsPlayed !== a.sessionsPlayed) return b.sessionsPlayed - a.sessionsPlayed;
      } else {
        if (Math.abs(a.ratio - b.ratio) > 1e-6) return a.ratio - b.ratio;
        if (b.sessionsPlayed !== a.sessionsPlayed) return b.sessionsPlayed - a.sessionsPlayed;
      }
      // 3. Longest time since last bringing balls (never = -Infinity comes first)
      if (a.lastBroughtAt !== b.lastBroughtAt) return a.lastBroughtAt - b.lastBroughtAt;
      // 4. Gently prefer non-booker on exact ties
      if (a.isBooker !== b.isBooker) return a.isBooker ? 1 : -1;
      // 5. Fair random tie-breaker
      return a.tieRand - b.tieRand;
    });

    const chosen = pool[0];
    assignedKeys.add(chosen.key);

    const dutyEntry = {
      court: courtLabel,
      playerId: chosen.playerId,
      playerName: chosen.playerName,
      monthlyCountBefore: chosen.ballCount,
      monthlyCountAfter: chosen.ballCount + 1,
      sessionsPlayed: chosen.sessionsPlayed + 1
    };
    court.ballDuty = dutyEntry;
    assignments.push({
      court: dutyEntry.court,
      playerId: dutyEntry.playerId,
      playerName: dutyEntry.playerName
    });
  }

  schedule.ballDuty = assignments;
  return assignments;
}

/**
 * Synchronizes Set 1 `court.ballDuty` and `schedule.ballDuty` with any persisted
 * `pairHistory` draw (preserving manual `!ballduty swap` edits) and optionally assigns
 * Ball Duty for any court without an assignment yet.
 */
function syncScheduleBallDuty(schedule, options = {}) {
  if (!schedule || !Array.isArray(schedule.sets) || schedule.sets.length === 0) {
    return [];
  }
  const set1 = schedule.sets[0];
  if (!set1 || !Array.isArray(set1.courts) || set1.courts.length === 0) {
    return [];
  }

  const chatId = options?.chatId || null;
  const pollId = options?.pollId || null;
  const now = Number.isFinite(options?.now) ? options.now : Date.now();
  const windowDays = options?.windowDays || BALL_DUTY_WINDOW_DAYS;
  const assignMissing = options?.assignMissing !== false;
  const preserveExisting = Boolean(options?.preserveExisting);
  const preserveIfOnCourt = Boolean(options?.preserveIfOnCourt);

  const statsSummary = getBallDutyStats(chatId, { now, excludePollId: pollId || null, windowDays });
  const statsMap = statsSummary.players;

  let drawDuties = [];
  if (pollId) {
    const history = load(now, chatId);
    const matching = (history.draws || [])
      .filter((d) => (!chatId || !d.chatId || d.chatId === chatId) && d.pollId === pollId)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    if (matching.length > 0 && Array.isArray(matching[0].ballDuty)) {
      drawDuties = matching[0].ballDuty;
    }
  }

  const buildSyncedDutyEntry = (courtLabel, dutyRef) => {
    const playerName = dutyRef.playerName || getPlayerDisplayName(dutyRef.playerId, chatId) || dutyRef.playerId;
    const playerId = dutyRef.playerId || playerName;
    const key = canonicalPlayerKey(playerId || playerName, chatId) || String(playerId || playerName).toLowerCase();
    const st = statsMap.get(key) || { ballCount: 0, sessionsPlayed: 0 };
    return {
      court: courtLabel,
      playerId,
      playerName,
      monthlyCountBefore: st.ballCount,
      monthlyCountAfter: st.ballCount + 1,
      sessionsPlayed: st.sessionsPlayed + 1
    };
  };

  for (let i = 0; i < set1.courts.length; i++) {
    const court = set1.courts[i];
    const courtLabel = String(court.court !== undefined && court.court !== null ? court.court : `Court ${i + 1}`);
    const normCourt = normalizeCourtTitleForMatch(courtLabel);

    const drawMatch = drawDuties.find((d) => {
      const dNorm = normalizeCourtTitleForMatch(d.court);
      return dNorm === normCourt || (normCourt && dNorm.endsWith(` ${normCourt}`)) || (dNorm && normCourt.endsWith(` ${dNorm}`));
    });

    const candidates = [...(court.teamA || []), ...(court.teamB || [])].filter(Boolean);
    const isCandidateMatch = (dutyRef) => {
      if (!dutyRef) return false;
      const dKey = canonicalPlayerKey(dutyRef.playerId || dutyRef.playerName, chatId);
      const dName = String(dutyRef.playerName || '').trim().toLowerCase();
      return candidates.some((c) => {
        const cKey = canonicalPlayerKey(c, chatId);
        const cName = (typeof c === 'object' && c?.name ? c.name : String(c)).trim().toLowerCase();
        return (dKey && cKey && dKey === cKey) || (dName && cName && dName === cName);
      });
    };

    if (drawMatch && drawMatch.playerName) {
      if (preserveExisting || (preserveIfOnCourt && isCandidateMatch(drawMatch))) {
        court.ballDuty = buildSyncedDutyEntry(courtLabel, drawMatch);
        continue;
      }
    }

    if ((preserveExisting || (preserveIfOnCourt && isCandidateMatch(court.ballDuty))) && court.ballDuty?.playerName) {
      court.ballDuty = buildSyncedDutyEntry(courtLabel, court.ballDuty);
    } else if (preserveIfOnCourt) {
      delete court.ballDuty;
    }
  }

  if (assignMissing) {
    return assignBallDutyForSchedule(schedule, {
      chatId,
      now,
      excludePollId: pollId || null,
      windowDays,
      prebookedCourts: options?.prebookedCourts,
      preserveExisting: true
    });
  }

  const finalAssignments = [];
  for (let i = 0; i < set1.courts.length; i++) {
    const court = set1.courts[i];
    if (court?.ballDuty?.playerName) {
      finalAssignments.push({
        court: String(court.court !== undefined && court.court !== null ? court.court : `Court ${i + 1}`),
        playerId: court.ballDuty.playerId || court.ballDuty.playerName,
        playerName: court.ballDuty.playerName
      });
    }
  }
  schedule.ballDuty = finalAssignments;
  return finalAssignments;
}

/**
 * Reassigns ball duty on a stored draw (most recent draw in `chatId` unless
 * `pollId` is specified) and persists to `data/pair-history/<chatId>.json`.
 */
function reassignBallDuty({ chatId = null, pollId = null, courtQuery = null, playerQuery, now = Date.now() } = {}) {
  const cleanPlayer = String(playerQuery || '').trim();
  if (!cleanPlayer) {
    return { error: 'Please specify who should take Ball Duty (e.g. `!ballduty swap Mike` or `!ballduty swap Mike Court 2`).' };
  }

  const history = load(now, chatId);
  const matchingDraws = history.draws
    .filter((d) => {
      if (chatId && d.chatId && d.chatId !== chatId) return false;
      if (pollId && d.pollId !== pollId) return false;
      return true;
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  if (matchingDraws.length === 0) {
    return { error: 'No recent matchup draw found in this group to update Ball Duty for.' };
  }

  const targetDraw = matchingDraws[0];
  const duties = Array.isArray(targetDraw.ballDuty) ? targetDraw.ballDuty.map((d) => ({ ...d })) : [];

  // Resolve target player ID / name cleanly against namesStore or draw participants
  let resolvedId = cleanPlayer;
  let resolvedName = cleanPlayer;
  if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
    try {
      const found = namesStore.findIdByNameOrAlias(cleanPlayer, chatId);
      if (found?.id) {
        resolvedId = (typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(found.id) : null) || found.id;
        resolvedName = found.entry?.name || cleanPlayer;
      }
    } catch (_) {}
  }

  // Also check if an existing player in the draw matches by prefix/case
  const drawPlayerIds = new Set();
  for (const pair of [...(targetDraw.partners || []), ...(targetDraw.opponents || [])]) {
    for (const ref of pair) drawPlayerIds.add(ref);
  }
  const cleanLower = cleanPlayer.toLowerCase();
  for (const pid of drawPlayerIds) {
    const pName = getPlayerDisplayName(pid, chatId) || pid;
    if (pid.toLowerCase() === cleanLower || pName.toLowerCase() === cleanLower) {
      resolvedId = pid;
      resolvedName = pName;
      break;
    }
  }

  const normQueryCourt = courtQuery ? normalizeCourtTitleForMatch(courtQuery) : null;
  let targetIdx = -1;

  if (normQueryCourt) {
    targetIdx = duties.findIndex((d) => normalizeCourtTitleForMatch(d.court) === normQueryCourt ||
      normalizeCourtTitleForMatch(d.court).endsWith(` ${normQueryCourt}`));
    if (targetIdx === -1) {
      const availableCourts = duties.map((d) => d.court).join(', ') || 'none';
      return { error: `Couldn't find "${courtQuery}" in the latest draw (available: ${availableCourts}).` };
    }
  } else if (duties.length <= 1) {
    targetIdx = 0;
  } else {
    const availableCourts = duties.map((d) => `${d.court} (${d.playerName})`).join(', ');
    return {
      error: `Multiple courts exist in the latest draw (${availableCourts}). Please specify which court to update, e.g. \`!ballduty swap ${resolvedName} ${duties[0].court}\`.`
    };
  }

  const previous = duties[targetIdx] ? { ...duties[targetIdx] } : null;
  const targetCourt = previous?.court || (courtQuery ? String(courtQuery).trim() : 'Court 1');

  const updatedDuty = {
    court: targetCourt,
    playerId: resolvedId,
    playerName: resolvedName
  };

  if (duties[targetIdx]) {
    duties[targetIdx] = updatedDuty;
  } else {
    duties.push(updatedDuty);
  }
  targetDraw.ballDuty = duties;

  // Replace in group history array and save
  history.draws = history.draws.map((d) => (d.pollId === targetDraw.pollId && d.at === targetDraw.at ? targetDraw : d));
  save(history, chatId);

  return {
    ok: true,
    pollId: targetDraw.pollId,
    court: targetCourt,
    previousPlayerName: previous?.playerName || null,
    playerName: resolvedName,
    playerId: resolvedId,
    duties
  };
}

function formatShortMonthDay(tsMs) {
  if (!Number.isFinite(tsMs)) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: 'numeric'
  }).format(new Date(tsMs));
}

/**
 * Formats the `!ballduty` report showing latest assigned court bringers and
 * trailing 30-day fairness standings from per-group pair history.
 */
function formatBallDutyReport(chatId = null, options = {}) {
  const now = Number.isFinite(options?.now) ? options.now : Date.now();
  const windowDays = options?.windowDays || BALL_DUTY_WINDOW_DAYS;
  const summary = getBallDutyStats(chatId, { now, windowDays });
  const groupCfg = chatId && groupsConfig && typeof groupsConfig.getGroupConfig === 'function'
    ? groupsConfig.getGroupConfig(chatId)
    : null;
  const groupTitle = groupCfg?.name ? ` (${groupCfg.name})` : '';

  const lines = [`🎾 *Ball Duty — Last ${summary.windowDays} Days${groupTitle}*`];

  if (summary.latestDraw && Array.isArray(summary.latestDraw.ballDuty) && summary.latestDraw.ballDuty.length > 0) {
    const dateTag = formatShortMonthDay(Date.parse(summary.latestDraw.at));
    lines.push('');
    lines.push(`📌 *Latest Matchup Assignments${dateTag ? ` (${dateTag})` : ''}:*`);
    for (const d of summary.latestDraw.ballDuty) {
      lines.push(`• *${d.court}:* ${d.playerName}`);
    }
  }

  if (summary.sortedPlayers.length === 0) {
    lines.push('');
    lines.push('No matchup draws recorded in the last 30 days yet.');
    lines.push('Ball Duty is automatically assigned 1 player per court whenever matchups are generated!');
    return lines.join('\n');
  }

  lines.push('');
  lines.push(`📊 *30-Day Fairness Tally (${summary.totalSessions} draw${summary.totalSessions === 1 ? '' : 's'}, ${summary.totalAssignedCans} can${summary.totalAssignedCans === 1 ? '' : 's'}):*`);

  const zeroWithSessions = summary.sortedPlayers.filter((p) => p.ballCount === 0 && p.sessionsPlayed > 0);
  const nextDueKey = zeroWithSessions.length > 0 ? zeroWithSessions[0].key : null;

  summary.sortedPlayers.forEach((p, idx) => {
    const canWord = p.ballCount === 1 ? 'can' : 'cans';
    const sessWord = p.sessionsPlayed === 1 ? 'session' : 'sessions';
    const lastStr = p.lastBroughtAt ? `, last: ${formatShortMonthDay(p.lastBroughtAt)}` : '';
    const dueTag = p.key === nextDueKey ? ' ⬅️ _due next_' : '';
    lines.push(`${idx + 1}. *${p.playerName}* — ${p.ballCount} ${canWord} (${p.sessionsPlayed} ${sessWord}${lastStr})${dueTag}`);
  });

  lines.push('');
  lines.push('_Swap on latest draw: `!ballduty swap <player> [court]`_');
  return lines.join('\n');
}

/**
 * Records a generated schedule against its poll inside `data/pair-history/<chatId>.json`.
 * Re-recording the same pollId (which is what "!rematch" does) replaces the previous entry
 * rather than adding a second one for the same session.
 */
function recordDraw(pollId, schedule, now = Date.now(), chatId = null) {
  const scopeId = normalizeScopeId(chatId);
  const storedChatId = scopeId !== DEFAULT_SCOPE ? scopeId : (chatId || null);
  const history = load(now, chatId);
  const { partners, opponents } = pairsInSchedule(schedule);
  const ballDuty = extractBallDutyFromSchedule(schedule);
  const retentionMonths = (stats && typeof stats.getRetentionMonths === 'function')
    ? stats.getRetentionMonths(chatId || null)
    : 1;

  history.draws = prune(
    history.draws.filter((d) => d.pollId !== pollId),
    now,
    chatId
  );
  if (retentionMonths > 0 && (partners.length > 0 || opponents.length > 0 || ballDuty.length > 0)) {
    const drawEntry = {
      pollId,
      chatId: storedChatId,
      at: new Date(now).toISOString(),
      partners,
      opponents
    };
    if (ballDuty.length > 0) {
      drawEntry.ballDuty = ballDuty;
    }
    history.draws.push(drawEntry);
  }

  save(history, chatId);
  return history.draws.length;
}

module.exports = {
  getPairWeights,
  getBallDutyStats,
  assignBallDutyForSchedule,
  syncScheduleBallDuty,
  reassignBallDuty,
  formatBallDutyReport,
  extractBallDutyFromSchedule,
  recordDraw,
  pairsInSchedule,
  pairKey,
  prune,
  pruneExpiredDraws,
  load,
  save,
  reset,
  migrateLegacyHistoryFile,
  normalizeScopeId,
  sanitizeChatId,
  getGroupFilePath,
  canonicalPlayerKey,
  DATA_DIR,
  HISTORY_FILE,
  HISTORY_DIR,
  DEFAULT_SCOPE,
  RECENCY_HALF_LIFE_DAYS,
  BALL_DUTY_WINDOW_DAYS
};
