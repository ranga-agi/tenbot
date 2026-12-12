'use strict';

/**
 * Poll Pinning Helpers
 *
 * Wraps Baileys WhatsApp pin/unpin message operations (`type: 1` pin, `type: 2` unpin)
 * and flag/value parsing for pin duration. Pinned polls are automatically unpinned
 * when play completes (using court booking duration, or play duration when court booking
 * is disabled), or at court closing time if `unpinAtClosingTime` is enabled on the poll.
 */

const {
  sendMessageAndVerifyAck,
  recordUnpinActivity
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
 * Pin a poll message in WhatsApp. Failures (e.g. non-admin, >3 pins in chat) are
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
    console.warn(`[pollPinning] Failed to pin poll ${messageKey.id} in ${targetJid}: ${err.message}`);
    return { pinned: false, error: err.message, messageKey, time };
  }
}

/**
 * Unpin a poll message in WhatsApp. Failures are caught and logged as warnings.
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
    console.warn(`[pollPinning] Failed to unpin poll ${messageKey.id} in ${targetJid}: ${err.message}`);
    return { unpinned: false, error: err.message, messageKey };
  }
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
};
