try { require('dotenv').config(); } catch (e) {}
function sanitizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  try {
    return encodeURI(decodeURI(trimmed));
  } catch (e) {
    return encodeURI(trimmed);
  }
}

/**
 * Per-player skill ratings: used to balance doubles pairings when a poll fills,
 * and moved by recorded set scores.
 *
 * Ratings are keyed by WhatsApp LID (<id>@lid) in ratings.json.
 * Names, phone numbers, and aliases are maintained separately in names.json.
 *
 * A rating is a two-decimal number between MIN_RATING and MAX_RATING, starting
 * from TennisRecord.com (or INITIAL_RATING 3.0 if not found).
 */

const fs = require('fs');
const path = require('path');
const tennisRecord = require('./ratingProviders/tennisRecord');
const tennisDesk = require('./ratingProviders/tennisDesk');
const ratingPacer = require('./ratingProviders/ratingPacer');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const messageHistory = require('./messageHistory');
const { sendMessageAndRecord } = require('./botMessage');

const { DATA_DIR } = require('./paths');
const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');

const MIN_RATING = 2.5;
const MAX_RATING = 4.5;
const INITIAL_RATING = 3.0;

// An expected result moves each player by this much per game of the margin.
const RATING_STEP_PER_GAME = 0.01;

// An upset instead splits the pairing-rating gap, scaled by what fraction of
// this many games the margin was -- so a blowout upset transfers most of the
// gap and a tight one barely moves it.
const UPSET_GAME_SCALE = 12;

// The most a court's two pairing ratings should differ by. Matchup generation
// treats this as a target, not a hard rule: with a fixed group there isn't
// always a split that satisfies it.
const MAX_PAIR_RATING_GAP = 0.49;

// Refresh ratings bi-weekly (every 2 weeks / 14 days)
const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;
// Re-check players with no provider record (tennisRecord === false) once every 5 weeks (35 days)
const FIVE_WEEKS_MS = 5 * 7 * 24 * 60 * 60 * 1000;
// Spread background periodic refreshes across 6-hour ticks so sweeps never burst dozens of lookups at once
const DEFAULT_PERIODIC_REFRESH_BATCH_SIZE = 8;
const DEFAULT_PERIODIC_REFRESH_DELAY_MS = 2000;
const DEFAULT_SYNC_DELAY_MS = 1000;

// Store ratings internally at 3 decimal places (thousandths) so small tapered gains
// accumulate cleanly while visual displays round to 2 decimal places via formatRating().
const toThousandths = (rating) => Math.round(rating * 1000);
const fromThousandths = (thousandths) => thousandths / 1000;

const MIN_T = toThousandths(MIN_RATING);
const MAX_T = toThousandths(MAX_RATING);
const INITIAL_T = toThousandths(INITIAL_RATING);
const STEP_PER_GAME_T = toThousandths(RATING_STEP_PER_GAME);

const clampT = (t) => Math.min(MAX_T, Math.max(MIN_T, t));

// Tapered upward win-progression multipliers once a player reaches 4.000+ (applied per-player, wins only).
const HIGH_RATING_TAPER_TIERS = [
  { minRating: 4.35, minT: 4350, multiplier: 0.10 },
  { minRating: 4.20, minT: 4200, multiplier: 0.20 },
  { minRating: 4.00, minT: 4000, multiplier: 0.35 }
];

function getUpwardGainMultiplier(thousandths) {
  for (const tier of HIGH_RATING_TAPER_TIERS) {
    if (thousandths >= tier.minT) return tier.multiplier;
  }
  return 1;
}

const INVISIBLE_FORMAT_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function normalizeJidOrRaw(val) {
  if (typeof val !== 'string') return '';
  return val.replace(INVISIBLE_FORMAT_CHARS_RE, '').replace(/^@+/, '').replace(/:\d+@/, '@').trim();
}

function isWhatsAppJid(val) {
  const clean = normalizeJidOrRaw(val).toLowerCase();
  return clean.endsWith('@lid') || clean.endsWith('@s.whatsapp.net') || clean.endsWith('@g.us');
}

function isAtDigitsMention(val) {
  return typeof val === 'string' && /^@\d{6,}$/.test(val.replace(INVISIBLE_FORMAT_CHARS_RE, '').trim());
}

const NAMED_GROUP_KEY_SEP = '::';

function isNamedRatingKey(key) {
  return typeof key === 'string' && key.trim().length > 0 && !isWhatsAppJid(key) && !isAtDigitsMention(key);
}

function splitNamedRatingKey(key) {
  if (!isNamedRatingKey(key)) return { baseKey: keyFor(key), keyGroup: null };
  const idx = key.lastIndexOf(NAMED_GROUP_KEY_SEP);
  if (idx > 0) {
    const prefix = key.slice(0, idx);
    const suffix = key.slice(idx + NAMED_GROUP_KEY_SEP.length).trim();
    if (suffix) {
      const normalizedSuffix = suffix.endsWith('@g.us') ? suffix : (/^[\w-]+$/.test(suffix) ? `${suffix}@g.us` : null);
      if (normalizedSuffix && normalizedSuffix.endsWith('@g.us')) {
        return { baseKey: keyFor(prefix), keyGroup: normalizedSuffix };
      }
    }
  }
  return { baseKey: keyFor(key), keyGroup: null };
}

