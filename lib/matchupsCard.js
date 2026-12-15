/**
 * Matchups & Ball Duty Infographic Generator
 * -------------------------------------------
 * Renders generated singles and doubles matchup schedules into a dark-slate PNG
 * infographic via @resvg/resvg-js (with WhatsApp avatar photos or clean monogram
 * fallbacks, Elo win-probability bars, active hot streaks, prebooked court tags,
 * compact play-window weather forecast, and Set 1 Ball Duty highlights), plus
 * `--text` plain-text fallback support.
 */

const { Resvg } = require('@resvg/resvg-js');

const groupsConfig = require('./groupsConfig');
const h2h = require('./h2h');
const matchupCallouts = require('./matchupCallouts');
const weather = require('./weather');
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

function formatShortHourLabel(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:00 ${suffix}`;
}

/**
 * Normalizes a `buildHourlyWeatherView()` output (or prebuilt summary) into the
 * compact top-right weather card payload rendered beside the matchups title.
 */
function buildCompactWeatherData(weatherInput) {
  if (!weatherInput || typeof weatherInput !== 'object') return null;
  if (Array.isArray(weatherInput.slots) && weatherInput.startTemp !== undefined) {
    return weatherInput;
  }

  const hours = Array.isArray(weatherInput.hours) ? weatherInput.hours : [];
  const summary = weatherInput.summary;
  if (!summary || hours.length === 0) return null;

  const playHours = hours.filter((h) => h && h.inPlayWindow);
  const pickedEntries = [];
  const usedHours = new Set();
  const pushSlot = (h, tag, active) => {
    if (!h || usedHours.has(h.hour)) return;
    usedHours.add(h.hour);
    pickedEntries.push({
      timeLabel: formatShortHourLabel(h.hour),
      tag,
      temp: typeof h.temp === 'number' ? Math.round(h.temp) : null,
      rainChance: Math.round(h.rainChance || 0),
      iconType: h.iconType || 'clear',
      active: Boolean(active)
    });
  };

  if (playHours.length > 0) {
    const h0 = playHours[0];
    pushSlot(h0, 'SET 1', true);

    if (playHours.length >= 2) {
      const midIdx = playHours.length >= 4 ? Math.floor(playHours.length / 2) : 1;
      pushSlot(playHours[midIdx], 'SET 2', true);

      const hEnd = playHours.length >= 3
        ? playHours[playHours.length - 1]
        : hours.find((h) => h.hour === playHours[1].hour + 1);
      pushSlot(hEnd, 'END', false);
    } else {
      const hNext1 = hours.find((h) => h.hour === h0.hour + 1);
      const hNext2 = hours.find((h) => h.hour === h0.hour + 2);
      pushSlot(hNext1, 'SET 2', true);
      pushSlot(hNext2, 'END', false);
    }
  } else {
    const daytime = hours.filter((h) => h.hour >= 8 && h.hour <= 20);
    const pool = daytime.length >= 3 ? daytime : hours;
    const indices = pool.length >= 3
      ? [0, Math.floor(pool.length / 2), pool.length - 1]
      : pool.map((_, idx) => idx);
    for (let i = 0; i < indices.length; i++) {
      pushSlot(pool[indices[i]], i === 0 ? 'START' : (i === 1 ? 'MID' : 'END'), i < 2);
    }
  }

  const slots = pickedEntries.slice(0, 3);
  const activeSlots = slots.filter((s) => s.active && typeof s.temp === 'number');
  const tempPool = activeSlots.length > 0 ? activeSlots : slots.filter((s) => typeof s.temp === 'number');
  const startTemp = tempPool.length > 0
    ? tempPool[0].temp
    : (typeof summary.minTemp === 'number' ? Math.round(summary.minTemp) : null);
  const endTemp = tempPool.length > 1
    ? tempPool[tempPool.length - 1].temp
    : (typeof summary.maxTemp === 'number' ? Math.round(summary.maxTemp) : startTemp);

  if (startTemp === null) return null;

  const primaryIconType = (activeSlots[0] || slots[0])?.iconType || 'clear';
  const windText = summary.maxWindMph
    ? `${Math.round(summary.maxWindMph)} mph${summary.dominantWindDir ? ` ${summary.dominantWindDir}` : ''}`
    : 'Calm wind';
  const condText = truncateText(summary.condition || 'Clear', 14);
  const rhText = summary.maxHumidity !== null && summary.maxHumidity !== undefined
    ? `RH ${Math.round(summary.maxHumidity)}%`
    : null;
  const conditionLine = [condText, windText, rhText].filter(Boolean).join(' • ');

  const verdict = weatherInput.verdict || {
    label: 'GOOD FOR TENNIS',
    color: '#22c55e',
    bg: '#052e16',
    border: '#16a34a'
  };

  const chips = [];
  if (summary.wetCourtRisk) {
    chips.push({
      text: summary.dryEtaText ? truncateText(summary.dryEtaText, 16) : 'Wet Courts',
      color: '#fbbf24',
      bg: 'rgba(245, 158, 11, 0.14)',
      border: 'rgba(245, 158, 11, 0.4)'
    });
  } else if (summary.dewRisk) {
    chips.push({
      text: 'Dew Slick Risk',
      color: '#fbbf24',
      bg: 'rgba(245, 158, 11, 0.14)',
      border: 'rgba(245, 158, 11, 0.4)'
    });
  } else {
    chips.push({
      text: 'Courts: Dry',
      color: '#6ee7b7',
      bg: 'rgba(52, 211, 153, 0.12)',
      border: 'rgba(52, 211, 153, 0.35)'
    });
  }

  if (typeof summary.maxAqi === 'number') {
    const aqi = Math.round(summary.maxAqi);
    const aqiShort = summary.aqiLabel === 'Moderate' ? 'Mod' : summary.aqiLabel;
    const aqiText = aqiShort && aqiShort.length <= 5
      ? `AQI ${aqi} • ${aqiShort}`
      : `AQI ${aqi}`;
    const aqiStyle = aqi >= 151
      ? { color: '#f87171', bg: 'rgba(239, 68, 68, 0.14)', border: 'rgba(239, 68, 68, 0.45)' }
      : (aqi >= 101
          ? { color: '#fbbf24', bg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.4)' }
          : (aqi >= 51
              ? { color: '#7dd3fc', bg: 'rgba(56, 189, 248, 0.12)', border: 'rgba(56, 189, 248, 0.35)' }
              : { color: '#fde047', bg: 'rgba(251, 191, 36, 0.12)', border: 'rgba(251, 191, 36, 0.35)' }));
    chips.push({ text: aqiText, ...aqiStyle });
  } else if (typeof summary.maxUv === 'number') {
    const uv = Math.round(summary.maxUv);
    chips.push({
      text: `UV ${uv}${summary.uvLabel ? ` • ${truncateText(summary.uvLabel, 6)}` : ''}`,
      color: uv >= 6 ? '#fbbf24' : '#7dd3fc',
      bg: uv >= 6 ? 'rgba(245, 158, 11, 0.14)' : 'rgba(56, 189, 248, 0.12)',
      border: uv >= 6 ? 'rgba(245, 158, 11, 0.4)' : 'rgba(56, 189, 248, 0.35)'
    });
  }

  const rain = Math.round(summary.maxRainChance || 0);
  const rainStyle = rain >= 50
    ? { color: '#f87171', bg: 'rgba(239, 68, 68, 0.14)', border: 'rgba(239, 68, 68, 0.45)' }
    : (rain >= 25
        ? { color: '#fbbf24', bg: 'rgba(245, 158, 11, 0.14)', border: 'rgba(245, 158, 11, 0.4)' }
        : { color: '#7dd3fc', bg: 'rgba(56, 189, 248, 0.12)', border: 'rgba(56, 189, 248, 0.35)' });
  chips.push({ text: `${rain}% Precip`, ...rainStyle });

  return {
    startTemp,
    endTemp,
    primaryIconType,
    conditionLine,
    verdict: {
      label: verdict.label || 'GOOD FOR TENNIS',
      color: verdict.color || '#34d399',
      bg: verdict.bg || 'rgba(16, 185, 129, 0.16)',
      border: verdict.border || 'rgba(16, 185, 129, 0.5)'
    },
    chips: chips.slice(0, 3),
    slots
  };
}

/**
 * Best-effort play-window weather lookup for `sendMatchupsAnnouncement`.
 * Never throws and skips live network fetches under unit test runners unless `fetchImpl` is supplied.
 */
async function fetchMatchupsWeather(options = {}) {
  if (options.weather === false || options.skipWeather) return null;
  if (options.weather && typeof options.weather === 'object') {
    return buildCompactWeatherData(options.weather);
  }

  const isTestRunner = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');
  if (isTestRunner && !options.fetchImpl && !options.allowLiveWeatherInTests) {
    return null;
  }

  try {
    const chatId = options.chatId || null;
    const groupLoc = chatId && typeof groupsConfig.getWeatherLocation === 'function'
      ? groupsConfig.getWeatherLocation(chatId)
      : null;
    const effectiveLocation = options.weatherLocation || groupLoc || weather.DEFAULT_LOCATION;
    const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 2500;
    const forecast = await weather.getForecast(effectiveLocation, {
      fetchImpl: options.fetchImpl,
      timeoutMs
    });

    try {
      const aqiMap = await weather.getAirQuality(forecast, {
        fetchImpl: options.fetchImpl,
        timeoutMs: Math.min(timeoutMs, 2000)
      });
      weather.attachAirQualityToForecast(forecast, aqiMap);
    } catch (_) {}

    const now = options.now instanceof Date ? options.now : new Date(options.now || Date.now());
    const cleanHeader = stripInvisible(String(options.headerText || options.whenHeader || ''))
      .replace(/[*_`]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const parsed = weather.parseWeatherQuery(cleanHeader, now, forecast.timezone);

    const view = weather.buildHourlyWeatherView(forecast, {
      chatId,
      targetDateKey: parsed.targetDateKey || null,
      timeRange: parsed.timeRange || null,
      nowMs: now.getTime()
    });
    return buildCompactWeatherData(view);
  } catch (err) {
    console.warn('[matchupsCard] Weather lookup skipped:', err.message);
    return null;
  }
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
    weather: buildCompactWeatherData(options?.weather),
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

