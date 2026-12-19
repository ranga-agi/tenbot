/**
 * Match Lineup Parsing & Attribution
 * Handles:
 *   - Deterministic and LLM-assisted lineup parsing
 *   - Attribution of published lineups to the best matching active poll
 *   - Recording manual lineups in pair history
 *   - Court cancellation detection via LLM
 */

const anthropic = require('../anthropic');
const namesStore = require('../names');
const ratings = require('../ratings');
const pollTime = require('../pollTime');
const pairHistory = require('../pairHistory');
const playerActivity = require('../playerActivity');
const groupsConfig = require('../groupsConfig');
const llmRateLimit = require('../llmRateLimit');
const { normalizeCommandDashes } = require('../textNormalize');
const { formatScheduleSets } = require('../matchups');
const { sendMatchupsAnnouncement } = require('../matchupsCard');
const { resolveTargetChat } = require('./groupCommands');
const { getPollVoters, resolveManualPollPlayers, resolveFixedPollRoster, nameFor, formatMatchHeaderTime, getPrebookedCourtsForPoll, isLineupDisabledPoll } = require('./poll');
const { parseLineup, extractSetNumber, isPlaceholderToken } = require('../lineupParser');
const playerCommands = require('./player');

const GENERIC_NAMES = new Set(['someone', 'player', 'player 1', 'player 2', 'player 3', 'player 4', 'me', 'tenbot', '@tenbot', 'tbd', 'tba', 'unknown', 'open', '?']);

function isAnyPlaceholder(val) {
  if (!val) return true;
  return Boolean(ratings.isPlaceholder(val) || isPlaceholderToken(String(val)));
}

function isOpenSpotPlaceholder(val) {
  if (!val) return false;
  return /^(?:tbd|tba|unknown|open|sub|substitute|spot|\?+|_+)$/i.test(String(val).trim());
}
const GENERIC_WORDS = new Set(['someone', 'player', 'players', 'court', 'courts', 'team', 'teams', 'match', 'matches', 'test']);

const LINEUP_PARSER_TOOL = {
  name: 'parse_lineup',
  description: 'Records and parses the tennis match lineup, court assignments, teams, or rotations from the message. If the number of players listed in a match lineup is 1 less than a valid player configuration (e.g. 1 player for singles, 3 players for 1 doubles court, 7 players for 2 courts, 11 players for 3 courts, etc.), includes the message sender or poll creator as the missing player to complete the underfilled court.',
  input_schema: {
    type: 'object',
    properties: {
      isLineup: {
        type: 'boolean',
        description: 'True if the message is announcing or publishing tennis match lineups, player court assignments, teams, or rotations.'
      },
      type: {
        type: 'string',
        enum: ['singles', 'doubles'],
        description: 'Format of the match: "singles" or "doubles".'
      },
      time: {
        type: ['string', 'null'],
        description: 'Scheduled match time mentioned in the message (e.g. "7:00pm", "9am"), or null if unspecified.'
      },
      players: {
        type: 'array',
        items: { type: 'string' },
        description: 'List of all player names participating in the lineup.'
      },
      sets: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            set: { type: 'integer', description: 'Set number (e.g. 1, 2).' },
            courts: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  court: { type: 'integer', description: 'Court number (e.g. 1, 2, 6).' },
                  teamA: { type: 'array', items: { type: 'string' }, description: 'Players on Team A.' },
                  teamB: { type: 'array', items: { type: 'string' }, description: 'Players on Team B.' }
                },
                required: ['court', 'teamA', 'teamB']
              }
            }
          },
          required: ['set', 'courts']
        }
      }
    },
    required: ['isLineup']
  }
};

/**
 * Calculates standard Levenshtein edit distance between two strings.
 */
function levenshteinDistance(s1, s2) {
  const a = String(s1 || '').toLowerCase().trim();
  const b = String(s2 || '').toLowerCase().trim();
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const row = [];
  for (let j = 0; j <= b.length; j++) row[j] = j;

  for (let i = 1; i <= a.length; i++) {
    let prev = i;
    for (let j = 1; j <= b.length; j++) {
      let val;
      if (a[i - 1] === b[j - 1]) {
        val = row[j - 1];
      } else {
        val = Math.min(row[j - 1] + 1, prev + 1, row[j] + 1);
      }
      row[j - 1] = prev;
      prev = val;
    }
    row[b.length] = prev;
  }
  return row[b.length];
}

/**
 * Computes a similarity score (0.0 to 1.0) between a query name and a candidate.
 * Recognizes exact matches, word matches (first/last name), prefix matches, and typo edit distances.
 */
function computeNameMatchScore(query, candidate) {
  if (!query || !candidate) return 0;
  const q = String(query).toLowerCase().trim();
  if (!q || GENERIC_WORDS.has(q)) return 0;

  const variants = [];
  if (typeof candidate === 'string') {
    variants.push(candidate);
  } else {
    if (candidate.canonicalName) variants.push(candidate.canonicalName);
    if (candidate.name && candidate.name !== candidate.canonicalName) variants.push(candidate.name);
    if (candidate.fullName && candidate.fullName !== candidate.canonicalName) variants.push(candidate.fullName);
    if (Array.isArray(candidate.aliases)) {
      for (const a of candidate.aliases) {
        if (a) variants.push(a);
      }
    }
  }

  let bestScore = 0;

  for (const rawVariant of variants) {
    const v = String(rawVariant).toLowerCase().trim();
    if (!v) continue;

    // 1. Exact full string match
    if (q === v) return 1.0;

    const words = v.split(/\s+/).filter((w) => w && !GENERIC_WORDS.has(w));

    // 2. Exact word match (e.g. query "Terence" matches first name of "Terence Park")
    for (const w of words) {
      if (q === w) return 0.98;
    }

    // 3. Word prefix match (e.g. query "Som" matches "Somnath", or "Vik" matches "Vikram")
    for (const w of words) {
      if (w.startsWith(q) && q.length >= 3 && q.length < w.length) {
        const score = 0.92 + (0.05 * (q.length / w.length));
        if (score > bestScore) bestScore = score;
      }
    }

    // 4. Fuzzy edit distance against full variant (if query has multiple words)
    // or against each individual word (if query is a single word)
    const targets = q.includes(' ') ? [v, ...words] : words;

    for (const target of targets) {
      const maxLen = Math.max(q.length, target.length);
      const dist = levenshteinDistance(q, target);

      if (dist === 0) return 1.0;

      if (dist === 1 && maxLen >= 4) {
        // e.g. "terrence" vs "terence" (maxLen 8, dist 1)
        const score = 0.88;
        if (score > bestScore) bestScore = score;
      } else if (dist === 2 && maxLen >= 6) {
        const sim = 1 - (dist / maxLen);
        if (sim >= 0.67) {
          const score = 0.70 + (0.10 * sim);
          if (score > bestScore) bestScore = score;
        }
      }
    }
  }

  return bestScore;
}

/**
 * Finds the closest candidate from a list of candidates.
 * Returns { candidate, score } if best score >= 0.75, else null.
 */
function findClosestCandidate(rawName, candidates) {
  if (!rawName || !Array.isArray(candidates) || candidates.length === 0) return null;
  let best = null;
  let bestScore = 0;

  for (const cand of candidates) {
    const score = computeNameMatchScore(rawName, cand);
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (bestScore >= 0.75 && best) {
    return { candidate: best, score: bestScore };
  }
  return null;
}

/**
 * Checks if two player names refer to the same player.
 */
function isSamePlayerName(name1, name2, chatId = null) {
  if (!name1 || !name2) return false;
  if (ratings.isPlaceholder(name1) || ratings.isPlaceholder(name2)) return false;
  const k1 = ratings.keyFor(name1);
  const k2 = ratings.keyFor(name2);
  if (!k1 || !k2) return false;
  if (k1 === k2) return true;
  const m1 = namesStore.findIdByNameOrAlias(name1, chatId);
  const m2 = namesStore.findIdByNameOrAlias(name2, chatId);
  if (m1 && m2 && m1.id && m2.id && m1.id === m2.id) return true;
  if (k1.length >= 3 && k2.length >= 3) {
    if (k1.startsWith(k2 + ' ') || k2.startsWith(k1 + ' ')) return true;
  }
  // Check closest similarity
  const cand2 = {
    canonicalName: m2?.entry?.name || name2,
    name: m2?.entry?.name || name2,
    fullName: m2?.entry?.fullName || null,
    aliases: m2?.entry?.aliases || []
  };
  if (computeNameMatchScore(name1, cand2) >= 0.85) return true;
  const cand1 = {
    canonicalName: m1?.entry?.name || name1,
    name: m1?.entry?.name || name1,
    fullName: m1?.entry?.fullName || null,
    aliases: m1?.entry?.aliases || []
  };
  if (computeNameMatchScore(name2, cand1) >= 0.85) return true;
  return false;
}

function extractTimeFromLineupMessage(text, lineup = null) {
  if (lineup && lineup.time) {
    const parsed = pollTime.parseTimeString(lineup.time);
    if (parsed) return { hour: parsed.hour, minute: parsed.minute, display: parsed.display };
  }
  if (!text || typeof text !== 'string') return null;
  const m1 = text.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i);
  if (m1) {
    const rawH = parseInt(m1[1], 10);
    const minute = m1[2] ? parseInt(m1[2], 10) : 0;
    const ampm = m1[3].toLowerCase();
    let hour = rawH % 12;
    if (ampm === 'pm') hour += 12;
    return { hour, minute, display: `${m1[1]}${m1[2] ? ':' + m1[2] : ''}${ampm}` };
  }
  const m2 = text.match(/\b([01]?\d|2[0-3])[:.](\d{2})\b/);
  if (m2) {
    let hour = parseInt(m2[1], 10);
    const minute = parseInt(m2[2], 10);
    if (hour >= 1 && hour <= 6) hour += 12;
    return { hour, minute, display: `${hour}:${String(minute).padStart(2, '0')}` };
  }
  return null;
}

function getPollMatchTime(pollState) {
  if (!pollState) return null;
  if (pollState.playAt) {
    const d = new Date(pollState.playAt);
    if (!Number.isNaN(d.getTime())) {
      const sj = pollTime.getSanJoseParts(d);
      return { hour: sj.hour, minute: sj.minute };
    }
  }
  if (pollState.when) {
    const m = pollState.when.match(/\b(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm))\b/i) || pollState.when.match(/\b(\d{1,2}[:.]\d{2})\b/);
    const pt = pollTime.parseTimeString(m ? m[1] : pollState.when);
    if (pt) return { hour: pt.hour, minute: pt.minute };
  }
  if (pollState.name) {
    const m = pollState.name.match(/\b(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm))\b/i) || pollState.name.match(/\b(\d{1,2}[:.]\d{2})\b/);
    const pt = pollTime.parseTimeString(m ? m[1] : pollState.name);
    if (pt) return { hour: pt.hour, minute: pt.minute };
  }
  return null;
}

function getPollPlayerNames(pollId, pollState, mePn, messageStore) {
  const { interestedPlayers, aggregated } = getPollVoters(pollId, pollState, mePn, messageStore);
  const players = [];
  const chatId = pollState?.remoteJid || null;
  const addPlayer = (name) => {
    if (!name || ratings.isPlaceholder(name)) return;
    if (!players.some((existing) => isSamePlayerName(existing, name, chatId))) {
      players.push(name);
    }
  };

  let rosterPlayers = [];
  let filledCount = 0;
  if (pollState.isManual) {
    const manualRoster = resolveManualPollPlayers(pollState, interestedPlayers);
    rosterPlayers = manualRoster.players || [];
    filledCount = interestedPlayers.length;
  } else {
    const roster = resolveFixedPollRoster(pollState, aggregated);
    rosterPlayers = roster.players || [];
    filledCount = roster.filledCount || 0;
  }

  if (Array.isArray(rosterPlayers)) {
    for (const p of rosterPlayers) addPlayer(p);
  }
  if (Array.isArray(interestedPlayers)) {
    for (const p of interestedPlayers) addPlayer(p);
  }
  if (Array.isArray(pollState.lastPlayers)) {
    for (const p of pollState.lastPlayers) addPlayer(p);
  }
  if (Array.isArray(pollState.pollRosterSnapshot)) {
    for (const p of pollState.pollRosterSnapshot) addPlayer(p);
  }

  const cleanRosterCount = rosterPlayers.filter((p) => !ratings.isPlaceholder(p)).length;
  return {
    players,
    rosterCount: cleanRosterCount,
    filledCount,
    size: pollState.size || null
  };
}

