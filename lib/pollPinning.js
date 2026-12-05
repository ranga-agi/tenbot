'use strict';

/**
 * Poll Pinning Helpers
 *
 * Wraps Baileys WhatsApp pin/unpin message operations (`type: 1` pin, `type: 2` unpin),
 * flag/value parsing for pin duration and recurring pin counts, and rolling pinned
 * instance tracking on recurring poll schedules.
 */

const PIN_TYPE_PIN = 1;
const PIN_TYPE_UNPIN = 2;

// Valid WhatsApp Baileys pin durations in seconds: 24h, 7d, 30d
const PIN_DURATION_24H = 86400;
const PIN_DURATION_7D = 604800;
const PIN_DURATION_30D = 2592000;
const VALID_PIN_DURATIONS = [PIN_DURATION_24H, PIN_DURATION_7D, PIN_DURATION_30D];

/**
 * Parse a pin duration specification into Baileys duration seconds,
 * `null` (reset/auto/default), or `undefined` (unrecognized).
 *
 * Accepts: 24h / 1d / 86400, 7d / 1w / 604800, 30d / 1m / 2592000.
 */
function parsePinDuration(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw === 'number') {
    if (VALID_PIN_DURATIONS.includes(raw)) return raw;
    if (raw === 24) return PIN_DURATION_24H;
    if (raw === 7) return PIN_DURATION_7D;
    if (raw === 30) return PIN_DURATION_30D;
    return undefined;
  }
  const s = String(raw).trim().toLowerCase();
  if (!s) return undefined;
  if (/^(none|clear|remove|default|reset|auto)$/.test(s)) return null;
  if (/^(24h|24hr|24hrs|24hours?|1d|1day|86400s?)$/.test(s)) return PIN_DURATION_24H;
  if (/^(7d|7days?|1w|1wk|1week|168h|604800s?)$/.test(s)) return PIN_DURATION_7D;
  if (/^(30d|30days?|1mo|1month|720h|2592000s?)$/.test(s)) return PIN_DURATION_30D;
  return undefined;
}

function formatPinDuration(secs) {
  if (secs === PIN_DURATION_24H) return '24h';
  if (secs === PIN_DURATION_7D) return '7d';
  if (secs === PIN_DURATION_30D) return '30d';
  return secs ? `${secs}s` : 'auto';
}

/**
 * Parse a pin count specification.
 * Returns:
 * - integer >= 1: keep up to N latest pinned instances
 * - 0: disable pinning
 * - null: reset to default (1 pinned instance — unpins previous)
 * - undefined: invalid / unrecognized
 */
function parsePinCount(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || !Number.isInteger(raw) || raw < 0) return undefined;
    return raw;
  }
  const s = String(raw).trim().toLowerCase();
  if (!s) return undefined;
  if (/^(none|clear|remove|default|reset|auto|null)$/.test(s)) return null;
  if (/^\d+$/.test(s)) {
    const n = parseInt(s, 10);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }
  return undefined;
}

/**
 * Resolve the Baileys pin duration (in seconds) for a poll.
 * Uses explicit duration if valid, else 30d if play time is >7 days away, else 7d.
 */
function resolveBaileysPinSeconds(playAtMs, explicitDuration = null) {
  const parsed = parsePinDuration(explicitDuration);
  if (parsed && VALID_PIN_DURATIONS.includes(parsed)) return parsed;
  if (typeof playAtMs === 'number' && Number.isFinite(playAtMs)) {
    const deltaMs = playAtMs - Date.now();
    if (deltaMs > PIN_DURATION_7D * 1000) {
      return PIN_DURATION_30D;
    }
  }
  return PIN_DURATION_7D;
}

/**
 * Normalize a sent message result, message key, or pollId into a Baileys WAMessageKey.
 */
function buildMessageKey(remoteJid, sentOrKeyOrPollId) {
  if (!sentOrKeyOrPollId) return null;
  if (typeof sentOrKeyOrPollId === 'string') {
    if (!remoteJid) return null;
    return { remoteJid, fromMe: true, id: sentOrKeyOrPollId };
  }
  if (sentOrKeyOrPollId.key && sentOrKeyOrPollId.key.id) {
    return {
      ...sentOrKeyOrPollId.key,
      remoteJid: sentOrKeyOrPollId.key.remoteJid || remoteJid,
    };
  }
  if (sentOrKeyOrPollId.id) {
    return {
      ...sentOrKeyOrPollId,
      remoteJid: sentOrKeyOrPollId.remoteJid || remoteJid,
    };
  }
  return null;
}