function normalizeRatingGroups(groups) {
  const list = Array.isArray(groups)
    ? groups
    : (groups && typeof groups === 'object' ? Object.keys(groups) : (typeof groups === 'string' ? [groups] : []));
  const out = [];
  const seen = new Set();
  for (const g of list) {
    const clean = (typeof g === 'string' && g.trim().endsWith('@g.us')) ? g.trim() : null;
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function getRatingEntryGroups(key, entry) {
  const groups = normalizeRatingGroups(entry?.groups);
  const { keyGroup } = splitNamedRatingKey(key);
  if (keyGroup && !groups.includes(keyGroup)) {
    groups.push(keyGroup);
  }
  return groups;
}

function addGroupToRatingEntry(entry, chatId) {
  if (!entry || typeof entry !== 'object') return false;
  const cleanGroup = scopedGroupChatId(chatId);
  if (!cleanGroup) return false;
  const existing = normalizeRatingGroups(entry.groups);
  if (!existing.includes(cleanGroup)) {
    existing.push(cleanGroup);
    entry.groups = existing;
    return true;
  }
  if (!Array.isArray(entry.groups)) {
    entry.groups = existing;
    return true;
  }
  return false;
}

/** Case-insensitive lookup key for a player's display name or alias. */
function keyFor(name) {
  return String(name || '').replace(INVISIBLE_FORMAT_CHARS_RE, '').trim().toLowerCase();
}

/** Formats a numeric rating to 2 decimal places by flooring the 3rd decimal digit. */
function formatRating(rating) {
  const num = Number(rating);
  if (!Number.isFinite(num)) return '0.00';
  const sign = num < 0 ? -1 : 1;
  const truncatedHundredths = Math.floor(toThousandths(Math.abs(num)) / 10);
  if (truncatedHundredths === 0) return '0.00';
  return ((sign * truncatedHundredths) / 100).toFixed(2);
}

/** Identifies generic placeholder player names (e.g. "Player 1", "Player 2", "Player (1234)"). */
function isPlaceholder(name) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return true;
  return (
    /^player(?:\s*\d+\*?|\s*\(\d+\))?$/i.test(trimmed) ||
    /^(?:someone|me|creator|tenbot|@tenbot|tbd|tba|unknown|\?+|_+)$/i.test(trimmed) ||
    trimmed === '24104010813588@lid' ||
    trimmed === '16693124812@s.whatsapp.net' ||
    trimmed === '24104010813588' ||
    trimmed === '16693124812'
  );
}

function emptyRatings() {
  return { players: {} };
}

function loadFromDisk() {
  if (!fs.existsSync(RATINGS_FILE)) return emptyRatings();
  try {
    const parsed = JSON.parse(fs.readFileSync(RATINGS_FILE, 'utf-8'));
    const players = parsed.players && typeof parsed.players === 'object' ? parsed.players : {};
    for (const [k, p] of Object.entries(players)) {
      if (
        isPlaceholder(k) ||
        (isNamedRatingKey(k) && isPlaceholder(splitNamedRatingKey(k).baseKey)) ||
        (p && typeof p.name === 'string' && isPlaceholder(p.name))
      ) {
        delete players[k];
      }
    }
    return { players };
  } catch (err) {
    console.error('⚠️ Failed to read ratings.json, starting fresh:', err.message);
    return emptyRatings();
  }
}

// In-memory ratings store loaded once on startup
let ratingsData = loadFromDisk();

function load() {
  return ratingsData;
}

function save(data = null) {
  if (data) {
    ratingsData = data;
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(RATINGS_FILE, JSON.stringify(ratingsData || emptyRatings(), null, 2));
  } catch (err) {
    console.error('⚠️ Failed to save ratings:', err.message);
  }
}

/**
 * Looks up a player's initial rating, profile URL, and location from TennisRecord.com.
 */

let botSockRef = null;

function setBotSocket(sock) {
  botSockRef = sock;
}

function getBotSocket() {
  return botSockRef;
}

const sentAlertsCache = new Set();

function clearAlertsCache() {
  sentAlertsCache.clear();
}

function getProviderDisplayName(providerOrUrl = null) {
  if (!providerOrUrl) return 'The Tennis Desk / TennisRecord';
  const raw = String(providerOrUrl).trim().toLowerCase();
  if (raw === 'thetennisdesk' || raw === 'tennisdesk' || raw === 'td' || raw === 'ttd' || raw.includes('thetennisdesk.com') || /\/p\/\d+/.test(raw)) {
    return 'The Tennis Desk';
  }
  if (raw === 'tennisrecord' || raw === 'tr' || raw.includes('tennisrecord.com')) {
    return 'TennisRecord';
  }
  if (raw === 'none') return 'Disabled';
  return 'The Tennis Desk / TennisRecord';
}

function inferProviderFromUrl(url) {
  if (!url || typeof url !== 'string') return null;
  if (/thetennisdesk\.com|\/p\/\d+/i.test(url)) return 'thetennisdesk';
  if (/tennisrecord\.com|profile\.aspx/i.test(url)) return 'tennisrecord';
  return null;
}

function formatSuperAdminAlert(playerName, reason, details = {}) {
  const fallbackDefault = (typeof details?.defaultRating === 'number' && Number.isFinite(details.defaultRating))
    ? details.defaultRating
    : getDefaultRating(details?.playerOrId || playerName, details?.chatId || null);
  const currentRatingNote = (details?.currentRating !== undefined && details?.currentRating !== null)
    ? `• Rating kept at current *${formatRating(details.currentRating)}*`
    : `• Rating set to default *${formatRating(fallbackDefault)}*`;
  const siteLabel = details?.providerLabel || (details?.provider ? getProviderDisplayName(details.provider) : 'The Tennis Desk / TennisRecord');
  const alertTitle = details?.provider === 'tennisrecord' ? 'TennisRecord Alert' : (details?.provider === 'thetennisdesk' ? 'The Tennis Desk Alert' : 'Rating Lookup Alert');

  switch (reason) {
    case "not_in_area": {
      const locStr = details?.locations?.length ? ` (found in: ${details.locations.join(", ")})` : "";
      return `⚠️ *${alertTitle}*: Player "*${playerName}*" was found on ${siteLabel}, but not within San Jose or nearby areas${locStr}.\n` +
        `${currentRatingNote}\n` +
        `• \`tennisRecord: false\` flag set (automatic updates paused)\n\n` +
        `To correct this, please update their full name or rating:\n` +
        `• \`!fullname ${playerName} = <Real Full Name>\`\n` +
        `• \`!setrating ${playerName} = <rating>\``;
    }
    case "multiple_in_san_jose": {
      const count = details?.sanJoseCount || details?.candidates?.length || 2;
      const candidateList = (details?.candidates || [])
        .map((c) => `  - ${c.pName} (${c.location || "San Jose, CA"})`)
        .join("\n");
      const listStr = candidateList ? `\n${candidateList}\n` : "";
      return `⚠️ *${alertTitle}*: Multiple players (${count}) with the name "*${playerName}*" were found in San Jose on ${siteLabel}.${listStr}\n` +
        `${currentRatingNote}\n` +
        `• \`tennisRecord: false\` flag set (automatic updates paused due to ambiguity)\n\n` +
        `To correct this, please update their full name or rating:\n` +
        `• \`!fullname ${playerName} = <Real Full Name>\`\n` +
        `• \`!setrating ${playerName} = <rating>\``;
    }
    case "not_found":
    default:
      return `⚠️ *${alertTitle}*: Profile not found on ${siteLabel} for player "*${playerName}*".\n` +
        `${currentRatingNote}\n` +
        `• \`tennisRecord: false\` flag set (automatic updates paused)\n\n` +
        `To correct this, please update their full name or rating:\n` +
        `• \`!fullname ${playerName} = <Real Full Name>\`\n` +
        `• \`!setrating ${playerName} = <rating>\``;
  }
}

async function sendSuperAdminAlert(playerName, reason, details = {}, explicitSock = null) {
  const cacheKey = `${String(playerName).toLowerCase()}:${reason}`;
  if (sentAlertsCache.has(cacheKey)) {
    console.log(`[ratings] Skipping duplicate superadmin alert for "${playerName}" (${reason}).`);
    return false;
  }

  const sock = explicitSock || botSockRef;
  const message = formatSuperAdminAlert(playerName, reason, details);
  console.warn(`[ratings] TennisRecord issue for "${playerName}" (${reason}): alerting superadmin.`);

  if (!sock) {
    console.warn(`[ratings] Socket not available to send superadmin alert for "${playerName}".`);
    return false;
  }

  const superAdminJids = groupsConfig.getSuperAdminJids();
  if (!superAdminJids || superAdminJids.length === 0) {
    console.warn("[ratings] No superadmin accounts configured in .env (SUPERADMIN_ACCOUNT).");
    return false;
  }

  let sent = false;
  for (const targetJid of superAdminJids) {
    try {
      await sendMessageAndRecord(sock, targetJid, { text: message });
      console.log(`[ratings] Sent TennisRecord alert for "${playerName}" to superadmin ${targetJid} (configured in .env)`);
      sent = true;
    } catch (err) {
      console.error(`[ratings] Failed to send alert to superadmin ${targetJid}:`, err.message);
    }
  }

  if (sent) {
    sentAlertsCache.add(cacheKey);
  }
  return sent;
}

/**
 * Determines whether TennisRecord rating fetches are enabled for a given group or player.
 * Checks global TennisRecord config first, then explicit group chatId, then the player's
 * group memberships in namesStore (enabled if ANY of their groups allows TennisRecord),
 * falling back to the global group default when no group membership is recorded.
 */
function getRatingProviderForPlayer(playerOrId = null, chatId = null) {
  const cleanChatId = (typeof chatId === 'string' && chatId.trim().endsWith('@g.us')) ? chatId.trim() : null;
  if (cleanChatId) {
    if (typeof groupsConfig.getRatingProvider === 'function') {
      return groupsConfig.getRatingProvider(cleanChatId);
    }
    return (typeof groupsConfig.isTennisRecordEnabled === 'function' && !groupsConfig.isTennisRecordEnabled(cleanChatId))
      ? 'none'
      : 'thetennisdesk';
  }
  if (playerOrId && typeof namesStore.getGroupsForPlayer === 'function') {
    const playerGroups = namesStore.getGroupsForPlayer(playerOrId);
    if (Array.isArray(playerGroups) && playerGroups.length > 0) {
      for (const gId of playerGroups) {
        const prov = typeof groupsConfig.getRatingProvider === 'function'
          ? groupsConfig.getRatingProvider(gId)
          : ((typeof groupsConfig.isTennisRecordEnabled === 'function' && !groupsConfig.isTennisRecordEnabled(gId)) ? 'none' : 'thetennisdesk');
        if (prov && prov !== 'none') return prov;
      }
      return 'none';
    }
  }
  if (typeof groupsConfig.getRatingProvider === 'function') {
    return groupsConfig.getRatingProvider(null);
  }
  return (typeof groupsConfig.isTennisRecordEnabled === 'function' && !groupsConfig.isTennisRecordEnabled(null))
    ? 'none'
    : 'thetennisdesk';
}

function isTennisRecordEnabledForPlayer(playerOrId = null, chatId = null) {
  const cleanChatId = (typeof chatId === 'string' && chatId.trim().endsWith('@g.us')) ? chatId.trim() : null;
  if (cleanChatId) {
    if (typeof groupsConfig.isTennisRecordEnabled === 'function' && !groupsConfig.isTennisRecordEnabled(cleanChatId)) {
      return false;
    }
    return getRatingProviderForPlayer(playerOrId, cleanChatId) !== 'none';
  }
  if (playerOrId && typeof namesStore.getGroupsForPlayer === 'function') {
    const playerGroups = namesStore.getGroupsForPlayer(playerOrId);
    if (Array.isArray(playerGroups) && playerGroups.length > 0) {
      return playerGroups.some((gId) => (
        (typeof groupsConfig.isTennisRecordEnabled === 'function' ? groupsConfig.isTennisRecordEnabled(gId) : true) &&
        getRatingProviderForPlayer(null, gId) !== 'none'
      ));
    }
  }
  if (typeof groupsConfig.isTennisRecordEnabled === 'function' && !groupsConfig.isTennisRecordEnabled(null)) {
    return false;
  }
  return getRatingProviderForPlayer(playerOrId, null) !== 'none';
}

/**
 * Resolves the default starting rating for an unrated player or group.
 * Checks explicit group chatId first, then player's group memberships in namesStore,
 * falling back to the global defaults.defaultRating or INITIAL_RATING (3.0).
 */
function getDefaultRating(playerOrId = null, chatId = null) {
  const cleanChatId = (typeof chatId === 'string' && chatId.trim()) ? chatId.trim() : null;
  if (cleanChatId && typeof groupsConfig.getDefaultRating === 'function') {
    const r = groupsConfig.getDefaultRating(cleanChatId);
    if (typeof r === 'number' && Number.isFinite(r)) {
      return fromThousandths(clampT(toThousandths(r)));
    }
  }
  if (playerOrId && typeof namesStore.getGroupsForPlayer === 'function' && typeof groupsConfig.getDefaultRating === 'function') {
    const playerGroups = namesStore.getGroupsForPlayer(playerOrId);
    if (Array.isArray(playerGroups) && playerGroups.length > 0) {
      const r = groupsConfig.getDefaultRating(playerGroups[0]);
      if (typeof r === 'number' && Number.isFinite(r)) {
        return fromThousandths(clampT(toThousandths(r)));
      }
    }
  }
  if (typeof groupsConfig.getDefaultRating === 'function') {
    const r = groupsConfig.getDefaultRating(null);
    if (typeof r === 'number' && Number.isFinite(r)) {
      return fromThousandths(clampT(toThousandths(r)));
    }
  }
  return INITIAL_RATING;
}

function getDefaultThousandths(playerOrId = null, chatId = null) {
  return clampT(toThousandths(getDefaultRating(playerOrId, chatId)));
}

function isPlayerInGroupForRefresh(key, targetChatId) {
  if (!targetChatId) return true;
  if (isNamedRatingKey(key)) {
    const entryGroups = getRatingEntryGroups(key, ratingsData?.players?.[key]);
    if (entryGroups.length > 0) return entryGroups.includes(targetChatId);
  }
  const playerGroups = typeof namesStore.getGroupsForPlayer === 'function'
    ? namesStore.getGroupsForPlayer(key)
    : [];
  if (Array.isArray(playerGroups) && playerGroups.includes(targetChatId)) {
    return true;
  }
  const groupMemberSet = typeof namesStore.getGroupMembers === 'function'
    ? namesStore.getGroupMembers(targetChatId)
    : null;
  if (groupMemberSet && groupMemberSet.size > 0) {
    const entry = typeof namesStore.getEntry === 'function' ? namesStore.getEntry(key) : null;
    const match = !entry && typeof namesStore.findIdByNameOrAlias === 'function'
      ? namesStore.findIdByNameOrAlias(key, null)
      : null;
    const effectiveEntry = entry || match?.entry || {};
    const effectiveId = entry?.id || match?.id || key;
    if (typeof namesStore.isEntryInGroup === 'function') {
      if (namesStore.isEntryInGroup(effectiveEntry, effectiveId, groupMemberSet)) return true;
    } else if (typeof namesStore.isMemberOfGroup === 'function') {
      if (namesStore.isMemberOfGroup(targetChatId, key, true)) return true;
    }
  }
  return false;
}

function scopedGroupChatId(chatId) {
  return (typeof chatId === 'string' && chatId.trim().endsWith('@g.us')) ? chatId.trim() : null;
}

function isRatingKeyAllowedInGroup(key, cleanGroup) {
  if (!cleanGroup || !key) return true;
  const hasEntry = typeof namesStore.getEntry === 'function' ? Boolean(namesStore.getEntry(key)) : false;
  if (isNamedRatingKey(key) && !hasEntry) {
    const entry = ratingsData?.players?.[key];
    const entryGroups = getRatingEntryGroups(key, entry);
    if (entryGroups.length > 0) {
      return entryGroups.includes(cleanGroup);
    }
  }
  if (!isWhatsAppJid(key) && !hasEntry) {
    if (typeof namesStore.hasGroupRoster === 'function' && namesStore.hasGroupRoster(cleanGroup)) {
      const globalMatches = typeof namesStore.findAllIdsByNameOrAlias === 'function'
        ? namesStore.findAllIdsByNameOrAlias(key, null)
        : [];
      if (Array.isArray(globalMatches) && globalMatches.length > 0) {
        return globalMatches.some((m) => (
          typeof namesStore.isEntryAllowedInChat === 'function'
            ? namesStore.isEntryAllowedInChat(m.entry, m.id, cleanGroup)
            : false
        ));
      }
    }
    return true;
  }
  if (typeof namesStore.isIdAllowedInChat === 'function') {
    return namesStore.isIdAllowedInChat(key, cleanGroup);
  }
  return true;
}

function isNamedEntryAllowedInGroup(key, entry, cleanGroup) {
  if (!cleanGroup) return true;
  const entryGroups = getRatingEntryGroups(key, entry);
  if (entryGroups.length > 0) {
    return entryGroups.includes(cleanGroup);
  }
  return isRatingKeyAllowedInGroup(key, cleanGroup);
}

function findAllNamedRatingMatches(rawKey, cleanGroup = null, customRatings = null) {
  if (!rawKey) return [];
  const players = (customRatings || ratingsData).players || {};
  const matches = [];
  for (const [k, p] of Object.entries(players)) {
    if (!isNamedRatingKey(k) || !p || typeof p !== 'object') continue;
    const { baseKey } = splitNamedRatingKey(k);
    const pNameKey = p.name ? keyFor(p.name) : null;
    if (baseKey === rawKey || pNameKey === rawKey) {
      matches.push({ key: k, entry: p, groups: getRatingEntryGroups(k, p) });
    }
  }
  if (!cleanGroup) return matches;

  const exactGroupMatches = matches.filter((m) => m.groups.includes(cleanGroup));
  if (exactGroupMatches.length > 0) return exactGroupMatches;

  return matches.filter((m) => m.groups.length === 0 && isRatingKeyAllowedInGroup(m.key, cleanGroup));
}

function findNamedRatingEntry(rawKey, cleanGroup = null, customRatings = null) {
  const matches = findAllNamedRatingMatches(rawKey, cleanGroup, customRatings);
  if (matches.length === 0) return null;
  const exactPlain = matches.find((m) => m.key === rawKey);
  const chosen = exactPlain || matches[0];
  return { key: chosen.key, entry: chosen.entry };
}

function makeNamedRatingKey(baseKey, cleanGroup = null, players = null) {
  if (!baseKey) return '';
  const store = players || ratingsData?.players || {};
  const existing = store[baseKey];
  if (!existing) return baseKey;
  if (cleanGroup) {
    const existingGroups = getRatingEntryGroups(baseKey, existing);
    if (existingGroups.length === 0 || existingGroups.includes(cleanGroup)) {
      return baseKey;
    }
    const groupSuffix = cleanGroup.replace(/@g\.us$/i, '');
    const scopedKey = `${baseKey}${NAMED_GROUP_KEY_SEP}${groupSuffix}`;
    if (!store[scopedKey] || getRatingEntryGroups(scopedKey, store[scopedKey]).includes(cleanGroup)) {
      return scopedKey;
    }
    let idx = 2;
    while (store[`${scopedKey}${NAMED_GROUP_KEY_SEP}${idx}`]) idx++;
    return `${scopedKey}${NAMED_GROUP_KEY_SEP}${idx}`;
  }
  return baseKey;
}

const TRANSIENT_FAILURE_REASONS = new Set(['browser_verification', 'rate_limited', 'fetch_error', 'unexpected_response']);

function isTransientLookupResult(trResult) {
  if (!trResult) return true;
  if (trResult.reason === 'disabled') return false;
  return Boolean(trResult.transient || TRANSIENT_FAILURE_REASONS.has(trResult.reason));
}

function buildLookupOrder(primaryProvider) {
  const norm = String(primaryProvider || 'thetennisdesk').trim().toLowerCase();
  if (norm === 'none') return [];
  if (norm === 'tennisrecord') return ['tennisrecord', 'thetennisdesk'];
  return ['thetennisdesk', 'tennisrecord'];
}

function isUrlForProvider(provider, profileUrl, storedProvider = null) {
  if (!profileUrl || typeof profileUrl !== 'string') return false;
  const inferred = inferProviderFromUrl(profileUrl);
  if (inferred) return inferred === provider;
  if (storedProvider) return storedProvider === provider;
  // Unrecognized test URLs (e.g. https://example.com/...): only pass to stored provider or TR fallback
  return provider === 'tennisrecord';
}

async function fetchSingleProviderRating(provider, playerName, profileUrl = null, options = {}) {
  const compatibleUrl = isUrlForProvider(provider, profileUrl, options.storedProvider) ? profileUrl : null;
  if (provider === 'thetennisdesk') {
    if (tennisDesk.config && !tennisDesk.config.isEnabled()) {
      return {
        success: false,
        tennisRecord: false,
        provider: 'thetennisdesk',
        disabled: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'disabled'
      };
    }
    return await tennisDesk.fetchTennisDeskRating(playerName, compatibleUrl, options);
  }
  if (provider === 'tennisrecord') {
    if (tennisRecord.config && !tennisRecord.config.isEnabled()) {
      return {
        success: false,
        tennisRecord: false,
        provider: 'tennisrecord',
        disabled: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'disabled'
      };
    }
    return await tennisRecord.fetchTennisRecordRating(playerName, compatibleUrl, options);
  }
  return null;
}

function areActiveProvidersInCooldown(primaryProvider = 'thetennisdesk') {
  const order = buildLookupOrder(primaryProvider);
  if (order.length === 0) return false;
  return order.every((prov) => {
    if (prov === 'thetennisdesk' && tennisDesk.config && !tennisDesk.config.isEnabled()) {
      return true;
    }
    if (prov === 'tennisrecord' && tennisRecord.config && !tennisRecord.config.isEnabled()) {
      return true;
    }
    return ratingPacer.getCooldownInfo(prov).inCooldown;
  });
}

async function lookupProviderWithFallback(playerName, profileUrl = null, options = {}) {
  const primaryProvider = options.provider || getRatingProviderForPlayer(options.playerOrId || playerName, options.chatId || null);
  const order = options.noFallback ? (primaryProvider === 'none' ? [] : [primaryProvider]) : buildLookupOrder(primaryProvider);

  if (order.length === 0) {
    return {
      result: {
        success: false,
        tennisRecord: false,
        disabled: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'disabled'
      },
      primaryProvider,
      resolvedProvider: null,
      transient: false,
      failureReason: 'disabled',
      failureDetails: null
    };
  }

  let primaryFailure = null;
  let lastFailure = null;
  let anyTransient = false;
  let allDisabled = true;

  for (let i = 0; i < order.length; i++) {
    const provider = order[i];
    const providerLabel = getProviderDisplayName(provider);
    let res = null;
    try {
      res = await fetchSingleProviderRating(provider, playerName, profileUrl, options);
    } catch (err) {
      console.error(`[ratings] ${providerLabel} error for "${playerName}":`, err.message);
      res = {
        success: false,
        tennisRecord: false,
        provider,
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'fetch_error',
        error: err.message
      };
    }

    if (res && res.tennisRecord !== false && res.profileUrl) {
      return {
        result: { ...res, provider: res.provider || provider },
        primaryProvider,
        resolvedProvider: res.provider || provider,
        transient: false,
        failureReason: null,
        failureDetails: null
      };
    }

    if (!res || !res.disabled) {
      allDisabled = false;
    }
    const resTransient = isTransientLookupResult(res);
    if (resTransient) anyTransient = true;

    const failInfo = {
      provider,
      reason: res?.reason || (resTransient ? 'fetch_error' : 'not_found'),
      details: res?.details || null,
      transient: resTransient,
      disabled: Boolean(res?.disabled)
    };
    if (i === 0) primaryFailure = failInfo;
    if (!failInfo.disabled) lastFailure = failInfo;

    if (i + 1 < order.length) {
      const nextProvider = order[i + 1];
      const nextDisabled =
        (nextProvider === 'thetennisdesk' && tennisDesk.config && !tennisDesk.config.isEnabled()) ||
        (nextProvider === 'tennisrecord' && tennisRecord.config && !tennisRecord.config.isEnabled());
      if (!nextDisabled) {
        console.log(`[ratings] Primary provider ${providerLabel} failed for "${playerName}" (${failInfo.reason}) -- falling back to ${getProviderDisplayName(nextProvider)}...`);
      }
    }
  }

  if (allDisabled) {
    return {
      result: { success: false, tennisRecord: false, disabled: true, rating: null, profileUrl: null, location: null, reason: 'disabled' },
      primaryProvider,
      resolvedProvider: null,
      transient: false,
      failureReason: 'disabled',
      failureDetails: null
    };
  }

  const chosenFailure = (primaryFailure && !primaryFailure.disabled ? primaryFailure : lastFailure) || primaryFailure;
  const finalReason = chosenFailure?.reason || (anyTransient ? 'fetch_error' : 'not_found');
  const finalDetails = {
    ...(chosenFailure?.details || {}),
    ...(chosenFailure?.provider ? { provider: chosenFailure.provider } : {}),
    ...(order.length > 1 && !anyTransient ? { providerLabel: 'The Tennis Desk / TennisRecord' } : {})
  };

  return {
    result: null,
    primaryProvider,
    resolvedProvider: null,
    transient: anyTransient,
    failureReason: finalReason,
    failureDetails: finalDetails
  };
}

async function lookupInitialPlayerRating(playerName, profileUrl = null, fallbackOrOptions = null) {
  let fallbackRating = INITIAL_RATING;
  let opts = {};
  if (typeof fallbackOrOptions === 'number' && Number.isFinite(fallbackOrOptions)) {
    fallbackRating = fromThousandths(clampT(toThousandths(fallbackOrOptions)));
  } else if (typeof fallbackOrOptions === 'string') {
    fallbackRating = getDefaultRating(playerName, fallbackOrOptions);
    opts = { chatId: fallbackOrOptions };
  } else if (fallbackOrOptions && typeof fallbackOrOptions === 'object') {
    opts = fallbackOrOptions;
    if (typeof fallbackOrOptions.fallbackRating === 'number' && Number.isFinite(fallbackOrOptions.fallbackRating)) {
      fallbackRating = fromThousandths(clampT(toThousandths(fallbackOrOptions.fallbackRating)));
    } else {
      fallbackRating = getDefaultRating(fallbackOrOptions.playerOrId || playerName, fallbackOrOptions.chatId || null);
    }
  } else {
    fallbackRating = getDefaultRating(playerName, null);
  }

  const primaryProvider = opts.provider || getRatingProviderForPlayer(opts.playerOrId || playerName, opts.chatId || null);
  if (primaryProvider === 'none') {
    return {
      rating: fallbackRating,
      ratingProvider: null,
      tennisRecord: false,
      tennisRecordUrl: null,
      tennisRecordLocation: null,
      failureReason: 'disabled',
      failureDetails: null,
      transient: false,
      skipped: true,
      hasNumericRating: false
    };
  }

  const primaryLabel = getProviderDisplayName(primaryProvider);
  console.log(`[ratings] Looking up rating for "${playerName}"${profileUrl ? ` (${profileUrl})` : ` on ${primaryLabel}`}...`);
  let initialVal = fallbackRating;
  let trProfileUrl = profileUrl ? sanitizeUrl(profileUrl) : null;
  let trLocation = null;
  let tennisRecordFlag = true;
  let ratingProvider = null;
  let failureReason = null;
  let failureDetails = null;
  let transient = false;
  let hasNumericRating = false;
  let dynamicRating = null;
  let dynamicRatingDate = null;
  let isDynamicRating = false;

  const outcome = await lookupProviderWithFallback(playerName, profileUrl, {
    ...opts,
    provider: primaryProvider
  });

  if (!outcome.result || outcome.result.tennisRecord === false || !outcome.result.profileUrl) {
    if (outcome.failureReason === 'disabled') {
      return {
        rating: fallbackRating,
        ratingProvider: null,
        tennisRecord: false,
        tennisRecordUrl: null,
        tennisRecordLocation: null,
        failureReason: 'disabled',
        failureDetails: null,
        transient: false,
        skipped: true,
        hasNumericRating: false
      };
    }
    const isTransient = Boolean(outcome.transient);
    transient = isTransient;
    tennisRecordFlag = isTransient ? true : false;
    initialVal = fallbackRating;
    trProfileUrl = isTransient && profileUrl ? sanitizeUrl(profileUrl) : null;
    trLocation = null;
    failureReason = outcome.failureReason || (isTransient ? 'fetch_error' : 'not_found');
    failureDetails = outcome.failureDetails || null;
    if (isTransient) {
      console.warn(`[ratings] Transient rating lookup error for "${playerName}" (${failureReason}): keeping tennisRecord=true and temporary default ${fallbackRating}`);
    } else {
      console.log(`[ratings] Rating lookup failed for "${playerName}" (${failureReason}): tennisRecord set to false, rating defaulted to ${fallbackRating}`);
    }
  } else {
    const res = outcome.result;
    tennisRecordFlag = true;
    ratingProvider = outcome.resolvedProvider || res.provider || primaryProvider;
    const resolvedLabel = getProviderDisplayName(ratingProvider);
    trProfileUrl = sanitizeUrl(res.profileUrl);
    trLocation = res.location || null;
    dynamicRating = res.dynamicRating ?? null;
    dynamicRatingDate = res.dynamicRatingDate || null;
    isDynamicRating = Boolean(res.isDynamicRating);
    if (res.rating !== null && res.rating >= MIN_RATING && res.rating <= MAX_RATING) {
      initialVal = res.rating;
      hasNumericRating = true;
      console.log(`[ratings] Initialized rating for "${playerName}" from ${resolvedLabel}: ${initialVal} (${trLocation || "San Jose"}) -> ${trProfileUrl}`);
    } else {
      initialVal = fallbackRating;
      console.log(`[ratings] ${resolvedLabel} profile found for "${playerName}" (${trLocation || "Unrated"}), defaulting rating to ${fallbackRating}`);
    }
  }

  return {
    rating: initialVal,
    ratingProvider,
    tennisRecord: tennisRecordFlag,
    tennisRecordUrl: trProfileUrl,
    tennisRecordLocation: trLocation,
    dynamicRating,
    dynamicRatingDate,
    isDynamicRating,
    failureReason,
    failureDetails,
    transient,
    hasNumericRating
  };
}

let inFlightSync = null;

/**
 * Ensures all players in names.json have corresponding rating entries in ratings.json.
 * For any newly added players, attempts to fetch their rating from TennisRecord.com.
 */
async function syncRatingsWithNames() {
  if (inFlightSync) return inFlightSync;

  inFlightSync = (async () => {
    try {
      const namesData = namesStore.load();
      let createdRatingsCount = 0;
      let removedCount = 0;

      for (const key of Object.keys(ratingsData.players || {})) {
        if (key.endsWith('@s.whatsapp.net') || /^@\d{6,}$/.test(key)) {
          const canonical = namesStore.resolveCanonicalId(key, namesData);
          if (canonical && canonical !== key && canonical.endsWith('@lid')) {
            if (!ratingsData.players[canonical]) {
              ratingsData.players[canonical] = ratingsData.players[key];
            }
            delete ratingsData.players[key];
            removedCount++;
            console.log(`[ratings] Migrated rating entry "${key}" -> "${canonical}"`);
          } else if (key.endsWith('@s.whatsapp.net') && canonical && canonical !== key && ratingsData.players[canonical]) {
            delete ratingsData.players[key];
            removedCount++;
            console.log(`[ratings] Removed stale phone-number rating entry "${key}"`);
          }
        }
      }

      const nowIso = new Date().toISOString();
      const missingEntries = [];
      for (const [lid, entry] of Object.entries(namesData)) {
        if (!entry || !entry.name || isPlaceholder(entry.name)) continue;
        if (!ratingsData.players[lid]) {
          if (!isTennisRecordEnabledForPlayer(lid)) {
            continue;
          }
          missingEntries.push([lid, entry]);
        }
      }

      for (let idx = 0; idx < missingEntries.length; idx++) {
        const [lid, entry] = missingEntries[idx];
        const searchName = entry.fullName || entry.name;
        const playerGroups = typeof namesStore.getGroupsForPlayer === 'function' ? namesStore.getGroupsForPlayer(lid) : [];
        const trGroupId = playerGroups.find((gId) => isTennisRecordEnabledForPlayer(null, gId)) || playerGroups[0] || null;
        const primaryProvider = getRatingProviderForPlayer(lid, trGroupId);

        if (areActiveProvidersInCooldown(primaryProvider)) {
          const fallbackVal = getDefaultRating(lid, trGroupId);
          ratingsData.players[lid] = {
            rating: fallbackVal,
            locallyModified: false,
            ratingProvider: null,
            tennisRecord: true,
            tennisRecordUrl: null,
            tennisRecordLocation: null,
            lastRefreshedAt: null,
            updatedAt: nowIso
          };
          createdRatingsCount++;
          continue;
        }

        const providerLabel = getProviderDisplayName(primaryProvider);
        console.log(`[ratings-sync] Player "${searchName}" (${lid}) has no rating record -- fetching initial rating from ${providerLabel}...`);
        const lookup = await lookupInitialPlayerRating(searchName, null, { playerOrId: lid, chatId: trGroupId });
        if (lookup.skipped) continue;
        ratingsData.players[lid] = {
          rating: lookup.rating,
          locallyModified: false,
          ...(lookup.ratingProvider ? { ratingProvider: lookup.ratingProvider } : {}),
          tennisRecord: lookup.tennisRecord,
          tennisRecordUrl: lookup.tennisRecordUrl,
          tennisRecordLocation: lookup.tennisRecordLocation,
          lastRefreshedAt: lookup.transient ? null : nowIso,
          updatedAt: nowIso
        };
        createdRatingsCount++;
        if (lookup.tennisRecord === false && !lookup.transient) {
          await sendSuperAdminAlert(searchName, lookup.failureReason, {
            ...(lookup.failureDetails || {}),
            defaultRating: lookup.rating,
            chatId: trGroupId,
            playerOrId: lid
          });
        } else if (lookup.transient) {
          console.warn(`[ratings-sync] Transient lookup error for "${searchName}" (${lookup.failureReason}) -- skipped false alert and queued for retry.`);
        }

        if (idx + 1 < missingEntries.length && DEFAULT_SYNC_DELAY_MS > 0 && ratingPacer.getProviderPacingConfig(primaryProvider).minGapMs > 0) {
          await ratingPacer.sleep(DEFAULT_SYNC_DELAY_MS);
        }
      }

      if (createdRatingsCount > 0 || removedCount > 0) {
        save();
        if (createdRatingsCount > 0) {
          console.log(`[ratings] Created ${createdRatingsCount} missing rating entry/entries for players in names.json.`);
        }
        if (removedCount > 0) {
          console.log(`[ratings] Removed ${removedCount} stale phone-number rating entry/entries.`);
        }
      }

      return { createdRatingsCount };
    } finally {
      inFlightSync = null;
    }
  })();

  return inFlightSync;
}

/**
 * Finds a player entry in ratings by LID, PN, display name, or alias.
 */
function findPlayer(idOrName, jid = null, customRatings = null, chatId = null) {
  if (!idOrName && !jid) return null;
  const currentData = customRatings || ratingsData;
  const players = currentData.players || {};
  const cleanGroup = scopedGroupChatId(chatId);

  const cleanJid = jid ? normalizeJidOrRaw(String(jid)) : null;
  const rawOrig = idOrName ? String(idOrName).replace(INVISIBLE_FORMAT_CHARS_RE, '').trim() : '';
  const raw = normalizeJidOrRaw(rawOrig);
  const rawKey = keyFor(rawOrig);
  const hasExplicitRef = Boolean(cleanJid || isWhatsAppJid(rawOrig) || isAtDigitsMention(rawOrig));

  // 1. Direct LID match or canonical ID lookup
  const canonicalLid = namesStore.resolveCanonicalId(cleanJid || raw);
  if (canonicalLid && players[canonicalLid]) {
    return { key: canonicalLid, entry: players[canonicalLid] };
  }
  if (/^\d{6,}$/.test(raw) && players[`${raw}@lid`]) {
    return { key: `${raw}@lid`, entry: players[`${raw}@lid`] };
  }
  if (cleanJid && players[cleanJid]) return { key: cleanJid, entry: players[cleanJid] };
  if (raw && players[raw] && (!isNamedRatingKey(raw) || isNamedEntryAllowedInGroup(raw, players[raw], cleanGroup))) {
    return { key: raw, entry: players[raw] };
  }
  if (rawOrig && players[rawOrig] && (!isNamedRatingKey(rawOrig) || isNamedEntryAllowedInGroup(rawOrig, players[rawOrig], cleanGroup))) {
    return { key: rawOrig, entry: players[rawOrig] };
  }

  // 2. Lookup in names.json by name, PN, or alias
  const lookupQuery = hasExplicitRef ? (cleanJid || rawOrig || raw) : (rawOrig || raw);
  const nameMatch = hasExplicitRef
    ? (namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup) ||
        (cleanGroup ? namesStore.findIdByNameOrAlias(lookupQuery, null) : null))
    : namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup);
  if (nameMatch && nameMatch.id) {
    const matchedId = nameMatch.id;
    if (players[matchedId]) return { key: matchedId, entry: players[matchedId] };
    if (nameMatch.entry?.pn && players[nameMatch.entry.pn]) {
      return { key: nameMatch.entry.pn, entry: players[nameMatch.entry.pn] };
    }
    if (isNamedRatingKey(matchedId)) {
      const namedTargetMatch = findNamedRatingEntry(keyFor(matchedId), cleanGroup, currentData);
      if (namedTargetMatch) return namedTargetMatch;
    }
  }

  // 3. Search through entries by namesStore
  if (!nameMatch) {
    for (const [key, p] of Object.entries(players)) {
      if (cleanGroup && !isRatingKeyAllowedInGroup(key, cleanGroup)) {
        continue;
      }
      const registeredName = namesStore.getName(key);
      if (registeredName && keyFor(registeredName) === rawKey) {
        return { key, entry: p };
      }
      const registeredAliases = namesStore.getAliases(key, cleanGroup);
      if (registeredAliases.some((a) => keyFor(a) === rawKey)) {
        return { key, entry: p };
      }
    }
  }

  // 4. Normalized key fallback
  if (rawKey) {
    const namedMatch = findNamedRatingEntry(rawKey, cleanGroup, currentData);
    if (namedMatch) return namedMatch;
  }

  return null;
}