function renderFlameSvg(cx, cy) {
  return `<path d="M ${cx} ${cy - 6} C ${cx + 4.2} ${cy - 1.5} ${cx + 4.2} ${cy + 3.5} ${cx} ${cy + 5.5} C ${cx - 4.2} ${cy + 3.5} ${cx - 4.2} ${cy - 1} ${cx - 1.2} ${cy - 3.5} C ${cx - 1.2} ${cy - 1.2} ${cx + 0.8} ${cy - 0.8} ${cx} ${cy - 6} Z" fill="#fb923c"/>`;
}

function renderHeaderWeatherCard(wData) {
  if (!wData) return '';
  const wx = 572;
  const wy = 20;
  const ww = 584;
  const wh = 108;

  const tempLabel = (wData.endTemp !== null && wData.endTemp !== undefined && wData.endTemp !== wData.startTemp)
    ? `${wData.startTemp}°F <tspan fill="#64748b" font-size="16">-&gt;</tspan> ${wData.endTemp}°F`
    : `${wData.startTemp}°F`;

  const vLabel = String(wData.verdict?.label || 'GOOD FOR TENNIS').toUpperCase();
  const vPillW = Math.min(138, Math.max(76, Math.round(vLabel.length * 5.7 + 18)));
  const vPillX = wx + 276 - vPillW;

  const primaryIcon = weather.renderSvgWeatherIcon(wData.primaryIconType || 'clear', wx + 34, wy + 52, 0.82);

  let chipX = wx + 16;
  const chipsSvg = (wData.chips || []).map((c) => {
    const chipW = Math.min(104, Math.max(66, Math.round(c.text.length * 5.5 + 16)));
    if (chipX + chipW > wx + 284) return '';
    const out = `
      <rect x="${chipX}" y="${wy + 82}" width="${chipW}" height="18" rx="9" fill="${c.bg}" stroke="${c.border}" stroke-width="1"/>
      <text x="${chipX + chipW / 2}" y="${wy + 94}" text-anchor="middle" fill="${c.color}" font-family="${FONT}" font-size="9" font-weight="700">${escapeXml(truncateText(c.text, 16))}</text>
    `;
    chipX += chipW + 6;
    return out;
  }).join('');

  const slots = Array.isArray(wData.slots) ? wData.slots.slice(0, 3) : [];
  const slotsSvg = slots.map((s, idx) => {
    const sx = wx + 292 + idx * 94;
    const sy = wy + 12;
    const sw = 86;
    const sh = 84;
    const border = s.active ? 'rgba(56, 189, 248, 0.5)' : '#1e293b';
    const bg = s.active ? 'rgba(15, 23, 42, 0.85)' : 'rgba(15, 23, 42, 0.45)';
    const subColor = s.active ? '#38bdf8' : '#64748b';
    const slotIcon = weather.renderSvgWeatherIcon(s.iconType || 'clear', sx + sw / 2, sy + 41, 0.62);
    return `
      <rect x="${sx}" y="${sy}" width="${sw}" height="${sh}" rx="10" fill="${bg}" stroke="${border}" stroke-width="1.1"/>
      <text x="${sx + sw / 2}" y="${sy + 15.5}" text-anchor="middle" fill="#e2e8f0" font-family="${FONT}" font-size="10.5" font-weight="800">${escapeXml(s.timeLabel)}</text>
      <text x="${sx + sw / 2}" y="${sy + 26}" text-anchor="middle" fill="${subColor}" font-family="${FONT}" font-size="8.5" font-weight="800" letter-spacing="0.5">${escapeXml(s.tag)}</text>
      ${slotIcon}
      <text x="${sx + sw / 2}" y="${sy + 66}" text-anchor="middle" fill="#f8fafc" font-family="${FONT}" font-size="13.5" font-weight="800">${s.temp !== null ? `${s.temp}°F` : '--'}</text>
      <text x="${sx + sw / 2}" y="${sy + 78}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="9.5" font-weight="600">${s.rainChance}% rain</text>
    `;
  }).join('');

  return `
    <g>
      <rect x="${wx}" y="${wy}" width="${ww}" height="${wh}" rx="16" fill="#111b31" stroke="#1e293b" stroke-width="1.5"/>
      <path d="M ${wx + 16} ${wy} L ${wx + ww - 16} ${wy}" stroke="url(#weatherTopGrad)" stroke-width="3" stroke-linecap="round"/>

      <text x="${wx + 16}" y="${wy + 23}" fill="#38bdf8" font-family="${FONT}" font-size="9.5" font-weight="800" letter-spacing="1.0">COURT WEATHER</text>
      <rect x="${vPillX}" y="${wy + 10.5}" width="${vPillW}" height="17" rx="8.5" fill="${wData.verdict.bg}" stroke="${wData.verdict.border}" stroke-width="1"/>
      <text x="${vPillX + vPillW / 2}" y="${wy + 22}" text-anchor="middle" fill="${wData.verdict.color}" font-family="${FONT}" font-size="8.6" font-weight="800" letter-spacing="0.4">${escapeXml(vLabel)}</text>

      ${primaryIcon}
      <text x="${wx + 56}" y="${wy + 57}" fill="#f8fafc" font-family="${FONT}" font-size="22" font-weight="800">${tempLabel}</text>
      <text x="${wx + 56}" y="${wy + 73}" fill="#cbd5e1" font-family="${FONT}" font-size="10.8" font-weight="600">${escapeXml(truncateText(wData.conditionLine || '', 34))}</text>

      ${chipsSvg}
      ${slotsSvg}
    </g>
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
    ? (options?.weather ? { ...dataOrSchedule, weather: buildCompactWeatherData(options.weather) } : dataOrSchedule)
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

      let streakSvg = '';
      if (court.streakNote) {
        const sy = cardY + (isSet1 ? 186 : 166);
        const textW = court.streakNote.length * 6.4;
        const iconX = Math.round(vsCx - textW / 2 - 1);
        streakSvg = `
          <g>
            ${renderFlameSvg(iconX, sy - 4)}
            <text x="${vsCx + 6}" y="${sy}" text-anchor="middle" fill="#fbbf24" font-family="${FONT}" font-size="11.5" font-weight="700">${escapeXml(court.streakNote)}</text>
          </g>
        `;
      }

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
  const subLine = subParts.join(data.weather ? ' • ' : '  •  ');
  const maxSubChars = data.weather ? 74 : 104;
  const subFontSize = data.weather && subLine.length > 52 ? 14 : 15.5;
  const weatherCardSvg = renderHeaderWeatherCard(data.weather);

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
    <linearGradient id="weatherTopGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#fbbf24"/>
      <stop offset="50%" stop-color="#38bdf8"/>
      <stop offset="100%" stop-color="#10b981"/>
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
  <text x="${padX}" y="44" fill="#bef264" font-family="${FONT}" font-size="13" font-weight="800" letter-spacing="2.2">${escapeXml(truncateText(groupTag, data.weather ? 44 : 72))}</text>
  <text x="${padX}" y="86" fill="#f8fafc" font-family="${FONT}" font-size="36" font-weight="800">${mainTitle}</text>
  <text x="${padX}" y="116" fill="#94a3b8" font-family="${FONT}" font-size="${subFontSize}" font-weight="600">${escapeXml(truncateText(subLine, maxSubChars))}</text>

  ${weatherCardSvg}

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
  const headline = options?.captionTitle
    ? String(options.captionTitle).trim()
    : '🎾 *All spots filled!* Matchups & Ball Duty attached.';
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
  lines.push(headline);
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
 * Dispatches matchups to WhatsApp as an infographic PNG (with concise Ball Duty caption
 * and compact header weather summary), or plain text when `textOnly` is true or rendering fails.
 */
async function sendMatchupsAnnouncement(sock, chatId, schedule, options = {}) {
  const { sendMessageAndRecord } = require('./botMessage');
  const { pinMatchupsInfographic } = require('./pollPinning');
  const headerText = stripInvisible(options?.headerText || options?.whenHeader || '');
  const headerPrefix = headerText ? `📅 ${headerText}\n\n` : '';
  const textBody = headerPrefix + formatMatchups(schedule, options);
  const sendOpts = options?.quoted ? { quoted: options.quoted } : undefined;

  if (options?.textOnly) {
    let sent = null;
    if (sock && chatId) {
      sent = await sendMessageAndRecord(sock, chatId, { text: textBody }, sendOpts);
    }
    return { mode: 'text', text: textBody, sent, messageKey: sent?.key || null };
  }

  try {
    const weatherPromise = fetchMatchupsWeather({
      chatId,
      headerText,
      weather: options?.weather,
      skipWeather: options?.skipWeather,
      weatherLocation: options?.weatherLocation,
      fetchImpl: options?.fetchImpl,
      timeoutMs: options?.timeoutMs,
      now: options?.now,
      allowLiveWeatherInTests: options?.allowLiveWeatherInTests
    });

    const cardData = buildMatchupsCardData(schedule, {
      chatId,
      headerText,
      prebookedCourts: options?.prebookedCourts,
      ratingMap: options?.ratingMap
    });

    const avatarPromise = sock
      ? fetchAvatarsForPlayers(sock, cardData.avatarTargets).catch(() => {})
      : Promise.resolve();

    const [compactWeather] = await Promise.all([weatherPromise, avatarPromise]);
    if (compactWeather) {
      cardData.weather = compactWeather;
    }

    const { buffer, svg } = renderMatchupsInfographic(cardData);
    const caption = formatMatchupsCaption(schedule, {
      headerText,
      captionTitle: options?.captionTitle
    });

    let sent = null;
    if (sock && chatId) {
      sent = await sendMessageAndRecord(sock, chatId, { image: buffer, caption }, sendOpts);
    }
    let pinResult = null;
    if (sent && options?.pollState && options?.pin !== false) {
      pinResult = await pinMatchupsInfographic(sock, chatId, sent, {
        pollState: options.pollState,
        slot: options.slot || null,
        sessionStates: options.sessionStates || null,
        context: options.context || null,
        persistPolls: options.persistPolls || options.context?.persistPolls || null,
        pinDelayMs: options.pinDelayMs,
        postUnpinGapMs: options.postUnpinGapMs,
        ackTimeoutMs: options.ackTimeoutMs
      });
    }
    return { mode: 'image', image: buffer, caption, svg, text: textBody, data: cardData, sent, messageKey: sent?.key || null, pinResult };
  } catch (err) {
    console.error('[matchupsCard] Failed to render/send infographic, falling back to text:', err.message);
    let sent = null;
    if (sock && chatId) {
      sent = await sendMessageAndRecord(sock, chatId, { text: textBody }, sendOpts);
    }
    return { mode: 'text', text: textBody, sent, messageKey: sent?.key || null };
  }
}

module.exports = {
  parseMatchupsArgs,
  buildCompactWeatherData,
  fetchMatchupsWeather,
  buildMatchupsCardData,
  renderMatchupsInfographic,
  formatMatchupsCaption,
  sendMatchupsAnnouncement
};
