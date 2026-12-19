/**
 * Player Daily & Monthly Trend Infographic Card Generator
 * -------------------------------------------------------
 * Generates two visual time-dimensioned breakdowns for a player:
 *   1. !dailytrend   — Current calendar month: day-by-day NTRP rating progression
 *                      line chart + diverging daily sets won/lost bar chart + KPI tiles.
 *   2. !monthlytrend — Current calendar month: Sun–Sat calendar play heatmap +
 *                      rating curve sparkline + day-of-week set win-rate bars.
 */

const { Resvg } = require('@resvg/resvg-js');

const stats = require('./stats');
const ratings = require('./ratings');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const h2h = require('./h2h');
const playerStatsCard = require('./playerStatsCard');

const {
  resolveH2hPlayer,
  playerMatchesRef,
  extractMatchSidesRefs,
  getMatchSets,
  fetchAvatarsForPlayers,
  escapeXml,
  truncateText,
  BUNDLED_FONT_FILES
} = h2h;

const { parseStatsArguments } = playerStatsCard;

const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];
const DOW_LABELS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

function pad2(n) {
  return String(n).padStart(2, '0');
}

function toSjDateKey(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (!d || Number.isNaN(d.getTime())) return null;
  if (typeof stats.getSanJoseParts === 'function') {
    const p = stats.getSanJoseParts(d);
    if (p && Number.isFinite(p.year) && Number.isFinite(p.month) && Number.isFinite(p.day)) {
      return `${p.year}-${pad2(p.month + 1)}-${pad2(p.day)}`;
    }
  }
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function parseDateKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
  if (!m) return null;
  return {
    year: parseInt(m[1], 10),
    month: parseInt(m[2], 10) - 1,
    day: parseInt(m[3], 10)
  };
}

