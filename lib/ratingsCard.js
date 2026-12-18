/**
 * Adaptive Visual Ratings Infographic Generator (!ratings)
 * ---------------------------------------------------------
 * Generates adaptive dark-navy PNG infographics via @resvg/resvg-js:
 *  - <= 15 players: Single-column tier-grouped NTRP ladder + Club Distribution Spectrum
 *  - 16–24 players: Compact 2-column Ticker Grid + 4 KPI tiles + Tier Ratio Bar
 *  - 25–48 players: High-density 3-column Roster Matrix + 6-bucket Distribution Histogram
 *  - > 48 players:  Auto-paginated 3-column matrices across multiple PNG pages
 *  - !ratings <player>: Single-Player Scout & Rating Trajectory card (match sparkline + doubles window)
 *
 * Also supports `--text` (`-t`), tier filtering (`4.0+`, `3.5`, `3.0`, `<3.0`), and `active` filtering.
 */

const { Resvg } = require('@resvg/resvg-js');

const ratings = require('./ratings');
const stats = require('./stats');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const playerActivity = require('./playerActivity');
const h2h = require('./h2h');
const { formatRatings, handleGetRatings } = require('./commands/player/ratings');

const {
  stripInvisible,
  escapeXml,
  truncateText,
  getInitials,
  resolveH2hPlayer,
  fetchAvatarsForPlayers,
  playerMatchesRef,
  extractMatchSidesRefs,
  formatShortDate,
  BUNDLED_FONT_FILES,
  SELF_WORDS
} = h2h;

const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';
const CARD_WIDTH = 1200;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_PLAYERS_PER_PAGE = 48;

const TIER_FILTERS = [
  {
    key: '4.0+',
    label: '4.0+ ELITE',
    patterns: ['4.0+', '4+', '4.0', '4', 'elite'],
    matches: (r) => r >= 4.0
  },
  {
    key: '3.5+',
    label: '3.5+ COMPETITIVE & ELITE',
    patterns: ['3.5+'],
    matches: (r) => r >= 3.5
  },
  {
    key: '3.5',
    label: '3.5–3.99 COMPETITIVE',
    patterns: ['3.5', '3.5-3.99', '3.50-3.99', 'competitive'],
    matches: (r) => r >= 3.5 && r < 4.0
  },
  {
    key: '3.0+',
    label: '3.0+ CHALLENGER & UP',
    patterns: ['3.0+', '3+'],
    matches: (r) => r >= 3.0
  },
  {
    key: '3.0',
    label: '3.0–3.49 CHALLENGER',
    patterns: ['3.0', '3', '3.0-3.49', '3.00-3.49', 'challenger'],
    matches: (r) => r >= 3.0 && r < 3.5
  },
  {
    key: '<3.0',
    label: '<3.0 DEVELOPING',
    patterns: ['<3.0', '<3', 'under3', 'under3.0', '<=2.99', '2.5', 'developing'],
    matches: (r) => r < 3.0
  }
];

function parseTierToken(token) {
  const norm = String(token || '').trim().toLowerCase();
  if (!norm) return null;
  for (const tf of TIER_FILTERS) {
    if (tf.patterns.includes(norm)) {
      return tf;
    }
  }
  return null;
}

/**
 * Parses `!ratings` arguments into flags, filters, and optional player query.
 */
function parseRatingsArguments(rawArgs = '') {
  const clean = stripInvisible(rawArgs);
  if (!clean) {
    return {
      textOnly: false,
      activeOnly: false,
      tierFilter: null,
      playerQuery: null
    };
  }

  let textOnly = false;
  let activeOnly = false;
  let tierFilter = null;
  const remaining = [];

  const tokens = clean.split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === '--text' || low === '-t' || low === 'text') {
      textOnly = true;
      continue;
    }
    if (low === 'active' || low === '--active' || low === '-a') {
      activeOnly = true;
      continue;
    }
    const tf = !tierFilter ? parseTierToken(low) : null;
    if (tf) {
      tierFilter = tf;
      continue;
    }
    remaining.push(tok);
  }

  const playerQuery = remaining.length > 0 ? remaining.join(' ').trim() : null;
  return {
    textOnly,
    activeOnly,
    tierFilter,
    playerQuery
  };
}

