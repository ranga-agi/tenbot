/**
 * Matchups & Ball Duty Infographic Generator
 * -------------------------------------------
 * Renders generated singles and doubles matchup schedules into a dark-slate PNG
 * infographic via @resvg/resvg-js (with WhatsApp avatar photos or clean monogram
 * fallbacks, Elo win-probability bars, active hot streaks, prebooked court tags,
 * and Set 1 Ball Duty highlights), plus `--text` plain-text fallback support.
 */

const { Resvg } = require('@resvg/resvg-js');

const groupsConfig = require('./groupsConfig');
const h2h = require('./h2h');
const matchupCallouts = require('./matchupCallouts');
const { formatMatchups } = require('./matchups');

const {
  stripInvisible,
  escapeXml,
  truncateText,
  getInitials,
  resolveH2hPlayer,
  fetchAvatarsForPlayers,
  BUNDLED_FONT_FILES
} = h2h;

const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';

function parseMatchupsArgs(rawArgs = '') {
  const clean = stripInvisible(rawArgs);
  const textFlagRe = /(?:^|\s)(?:--text|-t)(?=\s|$)/ig;
  const textOnly = textFlagRe.test(clean);
  const remainingText = clean
    .replace(textFlagRe, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
  return { textOnly, remainingText };
}

function formatShortBallDutyName(name, maxLen = 14) {
  const clean = stripInvisible(name);
  if (clean.length <= maxLen) return clean;
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const firstLastInit = `${parts[0]} ${parts[parts.length - 1][0]}.`;
    if (firstLastInit.length <= maxLen) return firstLastInit;
  }
  return truncateText(clean, maxLen);
}

function formatOrdinal(n) {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return null;
  const mod100 = num % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
  switch (num % 10) {
    case 1: return `${num}st`;
    case 2: return `${num}nd`;
    case 3: return `${num}rd`;
    default: return `${num}th`;
  }
}

function normalizeCourtKey(c) {
  return String(c || '')
    .trim()
    .toLowerCase()
    .replace(/^ct\s*(\d+)$/, 'court $1')
    .replace(/^(\d+)$/, 'court $1')
    .replace(/\s+/g, ' ');
}

function formatCourtDisplayTitle(rawCourt, idx = 0) {
  const s = String(rawCourt !== undefined && rawCourt !== null ? rawCourt : '').trim();
  if (!s) return `Court ${idx + 1}`;
  if (/^\d+$/.test(s)) return `Court ${s}`;
  return s;
}

function buildCourtBookerDisplayMap(prebookedCourts = []) {
  const map = new Map();
  const list = Array.isArray(prebookedCourts) ? prebookedCourts : (prebookedCourts ? [prebookedCourts] : []);
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const courtName = item.court || item.courtName || item.name;
    const owner = item.player || item.defaultPlayer || item.fullName;
    if (!courtName || !owner) continue;
    const key = normalizeCourtKey(courtName);
    if (key && !map.has(key)) {
      const cleanOwner = String(owner).trim();
      if (cleanOwner && cleanOwner.toLowerCase() !== 'member') {
        map.set(key, cleanOwner);
      }
    }
  }
  return map;
}

function resolvePlayerProfile(playerObj, chatId, profileCache) {
  const rawName = (typeof playerObj === 'string' ? playerObj : (playerObj?.name || playerObj?.id)) || 'Player';
  const rawId = (typeof playerObj === 'string' ? playerObj : (playerObj?.id || playerObj?.name)) || rawName;
  const cacheKey = `${String(rawId).toLowerCase()}::${String(rawName).toLowerCase()}`;
  if (profileCache.has(cacheKey)) {
    return profileCache.get(cacheKey);
  }

  let resolved = null;
  try {
    resolved = resolveH2hPlayer(rawId, chatId) || (rawName !== rawId ? resolveH2hPlayer(rawName, chatId) : null);
  } catch (_) {}

  const displayName = stripInvisible(
    (typeof playerObj === 'object' && playerObj?.name && !/@(lid|s\.whatsapp\.net)$/i.test(playerObj.name))
      ? playerObj.name
      : (resolved?.name || rawName)
  ) || 'Player';

  const profile = resolved
    ? {
        ...resolved,
        id: resolved.id || rawId,
        name: displayName,
        initials: getInitials(displayName),
        matchKey: cacheKey
      }
    : {
        id: rawId,
        name: displayName,
        fullName: displayName,
        initials: getInitials(displayName),
        avatarJids: [],
        matchKey: cacheKey
      };

  profileCache.set(cacheKey, profile);
  return profile;
}