function findBestMatchingPollForLineup({ activePolls, latestPollIdByChat, chatId, lineup, messageText, mePn, messageStore }) {
  let candidatePolls = [];
  for (const [pollId, pollState] of activePolls.entries()) {
    if (pollState.remoteJid === chatId && !isLineupDisabledPoll(pollState) && (pollState.status === 'active' || pollState.status === 'filled' || pollState.status === 'stopped' || pollState.status === 'resolved')) {
      candidatePolls.push({ pollId, pollState });
    }
  }

  if (candidatePolls.length === 0) {
    const latestId = latestPollIdByChat ? latestPollIdByChat.get(chatId) : null;
    const latestState = latestId ? activePolls.get(latestId) : null;
    if (latestState && !isLineupDisabledPoll(latestState)) {
      return { targetPollId: latestId, targetPollState: latestState, matchInfo: 'fallback_latest' };
    }
    return { targetPollId: null, targetPollState: null, matchInfo: 'none' };
  }

  const msgTime = extractTimeFromLineupMessage(messageText, lineup);
  const lineupPlayers = (lineup?.players || []).filter((p) => !isAnyPlaceholder(p));
  const lineupCourtNums = new Set();
  for (const s of (lineup?.sets || [])) {
    for (const c of (s?.courts || [])) {
      if (c?.court !== undefined && c?.court !== null && String(c.court).trim() !== '') {
        lineupCourtNums.add(String(c.court).trim().toLowerCase());
      }
    }
  }

  const scored = candidatePolls.map(({ pollId, pollState }, index) => {
    const pollTimeObj = getPollMatchTime(pollState);
    const isExactTimeMatch = Boolean(
      msgTime && pollTimeObj &&
      msgTime.hour === pollTimeObj.hour &&
      msgTime.minute === pollTimeObj.minute
    );

    const pollPlayerInfo = getPollPlayerNames(pollId, pollState, mePn, messageStore);
    const pollPlayers = pollPlayerInfo.players;

    let matchCount = 0;
    const matchedPollIndices = new Set();
    const matchedNames = [];

    for (const lp of lineupPlayers) {
      for (let i = 0; i < pollPlayers.length; i++) {
        if (!matchedPollIndices.has(i) && isSamePlayerName(lp, pollPlayers[i], chatId)) {
          matchedPollIndices.add(i);
          matchedNames.push(pollPlayers[i]);
          matchCount++;
          break;
        }
      }
    }

    const isExactPlayerMatch = Boolean(
      lineupPlayers.length > 0 &&
      matchCount === lineupPlayers.length &&
      (
        pollPlayers.length === lineupPlayers.length ||
        (pollPlayerInfo.rosterCount > 0 && matchCount === pollPlayerInfo.rosterCount) ||
        (pollPlayerInfo.size && matchCount === pollPlayerInfo.size)
      )
    );

    const isExactBoth = Boolean(isExactPlayerMatch && isExactTimeMatch);

    const matchRatio = pollPlayers.length > 0
      ? matchCount / Math.max(lineupPlayers.length, pollPlayers.length)
      : 0;

    // Boost tie-break when the poll's existing schedule already contains a matching court number with overlapping players
    let hasExistingCourtMatch = false;
    if (lineupCourtNums.size > 0 && lineup?.hasExplicitCourtNumbers !== false) {
      const schedulesToCheck = [pollState.lastSchedule];
      if (Array.isArray(pollState.timeSlots)) {
        for (const sl of pollState.timeSlots) {
          if (sl?.lastSchedule) schedulesToCheck.push(sl.lastSchedule);
        }
      }
      for (const sched of schedulesToCheck) {
        for (const s of (sched?.sets || [])) {
          for (const c of (s?.courts || [])) {
            const cKey = c?.court !== undefined && c?.court !== null ? String(c.court).trim().toLowerCase() : '';
            if (!cKey || !lineupCourtNums.has(cKey)) continue;
            const cPlayers = [...(c.teamA || []), ...(c.teamB || [])].filter((p) => !isAnyPlaceholder(p));
            if (cPlayers.some((cp) => lineupPlayers.some((lp) => isSamePlayerName(lp, cp, chatId)))) {
              hasExistingCourtMatch = true;
              break;
            }
          }
        }
      }
    }

    return {
      pollId,
      pollState,
      index,
      matchCount,
      matchedNames,
      matchRatio,
      pollPlayersCount: pollPlayers.length,
      isExactPlayerMatch,
      isExactTimeMatch,
      hasExistingCourtMatch,
      isExactBoth,
      statusWeight: pollState.status === 'filled' ? 3 : (pollState.status === 'active' ? 2 : (pollState.status === 'resolved' ? 1 : 0))
    };
  });

  const exactBothMatches = scored.filter((s) => s.isExactBoth);
  if (exactBothMatches.length > 0) {
    exactBothMatches.sort((a, b) => b.index - a.index);
    const best = exactBothMatches[0];
    return {
      targetPollId: best.pollId,
      targetPollState: best.pollState,
      matchInfo: `exact_players_and_time (${best.matchCount} players, time: ${msgTime?.display || ''})`
    };
  }

  const qualifyingMatches = scored.filter((s) => {
    const isTimeEligible = !msgTime || s.isExactTimeMatch;
    const isHalfLineupMatch = lineupPlayers.length > 0 && s.matchCount >= (lineupPlayers.length / 2);
    return Boolean(isTimeEligible && isHalfLineupMatch);
  });

  if (qualifyingMatches.length > 0) {
    qualifyingMatches.sort((a, b) => {
      if (b.isExactTimeMatch !== a.isExactTimeMatch) return (b.isExactTimeMatch ? 1 : 0) - (a.isExactTimeMatch ? 1 : 0);
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      if (b.matchRatio !== a.matchRatio) return b.matchRatio - a.matchRatio;
      if (b.hasExistingCourtMatch !== a.hasExistingCourtMatch) return (b.hasExistingCourtMatch ? 1 : 0) - (a.hasExistingCourtMatch ? 1 : 0);
      if (b.statusWeight !== a.statusWeight) return b.statusWeight - a.statusWeight;
      return b.index - a.index;
    });
    const best = qualifyingMatches[0];
    return {
      targetPollId: best.pollId,
      targetPollState: best.pollState,
      matchInfo: `qualifying_match (${best.matchCount}/${lineupPlayers.length} lineup players, time: ${msgTime ? (best.isExactTimeMatch ? 'exact' : 'mismatch') : 'unspecified'})`
    };
  }

  return {
    targetPollId: null,
    targetPollState: null,
    matchInfo: 'none'
  };
}

/**
 * Builds candidate pools for resolving names from manual lineups:
 * - Priority 1 (Voters): Those who voted in the target poll or active polls in this chat.
 * - Priority 2 (Group Members): Members in this WhatsApp group from namesStore.
 */
function buildCandidatePools({ targetPollId = null, targetPollState = null, activePolls = new Map(), chatId = null, mePn = null, messageStore = null } = {}) {
  const voterCandidates = [];
  const groupCandidates = [];
  const seenVoterKeys = new Set();
  const seenGroupKeys = new Set();

  const addVoter = (nameOrId) => {
    if (!nameOrId || ratings.isPlaceholder(nameOrId) || GENERIC_NAMES.has(String(nameOrId).toLowerCase().trim())) return;
    const clean = String(nameOrId).replace(/^@+/, '').trim();
    const key = clean.toLowerCase();
    if (!key || seenVoterKeys.has(key)) return;
    seenVoterKeys.add(key);

    const match = namesStore.findIdByNameOrAlias(clean, chatId);
    voterCandidates.push({
      canonicalName: clean,
      name: match?.entry?.name || clean,
      fullName: match?.entry?.fullName || null,
      aliases: match?.entry?.aliases || [],
      id: match?.id || null
    });
  };

  // 1. Voters from target poll (if matched)
  if (targetPollState) {
    const targetPollPlayers = getPollPlayerNames(targetPollId, targetPollState, mePn, messageStore).players;
    for (const p of targetPollPlayers) {
      addVoter(p);
    }
  }

  // 2. Voters from all other active polls in this chat
  if (activePolls) {
    for (const [id, state] of activePolls.entries()) {
      if (state.remoteJid === chatId && id !== targetPollId) {
        const otherPollPlayers = getPollPlayerNames(id, state, mePn, messageStore).players;
        for (const p of otherPollPlayers) {
          addVoter(p);
        }
      }
    }
  }

  // 3. Group members in chatId from namesStore
  const groupSet = chatId ? namesStore.getGroupMembers(chatId) : null;
  const hasGroupSet = Boolean(groupSet && groupSet.size > 0);
  const allEntries = namesStore.getAllEntries ? namesStore.getAllEntries() : [];

  for (const entry of allEntries) {
    const id = entry.id || entry.lid;
    if (hasGroupSet) {
      const isMember = namesStore.isMemberOfGroup(chatId, id) ||
        namesStore.isMemberOfGroup(chatId, entry.name) ||
        (entry.fullName && namesStore.isMemberOfGroup(chatId, entry.fullName));
      if (!isMember) continue;
    }
    const key = (entry.name || id || '').toLowerCase();
    if (!key || seenGroupKeys.has(key)) continue;
    seenGroupKeys.add(key);

    // Prefer fullName if defined, else display name
    const chosenCanonical = entry.fullName || entry.name;
    groupCandidates.push({
      canonicalName: chosenCanonical,
      name: entry.name,
      fullName: entry.fullName || null,
      aliases: entry.aliases || [],
      id
    });
  }

  // 4. Default booking players for this group if any
  if (chatId) {
    const defaultPlayers = groupsConfig.getDefaultBookingPlayers(chatId) || [];
    for (const dp of defaultPlayers) {
      const key = String(dp).toLowerCase().trim();
      if (!key || seenGroupKeys.has(key)) continue;
      seenGroupKeys.add(key);
      const match = namesStore.findIdByNameOrAlias(dp, chatId);
      const chosenCanonical = match?.entry?.fullName || match?.entry?.name || dp;
      groupCandidates.push({
        canonicalName: chosenCanonical,
        name: match?.entry?.name || dp,
        fullName: match?.entry?.fullName || null,
        aliases: match?.entry?.aliases || [],
        id: match?.id || null
      });
    }
  }

  return { voterCandidates, groupCandidates };
}

/**
 * Resolves a player name using the required candidate priority order:
 * 1. Closest match from those who voted.
 * 2. Closest match from members in the group.
 * 3. Fallback: rawName untouched (never discovers new players or adds to ratings).
 */
function resolvePlayerWithFallback(rawName, voterCandidates = [], groupCandidates = [], sender = null) {
  if (!rawName) return rawName;
  const rawStr = String(rawName).trim();
  if (!rawStr) return rawStr;

  // Don't match generic placeholders
  if (ratings.isPlaceholder(rawStr) || GENERIC_NAMES.has(rawStr.toLowerCase())) {
    return rawStr;
  }

  // Handle @mentions, digits, LIDs, PNs
  let clean = rawStr.replace(/^@+/, '').trim();
  if (/^\d+$/.test(clean) || clean.includes('@')) {
    const resolved = nameFor(clean);
    if (resolved && resolved !== 'Player') clean = resolved;
  }

  // If "me" or "i", resolve to sender if provided
  if (sender && (clean.toLowerCase() === 'me' || clean.toLowerCase() === 'i')) {
    const senderResolved = namesStore.resolveFullName(sender) || sender;
    if (senderResolved) return senderResolved;
  }

  // Priority 1: Check those who voted first
  const voterMatch = findClosestCandidate(clean, voterCandidates);
  if (voterMatch) {
    return voterMatch.candidate.canonicalName;
  }

  // Priority 2: Check members of the group next
  const groupMatch = findClosestCandidate(clean, groupCandidates);
  if (groupMatch) {
    return groupMatch.candidate.canonicalName;
  }

  // Priority 3: Leave as rawName without discovering or adding to ratings/names
  return clean;
}

