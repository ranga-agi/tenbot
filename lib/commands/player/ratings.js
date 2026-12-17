/**
 * Player Ratings & TennisRecord Configuration Handlers
 */

const ratings = require('../../ratings');
const namesStore = require('../../names');
const tennisRecord = require('../../tennisRecord');
const stats = require('../../stats');
const { isUserAdmin } = require('../groupCommands');
const { nameFor, canUserManagePlayerAlias } = require('./profile');

const TRIGGER_PREFIX = '@tenbot';

async function resolveRatingTarget(sock, chatId, senderJid, senderName, playerName, actionVerb) {
  const targetPlayer = playerName || senderName || (senderJid ? nameFor(senderJid) : 'me');
  const canManage = await canUserManagePlayerAlias(sock, chatId, senderJid, senderName, targetPlayer);
  if (!canManage) {
    return {
      error: `⚠️ Only group admins can ${actionVerb} ratings for other players. You can ${actionVerb === 'update' ? 'set' : actionVerb} your own rating.`
    };
  }

  let targetJid = null;
  const tKey = ratings.keyFor(targetPlayer);
  const isSelf = ['me', 'myself', 'my', 'i'].includes(tKey) ||
    (senderName && ratings.keyFor(senderName) === tKey) ||
    (senderJid && ratings.keyFor(nameFor(senderJid)) === tKey);

  let resolvedPlayerName = targetPlayer;
  if (isSelf) {
    targetJid = senderJid || null;
    const styledSelf = (senderJid && typeof namesStore.getDisplayName === 'function')
      ? namesStore.getDisplayName(senderJid, chatId)
      : null;
    resolvedPlayerName = styledSelf || (senderName !== 'Someone' ? senderName : (senderJid ? nameFor(senderJid) : 'Player'));
  } else {
    const match = namesStore.findIdByNameOrAlias(targetPlayer, chatId);
    if (match) {
      targetJid = match.id || null;
      const styled = (match.id && typeof namesStore.getDisplayName === 'function')
        ? namesStore.getDisplayName(match.id, chatId)
        : null;
      resolvedPlayerName = styled || match.entry?.name || targetPlayer;
    }
  }

  return { targetJid, resolvedPlayerName };
}

async function handleSetRating(sock, chatId, senderJid, senderName, playerName, ratingVal) {
  if (typeof ratingVal !== 'number' || Number.isNaN(ratingVal) || ratingVal < ratings.MIN_RATING || ratingVal > ratings.MAX_RATING) {
    return `Please provide a valid rating between ${ratings.MIN_RATING} and ${ratings.MAX_RATING}, e.g. "!setrating 3.5" or "${TRIGGER_PREFIX} set my rating to 4.0".`;
  }

  const resolved = await resolveRatingTarget(sock, chatId, senderJid, senderName, playerName, 'update');
  if (resolved.error) return resolved.error;

  const updated = ratings.setRating(resolved.resolvedPlayerName, ratingVal, { jid: resolved.targetJid, chatId });
  return `Updated rating for ${resolved.resolvedPlayerName} to ${ratings.formatRating(updated)}.`;
}

async function handleResetRating(sock, chatId, senderJid, senderName, playerName) {
  const resolved = await resolveRatingTarget(sock, chatId, senderJid, senderName, playerName, 'reset');
  if (resolved.error) return resolved.error;

  const res = await ratings.resetRating(resolved.resolvedPlayerName, { jid: resolved.targetJid, sock, chatId });
  if (!res) {
    return `Could not reset rating for "${resolved.resolvedPlayerName}".`;
  }

  if (res.disabledByGroup) {
    return `🔄 Reset rating for "${res.name}" to default ${ratings.formatRating(res.rating)} (TennisRecord lookups are disabled for this group).`;
  }

  if (res.transient) {
    return `⚠️ Could not reach TennisRecord.com right now (${res.failureReason || 'temporary error'}) to reset "${res.name}". Kept rating at ${ratings.formatRating(res.rating)}.`;
  }

  if (res.tennisRecord === false) {
    return `🔄 Reset rating for "${res.name}" to default ${ratings.formatRating(res.rating)} (TennisRecord profile not verified; automatic updates paused).`;
  }

  const locStr = res.tennisRecordLocation ? ` (${res.tennisRecordLocation})` : '';
  const urlStr = res.tennisRecordUrl ? ` -> ${res.tennisRecordUrl}` : '';
  return `🔄 Reset rating for "${res.name}" to baseline ${ratings.formatRating(res.rating)}${locStr}${urlStr}.`;
}

