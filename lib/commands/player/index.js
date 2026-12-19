/**
 * Player, Rating, Alias, Availability, and Score Commands
 * Main dispatcher (handlePlayerCommand, executePlayerTool) & unified exports.
 */

const stats = require('../../stats');
const ratings = require('../../ratings');
const tennisRecord = require('../../ratingProviders/tennisRecord');
const groupsConfig = require('../../groupsConfig');
const h2h = require('../../h2h');
const playerStatsCard = require('../../playerStatsCard');
const playerTrendCard = require('../../playerTrendCard');
const playerActivityCard = require('../../playerActivityCard');
const matchupCallouts = require('../../matchupCallouts');
const leaderboardCard = require('../../leaderboardCard');
const ratingsCard = require('../../ratingsCard');
const { sendMessageAndRecord } = require('../../botMessage');
const { isUserAdmin, extractGroupFlag, resolveTargetChat, getGroupMetadata, getAdminGroupsForUser } = require('../groupCommands');
const pairHistory = require('../../pairHistory');
const playerActivity = require('../../playerActivity');
const { normalizeCommandDashes } = require('../../textNormalize');

const profile = require('./profile');
const ratingsCmd = require('./ratings');
const scores = require('./scores');

const {
  nameFor,
  canUserManagePlayerAlias,
  knownPlayers,
  handleSetFullName,
  parseFullNameCommand,
  normalizePhoneNumber,
  parseMapLidLine,
  parseMapLidCommand,
  handleMapLid,
  parseAliasCommand,
  formatAliases,
  handleAliasQuery,
  handleGetAliases,
  handleAddAlias,
  handleDeleteAlias,
  handleResolveName,
  formatAvailability,
  handlePlayerActivity,
  handleLatestActivity,
  handleInactivePlayers
} = profile;

const {
  TRIGGER_PREFIX,
  formatRatings,
  handleGetRatings,
  parseSetRatingCommand,
  handleSetRating,
  handleResetRating,
  handleUnsetRating,
  parseUnsetRatingCommand,
  handleTennisRecordConfigCommand,
  handleTennisDeskConfigCommand,
  handleRatingProviderCommand
} = ratingsCmd;

const {
  filterLeaderboardForGroup,
  formatLeaderboard,
  buildMonthlyPerformanceAnalytics,
  formatMonthlyWinnersSummary,
  publishMonthlyLeaderboards,
  handleListScores,
  canUserManageScore,
  handleDeleteScore,
  handleEditScore,
  parseSide,
  parseMatchResultExpression,
  parseMatchResultWithIds,
  applyScoreReport,
  applyMultipleScoreReports,
  splitScoreCommandEntries,
  handleScoreCommand,
  handleReportScore,
  handleFreeformScore
} = scores;

function getMentionedJids(msg, context = {}) {
  if (Array.isArray(context?.mentionedJids) && context.mentionedJids.length > 0) {
    return context.mentionedJids;
  }
  const raw = msg?.message || msg;
  if (!raw || typeof raw !== 'object') return [];
  const inner =
    raw.ephemeralMessage?.message ||
    raw.viewOnceMessage?.message ||
    raw.viewOnceMessageV2?.message ||
    raw.protocolMessage?.editedMessage ||
    raw.editedMessage?.message ||
    raw;
  const ctx =
    inner?.extendedTextMessage?.contextInfo ||
    inner?.imageMessage?.contextInfo ||
    inner?.videoMessage?.contextInfo ||
    inner?.documentMessage?.contextInfo ||
    inner?.contextInfo ||
    raw?.extendedTextMessage?.contextInfo ||
    raw?.contextInfo ||
    null;
  return Array.isArray(ctx?.mentionedJid) ? ctx.mentionedJid : [];
}

function extractGlobalFlag(text) {
  if (!text || typeof text !== 'string') return { isGlobal: false, cleanText: text };
  const flagRegex = /(?:^|\s)(--global|-G)(?=\s|$)/i;
  if (!flagRegex.test(text)) {
    return { isGlobal: false, cleanText: text };
  }
  const cleanText = text.replace(/(?:^|\s)(--global|-G)(?=\s|$)/gi, ' ').replace(/[ \t]+/g, ' ').trim();
  return { isGlobal: true, cleanText };
}

function parseBallDutySwapArgs(rawArg = '', { mentionedJids = [], sender = null, senderJid = null } = {}) {
  const match = String(rawArg || '').trim().match(/^(?:swap|set|assign|change)\b\s*([\s\S]*)$/i);
  if (!match) return null;
  let body = match[1].trim();
  let courtQuery = null;
  let playerQuery = body;

  if (body.includes('=')) {
    const [lhs, rhs] = body.split('=').map((s) => s.trim());
    const isCourtSide = (s) => /^(?:(?:court|ct)\s*\d+|\d+)$/i.test(s);
    if (isCourtSide(lhs) && rhs) {
      courtQuery = lhs;
      playerQuery = rhs;
    } else if (isCourtSide(rhs) && lhs) {
      playerQuery = lhs;
      courtQuery = rhs;
    }
  } else {
    const trailingCourt = body.match(/^(.*?)\s+(?:on\s+|for\s+)?((?:court|ct)\s*\d+)\s*$/i);
    const leadingCourt = !trailingCourt ? body.match(/^((?:court|ct)\s*\d+)\s+(?:to\s+)?(.+)$/i) : null;
    if (trailingCourt && trailingCourt[1].trim()) {
      playerQuery = trailingCourt[1].trim();
      courtQuery = trailingCourt[2].trim();
    } else if (leadingCourt && leadingCourt[2].trim()) {
      courtQuery = leadingCourt[1].trim();
      playerQuery = leadingCourt[2].trim();
    }
  }

  if (/^(?:me|myself|i)$/i.test(playerQuery)) {
    playerQuery = (sender && sender !== 'Someone' ? sender : null) || senderJid || playerQuery;
  } else if (Array.isArray(mentionedJids) && mentionedJids.length > 0 && /@\S+/.test(playerQuery)) {
    playerQuery = mentionedJids[0];
  }

  return { courtQuery, playerQuery };
}