async function parseLineupWithLLM(text, chatId, activePolls = new Map(), sender = null) {
  if (!anthropic.isAnthropicConfigured()) return null;
  if (activePolls && chatId) {
    const eligiblePollsInChat = [...activePolls.entries()].filter(([, p]) =>
      p && p.remoteJid === chatId && (p.status === 'active' || p.status === 'filled' || p.status === 'stopped' || p.status === 'resolved')
    );
    if (eligiblePollsInChat.length > 0 && eligiblePollsInChat.every(([, p]) => isLineupDisabledPoll(p))) {
      return null;
    }
  }
  if (chatId) {
    const gate = llmRateLimit.tryConsumeLlmCall(chatId);
    if (!gate.consumed) {
      console.log(`[llm-limit] Skipped parseLineupWithLLM for ${chatId} (${gate.count}/${gate.limit} used on ${gate.dateKey})`);
      return null;
    }
  }
  console.log(`[lineup-llm] Invoking Claude to parse manual lineup in ${chatId}: "${text}"`);

  const playerEntries = namesStore.getAllEntries(chatId);
  const playerListDesc = playerEntries.map((e) => {
    const rawId = e.id ? e.id.split('@')[0] : '';
    const rawPn = e.pn ? e.pn.split('@')[0] : '';
    const aliasesStr = e.aliases && e.aliases.length > 0 ? `, aliases: [${e.aliases.join(', ')}]` : '';
    const ids = [rawId, rawPn].filter(Boolean).join(', ');
    return `- "${e.name}"${e.fullName ? ` (${e.fullName})` : ''} [IDs/Mentions: ${ids || 'none'}${aliasesStr}]`;
  }).join('\n');

  const activePollsDesc = [...activePolls.entries()]
    .filter(([, p]) => p.remoteJid === chatId && !isLineupDisabledPoll(p) && (p.status === 'active' || p.status === 'filled' || p.status === 'stopped' || p.status === 'resolved'))
    .map(([id, p]) => {
      const creatorStr = p.creator?.name ? `, creator: "${p.creator.name}" (Player 1)` : '';
      const lastPlayersStr = Array.isArray(p.lastPlayers) && p.lastPlayers.length > 0 ? `, previous players: [${p.lastPlayers.join(', ')}]` : '';
      return `- Poll "${p.name || p.when || id}" (size: ${p.size || 'opt-in'}, when: "${p.when || ''}", status: ${p.status}${creatorStr}${lastPlayersStr})`;
    })
    .join('\n');

  const senderStr = sender ? `Message posted by: "${sender}"\n` : '';
  const prompt = `You are an expert tennis assistant parsing a WhatsApp group chat message in San Jose, CA.
${senderStr}Message content:
"""
${text}
"""

Active tennis match polls in this chat:
${activePollsDesc || '(none)'}

Known registered players in this tennis group (with their WhatsApp mention IDs and aliases):
${playerListDesc}

Task:
Determine if this message is announcing or publishing match lineups, player court assignments, teams, or rotations (including initial or updated/changed matchups for an existing poll) (e.g. "@132388105547860 @278081952608440 @169384953794573 @78636841447513 - Court 6 7.00 pm", "Court 1: Alice & Bob vs Charlie & David", "Set 1: Court 2 Mike / Sara vs John / Alex", "Alice Bob vs Charlie Dave Court 3", etc.).

Rules:
1. Map any @<digits> or @<name> mentions to the correct player display name using the known registered players list. If a mention ID is not in the list, use the short name or phone number as the player name.
2. If 4 players are listed on a court without explicit "vs" (e.g. "@P1 @P2 @P3 @P4 - Court 6 7pm", "COURT 5 - Anupam - Som - Vik - VJ"), treat them as a doubles session on that court:
   - teamA: [Player 1, Player 2]
   - teamB: [Player 3, Player 4]
3. If 3 players are listed on a court without explicit "vs" (e.g. "COURT 5 - P1 - P2 - P3" or "P1 - P2 vs P3"), treat them as:
   - teamA: [Player 1, Player 2]
   - teamB: [Player 3]
4. If 2 players are listed on a court without "vs", treat them as singles: teamA: [Player 1], teamB: [Player 2].
5. If the number of players listed/mentioned for a match/poll is 1 less than a valid player configuration (e.g. 1 player instead of 2 for singles, 3 players instead of 4 for a 1-court doubles match, 7 players instead of 8 for a 2-court doubles match, 11 players instead of 12 for 3 courts, etc.) and the message sender or poll creator is not already mentioned, include the sender/creator as the additional player to complete the underfilled court (e.g. on a 3-player court: teamA: [Player 1, Player 2], teamB: [Player 3, Sender/Creator]). Group members frequently tag all other participating players without tagging themselves.
   IMPORTANT EXCEPTION: If the message explicitly indicates an open/unfilled spot (e.g. "TBD", "TBA", "open", "?", "(need 1)", "looking for 1"), keep "TBD" in teamA/teamB for that open spot and do NOT add the sender/creator. Exclude "TBD" from the top-level "players" array.
6. If this is just casual conversation, banter, a question, or a score report (e.g. "we won", "beat", "defeated", score like "6-4 6-2"), set "isLineup": false.

Respond ONLY with a JSON object in this exact format:
{
  "isLineup": boolean,
  "type": "singles" | "doubles",
  "time": string or null,
  "players": ["Player 1", "Player 2", ...],
  "sets": [
    {
      "set": 1,
      "courts": [
        {
          "court": 6,
          "teamA": ["Player 1", "Player 2"],
          "teamB": ["Player 3", "Player 4"]
        }
      ]
    }
  ]
}
If isLineup is false, return:
{
  "isLineup": false
}`;

  try {
    const parsed = await anthropic.callAnthropicJson({
      prompt,
      maxTokens: 600
    });

    if (!parsed || !parsed.isLineup || !Array.isArray(parsed.players) || parsed.players.length < 1 || !Array.isArray(parsed.sets) || parsed.sets.length === 0) {
      return null;
    }

    const resolvePlayer = (p) => {
      const clean = String(p || '').replace(/^@+/, '').trim();
      if (isAnyPlaceholder(clean)) {
        return 'TBD';
      }
      if (!clean) return clean;
      if (/^\d+$/.test(clean) || clean.includes('@')) {
        const resolved = nameFor(clean);
        if (resolved && resolved !== 'Player') return resolved;
      }
      const byName = namesStore.findIdByNameOrAlias(clean, chatId);
      if (byName && (byName.entry?.name || byName.name)) return byName.entry?.name || byName.name;
      return clean;
    };

    const resolvedSets = parsed.sets.map((s) => ({
      ...s,
      courts: (s.courts || []).map((c) => ({
        ...c,
        teamA: (c.teamA || []).map(resolvePlayer),
        teamB: (c.teamB || []).map(resolvePlayer)
      }))
    }));
    let hasExplicitPlaceholders = false;
    const realPlayersSet = new Set();
    for (const s of resolvedSets) {
      for (const c of (s.courts || [])) {
        for (const p of [...(c.teamA || []), ...(c.teamB || [])]) {
          if (isOpenSpotPlaceholder(p)) hasExplicitPlaceholders = true;
          if (isAnyPlaceholder(p)) continue;
          else realPlayersSet.add(p);
        }
      }
    }
    for (const p of parsed.players.map(resolvePlayer)) {
      if (!isAnyPlaceholder(p)) realPlayersSet.add(p);
    }
    const resolvedPlayers = [...realPlayersSet];
    if (resolvedPlayers.length === 0) return null;
    const allCourts = resolvedSets.flatMap((s) => s.courts || []);
    const isMultiPlayerTeam = allCourts.some((c) => (c.teamA?.length || 0) > 1 || (c.teamB?.length || 0) > 1);
    const resolvedType = isMultiPlayerTeam ? "doubles" : (parsed.type || (resolvedPlayers.length === 2 ? "singles" : "doubles"));

    console.log(`[lineup-llm] Decoded lineup (${resolvedType}${parsed.time ? ` at ${parsed.time}` : ""}): ${resolvedPlayers.length} player(s) [${resolvedPlayers.join(", ")}]`);
    return {
      type: resolvedType,
      time: parsed.time ? String(parsed.time).trim() : null,
      players: resolvedPlayers,
      hasExplicitPlaceholders,
      sets: resolvedSets
    };
  } catch (err) {
    console.error('[lineup-llm] Failed to parse lineup with LLM:', err.message);
    return null;
  }
}

/**
 * Automatically reconciles missing player (e.g. poll creator or message sender)
 * whenever the number of players detected is off valid player configurations by 1.
 * Handles:
 * - Singles (1 player detected instead of 2)
 * - 1-court doubles (3 players detected instead of 4)
 * - Multi-court doubles (e.g. 7 players for 8 spots / 2 courts, 11 players for 12 spots / 3 courts, etc.)
 * - Any match matching an active poll where detected count is (expectedSpots - 1)
 */
function reconcileMissingPlayer(lineup, targetPollId, targetPollState, sender, mePn, messageStore, existingSchedule = null) {
  if (!lineup || !Array.isArray(lineup.sets) || lineup.sets.length === 0 || !Array.isArray(lineup.players)) {
    return;
  }
  if (lineup.hasExplicitPlaceholders) {
    return;
  }
  for (const s of lineup.sets) {
    for (const c of (s.courts || [])) {
      if ([...(c.teamA || []), ...(c.teamB || [])].some((p) => isOpenSpotPlaceholder(p))) {
        return;
      }
    }
  }

  const detectedTotal = lineup.players.length;
  if (detectedTotal === 0) return;

  const pollSize = targetPollState?.size || (targetPollState?.courtBookingType === 'singles' ? 2 : null);
  const pollPlayerInfo = targetPollState ? getPollPlayerNames(targetPollId, targetPollState, mePn, messageStore) : null;
  const pollPlayers = pollPlayerInfo?.players || [];

  // Check if detected count is short by exactly 1:
  // a) Off poll size by 1 (e.g. 1 for singles size 2, 3 for doubles size 4, 7 for doubles size 8, etc.)
  const isOffPollSizeByOne = Boolean(pollSize && detectedTotal === pollSize - 1);

  // b) Off poll roster by 1 (e.g. 4 poll players and 3 detected)
  const isOffPollRosterByOne = Boolean(pollPlayers.length >= 2 && detectedTotal === pollPlayers.length - 1);

  // c) Off doubles configuration by 1: any multiple of 4 minus 1 (3, 7, 11, 15, ...)
  const isDoublesOffByOne = (detectedTotal % 4 === 3);

  // d) Off singles configuration by 1: 1 player detected when poll/lineup is singles
  const isSinglesOffByOne = (detectedTotal === 1) && Boolean(
    targetPollState?.courtBookingType === 'singles' ||
    pollSize === 2 ||
    lineup.type === 'singles' ||
    (lineup.sets.length === 1 && lineup.sets[0]?.courts?.length === 1 &&
      ((lineup.sets[0].courts[0]?.teamA?.length || 0) + (lineup.sets[0].courts[0]?.teamB?.length || 0) === 1))
  );

  const isOffValidConfigByOne = isOffPollSizeByOne || isOffPollRosterByOne || isDoublesOffByOne || isSinglesOffByOne;
  if (!isOffValidConfigByOne) {
    return;
  }

  // Identify the missing player
  let missingPlayer = null;
  const creatorName = targetPollState?.creator?.name || null;
  const chatId = targetPollState?.remoteJid || null;

  // Avoid pulling in a player who is already scheduled on another court in the same set of existingSchedule
  const occupiedOnOtherCourts = [];
  if (existingSchedule && Array.isArray(existingSchedule.sets)) {
    for (const newSet of lineup.sets) {
      const setNum = Number(newSet.set) || 1;
      const existingSet = existingSchedule.sets.find((s) => (Number(s.set) || 1) === setNum);
      if (!existingSet || !Array.isArray(existingSet.courts)) continue;
      const incomingCourtKeys = new Set((newSet.courts || []).map((c) => String(c.court ?? '').trim().toLowerCase()));
      for (const ec of existingSet.courts) {
        const ecKey = String(ec.court ?? '').trim().toLowerCase();
        if (lineup.hasExplicitCourtNumbers !== false && incomingCourtKeys.has(ecKey)) continue;
        for (const p of [...(ec.teamA || []), ...(ec.teamB || [])]) {
          if (!isAnyPlaceholder(p)) occupiedOnOtherCourts.push(p);
        }
      }
    }
  }
  const isAlreadyAssigned = (candidate) =>
    lineup.players.some((p) => isSamePlayerName(p, candidate, chatId)) ||
    occupiedOnOtherCourts.some((p) => isSamePlayerName(p, candidate, chatId));

  if (creatorName && !isAlreadyAssigned(creatorName)) {
    missingPlayer = creatorName;
  }

  if (!missingPlayer && sender && !isAlreadyAssigned(sender)) {
    const senderResolved = namesStore.resolveFullName(sender, chatId);
    if (senderResolved && !isAlreadyAssigned(senderResolved)) {
      missingPlayer = senderResolved;
    } else if (!senderResolved && !isAnyPlaceholder(sender) && !isAlreadyAssigned(sender)) {
      missingPlayer = sender;
    }
  }

  if (!missingPlayer && pollPlayers.length > 0) {
    const missingFromPoll = pollPlayers.filter((pp) => !isAlreadyAssigned(pp));
    if (missingFromPoll.length === 1) {
      missingPlayer = missingFromPoll[0];
    }
  }

  if (!missingPlayer) {
    return;
  }

  // Insert missingPlayer into the underfilled court in each set
  let insertedAny = false;
  const expectedPerCourt = isSinglesOffByOne ? 2 : 4;

  for (const s of lineup.sets) {
    if (!Array.isArray(s.courts) || s.courts.length === 0) continue;

    let underfilledCourt = s.courts.find((c) => {
      const cnt = (c.teamA?.length || 0) + (c.teamB?.length || 0);
      return cnt === (expectedPerCourt - 1);
    });

    if (!underfilledCourt) {
      underfilledCourt = s.courts.find((c) => {
        const cnt = (c.teamA?.length || 0) + (c.teamB?.length || 0);
        return cnt < expectedPerCourt;
      });
    }

    if (underfilledCourt) {
      if ((underfilledCourt.teamA?.length || 0) <= (underfilledCourt.teamB?.length || 0)) {
        underfilledCourt.teamA.push(missingPlayer);
      } else {
        underfilledCourt.teamB.push(missingPlayer);
      }
      insertedAny = true;
    }
  }

  if (insertedAny) {
    if (!lineup.players.some((p) => isSamePlayerName(p, missingPlayer, chatId))) {
      lineup.players.push(missingPlayer);
    }

    const allCourts = lineup.sets.flatMap((s) => s.courts || []);
    const isMultiPlayerTeam = allCourts.some((c) => (c.teamA?.length || 0) > 1 || (c.teamB?.length || 0) > 1);
    lineup.type = isMultiPlayerTeam ? 'doubles' : (lineup.players.length === 2 ? 'singles' : 'doubles');

    console.log(`[lineup] Detected missing player (poll creator/sender: ${missingPlayer}). Completed lineup to ${lineup.players.length} players (${lineup.type}).`);
  }
}

function countOverlappingRealPlayers(courtA, courtB, chatId = null) {
  const playersA = [...(courtA?.teamA || []), ...(courtA?.teamB || [])].filter((p) => !isAnyPlaceholder(p));
  const playersB = [...(courtB?.teamA || []), ...(courtB?.teamB || [])].filter((p) => !isAnyPlaceholder(p));
  let count = 0;
  const matched = new Set();
  for (const pa of playersA) {
    for (let i = 0; i < playersB.length; i++) {
      if (!matched.has(i) && isSamePlayerName(pa, playersB[i], chatId)) {
        matched.add(i);
        count += 1;
        break;
      }
    }
  }
  return count;
}

