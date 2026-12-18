/**
 * Player Stats Infographic Card Generator
 * ---------------------------------------
 * Computes personal match, set, game, tiebreak, streak, badge, doubles chemistry,
 * and toughest opponent stats from recorded match history and renders a PNG card
 * with WhatsApp profile avatars (or monogram fallbacks) via @resvg/resvg-js.
 */

const { Resvg } = require('@resvg/resvg-js');

const stats = require('./stats');
const ratings = require('./ratings');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const h2h = require('./h2h');

const {
  resolveH2hPlayer,
  resolveSenderToken,
  playerMatchesRef,
  extractMatchSidesRefs,
  getMatchSets,
  formatShortDate,
  getSidePreMatchRating,
  fetchAvatarsForPlayers,
  stripInvisible,
  escapeXml,
  truncateText,
  getInitials,
  BUNDLED_FONT_FILES,
  SELF_WORDS
} = h2h;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function parseStatsArguments(rawArgs, chatId = null, options = {}) {
  const raw = stripInvisible(rawArgs);
  let allTime = /(?:^|\s)(?:--all|-a|alltime|all-time)(?=\s|$)/i.test(raw);
  let cleaned = raw
    .replace(/(?:^|\s)(?:--all|-a|alltime|all-time)(?=\s|$)/gi, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  // Support bare "!stats all" unless there happens to be a registered player named "all"
  if (/^all$/i.test(cleaned)) {
    const playerAll = namesStore?.findIdByNameOrAlias ? namesStore.findIdByNameOrAlias('all', chatId) : null;
    if (!playerAll) {
      allTime = true;
      cleaned = '';
    }
  }

  let targetToken = cleaned;
  let usedSenderDefault = false;

  if (!targetToken || SELF_WORDS.has(targetToken.toLowerCase())) {
    const senderToken = resolveSenderToken({
      sender: options?.sender,
      senderJid: options?.senderJid,
      chatId
    });
    if (!senderToken) {
      return {
        error: 'Could not identify the message sender. Please pass a player name: `!stats <player>`.'
      };
    }
    targetToken = senderToken;
    usedSenderDefault = true;
  }

  const player = resolveH2hPlayer(targetToken, chatId, {
    mentionedJids: options?.mentionedJids || [],
    sender: options?.sender || null,
    senderJid: options?.senderJid || null
  });

  if (!player) {
    return {
      error: `Could not resolve player "${targetToken}". Try \`!stats <player>\` or \`!stats\`.`
    };
  }

  return {
    player,
    allTime,
    usedSenderDefault
  };
}

function filterLeaderboardMembers(board, chatId = null) {
  if (!Array.isArray(board) || board.length === 0) return [];
  if (chatId && chatId.endsWith('@g.us') && typeof namesStore.getGroupMembers === 'function') {
    const groupMembers = namesStore.getGroupMembers(chatId);
    if (groupMembers && groupMembers.size > 0) {
      const filtered = board.filter((p) => {
        if (p.id) {
          const pIdNorm = String(p.id).toLowerCase();
          const pIdNum = pIdNorm.split('@')[0];
          const pPn = (typeof namesStore.getPnByLid === 'function' ? namesStore.getPnByLid(p.id) : null)?.toLowerCase() || '';
          const pPnNum = pPn.split('@')[0];
          if (
            groupMembers.has(pIdNorm) ||
            (pIdNum && groupMembers.has(pIdNum)) ||
            (pPn && groupMembers.has(pPn)) ||
            (pPnNum && groupMembers.has(pPnNum))
          ) {
            return true;
          }
        }
        const match = namesStore.findIdByNameOrAlias(p.name, chatId);
        const idNorm = (match?.id || '').toLowerCase();
        const numOnly = idNorm.split('@')[0];
        const pnNorm = (match?.entry?.pn || '').toLowerCase();
        const pnNum = pnNorm.split('@')[0];
        const nameKey = ratings.keyFor(p.name);
        return (
          groupMembers.has(idNorm) ||
          (numOnly && groupMembers.has(numOnly)) ||
          (pnNorm && groupMembers.has(pnNorm)) ||
          (pnNum && groupMembers.has(pnNum)) ||
          groupMembers.has(nameKey)
        );
      });
      if (filtered.length > 0) return filtered;
    }
  }
  return board;
}

function lookupLeaderboardEntry(player, chatId = null, options = {}) {
  const board = stats.getLeaderboard(chatId, {
    allTime: Boolean(options.allTime),
    now: options.now,
    year: options.year,
    month: options.month,
    skipPrune: options.skipPrune ?? true
  });
  const filtered = filterLeaderboardMembers(board, chatId);
  if (filtered.length === 0) {
    return { rank: null, totalRanked: 0, leaderboardAvg: null, points: 0 };
  }

  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    const idNorm = entry.id ? stats.normalizeWaRef(entry.id).toLowerCase() : null;
    const nameKey = ratings.keyFor(entry.name);
    const matchesId = Boolean(idNorm && player.ids.has(idNorm));
    const matchesName = Boolean(nameKey && player.nameKeys.has(nameKey));
    if (matchesId || matchesName) {
      return {
        rank: i + 1,
        totalRanked: filtered.length,
        leaderboardAvg: typeof entry.score === 'number' ? entry.score : null,
        points: entry.points || 0
      };
    }
  }
  return { rank: null, totalRanked: filtered.length, leaderboardAvg: null, points: 0 };
}

function entityKeyForRef(ref, displayName, chatId) {
  const clean = stripInvisible(ref);
  if (clean && stats.isExplicitWhatsAppRef(clean)) {
    const norm = stats.normalizeWaRef(clean);
    const canon = namesStore?.resolveCanonicalId ? (namesStore.resolveCanonicalId(norm) || norm) : norm;
    return {
      key: canon.toLowerCase(),
      token: canon
    };
  }
  if (clean) {
    const lookup = namesStore?.findIdByNameOrAlias
      ? (namesStore.findIdByNameOrAlias(clean, chatId) || (chatId ? namesStore.findIdByNameOrAlias(clean, null) : null))
      : null;
    if (lookup?.id) {
      const canon = stats.normalizeWaRef(namesStore.resolveCanonicalId(lookup.id) || lookup.id);
      return {
        key: canon.toLowerCase(),
        token: canon
      };
    }
  }
  const disp = stripInvisible(displayName || clean);
  return {
    key: `name:${ratings.keyFor(disp) || disp.toLowerCase()}`,
    token: disp
  };
}