/**
 * Handles text commands for player ratings, aliases, full names, availability, and score reports.
 */
async function handlePlayerCommand(sock, rawText, chatId, sender, senderJid, msg, activePolls = new Map(), context = {}) {
  const text = normalizeCommandDashes(rawText);
  const lower = text.toLowerCase();

  // Extract --group flag if present and resolve target group for DMs or explicit queries
  const { groupQuery, cleanText: commandText } = (typeof extractGroupFlag === 'function')
    ? extractGroupFlag(text)
    : { groupQuery: null, cleanText: text };
  if (!commandText.startsWith("!")) return null;
  let effectiveChatId = chatId;
  let resolvedGroupName = null;

  if (groupQuery || (chatId && !chatId.endsWith('@g.us'))) {
    try {
      if (typeof resolveTargetChat === 'function') {
        const targetRes = await resolveTargetChat(sock, chatId, senderJid, groupQuery, { ...context, activePolls }, { requireAdmin: false });
        if (targetRes && !targetRes.error && targetRes.targetChatId) {
          effectiveChatId = targetRes.targetChatId;
          resolvedGroupName = targetRes.groupName || null;
        } else if (groupQuery && targetRes?.error) {
          return targetRes.error;
        }
      }
    } catch (_) {}
  }

  // Availability
  if (lower.startsWith('!free')) {
    const when = commandText.slice('!free'.length).trim();
    if (!when) return formatAvailability(effectiveChatId);
    stats.setAvailable(sender, when, effectiveChatId);
    return `Got it, ${sender} is free ${when}. Send "!free" to see the full list.`;
  }

  if (lower === '!notfree') {
    stats.removeAvailable(sender, effectiveChatId);
    return `Removed ${sender} from the availability list.`;
  }

  if (lower === '!clearfree') {
    const isAdmin = await isUserAdmin(sock, effectiveChatId, senderJid);
    if (!isAdmin) {
      return '⚠️ Only group admins can use !clearfree.';
    }
    stats.clearAvailability(effectiveChatId);
    return 'Availability list cleared for everyone.';
  }

  // Aliases
  const commandLower = commandText.toLowerCase();
  if (commandLower === '!aliases' || commandLower === '!alias list') {
    return formatAliases(effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null);
  }

  const aliasesPlayerMatch = commandText.match(/^!aliases\s+([\s\S]+)$/i);
  if (aliasesPlayerMatch) {
    return handleAliasQuery({
      query: aliasesPlayerMatch[1],
      sender,
      senderJid,
      chatId: effectiveChatId
    });
  }

  const aliasLookupMatch = commandText.match(/^!alias(?:\s+([\s\S]*))?$/i);
  if (aliasLookupMatch) {
    return handleAliasQuery({
      query: aliasLookupMatch[1] || '',
      sender,
      senderJid,
      chatId: effectiveChatId
    });
  }

  if (/^!(?:setalias|addalias)\b/i.test(commandLower)) {
    const senderDisplayName = sender !== 'Someone' ? sender : (senderJid ? nameFor(senderJid) : 'me');
    const { isGlobal, cleanText: aliasCmdText } = extractGlobalFlag(commandText);
    const parsedRaw = parseAliasCommand(aliasCmdText, null);
    const isSelf = Boolean(parsedRaw && /^(?:me|myself|my|i)$/i.test(parsedRaw.name));
    const parsed = parseAliasCommand(aliasCmdText, senderDisplayName);
    if (!parsed || !parsed.name || !parsed.alias) {
      return 'Couldn\'t parse that. Use: "!setalias <alias>" (for yourself) or "!setalias <player name> = <alias>"\ne.g. "!setalias PK" or "!setalias Jonathan Doe = JD"';
    }
    return await handleAddAlias({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      playerName: parsed.name,
      aliasName: parsed.alias,
      isTool: false,
      isGlobal,
      isSelf
    });
  }

  if (/^!(?:deletealias|delalias|removealias|rmalias)\b/i.test(commandLower)) {
    const { isGlobal, cleanText: aliasCmdText } = extractGlobalFlag(commandText);
    const parsed = parseAliasCommand(aliasCmdText, '__NONE__') || { name: null, alias: aliasCmdText.replace(/^!(?:deletealias|delalias|removealias|rmalias)\s*/i, '').trim() };
    if (!parsed || (!parsed.name && !parsed.alias)) {
      return 'Use: !deletealias <player name> = <alias> or !deletealias <alias>\ne.g. "!deletealias Jonathan Doe = JD" or "!deletealias JD"';
    }
    const targetAlias = parsed.alias || parsed.name;
    const targetPlayer = (parsed.alias && parsed.name && parsed.name !== '__NONE__') ? parsed.name : null;
    return await handleDeleteAlias({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      targetPlayer,
      targetAlias,
      isTool: false,
      isGlobal
    });
  }

  // Full Name
  if (commandLower.startsWith('!setfullname') || commandLower.startsWith('!fullname')) {
    const senderDisplayName = sender !== 'Someone' ? sender : (senderJid ? nameFor(senderJid) : 'me');
    const parsedRaw = parseFullNameCommand(commandText, null);
    const isSelf = Boolean(parsedRaw && /^(?:me|myself|my|i)$/i.test(parsedRaw.name));
    const parsed = parseFullNameCommand(commandText, senderDisplayName);
    if (!parsed || !parsed.fullName) {
      return 'Please provide a full name. Use: "!fullname <full name>" or "!setfullname <player name> = <full name>"\ne.g. "!fullname Roger Federer" or "!setfullname John = Johnathan Smith"';
    }
    return await handleSetFullName(sock, effectiveChatId, senderJid, sender, parsed.name, parsed.fullName, {
      isSelf,
      mentionedJids: getMentionedJids(msg, context)
    });
  }

  // Phone -> LID mapping
  if (/^!(?:maplid|setlid|mapphone|linkphone)(?:\s|$)/i.test(commandLower)) {
    return await handleMapLid(sock, chatId, senderJid, commandText, {
      targetGroupId: effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null,
      groupQuery
    });
  }

  // Admin/Superadmin name resolution diagnostic
  if (/^!(?:resolvename|checkname|lookupname|findname|whois)(?:\s|$)/i.test(commandLower)) {
    const { isGlobal, cleanText: resolveCmdText } = extractGlobalFlag(commandText);
    const query = resolveCmdText.replace(/^!(?:resolvename|checkname|lookupname|findname|whois)\s*/i, '').trim();
    return await handleResolveName({
      sock,
      chatId,
      targetGroupId: effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null,
      groupName: resolvedGroupName,
      groupQuery,
      explicitContextTarget: Boolean(context?.targetGroupJid),
      isGlobal,
      senderJid,
      query,
      mentionedJids: getMentionedJids(msg, context)
    });
  }

  // Player Activity & Inactive Players
  if (commandLower === '!activity' || commandLower.startsWith('!activity ') ||
      commandLower === '!playeractivity' || commandLower.startsWith('!playeractivity ') ||
      commandLower === '!lastactivity' || commandLower.startsWith('!lastactivity ')) {
    const rawArg = commandText.replace(/^!(?:activity|playeractivity|lastactivity)\s*/i, '').trim();
    const res = await playerActivityCard.handleActivityCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs: rawArg,
      mentionedJids: getMentionedJids(msg, context)
    });
    if (res?.images && res.images.length > 1) {
      return { images: res.images };
    }
    if (res?.image && !res?.error) {
      return { image: res.image };
    }
    return res?.text || res?.textSummary || res?.error;
  }

  if (commandLower === '!latestactivity' || commandLower.startsWith('!latestactivity ') ||
      commandLower === '!singleactivity' || commandLower.startsWith('!singleactivity ')) {
    const rawArg = commandText.replace(/^!(?:latestactivity|singleactivity)\s*/i, '').trim();
    const { remainingText } = playerActivityCard.extractTextFlag(rawArg);
    const mentioned = getMentionedJids(msg, context);
    const target = remainingText
      ? playerActivityCard.resolveTargetPlayerToken(remainingText, effectiveChatId, { senderJid, sender, mentionedJids: mentioned })
      : null;
    return await handleLatestActivity(sock, effectiveChatId, sender, target || null);
  }

  if (commandLower === '!inactiveplayers' || commandLower.startsWith('!inactiveplayers ') ||
      commandLower === '!inactive' || commandLower.startsWith('!inactive ') ||
      commandLower === '!inactiveplayer' || commandLower.startsWith('!inactiveplayer ')) {
    const rawArg = commandText.replace(/^!(?:inactiveplayers|inactiveplayer|inactive)\s*/i, '').trim();
    const { remainingText } = playerActivityCard.extractTextFlag(rawArg);
    return await handleInactivePlayers(sock, effectiveChatId, sender, remainingText || null);
  }

  if (commandLower === '!checkinactivity' || commandLower === '!inactivitycheck') {
    const res = await playerActivity.checkInactivityMilestones(sock, effectiveChatId, { activePolls });
    return `🔍 *Inactivity Check:* Evaluated ${res.checked} player(s).\n` +
      `• 50% Encouragements sent: ${res.halfway.length ? res.halfway.join(', ') : 'None'}\n` +
      `• 75% Participation checks sent: ${res.threeQuarter.length ? res.threeQuarter.join(', ') : 'None'}\n` +
      `• 100% Inactive marked (DMs sent): ${res.inactive.length ? res.inactive.join(', ') : 'None'}`;
  }

  // Scores, Leaderboard & Head-to-Head
  const mentionedJids = getMentionedJids(msg, context);
  if (lower === '!scores' || lower.startsWith('!scores ') || lower === '!results' || lower.startsWith('!results ')) {
    const rawArg = commandText.replace(/^!(?:scores|results)\s*/i, '').trim();
    return handleListScores(effectiveChatId, rawArg || null, { sender, senderJid, mentionedJids });
  }

  if (/^!(?:deletescore|removescore|delscore|cancelscore)\b/i.test(lower)) {
    const target = commandText.replace(/^!(?:deletescore|removescore|delscore|cancelscore)\s*/i, '').trim();
    return await handleDeleteScore(sock, effectiveChatId, senderJid, sender, target);
  }

  if (/^!(?:editscore|updatescore|modifyscore)\b/i.test(lower)) {
    const rawArgs = commandText.replace(/^!(?:editscore|updatescore|modifyscore)\s*/i, '').trim();
    return await handleEditScore(sock, effectiveChatId, senderJid, sender, rawArgs, { mentionedJids });
  }

  if (lower.startsWith('!score')) {
    return handleScoreCommand(commandText, effectiveChatId, { mentionedJids });
  }

  if (/^!(?:leaderboard|standings)\b/i.test(lower)) {
    const rawArgs = commandText.replace(/^!(?:leaderboard|standings)\s*/i, '').trim();
    const res = await leaderboardCard.handleLeaderboardCommand({
      sock,
      chatId: effectiveChatId,
      rawArgs
    });
    if (res?.image) {
      return { image: res.image };
    }
    return res?.text || res?.textSummary;
  }

  if (/^!(?:ballduty|ballduties)(?:\s|$)/i.test(commandLower)) {
    const rawArg = commandText.replace(/^!(?:ballduties|ballduty)\s*/i, '').trim();
    const swapParsed = parseBallDutySwapArgs(rawArg, { mentionedJids, sender, senderJid });
    if (swapParsed) {
      const res = pairHistory.reassignBallDuty({
        chatId: effectiveChatId,
        courtQuery: swapParsed.courtQuery,
        playerQuery: swapParsed.playerQuery
      });
      if (res?.error) return res.error;
      const prevNote = res.previousPlayerName ? ` (was ${res.previousPlayerName})` : '';
      return `🟡 *Ball Duty updated* for *${res.court}*: *${res.playerName}*${prevNote}`;
    }
    return pairHistory.formatBallDutyReport(effectiveChatId);
  }

  if (/^!(?:h2h|headtohead|rivalry)(?:\s|$)/i.test(commandLower)) {
    const rawArgs = commandText.replace(/^!(?:h2h|headtohead|rivalry)\s*/i, '').trim();
    const res = await h2h.handleH2hCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids
    });
    if (res?.error) {
      return res.text || res.error;
    }
    return { image: res.image };
  }

  if (/^!(?:stats|playerstats|mycard|card)(?:\s|$)/i.test(commandLower)) {
    const rawArgs = commandText.replace(/^!(?:stats|playerstats|mycard|card)\s*/i, '').trim();
    const res = await playerStatsCard.handleStatsCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids
    });
    if (res?.error) {
      return res.text || res.error;
    }
    return { image: res.image };
  }

  if (/^!(?:dailytrend|dailystats|trend)(?:\s|$)/i.test(commandLower)) {
    const rawArgs = commandText.replace(/^!(?:dailytrend|dailystats|trend)\s*/i, '').trim();
    const res = await playerTrendCard.handleDailyTrendCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids
    });
    if (res?.error) {
      return res.text || res.error;
    }
    if (res?.textOnly) {
      return res.text || res.summaryText;
    }
    return { image: res.image };
  }

  if (/^!(?:monthlytrend|monthlystats|monthly)(?:\s|$)/i.test(commandLower)) {
    const rawArgs = commandText.replace(/^!(?:monthlytrend|monthlystats|monthly)\s*/i, '').trim();
    const res = await playerTrendCard.handleMonthlyTrendCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids
    });
    if (res?.error) {
      return res.text || res.error;
    }
    if (res?.textOnly) {
      return res.text || res.summaryText;
    }
    return { image: res.image };
  }

  if (/^!(?:odds|matchupodds|winprob)(?:\s|$)/i.test(commandLower)) {
    const rawArgs = commandText.replace(/^!(?:odds|matchupodds|winprob)\s*/i, '').trim();
    const res = matchupCallouts.handleOddsCommand({
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids
    });
    if (res?.error) return res.error;
    return res.text;
  }

  // Ratings
  if (/^!(?:myrating|setrating)(?:\s|$)/i.test(commandLower)) {
    const parsed = parseSetRatingCommand(commandText, sender);
    if (!parsed) {
      return `Please provide a valid rating between ${ratings.MIN_RATING} and ${ratings.MAX_RATING}, e.g. "!setrating 3.5" or "${TRIGGER_PREFIX} set my rating to 4.0".`;
    }
    return await handleSetRating(sock, effectiveChatId, senderJid, sender, parsed.name, parsed.rating);
  }

  if (commandLower.startsWith('!resetrating') || commandLower.startsWith('!ratingreset')) {
    const raw = commandText.replace(/^!(?:resetrating|ratingreset)\s*/i, '').trim();
    return await handleResetRating(sock, effectiveChatId, senderJid, sender, raw || null);
  }

  if (commandLower.startsWith('!unsetrating') || commandLower.startsWith('!notennisrecord') || commandLower.startsWith('!unrated') || commandLower.startsWith('!norating')) {
    const parsed = parseUnsetRatingCommand(commandText, sender);
    return await handleUnsetRating(sock, effectiveChatId, senderJid, sender, parsed.name, parsed.rating);
  }

  if (/^!(?:ratings|rating)(?:\s|$)/i.test(commandLower)) {
    const rawArgs = commandText.replace(/^!(?:ratings|rating)\s*/i, '').trim();
    const res = await ratingsCard.handleRatingsCommand({
      sock,
      chatId: effectiveChatId,
      sender,
      senderJid,
      rawArgs,
      mentionedJids
    });
    if (res?.images && res.images.length > 1) {
      return { images: res.images };
    }
    if (res?.image && !res?.error) {
      return { image: res.image };
    }
    return res?.text || res?.textSummary || res?.error;
  }

  // TennisRecord Certificate Check Management
  if (lower === '!suspendcert' || lower === '!suspendcertcheck' || lower === '!certcheck suspend' || lower === '!certcheck off') {
    const isAdmin = await isUserAdmin(sock, chatId, senderJid);
    if (!isAdmin) {
      return '⚠️ Only group admins can change SSL certificate verification settings.';
    }
    tennisRecord.suspendCertCheck();
    return '🔓 TennisRecord SSL certificate validation suspended. Lookups will proceed even if certificates are expired or invalid.';
  }

  if (lower === '!resumecert' || lower === '!resumecertcheck' || lower === '!certcheck resume' || lower === '!certcheck on') {
    const isAdmin = await isUserAdmin(sock, chatId, senderJid);
    if (!isAdmin) {
      return '⚠️ Only group admins can change SSL certificate verification settings.';
    }
    tennisRecord.resumeCertCheck();
    return '🔒 TennisRecord SSL certificate validation resumed (strict verification enabled).';
  }

  if (lower === '!certstatus' || lower === '!certcheck' || lower === '!sslstatus') {
    const isSuspended = tennisRecord.getCertCheckSuspended();
    return `🔒 TennisRecord SSL certificate check status: ${isSuspended ? 'SUSPENDED (insecure / expired certs allowed)' : 'ACTIVE (strict verification enabled)'}.`;
  }

  if (lower === '!trconfig' || lower === '!tennisrecord' || lower === '!tennisrecordconfig' || lower.startsWith('!trconfig ') || lower.startsWith('!tennisrecord ') || lower.startsWith('!tennisrecordconfig ')) {
    return await handleTennisRecordConfigCommand(sock, chatId, senderJid, text);
  }

  if (lower === '!tdconfig' || lower === '!tennisdesk' || lower === '!tennisdeskconfig' || lower.startsWith('!tdconfig ') || lower.startsWith('!tennisdesk ') || lower.startsWith('!tennisdeskconfig ')) {
    return await handleTennisDeskConfigCommand(sock, chatId, senderJid, text);
  }

  if (/^!(?:ratingprovider|setratingprovider|getratingprovider)(?:\s|$)/i.test(commandLower)) {
    return await handleRatingProviderCommand(sock, chatId, senderJid, commandText, {
      effectiveChatId: groupQuery ? effectiveChatId : (chatId && chatId.endsWith('@g.us') ? chatId : null),
      resolvedGroupName: groupQuery ? resolvedGroupName : null
    });
  }

  if (commandLower === '!refreshratings' || commandLower === '!refreshratings all' || commandLower === '!refreshratings --all') {
    const isInGroupChat = Boolean(chatId && chatId.endsWith('@g.us'));
    let targetGroupId = null;
    let targetGroupLabel = null;

    if (groupQuery) {
      targetGroupId = effectiveChatId;
      targetGroupLabel = resolvedGroupName || groupsConfig.getGroupConfig(targetGroupId)?.name || targetGroupId;
    } else if (isInGroupChat) {
      targetGroupId = chatId;
      targetGroupLabel = groupsConfig.getGroupConfig(chatId)?.name || null;
    } else if (!groupsConfig.isSuperAdmin(senderJid)) {
      const adminGroups = (typeof getAdminGroupsForUser === 'function')
        ? await getAdminGroupsForUser(sock, senderJid)
        : [];
      if (adminGroups.length === 0) {
        return '⚠️ Only group admins can use !refreshratings.';
      }
      if (adminGroups.length > 1) {
        return `⚠️ You are an admin of multiple groups. Please specify which group using \`--group="<name>"\` (e.g. \`!refreshratings --group="${adminGroups[0].name}"\`).`;
      }
      targetGroupId = adminGroups[0].id;
      targetGroupLabel = adminGroups[0].name || targetGroupId;
    }

    const adminCheckChat = targetGroupId || chatId;
    const isAdmin = groupsConfig.isSuperAdmin(senderJid) || (await isUserAdmin(sock, adminCheckChat, senderJid));
    if (!isAdmin) {
      return targetGroupId && groupQuery
        ? `⚠️ Only group admins or the bot superadmin can use !refreshratings for "${targetGroupLabel}".`
        : '⚠️ Only group admins can use !refreshratings.';
    }
    if (targetGroupId && targetGroupId.endsWith('@g.us') && !groupsConfig.isTennisRecordEnabled(targetGroupId)) {
      return groupQuery
        ? `ℹ️ TennisRecord rating fetches are disabled for *${targetGroupLabel}*.`
        : 'ℹ️ TennisRecord rating fetches are disabled for this group.';
    }
    if (targetGroupId && targetGroupId.endsWith('@g.us') && sock && typeof sock.groupMetadata === 'function' && typeof getGroupMetadata === 'function') {
      try {
        await getGroupMetadata(sock, targetGroupId);
      } catch (_) {}
    }
    const includePaused = commandLower.includes('all');
    console.log(`[commands] Admin ${sender} (${senderJid}) triggered !refreshratings in ${chatId} (targetGroupId: ${targetGroupId || 'ALL'}, includePaused: ${includePaused})`);
    const { checkedCount, updatedCount, skippedPausedCount = 0 } = await ratings.refreshPeriodicRatings({
      force: true,
      includePaused,
      chatId: targetGroupId
    });
    const scopeNote = (groupQuery && targetGroupLabel) ? ` in *${targetGroupLabel}*` : '';
    const targetProvider = targetGroupId
      ? (typeof groupsConfig.getRatingProvider === 'function' ? groupsConfig.getRatingProvider(targetGroupId) : 'thetennisdesk')
      : null;
    const providerSiteLabel = targetProvider === 'tennisrecord'
      ? 'TennisRecord.com'
      : (targetProvider ? ratings.getProviderDisplayName(targetProvider) : 'The Tennis Desk / TennisRecord');
    let reply = `Checked ${checkedCount} player(s)${scopeNote} on ${providerSiteLabel}: updated ${updatedCount} rating(s).`;
    if (skippedPausedCount > 0 && !includePaused) {
      const suggestedCmd = groupQuery
        ? `!refreshratings --all --group="${groupQuery}"`
        : '!refreshratings --all';
      reply += `\nℹ️ ${skippedPausedCount} paused player(s) (\`tennisRecord: false\`) were skipped. Run \`${suggestedCmd}\` to include them.`;
    }
    return reply;
  }

  return null;
}