async function handleUnsetRating(sock, chatId, senderJid, senderName, targetPlayerName, explicitRating = null) {
  const resolved = await resolveRatingTarget(sock, chatId, senderJid, senderName, targetPlayerName, 'unset');
  if (resolved.error) return resolved.error;

  const res = ratings.unsetRating(resolved.resolvedPlayerName, explicitRating, { jid: resolved.targetJid, chatId });
  if (!res) {
    return `Could not unset rating for "${resolved.resolvedPlayerName}".`;
  }

  const ratingStr = ratings.formatRating(res.rating);
  return `ℹ️ Marked "${res.name}" as not having a TennisRecord profile (automatic updates paused). Rating set to ${ratingStr}.`;
}

function parseRatingNameAndNumber(raw, defaultSenderName = null) {
  const forMatch = raw.match(/^for\s+(.+?)\s*(?:=|\bto\b|:)?\s*(\d+(?:\.\d+)?)$/i) ||
                   raw.match(/^(.+?)\s+\bfor\b\s+(\d+(?:\.\d+)?)$/i);
  if (forMatch) {
    return { name: forMatch[1].trim(), rating: parseFloat(forMatch[2]) };
  }

  const delimMatch = raw.match(/^(.+?)\s*(?:=|:|->|\bto\b|\bas\b)\s*(\d+(?:\.\d+)?)$/i);
  if (delimMatch) {
    return { name: delimMatch[1].trim(), rating: parseFloat(delimMatch[2]) };
  }

  const spaceMatch = raw.match(/^(.+?)\s+(\d+(?:\.\d+)?)$/);
  if (spaceMatch && Number.isNaN(parseFloat(spaceMatch[1]))) {
    return { name: spaceMatch[1].trim(), rating: parseFloat(spaceMatch[2]) };
  }

  const num = parseFloat(raw);
  if (!Number.isNaN(num) && /^\d+(?:\.\d+)?$/.test(raw)) {
    return { name: defaultSenderName || 'me', rating: num };
  }

  return null;
}

function parseUnsetRatingCommand(text, defaultSenderName = null) {
  const raw = text.replace(/^!(?:unsetrating|notennisrecord|unrated|norating)\s*/i, '').trim();
  if (!raw) {
    return { name: defaultSenderName || 'me', rating: null };
  }

  const parsed = parseRatingNameAndNumber(raw, defaultSenderName);
  if (parsed) return parsed;

  const cleanName = raw.replace(/^for\s+/i, '').trim();
  return { name: cleanName, rating: null };
}

function parseSetRatingCommand(text, defaultSenderName = null) {
  const raw = text.replace(/^!(?:myrating|setrating)\s*/i, '').trim();
  if (!raw) return null;

  const parsed = parseRatingNameAndNumber(raw, defaultSenderName);
  if (parsed) return parsed;

  const num = parseFloat(raw);
  if (!Number.isNaN(num)) {
    return { name: defaultSenderName || 'me', rating: num };
  }

  return null;
}

