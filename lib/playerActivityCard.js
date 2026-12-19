/**
 * Visual Player & Club Activity Infographic Generator (!activity)
 * --------------------------------------------------------------
 * Generates dark-navy PNG infographics via @resvg/resvg-js for `!activity`:
 *
 *  1. Group View (<= 24 tracked members, or filtered drill-down):
 *     - Multi-Channel Recency Timeline ("Cleveland Dot Plot"):
 *       Played (emerald circle), Voted (cyan diamond), Messaged (amber circle)
 *       plotted against the group's 50% / 75% / 100% inactivity threshold bands.
 *       Paginates automatically at 22 rows per page when filtered sets exceed 22.
 *
 *  2. Large Group Overview (> 24 tracked members, e.g. 100+ clubs):
 *     - 1-Page "Club Activity Health & Spotlight":
 *       4 KPI milestone tiles + proportional bar, Roster Recency Distribution histogram,
 *       Weekly Active Members trend (distinct played bars + total active line),
 *       and 2-column Spotlight (Top 8 Most Active vs Top 8 At Risk / Cooling).
 *
 *  3. Full Roster Drill-Down (`!activity --all` on > 24 members):
 *     - Paginated 48-per-page compact 3-column Roster Matrix (`{ images: [...] }`),
 *       or single page via `page=<N>`.
 *
 *  4. Single-Player View (`!activity <player>`):
 *     - Option 2: 3-Swimlane Weekly Engagement Matrix (LINEUPS / POLL VOTES / CHAT MESSAGES)
 *       + 3 Recency KPI cards (`NEXT MATCH` / `LAST PLAYED`, `LAST VOTED`, `LAST MESSAGED`)
 *       + Inactivity Runway gauge + 4 Period Summary KPI tiles.
 *
 *  5. `--text` (`-t`) flag supported across all modes for plain-text fallback output.
 */

const { Resvg } = require('@resvg/resvg-js');

const playerActivity = require('./playerActivity');
const namesStore = require('./names');
const groupsConfig = require('./groupsConfig');
const h2h = require('./h2h');
const { handlePlayerActivity } = require('./commands/player/profile');

const {
  stripInvisible,
  escapeXml,
  truncateText,
  getInitials,
  resolveH2hPlayer,
  fetchAvatarsForPlayers,
  BUNDLED_FONT_FILES,
  SELF_WORDS
} = h2h;

const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const MS_PER_WEEK = 7 * MS_PER_DAY;
const DEFAULT_PERIOD_WEEKS = 12;

const GROUP_TIMELINE_THRESHOLD = 24;
const MAX_TIMELINE_ROWS_PER_PAGE = 22;
const MAX_COMPACT_GRID_PER_PAGE = 48;
const MAX_AVATAR_FETCHES = 24;

const FILTER_SPECS = {
  active: {
    key: 'active',
    badge: 'FILTER: ACTIVE',
    title: 'Active Members — Recency Timeline',
    color: '#10b981',
    soft: '#34d399',
    bg: 'rgba(16,185,129,0.14)',
    border: 'rgba(16,185,129,0.42)'
  },
  cooling: {
    key: 'cooling',
    badge: 'FILTER: 50% COOLING',
    title: '50% Cooling Members — Recency Timeline',
    color: '#f59e0b',
    soft: '#fbbf24',
    bg: 'rgba(245,158,11,0.14)',
    border: 'rgba(245,158,11,0.42)'
  },
  atrisk: {
    key: 'atrisk',
    badge: 'FILTER: 75% AT RISK',
    title: '75% At Risk Members — Recency Timeline',
    color: '#fb923c',
    soft: '#fdba74',
    bg: 'rgba(251,146,60,0.14)',
    border: 'rgba(251,146,60,0.42)'
  },
  inactive: {
    key: 'inactive',
    badge: 'FILTER: INACTIVE',
    title: 'Inactive Members (100%+) — Recency Timeline',
    color: '#f43f5e',
    soft: '#fda4af',
    bg: 'rgba(244,63,94,0.14)',
    border: 'rgba(244,63,94,0.45)'
  }
};

function renderSvgToPng(svg, options = {}) {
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

/**
 * Strips `--text` / `-t` flags from raw command arguments cleanly.
 */
function extractTextFlag(rawArgs = '') {
  const clean = stripInvisible(rawArgs || '');
  if (!clean) return { textOnly: false, remainingText: '' };
  const tokens = clean.split(/\s+/).filter(Boolean);
  let textOnly = false;
  const kept = [];
  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (low === '--text' || low === '-t' || low === '--text-only') {
      textOnly = true;
    } else {
      kept.push(tok);
    }
  }
  return {
    textOnly,
    remainingText: kept.join(' ').trim()
  };
}

function parseFilterToken(token) {
  const low = String(token || '').trim().toLowerCase();
  if (!low) return null;
  if (low === 'active' || low === '--active' || low === 'healthy' || low === '--healthy') return 'active';
  if (low === 'cooling' || low === '--cooling' || low === '50%' || low === '--50%' || low === 'halfway' || low === '--halfway') return 'cooling';
  if (low === 'atrisk' || low === 'at-risk' || low === '--atrisk' || low === '--at-risk' || low === 'warning' || low === '--warning' || low === 'warn' || low === '75%' || low === '--75%') return 'atrisk';
  if (low === 'inactive' || low === '--inactive' || low === '100%' || low === '--100%' || low === 'cutoff') return 'inactive';
  return null;
}

/**
 * Parses `!activity` arguments into flags, drill-down filters, page number, and player target.
 */
function parseActivityArguments(rawArgs = '') {
  const { textOnly, remainingText } = extractTextFlag(rawArgs);
  if (!remainingText) {
    return {
      textOnly,
      filter: null,
      showAll: false,
      page: null,
      playerQuery: null
    };
  }

  let filter = null;
  let showAll = false;
  let page = null;
  const remaining = [];

  const tokens = remainingText.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    const low = tok.toLowerCase();

    if (low === '--all' || low === 'all' || low === '-a') {
      showAll = true;
      continue;
    }

    const eqPage = low.match(/^(?:--page|page)[=:](\d+)$/);
    if (eqPage) {
      const pNum = parseInt(eqPage[1], 10);
      if (pNum > 0) page = pNum;
      continue;
    }
    if ((low === '--page' || low === 'page') && i + 1 < tokens.length && /^\d+$/.test(tokens[i + 1])) {
      const pNum = parseInt(tokens[i + 1], 10);
      if (pNum > 0) page = pNum;
      i += 1;
      continue;
    }

    // Two-word "at risk"
    if (low === 'at' && i + 1 < tokens.length && tokens[i + 1].toLowerCase() === 'risk' && tokens.length === 2) {
      filter = 'atrisk';
      i += 1;
      continue;
    }

    const fTok = tokens.length <= 3 ? parseFilterToken(low) : (low.startsWith('--') ? parseFilterToken(low) : null);
    if (fTok && !filter) {
      filter = fTok;
      continue;
    }

    remaining.push(tok);
  }

  const playerQuery = remaining.length > 0 ? remaining.join(' ').trim() : null;
  return {
    textOnly,
    filter,
    showAll,
    page,
    playerQuery
  };
}

