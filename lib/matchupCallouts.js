/**
 * Matchup Odds & Post-Match Streak / Upset Callouts
 * -------------------------------------------------
 * - Pre-match win probability odds from Elo formula (ELO_SENSITIVITY = 1.5,
 *   matching lib/stats.js) for lineup announcements and `!odds`.
 * - Post-match hot win streaks, streak-snapped callouts, and upset / Giant
 *   Killer underdog callouts for score reporting (`!score`, freeform, tools).
 */

const ratings = require('./ratings');
const stats = require('./stats');
const namesStore = require('./names');
const h2h = require('./h2h');
const { parseSets: parseSharedScoreSets } = require('./scoreReport');

const ELO_SENSITIVITY = 1.5;
const INVISIBLE_FORMAT_CHARS_RE = stats.INVISIBLE_FORMAT_CHARS_RE || /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function stripInvisible(str) {
  return String(str || '').replace(INVISIBLE_FORMAT_CHARS_RE, '').trim();
}

function roundTwo(val) {
  return Math.round(val * 100) / 100;
}

function namesOf(team) {
  if (!Array.isArray(team)) return '';
  return team
    .map((p) => (typeof p === 'string' ? p : (p?.name || p?.id || String(p))))
    .filter(Boolean)
    .join(' & ');
}

function resolveLookupRating(player, ratingMap = null, chatId = null) {
  const defaultRating = ratings.getDefaultRating(null, chatId);
  if (player && typeof player === 'object' && typeof player.rating === 'number' && Number.isFinite(player.rating)) {
    return { rating: player.rating, isExplicit: true };
  }

  const rawId = typeof player === 'string' ? player : (player?.id ?? null);
  const rawName = typeof player === 'string' ? player : (player?.name ?? rawId);

  const candidates = [];
  for (const cand of [rawId, rawName]) {
    const clean = stripInvisible(cand);
    if (!clean) continue;
    if (!candidates.includes(clean)) candidates.push(clean);
    const key = ratings.keyFor(clean);
    if (key && !candidates.includes(key)) candidates.push(key);
    if (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(clean)) {
      const canon = namesStore.resolveCanonicalId(clean);
      if (canon && !candidates.includes(canon)) candidates.push(canon);
    } else if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
      const match = namesStore.findIdByNameOrAlias(clean, chatId);
      if (match?.id) {
        if (!candidates.includes(match.id)) candidates.push(match.id);
        const canon = namesStore.resolveCanonicalId(match.id);
        if (canon && !candidates.includes(canon)) candidates.push(canon);
      }
    }
  }

  if (ratingMap instanceof Map) {
    for (const c of candidates) {
      if (ratingMap.has(c)) {
        const val = ratingMap.get(c);
        if (typeof val === 'number' && Number.isFinite(val)) {
          return { rating: val, isExplicit: true };
        }
      }
    }
  } else if (ratingMap && typeof ratingMap === 'object') {
    for (const c of candidates) {
      const val = ratingMap[c];
      if (typeof val === 'number' && Number.isFinite(val)) {
        return { rating: val, isExplicit: true };
      }
    }
  }

  for (const c of candidates) {
    const r = ratings.getRating(c, null, chatId);
    if (typeof r === 'number' && Number.isFinite(r)) {
      const isPlaceholder = typeof ratings.isPlaceholder === 'function' ? ratings.isPlaceholder(c, chatId) : false;
      if (!isPlaceholder) {
        return { rating: r, isExplicit: true };
      }
    }
  }

  return { rating: defaultRating, isExplicit: false };
}

/**
 * Computes expected win probability between Team A and Team B using the
 * same Elo sensitivity curve (ELO_SENSITIVITY = 1.5, doubles-equivalent 2x avg)
 * used by the Elo leaderboard in lib/stats.js.
 */
