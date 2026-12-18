'use strict';

/**
 * WhatsApp Socket Reliability Helpers
 *
 * 1. Serializes all outgoing sock.sendMessage calls through a per-socket FIFO queue
 *    to prevent concurrent Signal authState.keys.transaction / SessionEntry races.
 * 2. Verifies server <ack class="message"> frames on live Baileys sockets (sock.ws)
 *    before treating critical operations (poll creation, pin/unpin) as succeeded.
 * 3. Tracks per-chat unpin timestamps to enforce separation gaps between
 *    unpinning an old poll, creating a new poll, and pinning the new poll.
 */

let generateMessageIDV2 = null;
try {
  ({ generateMessageIDV2 } = require('@whiskeysockets/baileys'));
} catch (_) {
  generateMessageIDV2 = null;
}

const DEFAULT_ACK_TIMEOUT_MS = 10000;
const DEFAULT_UNPIN_POLL_GAP_MS = 2000;
const DEFAULT_POST_UNPIN_GAP_MS = 1500;
const DEFAULT_PIN_DELAY_MS = 2000;
const MAX_ACK_CACHE_SIZE = 500;

const rawSendMap = new WeakMap();
const sendQueueMap = new WeakMap();
const unpinTimestampByChat = new Map();

function delayMs(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, n));
}

function hasLiveWs(sock) {
  return Boolean(sock && sock.ws && typeof sock.ws.on === 'function');
}

function enqueueSocketOp(sock, fn) {
  if (!sock || typeof sock !== 'object') {
    return Promise.resolve().then(fn);
  }
  const prev = sendQueueMap.get(sock) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  sendQueueMap.set(sock, run.catch(() => {}));
  return run;
}

function wrapSocketSendQueue(sock) {
  if (!sock || typeof sock.sendMessage !== 'function') return sock;
  if (sock._waSendQueueWrapped) return sock;

  const rawSend = sock.sendMessage.bind(sock);
  rawSendMap.set(sock, rawSend);

  sock.sendMessage = (jid, content, options) => {
    return enqueueSocketOp(sock, () => rawSend(jid, content, options));
  };
  sock._waSendQueueWrapped = true;
  return sock;
}

function recordAckNode(sock, node) {
  if (!sock || !node?.attrs?.id) return;
  if (!(sock._ackCache instanceof Map)) {
    sock._ackCache = new Map();
  }
  const id = node.attrs.id;
  if (sock._ackCache.has(id)) {
    sock._ackCache.delete(id);
  }
  sock._ackCache.set(id, {
    attrs: { ...node.attrs },
    node,
    receivedAt: Date.now()
  });
  while (sock._ackCache.size > MAX_ACK_CACHE_SIZE) {
    const oldestKey = sock._ackCache.keys().next().value;
    if (oldestKey === undefined) break;
    sock._ackCache.delete(oldestKey);
  }
}

function attachAckTracker(sock) {
  if (!hasLiveWs(sock)) return sock;
  if (sock._ackTrackerAttached) return sock;

  if (!(sock._ackCache instanceof Map)) {
    sock._ackCache = new Map();
  }
  sock.ws.on('CB:ack,class:message', (node) => {
    recordAckNode(sock, node);
  });
  sock._ackTrackerAttached = true;
  return sock;
}

function getPreMessageId(sock, options = {}) {
  if (options?.messageId) return options.messageId;
  if (typeof generateMessageIDV2 === 'function') {
    return generateMessageIDV2(sock?.user?.id);
  }
  return null;
}

function removeWsListener(ws, event, listener) {
  if (!ws || !listener) return;
  if (typeof ws.off === 'function') {
    ws.off(event, listener);
  } else if (typeof ws.removeListener === 'function') {
    ws.removeListener(event, listener);
  }
}

function createAckError(messageId, attrs, node) {
  const errorCode = attrs?.error !== undefined && attrs?.error !== null ? String(attrs.error) : 'unknown';
  const err = new Error(`WhatsApp rejected message ${messageId} (ack error=${errorCode})`);
  err.ackError = errorCode;
  err.messageId = messageId;
  err.ackNode = node || null;
  return err;
}

function createAckTimeoutError(messageId, timeoutMs) {
  const err = new Error(`Timed out waiting for WhatsApp server ACK (${timeoutMs}ms) for message ${messageId}`);
  err.ackTimeout = true;
  err.messageId = messageId;
  return err;
}

