try { require('dotenv').config(); } catch (e) {}
const fs = require('fs');
const { TENNIS_DESK_FILE, CONFIG_DIR, GROUPS_FILE } = require('../paths');

const DEFAULT_NEARBY_CITIES = [
  'santa clara', 'sunnyvale', 'cupertino', 'saratoga', 'campbell',
  'milpitas', 'mountain view', 'los gatos', 'palo alto', 'los altos',
  'fremont', 'newark', 'union city', 'morgan hill', 'gilroy',
  'san francisco', 'oakland', 'pleasanton', 'dublin', 'san ramon',
  'san mateo', 'redwood city', 'menlo park', 'foster city', 'san carlos',
  'belmont', 'burlingame'
];

const DEFAULT_BAY_AREA_SLUGS = [
  'lower-peninsula',
  'south-bay',
  'mid-peninsula',
  'upper-peninsula',
  'san-francisco',
  'east-bay',
  'diablo-north',
  'diablo-south',
  'marin',
  'monterey-bay',
  'napa-solano',
  'sonoma-mendocino'
];

const DEFAULT_SOUTH_BAY_SLUGS = [
  'lower-peninsula',
  'south-bay',
  'mid-peninsula'
];

const DEFAULT_LOCAL_CLUB_KEYWORDS = [
  'san jose',
  'silver creek',
  'scvcc',
  'evergreen',
  'almaden',
  'willow glen',
  'camden',
  'santa clara',
  'bay club',
  'sunnyvale',
  'cupertino',
  'saratoga',
  'campbell',
  'milpitas',
  'mountain view',
  'los gatos',
  'cuesta',
  'courtside',
  'decathlon',
  'las palmas',
  'blackford',
  'rinconada',
  'mitchell park',
  'cubberley',
  'los altos',
  'palo alto',
  'menlo park',
  'redwood city',
  'fremont',
  'morgan hill',
  'gilroy',
  'stanford',
  'lower-peninsula',
  'south-bay',
  'mid-peninsula'
];

const DEFAULT_OUTER_NORCAL_KEYWORDS = [
  'sacramento',
  'central-valley',
  'central valley',
  'fresno',
  'reno',
  'tahoe',
  'stockton',
  'modesto',
  'roseville',
  'folsom',
  'davis',
  'chico',
  'redding',
  'bakersfield'
];

const DEFAULT_CONFIG = {
  url: 'https://thetennisdesk.com',
  timeout: 8000,
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  maxRedirects: 3,
  preferredLocation: 'San Jose, CA',
  preferredCity: 'San Jose',
  nearbyCities: DEFAULT_NEARBY_CITIES,
  bayAreaSlugs: DEFAULT_BAY_AREA_SLUGS,
  southBaySlugs: DEFAULT_SOUTH_BAY_SLUGS,
  localClubKeywords: DEFAULT_LOCAL_CLUB_KEYWORDS,
  outerNorcalKeywords: DEFAULT_OUTER_NORCAL_KEYWORDS,
  refreshIntervalDays: 14,
  notFoundRefreshIntervalDays: 35,
  minGapMs: 1500,
  jitterMs: 600,
  enabled: true
};

function normalizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return DEFAULT_CONFIG.url;
  let trimmed = rawUrl.trim();
  if (!trimmed) return DEFAULT_CONFIG.url;
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  return trimmed.replace(/\/+$/, '');
}

function normalizeTimeout(val) {
  if (val === undefined || val === null || val === '') return DEFAULT_CONFIG.timeout;
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_CONFIG.timeout;
  if (num <= 100) return Math.round(num * 1000);
  return Math.round(num);
}

function normalizeNonNegativeMs(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.round(num);
}

function normalizePositiveDays(val, fallback) {
  if (val === undefined || val === null || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num) || num < 1) return fallback;
  return Math.max(1, Math.round(num));
}

function normalizeStringList(values, fallbackList) {
  if (!values) return [...fallbackList];
  if (Array.isArray(values)) {
    const list = values.map((c) => String(c).trim().toLowerCase()).filter(Boolean);
    return list.length > 0 ? list : [...fallbackList];
  }
  if (typeof values === 'string') {
    const list = values.split(/[,;\n]+/).map((c) => c.trim().toLowerCase()).filter(Boolean);
    return list.length > 0 ? list : [...fallbackList];
  }
  return [...fallbackList];
}