function formatWeeksNum(w) {
  if (!Number.isFinite(w)) return '0w';
  const rounded = Math.round(w * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}w` : `${rounded.toFixed(1)}w`;
}

function formatRelativeAge(elapsedMs, futureMs = null) {
  if (futureMs && futureMs > 0) {
    const days = Math.max(1, Math.round(futureMs / MS_PER_DAY));
    return days === 1 ? 'In 1 day' : `In ${days} days`;
  }
  if (elapsedMs === null || elapsedMs === undefined) return 'Never';
  const hours = elapsedMs / MS_PER_HOUR;
  if (hours < 2) return 'Just now';
  if (hours < 24) return `${Math.round(hours)}h ago`;
  const days = Math.round(elapsedMs / MS_PER_DAY);
  if (days === 0) return 'Today';
  if (days < 14) return `${days}d ago`;
  const weeks = Math.round((elapsedMs / MS_PER_WEEK) * 10) / 10;
  return Number.isInteger(weeks) ? `${weeks} weeks ago` : `${weeks.toFixed(1)} weeks ago`;
}

function formatCompactDuration(elapsedMs) {
  if (elapsedMs === null || elapsedMs === undefined) return 'Never';
  const days = Math.round(elapsedMs / MS_PER_DAY);
  if (days <= 0) return '0d';
  if (days < 14) return `${days}d`;
  const weeks = Math.round((elapsedMs / MS_PER_WEEK) * 10) / 10;
  return Number.isInteger(weeks) ? `${weeks}w` : `${weeks.toFixed(1)}w`;
}

function formatShortLaDate(isoOrMs) {
  if (!isoOrMs) return 'Never';
  const ms = playerActivity.toMs(isoOrMs);
  if (!ms) return 'Never';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    month: 'short',
    day: '2-digit',
    year: 'numeric'
  }).format(new Date(ms));
}

function getTierStyle(tier) {
  if (tier === 'active') {
    return {
      key: 'active',
      label: 'ACTIVE',
      color: '#10b981',
      soft: '#34d399',
      bg: '#052e22',
      pillBg: 'rgba(16,185,129,0.12)',
      border: 'rgba(16,185,129,0.45)'
    };
  }
  if (tier === 'cooling') {
    return {
      key: 'cooling',
      label: '50% COOLING',
      color: '#f59e0b',
      soft: '#fbbf24',
      bg: '#2b1904',
      pillBg: 'rgba(245,158,11,0.12)',
      border: 'rgba(245,158,11,0.45)'
    };
  }
  if (tier === 'atrisk') {
    return {
      key: 'atrisk',
      label: '75% AT RISK',
      color: '#fb923c',
      soft: '#fdba74',
      bg: '#2b1407',
      pillBg: 'rgba(251,146,60,0.12)',
      border: 'rgba(251,146,60,0.45)'
    };
  }
  return {
    key: 'inactive',
    label: 'INACTIVE',
    color: '#f43f5e',
    soft: '#fda4af',
    bg: '#2e0b16',
    pillBg: 'rgba(244,63,94,0.12)',
    border: 'rgba(244,63,94,0.45)'
  };
}

function buildAvatarProfile(record, chatId = null) {
  const displayName = record?.name || record?.id || 'Player';
  const resolvedH2h = typeof resolveH2hPlayer === 'function'
    ? resolveH2hPlayer(record?.key || record?.id || displayName, chatId)
    : null;
  if (resolvedH2h) {
    return {
      ...resolvedH2h,
      displayName: displayName || resolvedH2h.displayName,
      initials: getInitials(displayName || resolvedH2h.displayName)
    };
  }
  const jidSet = new Set();
  for (const cand of [record?.key, record?.id]) {
    if (cand && String(cand).includes('@')) jidSet.add(String(cand));
  }
  const pn = record?.key && typeof namesStore.getPnByLid === 'function' ? namesStore.getPnByLid(record.key) : null;
  if (pn) jidSet.add(pn);
  return {
    id: record?.id || record?.key || displayName,
    displayName,
    initials: getInitials(displayName),
    avatarJids: Array.from(jidSet),
    avatarDataUri: null
  };
}

function renderMiniAvatarSvg(profile, cx, cy, r, ringColor, clipId, fontSize = 11) {
  if (profile?.avatarDataUri) {
    return `
      <defs><clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath></defs>
      <circle cx="${cx}" cy="${cy}" r="${r + 1.5}" fill="none" stroke="${ringColor}" stroke-width="1.5"/>
      <image href="${escapeXml(profile.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>
    `;
  }
  const initials = escapeXml(profile?.initials || getInitials(profile?.displayName || 'P'));
  return `
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="#172033" stroke="${ringColor}" stroke-width="1.6"/>
    <text x="${cx}" y="${cy + Math.round(fontSize * 0.35)}" text-anchor="middle" fill="${ringColor}" font-family="${FONT}" font-size="${fontSize}" font-weight="800">${initials}</text>
  `;
}

function resolveTargetPlayerToken(rawQuery, chatId = null, options = {}) {
  const clean = stripInvisible(rawQuery || '');
  if (!clean) return null;

  if (SELF_WORDS && SELF_WORDS.has(clean.toLowerCase())) {
    if (options.senderJid) {
      const senderAct = playerActivity.getPlayerActivity(options.senderJid, chatId);
      if (senderAct) return options.senderJid;
    }
    if (options.sender) return options.sender;
    return options.senderJid || clean;
  }

  const mentionedJids = Array.isArray(options.mentionedJids) ? options.mentionedJids : [];
  if (clean.startsWith('@') && mentionedJids.length > 0) {
    const digits = clean.slice(1).replace(/\D/g, '');
    const matched = digits
      ? mentionedJids.find((j) => String(j).includes(digits))
      : mentionedJids[0];
    if (matched) return matched;
  }

  const direct = playerActivity.getPlayerActivity(clean, chatId);
  if (direct) return clean;

  if (typeof resolveH2hPlayer === 'function') {
    const resolved = resolveH2hPlayer(clean, chatId, {
      mentionedJids,
      sender: options.sender,
      senderJid: options.senderJid
    });
    if (resolved) {
      const cand = resolved.id || resolved.key || resolved.displayName || clean;
      if (playerActivity.getPlayerActivity(cand, chatId)) return cand;
      if (resolved.displayName && playerActivity.getPlayerActivity(resolved.displayName, chatId)) return resolved.displayName;
    }
  }

  return clean;
}

/**
 * Generates ordered ISO week keys ending at `nowMs` (oldest -> newest).
 */
function buildRecentWeekKeys(numWeeks, nowMs) {
  const keys = [];
  const seen = new Set();
  for (let w = numWeeks - 1; w >= 0; w--) {
    const ts = nowMs - w * MS_PER_WEEK;
    const wk = playerActivity.getWeekKey(ts);
    if (!seen.has(wk)) {
      seen.add(wk);
      keys.push(wk);
    }
  }
  // Ensure current week key is present at the right edge even near week boundaries
  const currWk = playerActivity.getWeekKey(nowMs);
  if (!seen.has(currWk)) {
    keys.push(currWk);
  }
  return keys.slice(-numWeeks);
}

function enrichActivityMember(act, periodWeeks, nowMs) {
  const periodMs = periodWeeks * MS_PER_WEEK;
  const halfwayMs = 0.5 * periodMs;
  const threeQuarterMs = 0.75 * periodMs;

  const playedMs = act.matchTimeMs || playerActivity.toMs(act.played) || 0;
  const votedMs = playerActivity.toMs(act.voted) || 0;
  const messagedMs = playerActivity.toMs(act.messaged) || 0;
  const isFutureMatch = playedMs > nowMs;
  const effectivePlayedMs = !isFutureMatch && playedMs > 0 ? playedMs : 0;

  const pastCandidates = [effectivePlayedMs, votedMs, messagedMs].filter((x) => x > 0);
  const pastLatestMs = pastCandidates.length > 0 ? Math.max(...pastCandidates) : 0;
  const createdMs = playerActivity.toMs(act.created) || 0;

  let elapsedMs = null;
  let neverActive = false;
  if (pastLatestMs > 0) {
    elapsedMs = Math.max(0, nowMs - pastLatestMs);
  } else if (isFutureMatch) {
    elapsedMs = 0;
  } else {
    neverActive = true;
    elapsedMs = createdMs > 0 ? Math.max(0, nowMs - createdMs) : null;
  }

  let latestChannel = act.latestType || null;
  if (pastLatestMs > 0) {
    if (effectivePlayedMs >= votedMs && effectivePlayedMs >= messagedMs) latestChannel = 'played';
    else if (votedMs >= messagedMs) latestChannel = 'voted';
    else latestChannel = 'messaged';
  }

  let tier = 'active';
  if (neverActive || act.status === 'inactive' || (elapsedMs !== null && elapsedMs >= periodMs)) {
    tier = 'inactive';
  } else if (elapsedMs >= threeQuarterMs) {
    tier = 'atrisk';
  } else if (elapsedMs >= halfwayMs) {
    tier = 'cooling';
  }

  const weeklyEntries = Object.entries(act.weekly || {});
  let totalLineups = 0;
  let totalVotes = 0;
  let totalMessages = 0;
  for (const [, c] of weeklyEntries) {
    totalLineups += Number(c?.lineups || 0);
    totalVotes += Number(c?.votes || 0);
    totalMessages += Number(c?.messages || 0);
  }

  const pctUsed = elapsedMs !== null ? Math.min(130, Math.round((elapsedMs / periodMs) * 100)) : 100;
  const futureLeadMs = isFutureMatch ? (playedMs - nowMs) : 0;

  // Compute short pill badge string matching mockup:
  // NEXT +2d / ACTIVE • 0d / 50% • 6.3w / 75% • 9.7w / INACTIVE • 12.4w / NEVER
  let badgeText = '';
  if (isFutureMatch) {
    const fDays = Math.max(1, Math.round(futureLeadMs / MS_PER_DAY));
    badgeText = `NEXT +${fDays}d`;
  } else if (neverActive) {
    badgeText = 'NEVER ACTIVE';
  } else if (tier === 'active') {
    badgeText = `ACTIVE • ${formatCompactDuration(elapsedMs)}`;
  } else if (tier === 'cooling') {
    badgeText = `50% • ${formatCompactDuration(elapsedMs)}`;
  } else if (tier === 'atrisk') {
    badgeText = `75% • ${formatCompactDuration(elapsedMs)}`;
  } else {
    badgeText = `INACTIVE • ${formatCompactDuration(elapsedMs)}`;
  }

  return {
    ...act,
    playedMs,
    effectivePlayedMs,
    votedMs,
    messagedMs,
    isFutureMatch,
    futureLeadMs,
    pastLatestMs,
    latestChannel,
    elapsedMs,
    elapsedWeeks: elapsedMs !== null ? elapsedMs / MS_PER_WEEK : null,
    neverActive,
    tier,
    tierStyle: getTierStyle(tier),
    badgeText,
    pctUsed,
    totalLineups,
    totalVotes,
    totalMessages,
    totalEngagements: totalLineups * 3 + totalVotes * 2 + totalMessages
  };
}

/**
 * Builds complete roster activity dataset for a group (or default scope).
 */
function buildGroupActivityData(chatId = null, options = {}) {
  const nowMs = options.now ? playerActivity.toMs(options.now) : Date.now();
  const periodWeeks = (chatId && typeof groupsConfig.getInactivityPeriodWeeks === 'function')
    ? groupsConfig.getInactivityPeriodWeeks(chatId)
    : DEFAULT_PERIOD_WEEKS;

  const candidateList = playerActivity.getGroupPlayerCandidates(chatId) || [];
  const allRecorded = playerActivity.getAllActivity(chatId) || [];

  const mergedMap = new Map(); // canonical lower key -> act record
  const seenNames = new Set();

  for (const act of allRecorded) {
    if (!act || playerActivity.isTenbot(act.key) || playerActivity.isTenbot(act.name)) continue;
    const k = String(act.key || act.id || act.name || '').toLowerCase();
    const n = String(act.name || '').toLowerCase();
    if (!k || mergedMap.has(k) || (n && seenNames.has(n))) continue;
    mergedMap.set(k, act);
    if (n) seenNames.add(n);
  }

  for (const cand of candidateList) {
    if (!cand || playerActivity.isTenbot(cand.id) || playerActivity.isTenbot(cand.name)) continue;
    const existing = playerActivity.getPlayerActivity(cand.id || cand.name, chatId);
    const k = String((existing?.key || cand.id || cand.name || '')).toLowerCase();
    const n = String((existing?.name || cand.name || '')).toLowerCase();
    if (!k || mergedMap.has(k) || (n && seenNames.has(n))) continue;

    mergedMap.set(k, existing || {
      id: cand.id || cand.name,
      key: cand.id || cand.name,
      name: cand.name || cand.id,
      played: null,
      matchTime: null,
      matchTimeMs: null,
      isFutureMatch: false,
      voted: null,
      messaged: null,
      latestTime: null,
      latestTimeMs: 0,
      latestType: null,
      weekly: {},
      status: 'inactive',
      warnings: { halfwaySent: false, threeQuarterSent: false, inactiveSent: false },
      created: null,
      inactiveAt: null
    });
    if (n) seenNames.add(n);
  }

  const members = Array.from(mergedMap.values()).map((act) => ({
    ...enrichActivityMember(act, periodWeeks, nowMs),
    profile: buildAvatarProfile(act, chatId)
  }));

  // Default order: upcoming matches first (nearest first), then most recently active descending, never-active last
  members.sort((a, b) => {
    if (a.isFutureMatch && !b.isFutureMatch) return -1;
    if (!a.isFutureMatch && b.isFutureMatch) return 1;
    if (a.isFutureMatch && b.isFutureMatch) return a.futureLeadMs - b.futureLeadMs;
    if (a.neverActive && !b.neverActive) return 1;
    if (!a.neverActive && b.neverActive) return -1;
    const diffTime = (b.pastLatestMs || 0) - (a.pastLatestMs || 0);
    if (diffTime !== 0) return diffTime;
    return (b.totalEngagements || 0) - (a.totalEngagements || 0);
  });

  const counts = { active: 0, cooling: 0, atrisk: 0, inactive: 0, neverActive: 0 };
  for (const m of members) {
    counts[m.tier] += 1;
    if (m.neverActive) counts.neverActive += 1;
  }

  const groupCfg = chatId && String(chatId).endsWith('@g.us')
    ? groupsConfig.getGroupConfig(chatId)
    : null;
  const groupLabel = groupCfg?.name || (chatId && !String(chatId).endsWith('@g.us') ? null : null);

  return {
    chatId,
    groupLabel: groupLabel || 'Group Roster',
    periodWeeks,
    nowMs,
    members,
    counts,
    totalCount: members.length
  };
}

/**
 * Renders Single-Player Card — Option 2: 3-Swimlane Weekly Engagement Matrix.
 */
function renderPlayerActivitySwimlaneCard({
  member,
  groupLabel = null,
  periodWeeks = DEFAULT_PERIOD_WEEKS,
  nowMs = Date.now(),
  queryCommand = '!activity'
}, options = {}) {
  const numWeeks = Math.max(8, Math.min(14, periodWeeks || DEFAULT_PERIOD_WEEKS));
  const weekKeys = buildRecentWeekKeys(numWeeks, nowMs);

  const W = 1200;
  const H = 800;
  const padX = 48;
  const innerW = W - padX * 2; // 1104

  const displayName = member.name || member.profile?.displayName || 'Player';
  const tierStyle = member.tierStyle || getTierStyle(member.tier);
  const halfW = periodWeeks * 0.5;
  const threeQuarterW = periodWeeks * 0.75;

  // Badge + Header subtext
  const badgeText = `PLAYER ACTIVITY • ${tierStyle.label}`;
  const badgeW = Math.max(200, badgeText.length * 8.2 + 34);

  const activityDesc = member.isFutureMatch
    ? `Next match in ${Math.max(1, Math.round(member.futureLeadMs / MS_PER_DAY))}d`
    : member.neverActive
      ? 'No activity recorded'
      : member.elapsedWeeks < 1
        ? `Active ${formatCompactDuration(member.elapsedMs)} ago`
        : `${member.tier === 'active' ? 'Active' : tierStyle.label} (${formatWeeksNum(member.elapsedWeeks)} ago)`;

  const subtitleParts = [];
  if (groupLabel) subtitleParts.push(groupLabel);
  subtitleParts.push(activityDesc);
  subtitleParts.push('3-Swimlane Weekly Activity Matrix');
  const subtitle = truncateText(subtitleParts.join(' • '), 85);

  // Top Metric Strip (4 cards: 3 channel recency cards + 1 Runway gauge card)
  const topY = 148;
  const topH = 98;
  const gap = 14;
  const chCardW = 224;
  const gaugeCardW = innerW - (chCardW * 3 + gap * 3); // 390

  const matchTitle = member.isFutureMatch ? 'NEXT MATCH' : 'LAST PLAYED';
  const matchColor = member.isFutureMatch ? '#34d399' : '#10b981';
  const matchDateStr = member.playedMs ? formatShortLaDate(member.playedMs) : 'Never';
  const matchRelStr = member.isFutureMatch
    ? formatRelativeAge(0, member.futureLeadMs)
    : (member.playedMs ? formatRelativeAge(Math.max(0, nowMs - member.playedMs)) : 'No matches played');

  const votedDateStr = member.votedMs ? formatShortLaDate(member.votedMs) : 'Never';
  const votedRelStr = member.votedMs ? formatRelativeAge(Math.max(0, nowMs - member.votedMs)) : 'No poll votes';

  const msgDateStr = member.messagedMs ? formatShortLaDate(member.messagedMs) : 'Never';
  const msgRelStr = member.messagedMs ? formatRelativeAge(Math.max(0, nowMs - member.messagedMs)) : 'No chat posts';

  const topCards = [
    { x: padX, title: matchTitle, val: matchDateStr, sub: matchRelStr, color: member.playedMs ? matchColor : '#64748b' },
    { x: padX + (chCardW + gap), title: 'LAST VOTED', val: votedDateStr, sub: votedRelStr, color: member.votedMs ? '#38bdf8' : '#64748b' },
    { x: padX + (chCardW + gap) * 2, title: 'LAST MESSAGED', val: msgDateStr, sub: msgRelStr, color: member.messagedMs ? '#fbbf24' : '#64748b' }
  ];

  const topChannelCardsSvg = topCards.map((c) => `
    <rect x="${c.x}" y="${topY}" width="${chCardW}" height="${topH}" rx="14" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
    <text x="${c.x + 18}" y="${topY + 26}" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.7">${escapeXml(c.title)}</text>
    <text x="${c.x + 18}" y="${topY + 57}" fill="${c.color}" font-family="${FONT}" font-size="22" font-weight="800">${escapeXml(c.val)}</text>
    <text x="${c.x + 18}" y="${topY + 80}" fill="#cbd5e1" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(c.sub)}</text>
  `).join('');

  // Runway Gauge Card (Rightmost top card)
  const gx = padX + (chCardW + gap) * 3;
  const runwayRatio = member.neverActive ? 1 : Math.min(1, Math.max(0, (member.elapsedWeeks || 0) / periodWeeks));
  const pctDisplay = member.neverActive ? 100 : Math.min(999, Math.round(((member.elapsedWeeks || 0) / periodWeeks) * 100));
  const runwayValLabel = member.neverActive
    ? `Never (Cutoff ${periodWeeks}w)`
    : `${pctDisplay}% (${formatWeeksNum(member.elapsedWeeks)} / ${periodWeeks}w)`;
  const barX = gx + 18;
  const barY = topY + 46;
  const barW = gaugeCardW - 36;
  const barH = 12;
  const seg50W = Math.round(barW * 0.5);
  const seg75W = Math.round(barW * 0.25);
  const seg100W = barW - seg50W - seg75W;
  const markerX = Math.round(barX + runwayRatio * barW);

  const gaugeSvg = `
    <rect x="${gx}" y="${topY}" width="${gaugeCardW}" height="${topH}" rx="14" fill="#141e33" stroke="${tierStyle.border}" stroke-width="1.4"/>
    <text x="${gx + 18}" y="${topY + 26}" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.7">${escapeXml(`${periodWeeks}-WEEK INACTIVITY RUNWAY`)}</text>
    <text x="${gx + gaugeCardW - 18}" y="${topY + 26}" text-anchor="end" fill="${tierStyle.soft}" font-family="${FONT}" font-size="12" font-weight="800">${escapeXml(runwayValLabel)}</text>

    <rect x="${barX}" y="${barY}" width="${seg50W}" height="${barH}" rx="6" fill="rgba(16,185,129,0.28)"/>
    <rect x="${barX + seg50W}" y="${barY}" width="${seg75W}" height="${barH}" fill="rgba(245,158,11,0.32)"/>
    <rect x="${barX + seg50W + seg75W}" y="${barY}" width="${seg100W}" height="${barH}" rx="6" fill="rgba(244,63,94,0.34)"/>
    <rect x="${barX}" y="${barY}" width="${Math.max(8, Math.round(runwayRatio * barW))}" height="${barH}" rx="6" fill="${tierStyle.color}" opacity="0.45"/>
    <circle cx="${markerX}" cy="${barY + barH / 2}" r="7.5" fill="${tierStyle.soft}" stroke="#0b1220" stroke-width="2.5"/>

    <text x="${barX}" y="${topY + 80}" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">0w</text>
    <text x="${barX + seg50W}" y="${topY + 80}" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="10.5" font-weight="800">${escapeXml(`${formatWeeksNum(halfW)} (50%)`)}</text>
    <text x="${barX + seg50W + seg75W}" y="${topY + 80}" text-anchor="middle" fill="#fb923c" font-family="${FONT}" font-size="10.5" font-weight="800">${escapeXml(`${formatWeeksNum(threeQuarterW)} (75%)`)}</text>
    <text x="${barX + barW}" y="${topY + 80}" text-anchor="end" fill="#fda4af" font-family="${FONT}" font-size="10.5" font-weight="800">${escapeXml(`${periodWeeks}w`)}</text>
  `;

  // Main Panel: 3-Swimlane Weekly Engagement Matrix
  const panelY = 264;
  const panelH = 374;
  const labelColW = 166;
  const gridLeft = padX + 24 + labelColW;
  const gridRight = W - padX - 24;
  const gridW = gridRight - gridLeft;
  const cellGap = 8;
  const cellW = Math.floor((gridW - cellGap * (weekKeys.length - 1)) / weekKeys.length);
  const actualGridW = cellW * weekKeys.length + cellGap * (weekKeys.length - 1);
  const startGridX = gridLeft + Math.floor((gridW - actualGridW) / 2);

  const weeklyMap = member.weekly || {};
  const countsByWeek = weekKeys.map((wk) => {
    const c = weeklyMap[wk] || {};
    return {
      weekKey: wk,
      shortWeek: wk.split('-')[1] || wk,
      lineups: Number(c.lineups || 0),
      votes: Number(c.votes || 0),
      messages: Number(c.messages || 0)
    };
  });

  const windowLineups = countsByWeek.reduce((s, r) => s + r.lineups, 0);
  const windowVotes = countsByWeek.reduce((s, r) => s + r.votes, 0);
  const windowMessages = countsByWeek.reduce((s, r) => s + r.messages, 0);

  const maxLineups = Math.max(1, ...countsByWeek.map((r) => r.lineups));
  const maxVotes = Math.max(1, ...countsByWeek.map((r) => r.votes));
  const maxMessages = Math.max(1, ...countsByWeek.map((r) => r.messages));

  const firstWkShort = countsByWeek[0]?.shortWeek || 'W1';
  const lastWkShort = countsByWeek[countsByWeek.length - 1]?.shortWeek || 'W12';

  const weekHeadersSvg = countsByWeek.map((col, idx) => {
    const cx = startGridX + idx * (cellW + cellGap) + cellW / 2;
    const isLatest = idx === countsByWeek.length - 1;
    return `<text x="${cx}" y="${panelY + 66}" text-anchor="middle" fill="${isLatest ? '#38bdf8' : '#94a3b8'}" font-family="${FONT}" font-size="12" font-weight="${isLatest ? '800' : '700'}">${escapeXml(col.shortWeek)}</text>`;
  }).join('');

  const lanes = [
    {
      label: 'PLAYED (MATCHES)',
      total: windowLineups,
      max: maxLineups,
      field: 'lineups',
      fillLow: '#052e22',
      fillHigh: '#065f46',
      stroke: '#10b981',
      textColor: '#6ee7b7'
    },
    {
      label: 'POLL VOTES',
      total: windowVotes,
      max: maxVotes,
      field: 'votes',
      fillLow: '#0c2c44',
      fillHigh: '#075985',
      stroke: '#38bdf8',
      textColor: '#7dd3fc'
    },
    {
      label: 'CHAT MESSAGES',
      total: windowMessages,
      max: maxMessages,
      field: 'messages',
      fillLow: '#361b05',
      fillHigh: '#78350f',
      stroke: '#f59e0b',
      textColor: '#fde68a'
    }
  ];

  const rowH = 74;
  const rowGap = 14;
  const firstRowY = panelY + 84;

  const lanesSvg = lanes.map((lane, rIdx) => {
    const ry = firstRowY + rIdx * (rowH + rowGap);
    const leftBlock = `
      <text x="${padX + 24}" y="${ry + 32}" fill="#f1f5f9" font-family="${FONT}" font-size="13.5" font-weight="800" letter-spacing="0.4">${escapeXml(lane.label)}</text>
      <text x="${padX + 24}" y="${ry + 52}" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="700">Total: ${lane.total}</text>
    `;

    const cells = countsByWeek.map((col, cIdx) => {
      const val = col[lane.field];
      const cx = startGridX + cIdx * (cellW + cellGap);
      if (val <= 0) {
        return `
          <rect x="${cx}" y="${ry}" width="${cellW}" height="${rowH}" rx="10" fill="#101829" stroke="#1e293b" stroke-width="1"/>
          <text x="${cx + cellW / 2}" y="${ry + rowH / 2 + 5}" text-anchor="middle" fill="#334155" font-family="${FONT}" font-size="16" font-weight="700">—</text>
        `;
      }
      const ratio = val / lane.max;
      const fill = ratio >= 0.65 ? lane.fillHigh : lane.fillLow;
      return `
        <rect x="${cx}" y="${ry}" width="${cellW}" height="${rowH}" rx="10" fill="${fill}" stroke="${lane.stroke}" stroke-width="1.5"/>
        <text x="${cx + cellW / 2}" y="${ry + rowH / 2 + 7}" text-anchor="middle" fill="${lane.textColor}" font-family="${FONT}" font-size="21" font-weight="800">${val}</text>
      `;
    }).join('');

    return leftBlock + cells;
  }).join('');

  // Bottom 4 Summary KPI Cards
  const botY = 656;
  const botH = 88;
  const botW = Math.floor((innerW - gap * 3) / 4);

  const lastPlayedWeek = [...countsByWeek].reverse().find((w) => w.lineups > 0)?.shortWeek;
  const playConvPct = windowVotes > 0 ? Math.min(100, Math.round((windowLineups / windowVotes) * 100)) : null;

  let milestoneHeadline = 'On Track';
  let milestoneSub = `${formatWeeksNum(Math.max(0, halfW - (member.elapsedWeeks || 0)))} until 50% check`;
  if (member.neverActive) {
    milestoneHeadline = 'Inactive (Never)';
    milestoneSub = 'No recorded activity';
  } else if (member.tier === 'inactive') {
    milestoneHeadline = '100%+ Inactive';
    milestoneSub = `Past ${periodWeeks}w group cutoff`;
  } else if (member.tier === 'atrisk') {
    milestoneHeadline = '75% At Risk';
    milestoneSub = `${formatWeeksNum(Math.max(0, periodWeeks - member.elapsedWeeks))} until cutoff`;
  } else if (member.tier === 'cooling') {
    milestoneHeadline = '50% Cooling';
    milestoneSub = `${formatWeeksNum(Math.max(0, threeQuarterW - member.elapsedWeeks))} until 75% alert`;
  } else if ((member.elapsedWeeks || 0) >= halfW * 0.65) {
    milestoneHeadline = 'Approaching 50%';
    milestoneSub = `${formatWeeksNum(Math.max(0, halfW - (member.elapsedWeeks || 0)))} until 50% nudge`;
  }

  const botCards = [
    {
      title: `${numWeeks}-WK PLAYED`,
      val: `${windowLineups} ${windowLineups === 1 ? 'Match' : 'Matches'}`,
      sub: lastPlayedWeek ? `Last played ${lastPlayedWeek}` : (member.isFutureMatch ? 'Upcoming lineup set' : 'No matches in window'),
      color: '#10b981'
    },
    {
      title: `${numWeeks}-WK POLL VOTES`,
      val: `${windowVotes} ${windowVotes === 1 ? 'Vote' : 'Votes'}`,
      sub: playConvPct !== null ? `${playConvPct}% play conversion` : 'No votes in window',
      color: '#38bdf8'
    },
    {
      title: `${numWeeks}-WK MESSAGES`,
      val: `${windowMessages} ${windowMessages === 1 ? 'Message' : 'Messages'}`,
      sub: member.messagedMs ? `Last chat ${formatCompactDuration(Math.max(0, nowMs - member.messagedMs))} ago` : 'No chat in window',
      color: '#f59e0b'
    },
    {
      title: 'INACTIVITY MILESTONE',
      val: milestoneHeadline,
      sub: milestoneSub,
      color: tierStyle.soft
    }
  ];

  const botCardsSvg = botCards.map((c, idx) => {
    const bx = padX + idx * (botW + gap);
    return `
      <rect x="${bx}" y="${botY}" width="${botW}" height="${botH}" rx="14" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
      <text x="${bx + 18}" y="${botY + 25}" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.6">${escapeXml(c.title)}</text>
      <text x="${bx + 18}" y="${botY + 55}" fill="${c.color}" font-family="${FONT}" font-size="22" font-weight="800">${escapeXml(c.val)}</text>
      <text x="${bx + 18}" y="${botY + 75}" fill="#94a3b8" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(truncateText(c.sub, 30))}</text>
    `;
  }).join('');

  const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgActPlayer" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0a101d"/>
      <stop offset="100%" stop-color="#111a2e"/>
    </linearGradient>
    <clipPath id="clipPlayerAct"><circle cx="82" cy="82" r="34"/></clipPath>
  </defs>
  <rect width="${W}" height="${H}" rx="28" fill="url(#bgActPlayer)"/>

  ${member.profile?.avatarDataUri
    ? `<circle cx="82" cy="82" r="36.5" fill="none" stroke="${tierStyle.color}" stroke-width="3"/>
       <image href="${escapeXml(member.profile.avatarDataUri)}" x="48" y="48" width="68" height="68" clip-path="url(#clipPlayerAct)" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="82" cy="82" r="34" fill="#172033" stroke="${tierStyle.color}" stroke-width="3.2"/>
       <text x="82" y="92" text-anchor="middle" fill="${tierStyle.soft}" font-family="${FONT}" font-size="24" font-weight="800">${escapeXml(member.profile?.initials || getInitials(displayName))}</text>`
  }

  <rect x="136" y="34" width="${badgeW}" height="24" rx="12" fill="${tierStyle.pillBg}" stroke="${tierStyle.border}" stroke-width="1"/>
  <text x="${136 + badgeW / 2}" y="50" text-anchor="middle" fill="${tierStyle.soft}" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="0.8">${escapeXml(badgeText)}</text>

  <text x="136" y="94" fill="#f8fafc" font-family="${FONT}" font-size="34" font-weight="800">${escapeXml(truncateText(displayName, 36))}</text>
  <text x="136" y="122" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(subtitle)}</text>

  ${topChannelCardsSvg}
  ${gaugeSvg}

  <rect x="${padX}" y="${panelY}" width="${innerW}" height="${panelH}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${padX + 24}" y="${panelY + 34}" fill="#e2e8f0" font-family="${FONT}" font-size="15.5" font-weight="800" letter-spacing="0.5">${escapeXml(`3-SWIMLANE WEEKLY ENGAGEMENT (${firstWkShort} – ${lastWkShort})`)}</text>
  <text x="${W - padX - 24}" y="${panelY + 34}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="700">Visualizes tapering across all 3 channels simultaneously</text>

  ${weekHeadersSvg}
  ${lanesSvg}

  ${botCardsSvg}

  <text x="${padX + 4}" y="${H - 22}" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">Swimlanes track weekly lineups played, poll votes, and chat messages (${numWeeks}w rolling window)</text>
  <text x="${W - padX - 4}" y="${H - 22}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 42)} • --text for text view`)}</text>
