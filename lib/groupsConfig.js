try { require('dotenv').config(); } catch (e) {}
const fs = require('fs');
const path = require('path');
const courtsConfig = require('./courtsConfig');
const { GROUPS_FILE, CONFIG_DIR } = require('./paths');
const {
  parseTimeString,
  getSanJoseParts,
  VALID_BOOKING_DURATIONS,
  DEFAULT_MAX_OPTIONS_PER_POLL,
  parseMaxOptionsPerPoll,
  normalizeMaxOptionsPerPoll,
  formatInvalidMaxOptionsError
} = require('./pollTime');

function loadRawConfig() {
  try {
    if (!fs.existsSync(GROUPS_FILE)) return null;
    const raw = fs.readFileSync(GROUPS_FILE, 'utf-8');
    return JSON.parse(raw);
  } catch (err) {
    console.error('⚠️ Failed to read groups.json:', err.message);
    return null;
  }
}

let cachedConfig = loadRawConfig();

function reloadConfig() {
  cachedConfig = loadRawConfig();
  return cachedConfig;
}

/**
 * Returns list of whitelisted group identifiers (names/subjects, aliases, or JIDs),
 * or null if no whitelist is active (meaning all groups the bot is added to are allowed).
 * Automatically uses the groups configured in groups.json (and allowedGroups if specified).
 */
function getWhitelistedGroups() {
  const list = [];
  const cfg = cachedConfig || loadRawConfig();

  if (cfg) {
    // 1. From groups configured in groups.json
    if (cfg.groups && typeof cfg.groups === 'object') {
      for (const [key, gVal] of Object.entries(cfg.groups)) {
        if (key && key.trim()) list.push(key.trim());
        if (gVal?.name && String(gVal.name).trim()) list.push(String(gVal.name).trim());
        if (gVal?.alias && String(gVal.alias).trim()) list.push(String(gVal.alias).trim());
      }
    }

    // 2. From explicit allowedGroups in groups.json (if specified)
    if (Array.isArray(cfg.allowedGroups) && cfg.allowedGroups.length > 0) {
      list.push(...cfg.allowedGroups);
    }
  }

  // If nothing specified, return null (open mode: all groups allowed)
  if (list.length === 0) return null;

  // Deduplicate case-insensitively
  const seen = new Set();
  const deduped = [];
  for (const item of list) {
    const key = item.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      deduped.push(item);
    }
  }

  return deduped;
}

/**
 * Returns the configured groups as a simple [{ jid, name }] list, for surfaces (like the
 * mobile API) that need to let a user pick "their" group by name rather than by raw JID.
 */
function listConfiguredGroups() {
  const cfg = cachedConfig || loadRawConfig();
  if (!cfg || !cfg.groups || typeof cfg.groups !== 'object') return [];
  return Object.entries(cfg.groups).map(([jid, gVal]) => ({
    jid,
    name: (gVal && gVal.name) ? String(gVal.name) : jid
  }));
}

/**
 * Checks if a message sender or group is authorized.
 * Whitelists are group-based. If sender is in an allowed group, they are authorized.
 */
function hasWhitelist() {
  const list = getWhitelistedGroups();
  return list !== null && list.length > 0;
}

function isGroupWhitelisted(jid, subject = null) {
  const allowed = getWhitelistedGroups();
  if (!allowed || allowed.length === 0) return true; // Whitelist disabled / open mode

  const cleanJid = (jid || '').toLowerCase().trim();
  const cleanSubject = (subject || '').toLowerCase().trim();

  return allowed.some(a => {
    const cleanA = a.toLowerCase().trim();
    return cleanJid === cleanA || (cleanSubject && cleanSubject === cleanA);
  });
}

/**
 * Helper to normalize booking player lists.
 * Each list represents players for one court booking.
 * Accepts:
 *   - Array of arrays: [["P1", "P2"], ["P3", "P4"]]
 *   - Array of strings: ["P1", "P2", "P3", "P4"] -> [["P1", "P2", "P3", "P4"]]
 *   - String: "P1, P2; P3, P4" -> [["P1", "P2"], ["P3", "P4"]]
 *   - Bracketed lists: "[P1, P2], [P3, P4]" -> [["P1", "P2"], ["P3", "P4"]]
 */
function normalizeBookingPlayerLists(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    if (input.length === 0) return [];
    if (Array.isArray(input[0])) {
      return input
        .map((list) => {
          if (Array.isArray(list)) {
            return list.map((s) => String(s).trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
          }
          return [String(list).trim().replace(/^['"]|['"]$/g, '')].filter(Boolean);
        })
        .filter((l) => l.length > 0);
    }
    const cleaned = input.map((s) => String(s).trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    return cleaned.length > 0 ? [cleaned] : [];
  }
  if (typeof input === "string") {
    const raw = input.trim();
    if (!raw) return [];
    if (raw.startsWith("[") && raw.endsWith("]")) {
      try {
        const parsed = JSON.parse(raw);
        return normalizeBookingPlayerLists(parsed);
      } catch (e) {}
    }
    // Bracket-delimited lists: [P1, P2], [P3, P4]
    const bracketMatches = Array.from(raw.matchAll(/\[(.*?)\]/g)).map(m => m[1].trim()).filter(Boolean);
    if (bracketMatches.length > 0) {
      return bracketMatches
        .map((part) => part.split(/[,&+]|\band\b/i).map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean))
        .filter((l) => l.length > 0);
    }
    if (raw.includes(";") || raw.includes("|")) {
      const parts = raw.split(/[;|]+/).map((s) => s.trim()).filter(Boolean);
      return parts
        .map((part) => part.split(/[,&+]|\band\b/i).map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean))
        .filter((l) => l.length > 0);
    }
    const names = raw.split(/[,&+]|\band\b/i).map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
    return names.length > 0 ? [names] : [];
  }
  return [];
}

/**
 * Helper to parse booking schedule string or object.
 * Examples:
 *   "-7days 7:00AM", "-7 days 7:00AM", "-7d 7am", "7 days before at 7am", "-1week 7:00AM"
 *   { daysBefore: 7, time: "7:00 AM" }
 * Returns normalized object:
 *   { daysBefore: 7, time: "7:00 AM", hour: 7, minute: 0, formatted: "7am", display: "7:00 AM", raw: "-7days 7:00AM" }
 */

const DEFAULT_QUIET_HOURS = '22:00-07:00';

const DEFAULT_LEADERBOARD_SCORING = 'raw';
const VALID_LEADERBOARD_SCORING_MODES = ['raw', 'scaled', 'elo'];
const LEADERBOARD_SCORING_KEYS = [
  'leaderboardScoring', 'leaderboardScoringMode', 'leaderboardMode',
  'leaderboardPointsMode', 'leaderboardRatingMode', 'scoringMode', 'pointsMode',
  'leaderboardscoring', 'leaderboardscoringmode', 'leaderboardmode',
  'leaderboardpointsmode', 'leaderboardratingmode', 'scoringmode', 'pointsmode',
  'leaderboard_scoring', 'leaderboard-scoring',
  'leaderboard_scoring_mode', 'leaderboard-scoring-mode',
  'leaderboard_mode', 'leaderboard-mode',
  'leaderboard_points_mode', 'leaderboard-points-mode',
  'leaderboard_rating_mode', 'leaderboard-rating-mode',
  'scoring_mode', 'scoring-mode',
  'points_mode', 'points-mode'
];

/**
 * Parses a group's leaderboard scoring mode:
 *   - 'raw'    (standard fixed 0–16 set margin points, default)
 *   - 'scaled' (Approach 2: rating-scaled multiplier [0.70–1.30] on win/loss points)
 *   - 'elo'    (Approach 1: Elo expected-vs-actual performance score centered at 8.0)
 *   - null     (explicit reset/clear to global default: null, 'default', 'reset', 'clear', 'null')
 *   - undefined when input is undefined, empty, or invalid
 */
function parseLeaderboardScoring(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  const str = String(val).trim().toLowerCase().replace(/[\s]+/g, '_');
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }
  if (['raw', 'standard', 'none', 'unadjusted', 'flat', 'basic', 'off', '0', 'raw_points', 'raw-points'].includes(str)) {
    return 'raw';
  }
  if (['scaled', 'rating_scaled', 'rating-scaled', 'multiplier', 'weighted', 'approach2', 'approach_2', 'approach-2', 'option2', 'option_2', 'option-2', '2'].includes(str)) {
    return 'scaled';
  }
  if (['elo', 'expected', 'rating_adjusted', 'rating-adjusted', 'performance', 'elo_adjusted', 'elo-adjusted', 'approach1', 'approach_1', 'approach-1', 'option1', 'option_1', 'option-1', '1'].includes(str)) {
    return 'elo';
  }
  return undefined;
}

function normalizeLeaderboardScoring(val, fallback = DEFAULT_LEADERBOARD_SCORING) {
  const parsed = parseLeaderboardScoring(val);
  return typeof parsed === 'string' ? parsed : fallback;
}

function formatInvalidLeaderboardScoringError(rawVal) {
  return `⚠️ Invalid leaderboard scoring mode "${rawVal}". Valid options: "raw" (standard default), "scaled" (rating-scaled win/loss), or "elo" (expected-vs-actual performance), or "default" to reset.`;
}

function formatLeaderboardScoringLabel(mode) {
  const norm = normalizeLeaderboardScoring(mode, DEFAULT_LEADERBOARD_SCORING);
  if (norm === 'scaled') return 'scaled (Rating-Scaled Win/Loss)';
  if (norm === 'elo') return 'elo (Elo Expected vs Actual)';
  return 'raw (Standard)';
}

const DEFAULT_LEADERBOARD_MIN_SETS = 5;
const MIN_LEADERBOARD_MIN_SETS = 0;
const MAX_LEADERBOARD_MIN_SETS = 100;
const LEADERBOARD_MIN_SETS_KEYS = [
  'leaderboardMinSets', 'leaderboardMinSet',
  'leaderboardminsets', 'leaderboardminset',
  'leaderboard_min_sets', 'leaderboard-min-sets',
  'leaderboard_min_set', 'leaderboard-min-set',
  'minLeaderboardSets', 'minLeaderboardSet',
  'minleaderboardsets', 'minleaderboardset',
  'min_leaderboard_sets', 'min-leaderboard-sets',
  'min_leaderboard_set', 'min-leaderboard-set'
];

/**
 * Parses a group's minimum decided sets required to qualify for top leaderboard ranks:
 *   - 0..100 integer (0 / 'off' / 'none' / 'disabled' disables the threshold; default: 5)
 *   - null (explicit reset/clear to global default: null, 'default', 'reset', 'clear', 'null')
 *   - undefined when input is undefined, empty, or invalid
 */
function parseLeaderboardMinSets(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val)) return undefined;
    if (val < MIN_LEADERBOARD_MIN_SETS || val > MAX_LEADERBOARD_MIN_SETS) return undefined;
    return val;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }
  if (['off', 'none', 'disable', 'disabled', 'unlimited', 'any'].includes(str)) {
    return 0;
  }

  const match = str.match(/^(\d+)(?:\s*(?:sets?|s))?$/);
  if (match) {
    const count = parseInt(match[1], 10);
    if (count < MIN_LEADERBOARD_MIN_SETS || count > MAX_LEADERBOARD_MIN_SETS) return undefined;
    return count;
  }

  return undefined;
}

function normalizeLeaderboardMinSets(val, fallback = DEFAULT_LEADERBOARD_MIN_SETS) {
  const parsed = parseLeaderboardMinSets(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidLeaderboardMinSetsError(rawVal) {
  return `⚠️ Invalid leaderboard minimum sets "${rawVal}". Specify an integer from ${MIN_LEADERBOARD_MIN_SETS} to ${MAX_LEADERBOARD_MIN_SETS} (default: ${DEFAULT_LEADERBOARD_MIN_SETS}; 0 or "off" disables the threshold), or "default" to reset.`;
}

function formatLeaderboardMinSetsLabel(count) {
  const norm = normalizeLeaderboardMinSets(count, DEFAULT_LEADERBOARD_MIN_SETS);
  if (norm === 0) return '0 (Disabled)';
  return `${norm} set${norm === 1 ? '' : 's'}${norm === DEFAULT_LEADERBOARD_MIN_SETS ? ' (Default)' : ''}`;
}

const DEFAULT_DISPLAY_NAME_STYLE = 'whatsapp';
const VALID_DISPLAY_NAME_STYLES = ['whatsapp', 'fullname'];
const DISPLAY_NAME_STYLE_KEYS = [
  'displayNameStyle', 'displayNamestyle', 'nameStyle',
  'displaynamestyle', 'namestyle',
  'display_name_style', 'display-name-style',
  'name_style', 'name-style'
];

/**
 * Parses a group's display-name style for ratings/leaderboard/lineups:
 *   - 'whatsapp' (each player's WhatsApp pushname, default)
 *   - 'fullname' (each player's full name, when set, falling back to WhatsApp name)
 *   - null       (explicit reset/clear to global default: null, 'def
 *   ault', 'reset', 'clear', 'null')
 *   - undefined when input is undefined, empty, or invalid
 */
function parseDisplayNameStyle(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  const str = String(val).trim().toLowerCase().replace(/[\s]+/g, '_');
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }
  if (['whatsapp', 'wa', 'pushname', 'push_name', 'push-name'].includes(str)) {
    return 'whatsapp';
  }
  if (['fullname', 'full', 'full_name', 'full-name', 'real_name', 'real-name', 'realname'].includes(str)) {
    return 'fullname';
  }
  return undefined;
}

function normalizeDisplayNameStyle(val, fallback = DEFAULT_DISPLAY_NAME_STYLE) {
  const parsed = parseDisplayNameStyle(val);
  return typeof parsed === 'string' ? parsed : fallback;
}

function formatInvalidDisplayNameStyleError(rawVal) {
  return `⚠️ Invalid display name style "${rawVal}". Valid options: "whatsapp" (standard default) or "fullname" (full name when set, falling back to WhatsApp name), or "default" to reset.`;
}

function formatDisplayNameStyleLabel(style) {
  const norm = normalizeDisplayNameStyle(style, DEFAULT_DISPLAY_NAME_STYLE);
  if (norm === 'fullname') return 'fullname (Full Name)';
  return 'whatsapp (WhatsApp Name)';
}

const DEFAULT_RECURRING_POST_GRACE_MINUTES = 90;
const MIN_RECURRING_POST_GRACE_MINUTES = 1;
const MAX_RECURRING_POST_GRACE_MINUTES = 1440;
const RECURRING_POST_GRACE_KEYS = [
  'recurringPostGraceMinutes',
  'recurringPollGraceMinutes',
  'recurringPostWindowMinutes',
  'pollPostGraceMinutes',
  'postGraceMinutes',
  'recurringpostgraceminutes',
  'recurringpollgraceminutes',
  'recurringpostwindowminutes',
  'pollpostgraceminutes',
  'postgraceminutes',
  'recurring_post_grace_minutes',
  'recurring-post-grace-minutes',
  'recurring_poll_grace_minutes',
  'recurring-poll-grace-minutes',
  'recurring_post_window_minutes',
  'recurring-post-window-minutes',
  'post_grace_minutes',
  'post-grace-minutes'
];

function parseRecurringPostGraceMinutes(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    const rounded = Math.round(val);
    if (rounded < MIN_RECURRING_POST_GRACE_MINUTES || rounded > MAX_RECURRING_POST_GRACE_MINUTES) {
      return undefined;
    }
    return rounded;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }

  const plainNum = str.match(/^(\d+(?:\.\d+)?)$/);
  if (plainNum) {
    const mins = Math.round(parseFloat(plainNum[1]));
    if (mins < MIN_RECURRING_POST_GRACE_MINUTES || mins > MAX_RECURRING_POST_GRACE_MINUTES) {
      return undefined;
    }
    return mins;
  }

  const durMatch = str.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/);
  if (durMatch) {
    const num = parseFloat(durMatch[1]);
    const unit = durMatch[2];
    const mins = unit.startsWith('h') ? Math.round(num * 60) : Math.round(num);
    if (mins < MIN_RECURRING_POST_GRACE_MINUTES || mins > MAX_RECURRING_POST_GRACE_MINUTES) {
      return undefined;
    }
    return mins;
  }

  return undefined;
}

function normalizeRecurringPostGraceMinutes(val, fallback = DEFAULT_RECURRING_POST_GRACE_MINUTES) {
  const parsed = parseRecurringPostGraceMinutes(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidRecurringPostGraceError(rawVal) {
  return `⚠️ Invalid recurring post grace window "${rawVal}". Specify between ${MIN_RECURRING_POST_GRACE_MINUTES} and ${MAX_RECURRING_POST_GRACE_MINUTES} minutes (e.g. 90, "90m", "2h"), or "default" to reset to ${DEFAULT_RECURRING_POST_GRACE_MINUTES} mins.`;
}

function formatRecurringPostGraceLabel(mins) {
  const norm = normalizeRecurringPostGraceMinutes(mins, DEFAULT_RECURRING_POST_GRACE_MINUTES);
  return `${norm} min${norm === 1 ? '' : 's'}`;
}

const DEFAULT_PLAY_DURATION_MINUTES = 90;
const MIN_PLAY_DURATION_MINUTES = 15;
const MAX_PLAY_DURATION_MINUTES = 720;
const PLAY_DURATION_KEYS = [
  'playDuration',
  'defaultPlayDuration',
  'playduration',
  'defaultplayduration',
  'play_duration',
  'play-duration',
  'default_play_duration',
  'default-play-duration'
];
const DEFAULT_RATING_PROVIDER = 'thetennisdesk';
const VALID_RATING_PROVIDERS = ['thetennisdesk', 'tennisrecord', 'none'];
const RATING_PROVIDER_KEYS = [
  'ratingProvider',
  'ratingprovider',
  'rating_provider',
  'rating-provider',
  'ratingsProvider',
  'ratingsprovider',
  'ratings_provider',
  'ratings-provider'
];

function parseRatingProvider(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (val === false) return 'none';
  if (val === true) return undefined;

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }
  if (['thetennisdesk', 'tennisdesk', 'tennis-desk', 'tennis_desk', 'desk', 'ttd', 'td'].includes(str)) {
    return 'thetennisdesk';
  }
  if (['tennisrecord', 'tennis-record', 'tennis_record', 'tr'].includes(str)) {
    return 'tennisrecord';
  }
  if (['none', 'off', 'disabled', 'disable', 'false', 'no', '0'].includes(str)) {
    return 'none';
  }
  return undefined;
}

function normalizeRatingProvider(val, fallback = DEFAULT_RATING_PROVIDER) {
  const parsed = parseRatingProvider(val);
  return typeof parsed === 'string' ? parsed : fallback;
}

function formatRatingProviderLabel(val) {
  const norm = normalizeRatingProvider(val, DEFAULT_RATING_PROVIDER);
  if (norm === 'thetennisdesk') return 'The Tennis Desk';
  if (norm === 'tennisrecord') return 'TennisRecord';
  if (norm === 'none') return 'Disabled (none)';
  return norm;
}

function formatInvalidRatingProviderError(rawVal) {
  return `⚠️ Invalid rating provider "${rawVal}". Must be one of: thetennisdesk (The Tennis Desk, default), tennisrecord (TennisRecord), none (disable external rating lookups), or "default" to reset.`;
}

const TENNIS_RECORD_ENABLED_KEYS = [
  'tennisRecordEnabled',
  'tennisrecordenabled',
  'tennis_record_enabled',
  'tennis-record-enabled'
];

const DEFAULT_PLAYER_RATING = 3.0;
const MIN_PLAYER_RATING = 2.5;
const MAX_PLAYER_RATING = 4.5;
const DEFAULT_RATING_KEYS = [
  'defaultRating',
  'initialRating',
  'startingRating',
  'defaultrating',
  'initialrating',
  'startingrating',
  'default_rating',
  'default-rating',
  'initial_rating',
  'initial-rating',
  'starting_rating',
  'starting-rating'
];

function parseDefaultRating(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    const rounded = Math.round(val * 100) / 100;
    if (rounded < MIN_PLAYER_RATING || rounded > MAX_PLAYER_RATING) return undefined;
    return rounded;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }

  const numMatch = str.match(/^(\d+(?:\.\d+)?)$/);
  if (numMatch) {
    const num = Math.round(parseFloat(numMatch[1]) * 100) / 100;
    if (!Number.isFinite(num) || num < MIN_PLAYER_RATING || num > MAX_PLAYER_RATING) return undefined;
    return num;
  }

  return undefined;
}

