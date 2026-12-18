/**
 * Group Badges & Club Superlatives Engine
 * ---------------------------------------
 * Scans group match history (monthly or --all) to crown standout players & pairs
 * across playful superlatives (Group MVP, Streak Master, Giant Killer, Ice in
 * Veins, The Baker, Court Ironman, Stock Rising, Dynamic Duo, Margin Monster)
 * for the unified !leaderboard infographic card and monthly winners summaries.
 */

const stats = require('./stats');
const ratings = require('./ratings');
const namesStore = require('./names');
const h2h = require('./h2h');
const matchupCallouts = require('./matchupCallouts');

const {
  stripInvisible,
  getInitials,
  extractMatchSidesRefs,
  getMatchSets,
  resolveH2hPlayer
} = h2h;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

function resolveGroupEntity(raw, fallbackName = null, chatId = null, ratingChanges = null) {
  const cleanRaw = stripInvisible(raw);
  const resolvedId = typeof stats.resolvePlayerIdForStorage === 'function'
    ? stats.resolvePlayerIdForStorage(cleanRaw, chatId, { onlyIfUnambiguous: false })
    : cleanRaw;
  const isCanonId = typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(resolvedId);
  let key;
  let token;
  if (isCanonId) {
    const norm = stats.normalizeWaRef(resolvedId);
    const canon = namesStore.resolveCanonicalId(norm) || norm;
    key = canon.toLowerCase();
    token = canon;
  } else {
    const canonicalName = typeof stats.resolveCanonicalName === 'function'
      ? stats.resolveCanonicalName(cleanRaw, chatId)
      : cleanRaw;
    key = `name:${(ratings.keyFor(canonicalName) || canonicalName || cleanRaw).toLowerCase()}`;
    token = canonicalName || cleanRaw;
  }

  let displayName = stripInvisible(fallbackName);
  if (!displayName || (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(displayName))) {
    displayName = typeof stats.resolvePlayerDisplayName === 'function'
      ? stats.resolvePlayerDisplayName(resolvedId || cleanRaw, chatId, cleanRaw, ratingChanges)
      : cleanRaw;
  }
  if (!displayName) displayName = cleanRaw || 'Player';

  return {
    key,
    token,
    id: isCanonId ? token : null,
    displayName
  };
}

function isEntityGroupMember(entity, scopeChatId) {
  if (!scopeChatId || !namesStore || typeof namesStore.getGroupMembers !== 'function') return true;
  const memberSet = namesStore.getGroupMembers(scopeChatId);
  if (!memberSet) return true;
  if (entity.id && namesStore.isMemberOfGroup(scopeChatId, entity.id, true)) return true;
  if (entity.displayName && namesStore.isMemberOfGroup(scopeChatId, entity.displayName, true)) return true;
  return false;
}

function buildPreRatingMapForMatch(match) {
  const preMap = new Map();
  if (!Array.isArray(match?.ratingChanges)) return preMap;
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
  return preMap;
}

/**
 * Computes superlative group badges/awards for the target chat & time scope.
 */