function tierColor(rating) {
  if (rating >= 4.0) {
    return {
      main: '#f59e0b',
      soft: '#fbbf24',
      bg: 'rgba(245,158,11,0.14)',
      border: 'rgba(245,158,11,0.45)',
      label: '4.0+ ELITE'
    };
  }
  if (rating >= 3.5) {
    return {
      main: '#38bdf8',
      soft: '#7dd3fc',
      bg: 'rgba(56,189,248,0.14)',
      border: 'rgba(56,189,248,0.45)',
      label: '3.5 COMPETITIVE'
    };
  }
  if (rating >= 3.0) {
    return {
      main: '#10b981',
      soft: '#34d399',
      bg: 'rgba(16,185,129,0.14)',
      border: 'rgba(16,185,129,0.45)',
      label: '3.0 CHALLENGER'
    };
  }
  return {
    main: '#a855f7',
    soft: '#c084fc',
    bg: 'rgba(168,85,247,0.14)',
    border: 'rgba(168,85,247,0.45)',
    label: '<3.0 DEVELOPING'
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function clampRating(val) {
  const min = typeof ratings.MIN_RATING === 'number' ? ratings.MIN_RATING : 2.5;
  const max = typeof ratings.MAX_RATING === 'number' ? ratings.MAX_RATING : 4.5;
  return round2(Math.max(min, Math.min(max, Number(val) || min)));
}

function clampRating3(val) {
  const min = typeof ratings.MIN_RATING === 'number' ? ratings.MIN_RATING : 2.5;
  const max = typeof ratings.MAX_RATING === 'number' ? ratings.MAX_RATING : 4.5;
  return round3(Math.max(min, Math.min(max, Number(val) || min)));
}

function formatDeltaMag(val) {
  const absT = Math.round(Math.abs(Number(val) || 0) * 1000);
  if (absT === 0) return '0.00';
  if (absT < 10) return '<0.01';
  return ratings.formatRating(absT / 1000);
}

function filterRatingsBoardForChat(board, chatId = null) {
  if (!Array.isArray(board) || board.length === 0) return [];
  const groupMembers = chatId ? namesStore.getGroupMembers(chatId) : null;
  const isGroup = Boolean(chatId && typeof chatId === 'string' && chatId.endsWith('@g.us'));

  if (groupMembers && groupMembers.size > 0) {
    return board.filter((p) => {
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
    });
  }

  if (isGroup) {
    return board.filter((p) => {
      if (Array.isArray(p.groups) && p.groups.length > 0) {
        return p.groups.includes(chatId);
      }
      return typeof namesStore.isIdAllowedInChat === 'function'
        ? namesStore.isIdAllowedInChat(p.id, chatId)
        : true;
    });
  }

  return board;
}

function buildIdentityKeysForRow(row, chatId = null) {
  const keys = new Set();
  const add = (val) => {
    if (!val || typeof val !== 'string') return;
    const clean = stripInvisible(val).toLowerCase();
    if (!clean) return;
    keys.add(clean);
    if (clean.includes('@')) {
      keys.add(clean.split('@')[0]);
    }
    const base = clean.includes('::') ? clean.split('::')[0] : null;
    if (base) keys.add(base);
  };

  add(row.id);
  add(row.name);
  add(row.displayName);
  if (row.id) {
    const canon = namesStore.resolveCanonicalId ? namesStore.resolveCanonicalId(row.id) : null;
    add(canon);
    const pn = namesStore.getPnByLid ? namesStore.getPnByLid(row.id) : null;
    add(pn);
    const regName = namesStore.getName ? namesStore.getName(row.id) : null;
    add(regName);
    const fullName = namesStore.getFullName ? namesStore.getFullName(row.id) : null;
    add(fullName);
    const aliases = namesStore.getAliases ? namesStore.getAliases(row.id, chatId) : [];
    for (const a of aliases || []) add(a);
  }
  return keys;
}

function computeGroupMatchDeltas(rows, scopeChatId = null, nowMs = Date.now()) {
  const matches = stats.loadGroupScores(scopeChatId) || [];
  const cutoff30d = nowMs - 30 * MS_PER_DAY;
  const rowKeys = rows.map((r) => ({
    row: r,
    keys: buildIdentityKeysForRow(r, scopeChatId)
  }));

  const statsByRowId = new Map();
  for (const r of rows) {
    statsByRowId.set(r.id, { delta30d: 0, matchCount: 0 });
  }

  for (const m of matches) {
    if (!m || typeof m !== 'object') continue;
    const ts = m.date ? new Date(m.date).getTime() : 0;
    const in30d = !Number.isFinite(ts) || ts <= 0 ? true : ts >= cutoff30d;
    const changes = Array.isArray(m.ratingChanges) ? m.ratingChanges : [];
    const matchedThisMatch = new Set();

    for (const rc of changes) {
      if (!rc) continue;
      const rcCandidates = [
        rc.id ? stripInvisible(rc.id).toLowerCase() : null,
        rc.name ? stripInvisible(rc.name).toLowerCase() : null,
        rc.id && namesStore.resolveCanonicalId ? stripInvisible(namesStore.resolveCanonicalId(rc.id) || '').toLowerCase() : null
      ].filter(Boolean);

      for (const { row, keys } of rowKeys) {
        if (rcCandidates.some((c) => keys.has(c))) {
          const entry = statsByRowId.get(row.id);
          if (in30d && typeof rc.delta === 'number' && Number.isFinite(rc.delta)) {
            entry.delta30d = round3(entry.delta30d + rc.delta);
          }
          if (!matchedThisMatch.has(row.id)) {
            entry.matchCount += 1;
            matchedThisMatch.add(row.id);
          }
          break;
        }
      }
    }

    // Count matches without ratingChanges where player appeared on winner/loser side
    const sides = extractMatchSidesRefs(m);
    for (const { row, keys } of rowKeys) {
      if (matchedThisMatch.has(row.id)) continue;
      const sideRefs = [...(sides.side1 || []), ...(sides.side2 || [])]
        .map((s) => stripInvisible(s).toLowerCase())
        .filter(Boolean);
      if (sideRefs.some((ref) => keys.has(ref))) {
        statsByRowId.get(row.id).matchCount += 1;
        matchedThisMatch.add(row.id);
      }
    }
  }

  return statsByRowId;
}

function buildInactiveSetForChat(scopeChatId = null) {
  const inactiveIds = new Set();
  if (!scopeChatId || typeof playerActivity?.getInactivePlayers !== 'function') {
    return inactiveIds;
  }
  try {
    const res = playerActivity.getInactivePlayers({ groupJid: scopeChatId });
    for (const p of res?.inactivePlayers || []) {
      if (p.id) inactiveIds.add(String(p.id).toLowerCase());
      if (p.name) inactiveIds.add(String(p.name).toLowerCase());
    }
  } catch (_) {}
  return inactiveIds;
}

function resolveProfileForRatingRow(row, scopeChatId) {
  const token = row.id || row.name;
  const resolved = resolveH2hPlayer(token, scopeChatId);
  if (resolved) {
    if (row.displayName && (!resolved.name || resolved.name === 'Player')) {
      resolved.name = row.displayName;
      resolved.initials = getInitials(row.displayName);
    }
    return resolved;
  }
  const name = row.displayName || row.name || 'Player';
  return {
    id: row.id || null,
    name,
    fullName: name,
    initials: getInitials(name),
    avatarJids: []
  };
}

/**
 * Builds structured group ratings data for infographic rendering & plain-text fallback.
 */
function buildGroupRatingsCardData(chatId = null, options = {}) {
  const scopeChatId = chatId && chatId.endsWith('@g.us') ? chatId : null;
  const nowMs = options.now instanceof Date ? options.now.getTime() : (Number.isFinite(options.now) ? options.now : Date.now());
  const rawBoard = ratings.getAllRatings(scopeChatId) || [];
  const rawPlayersMap = ratings.load()?.players || {};
  const scopedBoard = filterRatingsBoardForChat(rawBoard, scopeChatId);

  const enrichedAll = scopedBoard
    .map((p) => {
      const displayName = (p.id && typeof namesStore.getDisplayName === 'function'
        ? namesStore.getDisplayName(p.id, scopeChatId)
        : null) || p.name;
      const rawEntry = rawPlayersMap[p.id] || {};
      const isTr = Boolean(p.tennisRecordUrl && rawEntry.tennisRecord !== false);
      const providerId = rawEntry.ratingProvider || p.ratingProvider || (typeof ratings.inferProviderFromUrl === 'function' ? ratings.inferProviderFromUrl(p.tennisRecordUrl) : null);
      const source = isTr
        ? (providerId === 'thetennisdesk' ? 'TTD' : 'TR')
        : 'LOCAL';
      const profile = resolveProfileForRatingRow({ ...p, displayName }, scopeChatId);
      return {
        ...p,
        displayName,
        isTr,
        providerId: providerId || null,
        source,
        profile
      };
    })
    .sort((a, b) => b.rating - a.rating || a.displayName.localeCompare(b.displayName));

  // Apply optional active & tier filters
  const activeOnly = Boolean(options.activeOnly);
  const tierFilter = options.tierFilter || null;
  const inactiveSet = activeOnly ? buildInactiveSetForChat(scopeChatId) : new Set();

  let filtered = enrichedAll.filter((p) => {
    if (activeOnly) {
      const idLow = (p.id || '').toLowerCase();
      const nameLow = (p.displayName || p.name || '').toLowerCase();
      if (inactiveSet.has(idLow) || inactiveSet.has(nameLow)) {
        return false;
      }
    }
    if (tierFilter && typeof tierFilter.matches === 'function') {
      return tierFilter.matches(p.rating);
    }
    return true;
  });

  const deltaMap = computeGroupMatchDeltas(filtered, scopeChatId, nowMs);
  filtered = filtered.map((p, idx) => {
    const mStats = deltaMap.get(p.id) || { delta30d: 0, matchCount: 0 };
    return {
      ...p,
      rank: idx + 1,
      delta: mStats.delta30d,
      matches: mStats.matchCount
    };
  });

  const totalPlayers = filtered.length;
  const totalUnfiltered = enrichedAll.length;
  const sumRating = filtered.reduce((acc, p) => acc + p.rating, 0);
  const avgRating = totalPlayers > 0 ? round3(sumRating / totalPlayers) : 0;
  const medianRating = totalPlayers > 0
    ? (totalPlayers % 2 === 1
        ? filtered[(totalPlayers - 1) >> 1].rating
        : round3((filtered[totalPlayers / 2 - 1].rating + filtered[totalPlayers / 2].rating) / 2))
    : 0;
  const maxRating = filtered[0]?.rating || 0;
  const minRating = filtered[totalPlayers - 1]?.rating || 0;
  const scoredCount = filtered.filter((p) => p.matches > 0).length;
  const trCount = filtered.filter((p) => p.isTr).length;
  const localCount = totalPlayers - trCount;
  const trPct = totalPlayers > 0 ? Math.round((trCount / totalPlayers) * 100) : 0;

  let hottestClimber = null;
  for (const p of filtered) {
    if (p.delta > 0 && (!hottestClimber || p.delta > hottestClimber.delta)) {
      hottestClimber = p;
    }
  }
  const mostActive = filtered.reduce((best, p) => {
    if (!best || p.matches > best.matches) return p;
    return best;
  }, null);

  const tierCounts = {
    elite: filtered.filter((p) => p.rating >= 4.0).length,
    competitive: filtered.filter((p) => p.rating >= 3.5 && p.rating < 4.0).length,
    challenger: filtered.filter((p) => p.rating >= 3.0 && p.rating < 3.5).length,
    developing: filtered.filter((p) => p.rating < 3.0).length
  };

  const groupCfg = scopeChatId ? groupsConfig.getGroupConfig(scopeChatId) : null;
  const groupLabel = groupCfg?.name || null;

  return {
    scopeChatId,
    groupLabel,
    activeOnly,
    tierFilter,
    totalPlayers,
    totalUnfiltered,
    avgRating,
    medianRating,
    minRating,
    maxRating,
    scoredCount,
    trCount,
    localCount,
    trPct,
    hottestClimber,
    mostActive: mostActive && mostActive.matches > 0 ? mostActive : null,
    highestRated: filtered[0] || null,
    tierCounts,
    rows: filtered
  };
}

function resolveTargetPlayerForRatings(query, { chatId = null, sender = null, senderJid = null, mentionedJids = [] } = {}) {
  const effectiveChatId = chatId && chatId.endsWith('@g.us') ? chatId : null;
  const qKey = ratings.keyFor(query);
  const isSelf = SELF_WORDS.has(qKey) || qKey === 'my';
  const lookupName = isSelf
    ? (sender && sender !== 'Someone' ? sender : (senderJid ? namesStore.getName(senderJid) || query : query))
    : query;
  const lookupJid = isSelf ? (senderJid || null) : null;
  const isExplicitRef = typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(lookupName);

  const profile = resolveH2hPlayer(query, effectiveChatId, { sender, senderJid, mentionedJids });
  const nameMatch = !isSelf
    ? (namesStore.findIdByNameOrAlias(lookupName, effectiveChatId) ||
        (effectiveChatId && isExplicitRef ? namesStore.findIdByNameOrAlias(lookupName, null) : null))
    : (senderJid ? namesStore.findIdByNameOrAlias(senderJid, null) : null);

  const candidateId = nameMatch?.id || profile?.id || lookupJid || null;
  const found = ratings.findPlayer(lookupName, candidateId, null, effectiveChatId);
  if (!found || !found.entry) {
    return { notFound: true, lookupName, effectiveChatId };
  }

  // Verify group isolation if in a group chat (must not leak players from other groups)
  if (effectiveChatId) {
    const groupData = buildGroupRatingsCardData(effectiveChatId);
    const inGroup = groupData.rows.find((r) => r.id === found.key);
    if (!inGroup) {
      return { notFound: true, lookupName, effectiveChatId };
    }
    return {
      notFound: false,
      playerRow: inGroup,
      groupData,
      effectiveChatId,
      isSelf
    };
  }

  // DM/global view
  const allData = buildGroupRatingsCardData(null);
  const inAll = allData.rows.find((r) => r.id === found.key);
  if (inAll) {
    return {
      notFound: false,
      playerRow: inAll,
      groupData: allData,
      effectiveChatId: null,
      isSelf
    };
  }

  return { notFound: true, lookupName, effectiveChatId };
}

/**
 * Builds Single-Player Scout & Trajectory card data for `!ratings <player>`.
 */
function buildPlayerRatingsCardData(query, options = {}) {
  const resolved = resolveTargetPlayerForRatings(query, options);
  if (resolved.notFound) {
    return resolved;
  }

  const { playerRow, groupData, effectiveChatId, isSelf } = resolved;
  const matches = stats.loadGroupScores(effectiveChatId) || [];
  const rawEntry = (ratings.load()?.players || {})[playerRow.id] || {};
  const isTr = playerRow.isTr;
  const providerName = playerRow.providerId === 'thetennisdesk' ? 'The Tennis Desk' : 'TennisRecord';

  let sourceLabel = 'Local Rating';
  if (isTr && rawEntry.locallyModified) sourceLabel = `${providerName} + Elo`;
  else if (isTr) sourceLabel = `${providerName} Verified`;
  else if (rawEntry.locallyModified) sourceLabel = 'Local Rating + Elo';

  // Extract chronological matches involving this player
  const pKeys = buildIdentityKeysForRow(playerRow, effectiveChatId);
  const profile = playerRow.profile || resolveProfileForRatingRow(playerRow, effectiveChatId);
  const playerMatches = [];

  matches.forEach((m, idx) => {
    if (!m || typeof m !== 'object') return;
    const sides = extractMatchSidesRefs(m);
    const onWin = (sides.side1 || []).some((ref) => playerMatchesRef(profile, ref, effectiveChatId) || pKeys.has(stripInvisible(ref).toLowerCase()));
    const onLoss = (sides.side2 || []).some((ref) => playerMatchesRef(profile, ref, effectiveChatId) || pKeys.has(stripInvisible(ref).toLowerCase()));
    const changes = Array.isArray(m.ratingChanges) ? m.ratingChanges : [];

    let matchedRc = null;
    for (const rc of changes) {
      if (!rc) continue;
      const rcKeys = [
        rc.id ? stripInvisible(rc.id).toLowerCase() : null,
        rc.name ? stripInvisible(rc.name).toLowerCase() : null
      ].filter(Boolean);
      if (rcKeys.some((k) => pKeys.has(k))) {
        matchedRc = rc;
        break;
      }
    }

    if (!onWin && !onLoss && !matchedRc) return;
    const ts = m.date ? new Date(m.date).getTime() : 0;
    const win = onWin || (!onLoss && (matchedRc?.delta || 0) > 0);
    playerMatches.push({
      m,
      idx,
      ts: Number.isFinite(ts) ? ts : 0,
      win,
      rc: matchedRc,
      sides
    });
  });

  // Sort oldest -> newest
  playerMatches.sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));

  // Reconstruct before/after ratings cleanly from current rating backward when needed
  let running = playerRow.rating;
  const withBeforeAfter = new Array(playerMatches.length);
  for (let i = playerMatches.length - 1; i >= 0; i--) {
    const pm = playerMatches[i];
    const rc = pm.rc;
    let after = running;
    let before = running;
    let delta = 0;

    if (rc && typeof rc.to === 'number' && Number.isFinite(rc.to) && typeof rc.from === 'number' && Number.isFinite(rc.from)) {
      after = clampRating3(rc.to);
      before = clampRating3(rc.from);
      delta = round3(after - before);
    } else if (rc && typeof rc.delta === 'number' && Number.isFinite(rc.delta)) {
      delta = round3(rc.delta);
      after = running;
      before = clampRating3(running - delta);
    }
    running = before;
    withBeforeAfter[i] = { ...pm, before, after, delta };
  }

  const recentMatchesWindow = withBeforeAfter.slice(-10);
  const history = [];
  if (recentMatchesWindow.length === 1) {
    history.push({
      label: 'Prior',
      rating: recentMatchesWindow[0].before,
      wl: 'B'
    });
  }
  for (const item of recentMatchesWindow) {
    history.push({
      label: formatShortDate(item.m.date) || 'Match',
      rating: item.after,
      wl: item.win ? 'W' : 'L',
      delta: item.delta
    });
  }

  const netChange = recentMatchesWindow.length > 0
    ? round3(recentMatchesWindow[recentMatchesWindow.length - 1].after - recentMatchesWindow[0].before)
    : 0;
  const peakRating = history.length > 0 ? Math.max(...history.map((h) => h.rating)) : playerRow.rating;
  const lowRating = history.length > 0 ? Math.min(...history.map((h) => h.rating)) : playerRow.rating;

  // Format latest 3 matches with rating changes (newest first)
  const displayMatchesForLog = withBeforeAfter
    .slice()
    .reverse()
    .slice(0, 3)
    .map((item) => {
      const displaySides = stats.resolveMatchDisplaySides
        ? stats.resolveMatchDisplaySides(item.m, effectiveChatId)
        : {
            winners: item.sides.side1 || [],
            losers: item.sides.side2 || []
          };
      const mySide = item.win ? displaySides.winners : displaySides.losers;
      const oppSide = item.win ? displaySides.losers : displaySides.winners;
      const partner = mySide.find((n) => !pKeys.has(stripInvisible(n).toLowerCase()));
      const oppLabel = oppSide.length > 1 ? oppSide.join(' & ') : (oppSide[0] || 'Opponent');
      const matchText = partner
        ? `w/ ${partner} vs ${oppLabel}`
        : `vs ${oppLabel} (${oppSide.length <= 1 ? 'Singles' : 'Doubles'})`;

      const deltaVal = item.delta || 0;
      const deltaStr = deltaVal > 0
        ? `+${formatDeltaMag(deltaVal)}`
        : (deltaVal < 0 ? `-${formatDeltaMag(deltaVal)}` : '0.00');
      return {
        date: formatShortDate(item.m.date) || 'Recent',
        match: matchText,
        score: item.m.score || '—',
        delta: deltaStr,
        deltaNum: deltaVal,
        after: ratings.formatRating(item.after),
        win: item.win
      };
    });

  // Balanced doubles partner window (± MAX_PAIR_RATING_GAP)
  const maxGap = typeof ratings.MAX_PAIR_RATING_GAP === 'number' ? ratings.MAX_PAIR_RATING_GAP : 0.49;
  const winLow = clampRating3(playerRow.rating - maxGap);
  const winHigh = clampRating3(playerRow.rating + maxGap);

  const idealPartners = groupData.rows
    .filter((r) => r.id !== playerRow.id && Math.abs(r.rating - playerRow.rating) <= maxGap + 1e-6)
    .sort((a, b) => Math.abs(a.rating - playerRow.rating) - Math.abs(b.rating - playerRow.rating) || b.rating - a.rating)
    .slice(0, 3);

  const totalGroup = groupData.totalPlayers || 1;
  const topPct = Math.max(1, Math.min(100, Math.ceil((playerRow.rank / totalGroup) * 100)));

  return {
    notFound: false,
    isSelf,
    effectiveChatId,
    groupLabel: groupData.groupLabel,
    player: playerRow,
    profile,
    rank: playerRow.rank,
    totalPlayers: totalGroup,
    topPct,
    clubAvg: groupData.avgRating || playerRow.rating,
    sourceLabel,
    matchCount: withBeforeAfter.length,
    windowCount: recentMatchesWindow.length,
    netChange,
    peakRating,
    lowRating,
    history,
    recentLog: displayMatchesForLog,
    doublesWindow: {
      low: winLow,
      high: winHigh,
      maxGap,
      idealPartners
    }
  };
}