function normalizeDefaultRating(val, fallback = DEFAULT_PLAYER_RATING) {
  const parsed = parseDefaultRating(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidDefaultRatingError(rawVal) {
  return `⚠️ Invalid default rating "${rawVal}". Specify a number between ${MIN_PLAYER_RATING.toFixed(1)} and ${MAX_PLAYER_RATING.toFixed(1)} (e.g. 3.0, 3.5, 4.0), or "default" to reset to ${DEFAULT_PLAYER_RATING.toFixed(2)}.`;
}

function formatDefaultRatingLabel(rating) {
  const norm = normalizeDefaultRating(rating, DEFAULT_PLAYER_RATING);
  return Number(norm).toFixed(2);
}

const DEFAULT_CHAT_HISTORY_RETENTION_DAYS = 14;
const MIN_CHAT_HISTORY_RETENTION_DAYS = 1;
const MAX_CHAT_HISTORY_RETENTION_DAYS = 3650;
const CHAT_HISTORY_RETENTION_KEYS = [
  'chatHistoryRetentionDays',
  'chatHistoryRetention',
  'messageHistoryRetentionDays',
  'messageHistoryRetention',
  'chathistoryretentiondays',
  'chathistoryretention',
  'messagehistoryretentiondays',
  'messagehistoryretention',
  'chat_history_retention_days',
  'chat-history-retention-days',
  'chat_history_retention',
  'chat-history-retention',
  'message_history_retention_days',
  'message-history-retention-days',
  'message_history_retention',
  'message-history-retention'
];

const DEFAULT_POLL_STATE_RETENTION_DAYS = 14;
const MIN_POLL_STATE_RETENTION_DAYS = 1;
const MAX_POLL_STATE_RETENTION_DAYS = 3650;
const POLL_STATE_RETENTION_KEYS = [
  'pollStateRetentionDays',
  'pollStateRetention',
  'pollRetentionDays',
  'pollRetention',
  'pollstateretentiondays',
  'pollstateretention',
  'pollretentiondays',
  'pollretention',
  'poll_state_retention_days',
  'poll-state-retention-days',
  'poll_state_retention',
  'poll-state-retention',
  'poll_retention_days',
  'poll-retention-days',
  'poll_retention',
  'poll-retention'
];

const DEFAULT_SCORES_RETENTION_MONTHS = 1;
const MIN_SCORES_RETENTION_MONTHS = 0;
const MAX_SCORES_RETENTION_MONTHS = 120;
const SCORES_RETENTION_KEYS = [
  'scoresRetentionMonths',
  'scoreRetentionMonths',
  'scoresRetention',
  'scoreRetention',
  'scoresretentionmonths',
  'scoreretentionmonths',
  'scoresretention',
  'scoreretention',
  'scores_retention_months',
  'scores-retention-months',
  'score_retention_months',
  'score-retention-months',
  'scores_retention',
  'scores-retention',
  'score_retention',
  'score-retention'
];

function parseRetentionDays(val, minDays = 1, maxDays = 3650) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    const rounded = Math.round(val);
    if (rounded < minDays || rounded > maxDays) return undefined;
    return rounded;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }

  const plainNum = str.match(/^(\d+(?:\.\d+)?)$/);
  if (plainNum) {
    const days = Math.round(parseFloat(plainNum[1]));
    if (days < minDays || days > maxDays) return undefined;
    return days;
  }

  const durMatch = str.match(/^(\d+(?:\.\d+)?)\s*(d|day|days|w|wk|wks|week|weeks)$/);
  if (durMatch) {
    const num = parseFloat(durMatch[1]);
    const unit = durMatch[2];
    const days = unit.startsWith('w') ? Math.round(num * 7) : Math.round(num);
    if (days < minDays || days > maxDays) return undefined;
    return days;
  }

  return undefined;
}

function parseChatHistoryRetentionDays(val) {
  return parseRetentionDays(val, MIN_CHAT_HISTORY_RETENTION_DAYS, MAX_CHAT_HISTORY_RETENTION_DAYS);
}

function normalizeChatHistoryRetentionDays(val, fallback = DEFAULT_CHAT_HISTORY_RETENTION_DAYS) {
  const parsed = parseChatHistoryRetentionDays(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidChatHistoryRetentionError(rawVal) {
  return `⚠️ Invalid chat history retention "${rawVal}". Specify between ${MIN_CHAT_HISTORY_RETENTION_DAYS} and ${MAX_CHAT_HISTORY_RETENTION_DAYS} days (e.g. 14, "14d", "2w", "30d"), or "default" to reset to ${DEFAULT_CHAT_HISTORY_RETENTION_DAYS} days.`;
}

function formatChatHistoryRetentionLabel(days) {
  const norm = normalizeChatHistoryRetentionDays(days, DEFAULT_CHAT_HISTORY_RETENTION_DAYS);
  return `${norm} day${norm === 1 ? '' : 's'}`;
}

function parsePollStateRetentionDays(val) {
  return parseRetentionDays(val, MIN_POLL_STATE_RETENTION_DAYS, MAX_POLL_STATE_RETENTION_DAYS);
}

function normalizePollStateRetentionDays(val, fallback = DEFAULT_POLL_STATE_RETENTION_DAYS) {
  const parsed = parsePollStateRetentionDays(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidPollStateRetentionError(rawVal) {
  return `⚠️ Invalid poll state retention "${rawVal}". Specify between ${MIN_POLL_STATE_RETENTION_DAYS} and ${MAX_POLL_STATE_RETENTION_DAYS} days (e.g. 14, "14d", "2w", "30d"), or "default" to reset to ${DEFAULT_POLL_STATE_RETENTION_DAYS} days.`;
}

function formatPollStateRetentionLabel(days) {
  const norm = normalizePollStateRetentionDays(days, DEFAULT_POLL_STATE_RETENTION_DAYS);
  return `${norm} day${norm === 1 ? '' : 's'}`;
}

function parseScoresRetentionMonths(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val)) return undefined;
    if (val < MIN_SCORES_RETENTION_MONTHS || val > MAX_SCORES_RETENTION_MONTHS) return undefined;
    return val;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }

  const plainInt = str.match(/^(\d+)$/);
  if (plainInt) {
    const months = parseInt(plainInt[1], 10);
    if (months < MIN_SCORES_RETENTION_MONTHS || months > MAX_SCORES_RETENTION_MONTHS) return undefined;
    return months;
  }

  const monthMatch = str.match(/^(\d+)\s*(m|mo|mos|month|months)$/);
  if (monthMatch) {
    const months = parseInt(monthMatch[1], 10);
    if (months < MIN_SCORES_RETENTION_MONTHS || months > MAX_SCORES_RETENTION_MONTHS) return undefined;
    return months;
  }

  return undefined;
}

function normalizeScoresRetentionMonths(val, fallback = DEFAULT_SCORES_RETENTION_MONTHS) {
  const parsed = parseScoresRetentionMonths(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidScoresRetentionError(rawVal) {
  return `⚠️ Invalid scores retention "${rawVal}". Specify a whole number of calendar months between ${MIN_SCORES_RETENTION_MONTHS} and ${MAX_SCORES_RETENTION_MONTHS} (e.g. 0 to keep no scores, 1 [default], 2, "2m"), or "default" to reset to ${DEFAULT_SCORES_RETENTION_MONTHS} month.`;
}

function formatScoresRetentionLabel(months) {
  const norm = normalizeScoresRetentionMonths(months, DEFAULT_SCORES_RETENTION_MONTHS);
  if (norm === 0) return '0 months (No scores kept)';
  return `${norm} month${norm === 1 ? '' : 's'}`;
}

const DEFAULT_MAX_LLM_CALLS_PER_DAY = null;
const MIN_MAX_LLM_CALLS_PER_DAY = 0;
const MAX_MAX_LLM_CALLS_PER_DAY = 100000;
const MAX_LLM_CALLS_PER_DAY_KEYS = [
  'maxLlmCallsPerDay',
  'llmCallsPerDay',
  'dailyLlmCallLimit',
  'llmCallLimit',
  'maxDailyLlmCalls',
  'llmDailyLimit',
  'llmLimit',
  'maxLlmCalls',
  'maxllmcallsperday',
  'llmcallsperday',
  'dailyllmcalllimit',
  'llmcalllimit',
  'maxdailyllmcalls',
  'llmdailylimit',
  'llmlimit',
  'maxllmcalls',
  'max_llm_calls_per_day',
  'max-llm-calls-per-day',
  'llm_calls_per_day',
  'llm-calls-per-day',
  'daily_llm_call_limit',
  'daily-llm-call-limit',
  'llm_call_limit',
  'llm-call-limit',
  'max_daily_llm_calls',
  'max-daily-llm-calls',
  'llm_daily_limit',
  'llm-daily-limit',
  'llm_limit',
  'llm-limit'
];
const UNLIMITED_LLM_VALUE_RE = /^(?:unlimited|infinite|inf|none|nolimit|no[-_]?limit|off)$/i;

function parseMaxLlmCallsPerDay(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val)) return undefined;
    if (val < MIN_MAX_LLM_CALLS_PER_DAY || val > MAX_MAX_LLM_CALLS_PER_DAY) return undefined;
    return val;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str) || UNLIMITED_LLM_VALUE_RE.test(str)) {
    return null;
  }

  const plainInt = str.match(/^(\d+)$/);
  if (plainInt) {
    const count = parseInt(plainInt[1], 10);
    if (count < MIN_MAX_LLM_CALLS_PER_DAY || count > MAX_MAX_LLM_CALLS_PER_DAY) return undefined;
    return count;
  }

  return undefined;
}

function normalizeMaxLlmCallsPerDay(val, fallback = DEFAULT_MAX_LLM_CALLS_PER_DAY) {
  if (val === null) return null;
  if (typeof val === 'string' && UNLIMITED_LLM_VALUE_RE.test(val.trim())) return null;
  const parsed = parseMaxLlmCallsPerDay(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidMaxLlmCallsPerDayError(rawVal) {
  return `⚠️ Invalid daily LLM call limit "${rawVal}". Specify a whole number between ${MIN_MAX_LLM_CALLS_PER_DAY} and ${MAX_MAX_LLM_CALLS_PER_DAY} (e.g. 20, 50, or 0 to disable), "unlimited", or "default" to reset.`;
}

function formatMaxLlmCallsPerDayLabel(limit) {
  if (limit === null || limit === undefined) return 'Unlimited';
  if (typeof limit === 'string' && UNLIMITED_LLM_VALUE_RE.test(limit.trim())) return 'Unlimited';
  const parsed = parseMaxLlmCallsPerDay(limit);
  if (parsed === null || parsed === undefined) return 'Unlimited';
  if (parsed === 0) return '0 / day (Disabled)';
  return `${parsed} call${parsed === 1 ? '' : 's'} / day`;
}

const DEFAULT_MIN_PLAYERS_TO_KEEP_COURT = 3;
const MIN_PLAYERS_TO_KEEP_COURT = 2;
const MAX_PLAYERS_TO_KEEP_COURT = 4;
const MIN_PLAYERS_TO_KEEP_COURT_KEYS = [
  'minPlayersToKeepCourt',
  'minDoublesPlayersToKeepCourt',
  'minPlayersPerCourt',
  'minPlayersToKeep',
  'minCourtPlayers',
  'minplayerstokeepcourt',
  'mindoublesplayerstokeepcourt',
  'minplayerspercourt',
  'minplayerstokeep',
  'mincourtplayers',
  'min_players_to_keep_court',
  'min-players-to-keep-court',
  'min_doubles_players_to_keep_court',
  'min-doubles-players-to-keep-court',
  'min_players_per_court',
  'min-players-per-court',
  'min_players_to_keep',
  'min-players-to-keep',
  'min_court_players',
  'min-court-players'
];

function parseMinPlayersToKeepCourt(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val)) return undefined;
    if (val < MIN_PLAYERS_TO_KEEP_COURT || val > MAX_PLAYERS_TO_KEEP_COURT) return undefined;
    return val;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }

  const plainInt = str.match(/^(\d+)$/);
  if (plainInt) {
    const count = parseInt(plainInt[1], 10);
    if (count < MIN_PLAYERS_TO_KEEP_COURT || count > MAX_PLAYERS_TO_KEEP_COURT) return undefined;
    return count;
  }

  return undefined;
}

function normalizeMinPlayersToKeepCourt(val, fallback = DEFAULT_MIN_PLAYERS_TO_KEEP_COURT) {
  const parsed = parseMinPlayersToKeepCourt(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidMinPlayersToKeepCourtError(rawVal) {
  return `⚠️ Invalid minimum players to keep court "${rawVal}". Specify 2, 3 (default), or 4, or "default" to reset.`;
}

function formatMinPlayersToKeepCourtLabel(count) {
  const norm = normalizeMinPlayersToKeepCourt(count, DEFAULT_MIN_PLAYERS_TO_KEEP_COURT);
  return `${norm} player${norm === 1 ? '' : 's'}${norm === DEFAULT_MIN_PLAYERS_TO_KEEP_COURT ? ' (Default)' : ''}`;
}

const DEFAULT_MIN_COURTS_TO_KEEP = 0;
const MIN_COURTS_TO_KEEP = 0;
const MAX_COURTS_TO_KEEP = 20;
const MIN_COURTS_TO_KEEP_KEYS = [
  'minCourtsToKeep',
  'minKeepCourts',
  'keepMinCourts',
  'minCourts',
  'mincourtstokeep',
  'minkeepcourts',
  'keepmincourts',
  'mincourts',
  'min_courts_to_keep',
  'min-courts-to-keep',
  'min_keep_courts',
  'min-keep-courts',
  'keep_min_courts',
  'keep-min-courts',
  'min_courts',
  'min-courts'
];

function parseMinCourtsToKeep(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return val ? undefined : 0;

  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val)) return undefined;
    if (val < MIN_COURTS_TO_KEEP || val > MAX_COURTS_TO_KEEP) return undefined;
    return val;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }
  if (['off', 'none', 'disabled', 'disable', 'false', 'no'].includes(str)) {
    return 0;
  }

  const plainInt = str.match(/^(\d+)(?:\s*(?:courts?|c))?$/i);
  if (plainInt) {
    const count = parseInt(plainInt[1], 10);
    if (count < MIN_COURTS_TO_KEEP || count > MAX_COURTS_TO_KEEP) return undefined;
    return count;
  }

  return undefined;
}

