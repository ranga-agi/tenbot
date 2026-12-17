/**
 * Head-to-Head Rivalry Analytics & Infographic Card Renderer
 * ---------------------------------------------------------
 * Computes singles (1v1 across singles & doubles) and doubles (2v2) head-to-head
 * records from recorded match history and renders a PNG rivalry infographic card
 * with WhatsApp profile photo avatars (or crisp monogram fallbacks) via @resvg/resvg-js.
 */

const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

const stats = require('./stats');
const ratings = require('./ratings');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const { parseSets: parseSharedScoreSets } = require('./scoreReport');

const BUNDLED_FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const BUNDLED_FONT_FILES = [
  'Inter_400Regular.ttf',
  'Inter_600SemiBold.ttf',
  'Inter_700Bold.ttf',
  'Inter_800ExtraBold.ttf'
]
  .map((file) => path.join(BUNDLED_FONT_DIR, file))
  .filter((filePath) => fs.existsSync(filePath));

const INVISIBLE_FORMAT_CHARS_RE = stats.INVISIBLE_FORMAT_CHARS_RE || /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;
const SELF_WORDS = new Set(['i', 'me', 'myself', 'self']);

const AVATAR_CACHE_HIT_TTL_MS = 6 * 60 * 60 * 1000;
const AVATAR_CACHE_MISS_TTL_MS = 15 * 60 * 1000;
const avatarCache = new Map();