function sharedDefsSvg(width, height) {
  return `
    <defs>
      <linearGradient id="bgGrad" x1="0" y1="0" x2="0.6" y2="1">
        <stop offset="0%" stop-color="#0b1220"/>
        <stop offset="55%" stop-color="#0f172a"/>
        <stop offset="100%" stop-color="#09111e"/>
      </linearGradient>
      <radialGradient id="topGlow1" cx="20%" cy="6%" r="55%">
        <stop offset="0%" stop-color="#1d4ed8" stop-opacity="0.22"/>
        <stop offset="100%" stop-color="#0f172a" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="topGlow2" cx="82%" cy="8%" r="48%">
        <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.15"/>
        <stop offset="100%" stop-color="#0f172a" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="spectrumGrad" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#a855f7"/>
        <stop offset="28%" stop-color="#10b981"/>
        <stop offset="60%" stop-color="#38bdf8"/>
        <stop offset="100%" stop-color="#f59e0b"/>
      </linearGradient>
      <linearGradient id="sparkArea" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#10b981" stop-opacity="0.34"/>
        <stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="sparkAreaDown" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#fb7185" stop-opacity="0.30"/>
        <stop offset="100%" stop-color="#fb7185" stop-opacity="0"/>
      </linearGradient>
      <linearGradient id="cardSurface" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#131f38"/>
        <stop offset="100%" stop-color="#0e172a"/>
      </linearGradient>
      <linearGradient id="avatarGrad" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1e293b"/>
        <stop offset="100%" stop-color="#0f172a"/>
      </linearGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="url(#bgGrad)"/>
    <rect width="${width}" height="${height}" fill="url(#topGlow1)"/>
    <rect width="${width}" height="${height}" fill="url(#topGlow2)"/>
  `;
}

function renderAvatarCircle({ profile, cx, cy, r, ringColor, strokeWidth = 2, clipId, fontSize = 12 }) {
  const inner = profile?.avatarDataUri
    ? `<image href="${escapeXml(profile.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#avatarGrad)"/>
       <text x="${cx}" y="${cy + Math.round(fontSize * 0.36)}" text-anchor="middle" font-family="${FONT}" font-size="${fontSize}" font-weight="800" fill="#f8fafc">${escapeXml(profile?.initials || '?')}</text>`;
  return {
    defs: `<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`,
    svg: `<circle cx="${cx}" cy="${cy}" r="${r + 1}" fill="#182642" stroke="${ringColor}" stroke-width="${strokeWidth}"/>${inner}`
  };
}

function svgToPngBuffer(svg) {
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: CARD_WIDTH },
    font: {
      fontFiles: BUNDLED_FONT_FILES,
      loadSystemFonts: BUNDLED_FONT_FILES.length === 0
    }
  });
  return resvg.render().asPng();
}

function buildGroupTiers(rows, compact = false) {
  const defs = compact
    ? [
        { title: '4.0+ ELITE', color: '#f59e0b', badgeBg: 'rgba(245,158,11,0.16)', badgeBorder: 'rgba(245,158,11,0.45)', rows: rows.filter((p) => p.rating >= 4.0) },
        { title: '3.5 – 3.99 COMPETITIVE', color: '#38bdf8', badgeBg: 'rgba(56,189,248,0.16)', badgeBorder: 'rgba(56,189,248,0.45)', rows: rows.filter((p) => p.rating >= 3.5 && p.rating < 4.0) },
        { title: '3.49 & UNDER', color: '#10b981', badgeBg: 'rgba(16,185,129,0.16)', badgeBorder: 'rgba(16,185,129,0.45)', rows: rows.filter((p) => p.rating < 3.5) }
      ]
    : [
        { title: '4.0+ ELITE TIER', color: '#f59e0b', badgeBg: 'rgba(245,158,11,0.16)', badgeBorder: 'rgba(245,158,11,0.45)', rows: rows.filter((p) => p.rating >= 4.0) },
        { title: '3.5 – 3.99 COMPETITIVE TIER', color: '#38bdf8', badgeBg: 'rgba(56,189,248,0.16)', badgeBorder: 'rgba(56,189,248,0.45)', rows: rows.filter((p) => p.rating >= 3.5 && p.rating < 4.0) },
        { title: '3.0 – 3.49 CHALLENGER TIER', color: '#10b981', badgeBg: 'rgba(16,185,129,0.16)', badgeBorder: 'rgba(16,185,129,0.45)', rows: rows.filter((p) => p.rating >= 3.0 && p.rating < 3.5) },
        { title: '<3.0 DEVELOPING TIER', color: '#a855f7', badgeBg: 'rgba(168,85,247,0.16)', badgeBorder: 'rgba(168,85,247,0.45)', rows: rows.filter((p) => p.rating < 3.0) }
      ];
  return defs.filter((t) => t.rows.length > 0);
}

/**
 * Concept 1 Renderer (<= 15 players): Single-Column Tier Ladder + Club Distribution Spectrum
 */