function normalizeMinCourtsToKeep(val, fallback = DEFAULT_MIN_COURTS_TO_KEEP) {
  const parsed = parseMinCourtsToKeep(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidMinCourtsToKeepError(rawVal) {
  return `⚠️ Invalid minimum courts to keep "${rawVal}". Specify an integer between 0 and ${MAX_COURTS_TO_KEEP} (e.g. 1, 2, or 0/"off" to disable), or "default" to reset.`;
}

function formatMinCourtsToKeepLabel(count) {
  const norm = normalizeMinCourtsToKeep(count, DEFAULT_MIN_COURTS_TO_KEEP);
  if (norm === 0) return '0 (Off / Default)';
  return `${norm} court${norm === 1 ? '' : 's'}`;
}

function parsePlayDuration(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;

  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    const rounded = Math.round(val);
    if (rounded < MIN_PLAY_DURATION_MINUTES || rounded > MAX_PLAY_DURATION_MINUTES) {
      return undefined;
    }
    return rounded;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (['default', 'reset', 'clear', 'null'].includes(str)) {
    return null;
  }

  const wordMap = {
    'half hour': 30,
    'half an hour': 30,
    'one hour': 60,
    'an hour': 60,
    'hour and a half': 90,
    'an hour and a half': 90,
    'one and a half hours': 90,
    'two hours': 120,
    'three hours': 180
  };
  if (wordMap[str] !== undefined) {
    return wordMap[str];
  }

  let mins = null;
  const compoundMatch = str.match(/^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\s*(?:and\s*)?(\d+)\s*(?:m|min|mins|minute|minutes)?$/);
  if (compoundMatch) {
    mins = Math.round(parseFloat(compoundMatch[1]) * 60 + parseInt(compoundMatch[2], 10));
  } else {
    const plainNum = str.match(/^(\d+(?:\.\d+)?)$/);
    if (plainNum) {
      mins = Math.round(parseFloat(plainNum[1]));
    } else {
      const durMatch = str.match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/);
      if (durMatch) {
        const num = parseFloat(durMatch[1]);
        const unit = durMatch[2];
        mins = unit.startsWith('h') ? Math.round(num * 60) : Math.round(num);
      }
    }
  }

  if (mins === null || !Number.isFinite(mins) || mins < MIN_PLAY_DURATION_MINUTES || mins > MAX_PLAY_DURATION_MINUTES) {
    return undefined;
  }
  return mins;
}

function normalizePlayDuration(val, fallback = DEFAULT_PLAY_DURATION_MINUTES) {
  const parsed = parsePlayDuration(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidPlayDurationError(rawVal) {
  return `⚠️ Invalid play duration "${rawVal}". Specify between ${MIN_PLAY_DURATION_MINUTES} and ${MAX_PLAY_DURATION_MINUTES} minutes (e.g. 90, "90m", "2h", "1h 30m"), or "default" to reset to ${DEFAULT_PLAY_DURATION_MINUTES} mins.`;
}

function formatPlayDurationLabel(mins) {
  const norm = normalizePlayDuration(mins, DEFAULT_PLAY_DURATION_MINUTES);
  return `${norm} min${norm === 1 ? '' : 's'}`;
}

/**
 * Helper to parse a time for quiet hours (supports 12h "10pm", "7am", "6:30am" or 24h "22:00", "07:00", "22", "7").
 */
function parseQuietHourTime(timeStr) {
  if (!timeStr || typeof timeStr !== "string") return null;
  const s = timeStr.trim();
  if (/[a-z]/i.test(s)) {
    return parseTimeString(s);
  }
  const m = s.match(/^(\d{1,2})(?::(\d{2}))?$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  const period = h >= 12 ? "PM" : "AM";
  const displayHour = h % 12 === 0 ? 12 : h % 12;
  const displayMinute = min > 0 ? ":" + String(min).padStart(2, "0") : ":00";
  return {
    hour: h,
    minute: min,
    formatted: `${displayHour}${min > 0 ? ":" + String(min).padStart(2, "0") : ""}${period.toLowerCase()}`,
    display: `${displayHour}${displayMinute} ${period}`
  };
}

/**
 * Parses quiet hours window string or object.
 * Examples:
 *   "10pm-7am", "10pm to 7am", "22:00-07:00", "10:30pm - 6:30am"
 *   "off", "none", "disable", "disabled", false
 * Returns:
 *   { enabled: true, start: "22:00", end: "07:00", startHour: 22, startMinute: 0, endHour: 7, endMinute: 0, raw: "22:00-07:00", display: "10:00 PM – 7:00 AM" }
 *   or { enabled: false, raw: "off", display: "Disabled (Off)" }
 */
function parseQuietHours(val) {
  if (val === undefined || val === null) {
    return parseQuietHours(DEFAULT_QUIET_HOURS);
  }
  if (val === false || val === 0) {
    return { enabled: false, raw: "off", display: "Disabled (Off)" };
  }
  if (typeof val === "object") {
    if (val.enabled === false) {
      return { enabled: false, raw: "off", display: "Disabled (Off)" };
    }
    if (val.start && val.end) {
      return parseQuietHours(`${val.start}-${val.end}`);
    }
    if (val.raw) {
      return parseQuietHours(val.raw);
    }
    return parseQuietHours(DEFAULT_QUIET_HOURS);
  }
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (["off", "none", "disabled", "disable", "false", "0"].includes(s)) {
      return { enabled: false, raw: "off", display: "Disabled (Off)" };
    }
    const parts = s.split(/\s*(?:-|–|—|\bto\b)\s*/i).map(p => p.trim()).filter(Boolean);
    if (parts.length === 2) {
      const t1 = parseQuietHourTime(parts[0]);
      const t2 = parseQuietHourTime(parts[1]);
      if (t1 && t2) {
        const startStr = `${String(t1.hour).padStart(2, "0")}:${String(t1.minute).padStart(2, "0")}`;
        const endStr = `${String(t2.hour).padStart(2, "0")}:${String(t2.minute).padStart(2, "0")}`;
        const dStartH = t1.hour % 12 === 0 ? 12 : t1.hour % 12;
        const dEndH = t2.hour % 12 === 0 ? 12 : t2.hour % 12;
        const dStartM = String(t1.minute).padStart(2, "0");
        const dEndM = String(t2.minute).padStart(2, "0");
        const pStart = t1.hour >= 12 ? "PM" : "AM";
        const pEnd = t2.hour >= 12 ? "PM" : "AM";
        return {
          enabled: true,
          start: startStr,
          end: endStr,
          startHour: t1.hour,
          startMinute: t1.minute,
          endHour: t2.hour,
          endMinute: t2.minute,
          raw: `${startStr}-${endStr}`,
          display: `${dStartH}:${dStartM} ${pStart} – ${dEndH}:${dEndM} ${pEnd}`
        };
      }
    }
  }
  return null;
}

/**
 * Returns the parsed quiet hours configuration for a group, or the global default.
 */
function getQuietHours(jidOrName = null) {
  if (jidOrName && typeof jidOrName === "object") {
    const rawVal = jidOrName.quietHours !== undefined
      ? jidOrName.quietHours
      : (jidOrName.quietHoursWindow !== undefined ? jidOrName.quietHoursWindow : DEFAULT_QUIET_HOURS);
    return parseQuietHours(rawVal) || parseQuietHours(DEFAULT_QUIET_HOURS);
  }

  const getCfgFn = module.exports?.getGroupConfig || getGroupConfig;
  let groupCfg = null;
  try {
    groupCfg = getCfgFn(jidOrName);
  } catch (_) {}

  if (groupCfg && (groupCfg.quietHours !== undefined || groupCfg.quietHoursWindow !== undefined)) {
    return parseQuietHours(groupCfg.quietHours !== undefined ? groupCfg.quietHours : groupCfg.quietHoursWindow) || parseQuietHours(DEFAULT_QUIET_HOURS);
  }

  const cfg = cachedConfig || loadRawConfig() || {};
  let groupVal = null;
  if (jidOrName && cfg.groups && typeof cfg.groups === "object") {
    const key = findConfigGroupKey(cfg, jidOrName);
    if (key) {
      groupVal = cfg.groups[key];
    }
  }
  const defaults = cfg.defaults || {};

  const rawVal = groupVal?.quietHours !== undefined
    ? groupVal.quietHours
    : (groupVal?.quietHoursWindow !== undefined
      ? groupVal.quietHoursWindow
      : (defaults.quietHours !== undefined
        ? defaults.quietHours
        : (defaults.quietHoursWindow !== undefined ? defaults.quietHoursWindow : DEFAULT_QUIET_HOURS)));

  const parsed = parseQuietHours(rawVal);
  return parsed || parseQuietHours(DEFAULT_QUIET_HOURS);
}

function isInQuietHours(now = Date.now(), jidOrName = null) {
  const getQhFn = module.exports?.getQuietHours || getQuietHours;
  const qh = getQhFn(jidOrName);
  if (!qh || !qh.enabled) return false;

  const parts = getSanJoseParts(new Date(now));
  const currentMinute = parts.hour * 60 + parts.minute;
  const startMinute = qh.startHour * 60 + qh.startMinute;
  const endMinute = qh.endHour * 60 + qh.endMinute;

  if (startMinute === endMinute) return false;

  if (startMinute > endMinute) {
    return currentMinute >= startMinute || currentMinute < endMinute;
  } else {
    return currentMinute >= startMinute && currentMinute < endMinute;
  }
}

/**
 * Checks if now falls within the 60-minute wake-up window immediately after quiet hours end.
 * Used to bypass missed reminders if another reminder is already scheduled within 1 hour.
 */
function isQuietHoursWakeUpWindow(now = Date.now(), jidOrName = null) {
  const getQhFn = module.exports?.getQuietHours || getQuietHours;
  const qh = getQhFn(jidOrName);
  if (!qh || !qh.enabled) return false;

  const parts = getSanJoseParts(new Date(now));
  const currentMinute = parts.hour * 60 + parts.minute;
  const endMinute = qh.endHour * 60 + qh.endMinute;

  const diff = (currentMinute - endMinute + 1440) % 1440;
  return diff >= 0 && diff < 60;
}

function parseBookingSchedule(input) {
  if (!input) return null;
  let daysBefore = 7;
  let rawTime = "7:00 AM";
  let rawStr = "";

  if (typeof input === "object" && !Array.isArray(input)) {
    daysBefore = Math.abs(parseInt(input.daysBefore ?? input.days ?? input.offsetDays ?? 7, 10)) || 7;
    if (input.time) {
      rawTime = String(input.time);
    } else if (input.hour !== undefined) {
      const h = parseInt(input.hour, 10);
      const m = parseInt(input.minute || 0, 10);
      rawTime = `${h}:${String(m).padStart(2, "0")}`;
    }
    rawStr = typeof input.raw === "string" ? input.raw : JSON.stringify(input);
  } else {
    rawStr = String(input).trim();
    if (!rawStr) return null;

    if (rawStr.startsWith("{") && rawStr.endsWith("}")) {
      try {
        const parsedObj = JSON.parse(rawStr);
        return parseBookingSchedule(parsedObj);
      } catch (e) {}
    }

    let text = rawStr;
    const daysRegex = /(?:-\s*(\d+)\s*(?:weeks?|w)\b)|(?:(\d+)\s*weeks?\s*before\b)|(?:-\s*(\d+)\s*(?:days?|d)\b)|(?:(\d+)\s*days?\s*before\b)|(?:-\s*(\d+)\b)/i;
    const dMatch = text.match(daysRegex);
    if (dMatch) {
      if (dMatch[1] || dMatch[2]) {
        daysBefore = (parseInt(dMatch[1] || dMatch[2], 10) || 1) * 7;
      } else {
        daysBefore = parseInt(dMatch[3] || dMatch[4] || dMatch[5], 10) || 7;
      }
      text = text.replace(dMatch[0], " ").trim();
    } else {
      const positiveDaysMatch = text.match(/\b(\d+)\s*(?:days?|d)\b/i);
      if (positiveDaysMatch) {
        daysBefore = parseInt(positiveDaysMatch[1], 10) || 7;
        text = text.replace(positiveDaysMatch[0], " ").trim();
      }
    }

    text = text.replace(/\b(?:at|prior|before|advance|in)\b/gi, " ").trim();
    const timeMatch = text.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm)?|\d{1,2}:\d{2})/i);
    if (timeMatch) {
      rawTime = timeMatch[1].trim();
    }
  }

  let parsedTime = null;
  try {
    const pollTime = require("./pollTime");
    parsedTime = pollTime.parseTimeString(rawTime);
  } catch (e) {}

  if (!parsedTime) {
    const tm = rawTime.match(/(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?/i);
    if (tm) {
      let h = parseInt(tm[1], 10);
      const m = tm[2] ? parseInt(tm[2], 10) : 0;
      const isPm = tm[3] && tm[3].toLowerCase() === "pm";
      const isAm = tm[3] && tm[3].toLowerCase() === "am";
      if (isPm && h < 12) h += 12;
      if (isAm && h === 12) h = 0;
      const period = h >= 12 ? "PM" : "AM";
      const dH = h % 12 === 0 ? 12 : h % 12;
      const dM = m > 0 ? `:${String(m).padStart(2, "0")}` : ":00";
      parsedTime = {
        hour: h,
        minute: m,
        formatted: `${dH}${m > 0 ? `:${String(m).padStart(2, "0")}` : ""}${period.toLowerCase()}`,
        display: `${dH}${dM} ${period}`
      };
    } else {
      parsedTime = { hour: 7, minute: 0, formatted: "7am", display: "7:00 AM" };
    }
  }

  const dHour = parsedTime.hour % 12 === 0 ? 12 : parsedTime.hour % 12;
  const dMin = String(parsedTime.minute).padStart(2, "0");
  const period = parsedTime.hour >= 12 ? "PM" : "AM";
  const standardDisplay = `${dHour}:${dMin} ${period}`;

  return {
    daysBefore,
    time: standardDisplay,
    hour: parsedTime.hour,
    minute: parsedTime.minute,
    formatted: parsedTime.formatted,
    display: standardDisplay,
    raw: rawStr
  };
}

/**
 * Parses an inactivity period into a number of weeks.
 * Supports numbers (e.g. 12), or strings ('12', '12w', '12 weeks', '84d').
 * Defaults to 12 weeks.
 */
function parseInactivityWeeks(val) {
  if (typeof val === 'number') {
    if (val > 0 && val < 500) return val;
    return Math.max(1, Math.round(val / (7 * 24 * 60 * 60 * 1000)));
  }
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    const wMatch = s.match(/^(\d+(?:\.\d+)?)\s*(w|weeks?)$/i);
    if (wMatch) return parseFloat(wMatch[1]);
    const dMatch = s.match(/^(\d+(?:\.\d+)?)\s*(d|days?)$/i);
    if (dMatch) return Math.max(1, Math.round(parseFloat(dMatch[1]) / 7));
    const mMatch = s.match(/^(\d+(?:\.\d+)?)\s*(m|months?)$/i);
    if (mMatch) return Math.max(1, Math.round(parseFloat(mMatch[1]) * 4.33));
    if (/^\d+$/.test(s)) {
      const num = parseInt(s, 10);
      return num > 0 ? num : 12;
    }
  }
  return 12;
}

/**
 * Returns merged configuration for a given group.
 * Reads defaults from groups.json and overlays group-specific settings.
 */