function computeMatchupOdds(teamA, teamB, options = {}) {
  const sideA = Array.isArray(teamA) ? teamA.filter(Boolean) : [];
  const sideB = Array.isArray(teamB) ? teamB.filter(Boolean) : [];
  const ratingMap = options?.ratingMap || null;
  const chatId = options?.chatId || null;
  const defaultRating = ratings.getDefaultRating(null, chatId);

  let anyExplicit = false;
  const sumTeam = (side) => {
    if (side.length === 0) return defaultRating * 2;
    let total = 0;
    for (const p of side) {
      const res = resolveLookupRating(p, ratingMap, chatId);
      if (res.isExplicit) anyExplicit = true;
      total += res.rating;
    }
    return roundTwo((total / side.length) * 2);
  };

  const teamARating = sumTeam(sideA);
  const teamBRating = sumTeam(sideB);
  const ratingGap = roundTwo(teamARating - teamBRating);

  const probA = 1 / (1 + Math.pow(10, (teamBRating - teamARating) / ELO_SENSITIVITY));
  const probB = 1 - probA;

  const pctA = Math.max(1, Math.min(99, Math.round(probA * 100)));
  const pctB = 100 - pctA;

  const absDiff = Math.abs(probA - 0.5);
  let tag = 'edge';
  if (absDiff <= 0.04) {
    tag = 'coin_flip';
  } else if (absDiff >= 0.18) {
    tag = 'upset_watch';
  }

  const favoriteSide = pctA === pctB ? 'even' : (pctA > pctB ? 'A' : 'B');

  return {
    teamARating,
    teamBRating,
    ratingGap,
    probA,
    probB,
    pctA,
    pctB,
    favoriteSide,
    tag,
    hasExplicitRatings: anyExplicit
  };
}

/**
 * Strips numeric ratings before attaching odds metadata to schedule objects so
 * lineup announcements never expose individual numeric ratings.
 */
function computeScheduleCourtOdds(teamA, teamB, options = {}) {
  const odds = computeMatchupOdds(teamA, teamB, options);
  return {
    pctA: odds.pctA,
    pctB: odds.pctB,
    favoriteSide: odds.favoriteSide,
    tag: odds.tag
  };
}

function formatCourtOddsBadge(odds, teamA, teamB) {
  if (!odds || typeof odds.pctA !== 'number' || typeof odds.pctB !== 'number') return '';
  const nameA = typeof teamA === 'string' ? teamA : namesOf(teamA);
  const nameB = typeof teamB === 'string' ? teamB : namesOf(teamB);

  if (odds.tag === 'coin_flip') {
    return `⚖️ Coin-flip (${odds.pctA}% / ${odds.pctB}%)`;
  }
  if (odds.tag === 'upset_watch') {
    const dogName = odds.favoriteSide === 'A' ? nameB : nameA;
    return `🚨 Upset Watch: ${dogName} underdog (${odds.pctA}% / ${odds.pctB}%)`;
  }
  const favName = odds.favoriteSide === 'A' ? nameA : nameB;
  return `📊 Edge: ${favName} (${odds.pctA}% / ${odds.pctB}%)`;
}

function resolveStreakPlayerIdentity(raw, fallbackName = null, chatId = null, ratingChanges = null) {
  const cleanRaw = stripInvisible(raw);
  const resolvedId = typeof stats.resolvePlayerIdForStorage === 'function'
    ? stats.resolvePlayerIdForStorage(cleanRaw, chatId, { onlyIfUnambiguous: false })
    : cleanRaw;
  const isCanonId = typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(resolvedId);
  let key;
  if (isCanonId) {
    const norm = stats.normalizeWaRef(resolvedId);
    const canon = namesStore.resolveCanonicalId(norm) || norm;
    key = canon.toLowerCase();
  } else {
    const canonicalName = typeof stats.resolveCanonicalName === 'function'
      ? stats.resolveCanonicalName(cleanRaw, chatId)
      : cleanRaw;
    key = (ratings.keyFor(canonicalName) || canonicalName || cleanRaw).toLowerCase();
  }

  let displayName = stripInvisible(fallbackName);
  if (!displayName || (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(displayName))) {
    displayName = typeof stats.resolvePlayerDisplayName === 'function'
      ? stats.resolvePlayerDisplayName(resolvedId || cleanRaw, chatId, cleanRaw, ratingChanges)
      : cleanRaw;
  }
  if (!displayName) displayName = cleanRaw || 'Player';

  return { key, displayName };
}