function renderConcept1LadderSvg(data) {
  const W = CARD_WIDTH;
  const PAD = 48;
  const rowH = 54;
  const tierHeaderH = 38;
  const tierGap = 18;
  const listTop = 368;
  const tiers = buildGroupTiers(data.rows, false);

  let curY = listTop;
  for (const t of tiers) {
    curY += tierHeaderH + t.rows.length * rowH + tierGap;
  }
  const H = curY + 54;

  // Club Pulse Spectrum coordinates (2.50 to 4.50)
  const specX = PAD + 26;
  const specW = 730;
  const minR = 2.50;
  const maxR = 4.50;
  const mapX = (r) => specX + ((Math.max(minR, Math.min(maxR, r)) - minR) / (maxR - minR)) * specW;
  const avgX = mapX(data.avgRating || 3.5);

  const sortedDots = [...data.rows].sort((a, b) => a.rating - b.rating);
  const dotLayouts = [];
  for (const p of sortedDots) {
    const x = mapX(p.rating);
    let lane = 0;
    while (dotLayouts.some((d) => d.lane === lane && Math.abs(d.x - x) < 26)) {
      lane++;
    }
    const step = Math.ceil(lane / 2);
    const offsetY = lane === 0 ? 0 : (lane % 2 === 1 ? -22 * step : 22 * step);
    const clampedY = Math.max(198, Math.min(272, 236 + offsetY));
    dotLayouts.push({ p, x, y: clampedY, lane });
  }

  const avatarDefs = [];
  let rowsSvg = '';
  let y = listTop;
  for (const tier of tiers) {
    rowsSvg += `
      <g transform="translate(${PAD}, ${y})">
        <rect x="0" y="2" width="6" height="24" rx="3" fill="${tier.color}"/>
        <text x="16" y="20" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="1.2" fill="${tier.color}">${escapeXml(tier.title)}</text>
        <rect x="295" y="2" width="84" height="24" rx="12" fill="${tier.badgeBg}" stroke="${tier.badgeBorder}" stroke-width="1"/>
        <text x="337" y="18" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="700" fill="${tier.color}">${tier.rows.length} PLAYER${tier.rows.length === 1 ? '' : 'S'}</text>
        <text x="456" y="19" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="0.8" fill="#64748b">ACTIVITY</text>
        <text x="698" y="19" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="0.8" fill="#64748b">30D TREND</text>
        <text x="892" y="19" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="0.8" fill="#64748b">SPECTRUM</text>
        <text x="1084" y="19" text-anchor="end" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="0.8" fill="#64748b">NTRP</text>
      </g>
    `;
    y += tierHeaderH;

    const boxH = tier.rows.length * rowH;
    rowsSvg += `<rect x="${PAD}" y="${y}" width="${W - PAD * 2}" height="${boxH}" rx="14" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.20)" stroke-width="1"/>`;

    tier.rows.forEach((p, idx) => {
      const ry = y + idx * rowH;
      const tc = tierColor(p.rating);
      const barPct = Math.max(0.08, Math.min(1, (p.rating - 2.5) / 2.0));
      const barW = Math.round(165 * barPct);

      let deltaText = '— 0.00';
      let deltaColor = '#64748b';
      let deltaBg = 'rgba(100,116,139,0.14)';
      const deltaT = Math.round(p.delta * 1000);
      if (deltaT > 0) {
        deltaText = deltaT < 10 ? '▲ <0.01' : `▲ +${formatDeltaMag(deltaT / 1000)}`;
        deltaColor = '#34d399';
        deltaBg = 'rgba(16,185,129,0.16)';
      } else if (deltaT < 0) {
        const absT = Math.abs(deltaT);
        deltaText = absT < 10 ? '▼ -<0.01' : `▼ -${formatDeltaMag(absT / 1000)}`;
        deltaColor = '#fb7185';
        deltaBg = 'rgba(244,63,94,0.16)';
      }

      if (idx > 0) {
        rowsSvg += `<line x1="${PAD + 18}" y1="${ry}" x2="${W - PAD - 18}" y2="${ry}" stroke="rgba(148,163,184,0.11)" stroke-width="1"/>`;
      }

      const av = renderAvatarCircle({
        profile: p.profile,
        cx: 76,
        cy: 27,
        r: 17,
        ringColor: tc.main,
        strokeWidth: 2,
        clipId: `c1_av_${p.rank}`,
        fontSize: 12
      });
      avatarDefs.push(av.defs);

      const matchLabel = p.matches > 0 ? `${p.matches} match${p.matches === 1 ? '' : 'es'}` : 'unscored';
      rowsSvg += `
        <g transform="translate(${PAD}, ${ry})">
          <text x="24" y="33" font-family="${FONT}" font-size="14" font-weight="700" fill="${p.rank <= 3 ? '#fbbf24' : '#64748b'}">#${p.rank}</text>
          ${av.svg}
          <text x="108" y="32" font-family="${FONT}" font-size="16" font-weight="700" fill="#f8fafc">${escapeXml(truncateText(p.displayName, 26))}</text>
          <text x="456" y="31" font-family="${FONT}" font-size="12.5" font-weight="500" fill="#94a3b8">${escapeXml(matchLabel)}</text>

          <rect x="650" y="15" width="96" height="24" rx="12" fill="${deltaBg}"/>
          <text x="698" y="31" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="700" fill="${deltaColor}">${escapeXml(deltaText)}</text>

          <rect x="810" y="23" width="165" height="8" rx="4" fill="#1e293b"/>
          <rect x="810" y="23" width="${barW}" height="8" rx="4" fill="${tc.main}"/>

          <text x="1084" y="33" text-anchor="end" font-family="${FONT}" font-size="20" font-weight="800" fill="${tc.soft}">${ratings.formatRating(p.rating)}</text>
        </g>
      `;
    });

    y += boxH + tierGap;
  }

  const dotsSvg = dotLayouts.map(({ p, x, y: dy }) => {
    const tc = tierColor(p.rating);
    return `
      <circle cx="${x.toFixed(1)}" cy="${dy}" r="11" fill="#0f172a" stroke="${tc.main}" stroke-width="2.5"/>
      <text x="${x.toFixed(1)}" y="${dy + 3.5}" text-anchor="middle" font-family="${FONT}" font-size="8.5" font-weight="800" fill="#f8fafc">${escapeXml(getInitials(p.displayName))}</text>
    `;
  }).join('');

  const scaleMarks = [2.5, 3.0, 3.5, 4.0, 4.5];
  const marksSvg = scaleMarks.map((v) => {
    const mx = mapX(v);
    return `
      <line x1="${mx.toFixed(1)}" y1="226" x2="${mx.toFixed(1)}" y2="274" stroke="rgba(148,163,184,0.28)" stroke-width="1"/>
      <text x="${mx.toFixed(1)}" y="294" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="700" fill="#94a3b8">${v.toFixed(2)}</text>
    `;
  }).join('');

  const clubSubtitle = data.groupLabel ? `TENBOT • ${data.groupLabel.toUpperCase()}` : 'TENBOT • CLUB RATINGS';
  const filterTags = [];
  if (data.activeOnly) filterTags.push('Active Only');
  if (data.tierFilter) filterTags.push(data.tierFilter.label);
  const filterSuffix = filterTags.length > 0 ? ` • ${filterTags.join(' • ')}` : '';
  const subDesc = `${data.totalPlayers} Rated Player${data.totalPlayers === 1 ? '' : 's'} • Tiered Roster & 30-Day Movement${filterSuffix}`;

  // Second KPI card: hottest climber if any, else most active or active count
  let kpi2Title = 'HOTTEST 30D MOVER';
  let kpi2Name = 'Steady Club Form';
  let kpi2Val = '— 0.00';
  let kpi2Color = '#94a3b8';
  if (data.hottestClimber) {
    kpi2Name = truncateText(data.hottestClimber.displayName, 18);
    const hotT = Math.round(data.hottestClimber.delta * 1000);
    kpi2Val = hotT < 10 ? '▲ <0.01' : `▲ +${formatDeltaMag(hotT / 1000)}`;
    kpi2Color = '#34d399';
  } else if (data.mostActive) {
    kpi2Title = 'MOST ACTIVE IN SCORES';
    kpi2Name = truncateText(data.mostActive.displayName, 18);
    kpi2Val = `${data.mostActive.matches}M`;
    kpi2Color = '#38bdf8';
  }

  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${sharedDefsSvg(W, H)}
      <defs>${avatarDefs.join('')}</defs>

      <text x="${PAD}" y="48" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="2" fill="#f59e0b">${escapeXml(clubSubtitle)}</text>
      <text x="${PAD}" y="88" font-family="${FONT}" font-size="36" font-weight="800" fill="#ffffff">NTRP Ratings &amp; Club Pulse</text>
      <text x="${PAD}" y="114" font-family="${FONT}" font-size="15" font-weight="500" fill="#94a3b8">${escapeXml(subDesc)}</text>

      <rect x="${W - PAD - 210}" y="40" width="210" height="36" rx="18" fill="rgba(56,189,248,0.12)" stroke="rgba(56,189,248,0.45)" stroke-width="1.2"/>
      <text x="${W - PAD - 105}" y="63" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="1" fill="#38bdf8">GROUP NTRP LADDER</text>

      <!-- Club Pulse Spectrum Card -->
      <rect x="${PAD}" y="138" width="${W - PAD * 2}" height="196" rx="16" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.24)" stroke-width="1.2"/>
      <text x="${PAD + 24}" y="168" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="1.2" fill="#94a3b8">CLUB DISTRIBUTION SPECTRUM (2.50 – 4.50)</text>

      <rect x="${specX}" y="232" width="${specW}" height="8" rx="4" fill="url(#spectrumGrad)" opacity="0.88"/>
      ${marksSvg}

      <line x1="${avgX.toFixed(1)}" y1="186" x2="${avgX.toFixed(1)}" y2="274" stroke="#ffffff" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.75"/>
      <rect x="${(avgX - 50).toFixed(1)}" y="172" width="100" height="22" rx="11" fill="#1e293b" stroke="rgba(255,255,255,0.35)" stroke-width="1"/>
      <text x="${avgX.toFixed(1)}" y="187" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" fill="#ffffff">AVG ${ratings.formatRating(data.avgRating)}</text>
      ${dotsSvg}

      <!-- Right Side KPI Mini Boxes -->
      <g transform="translate(835, 160)">
        <rect x="0" y="0" width="293" height="48" rx="10" fill="rgba(245,158,11,0.10)" stroke="rgba(245,158,11,0.32)" stroke-width="1"/>
        <text x="14" y="20" font-family="${FONT}" font-size="10.5" font-weight="800" letter-spacing="0.8" fill="#fbbf24">HIGHEST RATED</text>
        <text x="14" y="38" font-family="${FONT}" font-size="14" font-weight="700" fill="#f8fafc">${escapeXml(truncateText(data.highestRated?.displayName || '—', 18))}</text>
        <text x="279" y="33" text-anchor="end" font-family="${FONT}" font-size="20" font-weight="800" fill="#fbbf24">${data.highestRated ? ratings.formatRating(data.highestRated.rating) : '—'}</text>

        <rect x="0" y="56" width="293" height="48" rx="10" fill="rgba(16,185,129,0.10)" stroke="rgba(16,185,129,0.32)" stroke-width="1"/>
        <text x="14" y="76" font-family="${FONT}" font-size="10.5" font-weight="800" letter-spacing="0.8" fill="#34d399">${escapeXml(kpi2Title)}</text>
        <text x="14" y="94" font-family="${FONT}" font-size="14" font-weight="700" fill="#f8fafc">${escapeXml(kpi2Name)}</text>
        <text x="279" y="89" text-anchor="end" font-family="${FONT}" font-size="17" font-weight="800" fill="${kpi2Color}">${escapeXml(kpi2Val)}</text>

        <rect x="0" y="112" width="293" height="48" rx="10" fill="rgba(56,189,248,0.10)" stroke="rgba(56,189,248,0.30)" stroke-width="1"/>
        <text x="14" y="132" font-family="${FONT}" font-size="10.5" font-weight="800" letter-spacing="0.8" fill="#38bdf8">CLUB MEDIAN &amp; SPREAD</text>
        <text x="14" y="150" font-family="${FONT}" font-size="14" font-weight="700" fill="#f8fafc">${data.totalPlayers} Players • ${ratings.formatRating(data.minRating)}–${ratings.formatRating(data.maxRating)}</text>
        <text x="279" y="145" text-anchor="end" font-family="${FONT}" font-size="18" font-weight="800" fill="#38bdf8">${ratings.formatRating(data.medianRating)}</text>
      </g>

      ${rowsSvg}

      <text x="${PAD}" y="${H - 20}" font-family="${FONT}" font-size="13" font-weight="500" fill="#64748b">Use !ratings &lt;player&gt; for player scout card • !ratings --text for plain text list</text>
      <text x="${W - PAD}" y="${H - 20}" text-anchor="end" font-family="${FONT}" font-size="13" font-weight="600" fill="#64748b">Tenbot • !ratings</text>
    </svg>
  `;
}

/**
 * Concept 2 Renderer (16–24 players): Compact 2-Column Ticker Grid
 */
function renderConcept2GridSvg(data) {
  const W = CARD_WIDTH;
  const PAD = 48;
  const colGap = 20;
  const colW = (W - PAD * 2 - colGap) / 2;
  const tileH = 74;
  const rowGap = 12;

  const tiers = buildGroupTiers(data.rows, true);
  const avatarDefs = [];

  let y = 264;
  let sectionsSvg = '';

  for (const tier of tiers) {
    const pillW = Math.max(158, Math.min(240, tier.title.length * 8.6 + 32));
    sectionsSvg += `
      <g transform="translate(${PAD}, ${y})">
        <rect x="0" y="3" width="${pillW}" height="24" rx="12" fill="rgba(15,23,42,0.9)" stroke="${tier.color}" stroke-width="1.2"/>
        <text x="${pillW / 2}" y="19" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.9" fill="${tier.color}">${escapeXml(tier.title)}</text>
        <line x1="${pillW + 12}" y1="15" x2="${W - PAD * 2}" y2="15" stroke="rgba(148,163,184,0.18)" stroke-width="1"/>
      </g>
    `;
    y += 38;

    tier.rows.forEach((p, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const tx = PAD + col * (colW + colGap);
      const ty = y + row * (tileH + rowGap);
      const tc = tierColor(p.rating);

      let deltaText = '0.00';
      let deltaColor = '#94a3b8';
      let deltaBg = 'rgba(148,163,184,0.14)';
      const deltaT = Math.round(p.delta * 1000);
      if (deltaT > 0) {
        deltaText = deltaT < 10 ? '▲ <0.01' : `▲ +${formatDeltaMag(deltaT / 1000)}`;
        deltaColor = '#34d399';
        deltaBg = 'rgba(16,185,129,0.16)';
      } else if (deltaT < 0) {
        const absT = Math.abs(deltaT);
        deltaText = absT < 10 ? '▼ <0.01' : `▼ -${formatDeltaMag(absT / 1000)}`;
        deltaColor = '#fb7185';
        deltaBg = 'rgba(244,63,94,0.16)';
      }

      const av = renderAvatarCircle({
        profile: p.profile,
        cx: 68,
        cy: 37,
        r: 19,
        ringColor: tc.main,
        strokeWidth: 2,
        clipId: `c2_av_${p.rank}`,
        fontSize: 12
      });
      avatarDefs.push(av.defs);

      const matchLabel = p.matches > 0 ? `${p.matches} match${p.matches === 1 ? '' : 'es'}` : 'Unscored';
      sectionsSvg += `
        <g transform="translate(${tx}, ${ty})">
          <rect x="0" y="0" width="${colW}" height="${tileH}" rx="14" fill="url(#cardSurface)" stroke="${p.rank === 1 ? 'rgba(245,158,11,0.55)' : 'rgba(148,163,184,0.22)'}" stroke-width="1.2"/>
          <rect x="0" y="14" width="4" height="${tileH - 28}" rx="2" fill="${tc.main}"/>

          <text x="18" y="43" font-family="${FONT}" font-size="13" font-weight="800" fill="${p.rank <= 3 ? '#fbbf24' : '#64748b'}">#${p.rank}</text>
          ${av.svg}

          <text x="100" y="34" font-family="${FONT}" font-size="16" font-weight="700" fill="#f8fafc">${escapeXml(truncateText(p.displayName, 18))}</text>
          <text x="100" y="54" font-family="${FONT}" font-size="11.5" font-weight="600" fill="#94a3b8">${escapeXml(matchLabel)}</text>

          <rect x="${colW - 172}" y="25" width="76" height="24" rx="12" fill="${deltaBg}"/>
          <text x="${colW - 134}" y="41" text-anchor="middle" font-family="${FONT}" font-size="11.5" font-weight="800" fill="${deltaColor}">${escapeXml(deltaText)}</text>

          <text x="${colW - 20}" y="44" text-anchor="end" font-family="${FONT}" font-size="22" font-weight="800" fill="${tc.soft}">${ratings.formatRating(p.rating)}</text>
        </g>
      `;
    });

    const numRows = Math.ceil(tier.rows.length / 2);
    y += numRows * (tileH + rowGap) + 12;
  }

  const H = y + 48;

  // Tier Ratio Bar segments (only non-zero segments)
  const barW = W - PAD * 2;
  const segDefs = [
    { count: data.tierCounts.elite, color: '#f59e0b' },
    { count: data.tierCounts.competitive, color: '#38bdf8' },
    { count: data.tierCounts.challenger + data.tierCounts.developing, color: '#10b981' }
  ].filter((s) => s.count > 0);

  let barX = 0;
  const ratioBarSvg = segDefs.map((seg, i) => {
    const isLast = i === segDefs.length - 1;
    const rawW = isLast ? (barW - barX) : Math.max(8, Math.round(barW * (seg.count / Math.max(1, data.totalPlayers))));
    const drawW = Math.max(4, isLast ? rawW : rawW - 3);
    const out = `<rect x="${barX}" y="0" width="${drawW}" height="8" rx="4" fill="${seg.color}"/>`;
    barX += rawW;
    return out;
  }).join('');

  const clubSubtitle = data.groupLabel ? `TENBOT • ${data.groupLabel.toUpperCase()}` : 'TENBOT • CLUB RATINGS';
  const filterNote = [
    data.activeOnly ? 'Active Only' : null,
    data.tierFilter ? data.tierFilter.label : null
  ].filter(Boolean).join(' • ');
  const subDesc = `${data.totalPlayers} Rated Players • Compact 2-Column Power Tiers${filterNote ? ` • ${filterNote}` : ''}`;

  let kpi4Title = 'TOP 30D CLIMBER';
  let kpi4Name = truncateText(data.highestRated?.displayName || '—', 14);
  let kpi4Val = data.highestRated ? ratings.formatRating(data.highestRated.rating) : '—';
  let kpi4Color = '#fbbf24';
  if (data.hottestClimber) {
    kpi4Name = truncateText(data.hottestClimber.displayName, 14);
    const hotT = Math.round(data.hottestClimber.delta * 1000);
    kpi4Val = hotT < 10 ? '▲<0.01' : `▲+${formatDeltaMag(hotT / 1000)}`;
    kpi4Color = '#34d399';
  } else {
    kpi4Title = 'TOP SEED';
  }

  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${sharedDefsSvg(W, H)}
      <defs>${avatarDefs.join('')}</defs>

      <text x="${PAD}" y="48" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="2" fill="#f59e0b">${escapeXml(clubSubtitle)}</text>
      <text x="${PAD}" y="88" font-family="${FONT}" font-size="36" font-weight="800" fill="#ffffff">Club Rating Ticker &amp; Power Tiers</text>
      <text x="${PAD}" y="114" font-family="${FONT}" font-size="15" font-weight="500" fill="#94a3b8">${escapeXml(subDesc)}</text>

      <rect x="${W - PAD - 190}" y="40" width="190" height="36" rx="18" fill="rgba(16,185,129,0.12)" stroke="rgba(16,185,129,0.45)" stroke-width="1.2"/>
      <text x="${W - PAD - 95}" y="63" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="1" fill="#34d399">POWER TIER GRID</text>

      <!-- 4 Top KPI Tiles -->
      <g transform="translate(${PAD}, 136)">
        <rect x="0" y="0" width="260" height="78" rx="14" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.22)"/>
        <text x="18" y="25" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1" fill="#94a3b8">CLUB AVERAGE</text>
        <text x="18" y="58" font-family="${FONT}" font-size="30" font-weight="800" fill="#38bdf8">${ratings.formatRating(data.avgRating)}</text>
        <text x="95" y="57" font-family="${FONT}" font-size="13" font-weight="600" fill="#64748b">NTRP avg</text>

        <rect x="281" y="0" width="260" height="78" rx="14" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.22)"/>
        <text x="299" y="25" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1" fill="#94a3b8">RATED ROSTER</text>
        <text x="299" y="58" font-family="${FONT}" font-size="30" font-weight="800" fill="#f8fafc">${data.totalPlayers}</text>
        <text x="352" y="57" font-family="${FONT}" font-size="13" font-weight="600" fill="#64748b">Median ${ratings.formatRating(data.medianRating)}</text>

        <rect x="562" y="0" width="260" height="78" rx="14" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.22)"/>
        <text x="580" y="25" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1" fill="#94a3b8">TIER SPLIT</text>
        <text x="580" y="57" font-family="${FONT}" font-size="24" font-weight="800" fill="#fbbf24">${data.tierCounts.elite}</text>
        <text x="605" y="57" font-family="${FONT}" font-size="13" font-weight="600" fill="#94a3b8">4.0+</text>
        <text x="652" y="57" font-family="${FONT}" font-size="24" font-weight="800" fill="#38bdf8">${data.tierCounts.competitive}</text>
        <text x="678" y="57" font-family="${FONT}" font-size="13" font-weight="600" fill="#94a3b8">3.5</text>
        <text x="716" y="57" font-family="${FONT}" font-size="24" font-weight="800" fill="#34d399">${data.tierCounts.challenger + data.tierCounts.developing}</text>
        <text x="742" y="57" font-family="${FONT}" font-size="13" font-weight="600" fill="#94a3b8">≤3.49</text>

        <rect x="843" y="0" width="261" height="78" rx="14" fill="url(#cardSurface)" stroke="rgba(16,185,129,0.35)"/>
        <text x="861" y="25" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1" fill="${kpi4Color}">${escapeXml(kpi4Title)}</text>
        <text x="861" y="55" font-family="${FONT}" font-size="20" font-weight="800" fill="#f8fafc">${escapeXml(kpi4Name)}</text>
        <text x="1086" y="55" text-anchor="end" font-family="${FONT}" font-size="18" font-weight="800" fill="${kpi4Color}">${escapeXml(kpi4Val)}</text>
      </g>

      <g transform="translate(${PAD}, 228)">
        ${ratioBarSvg}
      </g>

      ${sectionsSvg}

      <text x="${PAD}" y="${H - 18}" font-family="${FONT}" font-size="13" font-weight="500" fill="#64748b">Use !ratings &lt;name&gt; for trajectory scout card • !ratings 3.5 to filter • !ratings --text for list</text>
      <text x="${W - PAD}" y="${H - 18}" text-anchor="end" font-family="${FONT}" font-size="13" font-weight="600" fill="#64748b">Tenbot • !ratings</text>
    </svg>
  `;
}