function normalizeBookingTitlePatterns(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((s) => String(s).trim()).filter(Boolean);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    const lower = trimmed.toLowerCase();
    if (lower === "none" || lower === "null" || lower === "[]") return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map((s) => String(s).trim()).filter(Boolean);
        }
      } catch (_) {}
    }
    return trimmed.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function getGroupConfig(jidOrName = null) {
  const cfg = cachedConfig || loadRawConfig() || {};
  const defaults = cfg.defaults || {};

  const rawDefaultBookingStrategy = defaults.bookingStrategy !== undefined ? defaults.bookingStrategy : null;
  const cleanDefaultBookingStrategy = rawDefaultBookingStrategy ? String(rawDefaultBookingStrategy).trim().toLowerCase() : null;
  const rawDefaultBookingSchedule = defaults.bookingSchedule !== undefined ? defaults.bookingSchedule : null;
  const parsedDefaultBookingSchedule = parseBookingSchedule(rawDefaultBookingSchedule);

  const rawDefaultNotifications = defaults.notifications;
  const cleanDefaultNotifications = Array.isArray(rawDefaultNotifications)
    ? rawDefaultNotifications
    : (typeof rawDefaultNotifications === "string" ? rawDefaultNotifications.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean) : []);

  const rawDefaultInactivity = defaults.inactivityPeriodWeeks !== undefined
    ? defaults.inactivityPeriodWeeks
    : (defaults.inactivityPeriod !== undefined
      ? defaults.inactivityPeriod
      : (defaults.inactivePlayerPeriod !== undefined
        ? defaults.inactivePlayerPeriod
        : defaults.inactivePeriod));
  const defaultInactivityWeeks = parseInactivityWeeks(rawDefaultInactivity);
  const rawDefaultQuietHours = defaults.quietHours !== undefined
    ? defaults.quietHours
    : (defaults.quietHoursWindow !== undefined ? defaults.quietHoursWindow : DEFAULT_QUIET_HOURS);
  const defaultQh = parseQuietHours(rawDefaultQuietHours) || parseQuietHours(DEFAULT_QUIET_HOURS);
  const rawDefaultClubClosed = defaults.clubClosedTitles !== undefined
    ? defaults.clubClosedTitles
    : (defaults.clubClosedBookingTitles !== undefined
      ? defaults.clubClosedBookingTitles
      : (defaults.closedBookingTitles !== undefined
        ? defaults.closedBookingTitles
        : (defaults.clubClosedTitle !== undefined ? defaults.clubClosedTitle : [])));
  const cleanDefaultClubClosed = normalizeBookingTitlePatterns(rawDefaultClubClosed);
  const rawDefaultMaxOptions = defaults.maxOptionsPerPoll ?? defaults.maxPollOptions ?? defaults.optionsPerPoll ?? defaults.pollOptionLimit ?? defaults.maxOptions;
  const defaultMaxOptionsPerPoll = normalizeMaxOptionsPerPoll(rawDefaultMaxOptions, DEFAULT_MAX_OPTIONS_PER_POLL);
  const defaultScoringKey = LEADERBOARD_SCORING_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultLeaderboardScoring = defaultScoringKey !== undefined ? defaults[defaultScoringKey] : undefined;
  const defaultLeaderboardScoring = normalizeLeaderboardScoring(rawDefaultLeaderboardScoring, DEFAULT_LEADERBOARD_SCORING);
  const defaultMinSetsKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultLeaderboardMinSets = defaultMinSetsKey !== undefined ? defaults[defaultMinSetsKey] : undefined;
  const defaultLeaderboardMinSets = normalizeLeaderboardMinSets(rawDefaultLeaderboardMinSets, DEFAULT_LEADERBOARD_MIN_SETS);
  const defaultDisplayNameStyleKey = DISPLAY_NAME_STYLE_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultDisplayNameStyle = defaultDisplayNameStyleKey !== undefined ? defaults[defaultDisplayNameStyleKey] : undefined;
  const defaultDisplayNameStyle = normalizeDisplayNameStyle(rawDefaultDisplayNameStyle, DEFAULT_DISPLAY_NAME_STYLE);
  const defaultGraceKey = RECURRING_POST_GRACE_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultGrace = defaultGraceKey !== undefined ? defaults[defaultGraceKey] : undefined;
  const defaultRecurringPostGraceMinutes = normalizeRecurringPostGraceMinutes(rawDefaultGrace, DEFAULT_RECURRING_POST_GRACE_MINUTES);
  const defaultPlayDurationKey = PLAY_DURATION_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultPlayDuration = defaultPlayDurationKey !== undefined ? defaults[defaultPlayDurationKey] : undefined;
  const parsedDefaultPlayDuration = parsePlayDuration(rawDefaultPlayDuration);
  const defaultPlayDuration = typeof parsedDefaultPlayDuration === 'number' ? parsedDefaultPlayDuration : DEFAULT_PLAY_DURATION_MINUTES;
  const defaultPlayDurationConfigured = typeof parsedDefaultPlayDuration === 'number';

  const defaultCourtConfig = defaults.courtConfig || defaults.court || null;
  const defaultCourtWeatherLocation = (defaultCourtConfig && typeof courtsConfig.findWeatherLocationByCourtName === 'function')
    ? courtsConfig.findWeatherLocationByCourtName(defaultCourtConfig)
    : null;
  const defaultRatingProviderKey = RATING_PROVIDER_KEYS.find((k) => defaults[k] !== undefined);
  const parsedDefaultRatingProvider = defaultRatingProviderKey !== undefined
    ? parseRatingProvider(defaults[defaultRatingProviderKey])
    : undefined;
  const defaultTrExplicit = defaults.tennisRecordEnabled !== undefined
    ? parseBooleanOption(defaults.tennisRecordEnabled, true)
    : undefined;
  const defaultRatingProvider = typeof parsedDefaultRatingProvider === 'string'
    ? parsedDefaultRatingProvider
    : (defaultTrExplicit === false ? 'none' : DEFAULT_RATING_PROVIDER);
  const defaultTennisRecordEnabled = defaultRatingProvider !== 'none';
  const defaultRatingKey = DEFAULT_RATING_KEYS.find((k) => defaults[k] !== undefined);
  const topLevelDefaultRatingKey = defaultRatingKey === undefined ? DEFAULT_RATING_KEYS.find((k) => cfg[k] !== undefined) : undefined;
  const rawDefaultRating = defaultRatingKey !== undefined
    ? defaults[defaultRatingKey]
    : (topLevelDefaultRatingKey !== undefined ? cfg[topLevelDefaultRatingKey] : undefined);
  const parsedDefaultRating = parseDefaultRating(rawDefaultRating);
  const defaultRatingVal = typeof parsedDefaultRating === 'number' ? parsedDefaultRating : DEFAULT_PLAYER_RATING;
  const defaultChatHistoryRetentionKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultChatHistoryRetention = defaultChatHistoryRetentionKey !== undefined ? defaults[defaultChatHistoryRetentionKey] : undefined;
  const defaultChatHistoryRetentionDays = normalizeChatHistoryRetentionDays(rawDefaultChatHistoryRetention, DEFAULT_CHAT_HISTORY_RETENTION_DAYS);

  const defaultPollStateRetentionKey = POLL_STATE_RETENTION_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultPollStateRetention = defaultPollStateRetentionKey !== undefined ? defaults[defaultPollStateRetentionKey] : undefined;
  const defaultPollStateRetentionDays = normalizePollStateRetentionDays(rawDefaultPollStateRetention, DEFAULT_POLL_STATE_RETENTION_DAYS);

  const defaultScoresRetentionKey = SCORES_RETENTION_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultScoresRetention = defaultScoresRetentionKey !== undefined ? defaults[defaultScoresRetentionKey] : undefined;
  const defaultScoresRetentionMonths = normalizeScoresRetentionMonths(rawDefaultScoresRetention, DEFAULT_SCORES_RETENTION_MONTHS);

  const defaultMaxLlmKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultMaxLlm = defaultMaxLlmKey !== undefined ? defaults[defaultMaxLlmKey] : undefined;
  const defaultMaxLlmCallsPerDay = defaultMaxLlmKey !== undefined
    ? normalizeMaxLlmCallsPerDay(rawDefaultMaxLlm, DEFAULT_MAX_LLM_CALLS_PER_DAY)
    : DEFAULT_MAX_LLM_CALLS_PER_DAY;
  const defaultMinKeepKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultMinKeep = defaultMinKeepKey !== undefined ? defaults[defaultMinKeepKey] : undefined;
  const defaultMinPlayersToKeepCourt = normalizeMinPlayersToKeepCourt(rawDefaultMinKeep, DEFAULT_MIN_PLAYERS_TO_KEEP_COURT);
  const defaultMinCourtsKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => defaults[k] !== undefined);
  const rawDefaultMinCourts = defaultMinCourtsKey !== undefined ? defaults[defaultMinCourtsKey] : undefined;
  const defaultMinCourtsToKeep = normalizeMinCourtsToKeep(rawDefaultMinCourts, DEFAULT_MIN_COURTS_TO_KEEP);

  if (!jidOrName) {
    return {
      sport: defaults.sport || 'tennis',
      quietHours: defaultQh.raw,
      quietHoursParsed: defaultQh,
      reminderQuietHours: defaultQh.display,
      courtBookingEnabled: defaults.courtBookingEnabled !== undefined ? parseBooleanOption(defaults.courtBookingEnabled, true) : true,
      ratingProvider: defaultRatingProvider,
      tennisRecordEnabled: defaultTennisRecordEnabled,
      defaultRating: defaultRatingVal,
      courtConfig: defaultCourtConfig,
      autoMatchups: defaults.autoMatchups !== undefined ? defaults.autoMatchups : true,
      directCourtBookingAccounts: Array.isArray(defaults.directCourtBookingAccounts) ? defaults.directCourtBookingAccounts : [],
      defaultBookingPlayers: Array.isArray(defaults.defaultBookingPlayers) ? defaults.defaultBookingPlayers : (Array.isArray(defaults.bookingPlayers) ? defaults.bookingPlayers : []),
      bookingPlayers: Array.isArray(defaults.defaultBookingPlayers) ? defaults.defaultBookingPlayers : (Array.isArray(defaults.bookingPlayers) ? defaults.bookingPlayers : []),
      ignoredCourts: Array.isArray(defaults.ignoredCourts) ? defaults.ignoredCourts : [],
      tentativeBookingTitles: Array.isArray(defaults.tentativeBookingTitles)
        ? defaults.tentativeBookingTitles
        : (typeof defaults.tentativeBookingTitles === "string" ? defaults.tentativeBookingTitles.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean) : []),
      clubClosedTitles: cleanDefaultClubClosed,
      clubClosedBookingTitles: cleanDefaultClubClosed,
      closedBookingTitles: cleanDefaultClubClosed,
      notifications: cleanDefaultNotifications,
      bookingCourtPreference: Array.isArray(defaults.bookingCourtPreference) ? defaults.bookingCourtPreference : (typeof defaults.bookingCourtPreference === "string" ? defaults.bookingCourtPreference.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean) : []),
      preBookCourts: (defaults.preBookCourts !== undefined && parseInt(defaults.preBookCourts, 10) > 0)
        ? parseInt(defaults.preBookCourts, 10)
        : (defaults.preBookCourtsCount !== undefined && parseInt(defaults.preBookCourtsCount, 10) > 0
          ? parseInt(defaults.preBookCourtsCount, 10)
          : null),
      preBookCourtsCount: (defaults.preBookCourts !== undefined && parseInt(defaults.preBookCourts, 10) > 0)
        ? parseInt(defaults.preBookCourts, 10)
        : (defaults.preBookCourtsCount !== undefined && parseInt(defaults.preBookCourtsCount, 10) > 0
          ? parseInt(defaults.preBookCourtsCount, 10)
          : null),
      bookingStrategy: cleanDefaultBookingStrategy,
      maxOptionsPerPoll: defaultMaxOptionsPerPoll,
      leaderboardScoring: defaultLeaderboardScoring,
      leaderboardMinSets: defaultLeaderboardMinSets,
      displayNameStyle: defaultDisplayNameStyle,
      recurringPostGraceMinutes: defaultRecurringPostGraceMinutes,
      playDuration: defaultPlayDuration,
      playDurationConfigured: defaultPlayDurationConfigured,
      chatHistoryRetentionDays: defaultChatHistoryRetentionDays,
      pollStateRetentionDays: defaultPollStateRetentionDays,
      scoresRetentionMonths: defaultScoresRetentionMonths,
      maxLlmCallsPerDay: defaultMaxLlmCallsPerDay,
      minPlayersToKeepCourt: defaultMinPlayersToKeepCourt,
      minCourtsToKeep: defaultMinCourtsToKeep,
      bookingSchedule: rawDefaultBookingSchedule,
      bookingScheduleParsed: parsedDefaultBookingSchedule,
      inactivityPeriodWeeks: defaultInactivityWeeks,
      inactivityPeriod: defaultInactivityWeeks,
      inactivePlayerPeriod: `${defaultInactivityWeeks}w`,
      inactivePeriod: `${defaultInactivityWeeks}w`,
      multiVote: defaults.multiVote !== undefined ? Boolean(defaults.multiVote) : true,
      multiSessionMode: defaults.multiSessionMode || "independent",
      ...(defaultCourtWeatherLocation ? { location: defaultCourtWeatherLocation } : {})
    };
  }

  const cleanJid = (jidOrName || '').toLowerCase().trim();
  const cleanSubject = cleanJid;

  let groupSpecific = null;

  if (cfg.groups && typeof cfg.groups === 'object') {
    for (const [key, gVal] of Object.entries(cfg.groups)) {
      const cleanKey = key.toLowerCase().trim();
      const gName = (gVal.name || '').toLowerCase().trim();
      const gAlias = (gVal.alias || '').toLowerCase().trim();
      if (cleanJid === cleanKey || cleanSubject === cleanKey || (gName && cleanSubject === gName) || (gAlias && cleanSubject === gAlias)) {
        groupSpecific = gVal;
        break;
      }
    }
  }

  const defaultCourtBookingEnabled = defaults.courtBookingEnabled !== undefined
    ? parseBooleanOption(defaults.courtBookingEnabled, true)
    : true;
  const courtBookingEnabled = groupSpecific?.courtBookingEnabled !== undefined
    ? parseBooleanOption(groupSpecific.courtBookingEnabled, defaultCourtBookingEnabled)
    : defaultCourtBookingEnabled;
  const groupRatingProviderKey = groupSpecific ? RATING_PROVIDER_KEYS.find((k) => groupSpecific[k] !== undefined) : undefined;
  const parsedGroupRatingProvider = groupRatingProviderKey !== undefined
    ? parseRatingProvider(groupSpecific[groupRatingProviderKey])
    : undefined;
  const groupTrExplicit = groupSpecific?.tennisRecordEnabled !== undefined
    ? parseBooleanOption(groupSpecific.tennisRecordEnabled, defaultTennisRecordEnabled)
    : undefined;
  const ratingProvider = typeof parsedGroupRatingProvider === 'string'
    ? parsedGroupRatingProvider
    : (groupTrExplicit === false
      ? 'none'
      : (groupTrExplicit === true
        ? (defaultRatingProvider !== 'none' ? defaultRatingProvider : DEFAULT_RATING_PROVIDER)
        : defaultRatingProvider));
  const tennisRecordEnabled = ratingProvider !== 'none';
  const groupDefaultRatingKey = DEFAULT_RATING_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawGroupDefaultRating = groupDefaultRatingKey !== undefined ? groupSpecific[groupDefaultRatingKey] : rawDefaultRating;
  const cleanDefaultRating = normalizeDefaultRating(rawGroupDefaultRating, defaultRatingVal);

  // Court configuration name from courts.json (used for court booking when enabled, and court metadata such as weather and closing time)
  const targetCourtConfig = groupSpecific?.courtConfig || groupSpecific?.court || defaults.courtConfig || defaults.court || null;

  // Fallbacks: if no groups.json overrides, use courts.json or .env
  const courtIgnoredCourts = (courtBookingEnabled && targetCourtConfig) ? courtsConfig.getIgnoredCourts(targetCourtConfig) : [];
  const envIgnoredCourts = (process.env.IGNORED_COURTS || process.env.IGNORED_COURT || '')
    .split(/[,;]+/)
    .map(s => s.trim())
    .filter(Boolean);
  const fallbackIgnored = courtIgnoredCourts.length > 0 ? courtIgnoredCourts : envIgnoredCourts;
  const courtTentativeTitles = (courtBookingEnabled && targetCourtConfig) ? (courtsConfig.getTentativeBookingTitles ? courtsConfig.getTentativeBookingTitles(targetCourtConfig) : []) : [];
  const courtClosedTitles = (courtBookingEnabled && targetCourtConfig) ? (courtsConfig.getClubClosedTitles ? courtsConfig.getClubClosedTitles(targetCourtConfig) : []) : [];

  const rawDefaultBookingPlayers = groupSpecific?.defaultBookingPlayers !== undefined
    ? groupSpecific.defaultBookingPlayers
    : (groupSpecific?.bookingPlayers !== undefined
      ? groupSpecific.bookingPlayers
      : (defaults.defaultBookingPlayers !== undefined ? defaults.defaultBookingPlayers : (defaults.bookingPlayers || [])));

  const cleanDefaultBookingPlayers = Array.isArray(rawDefaultBookingPlayers)
    ? rawDefaultBookingPlayers
    : (typeof rawDefaultBookingPlayers === "string" ? rawDefaultBookingPlayers.split(/[,;]+/).map(s => s.trim()).filter(Boolean) : []);

  const rawDirectAccounts = groupSpecific?.directCourtBookingAccounts !== undefined
    ? groupSpecific.directCourtBookingAccounts
    : (defaults.directCourtBookingAccounts !== undefined ? defaults.directCourtBookingAccounts : []);

  const cleanDirectAccounts = Array.isArray(rawDirectAccounts)
    ? rawDirectAccounts
    : (typeof rawDirectAccounts === 'string' ? rawDirectAccounts.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean) : []);

  const rawCourtPreference = groupSpecific?.bookingCourtPreference !== undefined
    ? groupSpecific.bookingCourtPreference
    : (defaults.bookingCourtPreference !== undefined ? defaults.bookingCourtPreference : []);

  const cleanCourtPreference = Array.isArray(rawCourtPreference)
    ? rawCourtPreference
    : (typeof rawCourtPreference === "string" ? rawCourtPreference.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean) : []);

  const rawNotifications = groupSpecific?.notifications !== undefined
    ? groupSpecific.notifications
    : (defaults.notifications !== undefined ? defaults.notifications : []);

  const cleanNotifications = Array.isArray(rawNotifications)
    ? rawNotifications
    : (typeof rawNotifications === "string" ? rawNotifications.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean) : []);

  const rawPreBookCourts = groupSpecific?.preBookCourts !== undefined
    ? groupSpecific.preBookCourts
    : (groupSpecific?.preBookCourtsCount !== undefined
      ? groupSpecific.preBookCourtsCount
      : (defaults.preBookCourts !== undefined
        ? defaults.preBookCourts
        : (defaults.preBookCourtsCount !== undefined ? defaults.preBookCourtsCount : null)));

  const cleanPreBookCourts = (rawPreBookCourts !== null && rawPreBookCourts !== undefined && parseInt(rawPreBookCourts, 10) > 0)
    ? parseInt(rawPreBookCourts, 10)
    : null;

  const rawBookingStrategy = groupSpecific?.bookingStrategy !== undefined
    ? groupSpecific.bookingStrategy
    : (defaults.bookingStrategy !== undefined ? defaults.bookingStrategy : null);
  const cleanBookingStrategy = rawBookingStrategy ? String(rawBookingStrategy).trim().toLowerCase() : null;

  const rawBookingSchedule = groupSpecific?.bookingSchedule !== undefined
    ? groupSpecific.bookingSchedule
    : (defaults.bookingSchedule !== undefined ? defaults.bookingSchedule : null);
  const parsedBookingSchedule = parseBookingSchedule(rawBookingSchedule);

  const rawTentativeTitles = groupSpecific?.tentativeBookingTitles !== undefined
    ? groupSpecific.tentativeBookingTitles
    : (groupSpecific?.tentativeCourtBookingTitles !== undefined
      ? groupSpecific.tentativeCourtBookingTitles
      : (defaults.tentativeBookingTitles !== undefined
        ? defaults.tentativeBookingTitles
        : (defaults.tentativeCourtBookingTitles !== undefined ? defaults.tentativeCourtBookingTitles : courtTentativeTitles)));

  const cleanTentativeTitles = Array.isArray(rawTentativeTitles)
    ? rawTentativeTitles
    : (typeof rawTentativeTitles === "string" ? rawTentativeTitles.split(/[,;\n]+/).map(s => s.trim()).filter(Boolean) : []);

  const rawClubClosedTitles = groupSpecific?.clubClosedTitles !== undefined
    ? groupSpecific.clubClosedTitles
    : (groupSpecific?.clubClosedBookingTitles !== undefined
      ? groupSpecific.clubClosedBookingTitles
      : (groupSpecific?.closedBookingTitles !== undefined
        ? groupSpecific.closedBookingTitles
        : (groupSpecific?.clubClosedTitle !== undefined
          ? groupSpecific.clubClosedTitle
          : (defaults.clubClosedTitles !== undefined
            ? defaults.clubClosedTitles
            : (defaults.clubClosedBookingTitles !== undefined
              ? defaults.clubClosedBookingTitles
              : (defaults.closedBookingTitles !== undefined
                ? defaults.closedBookingTitles
                : (defaults.clubClosedTitle !== undefined ? defaults.clubClosedTitle : courtClosedTitles)))))));
  const cleanClubClosedTitles = normalizeBookingTitlePatterns(rawClubClosedTitles);

  const rawInactivity = groupSpecific?.inactivityPeriodWeeks !== undefined
    ? groupSpecific.inactivityPeriodWeeks
    : (groupSpecific?.inactivityPeriod !== undefined
      ? groupSpecific.inactivityPeriod
      : (groupSpecific?.inactivePlayerPeriod !== undefined
        ? groupSpecific.inactivePlayerPeriod
        : (groupSpecific?.inactivePeriod !== undefined
          ? groupSpecific.inactivePeriod
          : rawDefaultInactivity)));

  const inactivityWeeks = parseInactivityWeeks(rawInactivity);

  const rawGrpQh = groupSpecific?.quietHours !== undefined ? groupSpecific.quietHours : (groupSpecific?.quietHoursWindow !== undefined ? groupSpecific.quietHoursWindow : rawDefaultQuietHours);
  const groupQh = parseQuietHours(rawGrpQh) || defaultQh;
  const rawMaxOptionsPerPoll = groupSpecific?.maxOptionsPerPoll ??
    groupSpecific?.maxPollOptions ??
    groupSpecific?.optionsPerPoll ??
    groupSpecific?.pollOptionLimit ??
    groupSpecific?.maxOptions ??
    rawDefaultMaxOptions;
  const cleanMaxOptionsPerPoll = normalizeMaxOptionsPerPoll(rawMaxOptionsPerPoll, DEFAULT_MAX_OPTIONS_PER_POLL);
  const groupScoringKey = LEADERBOARD_SCORING_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawLeaderboardScoring = groupScoringKey !== undefined ? groupSpecific[groupScoringKey] : rawDefaultLeaderboardScoring;
  const cleanLeaderboardScoring = normalizeLeaderboardScoring(rawLeaderboardScoring, defaultLeaderboardScoring);
  const groupMinSetsKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawLeaderboardMinSets = groupMinSetsKey !== undefined ? groupSpecific[groupMinSetsKey] : rawDefaultLeaderboardMinSets;
  const cleanLeaderboardMinSets = normalizeLeaderboardMinSets(rawLeaderboardMinSets, defaultLeaderboardMinSets);
  const groupDisplayNameStyleKey = DISPLAY_NAME_STYLE_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawDisplayNameStyle = groupDisplayNameStyleKey !== undefined ? groupSpecific[groupDisplayNameStyleKey] : rawDefaultDisplayNameStyle;
  const cleanDisplayNameStyle = normalizeDisplayNameStyle(rawDisplayNameStyle, defaultDisplayNameStyle);
  const groupGraceKey = RECURRING_POST_GRACE_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawRecurringPostGrace = groupGraceKey !== undefined ? groupSpecific[groupGraceKey] : rawDefaultGrace;
  const cleanRecurringPostGraceMinutes = normalizeRecurringPostGraceMinutes(rawRecurringPostGrace, defaultRecurringPostGraceMinutes);
  const groupPlayDurationKey = PLAY_DURATION_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawPlayDuration = groupPlayDurationKey !== undefined ? groupSpecific[groupPlayDurationKey] : rawDefaultPlayDuration;
  const parsedGroupPlayDuration = parsePlayDuration(rawPlayDuration);
  const cleanPlayDuration = typeof parsedGroupPlayDuration === 'number' ? parsedGroupPlayDuration : defaultPlayDuration;
  const playDurationConfigured = typeof parsedGroupPlayDuration === 'number' || defaultPlayDurationConfigured;

  const groupChatHistoryKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawGroupChatHistoryRetention = groupChatHistoryKey !== undefined ? groupSpecific[groupChatHistoryKey] : rawDefaultChatHistoryRetention;
  const cleanChatHistoryRetentionDays = normalizeChatHistoryRetentionDays(rawGroupChatHistoryRetention, defaultChatHistoryRetentionDays);

  const groupPollStateKey = POLL_STATE_RETENTION_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawGroupPollStateRetention = groupPollStateKey !== undefined ? groupSpecific[groupPollStateKey] : rawDefaultPollStateRetention;
  const cleanPollStateRetentionDays = normalizePollStateRetentionDays(rawGroupPollStateRetention, defaultPollStateRetentionDays);

  const groupScoresKey = SCORES_RETENTION_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const rawGroupScoresRetention = groupScoresKey !== undefined ? groupSpecific[groupScoresKey] : rawDefaultScoresRetention;
  const cleanScoresRetentionMonths = normalizeScoresRetentionMonths(rawGroupScoresRetention, defaultScoresRetentionMonths);

  const groupMaxLlmKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const cleanMaxLlmCallsPerDay = groupMaxLlmKey !== undefined
    ? normalizeMaxLlmCallsPerDay(groupSpecific[groupMaxLlmKey], defaultMaxLlmCallsPerDay)
    : defaultMaxLlmCallsPerDay;
  const groupMinKeepKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const cleanMinPlayersToKeepCourt = groupMinKeepKey !== undefined
    ? normalizeMinPlayersToKeepCourt(groupSpecific[groupMinKeepKey], defaultMinPlayersToKeepCourt)
    : defaultMinPlayersToKeepCourt;
  const groupMinCourtsKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => groupSpecific?.[k] !== undefined);
  const cleanMinCourtsToKeep = groupMinCourtsKey !== undefined
    ? normalizeMinCourtsToKeep(groupSpecific[groupMinCourtsKey], defaultMinCourtsToKeep)
    : defaultMinCourtsToKeep;

  const resolvedWeatherLocation = (targetCourtConfig && typeof courtsConfig.findWeatherLocationByCourtName === "function")
    ? courtsConfig.findWeatherLocationByCourtName(targetCourtConfig)
    : null;
  const resolvedWeatherLocationLabel = (resolvedWeatherLocation && targetCourtConfig && typeof courtsConfig.findCourtDescriptionByName === "function")
    ? courtsConfig.findCourtDescriptionByName(targetCourtConfig)
    : null;

  const resultObj = {
    name: groupSpecific?.name || jidOrName,
    quietHours: groupQh.raw,
    quietHoursParsed: groupQh,
    reminderQuietHours: groupQh.display,
    sport: groupSpecific?.sport || defaults.sport || 'tennis',
    courtBookingEnabled,
    ratingProvider,
    tennisRecordEnabled,
    defaultRating: cleanDefaultRating,
    courtConfig: targetCourtConfig,
    ignoredCourts: (courtBookingEnabled && targetCourtConfig) ? (Array.isArray(groupSpecific?.ignoredCourts)
      ? groupSpecific.ignoredCourts
      : (Array.isArray(defaults.ignoredCourts) ? defaults.ignoredCourts : fallbackIgnored)) : [],
    tentativeBookingTitles: cleanTentativeTitles,
    tentativeCourtBookingTitles: cleanTentativeTitles,
    clubClosedTitles: cleanClubClosedTitles,
    clubClosedBookingTitles: cleanClubClosedTitles,
    closedBookingTitles: cleanClubClosedTitles,
    autoMatchups: groupSpecific?.autoMatchups !== undefined
      ? groupSpecific.autoMatchups
      : (defaults.autoMatchups !== undefined ? defaults.autoMatchups : true),
    directCourtBookingAccounts: cleanDirectAccounts,
    defaultBookingPlayers: cleanDefaultBookingPlayers,
    bookingPlayers: cleanDefaultBookingPlayers,
    preBookCourts: cleanPreBookCourts,
    preBookCourtsCount: cleanPreBookCourts,
    notifications: cleanNotifications,
    bookingCourtPreference: cleanCourtPreference,
    bookingStrategy: cleanBookingStrategy,
    maxOptionsPerPoll: cleanMaxOptionsPerPoll,
    leaderboardScoring: cleanLeaderboardScoring,
    leaderboardMinSets: cleanLeaderboardMinSets,
    displayNameStyle: cleanDisplayNameStyle,
    recurringPostGraceMinutes: cleanRecurringPostGraceMinutes,
    playDuration: cleanPlayDuration,
    playDurationConfigured,
    chatHistoryRetentionDays: cleanChatHistoryRetentionDays,
    pollStateRetentionDays: cleanPollStateRetentionDays,
    scoresRetentionMonths: cleanScoresRetentionMonths,
    maxLlmCallsPerDay: cleanMaxLlmCallsPerDay,
    minPlayersToKeepCourt: cleanMinPlayersToKeepCourt,
    minCourtsToKeep: cleanMinCourtsToKeep,
    bookingSchedule: rawBookingSchedule,
    bookingScheduleParsed: parsedBookingSchedule,
    inactivityPeriodWeeks: inactivityWeeks,
    inactivityPeriod: inactivityWeeks,
    inactivePlayerPeriod: `${inactivityWeeks}w`,
    inactivePeriod: `${inactivityWeeks}w`,
    multiVote: defaults.multiVote !== undefined ? Boolean(defaults.multiVote) : true,
    multiSessionMode: defaults.multiSessionMode || "independent",
    ...groupSpecific,
    courtBookingEnabled,
    ratingProvider,
    tennisRecordEnabled,
    defaultRating: cleanDefaultRating,
    courtConfig: targetCourtConfig,
    defaultBookingPlayers: cleanDefaultBookingPlayers,
    bookingPlayers: cleanDefaultBookingPlayers,
    tentativeBookingTitles: cleanTentativeTitles,
    tentativeCourtBookingTitles: cleanTentativeTitles,
    clubClosedTitles: cleanClubClosedTitles,
    clubClosedBookingTitles: cleanClubClosedTitles,
    closedBookingTitles: cleanClubClosedTitles,
    preBookCourts: cleanPreBookCourts,
    preBookCourtsCount: cleanPreBookCourts,
    notifications: cleanNotifications,
    bookingCourtPreference: cleanCourtPreference,
    bookingStrategy: cleanBookingStrategy,
    maxOptionsPerPoll: cleanMaxOptionsPerPoll,
    leaderboardScoring: cleanLeaderboardScoring,
    leaderboardMinSets: cleanLeaderboardMinSets,
    displayNameStyle: cleanDisplayNameStyle,
    recurringPostGraceMinutes: cleanRecurringPostGraceMinutes,
    playDuration: cleanPlayDuration,
    playDurationConfigured,
    chatHistoryRetentionDays: cleanChatHistoryRetentionDays,
    pollStateRetentionDays: cleanPollStateRetentionDays,
    scoresRetentionMonths: cleanScoresRetentionMonths,
    maxLlmCallsPerDay: cleanMaxLlmCallsPerDay,
    minPlayersToKeepCourt: cleanMinPlayersToKeepCourt,
    minCourtsToKeep: cleanMinCourtsToKeep,
    bookingSchedule: rawBookingSchedule,
    bookingScheduleParsed: parsedBookingSchedule,
    inactivityPeriodWeeks: inactivityWeeks,
    inactivityPeriod: inactivityWeeks,
    inactivePlayerPeriod: `${inactivityWeeks}w`,
    inactivePeriod: `${inactivityWeeks}w`,
    quietHours: groupQh.raw,
    quietHoursParsed: groupQh,
    reminderQuietHours: groupQh.display,
    ...(resolvedWeatherLocation ? { location: resolvedWeatherLocation } : {}),
    ...(resolvedWeatherLocationLabel ? { weatherLocationLabel: resolvedWeatherLocationLabel } : {})
  };
  delete resultObj.bookingDuration;
  return resultObj;
}

