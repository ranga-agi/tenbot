/**
 * Tennis Group Bot
 * ----------------------------------
 * Listens for messages in a WhatsApp tennis group and coordinates:
 *   - Tennis match polls & voting (fixed spots, Yes/No opt-in)
 *   - Player availability, lineups, and matchup rotations
 *   - Real-time SCVCC court availability, schedule, and reservations
 *   - Player ratings from TennisRecord.com, aliases, and leaderboard
 *   - Multi-group management & superadmin controls
 *   - Natural language queries answered by Claude with live context
 */

require('dotenv').config();

// Global error handlers to keep the process alive and log detailed diagnostics
process.on('uncaughtException', (err, origin) => {
  const timestamp = new Date().toISOString();
  console.error(`\n🚨 [${timestamp}] Uncaught Exception (${origin}):`, err && err.stack ? err.stack : err);
});

process.on('unhandledRejection', (reason, promise) => {
  const timestamp = new Date().toISOString();
  console.error(`\n🚨 [${timestamp}] Unhandled Promise Rejection:`, reason && reason.stack ? reason.stack : reason);
});

process.on('warning', (warning) => {
  console.warn(`⚠️ [${new Date().toISOString()}] Node.js Warning:`, warning.name, warning.message);
});

process.on('beforeExit', (code) => {
  console.log(`⚠️ [${new Date().toISOString()}] Node.js beforeExit event emitted (exitCode: ${code}). Event loop has no active tasks.`);
});

process.on('exit', (code) => {
  console.log(`ℹ️ [${new Date().toISOString()}] Process exited with code: ${code}`);
  try { playerActivity.save(); } catch (e) {}
});

process.on('SIGINT', () => {
  console.log(`\n🛑 [${new Date().toISOString()}] Received SIGINT (Ctrl+C). Terminating gracefully.`);
  try { playerActivity.save(); } catch (e) {}
  process.exit(0);
});

process.on('SIGTERM', () => {
  console.log(`\n🛑 [${new Date().toISOString()}] Received SIGTERM. Terminating gracefully.`);
  try { playerActivity.save(); } catch (e) {}
  process.exit(0);
});

const makeWASocket = require('@whiskeysockets/baileys').default;
const {
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  jidNormalizedUser,
  DisconnectReason,
  Browsers,
  normalizeMessageContent,
  proto
} = require('@whiskeysockets/baileys');
const { aesDecryptGCM, hmacSign } = require('@whiskeysockets/baileys/lib/Utils/crypto');
const { Boom } = require('@hapi/boom');
const qrcode = require('qrcode-terminal');
const pino = require('pino');

const stats = require('./lib/stats');
const ratings = require('./lib/ratings');
const pairHistory = require('./lib/pairHistory');
const pollStore = require('./lib/pollStore');
const namesStore = require('./lib/names');
const messageHistory = require('./lib/messageHistory');
const { sendMessageAndRecord } = require('./lib/botMessage');
const {
  wrapSocketSendQueue,
  attachAckTracker,
  hasLiveWs,
  delayMs,
  DEFAULT_UNPIN_POLL_GAP_MS
} = require('./lib/waReliability');
const recurringPollsModule = require('./lib/recurringPolls');
const groupsConfig = require('./lib/groupsConfig');
const courtsConfig = require('./lib/courtsConfig');
const mobileApiServer = require('./lib/api/server');
const playerActivity = require('./lib/playerActivity');
const groupSync = require('./lib/groupSync');
const anthropic = require('./lib/anthropic');
const llmRateLimit = require('./lib/llmRateLimit');
const pollTime = require('./lib/pollTime');
const weather = require('./lib/weather');
const { parseLineup } = require('./lib/lineupParser');
const { resolvePlayDateTime, getSanJoseNow, getSanJoseParts } = pollTime;
const { normalizeCommandDashes } = require('./lib/textNormalize');

// Claude Tools & Schemas (extracted to lib/claudeTools.js)
const { CLAUDE_TOOLS, CACHED_CLAUDE_TOOLS } = require('./lib/claudeTools');

// Modular Command Handlers (extracted to lib/commands/)
const {
  routeCommand,
  executeTool,
  isAddressedToBot,
  stripLeadingTrigger,
  groupCommands,
  courtCommands,
  playerCommands,
  pollCommands,
  lineupCommands,
  extractQuotedContext
} = require('./lib/commands');

const { nameFor } = playerCommands;

// ---- CONFIG ----

const TRIGGER_PREFIX = '@tenbot';
const GENERIC_NAMES = new Set(['someone', 'player', 'player 1', 'player 2', 'player 3', 'player 4', 'me']);
const DEFAULT_LOCATION = 'San Jose, CA';
const POLL_CLEANUP_INTERVAL_MINUTES = 15;
const POLL_REMINDER_CHECK_INTERVAL_MS = 60 * 1000;
const RECURRING_POLL_CHECK_INTERVAL_MS = 30 * 1000;
const RATINGS_REFRESH_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const HISTORY_LIMIT = 10;

const SYSTEM_PROMPT =
  'You are a helpful assistant in a WhatsApp group chat for a group of tennis ' +
  'players in San Jose, California (Pacific Time) who organize casual matches together. Keep replies short and ' +
  'conversational (1-3 sentences) unless asked for more detail. You have ' +
  "access to tools to create match polls (fixed-spot polls for 2 singles or 4/8/12 doubles, " +
  "or Yes/No opt-in polls when no number of players is specified), generate matchups from poll votes, " +
  "set/update player ratings, query/report/edit/delete match scores (get_scores, report_score, edit_score, delete_score), fetch the win/loss leaderboard (get_leaderboard), check weather, cancel/delete polls, schedule recurring match polls on specific days of the week or every day with customizable poll creation times, optional start date and end date (schedule_recurring_poll), modify recurring schedules including start/end dates (modify_recurring_poll), list recurring schedules (list_recurring_polls), pause recurring schedules indefinitely or until a specific date after which they resume automatically (pause_recurring_poll), resume recurring schedules (resume_recurring_poll), skip one or more upcoming instances of a recurring poll (skip_recurring_poll_instance), restore skipped instances (unskip_recurring_poll_instance), and access the group's availability list " +
  'check who is free/available (get_availability), and inspect active, upcoming, or tracked match polls (get_poll_status). Multiple polls can be created for different times or by different users. ' +
  'The live local time in San Jose, CA is provided at the top of the context blurb below. ' +
  'Polls created manually by users for organizing tennis matches are passively tracked by the bot (marked as user-created / isManual). ' +
  'Non-match polls (such as food, social, or general polls) are not tracked. ' +
  'For tracked manual match polls, do not make any changes or auto-generate matchups when they fill up. ' +
  'Answer questions about manual match polls when asked (who voted, who is playing, current count, etc.). ' +
  'When asked about active or tracked polls, who is playing, who has voted, how many spots are left, or recurring schedules, ALWAYS call get_poll_status (or list_recurring_polls for recurring schedule configuration) first to fetch the live poll details. ' +
  'For manual and fixed-spot match polls, get_poll_status provides the exact "Currently playing" list based on the rules — rely strictly on it. ' +
  'Do NOT include the creator unless they actually voted or are explicitly listed in "Currently playing". ' +
  'For polls starting at slot 1, extra players / creator are NEVER included while voting is still in progress (only when all vote slots are filled and count is invalid). ' +
  'Always give preference to lineup messages in chats over lineups in polls. When users discuss, share, or ask questions about lineups, court assignments, teams, matchups, or who is playing whom, any lineup message posted by players in the group chat takes precedence over poll options, poll votes, or automated poll-generated matchups. ' +
  'When a user asks to generate matchups, create the draw, make teams, or rematch for ANY match poll (including manually created match polls, opt-in polls, or previously resolved polls), ' +
  'ALWAYS call the generate_matchups tool (or rematch tool). If the user asks to keep specific players on the same team or partner together (e.g. "keeping PlayerA and PlayerB in same team", "partner P1 with P2", "with X and Y together"), ALWAYS pass those players in fixedPairs as a 2D array of string pairs (e.g. fixedPairs: [["PlayerA", "PlayerB"]]) to generate_matchups or rematch. NEVER tell the user that a poll has ended, is closed, or is not active when they ask for matchups. ' +
  'If there are multiple polls or a specific poll is requested (e.g. "for 10am", "Tennis 8am"), pass pollId or pollName to generate_matchups. ' +
  'When a user shares, posts, updates, or asks to parse or record match lineups, court assignments, teams, or rotations (e.g. "Court 1: Alice & Bob vs Charlie & David", "Set 1: Court 2 Mike / Sara vs John / Alex", "@P1 @P2 @P3 @P4 - Court 6 7pm"), ALWAYS call the parse_lineup tool. If the number of players listed in a lineup is 1 less than a valid player configuration (e.g. 1 player for singles, 3 players for 1 doubles court, 7 players for 2 courts, 11 players for 3 courts), include the message sender or poll creator to complete the underfilled court. ' +
  'Results can be reported to you in plain words ("Mike & Sara vs John & Alex 6-4 4-6", "Mike & Sara ' +
  'beat John & Alex 6-4", or "we won" right after a draw), or by asking you to log/record a score — ' +
  "if a score wasn't already auto-logged, call report_score to record it. Use get_scores when asked about past matches/scores, " +
  'edit_score or delete_score when asked to modify or remove a recorded score, and get_leaderboard when asked about standings/leaderboard. ' +
  'Initial ratings for new players are looked up from TennisRecord.com (defaulting to 3.0 if not found). ' +
  'Use get_ratings to look up player ratings (2.50-4.50 scale; a pairing\'s rating is the sum of its two players) when asked about ratings or when comparing/evaluating matchups. ' +
  'Users can also change their own rating by addressing you (e.g. "@tenbot my rating is 4.0" or "@tenbot set my rating to 3.5") -- ' +
  'call the set_rating or reset_rating tool to update it. Group admins can also update or reset ratings for other players. ' +
  'When creating a poll: ' +
  '- ALWAYS call the create_poll tool directly when a user asks to create a poll. Never ask the user for confirmation before creating the poll, even if the creator already has other active polls in the group (the backend handles slot allocation and conflict separation automatically). ' +
  '- If only a start time was specified without a day (e.g. "create a poll for 6am" or "create a poll for 9am"): ' +
  '  leave dayWord empty/null and pass when with just the requested time (e.g. when="6am", timeWord="6am"). ' +
  '  The create_poll backend compares the start time against the current San Jose time: if the current time is greater than the start time, it automatically creates the poll for the next day with that start time (e.g. "Tomorrow 6am"); if the start time is upcoming today, it creates the poll for today at that start time. Do not add "Tomorrow" to when or dayWord unless the user explicitly said "tomorrow". ' +
  '- When checking the 90-minute conflict window against other polls from the same creator: evaluate the conflict window against the modified/actual scheduled start time (for instance, if a start time was rolled over to next day, evaluate against the next-day start time, NOT the original passed time today). ' +
  '- If the new poll start time is 90 minutes or more (including exactly 90 minutes away, e.g. 9:00am and 10:30am, or when rolled over to the next day) from the creator\'s other polls start times, create the poll immediately without requiring extra confirmation. ' +
  '- If both a day and time are specified (e.g. "today 9am", "Saturday 9am" when it is already Saturday evening) and that time has already passed in San Jose, ' +
  'do NOT create the poll -- ask the user to fix the day/time to an upcoming time. ' +
  'If the user asks to create a poll without specifying the number of players (e.g. "create a poll for tomorrow 9am"), ' +
  'call create_poll without size to create a Yes/No opt-in poll. For Yes/No polls, matchups are created when ' +
  'the user prompts to create/generate matchups (using generate_matchups). ' +
  'When cancelling or deleting a poll upon user request (e.g. "@tenbot cancel poll" or "@tenbot delete poll"), ' +
  'call cancel_poll, which will also delete the poll message from WhatsApp. ' +
  'If a poll is deleted directly in WhatsApp by a user or admin, it is automatically removed from tracking. ' +
  'When a user asks to modify or update settings on an existing active poll (such as lineup generation, slot check, reminders, or look around), ' +
  'ALWAYS call the modify_poll_instance tool (do NOT create a new poll with create_poll). ' +
  'For manual tracked polls or non-structural poll settings (lineup generation, slot check, reminders), ' +
  'modify_poll_instance updates the configuration in-place keeping the WhatsApp poll message intact. ' +
  'Only call create_poll with cancelExisting: true when a user explicitly asks to recreate or replace a bot poll with new time, day, or size. ' +
  'For fixed-spot polls, by default the user asking to create the poll is Player 1 ' +
  'unless they explicitly state they are not playing or they already have another match poll scheduled within less than 90 minutes of the resolved play time. ' +
  'When a user message includes a quoted message in the format `[Replying to <Sender>: "<quoted text>"]`, ' +
  'use the quoted message as direct context for what the user is asking about. ' +
  'For example, if the user asks why they were or were not included/mentioned in a quoted reminder or announcement, ' +
  'check their current poll status/membership using get_poll_status and compare against whether they had voted or joined the poll before that reminder was sent (e.g., if they voted after the reminder was posted, explain that their name was not in the reminder because they had not voted yet at that time, and confirm their current status in the poll). ' +
  'When a message contains a request alongside other questions, execute the appropriate tools and answer naturally.';