function mergeLineups(existingSchedule, newLineup, chatId = null, options = {}) {
  if (!existingSchedule || !Array.isArray(existingSchedule.sets) || existingSchedule.sets.length === 0) {
    return newLineup;
  }

  const mergedSets = existingSchedule.sets.map((s) => ({
    set: Number(s.set) || 1,
    courts: (s.courts || []).map((c) => ({
      ...c,
      teamA: [...(c.teamA || [])],
      teamB: [...(c.teamB || [])]
    }))
  }));

  const mode = options?.mode === 'upsert' ? 'upsert' : 'append';
  const hasExplicitCourts = newLineup?.hasExplicitCourtNumbers !== false;

  for (const newSet of (newLineup.sets || [])) {
    const setNum = Number(newSet.set) || 1;
    let targetSet = mergedSets.find((s) => Number(s.set) === setNum);
    if (!targetSet) {
      targetSet = { set: setNum, courts: [] };
      mergedSets.push(targetSet);
    }
    for (const nc of (newSet.courts || [])) {
      // When no explicit court number was parsed in upsert mode (e.g. "Eve & Bob vs Grace & Henry"),
      // try to match the existing court in this set by player overlap (or sole court).
      if (!hasExplicitCourts && mode === 'upsert' && targetSet.courts.length > 0) {
        let bestIdx = -1;
        let bestOverlap = 0;
        for (let i = 0; i < targetSet.courts.length; i++) {
          const ov = countOverlappingRealPlayers(targetSet.courts[i], nc, chatId);
          if (ov > bestOverlap) {
            bestOverlap = ov;
            bestIdx = i;
          }
        }
        if (bestIdx === -1 && targetSet.courts.length === 1) {
          bestIdx = 0;
        }
        if (bestIdx !== -1 && (bestOverlap >= 2 || (targetSet.courts.length === 1 && bestOverlap >= 1))) {
          const existingCourt = targetSet.courts[bestIdx];
          targetSet.courts[bestIdx] = {
            ...existingCourt,
            ...nc,
            court: existingCourt.court,
            teamA: [...(nc.teamA || [])],
            teamB: [...(nc.teamB || [])]
          };
          continue;
        }
      }

      const desiredCourt = nc.court;
      const desiredNum = Number(desiredCourt);
      const collisionIdx = targetSet.courts.findIndex((ec) => {
        if (Number.isFinite(desiredNum) && Number.isFinite(Number(ec.court))) {
          return Number(ec.court) === desiredNum;
        }
        return String(ec.court || '').toLowerCase() === String(desiredCourt || '').toLowerCase();
      });

      if (collisionIdx !== -1) {
        const existingCourt = targetSet.courts[collisionIdx];
        const overlap = countOverlappingRealPlayers(existingCourt, nc, chatId);
        if (mode === 'upsert' || overlap >= 2) {
          targetSet.courts[collisionIdx] = {
            ...existingCourt,
            ...nc,
            court: existingCourt.court,
            teamA: [...(nc.teamA || [])],
            teamB: [...(nc.teamB || [])]
          };
          continue;
        }
        const maxNum = targetSet.courts.reduce((mx, ec) => {
          const n = Number(ec.court);
          return Number.isFinite(n) && n > mx ? n : mx;
        }, 0);
        const finalCourt = maxNum + 1;
        targetSet.courts.push({
          ...nc,
          court: finalCourt,
          teamA: [...(nc.teamA || [])],
          teamB: [...(nc.teamB || [])]
        });
        continue;
      }

      targetSet.courts.push({
        ...nc,
        court: desiredCourt,
        teamA: [...(nc.teamA || [])],
        teamB: [...(nc.teamB || [])]
      });
    }
  }

  mergedSets.sort((a, b) => Number(a.set) - Number(b.set));

  const mergedPlayers = [];
  const addUniquePlayer = (p) => {
    if (!p || isAnyPlaceholder(p)) return;
    if (!mergedPlayers.some((existing) => isSamePlayerName(existing, p, chatId))) {
      mergedPlayers.push(p);
    }
  };
  for (const s of mergedSets) {
    for (const c of (s.courts || [])) {
      for (const p of [...(c.teamA || []), ...(c.teamB || [])]) addUniquePlayer(p);
    }
  }

  const hasMultiPlayerTeam = mergedSets.some((s) =>
    (s.courts || []).some((c) => (c.teamA?.length || 0) > 1 || (c.teamB?.length || 0) > 1)
  );
  const hasExplicitPlaceholders = mergedSets.some((s) =>
    (s.courts || []).some((c) => [...(c.teamA || []), ...(c.teamB || [])].some((p) => isOpenSpotPlaceholder(p)))
  );

  return {
    type: hasMultiPlayerTeam ? 'doubles' : (mergedPlayers.length <= 2 ? 'singles' : 'doubles'),
    time: existingSchedule.time || newLineup.time || null,
    players: mergedPlayers,
    ...(hasExplicitPlaceholders ? { hasExplicitPlaceholders: true } : {}),
    sets: mergedSets
  };
}

function scheduleHasPlaceholders(schedule) {
  if (!schedule || !Array.isArray(schedule.sets)) return false;
  return schedule.sets.some((s) =>
    (s.courts || []).some((c) => [...(c.teamA || []), ...(c.teamB || [])].some((p) => isOpenSpotPlaceholder(p)))
  );
}

function shouldAutoUpsertLineup(existingSchedule, newLineup, chatId = null) {
  if (!hasNonEmptySchedule(existingSchedule) || !hasNonEmptySchedule(newLineup)) return false;
  const existingSets = existingSchedule.sets || [];
  const newSets = newLineup.sets || [];
  if (existingSets.length === 0 || newSets.length === 0) return false;

  const existingMinSet = Math.min(...existingSets.map((s) => Number(s.set) || 1));
  const newMinSet = Math.min(...newSets.map((s) => Number(s.set) || 1));
  if (newMinSet > existingMinSet && existingSets.some((s) => (Number(s.set) || 1) < newMinSet)) {
    return true;
  }

  const existingSet1Courts = (existingSets.find((s) => Number(s.set) === 1) || existingSets[0])?.courts || [];
  const newSet1Courts = (newSets.find((s) => Number(s.set) === 1) || newSets[0])?.courts || [];

  if (newSets.length === 1 && ((existingSets.length > 1 && newSets[0].courts.length <= existingSet1Courts.length) || newSet1Courts.length < existingSet1Courts.length)) {
    return true;
  }

  if (newSets.length === 1 && newSet1Courts.length === 1 && existingSet1Courts.length >= 1 && newLineup.hasExplicitCourtNumbers !== false) {
    const nc = newSet1Courts[0];
    const matchesCourtNum = existingSet1Courts.some((ec) =>
      Number.isFinite(Number(ec.court)) && Number.isFinite(Number(nc.court))
        ? Number(ec.court) === Number(nc.court)
        : String(ec.court || '').toLowerCase() === String(nc.court || '').toLowerCase()
    );
    if (!matchesCourtNum && existingSet1Courts.every((ec) => countOverlappingRealPlayers(ec, nc, chatId) === 0)) {
      return true;
    }
  }

  if (existingSets.length === 1 && existingSet1Courts.length === 1 && newSets.length === 1 && newSet1Courts.length === 1 && newLineup.hasExplicitCourtNumbers === false) {
    return true;
  }

  return false;
}

function stripFlagFromTextPreserveNewlines(text, regex) {
  const m = text.match(regex);
  if (!m) return { match: null, text };
  const idx = m.index;
  const before = text.slice(0, idx);
  const after = text.slice(idx + m[0].length);
  // If the flag started with a newline (via \s), keep one newline instead of deleting it
  const hadLeadingNewline = /^\r?\n/.test(m[0]);
  const joined = hadLeadingNewline
    ? `${before}\n${after.replace(/^[ \t]+/, '')}`
    : `${before}${before && after && !/[ \t\r\n]$/.test(before) && !/^[ \t\r\n]/.test(after) ? ' ' : ''}${after}`;
  const cleaned = joined
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/^\r?\n+|\r?\n+$/g, '');
  return { match: m, text: cleaned };
}

function parseSetLineupCommand(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const normalized = normalizeCommandDashes(rawText).trim();
  const cmdMatch = normalized.match(/^!(setlineup|addlineup|appendlineup|updatelineup)(?:\s|$)/i);
  if (!cmdMatch) return null;

  const command = cmdMatch[1].toLowerCase();
  let append = command === 'appendlineup';
  let announce = false;
  let textOnly = false;
  let groupQuery = null;
  let pollTarget = null;

  let body = normalized.slice(cmdMatch[1].length + 1).replace(/^[ \t]+/, '').replace(/^\r?\n+/, '');

  const groupFlagRe = /(?:^|\s)(?:--(?:group|grp)\s*=\s*(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+))|--(?:group|grp)\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+))|-g\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+)))/i;
  const groupRes = stripFlagFromTextPreserveNewlines(body, groupFlagRe);
  if (groupRes.match) {
    const m = groupRes.match;
    groupQuery = (m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || m[7] || m[8] || m[9] || m[10] || m[11] || m[12] || m[13] || m[14] || m[15] || '').trim();
    body = groupRes.text;
  }

  const pollFlagRe = /(?:^|\s)(?:--(?:poll|poll-id|id)\s*=\s*(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+))|--(?:poll|poll-id|id)\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+)))/i;
  const pollRes = stripFlagFromTextPreserveNewlines(body, pollFlagRe);
  if (pollRes.match) {
    const m = pollRes.match;
    pollTarget = (m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || m[7] || m[8] || m[9] || m[10] || '').trim();
    body = pollRes.text;
  }

  const appendFlagRe = /(?:^|\s)(?:--append|-a)(?=\s|$)/i;
  const appendRes = stripFlagFromTextPreserveNewlines(body, appendFlagRe);
  if (appendRes.match) {
    append = true;
    body = appendRes.text;
  }

  const announceFlagRe = /(?:^|\s)(?:--announce|--post)(?=\s|$)/i;
  const announceRes = stripFlagFromTextPreserveNewlines(body, announceFlagRe);
  if (announceRes.match) {
    announce = true;
    body = announceRes.text;
  }

  const textFlagRe = /(?:^|\s)(?:--text|-t)(?=\s|$)/i;
  const textRes = stripFlagFromTextPreserveNewlines(body, textFlagRe);
  if (textRes.match) {
    textOnly = true;
    body = textRes.text;
  }

  body = body.trim();
  if (!body) {
    return { command, groupQuery, pollTarget, append, announce, textOnly, lineupText: '' };
  }

  let lineupText = body;
  if (!pollTarget) {
    const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      const firstLine = lines[0];
      const looksLikeLineupHeader =
        extractSetNumber(firstLine) !== null ||
        /\b(?:vs\.?|v\.?|versus)\b|&|\//i.test(firstLine) ||
        /\b(?:court|ct|match)\s*\d+\b|^[cm]\s*\d+\b/i.test(firstLine) ||
        Boolean(parseLineup(firstLine));
      if (!looksLikeLineupHeader) {
        pollTarget = firstLine.replace(/[:\-–—\s]+$/, '').trim() || firstLine;
        lineupText = lines.slice(1).join('\n').trim();
      }
    }
  }

  if (!pollTarget) {
    const markerRe = /(?:^|\s)((?:set|round|rotation)\s*(?:#|no\.?|num\.?)?\s*(?:first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|4th|5th|6th|7th|8th|one|two|three|four|five|six|seven|eight|\d+)|(?:first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|4th|5th|6th|7th|8th|\d+)\s+(?:set|round|rotation)|(?:court|ct|match)\s*\d+|[cm]\s*\d+\s*[:\-–—])/i;
    const markerMatch = lineupText.match(markerRe);
    if (markerMatch) {
      const markerStart = markerMatch.index + (/^\s/.test(markerMatch[0]) ? markerMatch[0].search(/\S/) : 0);
      if (markerStart > 0) {
        const prefix = lineupText.slice(0, markerStart).replace(/[:\-–—\s]+$/, '').trim();
        const rest = lineupText.slice(markerStart).trim();
        if (prefix && rest && !/\b(?:vs\.?|v\.?|versus)\b|&|\//i.test(prefix)) {
          pollTarget = prefix;
          lineupText = rest;
        }
      }
    }
  }

  if (!pollTarget) {
    const leadingTargetMatch = lineupText.match(/^((?:rec_\d+|poll_[^\s]+|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)))\s+(.+)$/i);
    if (leadingTargetMatch) {
      const candTarget = leadingTargetMatch[1].trim();
      const candRest = leadingTargetMatch[2].trim();
      if (candRest && /\b(?:vs\.?|v\.?|versus)\b|&|\//i.test(candRest)) {
        pollTarget = candTarget;
        lineupText = candRest;
      }
    }
  }

  return { command, groupQuery, pollTarget, append, announce, textOnly, lineupText };
}

function findTargetPollByExplicitTarget(pollTarget, targetChatId, context = {}) {
  const { activePolls } = context || {};
  if (!pollTarget || !activePolls) return null;

  const cleanTarget = String(pollTarget).replace(/^["'“‘]|["'”’]$/g, '').trim();
  const targetLower = cleanTarget.toLowerCase();
  const candidates = [...activePolls.entries()].filter(([, s]) =>
    (!targetChatId || s.remoteJid === targetChatId) && s.status !== 'cancelled'
  );
  if (candidates.length === 0) return null;

  const statusRank = (st) => (st === 'filled' ? 4 : (st === 'active' ? 3 : (st === 'stopped' ? 2 : (st === 'resolved' ? 1 : 0))));
  const sortCandidates = (arr) => [...arr].sort((a, b) => {
    const sr = statusRank(b[1].status) - statusRank(a[1].status);
    if (sr !== 0) return sr;
    const ptA = a[1].playAt ? new Date(a[1].playAt).getTime() : 0;
    const ptB = b[1].playAt ? new Date(b[1].playAt).getTime() : 0;
    return (Number.isNaN(ptB) ? 0 : ptB) - (Number.isNaN(ptA) ? 0 : ptA);
  });

  const exactId = candidates.find(([id]) => id.toLowerCase() === targetLower);
  if (exactId) {
    return { targetPollId: exactId[0], targetPollState: exactId[1], targetSlot: null, matchInfo: 'explicit_poll_id' };
  }

  const schedMatches = sortCandidates(
    candidates.filter(([, s]) => s.scheduleId && String(s.scheduleId).toLowerCase() === targetLower)
  );
  if (schedMatches.length > 0) {
    return { targetPollId: schedMatches[0][0], targetPollState: schedMatches[0][1], targetSlot: null, matchInfo: 'explicit_schedule_id' };
  }

  for (const [id, state] of sortCandidates(candidates)) {
    if (state.type === 'multi_time' && Array.isArray(state.timeSlots)) {
      const matchedSlots = pollTime.matchTimeSlotsByQuery(state.timeSlots, cleanTarget);
      if (matchedSlots.length > 0) {
        return { targetPollId: id, targetPollState: state, targetSlot: matchedSlots[0], matchInfo: 'explicit_time_slot' };
      }
    }
  }

  const queryTime = extractTimeFromLineupMessage(cleanTarget, null);
  const scored = [];
  for (const [id, state] of candidates) {
    const pTitle = (state.title || '').toLowerCase();
    const pName = (state.name || '').toLowerCase();
    const pWhen = (state.when || '').toLowerCase();
    const pollTimeObj = getPollMatchTime(state);
    const isExactTime = Boolean(
      queryTime && pollTimeObj &&
      queryTime.hour === pollTimeObj.hour &&
      queryTime.minute === pollTimeObj.minute
    );
    const isTextMatch = (pTitle && (pTitle === targetLower || pTitle.includes(targetLower))) ||
      pName.includes(targetLower) ||
      pWhen.includes(targetLower);
    if (isExactTime || isTextMatch) {
      const score = (pTitle === targetLower ? 10 : 0) + (isExactTime ? 5 : 0) + (isTextMatch ? 3 : 0);
      scored.push({ id, state, score });
    }
  }
  if (scored.length > 0) {
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      const sr = statusRank(b.state.status) - statusRank(a.state.status);
      if (sr !== 0) return sr;
      const ptA = a.state.playAt ? new Date(a.state.playAt).getTime() : 0;
      const ptB = b.state.playAt ? new Date(b.state.playAt).getTime() : 0;
      return (Number.isNaN(ptB) ? 0 : ptB) - (Number.isNaN(ptA) ? 0 : ptA);
    });
    return { targetPollId: scored[0].id, targetPollState: scored[0].state, targetSlot: null, matchInfo: 'explicit_query' };
  }

  return null;
}

