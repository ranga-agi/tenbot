/**
 * Shared request pacer, queue serializer, in-flight coalescer, and circuit-breaker
 * for external rating providers (The Tennis Desk and TennisRecord).
 *
 * Ensures outbound requests to any single provider are serialized and spaced out
 * with jitter so bulk operations (sync, initial rating, 14-day refreshes) never
 * fire in a burst that triggers rate-limiting or bot blocking.
 */

const DEFAULT_PROVIDER_PACING = {
  thetennisdesk: {
    minGapMs: 1500,
    jitterMs: 600,
    cooldownStepsMs: [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000],
    blocksBeforeCooldown: 1
  },
  tennisrecord: {
    minGapMs: 3000,
    jitterMs: 1200,
    cooldownStepsMs: [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000],
    blocksBeforeCooldown: 2
  }
};

const DEFAULT_GENERIC_PACING = {
  minGapMs: 2000,
  jitterMs: 800,
  cooldownStepsMs: [2 * 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000, 30 * 60 * 1000],
  blocksBeforeCooldown: 2
};

const providerStates = new Map();
const customPacingOverrides = new Map();
const inFlightCoalesced = new Map();

function sleep(ms) {
  const wait = Number(ms);
  if (!Number.isFinite(wait) || wait <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, wait));
}

function normalizeProviderKey(provider) {
  const raw = String(provider || 'default').trim().toLowerCase();
  if (!raw) return 'default';
  if (raw === 'td' || raw === 'ttd' || raw === 'desk' || raw === 'tennisdesk') return 'thetennisdesk';
  if (raw === 'tr' || raw === 'tennis-record' || raw === 'tennis_record') return 'tennisrecord';
  return raw;
}

function isLoopbackUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    const host = (parsed.hostname || '').toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch (e) {
    return false;
  }
}

function getEnvNumber(name) {
  const val = process.env[name];
  if (val === undefined || val === '') return undefined;
  const num = Number(val);
  return Number.isFinite(num) && num >= 0 ? num : undefined;
}

function getProviderPacingConfig(provider) {
  const key = normalizeProviderKey(provider);
  const base = DEFAULT_PROVIDER_PACING[key] || DEFAULT_GENERIC_PACING;
  const override = customPacingOverrides.get(key) || {};

  const prefix = key === 'thetennisdesk' ? 'TENNISDESK' : (key === 'tennisrecord' ? 'TENNISRECORD' : 'RATING');
  const envMinGap = getEnvNumber(`${prefix}_MIN_GAP_MS`) ?? getEnvNumber('RATING_MIN_GAP_MS');
  const envJitter = getEnvNumber(`${prefix}_JITTER_MS`) ?? getEnvNumber('RATING_JITTER_MS');

  return {
    ...base,
    ...(envMinGap !== undefined ? { minGapMs: envMinGap } : {}),
    ...(envJitter !== undefined ? { jitterMs: envJitter } : {}),
    ...override
  };
}

function setProviderPacingConfig(provider, partial = {}) {
  const key = normalizeProviderKey(provider);
  const existing = customPacingOverrides.get(key) || {};
  customPacingOverrides.set(key, { ...existing, ...partial });
}

function getState(provider) {
  const key = normalizeProviderKey(provider);
  if (!providerStates.has(key)) {
    providerStates.set(key, {
      queueTail: Promise.resolve(),
      lastRequestAt: 0,
      consecutiveBlocks: 0,
      cooldownUntil: 0,
      cooldownReason: null
    });
  }
  return providerStates.get(key);
}

function resetState(provider = null) {
  if (provider) {
    const key = normalizeProviderKey(provider);
    providerStates.delete(key);
    customPacingOverrides.delete(key);
    for (const cKey of Array.from(inFlightCoalesced.keys())) {
      if (cKey.startsWith(`${key}:`)) inFlightCoalesced.delete(cKey);
    }
    return;
  }
  providerStates.clear();
  customPacingOverrides.clear();
  inFlightCoalesced.clear();
}

function getCooldownInfo(provider, nowMs = Date.now()) {
  const state = getState(provider);
  if (state.cooldownUntil > nowMs) {
    return {
      inCooldown: true,
      cooldownUntil: state.cooldownUntil,
      remainingMs: state.cooldownUntil - nowMs,
      reason: state.cooldownReason || 'rate_limited',
      consecutiveBlocks: state.consecutiveBlocks
    };
  }
  return {
    inCooldown: false,
    cooldownUntil: 0,
    remainingMs: 0,
    reason: null,
    consecutiveBlocks: state.consecutiveBlocks
  };
}

function recordSuccess(provider) {
  const state = getState(provider);
  state.consecutiveBlocks = 0;
  state.cooldownUntil = 0;
  state.cooldownReason = null;
}