/**
 * Concept 3 / High-Density 3-Column Matrix Renderer (25–48 players, or paginated >48)
 */
function renderCompactMatrixPageSvg(data, pageRows, { pageNum = 1, totalPages = 1 } = {}) {
  const W = CARD_WIDTH;
  const PAD = 42;
  const colCount = 3;
  const colGap = 14;
  const colW = Math.floor((W - PAD * 2 - colGap * (colCount - 1)) / colCount);
  const tileH = 54;
  const rowGap = 9;

  const showHistogram = pageNum === 1;
  let y = showHistogram ? 296 : 136;
  let sectionsSvg = '';
  const avatarDefs = [];

  const tiers = buildGroupTiers(pageRows, true);
  for (const tier of tiers) {
    sectionsSvg += `
      <g transform="translate(${PAD}, ${y})">
        <rect x="0" y="2" width="5" height="20" rx="2.5" fill="${tier.color}"/>
        <text x="14" y="17" font-family="${FONT}" font-size="12.5" font-weight="800" letter-spacing="1" fill="${tier.color}">${escapeXml(tier.title)} (${tier.rows.length})</text>
        <line x1="250" y1="12" x2="${W - PAD * 2}" y2="12" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>
      </g>
    `;
    y += 30;

    tier.rows.forEach((p, idx) => {
      const col = idx % colCount;
      const row = Math.floor(idx / colCount);
      const tx = PAD + col * (colW + colGap);
      const ty = y + row * (tileH + rowGap);
      const tc = tierColor(p.rating);

      let deltaText = '—';
      let deltaColor = '#64748b';
      const deltaT = Math.round(p.delta * 1000);
      if (deltaT > 0) {
        deltaText = deltaT < 10 ? '▲<0.01' : `▲+${formatDeltaMag(deltaT / 1000)}`;
        deltaColor = '#34d399';
      } else if (deltaT < 0) {
        const absT = Math.abs(deltaT);
        deltaText = absT < 10 ? '▼<0.01' : `▼-${formatDeltaMag(absT / 1000)}`;
        deltaColor = '#fb7185';
      }

      const av = renderAvatarCircle({
        profile: p.profile,
        cx: 54,
        cy: 27,
        r: 14,
        ringColor: tc.main,
        strokeWidth: 1.8,
        clipId: `m_p${pageNum}_av_${p.rank}`,
        fontSize: 10
      });
      avatarDefs.push(av.defs);

      const matchLabel = p.matches > 0 ? `${p.matches} match${p.matches === 1 ? '' : 'es'}` : 'Unscored';
      sectionsSvg += `
        <g transform="translate(${tx}, ${ty})">
          <rect x="0" y="0" width="${colW}" height="${tileH}" rx="11" fill="url(#cardSurface)" stroke="${p.rank <= 3 ? 'rgba(245,158,11,0.42)' : 'rgba(148,163,184,0.20)'}" stroke-width="1"/>
          <text x="12" y="32" font-family="${FONT}" font-size="12" font-weight="800" fill="${p.rank <= 3 ? '#fbbf24' : '#64748b'}">#${p.rank}</text>
          ${av.svg}
          <text x="77" y="25" font-family="${FONT}" font-size="14" font-weight="700" fill="#f8fafc">${escapeXml(truncateText(p.displayName, 14))}</text>
          <text x="77" y="42" font-family="${FONT}" font-size="10.5" font-weight="600" fill="#64748b">${escapeXml(matchLabel)}</text>

          <text x="${colW - 76}" y="32" text-anchor="end" font-family="${FONT}" font-size="11.5" font-weight="800" fill="${deltaColor}">${escapeXml(deltaText)}</text>
          <text x="${colW - 14}" y="34" text-anchor="end" font-family="${FONT}" font-size="18" font-weight="800" fill="${tc.soft}">${ratings.formatRating(p.rating)}</text>
        </g>
      `;
    });

    const numRows = Math.ceil(tier.rows.length / colCount);
    y += numRows * (tileH + rowGap) + 12;
  }

  const H = y + 46;

  // 6-bucket Distribution Histogram (uses full group dataset!)
  let histBlockSvg = '';
  if (showHistogram) {
    const allRows = data.rows;
    const buckets = [
      { label: '<3.0', count: allRows.filter((p) => p.rating < 3.0).length, color: '#a855f7' },
      { label: '3.0–3.24', count: allRows.filter((p) => p.rating >= 3.0 && p.rating < 3.25).length, color: '#10b981' },
      { label: '3.25–3.49', count: allRows.filter((p) => p.rating >= 3.25 && p.rating < 3.5).length, color: '#10b981' },
      { label: '3.5–3.74', count: allRows.filter((p) => p.rating >= 3.5 && p.rating < 3.75).length, color: '#38bdf8' },
      { label: '3.75–3.99', count: allRows.filter((p) => p.rating >= 3.75 && p.rating < 4.0).length, color: '#38bdf8' },
      { label: '4.0+', count: allRows.filter((p) => p.rating >= 4.0).length, color: '#f59e0b' }
    ];
    const maxCount = Math.max(1, ...buckets.map((b) => b.count));

    const histBarsSvg = buckets.map((b, i) => {
      const bx = 24 + i * 112;
      const maxBarH = 66;
      const bh = b.count > 0 ? Math.max(10, Math.round((b.count / maxCount) * maxBarH)) : 4;
      const by = 104 - bh;
      return `
        <g transform="translate(${bx}, 0)">
          <text x="36" y="${by - 6}" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="800" fill="${b.count > 0 ? '#e2e8f0' : '#64748b'}">${b.count}</text>
          <rect x="10" y="${by}" width="52" height="${bh}" rx="6" fill="${b.color}" opacity="${b.count > 0 ? '0.88' : '0.25'}"/>
          <text x="36" y="122" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="700" fill="#94a3b8">${escapeXml(b.label)}</text>
        </g>
      `;
    }).join('');

    let climberLabel = `Top Seed: ${truncateText(data.highestRated?.displayName || '—', 16)}`;
    let climberRight = data.highestRated ? ratings.formatRating(data.highestRated.rating) : '—';
    let climberColor = '#fbbf24';
    if (data.hottestClimber) {
      climberLabel = `Hottest Climber: ${truncateText(data.hottestClimber.displayName, 16)}`;
      const hotT = Math.round(data.hottestClimber.delta * 1000);
      climberRight = hotT < 10 ? '▲ <0.01' : `▲ +${formatDeltaMag(hotT / 1000)}`;
      climberColor = '#34d399';
    }

    histBlockSvg = `
      <rect x="${PAD}" y="128" width="${W - PAD * 2}" height="146" rx="16" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.24)" stroke-width="1.2"/>
      <g transform="translate(${PAD}, 136)">
        <text x="24" y="20" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1" fill="#94a3b8">NTRP DISTRIBUTION HISTOGRAM (${data.totalPlayers} PLAYERS)</text>
        ${histBarsSvg}
      </g>
      <line x1="765" y1="148" x2="765" y2="254" stroke="rgba(148,163,184,0.18)" stroke-width="1"/>
      <g transform="translate(790, 146)">
        <text x="0" y="18" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1" fill="#94a3b8">CLUB AVERAGE</text>
        <text x="0" y="50" font-family="${FONT}" font-size="30" font-weight="800" fill="#38bdf8">${ratings.formatRating(data.avgRating)}</text>

        <text x="165" y="18" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1" fill="#94a3b8">MEDIAN NTRP</text>
        <text x="165" y="50" font-family="${FONT}" font-size="30" font-weight="800" fill="#f8fafc">${ratings.formatRating(data.medianRating)}</text>

        <rect x="0" y="66" width="340" height="44" rx="10" fill="rgba(16,185,129,0.12)" stroke="rgba(16,185,129,0.32)" stroke-width="1"/>
        <text x="14" y="93" font-family="${FONT}" font-size="13" font-weight="700" fill="#f8fafc">${escapeXml(climberLabel)}</text>
        <text x="326" y="93" text-anchor="end" font-family="${FONT}" font-size="14" font-weight="800" fill="${climberColor}">${escapeXml(climberRight)}</text>
      </g>
    `;
  }

  const clubSubtitle = data.groupLabel ? `TENBOT • ${data.groupLabel.toUpperCase()}` : 'TENBOT • CLUB RATINGS';
  const startRank = pageRows[0]?.rank || 1;
  const endRank = pageRows[pageRows.length - 1]?.rank || pageRows.length;
  const pageTag = totalPages > 1 ? ` • Page ${pageNum} of ${totalPages} (#${startRank}–#${endRank})` : '';
  const filterNote = [
    data.activeOnly ? 'Active Only' : null,
    data.tierFilter ? data.tierFilter.label : null
  ].filter(Boolean).join(' • ');
  const subDesc = `${data.totalPlayers} Rated Players • 3-Column High-Density Matrix${pageTag}${filterNote ? ` • ${filterNote}` : ''}`;
  const badgeLabel = totalPages > 1 ? `PAGE ${pageNum} OF ${totalPages}` : `${data.totalPlayers}-PLAYER COMPACT VIEW`;

  return `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${sharedDefsSvg(W, H)}
      <defs>${avatarDefs.join('')}</defs>

      <text x="${PAD}" y="44" font-family="${FONT}" font-size="12.5" font-weight="800" letter-spacing="2" fill="#f59e0b">${escapeXml(clubSubtitle)}</text>
      <text x="${PAD}" y="82" font-family="${FONT}" font-size="34" font-weight="800" fill="#ffffff">Club NTRP Roster &amp; Distribution</text>
      <text x="${PAD}" y="106" font-family="${FONT}" font-size="14.5" font-weight="500" fill="#94a3b8">${escapeXml(subDesc)}</text>

      <rect x="${W - PAD - 220}" y="38" width="220" height="34" rx="17" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.45)" stroke-width="1.2"/>
      <text x="${W - PAD - 110}" y="60" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="0.8" fill="#38bdf8">${escapeXml(badgeLabel)}</text>

      ${histBlockSvg}
      ${sectionsSvg}

      <text x="${PAD}" y="${H - 18}" font-family="${FONT}" font-size="12.5" font-weight="500" fill="#64748b">Tip: Use !ratings 3.5 to filter by tier • !ratings &lt;name&gt; for player scout card • !ratings --text for list</text>
      <text x="${W - PAD}" y="${H - 18}" text-anchor="end" font-family="${FONT}" font-size="12.5" font-weight="600" fill="#64748b">Tenbot • !ratings</text>
    </svg>
  `;
}