function resolveRatingDeltaForMatch(player, match, mChatId) {
  const changes = Array.isArray(match?.ratingChanges) ? match.ratingChanges : [];
  let delta = 0;
  for (const rc of changes) {
    if (!rc || typeof rc.delta !== 'number' || !Number.isFinite(rc.delta)) continue;
    const ref = rc.id || rc.name;
    if (!ref) continue;
    if (playerMatchesRef(player, ref, mChatId) || (rc.name && playerMatchesRef(player, rc.name, mChatId))) {
      delta += rc.delta;
    }
  }
  return delta;
}

function computeBadges({ summary, rankInfo }) {
  const badges = [];

  if (rankInfo?.rank === 1 && rankInfo.totalRanked >= 2) {
    badges.push({ label: '#1 LEADER', bg: '#451a03', border: '#d97706', color: '#fbbf24' });
  } else if (rankInfo?.rank && rankInfo.rank <= 3 && rankInfo.totalRanked >= 3) {
    badges.push({ label: `TOP ${rankInfo.rank} PODIUM`, bg: '#451a03', border: '#b45309', color: '#fcd34d' });
  }

  if ((summary.currentMatchStreakType === 'W' && summary.currentMatchStreakCount >= 3) || summary.longestMatchWinStreak >= 4) {
    const n = Math.max(summary.currentMatchStreakType === 'W' ? summary.currentMatchStreakCount : 0, summary.longestMatchWinStreak);
    badges.push({ label: `ON FIRE (W${n})`, bg: '#052e16', border: '#16a34a', color: '#34d399' });
  }

  if (summary.upsetsWon >= 1) {
    badges.push({ label: `GIANT KILLER x${summary.upsetsWon}`, bg: '#3b0764', border: '#9333ea', color: '#d8b4fe' });
  }

  const clutchTotal = summary.tiebreaksWon + summary.tightSetsWon;
  if (clutchTotal >= 2 && summary.tiebreaksWon >= summary.tiebreaksLost && summary.tightSetsWon >= summary.tightSetsLost) {
    badges.push({ label: 'CLUTCH GENE', bg: '#082f49', border: '#0284c7', color: '#7dd3fc' });
  }

  if (summary.bagelsServed + summary.breadsticksServed >= 2) {
    badges.push({ label: 'THE BAKER', bg: '#4a044e', border: '#db2777', color: '#f472b6' });
  }

  const dblDecided = summary.doublesWins + summary.doublesLosses;
  if (dblDecided >= 3 && (summary.doublesWins / dblDecided) >= 0.65) {
    badges.push({ label: 'DOUBLES ACE', bg: '#052e16', border: '#0d9488', color: '#5eead4' });
  }

  if (summary.totalMatches >= 5 || (summary.setsWon + summary.setsLost) >= 10) {
    badges.push({ label: 'IRONMAN', bg: '#1e293b', border: '#64748b', color: '#e2e8f0' });
  }

  return badges.slice(0, 4);
}