/**
 * Maps a configured play duration (minutes) to a supported SCVCC booking duration (30, 60, 90, or 120).
 */
function resolveBookingDurationFromPlayDuration(playDurationMins) {
  const parsed = parsePlayDuration(playDurationMins);
  const mins = typeof parsed === 'number' ? parsed : DEFAULT_PLAY_DURATION_MINUTES;
  if (VALID_BOOKING_DURATIONS.includes(mins)) return mins;
  if (mins >= 120) return 120;
  if (mins >= 90) return 90;
  if (mins >= 60) return 60;
  return 30;
}

/**
 * Returns the default court booking duration in minutes derived from the group's playDuration (30, 60, 90, or 120; default 90).
 */
function getDefaultBookingDuration(jidOrName = null) {
  return resolveBookingDurationFromPlayDuration((module.exports.getPlayDuration || getPlayDuration)(jidOrName));
}

/**
 * Returns the configured maximum number of options per poll for a group (2, 4, 8, or 12; default 12).
 */
function getMaxOptionsPerPoll(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  return normalizeMaxOptionsPerPoll(groupCfg?.maxOptionsPerPoll, DEFAULT_MAX_OPTIONS_PER_POLL);
}

/**
 * Returns the configured leaderboard scoring mode for a group ('raw', 'scaled', or 'elo'; default 'raw').
 */
function getLeaderboardScoringMode(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = LEADERBOARD_SCORING_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeLeaderboardScoring(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_LEADERBOARD_SCORING);
}

/**
 * Returns the minimum number of decided sets required to qualify for top leaderboard ranks (default 5; 0 disables).
 */
function getLeaderboardMinSets(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeLeaderboardMinSets(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_LEADERBOARD_MIN_SETS);
}

/**
 * Returns the configured display-name style ('whatsapp' or 'fullname') for a group --
 * which name field ratings/leaderboard/lineups prefer when showing a player's name.
 */
function getDisplayNameStyle(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = DISPLAY_NAME_STYLE_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeDisplayNameStyle(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_DISPLAY_NAME_STYLE);
}

/**
 * Returns the configured recurring poll post grace window in minutes (default 90).
 */
function getRecurringPostGraceMinutes(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = RECURRING_POST_GRACE_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeRecurringPostGraceMinutes(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_RECURRING_POST_GRACE_MINUTES);
}

/**
 * Returns the default play session duration in minutes for a group (default 90).
 */
function getPlayDuration(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = PLAY_DURATION_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizePlayDuration(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_PLAY_DURATION_MINUTES);
}

/**
 * Returns the explicitly configured play duration in minutes (from group or defaults),
 * or null when neither specifies a play duration.
 */
function getConfiguredPlayDuration(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  if (!groupCfg || groupCfg.playDurationConfigured === false) return null;
  const matchedKey = PLAY_DURATION_KEYS.find((k) => groupCfg?.[k] !== undefined);
  if (!matchedKey) return null;
  const parsed = parsePlayDuration(groupCfg[matchedKey]);
  return typeof parsed === 'number' ? parsed : null;
}

/**
 * Returns the chat history retention period in days for a group (default 14).
 */
function getChatHistoryRetentionDays(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeChatHistoryRetentionDays(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_CHAT_HISTORY_RETENTION_DAYS);
}

/**
 * Returns the poll-state retention period in days for a group (default 14).
 */
function getPollStateRetentionDays(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = POLL_STATE_RETENTION_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizePollStateRetentionDays(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_POLL_STATE_RETENTION_DAYS);
}

/**
 * Returns the scores (and pair-history) retention period in calendar months for a group (default 1).
 */
function getScoresRetentionMonths(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = SCORES_RETENTION_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeScoresRetentionMonths(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_SCORES_RETENTION_MONTHS);
}

/**
 * Returns the configured daily LLM call limit for a group (null = unlimited, 0 = disabled, N > 0 = max N calls/day).
 */
function getMaxLlmCallsPerDay(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return matchedKey !== undefined
    ? normalizeMaxLlmCallsPerDay(groupCfg[matchedKey], DEFAULT_MAX_LLM_CALLS_PER_DAY)
    : DEFAULT_MAX_LLM_CALLS_PER_DAY;
}

/**
 * Returns the minimum number of players needed on a doubles court to avoid auto-cancellation (2, 3, or 4; default 3).
 */
function getMinPlayersToKeepCourt(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeMinPlayersToKeepCourt(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_MIN_PLAYERS_TO_KEEP_COURT);
}

/**
 * Returns the minimum number of pre-booked courts to keep from automatic low-vote cancellation (0–20; default 0).
 */
function getMinCourtsToKeep(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeMinCourtsToKeep(matchedKey ? groupCfg[matchedKey] : undefined, DEFAULT_MIN_COURTS_TO_KEEP);
}

/**
 * Returns the preferred list of courts to book for a group (e.g. [2, 3, 1, 5, 6]).
 */
function getTentativeBookingTitles(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  return groupCfg?.tentativeBookingTitles || [];
}

function getClubClosedTitles(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const raw = groupCfg?.clubClosedTitles ?? groupCfg?.clubClosedBookingTitles ?? groupCfg?.closedBookingTitles ?? groupCfg?.clubClosedTitle;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") return normalizeBookingTitlePatterns(raw);
  return [];
}

function getWeatherLocation(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const courtName = groupCfg?.courtConfig || groupCfg?.court || null;
  if (courtName && typeof courtsConfig.findWeatherLocationByCourtName === 'function') {
    return courtsConfig.findWeatherLocationByCourtName(courtName);
  }
  return null;
}

function getWeatherLocationLabel(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  if (!groupCfg) return null;
  const courtName = groupCfg.courtConfig || groupCfg.court || null;
  if (courtName && typeof courtsConfig.findCourtDescriptionByName === 'function') {
    return courtsConfig.findCourtDescriptionByName(courtName);
  }
  return null;
}

function parseBooleanOption(raw, defaultValue = true) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw === 'boolean') return raw;
  const lower = String(raw).trim().toLowerCase();
  if (['false', 'off', 'no', '0', 'disable', 'disabled'].includes(lower)) return false;
  if (['true', 'on', 'yes', '1', 'enable', 'enabled'].includes(lower)) return true;
  return defaultValue;
}

function isWeatherAlertsEnabled(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const raw = groupCfg?.weatherAlerts !== undefined ? groupCfg.weatherAlerts : groupCfg?.weatherAlert;
  return parseBooleanOption(raw, true);
}

/**
 * Returns the configured inactivity period in weeks for a group (default 4).
 */
function getInactivityPeriodWeeks(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const raw = groupCfg?.inactivityPeriodWeeks !== undefined
    ? groupCfg.inactivityPeriodWeeks
    : (groupCfg?.inactivityPeriod !== undefined
      ? groupCfg.inactivityPeriod
      : (groupCfg?.inactivePlayerPeriod !== undefined
        ? groupCfg.inactivePlayerPeriod
        : groupCfg?.inactivePeriod));
  return parseInactivityWeeks(raw);
}

/**
 * Returns the configured inactivity period for a group (e.g. '4w'). Defaults to '4w'.
 */
function getInactivePlayerPeriod(jidOrName = null) {
  const weeks = getInactivityPeriodWeeks(jidOrName);
  return `${weeks}w`;
}

/**
 * Matches a booking title against a pattern, which can be:
 * - A RegExp instance
 * - A regex literal string in /pattern/flags format (e.g. "/^Team Practice/i")
 * - A plain substring (case-insensitive)
 * - A raw regex pattern string (e.g. "^Clinic.*Practice$", "Junior.*Clinic")
 */
function matchesTentativePattern(title, pattern) {
  if (!title || !pattern) return false;
  const titleStr = String(title).trim();
  if (!titleStr) return false;

  if (pattern instanceof RegExp) {
    try {
      pattern.lastIndex = 0;
      return pattern.test(titleStr);
    } catch (_) {
      return false;
    }
  }

  const rawPattern = String(pattern).trim();
  if (!rawPattern) return false;

  // Check if string is in /pattern/flags format (e.g. "/^Team Practice/i")
  const slashMatch = rawPattern.match(/^\/(.+)\/([a-z]*)$/i);
  if (slashMatch) {
    try {
      const regexPattern = slashMatch[1];
      const flags = slashMatch[2] !== "" ? slashMatch[2].replace(/[gy]/g, "") : "i";
      const re = new RegExp(regexPattern, flags);
      return re.test(titleStr);
    } catch (_) {
      return false;
    }
  }

  // Plain string match (case-insensitive substring or exact match)
  const cleanTitle = titleStr.toLowerCase();
  const cleanPattern = rawPattern.toLowerCase();
  if (cleanTitle === cleanPattern || cleanTitle.includes(cleanPattern)) {
    return true;
  }

  // Raw regex string fallback (e.g. "^Clinic.*Practice$", "Junior.*Clinic")
  try {
    const re = new RegExp(rawPattern, "i");
    return re.test(titleStr);
  } catch (_) {
    return false;
  }
}

function isTentativeBookingTitle(title, jidOrName = null) {
  if (!title) return false;
  const titles = (module.exports.getTentativeBookingTitles || getTentativeBookingTitles)(jidOrName);
  if (!titles || titles.length === 0) return false;
  return titles.some((pattern) => matchesTentativePattern(title, pattern));
}

function isClubClosedTitle(title, jidOrName = null) {
  if (!title) return false;
  const titles = (module.exports.getClubClosedTitles || getClubClosedTitles)(jidOrName);
  if (!titles || titles.length === 0) return false;
  return titles.some((pattern) => matchesTentativePattern(title, pattern));
}

function getBookingCourtPreference(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.bookingCourtPreference || [];
}

/**
 * Returns the configured booking strategy for a group (e.g. 'advanced', 'instant', or null).
 */
function getBookingStrategy(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.bookingStrategy || null;
}

/**
 * Returns the raw configured booking schedule for a group (e.g. '-7days 7:00AM').
 */
function getBookingSchedule(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.bookingSchedule || null;
}

/**
 * Returns the parsed booking schedule object for a group.
 */
function getBookingScheduleParsed(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.bookingScheduleParsed || null;
}

/**
 * Returns list of normalized recipient LIDs for notifications (booking, cancellations, inactivity) for a group.
 */