/**
 * Pin a poll message in WhatsApp. Failures (e.g. non-admin, >3 pins in chat) are
 * caught and logged as warnings so poll creation/management never aborts.
 */
async function pinPollMessage(sock, remoteJid, sentOrKeyOrPollId, { playAtMs = null, pinDuration = null } = {}) {
  if (!sock || typeof sock.sendMessage !== 'function') {
    return { pinned: false, reason: 'no_socket' };
  }
  const messageKey = buildMessageKey(remoteJid, sentOrKeyOrPollId);
  const targetJid = remoteJid || messageKey?.remoteJid;
  if (!messageKey || !targetJid) {
    return { pinned: false, reason: 'invalid_key' };
  }
  const time = resolveBaileysPinSeconds(playAtMs, pinDuration);
  try {
    await sock.sendMessage(targetJid, {
      pin: messageKey,
      type: PIN_TYPE_PIN,
      time,
    });
    return { pinned: true, messageKey, time };
  } catch (err) {
    console.warn(`[pollPinning] Failed to pin poll ${messageKey.id} in ${targetJid}: ${err.message}`);
    return { pinned: false, error: err.message, messageKey, time };
  }
}

/**
 * Unpin a poll message in WhatsApp. Failures are caught and logged as warnings.
 */
async function unpinPollMessage(sock, remoteJid, sentOrKeyOrPollId) {
  if (!sock || typeof sock.sendMessage !== 'function') {
    return { unpinned: false, reason: 'no_socket' };
  }
  const messageKey = buildMessageKey(remoteJid, sentOrKeyOrPollId);
  const targetJid = remoteJid || messageKey?.remoteJid;
  if (!messageKey || !targetJid) {
    return { unpinned: false, reason: 'invalid_key' };
  }
  try {
    await sock.sendMessage(targetJid, {
      pin: messageKey,
      type: PIN_TYPE_UNPIN,
    });
    return { unpinned: true, messageKey };
  } catch (err) {
    console.warn(`[pollPinning] Failed to unpin poll ${messageKey.id} in ${targetJid}: ${err.message}`);
    return { unpinned: false, error: err.message, messageKey };
  }
}

/**
 * Trim `sched.pinnedInstances` from the oldest end until at most `maxPinned`
 * entries remain, unpinning each removed poll in WhatsApp and marking
 * `activePolls.get(id).pinned = false`.
 */
async function trimSchedulePinnedInstances({
  sock = null,
  sched,
  maxPinned = 0,
  activePolls = null,
  excludePollId = null,
} = {}) {
  if (!sched || !Array.isArray(sched.pinnedInstances) || sched.pinnedInstances.length === 0) {
    return [];
  }
  const limit = Math.max(0, Number.isFinite(maxPinned) ? maxPinned : 0);
  const unpinnedEntries = [];

  // Keep any excluded poll intact while trimming oldest others first
  const keptExcluded = [];
  const candidates = [];
  for (const entry of sched.pinnedInstances) {
    if (!entry || !entry.pollId) continue;
    if (excludePollId && entry.pollId === excludePollId) {
      keptExcluded.push(entry);
    } else {
      candidates.push(entry);
    }
  }

  const targetCandidateCount = Math.max(0, limit - keptExcluded.length);
  while (candidates.length > targetCandidateCount) {
    const oldest = candidates.shift();
    const targetJid = oldest.remoteJid || sched.groupId;
    const keyOrId = oldest.messageKey || oldest.pollId;
    await unpinPollMessage(sock, targetJid, keyOrId);
    if (activePolls && typeof activePolls.get === 'function') {
      const ps = activePolls.get(oldest.pollId);
      if (ps) {
        ps.pinned = false;
      }
    }
    unpinnedEntries.push(oldest);
  }

  sched.pinnedInstances = [...candidates, ...keptExcluded];
  return unpinnedEntries;
}