function stripInvisible(str) {
  return String(str || '').replace(INVISIBLE_FORMAT_CHARS_RE, '').trim();
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateText(str, maxLen) {
  const s = String(str || '');
  if (s.length <= maxLen) return s;
  return `${s.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function getInitials(name, fallback = '?') {
  const clean = stripInvisible(name).replace(/^@+/, '');
  if (!clean) return fallback;
  const words = clean.split(/[\s\-_]+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[words.length - 1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function parseH2hSideTokens(rawSide, chatId = null) {
  const trimmed = stripInvisible(rawSide);
  if (!trimmed) return [];
  if (SELF_WORDS.has(trimmed.toLowerCase())) {
    return [trimmed];
  }
  if (chatId && namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
    const wholeMatch = namesStore.findIdByNameOrAlias(trimmed, chatId);
    if (wholeMatch && wholeMatch.entry?.name) {
      return [trimmed];
    }
  }
  return stats.splitPlayers(trimmed);
}

function resolveSenderToken({ sender = null, senderJid = null, chatId = null } = {}) {
  const cleanJid = stripInvisible(senderJid).replace(/:\d+@/, '@');
  const canon = cleanJid && namesStore?.resolveCanonicalId
    ? (namesStore.resolveCanonicalId(cleanJid) || cleanJid)
    : cleanJid;

  if (canon && stats.isExplicitWhatsAppRef(canon)) {
    return canon;
  }
  const cleanSender = stripInvisible(sender);
  return cleanSender || cleanJid || null;
}

function resolveH2hPlayer(rawToken, chatId = null, options = {}) {
  const clean = stripInvisible(rawToken);
  const mentionedJids = Array.isArray(options?.mentionedJids) ? options.mentionedJids : [];
  const isSelf = SELF_WORDS.has(clean.toLowerCase());
  const effectiveToken = isSelf
    ? (resolveSenderToken({ sender: options?.sender, senderJid: options?.senderJid, chatId }) || clean)
    : clean;

  if (!effectiveToken) return null;

  const isExplicitRef = stats.isExplicitWhatsAppRef(effectiveToken);
  let storageId = stats.resolvePlayerIdForStorage(effectiveToken, chatId, {
    mentionedJids,
    onlyIfUnambiguous: false
  });
  if (!storageId || (!stats.isExplicitWhatsAppRef(storageId) && isExplicitRef)) {
    storageId = isExplicitRef ? stats.normalizeWaRef(effectiveToken) : effectiveToken;
  }

  let matchedEntry = null;
  let matchedId = null;
  const lookup = namesStore.findIdByNameOrAlias(effectiveToken, chatId) ||
    (isExplicitRef ? namesStore.findIdByNameOrAlias(effectiveToken, null) : null) ||
    (stats.isExplicitWhatsAppRef(storageId) ? namesStore.findIdByNameOrAlias(storageId, null) : null);

  if (lookup) {
    matchedId = lookup.id;
    matchedEntry = lookup.entry || null;
  }

  const canonId = stats.isExplicitWhatsAppRef(storageId)
    ? stats.normalizeWaRef(namesStore.resolveCanonicalId(storageId) || storageId)
    : (matchedId ? stats.normalizeWaRef(namesStore.resolveCanonicalId(matchedId) || matchedId) : null);

  const pn = (canonId && namesStore.getPnByLid(canonId)) || matchedEntry?.pn ||
    (stats.isPnJid(effectiveToken) ? stats.normalizeWaRef(effectiveToken) : null);

  let displayName = null;
  const displayId = canonId || matchedId;
  if (displayId && typeof namesStore.getDisplayName === 'function') {
    const styled = namesStore.getDisplayName(displayId, chatId);
    if (styled && !stats.isExplicitWhatsAppRef(styled)) {
      displayName = styled;
    }
  }
  if (!displayName && matchedEntry?.name && !stats.isExplicitWhatsAppRef(matchedEntry.name)) {
    displayName = matchedEntry.name;
  } else if (!displayName && canonId) {
    displayName = stats.resolvePlayerDisplayName(canonId, chatId, !isExplicitRef ? effectiveToken : null);
  }
  if (!displayName || stats.isExplicitWhatsAppRef(displayName)) {
    displayName = isSelf && options?.sender && options.sender !== 'Someone'
      ? stripInvisible(options.sender)
      : (!isExplicitRef ? effectiveToken : stats.resolvePlayerDisplayName(effectiveToken, chatId));
  }

  const fullName = (matchedEntry?.fullName && !stats.isExplicitWhatsAppRef(matchedEntry.fullName))
    ? matchedEntry.fullName
    : displayName;

  const ids = new Set();
  for (const cand of [canonId, matchedId, pn, stats.isExplicitWhatsAppRef(storageId) ? storageId : null]) {
    if (!cand) continue;
    const norm = stats.normalizeWaRef(cand).toLowerCase();
    ids.add(norm);
    const resolved = namesStore.resolveCanonicalId(norm);
    if (resolved) ids.add(String(resolved).toLowerCase());
  }

  const nameKeys = new Set();
  for (const n of [displayName, !isExplicitRef ? effectiveToken : null]) {
    const k = ratings.keyFor(n);
    if (k) nameKeys.add(k);
  }

  let ratingVal = null;
  const ratingCandidates = [canonId, matchedId, pn, displayName, !isExplicitRef ? effectiveToken : null].filter(Boolean);
  for (const rc of ratingCandidates) {
    const r = ratings.getRating(rc, chatId);
    if (typeof r === 'number' && Number.isFinite(r) && !ratings.isPlaceholder(rc, chatId)) {
      ratingVal = r;
      break;
    }
  }
  if (ratingVal === null) {
    for (const rc of ratingCandidates) {
      const r = ratings.getRating(rc, chatId);
      if (typeof r === 'number' && Number.isFinite(r)) {
        ratingVal = r;
        break;
      }
    }
  }

  const avatarJids = [];
  for (const jid of [pn, canonId, matchedId]) {
    if (jid && (jid.endsWith('@s.whatsapp.net') || jid.endsWith('@lid')) && !avatarJids.includes(jid)) {
      avatarJids.push(jid);
    }
  }

  return {
    id: canonId || matchedId || null,
    pn: pn || null,
    name: displayName || 'Player',
    fullName: fullName || displayName || 'Player',
    initials: getInitials(fullName || displayName),
    rating: ratingVal,
    ids,
    nameKeys,
    avatarJids
  };
}

function parseH2hArguments(rawArgs, chatId = null, options = {}) {
  const raw = stripInvisible(rawArgs);
  const allTime = /(?:^|\s)(?:--all|-a)(?=\s|$)/i.test(raw);
  const cleaned = raw
    .replace(/(?:^|\s)(?:--all|-a)(?=\s|$)/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!cleaned) {
    return {
      error: 'Usage: `!h2h <player>` (compares you vs them) or `!h2h <player1> vs <player2>` (supports doubles like `!h2h A/B vs C/D`).'
    };
  }

  const vsMatch = cleaned.match(/^(.+?)\s+(?:vs\.?|versus|v\.)\s+(.+)$/i);
  let tokensA;
  let tokensB;

  if (vsMatch) {
    tokensA = parseH2hSideTokens(vsMatch[1], chatId);
    tokensB = parseH2hSideTokens(vsMatch[2], chatId);
  } else {
    const targetTokens = parseH2hSideTokens(cleaned, chatId);
    if (targetTokens.length !== 1) {
      return {
        error: 'Please separate sides with `vs`, e.g. `!h2h Alice vs Bob`, or pass a single player name to compare yourself against them (e.g. `!h2h Bob`).'
      };
    }
    const senderToken = resolveSenderToken({
      sender: options?.sender,
      senderJid: options?.senderJid,
      chatId
    });
    if (!senderToken) {
      return {
        error: 'Could not identify the message sender. Please specify both players: `!h2h <player1> vs <player2>`.'
      };
    }
    tokensA = [senderToken];
    tokensB = targetTokens;
  }

  if (tokensA.length === 0 || tokensB.length === 0) {
    return {
      error: 'Usage: `!h2h <player>` or `!h2h <player1> vs <player2>`.'
    };
  }
  if (tokensA.length !== tokensB.length || tokensA.length > 2) {
    return {
      error: `Head-to-head supports 1v1 or 2v2 comparisons — got ${tokensA.length} vs ${tokensB.length}.`
    };
  }

  const resolveOpts = {
    mentionedJids: options?.mentionedJids || [],
    sender: options?.sender || null,
    senderJid: options?.senderJid || null
  };
  const sideA = tokensA.map((t) => resolveH2hPlayer(t, chatId, resolveOpts)).filter(Boolean);
  const sideB = tokensB.map((t) => resolveH2hPlayer(t, chatId, resolveOpts)).filter(Boolean);

  if (sideA.length !== tokensA.length || sideB.length !== tokensB.length) {
    return { error: 'Could not resolve one or more players in that head-to-head query.' };
  }

  // Ensure no player appears on both sides
  for (const a of sideA) {
    for (const b of sideB) {
      const sameId = a.id && b.id && a.id.toLowerCase() === b.id.toLowerCase();
      const sameName = !a.id && !b.id && [...a.nameKeys].some((k) => b.nameKeys.has(k));
      if (sameId || sameName) {
        return {
          error: !vsMatch
            ? `You can't check head-to-head against yourself! Pass another player: \`!h2h <player>\`.`
            : `${a.name} appears on both sides. Please choose different players.`
        };
      }
    }
  }

  return {
    sideA,
    sideB,
    allTime,
    isDoubles: sideA.length === 2,
    usedSenderDefault: !vsMatch
  };
}

function playerMatchesRef(player, rawRef, matchChatId = null) {
  const clean = stripInvisible(rawRef);
  if (!clean) return false;

  if (stats.isExplicitWhatsAppRef(clean)) {
    const norm = stats.normalizeWaRef(clean).toLowerCase();
    const canon = (namesStore.resolveCanonicalId(norm) || norm).toLowerCase();
    const pn = (namesStore.getPnByLid(canon) || '').toLowerCase();
    if (player.ids.has(norm) || player.ids.has(canon) || (pn && player.ids.has(pn))) {
      return true;
    }
    if (player.ids.size === 0) {
      const disp = stats.resolvePlayerDisplayName(canon, matchChatId);
      const dispKey = ratings.keyFor(disp);
      if (dispKey && player.nameKeys.has(dispKey)) return true;
    }
    return false;
  }

  const lookup = namesStore.findIdByNameOrAlias(clean, matchChatId) ||
    (matchChatId ? namesStore.findIdByNameOrAlias(clean, null) : null);
  if (lookup && lookup.id) {
    const canon = stats.normalizeWaRef(namesStore.resolveCanonicalId(lookup.id) || lookup.id).toLowerCase();
    if (player.ids.has(canon)) return true;
    if (player.ids.size > 0) return false;
  }

  const refKey = ratings.keyFor(clean);
  return Boolean(refKey && player.nameKeys.has(refKey));
}

