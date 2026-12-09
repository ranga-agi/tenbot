/**
 * Per-group daily LLM call quota and usage tracker.
 * Persists daily counts in data/llm-usage.json keyed by group JID (or DM JID)
 * using San Jose / Pacific Time calendar dates (YYYY-MM-DD).
 */

const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const pollTime = require('./pollTime');
const groupsConfig = require('./groupsConfig');

let cachedFilePath = null;
let cachedMtimeMs = null;
let cachedStore = { usage: {} };

function getUsageFilePath() {
  return path.join(paths.DATA_DIR, 'llm-usage.json');
}

function getDateKey(now = Date.now()) {
  const dateObj = now instanceof Date ? now : new Date(now);
  return pollTime.getSanJoseDateKey(dateObj);
}

function normalizeScopeKey(groupId) {
  if (!groupId || typeof groupId !== 'string') return '__global__';
  const trimmed = groupId.trim();
  return trimmed || '__global__';
}

function loadStore() {
  const filePath = getUsageFilePath();
  try {
    if (!fs.existsSync(filePath)) {
      cachedFilePath = filePath;
      cachedMtimeMs = null;
      cachedStore = { usage: {} };
      return cachedStore;
    }
    const stat = fs.statSync(filePath);
    if (cachedFilePath === filePath && cachedMtimeMs === stat.mtimeMs && cachedStore && cachedStore.usage) {
      return cachedStore;
    }
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    cachedStore = {
      usage: (parsed && typeof parsed.usage === 'object' && parsed.usage !== null && !Array.isArray(parsed.usage))
        ? parsed.usage
        : {}
    };
    cachedFilePath = filePath;
    cachedMtimeMs = stat.mtimeMs;
    return cachedStore;
  } catch (err) {
    console.error('⚠️ Failed to read llm-usage.json:', err.message);
    cachedFilePath = filePath;
    cachedMtimeMs = null;
    cachedStore = { usage: {} };
    return cachedStore;
  }
}

function saveStore(store) {
  const filePath = getUsageFilePath();
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(store, null, 2) + '\n', 'utf-8');
    cachedFilePath = filePath;
    cachedStore = store;
    try {
      cachedMtimeMs = fs.statSync(filePath).mtimeMs;
    } catch (_) {
      cachedMtimeMs = null;
    }
    return true;
  } catch (err) {
    console.error('⚠️ Failed to save llm-usage.json:', err.message);
    return false;
  }
}

function getEffectiveLimit(groupId) {
  const target = (groupId && groupId !== '__global__') ? groupId : null;
  if (typeof groupsConfig.getMaxLlmCallsPerDay === 'function') {
    return groupsConfig.getMaxLlmCallsPerDay(target);
  }
  return null;
}

function getDailyUsage(groupId, now = Date.now()) {
  const key = normalizeScopeKey(groupId);
  const dateKey = getDateKey(now);
  const limit = getEffectiveLimit(groupId);
  const store = loadStore();
  const entry = store.usage[key];
  const isToday = Boolean(entry && entry.date === dateKey);
  const count = isToday && typeof entry.count === 'number' && Number.isFinite(entry.count) && entry.count > 0
    ? Math.floor(entry.count)
    : 0;

  const remaining = limit === null ? Infinity : Math.max(0, limit - count);
  const allowed = limit === null ? true : count < limit;

  return {
    groupId: key,
    dateKey,
    count,
    limit,
    remaining,
    allowed,
    disabled: limit === 0,
    inputTokens: isToday && typeof entry.inputTokens === 'number' ? entry.inputTokens : 0,
    outputTokens: isToday && typeof entry.outputTokens === 'number' ? entry.outputTokens : 0
  };
}

function canMakeLlmCall(groupId, now = Date.now()) {
  return getDailyUsage(groupId, now).allowed;
}