/**
 * Adaptive Group Infographic Renderer:
 *   <= 15 players -> Concept 1 Ladder + Spectrum
 *   16–24 players -> Concept 2 2-Col Ticker Grid
 *   25–48 players -> 3-Col Matrix + Histogram
 *   > 48 players  -> Paginated 3-Col Matrices (max 48 per page)
 */
function renderGroupRatingsInfographic(data) {
  if (data.totalPlayers <= 15) {
    const svg = renderConcept1LadderSvg(data);
    return {
      layout: 'ladder',
      images: [svgToPngBuffer(svg)],
      svgs: [svg]
    };
  }
  if (data.totalPlayers <= 24) {
    const svg = renderConcept2GridSvg(data);
    return {
      layout: 'grid',
      images: [svgToPngBuffer(svg)],
      svgs: [svg]
    };
  }

  const pages = [];
  for (let i = 0; i < data.rows.length; i += MAX_PLAYERS_PER_PAGE) {
    pages.push(data.rows.slice(i, i + MAX_PLAYERS_PER_PAGE));
  }
  const totalPages = pages.length;
  const svgs = pages.map((pageRows, idx) =>
    renderCompactMatrixPageSvg(data, pageRows, { pageNum: idx + 1, totalPages })
  );
  const images = svgs.map((svg) => svgToPngBuffer(svg));

  return {
    layout: totalPages > 1 ? 'paginated-matrix' : 'matrix',
    images,
    svgs
  };
}