/** A player's rating in thousandths, defaulting to the starting rating. */
function thousandthsFor(idOrName, jid = null, customRatings = null, chatId = null) {
  const match = findPlayer(idOrName, jid, customRatings, chatId);
  const stored = match && match.entry && toThousandths(match.entry.rating);
  return Number.isFinite(stored) ? clampT(stored) : getDefaultThousandths(jid || idOrName, chatId);
}

/**
 * Sets thousandths rating for a player, updating or creating their entry by LID.
 */
function setThousandths(idOrName, thousandths, extra = {}, customRatings = null, chatId = null) {
  const cleanExtraJid = extra.jid ? normalizeJidOrRaw(String(extra.jid)) : null;
  const cleanExtraLid = extra.lid ? normalizeJidOrRaw(String(extra.lid)) : null;
  const cleanGroup = scopedGroupChatId(extra?.chatId || extra?.remoteJid || chatId);
  const rawInput = idOrName ? String(idOrName).replace(INVISIBLE_FORMAT_CHARS_RE, '').trim() : '';
  const normInput = normalizeJidOrRaw(rawInput);
  const inputIsJid = isWhatsAppJid(rawInput);
  const inputIsMention = isAtDigitsMention(rawInput);
  const name = extra.name || (rawInput && !inputIsJid && !inputIsMention ? rawInput : null);
  if (name && isPlaceholder(name)) return;
  if (rawInput && isPlaceholder(rawInput)) return;
  if (cleanExtraLid && isPlaceholder(cleanExtraLid)) return;
  if (cleanExtraJid && isPlaceholder(cleanExtraJid)) return;

  const targetData = customRatings || ratingsData;
  if (!targetData.players) targetData.players = {};

  const cleanJid = cleanExtraJid || (inputIsJid ? normInput : (inputIsMention ? `${normInput}@lid` : null));
  const hasExplicitRef = Boolean(cleanExtraLid || cleanJid);
  const lookupQuery = hasExplicitRef ? (cleanExtraLid || cleanJid || rawInput) : (rawInput || name);
  const nameMatch = hasExplicitRef
    ? (namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup) ||
        (cleanGroup ? namesStore.findIdByNameOrAlias(lookupQuery, null) : null))
    : namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup);
  const cleanLid = cleanExtraLid || (nameMatch && nameMatch.id?.endsWith('@lid') ? nameMatch.id : null) || (cleanJid ? namesStore.resolveCanonicalId(cleanJid) : null) || (normInput.endsWith('@lid') ? normInput : null);
  const match = findPlayer(rawInput || normInput, cleanLid || cleanJid, targetData, cleanGroup);
  const newRating = fromThousandths(clampT(thousandths));
  const now = new Date().toISOString();

  let primaryKey = cleanLid || (match ? match.key : (nameMatch ? nameMatch.id : (cleanJid || keyFor(name || rawInput))));
  if (!match && isNamedRatingKey(primaryKey)) {
    primaryKey = makeNamedRatingKey(keyFor(name || rawInput || primaryKey), cleanGroup, targetData.players);
  }

  if (match) {
    match.entry.rating = newRating;
    match.entry.updatedAt = now;
    if (extra.locallyModified !== undefined) {
      match.entry.locallyModified = extra.locallyModified;
      if (extra.locallyModified) {
        match.entry.locallyModifiedAt = extra.locallyModifiedAt || now;
      } else if (extra.locallyModified === false) {
        match.entry.locallyModifiedAt = null;
      }
    }
    if (extra.ratingProvider !== undefined) {
      if (extra.ratingProvider === null) delete match.entry.ratingProvider;
      else match.entry.ratingProvider = extra.ratingProvider;
    }
    if (extra.tennisRecord !== undefined) match.entry.tennisRecord = extra.tennisRecord;
    if (extra.tennisRecordUrl !== undefined) match.entry.tennisRecordUrl = sanitizeUrl(extra.tennisRecordUrl);
    if (extra.tennisRecordLocation !== undefined) match.entry.tennisRecordLocation = extra.tennisRecordLocation;
    if (extra.lastRefreshedAt !== undefined) match.entry.lastRefreshedAt = extra.lastRefreshedAt;
    if (cleanGroup && isNamedRatingKey(match.key)) {
      addGroupToRatingEntry(match.entry, cleanGroup);
    }
    if (!match.entry.name && isNamedRatingKey(match.key) && name && !isPlaceholder(name)) {
      match.entry.name = name;
    }
  } else {
    const isNamed = isNamedRatingKey(primaryKey);
    const initialGroups = normalizeRatingGroups(extra.groups || (cleanGroup ? [cleanGroup] : []));
    targetData.players[primaryKey] = {
      ...(isNamed && name && !isPlaceholder(name) ? { name } : {}),
      ...(isNamed && initialGroups.length > 0 ? { groups: initialGroups } : {}),
      rating: newRating,
      locallyModified: extra.locallyModified || false,
      ...(extra.locallyModified ? { locallyModifiedAt: extra.locallyModifiedAt || now } : {}),
      ...(extra.ratingProvider ? { ratingProvider: extra.ratingProvider } : {}),
      tennisRecord: extra.tennisRecord !== undefined ? extra.tennisRecord : true,
      tennisRecordUrl: sanitizeUrl(extra.tennisRecordUrl),
      tennisRecordLocation: extra.tennisRecordLocation || null,
      lastRefreshedAt: extra.lastRefreshedAt !== undefined ? extra.lastRefreshedAt : now,
      updatedAt: now
    };
  }
}