function loadRawConfig() {
  try {
    const filePath = TENNIS_DESK_FILE;
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf-8');
      return JSON.parse(raw);
    }
  } catch (err) {
    console.error('⚠️ Failed to read tennisdesk.json:', err.message);
  }

  // Optional standalone tennisDesk section inside groups.json (never reads tennisRecord)
  try {
    if (fs.existsSync(GROUPS_FILE)) {
      const gRaw = JSON.parse(fs.readFileSync(GROUPS_FILE, 'utf-8'));
      if (gRaw && typeof gRaw === 'object') {
        if (gRaw.tennisDesk && typeof gRaw.tennisDesk === 'object') {
          return gRaw.tennisDesk;
        }
        if (gRaw.defaults?.tennisDesk && typeof gRaw.defaults.tennisDesk === 'object') {
          return gRaw.defaults.tennisDesk;
        }
      }
    }
  } catch (err) {
    // Ignore fallback failure
  }

  return null;
}

let cachedConfig = null;

function resolveConfig() {
  const raw = loadRawConfig() || {};

  const envUrl = process.env.TENNISDESK_URL || process.env.TENNIS_DESK_URL;
  const envTimeout = process.env.TENNISDESK_TIMEOUT || process.env.TENNIS_DESK_TIMEOUT;
  const envEnabled = process.env.TENNISDESK_ENABLED !== undefined ? process.env.TENNISDESK_ENABLED : process.env.TENNIS_DESK_ENABLED;
  const envUserAgent = process.env.TENNISDESK_USER_AGENT || process.env.TENNIS_DESK_USER_AGENT;
  const envPrefLoc = process.env.TENNISDESK_PREFERRED_LOCATION || process.env.TENNIS_DESK_PREFERRED_LOCATION;
  const envPrefCity = process.env.TENNISDESK_PREFERRED_CITY || process.env.TENNIS_DESK_PREFERRED_CITY;
  const envRefreshDays = process.env.TENNISDESK_REFRESH_INTERVAL_DAYS || process.env.TENNIS_DESK_REFRESH_INTERVAL_DAYS;
  const envNotFoundRefreshDays = process.env.TENNISDESK_NOT_FOUND_REFRESH_INTERVAL_DAYS ?? process.env.TENNIS_DESK_NOT_FOUND_REFRESH_INTERVAL_DAYS;
  const envMinGap = process.env.TENNISDESK_MIN_GAP_MS ?? process.env.TENNIS_DESK_MIN_GAP_MS;
  const envJitter = process.env.TENNISDESK_JITTER_MS ?? process.env.TENNIS_DESK_JITTER_MS;

  const url = normalizeUrl(envUrl || raw.url || raw.baseUrl || raw.host);
  const timeout = normalizeTimeout(envTimeout !== undefined ? envTimeout : (raw.timeout !== undefined ? raw.timeout : raw.timeoutMs));
  const userAgent = String(envUserAgent || raw.userAgent || raw.user_agent || DEFAULT_CONFIG.userAgent).trim();
  const maxRedirects = Number.isInteger(Number(raw.maxRedirects)) ? Math.max(0, Number(raw.maxRedirects)) : DEFAULT_CONFIG.maxRedirects;
  const preferredLocation = String(envPrefLoc || raw.preferredLocation || raw.location || DEFAULT_CONFIG.preferredLocation).trim();
  const preferredCity = String(envPrefCity || (envPrefLoc ? envPrefLoc.split(',')[0] : null) || raw.preferredCity || preferredLocation.split(',')[0] || DEFAULT_CONFIG.preferredCity).trim();
  const nearbyCities = normalizeStringList(raw.nearbyCities, DEFAULT_NEARBY_CITIES);
  const bayAreaSlugs = normalizeStringList(raw.bayAreaSlugs, DEFAULT_BAY_AREA_SLUGS);
  const southBaySlugs = normalizeStringList(raw.southBaySlugs, DEFAULT_SOUTH_BAY_SLUGS);
  const localClubKeywords = normalizeStringList(raw.localClubKeywords, DEFAULT_LOCAL_CLUB_KEYWORDS);
  const outerNorcalKeywords = normalizeStringList(raw.outerNorcalKeywords, DEFAULT_OUTER_NORCAL_KEYWORDS);
  const refreshIntervalDays = normalizePositiveDays(envRefreshDays ?? raw.refreshIntervalDays, DEFAULT_CONFIG.refreshIntervalDays);
  const notFoundRefreshIntervalDays = normalizePositiveDays(
    envNotFoundRefreshDays ?? raw.notFoundRefreshIntervalDays ?? raw.unfoundRefreshIntervalDays,
    DEFAULT_CONFIG.notFoundRefreshIntervalDays
  );
  const minGapMs = normalizeNonNegativeMs(
    envMinGap !== undefined ? envMinGap : raw.minGapMs,
    DEFAULT_CONFIG.minGapMs
  );
  const jitterMs = normalizeNonNegativeMs(
    envJitter !== undefined ? envJitter : raw.jitterMs,
    DEFAULT_CONFIG.jitterMs
  );
  const enabled = envEnabled !== undefined
    ? (envEnabled === 'true' || envEnabled === '1')
    : (raw.enabled !== undefined ? Boolean(raw.enabled) : DEFAULT_CONFIG.enabled);

  return {
    url,
    suggestUrl: `${url}/api/pages/suggest`,
    timeout,
    userAgent,
    maxRedirects,
    preferredLocation,
    preferredCity,
    nearbyCities,
    bayAreaSlugs,
    southBaySlugs,
    localClubKeywords,
    outerNorcalKeywords,
    refreshIntervalDays,
    refreshIntervalMs: refreshIntervalDays * 24 * 60 * 60 * 1000,
    notFoundRefreshIntervalDays,
    notFoundRefreshIntervalMs: notFoundRefreshIntervalDays * 24 * 60 * 60 * 1000,
    minGapMs,
    jitterMs,
    enabled
  };
}