function getMatchSets(match) {
  if (Array.isArray(match?.sets) && match.sets.length > 0) {
    return match.sets.filter((s) => Array.isArray(s) && s.length >= 2 && Number.isFinite(s[0]) && Number.isFinite(s[1]));
  }
  if (match?.score) {
    return parseSharedScoreSets(String(match.score)) || [];
  }
  return [];
}

/**
 * Evaluates a match entry into 'A' (side1 won), 'B' (side2 won), or 'S' (tie/split),
 * plus individual decided set winners. Matches playerStatsCard.js outcome rules.
 */
function evaluateMatchOutcome(match) {
  const rawSets = getMatchSets(match);
  let setsA = 0;
  let setsB = 0;
  let gamesA = 0;
  let gamesB = 0;
  const setWinners = [];

  if (rawSets.length === 0) {
    return { winner: 'A', setWinners: ['A'], setsA: 1, setsB: 0, gamesA: 0, gamesB: 0 };
  }

  for (const [gA, gB] of rawSets) {
    gamesA += gA;
    gamesB += gB;
    const w = stats.evaluateSetWinner(gA, gB);
    if (w === 'A') {
      setsA += 1;
      setWinners.push('A');
    } else if (w === 'B') {
      setsB += 1;
      setWinners.push('B');
    }
  }

  let winner = 'S';
  if (setsA > setsB || (setsA === setsB && gamesA > gamesB)) {
    winner = 'A';
  } else if (setsB > setsA || (setsA === setsB && gamesB > gamesA)) {
    winner = 'B';
  }

  return { winner, setWinners, setsA, setsB, gamesA, gamesB };
}

function extractSidePlayers(match, chatId = null) {
  const mChatId = match?.chatId || chatId || null;
  const side1Raw = Array.isArray(match?.winners) && match.winners.length > 0
    ? match.winners.map(stripInvisible).filter(Boolean)
    : stats.splitPlayers(match?.winner || '');
  const side2Raw = Array.isArray(match?.losers) && match.losers.length > 0
    ? match.losers.map(stripInvisible).filter(Boolean)
    : stats.splitPlayers(match?.loser || '');

  const dispSides = typeof stats.resolveMatchDisplaySides === 'function'
    ? stats.resolveMatchDisplaySides(match, mChatId)
    : { winners: side1Raw, losers: side2Raw };

  const sideA = side1Raw.map((raw, i) => resolveStreakPlayerIdentity(raw, dispSides.winners?.[i] || null, mChatId, match?.ratingChanges));
  const sideB = side2Raw.map((raw, i) => resolveStreakPlayerIdentity(raw, dispSides.losers?.[i] || null, mChatId, match?.ratingChanges));

  return { sideA, sideB };
}

function sortMatchesChronologically(matches) {
  return matches
    .map((m, idx) => ({ m, idx, ts: m?.date ? new Date(m.date).getTime() : 0 }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.ts) ? a.ts : 0;
      const tb = Number.isFinite(b.ts) ? b.ts : 0;
      if (ta !== tb) return ta - tb;
      return a.idx - b.idx;
    })
    .map((entry) => entry.m);
}

function getOrCreateStreakEntry(streakMap, player) {
  let entry = streakMap.get(player.key);
  if (!entry) {
    entry = {
      key: player.key,
      name: player.displayName,
      matchWinStreak: 0,
      matchLossStreak: 0,
      setWinStreak: 0,
      longestWinStreak: 0,
      wins: 0,
      losses: 0,
      splits: 0
    };
    streakMap.set(player.key, entry);
  } else if (player.displayName) {
    entry.name = player.displayName;
  }
  return entry;
}

