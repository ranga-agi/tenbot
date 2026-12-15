'use strict';

/**
 * Poll Pinning Helpers
 *
 * Wraps Baileys WhatsApp pin/unpin message operations (`type: 1` pin, `type: 2` unpin)
 * and flag/value parsing for pin duration. Pinned polls and pinned matchups infographics
 * are automatically unpinned when play completes (using court booking duration, or play
 * duration when court booking is disabled), or at court closing time if `unpinAtClosingTime`
 * is enabled on the poll.
 */

const {
  sendMessageAndVerifyAck,
  recordUnpinActivity,
  DEFAULT_PIN_DELAY_MS,
  DEFAULT_POST_UNPIN_GAP_MS,
  hasLiveWs,
  delayMs
} = require('./waReliability');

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
 * Pin a message in WhatsApp. Failures (e.g. non-admin, >3 pins in chat) are
 * caught and logged as warnings so poll creation/management never aborts.
 */
async function pinPollMessage(sock, remoteJid, sentOrKeyOrPollId, { playAtMs = null, pinDuration = null, ackTimeoutMs = undefined } = {}) {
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
    await sendMessageAndVerifyAck(
      sock,
      targetJid,
      {
        pin: messageKey,
        type: PIN_TYPE_PIN,
        time,
      },
      {},
      ackTimeoutMs !== undefined ? { ackTimeoutMs } : undefined
    );
    return { pinned: true, messageKey, time };
  } catch (err) {
    console.warn(`[pollPinning] Failed to pin message ${messageKey.id} in ${targetJid}: ${err.message}`);
    return { pinned: false, error: err.message, messageKey, time };
  }
}

/**
 * Unpin a message in WhatsApp. Failures are caught and logged as warnings.
 */
async function unpinPollMessage(sock, remoteJid, sentOrKeyOrPollId, { ackTimeoutMs = undefined } = {}) {
  if (!sock || typeof sock.sendMessage !== 'function') {
    return { unpinned: false, reason: 'no_socket' };
  }
  const messageKey = buildMessageKey(remoteJid, sentOrKeyOrPollId);
  const targetJid = remoteJid || messageKey?.remoteJid;
  if (!messageKey || !targetJid) {
    return { unpinned: false, reason: 'invalid_key' };
  }
  try {
    await sendMessageAndVerifyAck(
      sock,
      targetJid,
      {
        pin: messageKey,
        type: PIN_TYPE_UNPIN,
      },
      {},
      ackTimeoutMs !== undefined ? { ackTimeoutMs } : undefined
    );
    recordUnpinActivity(targetJid);
    return { unpinned: true, messageKey };
  } catch (err) {
    console.warn(`[pollPinning] Failed to unpin message ${messageKey.id} in ${targetJid}: ${err.message}`);
    return { unpinned: false, error: err.message, messageKey };
  }
}

function hasPinnedInfographic(pollState) {
  if (!pollState) return false;
  if (pollState.infographicPinned && pollState.infographicMessageKey?.id) return true;
  if (Array.isArray(pollState.timeSlots)) {
    return pollState.timeSlots.some((s) => Boolean(s && s.infographicPinned && s.infographicMessageKey?.id));
  }
  return false;
}

function hasAnyPinnedMessage(pollState) {
  return Boolean(pollState && (pollState.pinned || hasPinnedInfographic(pollState)));
}

function collectPinnedMessageEntries(pollId, pollState) {
  const entries = [];
  if (!pollState) return entries;
  if (pollState.pinned) {
    entries.push({
      kind: 'poll',
      owner: pollState,
      keyOrId: pollState.messageKey || pollId
    });
  }
  if (pollState.infographicPinned) {
    entries.push({
      kind: 'infographic',
      owner: pollState,
      keyOrId: pollState.infographicMessageKey || null
    });
  }
  if (Array.isArray(pollState.timeSlots)) {
    for (const slot of pollState.timeSlots) {
      if (slot && slot.infographicPinned) {
        entries.push({
          kind: 'slot_infographic',
          owner: slot,
          keyOrId: slot.infographicMessageKey || null
        });
      }
    }
  }
  return entries;
}