/** A player's current rating. Unrated players start at the group's defaultRating (or INITIAL_RATING). */
function getRating(nameOrJid, jid = null, chatId = null) {
  return fromThousandths(thousandthsFor(nameOrJid, jid, null, chatId));
}

/**
 * Explicitly sets or changes a player's rating.
 * Clamps rating between MIN_RATING and MAX_RATING.
 */
function setRating(nameOrJid, rating, extra = {}) {
  if (!nameOrJid || isPlaceholder(nameOrJid)) return null;
  const num = parseFloat(rating);
  if (!Number.isFinite(num)) return null;
  const clamped = fromThousandths(clampT(toThousandths(num)));
  setThousandths(nameOrJid, toThousandths(clamped), { locallyModified: true, ...extra });
  save();
  return clamped;
}

/**
 * Ratings for specific player ids, keyed by the id exactly as given, so callers
 * with their own ids (matchup generation) don't need to know how names are
 * normalised in here.
 */
function getRatingMap(namesOrJids, chatId = null) {
  return new Map(namesOrJids.map((idOrName) => [idOrName, fromThousandths(thousandthsFor(idOrName, null, null, chatId))]));
}

/**
 * Writes the starting rating for any of these players we haven't rated yet.
 * Queries TennisRecord to find their estimated or NTRP rating and saves their
 * unique TennisRecord profile URL and location.
 */
async function ensureRated(players, jidMapOrOptions = new Map(), options = {}) {
  let jidMap = new Map();
  let opts = (options && typeof options === 'object') ? options : {};
  if (jidMapOrOptions instanceof Map) {
    jidMap = jidMapOrOptions;
  } else if (jidMapOrOptions && typeof jidMapOrOptions === 'object') {
    opts = { ...jidMapOrOptions, ...opts };
  }
  const chatId = opts.chatId || opts.remoteJid || null;
  if (chatId && typeof chatId === 'string' && chatId.trim().endsWith('@g.us') && !isTennisRecordEnabledForPlayer(null, chatId)) {
    console.log(`[ratings] Skipping TennisRecord lookup for group ${chatId.trim()} (tennisRecordEnabled is false).`);
    return 0;
  }

  const playerList = Array.isArray(players) ? players : [players];

  const missing = [];
  for (const item of playerList) {
    const name = typeof item === 'object' && item !== null ? item.name : item;
    const jid = (typeof item === 'object' && item !== null ? item.jid : null) || (jidMap instanceof Map ? jidMap.get(name) : null);
    const lid = (typeof item === 'object' && item !== null ? item.lid : null) || (jid ? namesStore.resolveCanonicalId(jid) : null);
    const pn = (typeof item === 'object' && item !== null ? item.pn : null) || (jid && jid.endsWith('@s.whatsapp.net') ? jid : null);

    if (!name || isPlaceholder(name)) continue;
    const match = findPlayer(name, lid || jid, null, chatId);
    if (!match) {
      if (!isTennisRecordEnabledForPlayer(lid || jid || name, chatId)) {
        continue;
      }
      missing.push({ name, jid, lid, pn });
    }
  }

  if (missing.length === 0) return 0;

  console.log(`[ratings] Ensuring rated: ${missing.length} unrated player(s) (${missing.map((m) => m.name).join(', ')}) -- fetching ratings...`);

  for (const { name, jid, lid, pn } of missing) {
    const playerId = lid || jid || name;
    const primaryProvider = getRatingProviderForPlayer(playerId, chatId);
    if (areActiveProvidersInCooldown(primaryProvider)) {
      const existingCheck = findPlayer(name, lid || jid, null, chatId);
      if (!existingCheck) {
        setThousandths(playerId, getDefaultThousandths(playerId, chatId), {
          name,
          jid,
          lid,
          pn,
          chatId,
          locallyModified: false,
          ratingProvider: null,
          tennisRecord: true,
          tennisRecordUrl: null,
          tennisRecordLocation: null,
          lastRefreshedAt: null
        });
        save();
      }
      continue;
    }

    const fullName = namesStore.getFullName(playerId);
    const searchName = (fullName && !isPlaceholder(fullName)) ? fullName : name;
    const lookup = await lookupInitialPlayerRating(searchName, null, { playerOrId: playerId, chatId });

    const existing = findPlayer(name, lid || jid, null, chatId);
    if (!existing) {
      const now = new Date().toISOString();
      setThousandths(playerId, toThousandths(lookup.rating), {
        name,
        jid,
        lid,
        pn,
        chatId,
        locallyModified: false,
        ratingProvider: lookup.ratingProvider || null,
        tennisRecord: lookup.tennisRecord,
        tennisRecordUrl: lookup.tennisRecordUrl,
        tennisRecordLocation: lookup.tennisRecordLocation,
        lastRefreshedAt: lookup.transient ? null : now
      });
      save();
      if (lookup.tennisRecord === false && !lookup.transient) {
        await sendSuperAdminAlert(searchName, lookup.failureReason, {
          ...(lookup.failureDetails || {}),
          defaultRating: lookup.rating,
          chatId,
          playerOrId: playerId
        });
      } else if (lookup.transient) {
        console.warn(`[ratings] Transient rating error for "${searchName}" (${lookup.failureReason}) -- skipped false alert and queued for retry.`);
      }
    }
  }
  return missing.length;
}

/**
 * Periodically refreshes player ratings from TennisRecord once every 2 weeks (14 days).
 * If a player's rating was modified locally, the local rating is replaced by the fetched
 * TennisRecord Estimated Dynamic Rating ONLY if both:
 *   1) the dynamic rating is strictly higher than the locally updated rating, AND
 *   2) the dynamic rating update date is strictly newer than the locally updated date.
 * Otherwise, the local rating prevails.
 * If the rating was not locally modified, the refreshed TennisRecord rating is applied directly.
 */