function sideMatchesMatchSide(sidePlayers, matchSideRefs, matchChatId) {
  if (!Array.isArray(sidePlayers) || !Array.isArray(matchSideRefs)) return false;
  if (sidePlayers.length === 2 && matchSideRefs.length !== 2) return false;
  if (matchSideRefs.length < sidePlayers.length) return false;

  const usedIdx = new Set();
  for (const p of sidePlayers) {
    let foundIdx = -1;
    for (let i = 0; i < matchSideRefs.length; i++) {
      if (usedIdx.has(i)) continue;
      if (playerMatchesRef(p, matchSideRefs[i], matchChatId)) {
        foundIdx = i;
        break;
      }
    }
    if (foundIdx === -1) return false;
    usedIdx.add(foundIdx);
  }
  return true;
}

function extractMatchSidesRefs(match) {
  const side1 = Array.isArray(match.winners) && match.winners.length > 0
    ? match.winners.map(stripInvisible).filter(Boolean)
    : stats.splitPlayers(match.winner);
  const side2 = Array.isArray(match.losers) && match.losers.length > 0
    ? match.losers.map(stripInvisible).filter(Boolean)
    : stats.splitPlayers(match.loser);
  return { side1, side2 };
}

function getMatchSets(match) {
  if (Array.isArray(match.sets) && match.sets.length > 0) {
    const valid = match.sets.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b));
    if (valid.length > 0) return valid;
  }
  if (typeof match.score === 'string' && match.score.trim()) {
    return parseSharedScoreSets(match.score);
  }
  return [];
}

function formatShortDate(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
      month: 'short',
      day: '2-digit'
    }).format(d);
  } catch (_) {
    return d.toISOString().slice(5, 10);
  }
}

function getSidePreMatchRating(match, refs, displayNames, chatId) {
  const changes = Array.isArray(match.ratingChanges) ? match.ratingChanges : [];
  if (changes.length === 0) return null;
  const vals = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    const disp = displayNames[i] || '';
    const normRef = stats.isExplicitWhatsAppRef(ref) ? stats.normalizeWaRef(ref).toLowerCase() : null;
    const rc = changes.find((c) => {
      if (normRef && c.id && stats.normalizeWaRef(c.id).toLowerCase() === normRef) return true;
      if (disp && c.name && ratings.keyFor(c.name) === ratings.keyFor(disp)) return true;
      return c.name && ratings.keyFor(c.name) === ratings.keyFor(ref);
    });
    if (rc && typeof rc.from === 'number' && Number.isFinite(rc.from)) {
      vals.push(rc.from);
    }
  }
  if (vals.length === 0) return null;
  return vals.reduce((s, v) => s + v, 0) / vals.length;
}