function computePlayerStats(player, chatId = null, options = {}) {
  const allTime = Boolean(options?.allTime);
  const scopeChatId = allTime ? null : (chatId && chatId.endsWith('@g.us') ? chatId : null);
  const now = options.now || new Date();
  const sj = stats.getSanJoseParts ? stats.getSanJoseParts(now) : { year: now.getFullYear(), month: now.getMonth() };
  const targetYear = Number.isInteger(options.year) ? options.year : sj.year;
  const targetMonth = Number.isInteger(options.month) ? options.month : sj.month;

  const rawMatches = Array.isArray(options?.matches)
    ? options.matches
    : stats.loadGroupScores(scopeChatId);

  const filtered = rawMatches
    .filter((m) => {
      if (!m || typeof m !== 'object') return false;
      if (scopeChatId && m.chatId && m.chatId !== scopeChatId) return false;
      if (allTime) return true;
      const d = m.date ? new Date(m.date) : null;
      if (!d || Number.isNaN(d.getTime())) return false;
      const mParts = stats.getSanJoseParts ? stats.getSanJoseParts(d) : { year: d.getFullYear(), month: d.getMonth() };
      return mParts.year === targetYear && mParts.month === targetMonth;
    })
    .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

  let matchWins = 0;
  let matchLosses = 0;
  let matchSplits = 0;
  let singlesWins = 0;
  let singlesLosses = 0;
  let singlesSplits = 0;
  let doublesWins = 0;
  let doublesLosses = 0;
  let doublesSplits = 0;
  let setsWon = 0;
  let setsLost = 0;
  let gamesWon = 0;
  let gamesLost = 0;
  let tiebreaksWon = 0;
  let tiebreaksLost = 0;
  let tightSetsWon = 0;
  let tightSetsLost = 0;
  let bagelsServed = 0;
  let bagelsConceded = 0;
  let breadsticksServed = 0;
  let breadsticksConceded = 0;
  let upsetsWon = 0;
  let ratingDelta = 0;

  let currentMatchStreakType = null;
  let currentMatchStreakCount = 0;
  let longestMatchWinStreak = 0;
  let runningMatchWinStreak = 0;
  let longestSetWinStreak = 0;
  let runningSetWinStreak = 0;

  const formHistory = [];
  const partnersMap = new Map();
  const opponentsMap = new Map();
  const recentMatches = [];

  for (const m of filtered) {
    const mChatId = m.chatId || scopeChatId || null;
    const { side1, side2 } = extractMatchSidesRefs(m);
    if (side1.length === 0 || side2.length === 0) continue;

    const inSide1 = side1.some((ref) => playerMatchesRef(player, ref, mChatId));
    const inSide2 = side2.some((ref) => playerMatchesRef(player, ref, mChatId));
    if (!inSide1 && !inSide2) continue;
    if (inSide1 && inSide2) continue;

    const myRefs = inSide1 ? side1 : side2;
    const oppRefs = inSide1 ? side2 : side1;
    const dispSides = stats.resolveMatchDisplaySides(m, mChatId);
    const myDisp = inSide1 ? dispSides.winners : dispSides.losers;
    const oppDisp = inSide1 ? dispSides.losers : dispSides.winners;

    const isDoubles = Math.max(side1.length, side2.length) >= 2;
    const rawSets = getMatchSets(m);
    const orientedSets = rawSets.map(([s1, s2]) => (inSide1 ? [s1, s2] : [s2, s1]));

    let mSetsW = 0;
    let mSetsL = 0;
    let mGamesW = 0;
    let mGamesL = 0;
    let hasTiebreak = false;
    let hasBagel = false;

    if (orientedSets.length === 0) {
      if (inSide1) {
        mSetsW = 1;
        setsWon += 1;
        runningSetWinStreak += 1;
        longestSetWinStreak = Math.max(longestSetWinStreak, runningSetWinStreak);
      } else {
        mSetsL = 1;
        setsLost += 1;
        runningSetWinStreak = 0;
      }
    } else {
      for (let i = 0; i < orientedSets.length; i++) {
        const [gMy, gOpp] = orientedSets[i];
        gamesWon += gMy;
        gamesLost += gOpp;
        mGamesW += gMy;
        mGamesL += gOpp;

        const w = stats.evaluateSetWinner(gMy, gOpp);
        if (!w) continue;

        if (w === 'A') {
          setsWon += 1;
          mSetsW += 1;
          runningSetWinStreak += 1;
          longestSetWinStreak = Math.max(longestSetWinStreak, runningSetWinStreak);
        } else {
          setsLost += 1;
          mSetsL += 1;
          runningSetWinStreak = 0;
        }

        const isSuperTb = orientedSets.length >= 3 && i === orientedSets.length - 1 && Math.max(gMy, gOpp) >= 10;
        const isTb = (gMy === 7 && gOpp === 6) || (gMy === 6 && gOpp === 7) || isSuperTb;
        if (isTb) {
          hasTiebreak = true;
          if (w === 'A') tiebreaksWon += 1;
          else tiebreaksLost += 1;
        }

        if (Math.abs(gMy - gOpp) <= 2) {
          if (w === 'A') tightSetsWon += 1;
          else tightSetsLost += 1;
        }

        if (w === 'A' && gMy >= 6 && gOpp === 0) {
          bagelsServed += 1;
          hasBagel = true;
        } else if (w === 'B' && gOpp >= 6 && gMy === 0) {
          bagelsConceded += 1;
        } else if (w === 'A' && gMy >= 6 && gOpp === 1) {
          breadsticksServed += 1;
        } else if (w === 'B' && gOpp >= 6 && gMy === 1) {
          breadsticksConceded += 1;
        }
      }
    }

    let outcome = 'S';
    if (mSetsW > mSetsL || (mSetsW === mSetsL && mGamesW > mGamesL)) {
      outcome = 'W';
      matchWins += 1;
      if (isDoubles) doublesWins += 1;
      else singlesWins += 1;
    } else if (mSetsL > mSetsW || (mSetsW === mSetsL && mGamesL > mGamesW)) {
      outcome = 'L';
      matchLosses += 1;
      if (isDoubles) doublesLosses += 1;
      else singlesLosses += 1;
    } else {
      matchSplits += 1;
      if (isDoubles) doublesSplits += 1;
      else singlesSplits += 1;
    }

    formHistory.push(outcome);

    if (outcome === 'W' || outcome === 'L') {
      if (currentMatchStreakType === outcome) {
        currentMatchStreakCount += 1;
      } else {
        currentMatchStreakType = outcome;
        currentMatchStreakCount = 1;
      }
      if (outcome === 'W') {
        runningMatchWinStreak += 1;
        longestMatchWinStreak = Math.max(longestMatchWinStreak, runningMatchWinStreak);
      } else {
        runningMatchWinStreak = 0;
      }
    } else {
      currentMatchStreakType = null;
      currentMatchStreakCount = 0;
      runningMatchWinStreak = 0;
    }

    ratingDelta += resolveRatingDeltaForMatch(player, m, mChatId);

    const myPre = getSidePreMatchRating(m, myRefs, myDisp, mChatId);
    const oppPre = getSidePreMatchRating(m, oppRefs, oppDisp, mChatId);
    const isUpset = Boolean(
      outcome === 'W' &&
      myPre !== null &&
      oppPre !== null &&
      oppPre - myPre >= 0.05
    );
    if (isUpset) upsetsWon += 1;

    // Partner tracking
    const partnerDispNames = [];
    for (let pi = 0; pi < myRefs.length; pi++) {
      const ref = myRefs[pi];
      if (playerMatchesRef(player, ref, mChatId)) continue;
      const dispName = myDisp[pi] || ref;
      const eMeta = entityKeyForRef(ref, dispName, mChatId);
      if (!partnersMap.has(eMeta.key)) {
        const resolved = resolveH2hPlayer(eMeta.token, mChatId);
        partnersMap.set(eMeta.key, {
          player: resolved || { name: dispName, initials: getInitials(dispName), avatarJids: [] },
          matches: 0,
          wins: 0,
          losses: 0,
          splits: 0,
          setsWon: 0,
          setsLost: 0,
          gamesWon: 0,
          gamesLost: 0
        });
      }
      const pStat = partnersMap.get(eMeta.key);
      pStat.matches += 1;
      if (outcome === 'W') pStat.wins += 1;
      else if (outcome === 'L') pStat.losses += 1;
      else pStat.splits += 1;
      pStat.setsWon += mSetsW;
      pStat.setsLost += mSetsL;
      pStat.gamesWon += mGamesW;
      pStat.gamesLost += mGamesL;
      partnerDispNames.push(pStat.player.name);
    }

    // Opponent tracking
    const seenOppKeys = new Set();
    for (let oi = 0; oi < oppRefs.length; oi++) {
      const ref = oppRefs[oi];
      const dispName = oppDisp[oi] || ref;
      const eMeta = entityKeyForRef(ref, dispName, mChatId);
      if (seenOppKeys.has(eMeta.key)) continue;
      seenOppKeys.add(eMeta.key);
      if (!opponentsMap.has(eMeta.key)) {
        const resolved = resolveH2hPlayer(eMeta.token, mChatId);
        opponentsMap.set(eMeta.key, {
          player: resolved || { name: dispName, initials: getInitials(dispName), avatarJids: [] },
          matches: 0,
          wins: 0,
          losses: 0,
          splits: 0,
          setsWon: 0,
          setsLost: 0,
          gamesWon: 0,
          gamesLost: 0
        });
      }
      const oStat = opponentsMap.get(eMeta.key);
      oStat.matches += 1;
      if (outcome === 'W') oStat.wins += 1;
      else if (outcome === 'L') oStat.losses += 1;
      else oStat.splits += 1;
      oStat.setsWon += mSetsW;
      oStat.setsLost += mSetsL;
      oStat.gamesWon += mGamesW;
      oStat.gamesLost += mGamesL;
    }

    let tag = '';
    if (isUpset) tag = 'UPSET';
    else if (hasBagel) tag = 'BAGEL';
    else if (hasTiebreak) tag = 'CLUTCH';

    const oppLabel = oppDisp.join(' & ') || 'Opponent';
    const partnerPrefix = partnerDispNames.length > 0 ? `w/ ${partnerDispNames.join(' & ')} ` : '';
    const matchupText = `${partnerPrefix}vs ${oppLabel}`;
    const scoreText = orientedSets.length > 0
      ? orientedSets.map(([a, b]) => `${a}-${b}`).join(', ')
      : (m.score || '6-3');

    recentMatches.push({
      id: m.id,
      date: m.date,
      dateLabel: formatShortDate(m.date),
      mode: isDoubles ? 'Doubles' : 'Singles',
      matchup: matchupText,
      score: scoreText,
      outcome,
      tag
    });
  }

  // Pick Best Partner & Runner-up Partner
  const sortedPartners = [...partnersMap.values()].sort((a, b) => {
    const netA = a.wins - a.losses;
    const netB = b.wins - b.losses;
    if (netB !== netA) return netB - netA;
    const decA = a.wins + a.losses;
    const decB = b.wins + b.losses;
    const pctA = decA > 0 ? a.wins / decA : 0;
    const pctB = decB > 0 ? b.wins / decB : 0;
    if (Math.abs(pctB - pctA) > 1e-9) return pctB - pctA;
    if ((b.setsWon - b.setsLost) !== (a.setsWon - a.setsLost)) {
      return (b.setsWon - b.setsLost) - (a.setsWon - a.setsLost);
    }
    return (b.gamesWon - b.gamesLost) - (a.gamesWon - a.gamesLost);
  });
  const bestPartner = sortedPartners[0] || null;
  const secondPartner = sortedPartners[1] || null;

  // Pick Toughest Nemesis (opponent with worst record against), fallback to Top Rival if unbeaten
  const allOpponents = [...opponentsMap.values()];
  const losingOpponents = allOpponents
    .filter((o) => o.losses > o.wins || (o.losses > 0 && o.setsLost > o.setsWon))
    .sort((a, b) => {
      const defA = a.losses - a.wins;
      const defB = b.losses - b.wins;
      if (defB !== defA) return defB - defA;
      if (b.losses !== a.losses) return b.losses - a.losses;
      if ((b.setsLost - b.setsWon) !== (a.setsLost - a.setsWon)) {
        return (b.setsLost - b.setsWon) - (a.setsLost - a.setsWon);
      }
      return (b.gamesLost - b.gamesWon) - (a.gamesLost - a.gamesWon);
    });

  let rivalMode = 'nemesis';
  let rival = losingOpponents[0] || null;
  if (!rival && allOpponents.length > 0) {
    rivalMode = 'top_rival';
    rival = [...allOpponents].sort((a, b) => {
      if (b.matches !== a.matches) return b.matches - a.matches;
      if (b.wins !== a.wins) return b.wins - a.wins;
      return (b.gamesWon - b.gamesLost) - (a.gamesWon - a.gamesLost);
    })[0];
  }

  const rankInfo = Array.isArray(options?.matches)
    ? { rank: null, totalRanked: 0, leaderboardAvg: null, points: 0 }
    : lookupLeaderboardEntry(player, scopeChatId, { allTime, now, year: targetYear, month: targetMonth });

  const totalMatches = matchWins + matchLosses + matchSplits;
  const totalSets = setsWon + setsLost;
  const avgPtsPerSet = rankInfo.leaderboardAvg !== null
    ? rankInfo.leaderboardAvg
    : null;

  const summary = {
    allTime,
    year: targetYear,
    month: targetMonth,
    totalMatches,
    matchWins,
    matchLosses,
    matchSplits,
    singlesWins,
    singlesLosses,
    singlesSplits,
    doublesWins,
    doublesLosses,
    doublesSplits,
    setsWon,
    setsLost,
    totalSets,
    gamesWon,
    gamesLost,
    tiebreaksWon,
    tiebreaksLost,
    tightSetsWon,
    tightSetsLost,
    bagelsServed,
    bagelsConceded,
    breadsticksServed,
    breadsticksConceded,
    upsetsWon,
    ratingDelta: Math.round(ratingDelta * 100) / 100,
    currentMatchStreakType,
    currentMatchStreakCount,
    longestMatchWinStreak,
    longestSetWinStreak,
    recentForm: formHistory.slice(-8),
    uniquePartners: partnersMap.size,
    uniqueOpponents: opponentsMap.size,
    bestPartner,
    secondPartner,
    rivalMode,
    rival,
    rank: rankInfo.rank,
    totalRanked: rankInfo.totalRanked,
    leaderboardAvg: avgPtsPerSet,
    points: rankInfo.points,
    recentMatches: recentMatches.slice(-4).reverse()
  };

  summary.badges = computeBadges({ summary, rankInfo });
  return summary;
}