async function refreshPeriodicRatings({ force = false, delayMs, maxPlayers, includePaused = false, chatId = null } = {}) {
  const targetChatId = (typeof chatId === 'string' && chatId.trim().endsWith('@g.us')) ? chatId.trim() : null;
  if (targetChatId && !isTennisRecordEnabledForPlayer(null, targetChatId)) {
    console.log(`[ratings-refresh] Skipping rating sweep for group ${targetChatId}: external rating lookups disabled for this group.`);
    return { checkedCount: 0, updatedCount: 0 };
  }

  const now = Date.now();
  const getRefreshIntervalMsForProvider = (providerId) => {
    if (providerId === 'thetennisdesk') {
      return tennisDesk.config && typeof tennisDesk.config.getRefreshIntervalMs === 'function'
        ? tennisDesk.config.getRefreshIntervalMs()
        : TWO_WEEKS_MS;
    }
    return tennisRecord.config ? tennisRecord.config.getRefreshIntervalMs() : TWO_WEEKS_MS;
  };
  const getNotFoundRefreshIntervalMsForProvider = (providerId) => {
    if (providerId === 'thetennisdesk') {
      return tennisDesk.config && typeof tennisDesk.config.getNotFoundRefreshIntervalMs === 'function'
        ? tennisDesk.config.getNotFoundRefreshIntervalMs()
        : FIVE_WEEKS_MS;
    }
    return tennisRecord.config && typeof tennisRecord.config.getNotFoundRefreshIntervalMs === 'function'
      ? tennisRecord.config.getNotFoundRefreshIntervalMs()
      : FIVE_WEEKS_MS;
  };
  const effectiveDelayMs = delayMs !== undefined
    ? Math.max(0, Number(delayMs) || 0)
    : DEFAULT_PERIODIC_REFRESH_DELAY_MS;
  const batchLimit = (Number.isInteger(maxPlayers) && maxPlayers > 0)
    ? maxPlayers
    : (force ? Infinity : DEFAULT_PERIODIC_REFRESH_BATCH_SIZE);

  console.log(`[ratings-refresh] Starting periodic rating sweep (force: ${force}, includePaused: ${includePaused}${targetChatId ? `, chatId: ${targetChatId}` : ''}${Number.isFinite(batchLimit) ? `, maxPlayers: ${batchLimit}` : ''})...`);
  let updatedCount = 0;
  let checkedCount = 0;
  let skippedPausedCount = 0;

  const players = Object.entries(ratingsData.players || {});
  const dueQueue = [];

  for (const [key, p] of players) {
    if (targetChatId && !isPlayerInGroupForRefresh(key, targetChatId)) {
      continue;
    }

    if (!isTennisRecordEnabledForPlayer(key, targetChatId)) {
      continue;
    }

    const playerName = namesStore.getFullName(key) || namesStore.getName(key);
    if (!playerName || isPlaceholder(playerName)) continue;

    const rawLastTime = p.lastRefreshedAt ? new Date(p.lastRefreshedAt).getTime() : 0;
    const lastTime = Number.isFinite(rawLastTime) ? rawLastTime : 0;
    const isPaused = p.tennisRecord === false;
    const playerPrimaryProvider = getRatingProviderForPlayer(key, targetChatId);
    const refreshIntervalMs = isPaused
      ? getNotFoundRefreshIntervalMsForProvider(playerPrimaryProvider)
      : getRefreshIntervalMsForProvider(playerPrimaryProvider);

    // Players with tennisRecord: false (no record found / paused) are skipped on explicit
    // !refreshratings unless includePaused (--all) is passed, and automatically re-checked
    // during background sweeps (force === false) using the provider's notFoundRefreshIntervalDays (default 35d).
    if (isPaused && !includePaused) {
      if (force || (lastTime && (now - lastTime < refreshIntervalMs))) {
        skippedPausedCount++;
        continue;
      }
    }

    const isDue = force || !lastTime || (now - lastTime >= refreshIntervalMs);
    if (!isDue) continue;

    dueQueue.push({ key, p, playerName, lastTime: Number.isFinite(lastTime) ? lastTime : 0, refreshIntervalMs });
  }

  // Spread oldest-refreshed (and never-refreshed transient retries) first
  dueQueue.sort((a, b) => a.lastTime - b.lastTime || a.playerName.localeCompare(b.playerName));
  const batch = Number.isFinite(batchLimit) ? dueQueue.slice(0, batchLimit) : dueQueue;

  for (let i = 0; i < batch.length; i++) {
    const { key, p, playerName, refreshIntervalMs: itemIntervalMs } = batch[i];
    const primaryProvider = getRatingProviderForPlayer(key, targetChatId);
    if (areActiveProvidersInCooldown(primaryProvider)) {
      console.warn(`[ratings-refresh] Stopping periodic sweep early: active rating providers are in cooldown (${batch.length - i} due player(s) deferred).`);
      break;
    }

    checkedCount++;
    const wasPaused = p.tennisRecord === false;
    const intervalDays = Math.round((itemIntervalMs || FIVE_WEEKS_MS) / (24 * 60 * 60 * 1000));
    console.log(`[ratings-refresh] Fetching updated rating for "${playerName}" (provider: ${primaryProvider}, last refreshed: ${p.lastRefreshedAt || 'never'}${wasPaused ? `, ${intervalDays}-day unfound recheck` : ''})...`);
    try {
      const storedProvider = p.ratingProvider || inferProviderFromUrl(p.tennisRecordUrl);
      const outcome = await lookupProviderWithFallback(playerName, p.tennisRecordUrl, {
        playerOrId: key,
        chatId: targetChatId,
        provider: primaryProvider,
        storedProvider
      });
      const trResult = outcome.result;
      const isoNow = new Date().toISOString();

      if (outcome.failureReason === 'disabled') {
        checkedCount--;
        continue;
      }

      if (!trResult || trResult.tennisRecord === false || !trResult.profileUrl) {
        if (outcome.transient) {
          console.warn(`[ratings-refresh] Transient rating error for "${playerName}" (${outcome.failureReason || 'fetch_error'}) -- keeping existing rating ${p.rating} and tennisRecord=${p.tennisRecord}.`);
        } else {
          p.lastRefreshedAt = isoNow;
          if (p.locallyModified && !p.locallyModifiedAt && p.updatedAt) {
            p.locallyModifiedAt = p.updatedAt;
          }
          p.tennisRecord = false;
          if (!wasPaused) {
            p.updatedAt = isoNow;
          }
          save();
          if (!wasPaused) {
            await sendSuperAdminAlert(playerName, outcome.failureReason || "not_found", {
              ...(outcome.failureDetails || {}),
              currentRating: p.rating,
              chatId: targetChatId,
              playerOrId: key
            });
          }
        }
      } else {
        p.lastRefreshedAt = isoNow;
        p.tennisRecord = true;
        if (outcome.resolvedProvider || trResult.provider) {
          p.ratingProvider = outcome.resolvedProvider || trResult.provider;
        }
        if (trResult.profileUrl) p.tennisRecordUrl = trResult.profileUrl;
        if (trResult.location) p.tennisRecordLocation = trResult.location;

        if (trResult.rating !== null && trResult.rating >= MIN_RATING && trResult.rating <= MAX_RATING) {
          const oldRating = p.rating;
          const trRating = trResult.rating;
          const dynamicRatingDateKey = tennisRecord.parseTennisRecordDateKey
            ? tennisRecord.parseTennisRecordDateKey(trResult.dynamicRatingDate)
            : null;
          const dynamicRating = (trResult.dynamicRating !== undefined)
            ? trResult.dynamicRating
            : (trResult.isDynamicRating === false ? null : (dynamicRatingDateKey ? trRating : null));

          if (dynamicRatingDateKey) {
            p.tennisRecordRatingDate = dynamicRatingDateKey;
          }

          let targetRating = oldRating;
          if (!p.locallyModified) {
            targetRating = trRating;
          } else {
            const localUpdatedKey = tennisRecord.parseTennisRecordDateKey
              ? tennisRecord.parseTennisRecordDateKey(p.locallyModifiedAt || p.updatedAt)
              : null;
            if (dynamicRating !== null && dynamicRating > oldRating && dynamicRatingDateKey && localUpdatedKey && dynamicRatingDateKey > localUpdatedKey) {
              targetRating = dynamicRating;
            }
          }

          if (oldRating !== targetRating) {
            p.rating = targetRating;
            p.updatedAt = isoNow;
            if (p.locallyModified) {
              p.locallyModifiedAt = isoNow;
            }
            const note = p.locallyModified
              ? ` (locally modified; dynamic ${targetRating} [${dynamicRatingDateKey}] newer & higher than local ${oldRating})`
              : '';
            console.log(`[ratings-refresh] Updated rating for "${playerName}": ${oldRating} -> ${targetRating}${note}`);
            updatedCount++;
          }
        }

        save();
      }
    } catch (err) {
      console.error(`[ratings-refresh] Error refreshing rating for "${playerName}":`, err.message);
    }

    if (effectiveDelayMs > 0 && i + 1 < batch.length) {
      await ratingPacer.sleep(effectiveDelayMs);
    }
  }

  if (checkedCount > 0) {
    console.log(`[ratings-refresh] Completed rating sweep: ${checkedCount} checked, ${updatedCount} updated${dueQueue.length > batch.length ? `, ${dueQueue.length - batch.length} deferred to next sweep` : ''}.`);
  }

  return {
    checkedCount,
    updatedCount,
    ...(dueQueue.length > batch.length ? { deferredCount: dueQueue.length - batch.length } : {}),
    ...(skippedPausedCount > 0 ? { skippedPausedCount } : {})
  };
}