function applyMatchToStreakMap(streakMap, match, chatId = null) {
  if (!match || typeof match !== 'object') return null;
  const { sideA, sideB } = extractSidePlayers(match, chatId);
  if (sideA.length === 0 || sideB.length === 0) return null;

  const outcome = evaluateMatchOutcome(match);

  const snapSide = (side) => side.map((p) => {
    const s = getOrCreateStreakEntry(streakMap, p);
    return {
      key: p.key,
      name: p.displayName,
      matchWinStreak: s.matchWinStreak,
      setWinStreak: s.setWinStreak
    };
  });

  const beforeA = snapSide(sideA);
  const beforeB = snapSide(sideB);

  // Set streaks (sequentially across sets inside this match)
  for (const sw of outcome.setWinners) {
    const winSide = sw === 'A' ? sideA : sideB;
    const loseSide = sw === 'A' ? sideB : sideA;
    for (const p of winSide) {
      getOrCreateStreakEntry(streakMap, p).setWinStreak += 1;
    }
    for (const p of loseSide) {
      getOrCreateStreakEntry(streakMap, p).setWinStreak = 0;
    }
  }

  // Match streaks
  if (outcome.winner === 'A' || outcome.winner === 'B') {
    const winSide = outcome.winner === 'A' ? sideA : sideB;
    const loseSide = outcome.winner === 'A' ? sideB : sideA;
    for (const p of winSide) {
      const s = getOrCreateStreakEntry(streakMap, p);
      s.wins += 1;
      s.matchWinStreak += 1;
      s.matchLossStreak = 0;
      s.longestWinStreak = Math.max(s.longestWinStreak, s.matchWinStreak);
    }
    for (const p of loseSide) {
      const s = getOrCreateStreakEntry(streakMap, p);
      s.losses += 1;
      s.matchWinStreak = 0;
      s.matchLossStreak += 1;
    }
  } else {
    for (const p of [...sideA, ...sideB]) {
      const s = getOrCreateStreakEntry(streakMap, p);
      s.splits += 1;
      s.matchWinStreak = 0;
      s.matchLossStreak = 0;
    }
  }

  return {
    sideA,
    sideB,
    beforeA,
    beforeB,
    afterA: snapSide(sideA),
    afterB: snapSide(sideB),
    outcome
  };
}

/**
 * Computes active win/loss streaks for all players in the group's retained scores.
 */
function computeAllPlayerStreaks(chatId = null, matches = null) {
  const rawMatches = Array.isArray(matches) ? matches : stats.loadGroupScores(chatId);
  const scoped = rawMatches.filter((m) => {
    if (!m || typeof m !== 'object') return false;
    if (chatId && m.chatId && m.chatId !== chatId) return false;
    return true;
  });
  const ordered = sortMatchesChronologically(scoped);
  const streakMap = new Map();
  for (const m of ordered) {
    applyMatchToStreakMap(streakMap, m, m.chatId || chatId);
  }
  return streakMap;
}

function buildPreRatingMapFromMatch(match, chatId = null) {
  const preMap = new Map();
  if (Array.isArray(match?.ratingChanges)) {
    for (const rc of match.ratingChanges) {
      if (typeof rc?.from !== 'number' || !Number.isFinite(rc.from)) continue;
      if (rc.id) {
        preMap.set(rc.id, rc.from);
        const norm = stats.normalizeWaRef(rc.id);
        if (norm) preMap.set(norm, rc.from);
        const canon = namesStore.resolveCanonicalId(norm);
        if (canon) preMap.set(canon, rc.from);
      }
      if (rc.name) {
        preMap.set(rc.name, rc.from);
        const key = ratings.keyFor(rc.name);
        if (key) preMap.set(key, rc.from);
      }
    }
  }
  return preMap;
}