async function handleManualLineup(sock, chatId, sender, lineup, msg, rawText = '', context, options = {}) {
  const { activePolls, latestPollIdByChat, persistPolls, messageStore } = context || {};
  const messageText = rawText || msg?.message?.conversation || msg?.message?.extendedTextMessage?.text || '';
  const mePn = sock?.user?.id || sock?.authState?.creds?.me?.id || null;

  let targetPollId = options?.targetPollId || null;
  let targetPollState = options?.targetPollState || null;
  let targetSlot = options?.targetSlot || null;
  let matchInfo = options?.matchInfo || 'explicit';

  if (!targetPollState && activePolls) {
    const matchResult = findBestMatchingPollForLineup({
      activePolls,
      latestPollIdByChat,
      chatId,
      lineup,
      messageText,
      mePn,
      messageStore
    });
    targetPollId = matchResult?.targetPollId || null;
    targetPollState = matchResult?.targetPollState || null;
    matchInfo = matchResult?.matchInfo || 'none';
  }

  if (targetPollState && !targetSlot && targetPollState.type === 'multi_time' && Array.isArray(targetPollState.timeSlots)) {
    const msgTime = extractTimeFromLineupMessage(messageText, lineup);
    if (msgTime?.display) {
      const matchedSlots = pollTime.matchTimeSlotsByQuery(targetPollState.timeSlots, msgTime.display);
      if (matchedSlots.length === 1) {
        targetSlot = matchedSlots[0];
      }
    }
  }

  // Build candidate pools: (1) voters from target poll & other active polls, (2) group members
  const { voterCandidates, groupCandidates } = buildCandidatePools({
    targetPollId,
    targetPollState,
    activePolls,
    chatId,
    mePn,
    messageStore
  });

  // Resolve player names using priority: (1) voters, (2) group members, (3) fallback untouched.
  // Note: New players are NEVER discovered or added to ratings or names from manual lineups.
  const resolve = (p) => resolvePlayerWithFallback(p, voterCandidates, groupCandidates, sender);

  lineup.players = (lineup.players || []).map(resolve);
  if (Array.isArray(lineup.sets)) {
    for (const s of lineup.sets) {
      if (Array.isArray(s.courts)) {
        for (const c of s.courts) {
          if (Array.isArray(c.teamA)) c.teamA = c.teamA.map(resolve);
          if (Array.isArray(c.teamB)) c.teamB = c.teamB.map(resolve);
        }
      }
    }
  }

  const existingSchedule = targetSlot ? targetSlot.lastSchedule : targetPollState?.lastSchedule;
  const previousRecordedPlayers = targetSlot
    ? (Array.isArray(targetSlot.lastPlayers) ? [...targetSlot.lastPlayers] : null)
    : (Array.isArray(targetPollState?.lastPlayers) ? [...targetPollState.lastPlayers] : null);
  const hadPriorManualLineup = Boolean(targetSlot ? targetSlot.manualLineupPosted : targetPollState?.manualLineupPosted);

  // Reconcile missing player when number of players detected is off valid player configurations by 1
  if (!options?.append) {
    reconcileMissingPlayer(lineup, targetPollId, targetPollState, sender, mePn, messageStore, existingSchedule);
  }

  // If reconcileMissingPlayer added a player, map players again to ensure consistent naming
  lineup.players = lineup.players.map(resolve);

  let finalLineup = lineup;
  let usedAutoUpsert = false;
  if (options?.append) {
    finalLineup = mergeLineups(existingSchedule, lineup, chatId, { mode: 'append' });
  } else if (shouldAutoUpsertLineup(existingSchedule, lineup, chatId)) {
    finalLineup = mergeLineups(existingSchedule, lineup, chatId, { mode: 'upsert' });
    usedAutoUpsert = true;
  }
  const hasPlaceholdersInFinal = Boolean(finalLineup?.hasExplicitPlaceholders || scheduleHasPlaceholders(finalLineup));
  const mergeTextIntoExisting = Boolean(options?.append || usedAutoUpsert);

  if (targetPollState) {
    if (targetSlot) {
      const slotCap = (typeof targetSlot.slotLimit === 'number' && targetSlot.slotLimit > 0)
        ? targetSlot.slotLimit
        : ((typeof targetSlot.size === 'number' && targetSlot.size > 0) ? targetSlot.size : 0);
      const hasOpenSlotSpots = hasPlaceholdersInFinal || (slotCap > 0 && Array.isArray(finalLineup.players) && finalLineup.players.length < slotCap);
      const slotAlreadyClosed = targetSlot.status === 'filled' || targetSlot.status === 'resolved';
      if (!hasOpenSlotSpots || (slotAlreadyClosed && !hasPlaceholdersInFinal)) {
        targetSlot.status = 'resolved';
        targetSlot.matchupsGenerated = true;
      }
      targetSlot.lastPlayers = finalLineup.players;
      targetSlot.lastSchedule = finalLineup;
      targetSlot.manualLineupPosted = true;
      targetSlot.manualLineupText = (mergeTextIntoExisting && targetSlot.manualLineupText)
        ? `${targetSlot.manualLineupText}\n${messageText}`
        : messageText;
      if (targetPollState.timeSlots.every((s) => s.status === 'resolved')) {
        targetPollState.status = 'resolved';
      }
    } else {
      const isOptInStyle = targetPollState.type === 'opt_in' || Boolean(targetPollState.options?.some((o) => /^yes$/i.test(String(o).trim())));
      const nonOptOutOptsCount = (!isOptInStyle && Array.isArray(targetPollState.options))
        ? targetPollState.options.filter((o) => !/^(no|out|can't play|cannot play|no\s*\/\s*can't play)$/i.test(String(o).trim())).length
        : 0;
      const effectiveCap = targetPollState.parentPollId
        ? (Number(targetPollState.sessionTotalSize) || Number(targetPollState.slotLimit) || Number(targetPollState.size) || 0)
        : ((typeof targetPollState.slotLimit === 'number' && targetPollState.slotLimit > 0)
            ? targetPollState.slotLimit
            : ((typeof targetPollState.size === 'number' && targetPollState.size > 0) ? targetPollState.size : nonOptOutOptsCount));
      const hasOpenSpots = hasPlaceholdersInFinal || (effectiveCap > 0 && Array.isArray(finalLineup.players) && finalLineup.players.length < effectiveCap);
      const pollAlreadyClosed = targetPollState.status === 'filled' || targetPollState.status === 'resolved';
      if (!hasOpenSpots || (pollAlreadyClosed && !hasPlaceholdersInFinal)) {
        targetPollState.status = 'resolved';
      }
      if (!targetPollState.pollRosterSnapshot && Array.isArray(targetPollState.lastPlayers) && targetPollState.lastPlayers.length > 0) {
        targetPollState.pollRosterSnapshot = [...targetPollState.lastPlayers];
      }
      targetPollState.lastPlayers = finalLineup.players;
      targetPollState.lastSchedule = finalLineup;
      targetPollState.manualLineupPosted = true;
      targetPollState.manualLineupText = (mergeTextIntoExisting && targetPollState.manualLineupText)
        ? `${targetPollState.manualLineupText}\n${messageText}`
        : messageText;
    }
    const drawId = targetSlot ? `${targetPollId}:${targetSlot.label}` : targetPollId;
    const prebookedCourts = targetSlot
      ? (targetSlot.prebookedCourts || [])
      : await getPrebookedCourtsForPoll(targetPollState, chatId);
    pairHistory.syncScheduleBallDuty(finalLineup, {
      chatId,
      pollId: drawId,
      prebookedCourts,
      preserveExisting: Boolean(options?.append),
      preserveIfOnCourt: !options?.append,
      assignMissing: true
    });
    pairHistory.recordDraw(drawId, finalLineup, Date.now(), chatId);
    const rawPlayAt = targetSlot?.playAt || targetPollState?.playAt;
    const playAtMs = rawPlayAt && rawPlayAt !== 'unknown' ? new Date(rawPlayAt).getTime() : Date.now();
    const activityPlayers = (hadPriorManualLineup && Array.isArray(previousRecordedPlayers))
      ? finalLineup.players.filter((p) => !previousRecordedPlayers.some((prev) => isSamePlayerName(p, prev, chatId)))
      : finalLineup.players;
    if (activityPlayers.length > 0) {
      playerActivity.recordPlayed(activityPlayers, Number.isNaN(playAtMs) ? Date.now() : playAtMs, chatId);
    }
    // NOTE: ratings.ensureRated is deliberately omitted here!
    // Manual lineups must NOT discover new players or add entries to ratings.
    if (persistPolls) persistPolls();
    console.log(`[lineup] Attributed manual lineup to poll ${targetPollId}${targetSlot ? ` (${targetSlot.label})` : ''} in ${chatId} [${matchInfo}] (${finalLineup.players.length} players: ${finalLineup.players.join(', ')})`);
  } else {
    const standaloneDrawId = `manual_${Date.now()}`;
    pairHistory.syncScheduleBallDuty(finalLineup, {
      chatId,
      pollId: standaloneDrawId,
      assignMissing: true
    });
    pairHistory.recordDraw(standaloneDrawId, finalLineup, Date.now(), chatId);
    playerActivity.recordPlayed(finalLineup.players, Date.now(), chatId);
    // NOTE: ratings.ensureRated is deliberately omitted here!
    // Manual lineups must NOT discover new players or add entries to ratings.
    console.log(`[lineup] Recorded standalone manual lineup in ${chatId} (${finalLineup.players.length} players: ${finalLineup.players.join(', ')})`);
  }

  if (!options?.skipReaction && msg?.key && sock) {
    try {
      await sock.sendMessage(chatId, {
        react: {
          text: '🤖',
          key: msg.key
        }
      });
      console.log(`[lineup] Added 🤖 reaction to lineup message in ${chatId}`);
    } catch (err) {
      console.error('[lineup] Failed to add 🤖 reaction:', err.message);
    }
  }

  return { targetPollId, targetPollState, targetSlot, lineup: finalLineup };
}

function expandMentionsInLineupText(text, chatId = null, msg = null) {
  if (!text || typeof text !== 'string') return text;
  const stripped = text.replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '');

  const mentionedByDigits = new Map();
  const rawMsg = msg?.message || msg;
  const unwrapped =
    rawMsg?.ephemeralMessage?.message ||
    rawMsg?.viewOnceMessage?.message ||
    rawMsg?.viewOnceMessageV2?.message ||
    rawMsg?.documentWithCaptionMessage?.message ||
    rawMsg;
  const mentionedJids =
    unwrapped?.extendedTextMessage?.contextInfo?.mentionedJid ||
    unwrapped?.imageMessage?.contextInfo?.mentionedJid ||
    unwrapped?.videoMessage?.contextInfo?.mentionedJid ||
    rawMsg?.extendedTextMessage?.contextInfo?.mentionedJid ||
    [];
  for (const jid of (Array.isArray(mentionedJids) ? mentionedJids : [])) {
    const digits = String(jid || '').split('@')[0].replace(/\D/g, '');
    if (digits.length >= 6 && !mentionedByDigits.has(digits)) {
      mentionedByDigits.set(digits, jid);
    }
  }

  return stripped.replace(/@(\d{6,})\b/g, (fullMatch, digits) => {
    const candidateJids = [
      mentionedByDigits.get(digits),
      `${digits}@lid`,
      `${digits}@s.whatsapp.net`,
      digits
    ].filter(Boolean);

    for (const cand of candidateJids) {
      const directName = namesStore.getName(cand, chatId);
      if (directName && directName !== 'Player' && !isAnyPlaceholder(directName)) {
        return directName;
      }
      const canon = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(cand) : null;
      if (canon && canon !== cand) {
        const canonName = namesStore.getName(canon, chatId);
        if (canonName && canonName !== 'Player' && !isAnyPlaceholder(canonName)) {
          return canonName;
        }
      }
    }

    const found = typeof namesStore.findIdByNameOrAlias === 'function'
      ? namesStore.findIdByNameOrAlias(digits, chatId)
      : null;
    const foundName = found?.entry?.fullName || found?.entry?.name || null;
    if (foundName && foundName !== 'Player' && !isAnyPlaceholder(foundName)) {
      return foundName;
    }

    return fullMatch;
  });
}