/** Every rated player, strongest first. */
function getAllRatings(chatId = null) {
  const { players } = ratingsData;
  const cleanGroup = scopedGroupChatId(chatId);
  return Object.entries(players || {})
    .map(([key, p]) => {
      if (isPlaceholder(key)) return null;
      if (cleanGroup && !isRatingKeyAllowedInGroup(key, cleanGroup)) return null;
      const isNamed = isNamedRatingKey(key);
      const entryGroups = isNamed ? getRatingEntryGroups(key, p) : [];
      const name = (typeof namesStore.getDisplayName === 'function'
        ? namesStore.getDisplayName(key, cleanGroup)
        : namesStore.getName(key)) || p?.name || (isNamed ? splitNamedRatingKey(key).baseKey : key);
      if (!name || isPlaceholder(name)) return null;
      const inferredProvider = p.ratingProvider || inferProviderFromUrl(p.tennisRecordUrl);
      return {
        id: key,
        name,
        rating: fromThousandths(clampT(toThousandths(p.rating))),
        locallyModified: Boolean(p.locallyModified),
        ratingProvider: inferredProvider || null,
        tennisRecordUrl: p.tennisRecordUrl || null,
        tennisRecordLocation: p.tennisRecordLocation || null,
        lastRefreshedAt: p.lastRefreshedAt || null,
        ...(isNamed && entryGroups.length > 0 ? { groups: entryGroups } : {})
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));
}

/** Sum of a side's ratings -- one player for singles, two for doubles. */
function pairRating(names, ratingMap, chatIdOrFallback = null) {
  const fallback = (typeof chatIdOrFallback === 'number' && Number.isFinite(chatIdOrFallback))
    ? chatIdOrFallback
    : getDefaultRating(null, chatIdOrFallback);
  return fromThousandths(
    names.reduce((sum, name) => sum + toThousandths(ratingMap.get(name) ?? fallback), 0)
  );
}

/**
 * Applies one set's score. Both the movement and who moves depend on the
 * pairing ratings going into that set.
 */
function applySet(sideA, sideB, gamesA, gamesB, chatId = null) {
  const margin = Math.abs(gamesA - gamesB);
  if (margin === 0 || Math.max(gamesA, gamesB) < 4) return null; // tied or incomplete set (<4 games): nothing to award

  const sum = (side) => side.reduce((total, name) => total + thousandthsFor(name, null, null, chatId), 0);
  const ratingA = sum(sideA);
  const ratingB = sum(sideB);

  const winners = gamesA > gamesB ? sideA : sideB;
  const losers = gamesA > gamesB ? sideB : sideA;
  const winnerRating = gamesA > gamesB ? ratingA : ratingB;
  const loserRating = gamesA > gamesB ? ratingB : ratingA;

  const upset = winnerRating < loserRating;
  let baseMoveT;

  if (upset) {
    const gapT = loserRating - winnerRating;
    const fraction = Math.min(1, margin / UPSET_GAME_SCALE);
    baseMoveT = Math.max(1, Math.round((gapT / 20) * fraction)) * 10;
  } else {
    baseMoveT = margin * STEP_PER_GAME_T;
  }

  for (const name of winners) {
    const t = thousandthsFor(name, null, null, chatId);
    const multiplier = getUpwardGainMultiplier(t);
    const gainT = multiplier < 1
      ? Math.max(1, Math.round(baseMoveT * multiplier))
      : baseMoveT;
    setThousandths(name, t + gainT, { locallyModified: true, chatId });
  }
  for (const name of losers) {
    const t = thousandthsFor(name, null, null, chatId);
    setThousandths(name, t - baseMoveT, { locallyModified: true, chatId });
  }

  return {
    winners,
    losers,
    upset,
    gamesA,
    gamesB,
    margin,
    move: fromThousandths(baseMoveT)
  };
}

/**
 * Applies a full match (one or more sets) to player ratings and saves the
 * changes. Returns a description of what moved.
 */
function resolveChangePlayerInfo(raw, displayNames = null, chatId = null) {
  const cleanRaw = raw ? String(raw).replace(INVISIBLE_FORMAT_CHARS_RE, '').trim() : '';
  const normRaw = normalizeJidOrRaw(cleanRaw);
  const cleanGroup = scopedGroupChatId(chatId);
  let canonicalId = null;

  if (isWhatsAppJid(cleanRaw)) {
    const resolved = namesStore.resolveCanonicalId(normRaw);
    canonicalId = resolved || normRaw;
  } else if (isAtDigitsMention(cleanRaw)) {
    const match = namesStore.findIdByNameOrAlias(cleanRaw, cleanGroup) ||
      (cleanGroup ? namesStore.findIdByNameOrAlias(cleanRaw, null) : null);
    canonicalId = match?.id || `${normRaw}@lid`;
  } else {
    const match = namesStore.findIdByNameOrAlias(cleanRaw, cleanGroup);
    if (match?.id && isWhatsAppJid(match.id)) {
      canonicalId = namesStore.resolveCanonicalId(match.id) || match.id;
    }
  }

  let displayName = null;
  if (displayNames instanceof Map) {
    displayName = displayNames.get(cleanRaw) || (canonicalId ? displayNames.get(canonicalId) : null) || null;
  } else if (displayNames && typeof displayNames === 'object') {
    displayName = displayNames[cleanRaw] || (canonicalId ? displayNames[canonicalId] : null) || null;
  }
  if (!displayName) {
    const lookupKey = canonicalId || normRaw || cleanRaw;
    displayName = (typeof namesStore.getDisplayName === 'function' ? namesStore.getDisplayName(lookupKey, cleanGroup) : namesStore.getName(lookupKey)) ||
      ((isWhatsAppJid(cleanRaw) || isAtDigitsMention(cleanRaw))
        ? (namesStore.findIdByNameOrAlias(cleanRaw, cleanGroup) || (cleanGroup ? namesStore.findIdByNameOrAlias(cleanRaw, null) : null))?.entry?.name
        : namesStore.findIdByNameOrAlias(cleanRaw, cleanGroup)?.entry?.name) ||
      null;
  }
  if (!displayName) {
    if (isWhatsAppJid(cleanRaw) || isAtDigitsMention(cleanRaw)) {
      const digits = (normRaw || cleanRaw).split('@')[0].replace(/\D/g, '');
      displayName = digits.length >= 4 ? `Player (${digits.slice(-4)})` : (digits ? `Player (${digits})` : cleanRaw);
    } else {
      displayName = cleanRaw;
    }
  }

  return { raw: cleanRaw, id: canonicalId, name: displayName };
}

function applyResult(winners, losers, sets, chatId = null, options = {}) {
  const allNames = [...winners, ...losers];
  const before = new Map(allNames.map((n) => [n, fromThousandths(thousandthsFor(n, null, null, chatId))]));
  const displayNames = options?.displayNames || null;

  const appliedSets = [];
  for (const [gamesA, gamesB] of sets) {
    const res = applySet(winners, losers, gamesA, gamesB, chatId);
    if (res) appliedSets.push(res);
  }

  save();

  const after = new Map(allNames.map((n) => [n, fromThousandths(thousandthsFor(n, null, null, chatId))]));
  const changes = allNames.map((raw) => {
    const from = before.get(raw);
    const to = after.get(raw);
    const delta = fromThousandths(toThousandths(to) - toThousandths(from));
    const info = resolveChangePlayerInfo(raw, displayNames, chatId);
    return {
      ...(info.id ? { id: info.id } : {}),
      name: info.name,
      delta,
      from,
      to
    };
  });

  return { sets: appliedSets, changes };
}
/**
 * Reverts rating changes produced by a previous applyResult call.
 * Accepts { id?, name, delta }.
 */
function revertResult(changes, chatId = null) {
  if (!Array.isArray(changes) || changes.length === 0) return;
  for (const c of changes) {
    const target = c?.id || c?.name;
    if (!target || typeof c.delta !== "number" || c.delta === 0) continue;
    const deltaT = toThousandths(c.delta);
    if (deltaT === 0) continue;
    const currentT = thousandthsFor(target, c?.id || null, null, chatId);
    setThousandths(target, clampT(currentT - deltaT), {
      locallyModified: true,
      chatId,
      ...(c?.id && isWhatsAppJid(c.id) && c.id.endsWith('@lid') ? { lid: c.id } : {}),
      ...(c?.name && !isWhatsAppJid(c.name) && !isAtDigitsMention(c.name) ? { name: c.name } : {})
    });
  }
  save();
}

function getRatingEntryPriority(entry) {
  if (!entry || typeof entry !== 'object') return -1;
  if (entry.locallyModified) return 3;
  if (entry.tennisRecordUrl && entry.tennisRecord !== false) return 2;
  if (entry.tennisRecord !== false) return 1;
  return 0;
}

/**
 * Associates any existing unmapped named rating entry matching candidateNames (e.g. a newly set full name or alias)
 * with the player's canonical ID in ratings.json, respecting group scope and resolving conflicts by keeping
 * manually/match-modified or TennisRecord-verified ratings over unedited defaults.
 */
function associateNamedRatingForPlayer(playerOrId, candidateNames = [], options = {}) {
  if (!playerOrId && !options.lid && !options.jid) return null;
  const rawList = Array.isArray(candidateNames) ? candidateNames : [candidateNames];
  const rawChatId = options.chatId || options.remoteJid || null;
  const isGroupScope = options.scope === 'group';
  const cleanGroup = options.scope === 'global'
    ? (scopedGroupChatId(options.groupId) || scopedGroupChatId(rawChatId))
    : scopedGroupChatId(rawChatId);

  const cleanExtraLid = options.lid ? normalizeJidOrRaw(String(options.lid)) : null;
  const cleanExtraJid = options.jid ? normalizeJidOrRaw(String(options.jid)) : null;
  const rawInput = playerOrId ? String(playerOrId).replace(INVISIBLE_FORMAT_CHARS_RE, '').trim() : '';
  const normInput = normalizeJidOrRaw(rawInput);

  if (
    (rawInput && isPlaceholder(rawInput)) ||
    (cleanExtraLid && isPlaceholder(cleanExtraLid)) ||
    (cleanExtraJid && isPlaceholder(cleanExtraJid))
  ) {
    return null;
  }

  const cleanJid = cleanExtraJid || (isWhatsAppJid(rawInput) ? normInput : (isAtDigitsMention(rawInput) ? `${normInput}@lid` : null));
  const hasExplicitRef = Boolean(cleanExtraLid || cleanJid);
  const lookupQuery = hasExplicitRef ? (cleanExtraLid || cleanJid || rawInput) : rawInput;
  const nameMatch = lookupQuery
    ? (hasExplicitRef
        ? (namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup) || (cleanGroup ? namesStore.findIdByNameOrAlias(lookupQuery, null) : null))
        : namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup))
    : null;

  const cleanLid =
    (cleanExtraLid && cleanExtraLid.endsWith('@lid') ? cleanExtraLid : null) ||
    (nameMatch && nameMatch.id?.endsWith('@lid') ? nameMatch.id : null) ||
    (cleanJid ? (() => {
      const c = namesStore.resolveCanonicalId(cleanJid);
      return c && c.endsWith('@lid') ? c : null;
    })() : null) ||
    (normInput.endsWith('@lid') ? normInput : null);

  const canonicalId = cleanLid ||
    (cleanJid ? namesStore.resolveCanonicalId(cleanJid) : null) ||
    (nameMatch ? nameMatch.id : null) ||
    (rawInput || null);
  if (!canonicalId || isPlaceholder(canonicalId)) return null;

  if (!ratingsData.players) ratingsData.players = {};
  const players = ratingsData.players;
  const isCanonicalWaJid = isWhatsAppJid(canonicalId);
  let targetKey = canonicalId;
  if (!isCanonicalWaJid) {
    const existingNonJidMatch = findPlayer(canonicalId, null, ratingsData, cleanGroup);
    targetKey = existingNonJidMatch ? existingNonJidMatch.key : makeNamedRatingKey(keyFor(canonicalId), cleanGroup, players);
  }
  if (!targetKey || isPlaceholder(targetKey)) return null;

  const candidates = [];
  const seenKeys = new Set();
  for (const rawCand of rawList) {
    const clean = typeof rawCand === 'string' ? rawCand.replace(INVISIBLE_FORMAT_CHARS_RE, '').trim() : '';
    const k = keyFor(clean);
    if (!clean || !k || isPlaceholder(clean) || isWhatsAppJid(clean) || isAtDigitsMention(clean) || seenKeys.has(k)) {
      continue;
    }
    seenKeys.add(k);
    candidates.push({ raw: clean, key: k });
  }
  if (candidates.length === 0) return null;

  const playerGroups = typeof namesStore.getGroupsForPlayer === 'function'
    ? namesStore.getGroupsForPlayer(canonicalId)
    : [];

  let matched = null;
  for (const cand of candidates) {
    let matches = findAllNamedRatingMatches(cand.key, cleanGroup, ratingsData);
    if (matches.length === 0 && !isGroupScope && options.scope === 'global' && cleanGroup) {
      matches = findAllNamedRatingMatches(cand.key, null, ratingsData);
      if (matches.length > 0 && playerGroups.length > 0) {
        matches = matches.filter((m) => m.groups.length === 0 || m.groups.some((g) => playerGroups.includes(g)));
      }
    }
    if (matches.length === 0) continue;
    if (!cleanGroup && matches.length > 1 && playerGroups.length > 0) {
      const scopedByPlayerGroups = matches.filter((m) => m.groups.some((g) => playerGroups.includes(g)));
      if (scopedByPlayerGroups.length > 0) matches = scopedByPlayerGroups;
    }
    if (cleanGroup || matches.length === 1) {
      const nonSelf = matches.filter((m) => m.key !== targetKey);
      if (nonSelf.length === 0) continue;
      const exact = nonSelf.find((m) => m.key === cand.key);
      matched = exact || nonSelf[0];
      break;
    }
  }
  if (!matched || matched.key === targetKey) return null;

  const namedKey = matched.key;
  const namedEntry = matched.entry;
  const existingTargetEntry = players[targetKey] || null;
  const now = new Date().toISOString();

  const removeOrUnscopeNamedKey = () => {
    const entryGroups = getRatingEntryGroups(namedKey, namedEntry);
    const { keyGroup } = splitNamedRatingKey(namedKey);
    if (cleanGroup && keyGroup !== cleanGroup && entryGroups.length > 1 && entryGroups.includes(cleanGroup)) {
      namedEntry.groups = entryGroups.filter((g) => g !== cleanGroup);
    } else {
      delete players[namedKey];
    }
  };

  if (!existingTargetEntry) {
    const cloned = {
      ...namedEntry,
      updatedAt: now
    };
    if (isCanonicalWaJid) {
      delete cloned.groups;
      delete cloned.name;
    } else {
      if (!cloned.name && nameMatch?.entry?.name) cloned.name = nameMatch.entry.name;
      if (cleanGroup) addGroupToRatingEntry(cloned, cleanGroup);
    }
    players[targetKey] = cloned;
    removeOrUnscopeNamedKey();
    save();
    console.log(`[ratings] Associated named rating entry "${namedKey}" -> "${targetKey}" (rating ${cloned.rating}).`);
    return {
      migrated: true,
      adopted: true,
      fromKey: namedKey,
      toKey: targetKey,
      previousRating: namedEntry.rating,
      rating: cloned.rating,
      locallyModified: Boolean(cloned.locallyModified),
      tennisRecord: cloned.tennisRecord,
      tennisRecordUrl: cloned.tennisRecordUrl || null,
      tennisRecordLocation: cloned.tennisRecordLocation || null
    };
  }

  const existingPrio = getRatingEntryPriority(existingTargetEntry);
  const namedPrio = getRatingEntryPriority(namedEntry);
  let adopted = false;

  if (namedPrio > existingPrio) {
    const preservedTrUrl = (!namedEntry.tennisRecordUrl && namedEntry.tennisRecord !== false && existingTargetEntry.tennisRecordUrl)
      ? existingTargetEntry.tennisRecordUrl
      : null;
    const preservedTrLoc = preservedTrUrl ? (existingTargetEntry.tennisRecordLocation || null) : null;
    const merged = {
      ...namedEntry,
      ...(preservedTrUrl ? { tennisRecordUrl: preservedTrUrl, tennisRecordLocation: preservedTrLoc } : {}),
      updatedAt: now
    };
    if (isCanonicalWaJid) {
      delete merged.groups;
      delete merged.name;
    } else {
      if (!merged.name && existingTargetEntry.name) merged.name = existingTargetEntry.name;
      for (const g of normalizeRatingGroups(existingTargetEntry.groups)) {
        addGroupToRatingEntry(merged, g);
      }
      if (cleanGroup) addGroupToRatingEntry(merged, cleanGroup);
    }
    players[targetKey] = merged;
    adopted = true;
    console.log(`[ratings] Adopted stronger named rating entry "${namedKey}" (${namedEntry.rating}) over "${targetKey}" (${existingTargetEntry.rating}).`);
  } else {
    if (!existingTargetEntry.tennisRecordUrl && existingTargetEntry.tennisRecord !== false && namedEntry.tennisRecordUrl && namedEntry.tennisRecord !== false) {
      existingTargetEntry.tennisRecordUrl = namedEntry.tennisRecordUrl;
      if (namedEntry.tennisRecordLocation) existingTargetEntry.tennisRecordLocation = namedEntry.tennisRecordLocation;
      existingTargetEntry.updatedAt = now;
    }
    console.log(`[ratings] Removed duplicate named rating entry "${namedKey}" after associating with "${targetKey}" (kept ${existingTargetEntry.rating}).`);
  }

  removeOrUnscopeNamedKey();
  save();

  const finalEntry = players[targetKey];
  return {
    migrated: adopted,
    adopted,
    replacedExisting: adopted,
    cleanedDuplicateKey: namedKey,
    fromKey: namedKey,
    toKey: targetKey,
    previousRating: existingTargetEntry.rating,
    rating: finalEntry.rating,
    locallyModified: Boolean(finalEntry.locallyModified),
    tennisRecord: finalEntry.tennisRecord,
    tennisRecordUrl: finalEntry.tennisRecordUrl || null,
    tennisRecordLocation: finalEntry.tennisRecordLocation || null
  };
}


/**
 * Updates a player's rating by looking up their initial rating from TennisRecord using their new full name.
 */