function mutateUsage(groupId, { calls = 1, inputTokens = 0, outputTokens = 0, now = Date.now(), enforceLimit = false } = {}) {
  const key = normalizeScopeKey(groupId);
  const dateKey = getDateKey(now);
  const limit = getEffectiveLimit(groupId);
  const store = loadStore();
  const prev = store.usage[key];
  const isToday = Boolean(prev && prev.date === dateKey);
  const currentCount = isToday && typeof prev.count === 'number' && Number.isFinite(prev.count) && prev.count > 0
    ? Math.floor(prev.count)
    : 0;

  if (enforceLimit && limit !== null && currentCount >= limit) {
    return {
      groupId: key,
      dateKey,
      count: currentCount,
      limit,
      remaining: 0,
      allowed: false,
      disabled: limit === 0,
      consumed: false
    };
  }

  const deltaCalls = typeof calls === 'number' && Number.isFinite(calls) && calls > 0 ? Math.floor(calls) : 0;
  const deltaIn = typeof inputTokens === 'number' && Number.isFinite(inputTokens) && inputTokens > 0 ? Math.floor(inputTokens) : 0;
  const deltaOut = typeof outputTokens === 'number' && Number.isFinite(outputTokens) && outputTokens > 0 ? Math.floor(outputTokens) : 0;

  const nextCount = currentCount + deltaCalls;
  const prevIn = isToday && typeof prev.inputTokens === 'number' ? prev.inputTokens : 0;
  const prevOut = isToday && typeof prev.outputTokens === 'number' ? prev.outputTokens : 0;

  store.usage[key] = {
    date: dateKey,
    count: nextCount,
    inputTokens: prevIn + deltaIn,
    outputTokens: prevOut + deltaOut,
    lastCallAt: new Date(typeof now === 'number' ? now : Date.parse(now) || Date.now()).toISOString()
  };

  saveStore(store);

  return {
    groupId: key,
    dateKey,
    count: nextCount,
    limit,
    remaining: limit === null ? Infinity : Math.max(0, limit - nextCount),
    allowed: limit === null ? true : nextCount < limit,
    disabled: limit === 0,
    consumed: true
  };
}

function tryConsumeLlmCall(groupId, options = {}) {
  return mutateUsage(groupId, {
    calls: options.calls !== undefined ? options.calls : 1,
    now: options.now !== undefined ? options.now : Date.now(),
    enforceLimit: true
  });
}

function recordLlmCall(groupId, options = {}) {
  return mutateUsage(groupId, {
    calls: options.calls !== undefined ? options.calls : 1,
    inputTokens: options.inputTokens || 0,
    outputTokens: options.outputTokens || 0,
    now: options.now !== undefined ? options.now : Date.now(),
    enforceLimit: false
  });
}

function recordTokenUsage(groupId, usage, now = Date.now()) {
  if (!usage || typeof usage !== 'object') return null;
  const inputTokens = Number(usage.input_tokens) || 0;
  const outputTokens = Number(usage.output_tokens) || 0;
  if (inputTokens <= 0 && outputTokens <= 0) return null;
  return mutateUsage(groupId, {
    calls: 0,
    inputTokens,
    outputTokens,
    now,
    enforceLimit: false
  });
}

function formatLimitExceededMessage(groupId, now = Date.now()) {
  const usage = getDailyUsage(groupId, now);
  const courtEnabled = (groupId && groupId !== '__global__' && typeof groupsConfig.isCourtBookingEnabled === 'function')
    ? groupsConfig.isCourtBookingEnabled(groupId)
    : true;
  const cmdSuggestions = courtEnabled
    ? '`!help`, `!poll`, `!courts`, `!score`, or `!leaderboard`'
    : '`!help`, `!poll`, `!score`, or `!leaderboard`';

  if (usage.limit === 0) {
    return `🤖 AI assistant replies are disabled for this group (daily LLM call limit is set to 0). You can still use structured commands like ${cmdSuggestions}.`;
  }
  return `⏳ This group has reached its daily AI assistant limit (${usage.count}/${usage.limit} LLM calls used today). The limit resets tomorrow (Pacific Time). You can still use structured commands like ${cmdSuggestions}.`;
}

function resetDailyUsage(groupId = null) {
  const store = loadStore();
  if (groupId === null || groupId === undefined) {
    store.usage = {};
  } else {
    delete store.usage[normalizeScopeKey(groupId)];
  }
  saveStore(store);
}

module.exports = {
  getUsageFilePath,
  getDateKey,
  getDailyUsage,
  canMakeLlmCall,
  tryConsumeLlmCall,
  recordLlmCall,
  recordTokenUsage,
  formatLimitExceededMessage,
  resetDailyUsage
};