function extractQuotedPollTarget({ msg, chatId, activePolls, messageStore } = {}) {
  if (!msg || !chatId || !activePolls) return null;
  const quotedInfo = extractQuotedInfoFromMessage(msg, chatId, messageStore);
  if (!quotedInfo) return null;

  if (quotedInfo.stanzaId && activePolls.has(quotedInfo.stanzaId)) {
    const quotedPoll = activePolls.get(quotedInfo.stanzaId);
    if (quotedPoll && quotedPoll.remoteJid === chatId && quotedPoll.status !== 'cancelled' && !isLineupDisabledPoll(quotedPoll)) {
      return { targetPollId: quotedInfo.stanzaId, targetPollState: quotedPoll, targetSlot: null, matchInfo: 'quoted_poll' };
    }
  }

  if (quotedInfo.quotedText) {
    const normQuoted = quotedInfo.quotedText.replace(/\s+/g, ' ').trim();
    const logical = getLogicalPollEntriesForChat(activePolls, chatId);
    for (const entry of logical) {
      if (isLineupDisabledPoll(entry.repPollState)) continue;
      if (entry.repPollState.type === 'multi_time' && Array.isArray(entry.repPollState.timeSlots)) {
        const matchedSlot = entry.repPollState.timeSlots.find(
          (sl) => sl?.manualLineupText && sl.manualLineupText.replace(/\s+/g, ' ').trim() === normQuoted
        );
        if (matchedSlot) {
          return { targetPollId: entry.repPollId, targetPollState: entry.repPollState, targetSlot: matchedSlot, matchInfo: 'quoted_lineup' };
        }
      }
      const matchedSession = entry.sessionEntries.find(
        ([, s]) => s?.manualLineupText && s.manualLineupText.replace(/\s+/g, ' ').trim() === normQuoted
      );
      if (matchedSession) {
        return { targetPollId: entry.repPollId, targetPollState: entry.repPollState, targetSlot: null, matchInfo: 'quoted_lineup' };
      }
    }
  }

  return null;
}

async function parseLineupFromCommandText(lineupText, targetChatId, activePolls, sender, msg = null) {
  const roster = playerCommands?.knownPlayers ? playerCommands.knownPlayers(targetChatId, activePolls) : [];
  const expandedText = expandMentionsInLineupText(lineupText, targetChatId, msg);
  let lineup = parseLineup(expandedText, roster);
  if (!lineup && /\b(?:vs\.?|v\.?|versus)\b/i.test(expandedText) && !/^\s*(?:court|ct|match|set|round|rotation|[cm]\s*\d+)/im.test(expandedText)) {
    lineup = parseLineup(`Court 1: ${expandedText}`, roster);
  }
  if (!lineup && anthropic.isAnthropicConfigured()) {
    lineup = await parseLineupWithLLM(expandedText, targetChatId, activePolls, sender);
  }
  return lineup;
}

function cloneScheduleForAnnouncement(schedule) {
  if (!schedule || typeof schedule !== 'object') return schedule;
  return {
    ...schedule,
    ...(Array.isArray(schedule.players) ? { players: [...schedule.players] } : {}),
    ...(Array.isArray(schedule.ballDuty) ? { ballDuty: schedule.ballDuty.map((d) => ({ ...d })) } : {}),
    sets: Array.isArray(schedule.sets)
      ? schedule.sets.map((s) => ({
          ...s,
          courts: Array.isArray(s.courts)
            ? s.courts.map((c) => ({
                ...c,
                teamA: Array.isArray(c.teamA) ? [...c.teamA] : [],
                teamB: Array.isArray(c.teamB) ? [...c.teamB] : [],
                ...(c.ballDuty ? { ballDuty: { ...c.ballDuty } } : {})
              }))
            : []
        }))
      : []
  };
}

function hasNonEmptySchedule(schedule) {
  return Boolean(
    schedule &&
    Array.isArray(schedule.sets) &&
    schedule.sets.some((s) => Array.isArray(s.courts) && s.courts.length > 0)
  );
}