async function sendMessageAndVerifyAck(sock, jid, content, options = {}, ackOpts = {}) {
  if (!sock || typeof sock.sendMessage !== 'function') {
    throw new Error('WhatsApp socket is not connected.');
  }

  const {
    ackTimeoutMs = DEFAULT_ACK_TIMEOUT_MS,
    requireAck = true,
    onMessageId = null
  } = ackOpts || {};

  return enqueueSocketOp(sock, async () => {
    const rawSend = rawSendMap.get(sock) || sock.sendMessage.bind(sock);
    const shouldVerifyAck = Boolean(requireAck && hasLiveWs(sock));

    if (!shouldVerifyAck) {
      const sent = await rawSend(jid, content, options);
      if (typeof onMessageId === 'function' && sent?.key?.id) {
        try { onMessageId(sent.key.id); } catch (_) {}
      }
      return sent;
    }

    const ws = sock.ws;
    if (ws.isClosed || ws.isClosing) {
      throw new Error('WhatsApp WebSocket is closed or closing before send.');
    }

    attachAckTracker(sock);

    const preMsgId = getPreMessageId(sock, options);
    if (typeof onMessageId === 'function' && preMsgId) {
      try { onMessageId(preMsgId); } catch (_) {}
    }
    const sendOptions = preMsgId ? { ...options, messageId: preMsgId } : (options || {});
    let targetMsgId = preMsgId;
    let settled = false;
    let timer = null;
    let resolveAck;
    let rejectAck;

    const ackPromise = new Promise((resolve, reject) => {
      resolveAck = resolve;
      rejectAck = reject;
    });

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      removeWsListener(ws, 'CB:ack,class:message', onCbAck);
      removeWsListener(ws, 'close', onWsClose);
      removeWsListener(ws, 'CB:xmlstreamend', onWsClose);
      if (preMsgId) removeWsListener(ws, `TAG:${preMsgId}`, onTagAck);
      if (targetMsgId && targetMsgId !== preMsgId) {
        removeWsListener(ws, `TAG:${targetMsgId}`, onTagAck);
      }
    };

    const settleFromNode = (node) => {
      if (settled || !node || !node.attrs) return;
      if (node.tag && node.tag !== 'ack') return;
      recordAckNode(sock, node);
      if (!targetMsgId || node.attrs.id !== targetMsgId) return;

      settled = true;
      cleanup();
      if (node.attrs.error) {
        rejectAck(createAckError(targetMsgId, node.attrs, node));
      } else {
        resolveAck({ ok: true, attrs: node.attrs, node });
      }
    };

    const onCbAck = (node) => {
      settleFromNode(node);
    };

    const onTagAck = (node) => {
      if (node?.tag === 'ack') {
        settleFromNode(node);
      }
    };

    const onWsClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectAck(new Error(`WhatsApp WebSocket closed before server ACK for message ${targetMsgId || 'unknown'}`));
    };

    ws.on('CB:ack,class:message', onCbAck);
    ws.on('close', onWsClose);
    ws.on('CB:xmlstreamend', onWsClose);
    if (preMsgId) {
      ws.on(`TAG:${preMsgId}`, onTagAck);
    }

    if (Number.isFinite(ackTimeoutMs) && ackTimeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        rejectAck(createAckTimeoutError(targetMsgId || 'unknown', ackTimeoutMs));
      }, ackTimeoutMs);
    }

    let sent;
    try {
      sent = await rawSend(jid, content, sendOptions);
    } catch (sendErr) {
      if (!settled) {
        settled = true;
        cleanup();
      }
      // Prevent unhandled rejection if ackPromise had no awaiting consumer yet
      ackPromise.catch(() => {});
      throw sendErr;
    }

    const actualId = sent?.key?.id || preMsgId;
    if (!actualId) {
      if (!settled) {
        settled = true;
        cleanup();
      }
      ackPromise.catch(() => {});
      throw new Error('WhatsApp did not return a message ID.');
    }

    if (typeof onMessageId === 'function' && actualId !== preMsgId) {
      try { onMessageId(actualId); } catch (_) {}
    }
    if (actualId !== targetMsgId) {
      targetMsgId = actualId;
      ws.on(`TAG:${targetMsgId}`, onTagAck);
    }

    // Check if the ACK already arrived during rawSend (e.g. while auth keys flushed to disk)
    if (!settled && sock._ackCache instanceof Map && sock._ackCache.has(targetMsgId)) {
      const cached = sock._ackCache.get(targetMsgId);
      settleFromNode(cached.node || { tag: 'ack', attrs: cached.attrs });
    }

    await ackPromise;
    return sent;
  });
}

function recordUnpinActivity(chatId, timestampMs = Date.now()) {
  if (!chatId) return;
  unpinTimestampByChat.set(chatId, timestampMs);
}

function getLastUnpinTimestamp(chatId) {
  if (!chatId) return null;
  return unpinTimestampByChat.get(chatId) ?? null;
}

function clearUnpinActivity(chatId) {
  if (!chatId) {
    unpinTimestampByChat.clear();
  } else {
    unpinTimestampByChat.delete(chatId);
  }
}

async function waitForUnpinPollGap(sock, chatId, minGapMs = undefined) {
  if (!chatId) return 0;
  const effectiveGapMs = (typeof minGapMs === 'number' && Number.isFinite(minGapMs))
    ? minGapMs
    : (hasLiveWs(sock) ? DEFAULT_UNPIN_POLL_GAP_MS : 0);
  if (effectiveGapMs <= 0) return 0;

  const lastUnpinMs = unpinTimestampByChat.get(chatId);
  if (!lastUnpinMs) return 0;

  const elapsed = Date.now() - lastUnpinMs;
  const remaining = effectiveGapMs - elapsed;
  if (remaining > 0) {
    await delayMs(remaining);
    return remaining;
  }
  return 0;
}

module.exports = {
  DEFAULT_ACK_TIMEOUT_MS,
  DEFAULT_UNPIN_POLL_GAP_MS,
  DEFAULT_POST_UNPIN_GAP_MS,
  DEFAULT_PIN_DELAY_MS,
  delayMs,
  hasLiveWs,
  enqueueSocketOp,
  wrapSocketSendQueue,
  attachAckTracker,
  sendMessageAndVerifyAck,
  recordUnpinActivity,
  getLastUnpinTimestamp,
  clearUnpinActivity,
  waitForUnpinPollGap
};