</svg>`;

  return renderSvgToPng(svg, options);
}

/**
 * Renders Group / Filtered Multi-Channel Recency Timeline Card (single page slice).
 */
function renderGroupActivityTimelinePage({
  pageMembers,
  allCounts,
  totalRosterCount,
  filteredTotalCount,
  groupLabel,
  periodWeeks,
  nowMs,
  filterKey = null,
  pageIndex = 1,
  totalPages = 1,
  queryCommand = '!activity'
}, options = {}) {
  const rows = pageMembers.length;
  const W = 1200;
  const padX = 48;
  const innerW = W - padX * 2;
  const rowH = 44;
  const headerH = 266;
  const panelHeaderH = 78;
  const footerBlockH = 92;
  const panelH = panelHeaderH + Math.max(1, rows) * rowH + 22;
  const H = headerH + panelH + footerBlockH;

  const filterSpec = filterKey ? FILTER_SPECS[filterKey] : null;
  const halfW = periodWeeks * 0.5;
  const threeQuarterW = periodWeeks * 0.75;

  const badgeText = filterSpec
    ? `${filterSpec.badge}${totalPages > 1 ? ` • PAGE ${pageIndex}/${totalPages}` : ''}`
    : `GROUP ACTIVITY • RECENCY TIMELINE${totalPages > 1 ? ` • PAGE ${pageIndex}/${totalPages}` : ''}`;
  const badgeW = Math.max(210, badgeText.length * 7.8 + 34);
  const badgeColor = filterSpec ? filterSpec.soft : '#34d399';
  const badgeBg = filterSpec ? filterSpec.bg : 'rgba(16,185,129,0.14)';
  const badgeBorder = filterSpec ? filterSpec.border : 'rgba(16,185,129,0.40)';

  const titleText = filterSpec
    ? `${filterSpec.title}${totalPages > 1 ? ` (Page ${pageIndex}/${totalPages})` : ''}`
    : `Multi-Channel Recency Timeline${totalPages > 1 ? ` (Page ${pageIndex}/${totalPages})` : ''}`;

  const subScope = filterSpec
    ? `Showing ${filteredTotalCount} of ${totalRosterCount} Members`
    : `${totalRosterCount} Tracked Member${totalRosterCount === 1 ? '' : 's'}`;
  const subtitle = truncateText(
    `${groupLabel} • ${subScope} • Recency of Played, Voted & Messaged vs ${periodWeeks}-Week Cutoff`,
    92
  );

  // 4 KPI cards across top
  const kpiY = 148;
  const kpiH = 96;
  const kpiGap = 14;
  const kpiW = Math.floor((innerW - kpiGap * 3) / 4);

  const safeDenom = Math.max(1, totalRosterCount);
  const kpis = [
    {
      key: 'active',
      title: `ACTIVE (< ${formatWeeksNum(halfW)})`,
      count: allCounts.active,
      sub: `${Math.round((allCounts.active / safeDenom) * 100)}% of tracked roster`,
      color: '#10b981',
      activeBorder: 'rgba(16,185,129,0.75)'
    },
    {
      key: 'cooling',
      title: `50% COOLING (${formatWeeksNum(halfW)}–${formatWeeksNum(threeQuarterW)})`,
      count: allCounts.cooling,
      sub: 'Approaching warning',
      color: '#f59e0b',
      activeBorder: 'rgba(245,158,11,0.75)'
    },
    {
      key: 'atrisk',
      title: `75% AT RISK (${formatWeeksNum(threeQuarterW)}–${periodWeeks}w)`,
      count: allCounts.atrisk,
      sub: 'Needs participation nudge',
      color: '#fb923c',
      activeBorder: 'rgba(251,146,60,0.75)'
    },
    {
      key: 'inactive',
      title: `INACTIVE (${periodWeeks}w+)`,
      count: allCounts.inactive,
      sub: allCounts.neverActive > 0 ? `Past cutoff (${allCounts.neverActive} never)` : 'Past cutoff threshold',
      color: '#f43f5e',
      activeBorder: 'rgba(244,63,94,0.75)'
    }
  ];

  const kpiSvg = kpis.map((k, idx) => {
    const x = padX + idx * (kpiW + kpiGap);
    const isFocused = filterKey === k.key;
    const stroke = isFocused ? k.activeBorder : 'rgba(148,163,184,0.18)';
    const sw = isFocused ? 2 : 1.2;
    return `
      <rect x="${x}" y="${kpiY}" width="${kpiW}" height="${kpiH}" rx="16" fill="#141e33" stroke="${stroke}" stroke-width="${sw}"/>
      <text x="${x + 18}" y="${kpiY + 26}" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.5">${escapeXml(k.title)}</text>
      <text x="${x + 18}" y="${kpiY + 62}" fill="${k.color}" font-family="${FONT}" font-size="28" font-weight="800">${k.count}</text>
      <text x="${x + 68}" y="${kpiY + 60}" fill="#94a3b8" font-family="${FONT}" font-size="12.5" font-weight="600">${escapeXml(truncateText(k.sub, 25))}</text>
    `;
  }).join('');

  // Plot geometry inside timeline panel
  const panelY = headerH;
  const plotLeft = padX + 196; // 244
  const plotRight = W - padX - 256; // 896
  const plotW = plotRight - plotLeft; // 652

  // Axis scale: 0 = max(14w, periodWeeks * 1.15) on left edge, TODAY at 96% of plotW, NEXT +5d headroom at 100%
  const maxAxisWeeks = Math.max(periodWeeks + 2, Math.round(periodWeeks * 1.16));
  const todayRatio = 0.95;
  const todayX = Math.round(plotLeft + plotW * todayRatio);

  const timeMsToX = (ms) => {
    if (!ms || ms <= 0) return null;
    if (ms > nowMs) {
      const leadDays = Math.min(7, (ms - nowMs) / MS_PER_DAY);
      return Math.round(todayX + (leadDays / 7) * (plotRight - todayX));
    }
    const ageWeeks = Math.min(maxAxisWeeks, Math.max(0, (nowMs - ms) / MS_PER_WEEK));
    const fracFromLeft = 1 - ageWeeks / maxAxisWeeks;
    return Math.round(plotLeft + fracFromLeft * (todayX - plotLeft));
  };

  const xCutoff = timeMsToX(nowMs - periodWeeks * MS_PER_WEEK);
  const x75 = timeMsToX(nowMs - threeQuarterW * MS_PER_WEEK);
  const x50 = timeMsToX(nowMs - halfW * MS_PER_WEEK);
  const xQuarter = timeMsToX(nowMs - Math.max(1, Math.round(periodWeeks * 0.25)) * MS_PER_WEEK);

  const gridTop = panelY + panelHeaderH;
  const gridBottom = panelY + panelHeaderH + rows * rowH;

  // Zone background shading
  const zoneShadingSvg = `
    <rect x="${plotLeft}" y="${gridTop}" width="${Math.max(4, xCutoff - plotLeft)}" height="${gridBottom - gridTop}" fill="rgba(244,63,94,0.08)"/>
    <rect x="${xCutoff}" y="${gridTop}" width="${Math.max(4, x75 - xCutoff)}" height="${gridBottom - gridTop}" fill="rgba(251,146,60,0.07)"/>
    <rect x="${x75}" y="${gridTop}" width="${Math.max(4, x50 - x75)}" height="${gridBottom - gridTop}" fill="rgba(245,158,11,0.06)"/>
    <rect x="${x50}" y="${gridTop}" width="${Math.max(4, plotRight - x50)}" height="${gridBottom - gridTop}" fill="rgba(16,185,129,0.05)"/>
  `;

  const gridLinesSvg = `
    <line x1="${xCutoff}" y1="${gridTop - 6}" x2="${xCutoff}" y2="${gridBottom}" stroke="#f43f5e" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="4 4"/>
    <text x="${xCutoff}" y="${gridTop - 12}" text-anchor="middle" fill="#fda4af" font-family="${FONT}" font-size="11" font-weight="800">${escapeXml(`${periodWeeks}w (100%)`)}</text>

    <line x1="${x75}" y1="${gridTop - 6}" x2="${x75}" y2="${gridBottom}" stroke="#fb923c" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="4 4"/>
    <text x="${x75}" y="${gridTop - 12}" text-anchor="middle" fill="#fdba74" font-family="${FONT}" font-size="11" font-weight="800">${escapeXml(`${formatWeeksNum(threeQuarterW)} (75%)`)}</text>

    <line x1="${x50}" y1="${gridTop - 6}" x2="${x50}" y2="${gridBottom}" stroke="#f59e0b" stroke-opacity="0.45" stroke-width="1.2" stroke-dasharray="4 4"/>
    <text x="${x50}" y="${gridTop - 12}" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="11" font-weight="800">${escapeXml(`${formatWeeksNum(halfW)} (50%)`)}</text>

    <line x1="${xQuarter}" y1="${gridTop - 6}" x2="${xQuarter}" y2="${gridBottom}" stroke="#64748b" stroke-opacity="0.3" stroke-width="1" stroke-dasharray="3 4"/>
    <text x="${xQuarter}" y="${gridTop - 12}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="11" font-weight="700">${escapeXml(`${Math.max(1, Math.round(periodWeeks * 0.25))}w ago`)}</text>

    <line x1="${todayX}" y1="${gridTop - 6}" x2="${todayX}" y2="${gridBottom}" stroke="#38bdf8" stroke-opacity="0.65" stroke-width="1.6"/>
    <text x="${todayX}" y="${gridTop - 12}" text-anchor="middle" fill="#38bdf8" font-family="${FONT}" font-size="11" font-weight="800">TODAY</text>
  `;

  const rowsSvg = pageMembers.map((m, idx) => {
    const ry = gridTop + idx * rowH;
    const cy = ry + rowH / 2;
    const rowBg = idx % 2 === 0 ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.01)';
    const ts = m.tierStyle;

    const xPlayed = timeMsToX(m.playedMs);
    const xVoted = timeMsToX(m.votedMs);
    const xMsg = timeMsToX(m.messagedMs);
    const dotXs = [xPlayed, xVoted, xMsg].filter((x) => x !== null);

    let spanSvg = '';
    if (dotXs.length >= 2) {
      const minX = Math.min(...dotXs);
      const maxX = Math.max(...dotXs);
      if (maxX - minX > 4) {
        spanSvg = `<line x1="${minX}" y1="${cy}" x2="${maxX}" y2="${cy}" stroke="#475569" stroke-width="2.4" stroke-linecap="round"/>`;
      }
    }

    // Channel markers: Amber Message circle, Cyan Vote diamond, Emerald Played circle (hollow dashed if never played while active)
    const msgDot = xMsg !== null
      ? `<circle cx="${xMsg}" cy="${cy}" r="6" fill="#f59e0b" stroke="#0f172a" stroke-width="1.5"/>`
      : '';
    const voteDot = xVoted !== null
      ? `<polygon points="${xVoted},${cy - 7} ${xVoted + 7},${cy} ${xVoted},${cy + 7} ${xVoted - 7},${cy}" fill="#38bdf8" stroke="#0f172a" stroke-width="1.4"/>`
      : '';
    const playDot = xPlayed !== null
      ? `<circle cx="${xPlayed}" cy="${cy}" r="7" fill="#10b981" stroke="#0f172a" stroke-width="1.6"/>`
      : (dotXs.length > 0
        ? `<circle cx="${plotLeft + 10}" cy="${cy}" r="5.5" fill="none" stroke="#475569" stroke-width="1.4" stroke-dasharray="2 2"/>`
        : `<text x="${Math.round((plotLeft + plotRight) / 2)}" y="${cy + 4}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="600">No play, vote, or message recorded</text>`);

    const pillW = 124;
    const pillX = plotRight + 14;
    const pvmSummary = `${m.totalLineups}L • ${m.totalVotes}V • ${m.totalMessages}M`;

    return `
      <rect x="${padX + 18}" y="${ry + 3}" width="${innerW - 36}" height="${rowH - 6}" rx="9" fill="${rowBg}"/>
      ${renderMiniAvatarSvg(m.profile, padX + 42, cy, 13, ts.color, `clipRow_${pageIndex}_${idx}`, 10)}
      <text x="${padX + 64}" y="${cy + 4.5}" fill="#f1f5f9" font-family="${FONT}" font-size="13.5" font-weight="700">${escapeXml(truncateText(m.name, 20))}</text>

      ${spanSvg}
      ${msgDot}
      ${voteDot}
      ${playDot}

      <rect x="${pillX}" y="${cy - 12}" width="${pillW}" height="24" rx="12" fill="${ts.pillBg}" stroke="${ts.border}" stroke-width="1"/>
      <text x="${pillX + pillW / 2}" y="${cy + 4}" text-anchor="middle" fill="${ts.soft}" font-family="${FONT}" font-size="11" font-weight="800">${escapeXml(m.badgeText)}</text>

      <text x="${W - padX - 24}" y="${cy + 4}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="11.5" font-weight="600">${escapeXml(pvmSummary)}</text>
    `;
  }).join('');

  const legendY = panelY + panelH + 14;
  const legendH = 54;

  const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgActGroup" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0a101d"/>
      <stop offset="100%" stop-color="#111a2e"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="28" fill="url(#bgActGroup)"/>

  <rect x="${padX}" y="34" width="${badgeW}" height="24" rx="12" fill="${badgeBg}" stroke="${badgeBorder}" stroke-width="1"/>
  <text x="${padX + badgeW / 2}" y="50" text-anchor="middle" fill="${badgeColor}" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="0.8">${escapeXml(badgeText)}</text>

  <text x="${padX}" y="94" fill="#f8fafc" font-family="${FONT}" font-size="33" font-weight="800">${escapeXml(truncateText(titleText, 56))}</text>
  <text x="${padX}" y="122" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(subtitle)}</text>

  ${kpiSvg}

  <rect x="${padX}" y="${panelY}" width="${innerW}" height="${panelH}" rx="20" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.4"/>
  <text x="${padX + 24}" y="${panelY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="15" font-weight="800" letter-spacing="0.6">RECENCY &amp; INACTIVITY RUNWAY</text>
  <text x="${W - padX - 24}" y="${panelY + 32}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">Right = More Recent • Left = Older • Dotted Lines = Warning Milestones</text>

  ${zoneShadingSvg}
  ${gridLinesSvg}
  ${rowsSvg}

  <rect x="${padX}" y="${legendY}" width="${innerW}" height="${legendH}" rx="14" fill="#141e33" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
  <circle cx="${padX + 28}" cy="${legendY + 27}" r="6.5" fill="#10b981"/>
  <text x="${padX + 43}" y="${legendY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="12.5" font-weight="700">Played (Lineup)</text>

  <polygon points="${padX + 185},${legendY + 20} ${padX + 192},${legendY + 27} ${padX + 185},${legendY + 34} ${padX + 178},${legendY + 27}" fill="#38bdf8"/>
  <text x="${padX + 200}" y="${legendY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="12.5" font-weight="700">Voted (Poll)</text>

  <circle cx="${padX + 315}" cy="${legendY + 27}" r="6.5" fill="#f59e0b"/>
  <text x="${padX + 330}" y="${legendY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="12.5" font-weight="700">Messaged (Chat)</text>

  <text x="${W - padX - 20}" y="${legendY + 31}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 38)} • !activity <player> or --text`)}</text>