/**
 * Register and pin a newly created poll instance on a recurring schedule.
 *
 * CRITICAL ORDER: Unpins excess older instances BEFORE pinning the new poll so
 * that WhatsApp's 3-pin-per-chat cap doesn't block the new pin when the chat is
 * already at capacity. Should only be called AFTER the new poll was created and
 * sent successfully.
 */
async function registerPinnedPollOnSchedule({
  sock = null,
  scheduleId = null,
  sched,
  pollId,
  remoteJid,
  messageKey = null,
  playAtMs = null,
  pinDuration = null,
  activePolls = null,
} = {}) {
  if (!sched || !pollId) {
    return { pinned: false, unpinned: [] };
  }
  if (!Array.isArray(sched.pinnedInstances)) {
    sched.pinnedInstances = [];
  }

  const effectivePinCount = Math.max(1, sched.pinCount || 1);
  // Deduplicate if this pollId is already in pinnedInstances
  const alreadyPresent = sched.pinnedInstances.some((e) => e && e.pollId === pollId);
  const maxBeforeNew = alreadyPresent ? effectivePinCount : Math.max(0, effectivePinCount - 1);

  const unpinned = await trimSchedulePinnedInstances({
    sock,
    sched,
    maxPinned: maxBeforeNew,
    activePolls,
    excludePollId: pollId,
  });

  const resolvedKey = buildMessageKey(remoteJid || sched.groupId, messageKey || pollId);
  const pinRes = await pinPollMessage(
    sock,
    remoteJid || sched.groupId,
    resolvedKey || pollId,
    {
      playAtMs,
      pinDuration: pinDuration !== undefined && pinDuration !== null ? pinDuration : sched.pinDuration,
    }
  );

  if (pinRes.pinned) {
    if (!alreadyPresent) {
      sched.pinnedInstances.push({
        pollId,
        remoteJid: remoteJid || sched.groupId,
        messageKey: pinRes.messageKey || resolvedKey,
        createdAt: Date.now(),
        scheduleId: scheduleId || sched.id || undefined,
      });
    }
    if (activePolls && typeof activePolls.get === 'function') {
      const ps = activePolls.get(pollId);
      if (ps) {
        ps.pinned = true;
        ps.pinDuration = pinRes.time;
        if (pinRes.messageKey) ps.messageKey = pinRes.messageKey;
      }
    }
  }

  return {
    pinned: pinRes.pinned,
    time: pinRes.time,
    messageKey: pinRes.messageKey,
    error: pinRes.error,
    unpinned,
  };
}

/**
 * Remove a pollId from `sched.pinnedInstances` (e.g. on deletion, skip, or expiry).
 * Looks up via `pollState.scheduleId` first, then scans `context.recurringPolls`.
 */
function removePollFromSchedulePins(pollId, pollState, context) {
  if (!pollId || !context || !context.recurringPolls) return false;
  let changed = false;

  const cleanSchedule = (sched) => {
    if (!sched || !Array.isArray(sched.pinnedInstances)) return;
    const before = sched.pinnedInstances.length;
    sched.pinnedInstances = sched.pinnedInstances.filter((e) => e && e.pollId !== pollId);
    if (sched.pinnedInstances.length !== before) {
      changed = true;
    }
  };

  if (pollState && pollState.scheduleId) {
    const sched = context.recurringPolls.get(pollState.scheduleId);
    cleanSchedule(sched);
  }

  if (!changed) {
    for (const sched of context.recurringPolls.values()) {
      cleanSchedule(sched);
    }
  }

  return changed;
}

module.exports = {
  PIN_TYPE_PIN,
  PIN_TYPE_UNPIN,
  PIN_DURATION_24H,
  PIN_DURATION_7D,
  PIN_DURATION_30D,
  VALID_PIN_DURATIONS,
  parsePinDuration,
  formatPinDuration,
  parsePinCount,
  resolveBaileysPinSeconds,
  buildMessageKey,
  pinPollMessage,
  unpinPollMessage,
  trimSchedulePinnedInstances,
  registerPinnedPollOnSchedule,
  removePollFromSchedulePins,
};