function computeH2hStats(sideA, sideB, chatId = null, options = {}) {
  const scopeChatId = options?.allTime ? null : (chatId && chatId.endsWith('@g.us') ? chatId : null);
  const rawMatches = Array.isArray(options?.matches)
    ? options.matches
    : stats.loadGroupScores(scopeChatId);

  const ordered = [...rawMatches]
    .filter((m) => m && typeof m === 'object')
    .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

  const isDoublesQuery = sideA.length === 2 && sideB.length === 2;
  let matchesA = 0;
  let matchesB = 0;
  let splits = 0;
  let setsA = 0;
  let setsB = 0;
  let gamesA = 0;
  let gamesB = 0;
  let tiebreaksA = 0;
  let tiebreaksB = 0;
  let tightA = 0;
  let tightB = 0;
  let bagelsA = 0;
  let bagelsB = 0;
  let breadsticksA = 0;
  let breadsticksB = 0;

  let partnerMatchesW = 0;
  let partnerMatchesL = 0;
  let partnerMatchesSplit = 0;
  let partnerSetsW = 0;
  let partnerSetsL = 0;

  let streakSide = null;
  let streakCount = 0;
  const meetings = [];

  for (const m of ordered) {
    const mChatId = m.chatId || scopeChatId || null;
    const { side1, side2 } = extractMatchSidesRefs(m);
    if (side1.length === 0 || side2.length === 0) continue;

    const aIn1 = sideMatchesMatchSide(sideA, side1, mChatId);
    const bIn2 = sideMatchesMatchSide(sideB, side2, mChatId);
    const aIn2 = sideMatchesMatchSide(sideA, side2, mChatId);
    const bIn1 = sideMatchesMatchSide(sideB, side1, mChatId);

    // 1. Opponents match
    if ((aIn1 && bIn2) || (aIn2 && bIn1)) {
      const aIsSide1 = aIn1 && bIn2;
      const rawSets = getMatchSets(m);
      const orientedSets = rawSets.map(([s1, s2]) => (aIsSide1 ? [s1, s2] : [s2, s1]));

      let mSetsA = 0;
      let mSetsB = 0;
      let mGamesA = 0;
      let mGamesB = 0;
      let hasTiebreak = false;
      let hasBagel = false;

      if (orientedSets.length === 0) {
        if (aIsSide1) {
          mSetsA = 1;
          setsA += 1;
        } else {
          mSetsB = 1;
          setsB += 1;
        }
      } else {
        for (let i = 0; i < orientedSets.length; i++) {
          const [gA, gB] = orientedSets[i];
          gamesA += gA;
          gamesB += gB;
          mGamesA += gA;
          mGamesB += gB;

          const setWin = stats.evaluateSetWinner(gA, gB);
          if (!setWin) continue;

          if (setWin === 'A') {
            setsA += 1;
            mSetsA += 1;
          } else {
            setsB += 1;
            mSetsB += 1;
          }

          const isSuperTb = orientedSets.length >= 3 && i === orientedSets.length - 1 && Math.max(gA, gB) >= 10;
          const isTb = (gA === 7 && gB === 6) || (gA === 6 && gB === 7) || isSuperTb;
          if (isTb) {
            hasTiebreak = true;
            if (setWin === 'A') tiebreaksA += 1;
            else tiebreaksB += 1;
          }

          if (Math.abs(gA - gB) <= 2) {
            if (setWin === 'A') tightA += 1;
            else tightB += 1;
          }

          if (setWin === 'A' && gA >= 6 && gB === 0) {
            bagelsA += 1;
            hasBagel = true;
          } else if (setWin === 'B' && gB >= 6 && gA === 0) {
            bagelsB += 1;
            hasBagel = true;
          } else if (setWin === 'A' && gA >= 6 && gB === 1) {
            breadsticksA += 1;
          } else if (setWin === 'B' && gB >= 6 && gA === 1) {
            breadsticksB += 1;
          }
        }
      }

      let outcome = 'split';
      if (mSetsA > mSetsB || (mSetsA === mSetsB && mGamesA > mGamesB)) {
        outcome = 'A';
        matchesA += 1;
      } else if (mSetsB > mSetsA || (mSetsA === mSetsB && mGamesB > mGamesA)) {
        outcome = 'B';
        matchesB += 1;
      } else {
        splits += 1;
      }

      if (outcome === 'A' || outcome === 'B') {
        if (streakSide === outcome) {
          streakCount += 1;
        } else {
          streakSide = outcome;
          streakCount = 1;
        }
      } else {
        streakSide = null;
        streakCount = 0;
      }

      const dispSides = stats.resolveMatchDisplaySides(m, mChatId);
      const sideADisp = aIsSide1 ? dispSides.winners : dispSides.losers;
      const sideBDisp = aIsSide1 ? dispSides.losers : dispSides.winners;
      const sideARefs = aIsSide1 ? side1 : side2;
      const sideBRefs = aIsSide1 ? side2 : side1;

      const preRatingA = getSidePreMatchRating(m, sideARefs, sideADisp, mChatId);
      const preRatingB = getSidePreMatchRating(m, sideBRefs, sideBDisp, mChatId);
      const isUpset = Boolean(
        preRatingA !== null &&
        preRatingB !== null &&
        ((outcome === 'A' && preRatingB - preRatingA >= 0.05) ||
          (outcome === 'B' && preRatingA - preRatingB >= 0.05))
      );

      let tag = '';
      if (isUpset) tag = 'UPSET';
      else if (hasBagel) tag = 'BAGEL';
      else if (hasTiebreak) tag = 'CLUTCH';

      const winnerFirst = outcome === 'B';
      const displayTeams = winnerFirst
        ? `${sideBDisp.join(' & ')} vs ${sideADisp.join(' & ')}`
        : `${sideADisp.join(' & ')} vs ${sideBDisp.join(' & ')}`;
      const displaySets = orientedSets.length > 0
        ? orientedSets
            .map(([a, b]) => (winnerFirst ? `${b}-${a}` : `${a}-${b}`))
            .join(', ')
        : (m.score || '6-3');

      meetings.push({
        id: m.id,
        date: m.date,
        dateLabel: formatShortDate(m.date),
        mode: Math.max(side1.length, side2.length) >= 2 ? 'Doubles' : 'Singles',
        teams: displayTeams,
        score: displaySets,
        winner: outcome,
        tag
      });
      continue;
    }

    // 2. Partner match (only meaningful in 1v1 queries)
    if (!isDoublesQuery) {
      const aIn1P = playerMatchesRef(sideA[0], side1[0], mChatId) || (side1[1] && playerMatchesRef(sideA[0], side1[1], mChatId));
      const bIn1P = playerMatchesRef(sideB[0], side1[0], mChatId) || (side1[1] && playerMatchesRef(sideB[0], side1[1], mChatId));
      const aIn2P = playerMatchesRef(sideA[0], side2[0], mChatId) || (side2[1] && playerMatchesRef(sideA[0], side2[1], mChatId));
      const bIn2P = playerMatchesRef(sideB[0], side2[0], mChatId) || (side2[1] && playerMatchesRef(sideB[0], side2[1], mChatId));

      const togetherOn1 = aIn1P && bIn1P;
      const togetherOn2 = aIn2P && bIn2P;

      if (togetherOn1 || togetherOn2) {
        const rawSets = getMatchSets(m);
        let pSetsW = 0;
        let pSetsL = 0;
        let pGamesW = 0;
        let pGamesL = 0;

        if (rawSets.length === 0) {
          if (togetherOn1) pSetsW = 1;
          else pSetsL = 1;
        } else {
          for (const [s1, s2] of rawSets) {
            const gMy = togetherOn1 ? s1 : s2;
            const gOpp = togetherOn1 ? s2 : s1;
            pGamesW += gMy;
            pGamesL += gOpp;
            const w = stats.evaluateSetWinner(gMy, gOpp);
            if (w === 'A') pSetsW += 1;
            else if (w === 'B') pSetsL += 1;
          }
        }

        partnerSetsW += pSetsW;
        partnerSetsL += pSetsL;
        if (pSetsW > pSetsL || (pSetsW === pSetsL && pGamesW > pGamesL)) partnerMatchesW += 1;
        else if (pSetsL > pSetsW || (pSetsW === pSetsL && pGamesL > pGamesW)) partnerMatchesL += 1;
        else partnerMatchesSplit += 1;
      }
    }
  }

  return {
    isDoubles: isDoublesQuery,
    totalMatches: matchesA + matchesB + splits,
    matchesA,
    matchesB,
    splits,
    setsA,
    setsB,
    gamesA,
    gamesB,
    tiebreaksA,
    tiebreaksB,
    tightA,
    tightB,
    bagelsA,
    bagelsB,
    breadsticksA,
    breadsticksB,
    partnerMatchesW,
    partnerMatchesL,
    partnerMatchesSplit,
    partnerSetsW,
    partnerSetsL,
    streakSide,
    streakCount,
    recentMeetings: meetings.slice(-4).reverse()
  };
}

