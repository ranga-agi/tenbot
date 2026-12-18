/**
 * Match Scores, Freeform Score Parsing & Leaderboard Commands
 */

const stats = require('../../stats');
const ratings = require('../../ratings');
const namesStore = require('../../names');
const { parseScoreReports, parseSets: parseSharedScoreSets, SCORE_LIST: SHARED_SCORE_LIST, SIDE_SEPARATOR } = require('../../scoreReport');
const { findMatchupFor } = require('../../matchups');
const { isUserAdmin, extractGroupFlag } = require('../groupCommands');
const groupsConfig = require('../../groupsConfig');
const { nameFor, knownPlayers } = require('./profile');
const { sendMessageAndRecord } = require('../../botMessage');
const { computePostMatchCallouts } = require('../../matchupCallouts');
const { computeGroupBadges, formatGroupBadgesTextSummary } = require('../../groupBadges');

const SELF_WORDS = new Set(['i', 'me', 'myself', 'we', 'us', 'my team', 'our team']);

const INVISIBLE_FORMAT_CHARS_RE = stats.INVISIBLE_FORMAT_CHARS_RE || /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function stripInvisible(str) {
  return String(str || '').replace(INVISIBLE_FORMAT_CHARS_RE, '').trim();
}

const recentFreeformScores = new Map();
const FREEFORM_DUPLICATE_WINDOW_MS = 10 * 60 * 1000;

const SCORE_TAIL_PATTERN = `((?:\\(\\s*${SHARED_SCORE_LIST}\\)|${SHARED_SCORE_LIST}))$`;
const SCORE_BOUNDARY_PATTERN = `(?:\\s*[:,=]+\\s*|\\s+[-–—]+\\s+|\\s+|(?=\\())`;
const WINNER_FIRST_MATCH_REGEX = new RegExp(`^(.+?)\\s+(?:def|beat|beats|defeated|defeats|d\\.)\\s+(.+?)${SCORE_BOUNDARY_PATTERN}${SCORE_TAIL_PATTERN}`, 'i');
const NEUTRAL_MATCH_REGEX = new RegExp(`^(.+?)\\s+(?:vs\\.?|versus|v\\.)\\s+(.+?)${SCORE_BOUNDARY_PATTERN}${SCORE_TAIL_PATTERN}`, 'i');
const SCORE_ONLY_REGEX = new RegExp(`^${SCORE_TAIL_PATTERN}`, 'i');
const SCORE_TAIL_STRICT_REGEX = new RegExp(SCORE_TAIL_PATTERN, 'i');
const PROTECTED_ABBREV_BEFORE_PERIOD_RE = /(?:^|[\s&+/,\-–—.(])(?:[a-z]|vs|v|def|d|no|mr|mrs|ms|dr|prof|jr|sr|st)$/i;
const LEADING_LIST_NUMBER_BEFORE_PERIOD_RE = /^\s*(?:[-•*]\s+)?\d+$/;
const LEADING_COURT_OR_MATCH_PREFIX_RE = /^\s*(?:(?:[-•*]|\d+[.)])\s+)?(?:(?:court|ct|match)\s*\d+|c\d+|m\d+)$/i;
const SECTION_HEADER_REGEX = /^(?:set|round|rotation)\s*(?:#|no\.?)?\s*(?:\d+|first|second|third|fourth|fifth|one|two|three|four|five)\s*[:\-–—]*$/i;

function parseSide(side) {
  // Shares SIDE_SEPARATOR with the freeform conversational parser (lib/scoreReport.js)
  // so "!score" and "@tenbot Mike beat John ..." accept the same delimiters between
  // names (&, +, /, comma, "and", "with", a bare dash) instead of silently drifting
  // apart as each gets extended separately.
  return stripInvisible(side)
    .split(SIDE_SEPARATOR)
    .map((name) => stripInvisible(name))
    .filter(Boolean);
}

function parseSideForChat(rawSide, chatId = null) {
  const trimmed = stripInvisible(rawSide);
  if (!trimmed) return [];
  if (chatId) {
    const wholeMatch = namesStore.findIdByNameOrAlias(trimmed, chatId);
    if (wholeMatch && wholeMatch.entry?.name) {
      return [trimmed];
    }
  }
  return parseSide(trimmed);
}

const formatSide = (names) => names.join(' & ');
const formatSets = (sets) => sets.map(([a, b]) => `${a}-${b}`).join(' ');

function resolveCanonicalPlayers(names, chatId) {
  return names.map((n) => {
    const clean = stripInvisible(n);
    const match = namesStore.findIdByNameOrAlias(clean, chatId) ||
      (stats.isExplicitWhatsAppRef && stats.isExplicitWhatsAppRef(clean) ? namesStore.findIdByNameOrAlias(clean, null) : null);
    if (match && match.entry?.name) {
      return (match.id && typeof namesStore.getDisplayName === 'function' && namesStore.getDisplayName(match.id, chatId)) || match.entry.name;
    }
    if (stats.isExplicitWhatsAppRef && stats.isExplicitWhatsAppRef(clean) && typeof stats.resolvePlayerDisplayName === 'function') {
      return stats.resolvePlayerDisplayName(clean, chatId);
    }
    return clean;
  });
}

function resolveSideStorageIdsAndDisplay(names, chatId, options = {}) {
  const mentionedJids = Array.isArray(options?.mentionedJids) ? options.mentionedJids : [];
  const presetIds = options?.presetIds instanceof Map ? options.presetIds : null;
  const ids = [];
  const displayNames = [];

  for (const raw of names) {
    const clean = stripInvisible(raw);
    if (!clean) continue;

    let storageId = presetIds ? (presetIds.get(clean.toLowerCase()) || null) : null;
    if (!storageId) {
      storageId = typeof stats.resolvePlayerIdForStorage === 'function'
        ? stats.resolvePlayerIdForStorage(clean, chatId, { mentionedJids })
        : clean;
    }

    const isRef = typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(clean);
    let disp = null;
    const match = namesStore.findIdByNameOrAlias(clean, chatId) ||
      (isRef ? namesStore.findIdByNameOrAlias(clean, null) : null);
    if (match?.entry?.name && !(typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(match.entry.name))) {
      disp = (typeof namesStore.getDisplayName === 'function' && namesStore.getDisplayName(match.id, chatId)) || match.entry.name;
    }
    if (!disp) {
      disp = typeof stats.resolvePlayerDisplayName === 'function'
        ? stats.resolvePlayerDisplayName(storageId, chatId, !isRef ? clean : null)
        : clean;
    }

    ids.push(storageId || clean);
    displayNames.push(disp || clean);
  }

  return { ids, displayNames };
}

function parseScoreSets(score) {
  return parseSharedScoreSets(score);
}

function stripScoreLinePrefix(line) {
  return String(line || '')
    .trim()
    .replace(/^(?:[-•*]|\d+[.)])\s+/, '')
    .replace(/^(?:(?:court|ct|match)\s*\d+|c\d+|m\d+)\s*[:.\-–—]\s*/i, '')
    .trim();
}

function splitSegmentOnPeriods(segment) {
  const s = String(segment || '');
  if (!s.includes('.')) return [s];

  const parts = [];
  let start = 0;

  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '.') continue;

    const current = s.slice(start, i);
    const trimmedCurrent = current.trim();
    if (!trimmedCurrent) {
      start = i + 1;
      continue;
    }

    const endsWithProtected =
      PROTECTED_ABBREV_BEFORE_PERIOD_RE.test(current) ||
      LEADING_LIST_NUMBER_BEFORE_PERIOD_RE.test(current) ||
      LEADING_COURT_OR_MATCH_PREFIX_RE.test(current);

    if (endsWithProtected) continue;

    let j = i + 1;
    while (j < s.length && s[j] === '.') j++;
    const after = s.slice(j);

    const atEnd = /^\s*$/.test(after);
    const followedBySpace = /^\s+/.test(after);
    const tightScoreBoundary =
      after.length > 0 &&
      /^(?:[a-z@#•*\-]|\d+[.)])/i.test(after) &&
      SCORE_TAIL_STRICT_REGEX.test(current.slice(-120));

    if (atEnd || followedBySpace || tightScoreBoundary) {
      parts.push(current);
      i = j - 1;
      start = j;
    }
  }

  const tail = s.slice(start);
  if (tail.trim()) parts.push(tail);
  return parts;
}

function splitScoreCommandEntries(rawBody) {
  const segments = String(rawBody || '')
    .split(/\r?\n|;/)
    .flatMap((line) => splitSegmentOnPeriods(line))
    .map((line) => stripScoreLinePrefix(line))
    .filter(Boolean);

  if (segments.length > 1) {
    const nonHeaders = segments.filter((seg) => !SECTION_HEADER_REGEX.test(seg));
    if (nonHeaders.length > 0) return nonHeaders;
  }

  return segments;
}