function isPlayerBallDuty(playerObj, profile, ballDuty) {
  if (!ballDuty) return false;
  const dutyId = String(ballDuty.playerId || '').trim().toLowerCase();
  const dutyName = String(ballDuty.playerName || '').trim().toLowerCase();
  const pId = String((typeof playerObj === 'object' ? playerObj?.id : playerObj) || '').trim().toLowerCase();
  const pName = String((typeof playerObj === 'object' ? playerObj?.name : playerObj) || profile?.name || '').trim().toLowerCase();
  const profId = String(profile?.id || '').trim().toLowerCase();

  if (dutyId && (dutyId === pId || dutyId === profId || dutyId === pName)) return true;
  if (dutyName && (dutyName === pName || dutyName === pId)) return true;
  return false;
}

function getCourtStreakNote(players, streakMap) {
  if (!streakMap || streakMap.size === 0 || !Array.isArray(players)) return null;
  let best = null;
  for (const p of players) {
    const candidates = [p.id, p.name, p.fullName].filter(Boolean);
    for (const c of candidates) {
      const k = String(c).toLowerCase();
      const entry = streakMap.get(k);
      if (entry && entry.matchWinStreak >= 3) {
        if (!best || entry.matchWinStreak > best.streak) {
          best = { name: p.name.split(/\s+/)[0], streak: entry.matchWinStreak };
        }
      }
    }
  }
  return best ? `Hot Streak: ${best.name} W${best.streak}` : null;
}

/**
 * Builds structured rendering data for `renderMatchupsInfographic`.
 */
function buildMatchupsCardData(schedule, options = {}) {
  const chatId = options?.chatId || null;
  const headerText = stripInvisible(options?.headerText || options?.whenHeader || '');
  const prebookedCourts = options?.prebookedCourts || [];
  const ratingMap = options?.ratingMap || null;

  const groupCfg = chatId ? groupsConfig.getGroupConfig(chatId) : null;
  const groupLabel = groupCfg?.name || null;
  const bookerMap = buildCourtBookerDisplayMap(prebookedCourts);

  let streakMap = options?.streaksMap || null;
  if (!streakMap) {
    try {
      streakMap = matchupCallouts.computeAllPlayerStreaks(chatId);
    } catch (_) {
      streakMap = new Map();
    }
  }

  const profileCache = new Map();
  const uniquePlayers = [];
  const sets = (schedule?.sets || []).map((set, sIdx) => {
    const courts = (set.courts || []).map((court, cIdx) => {
      const title = formatCourtDisplayTitle(court.court, cIdx);
      const booker = bookerMap.get(normalizeCourtKey(title)) || null;
      const teamAProfiles = (court.teamA || []).map((p) => {
        const prof = resolvePlayerProfile(p, chatId, profileCache);
        if (!uniquePlayers.includes(prof)) uniquePlayers.push(prof);
        return {
          raw: p,
          profile: prof,
          hasBallDuty: sIdx === 0 && isPlayerBallDuty(p, prof, court.ballDuty)
        };
      });
      const teamBProfiles = (court.teamB || []).map((p) => {
        const prof = resolvePlayerProfile(p, chatId, profileCache);
        if (!uniquePlayers.includes(prof)) uniquePlayers.push(prof);
        return {
          raw: p,
          profile: prof,
          hasBallDuty: sIdx === 0 && isPlayerBallDuty(p, prof, court.ballDuty)
        };
      });

      let odds = court.odds || null;
      if (!odds || typeof odds.pctA !== 'number') {
        try {
          odds = matchupCallouts.computeScheduleCourtOdds(court.teamA || [], court.teamB || [], {
            ratingMap,
            chatId
          });
        } catch (_) {
          odds = { pctA: 50, pctB: 50, favoriteSide: 'even', tag: 'coin_flip' };
        }
      }

      const streakNote = getCourtStreakNote(
        [...teamAProfiles, ...teamBProfiles].map((x) => x.profile),
        streakMap
      );

      let ballDuty = null;
      if (sIdx === 0 && court.ballDuty?.playerName) {
        const ord = formatOrdinal(court.ballDuty.monthlyCountAfter);
        ballDuty = {
          playerName: court.ballDuty.playerName,
          ordinal: ord
        };
      }

      return {
        court: title,
        booker,
        teamA: teamAProfiles,
        teamB: teamBProfiles,
        odds,
        streakNote,
        ballDuty
      };
    });

    return {
      set: set.set || (sIdx + 1),
      courts
    };
  });

  const firstSetCourtsCount = sets[0]?.courts?.length || 0;
  const isSingles = schedule?.type === 'singles' &&
    sets[0]?.courts?.[0]?.teamA?.length === 1 &&
    sets[0]?.courts?.[0]?.teamB?.length === 1;
  const totalPlayers = uniquePlayers.length;

  return {
    type: isSingles ? 'singles' : 'doubles',
    isSingles,
    groupLabel,
    headerText,
    totalPlayers,
    numCourts: firstSetCourtsCount,
    numSets: sets.length,
    sets,
    avatarTargets: uniquePlayers
  };
}

