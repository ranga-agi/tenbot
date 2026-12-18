/**
 * Unified Leaderboard & Club Honors Infographic Card Generator (!leaderboard)
 * --------------------------------------------------------------------------
 * Combines group/all-time standings (Top 3 Podium + Ranked Table) with Club
 * Superlatives & Honors (Streak Master, Giant Killer, Ice in Veins, The Baker,
 * Dynamic Duo, Stock Rising, Court Ironman, Margin Monster) into a single PNG
 * infographic rendered via @resvg/resvg-js, with `--text` plain-text fallback.
 */

const { Resvg } = require('@resvg/resvg-js');

const stats = require('./stats');
const ratings = require('./ratings');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const h2h = require('./h2h');
const groupBadges = require('./groupBadges');
const { filterLeaderboardForGroup, formatLeaderboard } = require('./commands/player/scores');

const {
  stripInvisible,
  escapeXml,
  truncateText,
  getInitials,
  resolveH2hPlayer,
  fetchAvatarsForPlayers,
  BUNDLED_FONT_FILES
} = h2h;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const MAX_TABLE_TOTAL_PLAYERS = 10;

function parseLeaderboardArguments(rawArgs = '') {
  const clean = stripInvisible(rawArgs);
  const allTime = /(?:^|\s)(?:--all|-a|all|alltime|all-time)(?=\s|$)/i.test(clean);
  const textOnly = /(?:^|\s)(?:--text|-t|text)(?=\s|$)/i.test(clean);
  return { allTime, textOnly };
}

function formatPts(val) {
  if (typeof stats.formatLeaderboardPoints === 'function') {
    return stats.formatLeaderboardPoints(val);
  }
  const n = Number(val);
  return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : n.toFixed(1)) : String(val);
}

function getScoringBadgeLabel(scoringMode) {
  if (scoringMode === 'scaled') return 'RATING-SCALED';
  if (scoringMode === 'elo') return 'ELO-ADJUSTED';
  return 'SMOOTHED AVG';
}

function resolveLeaderboardProfile(entry, scopeChatId) {
  const token = entry.id || entry.name;
  const resolved = resolveH2hPlayer(token, scopeChatId);
  if (resolved) {
    if (entry.name && (!resolved.name || resolved.name === 'Player')) {
      resolved.name = entry.name;
      resolved.initials = getInitials(entry.name);
    }
    return resolved;
  }
  const name = entry.name || 'Player';
  return {
    id: entry.id || null,
    name,
    fullName: name,
    initials: getInitials(name),
    avatarJids: []
  };
}

/**
 * Builds combined standings + club honors data for PNG rendering & text summary.
 */