function computeGroupBadges(chatId = null, options = {}) {
  const allTime = Boolean(options?.allTime || options?.scope === 'all');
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
    .map((m, idx) => ({ m, idx, ts: m.date ? new Date(m.date).getTime() : 0 }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.ts) ? a.ts : 0;
      const tb = Number.isFinite(b.ts) ? b.ts : 0;
      if (ta !== tb) return ta - tb;
      return a.idx - b.idx;
    })
    .map((item) => item.m);

  const playersMap = new Map();
  const pairsMap = new Map();
  let totalSetsCount = 0;

  const getPlayerStat = (entity, mChatId) => {
    if (!playersMap.has(entity.key)) {
      const profile = resolveH2hPlayer(entity.token, mChatId) || {
        id: entity.id,
        name: entity.displayName,
        fullName: entity.displayName,
        initials: getInitials(entity.displayName),
        avatarJids: []
      };
      if (entity.displayName && (!profile.name || profile.name === 'Player' || entity.displayName !== profile.name)) {
        profile.name = entity.displayName;
        profile.initials = getInitials(entity.displayName);
      }
      playersMap.set(entity.key, {
        key: entity.key,
        entity,
        profile,
        matches: 0,
        matchWins: 0,
        matchLosses: 0,
        matchSplits: 0,
        setsWon: 0,
        setsLost: 0,
        gamesWon: 0,
        gamesLost: 0,
        tiebreaksWon: 0,
        tiebreaksLost: 0,
        tightSetsWon: 0,
        tightSetsLost: 0,
        bagelsServed: 0,
        breadsticksServed: 0,
        currentWinStreak: 0,
        longestWinStreak: 0,
        upsetsWon: 0,
        lowestUnderdogPct: null,
        ratingDelta: 0
      });
    } else if (entity.displayName) {
      playersMap.get(entity.key).profile.name = entity.displayName;
    }
    return playersMap.get(entity.key);
  };

  for (const m of filtered) {
    const mChatId = m.chatId || scopeChatId || null;
    const { side1, side2 } = extractMatchSidesRefs(m);
    if (side1.length === 0 || side2.length === 0) continue;

    const dispSides = typeof stats.resolveMatchDisplaySides === 'function'
      ? stats.resolveMatchDisplaySides(m, mChatId)
      : { winners: side1, losers: side2 };

    const sideAEntities = side1.map((raw, i) => resolveGroupEntity(raw, dispSides.winners?.[i] || null, mChatId, m.ratingChanges));
    const sideBEntities = side2.map((raw, i) => resolveGroupEntity(raw, dispSides.losers?.[i] || null, mChatId, m.ratingChanges));

    const rawSets = getMatchSets(m);
    let setsA = 0;
    let setsB = 0;
    let gamesA = 0;
    let gamesB = 0;
    const perSetStats = [];

    if (rawSets.length === 0) {
      setsA = 1;
      totalSetsCount += 1;
    } else {
      for (let i = 0; i < rawSets.length; i++) {
        const [gA, gB] = rawSets[i];
        gamesA += gA;
        gamesB += gB;
        const w = stats.evaluateSetWinner(gA, gB);
        if (!w) continue;
        totalSetsCount += 1;
        if (w === 'A') setsA += 1;
        else setsB += 1;

        const isSuperTb = rawSets.length >= 3 && i === rawSets.length - 1 && Math.max(gA, gB) >= 10;
        const isTb = (gA === 7 && gB === 6) || (gA === 6 && gB === 7) || isSuperTb;
        const isTight = Math.abs(gA - gB) <= 2;

        perSetStats.push({
          winner: w,
          isTb,
          isTight,
          aBagel: w === 'A' && gA >= 6 && gB === 0,
          bBagel: w === 'B' && gB >= 6 && gA === 0,
          aStick: w === 'A' && gA >= 6 && gB === 1,
          bStick: w === 'B' && gB >= 6 && gA === 1
        });
      }
    }

    let matchOutcome = 'S';
    if (setsA > setsB || (setsA === setsB && gamesA > gamesB)) matchOutcome = 'A';
    else if (setsB > setsA || (setsA === setsB && gamesB > gamesA)) matchOutcome = 'B';

    const preMap = buildPreRatingMapForMatch(m);
    let upsetSide = null;
    let upsetUnderdogPct = null;
    if (matchOutcome === 'A' || matchOutcome === 'B') {
      if (preMap.size > 0) {
        const winRefs = matchOutcome === 'A' ? side1 : side2;
        const loseRefs = matchOutcome === 'A' ? side2 : side1;
        const preOdds = matchupCallouts.computeMatchupOdds(winRefs, loseRefs, { ratingMap: preMap, chatId: mChatId });
        if (preOdds.hasExplicitRatings && preOdds.ratingGap <= -0.05) {
          upsetSide = matchOutcome;
          upsetUnderdogPct = preOdds.pctA;
        }
      }
    }

    const updateSide = (entities, isSideA) => {
      const mySetsW = isSideA ? setsA : setsB;
      const mySetsL = isSideA ? setsB : setsA;
      const myGamesW = isSideA ? gamesA : gamesB;
      const myGamesL = isSideA ? gamesB : gamesA;
      const wonMatch = (isSideA && matchOutcome === 'A') || (!isSideA && matchOutcome === 'B');
      const lostMatch = (isSideA && matchOutcome === 'B') || (!isSideA && matchOutcome === 'A');
      const wonUpset = (isSideA && upsetSide === 'A') || (!isSideA && upsetSide === 'B');

      const seen = new Set();
      const sideStats = [];
      for (const ent of entities) {
        if (!ent.key || seen.has(ent.key)) continue;
        seen.add(ent.key);
        const st = getPlayerStat(ent, mChatId);
        sideStats.push(st);
        st.matches += 1;
        if (wonMatch) {
          st.matchWins += 1;
          st.currentWinStreak += 1;
          st.longestWinStreak = Math.max(st.longestWinStreak, st.currentWinStreak);
        } else if (lostMatch) {
          st.matchLosses += 1;
          st.currentWinStreak = 0;
        } else {
          st.matchSplits += 1;
          st.currentWinStreak = 0;
        }
        st.setsWon += mySetsW;
        st.setsLost += mySetsL;
        st.gamesWon += myGamesW;
        st.gamesLost += myGamesL;

        if (wonUpset) {
          st.upsetsWon += 1;
          if (typeof upsetUnderdogPct === 'number') {
            st.lowestUnderdogPct = st.lowestUnderdogPct === null
              ? upsetUnderdogPct
              : Math.min(st.lowestUnderdogPct, upsetUnderdogPct);
          }
        }

        for (const ps of perSetStats) {
          const iWonSet = (isSideA && ps.winner === 'A') || (!isSideA && ps.winner === 'B');
          if (ps.isTb) {
            if (iWonSet) st.tiebreaksWon += 1;
            else st.tiebreaksLost += 1;
          }
          if (ps.isTight) {
            if (iWonSet) st.tightSetsWon += 1;
            else st.tightSetsLost += 1;
          }
          if ((isSideA && ps.aBagel) || (!isSideA && ps.bBagel)) st.bagelsServed += 1;
          if ((isSideA && ps.aStick) || (!isSideA && ps.bStick)) st.breadsticksServed += 1;
        }
      }

      if (sideStats.length === 2) {
        const sortedPair = [...sideStats].sort((a, b) => a.key.localeCompare(b.key));
        const pKey = `${sortedPair[0].key}__${sortedPair[1].key}`;
        if (!pairsMap.has(pKey)) {
          pairsMap.set(pKey, {
            key: pKey,
            players: [sortedPair[0], sortedPair[1]],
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
        const pEntry = pairsMap.get(pKey);
        pEntry.matches += 1;
        if (wonMatch) pEntry.wins += 1;
        else if (lostMatch) pEntry.losses += 1;
        else pEntry.splits += 1;
        pEntry.setsWon += mySetsW;
        pEntry.setsLost += mySetsL;
        pEntry.gamesWon += myGamesW;
        pEntry.gamesLost += myGamesL;
      }
    };

    updateSide(sideAEntities, true);
    updateSide(sideBEntities, false);

    if (Array.isArray(m.ratingChanges)) {
      for (const rc of m.ratingChanges) {
        if ((!rc?.id && !rc?.name) || typeof rc.delta !== 'number' || !Number.isFinite(rc.delta)) continue;
        const ent = resolveGroupEntity(rc.id || rc.name, rc.name, mChatId, m.ratingChanges);
        if (playersMap.has(ent.key)) {
          playersMap.get(ent.key).ratingDelta += rc.delta;
        }
      }
    }
  }

  const eligiblePlayers = [...playersMap.values()].filter((p) => isEntityGroupMember(p.entity, scopeChatId));

  let leaderboard = [];
  if (!Array.isArray(options?.matches)) {
    const rawBoard = stats.getLeaderboard(scopeChatId, {
      allTime,
      now,
      year: targetYear,
      month: targetMonth,
      skipPrune: true
    }) || [];
    leaderboard = rawBoard.filter((entry) => {
      if (!scopeChatId || !namesStore.getGroupMembers(scopeChatId)) return true;
      const candidate = entry.id || entry.name;
      return namesStore.isMemberOfGroup(scopeChatId, candidate, true) || namesStore.isMemberOfGroup(scopeChatId, entry.name, true);
    });
  }

  const awards = [];

  // 1. Group MVP (#1 Leaderboard)
  if (leaderboard.length >= 2 && leaderboard[0].matches >= 1) {
    const top = leaderboard[0];
    const matchedStat = eligiblePlayers.find((p) =>
      (top.id && p.entity.id && top.id.toLowerCase() === p.entity.id.toLowerCase()) ||
      ratings.keyFor(p.profile.name) === ratings.keyFor(top.name)
    ) || getPlayerStat(resolveGroupEntity(top.id || top.name, top.name, scopeChatId), scopeChatId);
    const diff = (top.gamesWon || 0) - (top.gamesLost || 0);
    const diffStr = diff > 0 ? `+${diff}` : String(diff);
    awards.push({
      id: 'mvp',
      emoji: '👑',
      badge: 'GROUP MVP',
      title: 'Leaderboard #1',
      accent: '#f59e0b',
      players: [matchedStat.profile],
      winnerName: matchedStat.profile.name,
      statLine: `${Number(top.score || 0).toFixed(2)} avg • ${top.wins}W–${top.losses}L sets`,
      subLine: `${top.matches} match${top.matches === 1 ? '' : 'es'} • ${diffStr} games`
    });
  }

  // 2. Streak Master
  const streakCandidates = eligiblePlayers
    .filter((p) => p.longestWinStreak >= 2)
    .sort((a, b) => {
      if (b.longestWinStreak !== a.longestWinStreak) return b.longestWinStreak - a.longestWinStreak;
      if (b.currentWinStreak !== a.currentWinStreak) return b.currentWinStreak - a.currentWinStreak;
      return b.matchWins - a.matchWins;
    });
  if (streakCandidates.length > 0) {
    const w = streakCandidates[0];
    const activeNote = w.currentWinStreak === w.longestWinStreak ? 'Active run!' : `${w.matchWins}W–${w.matchLosses}L overall`;
    awards.push({
      id: 'streak_master',
      emoji: '🔥',
      badge: 'STREAK MASTER',
      title: 'Hot Hand',
      accent: '#ef4444',
      players: [w.profile],
      winnerName: w.profile.name,
      statLine: `${w.longestWinStreak}-Match Win Streak`,
      subLine: activeNote
    });
  }

  // 3. Giant Killer
  const upsetCandidates = eligiblePlayers
    .filter((p) => p.upsetsWon >= 1)
    .sort((a, b) => {
      if (b.upsetsWon !== a.upsetsWon) return b.upsetsWon - a.upsetsWon;
      const pctA = a.lowestUnderdogPct ?? 99;
      const pctB = b.lowestUnderdogPct ?? 99;
      if (pctA !== pctB) return pctA - pctB;
      return b.matchWins - a.matchWins;
    });
  if (upsetCandidates.length > 0) {
    const w = upsetCandidates[0];
    const shockStr = w.lowestUnderdogPct !== null ? `Biggest shock: ${w.lowestUnderdogPct}% underdog` : 'Lower-rated victories';
    awards.push({
      id: 'giant_killer',
      emoji: '🚨',
      badge: 'GIANT KILLER',
      title: 'Upset Hunter',
      accent: '#a855f7',
      players: [w.profile],
      winnerName: w.profile.name,
      statLine: `${w.upsetsWon} Upset Win${w.upsetsWon === 1 ? '' : 's'}`,
      subLine: shockStr
    });
  }

  // 4. Ice in Veins (Clutch sets: tiebreaks + tight <=2-game sets)
  const clutchCandidates = eligiblePlayers
    .filter((p) => {
      const wClutch = p.tiebreaksWon + p.tightSetsWon;
      const lClutch = p.tiebreaksLost + p.tightSetsLost;
      return wClutch >= 2 && (wClutch + lClutch) >= 2 && wClutch > lClutch;
    })
    .sort((a, b) => {
      const netA = (a.tiebreaksWon + a.tightSetsWon) - (a.tiebreaksLost + a.tightSetsLost);
      const netB = (b.tiebreaksWon + b.tightSetsWon) - (b.tiebreaksLost + b.tightSetsLost);
      if (netB !== netA) return netB - netA;
      if (b.tiebreaksWon !== a.tiebreaksWon) return b.tiebreaksWon - a.tiebreaksWon;
      return b.tightSetsWon - a.tightSetsWon;
    });
  if (clutchCandidates.length > 0) {
    const w = clutchCandidates[0];
    const wC = w.tiebreaksWon + w.tightSetsWon;
    const lC = w.tiebreaksLost + w.tightSetsLost;
    const tbStr = (w.tiebreaksWon + w.tiebreaksLost) > 0
      ? `Tiebreaks: ${w.tiebreaksWon}–${w.tiebreaksLost}`
      : 'Decided by ≤2 games';
    awards.push({
      id: 'clutch',
      emoji: '🧊',
      badge: 'ICE IN VEINS',
      title: 'Clutch Performer',
      accent: '#38bdf8',
      players: [w.profile],
      winnerName: w.profile.name,
      statLine: `${wC}–${lC} in Tight Sets`,
      subLine: tbStr
    });
  }

  // 5. The Baker (6-0 bagels & 6-1 breadsticks)
  const bakerCandidates = eligiblePlayers
    .filter((p) => p.bagelsServed + p.breadsticksServed >= 1)
    .sort((a, b) => {
      const scoreA = a.bagelsServed * 2 + a.breadsticksServed;
      const scoreB = b.bagelsServed * 2 + b.breadsticksServed;
      if (scoreB !== scoreA) return scoreB - scoreA;
      return (b.gamesWon - b.gamesLost) - (a.gamesWon - a.gamesLost);
    });
  if (bakerCandidates.length > 0) {
    const w = bakerCandidates[0];
    const parts = [];
    if (w.bagelsServed > 0) parts.push(`${w.bagelsServed} Bagel${w.bagelsServed === 1 ? '' : 's'} (6-0)`);
    if (w.breadsticksServed > 0) parts.push(`${w.breadsticksServed} Stick${w.breadsticksServed === 1 ? '' : 's'} (6-1)`);
    awards.push({
      id: 'baker',
      emoji: '🥯',
      badge: 'THE BAKER',
      title: 'Dominant Sets',
      accent: '#ec4899',
      players: [w.profile],
      winnerName: w.profile.name,
      statLine: parts.join(' • '),
      subLine: `${w.setsWon}W–${w.setsLost}L sets overall`
    });
  }

  // 6. Dynamic Duo (Best Doubles Pairing)
  const duoCandidates = [...pairsMap.values()]
    .filter((pair) =>
      pair.matches >= 2 &&
      pair.wins > pair.losses &&
      isEntityGroupMember(pair.players[0].entity, scopeChatId) &&
      isEntityGroupMember(pair.players[1].entity, scopeChatId)
    )
    .sort((a, b) => {
      const netA = a.wins - a.losses;
      const netB = b.wins - b.losses;
      if (netB !== netA) return netB - netA;
      if (b.wins !== a.wins) return b.wins - a.wins;
      if ((b.setsWon - b.setsLost) !== (a.setsWon - a.setsLost)) return (b.setsWon - b.setsLost) - (a.setsWon - a.setsLost);
      return (b.gamesWon - b.gamesLost) - (a.gamesWon - a.gamesLost);
    });
  if (duoCandidates.length > 0) {
    const d = duoCandidates[0];
    const gDiff = d.gamesWon - d.gamesLost;
    const gStr = gDiff > 0 ? `+${gDiff}` : String(gDiff);
    awards.push({
      id: 'dynamic_duo',
      emoji: '🤝',
      badge: 'DYNAMIC DUO',
      title: 'Top Doubles Pair',
      accent: '#14b8a6',
      players: [d.players[0].profile, d.players[1].profile],
      winnerName: `${d.players[0].profile.name} & ${d.players[1].profile.name}`,
      statLine: `${d.wins}–${d.losses} Together (${d.setsWon}–${d.setsLost} sets)`,
      subLine: `${gStr} game differential`
    });
  }

  // 7. Stock Rising (Biggest Positive Rating Gain)
  const stockCandidates = eligiblePlayers
    .filter((p) => p.ratingDelta >= 0.03)
    .sort((a, b) => {
      if (Math.abs(b.ratingDelta - a.ratingDelta) > 1e-6) return b.ratingDelta - a.ratingDelta;
      return b.matchWins - a.matchWins;
    });
  if (stockCandidates.length > 0) {
    const w = stockCandidates[0];
    awards.push({
      id: 'most_improved',
      emoji: '📈',
      badge: 'STOCK RISING',
      title: 'Top Rating Climber',
      accent: '#22c55e',
      players: [w.profile],
      winnerName: w.profile.name,
      statLine: `+${ratings.formatRating(w.ratingDelta)} Rating Gain`,
      subLine: `${w.matchWins}W–${w.matchLosses}L in ${w.matches} matches`
    });
  }

  // 8. Court Ironman (Most Matches / Sets Played)
  const ironmanCandidates = eligiblePlayers
    .filter((p) => p.matches >= 2)
    .sort((a, b) => {
      if (b.matches !== a.matches) return b.matches - a.matches;
      const setsA = a.setsWon + a.setsLost;
      const setsB = b.setsWon + b.setsLost;
      if (setsB !== setsA) return setsB - setsA;
      return (b.gamesWon + b.gamesLost) - (a.gamesWon + a.gamesLost);
    });
  if (ironmanCandidates.length > 0) {
    const w = ironmanCandidates[0];
    const totalS = w.setsWon + w.setsLost;
    const totalG = w.gamesWon + w.gamesLost;
    awards.push({
      id: 'ironman',
      emoji: '🏋️',
      badge: 'COURT IRONMAN',
      title: 'Most Active',
      accent: '#94a3b8',
      players: [w.profile],
      winnerName: w.profile.name,
      statLine: `${w.matches} Matches • ${totalS} Sets`,
      subLine: `${totalG} total games played`
    });
  }

  // 9. Margin Monster (only add if fewer than 8 awards so grid stays sleek)
  if (awards.length < 8) {
    const domCandidates = eligiblePlayers
      .filter((p) => (p.gamesWon - p.gamesLost) >= 4)
      .sort((a, b) => {
        const dA = a.gamesWon - a.gamesLost;
        const dB = b.gamesWon - b.gamesLost;
        if (dB !== dA) return dB - dA;
        return b.gamesWon - a.gamesWon;
      });
    if (domCandidates.length > 0) {
      const w = domCandidates[0];
      const d = w.gamesWon - w.gamesLost;
      awards.push({
        id: 'dominator',
        emoji: '🚀',
        badge: 'MARGIN MONSTER',
        title: 'Best Game Diff',
        accent: '#6366f1',
        players: [w.profile],
        winnerName: w.profile.name,
        statLine: `+${d} Games (${w.gamesWon}–${w.gamesLost})`,
        subLine: `${w.setsWon}W–${w.setsLost}L sets`
      });
    }
  }

  const finalAwards = awards.slice(0, 8);
  const scopeLabel = allTime ? 'ALL-TIME HONORS' : `${MONTH_NAMES[targetMonth].toUpperCase()} ${targetYear}`;

  return {
    allTime,
    year: targetYear,
    month: targetMonth,
    scopeLabel,
    totalMatches: filtered.length,
    totalSets: totalSetsCount,
    activePlayers: eligiblePlayers.length,
    awards: finalAwards
  };
}

function formatGroupBadgesTextSummary(summary, { maxAwards = 8, includeHeader = true } = {}) {
  if (!summary || !Array.isArray(summary.awards) || summary.awards.length === 0) {
    return '';
  }
  const subset = summary.awards.slice(0, maxAwards);
  const lines = subset.map(
    (a) => `${a.emoji} *${a.badge}* — *${a.winnerName}* (${a.statLine})`
  );
  if (!includeHeader) return lines.join('\n');
  const titleScope = summary.allTime ? 'All-Time' : `${MONTH_NAMES[summary.month]} ${summary.year}`;
  return [
    `🏅 *Group Superlatives (${titleScope})*`,
    ...lines
  ].join('\n');
}

module.exports = {
  computeGroupBadges,
  formatGroupBadgesTextSummary
};