/**
 * Concept 3 Renderer: Single-Player Scout & Rating Trajectory Card
 */
function renderPlayerRatingsScoutCard(scout) {
  const W = CARD_WIDTH;
  const H = 980;
  const PAD = 48;

  const { player, profile, rank, totalPlayers, topPct, clubAvg, history, recentLog, doublesWindow } = scout;
  const tc = tierColor(player.rating);

  // Sparkline box geometry
  const chartX = PAD + 48;
  const chartY = 445;
  const chartW = W - PAD * 2 - 80;
  const chartH = 175;
  const plotX = chartX + 24;
  const plotW = chartW - 44;

  let trajectoryInnerSvg = '';
  if (history.length >= 2) {
    const ratingsList = history.map((h) => h.rating);
    const rawMin = Math.min(...ratingsList);
    const rawMax = Math.max(...ratingsList);
    const padSpan = Math.max(0.06, (rawMax - rawMin) * 0.25);
    const rMin = Math.max(2.40, rawMin - padSpan);
    const rMax = Math.min(4.60, rawMax + padSpan);
    const span = Math.max(0.04, rMax - rMin);

    const pts = history.map((h, i) => {
      const px = plotX + (i / (history.length - 1)) * plotW;
      const py = chartY + chartH - ((h.rating - rMin) / span) * chartH;
      return { ...h, px, py };
    });

    const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.px.toFixed(1)} ${p.py.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L ${pts[pts.length - 1].px.toFixed(1)} ${chartY + chartH} L ${pts[0].px.toFixed(1)} ${chartY + chartH} Z`;

    const gridSteps = [rMin + span * 0.2, rMin + span * 0.5, rMin + span * 0.8];
    const gridSvg = gridSteps.map((val) => {
      const gy = chartY + chartH - ((val - rMin) / span) * chartH;
      return `
        <line x1="${chartX}" y1="${gy.toFixed(1)}" x2="${chartX + chartW}" y2="${gy.toFixed(1)}" stroke="rgba(148,163,184,0.14)" stroke-width="1"/>
        <text x="${chartX - 12}" y="${(gy + 4).toFixed(1)}" text-anchor="end" font-family="${FONT}" font-size="11" font-weight="600" fill="#64748b">${val.toFixed(2)}</text>
      `;
    }).join('');

    const strokeCol = scout.netChange < 0 ? '#fb7185' : '#10b981';
    const areaGradId = scout.netChange < 0 ? 'sparkAreaDown' : 'sparkArea';
    const pointsSvg = pts.map((p) => {
      const ring = p.wl === 'W' ? '#34d399' : (p.wl === 'L' ? '#fb7185' : '#94a3b8');
      return `
        <circle cx="${p.px.toFixed(1)}" cy="${p.py.toFixed(1)}" r="6" fill="#0f172a" stroke="${ring}" stroke-width="3"/>
        <text x="${p.px.toFixed(1)}" y="${(p.py - 12).toFixed(1)}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" fill="#e2e8f0">${ratings.formatRating(p.rating)}</text>
        <text x="${p.px.toFixed(1)}" y="${chartY + chartH + 26}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#64748b">${escapeXml(p.label)}</text>
      `;
    }).join('');

    trajectoryInnerSvg = `
      ${gridSvg}
      <path d="${areaPath}" fill="url(#${areaGradId})"/>
      <path d="${linePath}" fill="none" stroke="${strokeCol}" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>
      ${pointsSvg}
    `;
  } else {
    trajectoryInnerSvg = `
      <rect x="${chartX - 10}" y="${chartY + 20}" width="${chartW + 10}" height="125" rx="14" fill="rgba(15,23,42,0.55)" stroke="rgba(148,163,184,0.16)" stroke-dasharray="6 4"/>
      <text x="${chartX + chartW / 2}" y="${chartY + 76}" text-anchor="middle" font-family="${FONT}" font-size="16" font-weight="700" fill="#cbd5e1">No scored match history in current retention window</text>
      <text x="${chartX + chartW / 2}" y="${chartY + 104}" text-anchor="middle" font-family="${FONT}" font-size="13" font-weight="500" fill="#64748b">Report match results with !score to track NTRP movement over time</text>
    `;
  }

  // Spectrum gauge 2.50 - 4.50
  const gx = PAD + 435;
  const gw = 635;
  const gMap = (r) => gx + ((Math.max(2.5, Math.min(4.5, r)) - 2.5) / 2.0) * gw;
  const playerX = gMap(player.rating);
  const avgX = gMap(clubAvg);

  // Clamp YOU badge inside gauge box
  const youBadgeCenter = Math.max(gx + 44, Math.min(gx + gw - 44, playerX));

  const av = renderAvatarCircle({
    profile,
    cx: PAD + 95,
    cy: 242,
    r: 56,
    ringColor: tc.main,
    strokeWidth: 4,
    clipId: 'scout_avatar',
    fontSize: 34
  });

  // Net delta badge
  let netText = `STEADY • ${scout.windowCount} MATCH${scout.windowCount === 1 ? '' : 'ES'}`;
  let netColor = '#cbd5e1';
  let netBg = 'rgba(148,163,184,0.14)';
  let netBorder = 'rgba(148,163,184,0.32)';
  if (scout.windowCount === 0) {
    netText = 'NO SCORED MATCHES';
  } else if (scout.netChange > 0) {
    netText = `▲ +${formatDeltaMag(scout.netChange)} (${scout.windowCount} MATCH${scout.windowCount === 1 ? '' : 'ES'})`;
    netColor = '#34d399';
    netBg = 'rgba(16,185,129,0.16)';
    netBorder = 'rgba(16,185,129,0.4)';
  } else if (scout.netChange < 0) {
    netText = `▼ -${formatDeltaMag(scout.netChange)} (${scout.windowCount} MATCH${scout.windowCount === 1 ? '' : 'ES'})`;
    netColor = '#fb7185';
    netBg = 'rgba(244,63,94,0.16)';
    netBorder = 'rgba(244,63,94,0.4)';
  }

  // Recent changes log rows
  const logSvg = recentLog.length > 0
    ? recentLog.map((item, i) => {
        const ly = 794 + i * 44;
        const pillColor = item.win ? '#34d399' : '#fb7185';
        const pillBg = item.win ? 'rgba(16,185,129,0.16)' : 'rgba(244,63,94,0.16)';
        return `
          <g transform="translate(${PAD + 379}, ${ly - 22})">
            <rect x="0" y="0" width="4" height="32" rx="2" fill="${pillColor}"/>
            <text x="14" y="21" font-family="${FONT}" font-size="13" font-weight="700" fill="#94a3b8">${escapeXml(item.date)}</text>
            <text x="80" y="21" font-family="${FONT}" font-size="14" font-weight="700" fill="#f8fafc">${escapeXml(truncateText(item.match, 32))}</text>
            <text x="515" y="21" text-anchor="end" font-family="${FONT}" font-size="14" font-weight="700" fill="#cbd5e1">${escapeXml(truncateText(item.score, 16))}</text>
            <rect x="534" y="4" width="74" height="24" rx="12" fill="${pillBg}"/>
            <text x="571" y="20" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="800" fill="${pillColor}">${escapeXml(item.delta)}</text>
            <text x="698" y="21" text-anchor="end" font-family="${FONT}" font-size="14" font-weight="800" fill="#f8fafc">→ ${escapeXml(item.after)}</text>
          </g>
        `;
      }).join('')
    : `
      <text x="${PAD + 379}" y="820" font-family="${FONT}" font-size="14" font-weight="600" fill="#94a3b8">No recent scored matches recorded yet.</text>
      <text x="${PAD + 379}" y="846" font-family="${FONT}" font-size="12.5" font-weight="500" fill="#64748b">Once matches are reported via !score, per-match rating shifts appear here.</text>
    `;

  const partnersSvg = doublesWindow.idealPartners.length > 0
    ? doublesWindow.idealPartners.map((partner, idx) =>
        `<text x="${PAD + 22}" y="${858 + idx * 24}" font-family="${FONT}" font-size="14" font-weight="700" fill="#e2e8f0">• ${escapeXml(truncateText(partner.displayName, 20))} (${ratings.formatRating(partner.rating)})</text>`
      ).join('')
    : `<text x="${PAD + 22}" y="864" font-family="${FONT}" font-size="13" font-weight="500" fill="#64748b">No group peers inside ±${doublesWindow.maxGap.toFixed(2)} range yet</text>`;

  const clubName = scout.groupLabel || 'Tennis Group';
  const netStr = scout.netChange > 0 ? `+${formatDeltaMag(scout.netChange)}` : (scout.netChange < 0 ? `-${formatDeltaMag(scout.netChange)}` : '0.00');
  const trajSummary = scout.windowCount > 0
    ? `Peak: ${ratings.formatRating(scout.peakRating)} • Low: ${ratings.formatRating(scout.lowRating)} • Net: ${netStr}`
    : `Current Rating: ${ratings.formatRating(player.rating)}`;
  const rankBadge = `RANK #${rank} OF ${totalPlayers} • TOP ${topPct}%`;

  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      ${sharedDefsSvg(W, H)}
      <defs>${av.defs}</defs>

      <!-- Header -->
      <rect x="${PAD}" y="32" width="175" height="28" rx="14" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.45)" stroke-width="1"/>
      <text x="${PAD + 87}" y="50" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.8" fill="#38bdf8">TENBOT RATING SCOUT</text>
      <rect x="${PAD + 186}" y="32" width="210" height="28" rx="14" fill="rgba(148,163,184,0.12)" stroke="rgba(148,163,184,0.3)" stroke-width="1"/>
      <text x="${PAD + 291}" y="50" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" fill="#cbd5e1">${escapeXml(rankBadge)}</text>

      <rect x="${W - PAD - 190}" y="32" width="190" height="34" rx="17" fill="${tc.bg}" stroke="${tc.border}" stroke-width="1.2"/>
      <text x="${W - PAD - 95}" y="53" text-anchor="middle" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="0.8" fill="${tc.soft}">${escapeXml(tc.label)}</text>

      <text x="${PAD}" y="102" font-family="${FONT}" font-size="38" font-weight="800" fill="#ffffff">${escapeXml(truncateText(player.displayName, 30))}</text>
      <text x="${PAD}" y="128" font-family="${FONT}" font-size="15" font-weight="500" fill="#94a3b8">${escapeXml(clubName)} • NTRP Trajectory &amp; Matchmaking Profile</text>

      <!-- Hero Card -->
      <rect x="${PAD}" y="152" width="${W - PAD * 2}" height="206" rx="18" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.24)" stroke-width="1.2"/>

      ${av.svg}
      <rect x="${PAD + 28}" y="314" width="134" height="24" rx="12" fill="${tc.bg}" stroke="${tc.border}" stroke-width="1"/>
      <text x="${PAD + 95}" y="330" text-anchor="middle" font-family="${FONT}" font-size="10.5" font-weight="800" fill="${tc.soft}">${escapeXml(tc.label)}</text>

      <line x1="${PAD + 190}" y1="180" x2="${PAD + 190}" y2="332" stroke="rgba(148,163,184,0.18)" stroke-width="1"/>

      <text x="${PAD + 216}" y="192" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1" fill="#94a3b8">CURRENT NTRP</text>
      <text x="${PAD + 216}" y="246" font-family="${FONT}" font-size="52" font-weight="800" fill="${tc.soft}">${ratings.formatRating(player.rating)}</text>
      <rect x="${PAD + 216}" y="264" width="174" height="26" rx="13" fill="${netBg}" stroke="${netBorder}" stroke-width="1"/>
      <text x="${PAD + 303}" y="281" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="800" fill="${netColor}">${escapeXml(netText)}</text>
      <text x="${PAD + 216}" y="316" font-family="${FONT}" font-size="11.5" font-weight="600" fill="#94a3b8">${scout.matchCount} scored match${scout.matchCount === 1 ? '' : 'es'} • Avg ${ratings.formatRating(clubAvg)}</text>
      <line x1="${PAD + 408}" y1="180" x2="${PAD + 408}" y2="332" stroke="rgba(148,163,184,0.18)" stroke-width="1"/>

      <!-- Spectrum Gauge -->
      <text x="${gx}" y="192" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1" fill="#94a3b8">POSITION ON CLUB NTRP SPECTRUM (2.50 – 4.50)</text>
      <rect x="${gx}" y="240" width="${gw}" height="12" rx="6" fill="url(#spectrumGrad)" opacity="0.85"/>
      ${[2.5, 3.0, 3.5, 4.0, 4.5].map((v) => {
        const tx = gMap(v);
        return `
          <line x1="${tx.toFixed(1)}" y1="234" x2="${tx.toFixed(1)}" y2="258" stroke="rgba(255,255,255,0.35)" stroke-width="1.5"/>
          <text x="${tx.toFixed(1)}" y="276" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="700" fill="#94a3b8">${v.toFixed(1)}</text>
        `;
      }).join('')}

      <line x1="${avgX.toFixed(1)}" y1="224" x2="${avgX.toFixed(1)}" y2="262" stroke="#cbd5e1" stroke-width="1.5" stroke-dasharray="3 3"/>
      <text x="${Math.max(gx + 55, Math.min(gx + gw - 55, avgX)).toFixed(1)}" y="218" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="700" fill="#cbd5e1">CLUB AVG ${ratings.formatRating(clubAvg)}</text>

      <circle cx="${playerX.toFixed(1)}" cy="246" r="12" fill="#0f172a" stroke="#ffffff" stroke-width="3.5"/>
      <rect x="${(youBadgeCenter - 44).toFixed(1)}" y="294" width="88" height="24" rx="12" fill="${tc.main}"/>
      <text x="${youBadgeCenter.toFixed(1)}" y="310" text-anchor="middle" font-family="${FONT}" font-size="12" font-weight="800" fill="#09111e">${scout.isSelf ? 'YOU' : 'NTRP'} ${ratings.formatRating(player.rating)}</text>

      <!-- Trajectory Card -->
      <rect x="${PAD}" y="378" width="${W - PAD * 2}" height="304" rx="18" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.24)" stroke-width="1.2"/>
      <text x="${PAD + 24}" y="410" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="1" fill="#f8fafc">RATING TRAJECTORY${scout.windowCount > 0 ? ` (LAST ${scout.windowCount} MATCH${scout.windowCount === 1 ? '' : 'ES'})` : ''}</text>
      <text x="${W - PAD - 24}" y="410" text-anchor="end" font-family="${FONT}" font-size="13" font-weight="700" fill="${scout.netChange < 0 ? '#fb7185' : '#34d399'}">${escapeXml(trajSummary)}</text>
      ${trajectoryInnerSvg}

      <!-- Bottom Split: Doubles Chemistry & Recent Impact -->
      <rect x="${PAD}" y="702" width="335" height="224" rx="18" fill="url(#cardSurface)" stroke="rgba(56,189,248,0.32)" stroke-width="1.2"/>
      <text x="${PAD + 22}" y="734" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="1" fill="#38bdf8">BALANCED DOUBLES WINDOW</text>
      <text x="${PAD + 22}" y="766" font-family="${FONT}" font-size="24" font-weight="800" fill="#ffffff">${ratings.formatRating(doublesWindow.low)} – ${ratings.formatRating(doublesWindow.high)}</text>
      <text x="${PAD + 22}" y="788" font-family="${FONT}" font-size="12.5" font-weight="500" fill="#94a3b8">Within Tenbot ±${doublesWindow.maxGap.toFixed(2)} pair gap rule</text>
      <line x1="${PAD + 22}" y1="806" x2="${PAD + 313}" y2="806" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>
      <text x="${PAD + 22}" y="832" font-family="${FONT}" font-size="11.5" font-weight="800" fill="#94a3b8">IDEAL CLUB PARTNERS</text>
      ${partnersSvg}

      <rect x="${PAD + 355}" y="702" width="${W - PAD * 2 - 355}" height="224" rx="18" fill="url(#cardSurface)" stroke="rgba(148,163,184,0.24)" stroke-width="1.2"/>
      <text x="${PAD + 379}" y="734" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="1" fill="#94a3b8">RECENT RATING CHANGES</text>
      <text x="${W - PAD - 24}" y="734" text-anchor="end" font-family="${FONT}" font-size="12" font-weight="600" fill="#64748b">Latest ${recentLog.length} scored match${recentLog.length === 1 ? '' : 'es'}</text>
      <line x1="${PAD + 379}" y1="752" x2="${W - PAD - 24}" y2="752" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>
      ${logSvg}

      <text x="${PAD}" y="${H - 20}" font-family="${FONT}" font-size="13" font-weight="500" fill="#64748b">Derived from club ratings &amp; retained scored match history</text>
      <text x="${W - PAD}" y="${H - 20}" text-anchor="end" font-family="${FONT}" font-size="13" font-weight="600" fill="#64748b">Tenbot • !ratings ${escapeXml(truncateText(player.displayName, 20))}</text>
    </svg>
  `;

  return {
    buffer: svgToPngBuffer(svg),
    svg
  };
}

function formatFilteredGroupRatingsText(data, chatId = null) {
  if (!data.activeOnly && !data.tierFilter) {
    return formatRatings(chatId);
  }
  if (data.rows.length === 0) {
    const filterDesc = [data.activeOnly ? 'active' : null, data.tierFilter ? data.tierFilter.label : null].filter(Boolean).join(', ');
    return `📊 No rated players matched (${filterDesc}).`;
  }
  const tags = [data.activeOnly ? 'Active' : null, data.tierFilter ? data.tierFilter.key : null].filter(Boolean).join(', ');
  const lines = data.rows.map((p) => `${p.rank}. ${p.displayName} — ${ratings.formatRating(p.rating)}`);
  return `📊 Player ratings (${tags}, ${ratings.formatRating(ratings.MIN_RATING)}–${ratings.formatRating(ratings.MAX_RATING)}):\n${lines.join('\n')}`;
}

/**
 * Main async handler for `!ratings` / `get_ratings` supporting adaptive cards,
 * single-player scout cards, pagination (>48), tier/active filters, and `--text`.
 */
async function handleRatingsCommand({
  sock = null,
  chatId = null,
  sender = null,
  senderJid = null,
  rawArgs = '',
  mentionedJids = [],
  textOnly = false,
  tier = null,
  activeOnly = false
} = {}) {
  const effectiveChatId = chatId && chatId.endsWith('@g.us') ? chatId : null;
  const parsed = parseRatingsArguments(rawArgs);
  const useText = Boolean(textOnly || parsed.textOnly);
  const filterActive = Boolean(activeOnly || parsed.activeOnly);
  const effectiveTier = tier ? (parseTierToken(tier) || parsed.tierFilter) : parsed.tierFilter;

  // 1. Single-player lookup: `!ratings <player>` or `!ratings me`
  if (parsed.playerQuery) {
    if (useText) {
      return {
        text: handleGetRatings({
          player: parsed.playerQuery,
          sender,
          senderJid,
          chatId: effectiveChatId
        }),
        textSummary: handleGetRatings({
          player: parsed.playerQuery,
          sender,
          senderJid,
          chatId: effectiveChatId
        })
      };
    }

    const scout = buildPlayerRatingsCardData(parsed.playerQuery, {
      chatId: effectiveChatId,
      sender,
      senderJid,
      mentionedJids
    });

    if (scout.notFound) {
      const fallbackText = handleGetRatings({
        player: parsed.playerQuery,
        sender,
        senderJid,
        chatId: effectiveChatId
      });
      return {
        error: `No recorded rating found for "${scout.lookupName}".`,
        text: fallbackText,
        textSummary: fallbackText
      };
    }

    await fetchAvatarsForPlayers(sock, [scout.profile]);
    const { buffer, svg } = renderPlayerRatingsScoutCard(scout);
    const netSign = scout.netChange > 0 ? '+' : (scout.netChange < 0 ? '-' : '');
    const netNote = scout.windowCount > 0
      ? ` (${netSign}${formatDeltaMag(scout.netChange)} over ${scout.windowCount} match${scout.windowCount === 1 ? '' : 'es'})`
      : '';
    const textSummary = `📊 ${scout.player.displayName}: ${ratings.formatRating(scout.player.rating)} • Rank #${scout.rank}/${scout.totalPlayers}${netNote} [${scout.sourceLabel}]`;

    return {
      mode: 'player',
      image: buffer,
      svg,
      data: scout,
      textSummary
    };
  }

  // 2. Group / club roster
  const data = buildGroupRatingsCardData(effectiveChatId, {
    activeOnly: filterActive,
    tierFilter: effectiveTier
  });
  const textSummary = formatFilteredGroupRatingsText(data, effectiveChatId);

  if (useText) {
    return {
      mode: 'text',
      data,
      text: textSummary,
      textSummary
    };
  }

  if (data.rows.length === 0) {
    return {
      error: textSummary,
      text: textSummary,
      textSummary,
      data
    };
  }

  // Fetch avatars (for <=48 players to avoid large WhatsApp storms; first 48 always get avatars)
  const avatarTargets = data.rows.slice(0, MAX_PLAYERS_PER_PAGE).map((r) => r.profile);
  await fetchAvatarsForPlayers(sock, avatarTargets);

  const rendered = renderGroupRatingsInfographic(data);
  if (rendered.images.length > 1) {
    return {
      mode: 'group',
      layout: rendered.layout,
      images: rendered.images,
      svgs: rendered.svgs,
      data,
      textSummary
    };
  }

  return {
    mode: 'group',
    layout: rendered.layout,
    image: rendered.images[0],
    svg: rendered.svgs[0],
    data,
    textSummary
  };
}

module.exports = {
  parseRatingsArguments,
  parseTierToken,
  tierColor,
  buildGroupRatingsCardData,
  buildPlayerRatingsCardData,
  renderGroupRatingsInfographic,
  renderPlayerRatingsScoutCard,
  handleRatingsCommand,
  MAX_PLAYERS_PER_PAGE
};