function formatGroupedMatchStreakLine(playersList) {
  if (!playersList || playersList.length === 0) return null;
  if (playersList.length === 1) {
    const p = playersList[0];
    return `🔥 *Hot Streak:* ${p.name} is on a ${p.streak}-match win streak!`;
  }
  const allSame = playersList.every((p) => p.streak === playersList[0].streak);
  if (allSame) {
    const names = playersList.map((p) => p.name);
    const joined = names.length === 2 ? `${names[0]} & ${names[1]}` : names.join(', ');
    return `🔥 *Hot Streak:* ${joined} are each on a ${playersList[0].streak}-match win streak!`;
  }
  const parts = playersList.map((p) => `${p.name} (${p.streak}-match win streak)`);
  return `🔥 *Hot Streak:* ${parts.join(', ')}!`;
}

function formatGroupedSetStreakLine(playersList) {
  if (!playersList || playersList.length === 0) return null;
  if (playersList.length === 1) {
    const p = playersList[0];
    return `🔥 *Hot Streak:* ${p.name} has won ${p.streak} consecutive sets!`;
  }
  const allSame = playersList.every((p) => p.streak === playersList[0].streak);
  if (allSame) {
    const names = playersList.map((p) => p.name);
    const joined = names.length === 2 ? `${names[0]} & ${names[1]}` : names.join(', ');
    return `🔥 *Hot Streak:* ${joined} have each won ${playersList[0].streak} consecutive sets!`;
  }
  const parts = playersList.map((p) => `${p.name} (${p.streak} sets in a row)`);
  return `🔥 *Hot Streak:* ${parts.join(', ')}!`;
}

function formatGroupedSnappedLine(snappedList, endedBy = null) {
  if (!snappedList || snappedList.length === 0) return null;
  const suffix = endedBy ? ` (ended by ${endedBy})` : '';
  if (snappedList.length === 1) {
    const p = snappedList[0];
    return `❄️ *Streak Snapped!* ${p.name}'s ${p.streak}-match win streak ended${endedBy ? ` at the hands of ${endedBy}` : ''}!`;
  }
  const allSame = snappedList.every((p) => p.streak === snappedList[0].streak);
  if (allSame) {
    const names = snappedList.map((p) => p.name);
    const joined = names.length === 2 ? `${names[0]} & ${names[1]}` : names.join(', ');
    return `❄️ *Streak Snapped!* ${joined}'s ${snappedList[0].streak}-match win streak ended${suffix}!`;
  }
  const parts = snappedList.map((p) => `${p.name} (${p.streak}-match win streak)`);
  return `❄️ *Streak Snapped!* Ended streaks: ${parts.join(', ')}${suffix}.`;
}

/**
 * Generates post-match Upset / Giant Killer and Streak callout lines for one or
 * more newly recorded score entries.
 *
 * Accepts `preMatches` (snapshot loaded immediately before recording) and
 * `recordedItems` (array of `{ entry, ratedSets, winnerNames, loserNames, storedWinners, storedLosers }`),
 * so streak transitions work even in mocked tests or batch multi-match reports.
 */