function getNotifications(jidOrName = null) {
  if (module.exports && typeof module.exports.getBookingNotifications === "function" && module.exports.getBookingNotifications !== getBookingNotifications && module.exports.getBookingNotifications !== module.exports.getNotifications) {
    return module.exports.getBookingNotifications(jidOrName);
  }
  const groupCfg = getGroupConfig(jidOrName);
  const rawList = groupCfg?.notifications || [];
  if (!rawList || rawList.length === 0) return [];

  const recipients = [];
  const seen = new Set();

  for (const item of rawList) {
    if (!item) continue;
    const raw = String(item).replace(/['"]/g, "").trim();
    if (!raw) continue;

    let targetLid = null;

    if (raw.toLowerCase().endsWith("@lid")) {
      targetLid = raw.toLowerCase();
    } else if (raw.toLowerCase().endsWith("@s.whatsapp.net")) {
      try {
        const namesStore = require("./names");
        const lid = namesStore.resolveCanonicalId(raw.toLowerCase());
        if (lid && lid.endsWith("@lid")) {
          targetLid = lid.toLowerCase();
        } else {
          targetLid = raw.toLowerCase();
        }
      } catch (e) {
        targetLid = raw.toLowerCase();
      }
    } else if (/^\d{10,}$/.test(raw)) {
      targetLid = `${raw}@lid`.toLowerCase();
    } else {
      try {
        const namesStore = require("./names");
        const match = namesStore.findIdByNameOrAlias(raw);
        if (match?.id && match.id.endsWith("@lid")) {
          targetLid = match.id.toLowerCase();
        } else if (match?.entry?.pn) {
          targetLid = match.entry.pn.toLowerCase();
        }
      } catch (e) {}
    }

    if (targetLid && !seen.has(targetLid)) {
      seen.add(targetLid);
      recipients.push(targetLid);
    }
  }

  return recipients;
}

function getBookingNotifications(jidOrName = null) {
  return (module.exports?.getNotifications || getNotifications)(jidOrName);
}

/**
 * Returns the court configuration name for a group (e.g. 'SCVCC'),
 * or null if court functionality is disabled for the group.
 */
function getCourtConfigName(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.courtConfig || null;
}

/**
 * Returns full court configuration object from courtsConfig for a group,
 * or null if court functionality is disabled for the group.
 */
function getCourtConfig(jidOrName = null) {
  const configName = getCourtConfigName(jidOrName);
  if (!configName) return null;
  return courtsConfig.getCourtConfig(configName);
}

/**
 * Checks whether court functionality is enabled for a given group.
 */
function isCourtBookingEnabled(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.courtBookingEnabled !== false;
}

/**
 * Checks whether TennisRecord rating fetches are enabled for a given group.
 */
function getRatingProvider(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = RATING_PROVIDER_KEYS.find((k) => groupCfg?.[k] !== undefined);
  if (matchedKey !== undefined) {
    const parsed = parseRatingProvider(groupCfg[matchedKey]);
    if (typeof parsed === 'string') return parsed;
  }
  if (groupCfg?.tennisRecordEnabled === false) return 'none';
  return DEFAULT_RATING_PROVIDER;
}

function isTennisRecordEnabled(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  if (groupCfg?.tennisRecordEnabled === false) return false;
  const provider = getRatingProvider(jidOrName);
  return provider !== 'none';
}

/**
 * Returns the configured default starting rating for unrated players in a group (default 3.0).
 */
function getDefaultRating(jidOrName = null) {
  const groupCfg = (module.exports.getGroupConfig || getGroupConfig)(jidOrName);
  const matchedKey = DEFAULT_RATING_KEYS.find((k) => groupCfg?.[k] !== undefined);
  return normalizeDefaultRating(matchedKey ? groupCfg[matchedKey] : groupCfg?.defaultRating, DEFAULT_PLAYER_RATING);
}

/**
 * Returns the default booking player lists for a group (e.g. [["P1", "P2"]]).
 */
function getDefaultBookingPlayers(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.defaultBookingPlayers || [];
}

/**
 * Returns the configured number of courts to pre-book for a group when size is 'auto' (default: 1).
 */
function getPreBookCourts(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  return groupCfg?.preBookCourts || null;
}

/**
 * Returns the maximum number of initial polls created upfront for a group when player count exceeds 12 (default: 2).
 */
function getMaxInitialPolls(jidOrName = null) {
  const groupCfg = getGroupConfig(jidOrName);
  if (typeof groupCfg?.maxInitialPolls === "number" && groupCfg.maxInitialPolls > 0) {
    return groupCfg.maxInitialPolls;
  }
  const cfg = cachedConfig || loadRawConfig();
  if (typeof cfg?.defaults?.maxInitialPolls === "number" && cfg.defaults.maxInitialPolls > 0) {
    return cfg.defaults.maxInitialPolls;
  }
  if (typeof cfg?.maxInitialPolls === "number" && cfg.maxInitialPolls > 0) {
    return cfg.maxInitialPolls;
  }
  return 2;
}

function normalizeAccountsSet(rawItems) {
  const accounts = new Set();
  const addToken = (token) => {
    if (!token) return;
    const raw = String(token).replace(/['"]/g, '').trim().toLowerCase();
    if (!raw) return;
    accounts.add(raw);

    try {
      const namesStore = require('./names');
      const match = namesStore.findIdByNameOrAlias(raw);
      if (match) {
        if (match.id) {
          const lidNorm = match.id.toLowerCase();
          accounts.add(lidNorm);
          accounts.add(lidNorm.replace(/@lid$/i, ''));
        }
        if (match.entry?.pn) {
          const pnNorm = match.entry.pn.toLowerCase();
          accounts.add(pnNorm);
          accounts.add(pnNorm.replace(/@s\.whatsapp\.net$/i, ''));
        }
        if (match.entry?.fullName) {
          accounts.add(match.entry.fullName.toLowerCase().trim());
        }
        if (match.entry?.name) {
          accounts.add(match.entry.name.toLowerCase().trim());
        }
      }
    } catch (e) {}
  };

  if (Array.isArray(rawItems)) {
    rawItems.forEach(addToken);
  } else if (typeof rawItems === 'string') {
    rawItems.split(/[,;\n]+/).forEach(addToken);
  }
  return accounts;
}

/**
 * Returns the set of direct court booking accounts for a specific group (or across all groups if jid is null).
 */
function getDirectCourtBookingAccounts(jid = null) {
  const cfg = cachedConfig || loadRawConfig() || {};
  const defaults = cfg.defaults || {};

  if (jid) {
    const groupCfg = getGroupConfig(jid);
    if (groupCfg && groupCfg.directCourtBookingAccounts && groupCfg.directCourtBookingAccounts.length > 0) {
      return normalizeAccountsSet(groupCfg.directCourtBookingAccounts);
    }
  }

  // If no group-specific or jid was null, collect from all groups and defaults
  const allAccounts = [];
  if (defaults.directCourtBookingAccounts) {
    allAccounts.push(defaults.directCourtBookingAccounts);
  }
  if (cfg.groups && typeof cfg.groups === 'object') {
    for (const gVal of Object.values(cfg.groups)) {
      if (gVal && gVal.directCourtBookingAccounts) {
        allAccounts.push(gVal.directCourtBookingAccounts);
      }
    }
  }

  const result = new Set();
  for (const item of allAccounts) {
    const s = normalizeAccountsSet(item);
    for (const acc of s) result.add(acc);
  }
  return result;
}


/**
 * Retrieves the set of superadmin accounts (LIDs or phone JIDs) configured in .env.
 */
function getSuperAdminAccounts() {
  const raw = process.env.SUPERADMIN_ACCOUNT || process.env.SUPERADMIN_LID || process.env.SUPERADMIN_LIDS || process.env.SUPERADMIN || '';
  if (!raw || !raw.trim()) return new Set();
  const tokens = raw.split(/[,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const set = new Set();
  for (const t of tokens) {
    const clean = t.replace(/['\"]/g, '');
    set.add(clean);
    if (!clean.endsWith('@lid')) {
      set.add(`${clean}@lid`);
    } else {
      set.add(clean.replace(/@lid$/i, ''));
    }
  }
  return set;
}

const getSuperAdminLids = getSuperAdminAccounts;

/**
 * Retrieves the list of superadmin destination JIDs explicitly configured in .env (SUPERADMIN_ACCOUNT).
 */
function getSuperAdminJids() {
  const raw = process.env.SUPERADMIN_ACCOUNT || process.env.SUPERADMIN_LID || process.env.SUPERADMIN_LIDS || process.env.SUPERADMIN || "";
  if (!raw || !raw.trim()) return [];
  const tokens = raw.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean);
  const jids = [];
  const seen = new Set();
  for (const t of tokens) {
    let clean = t.replace(/['\"]/g, "").trim();
    if (!clean) continue;
    if (!clean.includes("@")) {
      clean = `${clean}@s.whatsapp.net`;
    }
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      jids.push(clean);
    }
  }
  return jids;
}

/**
 * Checks whether a sender JID is an authorized bot superadmin.
 */
function isSuperAdmin(senderJid) {
  if (!senderJid) return false;
  const superAccounts = getSuperAdminAccounts();
  if (superAccounts.size === 0) return false;

  const rawUser = String(senderJid).trim().toLowerCase();
  const numOnly = rawUser.split('@')[0];

  if (superAccounts.has(rawUser) || superAccounts.has(numOnly)) return true;

  try {
    const namesStore = require('./names');
    const lid = namesStore.resolveCanonicalId(rawUser);
    const pn = namesStore.getPnByLid(rawUser);

    if (lid && (superAccounts.has(lid.toLowerCase()) || superAccounts.has(lid.split('@')[0]))) return true;
    if (pn && (superAccounts.has(pn.toLowerCase()) || superAccounts.has(pn.split('@')[0]))) return true;
  } catch (err) {}

  return false;
}

/**
 * Persists raw configuration directly to groups.json and refreshes memory cache.
 */
function saveRawConfig(cfg) {
  try {
    if (!fs.existsSync(CONFIG_DIR)) {
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
    }
    fs.writeFileSync(GROUPS_FILE, JSON.stringify(cfg, null, 2) + '\n', 'utf-8');
    cachedConfig = cfg;
    return true;
  } catch (err) {
    console.error('⚠️ Failed to save groups.json:', err.message);
    return false;
  }
}

/**
 * Helper to locate an existing group key in cfg.groups by JID, name, or alias.
 */
function findConfigGroupKey(cfg, jidOrName) {
  if (!cfg || !cfg.groups || typeof cfg.groups !== 'object' || !jidOrName) return null;
  const target = String(jidOrName).trim().toLowerCase();
  if (cfg.groups[target]) return target;

  for (const [key, val] of Object.entries(cfg.groups)) {
    if (key.toLowerCase() === target) return key;
    if (val?.name && String(val.name).trim().toLowerCase() === target) return key;
    if (val?.alias && String(val.alias).trim().toLowerCase() === target) return key;
  }
  return null;
}

/**
 * Adds a new group to groups.json.
 */
function addGroup(jid, name, options = {}) {
  if (name && typeof name === 'object' && !Array.isArray(name)) {
    options = { ...name, ...(options && typeof options === 'object' ? options : {}) };
    name = options.name;
  }
  if (!jid) throw new Error('Group JID is required to add a group.');
  const cfg = loadRawConfig() || { groups: {} };
  if (!cfg.groups) cfg.groups = {};

  const cleanJid = String(jid).trim();
  const cleanName = name ? String(name).trim() : cleanJid;

  const groupData = {
    name: cleanName,
    courtBookingEnabled: options.courtBookingEnabled !== undefined ? parseBooleanOption(options.courtBookingEnabled, true) : true
  };

  const optRatingProviderKey = RATING_PROVIDER_KEYS.find((k) => options[k] !== undefined);
  if (optRatingProviderKey !== undefined) {
    const rawRP = options[optRatingProviderKey];
    const parsedRP = parseRatingProvider(rawRP);
    if (parsedRP === undefined && rawRP !== null && String(rawRP).trim() !== '') {
      throw new Error(formatInvalidRatingProviderError(rawRP));
    }
    if (typeof parsedRP === 'string') {
      groupData.ratingProvider = parsedRP;
    }
  }
  const optTrEnabledKey = TENNIS_RECORD_ENABLED_KEYS.find((k) => options[k] !== undefined);
  if (optTrEnabledKey !== undefined) {
    const rawTr = options[optTrEnabledKey];
    const isDefaultReset = rawTr === null || (typeof rawTr === 'string' && ['default', 'null', 'clear', ''].includes(rawTr.trim().toLowerCase()));
    if (!isDefaultReset) {
      groupData.tennisRecordEnabled = parseBooleanOption(rawTr, true);
    }
  }
  const optDefaultRatingKey = DEFAULT_RATING_KEYS.find((k) => options[k] !== undefined);
  if (optDefaultRatingKey !== undefined) {
    const rawDR = options[optDefaultRatingKey];
    const parsedDR = parseDefaultRating(rawDR);
    if (parsedDR === undefined && rawDR !== null && String(rawDR).trim() !== '') {
      throw new Error(formatInvalidDefaultRatingError(rawDR));
    }
    if (typeof parsedDR === 'number') {
      groupData.defaultRating = parsedDR;
    }
  }

  if (options.courtConfig || options.court) {
    groupData.courtConfig = options.courtConfig || options.court;
  }

  if (options.sport) groupData.sport = options.sport;
  if (options.alias) groupData.alias = options.alias;
  if (options.autoMatchups !== undefined) groupData.autoMatchups = Boolean(options.autoMatchups);
  if (options.defaultBookingPlayers !== undefined || options.bookingPlayers !== undefined) {
    const rawBP = options.defaultBookingPlayers !== undefined ? options.defaultBookingPlayers : options.bookingPlayers;
    groupData.defaultBookingPlayers = Array.isArray(rawBP) ? rawBP : (typeof rawBP === "string" ? rawBP.split(/[,;]+/).map(s => s.trim()).filter(Boolean) : []);
  }
  if (options.directCourtBookingAccounts) {
    const raw = options.directCourtBookingAccounts;
    groupData.directCourtBookingAccounts = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  }
  if (options.notifications !== undefined) {
    const raw = options.notifications;
    groupData.notifications = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  }
  if (options.bookingCourtPreference !== undefined) {
    const raw = options.bookingCourtPreference;
    groupData.bookingCourtPreference = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  }
  if (options.ignoredCourts) {
    const raw = options.ignoredCourts;
    groupData.ignoredCourts = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  }
  if (options.tentativeBookingTitles !== undefined || options.tentativeCourtBookingTitles !== undefined) {
    const raw = options.tentativeBookingTitles !== undefined ? options.tentativeBookingTitles : options.tentativeCourtBookingTitles;
    groupData.tentativeBookingTitles = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  }
  if (
    options.clubClosedTitles !== undefined ||
    options.clubClosedBookingTitles !== undefined ||
    options.closedBookingTitles !== undefined ||
    options.clubClosedTitle !== undefined
  ) {
    const raw = options.clubClosedTitles ?? options.clubClosedBookingTitles ?? options.closedBookingTitles ?? options.clubClosedTitle;
    groupData.clubClosedTitles = normalizeBookingTitlePatterns(raw);
  }
  if (options.preBookCourts !== undefined || options.preBookCourtsCount !== undefined) {
    const rawVal = options.preBookCourts !== undefined ? options.preBookCourts : options.preBookCourtsCount;
    const val = parseInt(rawVal, 10);
    if (!Number.isNaN(val) && val > 0) groupData.preBookCourts = val;
  }
  if (options.bookingStrategy) {
    groupData.bookingStrategy = String(options.bookingStrategy).trim().toLowerCase();
  }
  if (options.bookingSchedule) {
    groupData.bookingSchedule = options.bookingSchedule;
  }
  const optMaxOptionsKey = [
    'maxOptionsPerPoll', 'maxPollOptions', 'optionsPerPoll', 'pollOptionLimit', 'maxOptions',
    'maxoptionsperpoll', 'maxpolloptions', 'optionsperpoll', 'polloptionlimit', 'maxoptions',
    'max_options_per_poll', 'max-options-per-poll', 'max-poll-options', 'options-per-poll', 'poll-option-limit', 'max-options'
  ].find((k) => options[k] !== undefined);
  if (optMaxOptionsKey !== undefined) {
    const rawMO = options[optMaxOptionsKey];
    const parsedMO = parseMaxOptionsPerPoll(rawMO);
    if (parsedMO === undefined && rawMO !== null && String(rawMO).trim() !== '') {
      throw new Error(formatInvalidMaxOptionsError(rawMO));
    }
    if (typeof parsedMO === 'number') {
      groupData.maxOptionsPerPoll = parsedMO;
    }
  }
  const optScoringKey = LEADERBOARD_SCORING_KEYS.find((k) => options[k] !== undefined);
  if (optScoringKey !== undefined) {
    const rawLS = options[optScoringKey];
    const parsedLS = parseLeaderboardScoring(rawLS);
    if (parsedLS === undefined && rawLS !== null && String(rawLS).trim() !== '') {
      throw new Error(formatInvalidLeaderboardScoringError(rawLS));
    }
    if (typeof parsedLS === 'string') {
      groupData.leaderboardScoring = parsedLS;
    }
  }
  const optMinSetsKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => options[k] !== undefined);
  if (optMinSetsKey !== undefined) {
    const rawLMS = options[optMinSetsKey];
    const parsedLMS = parseLeaderboardMinSets(rawLMS);
    if (parsedLMS === undefined && rawLMS !== null && String(rawLMS).trim() !== '') {
      throw new Error(formatInvalidLeaderboardMinSetsError(rawLMS));
    }
    if (typeof parsedLMS === 'number') {
      groupData.leaderboardMinSets = parsedLMS;
    }
  }
  const optDisplayNameStyleKey = DISPLAY_NAME_STYLE_KEYS.find((k) => options[k] !== undefined);
  if (optDisplayNameStyleKey !== undefined) {
    const rawDNS = options[optDisplayNameStyleKey];
    const parsedDNS = parseDisplayNameStyle(rawDNS);
    if (parsedDNS === undefined && rawDNS !== null && String(rawDNS).trim() !== '') {
      throw new Error(formatInvalidDisplayNameStyleError(rawDNS));
    }
    if (typeof parsedDNS === 'string') {
      groupData.displayNameStyle = parsedDNS;
    }
  }
  const optGraceKey = RECURRING_POST_GRACE_KEYS.find((k) => options[k] !== undefined);
  if (optGraceKey !== undefined) {
    const rawGrace = options[optGraceKey];
    const parsedGrace = parseRecurringPostGraceMinutes(rawGrace);
    if (parsedGrace === undefined && rawGrace !== null && String(rawGrace).trim() !== '') {
      throw new Error(formatInvalidRecurringPostGraceError(rawGrace));
    }
    if (typeof parsedGrace === 'number') {
      groupData.recurringPostGraceMinutes = parsedGrace;
    }
  }
  const optPlayDurationKey = PLAY_DURATION_KEYS.find((k) => options[k] !== undefined);
  if (optPlayDurationKey !== undefined) {
    const rawPlayDur = options[optPlayDurationKey];
    const parsedPlayDur = parsePlayDuration(rawPlayDur);
    if (parsedPlayDur === undefined && rawPlayDur !== null && String(rawPlayDur).trim() !== '') {
      throw new Error(formatInvalidPlayDurationError(rawPlayDur));
    }
    if (typeof parsedPlayDur === 'number') {
      groupData.playDuration = parsedPlayDur;
    }
  }
  const optChatRetentionKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => options[k] !== undefined);
  if (optChatRetentionKey !== undefined) {
    const rawCR = options[optChatRetentionKey];
    const parsedCR = parseChatHistoryRetentionDays(rawCR);
    if (parsedCR === undefined && rawCR !== null && String(rawCR).trim() !== '') {
      throw new Error(formatInvalidChatHistoryRetentionError(rawCR));
    }
    if (typeof parsedCR === 'number') {
      groupData.chatHistoryRetentionDays = parsedCR;
    }
  }
  const optPollRetentionKey = POLL_STATE_RETENTION_KEYS.find((k) => options[k] !== undefined);
  if (optPollRetentionKey !== undefined) {
    const rawPR = options[optPollRetentionKey];
    const parsedPR = parsePollStateRetentionDays(rawPR);
    if (parsedPR === undefined && rawPR !== null && String(rawPR).trim() !== '') {
      throw new Error(formatInvalidPollStateRetentionError(rawPR));
    }
    if (typeof parsedPR === 'number') {
      groupData.pollStateRetentionDays = parsedPR;
    }
  }
  const optScoresRetentionKey = SCORES_RETENTION_KEYS.find((k) => options[k] !== undefined);
  if (optScoresRetentionKey !== undefined) {
    const rawSR = options[optScoresRetentionKey];
    const parsedSR = parseScoresRetentionMonths(rawSR);
    if (parsedSR === undefined && rawSR !== null && String(rawSR).trim() !== '') {
      throw new Error(formatInvalidScoresRetentionError(rawSR));
    }
    if (typeof parsedSR === 'number') {
      groupData.scoresRetentionMonths = parsedSR;
    }
  }
  const optMaxLlmKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => options[k] !== undefined);
  if (optMaxLlmKey !== undefined) {
    const rawLlm = options[optMaxLlmKey];
    const parsedLlm = parseMaxLlmCallsPerDay(rawLlm);
    if (parsedLlm === undefined && rawLlm !== null && String(rawLlm).trim() !== '') {
      throw new Error(formatInvalidMaxLlmCallsPerDayError(rawLlm));
    }
    if (typeof parsedLlm === 'number') {
      groupData.maxLlmCallsPerDay = parsedLlm;
    } else if (typeof rawLlm === 'string' && UNLIMITED_LLM_VALUE_RE.test(rawLlm.trim())) {
      groupData.maxLlmCallsPerDay = null;
    }
  }
  const optMinKeepKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => options[k] !== undefined);
  if (optMinKeepKey !== undefined) {
    const rawMK = options[optMinKeepKey];
    const parsedMK = parseMinPlayersToKeepCourt(rawMK);
    if (parsedMK === undefined && rawMK !== null && String(rawMK).trim() !== '') {
      throw new Error(formatInvalidMinPlayersToKeepCourtError(rawMK));
    }
    if (typeof parsedMK === 'number') {
      groupData.minPlayersToKeepCourt = parsedMK;
    }
  }
  const optMinCourtsKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => options[k] !== undefined);
  if (optMinCourtsKey !== undefined) {
    const rawMC = options[optMinCourtsKey];
    const parsedMC = parseMinCourtsToKeep(rawMC);
    if (parsedMC === undefined && rawMC !== null && String(rawMC).trim() !== '') {
      throw new Error(formatInvalidMinCourtsToKeepError(rawMC));
    }
    if (typeof parsedMC === 'number') {
      groupData.minCourtsToKeep = parsedMC;
    }
  }
  if (options.inactivityPeriod !== undefined || options.inactivityPeriodWeeks !== undefined || options.inactivePlayerPeriod !== undefined) {
    const raw = options.inactivityPeriod !== undefined
      ? options.inactivityPeriod
      : (options.inactivityPeriodWeeks !== undefined ? options.inactivityPeriodWeeks : options.inactivePlayerPeriod);
    groupData.inactivityPeriod = parseInactivityWeeks(raw);
  }
  if (options.quietHours !== undefined || options.quietHoursWindow !== undefined || options.reminderQuietHours !== undefined) {
    const rawQh = options.quietHours !== undefined ? options.quietHours : (options.quietHoursWindow !== undefined ? options.quietHoursWindow : options.reminderQuietHours);
    const parsedQh = parseQuietHours(rawQh);
    if (parsedQh) {
      groupData.quietHours = parsedQh.raw;
    }
  }

  cfg.groups[cleanJid] = groupData;
  saveRawConfig(cfg);
  return { jid: cleanJid, ...groupData };
}

/**
 * Removes a group from groups.json.
 */
function removeGroup(jidOrName) {
  const cfg = loadRawConfig();
  if (!cfg || !cfg.groups) return null;

  let foundKey = findConfigGroupKey(cfg, jidOrName);
  if (!foundKey) {
    if (typeof jidOrName === "string" && jidOrName.endsWith("@g.us")) {
      foundKey = jidOrName;
      cfg.groups[foundKey] = { name: jidOrName };
    } else {
      return null;
    }
  }

  const removed = { jid: foundKey, ...cfg.groups[foundKey] };
  delete cfg.groups[foundKey];
  saveRawConfig(cfg);
  return removed;
}

/**
 * Updates settings for an existing group in groups.json.
 */
function updateGroupConfig(jidOrName, updates = {}) {
  const cfg = loadRawConfig();
  if (!cfg || !cfg.groups) throw new Error('No groups configuration found.');

  const foundKey = findConfigGroupKey(cfg, jidOrName);
  if (!foundKey) return null;

  const existing = cfg.groups[foundKey];
  const processed = { ...updates };
  delete processed.bookingDuration;
  delete processed.defaultBookingDuration;
  delete processed.courtBookingDuration;
  delete processed.courtDuration;
  delete processed.booking_duration;
  delete processed['booking-duration'];

  if (processed.defaultBookingPlayers !== undefined || processed.bookingPlayers !== undefined) {
    const rawBP = processed.defaultBookingPlayers !== undefined ? processed.defaultBookingPlayers : processed.bookingPlayers;
    processed.defaultBookingPlayers = Array.isArray(rawBP) ? rawBP : (typeof rawBP === "string" ? rawBP.split(/[,;]+/).map(s => s.trim()).filter(Boolean) : []);
    delete processed.bookingPlayers;
  }

  if (processed.directCourtBookingAccounts !== undefined) {
    const raw = processed.directCourtBookingAccounts;
    processed.directCourtBookingAccounts = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  }

  if (processed.notifications !== undefined) {
    const raw = processed.notifications;
    processed.notifications = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
  }
  if (processed.bookingCourtPreference !== undefined) {
    const raw = processed.bookingCourtPreference;
    processed.bookingCourtPreference = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  }
  if (processed.ignoredCourts !== undefined) {
    const raw = processed.ignoredCourts;
    processed.ignoredCourts = Array.isArray(raw)
      ? raw
      : String(raw).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
  }

  if (processed.tentativeBookingTitles !== undefined || processed.tentativeCourtBookingTitles !== undefined) {
    const raw = processed.tentativeBookingTitles !== undefined ? processed.tentativeBookingTitles : processed.tentativeCourtBookingTitles;
    if (typeof raw === "string" && (raw.trim().toLowerCase() === "none" || raw.trim().toLowerCase() === "null" || raw.trim().toLowerCase() === "[]")) {
      processed.tentativeBookingTitles = [];
      delete existing.tentativeBookingTitles;
      delete existing.tentativeCourtBookingTitles;
    } else {
      processed.tentativeBookingTitles = Array.isArray(raw)
        ? raw
        : String(raw).split(/[,;\n]+/).map(s => s.trim()).filter(Boolean);
    }
    delete processed.tentativeCourtBookingTitles;
  }

  const hasClubClosedUpdate = (
    processed.clubClosedTitles !== undefined ||
    processed.clubClosedBookingTitles !== undefined ||
    processed.closedBookingTitles !== undefined ||
    processed.clubClosedTitle !== undefined ||
    processed.clubclosedtitles !== undefined
  );
  if (hasClubClosedUpdate) {
    const raw = processed.clubClosedTitles !== undefined
      ? processed.clubClosedTitles
      : (processed.clubClosedBookingTitles !== undefined
        ? processed.clubClosedBookingTitles
        : (processed.closedBookingTitles !== undefined
          ? processed.closedBookingTitles
          : (processed.clubClosedTitle !== undefined ? processed.clubClosedTitle : processed.clubclosedtitles)));
    if (typeof raw === "string" && ["none", "null", "[]"].includes(raw.trim().toLowerCase())) {
      processed.clubClosedTitles = [];
      delete existing.clubClosedTitles;
      delete existing.clubClosedBookingTitles;
      delete existing.closedBookingTitles;
      delete existing.clubClosedTitle;
    } else {
      processed.clubClosedTitles = normalizeBookingTitlePatterns(raw);
    }
    delete processed.clubClosedBookingTitles;
    delete processed.closedBookingTitles;
    delete processed.clubClosedTitle;
    delete processed.clubclosedtitles;
  }

  if (processed.courtBookingEnabled !== undefined) {
    processed.courtBookingEnabled = parseBooleanOption(processed.courtBookingEnabled, true);
  }

  const matchedRatingProviderKey = RATING_PROVIDER_KEYS.find((k) => processed[k] !== undefined);
  if (matchedRatingProviderKey !== undefined) {
    const rawRP = processed[matchedRatingProviderKey];
    const parsedRP = parseRatingProvider(rawRP);
    for (const k of RATING_PROVIDER_KEYS) {
      if (k !== 'ratingProvider') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedRP === null) {
      delete existing.ratingProvider;
      delete processed.ratingProvider;
      delete existing.tennisRecordEnabled;
    } else if (typeof parsedRP === 'string') {
      processed.ratingProvider = parsedRP;
      if (parsedRP !== 'none' && existing.tennisRecordEnabled === false) {
        delete existing.tennisRecordEnabled;
      }
    } else {
      throw new Error(formatInvalidRatingProviderError(rawRP));
    }
  }
  const matchedTrEnabledKey = TENNIS_RECORD_ENABLED_KEYS.find((k) => processed[k] !== undefined);
  if (matchedTrEnabledKey !== undefined) {
    const rawTr = processed[matchedTrEnabledKey];
    for (const k of TENNIS_RECORD_ENABLED_KEYS) {
      if (k !== 'tennisRecordEnabled') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (rawTr === null || (typeof rawTr === 'string' && ['default', 'null', 'clear', ''].includes(rawTr.trim().toLowerCase()))) {
      delete existing.tennisRecordEnabled;
      delete processed.tennisRecordEnabled;
    } else {
      const parsedBool = parseBooleanOption(rawTr, true);
      processed.tennisRecordEnabled = parsedBool;
      if (matchedRatingProviderKey === undefined) {
        if (!parsedBool && existing.ratingProvider && existing.ratingProvider !== 'none') {
          delete existing.ratingProvider;
        } else if (parsedBool && existing.ratingProvider === 'none') {
          delete existing.ratingProvider;
        }
      }
    }
  }
  const matchedDefaultRatingKey = DEFAULT_RATING_KEYS.find((k) => processed[k] !== undefined);
  if (matchedDefaultRatingKey !== undefined) {
    const rawDR = processed[matchedDefaultRatingKey];
    const parsedDR = parseDefaultRating(rawDR);
    for (const k of DEFAULT_RATING_KEYS) {
      if (k !== 'defaultRating') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedDR === null) {
      delete existing.defaultRating;
      delete processed.defaultRating;
    } else if (typeof parsedDR === 'number') {
      processed.defaultRating = parsedDR;
    } else {
      throw new Error(formatInvalidDefaultRatingError(rawDR));
    }
  }

  if (processed.courtConfig !== undefined || processed.court !== undefined) {
    const rawTarget = processed.courtConfig !== undefined
      ? processed.courtConfig
      : processed.court;
    const trimmedTarget = typeof rawTarget === 'string' ? rawTarget.trim() : rawTarget;
    if (trimmedTarget === null || (typeof trimmedTarget === 'string' && ['none', 'null', 'clear', 'default', ''].includes(trimmedTarget.toLowerCase()))) {
      delete existing.courtConfig;
      delete existing.court;
      delete processed.courtConfig;
    } else {
      processed.courtConfig = trimmedTarget;
    }
    delete processed.court;
  }

  if (processed.preBookCourts !== undefined || processed.preBookCourtsCount !== undefined) {
    const rawVal = processed.preBookCourts !== undefined ? processed.preBookCourts : processed.preBookCourtsCount;
    const val = parseInt(rawVal, 10);
    if (!Number.isNaN(val) && val > 0) {
      processed.preBookCourts = val;
    }
    delete processed.preBookCourtsCount;
  }

  if (processed.maxInitialPolls !== undefined || processed.maxinitialpolls !== undefined || processed.maxPolls !== undefined) {
    const rawVal = processed.maxInitialPolls !== undefined ? processed.maxInitialPolls : (processed.maxinitialpolls !== undefined ? processed.maxinitialpolls : processed.maxPolls);
    const val = parseInt(rawVal, 10);
    if (!Number.isNaN(val) && val > 0) {
      processed.maxInitialPolls = val;
    }
    delete processed.maxinitialpolls;
    delete processed.maxPolls;
  }

  if (processed.bookingStrategy !== undefined) {
    processed.bookingStrategy = String(processed.bookingStrategy).trim().toLowerCase();
  }
  const maxOptionsKeys = [
    'maxOptionsPerPoll', 'maxPollOptions', 'optionsPerPoll', 'pollOptionLimit', 'maxOptions',
    'maxoptionsperpoll', 'maxpolloptions', 'optionsperpoll', 'polloptionlimit', 'maxoptions',
    'max_options_per_poll', 'max-options-per-poll', 'max-poll-options', 'options-per-poll', 'poll-option-limit', 'max-options'
  ];
  const matchedMaxOptKey = maxOptionsKeys.find((k) => processed[k] !== undefined);
  if (matchedMaxOptKey !== undefined) {
    const rawMO = processed[matchedMaxOptKey];
    const parsedMO = parseMaxOptionsPerPoll(rawMO);
    for (const k of maxOptionsKeys) {
      if (k !== 'maxOptionsPerPoll') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedMO === null) {
      delete existing.maxOptionsPerPoll;
      delete processed.maxOptionsPerPoll;
    } else if (typeof parsedMO === 'number') {
      processed.maxOptionsPerPoll = parsedMO;
    } else {
      throw new Error(formatInvalidMaxOptionsError(rawMO));
    }
  }
  const matchedScoringKey = LEADERBOARD_SCORING_KEYS.find((k) => processed[k] !== undefined);
  if (matchedScoringKey !== undefined) {
    const rawLS = processed[matchedScoringKey];
    const parsedLS = parseLeaderboardScoring(rawLS);
    for (const k of LEADERBOARD_SCORING_KEYS) {
      if (k !== 'leaderboardScoring') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedLS === null) {
      delete existing.leaderboardScoring;
      delete processed.leaderboardScoring;
    } else if (typeof parsedLS === 'string') {
      processed.leaderboardScoring = parsedLS;
    } else {
      throw new Error(formatInvalidLeaderboardScoringError(rawLS));
    }
  }
  const matchedMinSetsKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => processed[k] !== undefined);
  if (matchedMinSetsKey !== undefined) {
    const rawLMS = processed[matchedMinSetsKey];
    const parsedLMS = parseLeaderboardMinSets(rawLMS);
    for (const k of LEADERBOARD_MIN_SETS_KEYS) {
      if (k !== 'leaderboardMinSets') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedLMS === null) {
      delete existing.leaderboardMinSets;
      delete processed.leaderboardMinSets;
    } else if (typeof parsedLMS === 'number') {
      processed.leaderboardMinSets = parsedLMS;
    } else {
      throw new Error(formatInvalidLeaderboardMinSetsError(rawLMS));
    }
  }
  const matchedDisplayNameStyleKey = DISPLAY_NAME_STYLE_KEYS.find((k) => processed[k] !== undefined);
  if (matchedDisplayNameStyleKey !== undefined) {
    const rawDNS = processed[matchedDisplayNameStyleKey];
    const parsedDNS = parseDisplayNameStyle(rawDNS);
    for (const k of DISPLAY_NAME_STYLE_KEYS) {
      if (k !== 'displayNameStyle') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedDNS === null) {
      delete existing.displayNameStyle;
      delete processed.displayNameStyle;
    } else if (typeof parsedDNS === 'string') {
      processed.displayNameStyle = parsedDNS;
    } else {
      throw new Error(formatInvalidDisplayNameStyleError(rawDNS));
    }
  }
  const matchedGraceKey = RECURRING_POST_GRACE_KEYS.find((k) => processed[k] !== undefined);
  if (matchedGraceKey !== undefined) {
    const rawGrace = processed[matchedGraceKey];
    const parsedGrace = parseRecurringPostGraceMinutes(rawGrace);
    for (const k of RECURRING_POST_GRACE_KEYS) {
      if (k !== 'recurringPostGraceMinutes') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedGrace === null) {
      delete existing.recurringPostGraceMinutes;
      delete processed.recurringPostGraceMinutes;
    } else if (typeof parsedGrace === 'number') {
      processed.recurringPostGraceMinutes = parsedGrace;
    } else {
      throw new Error(formatInvalidRecurringPostGraceError(rawGrace));
    }
  }
  const matchedPlayDurationKey = PLAY_DURATION_KEYS.find((k) => processed[k] !== undefined);
  if (matchedPlayDurationKey !== undefined) {
    const rawPlayDur = processed[matchedPlayDurationKey];
    const parsedPlayDur = parsePlayDuration(rawPlayDur);
    for (const k of PLAY_DURATION_KEYS) {
      if (k !== 'playDuration') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedPlayDur === null) {
      delete existing.playDuration;
      delete processed.playDuration;
    } else if (typeof parsedPlayDur === 'number') {
      processed.playDuration = parsedPlayDur;
    } else {
      throw new Error(formatInvalidPlayDurationError(rawPlayDur));
    }
  }
  const matchedChatRetentionKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => processed[k] !== undefined);
  if (matchedChatRetentionKey !== undefined) {
    const rawCR = processed[matchedChatRetentionKey];
    const parsedCR = parseChatHistoryRetentionDays(rawCR);
    for (const k of CHAT_HISTORY_RETENTION_KEYS) {
      if (k !== 'chatHistoryRetentionDays') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedCR === null) {
      delete existing.chatHistoryRetentionDays;
      delete processed.chatHistoryRetentionDays;
    } else if (typeof parsedCR === 'number') {
      processed.chatHistoryRetentionDays = parsedCR;
    } else {
      throw new Error(formatInvalidChatHistoryRetentionError(rawCR));
    }
  }
  const matchedPollRetentionKey = POLL_STATE_RETENTION_KEYS.find((k) => processed[k] !== undefined);
  if (matchedPollRetentionKey !== undefined) {
    const rawPR = processed[matchedPollRetentionKey];
    const parsedPR = parsePollStateRetentionDays(rawPR);
    for (const k of POLL_STATE_RETENTION_KEYS) {
      if (k !== 'pollStateRetentionDays') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedPR === null) {
      delete existing.pollStateRetentionDays;
      delete processed.pollStateRetentionDays;
    } else if (typeof parsedPR === 'number') {
      processed.pollStateRetentionDays = parsedPR;
    } else {
      throw new Error(formatInvalidPollStateRetentionError(rawPR));
    }
  }
  const matchedScoresRetentionKey = SCORES_RETENTION_KEYS.find((k) => processed[k] !== undefined);
  if (matchedScoresRetentionKey !== undefined) {
    const rawSR = processed[matchedScoresRetentionKey];
    const parsedSR = parseScoresRetentionMonths(rawSR);
    for (const k of SCORES_RETENTION_KEYS) {
      if (k !== 'scoresRetentionMonths') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedSR === null) {
      delete existing.scoresRetentionMonths;
      delete processed.scoresRetentionMonths;
    } else if (typeof parsedSR === 'number') {
      processed.scoresRetentionMonths = parsedSR;
    } else {
      throw new Error(formatInvalidScoresRetentionError(rawSR));
    }
  }
  const matchedMaxLlmKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => processed[k] !== undefined);
  if (matchedMaxLlmKey !== undefined) {
    const rawLlm = processed[matchedMaxLlmKey];
    const parsedLlm = parseMaxLlmCallsPerDay(rawLlm);
    for (const k of MAX_LLM_CALLS_PER_DAY_KEYS) {
      if (k !== 'maxLlmCallsPerDay') {
        delete processed[k];
        delete existing[k];
      }
    }
    const isExplicitUnlimited = typeof rawLlm === 'string' && UNLIMITED_LLM_VALUE_RE.test(rawLlm.trim());
    if (isExplicitUnlimited) {
      processed.maxLlmCallsPerDay = null;
    } else if (parsedLlm === null) {
      delete existing.maxLlmCallsPerDay;
      delete processed.maxLlmCallsPerDay;
    } else if (typeof parsedLlm === 'number') {
      processed.maxLlmCallsPerDay = parsedLlm;
    } else {
      throw new Error(formatInvalidMaxLlmCallsPerDayError(rawLlm));
    }
  }
  const matchedMinKeepKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => processed[k] !== undefined);
  if (matchedMinKeepKey !== undefined) {
    const rawMK = processed[matchedMinKeepKey];
    const parsedMK = parseMinPlayersToKeepCourt(rawMK);
    for (const k of MIN_PLAYERS_TO_KEEP_COURT_KEYS) {
      if (k !== 'minPlayersToKeepCourt') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedMK === null) {
      delete existing.minPlayersToKeepCourt;
      delete processed.minPlayersToKeepCourt;
    } else if (typeof parsedMK === 'number') {
      processed.minPlayersToKeepCourt = parsedMK;
    } else {
      throw new Error(formatInvalidMinPlayersToKeepCourtError(rawMK));
    }
  }
  const matchedMinCourtsKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => processed[k] !== undefined);
  if (matchedMinCourtsKey !== undefined) {
    const rawMC = processed[matchedMinCourtsKey];
    const parsedMC = parseMinCourtsToKeep(rawMC);
    for (const k of MIN_COURTS_TO_KEEP_KEYS) {
      if (k !== 'minCourtsToKeep') {
        delete processed[k];
        delete existing[k];
      }
    }
    if (parsedMC === null) {
      delete existing.minCourtsToKeep;
      delete processed.minCourtsToKeep;
    } else if (typeof parsedMC === 'number') {
      processed.minCourtsToKeep = parsedMC;
    } else {
      throw new Error(formatInvalidMinCourtsToKeepError(rawMC));
    }
  }

  if (processed.inactivityPeriod !== undefined || processed.inactivityPeriodWeeks !== undefined || processed.inactivePlayerPeriod !== undefined) {
    const raw = processed.inactivityPeriod !== undefined
      ? processed.inactivityPeriod
      : (processed.inactivityPeriodWeeks !== undefined ? processed.inactivityPeriodWeeks : processed.inactivePlayerPeriod);
    processed.inactivityPeriod = parseInactivityWeeks(raw);
    delete processed.inactivityPeriodWeeks;
    delete processed.inactivePlayerPeriod;
  }

  if (processed.quietHours !== undefined || processed.quietHoursWindow !== undefined || processed.reminderQuietHours !== undefined) {
    const rawQh = processed.quietHours !== undefined
      ? processed.quietHours
      : (processed.quietHoursWindow !== undefined ? processed.quietHoursWindow : processed.reminderQuietHours);
    const parsedQh = parseQuietHours(rawQh);
    if (parsedQh) {
      processed.quietHours = parsedQh.raw;
    }
    delete processed.quietHoursWindow;
    delete processed.reminderQuietHours;
  }
  if (processed.weatherAlerts !== undefined || processed.weatherAlert !== undefined) {
    const rawWa = processed.weatherAlerts !== undefined ? processed.weatherAlerts : processed.weatherAlert;
    processed.weatherAlerts = parseBooleanOption(rawWa, true);
    delete processed.weatherAlert;
  }

  cfg.groups[foundKey] = {
    ...existing,
    ...processed
  };

  saveRawConfig(cfg);
  return { jid: foundKey, ...cfg.groups[foundKey] };
}