async function updateRatingFromFullName(playerOrId, fullName, extra = {}) {
  if (!fullName || isPlaceholder(fullName)) return null;
  const trChatId = extra.chatId || extra.remoteJid || null;
  const cleanGroup = scopedGroupChatId(trChatId);
  const cleanJid = extra.jid || (playerOrId && playerOrId.includes("@") ? playerOrId : null);
  const hasExplicitRef = Boolean(extra.lid || cleanJid || (playerOrId && (isWhatsAppJid(playerOrId) || isAtDigitsMention(playerOrId))));
  const lookupQuery = hasExplicitRef ? (extra.lid || cleanJid || playerOrId) : (playerOrId || fullName);
  const nameMatch = hasExplicitRef
    ? (namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup) || (cleanGroup ? namesStore.findIdByNameOrAlias(lookupQuery, null) : null))
    : namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup);
  const cleanLid = extra.lid || (nameMatch && nameMatch.id?.endsWith("@lid") ? nameMatch.id : null) || (cleanJid ? namesStore.resolveCanonicalId(cleanJid) : null) || (playerOrId?.includes("@lid") ? playerOrId : null);

  const ratingAssociation = associateNamedRatingForPlayer(cleanLid || cleanJid || playerOrId, [fullName], {
    chatId: trChatId,
    jid: cleanJid,
    lid: cleanLid
  });

  if (!isTennisRecordEnabledForPlayer(cleanLid || cleanJid || playerOrId, trChatId)) {
    console.log(`[ratings] Skipping TennisRecord lookup for "${fullName}" (TennisRecord disabled${trChatId ? ` for group ${trChatId}` : ''}).`);
    return {
      skipped: true,
      reason: 'disabled',
      ...(ratingAssociation ? { ratingAssociation } : {})
    };
  }

  const preLookupMatch = findPlayer(playerOrId, cleanLid || cleanJid, null, cleanGroup);
  if (ratingAssociation?.adopted && preLookupMatch?.entry && (preLookupMatch.entry.tennisRecord === false || preLookupMatch.entry.tennisRecordUrl)) {
    console.log(`[ratings] Preserving associated rating entry (${preLookupMatch.entry.rating}) for "${fullName}" without TennisRecord overwrite (tennisRecord=${preLookupMatch.entry.tennisRecord}, url=${preLookupMatch.entry.tennisRecordUrl || 'none'}).`);
    return {
      rating: preLookupMatch.entry.rating,
      tennisRecord: preLookupMatch.entry.tennisRecord,
      tennisRecordUrl: preLookupMatch.entry.tennisRecordUrl || null,
      tennisRecordLocation: preLookupMatch.entry.tennisRecordLocation || null,
      preservedExistingRating: true,
      ratingAssociation
    };
  }

  console.log(`[ratings] Updating rating for "${playerOrId}" with full name "${fullName}" -- fetching from TennisRecord...`);
  // Clear any existing alert cache for this name so superadmin receives new status if needed
  sentAlertsCache.delete(`${String(fullName).toLowerCase()}:not_found`);
  sentAlertsCache.delete(`${String(fullName).toLowerCase()}:not_in_area`);
  sentAlertsCache.delete(`${String(fullName).toLowerCase()}:multiple_in_san_jose`);

  const lookup = await lookupInitialPlayerRating(fullName, null, {
    playerOrId: cleanLid || cleanJid || playerOrId,
    chatId: trChatId,
    ...(ratingAssociation?.adopted && preLookupMatch?.entry ? { fallbackRating: preLookupMatch.entry.rating } : {})
  });
  const match = findPlayer(playerOrId, cleanLid || cleanJid, null, cleanGroup);

  let primaryKey = cleanLid || (match ? match.key : (nameMatch ? nameMatch.id : (cleanJid || keyFor(playerOrId || fullName))));
  if (!match && isNamedRatingKey(primaryKey)) {
    primaryKey = makeNamedRatingKey(keyFor(playerOrId || fullName), cleanGroup, ratingsData.players);
  }
  const now = new Date().toISOString();

  if (lookup.transient && match) {
    match.entry.lastRefreshedAt = null;
    match.entry.updatedAt = now;
    save();
    console.warn(`[ratings] Transient TennisRecord error for "${fullName}" (${lookup.failureReason}) -- kept existing rating ${match.entry.rating} and tennisRecord=${match.entry.tennisRecord}.`);
    return {
      rating: match.entry.rating,
      tennisRecord: match.entry.tennisRecord,
      tennisRecordUrl: match.entry.tennisRecordUrl || null,
      tennisRecordLocation: match.entry.tennisRecordLocation || null,
      failureReason: lookup.failureReason,
      transient: true,
      ...(ratingAssociation?.adopted ? { keptMigratedRating: true } : {}),
      ...(ratingAssociation ? { ratingAssociation } : {})
    };
  }

  if (ratingAssociation?.adopted && match) {
    if (lookup.hasNumericRating) {
      match.entry.rating = lookup.rating;
      match.entry.locallyModified = false;
      match.entry.locallyModifiedAt = null;
      if (lookup.ratingProvider) match.entry.ratingProvider = lookup.ratingProvider;
      match.entry.tennisRecord = true;
      match.entry.tennisRecordUrl = lookup.tennisRecordUrl;
      match.entry.tennisRecordLocation = lookup.tennisRecordLocation;
      match.entry.lastRefreshedAt = now;
      match.entry.updatedAt = now;
      if (cleanGroup && isNamedRatingKey(match.key)) {
        addGroupToRatingEntry(match.entry, cleanGroup);
      }
      save();
      return {
        rating: match.entry.rating,
        ratingProvider: match.entry.ratingProvider || lookup.ratingProvider || null,
        tennisRecord: true,
        tennisRecordUrl: match.entry.tennisRecordUrl,
        tennisRecordLocation: match.entry.tennisRecordLocation,
        failureReason: lookup.failureReason,
        snappedToTennisRecord: true,
        ratingAssociation
      };
    }

    if (lookup.tennisRecord === false) {
      match.entry.tennisRecord = false;
      match.entry.tennisRecordUrl = null;
      match.entry.tennisRecordLocation = null;
      match.entry.lastRefreshedAt = now;
      match.entry.updatedAt = now;
      if (cleanGroup && isNamedRatingKey(match.key)) {
        addGroupToRatingEntry(match.entry, cleanGroup);
      }
      save();
      await sendSuperAdminAlert(fullName, lookup.failureReason, {
        ...(lookup.failureDetails || {}),
        currentRating: match.entry.rating,
        chatId: trChatId,
        playerOrId: cleanLid || cleanJid || playerOrId
      }, extra.sock);
      return {
        rating: match.entry.rating,
        tennisRecord: false,
        tennisRecordUrl: null,
        tennisRecordLocation: null,
        failureReason: lookup.failureReason,
        keptMigratedRating: true,
        ratingAssociation
      };
    }

    if (lookup.ratingProvider) match.entry.ratingProvider = lookup.ratingProvider;
    match.entry.tennisRecord = true;
    match.entry.tennisRecordUrl = lookup.tennisRecordUrl;
    match.entry.tennisRecordLocation = lookup.tennisRecordLocation;
    match.entry.lastRefreshedAt = now;
    match.entry.updatedAt = now;
    if (cleanGroup && isNamedRatingKey(match.key)) {
      addGroupToRatingEntry(match.entry, cleanGroup);
    }
    save();
    return {
      rating: match.entry.rating,
      ratingProvider: match.entry.ratingProvider || lookup.ratingProvider || null,
      tennisRecord: true,
      tennisRecordUrl: match.entry.tennisRecordUrl,
      tennisRecordLocation: match.entry.tennisRecordLocation,
      failureReason: lookup.failureReason,
      keptMigratedRating: true,
      ratingAssociation
    };
  }

  if (match) {
    match.entry.rating = lookup.rating;
    match.entry.locallyModified = false;
    match.entry.locallyModifiedAt = null;
    if (lookup.ratingProvider) match.entry.ratingProvider = lookup.ratingProvider;
    else if (lookup.tennisRecord === false) delete match.entry.ratingProvider;
    match.entry.tennisRecord = lookup.tennisRecord;
    match.entry.tennisRecordUrl = lookup.tennisRecordUrl;
    match.entry.tennisRecordLocation = lookup.tennisRecordLocation;
    match.entry.lastRefreshedAt = lookup.transient ? null : now;
    match.entry.updatedAt = now;
    if (cleanGroup && isNamedRatingKey(match.key)) {
      addGroupToRatingEntry(match.entry, cleanGroup);
    }
  } else {
    const isNamed = isNamedRatingKey(primaryKey);
    const displayNameVal = isPlaceholder(playerOrId) ? fullName : playerOrId;
    ratingsData.players[primaryKey] = {
      ...(isNamed && displayNameVal && !isPlaceholder(displayNameVal) ? { name: displayNameVal } : {}),
      ...(isNamed && cleanGroup ? { groups: [cleanGroup] } : {}),
      rating: lookup.rating,
      locallyModified: false,
      ...(lookup.ratingProvider ? { ratingProvider: lookup.ratingProvider } : {}),
      tennisRecord: lookup.tennisRecord,
      tennisRecordUrl: lookup.tennisRecordUrl,
      tennisRecordLocation: lookup.tennisRecordLocation,
      lastRefreshedAt: lookup.transient ? null : now,
      updatedAt: now
    };
  }
  save();

  if (lookup.tennisRecord === false && !lookup.transient) {
    await sendSuperAdminAlert(fullName, lookup.failureReason, {
      ...(lookup.failureDetails || {}),
      defaultRating: lookup.rating,
      chatId: trChatId,
      playerOrId: cleanLid || cleanJid || playerOrId
    }, extra.sock);
  }

  return {
    rating: lookup.rating,
    ratingProvider: lookup.ratingProvider || null,
    tennisRecord: lookup.tennisRecord,
    tennisRecordUrl: lookup.tennisRecordUrl,
    tennisRecordLocation: lookup.tennisRecordLocation,
    failureReason: lookup.failureReason,
    ...(lookup.transient ? { transient: true } : {}),
    ...(ratingAssociation ? { ratingAssociation } : {})
  };
}

/**
 * Resets a player's rating back to their baseline TennisRecord.com rating (or group's defaultRating if not found),
 * clearing locally modified match score adjustments.
 */
async function resetRating(playerOrId, extra = {}) {
  if (!playerOrId || isPlaceholder(playerOrId)) return null;
  const trChatId = extra.chatId || extra.remoteJid || null;
  const cleanGroup = scopedGroupChatId(trChatId);
  const cleanJid = extra.jid || (playerOrId && playerOrId.includes("@") ? playerOrId : null);
  const hasExplicitRef = Boolean(extra.lid || cleanJid || (playerOrId && (isWhatsAppJid(playerOrId) || isAtDigitsMention(playerOrId))));
  const lookupQuery = hasExplicitRef ? (extra.lid || cleanJid || playerOrId) : playerOrId;
  const nameMatch = hasExplicitRef
    ? (namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup) || (cleanGroup ? namesStore.findIdByNameOrAlias(lookupQuery, null) : null))
    : namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup);
  const cleanLid = extra.lid || (nameMatch && nameMatch.id?.endsWith("@lid") ? nameMatch.id : null) || (cleanJid ? namesStore.resolveCanonicalId(cleanJid) : null) || (playerOrId?.includes("@lid") ? playerOrId : null);
  const match = findPlayer(playerOrId, cleanLid || cleanJid, null, cleanGroup);

  const matchedName = nameMatch?.entry?.fullName || nameMatch?.entry?.name || (match ? namesStore.getName(match.key) : null) || playerOrId;
  const displayId = cleanLid || match?.key || nameMatch?.id || cleanJid;
  const displayName = (displayId && typeof namesStore.getDisplayName === 'function'
    ? namesStore.getDisplayName(displayId, cleanGroup)
    : null) || nameMatch?.entry?.name || matchedName;
  const now = new Date().toISOString();
  const fallbackDefault = getDefaultRating(cleanLid || cleanJid || playerOrId, trChatId);

  // If tennisRecord is set to false in the rating record, don't try to update the rating from tennisrecord.com
  if (match && match.entry.tennisRecord === false) {
    match.entry.rating = fallbackDefault;
    match.entry.locallyModified = false;
    match.entry.updatedAt = now;
    save();
    return {
      name: displayName,
      rating: fallbackDefault,
      tennisRecord: false,
      tennisRecordUrl: null,
      tennisRecordLocation: null
    };
  }

  if (!isTennisRecordEnabledForPlayer(cleanLid || cleanJid || playerOrId, trChatId)) {
    if (match) {
      match.entry.rating = fallbackDefault;
      match.entry.locallyModified = false;
      match.entry.locallyModifiedAt = null;
      match.entry.tennisRecordUrl = null;
      match.entry.tennisRecordLocation = null;
      match.entry.updatedAt = now;
      save();
    }
    console.log(`[ratings] Resetting rating for "${matchedName}" locally to ${fallbackDefault} (TennisRecord disabled${trChatId ? ` for group ${trChatId}` : ''}).`);
    return {
      name: displayName,
      rating: fallbackDefault,
      tennisRecord: false,
      tennisRecordUrl: null,
      tennisRecordLocation: null,
      disabledByGroup: true
    };
  }

  const profileUrl = match?.entry?.tennisRecordUrl || null;
  const resetProvider = getRatingProviderForPlayer(cleanLid || cleanJid || playerOrId, trChatId);
  console.log(`[ratings] Resetting rating for "${matchedName}" (${playerOrId}) -- fetching baseline from ${getProviderDisplayName(resetProvider)}...`);
  const lookup = await lookupInitialPlayerRating(matchedName, profileUrl, {
    playerOrId: cleanLid || cleanJid || playerOrId,
    chatId: trChatId,
    storedProvider: match?.entry?.ratingProvider || inferProviderFromUrl(profileUrl),
    fallbackRating: fallbackDefault
  });

  let primaryKey = cleanLid || (match ? match.key : (nameMatch ? nameMatch.id : (cleanJid || keyFor(playerOrId))));
  if (!match && isNamedRatingKey(primaryKey)) {
    primaryKey = makeNamedRatingKey(keyFor(playerOrId), cleanGroup, ratingsData.players);
  }

  if (lookup.transient && match) {
    match.entry.lastRefreshedAt = null;
    match.entry.updatedAt = now;
    save();
    console.warn(`[ratings] Transient TennisRecord error during reset for "${matchedName}" (${lookup.failureReason}) -- kept existing rating ${match.entry.rating}.`);
    return {
      name: displayName,
      rating: match.entry.rating,
      tennisRecord: match.entry.tennisRecord,
      tennisRecordUrl: match.entry.tennisRecordUrl || null,
      tennisRecordLocation: match.entry.tennisRecordLocation || null,
      transient: true,
      failureReason: lookup.failureReason
    };
  }

  if (match) {
    match.entry.rating = lookup.rating;
    match.entry.locallyModified = false;
    match.entry.locallyModifiedAt = null;
    if (lookup.ratingProvider) match.entry.ratingProvider = lookup.ratingProvider;
    else if (lookup.tennisRecord === false) delete match.entry.ratingProvider;
    match.entry.tennisRecord = lookup.tennisRecord;
    match.entry.tennisRecordUrl = lookup.tennisRecordUrl;
    match.entry.tennisRecordLocation = lookup.tennisRecordLocation;
    match.entry.lastRefreshedAt = lookup.transient ? null : now;
    match.entry.updatedAt = now;
    if (cleanGroup && isNamedRatingKey(match.key)) {
      addGroupToRatingEntry(match.entry, cleanGroup);
    }
  } else {
    const isNamed = isNamedRatingKey(primaryKey);
    ratingsData.players[primaryKey] = {
      ...(isNamed && matchedName && !isPlaceholder(matchedName) ? { name: matchedName } : {}),
      ...(isNamed && cleanGroup ? { groups: [cleanGroup] } : {}),
      rating: lookup.rating,
      locallyModified: false,
      ...(lookup.ratingProvider ? { ratingProvider: lookup.ratingProvider } : {}),
      tennisRecord: lookup.tennisRecord,
      tennisRecordUrl: lookup.tennisRecordUrl,
      tennisRecordLocation: lookup.tennisRecordLocation,
      lastRefreshedAt: lookup.transient ? null : now,
      updatedAt: now
    };
  }
  save();

  if (lookup.tennisRecord === false && !lookup.transient) {
    await sendSuperAdminAlert(matchedName, lookup.failureReason, {
      ...(lookup.failureDetails || {}),
      defaultRating: lookup.rating,
      chatId: trChatId,
      playerOrId: cleanLid || cleanJid || playerOrId
    }, extra.sock);
  }

  return {
    name: displayName,
    rating: lookup.rating,
    ratingProvider: lookup.ratingProvider || null,
    tennisRecord: lookup.tennisRecord,
    tennisRecordUrl: lookup.tennisRecordUrl,
    tennisRecordLocation: lookup.tennisRecordLocation,
    ...(lookup.transient ? { transient: true, failureReason: lookup.failureReason } : {})
  };
}

/**
 * Marks a player as not having a rating record in TennisRecord.com.
 * Sets tennisRecord to false (pausing automatic updates and preventing superadmin alerts),
 * clears tennisRecordUrl and tennisRecordLocation, and sets their rating to the provided rating or group defaultRating (3.0).
 */