function renderTennisBallSvg(cx, cy, r = 9, withDarkHalo = false) {
  const s = r;
  const halo = withDarkHalo
    ? `<circle cx="${cx}" cy="${cy}" r="${(s + 2.2).toFixed(1)}" fill="#0f172a"/>`
    : '';
  const d1 = `M ${(cx - s * 0.62).toFixed(1)} ${(cy - s * 0.68).toFixed(1)} Q ${(cx - s * 0.08).toFixed(1)} ${cy.toFixed(1)} ${(cx - s * 0.62).toFixed(1)} ${(cy + s * 0.68).toFixed(1)}`;
  const d2 = `M ${(cx + s * 0.62).toFixed(1)} ${(cy - s * 0.68).toFixed(1)} Q ${(cx + s * 0.08).toFixed(1)} ${cy.toFixed(1)} ${(cx + s * 0.62).toFixed(1)} ${(cy + s * 0.68).toFixed(1)}`;
  return `
    ${halo}
    <circle cx="${cx}" cy="${cy}" r="${s}" fill="#bef264" stroke="#365314" stroke-width="1"/>
    <path d="${d1}" fill="none" stroke="#365314" stroke-width="${Math.max(1.1, s * 0.14).toFixed(2)}" stroke-linecap="round"/>
    <path d="${d2}" fill="none" stroke="#365314" stroke-width="${Math.max(1.1, s * 0.14).toFixed(2)}" stroke-linecap="round"/>
  `;
}

function renderPlayerAvatar({ entry, cx, cy, r, defaultRing, clipId, fontSize = 14 }) {
  const p = entry.profile;
  const hasDuty = Boolean(entry.hasBallDuty);
  const ring = hasDuty ? '#bef264' : defaultRing;
  const strokeW = hasDuty ? 2.8 : 2;
  const inner = p?.avatarDataUri
    ? `<image href="${escapeXml(p.avatarDataUri)}" x="${cx - r}" y="${cy - r}" width="${r * 2}" height="${r * 2}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice"/>`
    : `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#avatarGrad)"/>
       <text x="${cx}" y="${cy + Math.round(fontSize * 0.35)}" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="${fontSize}" font-weight="800">${escapeXml(p?.initials || '?')}</text>`;

  const ballBadge = hasDuty
    ? renderTennisBallSvg(Math.round(cx + r * 0.72), Math.round(cy - r * 0.72), 8.5, true)
    : '';

  return {
    defs: `<clipPath id="${clipId}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath>`,
    svg: `
      <circle cx="${cx}" cy="${cy}" r="${r + 2.5}" fill="#0f172a" stroke="${ring}" stroke-width="${strokeW}"/>
      ${inner}
      ${ballBadge}
    `
  };
}

function renderTeamAvatars({ entries, centerX, centerY, defaultRing, clipPrefix, clipDefs }) {
  const pieces = [];
  if (entries.length === 1) {
    const av = renderPlayerAvatar({
      entry: entries[0],
      cx: centerX,
      cy: centerY,
      r: 26,
      defaultRing,
      clipId: `${clipPrefix}_0`,
      fontSize: 18
    });
    clipDefs.push(av.defs);
    pieces.push(av.svg);
    return pieces.join('');
  }

  // Twin side-by-side avatars with generous horizontal clearance so initials never clip
  const r = 20;
  const step = 48; // centers 48px apart => 8px clear gap between r=20 circles
  const startX = centerX - ((entries.length - 1) * step) / 2;
  for (let i = 0; i < entries.length; i++) {
    const cx = Math.round(startX + i * step);
    const av = renderPlayerAvatar({
      entry: entries[i],
      cx,
      cy: centerY,
      r,
      defaultRing,
      clipId: `${clipPrefix}_${i}`,
      fontSize: 13.5
    });
    clipDefs.push(av.defs);
    pieces.push(av.svg);
  }
  return pieces.join('');
}