function buildLeaderboardCardData(chatId = null, options = {}) {
  const allTime = Boolean(options?.allTime || options?.scope === 'all');
  const scopeChatId = allTime ? null : (chatId && chatId.endsWith('@g.us') ? chatId : null);
  const now = options.now || new Date();
  const sj = stats.getSanJoseParts ? stats.getSanJoseParts(now) : { year: now.getFullYear(), month: now.getMonth() };
  const targetYear = Number.isInteger(options.year) ? options.year : sj.year;
  const targetMonth = Number.isInteger(options.month) ? options.month : sj.month;

  const boardOptions = {
    allTime,
    now,
    year: targetYear,
    month: targetMonth,
    skipPrune: options.skipPrune ?? true
  };

  const rawBoard = stats.getLeaderboard(scopeChatId, boardOptions) || [];
  const displayBoard = filterLeaderboardForGroup(rawBoard, scopeChatId) || [];

  const rows = displayBoard.map((entry, idx) => {
    const profile = resolveLeaderboardProfile(entry, scopeChatId);
    const totalSets = (entry.wins || 0) + (entry.losses || 0);
    const winPct = totalSets > 0 ? Math.round((entry.wins / totalSets) * 100) : 0;
    const gameDiff = (entry.gamesWon || 0) - (entry.gamesLost || 0);
    const ratingVal = ratings.getRating
      ? (ratings.getRating(entry.id || entry.name) ?? ratings.getRating(entry.name))
      : null;

    const rowId = entry.id || profile.id || null;
    const resolvedDisplayName = rowId ? namesStore.getDisplayName(rowId, scopeChatId) : null;

    return {
      rank: idx + 1,
      id: rowId,
      name: resolvedDisplayName || entry.name || profile.name,
      profile,
      score: Number(entry.score || 0),
      wins: entry.wins || 0,
      losses: entry.losses || 0,
      totalSets,
      winPct,
      points: entry.points || 0,
      gamesWon: entry.gamesWon || 0,
      gamesLost: entry.gamesLost || 0,
      gameDiff,
      matches: entry.matches || 0,
      qualified: entry.qualified !== false,
      rating: typeof ratingVal === 'number' && Number.isFinite(ratingVal) ? ratingVal : null
    };
  });

  const badgesSummary = groupBadges.computeGroupBadges(scopeChatId, {
    allTime,
    now,
    year: targetYear,
    month: targetMonth
  });

  // Top 3 podium already showcases #1 Leader, so omit redundant GROUP MVP tile when rows exist
  const rawAwards = Array.isArray(badgesSummary?.awards) ? badgesSummary.awards : [];
  const awards = (rows.length > 0 ? rawAwards.filter((a) => a.id !== 'mvp') : rawAwards).slice(0, 8);

  const scoringMode = typeof stats.resolveLeaderboardScoringMode === 'function'
    ? stats.resolveLeaderboardScoringMode(scopeChatId, options)
    : 'raw';
  const minSets = typeof stats.resolveLeaderboardMinSets === 'function'
    ? stats.resolveLeaderboardMinSets(scopeChatId, boardOptions)
    : (Number.isFinite(Number(rawBoard[0]?.minSets)) ? Number(rawBoard[0].minSets) : 5);
  const groupCfg = !allTime && scopeChatId ? groupsConfig.getGroupConfig(scopeChatId) : null;
  const groupLabel = groupCfg?.name || null;
  const monthLabel = allTime ? 'All-Time (Retained Scores)' : `${MONTH_NAMES[targetMonth]} ${targetYear}`;
  const scopeLabel = allTime ? 'ALL-TIME' : `${MONTH_NAMES[targetMonth].toUpperCase()} ${targetYear}`;

  return {
    allTime,
    year: targetYear,
    month: targetMonth,
    monthLabel,
    scopeLabel,
    groupLabel,
    scoringMode,
    minSets,
    scoringBadge: getScoringBadgeLabel(scoringMode),
    totalMatches: badgesSummary?.totalMatches || 0,
    totalSets: badgesSummary?.totalSets || 0,
    totalPlayers: rows.length,
    rows,
    awards,
    badgesSummary
  };
}

function buildLeaderboardTextWithAwards(chatId = null, options = {}) {
  const textBoard = formatLeaderboard(chatId, options);
  if (!textBoard || textBoard.startsWith('No matches recorded')) {
    return textBoard;
  }
  const summary = groupBadges.computeGroupBadges(chatId, {
    allTime: Boolean(options?.allTime || options?.scope === 'all'),
    now: options.now,
    year: options.year,
    month: options.month
  });
  // Filter out redundant MVP when leaderboard already shows #1 at top
  const filteredSummary = summary && Array.isArray(summary.awards)
    ? { ...summary, awards: summary.awards.filter((a) => a.id !== 'mvp') }
    : summary;
  const awardsBlock = groupBadges.formatGroupBadgesTextSummary(filteredSummary, { maxAwards: 6, includeHeader: true });
  return awardsBlock ? `${textBoard}\n\n${awardsBlock}` : textBoard;
}