/**
 * Handles LLM tool calls for player profile and rating management.
 */
async function executePlayerTool(sock, name, input, sender, senderJid, chatId, context = {}) {
  let effectiveChatId = chatId;
  const usesGroupTarget = [
    'add_alias', 'remove_alias', 'get_aliases', 'set_full_name',
    'get_ratings', 'set_rating', 'reset_rating', 'unset_rating',
    'get_player_activity', 'get_latest_activity', 'get_inactive_players',
    'get_scores', 'report_score', 'record_score', 'add_score', 'log_score',
    'delete_score', 'cancel_score', 'edit_score', 'update_score',
    'get_leaderboard', 'get_standings',
    'get_head_to_head', 'get_h2h',
    'get_player_stats', 'get_stats',
    'get_daily_trend', 'get_dailytrend', 'dailytrend',
    'get_monthly_trend', 'get_monthlytrend', 'monthlytrend',
    'get_matchup_odds', 'get_odds',
    'get_ball_duty', 'ball_duty',
    'get_availability', 'who_is_free'
  ].includes(name);
  if (usesGroupTarget && (input?.group || (chatId && !chatId.endsWith('@g.us')))) {
    try {
      if (typeof resolveTargetChat === 'function') {
        const targetRes = await resolveTargetChat(sock, chatId, senderJid, input?.group || null, context, { requireAdmin: false });
        if (targetRes && !targetRes.error && targetRes.targetChatId) {
          effectiveChatId = targetRes.targetChatId;
        } else if (input?.group && targetRes?.error) {
          return targetRes.error;
        }
      }
    } catch (_) {}
  }

  if (name === 'add_alias') {
    const { player, alias } = input;
    if (!player || !alias) return 'Please provide both player name and alias.';
    return await handleAddAlias({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      playerName: player,
      aliasName: alias,
      isTool: true,
      isGlobal: Boolean(input?.global)
    });
  }

  if (name === 'remove_alias') {
    const { player, alias } = input;
    const targetAlias = alias || player;
    const targetPlayer = alias ? player : null;
    if (!targetAlias) return 'Please provide the alias to remove.';
    return await handleDeleteAlias({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      targetPlayer,
      targetAlias,
      isTool: true,
      isGlobal: Boolean(input?.global)
    });
  }

  if (name === 'get_aliases') {
    return handleGetAliases({
      player: input?.player || null,
      alias: input?.alias || null,
      chatId: effectiveChatId
    });
  }

  if (name === 'set_full_name') {
    const { fullName, player } = input;
    return await handleSetFullName(sock, effectiveChatId, senderJid, sender, player, fullName);
  }

  if (name === 'get_ratings') {
    const targetPlayer = input?.player ? String(input.player).trim() : '';
    const rawParts = [
      targetPlayer,
      input?.tier ? String(input.tier).trim() : '',
      input?.active ? 'active' : '',
      input?.text ? '--text' : ''
    ].filter(Boolean).join(' ');

    const plainText = (!targetPlayer && (input?.tier || input?.active))
      ? (await ratingsCard.handleRatingsCommand({
          sock: null,
          chatId: effectiveChatId,
          sender,
          senderJid,
          rawArgs: rawParts,
          mentionedJids: getMentionedJids(context?.msg, context),
          textOnly: true
        }))?.textSummary || handleGetRatings({
          player: null,
          sender,
          senderJid,
          chatId: effectiveChatId
        })
      : handleGetRatings({
          player: targetPlayer || null,
          sender,
          senderJid,
          chatId: effectiveChatId
        });

    if (sock && typeof sock.sendMessage === 'function' && !input?.text) {
      try {
        const res = await ratingsCard.handleRatingsCommand({
          sock,
          chatId: effectiveChatId,
          sender,
          senderJid,
          rawArgs: rawParts,
          mentionedJids: getMentionedJids(context?.msg, context)
        });
        if (!res?.error) {
          if (Array.isArray(res?.images) && res.images.length > 0) {
            for (const imgBuf of res.images) {
              await sendMessageAndRecord(sock, chatId, { image: imgBuf });
            }
            return `Ratings infographic sent to the chat.\n${plainText}`;
          }
          if (res?.image) {
            await sendMessageAndRecord(sock, chatId, { image: res.image });
            return `Ratings infographic sent to the chat.\n${plainText}`;
          }
        }
      } catch (sendErr) {
        console.error('[ratings] Failed to send infographic via tool:', sendErr.message);
      }
    }

    return plainText;
  }

  if (name === 'set_rating') {
    const newRating = input.rating;
    return await handleSetRating(sock, effectiveChatId, senderJid, sender, input.player || null, newRating);
  }

  if (name === 'reset_rating') {
    return await handleResetRating(sock, effectiveChatId, senderJid, sender, input.player || null);
  }

  if (name === 'unset_rating') {
    return await handleUnsetRating(sock, effectiveChatId, senderJid, sender, input?.player || null, input?.rating || null);
  }

  if (name === 'get_player_activity') {
    const rawParts = [
      input?.player ? String(input.player).trim() : '',
      input?.filter ? String(input.filter).trim() : '',
      input?.all ? '--all' : '',
      input?.textOnly || input?.text ? '--text' : ''
    ].filter(Boolean).join(' ');

    const isTextOnly = Boolean(input?.textOnly || input?.text);
    if (sock && typeof sock.sendMessage === 'function' && !isTextOnly) {
      try {
        const res = await playerActivityCard.handleActivityCommand({
          sock,
          chatId: effectiveChatId,
          senderJid,
          sender,
          rawArgs: rawParts,
          mentionedJids: getMentionedJids(context?.msg, context)
        });
        if (!res?.error) {
          if (Array.isArray(res?.images) && res.images.length > 0) {
            for (const imgBuf of res.images) {
              await sendMessageAndRecord(sock, chatId, { image: imgBuf });
            }
            return `Activity infographic sent to the chat.\n${res.textSummary || ''}`.trim();
          }
          if (res?.image) {
            await sendMessageAndRecord(sock, chatId, { image: res.image });
            const summary = res.text || res.textSummary || '';
            return `Activity infographic sent to the chat.${summary ? `\n${summary}` : ''}`;
          }
        }
      } catch (sendErr) {
        console.error('[activity] Failed to send infographic via tool:', sendErr.message);
      }
    }

    if (input?.filter && !input?.player) {
      const textRes = await playerActivityCard.handleActivityCommand({
        sock,
        chatId: effectiveChatId,
        senderJid,
        sender,
        rawArgs: `${input.filter} --text`,
        mentionedJids: getMentionedJids(context?.msg, context)
      });
      return textRes?.text || textRes?.textSummary;
    }

    return await handlePlayerActivity(sock, effectiveChatId, sender, input?.player || null);
  }

  if (name === 'get_latest_activity') {
    return await handleLatestActivity(sock, effectiveChatId, sender, input?.player || null);
  }

  if (name === 'get_inactive_players') {
    return await handleInactivePlayers(sock, effectiveChatId, sender, input?.period || null);
  }

  if (name === 'get_scores') {
    return handleListScores(effectiveChatId, input?.query || null, {
      player: input?.player || null,
      limit: input?.limit ?? null,
      sender,
      senderJid,
      mentionedJids: getMentionedJids(context?.msg, context)
    });
  }

  if (name === 'report_score' || name === 'record_score' || name === 'add_score' || name === 'log_score') {
    return handleReportScore({
      chatId: effectiveChatId,
      sender,
      senderJid,
      side1: input?.side1 ?? input?.winners ?? null,
      side2: input?.side2 ?? input?.losers ?? null,
      score: input?.score || null,
      text: input?.text || null,
      mentionedJids: getMentionedJids(context?.msg, context)
    });
  }

  if (name === 'delete_score' || name === 'cancel_score') {
    return await handleDeleteScore(sock, effectiveChatId, senderJid, sender, input?.scoreId || input?.matchId || input?.id);
  }

  if (name === 'edit_score' || name === 'update_score') {
    const scoreId = input?.scoreId || input?.matchId || input?.id || '';
    if (!scoreId) {
      return await handleEditScore(sock, effectiveChatId, senderJid, sender, '');
    }
    const scorePart = input?.score || input?.text || '';
    let rawRest = scorePart;
    if (input?.side1 && input?.side2) {
      const s1 = Array.isArray(input.side1) ? input.side1.join(' & ') : String(input.side1);
      const s2 = Array.isArray(input.side2) ? input.side2.join(' & ') : String(input.side2);
      rawRest = `${s1} vs ${s2} ${scorePart}`.trim();
    }
    const raw = `${scoreId} ${rawRest}`.trim();
    return await handleEditScore(sock, effectiveChatId, senderJid, sender, raw, { mentionedJids: getMentionedJids(context?.msg, context) });
  }

  if (name === 'get_leaderboard' || name === 'get_standings') {
    const res = await leaderboardCard.handleLeaderboardCommand({
      sock,
      chatId: effectiveChatId,
      allTime: Boolean(input?.allTime),
      textOnly: Boolean(input?.text)
    });
    if (res?.text && !res?.image) {
      return res.text;
    }
    let imageSent = false;
    if (sock && typeof sock.sendMessage === 'function' && res?.image) {
      try {
        await sendMessageAndRecord(sock, chatId, { image: res.image });
        imageSent = true;
      } catch (sendErr) {
        console.error('[leaderboard] Failed to send infographic via tool:', sendErr.message);
      }
    }
    return imageSent
      ? `Leaderboard & club honors infographic sent to the chat.\n${res.textSummary}`
      : res.textSummary;
  }

  if (name === 'get_head_to_head' || name === 'get_h2h') {
    const p1 = input?.player1 ? String(input.player1).trim() : '';
    const p2 = input?.player2 ? String(input.player2).trim() : '';
    let rawArgs = input?.text ? String(input.text).trim() : '';
    if (!rawArgs) {
      if (p1 && p2) {
        rawArgs = `${p1} vs ${p2}`;
      } else {
        rawArgs = p2 || p1 || (input?.player ? String(input.player).trim() : '');
      }
    }
    const res = await h2h.handleH2hCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids: getMentionedJids(context?.msg, context),
      allTime: Boolean(input?.allTime)
    });
    if (res?.error) {
      return res.text || res.error;
    }
    let imageSent = false;
    if (sock && typeof sock.sendMessage === 'function' && res.image) {
      try {
        await sendMessageAndRecord(sock, chatId, { image: res.image });
        imageSent = true;
      } catch (sendErr) {
        console.error('[h2h] Failed to send infographic via tool:', sendErr.message);
      }
    }
    return imageSent
      ? `Head-to-head infographic sent to the chat.\n${res.summaryText}`
      : res.summaryText;
  }

  if (name === 'get_player_stats' || name === 'get_stats') {
    const targetPlayer = input?.player ? String(input.player).trim() : '';
    const res = await playerStatsCard.handleStatsCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs: targetPlayer,
      mentionedJids: getMentionedJids(context?.msg, context),
      allTime: Boolean(input?.allTime)
    });
    if (res?.error) {
      return res.text || res.error;
    }
    let imageSent = false;
    if (sock && typeof sock.sendMessage === 'function' && res.image) {
      try {
        await sendMessageAndRecord(sock, chatId, { image: res.image });
        imageSent = true;
      } catch (sendErr) {
        console.error('[stats] Failed to send player stats infographic via tool:', sendErr.message);
      }
    }
    return imageSent
      ? `Player stats infographic sent to the chat.\n${res.summaryText}`
      : res.summaryText;
  }

  if (name === 'get_daily_trend' || name === 'get_dailytrend' || name === 'dailytrend') {
    const targetPlayer = input?.player ? String(input.player).trim() : '';
    const res = await playerTrendCard.handleDailyTrendCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs: targetPlayer,
      mentionedJids: getMentionedJids(context?.msg, context),
      allTime: Boolean(input?.allTime)
    });
    if (res?.error) {
      return res.text || res.error;
    }
    let imageSent = false;
    if (sock && typeof sock.sendMessage === 'function' && res.image) {
      try {
        await sendMessageAndRecord(sock, chatId, { image: res.image });
        imageSent = true;
      } catch (sendErr) {
        console.error('[dailytrend] Failed to send daily trend infographic via tool:', sendErr.message);
      }
    }
    return imageSent
      ? `Daily trend (current month) infographic sent to the chat.\n${res.summaryText}`
      : res.summaryText;
  }

  if (name === 'get_monthly_trend' || name === 'get_monthlytrend' || name === 'monthlytrend') {
    const targetPlayer = input?.player ? String(input.player).trim() : '';
    const res = await playerTrendCard.handleMonthlyTrendCommand({
      sock,
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs: targetPlayer,
      mentionedJids: getMentionedJids(context?.msg, context),
      allTime: Boolean(input?.allTime)
    });
    if (res?.error) {
      return res.text || res.error;
    }
    let imageSent = false;
    if (sock && typeof sock.sendMessage === 'function' && res.image) {
      try {
        await sendMessageAndRecord(sock, chatId, { image: res.image });
        imageSent = true;
      } catch (sendErr) {
        console.error('[monthlytrend] Failed to send monthly trend infographic via tool:', sendErr.message);
      }
    }
    return imageSent
      ? `Monthly trend (current month) infographic sent to the chat.\n${res.summaryText}`
      : res.summaryText;
  }

  if (name === 'get_matchup_odds' || name === 'get_odds') {
    const p1 = input?.side1 || input?.player1 ? String(input.side1 || input.player1).trim() : '';
    const p2 = input?.side2 || input?.player2 ? String(input.side2 || input.player2).trim() : '';
    let rawArgs = input?.text ? String(input.text).trim() : '';
    if (!rawArgs) {
      if (p1 && p2) {
        rawArgs = `${p1} vs ${p2}`;
      } else {
        rawArgs = p2 || p1 || (input?.player ? String(input.player).trim() : '');
      }
    }
    const res = matchupCallouts.handleOddsCommand({
      chatId: effectiveChatId,
      senderJid,
      sender,
      rawArgs,
      mentionedJids: getMentionedJids(context?.msg, context)
    });
    if (res?.error) return res.error;
    return res.text;
  }

  if (name === 'get_ball_duty' || name === 'ball_duty') {
    const action = String(input?.action || (input?.player ? 'swap' : 'view')).toLowerCase();
    if (action === 'swap' || action === 'set' || action === 'assign' || action === 'change') {
      if (!input?.player) {
        return 'Please specify which player should take Ball Duty.';
      }
      const res = pairHistory.reassignBallDuty({
        chatId: effectiveChatId,
        pollId: input?.pollId || null,
        courtQuery: input?.court || null,
        playerQuery: input.player
      });
      if (res?.error) return res.error;
      const prevNote = res.previousPlayerName ? ` (was ${res.previousPlayerName})` : '';
      return `🟡 *Ball Duty updated* for *${res.court}*: *${res.playerName}*${prevNote}`;
    }
    return pairHistory.formatBallDutyReport(effectiveChatId);
  }

  if (name === 'get_availability' || name === 'who_is_free') {
    const availChatId = effectiveChatId?.endsWith('@g.us') ? effectiveChatId : null;
    return formatAvailability(availChatId);
  }

  return `Unknown player tool ${name}`;
}