function renderTeamNames({ entries, centerX, startY, maxChars, wideCard }) {
  if (entries.length === 1) {
    const e = entries[0];
    const fill = e.hasBallDuty ? '#d9f99d' : '#f8fafc';
    return `<text x="${centerX}" y="${startY + 10}" text-anchor="middle" fill="${fill}" font-family="${FONT}" font-size="18" font-weight="800">${escapeXml(truncateText(e.profile.name, maxChars + 4))}</text>`;
  }

  if (wideCard && entries.length === 2) {
    const e1 = entries[0];
    const e2 = entries[1];
    return `
      <text x="${centerX}" y="${startY + 6}" text-anchor="middle" font-family="${FONT}" font-size="17" font-weight="800">
        <tspan fill="${e1.hasBallDuty ? '#d9f99d' : '#f8fafc'}">${escapeXml(truncateText(e1.profile.name, 20))}</tspan>
        <tspan fill="#64748b" font-weight="600"> &amp; </tspan>
        <tspan fill="${e2.hasBallDuty ? '#d9f99d' : '#f8fafc'}">${escapeXml(truncateText(e2.profile.name, 20))}</tspan>
      </text>
    `;
  }

  // Two stacked lines cleanly fit even full first+last names in 2-col 546px cards
  const lines = [];
  for (let i = 0; i < Math.min(2, entries.length); i++) {
    const e = entries[i];
    const y = startY + i * 20;
    const fill = e.hasBallDuty ? '#d9f99d' : '#f8fafc';
    const prefix = i === 1 ? '&amp; ' : '';
    const nameStr = truncateText(e.profile.name, maxChars);
    lines.push(
      `<text x="${centerX}" y="${y}" text-anchor="middle" fill="${fill}" font-family="${FONT}" font-size="15.5" font-weight="700">${prefix ? `<tspan fill="#64748b" font-weight="600">${prefix}</tspan>` : ''}${escapeXml(nameStr)}</text>`
    );
  }
  return lines.join('');
}