function formatRatings(chatId = null) {
  const board = ratings.getAllRatings();
  const defaultRating = typeof ratings.getDefaultRating === 'function'
    ? ratings.getDefaultRating(null, chatId)
    : ratings.INITIAL_RATING;
  if (board.length === 0) {
    return `Nobody's rated yet -- everyone starts from their TennisRecord rating (or ${ratings.formatRating(defaultRating)}) once they play a poll or set their rating.`;
  }
  const groupMembers = chatId ? namesStore.getGroupMembers(chatId) : null;
  const isGroup = Boolean(chatId && typeof chatId === 'string' && chatId.endsWith('@g.us'));
  const scopeChatId = isGroup ? chatId : null;
  const filteredBoard = (groupMembers && groupMembers.size > 0)
    ? board.filter((p) => {
        if (isGroup && Array.isArray(p.groups) && p.groups.length > 0) {
          return p.groups.includes(chatId);
        }
        const idNorm = (p.id || '').toLowerCase();
        const numOnly = idNorm.split('@')[0];
        const resolvedPn = p.pn || (typeof namesStore.getPnByLid === 'function' ? namesStore.getPnByLid(p.id) : null);
        const pnNorm = (resolvedPn || '').toLowerCase();
        const pnNum = pnNorm.split('@')[0];
        const canonicalId = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(p.id) : null;
        const canonNorm = (canonicalId || '').toLowerCase();
        const canonNum = canonNorm.split('@')[0];
        const nameKey = ratings.keyFor(p.name);
        const waName = (p.id && typeof namesStore.getName === 'function') ? namesStore.getName(p.id) : null;
        const waNameKey = waName ? ratings.keyFor(waName) : null;
        const playerGroups = typeof namesStore.getGroupsForPlayer === 'function' ? namesStore.getGroupsForPlayer(p.id) : [];
        return (
          groupMembers.has(idNorm) ||
          (numOnly && groupMembers.has(numOnly)) ||
          (pnNorm && groupMembers.has(pnNorm)) ||
          (pnNum && groupMembers.has(pnNum)) ||
          (canonNorm && groupMembers.has(canonNorm)) ||
          (canonNum && groupMembers.has(canonNum)) ||
          (Array.isArray(playerGroups) && playerGroups.includes(chatId)) ||
          groupMembers.has(nameKey) ||
          (waNameKey && groupMembers.has(waNameKey))
        );
      })
    : (isGroup
        ? board.filter((p) => {
            if (Array.isArray(p.groups) && p.groups.length > 0) {
              return p.groups.includes(chatId);
            }
            return typeof namesStore.isIdAllowedInChat === 'function'
              ? namesStore.isIdAllowedInChat(p.id, chatId)
              : true;
          })
        : board);

  if (filteredBoard.length === 0) {
    return `Nobody in this group has a recorded rating yet -- players start from their TennisRecord rating (or ${ratings.formatRating(defaultRating)}) once they vote in a match poll or set their rating.`;
  }

  const displayRows = filteredBoard
    .map((p) => {
      const displayName = (p.id && typeof namesStore.getDisplayName === 'function'
        ? namesStore.getDisplayName(p.id, scopeChatId)
        : null) || p.name;
      return { ...p, displayName };
    })
    .sort((a, b) => b.rating - a.rating || a.displayName.localeCompare(b.displayName));
  const lines = displayRows.map((p, i) => `${i + 1}. ${p.displayName} — ${ratings.formatRating(p.rating)}`);
  return `📊 Player ratings (${ratings.formatRating(ratings.MIN_RATING)}–${ratings.formatRating(ratings.MAX_RATING)}):\n${lines.join('\n')}`;
}