function computePostMatchCallouts({
  preMatches = [],
  recordedItems = [],
  chatId = null
} = {}) {
  if (!Array.isArray(recordedItems) || recordedItems.length === 0) {
    return { upsetLines: [], streakLines: [], calloutLines: [] };
  }

  const scopedPre = (Array.isArray(preMatches) ? preMatches : []).filter((m) => {
    if (!m || typeof m !== 'object') return false;
    if (chatId && m.chatId && m.chatId !== chatId) return false;
    return true;
  });
  const recordedIds = new Set(recordedItems.map((it) => it?.entry?.id).filter(Boolean));
  const cleanPre = scopedPre.filter((m) => !m.id || !recordedIds.has(m.id));
  const streakMap = computeAllPlayerStreaks(chatId, cleanPre);

  const upsetLines = [];
  const snappedMap = new Map();
  const winnerPlayersInvolved = new Map();
  const initialBeforeMap = new Map();

  const isSingleMatchReport = recordedItems.length === 1;

  for (const item of recordedItems) {
    const entry = item?.entry;
    if (!entry) continue;

    const side1Refs = item.storedWinners || entry.winners || stats.splitPlayers(entry.winner || '');
    const side2Refs = item.storedLosers || entry.losers || stats.splitPlayers(entry.loser || '');
    const disp1 = item.winnerNames || entry.winnerNames || side1Refs;
    const disp2 = item.loserNames || entry.loserNames || side2Refs;
    const winnerText = disp1.join(' & ');
    const loserText = disp2.join(' & ');
    const rated = Array.isArray(item.ratedSets) ? item.ratedSets : [];
    const upsetSetCount = rated.filter((s) => s.upset).length;

    const trans = applyMatchToStreakMap(streakMap, entry, chatId);
    if (!trans) continue;

    for (let i = 0; i < trans.beforeA.length; i++) {
      const b = trans.beforeA[i];
      if (!initialBeforeMap.has(b.key)) initialBeforeMap.set(b.key, b);
    }
    for (let i = 0; i < trans.beforeB.length; i++) {
      const b = trans.beforeB[i];
      if (!initialBeforeMap.has(b.key)) initialBeforeMap.set(b.key, b);
    }

    // Track upset / Giant Killer callout
    const preRatingMap = buildPreRatingMapFromMatch(entry, chatId);
    if (trans.outcome.winner === 'A') {
      const preOdds = preRatingMap.size > 0
        ? computeMatchupOdds(side1Refs, side2Refs, { ratingMap: preRatingMap, chatId })
        : null;
      if (preOdds && preOdds.hasExplicitRatings && preOdds.ratingGap <= -0.005) {
        if (preOdds.pctA <= 35) {
          upsetLines.push(`🚨 *Giant Killer Upset!* ${winnerText} (${preOdds.pctA}% underdog) stunned ${loserText}!`);
        } else {
          upsetLines.push(`🚨 *Upset!* ${winnerText} (${preOdds.pctA}% underdog) came through against ${loserText}.`);
        }
      } else if (upsetSetCount > 0) {
        upsetLines.push(
          `🚨 ${upsetSetCount === rated.length ? 'Upset' : `${upsetSetCount} upset set(s)`}` +
          `${isSingleMatchReport ? '' : ` (${winnerText} vs ${loserText})`} -- the lower-rated pairing came through.`
        );
      }

      // Snapped loser streaks & winning candidates
      for (const l of trans.beforeB) {
        if (l.matchWinStreak >= 3) {
          const prev = snappedMap.get(l.key);
          if (!prev || l.matchWinStreak > prev.streak) {
            snappedMap.set(l.key, {
              key: l.key,
              name: l.name,
              streak: l.matchWinStreak,
              endedBy: isSingleMatchReport ? winnerText : null
            });
          }
        }
      }
      for (const a of trans.afterA) {
        winnerPlayersInvolved.set(a.key, a);
      }
    } else if (trans.outcome.winner === 'B') {
      const preOdds = preRatingMap.size > 0
        ? computeMatchupOdds(side2Refs, side1Refs, { ratingMap: preRatingMap, chatId })
        : null;
      if (preOdds && preOdds.hasExplicitRatings && preOdds.ratingGap <= -0.005) {
        if (preOdds.pctA <= 35) {
          upsetLines.push(`🚨 *Giant Killer Upset!* ${loserText} (${preOdds.pctA}% underdog) stunned ${winnerText}!`);
        } else {
          upsetLines.push(`🚨 *Upset!* ${loserText} (${preOdds.pctA}% underdog) came through against ${winnerText}.`);
        }
      } else if (upsetSetCount > 0) {
        upsetLines.push(
          `🚨 ${upsetSetCount === rated.length ? 'Upset' : `${upsetSetCount} upset set(s)`}` +
          `${isSingleMatchReport ? '' : ` (${winnerText} vs ${loserText})`} -- the lower-rated pairing came through.`
        );
      }

      for (const l of trans.beforeA) {
        if (l.matchWinStreak >= 3) {
          const prev = snappedMap.get(l.key);
          if (!prev || l.matchWinStreak > prev.streak) {
            snappedMap.set(l.key, {
              key: l.key,
              name: l.name,
              streak: l.matchWinStreak,
              endedBy: isSingleMatchReport ? loserText : null
            });
          }
        }
      }
      for (const b of trans.afterB) {
        winnerPlayersInvolved.set(b.key, b);
      }
    } else if (upsetSetCount > 0) {
      upsetLines.push(
        `🚨 ${upsetSetCount === rated.length ? 'Upset' : `${upsetSetCount} upset set(s)`}` +
        `${isSingleMatchReport ? '' : ` (${winnerText} vs ${loserText})`} -- the lower-rated pairing came through.`
      );
    }
  }

  const streakLines = [];

  if (snappedMap.size > 0) {
    const snappedList = [...snappedMap.values()];
    const singleEndedBy = snappedList.length === 1 ? snappedList[0].endedBy : null;
    const line = formatGroupedSnappedLine(snappedList, singleEndedBy);
    if (line) streakLines.push(line);
  }

  const hotMatchPlayers = [];
  const hotSetPlayers = [];
  for (const [key] of winnerPlayersInvolved.entries()) {
    const finalStats = streakMap.get(key);
    const before = initialBeforeMap.get(key);
    if (!finalStats) continue;

    if (finalStats.matchWinStreak >= 3 && finalStats.matchWinStreak > (before?.matchWinStreak || 0)) {
      hotMatchPlayers.push({ key, name: finalStats.name, streak: finalStats.matchWinStreak });
    } else if (finalStats.setWinStreak >= 6 && finalStats.setWinStreak > (before?.setWinStreak || 0)) {
      hotSetPlayers.push({ key, name: finalStats.name, streak: finalStats.setWinStreak });
    }
  }

  if (hotMatchPlayers.length > 0) {
    const line = formatGroupedMatchStreakLine(hotMatchPlayers);
    if (line) streakLines.push(line);
  }
  if (hotSetPlayers.length > 0) {
    const line = formatGroupedSetStreakLine(hotSetPlayers);
    if (line) streakLines.push(line);
  }

  const calloutLines = [...upsetLines, ...streakLines];
  return { upsetLines, streakLines, calloutLines };
}