function resolveOddsPill(odds, teamA, teamB) {
  if (!odds || typeof odds.pctA !== 'number') {
    return { text: 'BALANCED', bg: '#1e293b', border: '#475569', color: '#cbd5e1' };
  }
  if (odds.tag === 'coin_flip') {
    return { text: 'COIN-FLIP', bg: 'rgba(148, 163, 184, 0.14)', border: 'rgba(148, 163, 184, 0.45)', color: '#e2e8f0' };
  }
  if (odds.tag === 'upset_watch') {
    return { text: 'UPSET WATCH', bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(245, 158, 11, 0.55)', color: '#fbbf24' };
  }
  const favNames = (odds.favoriteSide === 'A' ? teamA : teamB)
    .map((e) => e.profile.name.split(/\s+/)[0])
    .join('/');
  return {
    text: `EDGE: ${truncateText(favNames, 13).toUpperCase()}`,
    bg: 'rgba(56, 189, 248, 0.14)',
    border: 'rgba(56, 189, 248, 0.45)',
    color: '#7dd3fc'
  };
}

function renderOddsSplitBar({ x, y, width, pctA, pctB }) {
  const pA = Math.max(5, Math.min(95, Number.isFinite(pctA) ? pctA : 50));
  const pB = 100 - pA;
  const fillA = Math.round((width * pA) / 100);
  return `
    <g>
      <text x="${x}" y="${y}" fill="#34d399" font-family="${FONT}" font-size="12" font-weight="800">${pA}%</text>
      <text x="${x + width}" y="${y}" text-anchor="end" fill="#38bdf8" font-family="${FONT}" font-size="12" font-weight="800">${pB}%</text>
      <rect x="${x}" y="${y + 7}" width="${width}" height="7" rx="3.5" fill="#1e293b"/>
      <rect x="${x}" y="${y + 7}" width="${fillA}" height="7" rx="3.5" fill="url(#teamABarGrad)"/>
      <rect x="${x + fillA}" y="${y + 7}" width="${Math.max(0, width - fillA)}" height="7" rx="3.5" fill="url(#teamBBarGrad)"/>
    </g>
  `;
}

/**
 * Renders the Matchups & Ball Duty PNG infographic from card data or a raw schedule.
 */
function renderMatchupsInfographic(dataOrSchedule, options = {}) {
  const data = (dataOrSchedule && Array.isArray(dataOrSchedule.avatarTargets))
    ? dataOrSchedule
    : buildMatchupsCardData(dataOrSchedule, options);

  const W = 1200;
  const padX = 44;
  const innerW = W - padX * 2;
  const colGapX = 20;
  const rowGapY = 16;
  const colW = (innerW - colGapX) / 2;

  const headerH = 148;
  const setHeadingH = 42;
  const setGap = 24;
  const set1CardH = 266;
  const set2CardH = 218;
  const footerH = 54;

  let bodyH = 0;
  for (let sIdx = 0; sIdx < data.sets.length; sIdx++) {
    const courts = data.sets[sIdx].courts || [];
    const cardH = sIdx === 0 ? set1CardH : set2CardH;
    const isSingleWide = courts.length <= 1;
    const numRows = isSingleWide ? Math.max(1, courts.length) : Math.ceil(courts.length / 2);
    const gridH = numRows * cardH + Math.max(0, numRows - 1) * rowGapY;
    bodyH += setHeadingH + gridH + (sIdx < data.sets.length - 1 ? setGap : 0);
  }

  const H = headerH + bodyH + footerH + 16;
  const clipDefs = [];
  const sectionsSvg = [];
  let curY = headerH;

  for (let sIdx = 0; sIdx < data.sets.length; sIdx++) {
    const set = data.sets[sIdx];
    const isSet1 = sIdx === 0;
    const accent = isSet1 ? '#10b981' : '#38bdf8';
    const cardH = isSet1 ? set1CardH : set2CardH;

    let setTitle;
    let setRightNote;
    if (data.isSingles) {
      setTitle = 'FEATURED SINGLES MATCH';
      setRightNote = '1 player assigned Ball Duty';
    } else if (isSet1) {
      setTitle = 'SET 1  —  OPENING LINEUP';
      setRightNote = '1 player per court assigned Ball Duty';
    } else {
      setTitle = `SET ${set.set}  —  PARTNER & COURT SWAP`;
      setRightNote = 'Players rotate partners & courts • Uses Set 1 court balls';
    }

    sectionsSvg.push(`
      <g>
        <rect x="${padX}" y="${curY + 8}" width="4" height="18" rx="2" fill="${accent}"/>
        <text x="${padX + 14}" y="${curY + 23}" fill="#f1f5f9" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.9">${escapeXml(setTitle)}</text>
        <text x="${padX + innerW}" y="${curY + 23}" text-anchor="end" fill="#94a3b8" font-family="${FONT}" font-size="12.5" font-weight="600">${escapeXml(setRightNote)}</text>
      </g>
    `);
    curY += setHeadingH;

    const courts = set.courts || [];
    const isSingleWide = courts.length === 1;

    for (let cIdx = 0; cIdx < courts.length; cIdx++) {
      const court = courts[cIdx];
      const row = isSingleWide ? cIdx : Math.floor(cIdx / 2);
      const col = isSingleWide ? 0 : cIdx % 2;
      const isLastOdd = !isSingleWide && (cIdx === courts.length - 1) && (courts.length % 2 === 1);
      const cardW = isSingleWide ? innerW : colW;
      const cardX = isLastOdd
        ? padX + (innerW - colW) / 2
        : padX + col * (colW + colGapX);
      const cardY = curY + row * (cardH + rowGapY);

      const courtLabelW = Math.max(82, court.court.length * 8.5 + 28);
      const oddsPill = resolveOddsPill(court.odds, court.teamA, court.teamB);
      const oddsPillW = Math.max(96, Math.min(182, oddsPill.text.length * 7.8 + 26));

      const sideSpan = cardW / 2;
      const teamACx = Math.round(cardX + sideSpan * 0.45);
      const teamBCx = Math.round(cardX + cardW - sideSpan * 0.45);
      const vsCx = Math.round(cardX + cardW / 2);
      const avatarY = cardY + 94;

      const avA = renderTeamAvatars({
        entries: court.teamA,
        centerX: teamACx,
        centerY: avatarY,
        defaultRing: '#34d399',
        clipPrefix: `m_${sIdx}_${cIdx}_a`,
        clipDefs
      });
      const avB = renderTeamAvatars({
        entries: court.teamB,
        centerX: teamBCx,
        centerY: avatarY,
        defaultRing: '#38bdf8',
        clipPrefix: `m_${sIdx}_${cIdx}_b`,
        clipDefs
      });

      const namesA = renderTeamNames({
        entries: court.teamA,
        centerX: teamACx,
        startY: cardY + 138,
        maxChars: isSingleWide ? 24 : 18,
        wideCard: isSingleWide
      });
      const namesB = renderTeamNames({
        entries: court.teamB,
        centerX: teamBCx,
        startY: cardY + 138,
        maxChars: isSingleWide ? 24 : 18,
        wideCard: isSingleWide
      });

      const bookerSvg = court.booker
        ? `<text x="${cardX + 18 + courtLabelW + 10}" y="${cardY + 31.5}" fill="#64748b" font-family="${FONT}" font-size="12" font-weight="600">• Booked by ${escapeXml(truncateText(court.booker, isSingleWide ? 28 : 16))}</text>`
        : '';

      const streakSvg = court.streakNote
        ? `<text x="${vsCx}" y="${cardY + (isSet1 ? 186 : 166)}" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="11.5" font-weight="700">🔥 ${escapeXml(court.streakNote)}</text>`
        : '';

      let bottomRowSvg = '';
      if (isSet1) {
        const dividerY = cardY + 198;
        const dutyObj = court.ballDuty;
        let dutyPillSvg = '';
        let barW = cardW - 36;

        if (dutyObj?.playerName) {
          const shortName = formatShortBallDutyName(dutyObj.playerName, isSingleWide ? 22 : 15);
          const countPart = dutyObj.ordinal ? ` • ${dutyObj.ordinal} this mo.` : '';
          const dutyText = `Ball Duty: ${shortName}${countPart}`;
          const pillW = Math.min(isSingleWide ? 365 : 304, Math.max(176, dutyText.length * 7.1 + 42));
          const pillX = cardX + cardW - 18 - pillW;
          const pillY = cardY + 216;
          barW = Math.max(130, pillX - (cardX + 18) - 18);

          dutyPillSvg = `
            <rect x="${pillX}" y="${pillY}" width="${pillW}" height="32" rx="16" fill="rgba(190, 242, 100, 0.14)" stroke="#bef264" stroke-opacity="0.6" stroke-width="1.2"/>
            ${renderTennisBallSvg(pillX + 18, pillY + 16, 7.5, false)}
            <text x="${pillX + 32}" y="${pillY + 20.5}" fill="#ecfccb" font-family="${FONT}" font-size="12" font-weight="700">${escapeXml(dutyText)}</text>
          `;
        }

        const barSvg = renderOddsSplitBar({
          x: cardX + 18,
          y: cardY + 224,
          width: barW,
          pctA: court.odds?.pctA,
          pctB: court.odds?.pctB
        });

        bottomRowSvg = `
          <line x1="${cardX + 16}" y1="${dividerY}" x2="${cardX + cardW - 16}" y2="${dividerY}" stroke="#1e293b" stroke-width="1"/>
          ${barSvg}
          ${dutyPillSvg}
        `;
      } else {
        const dividerY = cardY + 172;
        const barW = isSingleWide ? 560 : cardW - 44;
        const barX = isSingleWide ? cardX + (cardW - barW) / 2 : cardX + 22;
        bottomRowSvg = `
          <line x1="${cardX + 16}" y1="${dividerY}" x2="${cardX + cardW - 16}" y2="${dividerY}" stroke="#1e293b" stroke-width="1"/>
          ${renderOddsSplitBar({
            x: barX,
            y: cardY + 189,
            width: barW,
            pctA: court.odds?.pctA,
            pctB: court.odds?.pctB
          })}
        `;
      }

      sectionsSvg.push(`
        <g>
          <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="18" fill="#111b31" stroke="#1e293b" stroke-width="1.5"/>
          <path d="M ${cardX + 18} ${cardY} L ${cardX + cardW - 18} ${cardY}" stroke="${accent}" stroke-width="3.5" stroke-linecap="round"/>

          <rect x="${cardX + 18}" y="${cardY + 15}" width="${courtLabelW}" height="24" rx="12" fill="${isSet1 ? 'rgba(16, 185, 129, 0.14)' : 'rgba(56, 189, 248, 0.14)'}" stroke="${accent}" stroke-opacity="0.55" stroke-width="1"/>
          <text x="${cardX + 18 + courtLabelW / 2}" y="${cardY + 31}" text-anchor="middle" fill="${accent}" font-family="${FONT}" font-size="11.5" font-weight="800" letter-spacing="0.6">${escapeXml(court.court.toUpperCase())}</text>
          ${bookerSvg}

          <rect x="${cardX + cardW - 18 - oddsPillW}" y="${cardY + 15}" width="${oddsPillW}" height="24" rx="12" fill="${oddsPill.bg}" stroke="${oddsPill.border}" stroke-width="1"/>
          <text x="${cardX + cardW - 18 - oddsPillW / 2}" y="${cardY + 31}" text-anchor="middle" fill="${oddsPill.color}" font-family="${FONT}" font-size="10.5" font-weight="800" letter-spacing="0.7">${escapeXml(oddsPill.text)}</text>

          <line x1="${cardX + 16}" y1="${cardY + 48}" x2="${cardX + cardW - 16}" y2="${cardY + 48}" stroke="#1e293b" stroke-width="1"/>

          ${avA}
          <circle cx="${vsCx}" cy="${avatarY}" r="18" fill="#0f172a" stroke="#334155" stroke-width="1.5"/>
          <text x="${vsCx}" y="${avatarY + 4.5}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="11.5" font-weight="800">VS</text>
          ${avB}

          ${namesA}
          ${namesB}
          ${streakSvg}
          ${bottomRowSvg}
        </g>
      `);
    }

    const numRows = isSingleWide ? Math.max(1, courts.length) : Math.ceil(courts.length / 2);
    const gridH = numRows * cardH + Math.max(0, numRows - 1) * rowGapY;
    curY += gridH + (sIdx < data.sets.length - 1 ? setGap : 0);
  }

  const groupTag = data.groupLabel
    ? `TENBOT  •  ${data.groupLabel.toUpperCase()}`
    : 'TENBOT MATCHUP LINEUP';
  const mainTitle = data.isSingles ? 'Singles Matchup' : 'Matchups &amp; Rotations';
  const courtWord = data.numCourts === 1 ? 'Court' : 'Courts';
  const setWord = data.numSets === 1 ? 'Set' : 'Sets';
  const canWord = data.numCourts === 1 ? 'New Can' : 'New Cans';
  const subParts = [
    data.headerText || null,
    `${data.totalPlayers} Players`,
    `${data.numCourts} ${courtWord}`,
    `${data.numSets} ${setWord}`,
    `${data.numCourts} ${canWord}`
  ].filter(Boolean);
  const subLine = subParts.join('  •  ');

  const modeLabel = data.isSingles ? 'SINGLES MATCH' : 'DOUBLES ROTATION';
  const modePillW = 166;
  const ballRuleLabel = '30-DAY FAIR BALL ROTATION';
  const ballRuleW = 212;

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
    <linearGradient id="teamABarGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#10b981"/>
      <stop offset="100%" stop-color="#34d399"/>
    </linearGradient>
    <linearGradient id="teamBBarGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#0284c7"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
    <radialGradient id="topGlow" cx="50%" cy="0%" r="75%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.14"/>
      <stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
    </radialGradient>
    ${clipDefs.join('\n')}
  </defs>

  <rect width="${W}" height="${H}" fill="url(#bgGrad)"/>
  <rect width="${W}" height="320" fill="url(#topGlow)"/>

  <!-- Header -->
  <text x="${padX}" y="44" fill="#bef264" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="2.2">${escapeXml(groupTag)}</text>
  <text x="${padX}" y="86" fill="#f8fafc" font-family="${FONT}" font-size="36" font-weight="800">${mainTitle}</text>
  <text x="${padX}" y="116" fill="#94a3b8" font-family="${FONT}" font-size="15.5" font-weight="600">${escapeXml(truncateText(subLine, 104))}</text>

  <rect x="${W - padX - modePillW}" y="34" width="${modePillW}" height="34" rx="17" fill="#1e293b" stroke="#34d399" stroke-opacity="0.55" stroke-width="1.2"/>
  <text x="${W - padX - modePillW / 2}" y="55.5" text-anchor="middle" fill="#34d399" font-family="${FONT}" font-size="12" font-weight="800" letter-spacing="1.1">${modeLabel}</text>

  <rect x="${W - padX - ballRuleW}" y="78" width="${ballRuleW}" height="28" rx="14" fill="rgba(190, 242, 100, 0.12)" stroke="#bef264" stroke-opacity="0.55" stroke-width="1"/>
  <text x="${W - padX - ballRuleW / 2}" y="96" text-anchor="middle" fill="#d9f99d" font-family="${FONT}" font-size="10.5" font-weight="800" letter-spacing="0.9">${ballRuleLabel}</text>

  ${sectionsSvg.join('\n')}

  <!-- Footer -->
  <text x="${padX}" y="${H - 22}" fill="#64748b" font-family="${FONT}" font-size="12.5" font-weight="600">Report results after play: !score A/B vs C/D 6-4 6-3  •  !ballduty to check monthly duty  •  !matchups --text for plain text</text>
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
    buffer: resvg.render().asPng(),
    data
  };
}