function resolveInfographicPlayAtMs(pollState, slot = null) {
  if (slot) {
    if (typeof slot.playAtMs === 'number' && Number.isFinite(slot.playAtMs)) return slot.playAtMs;
    if (slot.playAt && slot.playAt !== 'unknown') {
      const parsed = new Date(slot.playAt).getTime();
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  const rawPlayAt = pollState?.latestPlayAt || pollState?.playAt;
  if (rawPlayAt && rawPlayAt !== 'unknown') {
    const parsed = new Date(rawPlayAt).getTime();
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

/**
 * Pin a newly posted matchups infographic for a poll (or time slot), unpinning any
 * superseded infographic for the same poll/slot first while intentionally leaving
 * the poll message itself pinned.
 */
async function pinMatchupsInfographic(sock, remoteJid, sentOrKey, options = {}) {
  const {
    pollState = null,
    slot = null,
    sessionStates = null,
    context = null,
    persistPolls = null,
    pinDelayMs = undefined,
    postUnpinGapMs = undefined,
    ackTimeoutMs = undefined
  } = options || {};

  if (!sock || typeof sock.sendMessage !== 'function') {
    return { pinned: false, reason: 'no_socket' };
  }
  const targetJid = remoteJid || pollState?.remoteJid;
  const messageKey = buildMessageKey(targetJid, sentOrKey);
  if (!messageKey || !targetJid) {
    return { pinned: false, reason: 'invalid_key' };
  }

  const ownersToCheck = slot
    ? [slot]
    : [...new Set([pollState, ...(Array.isArray(sessionStates) ? sessionStates : [])].filter(Boolean))];

  const resolvedAckTimeoutMs = ackTimeoutMs !== undefined ? ackTimeoutMs : context?.ackTimeoutMs;
  const gapMs = postUnpinGapMs ?? context?.postUnpinGapMs ?? (hasLiveWs(sock) ? DEFAULT_POST_UNPIN_GAP_MS : 0);

  let unpinnedPrevious = false;
  for (const owner of ownersToCheck) {
    if (owner.infographicPinned && owner.infographicMessageKey?.id && owner.infographicMessageKey.id !== messageKey.id) {
      const prevRes = await unpinPollMessage(sock, targetJid, owner.infographicMessageKey, {
        ackTimeoutMs: resolvedAckTimeoutMs
      });
      owner.infographicPinned = false;
      delete owner.infographicMessageKey;
      delete owner.infographicPinDuration;
      if (prevRes?.unpinned) {
        unpinnedPrevious = true;
        if (gapMs > 0) {
          await delayMs(gapMs);
        }
      }
    }
  }

  const effectivePinDelay = pinDelayMs ?? context?.pinDelayMs ?? (hasLiveWs(sock) ? DEFAULT_PIN_DELAY_MS : 0);
  if (!unpinnedPrevious && effectivePinDelay > 0) {
    await delayMs(effectivePinDelay);
  }

  const playAtMs = resolveInfographicPlayAtMs(pollState, slot);
  const pinDuration = pollState?.pinDuration || null;
  const pinRes = await pinPollMessage(sock, targetJid, messageKey, {
    playAtMs,
    pinDuration,
    ackTimeoutMs: resolvedAckTimeoutMs
  });

  if (pinRes.pinned) {
    const canonicalOwner = slot || (Array.isArray(sessionStates) && sessionStates[0]) || pollState;
    if (canonicalOwner) {
      canonicalOwner.infographicPinned = true;
      canonicalOwner.infographicMessageKey = pinRes.messageKey || messageKey;
      canonicalOwner.infographicPinDuration = pinRes.time;
    }
    if (pollState && pollState.unpinAttempts !== undefined) {
      delete pollState.unpinAttempts;
    }
    const persistFn = persistPolls || context?.persistPolls;
    if (typeof persistFn === 'function') {
      persistFn();
    }
  }

  return pinRes;
}

/**
 * Unpin a sequence of raw message keys/IDs with optional spacing on live WS.
 */
async function unpinMessageKeysSequentially(sock, remoteJid, keysOrIds, { ackTimeoutMs = undefined, postUnpinGapMs = undefined } = {}) {
  if (!sock || typeof sock.sendMessage !== 'function' || !Array.isArray(keysOrIds) || keysOrIds.length === 0) {
    return [];
  }
  const gapMs = postUnpinGapMs ?? (hasLiveWs(sock) ? 500 : 0);
  const results = [];
  for (let i = 0; i < keysOrIds.length; i++) {
    if (i > 0 && gapMs > 0) {
      await delayMs(gapMs);
    }
    const res = await unpinPollMessage(sock, remoteJid, keysOrIds[i], { ackTimeoutMs });
    results.push(res);
  }
  return results;
}

/**
 * Unpin both the poll itself (if pinned) and any tracked matchups infographics
 * belonging to `pollState` (including multi-time slot infographics).
 */
async function unpinPollAndInfographics(sock, remoteJid, pollId, pollState, options = {}) {
  const { context = null, ackTimeoutMs = undefined, postUnpinGapMs = undefined } = options || {};
  const entries = collectPinnedMessageEntries(pollId, pollState);
  if (entries.length === 0) {
    return { changed: false, pollUnpinned: false, infographicUnpinnedCount: 0, anyUnpinned: false };
  }

  const targetJid = remoteJid || pollState?.remoteJid;
  const resolvedAckTimeoutMs = ackTimeoutMs !== undefined ? ackTimeoutMs : context?.ackTimeoutMs;
  const gapMs = postUnpinGapMs ?? context?.postUnpinGapMs ?? (hasLiveWs(sock) ? 500 : 0);

  let changed = false;
  let pollUnpinned = false;
  let infographicUnpinnedCount = 0;
  let hadTransientError = false;
  let didUnpinAnyPreviously = false;

  for (const entry of entries) {
    if (didUnpinAnyPreviously && gapMs > 0) {
      await delayMs(gapMs);
    }
    const res = await unpinPollMessage(sock, targetJid, entry.keyOrId, { ackTimeoutMs: resolvedAckTimeoutMs });
    if (res?.unpinned) {
      didUnpinAnyPreviously = true;
      changed = true;
      if (entry.kind === 'poll') {
        entry.owner.pinned = false;
        pollUnpinned = true;
      } else {
        entry.owner.infographicPinned = false;
        delete entry.owner.infographicMessageKey;
        delete entry.owner.infographicPinDuration;
        infographicUnpinnedCount += 1;
      }
    } else if (res?.reason === 'invalid_key') {
      changed = true;
      if (entry.kind === 'poll') {
        entry.owner.pinned = false;
      } else {
        entry.owner.infographicPinned = false;
        delete entry.owner.infographicMessageKey;
        delete entry.owner.infographicPinDuration;
      }
    } else if (res?.reason !== 'no_socket' && res?.error) {
      hadTransientError = true;
    }
  }

  if (!hadTransientError) {
    if (pollState && pollState.unpinAttempts !== undefined) {
      delete pollState.unpinAttempts;
    }
  } else if (pollState) {
    pollState.unpinAttempts = (pollState.unpinAttempts || 0) + 1;
    if (pollState.unpinAttempts >= 3) {
      if (pollState.pinned) pollState.pinned = false;
      if (pollState.infographicPinned) {
        pollState.infographicPinned = false;
        delete pollState.infographicMessageKey;
        delete pollState.infographicPinDuration;
      }
      if (Array.isArray(pollState.timeSlots)) {
        for (const slot of pollState.timeSlots) {
          if (slot && slot.infographicPinned) {
            slot.infographicPinned = false;
            delete slot.infographicMessageKey;
            delete slot.infographicPinDuration;
          }
        }
      }
      delete pollState.unpinAttempts;
      changed = true;
    }
  }

  return {
    changed,
    pollUnpinned,
    infographicUnpinnedCount,
    anyUnpinned: pollUnpinned || infographicUnpinnedCount > 0
  };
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
  resolveBaileysPinSeconds,
  buildMessageKey,
  pinPollMessage,
  unpinPollMessage,
  hasPinnedInfographic,
  hasAnyPinnedMessage,
  collectPinnedMessageEntries,
  pinMatchupsInfographic,
  unpinMessageKeysSequentially,
  unpinPollAndInfographics,
};