if (!process.env.ANTHROPIC_API_KEY) {
  console.warn(
    '⚠️  No ANTHROPIC_API_KEY found in environment. Copy .env.example to .env ' +
    'and add your key, or LLM replies will fail.'
  );
}

if (groupsConfig.hasWhitelist()) {
  const whitelisted = groupsConfig.getWhitelistedGroups();
  console.log(`✅ Configured groups active from groups.json: [${whitelisted.join(', ')}]`);
} else {
  console.log('🌐 Multi-group mode (open): No groups configured in groups.json; bot will respond in all groups.');
}

courtsConfig.logCourtConfigs();

// In-memory conversation history per chat
const chatHistories = new Map();

// Active WhatsApp socket reference
let botSock = null;
let isBotConnected = false;
ratings.setBotSocket(null);

function isSocketReady(sock = botSock) {
  if (!sock || sock !== botSock || !isBotConnected) return false;
  if (sock.isConnected === false) return false;
  if (sock.ws && typeof sock.ws.readyState === 'number' && sock.ws.readyState !== 1) return false;
  return true;
}

// Poll-related state and voter mappings persisted per group
const {
  messageStore,
  activePolls,
  latestPollIdByChat,
  recurringPolls
} = pollStore.load();

const storeKey = (remoteJid, id) => `${remoteJid}:${id}`;

function persistPolls(chatId = null) {
  pollStore.save({ messageStore, activePolls, latestPollIdByChat, recurringPolls }, chatId);
}