function renderCircularAvatar({ profile, cx, cy, r, ringColor, bgFill = '#0f172a', strokeWidth = 2.5, clipId, fontSize = 20 }) {
  const inner = profile?.avatarDataUri
    ? `<image href="${escapeXml(profile.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#avatarGrad)"/>
       <text x="${cx}" y="${cy + Math.round(fontSize * 0.34)}" text-anchor="middle" fill="#f8fafc" font-family="Inter, Helvetica Neue, Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="800">${escapeXml(profile?.initials || '?')}</text>`;
  return {
    defs: `<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`,
    svg: `<circle cx="${cx}" cy="${cy}" r="${r + 3}" fill="${bgFill}" stroke="${ringColor}" stroke-width="${strokeWidth}"/>${inner}`
  };
}

function renderAwardAvatarPairSvg(players, x, y, accent, idx) {
  const r = 32;
  if (players.length >= 2) {
    const cx1 = x + r;
    const cx2 = x + r + 38;
    const cy = y + r;
    const c1 = renderCircularAvatar({
      profile: players[0],
      cx: cx1,
      cy,
      r,
      ringColor: accent,
      bgFill: '#0f172a',
      clipId: `aw_clip_${idx}_a`,
      fontSize: 20
    });
    const c2 = renderCircularAvatar({
      profile: players[1],
      cx: cx2,
      cy,
      r,
      ringColor: accent,
      bgFill: '#0f172a',
      clipId: `aw_clip_${idx}_b`,
      fontSize: 20
    });
    return {
      defs: `${c1.defs}${c2.defs}`,
      svg: `${c1.svg}${c2.svg}`,
      textOffsetX: 114
    };
  }
  const c = renderCircularAvatar({
    profile: players[0] || { initials: '?' },
    cx: x + r,
    cy: y + r,
    r,
    ringColor: accent,
    bgFill: 'none',
    clipId: `aw_clip_${idx}`,
    fontSize: 21
  });
  return {
    defs: c.defs,
    svg: c.svg,
    textOffsetX: 82
  };
}

/**
 * Renders the unified Leaderboard + Club Honors PNG infographic.
 */