function parsePublishLineupCommand(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const normalized = normalizeCommandDashes(rawText).trim();
  const cmdMatch = normalized.match(/^!(publishlineups?|postlineups?)(?:\s|$)/i);
  if (!cmdMatch) return null;

  const command = cmdMatch[1].toLowerCase();
  let groupQuery = null;
  let pollTarget = null;
  let textOnly = false;

  let body = normalized.slice(cmdMatch[1].length + 1).replace(/^[ \t]+/, '').replace(/^\r?\n+/, '');

  const groupFlagRe = /(?:^|\s)(?:--(?:group|grp)\s*=\s*(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+))|--(?:group|grp)\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+))|-g\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+)))/i;
  const groupRes = stripFlagFromTextPreserveNewlines(body, groupFlagRe);
  if (groupRes.match) {
    const m = groupRes.match;
    groupQuery = (m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || m[7] || m[8] || m[9] || m[10] || m[11] || m[12] || m[13] || m[14] || m[15] || '').trim();
    body = groupRes.text;
  }

  const pollFlagRe = /(?:^|\s)(?:--(?:poll|poll-id|id)\s*=\s*(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+))|--(?:poll|poll-id|id)\s+(?:"([^"]+)"|“([^”]+)”|'([^']+)'|‘([^’]+)’|([^\s]+)))/i;
  const pollRes = stripFlagFromTextPreserveNewlines(body, pollFlagRe);
  if (pollRes.match) {
    const m = pollRes.match;
    pollTarget = (m[1] || m[2] || m[3] || m[4] || m[5] || m[6] || m[7] || m[8] || m[9] || m[10] || '').trim();
    body = pollRes.text;
  }

  const textFlagRe = /(?:^|\s)(?:--text|-t)(?=\s|$)/i;
  const textRes = stripFlagFromTextPreserveNewlines(body, textFlagRe);
  if (textRes.match) {
    textOnly = true;
    body = textRes.text;
  }

  const remainder = body.trim();
  if (!pollTarget && remainder) {
    pollTarget = remainder.replace(/^["'“‘]|["'”’]$/g, '').trim();
  }

  return { command, groupQuery, pollTarget: pollTarget || null, textOnly };
}

function extractQuotedInfoFromMessage(msg, targetChatId, messageStore) {
  if (!msg || typeof msg !== 'object') return null;
  const raw = msg.message || msg;
  const unwrapped =
    raw?.ephemeralMessage?.message ||
    raw?.viewOnceMessage?.message ||
    raw?.viewOnceMessageV2?.message ||
    raw?.documentWithCaptionMessage?.message ||
    raw;
  const contextInfo =
    unwrapped?.extendedTextMessage?.contextInfo ||
    unwrapped?.imageMessage?.contextInfo ||
    unwrapped?.videoMessage?.contextInfo ||
    unwrapped?.documentMessage?.contextInfo ||
    raw?.extendedTextMessage?.contextInfo ||
    null;
  if (!contextInfo) return null;

  const stanzaId = contextInfo.stanzaId || null;
  const qMsg = contextInfo.quotedMessage || null;
  const qUnwrapped =
    qMsg?.ephemeralMessage?.message ||
    qMsg?.viewOnceMessage?.message ||
    qMsg?.viewOnceMessageV2?.message ||
    qMsg?.documentWithCaptionMessage?.message ||
    qMsg;
  let quotedText =
    qUnwrapped?.conversation ||
    qUnwrapped?.extendedTextMessage?.text ||
    qUnwrapped?.imageMessage?.caption ||
    qUnwrapped?.videoMessage?.caption ||
    qUnwrapped?.documentMessage?.caption ||
    null;

  if (!quotedText && stanzaId && messageStore && targetChatId) {
    const stored = messageStore.get(`${targetChatId}:${stanzaId}`) || messageStore.get(`${targetChatId}_${stanzaId}`);
    if (stored) {
      const sContent = stored.message || stored;
      quotedText =
        sContent?.conversation ||
        sContent?.extendedTextMessage?.text ||
        sContent?.imageMessage?.caption ||
        sContent?.videoMessage?.caption ||
        sContent?.documentMessage?.caption ||
        null;
    }
  }

  return {
    stanzaId,
    participant: contextInfo.participant || null,
    quotedText: typeof quotedText === 'string' && quotedText.trim() ? quotedText.trim() : null
  };
}

function getSessionEntriesForPoll(activePolls, pollId, pollState) {
  if (pollState?.parentPollId && activePolls && typeof activePolls.entries === 'function') {
    const entries = [...activePolls.entries()]
      .filter(([, s]) => s && s.parentPollId === pollState.parentPollId && s.status !== 'cancelled' && s.status !== 'stopped')
      .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
    if (entries.length > 0) return entries;
  }
  return [[pollId, pollState]];
}

function getLogicalPollEntriesForChat(activePolls, targetChatId) {
  if (!activePolls || typeof activePolls.entries !== 'function') return [];
  const seenParents = new Set();
  const logical = [];

  for (const [pollId, pollState] of activePolls.entries()) {
    if (!pollState || pollState.remoteJid !== targetChatId || pollState.status === 'cancelled') continue;
    if (pollState.parentPollId) {
      if (seenParents.has(pollState.parentPollId)) continue;
      seenParents.add(pollState.parentPollId);
      const sessionEntries = getSessionEntriesForPoll(activePolls, pollId, pollState);
      const [repPollId, repPollState] = sessionEntries[0] || [pollId, pollState];
      logical.push({ repPollId, repPollState, sessionEntries });
    } else {
      logical.push({ repPollId: pollId, repPollState: pollState, sessionEntries: [[pollId, pollState]] });
    }
  }

  return logical;
}

function findBestPollWithSavedLineup(activePolls, latestPollIdByChat, targetChatId, now = Date.now()) {
  const logical = getLogicalPollEntriesForChat(activePolls, targetChatId);
  const candidates = logical.filter(({ repPollState, sessionEntries }) => {
    if (repPollState.type === 'multi_time' && Array.isArray(repPollState.timeSlots)) {
      return repPollState.timeSlots.some((slot) => hasNonEmptySchedule(slot?.lastSchedule) || Boolean(slot?.manualLineupText));
    }
    return sessionEntries.some(([, s]) => hasNonEmptySchedule(s?.lastSchedule) || Boolean(s?.manualLineupText));
  });
  if (candidates.length === 0) return null;

  const latestId = latestPollIdByChat?.get(targetChatId) || null;
  const cutoffMs = now - 2 * 60 * 60 * 1000;

  const getPlayMs = (p) => {
    if (!p?.playAt || p.playAt === 'unknown') return null;
    const ms = new Date(p.playAt).getTime();
    return Number.isNaN(ms) ? null : ms;
  };
  const getCreatedMs = (p) => {
    if (!p?.createdAt) return 0;
    const ms = new Date(p.createdAt).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };

  candidates.sort((a, b) => {
    const pa = a.repPollState;
    const pb = b.repPollState;
    const playA = getPlayMs(pa);
    const playB = getPlayMs(pb);
    const upA = (playA !== null && playA >= cutoffMs) || pa.status === 'filled' || pa.status === 'active';
    const upB = (playB !== null && playB >= cutoffMs) || pb.status === 'filled' || pb.status === 'active';
    if (upA !== upB) return upB ? 1 : -1;

    const manA = a.sessionEntries.some(([, s]) => Boolean(s?.manualLineupPosted)) ||
      (Array.isArray(pa.timeSlots) && pa.timeSlots.some((sl) => Boolean(sl?.manualLineupPosted)));
    const manB = b.sessionEntries.some(([, s]) => Boolean(s?.manualLineupPosted)) ||
      (Array.isArray(pb.timeSlots) && pb.timeSlots.some((sl) => Boolean(sl?.manualLineupPosted)));
    if (manA !== manB) return manB ? 1 : -1;

    if (upA && upB && playA !== null && playB !== null && playA !== playB) {
      return playA - playB;
    }
    if (!upA && !upB && playA !== null && playB !== null && playA !== playB) {
      return playB - playA;
    }

    const latA = latestId && a.sessionEntries.some(([id]) => id === latestId) ? 1 : 0;
    const latB = latestId && b.sessionEntries.some(([id]) => id === latestId) ? 1 : 0;
    if (latA !== latB) return latB - latA;

    return getCreatedMs(pb) - getCreatedMs(pa);
  });

  return candidates[0];
}

async function resolveLineupTextIntoSchedule(lineupText, targetChatId, targetPollId, targetPollState, sender, context = {}) {
  const { activePolls, messageStore, botSock } = context || {};
  const mePn = botSock?.user?.id || botSock?.authState?.creds?.me?.id || null;
  const rawLineup = await parseLineupFromCommandText(lineupText, targetChatId, activePolls, sender);
  if (!rawLineup || !Array.isArray(rawLineup.sets) || rawLineup.sets.length === 0) {
    return null;
  }
  const { voterCandidates, groupCandidates } = buildCandidatePools({
    targetPollId,
    targetPollState,
    activePolls,
    chatId: targetChatId,
    mePn,
    messageStore
  });
  const resolve = (p) => resolvePlayerWithFallback(p, voterCandidates, groupCandidates, sender);
  rawLineup.players = (rawLineup.players || []).map(resolve);
  for (const s of rawLineup.sets) {
    if (Array.isArray(s.courts)) {
      for (const c of s.courts) {
        if (Array.isArray(c.teamA)) c.teamA = c.teamA.map(resolve);
        if (Array.isArray(c.teamB)) c.teamB = c.teamB.map(resolve);
      }
    }
  }
  return rawLineup;
}

async function handlePublishLineupCommand(sock, rawText, chatId, sender, senderJid, msg, context = {}, preParsed = null) {
  const parsed = preParsed || parsePublishLineupCommand(rawText);
  if (!parsed) return null;

  const isDM = !chatId || !chatId.endsWith('@g.us');
  const targetRes = await resolveTargetChat(sock, chatId, senderJid, parsed.groupQuery, context, {
    requireAdmin: isDM,
    actionDesc: 'publish lineup infographic'
  });
  if (targetRes?.error) return targetRes.error;
  const targetChatId = targetRes?.targetChatId || chatId;
  const groupName = targetRes?.groupName || targetChatId;
  if (isDM && !parsed.groupQuery && (!targetChatId || !targetChatId.endsWith('@g.us'))) {
    return '⚠️ Could not determine which group poll to publish from. Specify a group with `--group="<groupName>"` when sending from a DM.';
  }

  const { activePolls, latestPollIdByChat, persistPolls, messageStore } = context || {};
  const mePn = sock?.user?.id || sock?.authState?.creds?.me?.id || null;

  let targetPollId = null;
  let targetPollState = null;
  let targetSlot = null;

  if (parsed.pollTarget) {
    const explicit = findTargetPollByExplicitTarget(parsed.pollTarget, targetChatId, context);
    if (!explicit) {
      return `⚠️ No poll found matching "${parsed.pollTarget}"${parsed.groupQuery ? ` in "${groupName}"` : ''}. Use "!pollstatus" to check poll IDs/times.`;
    }
    targetPollId = explicit.targetPollId;
    targetPollState = explicit.targetPollState;
    targetSlot = explicit.targetSlot;
  } else {
    const quotedInfo = extractQuotedInfoFromMessage(msg, targetChatId, messageStore);
    if (quotedInfo?.stanzaId && activePolls?.has(quotedInfo.stanzaId)) {
      const quotedPoll = activePolls.get(quotedInfo.stanzaId);
      if (quotedPoll && quotedPoll.remoteJid === targetChatId && quotedPoll.status !== 'cancelled') {
        targetPollId = quotedInfo.stanzaId;
        targetPollState = quotedPoll;
      }
    }

    if (!targetPollState && quotedInfo?.quotedText) {
      const normQuoted = quotedInfo.quotedText.replace(/\s+/g, ' ').trim();
      const logical = getLogicalPollEntriesForChat(activePolls, targetChatId);
      for (const entry of logical) {
        if (entry.repPollState.type === 'multi_time' && Array.isArray(entry.repPollState.timeSlots)) {
          const matchedSlot = entry.repPollState.timeSlots.find(
            (sl) => sl?.manualLineupText && sl.manualLineupText.replace(/\s+/g, ' ').trim() === normQuoted
          );
          if (matchedSlot) {
            targetPollId = entry.repPollId;
            targetPollState = entry.repPollState;
            targetSlot = matchedSlot;
            break;
          }
        }
        const matchedSession = entry.sessionEntries.find(
          ([, s]) => s?.manualLineupText && s.manualLineupText.replace(/\s+/g, ' ').trim() === normQuoted
        );
        if (matchedSession) {
          targetPollId = entry.repPollId;
          targetPollState = entry.repPollState;
          break;
        }
      }

      if (!targetPollState) {
        const quotedSender = quotedInfo.participant ? nameFor(quotedInfo.participant) : sender;
        const quotedLineup = await parseLineupFromCommandText(quotedInfo.quotedText, targetChatId, activePolls, quotedSender);
        if (quotedLineup && Array.isArray(quotedLineup.players) && quotedLineup.players.length >= 1) {
          let matchedId = null;
          let matchedState = null;
          let matchInfo = 'quoted';
          if (activePolls) {
            const autoMatch = findBestMatchingPollForLineup({
              activePolls,
              latestPollIdByChat,
              chatId: targetChatId,
              lineup: quotedLineup,
              messageText: quotedInfo.quotedText,
              mePn,
              messageStore
            });
            matchedId = autoMatch?.targetPollId || null;
            matchedState = autoMatch?.targetPollState || null;
            matchInfo = autoMatch?.matchInfo || 'quoted';
            if (!matchedState) {
              const chatCandidates = [...activePolls.entries()].filter(([, s]) =>
                s.remoteJid === targetChatId && s.status !== 'cancelled' && (s.status === 'active' || s.status === 'filled' || s.status === 'stopped' || s.status === 'resolved')
              );
              if (chatCandidates.length === 1) {
                matchedId = chatCandidates[0][0];
                matchedState = chatCandidates[0][1];
                matchInfo = 'sole_chat_poll';
              }
            }
          }

          if (matchedState && !isLineupDisabledPoll(matchedState)) {
            const res = await handleManualLineup(sock, targetChatId, quotedSender, quotedLineup, msg, quotedInfo.quotedText, context, {
              targetPollId: matchedId,
              targetPollState: matchedState,
              matchInfo,
              skipReaction: true
            });
            targetPollId = res?.targetPollId || matchedId;
            targetPollState = res?.targetPollState || matchedState;
            targetSlot = res?.targetSlot || null;
          } else {
            const { voterCandidates, groupCandidates } = buildCandidatePools({
              targetPollId: matchedId,
              targetPollState: matchedState,
              activePolls,
              chatId: targetChatId,
              mePn,
              messageStore
            });
            const resolve = (p) => resolvePlayerWithFallback(p, voterCandidates, groupCandidates, quotedSender);
            quotedLineup.players = (quotedLineup.players || []).map(resolve);
            for (const s of quotedLineup.sets || []) {
              for (const c of s.courts || []) {
                if (Array.isArray(c.teamA)) c.teamA = c.teamA.map(resolve);
                if (Array.isArray(c.teamB)) c.teamB = c.teamB.map(resolve);
              }
            }
            const prebookedCourts = matchedState ? await getPrebookedCourtsForPoll(matchedState, targetChatId) : [];
            pairHistory.syncScheduleBallDuty(quotedLineup, {
              chatId: targetChatId,
              pollId: matchedId || `manual_${Date.now()}`,
              prebookedCourts,
              preserveExisting: true,
              assignMissing: true
            });
            await sendMatchupsAnnouncement(sock, targetChatId, quotedLineup, {
              headerText: matchedState ? formatMatchHeaderTime(matchedState) : '',
              prebookedCourts,
              textOnly: Boolean(parsed.textOnly),
              pollState: null,
              context
            });
            return chatId !== targetChatId
              ? `✅ Published lineup infographic in *${groupName}*.`
              : '';
          }
        }
      }
    }

    if (!targetPollState && activePolls) {
      const best = findBestPollWithSavedLineup(activePolls, latestPollIdByChat, targetChatId);
      if (best) {
        targetPollId = best.repPollId;
        targetPollState = best.repPollState;
      }
    }
  }

  if (!targetPollState) {
    return `⚠️ No saved lineup found for any poll${parsed.groupQuery ? ` in "${groupName}"` : ''}. Post a lineup message in chat, use \`!setlineup\`, or run \`!matchups\` to generate one first.`;
  }

  const pollLabel = `"${targetPollState.title || targetPollState.name || targetPollState.when || targetPollId}"${targetSlot ? ` (${targetSlot.label})` : ''}`;

  if (targetPollState.type === 'multi_time' && Array.isArray(targetPollState.timeSlots)) {
    const slotsToPublish = targetSlot
      ? [targetSlot]
      : targetPollState.timeSlots.filter((s) => hasNonEmptySchedule(s?.lastSchedule) || Boolean(s?.manualLineupText));

    if (slotsToPublish.length === 0) {
      return `⚠️ Poll ${pollLabel} does not have a saved lineup yet. Post a lineup message in chat, use \`!setlineup\`, or run \`!matchups\` to generate one first.`;
    }

    let publishedCount = 0;
    for (const slot of slotsToPublish) {
      let scheduleToSend = hasNonEmptySchedule(slot.lastSchedule)
        ? cloneScheduleForAnnouncement(slot.lastSchedule)
        : null;
      if (!scheduleToSend && slot.manualLineupText) {
        scheduleToSend = await resolveLineupTextIntoSchedule(slot.manualLineupText, targetChatId, targetPollId, targetPollState, sender, context);
      }
      if (!hasNonEmptySchedule(scheduleToSend)) continue;

      const prebookedCourts = slot.prebookedCourts || [];
      const drawPollId = `${targetPollId}:${slot.label}`;
      pairHistory.syncScheduleBallDuty(scheduleToSend, {
        chatId: targetChatId,
        pollId: drawPollId,
        prebookedCourts,
        preserveExisting: true,
        assignMissing: true
      });
      const slotTimeStr = slot.dayDisplay ? `${slot.dayDisplay} ${slot.timeDisplay}` : slot.label;
      const headerText = targetPollState.title ? `${targetPollState.title} — ${slotTimeStr}` : slotTimeStr;
      await sendMatchupsAnnouncement(sock, targetChatId, scheduleToSend, {
        headerText,
        prebookedCourts,
        textOnly: Boolean(parsed.textOnly),
        pollState: targetPollState,
        slot,
        context,
        persistPolls
      });
      publishedCount += 1;
    }

    if (publishedCount === 0) {
      return `⚠️ Poll ${pollLabel} does not have a saved lineup yet. Post a lineup message in chat, use \`!setlineup\`, or run \`!matchups\` to generate one first.`;
    }
    return chatId !== targetChatId
      ? `✅ Published lineup infographic for ${pollLabel} in *${groupName}*.`
      : '';
  }

  const sessionEntries = getSessionEntriesForPoll(activePolls, targetPollId, targetPollState);
  const [repPollId, repPollState] = sessionEntries[0] || [targetPollId, targetPollState];
  const scheduleSource =
    sessionEntries.find(([, s]) => hasNonEmptySchedule(s?.lastSchedule))?.[1] ||
    sessionEntries.find(([, s]) => Boolean(s?.manualLineupText))?.[1] ||
    repPollState;

  let scheduleToSend = hasNonEmptySchedule(scheduleSource?.lastSchedule)
    ? cloneScheduleForAnnouncement(scheduleSource.lastSchedule)
    : null;
  if (!scheduleToSend && scheduleSource?.manualLineupText) {
    scheduleToSend = await resolveLineupTextIntoSchedule(scheduleSource.manualLineupText, targetChatId, repPollId, repPollState, sender, context);
  }

  if (!hasNonEmptySchedule(scheduleToSend)) {
    return `⚠️ Poll ${pollLabel} does not have a saved lineup yet. Post a lineup message in chat, use \`!setlineup\`, or run \`!matchups\` to generate one first.`;
  }

  const drawPollId = repPollState.parentPollId || repPollId;
  const prebookedCourts = await getPrebookedCourtsForPoll(repPollState, targetChatId);
  pairHistory.syncScheduleBallDuty(scheduleToSend, {
    chatId: targetChatId,
    pollId: drawPollId,
    prebookedCourts,
    preserveExisting: true,
    assignMissing: true
  });
  const headerState = scheduleSource === repPollState
    ? repPollState
    : {
        ...scheduleSource,
        title: repPollState.title || scheduleSource.title || null,
        when: repPollState.when || scheduleSource.when,
        playAt: repPollState.playAt || scheduleSource.playAt
      };
  const headerText = formatMatchHeaderTime(headerState);

  await sendMatchupsAnnouncement(sock, targetChatId, scheduleToSend, {
    headerText,
    prebookedCourts,
    textOnly: Boolean(parsed.textOnly),
    pollState: repPollState,
    sessionStates: sessionEntries.map(([, s]) => s),
    context,
    persistPolls
  });

  return chatId !== targetChatId
    ? `✅ Published lineup infographic for ${pollLabel} in *${groupName}*.`
    : '';
}

async function handleLineupCommand(sock, rawText, chatId, sender, senderJid, msg, context = {}) {
  const publishParsed = parsePublishLineupCommand(rawText);
  if (publishParsed) {
    return await handlePublishLineupCommand(sock, rawText, chatId, sender, senderJid, msg, context, publishParsed);
  }

  const parsed = parseSetLineupCommand(rawText);
  if (!parsed) return null;

  const isDM = !chatId || !chatId.endsWith('@g.us');
  if (!parsed.lineupText) {
    const dmExample = isDM ? '\n  !setlineup --group=<groupName> 7pm Court 1: Alice & Bob vs Charlie & Dave' : '';
    return [
      'Usage: !setlineup [poll/time/id] [--append] <lineup>',
      'Examples:',
      '  !setlineup Court 1: Alice & Bob vs Charlie & Dave',
      '  !setlineup 7pm Court 1: Alice & Bob vs Charlie & Dave',
      '  !setlineup --append Court 2: Eve & Frank vs Grace & Henry',
      dmExample
    ].filter(Boolean).join('\n');
  }

  const targetRes = await resolveTargetChat(sock, chatId, senderJid, parsed.groupQuery, context, {
    requireAdmin: true,
    actionDesc: 'set poll lineup'
  });
  if (targetRes?.error) return targetRes.error;
  const targetChatId = targetRes?.targetChatId || chatId;
  const groupName = targetRes?.groupName || targetChatId;
  if (isDM && !parsed.groupQuery && (!targetChatId || !targetChatId.endsWith('@g.us'))) {
    return '⚠️ Could not determine which group poll to update. Specify a group with `--group="<groupName>"` when sending from a DM.';
  }

  const { activePolls, latestPollIdByChat, messageStore } = context || {};
  const mePn = sock?.user?.id || sock?.authState?.creds?.me?.id || null;

  const lineup = await parseLineupFromCommandText(parsed.lineupText, targetChatId, activePolls, sender, msg);
  if (!lineup || !Array.isArray(lineup.players) || lineup.players.length < 1) {
    return 'Could not parse a valid lineup. Example:\n!setlineup 7pm Court 1: Alice & Bob vs Charlie & Dave';
  }

  let targetPollId = null;
  let targetPollState = null;
  let targetSlot = null;
  let matchInfo = 'explicit';

  if (parsed.pollTarget) {
    const explicit = findTargetPollByExplicitTarget(parsed.pollTarget, targetChatId, context);
    if (!explicit) {
      return `⚠️ No poll found matching "${parsed.pollTarget}"${parsed.groupQuery ? ` in "${groupName}"` : ''}. Use "!pollstatus" to check poll IDs/times.`;
    }
    if (isLineupDisabledPoll(explicit.targetPollState)) {
      const disabledLabel = explicit.targetPollState.title || explicit.targetPollState.name || explicit.targetPollState.when || explicit.targetPollId;
      return `⚠️ Poll "${disabledLabel}" has lineups set to *None (disabled)* (\`--lineups=none\`). Switch it to \`--lineups=manual\` (e.g. via \`!modifyinstance\`) to track manual lineups.`;
    }
    targetPollId = explicit.targetPollId;
    targetPollState = explicit.targetPollState;
    targetSlot = explicit.targetSlot;
    matchInfo = explicit.matchInfo;
  } else if (activePolls) {
    const autoMatch = findBestMatchingPollForLineup({
      activePolls,
      latestPollIdByChat,
      chatId: targetChatId,
      lineup,
      messageText: parsed.lineupText,
      mePn,
      messageStore
    });
    targetPollId = autoMatch?.targetPollId || null;
    targetPollState = autoMatch?.targetPollState || null;
    matchInfo = autoMatch?.matchInfo || 'none';

    if (!targetPollState) {
      const chatCandidates = [...activePolls.entries()].filter(([, s]) =>
        s.remoteJid === targetChatId && !isLineupDisabledPoll(s) && (s.status === 'active' || s.status === 'filled' || s.status === 'stopped' || s.status === 'resolved')
      );
      if (chatCandidates.length === 1) {
        targetPollId = chatCandidates[0][0];
        targetPollState = chatCandidates[0][1];
        matchInfo = 'sole_chat_poll';
      } else if (chatCandidates.length > 1) {
        const list = chatCandidates.slice(0, 5).map(([id, s]) => `• \`${id}\`: ${s.title || s.name || s.when || 'Poll'} (${s.status})`).join('\n');
        return `⚠️ Multiple polls found${parsed.groupQuery ? ` in "${groupName}"` : ''}. Please specify which poll (e.g. \`!setlineup 7pm ...\` or \`--poll=<id>\`):\n${list}`;
      } else {
        const hasDisabledOnly = [...activePolls.entries()].some(([, s]) =>
          s.remoteJid === targetChatId && isLineupDisabledPoll(s) && (s.status === 'active' || s.status === 'filled' || s.status === 'stopped' || s.status === 'resolved')
        );
        if (hasDisabledOnly) {
          return `⚠️ Active poll(s)${parsed.groupQuery ? ` in "${groupName}"` : ''} have lineups set to *None (disabled)* (\`--lineups=none\`). Switch to \`--lineups=manual\` (e.g. via \`!modifyinstance\`) to track manual lineups.`;
        }
        return `⚠️ No active or recent match poll found${parsed.groupQuery ? ` in "${groupName}"` : ''}. Use "!pollstatus" to check polls.`;
      }
    }
  }

  const result = await handleManualLineup(sock, targetChatId, sender, lineup, msg, parsed.lineupText, context, {
    targetPollId,
    targetPollState,
    targetSlot,
    matchInfo,
    append: parsed.append,
    skipReaction: true
  });

  const finalLineup = result?.lineup || lineup;
  const resolvedSlot = result?.targetSlot || targetSlot;
  const pollLabel = targetPollState
    ? `"${targetPollState.title || targetPollState.name || targetPollState.when || targetPollId}"${resolvedSlot ? ` (${resolvedSlot.label})` : ''}`
    : 'poll';

  if (parsed.announce && sock && targetChatId) {
    const headerText = targetPollState ? formatMatchHeaderTime(targetPollState) : '';
    const prebookedCourts = targetPollState ? await getPrebookedCourtsForPoll(targetPollState, targetChatId) : [];
    const drawId = targetPollState ? (resolvedSlot ? `${targetPollId}:${resolvedSlot.label}` : targetPollId) : null;
    if (drawId) {
      pairHistory.syncScheduleBallDuty(finalLineup, {
        chatId: targetChatId,
        pollId: drawId,
        prebookedCourts,
        preserveExisting: true,
        assignMissing: true
      });
    }
    const sessionStates = (targetPollState?.parentPollId && activePolls)
      ? [...activePolls.values()]
          .filter((s) => s && s.parentPollId === targetPollState.parentPollId && s.status !== 'cancelled' && s.status !== 'stopped')
          .sort((a, b) => (a.partNumber || 1) - (b.partNumber || 1))
      : null;
    await sendMatchupsAnnouncement(sock, targetChatId, finalLineup, {
      headerText: resolvedSlot ? `${targetPollState?.title ? `${targetPollState.title} — ` : ''}${resolvedSlot.dayDisplay ? `${resolvedSlot.dayDisplay} ${resolvedSlot.timeDisplay}` : resolvedSlot.label}` : headerText,
      prebookedCourts,
      textOnly: Boolean(parsed.textOnly),
      pollState: sessionStates?.[0] || targetPollState || null,
      slot: resolvedSlot || null,
      sessionStates: sessionStates && sessionStates.length > 0 ? sessionStates : null,
      context
    });
  }

  const actionWord = parsed.append ? 'Appended to' : 'Set';
  const groupNote = (isDM || parsed.groupQuery) ? ` in *${groupName}*` : '';
  const formatted = formatScheduleSets(finalLineup, { includeOdds: false, includeBallDuty: false });
  return `✅ ${actionWord} lineup for ${pollLabel}${groupNote}:\n\n${formatted}`;
}

/**
 * Executes the parse_lineup Claude tool.
 * Attributes and records manual match lineups/rotations.
 */
async function executeLineupTool(sock, name, input, sender, chatId, msg, context) {
  const { activePolls, latestPollIdByChat, messageStore } = context || {};
  const mePn = sock?.user?.id || sock?.authState?.creds?.me?.id || null;
  const senderJid = msg?.key?.participant || msg?.key?.remoteJid || null;
  const groupQuery = input?.group || input?.groupName || input?.targetGroup || null;
  let targetChatId = chatId;

  if (groupQuery || (chatId && !chatId.endsWith('@g.us'))) {
    const targetRes = await resolveTargetChat(sock, chatId, senderJid, groupQuery, context, {
      requireAdmin: true,
      actionDesc: 'set poll lineup'
    });
    if (targetRes?.error) return targetRes.error;
    if (targetRes?.targetChatId) targetChatId = targetRes.targetChatId;
  }

  const rawText = input?.text || input?.message || input?.lineupText || '';
  let lineup = null;

  const resolvePlayer = (p) => {
    const clean = String(p).replace(/^@/, '').trim();
    if (!clean) return clean;
    if (/^\d+$/.test(clean) || clean.includes('@')) {
      const resolved = nameFor(clean);
      if (resolved && resolved !== 'Player') return resolved;
    }
    const byName = namesStore.findIdByNameOrAlias(clean, targetChatId);
    if (byName && (byName.entry?.name || byName.name)) return byName.entry?.name || byName.name;
    return clean;
  };

  if (input?.lineup && Array.isArray(input.lineup.players) && Array.isArray(input.lineup.sets) && input.lineup.players.length >= 1) {
    const resolvedSets = input.lineup.sets.map((s) => ({
      set: s.set || 1,
      courts: (s.courts || []).map((c) => ({
        court: c.court,
        teamA: (c.teamA || []).map(resolvePlayer),
        teamB: (c.teamB || []).map(resolvePlayer)
      }))
    }));
    const allCourts = resolvedSets.flatMap((s) => s.courts || []);
    const isMultiPlayerTeam = allCourts.some((c) => (c.teamA?.length || 0) > 1 || (c.teamB?.length || 0) > 1);
    const resolvedPlayers = input.lineup.players.map(resolvePlayer);
    const resolvedType = isMultiPlayerTeam ? "doubles" : (input.lineup.type || (resolvedPlayers.length === 2 ? "singles" : "doubles"));

    lineup = {
      type: resolvedType,
      time: input.lineup.time ? String(input.lineup.time).trim() : null,
      players: resolvedPlayers,
      sets: resolvedSets
    };
  }

  // 2. If no valid structured lineup provided, parse rawText
  if (!lineup && rawText) {
    const roster = playerCommands?.knownPlayers ? playerCommands.knownPlayers(targetChatId, activePolls) : [];
    const expandedRawText = expandMentionsInLineupText(rawText, targetChatId, msg);
    lineup = parseLineup(expandedRawText, roster);

    if (!lineup && anthropic.isAnthropicConfigured()) {
      lineup = await parseLineupWithLLM(expandedRawText, targetChatId, activePolls, sender);
    }
  }

  if (!lineup || !Array.isArray(lineup.players) || lineup.players.length < 1) {
    return 'Could not parse a valid match lineup from the provided text. Please ensure player names and court assignments (e.g. "Court 1: Player A & Player B vs Player C & Player D") are included.';
  }

  // 3. Find matching poll
  let targetPollId = input?.pollId || null;
  let targetPollState = (targetPollId && activePolls) ? activePolls.get(targetPollId) : null;
  let targetSlot = null;

  if (!targetPollState && input?.pollName && activePolls) {
    const explicit = findTargetPollByExplicitTarget(input.pollName, targetChatId, context);
    if (explicit) {
      targetPollId = explicit.targetPollId;
      targetPollState = explicit.targetPollState;
      targetSlot = explicit.targetSlot;
    }
  }

  if (targetPollState && isLineupDisabledPoll(targetPollState)) {
    const disabledLabel = targetPollState.title || targetPollState.name || targetPollState.when || targetPollId;
    return `⚠️ Poll "${disabledLabel}" has lineups set to None (disabled) (--lineups=none). Switch it to --lineups=manual first if you want to track manual lineups.`;
  }

  if (!targetPollState && activePolls) {
    const matchResult = findBestMatchingPollForLineup({
      activePolls,
      latestPollIdByChat,
      chatId: targetChatId,
      lineup,
      messageText: rawText,
      mePn,
      messageStore
    });
    targetPollId = matchResult?.targetPollId || null;
    targetPollState = matchResult?.targetPollState || null;

    if (!targetPollState) {
      const chatCandidates = [...activePolls.entries()].filter(([, s]) =>
        s.remoteJid === targetChatId && (s.status === 'active' || s.status === 'filled' || s.status === 'stopped' || s.status === 'resolved')
      );
      if (chatCandidates.length > 0 && chatCandidates.every(([, s]) => isLineupDisabledPoll(s))) {
        return `⚠️ Active poll(s) in this chat have lineups set to None (disabled) (--lineups=none). Switch to --lineups=manual first if you want the bot to track manual lineups.`;
      }
    }
  }

  // 4. Record and handle lineup
  const append = Boolean(input?.append);
  const handleRes = await handleManualLineup(sock, targetChatId, sender, lineup, msg, rawText, context, {
    targetPollId,
    targetPollState,
    targetSlot,
    append,
    skipReaction: Boolean(groupQuery)
  });

  const finalLineup = handleRes?.lineup || lineup;
  const pollDesc = targetPollState ? ` for poll "${targetPollState.name || targetPollState.when || targetPollId}"` : '';
  const totalCourts = (finalLineup.sets || []).reduce((sum, s) => sum + (s.courts?.length || 0), 0);
  return `Successfully ${append ? 'appended to' : 'parsed and recorded'} lineup${pollDesc}: ${finalLineup.players.length} players (${finalLineup.players.join(', ')}) across ${totalCourts || 1} court(s). Pair history and player activity updated.`;
}

async function checkCourtCancellationWithLLM(text, sender, chatId, activePolls = new Map()) {
  if (!anthropic.isAnthropicConfigured()) return null;

  const chatPolls = [...activePolls.entries()].filter(([, state]) =>
    state.remoteJid === chatId && state.status === 'active'
  );
  if (chatPolls.length === 0) return null;

  if (chatId) {
    const gate = llmRateLimit.tryConsumeLlmCall(chatId);
    if (!gate.consumed) {
      console.log(`[llm-limit] Skipped checkCourtCancellationWithLLM for ${chatId} (${gate.count}/${gate.limit} used on ${gate.dateKey})`);
      return null;
    }
  }

  const prompt = `You are an intelligent assistant for a tennis group chat in San Jose, CA.
A group member sent this message in the chat:
Sender: "${sender}"
Message: "${text}"

Active Match Polls in this chat:
${chatPolls.map(([id, p]) => `- Poll ID: "${id}", Title: "${p.name || p.when}", Scheduled: "${p.when || p.playAt}", Status: "${p.status}", Spots: ${p.size || 'Opt-in'}`).join('\n')}

Task:
Analyze if the sender is announcing or stating that a tennis court (or court session/reservation) is being cancelled or released (e.g. "Cancelled the court", "Cancelling 2nd court due to lack of players", "Cancelled the 8:30am court since we only have 2", "I am cancelling the court because we don't have 4", "Releasing court because poll didn't fill", etc.).
Note: If they are simply asking a question, talking about general court availability, cancelling their own individual participation (e.g. "I have to cancel today"), or chatting about unrelated topics, set isCourtCancelledDueToLackOfVotes to false.

Respond ONLY with a JSON object in this exact format:
{
  "isCourtCancelled": boolean,
  "pollId": string or null,
  "reason": string
}`;

  try {
    return await anthropic.callAnthropicJson({
      prompt,
      maxTokens: 250
    });
  } catch (err) {
    console.error('[court-cancel-llm] Failed to check court cancellation with LLM:', err.message);
    return null;
  }
}

module.exports = {
  isSamePlayerName,
  levenshteinDistance,
  computeNameMatchScore,
  findClosestCandidate,
  buildCandidatePools,
  resolvePlayerWithFallback,
  extractTimeFromLineupMessage,
  getPollMatchTime,
  getPollPlayerNames,
  findBestMatchingPollForLineup,
  findTargetPollByExplicitTarget,
  mergeLineups,
  parseSetLineupCommand,
  parsePublishLineupCommand,
  reconcileMissingPlayer,
  expandMentionsInLineupText,
  extractQuotedPollTarget,
  parseLineupWithLLM,
  handleManualLineup,
  handleLineupCommand,
  handlePublishLineupCommand,
  checkCourtCancellationWithLLM,
  executeLineupTool,
  LINEUP_PARSER_TOOL
};