function handleGetRatings({ player = null, sender = null, senderJid = null, chatId = null } = {}) {
  const effectiveChatId = chatId && chatId.endsWith('@g.us') ? chatId : null;
  const query = String(player || '').trim();

  if (!query) {
    return formatRatings(effectiveChatId);
  }

  const qKey = ratings.keyFor(query);
  const isSelf = ['me', 'myself', 'my', 'i'].includes(qKey);
  const lookupName = isSelf ? (sender && sender !== 'Someone' ? sender : (senderJid ? nameFor(senderJid) : query)) : query;
  const lookupJid = isSelf ? (senderJid || null) : null;
  const isExplicitRef = typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(lookupName);

  const nameMatch = !isSelf
    ? (namesStore.findIdByNameOrAlias(lookupName, effectiveChatId) ||
        (effectiveChatId && isExplicitRef ? namesStore.findIdByNameOrAlias(lookupName, null) : null))
    : (senderJid ? namesStore.findIdByNameOrAlias(senderJid, null) : null);

  const found = ratings.findPlayer(lookupName, nameMatch?.id || lookupJid, null, effectiveChatId);
  if (found && found.entry) {
    const displayId = nameMatch?.id || found.key || lookupJid;
    const styledName = (displayId && typeof namesStore.getDisplayName === 'function')
      ? namesStore.getDisplayName(displayId, effectiveChatId)
      : null;
    const displayName = styledName || nameMatch?.entry?.name || namesStore.getName(found.key) || found.entry?.name || lookupName;
    return `📊 ${displayName}: ${ratings.formatRating(found.entry.rating)} (scale ${ratings.formatRating(ratings.MIN_RATING)}–${ratings.formatRating(ratings.MAX_RATING)})`;
  }

  const defaultRating = typeof ratings.getDefaultRating === 'function'
    ? ratings.getDefaultRating(nameMatch?.id || lookupJid || lookupName, effectiveChatId)
    : ratings.INITIAL_RATING;
  return `No recorded rating found for "${lookupName}" (default starting rating is ${ratings.formatRating(defaultRating)}).\n\n${formatRatings(effectiveChatId)}`;
}

async function handleTennisRecordConfigCommand(sock, chatId, senderJid, text) {
  const rawArgs = text.replace(/^!(?:trconfig|tennisrecordconfig|tennisrecord)\s*/i, '').trim();
  if (!rawArgs || rawArgs.toLowerCase() === 'get' || rawArgs.toLowerCase() === 'status' || rawArgs.toLowerCase() === 'show') {
    return tennisRecord.formatConfig();
  }

  const isAdmin = await isUserAdmin(sock, chatId, senderJid);
  if (!isAdmin) {
    return '⚠️ Only group admins can update TennisRecord configuration.';
  }

  const cleanArgs = rawArgs.replace(/^set\s+/i, '').trim();
  const match = cleanArgs.match(/^([a-zA-Z0-9_-]+)\s*(?:=|\s+)\s*(.+)$/);
  if (!match) {
    return 'Usage: `!trconfig` to view settings, or `!trconfig set <key>=<value>` (e.g. `!trconfig set timeout=8000`, `!trconfig set certstatus=suspended`, `!trconfig set url=https://www.tennisrecord.com`)';
  }

  const key = match[1].toLowerCase().replace(/[-_]/g, '');
  const val = match[2].trim();

  const updateObj = {};
  if (key === 'url' || key === 'baseurl' || key === 'host') {
    updateObj.url = val;
  } else if (key === 'certstatus' || key === 'sslstatus' || key === 'certcheck') {
    updateObj.certStatus = val;
  } else if (key === 'timeout' || key === 'timeoutms') {
    updateObj.timeout = val;
  } else if (key === 'useragent') {
    updateObj.userAgent = val;
  } else if (key === 'preferredlocation' || key === 'location') {
    updateObj.preferredLocation = val;
  } else if (key === 'refreshintervaldays' || key === 'refreshdays' || key === 'refreshinterval') {
    updateObj.refreshIntervalDays = Number(val);
  } else if (key === 'enabled') {
    updateObj.enabled = val === 'true' || val === '1' || val === 'on';
  } else if (key === 'maxredirects') {
    updateObj.maxRedirects = Number(val);
  } else {
    return `⚠️ Unknown configuration setting "${match[1]}". Available settings: url, certstatus, timeout, userAgent, preferredLocation, refreshIntervalDays, enabled, maxRedirects.`;
  }

  tennisRecord.updateConfig(updateObj);
  return `✅ Updated TennisRecord configuration:\n\n${tennisRecord.formatConfig()}`;
}

module.exports = {
  TRIGGER_PREFIX,
  formatRatings,
  handleGetRatings,
  parseSetRatingCommand,
  handleSetRating,
  handleResetRating,
  handleUnsetRating,
  parseUnsetRatingCommand,
  handleTennisRecordConfigCommand
};
