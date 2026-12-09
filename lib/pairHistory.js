/**
 * Remembers who has partnered with (and played against) whom recently, so
 * matchup generation can steer away from pairings the group has already seen.
 *
 * Same shape as lib/stats.js: a plain JSON file, written synchronously,
 * falling back to an empty structure if it's missing or unreadable. Losing
 * this file is harmless -- it just means draws go back to being unbiased.
 *
 * Draws are stored raw (one entry per generated session) rather than as
 * running totals, because that lets us do two things totals can't:
 *   - prune anything older than the freshness window, so the bias fades
 *   - replace a single poll's entry when "!rematch" regenerates it, instead
 *     of counting that poll's pairings twice
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
let stats = null;
try {
  stats = require('./stats');
} catch (_) {}

const HISTORY_FILE = path.join(DATA_DIR, 'pair-history.json');

// A pairing's weight halves every this-many days, so last week's pairing
// matters more than one from three weeks ago rather than counting the same.
const RECENCY_HALF_LIFE_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function emptyHistory() {
  return { draws: [] };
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

/** Validates and standardizes a pair entry [a, b]. Returns null if invalid or self-pairing. */
function sanitizePair(pair) {
  if (!Array.isArray(pair) || pair.length !== 2) return null;
  const a = getPlayerId(pair[0]);
  const b = getPlayerId(pair[1]);
  if (!a || !b || a === b) return null;
  return [a, b];
}

/** Sanitizes partner and opponent pairs in a draw, dropping null/invalid pairs. */
function sanitizeDraw(draw) {
  if (!draw || typeof draw !== 'object') return null;
  const partners = (Array.isArray(draw.partners) ? draw.partners : [])
    .map(sanitizePair)
    .filter(Boolean);
  const opponents = (Array.isArray(draw.opponents) ? draw.opponents : [])
    .map(sanitizePair)
    .filter(Boolean);
  return {
    ...draw,
    partners,
    opponents
  };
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
 * (calendar months + leaderboard publish policy) or have no valid pairings.
 */
function prune(draws, now = Date.now(), chatId = null) {
  return (draws || [])
    .map(sanitizeDraw)
    .filter((d) => {
      if (!d) return false;
      const at = Date.parse(d.at);
      const targetChatId = d.chatId || chatId || null;
      return shouldRetainDrawAt(at, targetChatId, now) && (d.partners.length > 0 || d.opponents.length > 0);
    });
}

function load(now = Date.now(), chatId = null) {
  if (!fs.existsSync(HISTORY_FILE)) return emptyHistory();
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
    const rawDraws = Array.isArray(parsed.draws) ? parsed.draws : [];
    return { draws: prune(rawDraws, now, chatId) };
  } catch (err) {
    console.error('⚠️  Failed to read pair-history.json, starting fresh:', err.message);
    return emptyHistory();
  }
}

function pruneExpiredDraws(now = Date.now(), chatId = null) {
  if (!fs.existsSync(HISTORY_FILE)) return 0;
  try {
    const parsed = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf-8'));
    const rawDraws = Array.isArray(parsed.draws) ? parsed.draws : [];
    const retained = prune(rawDraws, now, chatId);
    const prunedCount = rawDraws.length - retained.length;
    if (prunedCount > 0) {
      save({ draws: retained });
      console.log(`[pairHistory] Pruned ${prunedCount} expired draw(s) past scores retention window.`);
    }
    return prunedCount;
  } catch (err) {
    console.error('⚠️  Failed to prune pair-history.json:', err.message);
    return 0;
  }
}

function save(history) {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
  } catch (err) {
    console.error('⚠️  Failed to save pair history:', err.message);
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
            if (idA && idB && idA !== idB) {
              partners.push([idA, idB]);
            }
          }
        }
      }
      for (const a of teams[0]) {
        for (const b of teams[1]) {
          const idA = getPlayerId(a);
          const idB = getPlayerId(b);
          if (idA && idB && idA !== idB) {
            opponents.push([idA, idB]);
          }
        }
      }
    }
  }

  return { partners, opponents };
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
 * Records a generated schedule against its poll. Re-recording the same pollId
 * (which is what "!rematch" does) replaces the previous entry rather than
 * adding a second one for the same session.
 */
function recordDraw(pollId, schedule, now = Date.now(), chatId = null) {
  const history = load(now, chatId);
  const { partners, opponents } = pairsInSchedule(schedule);
  const retentionMonths = (stats && typeof stats.getRetentionMonths === 'function')
    ? stats.getRetentionMonths(chatId || null)
    : 1;

  history.draws = prune(
    history.draws.filter((d) => d.pollId !== pollId),
    now,
    chatId
  );
  if (retentionMonths > 0 && (partners.length > 0 || opponents.length > 0)) {
    history.draws.push({
      pollId,
      chatId: chatId || null,
      at: new Date(now).toISOString(),
      partners,
      opponents
    });
  }

  save(history);
  return history.draws.length;
}

module.exports = {
  getPairWeights,
  recordDraw,
  pairsInSchedule,
  pairKey,
  prune,
  pruneExpiredDraws,
  load,
  save,
  DATA_DIR,
  HISTORY_FILE,
  RECENCY_HALF_LIFE_DAYS
};