</svg>`;

  return renderSvgToPng(svg, options);
}

/**
 * Renders 1-Page "Club Activity Health & Spotlight" Overview Card for Large Groups (> 24 members).
 */
function renderGroupHealthOverviewCard({
  data,
  queryCommand = '!activity'
}, options = {}) {
  const { members, counts, totalCount, groupLabel, periodWeeks, nowMs } = data;
  const W = 1200;
  const H = 980;
  const padX = 48;
  const innerW = W - padX * 2; // 1104

  const halfW = periodWeeks * 0.5;
  const threeQuarterW = periodWeeks * 0.75;

  const badgeText = `GROUP ACTIVITY • ${totalCount} MEMBERS`;
  const badgeW = Math.max(210, badgeText.length * 8 + 34);
  const subtitle = truncateText(
    `${groupLabel} • ${totalCount} Tracked Members • ${periodWeeks}-Week Inactivity Thresholds (50% = ${formatWeeksNum(halfW)} • 75% = ${formatWeeksNum(threeQuarterW)})`,
    96
  );

  // 4 KPI Cards
  const kpiY = 146;
  const kpiH = 92;
  const kpiGap = 14;
  const kpiW = Math.floor((innerW - kpiGap * 3) / 4);
  const safeTotal = Math.max(1, totalCount);

  const kpis = [
    {
      title: `ACTIVE (< ${formatWeeksNum(halfW)})`,
      count: counts.active,
      pct: Math.round((counts.active / safeTotal) * 100),
      sub: `${Math.round((counts.active / safeTotal) * 100)}% of ${totalCount} members`,
      color: '#10b981',
      border: 'rgba(16,185,129,0.35)'
    },
    {
      title: `50% COOLING (${formatWeeksNum(halfW)}–${formatWeeksNum(threeQuarterW)})`,
      count: counts.cooling,
      pct: Math.round((counts.cooling / safeTotal) * 100),
      sub: `${Math.round((counts.cooling / safeTotal) * 100)}% • Approaching warn`,
      color: '#f59e0b',
      border: 'rgba(245,158,11,0.35)'
    },
    {
      title: `75% AT RISK (${formatWeeksNum(threeQuarterW)}–${periodWeeks}w)`,
      count: counts.atrisk,
      pct: Math.round((counts.atrisk / safeTotal) * 100),
      sub: `${Math.round((counts.atrisk / safeTotal) * 100)}% • Nudge zone`,
      color: '#fb923c',
      border: 'rgba(251,146,60,0.35)'
    },
    {
      title: `INACTIVE (${periodWeeks}w+)`,
      count: counts.inactive,
      pct: Math.round((counts.inactive / safeTotal) * 100),
      sub: counts.neverActive > 0
        ? `${Math.round((counts.inactive / safeTotal) * 100)}% • Cutoff (${counts.neverActive} never)`
        : `${Math.round((counts.inactive / safeTotal) * 100)}% • Past cutoff`,
      color: '#f43f5e',
      border: 'rgba(244,63,94,0.38)'
    }
  ];

  const kpiSvg = kpis.map((k, idx) => {
    const x = padX + idx * (kpiW + kpiGap);
    return `
      <rect x="${x}" y="${kpiY}" width="${kpiW}" height="${kpiH}" rx="15" fill="#141e33" stroke="${k.border}" stroke-width="1.3"/>
      <text x="${x + 18}" y="${kpiY + 26}" fill="#94a3b8" font-family="${FONT}" font-size="11" font-weight="800" letter-spacing="0.5">${escapeXml(k.title)}</text>
      <text x="${x + 18}" y="${kpiY + 62}" fill="${k.color}" font-family="${FONT}" font-size="30" font-weight="800">${k.count}</text>
      <text x="${x + (k.count >= 100 ? 86 : k.count >= 10 ? 68 : 50)}" y="${kpiY + 60}" fill="#cbd5e1" font-family="${FONT}" font-size="12.5" font-weight="600">${escapeXml(truncateText(k.sub, 26))}</text>
    `;
  }).join('');

  // Proportional Health Strip Bar
  const propY = 248;
  const propH = 8;
  const wA = counts.active > 0 ? Math.max(8, Math.round((counts.active / safeTotal) * innerW)) : 0;
  const wC = counts.cooling > 0 ? Math.max(8, Math.round((counts.cooling / safeTotal) * innerW)) : 0;
  const wR = counts.atrisk > 0 ? Math.max(8, Math.round((counts.atrisk / safeTotal) * innerW)) : 0;
  const wI = Math.max(0, innerW - wA - wC - wR);

  let curX = padX;
  const propParts = [];
  if (wA > 0) { propParts.push(`<rect x="${curX}" y="${propY}" width="${wA}" height="${propH}" rx="4" fill="#10b981"/>`); curX += wA; }
  if (wC > 0) { propParts.push(`<rect x="${curX}" y="${propY}" width="${wC}" height="${propH}" rx="4" fill="#f59e0b"/>`); curX += wC; }
  if (wR > 0) { propParts.push(`<rect x="${curX}" y="${propY}" width="${wR}" height="${propH}" rx="4" fill="#fb923c"/>`); curX += wR; }
  if (wI > 0) { propParts.push(`<rect x="${curX}" y="${propY}" width="${wI}" height="${propH}" rx="4" fill="#f43f5e"/>`); }

  // Middle Row: 2 Analytical Charts
  const midY = 274;
  const midH = 244;
  const colGap = 20;
  const halfCardW = (innerW - colGap) / 2; // 542

  // Left Chart: Recency Distribution Histogram (7 buckets scaled relative to periodWeeks)
  const w1End = Math.max(1, Math.round(periodWeeks * 0.1)); // ~1w
  const w2End = Math.max(2, Math.round(periodWeeks * 0.25)); // ~3w
  const buckets = [
    { label: `0–${w1End}w`, color: '#10b981', match: (m) => !m.neverActive && (m.elapsedWeeks || 0) <= w1End },
    { label: `${w1End}–${w2End}w`, color: '#10b981', match: (m) => !m.neverActive && (m.elapsedWeeks || 0) > w1End && (m.elapsedWeeks || 0) <= w2End },
    { label: `${w2End}–${formatWeeksNum(halfW)}`, color: '#38bdf8', match: (m) => !m.neverActive && (m.elapsedWeeks || 0) > w2End && (m.elapsedWeeks || 0) < halfW },
    { label: `${formatWeeksNum(halfW)}–${formatWeeksNum(threeQuarterW)}`, color: '#f59e0b', match: (m) => !m.neverActive && (m.elapsedWeeks || 0) >= halfW && (m.elapsedWeeks || 0) < threeQuarterW },
    { label: `${formatWeeksNum(threeQuarterW)}–${periodWeeks}w`, color: '#fb923c', match: (m) => !m.neverActive && (m.elapsedWeeks || 0) >= threeQuarterW && (m.elapsedWeeks || 0) < periodWeeks },
    { label: `${periodWeeks}w+`, color: '#f43f5e', match: (m) => !m.neverActive && (m.elapsedWeeks || 0) >= periodWeeks },
    { label: 'Never', color: '#64748b', match: (m) => m.neverActive }
  ];
  const bucketCounts = buckets.map((b) => ({
    ...b,
    count: members.filter(b.match).length
  }));
  const maxBucket = Math.max(4, ...bucketCounts.map((b) => b.count));

  const chartLBaseY = midY + 206;
  const chartLTopY = midY + 72;
  const chartLH = chartLBaseY - chartLTopY;
  const barSlotW = (halfCardW - 76) / bucketCounts.length;
  const histBarW = 36;

  const histGridYMid = chartLTopY + chartLH / 2;
  const histBarsSvg = bucketCounts.map((b, i) => {
    const cx = padX + 54 + i * barSlotW + barSlotW / 2;
    const h = b.count > 0 ? Math.max(8, Math.round((b.count / maxBucket) * chartLH)) : 3;
    const by = chartLBaseY - h;
    return `
      <rect x="${Math.round(cx - histBarW / 2)}" y="${by}" width="${histBarW}" height="${h}" rx="7" fill="${b.color}" fill-opacity="${b.count > 0 ? 0.9 : 0.25}"/>
      ${b.count > 0 ? `<text x="${Math.round(cx)}" y="${by - 7}" text-anchor="middle" fill="${b.color}" font-family="${FONT}" font-size="12" font-weight="800">${b.count}</text>` : ''}
      <text x="${Math.round(cx)}" y="${chartLBaseY + 18}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="10.5" font-weight="700">${escapeXml(b.label)}</text>
    `;
  }).join('');

  // Right Chart: Weekly Active Members (Last 10 Weeks)
  const rightCardX = padX + halfCardW + colGap;
  const trendWeekKeys = buildRecentWeekKeys(10, nowMs);
  const weeklyTrendStats = trendWeekKeys.map((wk) => {
    let playedUsers = 0;
    let anyUsers = 0;
    for (const m of members) {
      const wObj = m.weekly?.[wk];
      if (!wObj) continue;
      const l = Number(wObj.lineups || 0);
      const v = Number(wObj.votes || 0);
      const msg = Number(wObj.messages || 0);
      if (l > 0) playedUsers += 1;
      if (l > 0 || v > 0 || msg > 0) anyUsers += 1;
    }
    return {
      wk,
      shortWk: wk.split('-')[1] || wk,
      playedUsers,
      anyUsers
    };
  });

  const maxWeeklyActive = Math.max(4, ...weeklyTrendStats.map((s) => s.anyUsers), ...weeklyTrendStats.map((s) => s.playedUsers));
  const wChartLeft = rightCardX + 54;
  const wChartRight = rightCardX + halfCardW - 22;
  const wSlotW = (wChartRight - wChartLeft) / weeklyTrendStats.length;
  const wBarW = 22;

  const polyPts = weeklyTrendStats.map((s, i) => {
    const cx = wChartLeft + i * wSlotW + wSlotW / 2;
    const cy = chartLBaseY - Math.round((s.anyUsers / maxWeeklyActive) * chartLH);
    return { cx, cy, ...s };
  });

  const weeklySvg = `
    ${polyPts.map((pt, i) => {
      const bh = pt.playedUsers > 0 ? Math.max(6, Math.round((pt.playedUsers / maxWeeklyActive) * chartLH)) : 3;
      const by = chartLBaseY - bh;
      const isLast = i === polyPts.length - 1;
      return `
        <rect x="${Math.round(pt.cx - wBarW / 2)}" y="${by}" width="${wBarW}" height="${bh}" rx="6" fill="#10b981" fill-opacity="${pt.playedUsers > 0 ? 0.88 : 0.2}"/>
        <text x="${Math.round(pt.cx)}" y="${chartLBaseY + 18}" text-anchor="middle" fill="${isLast ? '#38bdf8' : '#94a3b8'}" font-family="${FONT}" font-size="11" font-weight="${isLast ? '800' : '700'}">${escapeXml(pt.shortWk)}</text>
      `;
    }).join('')}
    <polyline points="${polyPts.map((p) => `${p.cx.toFixed(1)},${p.cy.toFixed(1)}`).join(' ')}" fill="none" stroke="#38bdf8" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    ${polyPts.map((pt) => `
      <circle cx="${pt.cx.toFixed(1)}" cy="${pt.cy.toFixed(1)}" r="4.5" fill="#38bdf8" stroke="#0f172a" stroke-width="1.5"/>
      ${pt.anyUsers > 0 ? `<text x="${pt.cx.toFixed(1)}" y="${(pt.cy - 9).toFixed(1)}" text-anchor="middle" fill="#cbd5e1" font-family="${FONT}" font-size="11" font-weight="800">${pt.anyUsers}</text>` : ''}
    `).join('')}
  `;

  // Bottom Row: 2 Spotlight Panels (Top 8 Active vs Top 8 At Risk / Cooling)
  const spotY = 536;
  const spotH = 388;

  const activeList = members.filter((m) => m.tier === 'active');
  const activeTop8 = activeList.slice(0, 8);
  const moreActive = Math.max(0, activeList.length - activeTop8.length);

  // Urgent spotlight: prioritize 75% atrisk, then newly inactive (not never-active if possible, else all inactive), then 50% cooling
  const riskCandidates = members.filter((m) => m.tier === 'atrisk' || m.tier === 'inactive' || m.tier === 'cooling');
  riskCandidates.sort((a, b) => {
    const rankWeight = (m) => {
      if (m.tier === 'atrisk') return 0; // imminent churn
      if (m.tier === 'inactive' && !m.neverActive) return 1; // recently crossed cutoff
      if (m.tier === 'cooling') return 2;
      return 3; // never active
    };
    const wDiff = rankWeight(a) - rankWeight(b);
    if (wDiff !== 0) return wDiff;
    // Within tier: longest elapsed first (closest to or deepest past cutoff)
    return (b.elapsedMs || 0) - (a.elapsedMs || 0);
  });
  const riskTop8 = riskCandidates.slice(0, 8);
  const moreRisk = Math.max(0, riskCandidates.length - riskTop8.length);

  const spotRowH = 36;
  const spotStartY = spotY + 56;

  const activeRowsSvg = activeTop8.length > 0
    ? activeTop8.map((m, i) => {
      const ry = spotStartY + i * spotRowH;
      const cy = ry + 16;
      const ts = m.tierStyle;
      const rightPill = m.isFutureMatch
        ? `NEXT +${Math.max(1, Math.round(m.futureLeadMs / MS_PER_DAY))}d`
        : `${formatCompactDuration(m.elapsedMs)} ago`;
      const countsTxt = `${m.totalLineups}P • ${m.totalVotes}V • ${m.totalMessages}M`;

      return `
        <rect x="${padX + 16}" y="${ry}" width="${halfCardW - 32}" height="32" rx="8" fill="${i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.015)'}"/>
        <text x="${padX + 26}" y="${cy + 4}" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="800">#${i + 1}</text>
        ${renderMiniAvatarSvg(m.profile, padX + 58, cy, 11, ts.color, `clipSpotA_${i}`, 9)}
        <text x="${padX + 76}" y="${cy + 4}" fill="#f1f5f9" font-family="${FONT}" font-size="13" font-weight="700">${escapeXml(truncateText(m.name, 20))}</text>
        <text x="${padX + halfCardW - 110}" y="${cy + 4}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="11.5" font-weight="600">${escapeXml(countsTxt)}</text>
        <rect x="${padX + halfCardW - 96}" y="${ry + 5}" width="72" height="22" rx="11" fill="${ts.pillBg}" stroke="${ts.border}" stroke-width="1"/>
        <text x="${padX + halfCardW - 60}" y="${cy + 4}" text-anchor="middle" fill="${ts.soft}" font-family="${FONT}" font-size="10.5" font-weight="800">${escapeXml(rightPill)}</text>
      `;
    }).join('')
    : `<text x="${padX + halfCardW / 2}" y="${spotY + 185}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="13.5" font-weight="600">No active members in current window</text>`;

  const riskRowsSvg = riskTop8.length > 0
    ? riskTop8.map((m, i) => {
      const ry = spotStartY + i * spotRowH;
      const cy = ry + 16;
      const ts = m.tierStyle;
      const chWord = m.latestChannel === 'played' ? 'Played' : (m.latestChannel === 'voted' ? 'Voted' : (m.latestChannel === 'messaged' ? 'Messaged' : null));
      const lastInfo = m.neverActive
        ? 'Never active'
        : `Last: ${chWord || 'Active'} ${formatCompactDuration(m.elapsedMs)} ago`;

      return `
        <rect x="${rightCardX + 16}" y="${ry}" width="${halfCardW - 32}" height="32" rx="8" fill="${i % 2 === 0 ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.015)'}"/>
        ${renderMiniAvatarSvg(m.profile, rightCardX + 34, cy, 11, ts.color, `clipSpotR_${i}`, 9)}
        <text x="${rightCardX + 52}" y="${cy + 4}" fill="#f1f5f9" font-family="${FONT}" font-size="13" font-weight="700">${escapeXml(truncateText(m.name, 19))}</text>
        <text x="${rightCardX + halfCardW - 140}" y="${cy + 4}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="11.5" font-weight="600">${escapeXml(truncateText(lastInfo, 24))}</text>
        <rect x="${rightCardX + halfCardW - 128}" y="${ry + 5}" width="104" height="22" rx="11" fill="${ts.pillBg}" stroke="${ts.border}" stroke-width="1"/>
        <text x="${rightCardX + halfCardW - 76}" y="${cy + 4}" text-anchor="middle" fill="${ts.soft}" font-family="${FONT}" font-size="10.5" font-weight="800">${escapeXml(m.badgeText)}</text>
      `;
    }).join('')
    : `<text x="${rightCardX + halfCardW / 2}" y="${spotY + 185}" text-anchor="middle" fill="#34d399" font-family="${FONT}" font-size="14" font-weight="700">All ${totalCount} members are currently active!</text>`;

  const firstTrendWk = trendWeekKeys[0]?.split('-')[1] || 'W1';
  const lastTrendWk = trendWeekKeys[trendWeekKeys.length - 1]?.split('-')[1] || 'W10';

  const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgHealth" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0a101d"/>
      <stop offset="100%" stop-color="#111a2e"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="28" fill="url(#bgHealth)"/>

  <rect x="${padX}" y="34" width="${badgeW}" height="24" rx="12" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.40)" stroke-width="1"/>
  <text x="${padX + badgeW / 2}" y="50" text-anchor="middle" fill="#7dd3fc" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="0.8">${escapeXml(badgeText)}</text>

  <text x="${padX}" y="94" fill="#f8fafc" font-family="${FONT}" font-size="33" font-weight="800">Club Activity Health &amp; Spotlight</text>
  <text x="${padX}" y="122" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(subtitle)}</text>

  ${kpiSvg}
  ${propParts.join('')}

  <!-- Left Chart: Recency Distribution -->
  <rect x="${padX}" y="${midY}" width="${halfCardW}" height="${midH}" rx="18" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.3"/>
  <text x="${padX + 22}" y="${midY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="14.5" font-weight="800" letter-spacing="0.5">ROSTER RECENCY DISTRIBUTION</text>
  <text x="${padX + halfCardW - 22}" y="${midY + 32}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">Members by last activity</text>
  <line x1="${padX + 46}" y1="${chartLBaseY}" x2="${padX + halfCardW - 22}" y2="${chartLBaseY}" stroke="#334155" stroke-width="1"/>
  <line x1="${padX + 46}" y1="${histGridYMid}" x2="${padX + halfCardW - 22}" y2="${histGridYMid}" stroke="#1e293b" stroke-width="1"/>
  <line x1="${padX + 46}" y1="${chartLTopY}" x2="${padX + halfCardW - 22}" y2="${chartLTopY}" stroke="#1e293b" stroke-width="1"/>
  <text x="${padX + 38}" y="${chartLBaseY + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">0</text>
  <text x="${padX + 38}" y="${histGridYMid + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">${Math.round(maxBucket / 2)}</text>
  <text x="${padX + 38}" y="${chartLTopY + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">${maxBucket}</text>
  ${histBarsSvg}

  <!-- Right Chart: Weekly Active Members -->
  <rect x="${rightCardX}" y="${midY}" width="${halfCardW}" height="${midH}" rx="18" fill="#141e33" stroke="rgba(148,163,184,0.18)" stroke-width="1.3"/>
  <text x="${rightCardX + 22}" y="${midY + 32}" fill="#e2e8f0" font-family="${FONT}" font-size="14.5" font-weight="800" letter-spacing="0.5">${escapeXml(`WEEKLY ACTIVE MEMBERS (${firstTrendWk}–${lastTrendWk})`)}</text>
  <text x="${rightCardX + halfCardW - 22}" y="${midY + 32}" text-anchor="end" fill="#38bdf8" font-family="${FONT}" font-size="12" font-weight="700">Bars = Played • Line = Any Activity</text>
  <line x1="${rightCardX + 46}" y1="${chartLBaseY}" x2="${rightCardX + halfCardW - 22}" y2="${chartLBaseY}" stroke="#334155" stroke-width="1"/>
  <line x1="${rightCardX + 46}" y1="${histGridYMid}" x2="${rightCardX + halfCardW - 22}" y2="${histGridYMid}" stroke="#1e293b" stroke-width="1"/>
  <line x1="${rightCardX + 46}" y1="${chartLTopY}" x2="${rightCardX + halfCardW - 22}" y2="${chartLTopY}" stroke="#1e293b" stroke-width="1"/>
  <text x="${rightCardX + 38}" y="${chartLBaseY + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">0</text>
  <text x="${rightCardX + 38}" y="${histGridYMid + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">${Math.round(maxWeeklyActive / 2)}</text>
  <text x="${rightCardX + 38}" y="${chartLTopY + 4}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="10.5" font-weight="700">${maxWeeklyActive}</text>
  ${weeklySvg}

  <!-- Spotlight Left: Most Active -->
  <rect x="${padX}" y="${spotY}" width="${halfCardW}" height="${spotH}" rx="18" fill="#141e33" stroke="rgba(16,185,129,0.28)" stroke-width="1.3"/>
  <text x="${padX + 22}" y="${spotY + 32}" fill="#34d399" font-family="${FONT}" font-size="14.5" font-weight="800" letter-spacing="0.5">MOST ACTIVE SPOTLIGHT (TOP 8)</text>
  <text x="${padX + halfCardW - 22}" y="${spotY + 32}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(`${periodWeeks}-Wk P / V / M`)}</text>
  ${activeRowsSvg}
  <text x="${padX + 22}" y="${spotY + spotH - 18}" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="600">${escapeXml(moreActive > 0 ? `+ ${moreActive} more active members • Run !activity active for full list` : `All ${activeList.length} active members shown`)}</text>

  <!-- Spotlight Right: At Risk & Cooling -->
  <rect x="${rightCardX}" y="${spotY}" width="${halfCardW}" height="${spotH}" rx="18" fill="#141e33" stroke="rgba(251,146,60,0.32)" stroke-width="1.3"/>
  <text x="${rightCardX + 22}" y="${spotY + 32}" fill="#fbbf24" font-family="${FONT}" font-size="14.5" font-weight="800" letter-spacing="0.5">AT RISK &amp; COOLING SPOTLIGHT</text>
  <text x="${rightCardX + halfCardW - 22}" y="${spotY + 32}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">Closest to / past cutoff</text>
  ${riskRowsSvg}
  <text x="${rightCardX + 22}" y="${spotY + spotH - 18}" fill="#64748b" font-family="${FONT}" font-size="11.5" font-weight="600">${escapeXml(moreRisk > 0 ? `+ ${moreRisk} more cooling/inactive • Run !activity atrisk or !inactive` : `Showing all ${riskCandidates.length} cooling/inactive members`)}</text>

  <!-- Footer -->
  <text x="${padX + 4}" y="${H - 22}" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">Drill-downs: !activity active | cooling | atrisk | inactive | &lt;player&gt; • Use !activity --all for 48/page grid</text>
  <text x="${W - padX - 4}" y="${H - 22}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 32)} • --text for text`)}</text>