function getConfig() {
  if (!cachedConfig) {
    cachedConfig = resolveConfig();
  }
  return cachedConfig;
}

function reloadConfig() {
  cachedConfig = resolveConfig();
  return cachedConfig;
}

function saveConfig(newConfig) {
  try {
    const configDir = CONFIG_DIR;
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    const current = loadRawConfig() || {};
    const toSave = {
      ...current,
      ...newConfig
    };
    fs.writeFileSync(TENNIS_DESK_FILE, JSON.stringify(toSave, null, 2), 'utf-8');
    cachedConfig = resolveConfig();
    return cachedConfig;
  } catch (err) {
    console.error('⚠️ Failed to save tennisdesk.json:', err.message);
    throw err;
  }
}

function updateConfig(partial) {
  if (!partial || typeof partial !== 'object') return getConfig();
  const allowedKeys = [
    'url', 'timeout', 'userAgent', 'maxRedirects',
    'preferredLocation', 'preferredCity', 'nearbyCities',
    'bayAreaSlugs', 'southBaySlugs', 'localClubKeywords', 'outerNorcalKeywords',
    'refreshIntervalDays', 'notFoundRefreshIntervalDays', 'minGapMs', 'jitterMs', 'enabled'
  ];
  const toUpdate = {};
  for (const [k, v] of Object.entries(partial)) {
    if (allowedKeys.includes(k) && v !== undefined) {
      if (k === 'url') toUpdate.url = normalizeUrl(v);
      else if (k === 'timeout') toUpdate.timeout = normalizeTimeout(v);
      else if (k === 'minGapMs') toUpdate.minGapMs = normalizeNonNegativeMs(v, DEFAULT_CONFIG.minGapMs);
      else if (k === 'jitterMs') toUpdate.jitterMs = normalizeNonNegativeMs(v, DEFAULT_CONFIG.jitterMs);
      else if (k === 'nearbyCities') toUpdate.nearbyCities = normalizeStringList(v, DEFAULT_NEARBY_CITIES);
      else if (k === 'bayAreaSlugs') toUpdate.bayAreaSlugs = normalizeStringList(v, DEFAULT_BAY_AREA_SLUGS);
      else if (k === 'southBaySlugs') toUpdate.southBaySlugs = normalizeStringList(v, DEFAULT_SOUTH_BAY_SLUGS);
      else if (k === 'localClubKeywords') toUpdate.localClubKeywords = normalizeStringList(v, DEFAULT_LOCAL_CLUB_KEYWORDS);
      else if (k === 'outerNorcalKeywords') toUpdate.outerNorcalKeywords = normalizeStringList(v, DEFAULT_OUTER_NORCAL_KEYWORDS);
      else if (k === 'refreshIntervalDays') toUpdate.refreshIntervalDays = normalizePositiveDays(v, DEFAULT_CONFIG.refreshIntervalDays);
      else if (k === 'notFoundRefreshIntervalDays') toUpdate.notFoundRefreshIntervalDays = normalizePositiveDays(v, DEFAULT_CONFIG.notFoundRefreshIntervalDays);
      else toUpdate[k] = v;
    }
  }
  return saveConfig(toUpdate);
}