function formatMatchupsCaption(schedule, options = {}) {
  const headerText = stripInvisible(options?.headerText || options?.whenHeader || '');
  const duties = Array.isArray(schedule?.ballDuty) && schedule.ballDuty.length > 0
    ? schedule.ballDuty
    : (schedule?.sets?.[0]?.courts || [])
        .filter((c) => c?.ballDuty?.playerName)
        .map((c, idx) => ({
          court: formatCourtDisplayTitle(c.court, idx),
          playerName: c.ballDuty.playerName
        }));

  const lines = [];
  if (headerText) {
    lines.push(`📅 ${headerText}`);
  }
  lines.push('🎾 *All spots filled!* Matchups & Ball Duty attached.');
  if (duties.length === 1) {
    lines.push(`🟡 *Ball Duty:* *${duties[0].playerName}* (${duties[0].court})`);
  } else if (duties.length > 1) {
    const parts = duties.map((d) => `${d.court} — *${d.playerName}*`);
    lines.push(`🟡 *Ball Duty:* ${parts.join(' • ')}`);
  }
  lines.push('_Reply !matchups --text for plain text_');
  return lines.join('\n');
}

/**
 * Dispatches matchups to WhatsApp as an infographic PNG (with concise Ball Duty caption),
 * or plain text when `textOnly` is true or rendering fails.
 */