</svg>`;

  return renderSvgToPng(svg, options);
}

/**
 * Renders Paginated 48-Per-Page 3-Column Roster Matrix (`!activity --all` on large groups > 24).
 */
function renderGroupCompactGridPage({
  pageMembers,
  allCounts,
  totalRosterCount,
  groupLabel,
  periodWeeks,
  pageIndex = 1,
  totalPages = 1,
  startRank = 1,
  queryCommand = '!activity --all'
}, options = {}) {
  const cols = 3;
  const numRows = Math.max(1, Math.ceil(pageMembers.length / cols));
  const W = 1200;
  const padX = 48;
  const innerW = W - padX * 2;
  const colGap = 14;
  const cardW = Math.floor((innerW - colGap * (cols - 1)) / cols); // 358
  const cardH = 44;
  const cardGapY = 10;

  const gridTop = 204;
  const gridBottom = gridTop + numRows * (cardH + cardGapY);
  const H = gridBottom + 54;

  const badgeText = `GROUP ACTIVITY • FULL ROSTER (PAGE ${pageIndex}/${totalPages})`;
  const badgeW = Math.max(250, badgeText.length * 7.8 + 34);
  const subtitle = truncateText(
    `${groupLabel} • Showing ${startRank}–${startRank + pageMembers.length - 1} of ${totalRosterCount} Members • ${periodWeeks}w Cutoff`,
    90
  );

  // Summary strip
  const chipY = 144;
  const chips = [
    { label: `Active: ${allCounts.active}`, color: '#34d399', bg: 'rgba(16,185,129,0.12)', border: 'rgba(16,185,129,0.35)' },
    { label: `Cooling (50%): ${allCounts.cooling}`, color: '#fbbf24', bg: 'rgba(245,158,11,0.12)', border: 'rgba(245,158,11,0.35)' },
    { label: `At Risk (75%): ${allCounts.atrisk}`, color: '#fdba74', bg: 'rgba(251,146,60,0.12)', border: 'rgba(251,146,60,0.35)' },
    { label: `Inactive (100%+): ${allCounts.inactive}`, color: '#fda4af', bg: 'rgba(244,63,94,0.12)', border: 'rgba(244,63,94,0.35)' }
  ];
  const chipW = Math.floor((innerW - 12 * 3) / 4);
  const chipsSvg = chips.map((c, idx) => {
    const cx = padX + idx * (chipW + 12);
    return `
      <rect x="${cx}" y="${chipY}" width="${chipW}" height="36" rx="10" fill="${c.bg}" stroke="${c.border}" stroke-width="1"/>
      <text x="${cx + chipW / 2}" y="${chipY + 23}" text-anchor="middle" fill="${c.color}" font-family="${FONT}" font-size="13" font-weight="800">${escapeXml(c.label)}</text>
    `;
  }).join('');

  const cardsSvg = pageMembers.map((m, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = padX + col * (cardW + colGap);
    const y = gridTop + row * (cardH + cardGapY);
    const cy = y + cardH / 2;
    const ts = m.tierStyle;
    const rankNum = startRank + idx;

    return `
      <rect x="${x}" y="${y}" width="${cardW}" height="${cardH}" rx="10" fill="#141e33" stroke="rgba(148,163,184,0.16)" stroke-width="1"/>
      <rect x="${x}" y="${y + 6}" width="4" height="${cardH - 12}" rx="2" fill="${ts.color}"/>
      <text x="${x + 14}" y="${cy + 4}" fill="#64748b" font-family="${FONT}" font-size="11" font-weight="800">#${rankNum}</text>
      <circle cx="${x + 54}" cy="${cy}" r="11" fill="#172033" stroke="${ts.color}" stroke-width="1.4"/>
      <text x="${x + 54}" y="${cy + 3.5}" text-anchor="middle" fill="${ts.soft}" font-family="${FONT}" font-size="9" font-weight="800">${escapeXml(m.profile?.initials || getInitials(m.name))}</text>
      <text x="${x + 72}" y="${cy + 4}" fill="#f1f5f9" font-family="${FONT}" font-size="12.5" font-weight="700">${escapeXml(truncateText(m.name, 16))}</text>
      <rect x="${x + cardW - 106}" y="${cy - 10}" width="96" height="20" rx="10" fill="${ts.pillBg}" stroke="${ts.border}" stroke-width="0.9"/>
      <text x="${x + cardW - 58}" y="${cy + 3.5}" text-anchor="middle" fill="${ts.soft}" font-family="${FONT}" font-size="10" font-weight="800">${escapeXml(m.badgeText)}</text>
    `;
  }).join('');

  const svg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgActGrid" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0a101d"/>
      <stop offset="100%" stop-color="#111a2e"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="28" fill="url(#bgActGrid)"/>

  <rect x="${padX}" y="32" width="${badgeW}" height="24" rx="12" fill="rgba(56,189,248,0.14)" stroke="rgba(56,189,248,0.40)" stroke-width="1"/>
  <text x="${padX + badgeW / 2}" y="48" text-anchor="middle" fill="#7dd3fc" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="0.8">${escapeXml(badgeText)}</text>

  <text x="${padX}" y="92" fill="#f8fafc" font-family="${FONT}" font-size="32" font-weight="800">Full Club Activity Roster</text>
  <text x="${padX}" y="120" fill="#94a3b8" font-family="${FONT}" font-size="15.5" font-weight="600">${escapeXml(subtitle)}</text>

  ${chipsSvg}
  ${cardsSvg}

  <text x="${padX + 4}" y="${H - 18}" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">Tip: !activity &lt;player&gt; for 3-swimlane history • !activity active|cooling|atrisk|inactive for filtered timeline</text>
  <text x="${W - padX - 4}" y="${H - 18}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">${escapeXml(`Tenbot • ${truncateText(queryCommand, 32)} • --text for text`)}</text>
</svg>`;

  return renderSvgToPng(svg, options);
}