function renderLeaderboardInfographic(data) {
  const W = 1200;
  const padX = 44;
  const innerW = W - padX * 2;
  const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';

  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const awards = Array.isArray(data?.awards) ? data.awards : [];

  const podiumRows = rows.slice(0, 3);
  const tableRows = rows.slice(3, MAX_TABLE_TOTAL_PLAYERS);
  const hiddenCount = Math.max(0, rows.length - MAX_TABLE_TOTAL_PLAYERS);

  const headerH = 148;
  const podiumCardH = podiumRows.length >= 3
    ? 250
    : (podiumRows.length === 2 ? 226 : (podiumRows.length === 1 ? 220 : 0));
  const podiumSectionH = podiumRows.length > 0 ? podiumCardH + 22 : 0;

  const tableHeaderH = 40;
  const tableRowH = 48;
  const tableOverflowH = hiddenCount > 0 ? 34 : 0;
  const tableBoxH = tableRows.length > 0 ? (tableHeaderH + tableRows.length * tableRowH + tableOverflowH + 8) : 0;
  const tableSectionH = tableRows.length > 0 ? tableBoxH + 24 : 0;

  const awardsHeadingH = awards.length > 0 ? 44 : 0;
  const awardCardH = 142;
  const awardGapX = 22;
  const awardGapY = 16;
  const awardRowCount = Math.ceil(awards.length / 2);
  const awardsGridH = awards.length > 0
    ? (awardRowCount * awardCardH + Math.max(0, awardRowCount - 1) * awardGapY)
    : 0;
  const awardsSectionH = awards.length > 0 ? (awardsHeadingH + awardsGridH + 20) : 0;

  const footerH = 52;
  const H = headerH + podiumSectionH + tableSectionH + awardsSectionH + footerH + 14;

  const clipDefs = [];
  const sectionsSvg = [];
  let curY = headerH;
  const minSets = Number.isFinite(Number(data.minSets)) ? Number(data.minSets) : 0;
  const hasUnqualified = minSets > 0 && rows.some((r) => r.qualified === false);

  // 1. Olympic Stepped Podium (2nd left, 1st center tallest, 3rd right)
  if (podiumRows.length > 0) {
    const gap = 18;
    const count = podiumRows.length;
    const baselineY = curY + podiumCardH - 4;
    const podiumConfigs = count >= 3
      ? [
          {
            rowIdx: 1, slotIdx: 0, label: '2ND PLACE', stepNum: '2',
            accent: '#cbd5e1', pillBg: 'rgba(203, 213, 225, 0.14)', border: 'rgba(148, 163, 184, 0.45)',
            cardFill: '#111b31', topOffset: 36, avatarR: 31, nameSize: 21, scoreSize: 20
          },
          {
            rowIdx: 0, slotIdx: 1, label: '1ST CHAMPION', stepNum: '1',
            accent: '#f59e0b', pillBg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.65)',
            cardFill: '#141f38', topOffset: 6, avatarR: 38, nameSize: 24, scoreSize: 23, isChamp: true
          },
          {
            rowIdx: 2, slotIdx: 2, label: '3RD PLACE', stepNum: '3',
            accent: '#fb923c', pillBg: 'rgba(251, 146, 60, 0.15)', border: 'rgba(251, 146, 60, 0.45)',
            cardFill: '#111b31', topOffset: 56, avatarR: 28, nameSize: 20, scoreSize: 19
          }
        ]
      : (count === 2
        ? [
            {
              rowIdx: 0, slotIdx: 0, label: '1ST CHAMPION', stepNum: '1',
              accent: '#f59e0b', pillBg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.65)',
              cardFill: '#141f38', topOffset: 6, avatarR: 36, nameSize: 23, scoreSize: 22, isChamp: true
            },
            {
              rowIdx: 1, slotIdx: 1, label: '2ND PLACE', stepNum: '2',
              accent: '#cbd5e1', pillBg: 'rgba(203, 213, 225, 0.14)', border: 'rgba(148, 163, 184, 0.45)',
              cardFill: '#111b31', topOffset: 30, avatarR: 32, nameSize: 21, scoreSize: 20
            }
          ]
        : [
            {
              rowIdx: 0, slotIdx: 0, label: '1ST CHAMPION', stepNum: '1',
              accent: '#f59e0b', pillBg: 'rgba(245, 158, 11, 0.18)', border: 'rgba(245, 158, 11, 0.65)',
              cardFill: '#141f38', topOffset: 6, avatarR: 36, nameSize: 24, scoreSize: 22, isChamp: true
            }
          ]);

    const slotW = count === 1 ? 560 : (innerW - gap * (count - 1)) / count;
    const startX = count === 1 ? padX + (innerW - slotW) / 2 : padX;

    for (const cfg of podiumConfigs) {
      const r = podiumRows[cfg.rowIdx];
      if (!r) continue;
      const bx = startX + cfg.slotIdx * (slotW + gap);
      const by = curY + cfg.topOffset;
      const bh = baselineY - by;
      const cx = bx + slotW / 2;
      const cy = by + (cfg.isChamp ? 88 : (cfg.rowIdx === 1 ? 80 : 73));

      const av = renderCircularAvatar({
        profile: r.profile,
        cx,
        cy,
        r: cfg.avatarR,
        ringColor: cfg.accent,
        bgFill: '#0f172a',
        strokeWidth: cfg.isChamp ? 3.2 : 2.6,
        clipId: `pod_clip_${cfg.rowIdx}`,
        fontSize: cfg.isChamp ? 24 : 20
      });
      clipDefs.push(av.defs);

      const maxNameChars = count >= 3 ? 21 : 28;
      const diffStr = r.gameDiff > 0 ? `+${r.gameDiff}` : String(r.gameDiff);
      const pillW = Math.min(160, cfg.label.length * 8.5 + 28);
      const qualTag = (minSets > 0 && r.qualified === false) ? ` • <${minSets}s` : '';
      const subLine = `${r.wins}W–${r.losses}L (${r.winPct}%) • ${formatPts(r.points)} pts • ${diffStr}g${qualTag}`;
      const nameY = cy + cfg.avatarR + (cfg.isChamp ? 30 : 25);
      const scoreY = nameY + (cfg.isChamp ? 31 : 27);
      const subY = scoreY + (cfg.isChamp ? 24 : 22);

      const crownSvg = cfg.isChamp
        ? `<g opacity="0.95">
             <path d="M ${cx - 13} ${by + 33} L ${cx - 15} ${by + 20} L ${cx - 7} ${by + 27} L ${cx} ${by + 18} L ${cx + 7} ${by + 27} L ${cx + 15} ${by + 20} L ${cx + 13} ${by + 33} Z" fill="#fbbf24"/>
             <rect x="${cx - 13}" y="${by + 35}" width="26" height="3" rx="1.5" fill="#f59e0b"/>
           </g>`
        : '';

      sectionsSvg.push(`
        <g>
          <rect x="${bx}" y="${by}" width="${slotW}" height="${bh}" rx="18" fill="${cfg.cardFill}" stroke="${cfg.border}" stroke-width="${cfg.isChamp ? 1.8 : 1.5}"/>
          ${cfg.isChamp ? `<rect x="${bx}" y="${by}" width="${slotW}" height="${bh}" rx="18" fill="url(#goldGlow)"/>` : ''}
          <path d="M ${bx + 18} ${by} L ${bx + slotW - 18} ${by}" stroke="${cfg.accent}" stroke-width="${cfg.isChamp ? 4.5 : 3.5}" stroke-linecap="round"/>
          <text x="${bx + slotW - 18}" y="${by + bh - 12}" text-anchor="end" fill="${cfg.accent}" fill-opacity="0.10" font-family="${FONT}" font-size="76" font-weight="900">${cfg.stepNum}</text>
          ${crownSvg}
          <rect x="${bx + 18}" y="${by + 16}" width="${pillW}" height="23" rx="11.5" fill="${cfg.pillBg}" stroke="${cfg.accent}" stroke-opacity="0.6" stroke-width="1"/>
          <text x="${bx + 18 + pillW / 2}" y="${by + 31.5}" text-anchor="middle" fill="${cfg.accent}" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.9">${cfg.label}</text>
          <text x="${bx + slotW - 18}" y="${by + 31.5}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="12" font-weight="600">${r.matches} match${r.matches === 1 ? '' : 'es'}</text>
          ${av.svg}
          <text x="${cx}" y="${nameY}" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="${cfg.nameSize}" font-weight="800">${escapeXml(truncateText(r.name, maxNameChars))}</text>
          <text x="${cx}" y="${scoreY}" text-anchor="middle" fill="${cfg.accent}" font-family="${FONT}" font-size="${cfg.scoreSize}" font-weight="800">${r.score.toFixed(2)} <tspan font-size="13.5" font-weight="700" fill="#cbd5e1">avg</tspan></text>
          <text x="${cx}" y="${subY}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="12.5" font-weight="600">${escapeXml(truncateText(subLine, 42))}</text>
        </g>
      `);
    }
    curY += podiumSectionH;
  }

  // 2. Ranked Table (Ranks #4+)
  if (tableRows.length > 0) {
    const colRankX = padX + 26;
    const colPlayerX = padX + 94;
    const colAvgX = padX + 540;
    const colSetsX = padX + 685;
    const colWinPctX = padX + 810;
    const colPtsX = padX + 945;
    const colDiffX = padX + innerW - 26;

    const rowsSvg = [];
    for (let i = 0; i < tableRows.length; i++) {
      const r = tableRows[i];
      const ry = curY + tableHeaderH + i * tableRowH;
      const stripeFill = i % 2 === 0 ? 'rgba(15, 23, 42, 0.45)' : 'rgba(30, 41, 59, 0.25)';

      const av = renderCircularAvatar({
        profile: r.profile,
        cx: colPlayerX + 16,
        cy: ry + tableRowH / 2,
        r: 15,
        ringColor: '#334155',
        bgFill: '#0f172a',
        strokeWidth: 1.5,
        clipId: `tbl_clip_${i}`,
        fontSize: 11
      });
      clipDefs.push(av.defs);

      const diffStr = r.gameDiff > 0 ? `+${r.gameDiff}` : String(r.gameDiff);
      const diffColor = r.gameDiff > 0 ? '#4ade80' : (r.gameDiff < 0 ? '#f87171' : '#94a3b8');
      const setsSuffix = (minSets > 0 && r.qualified === false) ? '*' : '';

      rowsSvg.push(`
        <g>
          <rect x="${padX + 2}" y="${ry}" width="${innerW - 4}" height="${tableRowH}" fill="${stripeFill}"/>
          <line x1="${padX + 16}" y1="${ry + tableRowH}" x2="${padX + innerW - 16}" y2="${ry + tableRowH}" stroke="#1e293b" stroke-width="1"/>
          <text x="${colRankX + 14}" y="${ry + 30}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="14.5" font-weight="800">#${r.rank}</text>
          ${av.svg}
          <text x="${colPlayerX + 42}" y="${ry + 30}" fill="#f8fafc" font-family="${FONT}" font-size="15.5" font-weight="700">${escapeXml(truncateText(r.name, 26))}</text>
          <text x="${colAvgX}" y="${ry + 30}" text-anchor="end" fill="#fbbf24" font-family="${FONT}" font-size="15.5" font-weight="800">${r.score.toFixed(2)}</text>
          <text x="${colSetsX}" y="${ry + 30}" text-anchor="end" fill="#e2e8f0" font-family="${FONT}" font-size="14.5" font-weight="600">${r.wins}W–${r.losses}L${setsSuffix}</text>
          <text x="${colWinPctX}" y="${ry + 30}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="14" font-weight="600">${r.winPct}%</text>
          <text x="${colPtsX}" y="${ry + 30}" text-anchor="end" fill="#cbd5e1" font-family="${FONT}" font-size="14.5" font-weight="600">${escapeXml(formatPts(r.points))}</text>
          <text x="${colDiffX}" y="${ry + 30}" text-anchor="end" fill="${diffColor}" font-family="${FONT}" font-size="14.5" font-weight="700">${escapeXml(diffStr)} (${r.gamesWon}–${r.gamesLost})</text>
        </g>
      `);
    }

    const overflowSvg = hiddenCount > 0
      ? `<text x="${padX + innerW / 2}" y="${curY + tableHeaderH + tableRows.length * tableRowH + 24}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="13" font-weight="600">+${hiddenCount} more ranked player${hiddenCount === 1 ? '' : 's'} — run !leaderboard --text for the complete list</text>`
      : '';

    sectionsSvg.push(`
      <g>
        <rect x="${padX}" y="${curY}" width="${innerW}" height="${tableBoxH}" rx="16" fill="#0f172a" stroke="#1e293b" stroke-width="1.5"/>
        <rect x="${padX}" y="${curY}" width="${innerW}" height="${tableHeaderH}" rx="16" fill="#16213a"/>
        <rect x="${padX}" y="${curY + 20}" width="${innerW}" height="20" fill="#16213a"/>
        <text x="${colRankX + 14}" y="${curY + 25}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">RANK</text>
        <text x="${colPlayerX}" y="${curY + 25}" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">PLAYER</text>
        <text x="${colAvgX}" y="${curY + 25}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">AVG</text>
        <text x="${colSetsX}" y="${curY + 25}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">SETS</text>
        <text x="${colWinPctX}" y="${curY + 25}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">WIN %</text>
        <text x="${colPtsX}" y="${curY + 25}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">PTS</text>
        <text x="${colDiffX}" y="${curY + 25}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="1">GAME DIFF</text>
        ${rowsSvg.join('\n')}
        ${overflowSvg}
      </g>
    `);

    curY += tableSectionH;
  }

  // 3. Club Superlatives & Honors Grid
  if (awards.length > 0) {
    sectionsSvg.push(`
      <g>
        <text x="${padX}" y="${curY + 22}" fill="#e2e8f0" font-family="${FONT}" font-size="17" font-weight="800" letter-spacing="0.8">CLUB SUPERLATIVES &amp; HONORS</text>
        <line x1="${padX + 295}" y1="${curY + 16}" x2="${padX + innerW}" y2="${curY + 16}" stroke="#1e293b" stroke-width="1.5"/>
      </g>
    `);
    curY += awardsHeadingH;

    const colW = (innerW - awardGapX) / 2;
    for (let i = 0; i < awards.length; i++) {
      const a = awards[i];
      const row = Math.floor(i / 2);
      const col = i % 2;
      const isLastOdd = (i === awards.length - 1) && (awards.length % 2 === 1);
      const boxW = isLastOdd ? innerW : colW;
      const boxX = padX + col * (colW + awardGapX);
      const boxY = curY + row * (awardCardH + awardGapY);

      const av = renderAwardAvatarPairSvg(a.players || [], boxX + 22, boxY + 50, a.accent, i);
      clipDefs.push(av.defs);

      const pillW = Math.min(210, a.badge.length * 9.5 + 28);
      const textX = boxX + 22 + av.textOffsetX;
      const isDual = (a.players || []).length >= 2;
      const maxNameChars = isLastOdd ? 42 : (isDual ? 22 : 25);
      const maxStatChars = isLastOdd ? 64 : (isDual ? 34 : 38);

      sectionsSvg.push(`
        <g>
          <rect x="${boxX}" y="${boxY}" width="${boxW}" height="${awardCardH}" rx="18" fill="#111b31" stroke="#1e293b" stroke-width="1.5"/>
          <path d="M ${boxX + 18} ${boxY} L ${boxX + boxW - 18} ${boxY}" stroke="${a.accent}" stroke-width="4" stroke-linecap="round"/>
          <rect x="${boxX + 20}" y="${boxY + 14}" width="${pillW}" height="23" rx="11.5" fill="${a.accent}" fill-opacity="0.16" stroke="${a.accent}" stroke-opacity="0.6" stroke-width="1"/>
          <text x="${boxX + 20 + pillW / 2}" y="${boxY + 29.5}" text-anchor="middle" fill="${a.accent}" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="1">${escapeXml(a.badge)}</text>
          <text x="${boxX + boxW - 20}" y="${boxY + 29.5}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(a.title)}</text>
          ${av.svg}
          <text x="${textX}" y="${boxY + 74}" fill="#f8fafc" font-family="${FONT}" font-size="22.5" font-weight="800">${escapeXml(truncateText(a.winnerName, maxNameChars))}</text>
          <text x="${textX}" y="${boxY + 101}" fill="${a.accent}" font-family="${FONT}" font-size="15.5" font-weight="700">${escapeXml(truncateText(a.statLine, maxStatChars))}</text>
          <text x="${textX}" y="${boxY + 124}" fill="#94a3b8" font-family="${FONT}" font-size="13" font-weight="500">${escapeXml(truncateText(a.subLine, maxStatChars + 4))}</text>
        </g>
      `);
    }
  }

  const groupTag = data.groupLabel ? `TENBOT  •  ${data.groupLabel.toUpperCase()}` : 'TENBOT CLUB STANDINGS';
  const summaryStats = `${data.totalMatches} Match${data.totalMatches === 1 ? '' : 'es'}  •  ${data.totalSets} Set${data.totalSets === 1 ? '' : 's'}  •  ${data.totalPlayers} Ranked Player${data.totalPlayers === 1 ? '' : 's'}`;
  const scopePillW = Math.max(175, Math.min(230, (data.scopeLabel || '').length * 10.5 + 36));
  const modePillW = Math.max(132, (data.scoringBadge || '').length * 9 + 28);

  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#090e1a"/>
      <stop offset="55%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#0a1628"/>
    </linearGradient>
    <linearGradient id="avatarGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#3b82f6"/>
      <stop offset="100%" stop-color="#1d4ed8"/>
    </linearGradient>
    <radialGradient id="goldGlow" cx="50%" cy="0%" r="70%">
      <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
    </radialGradient>
    ${clipDefs.join('\n')}
  </defs>

  <rect width="${W}" height="${H}" fill="url(#bgGrad)"/>
  <rect width="${W}" height="340" fill="url(#goldGlow)"/>

  <!-- Header -->
  <text x="${padX}" y="44" fill="#fbbf24" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="2.2">${escapeXml(groupTag)}</text>
  <text x="${padX}" y="86" fill="#f8fafc" font-family="${FONT}" font-size="36" font-weight="800">Leaderboard &amp; Club Honors</text>
  <text x="${padX}" y="116" fill="#94a3b8" font-family="${FONT}" font-size="15.5" font-weight="600">${escapeXml(summaryStats)}</text>

  <rect x="${W - padX - scopePillW}" y="34" width="${scopePillW}" height="36" rx="18" fill="#1e293b" stroke="#f59e0b" stroke-opacity="0.5" stroke-width="1.2"/>
  <text x="${W - padX - scopePillW / 2}" y="57" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="1.4">${escapeXml(data.scopeLabel)}</text>

  <rect x="${W - padX - modePillW}" y="80" width="${modePillW}" height="28" rx="14" fill="#0f172a" stroke="#334155" stroke-width="1"/>
  <text x="${W - padX - modePillW / 2}" y="98.5" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="700" letter-spacing="1">${escapeXml(data.scoringBadge)}</text>

  <!-- Standings + Honors -->
  ${sectionsSvg.join('\n')}

  <!-- Footer -->
  <text x="${padX}" y="${H - 20}" fill="#64748b" font-family="${FONT}" font-size="13" font-weight="600">${hasUnqualified ? `* Provisional (&lt;${minSets} sets; ≥${minSets} sets ranked first)  •  ` : ''}Use !leaderboard --all for all-time  •  !leaderboard --text for plain text  •  !stats for your player card</text>