/**
 * Formats a single group's configuration for display.
 */
function formatGroupConfig(jid, config = null) {
  const c = config || getGroupConfig(jid);
  if (!c) return `Group not found: ${jid}`;

  const cBookingEnabled = c.courtBookingEnabled !== undefined ? parseBooleanOption(c.courtBookingEnabled, true) : false;
  const resolvedDefaults = getGroupConfig(null);
  const defaultProvider = normalizeRatingProvider(resolvedDefaults?.ratingProvider, DEFAULT_RATING_PROVIDER);
  const cProviderKey = RATING_PROVIDER_KEYS.find((k) => c[k] !== undefined);
  const resolvedProvider = (cProviderKey !== undefined && parseRatingProvider(c[cProviderKey]) !== null && parseRatingProvider(c[cProviderKey]) !== undefined)
    ? parseRatingProvider(c[cProviderKey])
    : (c.tennisRecordEnabled !== undefined
      ? (parseBooleanOption(c.tennisRecordEnabled, defaultProvider !== 'none')
        ? (defaultProvider !== 'none' ? defaultProvider : DEFAULT_RATING_PROVIDER)
        : 'none')
      : defaultProvider);
  const trEnabled = resolvedProvider !== 'none';
  const globalDefaultRating = normalizeDefaultRating(resolvedDefaults?.defaultRating, DEFAULT_PLAYER_RATING);
  const cDefaultRatingKey = DEFAULT_RATING_KEYS.find((k) => c[k] !== undefined);
  const resolvedDefaultRating = cDefaultRatingKey !== undefined && c[cDefaultRatingKey] !== null
    ? normalizeDefaultRating(c[cDefaultRatingKey], globalDefaultRating)
    : globalDefaultRating;
  const lines = [
    `*Group:* ${c.name || jid} (\`${jid}\`)`,
    `*Sport:* ${c.sport || 'tennis'}`,
    `*Court Booking Enabled:* ${cBookingEnabled ? 'Yes' : 'No'}`,
    `*Rating Provider:* ${formatRatingProviderLabel(resolvedProvider)}`,
    `*TennisRecord Enabled:* ${trEnabled ? 'Yes' : 'No'}`,
    `*Default Rating:* ${formatDefaultRatingLabel(resolvedDefaultRating)}`
  ];

  if (c.alias) lines.push(`*Alias:* ${c.alias}`);
  if (c.courtConfig) lines.push(`*Court Config:* ${c.courtConfig}`);
  if (c.autoMatchups !== undefined) lines.push(`*Auto Matchups:* ${c.autoMatchups ? 'Yes' : 'No'}`);

  if (c.directCourtBookingAccounts && c.directCourtBookingAccounts.length > 0) {
    lines.push(`*Direct Court Booking Accounts:* ${c.directCourtBookingAccounts.join(', ')}`);
  }

  if (c.defaultBookingPlayers && c.defaultBookingPlayers.length > 0) {
    lines.push(`*Default Booking Players:* ${c.defaultBookingPlayers.join(', ')}`);
  }

  if (c.ignoredCourts && c.ignoredCourts.length > 0) {
    lines.push(`*Ignored Courts:* ${c.ignoredCourts.join(', ')}`);
  }

  if (c.tentativeBookingTitles && c.tentativeBookingTitles.length > 0) {
    lines.push(`*Tentative Court Booking Titles:* ${c.tentativeBookingTitles.join(', ')}`);
  }

  const closedTitlesDisplay = normalizeBookingTitlePatterns(c.clubClosedTitles ?? c.clubClosedBookingTitles ?? c.closedBookingTitles ?? c.clubClosedTitle);
  if (closedTitlesDisplay.length > 0) {
    lines.push(`*Club Closed Booking Titles:* ${closedTitlesDisplay.join(', ')}`);
  }

  if (c.preBookCourts) {
    lines.push(`*Pre-Book Courts (Auto):* ${c.preBookCourts}`);
  }

  if (c.maxInitialPolls) {
    lines.push(`*Max Initial Polls:* ${c.maxInitialPolls}`);
  }

  const notifs = c.notifications;
  if (notifs && notifs.length > 0) {
    lines.push(`*Notifications:* ${notifs.join(", ")}`);
  }

  if (c.bookingCourtPreference && c.bookingCourtPreference.length > 0) {
    lines.push(`*Booking Court Preference:* ${c.bookingCourtPreference.join(", ")}`);
  }

  if (c.bookingStrategy) {
    lines.push(`*Booking Strategy:* ${c.bookingStrategy}`);
  }

  if (c.bookingSchedule) {
    lines.push(`*Booking Schedule:* ${typeof c.bookingSchedule === 'object' ? JSON.stringify(c.bookingSchedule) : c.bookingSchedule}`);
  }

  if (c.maxOptionsPerPoll !== undefined && c.maxOptionsPerPoll !== null) {
    lines.push(`*Max Options Per Poll:* ${normalizeMaxOptionsPerPoll(c.maxOptionsPerPoll, DEFAULT_MAX_OPTIONS_PER_POLL)}`);
  }
  if (c.leaderboardScoring !== undefined && c.leaderboardScoring !== null) {
    lines.push(`*Leaderboard Scoring:* ${formatLeaderboardScoringLabel(c.leaderboardScoring)}`);
  }
  const cfgMinSetsKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => c[k] !== undefined);
  if (cfgMinSetsKey !== undefined && c[cfgMinSetsKey] !== null) {
    lines.push(`*Leaderboard Min Sets:* ${formatLeaderboardMinSetsLabel(c[cfgMinSetsKey])}`);
  }
  if (c.displayNameStyle !== undefined && c.displayNameStyle !== null) {
    lines.push(`*Display Name Style:* ${formatDisplayNameStyleLabel(c.displayNameStyle)}`);
  }
  const cfgGraceKey = RECURRING_POST_GRACE_KEYS.find((k) => c[k] !== undefined);
  if (cfgGraceKey !== undefined && c[cfgGraceKey] !== null) {
    lines.push(`*Recurring Poll Post Grace:* ${formatRecurringPostGraceLabel(c[cfgGraceKey])}`);
  }
  const cfgPlayDurationKey = PLAY_DURATION_KEYS.find((k) => c[k] !== undefined);
  if (cfgPlayDurationKey !== undefined && c[cfgPlayDurationKey] !== null) {
    lines.push(`*Play Duration:* ${formatPlayDurationLabel(c[cfgPlayDurationKey])}`);
  }
  const cfgChatHistoryKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => c[k] !== undefined);
  if (cfgChatHistoryKey !== undefined && c[cfgChatHistoryKey] !== null) {
    lines.push(`*Chat History Retention:* ${formatChatHistoryRetentionLabel(c[cfgChatHistoryKey])}`);
  }
  const cfgPollStateKey = POLL_STATE_RETENTION_KEYS.find((k) => c[k] !== undefined);
  if (cfgPollStateKey !== undefined && c[cfgPollStateKey] !== null) {
    lines.push(`*Poll State Retention:* ${formatPollStateRetentionLabel(c[cfgPollStateKey])}`);
  }
  const cfgScoresKey = SCORES_RETENTION_KEYS.find((k) => c[k] !== undefined);
  if (cfgScoresKey !== undefined && c[cfgScoresKey] !== null) {
    lines.push(`*Scores Retention:* ${formatScoresRetentionLabel(c[cfgScoresKey])}`);
  }
  const cfgMaxLlmKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => c[k] !== undefined);
  if (cfgMaxLlmKey !== undefined) {
    lines.push(`*Max LLM Calls Per Day:* ${formatMaxLlmCallsPerDayLabel(c[cfgMaxLlmKey])}`);
  }
  const cfgMinKeepKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => c[k] !== undefined);
  if (cfgMinKeepKey !== undefined && c[cfgMinKeepKey] !== null) {
    lines.push(`*Min Players To Keep Court:* ${formatMinPlayersToKeepCourtLabel(c[cfgMinKeepKey])}`);
  }
  const cfgMinCourtsKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => c[k] !== undefined);
  if (cfgMinCourtsKey !== undefined && c[cfgMinCourtsKey] !== null) {
    lines.push(`*Min Courts To Keep:* ${formatMinCourtsToKeepLabel(c[cfgMinCourtsKey])}`);
  }

  if (c.inactivityPeriod !== undefined || c.inactivityPeriodWeeks !== undefined) {
    const weeks = c.inactivityPeriodWeeks || c.inactivityPeriod;
    lines.push(`*Inactivity Period:* ${weeks} week${weeks === 1 ? '' : 's'}`);
  }

  const qh = parseQuietHours(c.quietHours || c.quietHoursWindow) || parseQuietHours(DEFAULT_QUIET_HOURS);
  lines.push(`*Reminder Quiet Hours:* ${qh.display}`);
  const courtNameForWeather = c.courtConfig || c.court || null;
  const resolvedWeatherLocDisplay = (courtNameForWeather && typeof courtsConfig.findWeatherLocationByCourtName === 'function')
    ? courtsConfig.findWeatherLocationByCourtName(courtNameForWeather)
    : null;
  if (resolvedWeatherLocDisplay) {
    lines.push(`*Weather Location:* ${resolvedWeatherLocDisplay}`);
  }
  if (c.weatherAlerts !== undefined || c.weatherAlert !== undefined) {
    const enabled = parseBooleanOption(c.weatherAlerts !== undefined ? c.weatherAlerts : c.weatherAlert, true);
    lines.push(`*Weather Alerts:* ${enabled ? 'Enabled' : 'Disabled'}`);
  }

  return lines.join('\n');
}