function formatFilteredActivityText(members, data, filterKey) {
  const filterSpec = FILTER_SPECS[filterKey];
  const header = filterSpec
    ? `📊 *${filterSpec.title}* (${members.length} of ${data.totalCount} members • ${data.periodWeeks}w cutoff):`
    : '📊 *Player Activity Log:*';

  const lines = [header];
  for (const m of members) {
    const playedLabel = m.isFutureMatch ? 'Next Match' : 'Played';
    const latestStr = m.latestTime
      ? `${playerActivity.formatActivityDate(m.latestTime)} (${m.latestType ? m.latestType.charAt(0).toUpperCase() + m.latestType.slice(1) : 'Active'})`
      : 'Never';
    const playedStr = m.played ? playerActivity.formatActivityDate(m.played) : '-';
    const votedStr = m.voted ? playerActivity.formatActivityDate(m.voted) : '-';
    const msgStr = m.messaged ? playerActivity.formatActivityDate(m.messaged) : '-';
    lines.push(`• *${m.name}* [${m.badgeText}]: ${latestStr}\n  └ ${playedLabel}: ${playedStr} | Voted: ${votedStr} | Messaged: ${msgStr}`);
  }
  return lines.join('\n');
}

function formatGroupActivitySummaryText(data) {
  const { totalCount, counts, periodWeeks, groupLabel } = data;
  return `📊 ${groupLabel}: ${totalCount} tracked members (${counts.active} active, ${counts.cooling} cooling 50%, ${counts.atrisk} at risk 75%, ${counts.inactive} inactive ${periodWeeks}w+).`;
}