async function fetchSingleAvatarDataUri(sock, candidateJids = []) {
  if (!sock || typeof sock.profilePictureUrl !== 'function' || candidateJids.length === 0) {
    return null;
  }
  const now = Date.now();

  for (const jid of candidateJids) {
    const cached = avatarCache.get(jid);
    if (cached) {
      const ttl = cached.dataUri ? AVATAR_CACHE_HIT_TTL_MS : AVATAR_CACHE_MISS_TTL_MS;
      if (now - cached.fetchedAt < ttl) {
        if (cached.dataUri) return cached.dataUri;
        continue;
      }
    }

    for (const quality of ['image', 'preview']) {
      try {
        const picUrl = await sock.profilePictureUrl(jid, quality, 2500);
        if (!picUrl || typeof picUrl !== 'string') continue;

        const resp = await fetch(picUrl, { signal: AbortSignal.timeout(3000) });
        if (!resp.ok) continue;
        const arr = await resp.arrayBuffer();
        const buf = Buffer.from(arr);
        if (buf.length === 0) continue;

        const contentTypeHeader = resp.headers?.get?.('content-type') || 'image/jpeg';
        const mime = contentTypeHeader.split(';')[0].trim() || 'image/jpeg';
        const dataUri = `data:${mime};base64,${buf.toString('base64')}`;
        avatarCache.set(jid, { dataUri, fetchedAt: now });
        return dataUri;
      } catch (_) {
        // Privacy hidden / not found / network timeout — try next quality/JID
      }
    }

    avatarCache.set(jid, { dataUri: null, fetchedAt: now });
  }
  return null;
}

async function fetchAvatarsForPlayers(sock, players = []) {
  await Promise.all(
    players.map(async (p) => {
      p.avatarDataUri = await fetchSingleAvatarDataUri(sock, p.avatarJids || []);
    })
  );
}