function findPlayerStreakFromMap(streakMap, player, chatId = null) {
  if (!streakMap || streakMap.size === 0 || !player) return null;
  const candidateKeys = new Set();
  for (const id of player.ids || []) {
    candidateKeys.add(String(id).toLowerCase());
  }
  for (const k of player.nameKeys || []) {
    candidateKeys.add(String(k).toLowerCase());
  }
  if (player.name) {
    const k = ratings.keyFor(player.name);
    if (k) candidateKeys.add(k.toLowerCase());
    candidateKeys.add(player.name.toLowerCase());
  }
  if (player.id) {
    candidateKeys.add(String(player.id).toLowerCase());
  }
  for (const ck of candidateKeys) {
    if (streakMap.has(ck)) return streakMap.get(ck);
  }
  return null;
}

/**
 * Handles `!odds <player>` / `!odds <side1> vs <side2>` command and `get_matchup_odds` tool.
 */
function handleOddsCommand({
  chatId = null,
  senderJid = null,
  sender = null,
  rawArgs = '',
  mentionedJids = []
} = {}) {
  const trimmed = stripInvisible(rawArgs);
  if (!trimmed) {
    return {
      error: 'Usage: `!odds <player>` (your odds vs them) or `!odds <side1> vs <side2>` (supports doubles like `!odds Alice & Bob vs Carol & Dave`).'
    };
  }

  const parsed = h2h.parseH2hArguments(trimmed, chatId, { sender, senderJid, mentionedJids });
  if (parsed?.error) {
    return { error: parsed.error.replace(/!h2h/g, '!odds') };
  }

  const sideA = parsed.sideA;
  const sideB = parsed.sideB;
  const labelA = sideA.map((p) => p.name).join(' & ');
  const labelB = sideB.map((p) => p.name).join(' & ');

  const teamAInput = sideA.map((p) => ({
    id: p.id || p.pn || p.name,
    name: p.name,
    ...(typeof p.rating === 'number' && Number.isFinite(p.rating) ? { rating: p.rating } : {})
  }));
  const teamBInput = sideB.map((p) => ({
    id: p.id || p.pn || p.name,
    name: p.name,
    ...(typeof p.rating === 'number' && Number.isFinite(p.rating) ? { rating: p.rating } : {})
  }));

  const odds = computeMatchupOdds(teamAInput, teamBInput, { chatId });
  const lines = [
    `📊 *Matchup Odds: ${labelA} vs ${labelB}*`,
    `• Win Probability: *${labelA} ${odds.pctA}%* vs *${labelB} ${odds.pctB}%*`
  ];

  if (odds.tag === 'coin_flip') {
    lines.push(`• Outlook: ⚖️ Coin-flip (${odds.pctA}% / ${odds.pctB}%)`);
  } else if (odds.tag === 'upset_watch') {
    const favLabel = odds.favoriteSide === 'A' ? labelA : labelB;
    const dogLabel = odds.favoriteSide === 'A' ? labelB : labelA;
    lines.push(`• Outlook: 🚨 Upset Watch — ${favLabel} favored, ${dogLabel} underdog`);
  } else {
    const favLabel = odds.favoriteSide === 'A' ? labelA : labelB;
    lines.push(`• Outlook: 📊 Slight edge to *${favLabel}*`);
  }

  const scopeChatId = parsed.allTime ? null : (chatId?.endsWith('@g.us') ? chatId : null);
  const streakMap = computeAllPlayerStreaks(scopeChatId);
  const notableStreaks = [];
  for (const p of [...sideA, ...sideB]) {
    const st = findPlayerStreakFromMap(streakMap, p, scopeChatId);
    if (!st) continue;
    if (st.matchWinStreak >= 2) {
      notableStreaks.push(`🔥 ${p.name} (${st.matchWinStreak}W streak)`);
    } else if (st.matchLossStreak >= 2) {
      notableStreaks.push(`❄️ ${p.name} (${st.matchLossStreak}L skid)`);
    }
  }
  if (notableStreaks.length > 0) {
    lines.push(`• Active Form: ${notableStreaks.join(' • ')}`);
  }

  try {
    const summary = h2h.computeH2hStats(sideA, sideB, chatId, { allTime: Boolean(parsed.allTime) });
    if (summary && summary.totalMatches > 0) {
      const mW = summary.matchesA || 0;
      const mL = summary.matchesB || 0;
      const leader = mW === mL
        ? `Tied ${mW}-${mL}`
        : (mW > mL ? `${labelA} leads ${mW}-${mL}` : `${labelB} leads ${mL}-${mW}`);
      const splitNote = summary.splits > 0 ? `, ${summary.splits} split` : '';
      lines.push(`• Head-to-Head: ${leader}${splitNote} (sets ${summary.setsA}-${summary.setsB})`);
    }
  } catch (_) {}

  return {
    odds,
    sideA,
    sideB,
    text: lines.join('\n')
  };
}

module.exports = {
  ELO_SENSITIVITY,
  computeMatchupOdds,
  computeScheduleCourtOdds,
  formatCourtOddsBadge,
  resolveStreakPlayerIdentity,
  evaluateMatchOutcome,
  computeAllPlayerStreaks,
  computePostMatchCallouts,
  handleOddsCommand
};