function unsetRating(playerOrId, explicitRating = null, extra = {}) {
  if (!playerOrId || isPlaceholder(playerOrId)) return null;

  const trChatId = extra.chatId || extra.remoteJid || null;
  const cleanGroup = scopedGroupChatId(trChatId);
  const cleanJid = extra.jid || (playerOrId && playerOrId.includes("@") ? playerOrId : null);
  const hasExplicitRef = Boolean(extra.lid || cleanJid || (playerOrId && (isWhatsAppJid(playerOrId) || isAtDigitsMention(playerOrId))));
  const lookupQuery = hasExplicitRef ? (extra.lid || cleanJid || playerOrId) : playerOrId;
  const nameMatch = hasExplicitRef
    ? (namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup) || (cleanGroup ? namesStore.findIdByNameOrAlias(lookupQuery, null) : null))
    : namesStore.findIdByNameOrAlias(lookupQuery, cleanGroup);
  const cleanLid = extra.lid || (nameMatch && nameMatch.id?.endsWith("@lid") ? nameMatch.id : null) || (cleanJid ? namesStore.resolveCanonicalId(cleanJid) : null) || (playerOrId?.includes("@lid") ? playerOrId : null);
  const match = findPlayer(playerOrId, cleanLid || cleanJid, null, cleanGroup);

  const matchedName = nameMatch?.entry?.fullName || nameMatch?.entry?.name || (match ? namesStore.getName(match.key) : null) || playerOrId;
  let primaryKey = cleanLid || (match ? match.key : (nameMatch ? nameMatch.id : (cleanJid || keyFor(playerOrId))));
  if (!match && isNamedRatingKey(primaryKey)) {
    primaryKey = makeNamedRatingKey(keyFor(playerOrId), cleanGroup, ratingsData.players);
  }
  const displayName = (primaryKey && typeof namesStore.getDisplayName === 'function'
    ? namesStore.getDisplayName(primaryKey, cleanGroup)
    : null) || nameMatch?.entry?.name || matchedName;

  let targetRating = getDefaultRating(cleanLid || cleanJid || playerOrId, trChatId);
  let locallyModified = false;
  if (explicitRating !== null && explicitRating !== undefined && explicitRating !== "") {
    const num = parseFloat(explicitRating);
    if (Number.isFinite(num)) {
      targetRating = fromThousandths(clampT(toThousandths(num)));
      locallyModified = true;
    }
  }

  const now = new Date().toISOString();
  if (match) {
    match.entry.rating = targetRating;
    match.entry.locallyModified = locallyModified;
    match.entry.locallyModifiedAt = locallyModified ? now : null;
    delete match.entry.ratingProvider;
    match.entry.tennisRecord = false;
    match.entry.tennisRecordUrl = null;
    match.entry.tennisRecordLocation = null;
    match.entry.lastRefreshedAt = now;
    match.entry.updatedAt = now;
    if (cleanGroup && isNamedRatingKey(match.key)) {
      addGroupToRatingEntry(match.entry, cleanGroup);
    }
  } else {
    const isNamed = isNamedRatingKey(primaryKey);
    ratingsData.players[primaryKey] = {
      ...(isNamed && matchedName && !isPlaceholder(matchedName) ? { name: matchedName } : {}),
      ...(isNamed && cleanGroup ? { groups: [cleanGroup] } : {}),
      rating: targetRating,
      locallyModified,
      ...(locallyModified ? { locallyModifiedAt: now } : {}),
      tennisRecord: false,
      tennisRecordUrl: null,
      tennisRecordLocation: null,
      lastRefreshedAt: now,
      updatedAt: now
    };
  }

  save();

  if (matchedName) {
    sentAlertsCache.delete(`${String(matchedName).toLowerCase()}:not_found`);
    sentAlertsCache.delete(`${String(matchedName).toLowerCase()}:not_in_area`);
    sentAlertsCache.delete(`${String(matchedName).toLowerCase()}:multiple_in_san_jose`);
  }

  return {
    id: primaryKey,
    name: displayName,
    rating: targetRating,
    locallyModified,
    tennisRecord: false,
    tennisRecordUrl: null,
    tennisRecordLocation: null
  };
}

/**
 * Migrates a matching unmapped named rating entry in ratings.json to a newly mapped canonical LID
 * during !maplid, and snaps its rating to TennisRecord if a numeric TennisRecord rating is found.
 */
async function migrateNamedRatingOnMapLid(lid, playerName, options = {}) {
  const cleanLid = lid ? normalizeJidOrRaw(String(lid)) : null;
  if (!cleanLid || !cleanLid.endsWith('@lid') || isPlaceholder(cleanLid)) return null;

  const cleanGroup = scopedGroupChatId(options.chatId || options.remoteJid);
  const players = ratingsData?.players || {};
  const candidates = [];
  const seenQueries = new Set();
  for (const rawCandidate of [playerName, options.fullName, options.prevName]) {
    const clean = typeof rawCandidate === 'string' ? rawCandidate.replace(INVISIBLE_FORMAT_CHARS_RE, '').trim() : '';
    const k = keyFor(clean);
    if (!clean || !k || isPlaceholder(clean) || isWhatsAppJid(clean) || isAtDigitsMention(clean) || seenQueries.has(k)) {
      continue;
    }
    seenQueries.add(k);
    candidates.push({ raw: clean, key: k });
  }
  if (candidates.length === 0) return null;

  const lidGroups = typeof namesStore.getGroupsForPlayer === 'function'
    ? namesStore.getGroupsForPlayer(cleanLid)
    : [];

  let matched = null;
  for (const cand of candidates) {
    let matches = findAllNamedRatingMatches(cand.key, cleanGroup, ratingsData);
    if (matches.length === 0) continue;
    if (!cleanGroup && matches.length > 1 && lidGroups.length > 0) {
      const scopedByLidGroups = matches.filter((m) => m.groups.some((g) => lidGroups.includes(g)));
      if (scopedByLidGroups.length > 0) matches = scopedByLidGroups;
    }
    if (cleanGroup || matches.length === 1) {
      const exact = matches.find((m) => m.key === cand.key);
      matched = exact || matches[0];
      break;
    }
  }
  if (!matched) return null;

  const namedKey = matched.key;
  const namedEntry = matched.entry;
  const existingLidEntry = players[cleanLid];
  const now = new Date().toISOString();
  const previousRating = existingLidEntry ? existingLidEntry.rating : namedEntry.rating;

  if (!existingLidEntry) {
    const cloned = {
      ...namedEntry,
      updatedAt: now
    };
    delete cloned.groups;
    delete cloned.name;
    players[cleanLid] = cloned;
  }
  delete players[namedKey];
  save();

  if (existingLidEntry) {
    console.log(`[ratings] Removed duplicate named rating entry "${namedKey}" after mapping ${cleanLid} (kept existing LID rating ${existingLidEntry.rating}).`);
    return {
      migrated: false,
      cleanedDuplicateKey: namedKey,
      toKey: cleanLid,
      rating: existingLidEntry.rating
    };
  }

  const targetEntry = players[cleanLid];
  console.log(`[ratings] Migrated named rating entry "${namedKey}" -> "${cleanLid}" (rating ${targetEntry.rating}).`);

  if (!targetEntry.tennisRecordUrl && targetEntry.tennisRecord !== false) {
    const trChatId = cleanGroup || lidGroups.find((g) => isTennisRecordEnabledForPlayer(cleanLid, g)) || lidGroups[0] || null;
    if (isTennisRecordEnabledForPlayer(cleanLid, trChatId)) {
      const fullNameFromStore = typeof namesStore.getFullName === 'function' ? namesStore.getFullName(cleanLid) : null;
      const searchName = (options.fullName && !isPlaceholder(options.fullName))
        ? options.fullName.trim()
        : ((fullNameFromStore && !isPlaceholder(fullNameFromStore)) ? fullNameFromStore : playerName);
      const lookup = await lookupInitialPlayerRating(searchName, null, {
        playerOrId: cleanLid,
        chatId: trChatId,
        fallbackRating: targetEntry.rating
      });

      if (lookup.hasNumericRating) {
        targetEntry.rating = lookup.rating;
        targetEntry.locallyModified = false;
        targetEntry.locallyModifiedAt = null;
        if (lookup.ratingProvider) targetEntry.ratingProvider = lookup.ratingProvider;
        targetEntry.tennisRecord = true;
        targetEntry.tennisRecordUrl = lookup.tennisRecordUrl;
        targetEntry.tennisRecordLocation = lookup.tennisRecordLocation;
        targetEntry.lastRefreshedAt = now;
        targetEntry.updatedAt = now;
        save();
        return {
          migrated: true,
          fromKey: namedKey,
          toKey: cleanLid,
          snappedToTennisRecord: true,
          previousRating,
          rating: targetEntry.rating,
          ratingProvider: targetEntry.ratingProvider || lookup.ratingProvider || null,
          tennisRecord: true,
          tennisRecordUrl: targetEntry.tennisRecordUrl,
          tennisRecordLocation: targetEntry.tennisRecordLocation
        };
      }

      if (lookup.transient) {
        targetEntry.lastRefreshedAt = null;
        targetEntry.updatedAt = now;
        save();
        return {
          migrated: true,
          fromKey: namedKey,
          toKey: cleanLid,
          snappedToTennisRecord: false,
          transient: true,
          failureReason: lookup.failureReason,
          previousRating,
          rating: targetEntry.rating,
          tennisRecord: targetEntry.tennisRecord
        };
      }

      if (lookup.tennisRecord === false) {
        targetEntry.tennisRecord = false;
        targetEntry.tennisRecordUrl = null;
        targetEntry.tennisRecordLocation = null;
        targetEntry.lastRefreshedAt = now;
        targetEntry.updatedAt = now;
        save();
        await sendSuperAdminAlert(searchName, lookup.failureReason, {
          ...(lookup.failureDetails || {}),
          currentRating: targetEntry.rating,
          chatId: trChatId,
          playerOrId: cleanLid
        }, options.sock);
        return {
          migrated: true,
          fromKey: namedKey,
          toKey: cleanLid,
          snappedToTennisRecord: false,
          tennisRecord: false,
          failureReason: lookup.failureReason,
          previousRating,
          rating: targetEntry.rating
        };
      }

      if (lookup.ratingProvider) targetEntry.ratingProvider = lookup.ratingProvider;
      targetEntry.tennisRecord = true;
      targetEntry.tennisRecordUrl = lookup.tennisRecordUrl;
      targetEntry.tennisRecordLocation = lookup.tennisRecordLocation;
      targetEntry.lastRefreshedAt = now;
      targetEntry.updatedAt = now;
      save();
      return {
        migrated: true,
        fromKey: namedKey,
        toKey: cleanLid,
        snappedToTennisRecord: false,
        tennisRecord: true,
        tennisRecordUrl: targetEntry.tennisRecordUrl,
        tennisRecordLocation: targetEntry.tennisRecordLocation,
        previousRating,
        rating: targetEntry.rating
      };
    }
    return {
      migrated: true,
      fromKey: namedKey,
      toKey: cleanLid,
      snappedToTennisRecord: false,
      skippedTennisRecord: true,
      previousRating,
      rating: targetEntry.rating
    };
  }

  return {
    migrated: true,
    fromKey: namedKey,
    toKey: cleanLid,
    snappedToTennisRecord: false,
    previousRating,
    rating: targetEntry.rating
  };
}

/**
 * Removes a player completely from the ratings store.
 */
function removeRating(playerOrId, jid = null, chatId = null) {
  if (!playerOrId && !jid) return false;
  if (playerOrId && isPlaceholder(playerOrId)) return false;
  if (jid && isPlaceholder(jid)) return false;

  const cleanGroup = scopedGroupChatId(chatId);
  const match = findPlayer(playerOrId, jid, null, cleanGroup);
  const cleanJid = jid ? String(jid).trim() : null;
  const raw = playerOrId ? String(playerOrId).trim() : '';
  const canonicalLid = namesStore.resolveCanonicalId(cleanJid || raw);
  const nameMatch = namesStore.findIdByNameOrAlias(raw || cleanJid, cleanGroup);

  const candidateKeys = new Set();
  if (match && match.key) candidateKeys.add(match.key.toLowerCase());
  if (canonicalLid) candidateKeys.add(canonicalLid.toLowerCase());
  if (cleanJid) candidateKeys.add(cleanJid.toLowerCase());
  if (raw) candidateKeys.add(raw.toLowerCase());
  if (nameMatch && nameMatch.id) candidateKeys.add(nameMatch.id.toLowerCase());
  if (nameMatch && nameMatch.entry && nameMatch.entry.pn) candidateKeys.add(nameMatch.entry.pn.toLowerCase());

  const rawKey = keyFor(raw);
  const nameKey = nameMatch?.entry?.name ? keyFor(nameMatch.entry.name) : null;
  const fullNameKey = nameMatch?.entry?.fullName ? keyFor(nameMatch.entry.fullName) : null;

  let removed = false;
  for (const k of Object.keys(ratingsData.players || {})) {
    const kLower = k.toLowerCase().trim();
    const p = ratingsData.players[k];
    const isNamed = isNamedRatingKey(k);
    const entryGroups = isNamed ? getRatingEntryGroups(k, p) : [];
    if (cleanGroup && isNamed && entryGroups.length > 0 && !entryGroups.includes(cleanGroup)) {
      continue;
    }

    const baseKey = isNamed ? splitNamedRatingKey(k).baseKey : null;
    const pNameKey = (p && p.name) ? keyFor(p.name) : null;
    const matchesKey =
      candidateKeys.has(kLower) ||
      (rawKey && (kLower === rawKey || baseKey === rawKey || pNameKey === rawKey)) ||
      (nameKey && (kLower === nameKey || baseKey === nameKey || pNameKey === nameKey)) ||
      (fullNameKey && (kLower === fullNameKey || baseKey === fullNameKey || pNameKey === fullNameKey));

    if (matchesKey) {
      if (cleanGroup && isNamed && entryGroups.length > 1 && entryGroups.includes(cleanGroup)) {
        p.groups = entryGroups.filter((g) => g !== cleanGroup);
        removed = true;
      } else {
        delete ratingsData.players[k];
        removed = true;
      }
    }
  }

  if (removed) {
    save();
  }
  return removed;
}

module.exports = {
  MIN_RATING,
  MAX_RATING,
  INITIAL_RATING,
  MAX_PAIR_RATING_GAP,
  HIGH_RATING_TAPER_TIERS,
  getUpwardGainMultiplier,
  formatRating,
  isPlaceholder,
  keyFor,
  getRating,
  getDefaultRating,
  setRating,
  getRatingMap,
  ensureRated,
  refreshPeriodicRatings,
  getAllRatings,
  pairRating,
  applyResult,
  revertResult,
  updateRatingFromFullName,
  syncRatingsWithNames,
  resetRating,
  unsetRating,
  load,
  save,
  DATA_DIR,
  RATINGS_FILE,
  setBotSocket,
  getBotSocket,
  sendSuperAdminAlert,
  formatSuperAdminAlert,
  clearAlertsCache,
  loadFromDisk,
  removeRating,
  deletePlayer: removeRating,
  DEFAULT_PERIODIC_REFRESH_BATCH_SIZE,
  DEFAULT_PERIODIC_REFRESH_DELAY_MS,
  DEFAULT_SYNC_DELAY_MS,
  FIVE_WEEKS_MS,
  getProviderDisplayName,
  inferProviderFromUrl,
  getRatingProviderForPlayer,
  areActiveProvidersInCooldown,
  findPlayer,
  isRatingLookupEnabledForPlayer: isTennisRecordEnabledForPlayer,
  isTennisRecordEnabledForPlayer,
  migrateNamedRatingOnMapLid,
  associateNamedRatingForPlayer,
  getRatingEntryGroups,
  isNamedRatingKey
};