function renderSideAvatarSvg(players, centerX, centerY, accentColor, fallbackGradId, clipPrefix) {
  if (players.length === 1) {
    const p = players[0];
    const r = 74;
    const clipId = `${clipPrefix}_0`;
    const inner = p.avatarDataUri
      ? `<image href="${escapeXml(p.avatarDataUri)}" x="${centerX - r}" y="${centerY - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
      : `<circle cx="${centerX}" cy="${centerY}" r="${r}" fill="url(#${fallbackGradId})"/>
         <text x="${centerX}" y="${centerY + 18}" text-anchor="middle" fill="#f8fafc" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="50" font-weight="800" letter-spacing="2">${escapeXml(p.initials)}</text>`;

    return {
      defs: `<clipPath id="${clipId}"><circle cx="${centerX}" cy="${centerY}" r="${r}"/></clipPath>`,
      svg: `
        <circle cx="${centerX}" cy="${centerY}" r="${r + 6}" fill="none" stroke="${accentColor}" stroke-width="4"/>
        ${inner}
      `
    };
  }

  // Doubles: overlapping twin avatars
  const r = 52;
  const offsets = [-38, 38];
  const defs = [];
  const pieces = [];

  for (let i = 0; i < 2; i++) {
    const p = players[i];
    const cx = centerX + offsets[i];
    const cy = centerY;
    const clipId = `${clipPrefix}_${i}`;
    defs.push(`<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`);
    const inner = p.avatarDataUri
      ? `<image href="${escapeXml(p.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
      : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${fallbackGradId})"/>
         <text x="${cx}" y="${cy + 13}" text-anchor="middle" fill="#f8fafc" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="34" font-weight="800" letter-spacing="1">${escapeXml(p.initials)}</text>`;

    pieces.push(`
      <circle cx="${cx}" cy="${cy}" r="${r + 6}" fill="#141e33"/>
      <circle cx="${cx}" cy="${cy}" r="${r + 4}" fill="none" stroke="${accentColor}" stroke-width="3.5"/>
      ${inner}
    `);
  }

  return { defs: defs.join(''), svg: pieces.join('') };
}

function renderH2hInfographic({ sideA, sideB, summary, groupLabel = null, queryCommand = '!h2h' }, options = {}) {
  const W = 1200;
  const padX = 44;
  const innerW = W - padX * 2;
  const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';

  const recent = summary.recentMeetings || [];
  const listTop = 636;
  const rowH = 56;
  const rowGap = 10;
  const listHeight = recent.length > 0 ? recent.length * rowH + (recent.length - 1) * rowGap : 96;
  const footerLineY = listTop + listHeight + 22;
  const H = footerLineY + 52;

  const sideALabel = sideA.map((p) => p.name).join(' & ');
  const sideBLabel = sideB.map((p) => p.name).join(' & ');
  const titleRaw = `${sideALabel} vs ${sideBLabel} — Head to Head`;
  const titleText = truncateText(titleRaw, 46);
  const titleFontSize = titleText.length > 38 ? 30 : (titleText.length > 30 ? 34 : 38);

  const scopeDesc = groupLabel
    ? `${groupLabel} • ${summary.totalMatches} Recorded Match${summary.totalMatches === 1 ? '' : 'es'}`
    : `All Retained Matches • ${summary.totalMatches} Match${summary.totalMatches === 1 ? '' : 'es'}`;

  let streakPill = {
    text: 'NO MATCHES YET',
    bg: '#1e293b',
    border: '#475569',
    color: '#cbd5e1'
  };
  if (summary.streakSide === 'A' && summary.streakCount > 0) {
    streakPill = {
      text: `STREAK: ${truncateText(sideALabel, 12).toUpperCase()} W${summary.streakCount}`,
      bg: '#052e16',
      border: '#16a34a',
      color: '#34d399'
    };
  } else if (summary.streakSide === 'B' && summary.streakCount > 0) {
    streakPill = {
      text: `STREAK: ${truncateText(sideBLabel, 12).toUpperCase()} W${summary.streakCount}`,
      bg: '#082f49',
      border: '#0284c7',
      color: '#7dd3fc'
    };
  } else if (summary.totalMatches > 0) {
    streakPill = {
      text: 'EVEN RIVALRY',
      bg: '#451a03',
      border: '#d97706',
      color: '#fbbf24'
    };
  }

  const avatarA = renderSideAvatarSvg(sideA, 210, 272, '#10b981', 'avatarFallbackA', 'clipA');
  const avatarB = renderSideAvatarSvg(sideB, W - 210, 272, '#38bdf8', 'avatarFallbackB', 'clipB');

  const avgRatingA = (() => {
    const rs = sideA.map((p) => p.rating).filter((r) => typeof r === 'number' && Number.isFinite(r));
    return rs.length ? ratings.formatRating(rs.reduce((s, v) => s + v, 0) / rs.length) : null;
  })();
  const avgRatingB = (() => {
    const rs = sideB.map((p) => p.rating).filter((r) => typeof r === 'number' && Number.isFinite(r));
    return rs.length ? ratings.formatRating(rs.reduce((s, v) => s + v, 0) / rs.length) : null;
  })();

  const decidedMatches = summary.matchesA + summary.matchesB;
  const pctA = decidedMatches > 0 ? Math.round((summary.matchesA / decidedMatches) * 100) : 50;
  const pctB = decidedMatches > 0 ? 100 - pctA : 50;
  const barWidth = 420;
  const barStartX = W / 2 - barWidth / 2;
  const barAWidth = decidedMatches > 0 ? Math.round((summary.matchesA / decidedMatches) * (barWidth - 8)) : 0;
  const barBWidth = decidedMatches > 0 ? (barWidth - 8) - barAWidth : 0;

  const gameDiff = summary.gamesA - summary.gamesB;
  const gameDiffStr = gameDiff > 0 ? `+${gameDiff}` : String(gameDiff);
  const splitNote = summary.splits > 0 ? ` • ${summary.splits} split` : '';

  const tbTotal = summary.tiebreaksA + summary.tiebreaksB;
  const tbSub = tbTotal > 0
    ? `${Math.round((summary.tiebreaksA / tbTotal) * 100)}% ${truncateText(sideALabel, 10)} in TBs`
    : 'No tiebreaks played';

  const tightSub = summary.tightA > summary.tightB
    ? `${truncateText(sideALabel, 12)} leads tight sets`
    : (summary.tightB > summary.tightA
      ? `${truncateText(sideBLabel, 12)} leads tight sets`
      : (summary.tightA + summary.tightB > 0 ? 'Even in tight sets' : 'No close sets yet'));

  const fourthTile = summary.isDoubles
    ? {
        title: 'GAMES MARGIN',
        val: gameDiffStr,
        sub: summary.totalMatches > 0
          ? `${(gameDiff / summary.totalMatches).toFixed(1)} avg games/match`
          : 'No doubles meetings yet',
        color: '#7dd3fc'
      }
    : (() => {
        const pTotal = summary.partnerMatchesW + summary.partnerMatchesL;
        const pPct = pTotal > 0 ? Math.round((summary.partnerMatchesW / pTotal) * 100) : 0;
        const pSplit = summary.partnerMatchesSplit > 0 ? ` (${summary.partnerMatchesSplit} split)` : '';
        return {
          title: 'AS PARTNERS',
          val: `${summary.partnerMatchesW} – ${summary.partnerMatchesL}`,
          sub: (pTotal + summary.partnerMatchesSplit) > 0
            ? `${pPct}% win rate together${pSplit}`
            : 'Never teamed up yet',
          color: '#7dd3fc'
        };
      })();

  const tiles = [
    { title: 'TIEBREAKS', val: `${summary.tiebreaksA} – ${summary.tiebreaksB}`, sub: tbSub, color: '#fbbf24' },
    { title: 'CLOSE SETS (≤2G)', val: `${summary.tightA} – ${summary.tightB}`, sub: tightSub, color: '#34d399' },
    {
      title: 'BAGELS / BREADSTICKS',
      val: `${summary.bagelsA} / ${summary.breadsticksA}`,
      sub: `vs ${summary.bagelsB} / ${summary.breadsticksB} against`,
      color: '#f472b6'
    },
    fourthTile
  ];

  const tilesSvg = tiles.map((card, i) => {
    const gap = 16;
    const cardW = (innerW - gap * 3) / 4;
    const cx = padX + i * (cardW + gap);
    const cy = 452;
    return `
      <rect x="${cx}" y="${cy}" width="${cardW}" height="122" rx="18" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.3"/>
      <text x="${cx + 20}" y="${cy + 34}" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.6">${escapeXml(card.title)}</text>
      <text x="${cx + 20}" y="${cy + 78}" fill="${card.color}" font-family="${FONT}" font-size="34" font-weight="800">${escapeXml(card.val)}</text>
      <text x="${cx + 20}" y="${cy + 104}" fill="#cbd5e1" font-family="${FONT}" font-size="15" font-weight="600">${escapeXml(truncateText(card.sub, 28))}</text>
    `;
  }).join('');

  const rowsSvg = recent.length > 0
    ? recent.map((m, idx) => {
        const ry = listTop + idx * (rowH + rowGap);
        const isA = m.winner === 'A';
        const isSplit = m.winner === 'split';
        const accent = isSplit ? '#f59e0b' : (isA ? '#10b981' : '#38bdf8');
        const badgeBg = isSplit ? '#451a03' : (isA ? '#052e16' : '#082f49');
        const badgeBorder = isSplit ? '#d97706' : (isA ? '#16a34a' : '#0284c7');
        const badgeText = isSplit ? '#fbbf24' : (isA ? '#34d399' : '#7dd3fc');
        const winLabel = isSplit
          ? 'SPLIT'
          : `${truncateText(isA ? sideALabel : sideBLabel, 9).toUpperCase()} W`;

        const tagPill = m.tag
          ? `<rect x="${W - padX - 244}" y="${ry + 15}" width="84" height="26" rx="13" fill="rgba(245, 158, 11, 0.16)" stroke="rgba(245, 158, 11, 0.45)" stroke-width="1"/>
             <text x="${W - padX - 202}" y="${ry + 33}" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="13" font-weight="800">${escapeXml(m.tag)}</text>`
          : '';
        const scoreRightX = m.tag ? W - padX - 262 : W - padX - 166;
        const maxTeamsLen = m.tag ? 34 : 42;

        return `
          <rect x="${padX}" y="${ry}" width="${innerW}" height="${rowH}" rx="14" fill="#172033" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
          <rect x="${padX}" y="${ry + 11}" width="5" height="34" rx="2.5" fill="${accent}"/>
          <text x="${padX + 22}" y="${ry + 34}" fill="#94a3b8" font-family="${FONT}" font-size="17" font-weight="700">${escapeXml(m.dateLabel || 'Match')}</text>
          <rect x="${padX + 98}" y="${ry + 15}" width="84" height="26" rx="8" fill="#0f172a" stroke="rgba(148,163,184,0.2)" stroke-width="1"/>
          <text x="${padX + 140}" y="${ry + 33}" text-anchor="middle" fill="#cbd5e1" font-family="${FONT}" font-size="14" font-weight="700">${escapeXml(m.mode)}</text>
          <text x="${padX + 202}" y="${ry + 35}" fill="#f8fafc" font-family="${FONT}" font-size="19" font-weight="600">${escapeXml(truncateText(m.teams, maxTeamsLen))}</text>
          ${tagPill}
          <text x="${scoreRightX}" y="${ry + 35}" text-anchor="end" fill="#e2e8f0" font-family="${FONT}" font-size="20" font-weight="800">${escapeXml(truncateText(m.score, 22))}</text>
          <rect x="${W - padX - 148}" y="${ry + 13}" width="128" height="30" rx="15" fill="${badgeBg}" stroke="${badgeBorder}" stroke-width="1.3"/>
          <text x="${W - padX - 84}" y="${ry + 33}" text-anchor="middle" fill="${badgeText}" font-family="${FONT}" font-size="13" font-weight="800">${escapeXml(winLabel)}</text>
        `;
      }).join('')
    : `
      <rect x="${padX}" y="${listTop}" width="${innerW}" height="${listHeight}" rx="16" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
      <text x="${W / 2}" y="${listTop + 56}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="21" font-weight="700">No head-to-head matches recorded yet between ${escapeXml(truncateText(sideALabel, 18))} &amp; ${escapeXml(truncateText(sideBLabel, 18))}</text>
    `;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
    <linearGradient id="heroCard" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#141e33"/>
      <stop offset="100%" stop-color="#172033"/>
    </linearGradient>
    <linearGradient id="avatarFallbackA" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#059669"/>
      <stop offset="100%" stop-color="#0f766e"/>
    </linearGradient>
    <linearGradient id="avatarFallbackB" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0369a1"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    ${avatarA.defs}
    ${avatarB.defs}
  </defs>

  <rect width="${W}" height="${H}" rx="28" fill="url(#bg)"/>

  <rect x="${padX}" y="34" width="214" height="30" rx="15" fill="rgba(16, 185, 129, 0.14)" stroke="rgba(16, 185, 129, 0.4)" stroke-width="1.2"/>
  <text x="${padX + 107}" y="54" text-anchor="middle" fill="#6ee7b7" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.8">TENBOT RIVALRY CARD</text>

  <text x="${padX}" y="106" fill="#f8fafc" font-family="${FONT}" font-size="${titleFontSize}" font-weight="800">${escapeXml(titleText)}</text>
  <text x="${padX}" y="138" fill="#94a3b8" font-family="${FONT}" font-size="20" font-weight="600">${escapeXml(scopeDesc)}</text>

  <rect x="${W - padX - 280}" y="48" width="280" height="54" rx="27" fill="${streakPill.bg}" stroke="${streakPill.border}" stroke-width="1.8"/>
  <text x="${W - padX - 140}" y="82" text-anchor="middle" fill="${streakPill.color}" font-family="${FONT}" font-size="18" font-weight="800" letter-spacing="0.4">${escapeXml(streakPill.text)}</text>

  <rect x="${padX}" y="164" width="${innerW}" height="264" rx="22" fill="url(#heroCard)" stroke="rgba(148,163,184,0.2)" stroke-width="1.5"/>

  ${avatarA.svg}
  <text x="210" y="380" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="${sideALabel.length > 16 ? 21 : 25}" font-weight="800">${escapeXml(truncateText(sideALabel, 22))}</text>
  ${avgRatingA ? `
    <rect x="144" y="391" width="132" height="24" rx="12" fill="rgba(16, 185, 129, 0.16)" stroke="rgba(16, 185, 129, 0.45)" stroke-width="1"/>
    <text x="210" y="408" text-anchor="middle" fill="#6ee7b7" font-family="${FONT}" font-size="14" font-weight="800">${escapeXml(`${sideA.length > 1 ? 'AVG ' : 'NTRP '}${avgRatingA}`)}</text>
  ` : ''}

  ${avatarB.svg}
  <text x="${W - 210}" y="380" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="${sideBLabel.length > 16 ? 21 : 25}" font-weight="800">${escapeXml(truncateText(sideBLabel, 22))}</text>
  ${avgRatingB ? `
    <rect x="${W - 276}" y="391" width="132" height="24" rx="12" fill="rgba(56, 189, 248, 0.16)" stroke="rgba(56, 189, 248, 0.45)" stroke-width="1"/>
    <text x="${W - 210}" y="408" text-anchor="middle" fill="#7dd3fc" font-family="${FONT}" font-size="14" font-weight="800">${escapeXml(`${sideB.length > 1 ? 'AVG ' : 'NTRP '}${avgRatingB}`)}</text>
  ` : ''}

  <text x="${W / 2}" y="220" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="17" font-weight="700" letter-spacing="1.4">HEAD-TO-HEAD MATCHES</text>
  <text x="${W / 2 - 58}" y="302" text-anchor="end" fill="#34d399" font-family="${FONT}" font-size="78" font-weight="800">${summary.matchesA}</text>
  <text x="${W / 2}" y="294" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="52" font-weight="700">-</text>
  <text x="${W / 2 + 58}" y="302" text-anchor="start" fill="#7dd3fc" font-family="${FONT}" font-size="78" font-weight="800">${summary.matchesB}</text>

  <text x="${barStartX}" y="342" text-anchor="start" fill="#6ee7b7" font-family="${FONT}" font-size="17" font-weight="800">${decidedMatches > 0 ? `${pctA}% WIN` : '—'}</text>
  <text x="${barStartX + barWidth}" y="342" text-anchor="end" fill="#7dd3fc" font-family="${FONT}" font-size="17" font-weight="800">${decidedMatches > 0 ? `${pctB}% WIN` : '—'}</text>
  <rect x="${barStartX}" y="352" width="${barWidth}" height="14" rx="7" fill="#1e293b"/>
  ${barAWidth > 0 ? `<rect x="${barStartX}" y="352" width="${barAWidth}" height="14" rx="7" fill="#10b981"/>` : ''}
  ${barBWidth > 0 ? `<rect x="${barStartX + barWidth - barBWidth}" y="352" width="${barBWidth}" height="14" rx="7" fill="#38bdf8"/>` : ''}

  <text x="${W / 2}" y="402" text-anchor="middle" fill="#cbd5e1" font-family="${FONT}" font-size="19" font-weight="700">${escapeXml(`Sets: ${summary.setsA} – ${summary.setsB}   •   Games: ${summary.gamesA} – ${summary.gamesB} (${gameDiffStr})${splitNote}`)}</text>

  ${tilesSvg}

  <text x="${padX}" y="616" fill="#e2e8f0" font-family="${FONT}" font-size="22" font-weight="800">RECENT MEETINGS</text>
  <text x="${W - padX}" y="616" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="16" font-weight="600">${recent.length > 0 ? `Latest ${recent.length} of ${summary.totalMatches} match${summary.totalMatches === 1 ? '' : 'es'}` : 'Recorded match history'}</text>
  ${rowsSvg}

  <line x1="${padX}" y1="${footerLineY}" x2="${W - padX}" y2="${footerLineY}" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
  <text x="${padX}" y="${footerLineY + 30}" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">Includes singles &amp; doubles results from retained group scores</text>
  <text x="${W - padX}" y="${footerLineY + 30}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 36)}`)}</text>