</svg>`.trim();

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: W },
    font: {
      fontFiles: BUNDLED_FONT_FILES,
      loadSystemFonts: BUNDLED_FONT_FILES.length === 0
    }
  });
  return {
    svg,
    buffer: resvg.render().asPng()
  };
}

/**
 * Handles `!leaderboard` / `!standings` and `get_leaderboard` / `get_standings`.
 */
async function handleLeaderboardCommand({
  sock = null,
  chatId = null,
  rawArgs = '',
  allTime = false,
  textOnly = false,
  now = null,
  skipPrune = true
} = {}) {
  const parsed = parseLeaderboardArguments(rawArgs);
  const resolvedAllTime = Boolean(allTime || parsed.allTime);
  const resolvedTextOnly = Boolean(textOnly || parsed.textOnly);
  const boardChatId = resolvedAllTime ? null : (chatId && chatId.endsWith('@g.us') ? chatId : null);

  const textSummary = buildLeaderboardTextWithAwards(boardChatId, {
    allTime: resolvedAllTime,
    ...(now ? { now } : {}),
    skipPrune
  });

  if (resolvedTextOnly) {
    return { text: textSummary, textSummary };
  }

  const data = buildLeaderboardCardData(boardChatId, {
    allTime: resolvedAllTime,
    ...(now ? { now } : {}),
    skipPrune
  });

  if (!data || data.rows.length === 0) {
    return { text: textSummary, textSummary, data };
  }

  const avatarTargets = [];
  for (const r of data.rows.slice(0, MAX_TABLE_TOTAL_PLAYERS)) {
    if (r?.profile) avatarTargets.push(r.profile);
  }
  for (const award of data.awards) {
    for (const p of award.players || []) {
      if (p) avatarTargets.push(p);
    }
  }
  await fetchAvatarsForPlayers(sock, avatarTargets);

  const { buffer, svg } = renderLeaderboardInfographic(data);
  return {
    image: buffer,
    svg,
    data,
    textSummary
  };
}

module.exports = {
  parseLeaderboardArguments,
  buildLeaderboardCardData,
  buildLeaderboardTextWithAwards,
  renderLeaderboardInfographic,
  handleLeaderboardCommand
};