function getUrl() {
  return getConfig().url;
}

function getSuggestUrl() {
  return getConfig().suggestUrl;
}

function getTimeout() {
  return getConfig().timeout;
}

function getUserAgent() {
  return getConfig().userAgent;
}

function getMaxRedirects() {
  return getConfig().maxRedirects;
}

function getPreferredLocation() {
  return getConfig().preferredLocation;
}

function getPreferredCity() {
  return getConfig().preferredCity;
}

function getNearbyCities() {
  return getConfig().nearbyCities;
}

function getBayAreaSlugs() {
  return getConfig().bayAreaSlugs;
}

function getSouthBaySlugs() {
  return getConfig().southBaySlugs;
}

function getLocalClubKeywords() {
  return getConfig().localClubKeywords;
}

function getOuterNorcalKeywords() {
  return getConfig().outerNorcalKeywords;
}

function getRefreshIntervalMs() {
  return getConfig().refreshIntervalMs;
}

function getRefreshIntervalDays() {
  return getConfig().refreshIntervalDays;
}

function getNotFoundRefreshIntervalMs() {
  return getConfig().notFoundRefreshIntervalMs;
}

function getNotFoundRefreshIntervalDays() {
  return getConfig().notFoundRefreshIntervalDays;
}

function getMinGapMs() {
  return getConfig().minGapMs;
}

function getJitterMs() {
  return getConfig().jitterMs;
}

function isEnabled() {
  return getConfig().enabled;
}

function formatConfig() {
  const cfg = getConfig();
  const timeoutSec = (cfg.timeout / 1000).toFixed(1);

  return (
    `⚙️ *The Tennis Desk Configuration*:\n` +
    `• *URL*: ${cfg.url}\n` +
    `• *Timeout*: ${cfg.timeout}ms (${timeoutSec}s)\n` +
    `• *Status*: ${cfg.enabled ? 'Enabled' : 'Disabled'}\n` +
    `• *Preferred Location*: ${cfg.preferredLocation}\n` +
    `• *Refresh Interval*: ${cfg.refreshIntervalDays} days\n` +
    `• *Not-Found Recheck Interval*: ${cfg.notFoundRefreshIntervalDays} days\n` +
    `• *Request Pacing*: ${cfg.minGapMs}ms min gap + 0–${cfg.jitterMs}ms jitter\n` +
    `• *Max Redirects*: ${cfg.maxRedirects}`
  );
}

module.exports = {
  DEFAULT_CONFIG,
  DEFAULT_NEARBY_CITIES,
  DEFAULT_BAY_AREA_SLUGS,
  DEFAULT_SOUTH_BAY_SLUGS,
  DEFAULT_LOCAL_CLUB_KEYWORDS,
  DEFAULT_OUTER_NORCAL_KEYWORDS,
  loadRawConfig,
  getConfig,
  reloadConfig,
  saveConfig,
  updateConfig,
  normalizeUrl,
  normalizeTimeout,
  getUrl,
  getSuggestUrl,
  getTimeout,
  getUserAgent,
  getMaxRedirects,
  getPreferredLocation,
  getPreferredCity,
  getNearbyCities,
  getBayAreaSlugs,
  getSouthBaySlugs,
  getLocalClubKeywords,
  getOuterNorcalKeywords,
  getRefreshIntervalMs,
  getRefreshIntervalDays,
  getNotFoundRefreshIntervalMs,
  getNotFoundRefreshIntervalDays,
  getMinGapMs,
  getJitterMs,
  isEnabled,
  formatConfig
};