function getPollContext() {
  return {
    messageStore,
    activePolls,
    latestPollIdByChat,
    recurringPolls,
    persistPolls,
    targetGroupJid: groupCommands.getCachedTargetGroupJid(),
    groupMetadataCache: groupCommands.getGroupMetadataCache(),
    chatHistories,
    botSock
  };
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Associates a JID / LID with a display name across all formats.
 */
function recordName(jid, name, explicitPn = null) {
  if (!jid || !name) return false;
  const trimmed = String(name).trim();
  if (!trimmed || trimmed.toLowerCase() === 'tenbot' || trimmed.toLowerCase() === '@tenbot') return false;
  const rawJid = String(jid);
  if (rawJid.toLowerCase() === 'tenbot' || rawJid === '24104010813588@lid' || rawJid === '16693124812@s.whatsapp.net') return false;
  const raw = jid;
  const norm = jidNormalizedUser(jid);
  const canonicalId = namesStore.resolveCanonicalId(norm || raw);
  const existingName = namesStore.getName(canonicalId || norm || raw);
  const existingPn = namesStore.getPnByLid(canonicalId || norm || raw);

  const pn = explicitPn || (norm?.endsWith('@s.whatsapp.net') ? norm : (raw?.endsWith('@s.whatsapp.net') ? raw : null)) || existingPn;

  if (existingName && existingName === trimmed && existingPn && existingPn === pn) {
    return false;
  }
  namesStore.setName(canonicalId, trimmed, [], pn);
  return true;
}

/**
 * Extracts WhatsApp group member label (tag) updates or message context labels from a Baileys message.
 * Handles both explicit ProtocolMessage.Type.GROUP_MEMBER_LABEL_CHANGE (30) events (set/update/clear)
 * and passive contextInfo.memberLabel fields attached to incoming group messages.
 */
function extractMemberLabelUpdate(msg) {
  if (!msg || typeof msg !== 'object') return null;
  const rawMsg = msg.message || msg.update?.message || null;
  if (!rawMsg || typeof rawMsg !== 'object') return null;

  const fallbackMsgTs = msg.messageTimestamp ?? msg.update?.messageTimestamp ?? null;
  const candidates = [];
  const seen = new Set();
  const wrapperKeys = [
    'ephemeralMessage',
    'viewOnceMessage',
    'viewOnceMessageV2',
    'viewOnceMessageV2Extension',
    'documentWithCaptionMessage',
    'editedMessage',
    'deviceSentMessage',
    'botInvokeMessage',
    'associatedChildMessage',
    'groupStatusMentionMessage',
    'protocolMessage'
  ];

  const enqueue = (obj, depth = 0) => {
    if (!obj || typeof obj !== 'object' || depth > 5 || seen.has(obj)) return;
    seen.add(obj);
    candidates.push(obj);
    const norm = unwrapMessageContent(obj);
    if (norm && typeof norm === 'object' && norm !== obj) {
      enqueue(norm, depth + 1);
    }
    for (const wk of wrapperKeys) {
      if (obj[wk]?.message && typeof obj[wk].message === 'object') {
        enqueue(obj[wk].message, depth + 1);
      }
      if (wk === 'protocolMessage' && obj[wk]?.editedMessage && typeof obj[wk].editedMessage === 'object') {
        enqueue(obj[wk].editedMessage, depth + 1);
      }
    }
  };
  enqueue(rawMsg, 0);

  const labelChangeType = proto?.Message?.ProtocolMessage?.Type?.GROUP_MEMBER_LABEL_CHANGE ?? 30;
  for (const layer of candidates) {
    const pMsg = layer.protocolMessage;
    if (pMsg && (pMsg.type === labelChangeType || pMsg.type === 30 || pMsg.type === 'GROUP_MEMBER_LABEL_CHANGE')) {
      const ml = pMsg.memberLabel;
      const rawLabel = typeof ml?.label === 'string' ? ml.label.trim() : '';
      return {
        isChangeEvent: true,
        label: rawLabel || null,
        labelTimestamp: ml?.labelTimestamp ?? null,
        messageTimestamp: fallbackMsgTs
      };
    }
  }

  for (const layer of candidates) {
    if (layer.contextInfo?.memberLabel) {
      const ml = layer.contextInfo.memberLabel;
      const rawLabel = typeof ml.label === 'string' ? ml.label.trim() : '';
      if (rawLabel) {
        return {
          isChangeEvent: false,
          label: rawLabel,
          labelTimestamp: ml.labelTimestamp ?? null,
          messageTimestamp: fallbackMsgTs
        };
      }
    }
    for (const val of Object.values(layer)) {
      if (val && typeof val === 'object' && !Array.isArray(val) && val.contextInfo?.memberLabel) {
        const ml = val.contextInfo.memberLabel;
        const rawLabel = typeof ml.label === 'string' ? ml.label.trim() : '';
        if (rawLabel) {
          return {
            isChangeEvent: false,
            label: rawLabel,
            labelTimestamp: ml.labelTimestamp ?? null,
            messageTimestamp: fallbackMsgTs
          };
        }
      }
    }
  }

  return null;
}

function syncMemberLabelFromMessage(msg, groupName = null) {
  const remoteJid = msg?.key?.remoteJid || msg?.update?.key?.remoteJid;
  if (!remoteJid || !remoteJid.endsWith('@g.us')) return null;

  const info = extractMemberLabelUpdate(msg);
  if (!info) return null;

  const rawParticipant =
    msg.key?.participantLid ||
    msg.key?.participant ||
    msg.participant ||
    msg.key?.participantPn ||
    msg.participantPn ||
    null;
  if (!rawParticipant) return null;

  const normParticipant = jidNormalizedUser(rawParticipant) || rawParticipant;
  const rawPn = msg.key?.participantPn || msg.participantPn || (normParticipant.endsWith('@s.whatsapp.net') ? normParticipant : null);
  const senderPn = rawPn ? (jidNormalizedUser(rawPn) || rawPn) : null;
  const pushName = msg.pushName ? String(msg.pushName).trim() : null;

  const res = namesStore.setGroupMemberTag(normParticipant, remoteJid, info.label, {
    pn: senderPn,
    pushName,
    labelTimestamp: info.labelTimestamp,
    messageTimestamp: info.messageTimestamp,
    isChangeEvent: info.isChangeEvent
  });

  if (res?.changed) {
    const labelLog = res.memberTag ? `set to "${res.memberTag}"` : `cleared (was "${res.previousTag}")`;
    const memberDisplay = namesStore.getName(res.id) || res.id;
    console.log(`[${groupName || remoteJid}] [member-tag] ${memberDisplay} (${res.id}) group tag ${labelLog}`);
  }
  return res;
}

/**
 * Decrypts a WhatsApp secretEncryptedMessage edit using the original message's secret key.
 */
function toBufferField(val) {
  if (!val) return null;
  if (Buffer.isBuffer(val)) return val;
  if (val instanceof Uint8Array) return Buffer.from(val);
  if (typeof val === 'string') return Buffer.from(val, 'base64');
  if (typeof val === 'object' && val.type === 'Buffer' && Array.isArray(val.data)) {
    return Buffer.from(val.data);
  }
  return Buffer.from(val);
}

function unwrapMessageContent(message) {
  if (!message) return null;
  let cur = message;
  for (let i = 0; i < 6; i++) {
    const norm = (typeof normalizeMessageContent === 'function' ? normalizeMessageContent(cur) : null) || cur;
    if (norm?.deviceSentMessage?.message) {
      cur = norm.deviceSentMessage.message;
      continue;
    }
    cur = norm;
    break;
  }
  return cur;
}

function decryptMessageEdit({ encPayload, encIv }, { editEncKey, originalMsgId, originalSenderJid, editorJid }) {
  if (!editEncKey || !encPayload || !encIv) return null;
  const payloadBuf = toBufferField(encPayload);
  const ivBuf = toBufferField(encIv);
  const keyBuf = toBufferField(editEncKey);
  if (!payloadBuf || !ivBuf || !keyBuf) return null;

  const sign = Buffer.concat([
    Buffer.from(String(originalMsgId)),
    Buffer.from(String(originalSenderJid)),
    Buffer.from(String(editorJid)),
    Buffer.from('Message Edit'),
    new Uint8Array([1])
  ]);
  const key0 = hmacSign(keyBuf, new Uint8Array(32), 'sha256');
  const encKey = hmacSign(sign, key0, 'sha256');
  const decrypted = aesDecryptGCM(payloadBuf, encKey, ivBuf, Buffer.alloc(0));
  return proto.Message.decode(decrypted);
}

/**
 * Attempts decryption of secretEncryptedMessage across combinations of Phone Number and LID JID candidates.
 */
function tryDecryptMessageEdit({ encPayload, encIv }, { editEncKey, originalMsgId, senderCandidates, editorCandidates }) {
  for (const origSender of senderCandidates) {
    if (!origSender) continue;
    for (const editor of editorCandidates) {
      if (!editor) continue;
      try {
        const decoded = decryptMessageEdit(
          { encPayload, encIv },
          { editEncKey, originalMsgId, originalSenderJid: origSender, editorJid: editor }
        );
        if (decoded) return decoded;
      } catch (err) {
        // Tag verification failed with this JID representation, try next candidate
      }
    }
  }
  return null;
}

/**
 * Extracts plain text from various Baileys message structures.
 */
function extractText(message) {
  if (!message) return null;
  const msg = unwrapMessageContent(message) || message;
  const protoEdit = msg.protocolMessage?.editedMessage;
  const finalMsg = protoEdit ? (unwrapMessageContent(protoEdit) || protoEdit) : msg;

  return (
    finalMsg.conversation ||
    finalMsg.extendedTextMessage?.text ||
    finalMsg.imageMessage?.caption ||
    finalMsg.videoMessage?.caption ||
    finalMsg.documentMessage?.caption ||
    finalMsg.buttonsResponseMessage?.selectedButtonId ||
    finalMsg.listResponseMessage?.singleSelectReply?.selectedRowId ||
    finalMsg.templateButtonReplyMessage?.selectedId ||
    null
  );
}

/**
 * Builds context summary for Claude Q&A.
 */
function buildContextBlurb(chatId) {
  const sjTimeStr = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'long',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(new Date());

  const groupChatLog = messageHistory.formatRecentMessagesForContext(chatId);

  return (
    `Current time in San Jose, CA (Pacific Time): ${sjTimeStr}\n\n` +
    `--- Group Chat History (Past 2 Weeks) ---\n${groupChatLog}\n--- End of Group Chat History ---`
  );
}

/**
 * Resolves which group (or DM) JID should be charged and checked for daily LLM call limits.
 */
async function resolveLlmQuotaGroupId(sock, chatId, senderJid, promptText, context = {}) {
  if (chatId && chatId.endsWith('@g.us')) {
    return chatId;
  }
  if (promptText && typeof groupCommands.extractGroupFlag === 'function') {
    const extracted = groupCommands.extractGroupFlag(promptText);
    if (extracted?.groupQuery) {
      const byConfig = typeof groupsConfig.getGroupJid === 'function'
        ? groupsConfig.getGroupJid(extracted.groupQuery)
        : null;
      if (byConfig) return byConfig;
      if (typeof groupCommands.resolveAllowedGroup === 'function') {
        try {
          const resolved = await groupCommands.resolveAllowedGroup(sock, extracted.groupQuery);
          if (resolved?.id) return resolved.id;
        } catch (_) {}
      }
    }
  }
  const isSuper = Boolean(senderJid && typeof groupsConfig.isSuperAdmin === 'function' && groupsConfig.isSuperAdmin(senderJid));
  if (!isSuper) {
    if (senderJid && typeof groupCommands.getTargetGroupJid === 'function') {
      try {
        const targetJid = await groupCommands.getTargetGroupJid(sock, senderJid);
        if (targetJid) return targetJid;
      } catch (_) {}
    }
    if (context?.targetGroupJid) {
      return context.targetGroupJid;
    }
  }
  return chatId;
}

/**
 * Calls Claude with tools, chat history, and live context using prompt caching.
 */
async function callClaude(sock, chatId, sender, promptText, msg, options = {}) {
  const quotedOnlyIfKnown = Boolean(options?.quotedOnlyIfKnown);
  const context = options?.context || getPollContext();
  const senderJid = msg?.key?.participant || msg?.key?.remoteJid || null;
  const quotaGroupId = await resolveLlmQuotaGroupId(sock, chatId, senderJid, promptText, context);
  const admission = llmRateLimit.tryConsumeLlmCall(quotaGroupId);
  if (!admission.consumed) {
    console.log(`[llm-limit] Blocked Claude call for ${quotaGroupId} (${admission.count}/${admission.limit} used on ${admission.dateKey})`);
    if (quotedOnlyIfKnown) return null;
    return llmRateLimit.formatLimitExceededMessage(quotaGroupId);
  }

  const msgStore = context.messageStore || messageStore;
  const mePn = jidNormalizedUser(sock?.user?.id || sock?.authState?.creds?.me?.id || '');
  const meLid = jidNormalizedUser(sock?.user?.lid || sock?.authState?.creds?.me?.lid || '');
  const botJids = [mePn, meLid].filter(Boolean);

  const quotedCtx = extractQuotedContext(msg, msgStore, botJids, context.activePolls || activePolls);
  let effectivePrompt = promptText;
  if (quotedCtx && quotedCtx.quotedText && !promptText.startsWith('[Replying to')) {
    effectivePrompt = `[Replying to ${quotedCtx.quotedSenderName}: "${quotedCtx.quotedText}"]\n${promptText}`;
  }

  const history = chatHistories.get(chatId) || [];
  const userMessage = { role: 'user', content: `${sender}: ${effectivePrompt}` };
  const messages = [...history, userMessage];

  const systemBlocks = [
    {
      type: 'text',
      text: SYSTEM_PROMPT,
      cache_control: { type: 'ephemeral' }
    },
    {
      type: 'text',
      text: buildContextBlurb(chatId)
    }
  ];
  if (quotedOnlyIfKnown) {
    systemBlocks.push({
      type: 'text',
      text:
        'IMPORTANT SILENT-IGNORE RULE FOR THIS MESSAGE:\n' +
        'The user replied to/quoted a message or poll posted by Tenbot WITHOUT explicitly addressing @tenbot.\n' +
        'First determine whether the user is directing a question or request to Tenbot, or just making a comment/statement/acknowledgment/peer-to-peer coordination.\n' +
        '1. If it is NOT a question or request directed at Tenbot (e.g. casual comment, acknowledgment like "Thanks!", "Sounds good", "Count me out", "Running 10 mins late", "I can bring extra balls", or players coordinating logistics with each other), you MUST output EXACTLY `[NO_REPLY]` with no other text, explanation, or apology.\n' +
        '2. If it IS a question or request directed at Tenbot that you CAN answer or handle using your tools, tennis group context, polls, availability, lineups, court availability/bookings, ratings, activity, scores, leaderboard, weather, or chat history, process it (calling tools first if needed) and reply normally.\n' +
        '3. If it IS a question or request directed at Tenbot that you CANNOT answer (don\'t know / missing data) or CANNOT do (e.g. checking with your creator, giving stock/financial advice, or unsupported actions), reply concisely and politely saying you don\'t know or cannot do that — do NOT output `[NO_REPLY]`.'
    });
  }

  const makeApiCall = async (msgs, toolsToUse = CACHED_CLAUDE_TOOLS, { countCall = true } = {}) => {
    if (countCall) {
      llmRateLimit.recordLlmCall(quotaGroupId);
    }
    const res = await anthropic.callAnthropicMessages({
      messages: msgs,
      system: systemBlocks,
      tools: toolsToUse,
      maxTokens: 1000
    });
    if (res?.usage) {
      llmRateLimit.recordTokenUsage(quotaGroupId, res.usage);
    }
    return res;
  };

  let data = await makeApiCall(messages, CACHED_CLAUDE_TOOLS, { countCall: false });
  let currentMessages = [...messages];
  const MAX_TOOL_ROUNDS = 5;
  let rounds = 0;

  while (rounds < MAX_TOOL_ROUNDS) {
    const toolUseBlocks = data.content?.filter((b) => b.type === 'tool_use') || [];
    if (toolUseBlocks.length === 0) break;

    rounds++;
    const toolResults = [];
    for (const toolUse of toolUseBlocks) {
      const result = await executeTool(sock, chatId, sender, toolUse, msg, context);
      toolResults.push({
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: typeof result === 'string' ? result : JSON.stringify(result)
      });
    }

    currentMessages = [
      ...currentMessages,
      { role: 'assistant', content: data.content },
      { role: 'user', content: toolResults }
    ];

    if (!llmRateLimit.canMakeLlmCall(quotaGroupId)) {
      console.log(`[llm-limit] Stopping further tool rounds for ${quotaGroupId} (daily limit reached during turn); synthesizing final reply.`);
      break;
    }

    data = await makeApiCall(currentMessages);
  }

  let replyText = anthropic.extractTextFromResponse(data);

  // If Claude ended on another tool_use after exceeding MAX_TOOL_ROUNDS or returned no text,
  // do one final completion call without tools so Claude synthesizes an answer for the user.
  if (!replyText && data.content?.some((b) => b.type === 'tool_use')) {
    try {
      const finalPromptMessages = [
        ...currentMessages,
        {
          role: 'user',
          content: quotedOnlyIfKnown
            ? 'Based on the information retrieved, answer the user\'s question or request (or state clearly if you cannot answer or do it). Only respond with `[NO_REPLY]` if the message was just a comment or coordination not directed at Tenbot.'
            : 'Please provide a clear and direct answer to the user based on the information retrieved.'
        }
      ];
      const finalData = await makeApiCall(finalPromptMessages, null);
      replyText = anthropic.extractTextFromResponse(finalData);
    } catch (finalErr) {
      console.warn('⚠️ [callClaude] Final synthesis call failed:', finalErr.message);
    }
  }

  if (quotedOnlyIfKnown) {
    if (!replyText || /\[NO_REPLY\]/i.test(replyText) || /^\s*NO_REPLY\s*$/i.test(replyText)) {
      console.log(`[quoted] Ignored unaddressed quote in ${chatId} from ${sender}: determined to be a comment.`);
      return null;
    }
  } else if (!replyText) {
    console.warn(`⚠️ [callClaude] Empty text response from Claude. stop_reason=${data?.stop_reason}, blocks=${(data?.content || []).map((b) => b.type).join(',')}`);
    replyText = "Sorry, I couldn't process that request right now. Please try again in a moment or use specific commands like !courts, !poll, or !help.";
  }

  if (replyText) {
    const updatedHistory = [
      ...messages,
      { role: 'assistant', content: replyText }
    ].slice(-HISTORY_LIMIT * 2);
    chatHistories.set(chatId, updatedHistory);
  }

  return replyText;
}

/**
 * Detects and handles published tennis match lineups/matchups in group chats.
 * Executed after command routing for unaddressed group messages.
 */
async function handleGroupLineup(sock, text, chatId, sender, msg, context) {
  if (!chatId || !chatId.endsWith('@g.us')) return null;

  // Check if message has some keywords to indicate it maybe a matchup message
  const hasLineupHint = /\b(?:lineups?|matchups?|rotations?|teams?)\b/i.test(text) ||
      /\bcourts?\b|\bct\b|\bc\d+\b/i.test(text) ||
      /\bsets?\b/i.test(text) ||
      /\b(?:vs\.?|v\.?|versus)\b/i.test(text);

  if (!hasLineupHint) return null;

  const hasActivePollForLineup = context.activePolls && [...context.activePolls.values()].some(
    (p) => p.remoteJid === chatId && !pollCommands.isLineupDisabledPoll(p) && (p.status === 'active' || p.status === 'filled' || p.status === 'stopped' || p.status === 'resolved')
  );
  if (!hasActivePollForLineup) return null;

  // Try manual parsing first to check if message has matchups as it is cheaper
  const expandedText = typeof lineupCommands.expandMentionsInLineupText === 'function'
    ? lineupCommands.expandMentionsInLineupText(text, chatId, msg)
    : text;
  let manualLineup = parseLineup(expandedText, playerCommands.knownPlayers(chatId, context.activePolls));

  // Try LLM detection if manual parsing fails due to complexity of message
  if (!manualLineup) {
    console.log(`[lineup] Matchup hint detected in "${text}" (sender: ${sender}). Calling parseLineupWithLLM...`);
    manualLineup = await lineupCommands.parseLineupWithLLM(expandedText, chatId, context.activePolls, sender);
  }

  if (manualLineup) {
    const quotedTarget = typeof lineupCommands.extractQuotedPollTarget === 'function'
      ? lineupCommands.extractQuotedPollTarget({
          msg,
          chatId,
          activePolls: context.activePolls,
          messageStore: context.messageStore
        })
      : null;
    const handleOptions = quotedTarget
      ? {
          targetPollId: quotedTarget.targetPollId,
          targetPollState: quotedTarget.targetPollState,
          targetSlot: quotedTarget.targetSlot,
          matchInfo: quotedTarget.matchInfo
        }
      : {};
    await lineupCommands.handleManualLineup(sock, chatId, sender, manualLineup, msg, expandedText, context, handleOptions);
    return true;
  }

  return null;
}

/**
 * Central response router for incoming messages.
 */
async function getResponse(sock, rawText, chatId, sender, msg, contextOverride = null) {
  const context = contextOverride || getPollContext();

  const mePn = jidNormalizedUser(sock?.user?.id || sock?.authState?.creds?.me?.id || '');
  const meLid = jidNormalizedUser(sock?.user?.lid || sock?.authState?.creds?.me?.lid || '');
  const botJids = [mePn, meLid].filter(Boolean);

  const isDM = !chatId.endsWith('@g.us');
  const text = (rawText || '').trim();
  const addrResult = isDM
    ? { addressed: true, explicitlyAddressed: true, isQuotingBot: false, promptText: stripLeadingTrigger(text) }
    : isAddressedToBot(text, msg, botJids, TRIGGER_PREFIX, context);
  const { addressed, promptText } = addrResult;
  const explicitlyAddressed = Boolean(addrResult.explicitlyAddressed);
  const isQuotingBot = Boolean(addrResult.isQuotingBot);
  const isQuotedBotUnaddressed = !isDM && isQuotingBot && !explicitlyAddressed;

  // 1. Check structured commands via modular router
  const normalizedPromptText = normalizeCommandDashes(promptText);
  const commandText = normalizeCommandDashes(addressed ? (normalizedPromptText || text) : text);
  const handled = await routeCommand(sock, commandText, chatId, sender, msg, context);
  if (handled !== null) {
    return handled;
  }

  // 2. Manual published matchup / lineup detection in group messages, if addressed use regular LLM detection below
  if (!explicitlyAddressed) {
    const lineupHandled = await handleGroupLineup(sock, text, chatId, sender, msg, context);
    if (lineupHandled) {
      return null;
    }
  }

  // 3. If TRIGGER_PREFIX is set and message was not addressed to the bot, ignore
  if (TRIGGER_PREFIX && !addressed) {
    return null;
  }
  if (!normalizedPromptText) return null;

  // 3.5 Unaddressed quotes of bot messages or bot-created polls: let the LLM classify comments vs questions/requests
  if (isQuotedBotUnaddressed) {
    try {
      return await callClaude(sock, chatId, sender, promptText, msg, { quotedOnlyIfKnown: true, context });
    } catch (err) {
      console.error('LLM call failed (quoted bot message):', err);
      return null;
    }
  }

  // LLM fallback
  try {
    return await callClaude(sock, chatId, sender, promptText, msg, { context });
  } catch (err) {
    console.error('LLM call failed:', err);
    return "Sorry, I couldn't come up with a reply just now.";
  }
}

function getActualMessage(message) {
  if (!message) return null;
  const normalized = unwrapMessageContent(message) || message;
  const protoEdit = normalized.protocolMessage?.editedMessage;
  if (protoEdit) {
    return unwrapMessageContent(protoEdit) || protoEdit;
  }
  return normalized;
}

function getEditMessageSecret(origMsg) {
  if (!origMsg) return null;
  const rawMsg = origMsg.message || origMsg;
  const normalized = unwrapMessageContent(rawMsg) || rawMsg;
  const secret =
    origMsg?.messageSecret ||
    normalized?.messageContextInfo?.messageSecret ||
    rawMsg?.messageContextInfo?.messageSecret ||
    origMsg?.messageContextInfo?.messageSecret ||
    normalized?.pollCreationMessage?.messageContextInfo?.messageSecret ||
    normalized?.pollCreationMessageV2?.messageContextInfo?.messageSecret ||
    normalized?.pollCreationMessageV3?.messageContextInfo?.messageSecret ||
    rawMsg?.pollCreationMessage?.messageContextInfo?.messageSecret ||
    rawMsg?.pollCreationMessageV2?.messageContextInfo?.messageSecret ||
    rawMsg?.pollCreationMessageV3?.messageContextInfo?.messageSecret ||
    null;
  return toBufferField(secret);
}

function expandJidCandidates(rawJids) {
  const result = [];
  const seen = new Set();
  const add = (val) => {
    if (!val || typeof val !== 'string') return;
    if (!seen.has(val)) {
      seen.add(val);
      result.push(val);
    }
  };

  for (const raw of rawJids) {
    if (!raw || typeof raw !== 'string') continue;
    const norm = jidNormalizedUser(raw) || raw;
    add(norm);
    add(raw);
    const canonical = namesStore.resolveCanonicalId(norm);
    if (canonical) add(canonical);
    const pn = namesStore.getPnByLid(norm);
    if (pn) add(pn);
    if (canonical && canonical !== norm) {
      const pnFromCanon = namesStore.getPnByLid(canonical);
      if (pnFromCanon) add(pnFromCanon);
    }
  }
  return result;
}

function cleanMsgKeyFields(key) {
  if (!key || typeof key !== 'object') return {};
  const cleaned = {};
  for (const [k, v] of Object.entries(key)) {
    if (v !== undefined && v !== null && v !== '') {
      cleaned[k] = v;
    }
  }
  return cleaned;
}

function decryptSecretEditFromMsg(secretEncMsg, msg, msgStore) {
  const targetKey = secretEncMsg.targetMessageKey || {};
  const originalMsgId = targetKey.id;
  const targetJid = targetKey.remoteJid || msg.key?.remoteJid;

  let origMsg = msgStore && targetJid && originalMsgId ? msgStore.get(storeKey(targetJid, originalMsgId)) : null;
  if (!origMsg && msgStore && msg.key?.remoteJid && originalMsgId && msg.key.remoteJid !== targetJid) {
    origMsg = msgStore.get(storeKey(msg.key.remoteJid, originalMsgId));
  }
  if (!origMsg && msgStore && originalMsgId) {
    for (const [k, v] of msgStore.entries()) {
      if (k.endsWith(`:${originalMsgId}`)) {
        origMsg = v;
        break;
      }
    }
  }

  const editEncKey = getEditMessageSecret(origMsg);
  if (!editEncKey) {
    console.warn(`[edit] Received encrypted edit (secretEncryptedMessage) for message ${originalMsgId}, but original message secret is not available in messageStore.`);
    return null;
  }

  const mePn = jidNormalizedUser(botSock?.user?.id || botSock?.authState?.creds?.me?.id || '');
  const meLid = jidNormalizedUser(botSock?.user?.lid || botSock?.authState?.creds?.me?.lid || '');
  const isFromMe = Boolean(targetKey.fromMe || origMsg?.key?.fromMe || msg.key?.fromMe);
  const dmRemoteCandidates = [targetJid, msg.key?.remoteJid].filter(
    (j) => j && (j.endsWith('@s.whatsapp.net') || j.endsWith('@lid'))
  );

  const msgParticipantJids = [
    msg.key?.participant,
    msg.key?.participantLid,
    msg.key?.participantPn,
    msg.key?.senderLid,
    msg.key?.senderPn,
    msg.participant
  ];
  const origParticipantJids = [
    targetKey.participant,
    targetKey.participantLid,
    targetKey.participantPn,
    origMsg?.key?.participant,
    origMsg?.key?.participantLid,
    origMsg?.key?.participantPn,
    origMsg?.key?.senderLid,
    origMsg?.key?.senderPn,
    origMsg?.participant
  ];

  const senderCandidates = expandJidCandidates([
    ...origParticipantJids,
    ...(isFromMe ? [mePn, meLid] : []),
    ...msgParticipantJids,
    ...dmRemoteCandidates
  ]);

  const editorCandidates = expandJidCandidates([
    ...msgParticipantJids,
    ...origParticipantJids,
    ...(isFromMe ? [mePn, meLid] : []),
    ...dmRemoteCandidates
  ]);

  const decrypted = tryDecryptMessageEdit(
    { encPayload: secretEncMsg.encPayload, encIv: secretEncMsg.encIv },
    { editEncKey, originalMsgId, senderCandidates, editorCandidates }
  );

  if (!decrypted) {
    console.warn(`[edit] Failed to authenticate/decrypt secretEncryptedMessage for message ${originalMsgId}`);
    return null;
  }

  const normDecrypted = unwrapMessageContent(decrypted) || decrypted;
  const decProto = normDecrypted.protocolMessage || decrypted.protocolMessage;
  const editedContent = decProto?.editedMessage
    ? (unwrapMessageContent(decProto.editedMessage) || decProto.editedMessage)
    : normDecrypted;
  const text = extractText(editedContent);
  if (!text) return null;

  const mergedOriginalKey = {
    ...cleanMsgKeyFields(origMsg?.key),
    ...cleanMsgKeyFields(targetKey),
    id: originalMsgId,
    remoteJid: targetJid,
    fromMe: Boolean(targetKey.fromMe ?? origMsg?.key?.fromMe)
  };

  return {
    isEdit: true,
    originalKey: mergedOriginalKey,
    editedMessage: editedContent,
    text,
    timestamp: decProto?.timestampMs
      ? Number(decProto.timestampMs)
      : (msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now())
  };
}

function getEditedMessageDetails(msg, msgStore = messageStore) {
  if (!msg) return null;

  // Case A: From messages.update event (msg.update is present)
  if (msg.update) {
    const updateMsg = msg.update.message || msg.update;
    if (!updateMsg) return null;

    const normalized = unwrapMessageContent(updateMsg) || updateMsg;
    const secretEncUpdate = normalized.secretEncryptedMessage || updateMsg.secretEncryptedMessage;
    if (secretEncUpdate && (secretEncUpdate.secretEncType === 2 || secretEncUpdate.secretEncType === 'MESSAGE_EDIT' || secretEncUpdate.encPayload)) {
      return decryptSecretEditFromMsg(secretEncUpdate, { ...msg, message: updateMsg }, msgStore);
    }

    const protoEdit = normalized.protocolMessage?.editedMessage;
    const inner = protoEdit ? (unwrapMessageContent(protoEdit) || protoEdit) : normalized;
    const text = extractText(inner);
    if (!text) return null;

    const originalKey = normalized.protocolMessage?.key || msg.key || msg.update?.key;
    const timestamp = msg.update?.messageTimestamp
      ? Number(msg.update.messageTimestamp) * 1000
      : (msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now());

    return {
      isEdit: true,
      originalKey,
      editedMessage: inner,
      text,
      timestamp
    };
  }

  // Case B: From messages.upsert event (msg.message is present)
  const rawMsg = msg.message;
  if (!rawMsg) return null;

  const normalized = unwrapMessageContent(rawMsg) || rawMsg;
  const protocolMsg = normalized.protocolMessage ||
    rawMsg.protocolMessage ||
    rawMsg.editedMessage?.message?.protocolMessage ||
    rawMsg.ephemeralMessage?.message?.protocolMessage ||
    rawMsg.viewOnceMessage?.message?.protocolMessage ||
    rawMsg.viewOnceMessageV2?.message?.protocolMessage ||
    rawMsg.deviceSentMessage?.message?.protocolMessage;

  // 1. Check for protocolMessage (standard WhatsApp MESSAGE_EDIT)
  if (protocolMsg && (protocolMsg.type === 14 || protocolMsg.type === 'MESSAGE_EDIT' || protocolMsg.editedMessage)) {
    const originalKey = protocolMsg.key || msg.key;
    const protoEdit = protocolMsg.editedMessage;
    const editedContent = protoEdit ? (unwrapMessageContent(protoEdit) || protoEdit) : (unwrapMessageContent(rawMsg.editedMessage?.message) || rawMsg.editedMessage?.message || normalized);
    const text = extractText(editedContent);
    if (!text) return null;
    const timestamp = protocolMsg.timestampMs
      ? Number(protocolMsg.timestampMs)
      : (msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now());

    return {
      isEdit: true,
      originalKey,
      editedMessage: editedContent,
      text,
      timestamp
    };
  }

  // 2. Check for secretEncryptedMessage (WhatsApp E2E encrypted message edit)
  const secretEncMsg = normalized.secretEncryptedMessage || rawMsg.secretEncryptedMessage;
  if (secretEncMsg && (secretEncMsg.secretEncType === 2 || secretEncMsg.secretEncType === 'MESSAGE_EDIT' || secretEncMsg.encPayload)) {
    return decryptSecretEditFromMsg(secretEncMsg, msg, msgStore);
  }

  // 3. Check for editedMessage wrapper without protocolMessage
  if (rawMsg.editedMessage?.message || normalized.editedMessage) {
    const innerContent = unwrapMessageContent(rawMsg.editedMessage?.message || rawMsg.editedMessage || normalized.editedMessage) || (rawMsg.editedMessage?.message || rawMsg.editedMessage);
    const text = extractText(innerContent);
    if (text) {
      return {
        isEdit: true,
        originalKey: msg.key,
        editedMessage: innerContent,
        text,
        timestamp: msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now()
      };
    }
  }

  return null;
}

const recentEditsCache = new Map();

function cleanupRecentEditsCache() {
  const cutoff = Date.now() - 5 * 60 * 1000;
  for (const [key, ts] of recentEditsCache.entries()) {
    if (ts < cutoff) recentEditsCache.delete(key);
  }
}

async function handleEditedMessage(sock, msg, editDetails, groupName, msgStore = messageStore) {
  if (!editDetails || !editDetails.text) return;

  const targetKey = editDetails.originalKey || msg.key;
  const targetJid = targetKey?.remoteJid || msg.key?.remoteJid;
  const targetId = targetKey?.id;
  if (!targetJid || !targetId) return;

  const text = (editDetails.text || '').trim();
  if (!text) return;

  cleanupRecentEditsCache();
  const dedupKey = `${targetJid}:${targetId}:${text}`;
  if (recentEditsCache.has(dedupKey)) {
    return;
  }
  recentEditsCache.set(dedupKey, Date.now());

  const senderJid = targetKey.participant || (!targetJid.endsWith('@g.us') ? targetJid : (msg.key?.participant || null));
  const sender = msg.pushName || (senderJid ? nameFor(senderJid) : (targetKey.fromMe ? 'You' : 'Someone'));
  const senderPn = msg.key?.participantPn ? jidNormalizedUser(msg.key.participantPn) : (msg.participantPn ? jidNormalizedUser(msg.participantPn) : null);
  if (targetKey.participant) {
    recordName(targetKey.participant, sender, senderPn);
  } else if (!targetJid.endsWith('@g.us')) {
    recordName(targetJid, sender, targetJid.endsWith('@s.whatsapp.net') ? targetJid : null);
  }

  // Update in Baileys message store while preserving key and messageSecret for future edits
  if (editDetails.editedMessage && msgStore) {
    const sKey = storeKey(targetJid, targetId);
    const existing = msgStore.get(sKey);
    if (existing && typeof existing === 'object' && (existing.key || existing.messageSecret || existing.message)) {
      const existingNormalized = existing.message ? (unwrapMessageContent(existing.message) || existing.message) : null;
      const existingContextInfo = existingNormalized?.messageContextInfo || existing.message?.messageContextInfo || existing.messageContextInfo;
      const existingSecret = existing.messageSecret || getEditMessageSecret(existing);
      msgStore.set(sKey, {
        ...existing,
        ...(existingSecret ? { messageSecret: existingSecret } : {}),
        message: {
          ...editDetails.editedMessage,
          ...(existingContextInfo && !editDetails.editedMessage.messageContextInfo ? { messageContextInfo: existingContextInfo } : {})
        }
      });
    } else {
      msgStore.set(sKey, editDetails.editedMessage);
    }
  }

  // Update in persistent chat history
  messageHistory.recordEditedMessage(
    targetJid,
    targetId,
    sender,
    text,
    editDetails.timestamp || Date.now(),
    Boolean(targetKey.fromMe)
  );
  if (!targetKey.fromMe && senderJid && targetJid && targetJid.endsWith('@g.us')) {
    playerActivity.recordMessaged(senderJid, editDetails.timestamp || Date.now(), targetJid);
  }

  console.log(`[${groupName}] ${sender} (edited message ${targetId}): ${text}`);

  const actualMsgContent = getActualMessage(editDetails.editedMessage || msg.message);
  const syntheticMsg = {
    ...msg,
    key: {
      ...cleanMsgKeyFields(msg.key),
      ...cleanMsgKeyFields(targetKey),
      id: targetId,
      remoteJid: targetJid
    },
    message: actualMsgContent,
    messageTimestamp: Math.floor((editDetails.timestamp || Date.now()) / 1000),
    pushName: sender
  };

  const reply = await getResponse(sock, text, targetJid, sender, syntheticMsg);
  if (reply) {
    if (typeof reply === 'object' && Array.isArray(reply.images) && reply.images.length > 0) {
      const captionText = reply.caption || reply.text || '';
      console.log(`[${groupName}] tenbot: [Media x${reply.images.length}] ${captionText}`);
      for (let i = 0; i < reply.images.length; i++) {
        const payload = { image: reply.images[i], ...(i === 0 && reply.caption ? { caption: reply.caption } : {}) };
        await sendMessageAndRecord(sock, targetJid, payload);
      }
    } else if (typeof reply === 'object' && (reply.image || reply.video || reply.document)) {
      const captionText = reply.caption || reply.text || '';
      console.log(`[${groupName}] tenbot: [Media] ${captionText}`);
      await sendMessageAndRecord(sock, targetJid, reply);
    } else if (typeof reply === 'string') {
      console.log(`[${groupName}] tenbot: ${reply}`);
      await sendMessageAndRecord(sock, targetJid, { text: reply });
    }
  }
}

async function handleIncomingPollCreation(sock, msg, pollCreationArg = null, deps = {}) {
  const pollsMap = deps.activePolls || activePolls;
  const msgStore = deps.messageStore || messageStore;
  const latestPollMap = deps.latestPollIdByChat || latestPollIdByChat;
  const persist = deps.persistPolls || persistPolls;
  const pollCmds = deps.pollCommands || pollCommands;
  const pollCtx = deps.pollContext || getPollContext();
  const names = deps.namesStore || namesStore;
  const ratingsMod = deps.ratings || ratings;
  const interpretManual = deps.interpretManualPollWithLLM || pollCmds.interpretManualPollWithLLM;

  const remoteJid = msg?.key?.remoteJid;
  const pollId = msg?.key?.id;
  if (!remoteJid || !pollId) return false;

  const content = pollCreationArg ? null : normalizeMessageContent(msg.message);
  const pollCreation = pollCreationArg || content?.pollCreationMessage || content?.pollCreationMessageV2 || content?.pollCreationMessageV3;
  if (!pollCreation) return false;

  const setPollMessage = () => {
    if (msgStore && msg.message) {
      msgStore.set(storeKey(remoteJid, pollId), msg.message);
    }
  };

  const isBotPending = () =>
    typeof pollCmds.isPendingBotPollId === 'function' && pollCmds.isPendingBotPollId(pollId);

  // Never treat bot-sent polls (fromMe or currently pending send/ACK) as user-created manual polls
  if (msg.key?.fromMe) {
    setPollMessage();
    return false;
  }

  if (pollsMap.has(pollId) || isBotPending()) {
    setPollMessage();
    return false;
  }

  const pollName = pollCreation.name || 'Match Poll';
  if (pollCmds.hasSimulationPrefix && pollCmds.hasSimulationPrefix(pollName)) {
    console.log(`[poll] Ignored manual poll with simulation prefix: ${pollId} ("${pollName}") in ${remoteJid}`);
    return false;
  }

  const options = (pollCreation.options || []).map((o) => o.optionName);
  const creatorName = msg.pushName || (msg.key.participant ? nameFor(msg.key.participant) : 'Someone');
  const creatorJid = msg.key.participant || remoteJid || null;

  const interpretation = await interpretManual(pollName, options, creatorName, remoteJid);
  if (!interpretation?.isMatchScheduling) {
    console.log(`[poll] LLM interpreted poll ${pollId} ("${pollName}") as non-match scheduling in ${remoteJid}. Ignoring.`);
    return false;
  }

  // Re-check after awaiting the LLM in case the bot finished creating/registering this poll meanwhile
  if (pollsMap.has(pollId) || isBotPending()) {
    console.log(`[poll] Skipping manual tracking for poll ${pollId} in ${remoteJid}: already tracked or pending bot poll.`);
    setPollMessage();
    return false;
  }

  setPollMessage();

  const hasExplicitDayInPollTitle = /\b(today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i.test(pollName);
  const hasTimeSpecified = Boolean(interpretation.timeWord) || pollCmds.hasTimeSpecifiedInTitle(pollName);
  const effectiveDayWord = interpretation.dayWord || pollCmds.getPollDayWord({ name: pollName, when: interpretation.when }) || null;
  const effectiveTimeWord = hasTimeSpecified ? (interpretation.timeWord || null) : null;
  const playAt = hasTimeSpecified ? resolvePlayDateTime(effectiveDayWord, effectiveTimeWord) : null;
  const sjNow = getSanJoseNow();
  const playParts = playAt ? getSanJoseParts(playAt) : null;
  const nowParts = getSanJoseParts(sjNow);
  const isTomorrow = playParts ? (playParts.day !== nowParts.day || playParts.month !== nowParts.month) : false;

  let resolvedWhen = interpretation.when || pollName;
  if (isTomorrow && !hasExplicitDayInPollTitle) {
    if (resolvedWhen && !/\b(today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i.test(resolvedWhen)) {
      resolvedWhen = `Tomorrow ${resolvedWhen}`;
    } else if (effectiveTimeWord && !/\b(today|tomorrow|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/i.test(resolvedWhen)) {
      resolvedWhen = `Tomorrow ${effectiveTimeWord}`;
    } else if (!resolvedWhen) {
      resolvedWhen = 'Tomorrow';
    }
  }

  const pollType = interpretation.type || (options.some((opt) => /^yes$/i.test(opt.trim())) ? 'opt_in' : 'manual');
  const extractedNamedPlayers = pollCmds.extractNamedPlayersFromTitle ? pollCmds.extractNamedPlayersFromTitle(pollName, creatorName, remoteJid) : [];
  const llmNamed = Array.isArray(interpretation.namedPlayers) ? interpretation.namedPlayers : [];
  const combinedNamed = [...extractedNamedPlayers];
  for (const p of llmNamed) {
    const match = names.findIdByNameOrAlias(p, remoteJid);
    const resolved = match ? (match.entry.name || match.entry.fullName) : p;
    if (!combinedNamed.some((existing) => ratingsMod.keyFor(existing) === ratingsMod.keyFor(resolved))) {
      combinedNamed.push(resolved);
    }
  }

  const firstSlotNum = pollCmds.getFirstSlotNumber ? pollCmds.getFirstSlotNumber(options) : null;
  let naturalPollSize = interpretation.size;
  if (typeof naturalPollSize !== 'number') {
    if (pollType === 'opt_in') {
      naturalPollSize = null;
    } else if (firstSlotNum && firstSlotNum > 1) {
      naturalPollSize = (firstSlotNum - 1) + options.length;
    } else if (combinedNamed.length > 0 && options.length > 0) {
      naturalPollSize = combinedNamed.length + options.length;
    } else {
      naturalPollSize = options.length > 0 ? options.length : null;
    }
  }
  const pollSize = naturalPollSize;
  const initialManualHours = playAt ? ((playAt.getTime() - Date.now()) / (60 * 60 * 1000)) : 0;
  const manualSentReminders = playAt
    ? [1, 2, 4, 8, 16, 24, 32, 64].filter((h) => h > initialManualHours && h > 1)
    : (effectiveDayWord ? [] : [1, 2, 4, 8, 16, 24, 32, 64]);

  pollsMap.set(pollId, {
    remoteJid,
    name: pollName,
    options,
    size: pollSize,
    type: pollType,
    when: resolvedWhen,
    dayWord: effectiveDayWord,
    playAt: playAt ? playAt.toISOString() : null,
    hasTimeInTitle: hasTimeSpecified,
    createdAt: new Date().toISOString(),
    status: 'active',
    isManual: true,
    lineupGeneration: 'manual',
    namedPlayers: combinedNamed,
    slotCheck: Boolean(interpretation.slotCheck),
    creator: { name: creatorName, jid: creatorJid },
    lastConflictSignature: null,
    voteBuffer: new Map(),
    lastPlayers: null,
    sentReminders: manualSentReminders,
    courtReleaseWarningsSent: [],
    courtReleasesDone: [],
    releasedCourts: []
  });
  latestPollMap.set(remoteJid, pollId);
  persist();
  await pollCmds.flushPendingPollVotes(pollId, sock, pollCtx);

  if (creatorName && !ratingsMod.isPlaceholder(creatorName) && !GENERIC_NAMES.has(ratingsMod.keyFor(creatorName))) {
    const creatorLid = creatorJid ? names.resolveCanonicalId(creatorJid) : null;
    ratingsMod.ensureRated([{
      name: creatorName,
      jid: creatorJid,
      lid: creatorLid && creatorLid.endsWith('@lid') ? creatorLid : null
    }]).catch(() => {});
  }
  for (const p of combinedNamed) {
    if (p && !ratingsMod.isPlaceholder(p) && !GENERIC_NAMES.has(ratingsMod.keyFor(p))) {
      const match = names.findIdByNameOrAlias(p, remoteJid);
      const pLid = match?.id?.endsWith('@lid') ? match.id : null;
      const pPn = match?.entry?.pn || (match?.id?.endsWith('@s.whatsapp.net') ? match.id : null);
      ratingsMod.ensureRated([{
        name: p,
        jid: pPn || (pLid ? pLid.replace('@lid', '@s.whatsapp.net') : null),
        lid: pLid
      }]).catch(() => {});
    }
  }
  console.log(`[poll] LLM verified & passively tracking manually-created match poll ${pollId} ("${pollName}", when: "${resolvedWhen}", type: ${pollType}, size: ${pollSize}) by ${creatorName} in ${remoteJid}`);

  if (msg?.key && sock) {
    try {
      await sock.sendMessage(remoteJid, {
        react: {
          text: '🤖',
          key: msg.key
        }
      });
      console.log(`[poll] Added 🤖 reaction to tracked manual poll ${pollId} in ${remoteJid}`);
    } catch (err) {
      console.error('[poll] Failed to add 🤖 reaction to manual poll:', err.message);
    }
  }
  return true;
}

async function handleMessage(sock, msg, groupName) {
  if (!msg.message || msg.key.fromMe) return;

  const remoteJid = msg.key.remoteJid;
  const text = extractText(msg.message);
  if (!text) return;

  const sender = msg.pushName || 'Someone';
  const senderPn = msg.key?.participantPn ? jidNormalizedUser(msg.key.participantPn) : (msg.participantPn ? jidNormalizedUser(msg.participantPn) : null);
  if (msg.key.participant) {
    recordName(msg.key.participant, sender, senderPn);
  }

  messageHistory.recordMessage(
    remoteJid,
    sender,
    text,
    msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now(),
    false,
    msg.key?.id
  );

  console.log(`[${groupName}] ${sender}: ${text}`);

  const reply = await getResponse(sock, text.trim(), remoteJid, sender, msg);
  if (reply) {
    if (typeof reply === 'object' && Array.isArray(reply.images) && reply.images.length > 0) {
      const captionText = reply.caption || reply.text || '';
      console.log(`[${groupName}] tenbot: [Media x${reply.images.length}] ${captionText}`);
      for (let i = 0; i < reply.images.length; i++) {
        const payload = { image: reply.images[i], ...(i === 0 && reply.caption ? { caption: reply.caption } : {}) };
        await sendMessageAndRecord(sock, remoteJid, payload);
      }
    } else if (typeof reply === 'object' && (reply.image || reply.video || reply.document)) {
      const captionText = reply.caption || reply.text || '';
      console.log(`[${groupName}] tenbot: [Media] ${captionText}`);
      await sendMessageAndRecord(sock, remoteJid, reply);
    } else if (typeof reply === 'string') {
      console.log(`[${groupName}] tenbot: ${reply}`);
      await sendMessageAndRecord(sock, remoteJid, { text: reply });
    }
  }
}

// Background sweeps (only active when running directly as main application)
if (require.main === module) {
  playerActivity.migrateLegacyActivityFile();
  pairHistory.migrateLegacyHistoryFile();
  stats.migrateDefMatchesToVs();
  stats.migrateSlashRecordedMatches();
  stats.migrateScoresToCanonicalIds();
  playerActivity.syncRecordedScoresToActivity();
  pollCommands.cleanupExpiredPolls(getPollContext());
  setInterval(() => {
    pollCommands.cleanupExpiredPolls(getPollContext());
  }, POLL_CLEANUP_INTERVAL_MINUTES * 60 * 1000);

  // Daily message history pruning sweep (runs once per 24 hours)
  setInterval(async () => {
    if (isSocketReady()) {
      try {
        await playerCommands.publishMonthlyLeaderboards(botSock);
      } catch (err) {
        console.error('[leaderboard] Error publishing monthly leaderboard before prune:', err.message);
      }
    }
    messageHistory.pruneAllExpiredMessages();
    stats.pruneExpiredMatches();
    pairHistory.pruneExpiredDraws();
  }, 24 * 60 * 60 * 1000);

  // Check every 15 minutes at the start of a month (once outside quiet hours) to publish prior month leaderboard
  setInterval(() => {
    if (isSocketReady()) {
      playerCommands.publishMonthlyLeaderboards(botSock)
        .then((results) => {
          if (Array.isArray(results) && results.length > 0) {
            stats.pruneExpiredMatches();
            pairHistory.pruneExpiredDraws();
          }
        })
        .catch((err) => {
          console.error('[leaderboard] Error in monthly leaderboard publish sweep:', err.message);
        });
    }
  }, 15 * 60 * 1000);

  setInterval(() => {
    if (isSocketReady()) {
      enqueueMaintenanceSweep(async () => {
        if (!isSocketReady(botSock)) return;
        const ctx = getPollContext();
        await pollCommands.unpinExpiredPolls(botSock, ctx).catch((err) => {
          console.error('[poll] Error in expired poll unpin sweep:', err.message);
        });
        await Promise.resolve(pollCommands.checkAndSendPollReminders(botSock, ctx)).catch((err) => {
          console.error('[poll] Error in reminder sweep:', err.message);
        });
        await Promise.resolve(pollCommands.checkCourtReleases(botSock, ctx)).catch((err) => {
          console.error('[poll] Error in court release sweep:', err.message);
        });
        await Promise.resolve(pollCommands.checkPendingLineupGenerations(botSock, ctx)).catch((err) => {
          console.error('[poll] Error in lineup generation sweep:', err.message);
        });
        await weather.checkAndSendPollWeatherAlerts(botSock, ctx).catch((err) => {
          console.error('[weather-alert] Error in sweep:', err.message);
        });
      });
    }
  }, POLL_REMINDER_CHECK_INTERVAL_MS);

  setInterval(() => {
    if (isSocketReady()) {
      enqueueMaintenanceSweep(async () => {
        if (!isSocketReady(botSock)) return;
        const ctx = getPollContext();
        const unpinnedIds = await pollCommands.unpinExpiredPolls(botSock, ctx).catch((err) => {
          console.error('[poll] Error in pre-recurring unpin sweep:', err.message);
          return [];
        });
        if (Array.isArray(unpinnedIds) && unpinnedIds.length > 0 && hasLiveWs(botSock)) {
          await delayMs(DEFAULT_UNPIN_POLL_GAP_MS);
        }
        await recurringPollsModule.checkAndExecuteAdvanceBookings({
          sock: botSock,
          recurringPolls,
          persistPolls,
          preBookCourtsForMatch: (args) => pollCommands.preBookCourtsForMatch(args),
          activePolls,
          sendBookingNotifications: courtCommands.sendBookingNotifications
        }).catch((err) => console.error('[advance-booking] Error in sweep:', err.message));

        await recurringPollsModule.checkAndPostRecurringPolls({
          sock: botSock,
          recurringPolls,
          persistPolls,
          createMatchPoll: (...args) => pollCommands.createMatchPoll(...args, getPollContext()),
          getTargetGroupJid: groupCommands.getTargetGroupJid,
          preBookCourtsForMatch: (args) => pollCommands.preBookCourtsForMatch(args),
          activePolls,
          sendBookingNotifications: courtCommands.sendBookingNotifications
        }).catch((err) => console.error('[recurring-poll] Error in sweep:', err.message));
      });
    }
  }, RECURRING_POLL_CHECK_INTERVAL_MS);

  setTimeout(() => {
    ratings.refreshPeriodicRatings().catch((err) => console.error('Error in periodic ratings sweep:', err));
    setInterval(() => {
      ratings.refreshPeriodicRatings().catch((err) => console.error('Error in periodic ratings sweep:', err));
    }, RATINGS_REFRESH_CHECK_INTERVAL_MS);
  }, 20 * 1000);

  // Persist player activity to disk once a day and check inactivity milestones
  const DAILY_ACTIVITY_SAVE_INTERVAL_MS = 24 * 60 * 60 * 1000;
  setInterval(async () => {
    playerActivity.save();
    if (isSocketReady()) {
      try {
        await playerActivity.checkInactivityMilestonesForAllGroups(botSock, getPollContext());
      } catch (err) {
        console.error('Error in periodic inactivity milestones check:', err.message);
      }
    }
  }, DAILY_ACTIVITY_SAVE_INTERVAL_MS);
}

let maintenanceSweepPromise = Promise.resolve();
function enqueueMaintenanceSweep(fn) {
  const next = maintenanceSweepPromise.catch(() => {}).then(fn);
  maintenanceSweepPromise = next.catch(() => {});
  return next;
}

let lastGoodWaVersion = null;

async function resolveWaVersion() {
  if (typeof fetchLatestWaWebVersion === 'function') {
    const waRes = await fetchLatestWaWebVersion({ timeout: 10000 }).catch(() => null);
    if (waRes?.isLatest && Array.isArray(waRes.version)) {
      lastGoodWaVersion = waRes.version;
      return { version: waRes.version, source: 'wa-web' };
    }
  }
  if (typeof fetchLatestBaileysVersion === 'function') {
    const baileysRes = await fetchLatestBaileysVersion({ timeout: 10000 }).catch(() => null);
    if (baileysRes?.isLatest && Array.isArray(baileysRes.version)) {
      lastGoodWaVersion = baileysRes.version;
      return { version: baileysRes.version, source: 'baileys-master' };
    }
    if (lastGoodWaVersion) {
      return { version: lastGoodWaVersion, source: 'cached' };
    }
    return { version: baileysRes?.version, source: 'bundled' };
  }
  return { version: lastGoodWaVersion || undefined, source: lastGoodWaVersion ? 'cached' : 'default' };
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
  const { version, source: versionSource } = await resolveWaVersion();
  if (Array.isArray(version)) {
    console.log(`[wa] Using WhatsApp Web version [${version.join('.')}] (source: ${versionSource})`);
  }

  const sock = makeWASocket({
    auth: state,
    version,
    browser: Browsers.ubuntu('Chrome'),
    logger: pino({ level: 'warn' }),
    syncFullHistory: false,
    keepAliveIntervalMs: 25000,
    connectTimeoutMs: 60000,
    defaultQueryTimeoutMs: 60000,
    getMessage: async (key) => {
      const stored = messageStore.get(storeKey(key.remoteJid, key.id));
      if (!stored) return undefined;
      return stored.message || stored;
    }
  });
  wrapSocketSendQueue(sock);
  attachAckTracker(sock);
  botSock = sock;
  isBotConnected = false;
  sock.isConnected = false;

  ratings.setBotSocket(sock);

  const meName = sock.user?.name || state.creds?.me?.name;
  const meId = sock.user?.id || state.creds?.me?.id;
  const meLid = sock.user?.lid || state.creds?.me?.lid;
  const mePnNorm = meId ? jidNormalizedUser(meId) : null;
  const meLidNorm = meLid ? jidNormalizedUser(meLid) : null;
  // Bot identity is excluded from names, ratings, and player activity

  sock.ev.on('creds.update', saveCreds);

  function isTargetGroupContact(contactId) {
    const targetGroupJid = groupCommands.getCachedTargetGroupJid();
    if (!contactId || !targetGroupJid) return false;
    const norm = jidNormalizedUser(contactId);
    const targetMeta = groupCommands.getGroupMetadataCache().get(targetGroupJid);
    if (!targetMeta?.participants) return false;
    return targetMeta.participants.some((p) => {
      const pPn = jidNormalizedUser(p.id || p.jid);
      const pLid = jidNormalizedUser(p.lid);
      return pPn === norm || pLid === norm || contactId === p.id || contactId === p.lid;
    });
  }

  sock.ev.on('contacts.upsert', (contacts) => {
    try {
      for (const c of contacts) {
        const name = c.name || c.notify || c.verifiedName;
        if (name && c.id && isTargetGroupContact(c.id)) {
          const cPn = c.id.endsWith('@s.whatsapp.net') ? jidNormalizedUser(c.id) : (c.pn ? jidNormalizedUser(c.pn) : null);
          recordName(c.id, name, cPn);
        }
      }
    } catch (err) {
      console.error(`⚠️ [${new Date().toISOString()}] Error in contacts.upsert:`, err);
    }
  });

  sock.ev.on('contacts.update', (updates) => {
    try {
      for (const c of updates) {
        const name = c.name || c.notify || c.verifiedName;
        if (name && c.id && isTargetGroupContact(c.id)) {
          const cPn = c.id.endsWith('@s.whatsapp.net') ? jidNormalizedUser(c.id) : (c.pn ? jidNormalizedUser(c.pn) : null);
          recordName(c.id, name, cPn);
        }
      }
    } catch (err) {
      console.error(`⚠️ [${new Date().toISOString()}] Error in contacts.update:`, err);
    }
  });

  sock.ev.on('connection.update', async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('Scan this QR code with WhatsApp (Linked Devices):');
      qrcode.generate(qr, { small: true });
    }

    if (connection === 'close') {
      sock.isConnected = false;
      if (botSock === sock) {
        isBotConnected = false;
      }
      const statusCode = lastDisconnect?.error instanceof Boom
        ? lastDisconnect.error.output?.statusCode
        : null;
      const errorMsg = lastDisconnect?.error?.message || 'unknown error';
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

      const reasonDesc = statusCode === 428
        ? 'Connection Terminated / closed by WhatsApp (routine transient disconnect)'
        : (statusCode === DisconnectReason.restartRequired ? 'Restart required by server' : errorMsg);

      consecutiveDisconnects += 1;
      const baseDelayMs = statusCode === 405 ? 10000 : 3000;
      const delayMs = Math.min(60000, baseDelayMs * Math.pow(2, Math.min(consecutiveDisconnects - 1, 4)));

      console.log(
        `⚠️ [${new Date().toISOString()}] Connection closed (status: ${statusCode || 'unknown'}, reason: ${reasonDesc}).`,
        shouldReconnect ? `Reconnecting in ${Math.round(delayMs / 1000)} seconds...` : 'Logged out -- delete auth_info_baileys/ and re-scan to log in again.'
      );

      if (shouldReconnect) {
        scheduleReconnect(delayMs);
      } else {
        console.warn(`🚨 [${new Date().toISOString()}] WhatsApp session reported logged out (status ${statusCode || 401}). If unintended, delete auth_info_baileys/ and restart to link again.`);
      }
    } else if (connection === 'open') {
      sock.isConnected = true;
      if (botSock === sock) {
        isBotConnected = true;
      }
      consecutiveDisconnects = 0;
      const currMeName = sock.user?.name || sock.authState?.creds?.me?.name;
      const currMeId = sock.user?.id || sock.authState?.creds?.me?.id;
      const currMeLid = sock.user?.lid || sock.authState?.creds?.me?.lid;
      const currMePn = currMeId ? jidNormalizedUser(currMeId) : null;
      const currMeLidNorm = currMeLid ? jidNormalizedUser(currMeLid) : null;
      // Bot identity is excluded from names, ratings, and player activity

      try {
        const groups = await sock.groupFetchAllParticipating();
        let allowedCount = 0;
        for (const [gId, gMeta] of Object.entries(groups)) {
          groupCommands.getGroupMetadataCache().set(gId, gMeta);
          if (groupsConfig.isGroupAllowed(gId, gMeta.subject)) {
            allowedCount++;
            if (!groupCommands.getCachedTargetGroupJid()) groupCommands.setTargetGroupJid(gId);
            namesStore.setGroupMembers(gId, gMeta.participants);
            console.log(`[groups] Pre-cached allowed group "${gMeta.subject}" (id: ${gId})`);

            if (gMeta.participants) {
              for (const p of gMeta.participants) {
                const rawPn = p.id || p.jid;
                const rawLid = p.lid;
                const pn = rawPn && rawPn.endsWith('@s.whatsapp.net') ? jidNormalizedUser(rawPn) : null;
                const lid = rawLid && rawLid.endsWith('@lid') ? jidNormalizedUser(rawLid) : (rawPn && rawPn.endsWith('@lid') ? jidNormalizedUser(rawPn) : null);
                const name = p.name || p.notify || p.verifiedName;
                if (pn && lid && pn !== lid) {
                  namesStore.setMapping(lid, pn, name);
                } else if (name) {
                  if (pn) recordName(pn, name);
                  if (lid) recordName(lid, name);
                }
              }
            }
          }
        }
        console.log(`✅ Tennis group bot is ready and listening for ${allowedCount} group(s).`);
        await groupSync.syncGroupMembership(sock);
        stats.migrateScoresToCanonicalIds();
      } catch (err) {
        console.error('[groups] Failed to pre-fetch groups on connection open:', err.message);
      }

      if (!isSocketReady(sock)) return;
      enqueueMaintenanceSweep(async () => {
        if (!isSocketReady(sock)) return;
        const context = getPollContext();
        playerCommands.publishMonthlyLeaderboards(sock).catch((err) => {
          console.error('[leaderboard] Error publishing monthly leaderboard on startup:', err.message);
        });
        const unpinnedIds = await pollCommands.unpinExpiredPolls(sock, context).catch((err) => {
          console.error('[poll] Error in startup unpin sweep:', err.message);
          return [];
        });
        if (Array.isArray(unpinnedIds) && unpinnedIds.length > 0 && hasLiveWs(sock)) {
          await delayMs(DEFAULT_UNPIN_POLL_GAP_MS);
        }
        await Promise.resolve(pollCommands.checkAndSendPollReminders(sock, context)).catch((err) => {
          console.error('[poll] Error in startup reminder sweep:', err.message);
        });
        await Promise.resolve(pollCommands.checkCourtReleases(sock, context)).catch((err) => {
          console.error('[poll] Error in startup court release sweep:', err.message);
        });
        await recurringPollsModule.checkAndExecuteAdvanceBookings({
          sock,
          recurringPolls,
          persistPolls,
          preBookCourtsForMatch: (args) => pollCommands.preBookCourtsForMatch(args),
          activePolls,
          sendBookingNotifications: courtCommands.sendBookingNotifications
        }).catch((err) => console.error('[advance-booking] Error in sweep:', err.message));

        await recurringPollsModule.checkAndPostRecurringPolls({
          sock,
          recurringPolls,
          persistPolls,
          createMatchPoll: (...args) => pollCommands.createMatchPoll(...args, context),
          getTargetGroupJid: groupCommands.getTargetGroupJid,
          preBookCourtsForMatch: (args) => pollCommands.preBookCourtsForMatch(args),
          activePolls,
          sendBookingNotifications: courtCommands.sendBookingNotifications
        }).catch((err) => console.error('[recurring-poll] Error in sweep:', err.message));
      });
    }
  });

  sock.ev.on('group-participants.update', async ({ id, participants, action }) => {
    if (!id || !participants) return;
    try {
      await groupSync.handleParticipantsUpdate(sock, { id, participants, action }, recordName);
    } catch (e) {
      console.error('[group-participants] Error updating group participants:', e.message);
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    for (const msg of messages) {
      const remoteJid = msg.key?.remoteJid;
      if (!remoteJid) continue;

      // Always cache incoming messages in messageStore so their messageSecret is available for decrypting edits
      if (msg.key?.id) {
        const sKey = storeKey(remoteJid, msg.key.id);
        const existing = messageStore.get(sKey);
        if (existing && getEditMessageSecret(existing) && !getEditMessageSecret(msg)) {
          // Preserve existing messageSecret if a subsequent update for the same ID lacks it
        } else {
          messageStore.set(sKey, msg);
        }
      }

      const isGroup = remoteJid.endsWith('@g.us');
      const isDirect = !isGroup && (remoteJid.endsWith('@s.whatsapp.net') || remoteJid.endsWith('@lid'));

      if (!isGroup && !isDirect) continue;

      let groupName = 'Direct Message';
      let isAllowedGroup = false;

      if (isGroup) {
        const metadata = await groupCommands.getGroupMetadata(sock, remoteJid, recordName);
        groupName = metadata?.subject || remoteJid;
        isAllowedGroup = groupsConfig.isGroupAllowed(remoteJid, groupName);

        if (!isAllowedGroup) {
          console.log(`[groups] Ignored message from unconfigured group "${groupName}" (${remoteJid})`);
          continue;
        }

        if (metadata?.participants && !namesStore.getGroupMembers(remoteJid)) {
          namesStore.setGroupMembers(remoteJid, metadata.participants);
        }
      } else if (isDirect) {
        const isSuper = groupsConfig.isSuperAdmin(remoteJid);
        const adminGroups = await groupCommands.getAdminGroupsForUser(sock, remoteJid);
        if (!isSuper && adminGroups.length === 0) {
          console.log(`[DM] Ignored direct message from non-admin user ${remoteJid}`);
          continue;
        }
      }

      // Revocation / deletion in WhatsApp
      const protocolMsg = msg.message?.protocolMessage || msg.message?.editedMessage?.message?.protocolMessage;
      if (protocolMsg && (protocolMsg.type === 0 || protocolMsg.type === 'REVOKE')) {
        const deletedId = protocolMsg.key?.id;
        if (deletedId && activePolls.has(deletedId)) {
          pollCommands.handlePollDeleted(remoteJid || protocolMsg.key?.remoteJid, deletedId, getPollContext());
        }
      }

      const senderPn = msg.key?.participantPn ? jidNormalizedUser(msg.key.participantPn) : (msg.participantPn ? jidNormalizedUser(msg.participantPn) : null);
      if (msg.pushName && msg.key?.participant) {
        recordName(msg.key.participant, msg.pushName, senderPn);
      } else if (msg.pushName && !msg.key?.fromMe && remoteJid && !remoteJid.endsWith('@g.us')) {
        recordName(remoteJid, msg.pushName, remoteJid.endsWith('@s.whatsapp.net') ? remoteJid : null);
      }

      if (isGroup) {
        const memberLabelInfo = extractMemberLabelUpdate(msg);
        if (memberLabelInfo) {
          syncMemberLabelFromMessage(msg, groupName);
          if (memberLabelInfo.isChangeEvent) {
            continue;
          }
        }
      }

      // Edited message in WhatsApp (supports protocolMessage, secretEncryptedMessage, and editedMessage)
      const editDetails = getEditedMessageDetails(msg, messageStore);
      if (editDetails && editDetails.text) {
        await handleEditedMessage(sock, msg, editDetails, groupName);
        continue;
      }

      if (!msg.key?.fromMe && remoteJid && remoteJid.endsWith('@g.us')) {
        const senderId = msg.key?.participant || null;
        if (senderId) {
          const msgTimestampMs = msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now();
          playerActivity.recordMessaged(senderId, msgTimestampMs, remoteJid);
        }
      }

      // Unwrapped content (handles disappearing / ephemeral messages, view-once, etc.)
      const content = normalizeMessageContent(msg.message);

      // Poll creation message detection
      const pollCreation = content?.pollCreationMessage || content?.pollCreationMessageV2 || content?.pollCreationMessageV3;
      if (pollCreation) {
        await handleIncomingPollCreation(sock, msg, pollCreation);
        continue;
      }

      // Poll vote event
      const pollUpdateMessage = content?.pollUpdateMessage;
      if (pollUpdateMessage) {
        const pollKey = pollUpdateMessage.pollCreationMessageKey;
        if (pollKey?.id) {
          const updateEntry = {
            pollUpdateMessageKey: msg.key,
            vote: pollUpdateMessage.vote,
            senderTimestampMs: msg.messageTimestamp
          };
          if (activePolls.has(pollKey.id)) {
            console.log(`[poll] Vote received via messages.upsert for poll ${pollKey.id}`);
            try {
              await pollCommands.processPollVoteEvent(sock, pollKey, [updateEntry], getPollContext());
            } catch (err) {
              console.error('Error handling poll vote (upsert path):', err && err.message ? err.message : err);
            }
          } else {
            console.log(`[poll] Vote received via messages.upsert for poll ${pollKey.id}, but poll is not yet in activePolls. Buffering vote to retry...`);
            pollCommands.bufferPendingVote(pollKey.id, pollKey, updateEntry, sock, getPollContext()).catch((err) => {
              console.error(`[poll] Error in bufferPendingVote for poll ${pollKey.id}:`, err.message);
            });
          }
        }
        continue;
      }

      try {
        await handleMessage(sock, msg, groupName);
      } catch (err) {
        console.error('Error handling message:', err && err.message ? err.message : err);
      }
    }
  });

  sock.ev.on('messages.update', async (updates) => {
    try {
      for (const { key, update } of updates) {
        const remoteJid = key?.remoteJid || update?.key?.remoteJid;
        if (!remoteJid) continue;

        const isGroup = remoteJid.endsWith('@g.us');
        const isDirect = !isGroup && (remoteJid.endsWith('@s.whatsapp.net') || remoteJid.endsWith('@lid'));
        if (!isGroup && !isDirect) continue;

        let groupName = 'Direct Message';
        if (isGroup) {
          const metadata = await groupCommands.getGroupMetadata(sock, remoteJid, recordName);
          groupName = metadata?.subject || remoteJid;
          if (!groupsConfig.isGroupAllowed(remoteJid, groupName)) {
            if (update?.message) {
              console.log(`[groups] Ignored message update from unconfigured group "${groupName}" (${remoteJid})`);
            }
            continue;
          }
        } else if (isDirect) {
          const isSuper = groupsConfig.isSuperAdmin(remoteJid);
          const adminGroups = await groupCommands.getAdminGroupsForUser(sock, remoteJid);
          if (!isSuper && adminGroups.length === 0) {
            if (update?.message) {
              console.log(`[DM] Ignored direct message update from non-admin user ${remoteJid}`);
            }
            continue;
          }
        }

        const msgErrorStatus = proto?.WebMessageInfo?.Status?.ERROR ?? 0;
        if (update && update.status === msgErrorStatus && key?.fromMe) {
          const failedId = key?.id || update.key?.id;
          const errorParams = Array.isArray(update.messageStubParameters) ? update.messageStubParameters : [];
          console.warn(`⚠️ [${new Date().toISOString()}] [wa-msg-error] WhatsApp returned error status for sent message ${failedId} in ${remoteJid} (params: ${JSON.stringify(errorParams)})`);
          if (failedId && activePolls.has(failedId)) {
            pollCommands.handlePollSendFailed(remoteJid, failedId, getPollContext(), { errorParams });
          }
          continue;
        }

        if (update && update.message === null) {
          const deletedId = key?.id || update.key?.id;
          if (deletedId && activePolls.has(deletedId)) {
            pollCommands.handlePollDeleted(remoteJid, deletedId, getPollContext());
          }
        }

        if (update && (update.message || update.editedMessage || update.protocolMessage || update.secretEncryptedMessage)) {
          if (isGroup) {
            syncMemberLabelFromMessage({ key, update, message: update.message || update }, groupName);
          }
          const editDetails = getEditedMessageDetails({ key, update: { message: update.message || update, messageTimestamp: update.messageTimestamp } }, messageStore);
          if (editDetails && editDetails.text) {
            await handleEditedMessage(sock, { key, message: update.message || update }, editDetails, groupName);
          }
        }

        const unwrappedUpdateMsg = normalizeMessageContent(update?.message);
        let pollUpdates = update.pollUpdates;
        let targetKey = key;
        if (!pollUpdates && unwrappedUpdateMsg?.pollUpdateMessage) {
          const pum = unwrappedUpdateMsg.pollUpdateMessage;
          targetKey = pum.pollCreationMessageKey || key;
          pollUpdates = [{
            pollUpdateMessageKey: key,
            vote: pum.vote,
            senderTimestampMs: update.messageTimestamp || Date.now()
          }];
        }

        if (pollUpdates && targetKey?.id) {
          if (activePolls.has(targetKey.id)) {
            console.log(`[poll] Vote received via messages.update for poll ${targetKey.id} (${pollUpdates.length} entry/entries)`);
            try {
              await pollCommands.processPollVoteEvent(sock, targetKey, pollUpdates, getPollContext());
            } catch (err) {
              console.error('Error handling poll update:', err && err.message ? err.message : err);
            }
          } else {
            console.log(`[poll] Vote received via messages.update for poll ${targetKey.id}, but poll is not yet in activePolls. Buffering vote to retry...`);
            for (const pu of pollUpdates) {
              pollCommands.bufferPendingVote(targetKey.id, targetKey, pu, sock, getPollContext()).catch((err) => {
                console.error(`[poll] Error in bufferPendingVote for poll ${targetKey.id}:`, err.message);
              });
            }
          }
          continue;
        }
      }
    } catch (err) {
      console.error(`⚠️ [${new Date().toISOString()}] Error in messages.update outer loop:`, err);
    }
  });

  sock.ev.on('messages.delete', async (item) => {
    try {
      const jid = item.jid || (Array.isArray(item.keys) && item.keys[0]?.remoteJid);
      if (jid && jid.endsWith('@g.us')) {
        const metadata = await groupCommands.getGroupMetadata(sock, jid, recordName);
        groupName = metadata?.subject || jid;
        if (!groupsConfig.isGroupAllowed(jid, groupName)) return;
      }

      if (item.all && item.jid) {
        for (const [pollId, pollState] of [...activePolls.entries()]) {
          if (pollState.remoteJid === item.jid) {
            pollCommands.handlePollDeleted(item.jid, pollId, getPollContext());
          }
        }
      } else if (Array.isArray(item.keys)) {
        for (const key of item.keys) {
          if (key?.id && activePolls.has(key.id)) {
            pollCommands.handlePollDeleted(key.remoteJid, key.id, getPollContext());
          }
        }
      }
    } catch (err) {
      console.error(`⚠️ [${new Date().toISOString()}] Error in messages.delete:`, err);
    }
  });
}

let isStarting = false;
let reconnectTimeout = null;
let consecutiveDisconnects = 0;

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimeout) {
    clearTimeout(reconnectTimeout);
  }
  reconnectTimeout = setTimeout(() => {
    reconnectTimeout = null;
    launchBot();
  }, delayMs);
}

async function launchBot() {
  if (isStarting) return;
  isStarting = true;
  try {
    if (botSock) {
      isBotConnected = false;
      botSock.isConnected = false;
      try {
        botSock.ev.removeAllListeners();
        botSock.end(undefined);
      } catch (e) { }
      botSock = null;
    }
    await startBot();
  } catch (err) {
    console.error(`💥 [${new Date().toISOString()}] Error during startBot():`, err && err.stack ? err.stack : err);
    console.log('🔄 Retrying in 5 seconds...');
    scheduleReconnect(5000);
  } finally {
    isStarting = false;
  }
}

if (require.main === module) {
  setInterval(() => {
    // Keeps event loop actively referenced
  }, 30000);

  // Read-only API for the Tenbot companion iOS app; independent of the Baileys
  // connection lifecycle so it stays up across reconnects.
  mobileApiServer.start({ getActivePolls: () => activePolls });

  launchBot();
}

module.exports = {
  createMatchPoll: (...args) => pollCommands.createMatchPoll(...args, getPollContext()),
  parsePollCreationText: pollCommands.parsePollCreationText,
  handleDirectPollCreation: (sock, chatId, sender, msg, parsed, opts) =>
    pollCommands.handleDirectPollCreation(sock, chatId, sender, msg, parsed, opts, getPollContext()),
  handleMessage,
  handleIncomingPollCreation,
  handleEditedMessage,
  getEditedMessageDetails,
  decryptMessageEdit,
  tryDecryptMessageEdit,
  extractText,
  extractMemberLabelUpdate,
  syncMemberLabelFromMessage,
  extractNamedPlayersFromTitle: pollCommands.extractNamedPlayersFromTitle,
  resolveManualPollPlayers: pollCommands.resolveManualPollPlayers,
  hasTimeSpecifiedInTitle: pollCommands.hasTimeSpecifiedInTitle,
  handleGroupLineup,
  buildContextBlurb,
  getResponse,
  resolveLlmQuotaGroupId
};