function recordFailure(provider, reason = 'fetch_error', status = null, retryAfterMs = null, nowMs = Date.now()) {
  const key = normalizeProviderKey(provider);
  const state = getState(key);
  const cfg = getProviderPacingConfig(key);

  const isRateLimit = reason === 'rate_limited' || status === 429;
  const isBlock = isRateLimit || reason === 'browser_verification' || status === 403 || status === 503;
  if (!isBlock) {
    return getCooldownInfo(key, nowMs);
  }

  state.consecutiveBlocks += 1;
  const steps = Array.isArray(cfg.cooldownStepsMs) && cfg.cooldownStepsMs.length > 0
    ? cfg.cooldownStepsMs
    : DEFAULT_GENERIC_PACING.cooldownStepsMs;

  // Immediate cooldown on HTTP 429 / rate_limited, otherwise after configured consecutive blocks
  const threshold = isRateLimit ? 1 : Math.max(1, cfg.blocksBeforeCooldown || 2);
  if (state.consecutiveBlocks >= threshold) {
    const stepIdx = Math.min(steps.length - 1, Math.max(0, state.consecutiveBlocks - threshold));
    let durationMs = steps[stepIdx];
    if (Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
      durationMs = Math.max(durationMs, Math.min(retryAfterMs, steps[steps.length - 1]));
    }
    state.cooldownUntil = Math.max(state.cooldownUntil, nowMs + durationMs);
    state.cooldownReason = reason || (status === 429 ? 'rate_limited' : 'blocked');
    console.warn(
      `[rating-pacer] Provider "${key}" entered ${Math.round((state.cooldownUntil - nowMs) / 1000)}s cooldown ` +
      `(reason: ${state.cooldownReason}, consecutive blocks: ${state.consecutiveBlocks}).`
    );
  }

  return getCooldownInfo(key, nowMs);
}

/**
 * Computes effective spacing (minGapMs + random jitter) unless disabled for loopback test URLs.
 */
function computeEffectiveDelay(provider, opts = {}) {
  if (opts.bypassPacing) return 0;
  if (!opts.enforcePacing && opts.minGapMs === undefined && isLoopbackUrl(opts.url)) {
    return 0;
  }
  const cfg = getProviderPacingConfig(provider);
  const minGap = opts.minGapMs !== undefined ? Math.max(0, Number(opts.minGapMs) || 0) : (cfg.minGapMs || 0);
  const maxJitter = opts.jitterMs !== undefined ? Math.max(0, Number(opts.jitterMs) || 0) : (cfg.jitterMs || 0);
  const randFn = typeof opts.random === 'function' ? opts.random : Math.random;
  const jitter = maxJitter > 0 ? Math.floor(randFn() * (maxJitter + 1)) : 0;
  return minGap + jitter;
}

/**
 * Queues a task for a specific provider so requests execute strictly sequentially
 * with configurable minimum spacing and jitter between consecutive calls.
 */
function schedule(provider, fn, opts = {}) {
  const key = normalizeProviderKey(provider);
  const state = getState(key);

  const runTask = async () => {
    const targetGapMs = computeEffectiveDelay(key, opts);
    if (targetGapMs > 0 && state.lastRequestAt > 0) {
      const elapsed = Date.now() - state.lastRequestAt;
      const waitMs = targetGapMs - elapsed;
      if (waitMs > 0) {
        await sleep(waitMs);
      }
    }
    state.lastRequestAt = Date.now();
    try {
      return await fn();
    } finally {
      state.lastRequestAt = Date.now();
    }
  };

  const next = state.queueTail.then(runTask, runTask);
  state.queueTail = next.catch(() => {});
  return next;
}

/**
 * Deduplicates concurrent identical lookups while in-flight so simultaneous triggers
 * (e.g., poll creation + member sync) share a single outbound lookup.
 */
function coalesceLookup(cacheKey, fn) {
  if (!cacheKey) return fn();
  if (inFlightCoalesced.has(cacheKey)) {
    return inFlightCoalesced.get(cacheKey);
  }
  const promise = Promise.resolve()
    .then(fn)
    .finally(() => {
      if (inFlightCoalesced.get(cacheKey) === promise) {
        inFlightCoalesced.delete(cacheKey);
      }
    });
  inFlightCoalesced.set(cacheKey, promise);
  return promise;
}

/**
 * Parses Retry-After HTTP header into milliseconds when present.
 */
function parseRetryAfterMs(headers = {}) {
  if (!headers || typeof headers !== 'object') return null;
  const raw = headers['retry-after'] || headers['Retry-After'];
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.round(seconds * 1000);
  }
  const ts = Date.parse(String(raw));
  if (Number.isFinite(ts)) {
    const diff = ts - Date.now();
    return diff > 0 ? diff : null;
  }
  return null;
}

module.exports = {
  DEFAULT_PROVIDER_PACING,
  normalizeProviderKey,
  isLoopbackUrl,
  getProviderPacingConfig,
  setProviderPacingConfig,
  getCooldownInfo,
  recordSuccess,
  recordFailure,
  computeEffectiveDelay,
  schedule,
  coalesceLookup,
  parseRetryAfterMs,
  resetState,
  sleep
};