async function sendMatchupsAnnouncement(sock, chatId, schedule, options = {}) {
  const { sendMessageAndRecord } = require('./botMessage');
  const headerText = stripInvisible(options?.headerText || options?.whenHeader || '');
  const headerPrefix = headerText ? `📅 ${headerText}\n\n` : '';
  const textBody = headerPrefix + formatMatchups(schedule, options);

  if (options?.textOnly) {
    if (sock && chatId) {
      await sendMessageAndRecord(sock, chatId, { text: textBody });
    }
    return { mode: 'text', text: textBody };
  }

  try {
    const cardData = buildMatchupsCardData(schedule, {
      chatId,
      headerText,
      prebookedCourts: options?.prebookedCourts,
      ratingMap: options?.ratingMap
    });
    if (sock) {
      try {
        await fetchAvatarsForPlayers(sock, cardData.avatarTargets);
      } catch (_) {}
    }
    const { buffer, svg } = renderMatchupsInfographic(cardData);
    const caption = formatMatchupsCaption(schedule, { headerText });

    if (sock && chatId) {
      await sendMessageAndRecord(sock, chatId, { image: buffer, caption });
    }
    return { mode: 'image', image: buffer, caption, svg, text: textBody, data: cardData };
  } catch (err) {
    console.error('[matchupsCard] Failed to render/send infographic, falling back to text:', err.message);
    if (sock && chatId) {
      await sendMessageAndRecord(sock, chatId, { text: textBody });
    }
    return { mode: 'text', text: textBody };
  }
}

module.exports = {
  parseMatchupsArgs,
  buildMatchupsCardData,
  renderMatchupsInfographic,
  formatMatchupsCaption,
  sendMatchupsAnnouncement
};