module.exports = {
  formatAvailability,
  formatAliases,
  handleAliasQuery,
  handleGetAliases,
  parseAliasCommand,
  canUserManagePlayerAlias,
  parseFullNameCommand,
  handleSetFullName,
  normalizePhoneNumber,
  parseMapLidLine,
  parseMapLidCommand,
  handleMapLid,
  formatRatings,
  handleGetRatings,
  parseSetRatingCommand,
  handleSetRating,
  handleResetRating,
  handleUnsetRating,
  parseUnsetRatingCommand,
  handleTennisRecordConfigCommand,
  handleTennisDeskConfigCommand,
  handleRatingProviderCommand,
  filterLeaderboardForGroup,
  formatLeaderboard,
  buildMonthlyPerformanceAnalytics,
  formatMonthlyWinnersSummary,
  publishMonthlyLeaderboards,
  parseSide,
  splitScoreCommandEntries,
  parseMatchResultExpression,
  parseMatchResultWithIds,
  applyScoreReport,
  applyMultipleScoreReports,
  handleScoreCommand,
  handleReportScore,
  handleResolveName,
  knownPlayers,
  handleFreeformScore,
  handlePlayerCommand,
  handlePlayerActivity,
  handleLatestActivity,
  handleInactivePlayers,
  handleListScores,
  handleDeleteScore,
  handleEditScore,
  canUserManageScore,
  executePlayerTool,
  h2h,
  playerStatsCard,
  playerTrendCard,
  matchupCallouts,
  leaderboardCard,
  ratingsCard,
  nameFor
};