/**
 * Formats all groups' configuration for display.
 */
function formatAllGroupsConfig() {
  const cfg = loadRawConfig();
  if (!cfg || !cfg.groups || Object.keys(cfg.groups).length === 0) {
    return '📋 No groups configured in groups.json.';
  }

  const sections = ['⚙️ *Configured WhatsApp Groups:*\n'];
  for (const [jid, gVal] of Object.entries(cfg.groups)) {
    sections.push(formatGroupConfig(jid, gVal));
    sections.push('---');
  }

  if (cfg.defaults) {
    sections.push('*Global Defaults:*');
    sections.push(`• Sport: ${cfg.defaults.sport || 'tennis'}`);
    sections.push(`• Court Booking Enabled: ${cfg.defaults.courtBookingEnabled ? 'Yes' : 'No'}`);
    const defProviderKey = RATING_PROVIDER_KEYS.find((k) => cfg.defaults[k] !== undefined);
    const parsedDefProvider = defProviderKey !== undefined ? parseRatingProvider(cfg.defaults[defProviderKey]) : undefined;
    const defTrEnabledRaw = cfg.defaults.tennisRecordEnabled !== undefined
      ? parseBooleanOption(cfg.defaults.tennisRecordEnabled, true)
      : undefined;
    const defProvider = typeof parsedDefProvider === 'string'
      ? parsedDefProvider
      : (defTrEnabledRaw === false ? 'none' : DEFAULT_RATING_PROVIDER);
    const defTrEnabled = defProvider !== 'none';
    sections.push(`• Rating Provider: ${formatRatingProviderLabel(defProvider)}`);
    sections.push(`• TennisRecord Enabled: ${defTrEnabled ? 'Yes' : 'No'}`);
    const defDefaultRatingKey = DEFAULT_RATING_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Default Rating: ${formatDefaultRatingLabel(defDefaultRatingKey !== undefined ? cfg.defaults[defDefaultRatingKey] : DEFAULT_PLAYER_RATING)}`);
    if (cfg.defaults.courtConfig) {
      sections.push(`• Court Config: ${cfg.defaults.courtConfig}`);
    }
    if (cfg.defaults.defaultBookingPlayers && cfg.defaults.defaultBookingPlayers.length > 0) {
      sections.push(`• Default Booking Players: ${cfg.defaults.defaultBookingPlayers.join(', ')}`);
    }
    if (cfg.defaults.preBookCourts) {
      sections.push(`• Pre-Book Courts (Auto): ${cfg.defaults.preBookCourts}`);
    }
    if (cfg.defaults.bookingStrategy) {
      sections.push(`• Booking Strategy: ${cfg.defaults.bookingStrategy}`);
    }
    if (cfg.defaults.bookingSchedule) {
      sections.push(`• Booking Schedule: ${typeof cfg.defaults.bookingSchedule === 'object' ? JSON.stringify(cfg.defaults.bookingSchedule) : cfg.defaults.bookingSchedule}`);
    }
    if (cfg.defaults.maxOptionsPerPoll !== undefined && cfg.defaults.maxOptionsPerPoll !== null) {
      sections.push(`• Max Options Per Poll: ${normalizeMaxOptionsPerPoll(cfg.defaults.maxOptionsPerPoll, DEFAULT_MAX_OPTIONS_PER_POLL)}`);
    }
    const defScoringKey = LEADERBOARD_SCORING_KEYS.find((k) => cfg.defaults[k] !== undefined);
    if (defScoringKey !== undefined && cfg.defaults[defScoringKey] !== null) {
      sections.push(`• Leaderboard Scoring: ${formatLeaderboardScoringLabel(cfg.defaults[defScoringKey])}`);
    }
    const defMinSetsKey = LEADERBOARD_MIN_SETS_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Leaderboard Min Sets: ${formatLeaderboardMinSetsLabel(defMinSetsKey !== undefined ? cfg.defaults[defMinSetsKey] : DEFAULT_LEADERBOARD_MIN_SETS)}`);
    const defDisplayNameStyleKey = DISPLAY_NAME_STYLE_KEYS.find((k) => cfg.defaults[k] !== undefined);
    if (defDisplayNameStyleKey !== undefined && cfg.defaults[defDisplayNameStyleKey] !== null) {
      sections.push(`• Display Name Style: ${formatDisplayNameStyleLabel(cfg.defaults[defDisplayNameStyleKey])}`);
    }
    const defGraceKey = RECURRING_POST_GRACE_KEYS.find((k) => cfg.defaults[k] !== undefined);
    if (defGraceKey !== undefined && cfg.defaults[defGraceKey] !== null) {
      sections.push(`• Recurring Poll Post Grace: ${formatRecurringPostGraceLabel(cfg.defaults[defGraceKey])}`);
    }
    const defPlayDurationKey = PLAY_DURATION_KEYS.find((k) => cfg.defaults[k] !== undefined);
    if (defPlayDurationKey !== undefined && cfg.defaults[defPlayDurationKey] !== null) {
      sections.push(`• Play Duration: ${formatPlayDurationLabel(cfg.defaults[defPlayDurationKey])}`);
    }
    const defChatHistoryKey = CHAT_HISTORY_RETENTION_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Chat History Retention: ${formatChatHistoryRetentionLabel(defChatHistoryKey !== undefined ? cfg.defaults[defChatHistoryKey] : DEFAULT_CHAT_HISTORY_RETENTION_DAYS)}`);
    const defPollStateKey = POLL_STATE_RETENTION_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Poll State Retention: ${formatPollStateRetentionLabel(defPollStateKey !== undefined ? cfg.defaults[defPollStateKey] : DEFAULT_POLL_STATE_RETENTION_DAYS)}`);
    const defScoresRetentionKey = SCORES_RETENTION_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Scores Retention: ${formatScoresRetentionLabel(defScoresRetentionKey !== undefined ? cfg.defaults[defScoresRetentionKey] : DEFAULT_SCORES_RETENTION_MONTHS)}`);
    const defMaxLlmKey = MAX_LLM_CALLS_PER_DAY_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Max LLM Calls Per Day: ${formatMaxLlmCallsPerDayLabel(defMaxLlmKey !== undefined ? cfg.defaults[defMaxLlmKey] : DEFAULT_MAX_LLM_CALLS_PER_DAY)}`);
    const defMinKeepKey = MIN_PLAYERS_TO_KEEP_COURT_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Min Players To Keep Court: ${formatMinPlayersToKeepCourtLabel(defMinKeepKey !== undefined ? cfg.defaults[defMinKeepKey] : DEFAULT_MIN_PLAYERS_TO_KEEP_COURT)}`);
    const defMinCourtsKey = MIN_COURTS_TO_KEEP_KEYS.find((k) => cfg.defaults[k] !== undefined);
    sections.push(`• Min Courts To Keep: ${formatMinCourtsToKeepLabel(defMinCourtsKey !== undefined ? cfg.defaults[defMinCourtsKey] : DEFAULT_MIN_COURTS_TO_KEEP)}`);
    const defNotifs = cfg.defaults.notifications;
    if (defNotifs && defNotifs.length > 0) {
      sections.push(`• Notifications: ${defNotifs.join(', ')}`);
    }
    const defClosedTitles = normalizeBookingTitlePatterns(
      cfg.defaults.clubClosedTitles ?? cfg.defaults.clubClosedBookingTitles ?? cfg.defaults.closedBookingTitles ?? cfg.defaults.clubClosedTitle
    );
    if (defClosedTitles.length > 0) {
      sections.push(`• Club Closed Booking Titles: ${defClosedTitles.join(', ')}`);
    }
    if (cfg.defaults.inactivityPeriod || cfg.defaults.inactivityPeriodWeeks) {
      const weeks = cfg.defaults.inactivityPeriodWeeks || cfg.defaults.inactivityPeriod;
      sections.push(`• Inactivity Period: ${weeks} week${weeks === 1 ? '' : 's'}`);
    }
    const defQh = parseQuietHours(cfg.defaults?.quietHours || cfg.defaults?.quietHoursWindow) || parseQuietHours(DEFAULT_QUIET_HOURS);
    sections.push(`• Reminder Quiet Hours: ${defQh.display}`);
  }

  return sections.join('\n');
}


/**
 * Resolves a group JID from a given JID, name, or alias.
 */
function getGroupJid(jidOrName) {
  const cfg = cachedConfig || loadRawConfig();
  return findConfigGroupKey(cfg, jidOrName);
}

/**
 * Pauses court bookings for a specific group or for all groups.
 * If target === 'all', pauses for all groups and sets defaults.courtBookingEnabled = false.
 * Returns { all: true, affected: [...] } or { all: false, jid, name }._
 */
function pauseCourtBookings(target = 'all') {
  const cfg = loadRawConfig();
  if (!cfg || !cfg.groups) throw new Error('No groups configuration found.');

  const cleanTarget = String(target || 'all').trim().toLowerCase();
  if (cleanTarget === 'all') {
    if (!cfg.defaults) cfg.defaults = {};
    cfg.defaults.courtBookingEnabled = false;
    const affected = [];
    for (const [key, gVal] of Object.entries(cfg.groups)) {
      gVal.courtBookingEnabled = false;
      affected.push({ jid: key, name: gVal.name || key });
    }
    saveRawConfig(cfg);
    return { all: true, affected };
  }

  const foundKey = findConfigGroupKey(cfg, target);
  if (!foundKey) return null;

  const group = cfg.groups[foundKey];
  group.courtBookingEnabled = false;
  saveRawConfig(cfg);
  return { all: false, jid: foundKey, name: group.name || foundKey };
}

/**
 * Resumes court bookings for a specific group or for all groups.
 * If target === 'all', resumes for all groups and sets defaults.courtBookingEnabled = true.
 * Returns { all: true, affected: [...] } or { all: false, jid, name }.
 */
function resumeCourtBookings(target = 'all') {
  const cfg = loadRawConfig();
  if (!cfg || !cfg.groups) throw new Error('No groups configuration found.');

  const cleanTarget = String(target || 'all').trim().toLowerCase();
  if (cleanTarget === 'all') {
    if (!cfg.defaults) cfg.defaults = {};
    cfg.defaults.courtBookingEnabled = true;
    const affected = [];
    for (const [key, gVal] of Object.entries(cfg.groups)) {
      gVal.courtBookingEnabled = true;
      affected.push({ jid: key, name: gVal.name || key });
    }
    saveRawConfig(cfg);
    return { all: true, affected };
  }

  const foundKey = findConfigGroupKey(cfg, target);
  if (!foundKey) return null;

  const group = cfg.groups[foundKey];
  group.courtBookingEnabled = true;
  saveRawConfig(cfg);
  return { all: false, jid: foundKey, name: group.name || foundKey };
}

module.exports = {
  loadRawConfig,
  reloadConfig,
  getWhitelistedGroups,
  hasWhitelist,
  isGroupWhitelisted,
  isGroupAllowed: isGroupWhitelisted,
  getGroupConfig,
  getCourtConfigName,
  getCourtConfig,
  isCourtBookingEnabled,
  DEFAULT_RATING_PROVIDER,
  VALID_RATING_PROVIDERS,
  RATING_PROVIDER_KEYS,
  parseRatingProvider,
  normalizeRatingProvider,
  formatRatingProviderLabel,
  formatInvalidRatingProviderError,
  getRatingProvider,
  isRatingLookupEnabled: isTennisRecordEnabled,
  isTennisRecordEnabled,
  DEFAULT_PLAYER_RATING,
  MIN_PLAYER_RATING,
  MAX_PLAYER_RATING,
  DEFAULT_RATING_KEYS,
  parseDefaultRating,
  normalizeDefaultRating,
  formatInvalidDefaultRatingError,
  formatDefaultRatingLabel,
  getDefaultRating,
  getDefaultBookingPlayers,
  getPreBookCourts,
  getMaxInitialPolls,
  getNotifications,
  getBookingNotifications,
  getTentativeBookingTitles,
  matchesTentativePattern,
  isTentativeBookingTitle,
  getClubClosedTitles,
  matchesClubClosedPattern: matchesTentativePattern,
  matchesTitlePattern: matchesTentativePattern,
  isClubClosedTitle,
  getBookingCourtPreference,
  getBookingStrategy,
  getBookingSchedule,
  resolveBookingDurationFromPlayDuration,
  getDefaultBookingDuration,
  getMaxOptionsPerPoll,
  DEFAULT_LEADERBOARD_SCORING,
  VALID_LEADERBOARD_SCORING_MODES,
  parseLeaderboardScoring,
  normalizeLeaderboardScoring,
  formatInvalidLeaderboardScoringError,
  formatLeaderboardScoringLabel,
  getLeaderboardScoringMode,
  DEFAULT_LEADERBOARD_MIN_SETS,
  MIN_LEADERBOARD_MIN_SETS,
  MAX_LEADERBOARD_MIN_SETS,
  LEADERBOARD_MIN_SETS_KEYS,
  parseLeaderboardMinSets,
  normalizeLeaderboardMinSets,
  formatInvalidLeaderboardMinSetsError,
  formatLeaderboardMinSetsLabel,
  getLeaderboardMinSets,
  DEFAULT_DISPLAY_NAME_STYLE,
  VALID_DISPLAY_NAME_STYLES,
  parseDisplayNameStyle,
  normalizeDisplayNameStyle,
  formatInvalidDisplayNameStyleError,
  formatDisplayNameStyleLabel,
  getDisplayNameStyle,
  DEFAULT_RECURRING_POST_GRACE_MINUTES,
  RECURRING_POST_GRACE_KEYS,
  parseRecurringPostGraceMinutes,
  normalizeRecurringPostGraceMinutes,
  formatInvalidRecurringPostGraceError,
  formatRecurringPostGraceLabel,
  getRecurringPostGraceMinutes,
  DEFAULT_PLAY_DURATION_MINUTES,
  MIN_PLAY_DURATION_MINUTES,
  MAX_PLAY_DURATION_MINUTES,
  PLAY_DURATION_KEYS,
  parsePlayDuration,
  normalizePlayDuration,
  formatInvalidPlayDurationError,
  formatPlayDurationLabel,
  getPlayDuration,
  getConfiguredPlayDuration,
  DEFAULT_CHAT_HISTORY_RETENTION_DAYS,
  MIN_CHAT_HISTORY_RETENTION_DAYS,
  MAX_CHAT_HISTORY_RETENTION_DAYS,
  CHAT_HISTORY_RETENTION_KEYS,
  parseChatHistoryRetentionDays,
  normalizeChatHistoryRetentionDays,
  formatInvalidChatHistoryRetentionError,
  formatChatHistoryRetentionLabel,
  getChatHistoryRetentionDays,
  DEFAULT_POLL_STATE_RETENTION_DAYS,
  MIN_POLL_STATE_RETENTION_DAYS,
  MAX_POLL_STATE_RETENTION_DAYS,
  POLL_STATE_RETENTION_KEYS,
  parsePollStateRetentionDays,
  normalizePollStateRetentionDays,
  formatInvalidPollStateRetentionError,
  formatPollStateRetentionLabel,
  getPollStateRetentionDays,
  DEFAULT_SCORES_RETENTION_MONTHS,
  MIN_SCORES_RETENTION_MONTHS,
  MAX_SCORES_RETENTION_MONTHS,
  SCORES_RETENTION_KEYS,
  parseScoresRetentionMonths,
  normalizeScoresRetentionMonths,
  formatInvalidScoresRetentionError,
  formatScoresRetentionLabel,
  getScoresRetentionMonths,
  DEFAULT_MAX_LLM_CALLS_PER_DAY,
  MIN_MAX_LLM_CALLS_PER_DAY,
  MAX_MAX_LLM_CALLS_PER_DAY,
  MAX_LLM_CALLS_PER_DAY_KEYS,
  parseMaxLlmCallsPerDay,
  normalizeMaxLlmCallsPerDay,
  formatInvalidMaxLlmCallsPerDayError,
  formatMaxLlmCallsPerDayLabel,
  getMaxLlmCallsPerDay,
  DEFAULT_MIN_PLAYERS_TO_KEEP_COURT,
  MIN_PLAYERS_TO_KEEP_COURT,
  MAX_PLAYERS_TO_KEEP_COURT,
  MIN_PLAYERS_TO_KEEP_COURT_KEYS,
  parseMinPlayersToKeepCourt,
  normalizeMinPlayersToKeepCourt,
  formatInvalidMinPlayersToKeepCourtError,
  formatMinPlayersToKeepCourtLabel,
  getMinPlayersToKeepCourt,
  DEFAULT_MIN_COURTS_TO_KEEP,
  MIN_COURTS_TO_KEEP,
  MAX_COURTS_TO_KEEP,
  MIN_COURTS_TO_KEEP_KEYS,
  parseMinCourtsToKeep,
  normalizeMinCourtsToKeep,
  formatInvalidMinCourtsToKeepError,
  formatMinCourtsToKeepLabel,
  getMinCourtsToKeep,
  getBookingScheduleParsed,
  parseBookingSchedule,
  normalizeBookingPlayerLists,
  getDirectCourtBookingAccounts,
  getSuperAdminAccounts,
  getSuperAdminLids,
  getSuperAdminJids,
  isSuperAdmin,
  saveRawConfig,
  addGroup,
  removeGroup,
  updateGroupConfig,
  formatGroupConfig,
  formatAllGroupsConfig,
  getGroupJid,
  pauseCourtBookings,
  resumeCourtBookings,
  getInactivityPeriodWeeks,
  getInactivePlayerPeriod,
  parseInactivityWeeks,
  DEFAULT_QUIET_HOURS,
  parseQuietHours,
  getQuietHours,
  isInQuietHours,
  isQuietHoursWakeUpWindow,
  getWeatherLocation,
  getWeatherLocationLabel,
  isWeatherAlertsEnabled,
  listConfiguredGroups
};