</svg>`;

  if (options.returnSvg) {
    return { svg, buffer: null };
  }

  const fontFiles = Array.isArray(options.fontFiles) ? options.fontFiles : BUNDLED_FONT_FILES;
  const hasBundledFonts = fontFiles.length > 0;
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: options.outputWidth || 1200
    },
    font: {
      loadSystemFonts: options.loadSystemFonts ?? !hasBundledFonts,
      fontFiles,
      defaultFontFamily: hasBundledFonts ? 'Inter' : undefined,
      sansSerifFamily: hasBundledFonts ? 'Inter' : undefined
    }
  });
  return {
    svg,
    buffer: Buffer.from(resvg.render().asPng())
  };
}

function formatH2hTextSummary({ sideA, sideB, summary }) {
  const sideALabel = sideA.map((p) => p.name).join(' & ');
  const sideBLabel = sideB.map((p) => p.name).join(' & ');
  const gameDiff = summary.gamesA - summary.gamesB;
  const gameDiffStr = gameDiff > 0 ? `+${gameDiff}` : String(gameDiff);
  const parts = [
    `${sideALabel} vs ${sideBLabel}: ${summary.matchesA}-${summary.matchesB}${summary.splits > 0 ? ` (${summary.splits} split)` : ''} matches`,
    `${summary.setsA}-${summary.setsB} sets`,
    `${summary.gamesA}-${summary.gamesB} games (${gameDiffStr})`
  ];
  if (summary.streakSide && summary.streakCount > 0) {
    const streakHolder = summary.streakSide === 'A' ? sideALabel : sideBLabel;
    parts.push(`Streak: ${streakHolder} W${summary.streakCount}`);
  }
  if (!summary.isDoubles && (summary.partnerMatchesW + summary.partnerMatchesL + summary.partnerMatchesSplit) > 0) {
    parts.push(`As partners: ${summary.partnerMatchesW}-${summary.partnerMatchesL}`);
  }
  return parts.join(', ');
}

async function handleH2hCommand({ sock = null, chatId = null, senderJid = null, sender = null, rawArgs = '', mentionedJids = [], allTime = false } = {}) {
  const parsed = parseH2hArguments(rawArgs, chatId, { senderJid, sender, mentionedJids });
  if (parsed.error) {
    return { text: parsed.error, error: parsed.error };
  }

  const effectiveAllTime = Boolean(allTime || parsed.allTime);
  const summary = computeH2hStats(parsed.sideA, parsed.sideB, chatId, { allTime: effectiveAllTime });

  await fetchAvatarsForPlayers(sock, [...parsed.sideA, ...parsed.sideB]);

  const groupCfg = !effectiveAllTime && chatId && chatId.endsWith('@g.us')
    ? groupsConfig.getGroupConfig(chatId)
    : null;
  const groupLabel = groupCfg?.name || null;

  const sideALabel = parsed.sideA.map((p) => p.name).join(' & ');
  const sideBLabel = parsed.sideB.map((p) => p.name).join(' & ');
  const { buffer } = renderH2hInfographic({
    sideA: parsed.sideA,
    sideB: parsed.sideB,
    summary,
    groupLabel,
    queryCommand: `!h2h ${sideALabel} vs ${sideBLabel}`
  });

  return {
    image: buffer,
    summary,
    sideA: parsed.sideA,
    sideB: parsed.sideB,
    summaryText: formatH2hTextSummary({ sideA: parsed.sideA, sideB: parsed.sideB, summary })
  };
}

function clearAvatarCache() {
  avatarCache.clear();
}

module.exports = {
  parseH2hArguments,
  resolveH2hPlayer,
  resolveSenderToken,
  computeH2hStats,
  renderH2hInfographic,
  fetchSingleAvatarDataUri,
  fetchAvatarsForPlayers,
  handleH2hCommand,
  formatH2hTextSummary,
  playerMatchesRef,
  extractMatchSidesRefs,
  getMatchSets,
  formatShortDate,
  getSidePreMatchRating,
  stripInvisible,
  escapeXml,
  truncateText,
  BUNDLED_FONT_FILES,
  SELF_WORDS,
  getInitials,
  clearAvatarCache
};