function addDaysToDateKey(dateKey, deltaDays) {
  const p = parseDateKey(dateKey);
  if (!p) return null;
  const dt = new Date(Date.UTC(p.year, p.month, p.day + deltaDays));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function getDowFromDateKey(dateKey) {
  const p = parseDateKey(dateKey);
  if (!p) return 0;
  return new Date(Date.UTC(p.year, p.month, p.day)).getUTCDay();
}

function formatDateKeyShort(dateKey) {
  const p = parseDateKey(dateKey);
  if (!p) return '';
  return `${SHORT_MONTHS[p.month]} ${p.day}`;
}

function formatDateRangeLabel(startKey, endKey) {
  const ps = parseDateKey(startKey);
  const pe = parseDateKey(endKey);
  if (!ps || !pe) return '';
  if (ps.year === pe.year && ps.month === pe.month) {
    if (ps.day === pe.day) return `${SHORT_MONTHS[ps.month]} ${ps.day}, ${pe.year}`;
    return `${SHORT_MONTHS[ps.month]} ${ps.day}–${pe.day}, ${pe.year}`;
  }
  if (ps.year === pe.year) {
    return `${SHORT_MONTHS[ps.month]} ${ps.day} – ${SHORT_MONTHS[pe.month]} ${pe.day}, ${pe.year}`;
  }
  return `${SHORT_MONTHS[ps.month]} ${ps.day}, ${ps.year} – ${SHORT_MONTHS[pe.month]} ${pe.day}, ${pe.year}`;
}

function findPlayerRatingChange(player, match, mChatId) {
  const changes = Array.isArray(match?.ratingChanges) ? match.ratingChanges : [];
  for (const rc of changes) {
    if (!rc) continue;
    const ref = rc.id || rc.name;
    if (!ref) continue;
    if (playerMatchesRef(player, ref, mChatId) || (rc.name && playerMatchesRef(player, rc.name, mChatId))) {
      const from = typeof rc.from === 'number' && Number.isFinite(rc.from) ? rc.from : null;
      const to = typeof rc.to === 'number' && Number.isFinite(rc.to) ? rc.to : null;
      const delta = typeof rc.delta === 'number' && Number.isFinite(rc.delta)
        ? rc.delta
        : (from !== null && to !== null ? to - from : null);
      if (from !== null || to !== null || delta !== null) {
        return { from, to, delta };
      }
    }
  }
  return null;
}

function ensureTrendPlayer(player, chatId = null) {
  if (player && player.ids instanceof Set && player.nameKeys instanceof Set) {
    return player;
  }
  const token = player?.id || player?.name || '';
  const resolved = token ? resolveH2hPlayer(token, chatId) : null;
  if (resolved) {
    return {
      ...resolved,
      ...(typeof player?.rating === 'number' && Number.isFinite(player.rating) ? { rating: player.rating } : {})
    };
  }
  const ids = new Set();
  if (player?.id) ids.add(String(player.id).toLowerCase());
  const nameKeys = new Set();
  const k = player?.name ? ratings.keyFor(player.name) : null;
  if (k) nameKeys.add(k);
  return { ...(player || {}), ids, nameKeys };
}

/**
 * Computes day-by-day stats across [gridStartKey, gridEndKey] (inclusive).
 * `endKey` marks "today"; days strictly after `endKey` are marked `isFuture: true`
 * and out-of-month calendar padding cells are marked `inMonth: false` in monthly mode.
 */
function computeTrendWindowStats(player, chatId = null, options = {}) {
  const normalizedPlayer = ensureTrendPlayer(player, chatId);
  const allTime = Boolean(options?.allTime);
  const scopeChatId = allTime ? null : (chatId && chatId.endsWith('@g.us') ? chatId : null);
  const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
  const todayKey = toSjDateKey(now);

  const mode = options.mode === 'monthly' ? 'monthly' : 'daily';
  const todayParts = parseDateKey(todayKey);
  const monthLabel = `${MONTH_NAMES[todayParts.month]} ${todayParts.year}`;
  const firstOfMonth = `${todayParts.year}-${pad2(todayParts.month + 1)}-01`;
  const lastDayNum = new Date(Date.UTC(todayParts.year, todayParts.month + 1, 0)).getUTCDate();
  const monthEndKey = `${todayParts.year}-${pad2(todayParts.month + 1)}-${pad2(lastDayNum)}`;
  const startKey = firstOfMonth;
  const endKey = todayKey;
  let gridStartKey = firstOfMonth;
  let gridEndKey = monthEndKey;

  if (mode === 'monthly') {
    const firstDow = getDowFromDateKey(firstOfMonth);
    const lastDow = getDowFromDateKey(monthEndKey);
    gridStartKey = addDaysToDateKey(firstOfMonth, -firstDow);
    gridEndKey = addDaysToDateKey(monthEndKey, 6 - lastDow);
  }

  const rawMatches = Array.isArray(options?.matches)
    ? options.matches
    : stats.loadGroupScores(scopeChatId);

  const sortedMatches = [...(rawMatches || [])]
    .filter((m) => m && typeof m === 'object' && m.date)
    .filter((m) => !(scopeChatId && m.chatId && m.chatId !== scopeChatId))
    .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  // Seed starting rating from history prior to startKey if available
  let seedRatingFromBefore = null;
  let firstInWindowFrom = null;
  const byDay = new Map();

  for (const m of sortedMatches) {
    const mChatId = m.chatId || scopeChatId || null;
    const { side1, side2 } = extractMatchSidesRefs(m);
    if (side1.length === 0 || side2.length === 0) continue;

    const inSide1 = side1.some((ref) => playerMatchesRef(normalizedPlayer, ref, mChatId));
    const inSide2 = side2.some((ref) => playerMatchesRef(normalizedPlayer, ref, mChatId));
    if (!inSide1 && !inSide2) continue;
    if (inSide1 && inSide2) continue;

    const dayKey = toSjDateKey(m.date);
    if (!dayKey) continue;

    const rc = findPlayerRatingChange(normalizedPlayer, m, mChatId);
    if (dayKey < startKey) {
      if (rc && rc.to !== null) {
        seedRatingFromBefore = rc.to;
      }
      continue;
    }
    if (dayKey > endKey) continue;

    if (firstInWindowFrom === null && rc && rc.from !== null) {
      firstInWindowFrom = rc.from;
    }

    const rawSets = getMatchSets(m);
    const orientedSets = rawSets.map(([s1, s2]) => (inSide1 ? [s1, s2] : [s2, s1]));

    let mSetsW = 0;
    let mSetsL = 0;
    let mGamesW = 0;
    let mGamesL = 0;

    if (orientedSets.length === 0) {
      if (inSide1) mSetsW = 1;
      else mSetsL = 1;
    } else {
      for (const [gMy, gOpp] of orientedSets) {
        mGamesW += gMy;
        mGamesL += gOpp;
        const w = stats.evaluateSetWinner(gMy, gOpp);
        if (w === 'A') mSetsW += 1;
        else if (w === 'B') mSetsL += 1;
      }
    }

    let matchOutcome = 'S';
    if (mSetsW > mSetsL || (mSetsW === mSetsL && mGamesW > mGamesL)) matchOutcome = 'W';
    else if (mSetsL > mSetsW || (mSetsW === mSetsL && mGamesL > mGamesW)) matchOutcome = 'L';

    if (!byDay.has(dayKey)) {
      byDay.set(dayKey, {
        matches: 0,
        matchWins: 0,
        matchLosses: 0,
        matchSplits: 0,
        setsW: 0,
        setsL: 0,
        gamesW: 0,
        gamesL: 0,
        ratingFrom: rc?.from ?? null,
        ratingTo: rc?.to ?? null,
        ratingDelta: 0
      });
    }
    const bucket = byDay.get(dayKey);
    bucket.matches += 1;
    if (matchOutcome === 'W') bucket.matchWins += 1;
    else if (matchOutcome === 'L') bucket.matchLosses += 1;
    else bucket.matchSplits += 1;
    bucket.setsW += mSetsW;
    bucket.setsL += mSetsL;
    bucket.gamesW += mGamesW;
    bucket.gamesL += mGamesL;
    if (rc) {
      if (bucket.ratingFrom === null && rc.from !== null) bucket.ratingFrom = rc.from;
      if (rc.to !== null) bucket.ratingTo = rc.to;
      if (rc.delta !== null) bucket.ratingDelta += rc.delta;
    }
  }

  const fallbackRating = (typeof normalizedPlayer?.rating === 'number' && Number.isFinite(normalizedPlayer.rating))
    ? normalizedPlayer.rating
    : null;
  const startRating = seedRatingFromBefore ?? firstInWindowFrom ?? fallbackRating;
  let runningRating = startRating;

  const days = [];
  let cursor = gridStartKey;
  while (cursor && cursor <= gridEndKey) {
    const p = parseDateKey(cursor);
    const dow = getDowFromDateKey(cursor);
    const isWeekend = dow === 0 || dow === 6;
    const inMonth = cursor >= startKey && cursor <= monthEndKey;
    const isFuture = cursor > endKey;
    const isToday = cursor === todayKey;
    const b = (inMonth && !isFuture) ? (byDay.get(cursor) || null) : null;

    let dayOutcome = null;
    if (b) {
      if (b.setsW > b.setsL || (b.setsW === b.setsL && b.gamesW > b.gamesL)) dayOutcome = 'W';
      else if (b.setsL > b.setsW || (b.setsW === b.setsL && b.gamesL > b.gamesW)) dayOutcome = 'L';
      else dayOutcome = 'S';

      if (b.ratingTo !== null) {
        runningRating = b.ratingTo;
      } else if (runningRating !== null && b.ratingDelta) {
        runningRating = Math.round((runningRating + b.ratingDelta) * 1000) / 1000;
      }
    }

    days.push({
      dateKey: cursor,
      year: p.year,
      month: p.month,
      day: p.day,
      shortLabel: `${SHORT_MONTHS[p.month]} ${p.day}`,
      dow,
      dowLabel: DOW_LABELS[dow],
      isWeekend,
      inMonth,
      isFuture,
      isToday,
      played: Boolean(b),
      matches: b ? b.matches : 0,
      matchWins: b ? b.matchWins : 0,
      matchLosses: b ? b.matchLosses : 0,
      matchSplits: b ? b.matchSplits : 0,
      setsW: b ? b.setsW : 0,
      setsL: b ? b.setsL : 0,
      gamesW: b ? b.gamesW : 0,
      gamesL: b ? b.gamesL : 0,
      gameDiff: b ? (b.gamesW - b.gamesL) : 0,
      rating: (inMonth && !isFuture) ? runningRating : null,
      ratingDelta: b ? b.ratingDelta : 0,
      dayOutcome
    });

    cursor = addDaysToDateKey(cursor, 1);
  }

  const activeDays = days.filter((d) => d.inMonth && !d.isFuture && d.played);
  const elapsedDaysCount = days.filter((d) => d.inMonth && !d.isFuture).length;

  let totalMatches = 0;
  let matchWins = 0;
  let matchLosses = 0;
  let matchSplits = 0;
  let setsWon = 0;
  let setsLost = 0;
  let gamesWon = 0;
  let gamesLost = 0;
  let dayWins = 0;
  let dayLosses = 0;
  let daySplits = 0;
  let weekdaySetsW = 0;
  let weekdaySetsL = 0;
  let weekendSetsW = 0;
  let weekendSetsL = 0;

  const dowStats = DOW_LABELS.map((label, idx) => ({
    dow: idx,
    label,
    playDays: 0,
    setsW: 0,
    setsL: 0,
    gamesW: 0,
    gamesL: 0,
    winPct: null
  }));

  let bestDay = null;
  for (const d of activeDays) {
    totalMatches += d.matches;
    matchWins += d.matchWins;
    matchLosses += d.matchLosses;
    matchSplits += d.matchSplits;
    setsWon += d.setsW;
    setsLost += d.setsL;
    gamesWon += d.gamesW;
    gamesLost += d.gamesL;

    if (d.dayOutcome === 'W') dayWins += 1;
    else if (d.dayOutcome === 'L') dayLosses += 1;
    else daySplits += 1;

    if (d.isWeekend) {
      weekendSetsW += d.setsW;
      weekendSetsL += d.setsL;
    } else {
      weekdaySetsW += d.setsW;
      weekdaySetsL += d.setsL;
    }

    const ds = dowStats[d.dow];
    ds.playDays += 1;
    ds.setsW += d.setsW;
    ds.setsL += d.setsL;
    ds.gamesW += d.gamesW;
    ds.gamesL += d.gamesL;

    const scoreCmp = (a, b) => {
      const netA = a.setsW - a.setsL;
      const netB = b.setsW - b.setsL;
      if (netA !== netB) return netA - netB;
      if (a.gameDiff !== b.gameDiff) return a.gameDiff - b.gameDiff;
      if (a.setsW !== b.setsW) return a.setsW - b.setsW;
      return a.dateKey.localeCompare(b.dateKey);
    };
    if (!bestDay || scoreCmp(d, bestDay) > 0) {
      bestDay = d;
    }
  }

  for (const ds of dowStats) {
    const tot = ds.setsW + ds.setsL;
    ds.winPct = tot > 0 ? Math.round((ds.setsW / tot) * 100) : null;
  }

  const endRating = runningRating ?? fallbackRating;
  const ratingDelta = (startRating !== null && endRating !== null)
    ? Math.round((endRating - startRating) * 1000) / 1000
    : 0;

  return {
    mode,
    allTime,
    monthLabel,
    startKey,
    gridStartKey,
    endKey,
    monthEndKey,
    gridEndKey,
    todayKey,
    rangeLabel: formatDateRangeLabel(startKey, endKey),
    days,
    elapsedDaysCount,
    playDaysCount: activeDays.length,
    totalMatches,
    matchWins,
    matchLosses,
    matchSplits,
    setsWon,
    setsLost,
    totalSets: setsWon + setsLost,
    gamesWon,
    gamesLost,
    gameDiff: gamesWon - gamesLost,
    dayWins,
    dayLosses,
    daySplits,
    weekdaySetsW,
    weekdaySetsL,
    weekendSetsW,
    weekendSetsL,
    dowStats,
    bestDay,
    startRating,
    endRating,
    ratingDelta
  };
}

function renderAvatarSvg(player, cx, cy, r, accentColor, gradId, clipId) {
  const inner = player?.avatarDataUri
    ? `<image href="${escapeXml(player.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${gradId})"/>
       <text x="${cx}" y="${cy + Math.round(r * 0.32)}" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="${Math.round(r * 0.72)}" font-weight="800">${escapeXml(player?.initials || '?')}</text>`;
  return `
    <circle cx="${cx}" cy="${cy}" r="${r + 4.5}" fill="none" stroke="${accentColor}" stroke-width="3"/>
    ${inner}
  `;
}

function formatRatingChangeText(delta) {
  const absT = Math.round(Math.abs(delta || 0) * 1000);
  if (absT === 0) return '— 0.00';
  if (absT < 10) return delta > 0 ? '▲ <0.01' : '▼ <0.01';
  return delta > 0
    ? `▲ +${ratings.formatRating(delta)}`
    : `▼ -${ratings.formatRating(Math.abs(delta))}`;
}

function renderDailyTrendInfographic({ player, trend, groupLabel = null, queryCommand = '!dailytrend' }, options = {}) {
  const W = 1200;
  const H = 910;
  const padX = 44;
  const innerW = W - padX * 2;
  const days = trend.days;
  const nDays = Math.max(1, days.length);
  const monthTitleUpper = String(trend.monthLabel || 'CURRENT MONTH').toUpperCase();
  const startParts = parseDateKey(trend.startKey);
  const monthShortUpper = SHORT_MONTHS[startParts ? startParts.month : 0].toUpperCase();
  const elapsedEntries = days.map((d, idx) => ({ d, idx })).filter(({ d }) => !d.isFuture);
  const todayIdx = days.findIndex((d) => d.isToday);

  // Panel 1: Rating progression
  const p1X = padX;
  const p1Y = 166;
  const p1W = innerW;
  const p1H = 264;
  const plotX1 = p1X + 74;
  const plotX2 = p1X + p1W - 34;
  const plotW = plotX2 - plotX1;
  const plotY1 = p1Y + 62;
  const plotY2 = p1Y + p1H - 40;
  const plotH = plotY2 - plotY1;

  const ratingValues = elapsedEntries.map(({ d }) => d.rating).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (typeof trend.startRating === 'number' && Number.isFinite(trend.startRating)) {
    ratingValues.push(trend.startRating);
  }

  let ratingChartSvg = '';
  let ratingHeaderRight = 'No external/match rating curve available';

  if (ratingValues.length > 0) {
    const rawMin = Math.min(...ratingValues);
    const rawMax = Math.max(...ratingValues);
    const padSpan = Math.max(0.06, (rawMax - rawMin) * 0.28);
    const minR = Math.max(2.0, Math.floor((rawMin - padSpan) * 20) / 20);
    const maxR = Math.min(5.0, Math.ceil((rawMax + padSpan) * 20) / 20);
    const spanR = Math.max(0.10, maxR - minR);

    const xForIdx = (idx) => plotX1 + (nDays === 1 ? plotW / 2 : (idx / (nDays - 1)) * plotW);
    const yForRating = (r) => plotY2 - ((r - minR) / spanR) * plotH;

    const ticks = [0, 0.333, 0.667, 1].map((t) => minR + t * spanR);
    const rGridSvg = ticks.map((rv) => {
      const y = yForRating(rv);
      return `
        <line x1="${plotX1}" y1="${y.toFixed(1)}" x2="${plotX2}" y2="${y.toFixed(1)}" stroke="rgba(148,163,184,0.12)" stroke-width="1"/>
        <text x="${plotX1 - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="700">${rv.toFixed(2)}</text>
      `;
    }).join('');

    const startR = trend.startRating ?? ratingValues[0];
    const baselineY = yForRating(startR);
    const lineEntries = elapsedEntries.length > 0 ? elapsedEntries : [{ d: days[0], idx: 0 }];
    const linePts = lineEntries
      .map(({ d, idx }) => `${xForIdx(idx).toFixed(1)},${yForRating(d.rating ?? startR).toFixed(1)}`)
      .join(' ');
    const firstPlotX = xForIdx(lineEntries[0].idx);
    const lastPlotX = xForIdx(lineEntries[lineEntries.length - 1].idx);
    const areaPts = `${firstPlotX.toFixed(1)},${plotY2} ${linePts} ${lastPlotX.toFixed(1)},${plotY2}`;

    // Select a non-overlapping subset of play-day labels (first play day, peak, trough, latest play day)
    const playIndices = [];
    elapsedEntries.forEach(({ d, idx }) => {
      if (d.played && typeof d.rating === 'number') playIndices.push(idx);
    });
    const labelSet = new Set();
    if (playIndices.length > 0) {
      labelSet.add(playIndices[0]);
      labelSet.add(playIndices[playIndices.length - 1]);
      let minIdx = playIndices[0];
      let maxIdx = playIndices[0];
      for (const idx of playIndices) {
        if (days[idx].rating < days[minIdx].rating) minIdx = idx;
        if (days[idx].rating > days[maxIdx].rating) maxIdx = idx;
      }
      labelSet.add(minIdx);
      labelSet.add(maxIdx);
    }
    const chosenLabelIndices = [];
    for (const idx of [...labelSet].sort((a, b) => a - b)) {
      const cx = xForIdx(idx);
      if (chosenLabelIndices.every((prevIdx) => Math.abs(cx - xForIdx(prevIdx)) >= 54)) {
        chosenLabelIndices.push(idx);
      }
    }
    const chosenLabelSet = new Set(chosenLabelIndices);

    const playDotsSvg = playIndices.map((idx) => {
      const d = days[idx];
      const cx = xForIdx(idx);
      const cy = yForRating(d.rating);
      const fill = d.dayOutcome === 'S' ? '#f59e0b' : (d.dayOutcome === 'W' ? '#10b981' : '#f43f5e');
      const showLbl = chosenLabelSet.has(idx);
      return `
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="5.5" fill="${fill}" stroke="#0b1120" stroke-width="2"/>
        ${showLbl ? `<text x="${cx.toFixed(1)}" y="${(cy - 12).toFixed(1)}" text-anchor="middle" fill="#e2e8f0" font-family="${FONT}" font-size="12" font-weight="800">${d.rating.toFixed(2)}</text>` : ''}
      `;
    }).join('');

    const xTickIndices = [0, 4, 9, 14, 19, 24, nDays - 1].filter((v, i, arr) => v >= 0 && v < nDays && arr.indexOf(v) === i);
    const xLabels1 = xTickIndices.map((idx) => `
      <text x="${xForIdx(idx).toFixed(1)}" y="${plotY2 + 22}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="700">${escapeXml(days[idx].shortLabel)}</text>
    `).join('');

    const todayLineSvg = todayIdx >= 0
      ? `<line x1="${xForIdx(todayIdx).toFixed(1)}" y1="${plotY1}" x2="${xForIdx(todayIdx).toFixed(1)}" y2="${plotY2}" stroke="rgba(56,189,248,0.32)" stroke-width="1.2" stroke-dasharray="4 4"/>`
      : '';
    const strokeColor = trend.ratingDelta < 0 ? '#f43f5e' : '#10b981';
    const curveSvg = lineEntries.length >= 2
      ? `<polygon points="${areaPts}" fill="url(#ratingArea)"/><polyline points="${linePts}" fill="none" stroke="${strokeColor}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>`
      : `<circle cx="${firstPlotX.toFixed(1)}" cy="${yForRating(lineEntries[0].d.rating ?? startR).toFixed(1)}" r="4.5" fill="${strokeColor}"/>`;
    ratingHeaderRight = `Dashed = Start (${ratings.formatRating(startR)}) • Dots = Play days`;
    ratingChartSvg = `
      ${rGridSvg}
      <line x1="${plotX1}" y1="${baselineY.toFixed(1)}" x2="${plotX2}" y2="${baselineY.toFixed(1)}" stroke="#64748b" stroke-width="1.3" stroke-dasharray="6 5"/>
      ${todayLineSvg}
      ${curveSvg}
      ${playDotsSvg}
      ${xLabels1}
    `;
  } else {
    ratingChartSvg = `
      <text x="${(plotX1 + plotX2) / 2}" y="${(plotY1 + plotY2) / 2}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="17" font-weight="600">No rating history available for this window</text>
    `;
  }

  // Panel 2: Diverging daily sets won/lost bar chart
  const p2X = padX;
  const p2Y = 450;
  const p2W = innerW;
  const p2H = 300;
  const bPlotX1 = p2X + 74;
  const bPlotX2 = p2X + p2W - 34;
  const bPlotW = bPlotX2 - bPlotX1;
  const bTop = p2Y + 64;
  const bBottom = p2Y + p2H - 48;
  const bZeroY = bTop + (bBottom - bTop) * 0.54;

  const maxSetsUp = Math.max(2, ...days.map((d) => d.setsW));
  const maxSetsDown = Math.max(2, ...days.map((d) => d.setsL));
  const pxPerSetUp = (bZeroY - bTop) / maxSetsUp;
  const pxPerSetDown = (bBottom - bZeroY) / maxSetsDown;
  const colW = bPlotW / nDays;
  const barW = Math.min(20, colW * 0.62);

  const upTickVals = [];
  const upStep = maxSetsUp > 4 ? 2 : 1;
  for (let v = upStep; v <= maxSetsUp; v += upStep) upTickVals.push(v);
  if (!upTickVals.includes(maxSetsUp)) upTickVals.push(maxSetsUp);

  const downTickVals = [];
  const downStep = maxSetsDown > 4 ? 2 : 1;
  for (let v = downStep; v <= maxSetsDown; v += downStep) downTickVals.push(-v);
  if (!downTickVals.includes(-maxSetsDown)) downTickVals.push(-maxSetsDown);

  const gridVals = [...upTickVals, 0, ...downTickVals];
  const bGridSvg = gridVals.map((val) => {
    const y = val >= 0 ? bZeroY - val * pxPerSetUp : bZeroY + Math.abs(val) * pxPerSetDown;
    const isZero = val === 0;
    const lbl = val === 0 ? '0' : (val > 0 ? `+${val}W` : `-${Math.abs(val)}L`);
    return `
      <line x1="${bPlotX1}" y1="${y.toFixed(1)}" x2="${bPlotX2}" y2="${y.toFixed(1)}" stroke="${isZero ? 'rgba(148,163,184,0.45)' : 'rgba(148,163,184,0.12)'}" stroke-width="${isZero ? 1.5 : 1}"/>
      <text x="${bPlotX1 - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="${val > 0 ? '#6ee7b7' : (val < 0 ? '#fda4af' : '#94a3b8')}" font-family="${FONT}" font-size="12" font-weight="700">${lbl}</text>
    `;
  }).join('');

  const barsSvg = days.map((item, idx) => {
    const cx = bPlotX1 + (idx + 0.5) * colW;
    const bx = cx - barW / 2;
    const colBg = item.isToday
      ? `<rect x="${(cx - colW / 2).toFixed(1)}" y="${bTop - 4}" width="${colW.toFixed(1)}" height="${(bBottom - bTop + 8).toFixed(1)}" fill="rgba(56,189,248,0.08)" rx="4"/>`
      : (item.isWeekend
      ? `<rect x="${(cx - colW / 2).toFixed(1)}" y="${bTop - 4}" width="${colW.toFixed(1)}" height="${(bBottom - bTop + 8).toFixed(1)}" fill="rgba(148,163,184,0.05)" rx="4"/>`
      : '');

    let barContent = '';
    if (item.isFuture) {
      barContent = `<circle cx="${cx.toFixed(1)}" cy="${bZeroY.toFixed(1)}" r="1.8" fill="#1e293b"/>`;
    } else if (!item.played) {
      barContent = `<circle cx="${cx.toFixed(1)}" cy="${bZeroY.toFixed(1)}" r="2" fill="#475569"/>`;
    } else {
      const hUp = item.setsW * pxPerSetUp;
      const hDown = item.setsL * pxPerSetDown;
      const upBar = hUp > 0
        ? `<rect x="${bx.toFixed(1)}" y="${(bZeroY - hUp).toFixed(1)}" width="${barW.toFixed(1)}" height="${hUp.toFixed(1)}" rx="4" fill="#10b981"/>`
        : '';
      const downBar = hDown > 0
        ? `<rect x="${bx.toFixed(1)}" y="${bZeroY.toFixed(1)}" width="${barW.toFixed(1)}" height="${hDown.toFixed(1)}" rx="4" fill="#f43f5e"/>`
        : '';
      const diffStr = item.gameDiff > 0 ? `+${item.gameDiff}` : String(item.gameDiff);
      const tagY = hUp > 0 ? (bZeroY - hUp - 7) : (bZeroY - 8);
      const tagColor = item.gameDiff > 0 ? '#6ee7b7' : (item.gameDiff < 0 ? '#fda4af' : '#fbbf24');
      barContent = `
        ${upBar}
        ${downBar}
        <text x="${cx.toFixed(1)}" y="${tagY.toFixed(1)}" text-anchor="middle" fill="${tagColor}" font-family="${FONT}" font-size="11" font-weight="800">${diffStr}G</text>
      `;
    }

    const showLabel = idx === 0 || idx === nDays - 1 || item.isToday || idx % 3 === 0 || item.played;
    const dayTxt = String(item.day);
    const dayFill = item.isToday ? '#38bdf8' : (item.played ? '#e2e8f0' : (item.isFuture ? '#334155' : '#475569'));
    const dayLabel = showLabel
      ? `<text x="${cx.toFixed(1)}" y="${bBottom + 22}" text-anchor="middle" fill="${dayFill}" font-family="${FONT}" font-size="11" font-weight="${(item.played || item.isToday) ? '800' : '600'}">${dayTxt}</text>`
      : '';

    return `${colBg}${barContent}${dayLabel}`;
  }).join('');

  // Bottom 4 summary tiles
  const avgPerWk = ((trend.playDaysCount / Math.max(1, trend.elapsedDaysCount)) * 7).toFixed(1);
  const wdTotal = trend.weekdaySetsW + trend.weekdaySetsL;
  const weTotal = trend.weekendSetsW + trend.weekendSetsL;
  const wdPct = wdTotal > 0 ? Math.round((trend.weekdaySetsW / wdTotal) * 100) : 0;
  const wePct = weTotal > 0 ? Math.round((trend.weekendSetsW / weTotal) * 100) : 0;
  const gDiffStr = trend.gameDiff > 0 ? `+${trend.gameDiff}` : String(trend.gameDiff);
  const setWinPct = trend.totalSets > 0 ? Math.round((trend.setsWon / trend.totalSets) * 100) : 0;

  const summaryTiles = [
    {
      label: 'ACTIVE PLAY DAYS',
      val: `${trend.playDaysCount} / ${trend.elapsedDaysCount} Days`,
      sub: `${avgPerWk} days/wk • ${trend.dayWins}W-${trend.dayLosses}L${trend.daySplits > 0 ? `-${trend.daySplits}S` : ''} days`,
      color: '#7dd3fc'
    },
    {
      label: 'BEST DAY',
      val: trend.bestDay ? `${trend.bestDay.shortLabel} (${trend.bestDay.setsW}-${trend.bestDay.setsL})` : 'No matches yet',
      sub: trend.bestDay ? `${trend.bestDay.gamesW}-${trend.bestDay.gamesL} games (${trend.bestDay.gameDiff >= 0 ? '+' : ''}${trend.bestDay.gameDiff})` : 'Play a match to populate',
      color: '#34d399'
    },
    {
      label: 'WEEKDAY vs WEEKEND',
      val: `${trend.weekdaySetsW}-${trend.weekdaySetsL}  |  ${trend.weekendSetsW}-${trend.weekendSetsL}`,
      sub: (wdTotal + weTotal) > 0 ? `Weekday ${wdPct}% • Weekend ${wePct}%` : 'No sets recorded yet',
      color: '#fbbf24'
    },
    {
      label: `${monthShortUpper} TOTALS`,
      val: `${trend.setsWon}–${trend.setsLost} Sets (${setWinPct}%)`,
      sub: `${trend.gamesWon}–${trend.gamesLost} games (${gDiffStr})`,
      color: '#c084fc'
    }
  ];

  const tileGap = 16;
  const tileW = (innerW - tileGap * 3) / 4;
  const tileY = 770;
  const tilesSvg = summaryTiles.map((t, idx) => {
    const tx = padX + idx * (tileW + tileGap);
    return `
      <rect x="${tx}" y="${tileY}" width="${tileW}" height="92" rx="16" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
      <text x="${tx + 18}" y="${tileY + 26}" fill="#94a3b8" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="0.6">${escapeXml(t.label)}</text>
      <text x="${tx + 18}" y="${tileY + 56}" fill="${t.color}" font-family="${FONT}" font-size="22" font-weight="800">${escapeXml(truncateText(t.val, 22))}</text>
      <text x="${tx + 18}" y="${tileY + 78}" fill="#cbd5e1" font-family="${FONT}" font-size="13" font-weight="600">${escapeXml(truncateText(t.sub, 31))}</text>
    `;
  }).join('');

  const displayName = truncateText(player.name || 'Player', 26);
  const scopeParts = [trend.rangeLabel];
  if (groupLabel && !trend.allTime) scopeParts.push(groupLabel);
  else if (trend.allTime) scopeParts.push('All Groups');
  scopeParts.push(`${trend.playDaysCount} Play Day${trend.playDaysCount === 1 ? '' : 's'} (${trend.totalSets} Set${trend.totalSets === 1 ? '' : 's'})`);
  const scopeDesc = scopeParts.join(' • ');

  const ratingStr = typeof trend.endRating === 'number' && Number.isFinite(trend.endRating)
    ? ratings.formatRating(trend.endRating)
    : (typeof player.rating === 'number' && Number.isFinite(player.rating) ? ratings.formatRating(player.rating) : '—');
  const deltaBadgeText = `${formatRatingChangeText(trend.ratingDelta)} MTD`;
  const deltaIsNeg = trend.ratingDelta < 0;
  const deltaIsPos = trend.ratingDelta > 0;
  const deltaBg = deltaIsPos ? '#052e16' : (deltaIsNeg ? '#3f1219' : '#1e293b');
  const deltaBorder = deltaIsPos ? '#16a34a' : (deltaIsNeg ? '#e11d48' : '#475569');
  const deltaColor = deltaIsPos ? '#34d399' : (deltaIsNeg ? '#fda4af' : '#cbd5e1');
  const badgeText = `DAILY TREND • ${monthTitleUpper}`;
  const badgeW = Math.max(226, Math.round(badgeText.length * 8.2 + 34));

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
    <linearGradient id="ratingArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${deltaIsNeg ? '#f43f5e' : '#10b981'}" stop-opacity="0.30"/>
      <stop offset="100%" stop-color="${deltaIsNeg ? '#f43f5e' : '#10b981'}" stop-opacity="0.02"/>
    </linearGradient>
    <linearGradient id="avatarGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#059669"/>
      <stop offset="100%" stop-color="#0f766e"/>
    </linearGradient>
    <clipPath id="clipMain"><circle cx="82" cy="84" r="34"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" rx="28" fill="url(#bg)"/>

  ${renderAvatarSvg(player, 82, 84, 34, '#10b981', 'avatarGrad', 'clipMain')}

  <rect x="136" y="36" width="${badgeW}" height="26" rx="13" fill="rgba(16,185,129,0.14)" stroke="rgba(16,185,129,0.4)" stroke-width="1"/>
  <text x="${136 + badgeW / 2}" y="54" text-anchor="middle" fill="#6ee7b7" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="0.8">${escapeXml(badgeText)}</text>

  <text x="136" y="96" fill="#f8fafc" font-family="${FONT}" font-size="36" font-weight="800">${escapeXml(displayName)}</text>
  <text x="136" y="124" fill="#94a3b8" font-family="${FONT}" font-size="17" font-weight="600">${escapeXml(truncateText(scopeDesc, 68))}</text>

  <rect x="${W - padX - 280}" y="48" width="280" height="54" rx="16" fill="#172033" stroke="rgba(16,185,129,0.35)" stroke-width="1.4"/>
  <text x="${W - padX - 260}" y="72" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.6">CURRENT NTRP</text>
  <text x="${W - padX - 260}" y="94" fill="#f8fafc" font-family="${FONT}" font-size="22" font-weight="800">${escapeXml(ratingStr)}</text>
  <rect x="${W - padX - 154}" y="62" width="118" height="26" rx="13" fill="${deltaBg}" stroke="${deltaBorder}" stroke-width="1"/>
  <text x="${W - padX - 95}" y="80" text-anchor="middle" fill="${deltaColor}" font-family="${FONT}" font-size="13" font-weight="800">${escapeXml(deltaBadgeText)}</text>

  <rect x="${p1X}" y="${p1Y}" width="${p1W}" height="${p1H}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${p1X + 24}" y="${p1Y + 34}" fill="#e2e8f0" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.6">NTRP RATING PROGRESSION BY DAY</text>
  <text x="${p1X + p1W - 24}" y="${p1Y + 34}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="700">${escapeXml(ratingHeaderRight)}</text>
  ${ratingChartSvg}

  <rect x="${p2X}" y="${p2Y}" width="${p2W}" height="${p2H}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${p2X + 24}" y="${p2Y + 34}" fill="#e2e8f0" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.6">${escapeXml(`DAILY SETS WON vs LOST (${monthTitleUpper})`)}</text>
  <text x="${p2X + p2W - 24}" y="${p2Y + 34}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="700">Green = Sets Won • Rose = Sets Lost • Shaded = Weekends • Labels = Game Diff</text>
  ${bGridSvg}
  ${barsSvg}

  ${tilesSvg}

  <text x="${padX}" y="${H - 18}" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="600">Includes singles &amp; doubles from retained group scores</text>
  <text x="${W - padX}" y="${H - 18}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 40)}`)}</text>
</svg>`;

  if (options.returnSvg) return { svg, buffer: null };
  const fontFiles = Array.isArray(options.fontFiles) ? options.fontFiles : BUNDLED_FONT_FILES;
  const hasBundledFonts = fontFiles.length > 0;
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: options.outputWidth || 1200 },
    font: {
      loadSystemFonts: options.loadSystemFonts ?? !hasBundledFonts,
      fontFiles,
      defaultFontFamily: hasBundledFonts ? 'Inter' : undefined,
      sansSerifFamily: hasBundledFonts ? 'Inter' : undefined
    }
  });
  return { svg, buffer: Buffer.from(resvg.render().asPng()) };
}

function renderMonthlyTrendInfographic({ player, trend, groupLabel = null, queryCommand = '!monthlytrend' }, options = {}) {
  const W = 1200;
  const H = 820;
  const padX = 44;
  const innerW = W - padX * 2;
  const days = trend.days; // Current calendar month grid (4–6 Sun–Sat rows)
  const numRows = Math.max(4, Math.ceil(days.length / 7));

  // Left Card: Current Month Calendar Grid
  const calX = padX;
  const calY = 166;
  const calW = 684;
  const calH = 490;
  const cellW = 84;
  const cellH = numRows >= 6 ? 56 : (numRows === 4 ? 84 : 66);
  const cellGap = 8;
  const gridLeft = calX + 24;
  const gridTop = calY + 86;

  const dowHeaderSvg = DOW_LABELS.map((lbl, i) => `
    <text x="${gridLeft + i * (cellW + cellGap) + cellW / 2}" y="${gridTop - 14}" text-anchor="middle" fill="${i === 0 || i === 6 ? '#7dd3fc' : '#64748b'}" font-family="${FONT}" font-size="12" font-weight="800">${lbl}</text>
  `).join('');

  const cellsSvg = days.map((item, idx) => {
    const col = idx % 7;
    const row = Math.floor(idx / 7);
    const x = gridLeft + col * (cellW + cellGap);
    const y = gridTop + row * (cellH + cellGap);

    let bg = !item.inMonth
      ? 'rgba(15,23,42,0.28)'
      : (item.isFuture ? 'rgba(15,23,42,0.52)' : '#0f172a');
    let border = item.isToday
      ? '#38bdf8'
      : (!item.inMonth ? 'rgba(148,163,184,0.05)' : (item.isFuture ? 'rgba(148,163,184,0.08)' : 'rgba(148,163,184,0.14)'));
    let dayColor = !item.inMonth
      ? '#334155'
      : (item.isToday ? '#7dd3fc' : (item.isFuture ? '#475569' : '#64748b'));
    let mainText = '';
    let subText = '';

    if (item.inMonth && item.played) {
      if (item.dayOutcome === 'W') {
        bg = item.setsL === 0 ? '#064e3b' : '#052e16';
        border = '#10b981';
        dayColor = '#a7f3d0';
      } else if (item.dayOutcome === 'L') {
        bg = '#3f1219';
        border = '#f43f5e';
        dayColor = '#fecdd3';
      } else {
        bg = '#451a03';
        border = '#f59e0b';
        dayColor = '#fde68a';
      }
      mainText = `${item.setsW}-${item.setsL}`;
      subText = `${item.gameDiff >= 0 ? '+' : ''}${item.gameDiff}G`;
    }

    const dayLabel = (idx === 0 || item.day === 1) ? `${SHORT_MONTHS[item.month]} ${item.day}` : String(item.day);
    const dayLabelY = y + (cellH < 60 ? 16 : 19);
    const mainTextY = y + Math.round(cellH * 0.64);
    const mainFontSize = cellH < 60 ? 17 : 19;
    const subTextY = y + cellH - 8;

    return `
      <rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="12" fill="${bg}" stroke="${border}" stroke-width="${(item.inMonth && (item.played || item.isToday)) ? 1.6 : 1}"/>
      <text x="${x + 10}" y="${dayLabelY}" fill="${dayColor}" font-family="${FONT}" font-size="11.5" font-weight="800">${escapeXml(dayLabel)}</text>
      ${item.isToday && !item.played ? `<text x="${x + cellW - 8}" y="${dayLabelY}" text-anchor="end" fill="#38bdf8" font-family="${FONT}" font-size="9.5" font-weight="800">TODAY</text>` : ''}
      ${item.inMonth && item.played ? `
        <text x="${x + cellW / 2}" y="${mainTextY}" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="${mainFontSize}" font-weight="800">${escapeXml(mainText)}</text>
        <text x="${x + cellW - 9}" y="${subTextY}" text-anchor="end" fill="${dayColor}" font-family="${FONT}" font-size="11" font-weight="700">${escapeXml(subText)}</text>
      ` : ''}
    `;
  }).join('');

  // Right Top Card: Rating Sparkline
  const rightX = calX + calW + 18;
  const rightW = innerW - calW - 18;
  const spY = calY;
  const spH = 212;
  const spPlotX1 = rightX + 56;
  const spPlotX2 = rightX + rightW - 22;
  const spPlotY1 = spY + 60;
  const spPlotY2 = spY + spH - 34;

  const elapsedDays = days.filter((d) => d.inMonth && !d.isFuture);
  const rVals = elapsedDays.map((d) => d.rating).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (typeof trend.startRating === 'number' && Number.isFinite(trend.startRating)) rVals.push(trend.startRating);

  let sparklineSvg = '';
  let ratingSummaryTop = 'No rating data';
  if (rVals.length > 0 && elapsedDays.length > 0) {
    const rawMin = Math.min(...rVals);
    const rawMax = Math.max(...rVals);
    const padSpan = Math.max(0.05, (rawMax - rawMin) * 0.25);
    const minR = Math.max(2.0, Math.floor((rawMin - padSpan) * 20) / 20);
    const maxR = Math.min(5.0, Math.ceil((rawMax + padSpan) * 20) / 20);
    const spanR = Math.max(0.10, maxR - minR);
    const startR = trend.startRating ?? rVals[0];
    const endR = trend.endRating ?? rVals[rVals.length - 1];

    const spPts = elapsedDays.map((item, idx) => {
      const x = spPlotX1 + (elapsedDays.length === 1 ? (spPlotX2 - spPlotX1) / 2 : (idx / (elapsedDays.length - 1)) * (spPlotX2 - spPlotX1));
      const y = spPlotY2 - (((item.rating ?? startR) - minR) / spanR) * (spPlotY2 - spPlotY1);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');
    const lastPtX = spPlotX1 + (elapsedDays.length === 1 ? (spPlotX2 - spPlotX1) / 2 : (spPlotX2 - spPlotX1));
    const spArea = `${spPlotX1},${spPlotY2} ${spPts} ${lastPtX.toFixed(1)},${spPlotY2}`;

    const deltaSign = trend.ratingDelta > 0 ? '+' : '';
    ratingSummaryTop = `${ratings.formatRating(startR)} → ${ratings.formatRating(endR)} (${deltaSign}${ratings.formatRating(trend.ratingDelta)})`;
    sparklineSvg = `
      <line x1="${spPlotX1}" y1="${spPlotY2}" x2="${spPlotX2}" y2="${spPlotY2}" stroke="rgba(148,163,184,0.2)" stroke-width="1"/>
      <line x1="${spPlotX1}" y1="${spPlotY1}" x2="${spPlotX2}" y2="${spPlotY1}" stroke="rgba(148,163,184,0.12)" stroke-width="1"/>
      <text x="${spPlotX1 - 8}" y="${spPlotY1 + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11" font-weight="700">${maxR.toFixed(2)}</text>
      <text x="${spPlotX1 - 8}" y="${spPlotY2 + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11" font-weight="700">${minR.toFixed(2)}</text>
      <polygon points="${spArea}" fill="url(#spArea)"/>
      <polyline points="${spPts}" fill="none" stroke="#38bdf8" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>
    `;
  } else {
    sparklineSvg = `<text x="${(spPlotX1 + spPlotX2) / 2}" y="${(spPlotY1 + spPlotY2) / 2}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="14" font-weight="600">No rating changes in window</text>`;
  }

  // Right Bottom Card: Day-of-Week Win Rate
  const dowCardY = spY + spH + 16;
  const dowCardH = calH - spH - 16;
  const barMaxW = rightW - 196;
  const dowBarsSvg = trend.dowStats.map((d, i) => {
    const ry = dowCardY + 62 + i * 28;
    const fillW = d.winPct !== null ? Math.max(8, (d.winPct / 100) * barMaxW) : 0;
    const barColor = d.winPct === null ? '#334155' : (d.winPct >= 65 ? '#10b981' : (d.winPct >= 50 ? '#f59e0b' : '#f43f5e'));
    return `
      <text x="${rightX + 22}" y="${ry + 14}" fill="#cbd5e1" font-family="${FONT}" font-size="13" font-weight="800">${d.label}</text>
      <rect x="${rightX + 74}" y="${ry + 2}" width="${barMaxW}" height="14" rx="7" fill="#0f172a"/>
      ${fillW > 0 ? `<rect x="${rightX + 74}" y="${ry + 2}" width="${fillW.toFixed(1)}" height="14" rx="7" fill="${barColor}"/>` : ''}
      <text x="${rightX + rightW - 20}" y="${ry + 14}" text-anchor="end" fill="${d.winPct === null ? '#475569' : '#e2e8f0'}" font-family="${FONT}" font-size="12" font-weight="700">${d.winPct === null ? '—' : `${d.setsW}-${d.setsL} (${d.winPct}%)`}</text>
    `;
  }).join('');

  // Best Day(s) of Week summary
  const activeDows = trend.dowStats.filter((d) => d.winPct !== null);
  let bestDowStr = 'No matches this month';
  if (activeDows.length > 0) {
    const bestDow = [...activeDows].sort((a, b) => {
      const nA = a.setsW - a.setsL;
      const nB = b.setsW - b.setsL;
      if (nB !== nA) return nB - nA;
      return (b.winPct || 0) - (a.winPct || 0);
    })[0];
    const gDiffS = trend.gameDiff > 0 ? `+${trend.gameDiff}` : String(trend.gameDiff);
    bestDowStr = `Best Day: ${bestDow.label} (${bestDow.setsW}-${bestDow.setsL}, ${bestDow.winPct}%) • Games: ${trend.gamesWon}–${trend.gamesLost} (${gDiffS})`;
  }

  const setPct = trend.totalSets > 0 ? Math.round((trend.setsWon / trend.totalSets) * 100) : 0;
  const displayName = truncateText(player.name || 'Player', 26);
  const scopeParts = [trend.rangeLabel];
  if (groupLabel && !trend.allTime) scopeParts.push(groupLabel);
  else if (trend.allTime) scopeParts.push('All Groups');
  scopeParts.push(`${trend.playDaysCount} Active Day${trend.playDaysCount === 1 ? '' : 's'}`);
  scopeParts.push(`${trend.setsWon}–${trend.setsLost} Sets (${setPct}%)`);

  const botY = calY + calH + 18;
  const curveColor = trend.ratingDelta < 0 ? '#fda4af' : (trend.ratingDelta > 0 ? '#34d399' : '#cbd5e1');
  const monthTitleUpper = String(trend.monthLabel || 'CURRENT MONTH').toUpperCase();
  const badgeText = `MONTHLY TREND • ${monthTitleUpper}`;
  const badgeW = Math.max(248, Math.round(badgeText.length * 8.2 + 34));

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
    <linearGradient id="spArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02"/>
    </linearGradient>
    <linearGradient id="avatarGrad2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#059669"/>
      <stop offset="100%" stop-color="#0f766e"/>
    </linearGradient>
    <clipPath id="clipMain2"><circle cx="82" cy="84" r="34"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" rx="28" fill="url(#bg2)"/>

  ${renderAvatarSvg(player, 82, 84, 34, '#38bdf8', 'avatarGrad2', 'clipMain2')}

  <rect x="136" y="36" width="${badgeW}" height="26" rx="13" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.4)" stroke-width="1"/>
  <text x="${136 + badgeW / 2}" y="54" text-anchor="middle" fill="#7dd3fc" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="0.8">${escapeXml(badgeText)}</text>

  <text x="136" y="96" fill="#f8fafc" font-family="${FONT}" font-size="36" font-weight="800">${escapeXml(displayName)}</text>
  <text x="136" y="124" fill="#94a3b8" font-family="${FONT}" font-size="17" font-weight="600">${escapeXml(truncateText(scopeParts.join(' • '), 72))}</text>

  <rect x="${calX}" y="${calY}" width="${calW}" height="${calH}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${calX + 24}" y="${calY + 34}" fill="#e2e8f0" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.6">${escapeXml(`${monthTitleUpper} PLAY HEATMAP`)}</text>
  <text x="${calX + calW - 24}" y="${calY + 34}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="700">Sets W-L &amp; Game Diff</text>
  ${dowHeaderSvg}
  ${cellsSvg}

  <rect x="${rightX}" y="${spY}" width="${rightW}" height="${spH}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${rightX + 22}" y="${spY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="15" font-weight="800" letter-spacing="0.6">RATING CURVE</text>
  <text x="${rightX + rightW - 22}" y="${spY + 32}" text-anchor="end" fill="${curveColor}" font-family="${FONT}" font-size="14" font-weight="800">${escapeXml(ratingSummaryTop)}</text>
  ${sparklineSvg}

  <rect x="${rightX}" y="${dowCardY}" width="${rightW}" height="${dowCardH}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${rightX + 22}" y="${dowCardY + 34}" fill="#e2e8f0" font-family="${FONT}" font-size="15" font-weight="800" letter-spacing="0.6">DAY-OF-WEEK SET WIN RATE</text>
  ${dowBarsSvg}

  <rect x="${padX}" y="${botY}" width="${innerW}" height="86" rx="18" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
  <text x="${padX + 24}" y="${botY + 34}" fill="#94a3b8" font-family="${FONT}" font-size="12" font-weight="800">LEGEND</text>
  <rect x="${padX + 24}" y="${botY + 46}" width="16" height="16" rx="4" fill="#064e3b" stroke="#10b981"/>
  <text x="${padX + 48}" y="${botY + 59}" fill="#cbd5e1" font-family="${FONT}" font-size="13" font-weight="700">Winning Day</text>
  <rect x="${padX + 150}" y="${botY + 46}" width="16" height="16" rx="4" fill="#451a03" stroke="#f59e0b"/>
  <text x="${padX + 174}" y="${botY + 59}" fill="#cbd5e1" font-family="${FONT}" font-size="13" font-weight="700">Split Day</text>
  <rect x="${padX + 258}" y="${botY + 46}" width="16" height="16" rx="4" fill="#3f1219" stroke="#f43f5e"/>
  <text x="${padX + 282}" y="${botY + 59}" fill="#cbd5e1" font-family="${FONT}" font-size="13" font-weight="700">Losing Day</text>

  <text x="${W - padX - 24}" y="${botY + 38}" text-anchor="end" fill="#7dd3fc" font-family="${FONT}" font-size="16" font-weight="800">${escapeXml(truncateText(bestDowStr, 58))}</text>
  <text x="${W - padX - 24}" y="${botY + 62}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="13" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 40)} • Retained group scores`)}</text>
</svg>`;

  if (options.returnSvg) return { svg, buffer: null };
  const fontFiles = Array.isArray(options.fontFiles) ? options.fontFiles : BUNDLED_FONT_FILES;
  const hasBundledFonts = fontFiles.length > 0;
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: options.outputWidth || 1200 },
    font: {
      loadSystemFonts: options.loadSystemFonts ?? !hasBundledFonts,
      fontFiles,
      defaultFontFamily: hasBundledFonts ? 'Inter' : undefined,
      sansSerifFamily: hasBundledFonts ? 'Inter' : undefined
    }
  });
  return { svg, buffer: Buffer.from(resvg.render().asPng()) };
}

function formatTrendTextSummary({ player, trend, modeLabel }) {
  const gDiffStr = trend.gameDiff > 0 ? `+${trend.gameDiff}` : String(trend.gameDiff);
  const parts = [
    `${player.name} (${modeLabel} ${trend.rangeLabel}): ${trend.playDaysCount} play day${trend.playDaysCount === 1 ? '' : 's'}`,
    `${trend.setsWon}-${trend.setsLost} sets`,
    `${trend.gamesWon}-${trend.gamesLost} games (${gDiffStr})`
  ];
  if (trend.endRating !== null) {
    const deltaS = trend.ratingDelta === 0
      ? '0.00'
      : `${trend.ratingDelta > 0 ? '+' : '-'}${ratings.formatRating(Math.abs(trend.ratingDelta))}`;
    parts.push(`NTRP ${ratings.formatRating(trend.endRating)} (${deltaS})`);
  }
  return parts.join(', ');
}

async function handleTrendCommand({
  mode = 'daily',
  sock = null,
  chatId = null,
  senderJid = null,
  sender = null,
  rawArgs = '',
  mentionedJids = [],
  allTime = false,
  now = new Date()
} = {}) {
  let textOnly = false;
  const cleanArgs = String(rawArgs || '')
    .split(/\s+/)
    .filter((tok) => {
      if (/^(?:--text|-t|--text-only)$/i.test(tok)) {
        textOnly = true;
        return false;
      }
      return Boolean(tok);
    })
    .join(' ');
  const parsed = parseStatsArguments(cleanArgs, chatId, { senderJid, sender, mentionedJids });
  if (parsed.error) {
    const cmdName = mode === 'monthly' ? '!monthlytrend' : '!dailytrend';
    return {
      text: parsed.error.replace(/`!stats/g, `\`${cmdName}`),
      error: parsed.error
    };
  }

  const effectiveAllTime = Boolean(allTime || parsed.allTime);
  const trend = computeTrendWindowStats(parsed.player, chatId, {
    mode: mode === 'monthly' ? 'monthly' : 'daily',
    allTime: effectiveAllTime,
    now
  });

  const modeLabel = 'Current Month';
  const summaryText = formatTrendTextSummary({ player: parsed.player, trend, modeLabel });
  if (textOnly) {
    return {
      textOnly: true,
      text: summaryText,
      summaryText,
      trend,
      player: parsed.player
    };
  }

  await fetchAvatarsForPlayers(sock, [parsed.player]);

  const groupCfg = !effectiveAllTime && chatId && chatId.endsWith('@g.us')
    ? groupsConfig.getGroupConfig(chatId)
    : null;
  const groupLabel = groupCfg?.name || null;
  const cmdBase = mode === 'monthly' ? '!monthlytrend' : '!dailytrend';
  const queryCommand = `${cmdBase} ${parsed.player.name}${effectiveAllTime ? ' --all' : ''}`;

  const { buffer } = mode === 'monthly'
    ? renderMonthlyTrendInfographic({ player: parsed.player, trend, groupLabel, queryCommand })
    : renderDailyTrendInfographic({ player: parsed.player, trend, groupLabel, queryCommand });

  return {
    image: buffer,
    trend,
    player: parsed.player,
    summaryText
  };
}

async function handleDailyTrendCommand(params = {}) {
  return handleTrendCommand({ ...params, mode: 'daily' });
}

async function handleMonthlyTrendCommand(params = {}) {
  return handleTrendCommand({ ...params, mode: 'monthly' });
}

module.exports = {
  toSjDateKey,
  addDaysToDateKey,
  getDowFromDateKey,
  computeTrendWindowStats,
  renderDailyTrendInfographic,
  renderMonthlyTrendInfographic,
  formatTrendTextSummary,
  handleDailyTrendCommand,
  handleMonthlyTrendCommand
};