/**
 * Parses "<winner> def <loser> <score>" or "<side1> vs <side2> <score>".
 * For neutral separators ("vs", "vs.", "versus", "v."), the match is recorded
 * directly as "vs" with sides and set scores in the order provided (points and
 * ratings are calculated per individual set, so 2-set splits like 6-4 4-6 work).
 * Matches entered with "def"/"beat" are also recorded as "vs".
 *
 * Returns null if `text` does not match either pattern,
 * `{ error }` if matched but invalid (uneven teams),
 * or `{ winners, losers, sets, format }` on success.
 */
function parseMatchResultExpression(text, chatId = null) {
  const trimmed = stripInvisible(text);
  const match = trimmed.match(WINNER_FIRST_MATCH_REGEX) || trimmed.match(NEUTRAL_MATCH_REGEX);
  if (!match) return null;

  const [, rawSideA, rawSideB, rawScore] = match;
  const sideA = parseSideForChat(rawSideA, chatId);
  const sideB = parseSideForChat(rawSideB, chatId);
  const sets = parseScoreSets(rawScore);

  if (sideA.length === 0 || sideB.length === 0) {
    return { error: 'Couldn\'t find players on both sides of the score.' };
  }

  const winners = resolveCanonicalPlayers(sideA, chatId);
  const losers = resolveCanonicalPlayers(sideB, chatId);

  return { winners, losers, sets, format: 'vs' };
}

function parseMatchResultWithIds(text, chatId = null, options = {}) {
  const trimmed = stripInvisible(text);
  const match = trimmed.match(WINNER_FIRST_MATCH_REGEX) || trimmed.match(NEUTRAL_MATCH_REGEX);
  if (!match) return null;

  const [, rawSideA, rawSideB, rawScore] = match;
  const sideA = parseSideForChat(rawSideA, chatId);
  const sideB = parseSideForChat(rawSideB, chatId);
  const sets = parseScoreSets(rawScore);

  if (sideA.length === 0 || sideB.length === 0) {
    return { error: 'Couldn\'t find players on both sides of the score.' };
  }

  const winResolved = resolveSideStorageIdsAndDisplay(sideA, chatId, options);
  const loseResolved = resolveSideStorageIdsAndDisplay(sideB, chatId, options);

  return {
    winners: winResolved.displayNames,
    losers: loseResolved.displayNames,
    winnerIds: winResolved.ids,
    loserIds: loseResolved.ids,
    sets,
    format: 'vs'
  };
}

function filterLeaderboardForGroup(board, chatId = null) {
  if (!Array.isArray(board) || board.length === 0) return [];
  if (chatId && chatId.endsWith('@g.us')) {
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
      if (filtered.length > 0) {
        return filtered;
      }
    }
  }
  return board;
}

