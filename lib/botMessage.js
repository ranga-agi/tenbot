/**
 * Outgoing bot message sender and recorder.
 * Handles dispatching messages via Baileys sock.sendMessage
 * and recording them into persistent messageHistory.
 */
const { getContentType, normalizeMessageContent } = require('@whiskeysockets/baileys');
const messageHistory = require('./messageHistory');

/**
 * Validates that a Baileys `quoted` WAMessage has both `key.id` and a `message`
 * with a resolvable content type. Without a valid `message`, Baileys's
 * `generateWAMessageFromContent` crashes with:
 *   TypeError: Cannot read properties of undefined (reading 'undefined')
 */
function isValidQuotedMessage(quoted) {
  if (!quoted || typeof quoted !== 'object') return false;
  if (!quoted.key || !quoted.key.id) return false;
  if (!quoted.message || typeof quoted.message !== 'object') return false;
  const normalized = normalizeMessageContent(quoted.message);
  return Boolean(getContentType(normalized));
}

/**
 * Strips `quoted` from Baileys send options if it lacks a valid message payload,
 * returning undefined when no other options remain.
 */
function sanitizeSendOptions(options) {
  if (!options || typeof options !== 'object') return options;
  if (!('quoted' in options)) return options;
  if (isValidQuotedMessage(options.quoted)) return options;
  const { quoted, ...rest } = options;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/**
 * Sends a message via sock.sendMessage and records it into messageHistory.
 * Does not mutate or wrap the socket.
 */
async function sendMessageAndRecord(sock, jid, content, options) {
  if (!sock || typeof sock.sendMessage !== 'function') return null;
  const safeOptions = sanitizeSendOptions(options);
  const result = safeOptions !== undefined
    ? await sock.sendMessage(jid, content, safeOptions)
    : await sock.sendMessage(jid, content);
  try {
    if (jid && content) {
      let textToSend = null;
      if (typeof content === 'string') {
        textToSend = content;
      } else if (content.text && typeof content.text === 'string') {
        textToSend = content.text;
      } else if (content.caption && typeof content.caption === 'string') {
        textToSend = content.caption;
      } else if (content.poll?.name) {
        textToSend = `[Poll: ${content.poll.name}]`;
      }
      if (textToSend && textToSend.trim()) {
        const sentId = result?.key?.id || null;
        messageHistory.recordMessage(jid, 'tenbot', textToSend.trim(), Date.now(), true, sentId);
      }
    }
  } catch (recordErr) {
    console.warn('⚠️ [sendMessageAndRecord] Failed to record outgoing message to messageHistory:', recordErr.message);
  }
  return result;
}

const sendAndRecordMessage = sendMessageAndRecord;

module.exports = {
  isValidQuotedMessage,
  sanitizeSendOptions,
  sendMessageAndRecord,
  sendAndRecordMessage
};