function renderMiniAvatarSvg(playerObj, cx, cy, r, accentColor, fallbackGradId, clipId) {
  if (!playerObj) return { defs: '', svg: '' };
  const inner = playerObj.avatarDataUri
    ? `<image href="${escapeXml(playerObj.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${fallbackGradId})"/>
       <text x="${cx}" y="${cy + Math.round(r * 0.34)}" text-anchor="middle" fill="#f8fafc" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${Math.round(r * 0.68)}" font-weight="800">${escapeXml(playerObj.initials || '?')}</text>`;

  return {
    defs: `<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`,
    svg: `
      <circle cx="${cx}" cy="${cy}" r="${r + 3.5}" fill="none" stroke="${accentColor}" stroke-width="2.5"/>
      ${inner}
    `
  };
}

function renderStatsInfographic({ player, summary, groupLabel = null, scopeLabel = '', queryCommand = '!stats' }, options = {}) {
  const W = 1200;
  const padX = 44;
  const innerW = W - padX * 2;
  const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';

  const badges = summary.badges || [];
  const hasBadges = badges.length > 0;
  const recent = summary.recentMatches || [];
  const rowH = 56;
  const rowGap = 10;

  const chemTop = 584;
  const chemHeight = 140;
  const badgeTop = chemTop + chemHeight + 18;
  const listHeaderY = hasBadges ? badgeTop + 74 : chemTop + chemHeight + 40;
  const listTop = listHeaderY + 20;
  const listHeight = recent.length > 0 ? recent.length * rowH + (recent.length - 1) * rowGap : 96;
  const footerLineY = listTop + listHeight + 22;
  const H = footerLineY + 52;

  const displayName = truncateText(player.name || 'Player', 26);
  const showFullName = player.fullName && ratings.keyFor(player.fullName) !== ratings.keyFor(player.name);
  const scopeDescParts = [];
  if (scopeLabel) scopeDescParts.push(scopeLabel);
  if (groupLabel && !summary.allTime) scopeDescParts.push(groupLabel);
  scopeDescParts.push(`${summary.totalMatches} Match${summary.totalMatches === 1 ? '' : 'es'}`);
  if (showFullName) scopeDescParts.unshift(truncateText(player.fullName, 28));
  const scopeDesc = scopeDescParts.join(' • ');

  // Rank & Streak Pills
  const rankBadge = summary.rank
    ? {
        text: `#${summary.rank} OF ${summary.totalRanked} RANKED`,
        bg: summary.rank === 1 ? '#451a03' : '#1e293b',
        border: summary.rank === 1 ? '#d97706' : '#475569',
        color: summary.rank === 1 ? '#fbbf24' : '#e2e8f0'
      }
    : null;

  let streakPill = {
    text: 'NO STREAK YET',
    bg: '#1e293b',
    border: '#475569',
    color: '#cbd5e1'
  };
  if (summary.currentMatchStreakType === 'W' && summary.currentMatchStreakCount > 0) {
    streakPill = {
      text: `ON FIRE: W${summary.currentMatchStreakCount} STREAK`,
      bg: '#052e16',
      border: '#16a34a',
      color: '#34d399'
    };
  } else if (summary.currentMatchStreakType === 'L' && summary.currentMatchStreakCount > 0) {
    streakPill = {
      text: `FORM: L${summary.currentMatchStreakCount} STREAK`,
      bg: '#3f1219',
      border: '#e11d48',
      color: '#fda4af'
    };
  } else if (summary.totalMatches > 0) {
    streakPill = {
      text: `BEST RUN: ${summary.longestMatchWinStreak}W`,
      bg: '#1e293b',
      border: '#475569',
      color: '#cbd5e1'
    };
  }

  // Hero Avatar (left side of hero card)
  const avatarCx = 166;
  const avatarCy = 278;
  const avatarR = 74;
  const heroInnerAvatar = player.avatarDataUri
    ? `<image href="${escapeXml(player.avatarDataUri)}" x="${avatarCx - avatarR}" y="${avatarCy - avatarR}" width="${avatarR * 2}" height="${avatarR * 2}" clip-path="url(#clipMain)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR}" fill="url(#avatarGradMain)"/>
       <text x="${avatarCx}" y="${avatarCy + 18}" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="50" font-weight="800" letter-spacing="2">${escapeXml(player.initials || '?')}</text>`;

  const ratingStr = typeof player.rating === 'number' && Number.isFinite(player.rating)
    ? ratings.formatRating(player.rating)
    : null;
  const deltaNum = summary.ratingDelta || 0;
  const deltaAbsT = Math.round(Math.abs(deltaNum) * 1000);
  const hasDelta = deltaAbsT > 0;
  const deltaStr = deltaNum > 0
    ? (deltaAbsT < 10 ? '▲ <0.01' : `▲ +${ratings.formatRating(deltaNum)}`)
    : (deltaAbsT < 10 ? '▼ <0.01' : `▼ -${ratings.formatRating(Math.abs(deltaNum))}`);
  const deltaColor = deltaNum > 0 ? '#34d399' : '#fda4af';

  // Hero 3 Stats Columns
  const decidedMatches = summary.matchWins + summary.matchLosses;
  const matchWinPct = decidedMatches > 0 ? Math.round((summary.matchWins / decidedMatches) * 100) : 0;
  const matchSub = summary.totalMatches > 0
    ? `${matchWinPct}% WIN${summary.matchSplits > 0 ? ` • ${summary.matchSplits} split` : ''}`
    : 'No matches yet';

  const setWinPct = summary.totalSets > 0 ? Math.round((summary.setsWon / summary.totalSets) * 100) : 0;
  const setSub = summary.leaderboardAvg !== null
    ? `${summary.leaderboardAvg.toFixed(2)} AVG PTS/SET`
    : (summary.totalSets > 0 ? `${setWinPct}% SETS WON` : 'No sets yet');

  const gameDiff = summary.gamesWon - summary.gamesLost;
  const gameDiffStr = gameDiff > 0 ? `+${gameDiff}` : String(gameDiff);
  const gameMarginAvg = summary.totalSets > 0 ? (gameDiff / summary.totalSets) : 0;
  const gameSub = summary.totalSets > 0
    ? `${summary.gamesWon}–${summary.gamesLost} (${gameMarginAvg >= 0 ? '+' : ''}${gameMarginAvg.toFixed(1)}/set)`
    : '0–0 games';

  const heroCols = [
    {
      x: 420,
      label: 'MATCH RECORD',
      val: `${summary.matchWins} – ${summary.matchLosses}`,
      valColor: '#34d399',
      sub: matchSub
    },
    {
      x: 700,
      label: 'SET RECORD',
      val: `${summary.setsWon} – ${summary.setsLost}`,
      valColor: '#7dd3fc',
      sub: setSub
    },
    {
      x: 980,
      label: 'GAMES MARGIN',
      val: gameDiffStr,
      valColor: gameDiff >= 0 ? '#fbbf24' : '#fda4af',
      sub: gameSub
    }
  ];

  // Recent Form strip inside Hero Card (bottom)
  const form = summary.recentForm || [];
  const formDotsSvg = form.length > 0
    ? form.map((res, idx) => {
        const fx = 466 + idx * 38;
        const fy = 382;
        const fill = res === 'W' ? '#059669' : (res === 'L' ? '#e11d48' : '#d97706');
        const isLatest = idx === form.length - 1;
        const ring = isLatest ? `<circle cx="${fx}" cy="${fy}" r="16" fill="none" stroke="#f8fafc" stroke-width="1.8"/>` : '';
        return `
          ${ring}
          <circle cx="${fx}" cy="${fy}" r="13" fill="${fill}"/>
          <text x="${fx}" y="${fy + 4.5}" text-anchor="middle" fill="#ffffff" font-family="${FONT}" font-size="12" font-weight="800">${res}</text>
        `;
      }).join('')
    : `<text x="454" y="387" fill="#64748b" font-family="${FONT}" font-size="15" font-weight="600">Play a recorded match to see your form timeline</text>`;

  // 4 Stat KPI Tiles
  const tbTotal = summary.tiebreaksWon + summary.tiebreaksLost;
  const tbPct = tbTotal > 0 ? Math.round((summary.tiebreaksWon / tbTotal) * 100) : 0;
  const closeStr = (summary.tightSetsWon + summary.tightSetsLost) > 0
    ? `Close ≤2G: ${summary.tightSetsWon}–${summary.tightSetsLost}`
    : 'No tiebreaks or close sets';

  const tiles = [
    {
      title: 'SINGLES | DOUBLES',
      val: `${summary.singlesWins}-${summary.singlesLosses} | ${summary.doublesWins}-${summary.doublesLosses}`,
      sub: `${summary.singlesWins + summary.singlesLosses + summary.singlesSplits}S / ${summary.doublesWins + summary.doublesLosses + summary.doublesSplits}D matches`,
      color: '#7dd3fc'
    },
    {
      title: 'TIEBREAKS & CLUTCH',
      val: `${summary.tiebreaksWon} – ${summary.tiebreaksLost}`,
      sub: tbTotal > 0 ? `${tbPct}% TB • ${closeStr}` : closeStr,
      color: '#fbbf24'
    },
    {
      title: 'BAGELS / BREADSTICKS',
      val: `${summary.bagelsServed} / ${summary.breadsticksServed}`,
      sub: `Conceded: ${summary.bagelsConceded} / ${summary.breadsticksConceded}`,
      color: '#f472b6'
    },
    {
      title: 'UPSETS & RATING MOVE',
      val: `${summary.upsetsWon} UPSET${summary.upsetsWon === 1 ? '' : 'S'}`,
      sub: hasDelta ? `Rating move: ${deltaStr}` : (summary.longestSetWinStreak >= 2 ? `Best set run: ${summary.longestSetWinStreak}W` : 'Rating unchanged'),
      color: '#c084fc'
    }
  ];

  const tilesSvg = tiles.map((card, i) => {
    const gap = 16;
    const cardW = (innerW - gap * 3) / 4;
    const cx = padX + i * (cardW + gap);
    const cy = 442;
    const valFontSize = String(card.val || '').length >= 12 ? 25 : 30;
    return `
      <rect x="${cx}" y="${cy}" width="${cardW}" height="122" rx="18" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.3"/>
      <text x="${cx + 20}" y="${cy + 34}" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.6">${escapeXml(card.title)}</text>
      <text x="${cx + 20}" y="${cy + 78}" fill="${card.color}" font-family="${FONT}" font-size="${valFontSize}" font-weight="800">${escapeXml(card.val)}</text>
      <text x="${cx + 20}" y="${cy + 104}" fill="#cbd5e1" font-family="${FONT}" font-size="15" font-weight="600">${escapeXml(truncateText(card.sub, 30))}</text>
    `;
  }).join('');

  // Chemistry & Rivalry Split Panel
  const halfGap = 16;
  const halfW = (innerW - halfGap) / 2;
  const leftCardX = padX;
  const rightCardX = padX + halfW + halfGap;

  const partnerAvatar = summary.bestPartner
    ? renderMiniAvatarSvg(summary.bestPartner.player, leftCardX + 54, chemTop + 82, 30, '#10b981', 'avatarGradMain', 'clipPartner')
    : { defs: '', svg: '' };
  const rivalAvatar = summary.rival
    ? renderMiniAvatarSvg(summary.rival.player, rightCardX + 54, chemTop + 82, 30, summary.rivalMode === 'nemesis' ? '#f43f5e' : '#38bdf8', 'avatarGradAlt', 'clipRival')
    : { defs: '', svg: '' };

  const bestPartnerHtml = summary.bestPartner
    ? (() => {
        const bp = summary.bestPartner;
        const dec = bp.wins + bp.losses;
        const pct = dec > 0 ? Math.round((bp.wins / dec) * 100) : 0;
        const gDiff = bp.gamesWon - bp.gamesLost;
        const gDiffS = gDiff >= 0 ? `+${gDiff}` : String(gDiff);
        const alsoStr = summary.secondPartner
          ? `Also: ${summary.secondPartner.wins}-${summary.secondPartner.losses} w/ ${truncateText(summary.secondPartner.player.name, 14)}`
          : `${bp.setsWon}-${bp.setsLost} sets together • ${gDiffS} games`;
        return `
          ${partnerAvatar.svg}
          <text x="${leftCardX + 102}" y="${chemTop + 72}" fill="#f8fafc" font-family="${FONT}" font-size="23" font-weight="800">${escapeXml(truncateText(bp.player.name, 20))}</text>
          <text x="${leftCardX + 102}" y="${chemTop + 98}" fill="#6ee7b7" font-family="${FONT}" font-size="16" font-weight="700">${escapeXml(`${bp.wins}–${bp.losses} matches (${pct}% win) • ${gDiffS} games`)}</text>
          <text x="${leftCardX + 102}" y="${chemTop + 122}" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="600">${escapeXml(alsoStr)}</text>
        `;
      })()
    : `<text x="${leftCardX + 24}" y="${chemTop + 86}" fill="#64748b" font-family="${FONT}" font-size="17" font-weight="600">No doubles partners recorded yet in this period</text>`;

  const rivalTitle = summary.rivalMode === 'nemesis' ? 'TOUGHEST NEMESIS' : 'MOST PLAYED RIVAL';
  const rivalTitleColor = summary.rivalMode === 'nemesis' ? '#fda4af' : '#7dd3fc';
  const rivalHtml = summary.rival
    ? (() => {
        const rv = summary.rival;
        const dec = rv.wins + rv.losses;
        const pct = dec > 0 ? Math.round((rv.wins / dec) * 100) : 0;
        const gDiff = rv.gamesWon - rv.gamesLost;
        const gDiffS = gDiff >= 0 ? `+${gDiff}` : String(gDiff);
        const subLine = summary.rivalMode === 'nemesis'
          ? `${rv.setsWon}-${rv.setsLost} sets (${gDiffS} games) • Rematch time!`
          : `Unbeaten vs field • ${rv.setsWon}-${rv.setsLost} sets (${gDiffS}G)`;
        return `
          ${rivalAvatar.svg}
          <text x="${rightCardX + 102}" y="${chemTop + 72}" fill="#f8fafc" font-family="${FONT}" font-size="23" font-weight="800">${escapeXml(truncateText(rv.player.name, 20))}</text>
          <text x="${rightCardX + 102}" y="${chemTop + 98}" fill="${summary.rivalMode === 'nemesis' ? '#fda4af' : '#7dd3fc'}" font-family="${FONT}" font-size="16" font-weight="700">${escapeXml(`${rv.wins}–${rv.losses} vs them (${pct}% win) • ${rv.matches} meeting${rv.matches === 1 ? '' : 's'}`)}</text>
          <text x="${rightCardX + 102}" y="${chemTop + 122}" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="600">${escapeXml(subLine)}</text>
        `;
      })()
    : `<text x="${rightCardX + 24}" y="${chemTop + 86}" fill="#64748b" font-family="${FONT}" font-size="17" font-weight="600">No opponents recorded yet in this period</text>`;

  // Earned Badges Strip
  let badgesSvg = '';
  if (hasBadges) {
    let curBx = padX + 120;
    const pillItems = badges.map((b) => {
      const pw = Math.max(138, b.label.length * 10 + 36);
      const itemX = curBx;
      curBx += pw + 12;
      return `
        <rect x="${itemX}" y="${badgeTop}" width="${pw}" height="34" rx="17" fill="${b.bg}" stroke="${b.border}" stroke-width="1.3"/>
        <text x="${itemX + pw / 2}" y="${badgeTop + 22}" text-anchor="middle" fill="${b.color}" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="0.5">${escapeXml(b.label)}</text>
      `;
    }).join('');
    badgesSvg = `
      <text x="${padX}" y="${badgeTop + 23}" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.8">BADGES</text>
      ${pillItems}
    `;
  }

  // Recent Matches Rows
  const rowsSvg = recent.length > 0
    ? recent.map((m, idx) => {
        const ry = listTop + idx * (rowH + rowGap);
        const isWin = m.outcome === 'W';
        const isSplit = m.outcome === 'S';
        const accent = isSplit ? '#f59e0b' : (isWin ? '#10b981' : '#f43f5e');
        const badgeBg = isSplit ? '#451a03' : (isWin ? '#052e16' : '#3f1219');
        const badgeBorder = isSplit ? '#d97706' : (isWin ? '#16a34a' : '#e11d48');
        const badgeText = isSplit ? '#fbbf24' : (isWin ? '#34d399' : '#fda4af');
        const winLabel = isSplit ? 'SPLIT' : (isWin ? 'WIN' : 'LOSS');

        const tagPill = m.tag
          ? `<rect x="${W - padX - 224}" y="${ry + 15}" width="84" height="26" rx="13" fill="rgba(245, 158, 11, 0.16)" stroke="rgba(245, 158, 11, 0.45)" stroke-width="1"/>
             <text x="${W - padX - 182}" y="${ry + 33}" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="13" font-weight="800">${escapeXml(m.tag)}</text>`
          : '';
        const scoreRightX = m.tag ? W - padX - 242 : W - padX - 146;
        const maxTeamsLen = m.tag ? 38 : 46;

        return `
          <rect x="${padX}" y="${ry}" width="${innerW}" height="${rowH}" rx="14" fill="#172033" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
          <rect x="${padX}" y="${ry + 11}" width="5" height="34" rx="2.5" fill="${accent}"/>
          <text x="${padX + 22}" y="${ry + 34}" fill="#94a3b8" font-family="${FONT}" font-size="17" font-weight="700">${escapeXml(m.dateLabel || 'Match')}</text>
          <rect x="${padX + 98}" y="${ry + 15}" width="84" height="26" rx="8" fill="#0f172a" stroke="rgba(148,163,184,0.2)" stroke-width="1"/>
          <text x="${padX + 140}" y="${ry + 33}" text-anchor="middle" fill="#cbd5e1" font-family="${FONT}" font-size="14" font-weight="700">${escapeXml(m.mode)}</text>
          <text x="${padX + 202}" y="${ry + 35}" fill="#f8fafc" font-family="${FONT}" font-size="19" font-weight="600">${escapeXml(truncateText(m.matchup, maxTeamsLen))}</text>
          ${tagPill}
          <text x="${scoreRightX}" y="${ry + 35}" text-anchor="end" fill="#e2e8f0" font-family="${FONT}" font-size="20" font-weight="800">${escapeXml(truncateText(m.score, 22))}</text>
          <rect x="${W - padX - 124}" y="${ry + 13}" width="104" height="30" rx="15" fill="${badgeBg}" stroke="${badgeBorder}" stroke-width="1.3"/>
          <text x="${W - padX - 72}" y="${ry + 33}" text-anchor="middle" fill="${badgeText}" font-family="${FONT}" font-size="13" font-weight="800">${escapeXml(winLabel)}</text>
        `;
      }).join('')
    : `
      <rect x="${padX}" y="${listTop}" width="${innerW}" height="${listHeight}" rx="16" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
      <text x="${W / 2}" y="${listTop + 56}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="20" font-weight="700">No matches recorded yet for ${escapeXml(displayName)} in this period</text>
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
    <linearGradient id="avatarGradMain" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#059669"/>
      <stop offset="100%" stop-color="#0f766e"/>
    </linearGradient>
    <linearGradient id="avatarGradAlt" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0369a1"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    <clipPath id="clipMain"><circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR}"/></clipPath>
    ${partnerAvatar.defs}
    ${rivalAvatar.defs}
  </defs>

  <rect width="${W}" height="${H}" rx="28" fill="url(#bg)"/>

  <rect x="${padX}" y="34" width="214" height="30" rx="15" fill="rgba(16, 185, 129, 0.14)" stroke="rgba(16, 185, 129, 0.4)" stroke-width="1.2"/>
  <text x="${padX + 107}" y="54" text-anchor="middle" fill="#6ee7b7" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.8">TENBOT PLAYER CARD</text>

  ${rankBadge ? `
    <rect x="${padX + 226}" y="34" width="204" height="30" rx="15" fill="${rankBadge.bg}" stroke="${rankBadge.border}" stroke-width="1.2"/>
    <text x="${padX + 328}" y="54" text-anchor="middle" fill="${rankBadge.color}" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="0.6">${escapeXml(rankBadge.text)}</text>
  ` : ''}

  <text x="${padX}" y="108" fill="#f8fafc" font-family="${FONT}" font-size="40" font-weight="800">${escapeXml(displayName)}</text>
  <text x="${padX}" y="140" fill="#94a3b8" font-family="${FONT}" font-size="19" font-weight="600">${escapeXml(scopeDesc)}</text>

  <rect x="${W - padX - 280}" y="48" width="280" height="54" rx="27" fill="${streakPill.bg}" stroke="${streakPill.border}" stroke-width="1.8"/>
  <text x="${W - padX - 140}" y="82" text-anchor="middle" fill="${streakPill.color}" font-family="${FONT}" font-size="17" font-weight="800" letter-spacing="0.4">${escapeXml(streakPill.text)}</text>

  <rect x="${padX}" y="164" width="${innerW}" height="258" rx="22" fill="url(#heroCard)" stroke="rgba(148,163,184,0.2)" stroke-width="1.5"/>

  <circle cx="${avatarCx}" cy="${avatarCy}" r="${avatarR + 6}" fill="none" stroke="#10b981" stroke-width="4"/>
  ${heroInnerAvatar}

  ${ratingStr ? `
    <rect x="${avatarCx - 86}" y="372" width="${hasDelta ? 98 : 172}" height="28" rx="14" fill="rgba(16, 185, 129, 0.16)" stroke="rgba(16, 185, 129, 0.45)" stroke-width="1"/>
    <text x="${hasDelta ? avatarCx - 37 : avatarCx}" y="391" text-anchor="middle" fill="#6ee7b7" font-family="${FONT}" font-size="14" font-weight="800">${escapeXml(`NTRP ${ratingStr}`)}</text>
    ${hasDelta ? `
      <rect x="${avatarCx + 18}" y="372" width="76" height="28" rx="14" fill="rgba(15, 23, 42, 0.85)" stroke="rgba(148,163,184,0.28)" stroke-width="1"/>
      <text x="${avatarCx + 56}" y="391" text-anchor="middle" fill="${deltaColor}" font-family="${FONT}" font-size="14" font-weight="800">${escapeXml(deltaStr)}</text>
    ` : ''}
  ` : ''}

  <line x1="286" y1="190" x2="286" y2="398" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>

  ${heroCols.map((col) => `
    <text x="${col.x}" y="216" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="15" font-weight="800" letter-spacing="1.2">${escapeXml(col.label)}</text>
    <text x="${col.x}" y="286" text-anchor="middle" fill="${col.valColor}" font-family="${FONT}" font-size="62" font-weight="800">${escapeXml(col.val)}</text>
    <text x="${col.x}" y="320" text-anchor="middle" fill="#cbd5e1" font-family="${FONT}" font-size="16" font-weight="700">${escapeXml(col.sub)}</text>
  `).join('')}

  <line x1="316" y1="346" x2="${W - padX - 24}" y2="346" stroke="rgba(148,163,184,0.14)" stroke-width="1.2"/>
  <text x="316" y="387" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.8">RECENT FORM</text>
  ${formDotsSvg}

  ${tilesSvg}

  <rect x="${leftCardX}" y="${chemTop}" width="${halfW}" height="${chemHeight}" rx="18" fill="#172033" stroke="rgba(16,185,129,0.24)" stroke-width="1.4"/>
  <text x="${leftCardX + 24}" y="${chemTop + 32}" fill="#6ee7b7" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.8">BEST PARTNER</text>
  ${summary.uniquePartners > 1 ? `<text x="${leftCardX + halfW - 22}" y="${chemTop + 32}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="700">${summary.uniquePartners} partners</text>` : ''}
  ${bestPartnerHtml}

  <rect x="${rightCardX}" y="${chemTop}" width="${halfW}" height="${chemHeight}" rx="18" fill="#172033" stroke="${summary.rivalMode === 'nemesis' ? 'rgba(244,63,94,0.26)' : 'rgba(56,189,248,0.24)'}" stroke-width="1.4"/>
  <text x="${rightCardX + 24}" y="${chemTop + 32}" fill="${rivalTitleColor}" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.8">${rivalTitle}</text>
  ${summary.uniqueOpponents > 1 ? `<text x="${rightCardX + halfW - 22}" y="${chemTop + 32}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="700">${summary.uniqueOpponents} opponents</text>` : ''}
  ${rivalHtml}

  ${badgesSvg}

  <text x="${padX}" y="${listHeaderY}" fill="#e2e8f0" font-family="${FONT}" font-size="22" font-weight="800">RECENT MATCHES</text>
  <text x="${W - padX}" y="${listHeaderY}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="16" font-weight="600">${recent.length > 0 ? `Latest ${recent.length} of ${summary.totalMatches} match${summary.totalMatches === 1 ? '' : 'es'}` : 'Recorded match history'}</text>
  ${rowsSvg}

  <line x1="${padX}" y1="${footerLineY}" x2="${W - padX}" y2="${footerLineY}" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
  <text x="${padX}" y="${footerLineY + 30}" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">Includes singles &amp; doubles from retained group scores</text>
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

function formatStatsTextSummary({ player, summary, scopeLabel }) {
  const gameDiff = summary.gamesWon - summary.gamesLost;
  const gameDiffStr = gameDiff > 0 ? `+${gameDiff}` : String(gameDiff);
  const parts = [
    `${player.name} (${scopeLabel}): ${summary.matchWins}-${summary.matchLosses}${summary.matchSplits > 0 ? ` (${summary.matchSplits} split)` : ''} matches`,
    `${summary.setsWon}-${summary.setsLost} sets`,
    `${summary.gamesWon}-${summary.gamesLost} games (${gameDiffStr})`
  ];
  if (summary.rank && summary.leaderboardAvg !== null) {
    parts.push(`Rank #${summary.rank}/${summary.totalRanked} (${summary.leaderboardAvg.toFixed(2)} avg)`);
  }
  if (summary.bestPartner) {
    parts.push(`Best partner: ${summary.bestPartner.player.name} (${summary.bestPartner.wins}-${summary.bestPartner.losses})`);
  }
  return parts.join(', ');
}

async function handleStatsCommand({
  sock = null,
  chatId = null,
  senderJid = null,
  sender = null,
  rawArgs = '',
  mentionedJids = [],
  allTime = false,
  now = new Date(),
  year = undefined,
  month = undefined
} = {}) {
  const parsed = parseStatsArguments(rawArgs, chatId, { senderJid, sender, mentionedJids });
  if (parsed.error) {
    return { text: parsed.error, error: parsed.error };
  }

  const effectiveAllTime = Boolean(allTime || parsed.allTime);
  const summary = computePlayerStats(parsed.player, chatId, {
    allTime: effectiveAllTime,
    now,
    year,
    month
  });

  const avatarTargets = [
    parsed.player,
    summary.bestPartner?.player || null,
    summary.rival?.player || null
  ].filter(Boolean);
  await fetchAvatarsForPlayers(sock, avatarTargets);

  const groupCfg = !effectiveAllTime && chatId && chatId.endsWith('@g.us')
    ? groupsConfig.getGroupConfig(chatId)
    : null;
  const groupLabel = groupCfg?.name || null;
  const scopeLabel = effectiveAllTime
    ? 'All Retained Scores'
    : `${MONTH_NAMES[summary.month]} ${summary.year}`;

  const { buffer } = renderStatsInfographic({
    player: parsed.player,
    summary,
    groupLabel,
    scopeLabel,
    queryCommand: `!stats ${parsed.player.name}${effectiveAllTime ? ' --all' : ''}`
  });

  return {
    image: buffer,
    summary,
    player: parsed.player,
    summaryText: formatStatsTextSummary({ player: parsed.player, summary, scopeLabel })
  };
}

module.exports = {
  parseStatsArguments,
  computePlayerStats,
  renderStatsInfographic,
  handleStatsCommand,
  formatStatsTextSummary,
  computeBadges
};