function formatSinglePlayerSummaryText(member, periodWeeks) {
  return `📊 ${member.name}: ${member.badgeText} (${member.totalLineups}L / ${member.totalVotes}V / ${member.totalMessages}M over ${periodWeeks}w).`;
}

/**
 * Main entry point for `!activity` / `get_player_activity`.
 * Returns `{ image, svg, textSummary }`, `{ images, svgs, textSummary }`, or `{ text, textSummary }` (when `--text`).
 */
async function handleActivityCommand({
  sock = null,
  chatId = null,
  senderJid = null,
  sender = null,
  rawArgs = '',
  mentionedJids = [],
  filter = null,
  showAll = false,
  page = null,
  textOnly = false,
  now = null
} = {}, options = {}) {
  const parsed = parseActivityArguments(rawArgs);
  const useText = Boolean(textOnly || parsed.textOnly);
  const effectiveFilter = filter ? parseFilterToken(filter) : parsed.filter;
  const effectiveShowAll = Boolean(showAll || parsed.showAll);
  const effectivePage = page || parsed.page || null;
  const nowMs = now ? playerActivity.toMs(now) : Date.now();

  // 1. Single-Player Lookup (`!activity <player>` or `!activity me`)
  if (parsed.playerQuery) {
    const resolvedToken = resolveTargetPlayerToken(parsed.playerQuery, chatId, {
      senderJid,
      sender,
      mentionedJids
    });

    if (useText) {
      const textOut = await handlePlayerActivity(sock, chatId, sender, resolvedToken || parsed.playerQuery);
      return {
        mode: 'text',
        text: textOut,
        textSummary: textOut
      };
    }

    const act = playerActivity.getPlayerActivity(resolvedToken || parsed.playerQuery, chatId);
    if (!act || (!act.played && !act.voted && !act.messaged && !act.created)) {
      const errText = `⚠️ No activity on record for "${parsed.playerQuery}".`;
      return {
        mode: 'error',
        error: errText,
        text: errText,
        textSummary: errText
      };
    }

    const periodWeeks = (chatId && typeof groupsConfig.getInactivityPeriodWeeks === 'function')
      ? groupsConfig.getInactivityPeriodWeeks(chatId)
      : DEFAULT_PERIOD_WEEKS;
    const member = {
      ...enrichActivityMember(act, periodWeeks, nowMs),
      profile: buildAvatarProfile(act, chatId)
    };

    await fetchAvatarsForPlayers(sock, [member.profile]);

    const groupCfg = chatId && String(chatId).endsWith('@g.us')
      ? groupsConfig.getGroupConfig(chatId)
      : null;
    const groupLabel = groupCfg?.name || null;
    const { buffer, svg } = renderPlayerActivitySwimlaneCard({
      member,
      groupLabel,
      periodWeeks,
      nowMs,
      queryCommand: `!activity ${member.name}`
    }, options);

    const plainText = await handlePlayerActivity(sock, chatId, sender, resolvedToken || parsed.playerQuery);
    return {
      mode: 'player',
      image: buffer,
      svg,
      member,
      text: plainText,
      textSummary: formatSinglePlayerSummaryText(member, periodWeeks)
    };
  }

  // 2. Group-wide `--text` without filter
  if (useText && !effectiveFilter) {
    const textOut = await handlePlayerActivity(sock, chatId, sender, null);
    return {
      mode: 'text',
      text: textOut,
      textSummary: textOut
    };
  }

  // 3. Build full group dataset
  const data = buildGroupActivityData(chatId, { now: nowMs });
  if (data.totalCount === 0) {
    const emptyMsg = '📊 No player activity recorded yet.';
    return {
      mode: 'empty',
      text: emptyMsg,
      textSummary: emptyMsg
    };
  }

  // 4. Filtered Drill-Down (`!activity active | cooling | atrisk | inactive`)
  if (effectiveFilter) {
    let subset = data.members.filter((m) => m.tier === effectiveFilter);
    if (effectiveFilter === 'cooling' || effectiveFilter === 'atrisk' || effectiveFilter === 'inactive') {
      // Most urgent / longest silent first (neverActive at top for inactive, or longest elapsed first)
      subset = [...subset].sort((a, b) => {
        if (a.neverActive && !b.neverActive) return -1;
        if (!a.neverActive && b.neverActive) return 1;
        return (b.elapsedMs || 0) - (a.elapsedMs || 0);
      });
    }

    if (subset.length === 0) {
      const noneMsg = `✅ No *${FILTER_SPECS[effectiveFilter]?.label || effectiveFilter}* members found across ${data.totalCount} tracked member(s).`;
      return {
        mode: 'empty',
        text: noneMsg,
        textSummary: noneMsg
      };
    }

    if (useText) {
      const textOut = formatFilteredActivityText(subset, data, effectiveFilter);
      return {
        mode: 'text',
        text: textOut,
        textSummary: textOut
      };
    }

    const totalPages = Math.max(1, Math.ceil(subset.length / MAX_TIMELINE_ROWS_PER_PAGE));
    const pageNums = effectivePage
      ? [Math.min(Math.max(1, effectivePage), totalPages)]
      : Array.from({ length: totalPages }, (_, i) => i + 1);

    // Fetch avatars only when single page / <= 24 targets
    if (subset.length <= MAX_AVATAR_FETCHES) {
      await fetchAvatarsForPlayers(sock, subset.map((m) => m.profile));
    }

    const images = [];
    const svgs = [];
    for (const pNum of pageNums) {
      const startIdx = (pNum - 1) * MAX_TIMELINE_ROWS_PER_PAGE;
      const slice = subset.slice(startIdx, startIdx + MAX_TIMELINE_ROWS_PER_PAGE);
      const rendered = renderGroupActivityTimelinePage({
        pageMembers: slice,
        allCounts: data.counts,
        totalRosterCount: data.totalCount,
        filteredTotalCount: subset.length,
        groupLabel: data.groupLabel,
        periodWeeks: data.periodWeeks,
        nowMs: data.nowMs,
        filterKey: effectiveFilter,
        pageIndex: pNum,
        totalPages,
        queryCommand: `!activity ${effectiveFilter}`
      }, options);
      images.push(rendered.buffer);
      svgs.push(rendered.svg);
    }

    const summary = `📊 ${data.groupLabel} (${FILTER_SPECS[effectiveFilter]?.title || effectiveFilter}): ${subset.length} member(s).`;
    return images.length > 1
      ? { mode: 'group_filtered', filter: effectiveFilter, images, svgs, data, textSummary: summary }
      : { mode: 'group_filtered', filter: effectiveFilter, image: images[0], svg: svgs[0], data, textSummary: summary };
  }

  // 5. Large Group (> 24 members)
  if (data.totalCount > GROUP_TIMELINE_THRESHOLD) {
    if (effectiveShowAll || effectivePage) {
      const totalPages = Math.max(1, Math.ceil(data.members.length / MAX_COMPACT_GRID_PER_PAGE));
      const pageNums = effectivePage
        ? [Math.min(Math.max(1, effectivePage), totalPages)]
        : Array.from({ length: totalPages }, (_, i) => i + 1);

      const images = [];
      const svgs = [];
      for (const pNum of pageNums) {
        const startIdx = (pNum - 1) * MAX_COMPACT_GRID_PER_PAGE;
        const slice = data.members.slice(startIdx, startIdx + MAX_COMPACT_GRID_PER_PAGE);
        const rendered = renderGroupCompactGridPage({
          pageMembers: slice,
          allCounts: data.counts,
          totalRosterCount: data.totalCount,
          groupLabel: data.groupLabel,
          periodWeeks: data.periodWeeks,
          pageIndex: pNum,
          totalPages,
          startRank: startIdx + 1,
          queryCommand: '!activity --all'
        }, options);
        images.push(rendered.buffer);
        svgs.push(rendered.svg);
      }

      const summary = formatGroupActivitySummaryText(data);
      return images.length > 1
        ? { mode: 'group_all_grid', images, svgs, data, textSummary: summary }
        : { mode: 'group_all_grid', image: images[0], svg: svgs[0], data, textSummary: summary };
    }

    // Default Large-Group 1-Page "Club Activity Health & Spotlight"
    // Fetch avatars ONLY for top spotlight candidates (max 16)
    const activeSpot = data.members.filter((m) => m.tier === 'active').slice(0, 8);
    const riskSpot = data.members
      .filter((m) => m.tier === 'atrisk' || m.tier === 'inactive' || m.tier === 'cooling')
      .slice(0, 8);
    const spotlightProfiles = Array.from(
      new Map([...activeSpot, ...riskSpot].map((m) => [m.profile.id, m.profile])).values()
    ).slice(0, MAX_AVATAR_FETCHES);
    const spotlightProxies = spotlightProfiles.map((p) => ({
      target: p,
      avatarJids: Array.isArray(p.avatarJids) ? p.avatarJids.slice(0, 1) : []
    }));
    await fetchAvatarsForPlayers(sock, spotlightProxies);
    for (const sp of spotlightProxies) {
      sp.target.avatarDataUri = sp.avatarDataUri || null;
    }

    const { buffer, svg } = renderGroupHealthOverviewCard({
      data,
      queryCommand: '!activity'
    }, options);
    const summary = formatGroupActivitySummaryText(data);
    return {
      mode: 'group_health',
      image: buffer,
      svg,
      data,
      textSummary: summary
    };
  }

  // 6. Small / Normal Group (<= 24 members): Multi-Channel Recency Timeline
  await fetchAvatarsForPlayers(sock, data.members.map((m) => m.profile));
  const rendered = renderGroupActivityTimelinePage({
    pageMembers: data.members,
    allCounts: data.counts,
    totalRosterCount: data.totalCount,
    filteredTotalCount: data.totalCount,
    groupLabel: data.groupLabel,
    periodWeeks: data.periodWeeks,
    nowMs: data.nowMs,
    filterKey: null,
    pageIndex: 1,
    totalPages: 1,
    queryCommand: '!activity'
  }, options);

  return {
    mode: 'group_timeline',
    image: rendered.buffer,
    svg: rendered.svg,
    data,
    textSummary: formatGroupActivitySummaryText(data)
  };
}

module.exports = {
  extractTextFlag,
  parseFilterToken,
  parseActivityArguments,
  resolveTargetPlayerToken,
  buildGroupActivityData,
  buildRecentWeekKeys,
  renderPlayerActivitySwimlaneCard,
  renderGroupActivityTimelinePage,
  renderGroupHealthOverviewCard,
  renderGroupCompactGridPage,
  handleActivityCommand,
  GROUP_TIMELINE_THRESHOLD,
  MAX_TIMELINE_ROWS_PER_PAGE,
  MAX_COMPACT_GRID_PER_PAGE,
  FILTER_SPECS
};