function formatPts(val) {
  if (typeof stats.formatLeaderboardPoints === 'function') {
    return stats.formatLeaderboardPoints(val);
  }
  const rounded = Math.round(Number(val || 0) * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function formatLeaderboard(chatId = null, options = {}) {
  const board = stats.getLeaderboard(chatId, options);
  const now = options.now || new Date();
  const sj = stats.getSanJoseParts ? stats.getSanJoseParts(now) : null;
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const curMonthIdx = Number.isInteger(options.month) ? options.month : (sj ? sj.month : now.getMonth());
  const curYear = Number.isInteger(options.year) ? options.year : (sj ? sj.year : now.getFullYear());
  const monthLabel = options.allTime ? 'All-Time (Retained Scores)' : `${monthNames[curMonthIdx]} ${curYear}`;

  if (board.length === 0) {
    return `No matches recorded for ${monthLabel} yet. Use "!score <side1> vs <side2> <score>" to log one.`;
  }

  const displayBoard = filterLeaderboardForGroup(board, chatId);
  const minSets = typeof stats.resolveLeaderboardMinSets === 'function'
    ? stats.resolveLeaderboardMinSets(chatId, options)
    : (Number.isFinite(Number(displayBoard[0]?.minSets)) ? Number(displayBoard[0].minSets) : 5);
  const hasUnqualified = minSets > 0 && displayBoard.some((p) => p.qualified === false);

  const medals = ['🥇', '🥈', '🥉'];
  const lines = displayBoard.map((p, i) => {
    const rankLabel = i < medals.length ? medals[i] : `${i + 1}.`;
    const scoreStr = typeof p.score === 'number' ? p.score.toFixed(2) : String(p.points);
    const ptsStr = formatPts(p.points);
    const diff = p.gamesWon - p.gamesLost;
    const diffStr = diff > 0 ? `+${diff}` : String(diff);
    const displayName = (p.id && namesStore.getDisplayName(p.id, chatId)) || p.name;
    const qualSuffix = (minSets > 0 && p.qualified === false) ? ` • Provisional (<${minSets} sets)` : '';
    return (
      `${rankLabel} *${displayName}* — *${scoreStr} avg*\n` +
      `   ${p.wins}W–${p.losses}L sets • ${ptsStr} pts • ${p.gamesWon}–${p.gamesLost} games (${diffStr})${qualSuffix}`
    );
  });
  const scoringMode = typeof stats.resolveLeaderboardScoringMode === 'function'
    ? stats.resolveLeaderboardScoringMode(chatId, options)
    : 'raw';
  let scoringFooter = '_Scoring: smoothed pts/set (Win: 10+margin, Loss: 6-margin; +16 pts / +4 sets baseline) • Tiebreaker: total pts, game diff_';
  if (scoringMode === 'scaled') {
    scoringFooter = '_Scoring: rating-scaled smoothed pts/set (Win: 10+margin, Loss: 6-margin × [0.70–1.30] rating factor; +16 pts / +4 sets baseline) • Tiebreaker: total pts, game diff_';
  } else if (scoringMode === 'elo') {
    scoringFooter = '_Scoring: Elo-adjusted smoothed pts/set (8 + 16 × [actual − expected]; +16 pts / +4 sets baseline) • Tiebreaker: total pts, game diff_';
  }
  const qualFooter = minSets > 0
    ? `\n_Qualification: Players with ≥${minSets} sets rank above provisional (<${minSets} sets) players_`
    : '';
  return `🏆 *Leaderboard (${monthLabel})*\n\n${lines.join('\n\n')}\n\n${scoringFooter}${qualFooter}`;
}

function buildMonthlyPerformanceAnalytics(chatId = null, options = {}) {
  const now = options.now || new Date();
  const sj = stats.getSanJoseParts ? stats.getSanJoseParts(now) : null;
  const targetYear = Number.isInteger(options.year) ? options.year : (sj ? sj.year : now.getFullYear());
  const targetMonth = Number.isInteger(options.month) ? options.month : (sj ? sj.month : now.getMonth());
  const isAllTime = options.allTime === true || options.scope === 'all';
  const scoringMode = typeof stats.resolveLeaderboardScoringMode === 'function'
    ? stats.resolveLeaderboardScoringMode(chatId, options)
    : 'raw';

  const rawMatches = typeof stats.loadGroupScores === 'function' ? stats.loadGroupScores(chatId) : [];
  const preRatingsMap = scoringMode !== 'raw' && typeof stats.resolvePreMatchTeamRatings === 'function'
    ? stats.resolvePreMatchTeamRatings(rawMatches)
    : null;
  const monthMatches = rawMatches
    .filter((m) => {
      if (!m || typeof m !== 'object') return false;
      if (chatId && m.chatId && m.chatId !== chatId) return false;
      if (isAllTime) return true;
      const matchDate = m.date ? new Date(m.date) : null;
      if (!matchDate || Number.isNaN(matchDate.getTime())) return false;
      const mParts = stats.getSanJoseParts
        ? stats.getSanJoseParts(matchDate)
        : { year: matchDate.getFullYear(), month: matchDate.getMonth() };
      return mParts.year === targetYear && mParts.month === targetMonth;
    })
    .sort((a, b) => new Date(a.date || 0).getTime() - new Date(b.date || 0).getTime());

  const playerDetails = new Map();
  const resolvePlayerMeta = (raw, match = null, fallbackName = null) => {
    const scopeChatId = match?.chatId || chatId || null;
    const resolvedId = typeof stats.resolvePlayerIdForStorage === 'function'
      ? stats.resolvePlayerIdForStorage(raw, scopeChatId, { onlyIfUnambiguous: false })
      : '';
    const isCanon = typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(resolvedId);
    const normId = isCanon && typeof stats.normalizeWaRef === 'function' ? stats.normalizeWaRef(resolvedId) : null;
    const displayName = typeof stats.resolvePlayerDisplayName === 'function'
      ? stats.resolvePlayerDisplayName(raw, scopeChatId, fallbackName, match?.ratingChanges)
      : (typeof stats.resolveCanonicalName === 'function' ? stats.resolveCanonicalName(raw, scopeChatId) : String(raw || '').trim());
    const key = (normId || displayName).toLowerCase();
    return { key, id: normId, name: displayName };
  };
  const getDetail = (raw, match = null, fallbackName = null) => {
    const meta = typeof raw === 'object' && raw !== null && raw.key !== undefined ? raw : resolvePlayerMeta(raw, match, fallbackName);
    const key = meta.key;
    if (!playerDetails.has(key)) {
      playerDetails.set(key, {
        ...(meta.id ? { id: meta.id } : {}),
        name: meta.name,
        matches: 0,
        matchWins: 0,
        matchLosses: 0,
        matchSplits: 0,
        setsWon: 0,
        setsLost: 0,
        gamesWon: 0,
        gamesLost: 0,
        points: 0,
        longestWinStreak: 0,
        currentWinStreak: 0,
        tightSetsWon: 0,
        tightSetsLost: 0,
        tiebreaksWon: 0,
        tiebreaksLost: 0,
        bagels: 0,
        breadsticks: 0,
        ratingDelta: 0,
        bestMatch: null,
        partners: new Map()
      });
    }
    return playerDetails.get(key);
  };

  let totalSets = 0;

  for (const m of monthMatches) {
    const sideA = Array.isArray(m.winners) && m.winners.length > 0
      ? m.winners.map((n) => String(n || '').trim()).filter(Boolean)
      : (typeof stats.splitPlayers === 'function' ? stats.splitPlayers(m.winner) : parseSide(m.winner || ''));
    const sideB = Array.isArray(m.losers) && m.losers.length > 0
      ? m.losers.map((n) => String(n || '').trim()).filter(Boolean)
      : (typeof stats.splitPlayers === 'function' ? stats.splitPlayers(m.loser) : parseSide(m.loser || ''));
    const fallbackA = typeof stats.splitPlayers === 'function' ? stats.splitPlayers(m.winner) : parseSide(m.winner || '');
    const fallbackB = typeof stats.splitPlayers === 'function' ? stats.splitPlayers(m.loser) : parseSide(m.loser || '');

    let parsedSets = [];
    if (Array.isArray(m.sets) && m.sets.length > 0) {
      parsedSets = m.sets.filter(([w, l]) => Number.isFinite(w) && Number.isFinite(l));
    }
    if (parsedSets.length === 0 && typeof m.score === 'string') {
      parsedSets = parseScoreSets(m.score);
    }

    let aSetsWon = 0;
    let bSetsWon = 0;
    let aGamesTotal = 0;
    let bGamesTotal = 0;
    let aPtsTotal = 0;
    let bPtsTotal = 0;
    const matchSetEventsA = [];
    const matchSetEventsB = [];

    const preRatings = preRatingsMap ? preRatingsMap.get(m) : null;
    for (const [wGames, lGames] of parsedSets) {
      aGamesTotal += wGames;
      bGamesTotal += lGames;
      const setPts = typeof stats.scoreSetPoints === 'function'
        ? stats.scoreSetPoints(wGames, lGames, {
            mode: scoringMode,
            ratingA: preRatings?.ratingA,
            ratingB: preRatings?.ratingB
          })
        : { a: wGames > lGames ? 10 : 0, b: lGames > wGames ? 10 : 0, decided: wGames !== lGames && Math.max(wGames, lGames) >= 4 };
      if (!setPts.decided) continue;

      totalSets += 1;
      aPtsTotal += setPts.a;
      bPtsTotal += setPts.b;
      const aWon = setPts.a > setPts.b;
      const margin = Math.abs(wGames - lGames);
      const isTiebreak = (wGames === 7 && lGames === 6) || (wGames === 6 && lGames === 7);
      const isTight = margin <= 2;

      if (aWon) {
        aSetsWon += 1;
      } else {
        bSetsWon += 1;
      }

      matchSetEventsA.push({
        won: aWon,
        isTiebreak,
        isTight,
        isBagel: aWon && lGames === 0 && wGames >= 6,
        isBreadstick: aWon && lGames === 1 && wGames >= 6
      });
      matchSetEventsB.push({
        won: !aWon,
        isTiebreak,
        isTight,
        isBagel: !aWon && wGames === 0 && lGames >= 6,
        isBreadstick: !aWon && wGames === 1 && lGames >= 6
      });
    }

    if (parsedSets.length === 0) {
      totalSets += 1;
      aSetsWon = 1;
      const fallbackPts = typeof stats.scoreSetPoints === 'function'
        ? stats.scoreSetPoints(6, 3, {
            mode: scoringMode,
            ratingA: preRatings?.ratingA,
            ratingB: preRatings?.ratingB
          })
        : { a: 13, b: 3 };
      aPtsTotal = fallbackPts.a;
      bPtsTotal = fallbackPts.b;
      matchSetEventsA.push({ won: true, isTiebreak: false, isTight: false, isBagel: false, isBreadstick: false });
      matchSetEventsB.push({ won: false, isTiebreak: false, isTight: false, isBagel: false, isBreadstick: false });
    }
    aPtsTotal = Math.round(aPtsTotal * 100) / 100;
    bPtsTotal = Math.round(bPtsTotal * 100) / 100;

    const aMatchOutcome = aSetsWon > bSetsWon || (aSetsWon === bSetsWon && aGamesTotal > bGamesTotal)
      ? 'win'
      : (bSetsWon > aSetsWon || (aSetsWon === bSetsWon && bGamesTotal > aGamesTotal) ? 'loss' : 'split');

    const applySideStats = (team, fallbackTeam, oppTeam, fallbackOpp, myEvents, mySetsWon, oppSetsWon, myGames, oppGames, myPts, outcome) => {
      const oppLabel = oppTeam.map((raw, idx) => resolvePlayerMeta(raw, m, fallbackOpp.length === oppTeam.length ? fallbackOpp[idx] : null).name).join(' & ') || 'Opponent';
      const scoreLabel = m.score || (parsedSets.length > 0 ? formatSets(parsedSets) : 'match');
      const seenOnSide = new Set();

      for (let ti = 0; ti < team.length; ti++) {
        const rawName = team[ti];
        const meta = resolvePlayerMeta(rawName, m, fallbackTeam.length === team.length ? fallbackTeam[ti] : null);
        if (!meta.key || !meta.name) continue;
        if (seenOnSide.has(meta.key)) continue;
        seenOnSide.add(meta.key);

        const d = getDetail(meta);
        d.matches += 1;
        if (outcome === 'win') d.matchWins += 1;
        else if (outcome === 'loss') d.matchLosses += 1;
        else d.matchSplits += 1;

        d.setsWon += mySetsWon;
        d.setsLost += oppSetsWon;
        d.gamesWon += myGames;
        d.gamesLost += oppGames;
        d.points = Math.round((d.points + myPts) * 100) / 100;

        for (const ev of myEvents) {
          if (ev.won) {
            d.currentWinStreak += 1;
            if (d.currentWinStreak > d.longestWinStreak) {
              d.longestWinStreak = d.currentWinStreak;
            }
            if (ev.isTight) d.tightSetsWon += 1;
            if (ev.isTiebreak) d.tiebreaksWon += 1;
            if (ev.isBagel) d.bagels += 1;
            if (ev.isBreadstick) d.breadsticks += 1;
          } else {
            d.currentWinStreak = 0;
            if (ev.isTight) d.tightSetsLost += 1;
            if (ev.isTiebreak) d.tiebreaksLost += 1;
          }
        }

        const gameDiff = myGames - oppGames;
        if (
          !d.bestMatch ||
          myPts > d.bestMatch.pts ||
          (myPts === d.bestMatch.pts && gameDiff > d.bestMatch.gameDiff)
        ) {
          d.bestMatch = {
            pts: myPts,
            score: scoreLabel,
            opponents: oppLabel,
            gameDiff,
            setsWon: mySetsWon,
            setsLost: oppSetsWon
          };
        }

        if (team.length > 1) {
          for (let pi = 0; pi < team.length; pi++) {
            const rawPartner = team[pi];
            const pMeta = resolvePlayerMeta(rawPartner, m, fallbackTeam.length === team.length ? fallbackTeam[pi] : null);
            const pKey = pMeta.key;
            if (!pMeta.name || !pKey || pKey === meta.key) continue;
            if (!d.partners.has(pKey)) {
              d.partners.set(pKey, { name: pMeta.name, setsWon: 0, setsLost: 0, gamesWon: 0, gamesLost: 0 });
            }
            const pStat = d.partners.get(pKey);
            pStat.setsWon += mySetsWon;
            pStat.setsLost += oppSetsWon;
            pStat.gamesWon += myGames;
            pStat.gamesLost += oppGames;
          }
        }
      }
    };

    applySideStats(sideA, fallbackA, sideB, fallbackB, matchSetEventsA, aSetsWon, bSetsWon, aGamesTotal, bGamesTotal, aPtsTotal, aMatchOutcome);
    const bMatchOutcome = aMatchOutcome === 'win' ? 'loss' : (aMatchOutcome === 'loss' ? 'win' : 'split');
    applySideStats(sideB, fallbackB, sideA, fallbackA, matchSetEventsB, bSetsWon, aSetsWon, bGamesTotal, aGamesTotal, bPtsTotal, bMatchOutcome);

    if (Array.isArray(m.ratingChanges)) {
      for (const rc of m.ratingChanges) {
        if ((!rc?.id && !rc?.name) || typeof rc.delta !== 'number' || !Number.isFinite(rc.delta)) continue;
        const meta = resolvePlayerMeta(rc.id || rc.name, m, rc.name);
        if (!meta.key) continue;
        if (playerDetails.has(meta.key)) {
          playerDetails.get(meta.key).ratingDelta += rc.delta;
        }
      }
    }
  }

  return {
    totalMatches: monthMatches.length,
    totalSets,
    playerDetails
  };
}

function buildPlayerPerformanceInsights(entry, rankIndex, topEntries, detail = null) {
  const insights = [];
  const totalSets = (entry.wins || 0) + (entry.losses || 0);
  const winRatePct = totalSets > 0 ? Math.round((entry.wins / totalSets) * 100) : 0;
  const gameDiff = (entry.gamesWon || 0) - (entry.gamesLost || 0);
  const avgGameMargin = totalSets > 0 ? (gameDiff / totalSets) : 0;

  // 1. Podium margin / tiebreaker insight
  if (rankIndex === 0 && topEntries[1]) {
    const second = topEntries[1];
    const displayedDiff = Number((entry.score - second.score).toFixed(2));
    const rawDiff = typeof entry._rawScore === 'number' && typeof second._rawScore === 'number'
      ? (entry._rawScore - second._rawScore)
      : (entry.score - second.score);
    const qualEdge = entry.qualified === true && second.qualified === false;

    if (qualEdge && rawDiff <= 1e-9) {
      const minSetsReq = Number.isFinite(Number(entry.minSets)) ? Number(entry.minSets) : 5;
      insights.push(`Qualified #1 (≥${minSetsReq} sets) ahead of provisional #2 (${second.name}).`);
    } else if (displayedDiff > 0) {
      if (displayedDiff <= 0.15) {
        insights.push(`Photo finish: Edged out #2 (${second.name}) by just ${displayedDiff.toFixed(2)} avg.`);
      } else {
        insights.push(`Took #1 by +${displayedDiff.toFixed(2)} avg ahead of #2 (${second.name}).`);
      }
    } else if (rawDiff > 1e-9) {
      insights.push(`Tiebreaker edge: Tied #2 (${second.name}) at ${entry.score.toFixed(2)} avg (${entry._rawScore.toFixed(3)} vs ${second._rawScore.toFixed(3)} raw).`);
    } else if (entry.points !== second.points) {
      insights.push(`Won #1 on total points tiebreaker (${formatPts(entry.points)} vs ${formatPts(second.points)} pts).`);
    } else {
      const secondDiff = second.gamesWon - second.gamesLost;
      const d1Str = gameDiff > 0 ? `+${gameDiff}` : String(gameDiff);
      const d2Str = secondDiff > 0 ? `+${secondDiff}` : String(secondDiff);
      if (gameDiff !== secondDiff) {
        insights.push(`Won #1 on game differential tiebreaker (${d1Str} vs ${d2Str}).`);
      } else if (entry.gamesLost !== second.gamesLost) {
        insights.push(`Shared top avg (${entry.score.toFixed(2)}) with ${second.name} — prevailed on fewer games conceded (${entry.gamesLost} vs ${second.gamesLost}).`);
      } else {
        insights.push(`Deadlocked with ${second.name} at the top (${entry.score.toFixed(2)} avg, ${formatPts(entry.points)} pts, ${d1Str} games).`);
      }
    }
  } else if (rankIndex > 0 && topEntries[rankIndex - 1]) {
    const prev = topEntries[rankIndex - 1];
    const prevRaw = typeof prev._rawScore === 'number' ? prev._rawScore : prev.score;
    const curRaw = typeof entry._rawScore === 'number' ? entry._rawScore : entry.score;
    const rawGap = prevRaw - curRaw;
    if (prev.qualified === true && entry.qualified === false) {
      const minSetsReq = Number.isFinite(Number(entry.minSets)) ? Number(entry.minSets) : 5;
      insights.push(`Provisional (<${minSetsReq} sets): Ranked below qualified #${rankIndex} (${prev.name}).`);
    } else if (prev.qualified === entry.qualified) {
      if (prev.score === entry.score) {
        if (
          Math.abs(rawGap) <= 1e-9 &&
          prev.points === entry.points &&
          (prev.gamesWon - prev.gamesLost) === gameDiff &&
          prev.gamesLost === entry.gamesLost
        ) {
          insights.push(`Co-leader on stats with #${rankIndex} (${prev.name}) at ${entry.score.toFixed(2)} avg.`);
        } else {
          insights.push(`Deadlocked at ${entry.score.toFixed(2)} avg with #${rankIndex} (${prev.name}) — separated only on tiebreakers.`);
        }
      } else if (rawGap > 0 && rawGap <= 0.25) {
        insights.push(`Close race: Finished just ${rawGap.toFixed(2)} avg behind #${rankIndex} (${prev.name}).`);
      }
    }
  }

  // 2. Streak / dominance / consistency insight
  if (entry.losses === 0 && entry.wins >= 2) {
    insights.push(`Unbeaten month: Swept all ${entry.wins} sets without dropping a single set!`);
  } else if (detail && detail.longestWinStreak >= 3) {
    if (detail.currentWinStreak === detail.longestWinStreak) {
      insights.push(`Hot finish: Closed the month on a ${detail.longestWinStreak}-set win streak.`);
    } else {
      insights.push(`Momentum: Put together a ${detail.longestWinStreak}-set winning streak.`);
    }
  } else if (avgGameMargin >= 2.0) {
    insights.push(`Dominant pace: +${avgGameMargin.toFixed(1)} avg game margin per set (${winRatePct}% sets won).`);
  } else if (detail && detail.matches >= 2 && detail.matchWins > detail.matchLosses) {
    const splitPart = detail.matchSplits > 0 ? `–${detail.matchSplits}` : '';
    insights.push(`Match consistency: Went ${detail.matchWins}–${detail.matchLosses}${splitPart} in match play (${winRatePct}% sets won).`);
  } else if (totalSets > 0) {
    const marginStr = avgGameMargin >= 0 ? `+${avgGameMargin.toFixed(1)}` : avgGameMargin.toFixed(1);
    insights.push(`Set efficiency: Won ${winRatePct}% of sets (${entry.wins}/${totalSets}) with ${marginStr} games/set avg.`);
  }

  // 3. Bagels / Tiebreaks / Clutch sets / Peak match
  if (detail) {
    if (detail.bagels > 0 || detail.breadsticks > 0) {
      const parts = [];
      if (detail.bagels > 0) parts.push(`${detail.bagels} bagel${detail.bagels === 1 ? '' : 's'} (6-0)`);
      if (detail.breadsticks > 0) parts.push(`${detail.breadsticks} breadstick${detail.breadsticks === 1 ? '' : 's'} (6-1)`);
      insights.push(`Commanding sets: Posted ${parts.join(' and ')}.`);
    } else if (detail.tiebreaksWon + detail.tiebreaksLost > 0) {
      insights.push(`Tiebreak record: ${detail.tiebreaksWon}–${detail.tiebreaksLost} in tiebreak sets.`);
    } else if (detail.tightSetsWon >= 2 && detail.tightSetsWon >= detail.tightSetsLost) {
      insights.push(`Clutch factor: ${detail.tightSetsWon}–${detail.tightSetsLost} in close sets (decided by ≤2 games).`);
    } else if (detail.bestMatch && detail.matches >= 2) {
      insights.push(`Best outing: ${formatPts(detail.bestMatch.pts)} pts (${detail.bestMatch.score} vs ${detail.bestMatch.opponents}).`);
    }

    // 4. Partner chemistry & rating movement (cap at 4 bullets total)
    if (insights.length < 4 && Math.abs(detail.ratingDelta) >= 0.01) {
      const sign = detail.ratingDelta > 0 ? '▲ +' : '▼ -';
      insights.push(`Monthly rating move: ${sign}${ratings.formatRating(Math.abs(detail.ratingDelta))}.`);
    }

    if (insights.length < 4 && detail.partners.size > 0) {
      const sortedPartners = [...detail.partners.values()]
        .filter((pt) => (pt.setsWon + pt.setsLost) >= 2 && pt.setsWon > pt.setsLost)
        .sort((a, b) => {
          if (b.setsWon !== a.setsWon) return b.setsWon - a.setsWon;
          return (b.gamesWon - b.gamesLost) - (a.gamesWon - a.gamesLost);
        });
      if (sortedPartners.length > 0) {
        const topPartner = sortedPartners[0];
        insights.push(`Top doubles pairing: ${topPartner.setsWon}–${topPartner.setsLost} in sets with ${topPartner.name}.`);
      }
    }
  }

  return insights.slice(0, 4);
}

function formatMonthlyWinnersSummary(chatId = null, options = {}) {
  const board = stats.getLeaderboard(chatId, options);
  if (!board || board.length === 0) return null;

  const displayBoard = filterLeaderboardForGroup(board, chatId);
  if (!displayBoard || displayBoard.length === 0) return null;

  const now = options.now || new Date();
  const sj = stats.getSanJoseParts ? stats.getSanJoseParts(now) : null;
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const targetMonth = Number.isInteger(options.month) ? options.month : (sj ? sj.month : now.getMonth());
  const targetYear = Number.isInteger(options.year) ? options.year : (sj ? sj.year : now.getFullYear());
  const monthLabel = options.monthLabel || `${monthNames[targetMonth]} ${targetYear}`;

  const analytics = buildMonthlyPerformanceAnalytics(chatId, {
    year: targetYear,
    month: targetMonth,
    allTime: options.allTime,
    scope: options.scope,
    scoringMode: options.scoringMode,
    now
  });

  const topWinners = displayBoard.slice(0, 3);
  const medals = ['🥇', '🥈', '🥉'];
  const placeTitles = ['1st Place — Champion', '2nd Place — Runner-Up', '3rd Place'];

  const introLine = topWinners.length >= 3
    ? `Congratulations to our *Top 3* winners for *${monthLabel}*! 🎉`
    : (topWinners.length === 2
      ? `Congratulations to our *Top 2* finishers for *${monthLabel}*! 🎉`
      : `Congratulations to our *${monthLabel}* champion! 🎉`);

  const winnerBlocks = topWinners.map((p, idx) => {
    const detail = (p.id && analytics.playerDetails.get(p.id.toLowerCase())) ||
      analytics.playerDetails.get(p.name.toLowerCase()) ||
      null;
    const scoreStr = typeof p.score === 'number' ? p.score.toFixed(2) : String(p.points);
    const ptsStr = formatPts(p.points);
    const totalSets = (p.wins || 0) + (p.losses || 0);
    const winPct = totalSets > 0 ? Math.round((p.wins / totalSets) * 100) : 0;
    const diff = p.gamesWon - p.gamesLost;
    const diffStr = diff > 0 ? `+${diff}` : String(diff);
    const matchCount = detail ? detail.matches : p.matches;
    const matchWord = matchCount === 1 ? 'match' : 'matches';
    const insights = buildPlayerPerformanceInsights(p, idx, topWinners, detail);
    const insightLines = insights.map((line) => `   • ${line}`).join('\n');

    return (
      `${medals[idx]} *${placeTitles[idx]}: ${p.name}*\n` +
      `   *${scoreStr} avg* • ${p.wins}W–${p.losses}L sets (${winPct}%) • ${ptsStr} pts • ${p.gamesWon}–${p.gamesLost} games (${diffStr}) • ${matchCount} ${matchWord}` +
      (insightLines ? `\n${insightLines}` : '')
    );
  });

  const badgesSummary = computeGroupBadges(chatId, {
    year: targetYear,
    month: targetMonth,
    allTime: options.allTime,
    scope: options.scope,
    now
  });
  const awardsBlock = formatGroupBadgesTextSummary(badgesSummary, { maxAwards: 6, includeHeader: true });

  const matchCountLabel = `${analytics.totalMatches} match${analytics.totalMatches === 1 ? '' : 'es'}`;
  const setCountLabel = `${analytics.totalSets} set${analytics.totalSets === 1 ? '' : 's'}`;
  const playerCountLabel = `${displayBoard.length} ranked player${displayBoard.length === 1 ? '' : 's'}`;
  const recapLine = `📊 *${monthLabel} Recap:* ${matchCountLabel} • ${setCountLabel} • ${playerCountLabel}`;
  const closingLine = options.nextMonthLabel
    ? `\nGood luck to everyone in *${options.nextMonthLabel}*! 🎾`
    : '';

  return (
    `🏆 *${monthLabel} — Top ${topWinners.length === 1 ? 'Winner' : `${topWinners.length} Winners`} & Performance Insights*\n` +
    `${introLine}\n\n` +
    `${winnerBlocks.join('\n\n')}\n\n` +
    (awardsBlock ? `${awardsBlock}\n\n` : '') +
    `${recapLine}${closingLine}`
  );
}

/**
 * Before resetting the leaderboard at the start of a calendar month,
 * publishes the previous month's final leaderboard directly to each
 * configured group (once per group per month, outside quiet hours),
 * followed by a second message declaring the top 3 winners and insights.
 */
async function publishMonthlyLeaderboards(sock, options = {}) {
  if (!sock) return [];
  const now = options.now || new Date();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const { year: prevYear, month: prevMonth, monthKey: prevMonthKey, currentYear, currentMonth } = stats.getPreviousMonthInfo(now);

  const cfg = groupsConfig.loadRawConfig();
  const configuredGroups = Object.keys(cfg?.groups || {}).filter((jid) => jid && jid.endsWith('@g.us'));
  const results = [];

  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const prevMonthLabel = `${monthNames[prevMonth]} ${prevYear}`;
  const curMonthLabel = `${monthNames[currentMonth]} ${currentYear}`;

  for (const chatId of configuredGroups) {
    try {
      const lastPublished = stats.getLastPublishedLeaderboardMonth(chatId);
      if (lastPublished === prevMonthKey) continue;

      if (!options.ignoreQuietHours && groupsConfig.isInQuietHours(nowMs, chatId)) {
        continue;
      }

      const board = stats.getLeaderboard(chatId, { year: prevYear, month: prevMonth, skipPrune: true });
      if (!board || board.length === 0) {
        continue;
      }

      const groupCfg = groupsConfig.getGroupConfig(chatId);
      const groupName = groupCfg?.name || chatId;
      const leaderboardText = formatLeaderboard(chatId, { year: prevYear, month: prevMonth, skipPrune: true, now });
      if (!leaderboardText || leaderboardText.startsWith('No matches recorded')) {
        continue;
      }
      const message =
        `📅 *Final Monthly Leaderboard — ${prevMonthLabel}*\n` +
        `Standings are resetting for *${curMonthLabel}*. Here is the final leaderboard for *${prevMonthLabel}*:\n\n` +
        leaderboardText;

      const winnersMessage = formatMonthlyWinnersSummary(chatId, {
        year: prevYear,
        month: prevMonth,
        monthLabel: prevMonthLabel,
        nextMonthLabel: curMonthLabel,
        skipPrune: true,
        now
      });

      try {
        await sendMessageAndRecord(sock, chatId, { text: message });
        stats.markLeaderboardMonthPublished(chatId, prevMonthKey);
        let winnersPublished = false;
        if (winnersMessage) {
          try {
            await sendMessageAndRecord(sock, chatId, { text: winnersMessage });
            winnersPublished = true;
          } catch (winErr) {
            console.error(`[leaderboard] Failed to publish monthly winners summary to group ${chatId}:`, winErr.message);
          }
        }
        results.push({ chatId, groupName, monthKey: prevMonthKey, winnersPublished });
        console.log(`[leaderboard] Published ${prevMonthLabel} leaderboard${winnersPublished ? ' & winners summary' : ''} to group ${groupName} (${chatId})`);
      } catch (err) {
        console.error(`[leaderboard] Failed to publish monthly leaderboard to group ${chatId}:`, err.message);
      }
    } catch (err) {
      console.error(`[leaderboard] Error publishing monthly leaderboard for ${chatId}:`, err.message);
    }
  }

  return results;
}

function resolveScorePlayerFilter(rawPlayer, chatId = null, sender = null, senderJid = null, mentionedJids = []) {
  if (!rawPlayer || typeof rawPlayer !== 'string') return null;
  const trimmed = stripInvisible(rawPlayer);
  if (!trimmed) return null;
  const isSelf = SELF_WORDS.has(trimmed.toLowerCase());
  if (isSelf && senderJid) {
    const canon = namesStore.resolveCanonicalId(senderJid) || senderJid;
    const disp = typeof stats.resolvePlayerDisplayName === 'function'
      ? stats.resolvePlayerDisplayName(canon, chatId, sender)
      : (nameFor(senderJid) || sender);
    const playerId = (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(canon))
      ? stats.normalizeWaRef(canon)
      : null;
    return { player: disp || sender || trimmed, playerId, label: disp || sender || trimmed };
  }
  const lookupTarget = (isSelf && sender) ? sender : trimmed;
  if (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(lookupTarget)) {
    const sid = stats.resolvePlayerIdForStorage(lookupTarget, chatId, { mentionedJids });
    const disp = stats.resolvePlayerDisplayName(sid, chatId);
    return {
      player: disp,
      playerId: stats.isExplicitWhatsAppRef(sid) ? stats.normalizeWaRef(sid) : null,
      label: disp
    };
  }
  const match = namesStore.findIdByNameOrAlias(lookupTarget, chatId);
  if (match && match.id) {
    const canon = namesStore.resolveCanonicalId(match.id) || match.id;
    const styled = typeof namesStore.getDisplayName === 'function'
      ? namesStore.getDisplayName(canon, chatId)
      : null;
    const disp = (styled && !(typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(styled)))
      ? styled
      : (match.entry?.name || (typeof stats.resolvePlayerDisplayName === 'function'
        ? stats.resolvePlayerDisplayName(canon, chatId, lookupTarget)
        : lookupTarget));
    const playerId = (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(canon))
      ? stats.normalizeWaRef(canon)
      : null;
    return { player: disp, playerId, label: disp };
  }
  return { player: lookupTarget, playerId: null, label: lookupTarget };
}

function handleListScores(chatId, queryText = null, options = {}) {
  const scopeChatId = chatId?.endsWith('@g.us') ? chatId : null;
  const parsed = stats.parseDateQuery(queryText);
  const filter = { chatId: scopeChatId };
  let label = parsed.label;

  if (parsed.type === 'day' || parsed.type === 'range') {
    filter.startDate = parsed.startDate;
    filter.endDate = parsed.endDate;
  } else if (parsed.type === 'player') {
    const resolvedFilter = resolveScorePlayerFilter(parsed.player, scopeChatId, options?.sender, options?.senderJid, options?.mentionedJids);
    if (resolvedFilter) {
      filter.player = resolvedFilter.player;
      if (resolvedFilter.playerId) filter.playerId = resolvedFilter.playerId;
      label = `Player: ${resolvedFilter.label}`;
    }
  }

  const explicitPlayer = resolveScorePlayerFilter(options?.player, scopeChatId, options?.sender, options?.senderJid, options?.mentionedJids);
  if (explicitPlayer) {
    filter.player = explicitPlayer.player;
    if (explicitPlayer.playerId) filter.playerId = explicitPlayer.playerId;
    label = queryText ? `${label} — ${explicitPlayer.label}` : `Player: ${explicitPlayer.label}`;
  }

  const requestedLimit = Number.isFinite(Number(options?.limit)) && Number(options.limit) > 0
    ? Math.max(1, Math.min(50, Math.floor(Number(options.limit))))
    : null;

  if (requestedLimit && !queryText && !explicitPlayer) {
    label = `Last ${requestedLimit}`;
  }

  const effectiveLimit = requestedLimit || parsed.limit || ((parsed.type === 'recent' && !explicitPlayer) ? 6 : 50);
  const matches = stats.getScores(filter, { limit: effectiveLimit });
  return stats.formatScoresList(matches, label, scopeChatId);
}

function findMatchForChat(rawTarget, chatId = null) {
  const scopeChatId = chatId?.endsWith('@g.us') ? chatId : null;
  if (scopeChatId) {
    const scopedMatch = stats.findMatchByIdOrIndex(rawTarget, null, scopeChatId);
    if (scopedMatch) return scopedMatch;
    const isNumericIndex = /^#?\d+$/.test(String(rawTarget || '').trim());
    if (isNumericIndex && stats.loadGroupScores(scopeChatId).length > 0) {
      return null;
    }
  }
  return stats.findMatchByIdOrIndex(rawTarget);
}

async function canUserManageScore(sock, chatId, senderJid, sender, match) {
  if (!match) return false;
  if (groupsConfig.isSuperAdmin(senderJid)) return true;
  const admin = await isUserAdmin(sock, chatId, senderJid);
  if (admin) return true;

  const scopeChatId = match.chatId || chatId || null;
  const senderNorm = senderJid ? String(senderJid).replace(/:\d+@/, '@').trim() : null;
  const senderLid = senderNorm ? (namesStore.resolveCanonicalId(senderNorm) || senderNorm) : null;
  const senderPn = senderLid ? namesStore.getPnByLid(senderLid) : null;
  const senderIds = new Set(
    [senderJid, senderNorm, senderLid, senderPn]
      .filter(Boolean)
      .map((id) => (typeof stats.normalizeWaRef === 'function' ? stats.normalizeWaRef(id) : String(id)).toLowerCase())
  );

  const senderCanonical = senderJid ? nameFor(senderJid) : null;
  const senderKey = ratings.keyFor(sender);
  const canonicalKey = senderCanonical ? ratings.keyFor(senderCanonical) : null;

  const rawPlayers = [
    ...(Array.isArray(match.winners) ? match.winners : stats.splitPlayers(match.winner)),
    ...(Array.isArray(match.losers) ? match.losers : stats.splitPlayers(match.loser))
  ];
  const dispSides = typeof stats.resolveMatchDisplaySides === 'function'
    ? stats.resolveMatchDisplaySides(match, scopeChatId)
    : { winners: [], losers: [] };
  const allNames = [...rawPlayers, ...dispSides.winners, ...dispSides.losers];

  for (const p of allNames) {
    if (!p) continue;
    const pNorm = (typeof stats.normalizeWaRef === 'function' ? stats.normalizeWaRef(p) : String(p)).toLowerCase();
    if (pNorm && senderIds.has(pNorm)) return true;
    if (typeof stats.resolvePlayerIdForStorage === 'function') {
      const resolvedId = stats.resolvePlayerIdForStorage(p, scopeChatId, { onlyIfUnambiguous: false });
      if (resolvedId && senderIds.has(resolvedId.toLowerCase())) return true;
    }
    const pk = ratings.keyFor(p);
    if (pk && (pk === senderKey || (canonicalKey && pk === canonicalKey))) return true;
  }

  return false;
}

async function handleDeleteScore(sock, chatId, senderJid, sender, rawTarget) {
  if (!rawTarget) {
    return 'Please specify the match score to delete by number or ID, e.g. "!deletescore #1" or "!deletescore m_...". Run "!scores" to view recent scores.';
  }

  const match = findMatchForChat(rawTarget, chatId);
  if (!match) {
    return `Match score "${rawTarget}" not found. Run "!scores" to see available match scores.`;
  }

  const canManage = await canUserManageScore(sock, chatId, senderJid, sender, match);
  if (!canManage) {
    return '⚠️ Only group admins or players involved in the match can delete this score.';
  }

  const deleted = stats.deleteMatch(match.id);
  if (!deleted) {
    return `Could not delete match score "${rawTarget}".`;
  }

  const dispSides = typeof stats.resolveMatchDisplaySides === 'function'
    ? stats.resolveMatchDisplaySides(deleted, deleted.chatId || chatId || null)
    : { winner: deleted.winner, loser: deleted.loser };
  return `🗑️ *Deleted match score:*\n` +
    `• *Match:* ${dispSides.winner || deleted.winner} vs ${dispSides.loser || deleted.loser} (${deleted.score})\n` +
    `• *Date:* ${stats.formatMatchDate(deleted.date)}\n` +
    `• Player ratings and monthly leaderboard have been restored.`;
}

async function handleEditScore(sock, chatId, senderJid, sender, rawArgs, options = {}) {
  if (!rawArgs) {
    return 'Usage: "!editscore <#|ID> <new score>" or "!editscore <#|ID> <side1> vs <side2> <new score>"\ne.g. "!editscore #1 6-3 6-4" or "!editscore #1 Mike vs John 6-3 6-4"';
  }

  const firstSpaceIdx = rawArgs.search(/\s+/);
  if (firstSpaceIdx === -1) {
    return 'Please provide the new score or updated match result, e.g. "!editscore #1 6-3 6-4".';
  }

  const targetId = rawArgs.slice(0, firstSpaceIdx).trim();
  const restText = rawArgs.slice(firstSpaceIdx).trim();

  const match = findMatchForChat(targetId, chatId);
  if (!match) {
    return `Match score "${targetId}" not found. Run "!scores" to see available match scores.`;
  }

  const canManage = await canUserManageScore(sock, chatId, senderJid, sender, match);
  if (!canManage) {
    return '⚠️ Only group admins or players involved in the match can edit this score.';
  }

  const oldSides = typeof stats.resolveMatchDisplaySides === 'function'
    ? stats.resolveMatchDisplaySides(match, match.chatId || chatId || null)
    : { winner: match.winner, loser: match.loser };

  // Case 1: Full phrase with def/beat/vs: e.g. "Mike & Sara def John & Alex 6-4 6-2" or "Mike vs John 4-6 2-6"
  const fullMatch = parseMatchResultWithIds(restText, chatId, { mentionedJids: options?.mentionedJids || [] });
  if (fullMatch) {
    if (fullMatch.error) return fullMatch.error;

    const { winners, losers, winnerIds, loserIds, sets } = fullMatch;
    const oldWinner = oldSides.winner || match.winner;
    const oldLoser = oldSides.loser || match.loser;
    const oldScore = match.score;

    const winnerText = formatSide(winners);
    const loserText = formatSide(losers);
    const scoreText = formatSets(sets);

    stats.updateMatch(match.id, {
      winner: winnerText,
      loser: loserText,
      winners: winnerIds,
      losers: loserIds,
      score: scoreText,
      sets,
      format: 'vs',
      skipIdResolution: true
    }, match.chatId || null);

    return `✏️ *Updated match score:*\n` +
      `• *Was:* ${oldWinner} vs ${oldLoser} (${oldScore})\n` +
      `• *Now:* ${winnerText} vs ${loserText} (${scoreText})\n` +
      `• Player ratings and monthly leaderboard have been recalculated.`;
  }

  // Case 2: Just new score, e.g. "6-3 6-4", "6-4, 5-7, 10-8", or "(6-4 7-5)"
  const cleanedScoreOnly = restText.replace(/^(?:[:,=]+\s*|[-–—]+\s+)/, '').trim();
  const isScoreOnly = SCORE_ONLY_REGEX.test(cleanedScoreOnly);
  if (isScoreOnly) {
    const sets = parseScoreSets(cleanedScoreOnly);
    const scoreText = formatSets(sets);
    const oldScore = match.score;

    stats.updateMatch(match.id, {
      score: scoreText,
      sets,
      format: 'vs'
    }, match.chatId || null);

    return `✏️ *Updated match score:*\n` +
      `• *Match:* ${oldSides.winner || match.winner} vs ${oldSides.loser || match.loser}\n` +
      `• *Was:* ${oldScore}\n` +
      `• *Now:* ${scoreText}\n` +
      `• Player ratings and monthly leaderboard have been recalculated.`;
  }

  return 'Could not parse new score. Use: "!editscore <#|ID> <score>" (e.g. "!editscore #1 6-3 6-4") or "!editscore <#|ID> <side1> vs <side2> <score>".';
}

function resolveReportStorageAndDisplay(report, chatId = null) {
  const winners = Array.isArray(report.winners) ? report.winners : [];
  const losers = Array.isArray(report.losers) ? report.losers : [];
  const hasExplicitIds = Array.isArray(report.winnerIds) && Array.isArray(report.loserIds) &&
    report.winnerIds.length === winners.length && report.loserIds.length === losers.length;

  let storedWinners;
  let winnerNames;
  if (hasExplicitIds) {
    storedWinners = report.winnerIds;
    winnerNames = winners;
  } else {
    const resW = resolveSideStorageIdsAndDisplay(winners, chatId);
    storedWinners = resW.ids;
    winnerNames = resW.displayNames;
  }

  let storedLosers;
  let loserNames;
  if (hasExplicitIds) {
    storedLosers = report.loserIds;
    loserNames = losers;
  } else {
    const resL = resolveSideStorageIdsAndDisplay(losers, chatId);
    storedLosers = resL.ids;
    loserNames = resL.displayNames;
  }

  const displayNames = new Map();
  storedWinners.forEach((id, i) => {
    if (winnerNames[i]) displayNames.set(id, winnerNames[i]);
  });
  storedLosers.forEach((id, i) => {
    if (loserNames[i]) displayNames.set(id, loserNames[i]);
  });

  return { storedWinners, storedLosers, winnerNames, loserNames, displayNames };
}

function formatRatingChangeLine(c) {
  const diff = c.to - c.from;
  const absT = Math.round(Math.abs(diff) * 1000);
  const move = absT === 0
    ? 'no change'
    : `${diff > 0 ? '▲' : '▼'} ${absT < 10 ? '<0.01' : ratings.formatRating(Math.abs(diff))}`;
  return `  ${c.name}: ${ratings.formatRating(c.from)} → ${ratings.formatRating(c.to)} (${move})`;
}

function applyScoreReport({ winners, losers, winnerIds = null, loserIds = null, sets, format = 'vs', assumedScore = false, inferredOpponents = false, chatId = null, date = null }) {
  const { storedWinners, storedLosers, winnerNames, loserNames, displayNames } = resolveReportStorageAndDisplay(
    { winners, losers, winnerIds, loserIds },
    chatId
  );
  const winnerText = formatSide(winnerNames);
  const loserText = formatSide(loserNames);
  const scoreText = formatSets(sets);

  const preMatches = typeof stats.loadGroupScores === 'function' ? stats.loadGroupScores(chatId) : [];
  const { sets: rated, changes } = ratings.applyResult(storedWinners, storedLosers, sets, chatId, { displayNames });
  const storedChanges = changes.map((c) => ({
    ...(c.id ? { id: c.id } : {}),
    name: c.name,
    delta: typeof c.delta === 'number' ? c.delta : Number((c.to - c.from).toFixed(3)),
    ...(typeof c.from === 'number' ? { from: c.from } : {}),
    ...(typeof c.to === 'number' ? { to: c.to } : {})
  }));
  const recordOpts = {
    winners: storedWinners,
    losers: storedLosers,
    winnerNames,
    loserNames,
    sets,
    format: 'vs',
    ratingChanges: storedChanges,
    chatId,
    skipIdResolution: true
  };
  if (date) recordOpts.date = date;
  const recordedList = stats.recordMatch(winnerText, loserText, scoreText, recordOpts);
  const recordedEntry = (Array.isArray(recordedList) && recordedList.length > 0)
    ? recordedList[recordedList.length - 1]
    : {
      winners: storedWinners,
      losers: storedLosers,
      winnerNames,
      loserNames,
      sets,
      ratingChanges: storedChanges,
      chatId,
      date: recordOpts.date || new Date().toISOString()
    };

  const callouts = computePostMatchCallouts({
    preMatches,
    recordedItems: [{ entry: recordedEntry, ratedSets: rated, winnerNames, loserNames, storedWinners, storedLosers }],
    chatId
  });

  const lines = [`Recorded: ${winnerText} vs ${loserText} (${scoreText}).`];

  const notes = [];
  if (assumedScore) notes.push(`no score given, so I assumed ${scoreText}`);
  if (inferredOpponents) notes.push("opponents from today's draw");
  if (notes.length > 0) lines.push(`(${notes.join('; ')})`);

  if (callouts.calloutLines.length > 0) {
    lines.push(...callouts.calloutLines);
  }

  lines.push(...changes.map(formatRatingChangeLine));
  lines.push('Check "!leaderboard" for standings, "!ratings" for ratings.');

  return lines.join('\n');
}

function applyMultipleScoreReports(reports, { chatId = null } = {}) {
  if (!Array.isArray(reports) || reports.length === 0) return '';
  if (reports.length === 1) {
    return applyScoreReport({ ...reports[0], chatId });
  }

  const baseNow = Date.now();
  const preMatches = typeof stats.loadGroupScores === 'function' ? stats.loadGroupScores(chatId) : [];
  const recordedLines = [];
  const recordedItems = [];
  const netChanges = new Map();
  let hasAssumedScore = false;
  let hasInferredOpponents = false;

  for (let i = 0; i < reports.length; i++) {
    const report = reports[i];
    const { storedWinners, storedLosers, winnerNames, loserNames, displayNames } = resolveReportStorageAndDisplay(report, chatId);
    const winnerText = formatSide(winnerNames);
    const loserText = formatSide(loserNames);
    const scoreText = formatSets(report.sets);

    if (report.assumedScore) hasAssumedScore = true;
    if (report.inferredOpponents) hasInferredOpponents = true;

    const { sets: rated, changes } = ratings.applyResult(storedWinners, storedLosers, report.sets, chatId, { displayNames });

    const storedChanges = changes.map((c) => ({
      ...(c.id ? { id: c.id } : {}),
      name: c.name,
      delta: typeof c.delta === 'number' ? c.delta : Number((c.to - c.from).toFixed(3)),
      ...(typeof c.from === 'number' ? { from: c.from } : {}),
      ...(typeof c.to === 'number' ? { to: c.to } : {})
    }));

    for (const c of changes) {
      const netKey = c.id || c.name;
      const existing = netChanges.get(netKey);
      if (existing) {
        existing.to = c.to;
      } else {
        netChanges.set(netKey, { name: c.name, from: c.from, to: c.to });
      }
    }

    const matches = stats.recordMatch(winnerText, loserText, scoreText, {
      winners: storedWinners,
      losers: storedLosers,
      winnerNames,
      loserNames,
      sets: report.sets,
      format: 'vs',
      ratingChanges: storedChanges,
      chatId,
      skipIdResolution: true,
      date: new Date(baseNow + i).toISOString()
    });
    const entry = (Array.isArray(matches) && matches.length > 0)
      ? matches[matches.length - 1]
      : {
        winners: storedWinners,
        losers: storedLosers,
        winnerNames,
        loserNames,
        sets: report.sets,
        ratingChanges: storedChanges,
        chatId,
        date: new Date(baseNow + i).toISOString()
      };
    recordedItems.push({ entry, ratedSets: rated, winnerNames, loserNames, storedWinners, storedLosers });
    const idStr = entry?.id ? ` \`${entry.id}\`` : '';
    recordedLines.push(`${i + 1}. ${winnerText} vs ${loserText} (${scoreText})${idStr}`);
  }

  const callouts = computePostMatchCallouts({ preMatches, recordedItems, chatId });

  const lines = [
    `Recorded ${reports.length} match scores:`,
    ...recordedLines
  ];

  const notes = [];
  if (hasAssumedScore) notes.push('missing score(s) assumed 6-3');
  if (hasInferredOpponents) notes.push("some opponents inferred from today's draw");
  if (notes.length > 0) lines.push(`(${notes.join('; ')})`);

  if (callouts.calloutLines.length > 0) {
    lines.push(...callouts.calloutLines);
  }

  lines.push('Rating updates:');
  for (const c of netChanges.values()) {
    lines.push(formatRatingChangeLine(c));
  }
  lines.push('Check "!leaderboard" for standings, "!ratings" for ratings.');

  return lines.join('\n');
}

function handleScoreCommand(text, chatId = null, options = {}) {
  let cleanText = text;
  if (typeof extractGroupFlag === 'function') {
    const extracted = extractGroupFlag(text);
    cleanText = extracted.cleanText;
  }

  const bodyMatch = cleanText.match(/^!score\s+([\s\S]+)$/i);
  const entries = bodyMatch ? splitScoreCommandEntries(bodyMatch[1]) : [];
  if (entries.length === 0) {
    return 'Couldn\'t parse that. Use: !score <side1> vs <side2> <score> (or separate multiple matches with newlines, ";", or ".")\ne.g. "!score Mike vs John 6-4 4-6" or "!score Mike & Sara vs John & Alex 6-4 6-2"';
  }

  const parseOpts = { mentionedJids: options?.mentionedJids || [] };
  if (entries.length === 1) {
    const parsed = parseMatchResultWithIds(entries[0], chatId, parseOpts);
    if (!parsed) {
      return 'Couldn\'t parse that. Use: !score <side1> vs <side2> <score> (or separate multiple matches with newlines, ";", or ".")\ne.g. "!score Mike vs John 6-4 4-6" or "!score Mike & Sara vs John & Alex 6-4 6-2"';
    }
    if (parsed.error) {
      return parsed.error;
    }
    return applyScoreReport({ ...parsed, chatId });
  }

  const parsedReports = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const parsed = parseMatchResultWithIds(entry, chatId, parseOpts);
    if (!parsed) {
      return `Couldn't parse entry #${i + 1} ("${entry}"). No scores were recorded.\nUse: <side1> vs <side2> <score> (e.g. "Mike & Sara vs John & Alex 6-4 4-6").`;
    }
    if (parsed.error) {
      return `Error on entry #${i + 1} ("${entry}"): ${parsed.error} No scores were recorded.`;
    }
    parsedReports.push(parsed);
  }

  return applyMultipleScoreReports(parsedReports, { chatId });
}

function normalizeToolSideInput(rawSide, chatId, selfName) {
  let names = [];
  if (Array.isArray(rawSide)) {
    names = rawSide.map((n) => stripInvisible(n)).filter(Boolean);
  } else if (typeof rawSide === 'string') {
    names = parseSideForChat(rawSide, chatId);
  }
  return names.map((n) => (SELF_WORDS.has(n.toLowerCase()) && selfName ? selfName : n));
}

function handleReportScore({ chatId = null, sender = null, senderJid = null, side1 = null, side2 = null, score = null, text = null, mentionedJids = [] } = {}) {
  const scopeChatId = chatId?.endsWith('@g.us') ? chatId : null;

  if (text && !side1 && !side2) {
    const cleaned = String(text).trim().replace(/^!score\s+/i, '');
    return handleScoreCommand(`!score ${cleaned}`, scopeChatId, { mentionedJids });
  }

  const selfName = (senderJid ? nameFor(senderJid) : null) || sender || null;
  const rawSideA = normalizeToolSideInput(side1, scopeChatId, selfName);
  const rawSideB = normalizeToolSideInput(side2, scopeChatId, selfName);

  if (rawSideA.length === 0 || rawSideB.length === 0) {
    if (text) {
      const cleaned = String(text).trim().replace(/^!score\s+/i, '');
      return handleScoreCommand(`!score ${cleaned}`, scopeChatId, { mentionedJids });
    }
    return 'Couldn\'t parse that. Provide side1, side2, and score (or raw text like "Mike & Sara vs John & Alex 6-4 7-5").';
  }

  const scoreStr = String(score || '').trim();
  if (!scoreStr || !SCORE_ONLY_REGEX.test(scoreStr)) {
    return 'Couldn\'t parse set scores. Provide scores like "6-4 7-5", "6-4, 7-5", or "(6-4 7-5)".';
  }

  const sets = parseScoreSets(scoreStr);
  const presetIds = new Map();
  if (senderJid && selfName) {
    const senderCanon = namesStore.resolveCanonicalId(senderJid) || senderJid;
    if (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(senderCanon)) {
      presetIds.set(selfName.toLowerCase(), stats.normalizeWaRef(senderCanon));
    }
  }
  const winResolved = resolveSideStorageIdsAndDisplay(rawSideA, scopeChatId, { mentionedJids, presetIds });
  const loseResolved = resolveSideStorageIdsAndDisplay(rawSideB, scopeChatId, { mentionedJids, presetIds });

  return applyScoreReport({
    winners: winResolved.displayNames,
    losers: loseResolved.displayNames,
    winnerIds: winResolved.ids,
    loserIds: loseResolved.ids,
    sets,
    chatId: scopeChatId
  });
}

function isDuplicateFreeform(chatId, signature, now = Date.now()) {
  const seen = recentFreeformScores.get(chatId);
  if (!seen) return false;
  for (const [sig, at] of seen.entries()) {
    if (now - at >= FREEFORM_DUPLICATE_WINDOW_MS) seen.delete(sig);
  }
  const at = seen.get(signature);
  return typeof at === 'number' && (now - at) < FREEFORM_DUPLICATE_WINDOW_MS;
}

function markFreeformSeen(chatId, signature, now = Date.now()) {
  let seen = recentFreeformScores.get(chatId);
  if (!seen) {
    seen = new Map();
    recentFreeformScores.set(chatId, seen);
  }
  seen.set(signature, now);
}

function handleFreeformScore(candidates, chatId, sender, activePolls = new Map(), lastSchedule = null, parseOpts = {}) {
  const roster = knownPlayers(chatId, activePolls);
  const mentionedJids = Array.isArray(parseOpts?.mentionedJids) ? parseOpts.mentionedJids : [];
  const senderJid = parseOpts?.senderJid || null;
  const senderCanon = senderJid ? (namesStore.resolveCanonicalId(senderJid) || senderJid) : null;
  const selfFromStore = senderCanon ? (namesStore.getName(senderCanon) || namesStore.getName(senderJid)) : null;
  const self = selfFromStore || roster.get(ratings.keyFor(stripInvisible(sender))) || null;
  const selfId = (senderCanon && typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(senderCanon))
    ? stats.normalizeWaRef(senderCanon)
    : null;

  let bestReports = [];
  for (const candidate of new Set(candidates.filter(Boolean))) {
    const cleanCandidate = stripInvisible(candidate);
    if (!cleanCandidate) continue;
    const resolvedIdByDisplay = new Map();
    const options = {
      resolveName: (raw) => {
        const clean = stripInvisible(raw);
        if (!clean) return null;
        const key = ratings.keyFor(clean);
        if (SELF_WORDS.has(key)) {
          if (self && selfId) resolvedIdByDisplay.set(self.toLowerCase(), selfId);
          return self;
        }
        if (roster.has(key)) {
          return roster.get(key);
        }
        if (typeof stats.isExplicitWhatsAppRef === 'function' && stats.isExplicitWhatsAppRef(clean)) {
          const sid = stats.resolvePlayerIdForStorage(clean, chatId, { mentionedJids });
          const disp = stats.resolvePlayerDisplayName(sid, chatId);
          if (disp) {
            resolvedIdByDisplay.set(disp.toLowerCase(), sid);
            return disp;
          }
        }
        return null;
      },
      findMatchup: (names, versus) => findMatchupFor(lastSchedule, names, versus)
    };
    const parsed = parseScoreReports(cleanCandidate, options);
    if (parsed.length > bestReports.length) {
      for (const r of parsed) {
        const winRes = resolveSideStorageIdsAndDisplay(r.winners, chatId, { mentionedJids, presetIds: resolvedIdByDisplay });
        const loseRes = resolveSideStorageIdsAndDisplay(r.losers, chatId, { mentionedJids, presetIds: resolvedIdByDisplay });
        r.winnerIds = winRes.ids;
        r.loserIds = loseRes.ids;
        if (winRes.displayNames.length === r.winners.length) r.winners = winRes.displayNames;
        if (loseRes.displayNames.length === r.losers.length) r.losers = loseRes.displayNames;
      }
      bestReports = parsed;
    }
  }

  if (bestReports.length === 0) return null;

  const now = Date.now();
  const freshReports = [];
  for (const report of bestReports) {
    const signature = [
      formatSide(report.winnerIds || report.winners),
      formatSide(report.loserIds || report.losers),
      formatSets(report.sets)
    ].join('|').toLowerCase();

    if (isDuplicateFreeform(chatId, signature, now)) {
      console.log(`[score] Ignoring repeat free-form result: ${signature}`);
      continue;
    }
    markFreeformSeen(chatId, signature, now);
    freshReports.push(report);

    console.log(
      `[score] Free-form result understood: ${formatSide(report.winners)} vs ` +
      `${formatSide(report.losers)} (${formatSets(report.sets)})` +
      `${report.assumedScore ? ' [assumed score]' : ''}${report.inferredOpponents ? ' [inferred opponents]' : ''}`
    );
  }

  if (freshReports.length === 0) return null;
  if (freshReports.length === 1) {
    return applyScoreReport({ ...freshReports[0], chatId });
  }
  return applyMultipleScoreReports(freshReports, { chatId });
}

module.exports = {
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
  splitScoreCommandEntries,
  parseMatchResultExpression,
  parseMatchResultWithIds,
  applyScoreReport,
  applyMultipleScoreReports,
  handleScoreCommand,
  handleReportScore,
  handleFreeformScore
};
