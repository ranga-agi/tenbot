/**
 * Weather forecasts & hourly play-window infographics via Open-Meteo
 * (https://open-meteo.com -- free, no API key required).
 * Renders crisp PNG infographics using @resvg/resvg-js (°F, mph, inches).
 */

const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');
const groupsConfig = require('./groupsConfig');
const courtsConfig = require('./courtsConfig');
const { parseLatLon, formatLatLon } = require('./weatherCoords');
const { sendMessageAndRecord } = require('./botMessage');

const DEFAULT_LOCATION = 'San Jose, CA';
const DEFAULT_TIMEZONE = 'America/Los_Angeles';

const BUNDLED_FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const BUNDLED_FONT_FILES = [
  'Inter_400Regular.ttf',
  'Inter_600SemiBold.ttf',
  'Inter_700Bold.ttf',
  'Inter_800ExtraBold.ttf'
]
  .map((file) => path.join(BUNDLED_FONT_DIR, file))
  .filter((filePath) => fs.existsSync(filePath));

const WEATHER_CODES = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Freezing drizzle',
  57: 'Freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Freezing rain',
  67: 'Heavy freezing rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Rain showers',
  81: 'Moderate showers',
  82: 'Heavy showers',
  85: 'Snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm w/ hail',
  99: 'Heavy thunderstorm'
};

function stripEmojiForSvg(str) {
  return String(str ?? '').replace(/[\uD800-\uDFFF\uFE0F\u200D]/g, '');
}

function escapeXml(str) {
  return stripEmojiForSvg(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getWeatherIconType(code, isNight = false) {
  const c = Number(code);
  if (c === 0 || c === 1) return isNight ? 'night' : 'clear';
  if (c === 2) return isNight ? 'night_cloudy' : 'partly_cloudy';
  if (c === 3) return 'cloudy';
  if (c === 45 || c === 48) return 'fog';
  if ([51, 53, 55, 56, 57].includes(c)) return 'drizzle';
  if ([61, 63, 65, 66, 67, 80, 81, 82].includes(c)) return 'rain';
  if ([71, 73, 75, 77, 85, 86].includes(c)) return 'snow';
  if ([95, 96, 99].includes(c)) return 'thunderstorm';
  return isNight ? 'night_cloudy' : 'partly_cloudy';
}

function getWeatherEmoji(code, isNight = false) {
  const type = getWeatherIconType(code, isNight);
  switch (type) {
    case 'clear': return '☀️';
    case 'night': return '🌙';
    case 'partly_cloudy': return '⛅';
    case 'night_cloudy': return '☁️';
    case 'cloudy': return '☁️';
    case 'fog': return '🌫️';
    case 'drizzle': return '🌦️';
    case 'rain': return '🌧️';
    case 'snow': return '❄️';
    case 'thunderstorm': return '⛈️';
    default: return '🌤️';
  }
}

function degreesToCompass(deg) {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return null;
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const norm = ((deg % 360) + 360) % 360;
  return dirs[Math.round(norm / 45) % 8];
}

function getUvLevelLabel(uv) {
  if (typeof uv !== 'number' || !Number.isFinite(uv)) return null;
  if (uv >= 11) return 'Extreme';
  if (uv >= 8) return 'Very High';
  if (uv >= 6) return 'High';
  if (uv >= 3) return 'Mod';
  return 'Low';
}

function getAqiLevelLabel(aqi) {
  if (typeof aqi !== 'number' || !Number.isFinite(aqi)) return null;
  if (aqi >= 201) return 'Very Unhealthy';
  if (aqi >= 151) return 'Unhealthy';
  if (aqi >= 101) return 'Sensitive';
  if (aqi >= 51) return 'Moderate';
  return 'Good';
}

function renderWindDirectionArrowSvg(deg, cx, cy, color = '#94a3b8', scale = 1) {
  if (typeof deg !== 'number' || !Number.isFinite(deg)) return '';
  // Meteorological wind direction indicates where wind blows FROM; add 180° to point where wind travels TO.
  const travelDeg = Math.round(((deg + 180) % 360 + 360) % 360);
  return `<g transform="translate(${cx.toFixed(1)}, ${cy.toFixed(1)}) rotate(${travelDeg}) scale(${scale})"><path d="M0,-6.5 L4.4,4.8 L0,2.1 L-4.4,4.8 Z" fill="${color}"/></g>`;
}

function getTipPalette(tone) {
  if (tone === 'bad') return { bg: '#450a0a', border: '#dc2626', text: '#fca5a5' };
  if (tone === 'warn') return { bg: '#451a03', border: '#d97706', text: '#fcd34d' };
  if (tone === 'good') return { bg: '#052e16', border: '#16a34a', text: '#6ee7b7' };
  return { bg: '#0f172a', border: 'rgba(56, 189, 248, 0.42)', text: '#bae6fd' };
}

function getZoneParts(dateInput = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const safeTz = timeZone || DEFAULT_TIMEZONE;
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: safeTz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23'
    });
  } catch (_) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: DEFAULT_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23'
    });
  }
  const parts = fmt.formatToParts(d);
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10);
  const day = parseInt(map.day, 10);
  const hour = parseInt(map.hour, 10) % 24;
  const minute = parseInt(map.minute, 10);
  const dateKey = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return {
    year,
    month,
    day,
    hour,
    minute,
    decimalHour: hour + minute / 60,
    weekday: map.weekday || '',
    dateKey
  };
}

const WEEKDAY_LOOKUP = {
  sun: 0, sunday: 0, sundays: 0,
  mon: 1, monday: 1, mondays: 1,
  tue: 2, tues: 2, tuesday: 2, tuesdays: 2,
  wed: 3, wednesday: 3, wednesdays: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4, thursdays: 4,
  fri: 5, friday: 5, fridays: 5,
  sat: 6, saturday: 6, saturdays: 6
};

function parseScheduleDays(daysInput) {
  if (Array.isArray(daysInput)) {
    return [...new Set(daysInput.map((d) => Number(d)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))];
  }
  const s = String(daysInput || '').trim().toLowerCase();
  if (!s || s === 'everyday' || s === 'daily' || s === 'all') return [0, 1, 2, 3, 4, 5, 6];
  if (s === 'weekdays' || s === 'weekday') return [1, 2, 3, 4, 5];
  if (s === 'weekends' || s === 'weekend') return [0, 6];
  const days = new Set();
  for (const tok of s.split(/[\s,/]+/)) {
    if (WEEKDAY_LOOKUP[tok] !== undefined) days.add(WEEKDAY_LOOKUP[tok]);
  }
  return days.size > 0 ? [...days] : [0, 1, 2, 3, 4, 5, 6];
}

function zonedDateTimeToMs(dateKey, hour, minute = 0, timeZone = DEFAULT_TIMEZONE) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  const targetUtcEquivalent = Date.UTC(y, m - 1, d, hour, minute, 0);
  let guess = targetUtcEquivalent;
  for (let i = 0; i < 2; i++) {
    const p = getZoneParts(new Date(guess), timeZone);
    const pUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0);
    const diff = targetUtcEquivalent - pUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function formatHourShort(hour24) {
  const h = ((Math.round(hour24) % 24) + 24) % 24;
  if (h === 0) return '12a';
  if (h === 12) return '12p';
  return h > 12 ? `${h - 12}p` : `${h}a`;
}

function formatDecimalTime(decimalHour) {
  const totalMins = Math.round(((decimalHour % 24) + 24) % 24 * 60);
  const h24 = Math.floor(totalMins / 60) % 24;
  const mins = totalMins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mins).padStart(2, '0')} ${period}`;
}

function parseClockToDecimal(isoDateTimeStr) {
  if (!isoDateTimeStr || typeof isoDateTimeStr !== 'string') return null;
  const m = isoDateTimeStr.match(/T(\d{2}):(\d{2})/);
  if (!m) return null;
  return parseInt(m[1], 10) + parseInt(m[2], 10) / 60;
}

function formatDateHeading(dateKey, todayDateKey) {
  if (!dateKey) return '';
  const [y, m, d] = dateKey.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const label = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric'
  }).format(utcDate);

  if (todayDateKey) {
    if (dateKey === todayDateKey) return `Today • ${label}`;
    const [ty, tm, td] = todayDateKey.split('-').map(Number);
    const tomorrowUtc = new Date(Date.UTC(ty, tm - 1, td + 1, 12, 0, 0));
    const tomKey = tomorrowUtc.toISOString().slice(0, 10);
    if (dateKey === tomKey) return `Tomorrow • ${label}`;
  }
  return label;
}

function formatShortDayName(dateKey, todayDateKey) {
  if (!dateKey) return '';
  if (todayDateKey && dateKey === todayDateKey) return 'Today';
  const [y, m, d] = dateKey.split('-').map(Number);
  const utcDate = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short' }).format(utcDate);
}

function parseTimeComponents(rawHour, rawMin, rawAmPm) {
  const hRaw = parseInt(rawHour, 10);
  const mRaw = rawMin !== undefined && rawMin !== null && rawMin !== '' ? parseInt(rawMin, 10) : 0;
  if (!Number.isFinite(hRaw) || !Number.isFinite(mRaw) || mRaw < 0 || mRaw > 59) return null;
  const meridiem = rawAmPm ? rawAmPm.toLowerCase() : null;
  if (meridiem) {
    if (hRaw < 1 || hRaw > 12) return null;
    let h = hRaw;
    if (meridiem === 'pm' && h < 12) h += 12;
    if (meridiem === 'am' && h === 12) h = 0;
    return { hour: h, minute: mRaw, rawHour: hRaw, meridiem, hasMeridiem: true };
  }
  if (hRaw < 0 || hRaw > 23) return null;
  return { hour: hRaw, minute: mRaw, rawHour: hRaw, meridiem: null, hasMeridiem: false };
}

function extractTimeRangeFromText(inputText) {
  let remaining = String(inputText || '');

  const makeRangeObj = (startDec, endDec, isSingleTime = false) => {
    const clampedStart = Math.max(0, Math.min(23.5, startDec));
    const clampedEnd = Math.max(clampedStart + 0.25, Math.min(24, endDec));
    const startLabel = formatDecimalTime(clampedStart);
    const endLabel = clampedEnd >= 24 ? '12:00 AM' : formatDecimalTime(clampedEnd);
    return {
      startHourDecimal: clampedStart,
      endHourDecimal: clampedEnd,
      startLabel,
      endLabel,
      label: `${startLabel} – ${endLabel}`,
      isSingleTime
    };
  };

  // 1. Explicit range: "from 6pm to 8pm", "between 6pm and 8pm", "6-8pm", "6:30pm - 8:30pm", "18:00-20:00"
  const rangeRegex = /(?:(?:from|between)\s+)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\s*(?:-|–|—|\bto\b|\band\b|\bthrough\b|\bthru\b)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i;
  const rm = remaining.match(rangeRegex);
  if (rm) {
    const hasColon = Boolean(rm[2] || rm[5]);
    const hasMeridiem = Boolean(rm[3] || rm[6]);
    const usesBetweenAnd = /\bbetween\b/i.test(rm[0]) || !/\band\b/i.test(rm[0]);
    if ((hasColon || hasMeridiem) && usesBetweenAnd) {
      const startTok = parseTimeComponents(rm[1], rm[2], rm[3]);
      const endTok = parseTimeComponents(rm[4], rm[5], rm[6]);
      if (startTok && endTok) {
        let startHour = startTok.hour;
        let endHour = endTok.hour;

        if (!startTok.hasMeridiem && endTok.hasMeridiem && startTok.rawHour <= 12) {
          if (endTok.meridiem === 'pm') {
            if (endTok.rawHour === 12) {
              startHour = startTok.rawHour; // e.g. 10-12pm -> 10am-12pm
            } else if (startTok.rawHour === 12) {
              startHour = 12; // 12-2pm -> 12pm-2pm
            } else {
              startHour = startTok.rawHour > endTok.rawHour ? startTok.rawHour : startTok.rawHour + 12; // 6-8pm vs 11-1pm
            }
          } else {
            startHour = startTok.rawHour === 12 ? 0 : startTok.rawHour; // 8-10am
          }
        } else if (startTok.hasMeridiem && !endTok.hasMeridiem && endTok.rawHour <= 12 && !rm[5]) {
          if (startTok.meridiem === 'pm') {
            endHour = endTok.rawHour === 12 ? 24 : endTok.rawHour + 12;
          } else {
            endHour = endTok.rawHour < startTok.rawHour ? endTok.rawHour + 12 : endTok.rawHour;
          }
        }

        const startDec = startHour + startTok.minute / 60;
        let endDec = endHour + endTok.minute / 60;
        if (endDec === 0 && startDec >= 12) endDec = 24;
        if (endDec > startDec && endDec <= 24) {
          remaining = remaining.replace(rm[0], ' ');
          return { timeRange: makeRangeObj(startDec, endDec, false), remaining };
        }
      }
    }
  }

  // 2. Single time expression: "7pm", "9:30am", "18:30" (requires am/pm or :mm)
  const singleRegex = /(?:@|\bat\b)?\s*\b(?:(\d{1,2})(?::(\d{2}))?\s*(am|pm)|([01]?\d|2[0-3]):([0-5]\d))\b/i;
  const sm = remaining.match(singleRegex);
  if (sm) {
    const tok = sm[3]
      ? parseTimeComponents(sm[1], sm[2], sm[3])
      : parseTimeComponents(sm[4], sm[5], null);
    if (tok) {
      const startDec = tok.hour + tok.minute / 60;
      const endDec = Math.min(24, startDec + 1.5);
      remaining = remaining.replace(sm[0], ' ');
      return { timeRange: makeRangeObj(startDec, endDec, true), remaining };
    }
  }

  return { timeRange: null, remaining };
}

/**
 * Parses an optional day/date token, time/time-range, and location out of "!weather [args]".
 * E.g.:
 *   "" -> { location: null, targetDateKey: null, dayQueryLabel: null, timeRange: null }
 *   "Sunnyvale" -> { location: "Sunnyvale", targetDateKey: null, dayQueryLabel: null, timeRange: null }
 *   "tomorrow 6pm-8pm Sunnyvale" -> { location: "Sunnyvale", targetDateKey: "YYYY-MM-DD", timeRange: { ... } }
 */
function parseWeatherQuery(rawArg = '', now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const input = String(rawArg || '').trim();
  if (!input) return { location: null, targetDateKey: null, dayQueryLabel: null, timeRange: null };

  const zoneNow = getZoneParts(now, timeZone);
  const addDays = (offset) => {
    const dt = new Date(Date.UTC(zoneNow.year, zoneNow.month - 1, zoneNow.day + offset, 12, 0, 0));
    return dt.toISOString().slice(0, 10);
  };

  let remaining = input;
  let targetDateKey = null;
  let dayQueryLabel = null;
  let isBestWindows = false;
  let explicitWeekend = false;

  const bestMatch = remaining.match(/\b(?:best(?:\s+(?:play\s+)?(?:times?|windows?|hours?))?|top\s+(?:play\s+)?(?:times?|windows?))\b/i);
  if (bestMatch) {
    isBestWindows = true;
    remaining = remaining.replace(bestMatch[0], ' ');
  }

  const weekendMatch = remaining.match(/\bweekend\b/i);
  if (weekendMatch) {
    isBestWindows = true;
    explicitWeekend = true;
    remaining = remaining.replace(weekendMatch[0], ' ');
  }

  // 1. YYYY-MM-DD
  const isoMatch = remaining.match(/\b(\d{4}-\d{1,2}-\d{1,2})\b/);
  if (isoMatch) {
    const [yy, mm, dd] = isoMatch[1].split('-').map(Number);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      targetDateKey = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
      dayQueryLabel = isoMatch[1];
      remaining = remaining.replace(isoMatch[0], ' ');
    }
  }

  // 2. MM/DD or MM/DD/YYYY
  if (!targetDateKey) {
    const slashMatch = remaining.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
    if (slashMatch) {
      const mm = parseInt(slashMatch[1], 10);
      const dd = parseInt(slashMatch[2], 10);
      let yy = slashMatch[3] ? parseInt(slashMatch[3], 10) : zoneNow.year;
      if (yy < 100) yy += 2000;
      if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
        if (!slashMatch[3]) {
          const candidate = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
          if (candidate < zoneNow.dateKey && zoneNow.month === 12 && mm === 1) {
            yy += 1;
          }
        }
        targetDateKey = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        dayQueryLabel = slashMatch[0];
        remaining = remaining.replace(slashMatch[0], ' ');
      }
    }
  }

  // 2b. Month + Day (e.g. "Dec 3", "December 3rd", "Dec 3, 2026") or Day + Month (e.g. "3 Dec", "3rd December")
  if (!targetDateKey) {
    const monthLookup = {
      jan: 1, january: 1,
      feb: 2, february: 2,
      mar: 3, march: 3,
      apr: 4, april: 4,
      may: 5,
      jun: 6, june: 6,
      jul: 7, july: 7,
      aug: 8, august: 8,
      sep: 9, sept: 9, september: 9,
      oct: 10, october: 10,
      nov: 11, november: 11,
      dec: 12, december: 12
    };
    const monthNamesAlt = 'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';
    const monthFirstRe = new RegExp(
      '\\b(' + monthNamesAlt + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?!(?:\\s*(?::\\d{2}|am|pm))|\\s*[-–—]\\s*\\d+(?::\\d{2})?\\s*(?:am|pm))\\b(?:\\s*,?\\s*(\\d{4})\\b)?',
      'i'
    );
    const dayFirstRe = new RegExp(
      '\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(' + monthNamesAlt + ')\\.?\\b(?:\\s*,?\\s*(\\d{4})\\b)?',
      'i'
    );

    let mm = null;
    let dd = null;
    let yy = zoneNow.year;
    let explicitYear = false;
    let matchedToken = null;

    const mfMatch = remaining.match(monthFirstRe);
    const dfMatch = mfMatch ? null : remaining.match(dayFirstRe);
    if (mfMatch) {
      mm = monthLookup[mfMatch[1].toLowerCase()];
      dd = parseInt(mfMatch[2], 10);
      if (mfMatch[3]) {
        yy = parseInt(mfMatch[3], 10);
        explicitYear = true;
      }
      matchedToken = mfMatch[0];
    } else if (dfMatch) {
      dd = parseInt(dfMatch[1], 10);
      mm = monthLookup[dfMatch[2].toLowerCase()];
      if (dfMatch[3]) {
        yy = parseInt(dfMatch[3], 10);
        explicitYear = true;
      }
      matchedToken = dfMatch[0];
    }

    if (mm && dd >= 1 && dd <= 31) {
      if (!explicitYear) {
        const candidate = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        if (candidate < zoneNow.dateKey && zoneNow.month >= 11 && mm <= 2) {
          yy += 1;
        }
      }
      const maxDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      if (dd <= maxDay) {
        targetDateKey = `${yy}-${String(mm).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
        dayQueryLabel = matchedToken.trim();
        remaining = remaining.replace(matchedToken, ' ');
      }
    }
  }

  // 3. Relative day words (today, tonight, tomorrow, tom)
  if (!targetDateKey) {
    const relMatch = remaining.match(/\b(today|tonight|tomorrow|tom)\b/i);
    if (relMatch) {
      const tok = relMatch[1].toLowerCase();
      targetDateKey = (tok === 'tomorrow' || tok === 'tom') ? addDays(1) : addDays(0);
      dayQueryLabel = relMatch[1];
      remaining = remaining.replace(relMatch[0], ' ');
    }
  }

  // 4. Weekday names
  if (!targetDateKey) {
    const dayMap = {
      sun: 0, sunday: 0,
      mon: 1, monday: 1,
      tue: 2, tues: 2, tuesday: 2,
      wed: 3, wednesday: 3,
      thu: 4, thur: 4, thurs: 4, thursday: 4,
      fri: 5, friday: 5,
      sat: 6, saturday: 6
    };
    const wdMatch = remaining.match(/\b(sunday|monday|tuesday|tues|wednesday|thursday|thurs|friday|saturday|mon|tue|wed|thu|fri|sat|sun(?!\s+(?:city|valley|lakes?|river|prairie|harbor|beach)))\b/i);
    if (wdMatch) {
      const targetIdx = dayMap[wdMatch[1].toLowerCase()];
      const todayUtc = new Date(Date.UTC(zoneNow.year, zoneNow.month - 1, zoneNow.day, 12, 0, 0));
      const todayIdx = todayUtc.getUTCDay();
      let diff = (targetIdx - todayIdx + 7) % 7;
      targetDateKey = addDays(diff);
      dayQueryLabel = wdMatch[1];
      remaining = remaining.replace(wdMatch[0], ' ');
    }
  }

  // 5. Optional time range or single time (parsed after dates so 12/05 or 2026-12-05 don't interfere)
  const timeParsed = extractTimeRangeFromText(remaining);
  const timeRange = timeParsed.timeRange;
  remaining = timeParsed.remaining;

  remaining = remaining
    .replace(/\b(?:for|on|in|at|from|between)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .trim();

  const result = {
    location: remaining || null,
    targetDateKey,
    dayQueryLabel,
    timeRange
  };
  if (isBestWindows) {
    result.isBestWindows = true;
    result.bestScope = explicitWeekend ? 'weekend' : (targetDateKey ? 'day' : 'upcoming');
  }
  return result;
}

const WEATHER_HTTP_HEADERS = {
  'User-Agent': 'Tenbot/1.0 (https://github.com/tenbot; tennis-weather)',
  Accept: 'application/json'
};

async function fetchWithTimeout(fetchFn, url, fetchOptions = {}, timeoutMs = 4500) {
  if (!timeoutMs || timeoutMs <= 0 || typeof AbortController === 'undefined' || fetchOptions.signal) {
    return fetchFn(url, fetchOptions);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetchFn(url, { ...fetchOptions, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function computeSunTimesForDate(dateKey, lat, lon, timeZone = DEFAULT_TIMEZONE) {
  if (!dateKey || typeof lat !== 'number' || typeof lon !== 'number') {
    return { sunrise: null, sunset: null, sunriseDecimal: null, sunsetDecimal: null };
  }
  const [y, m, d] = dateKey.split('-').map(Number);
  if (!y || !m || !d) return { sunrise: null, sunset: null, sunriseDecimal: null, sunsetDecimal: null };
  const utcNoon = Date.UTC(y, m - 1, d, 12, 0, 0);
  const startYear = Date.UTC(y, 0, 1, 0, 0, 0);
  const doy = Math.floor((utcNoon - startYear) / 86400000) + 1;
  const rad = Math.PI / 180;
  const deg = 180 / Math.PI;
  const gamma = ((2 * Math.PI) / 365) * (doy - 1);
  const eqTime = 229.18 * (
    0.000075 +
    0.001868 * Math.cos(gamma) -
    0.032077 * Math.sin(gamma) -
    0.014615 * Math.cos(2 * gamma) -
    0.040849 * Math.sin(2 * gamma)
  );
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);
  const zenith = 90.833 * rad;
  const latRad = lat * rad;
  const cosH = (Math.cos(zenith) / (Math.cos(latRad) * Math.cos(decl))) - Math.tan(latRad) * Math.tan(decl);
  if (cosH > 1 || cosH < -1 || !Number.isFinite(cosH)) {
    return { sunrise: null, sunset: null, sunriseDecimal: null, sunsetDecimal: null };
  }
  const ha = Math.acos(cosH) * deg;
  const sunriseUtcMins = 720 - 4 * (lon + ha) - eqTime;
  const sunsetUtcMins = 720 - 4 * (lon - ha) - eqTime;

  const fmtLocal = (utcMins) => {
    const ms = Date.UTC(y, m - 1, d, 0, 0, 0) + Math.round(utcMins * 60000);
    const p = getZoneParts(new Date(ms), timeZone);
    return {
      iso: `${p.dateKey}T${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`,
      dec: p.hour + p.minute / 60
    };
  };
  const sr = fmtLocal(sunriseUtcMins);
  const ss = fmtLocal(sunsetUtcMins);
  return { sunrise: sr.iso, sunset: ss.iso, sunriseDecimal: sr.dec, sunsetDecimal: ss.dec };
}

function estimateSolarWm2(dateKey, hour, lat, lon, timeZone = DEFAULT_TIMEZONE, cloudCover = 0) {
  const sun = computeSunTimesForDate(dateKey, lat, lon, timeZone);
  if (sun.sunriseDecimal === null || sun.sunsetDecimal === null) return 0;
  const hMid = hour + 0.5;
  if (hMid <= sun.sunriseDecimal || hMid >= sun.sunsetDecimal) return 0;
  const dayLen = Math.max(1, sun.sunsetDecimal - sun.sunriseDecimal);
  const phase = ((hMid - sun.sunriseDecimal) / dayLen) * Math.PI;
  const clearSkyPeak = Math.max(260, 820 * Math.cos((Math.abs(lat) * Math.PI) / 180));
  const cloudFrac = Math.max(0, Math.min(1, (cloudCover || 0) / 100));
  const cloudFactor = 1 - 0.75 * Math.pow(cloudFrac, 2);
  return Math.round(clearSkyPeak * Math.sin(phase) * cloudFactor);
}

function buildDailySummariesFromHourly(hourly, lat, lon, timeZone) {
  const byDate = new Map();
  for (const h of hourly) {
    if (!h || !h.date) continue;
    if (!byDate.has(h.date)) byDate.set(h.date, []);
    byDate.get(h.date).push(h);
  }
  const days = [];
  for (const [date, list] of [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const temps = list.map((x) => x.temp).filter((v) => typeof v === 'number');
    const maxTemp = temps.length > 0 ? Math.round(Math.max(...temps)) : null;
    const minTemp = temps.length > 0 ? Math.round(Math.min(...temps)) : null;
    const rainChance = list.length > 0 ? Math.max(...list.map((x) => x.rainChance || 0)) : 0;
    const daytime = list.filter((x) => x.hour >= 9 && x.hour <= 19);
    const pickPool = daytime.length > 0 ? daytime : list;
    const rep = pickPool.reduce((best, cur) => ((cur.weatherCode || 0) > (best.weatherCode || 0) ? cur : best), pickPool[0]);
    const sun = computeSunTimesForDate(date, lat, lon, timeZone);
    days.push({
      date,
      maxTemp,
      minTemp,
      rainChance: Math.round(rainChance),
      weatherCode: rep?.weatherCode ?? 1,
      condition: rep?.condition || WEATHER_CODES[rep?.weatherCode] || 'Partly cloudy',
      sunrise: sun.sunrise,
      sunset: sun.sunset,
      sunriseDecimal: sun.sunriseDecimal,
      sunsetDecimal: sun.sunsetDecimal
    });
  }
  return days.slice(0, 7);
}

function compassToDegrees(dir) {
  if (typeof dir === 'number' && Number.isFinite(dir)) return dir;
  const map = {
    N: 0, NNE: 22.5, NE: 45, ENE: 67.5,
    E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
    S: 180, SSW: 202.5, SW: 225, WSW: 247.5,
    W: 270, WNW: 292.5, NW: 315, NNW: 337.5
  };
  const key = String(dir || '').trim().toUpperCase();
  return map[key] !== undefined ? map[key] : null;
}

function parseNwsWindSpeedMph(str) {
  if (typeof str === 'number') return str;
  const nums = String(str || '').match(/\d+/g);
  if (!nums || nums.length === 0) return 0;
  const vals = nums.map(Number).filter(Number.isFinite);
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function mapNwsForecastToWmo(shortForecast, cloudCover = null) {
  const s = String(shortForecast || '').toLowerCase();
  if (/thunder|t-storm/.test(s)) return 95;
  if (/snow|blizzard|sleet|flurr/.test(s)) return 73;
  if (/freezing rain/.test(s)) return 66;
  if (/heavy rain/.test(s)) return 65;
  if (/shower/.test(s)) return /light|slight|isolated|scattered/.test(s) ? 80 : 81;
  if (/drizzle/.test(s)) return 51;
  if (/rain/.test(s)) return /light|slight|chance/.test(s) ? 61 : 63;
  if (/fog|mist|haze/.test(s)) return 45;
  if (/overcast|cloudy/.test(s) && !/partly|mostly clear|mostly sunny/.test(s)) return 3;
  if (/partly cloudy|partly sunny|mostly cloudy/.test(s)) return 2;
  if (/mostly clear|mostly sunny|few clouds/.test(s)) return 1;
  if (/sunny|clear|fair/.test(s)) return 0;
  if (typeof cloudCover === 'number') {
    if (cloudCover >= 80) return 3;
    if (cloudCover >= 45) return 2;
    if (cloudCover >= 15) return 1;
    return 0;
  }
  return 1;
}

function parseIsoDurationHours(durStr) {
  const m = String(durStr || '').match(/P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
  if (!m) return 1;
  const days = parseInt(m[1] || '0', 10);
  const hours = parseInt(m[2] || '0', 10);
  const mins = parseInt(m[3] || '0', 10);
  return Math.max(1, days * 24 + hours + mins / 60);
}

function buildNwsHourlyGridMap(values, { splitByDuration = false, convert = (v) => v } = {}) {
  const map = new Map();
  if (!Array.isArray(values)) return map;
  for (const item of values) {
    if (!item || item.value === null || item.value === undefined || !item.validTime) continue;
    const [startStr, durStr] = String(item.validTime).split('/');
    const startMs = Date.parse(startStr);
    if (!Number.isFinite(startMs)) continue;
    const durHours = Math.max(1, Math.round(parseIsoDurationHours(durStr)));
    const val = convert(Number(item.value));
    if (!Number.isFinite(val)) continue;
    const perHourVal = splitByDuration ? val / durHours : val;
    for (let offset = 0; offset < durHours; offset++) {
      const hourMs = Math.floor((startMs + offset * 3600000) / 3600000) * 3600000;
      map.set(hourMs, perHourVal);
    }
  }
  return map;
}

function mapMetNoSymbolToWmo(symbolCode) {
  const base = String(symbolCode || '').replace(/_(day|night|polartwilight)$/, '');
  if (base.includes('thunder')) return { code: 95, condition: 'Thunderstorm' };
  if (base.includes('heavysnow') || base.includes('snow')) return { code: 73, condition: 'Snow' };
  if (base.includes('sleet')) return { code: 66, condition: 'Sleet' };
  if (base.includes('heavyrain')) return { code: 65, condition: 'Heavy rain' };
  if (base.includes('lightrainshowers')) return { code: 80, condition: 'Light rain showers' };
  if (base.includes('rainshowers')) return { code: 81, condition: 'Rain showers' };
  if (base.includes('lightrain')) return { code: 61, condition: 'Slight rain' };
  if (base.includes('rain')) return { code: 63, condition: 'Moderate rain' };
  if (base === 'fog') return { code: 45, condition: 'Fog' };
  if (base === 'cloudy') return { code: 3, condition: 'Overcast' };
  if (base === 'partlycloudy') return { code: 2, condition: 'Partly cloudy' };
  if (base === 'fair') return { code: 1, condition: 'Mainly clear' };
  if (base === 'clearsky') return { code: 0, condition: 'Clear sky' };
  return { code: 1, condition: 'Mainly clear' };
}

async function geocodeNominatim(location, fetchFn, timeoutMs = 4500) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&q=${encodeURIComponent(location)}`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: WEATHER_HTTP_HEADERS }, timeoutMs);
  if (!res || !res.ok) throw new Error(`Nominatim geocoding failed: ${res?.status || 'no response'}`);
  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Couldn't find a location matching "${location}"`);
  }
  const first = rows[0];
  const addr = first.address || {};
  const city = addr.city || addr.town || addr.village || addr.municipality || first.name || location;
  const label = [city, addr.state, addr.country].filter(Boolean).join(', ') || first.display_name || location;
  return {
    latitude: Number(first.lat),
    longitude: Number(first.lon),
    timezone: null,
    label
  };
}

async function geocode(location, fetchFn = fetch, options = {}) {
  const coords = parseLatLon(location);
  if (coords) {
    return {
      latitude: coords.latitude,
      longitude: coords.longitude,
      timezone: coords.timezone || null,
      label: coords.label || formatLatLon(coords.latitude, coords.longitude),
      isCoordinateQuery: true
    };
  }
  const timeoutMs = options.timeoutMs ?? 4500;
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1`;
  try {
    const res = await fetchWithTimeout(fetchFn, url, {}, timeoutMs);
    if (!res.ok) throw new Error(`Geocoding request failed: ${res.status}`);
    const data = await res.json();
    if (!data.results || data.results.length === 0) {
      throw new Error(`Couldn't find a location matching "${location}"`);
    }
    const { latitude, longitude, name, admin1, country, timezone } = data.results[0];
    return {
      latitude,
      longitude,
      timezone: timezone || null,
      label: [name, admin1, country].filter(Boolean).join(', ')
    };
  } catch (err) {
    if (/Couldn't find a location matching/.test(err.message)) {
      throw err;
    }
    return geocodeNominatim(location, fetchFn, timeoutMs);
  }
}

async function getNwsForecast(geo, fetchFn, timeoutMs = 6000) {
  const ptUrl = `https://api.weather.gov/points/${Number(geo.latitude).toFixed(4)},${Number(geo.longitude).toFixed(4)}`;
  const ptRes = await fetchWithTimeout(fetchFn, ptUrl, { headers: WEATHER_HTTP_HEADERS }, timeoutMs);
  if (!ptRes || !ptRes.ok) {
    return null;
  }
  const ptData = await ptRes.json();
  const hourlyUrl = ptData?.properties?.forecastHourly;
  const gridUrl = ptData?.properties?.forecastGridData;
  if (!hourlyUrl) return null;

  const [hrRes, gridRes] = await Promise.all([
    fetchWithTimeout(fetchFn, hourlyUrl, { headers: WEATHER_HTTP_HEADERS }, timeoutMs),
    gridUrl
      ? fetchWithTimeout(fetchFn, gridUrl, { headers: WEATHER_HTTP_HEADERS }, timeoutMs).catch(() => null)
      : Promise.resolve(null)
  ]);
  if (!hrRes || !hrRes.ok) return null;
  const hrData = await hrRes.json();
  const periods = hrData?.properties?.periods;
  if (!Array.isArray(periods) || periods.length === 0) return null;

  let qpfMap = new Map();
  let gustMap = new Map();
  let skyMap = new Map();
  let apparentMap = new Map();
  if (gridRes && gridRes.ok) {
    try {
      const gridData = await gridRes.json();
      const gp = gridData?.properties || {};
      qpfMap = buildNwsHourlyGridMap(gp.quantitativePrecipitation?.values, { splitByDuration: true, convert: (mm) => mm / 25.4 });
      gustMap = buildNwsHourlyGridMap(gp.windGust?.values, { convert: (kmh) => kmh * 0.621371 });
      skyMap = buildNwsHourlyGridMap(gp.skyCover?.values);
      apparentMap = buildNwsHourlyGridMap(gp.apparentTemperature?.values, { convert: (c) => (c * 9) / 5 + 32 });
    } catch (_) {
      // Grid data is optional enrichment
    }
  }

  const timeZone = ptData?.properties?.timeZone || geo.timezone || DEFAULT_TIMEZONE;
  const hourly = periods.map((p) => {
    const startMs = Date.parse(p.startTime);
    const hourKey = Math.floor(startMs / 3600000) * 3600000;
    const zp = getZoneParts(new Date(startMs), timeZone);
    const timeStr = `${zp.dateKey}T${String(zp.hour).padStart(2, '0')}:00`;
    const temp = typeof p.temperature === 'number'
      ? (p.temperatureUnit === 'C' ? Math.round((p.temperature * 9) / 5 + 32) : p.temperature)
      : null;
    const dewPoint = typeof p.dewpoint?.value === 'number'
      ? Number(((p.dewpoint.value * 9) / 5 + 32).toFixed(1))
      : null;
    const humidity = typeof p.relativeHumidity?.value === 'number' ? p.relativeHumidity.value : null;
    const rainChance = typeof p.probabilityOfPrecipitation?.value === 'number' ? p.probabilityOfPrecipitation.value : 0;
    const precipIn = Number((qpfMap.get(hourKey) ?? 0).toFixed(3));
    const windMph = Number(parseNwsWindSpeedMph(p.windSpeed).toFixed(1));
    const gustVal = gustMap.get(hourKey);
    const gustMph = Number((typeof gustVal === 'number' ? Math.max(windMph, gustVal) : Math.round(windMph * 1.4)).toFixed(1));
    const windDirDeg = compassToDegrees(p.windDirection);
    const windDirLabel = p.windDirection || degreesToCompass(windDirDeg);
    const cloudCover = skyMap.has(hourKey) ? Math.round(skyMap.get(hourKey)) : null;
    const feelsLike = apparentMap.has(hourKey) ? Number(apparentMap.get(hourKey).toFixed(1)) : temp;
    const code = mapNwsForecastToWmo(p.shortForecast, cloudCover);
    const condition = WEATHER_CODES[code] || p.shortForecast || 'Clear';
    const solarWm2 = estimateSolarWm2(zp.dateKey, zp.hour, geo.latitude, geo.longitude, timeZone, cloudCover ?? 25);

    return {
      time: timeStr,
      date: zp.dateKey,
      hour: zp.hour,
      temp,
      feelsLike,
      rainChance,
      precipIn,
      windMph,
      gustMph,
      windDirDeg,
      windDirLabel,
      dewPoint,
      humidity,
      uvIndex: null,
      solarWm2,
      aqi: null,
      weatherCode: code,
      condition,
      cloudCover
    };
  });

  return {
    label: geo.label,
    sourceLabel: 'NWS Hourly Forecast',
    timezone: timeZone,
    latitude: geo.latitude,
    longitude: geo.longitude,
    days: buildDailySummariesFromHourly(hourly, geo.latitude, geo.longitude, timeZone),
    hourly
  };
}

async function getMetNoForecast(geo, fetchFn, timeoutMs = 6000) {
  const url = `https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=${Number(geo.latitude).toFixed(4)}&lon=${Number(geo.longitude).toFixed(4)}`;
  const res = await fetchWithTimeout(fetchFn, url, { headers: WEATHER_HTTP_HEADERS }, timeoutMs);
  if (!res || !res.ok) {
    throw new Error(`MET Norway forecast request failed: ${res?.status || 'no response'}`);
  }
  const data = await res.json();
  const series = data?.properties?.timeseries;
  if (!Array.isArray(series) || series.length === 0) {
    throw new Error('MET Norway forecast returned empty timeseries');
  }

  const timeZone = geo.timezone || DEFAULT_TIMEZONE;
  const hourlyMap = new Map();

  for (let i = 0; i < series.length; i++) {
    const entry = series[i];
    const startMs = Date.parse(entry.time);
    if (!Number.isFinite(startMs)) continue;
    const nextMs = i + 1 < series.length ? Date.parse(series[i + 1].time) : startMs + 3600000;
    const stepHours = Math.max(1, Math.min(6, Math.round((nextMs - startMs) / 3600000)));

    const inst = entry.data?.instant?.details || {};
    const next1 = entry.data?.next_1_hours || null;
    const next6 = entry.data?.next_6_hours || null;
    const block = next1 || next6 || entry.data?.next_12_hours || {};
    const sym = block?.summary?.symbol_code || '';
    const mapped = mapMetNoSymbolToWmo(sym);

    const temp = typeof inst.air_temperature === 'number' ? Number(((inst.air_temperature * 9) / 5 + 32).toFixed(1)) : null;
    const feelsLike = typeof inst.apparent_air_temperature === 'number'
      ? Number(((inst.apparent_air_temperature * 9) / 5 + 32).toFixed(1))
      : temp;
    const dewPoint = typeof inst.dew_point_temperature === 'number'
      ? Number(((inst.dew_point_temperature * 9) / 5 + 32).toFixed(1))
      : null;
    const humidity = typeof inst.relative_humidity === 'number' ? Math.round(inst.relative_humidity) : null;
    const cloudCover = typeof inst.cloud_area_fraction === 'number' ? Math.round(inst.cloud_area_fraction) : null;
    const windMph = typeof inst.wind_speed === 'number' ? Number((inst.wind_speed * 2.23694).toFixed(1)) : 0;
    const gustMph = typeof inst.wind_speed_of_gust === 'number'
      ? Number((inst.wind_speed_of_gust * 2.23694).toFixed(1))
      : Number((windMph * 1.35).toFixed(1));
    const windDirDeg = typeof inst.wind_from_direction === 'number' ? Math.round(inst.wind_from_direction) : null;
    const windDirLabel = degreesToCompass(windDirDeg);

    const precipMmTotal = block?.details?.precipitation_amount ?? 0;
    const precipMmPerHr = stepHours > 1 && !next1 ? (precipMmTotal / stepHours) : precipMmTotal;
    const precipIn = Number((precipMmPerHr / 25.4).toFixed(3));

    let rainChance = block?.details?.probability_of_precipitation;
    if (typeof rainChance !== 'number') {
      if (precipMmPerHr >= 1.0) rainChance = 80;
      else if (precipMmPerHr >= 0.2) rainChance = 60;
      else if (precipMmPerHr > 0) rainChance = 35;
      else if (mapped.code >= 51) rainChance = 40;
      else if (mapped.code === 3) rainChance = 15;
      else rainChance = 5;
    }

    for (let offset = 0; offset < stepHours; offset++) {
      const ms = startMs + offset * 3600000;
      const zp = getZoneParts(new Date(ms), timeZone);
      const timeStr = `${zp.dateKey}T${String(zp.hour).padStart(2, '0')}:00`;
      if (hourlyMap.has(timeStr)) continue;
      const solarWm2 = estimateSolarWm2(zp.dateKey, zp.hour, geo.latitude, geo.longitude, timeZone, cloudCover ?? 25);
      hourlyMap.set(timeStr, {
        time: timeStr,
        date: zp.dateKey,
        hour: zp.hour,
        temp,
        feelsLike,
        rainChance: Math.round(rainChance),
        precipIn,
        windMph,
        gustMph,
        windDirDeg,
        windDirLabel,
        dewPoint,
        humidity,
        uvIndex: typeof inst.ultraviolet_index_clear_sky === 'number' ? Number(inst.ultraviolet_index_clear_sky.toFixed(1)) : null,
        solarWm2,
        aqi: null,
        weatherCode: mapped.code,
        condition: mapped.condition,
        cloudCover
      });
    }
  }

  const hourly = [...hourlyMap.values()].sort((a, b) => (a.time < b.time ? -1 : (a.time > b.time ? 1 : 0)));
  return {
    label: geo.label,
    sourceLabel: 'MET Norway Forecast',
    timezone: timeZone,
    latitude: geo.latitude,
    longitude: geo.longitude,
    days: buildDailySummariesFromHourly(hourly, geo.latitude, geo.longitude, timeZone),
    hourly
  };
}

/**
 * Returns a 7-day daily + hourly forecast in °F, mph, and inches for the given location.
 * Primary: Open-Meteo (fast timeout) -> Fallback: NWS (US) -> MET Norway (Global).
 */
async function getForecast(location = DEFAULT_LOCATION, options = {}) {
  const fetchFn = options.fetchImpl || fetch;
  const timeoutMs = options.timeoutMs ?? 4500;
  const fallbackTimeoutMs = options.fallbackTimeoutMs ?? 6000;
  const geo = await geocode(location || DEFAULT_LOCATION, fetchFn, { timeoutMs });

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${geo.latitude}&longitude=${geo.longitude}` +
    `&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m,wind_direction_10m,dew_point_2m,relative_humidity_2m,uv_index,shortwave_radiation,weather_code,cloud_cover` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch` +
    `&timezone=auto&forecast_days=7`;

  let primaryErr = null;
  try {
    const res = await fetchWithTimeout(fetchFn, url, {}, timeoutMs);
    if (!res.ok) throw new Error(`Forecast request failed: ${res.status}`);
    const data = await res.json();

    const timezone = data.timezone || geo.timezone || DEFAULT_TIMEZONE;
    const dailyData = data.daily || {};
    const hourlyData = data.hourly || {};
    const dailyCodes = dailyData.weather_code || dailyData.weathercode || [];
    const hourlyCodes = hourlyData.weather_code || hourlyData.weathercode || [];

    const days = (dailyData.time || []).map((date, i) => {
      const code = dailyCodes[i];
      const sunrise = dailyData.sunrise?.[i] || null;
      const sunset = dailyData.sunset?.[i] || null;
      return {
        date,
        maxTemp: dailyData.temperature_2m_max?.[i] ?? null,
        minTemp: dailyData.temperature_2m_min?.[i] ?? null,
        rainChance: dailyData.precipitation_probability_max?.[i] ?? 0,
        weatherCode: code,
        condition: WEATHER_CODES[code] || 'Unknown',
        sunrise,
        sunset,
        sunriseDecimal: parseClockToDecimal(sunrise),
        sunsetDecimal: parseClockToDecimal(sunset)
      };
    });

    const hourly = (hourlyData.time || []).map((timeStr, i) => {
      const [datePart, hmPart] = String(timeStr).split('T');
      const hour = hmPart ? parseInt(hmPart.split(':')[0], 10) : 0;
      const code = hourlyCodes[i];
      const windDirDeg = hourlyData.wind_direction_10m?.[i] ?? null;
      return {
        time: timeStr,
        date: datePart,
        hour,
        temp: hourlyData.temperature_2m?.[i] ?? null,
        feelsLike: hourlyData.apparent_temperature?.[i] ?? null,
        rainChance: hourlyData.precipitation_probability?.[i] ?? 0,
        precipIn: hourlyData.precipitation?.[i] ?? 0,
        windMph: hourlyData.wind_speed_10m?.[i] ?? 0,
        gustMph: hourlyData.wind_gusts_10m?.[i] ?? 0,
        windDirDeg,
        windDirLabel: degreesToCompass(windDirDeg),
        dewPoint: hourlyData.dew_point_2m?.[i] ?? null,
        humidity: hourlyData.relative_humidity_2m?.[i] ?? null,
        uvIndex: hourlyData.uv_index?.[i] ?? null,
        solarWm2: hourlyData.shortwave_radiation?.[i] ?? null,
        aqi: null,
        weatherCode: code,
        condition: WEATHER_CODES[code] || 'Unknown',
        cloudCover: hourlyData.cloud_cover?.[i] ?? null
      };
    });

    return {
      label: geo.label,
      sourceLabel: 'Open-Meteo Hourly Forecast',
      timezone,
      latitude: geo.latitude,
      longitude: geo.longitude,
      days,
      hourly
    };
  } catch (err) {
    primaryErr = err;
    console.warn(`[weather] Open-Meteo forecast failed for "${geo.label}" (${err.message}); trying fallback provider`);
  }

  try {
    const nwsForecast = await getNwsForecast(geo, fetchFn, fallbackTimeoutMs);
    if (nwsForecast && nwsForecast.hourly.length > 0) {
      return nwsForecast;
    }
  } catch (nwsErr) {
    console.warn(`[weather] NWS fallback failed for "${geo.label}" (${nwsErr.message}); trying MET Norway`);
  }

  try {
    return await getMetNoForecast(geo, fetchFn, fallbackTimeoutMs);
  } catch (metErr) {
    throw new Error(`${primaryErr?.message || 'Forecast failed'} (fallbacks unavailable: ${metErr.message})`);
  }
}

/**
 * Fetches 7-day hourly US AQI from Open-Meteo Air Quality API (best-effort, returns empty Map on failure).
 */
async function getAirQuality(geoOrForecast, options = {}) {
  const lat = geoOrForecast?.latitude;
  const lon = geoOrForecast?.longitude;
  if (typeof lat !== 'number' || typeof lon !== 'number') return new Map();
  const fetchFn = options.fetchImpl || fetch;
  const url =
    `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${lat}&longitude=${lon}` +
    `&hourly=us_aqi&timezone=auto&forecast_days=7`;
  try {
    const res = await fetchFn(url);
    if (!res || !res.ok) return new Map();
    const data = await res.json();
    const times = data?.hourly?.time || [];
    const aqis = data?.hourly?.us_aqi || [];
    const map = new Map();
    for (let i = 0; i < times.length; i++) {
      const val = aqis[i];
      if (typeof val === 'number' && Number.isFinite(val)) {
        map.set(times[i], val);
      }
    }
    return map;
  } catch (_) {
    return new Map();
  }
}

function attachAirQualityToForecast(forecast, aqiMap) {
  if (!forecast || !Array.isArray(forecast.hourly) || !(aqiMap instanceof Map) || aqiMap.size === 0) {
    return forecast;
  }
  for (const h of forecast.hourly) {
    if (h && h.time && aqiMap.has(h.time)) {
      h.aqi = aqiMap.get(h.time);
    }
  }
  return forecast;
}

function formatRecurringSpotsLabel(sched, dateKey, slotSizeOverride = undefined) {
  const instanceOverride = sched?.instanceSlotOverrides?.[dateKey];
  let effective = slotSizeOverride !== undefined ? slotSizeOverride : sched?.size;
  if (instanceOverride !== undefined && instanceOverride !== null && slotSizeOverride === undefined) {
    effective = instanceOverride;
  }
  if (effective === 'auto') return 'Auto spots';
  if (typeof effective === 'number' && effective > 0) return `${effective} spots`;
  if (typeof effective === 'string') {
    const capM = effective.trim().match(/^(?:opt-?in|optin|yes\s*\/?\s*no|yesno):(\d+)$/i);
    if (capM) return `${parseInt(capM[1], 10)} spots`;
    if (/^\d+$/.test(effective.trim())) return `${parseInt(effective.trim(), 10)} spots`;
  }
  return 'Opt-in';
}

/**
 * Resolves play window duration in minutes for weather charts:
 *   1. Explicit playDuration on the poll or schedule
 *   2. Explicit options.playDurationMins
 *   3. Group-configured playDuration in groups.json (when explicitly configured for group or defaults)
 *   4. Poll/schedule bookingDuration
 *   5. Group default playDuration (defaults to 90 mins)
 */
function resolvePlayWindowDurationMins(item, chatId, options = {}) {
  const rawItemPlayDuration = item?.playDuration;
  if (rawItemPlayDuration !== undefined && rawItemPlayDuration !== null) {
    if (typeof groupsConfig.parsePlayDuration === 'function') {
      const parsed = groupsConfig.parsePlayDuration(rawItemPlayDuration);
      if (typeof parsed === 'number' && parsed > 0) return parsed;
    } else if (typeof rawItemPlayDuration === 'number' && Number.isFinite(rawItemPlayDuration) && rawItemPlayDuration > 0) {
      return Math.round(rawItemPlayDuration);
    }
  }

  if (Number.isFinite(options.playDurationMins) && options.playDurationMins > 0) {
    return Math.round(options.playDurationMins);
  }

  if (chatId && typeof groupsConfig.getConfiguredPlayDuration === 'function') {
    const configured = groupsConfig.getConfiguredPlayDuration(chatId);
    if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
      return configured;
    }
  }

  if (typeof item?.bookingDuration === 'number' && Number.isFinite(item.bookingDuration) && item.bookingDuration > 0) {
    return item.bookingDuration;
  }

  if (chatId && typeof groupsConfig.getPlayDuration === 'function') {
    return groupsConfig.getPlayDuration(chatId);
  }

  return 90;
}

/**
 * Extracts upcoming uncreated play windows from recurringPolls (including one-time scheduled polls)
 * within the candidate forecast dates for a specific chatId.
 */
function extractRecurringPlayWindows(recurringPolls, chatId, options = {}) {
  if (!recurringPolls || !chatId) return [];
  const timeZone = options.timeZone || DEFAULT_TIMEZONE;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowParts = getZoneParts(new Date(nowMs), timeZone);
  const existingScheduleDates = options.existingScheduleDates instanceof Set ? options.existingScheduleDates : new Set();

  let candidateDateKeys = Array.isArray(options.forecastDateKeys) && options.forecastDateKeys.length > 0
    ? [...new Set(options.forecastDateKeys)]
    : null;
  if (!candidateDateKeys) {
    candidateDateKeys = [];
    for (let offset = 0; offset < 7; offset++) {
      const dt = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day + offset, 12, 0, 0));
      candidateDateKeys.push(dt.toISOString().slice(0, 10));
    }
  }

  const entries = recurringPolls instanceof Map
    ? [...recurringPolls.entries()]
    : (Array.isArray(recurringPolls) ? recurringPolls : Object.entries(recurringPolls));

  const windows = [];

  for (const [schedId, sched] of entries) {
    if (!sched || typeof sched !== 'object') continue;
    if (sched.remoteJid !== chatId) continue;
    if (sched.ended) continue;

    const postedDates = new Set([
      ...(Array.isArray(sched.postedMatchDates) ? sched.postedMatchDates : []),
      ...(sched.lastPostedMatchDate ? [sched.lastPostedMatchDate] : [])
    ]);
    const skippedDates = new Set(Array.isArray(sched.skippedMatchDates) ? sched.skippedMatchDates : []);
    const schedDays = Array.isArray(sched.daysList) && sched.daysList.length > 0
      ? sched.daysList
      : parseScheduleDays(sched.days);
    const durationMins = resolvePlayWindowDurationMins(sched, chatId, options);
    const durationHours = durationMins / 60;
    const baseTitle = sched.title || (sched.oneTime ? 'Scheduled Match' : 'Recurring Match');

    for (const dateKey of candidateDateKeys) {
      if (sched.enabled === false) {
        if (!sched.pausedUntil || dateKey < sched.pausedUntil) continue;
      }
      if (sched.startDate && dateKey < sched.startDate) continue;
      if (sched.endDate && dateKey > sched.endDate) continue;
      if (sched.oneTime && sched.targetMatchDateKey && dateKey !== sched.targetMatchDateKey) continue;
      if (skippedDates.has(dateKey) || postedDates.has(dateKey)) continue;
      if (existingScheduleDates.has(`${String(schedId).toLowerCase()}:${dateKey}`)) continue;

      const [yy, mm, dd] = dateKey.split('-').map(Number);
      if (!yy || !mm || !dd) continue;
      const dayIndex = new Date(Date.UTC(yy, mm - 1, dd, 12, 0, 0)).getUTCDay();
      if (schedDays.length > 0 && !schedDays.includes(dayIndex)) continue;

      const isMulti = Boolean(sched.isMultiTime || (Array.isArray(sched.timeSlots) && sched.timeSlots.length >= 2));
      const slotsToEmit = isMulti && Array.isArray(sched.timeSlots)
        ? sched.timeSlots
        : [{
            hour: Number.isFinite(sched.matchHour) ? sched.matchHour : 19,
            minute: Number.isFinite(sched.matchMinute) ? sched.matchMinute : 0,
            size: undefined
          }];

      for (const slot of slotsToEmit) {
        if (!slot) continue;
        if (slot.dayWord) {
          const slotDayIdx = WEEKDAY_LOOKUP[String(slot.dayWord).trim().toLowerCase()];
          if (slotDayIdx !== undefined && slotDayIdx !== dayIndex) continue;
        }
        const h = Number.isFinite(slot.hour) ? slot.hour : null;
        const min = Number.isFinite(slot.minute) ? slot.minute : 0;
        if (h === null) continue;

        const startMs = zonedDateTimeToMs(dateKey, h, min, timeZone);
        if (startMs + durationMins * 60000 < nowMs - 30 * 60000) continue;

        const startHourDecimal = h + min / 60;
        const endHourDecimal = startHourDecimal + durationHours;
        windows.push({
          pollId: schedId,
          pollTitle: baseTitle,
          dateKey,
          startMs,
          endMs: startMs + durationMins * 60000,
          startHourDecimal,
          endHourDecimal,
          durationMins,
          timeLabel: `${formatDecimalTime(startHourDecimal)} – ${formatDecimalTime(endHourDecimal)}`,
          shortTimeLabel: slot.timeDisplay || formatDecimalTime(startHourDecimal),
          spotsLabel: formatRecurringSpotsLabel(sched, dateKey, slot.size),
          isMultiSlot: isMulti,
          isRecurringUpcoming: true
        });
      }
    }
  }

  return windows;
}

/**
 * Extracts upcoming play windows from active/filled/resolved polls (and optionally uncreated recurring/scheduled polls) for a specific chatId.
 */
function extractPollPlayWindows(activePolls, chatId, options = {}) {
  if (!chatId) return [];
  const timeZone = options.timeZone || DEFAULT_TIMEZONE;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();

  const entries = !activePolls
    ? []
    : (activePolls instanceof Map
      ? [...activePolls.entries()]
      : (Array.isArray(activePolls) ? activePolls : Object.entries(activePolls)));

  const windows = [];
  const existingScheduleDates = new Set();

  for (const [pollId, poll] of entries) {
    if (!poll || typeof poll !== 'object') continue;
    if (poll.remoteJid !== chatId) continue;

    if (poll.scheduleId && poll.playAt) {
      const pDate = new Date(poll.playAt);
      if (!Number.isNaN(pDate.getTime())) {
        const pParts = getZoneParts(pDate, timeZone);
        existingScheduleDates.add(`${String(poll.scheduleId).toLowerCase()}:${pParts.dateKey}`);
      }
    }

    const status = String(poll.status || 'active').toLowerCase();
    if (status !== 'active' && status !== 'filled' && status !== 'resolved') continue;

    const durationMins = resolvePlayWindowDurationMins(poll, chatId, options);
    const durationHours = durationMins / 60;
    const baseTitle = poll.title || poll.name || poll.when || 'Match Poll';

    if (poll.type === 'multi_time' && Array.isArray(poll.timeSlots) && poll.timeSlots.length > 0) {
      for (const slot of poll.timeSlots) {
        if (!slot) continue;
        const slotStatus = String(slot.status || 'active').toLowerCase();
        if (slotStatus !== 'active' && slotStatus !== 'filled' && slotStatus !== 'resolved') {
          continue;
        }
        const startMs = Number.isFinite(slot.playAtMs)
          ? slot.playAtMs
          : (slot.playAt ? new Date(slot.playAt).getTime() : NaN);
        if (!Number.isFinite(startMs)) continue;
        // Keep windows whose play hasn't ended yet (with 30m grace)
        if (startMs + durationMins * 60000 < nowMs - 30 * 60000) continue;

        const parts = getZoneParts(new Date(startMs), timeZone);
        const startHourDecimal = parts.decimalHour;
        const endHourDecimal = startHourDecimal + durationHours;
        const spotsCount = slot.slotLimit || slot.size || poll.size || null;
        windows.push({
          pollId,
          pollTitle: baseTitle,
          dateKey: parts.dateKey,
          startMs,
          endMs: startMs + durationMins * 60000,
          startHourDecimal,
          endHourDecimal,
          durationMins,
          timeLabel: `${formatDecimalTime(startHourDecimal)} – ${formatDecimalTime(endHourDecimal)}`,
          shortTimeLabel: slot.timeDisplay || formatDecimalTime(startHourDecimal),
          spotsLabel: spotsCount ? `${spotsCount} spots` : 'Opt-in',
          isMultiSlot: true
        });
      }
      continue;
    }

    const startMs = poll.playAt ? new Date(poll.playAt).getTime() : NaN;
    if (!Number.isFinite(startMs)) continue;
    if (startMs + durationMins * 60000 < nowMs - 30 * 60000) continue;

    const parts = getZoneParts(new Date(startMs), timeZone);
    const startHourDecimal = parts.decimalHour;
    const endHourDecimal = startHourDecimal + durationHours;
    const spotsCount = poll.slotLimit || poll.size || poll.sessionTotalSize || null;
    windows.push({
      pollId,
      pollTitle: baseTitle,
      dateKey: parts.dateKey,
      startMs,
      endMs: startMs + durationMins * 60000,
      startHourDecimal,
      endHourDecimal,
      durationMins,
      timeLabel: `${formatDecimalTime(startHourDecimal)} – ${formatDecimalTime(endHourDecimal)}`,
      shortTimeLabel: formatDecimalTime(startHourDecimal),
      spotsLabel: spotsCount ? `${spotsCount} spots` : 'Opt-in',
      isMultiSlot: false
    });
  }

  if (options.recurringPolls) {
    const recWindows = extractRecurringPlayWindows(options.recurringPolls, chatId, {
      ...options,
      timeZone,
      nowMs,
      existingScheduleDates
    });
    windows.push(...recWindows);
  }

  windows.sort((a, b) => (a.startMs - b.startMs) || (Number(Boolean(a.isRecurringUpcoming)) - Number(Boolean(b.isRecurringUpcoming))));

  // Deduplicate identical start/end windows (e.g. sibling split-poll parts)
  const seen = new Set();
  const uniqueWindows = [];
  for (const w of windows) {
    const key = `${w.startMs}:${w.endMs}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueWindows.push(w);
  }
  return uniqueWindows;
}

/**
 * Estimates prior court wetness & dry-time across up to 12 hours before play,
 * blending prior rain accumulation/chance with solar radiation, wind, temperature, and dew spread.
 */
function analyzeCourtMoisture(hourly, dayInfo, dayWindows, kpiHours) {
  let priorPrecipIn = 0;
  let priorMaxRainChance = 0;
  let prior12PrecipIn = 0;
  let prior12MaxRainChance = 0;
  let wetCourtRisk = false;
  let dryStatus = 'Dry';
  let dryEtaText = null;
  let driedBeforePlayText = null;

  if (!Array.isArray(hourly) || hourly.length === 0) {
    return {
      priorPrecipIn: 0,
      priorMaxRainChance: 0,
      prior12PrecipIn: 0,
      prior12MaxRainChance: 0,
      wetCourtRisk: false,
      dryStatus,
      dryEtaText,
      driedBeforePlayText
    };
  }

  let focusStartHour = null;
  if (Array.isArray(dayWindows) && dayWindows.length > 0) {
    focusStartHour = Math.floor(Math.min(...dayWindows.map((w) => w.startHourDecimal)));
  } else if (Array.isArray(kpiHours) && kpiHours.length > 0) {
    focusStartHour = kpiHours[0].hour;
  }

  let startPlayIdx = -1;
  if (focusStartHour !== null && dayInfo?.date) {
    startPlayIdx = hourly.findIndex((h) => h.date === dayInfo.date && h.hour === focusStartHour);
  }
  if (startPlayIdx < 0 && dayInfo?.date) {
    startPlayIdx = hourly.findIndex((h) => h.date === dayInfo.date && h.hour >= 0);
  }
  if (startPlayIdx <= 0) {
    return {
      priorPrecipIn: 0,
      priorMaxRainChance: 0,
      prior12PrecipIn: 0,
      prior12MaxRainChance: 0,
      wetCourtRisk: false,
      dryStatus,
      dryEtaText,
      driedBeforePlayText
    };
  }

  // Exact 4h prior totals (for KPI compatibility)
  const check4From = Math.max(0, startPlayIdx - 4);
  for (let i = check4From; i < startPlayIdx; i++) {
    priorPrecipIn += hourly[i]?.precipIn || 0;
    priorMaxRainChance = Math.max(priorMaxRainChance, hourly[i]?.rainChance || 0);
  }

  // Up to 12h moisture balance simulation leading into play start
  const check12From = Math.max(0, startPlayIdx - 12);
  let surfaceMoisture = 0;
  let hadRainEvent = false;
  let lastRainIdx = -1;
  let sunnyHoursSinceRain = 0;

  const evapRateForHour = (h) => {
    const solar = typeof h?.solarWm2 === 'number' ? h.solarWm2 : 0;
    const wind = h?.windMph || 0;
    const temp = typeof h?.temp === 'number' ? h.temp : 60;
    const spread = (typeof h?.temp === 'number' && typeof h?.dewPoint === 'number')
      ? (h.temp - h.dewPoint)
      : null;

    let rate = 0.004;
    if (solar > 0) {
      rate += (Math.min(900, solar) / 700) * 0.036;
    }
    rate += (Math.min(25, wind) / 15) * 0.011;
    if (temp >= 68) rate += 0.009;
    else if (temp >= 58) rate += 0.004;

    if (spread !== null) {
      if (spread >= 12) rate += 0.008;
      else if (spread <= 3) rate *= 0.35;
    }
    return rate;
  };

  for (let i = check12From; i < startPlayIdx; i++) {
    const h = hourly[i];
    if (!h) continue;
    const pIn = h.precipIn || 0;
    const pProb = h.rainChance || 0;
    prior12PrecipIn += pIn;
    prior12MaxRainChance = Math.max(prior12MaxRainChance, pProb);

    const isWetting = pIn >= 0.01 || pProb >= 55;
    if (isWetting) {
      hadRainEvent = true;
      lastRainIdx = i;
      sunnyHoursSinceRain = 0;
      surfaceMoisture += Math.max(pIn, pProb >= 55 ? 0.03 : 0);
    } else {
      if (hadRainEvent && typeof h.solarWm2 === 'number' && h.solarWm2 >= 300) {
        sunnyHoursSinceRain += 1;
      }
      if (surfaceMoisture > 0) {
        surfaceMoisture = Math.max(0, surfaceMoisture - evapRateForHour(h));
      }
    }
  }

  const hoursSinceLastRain = lastRainIdx >= 0 ? (startPlayIdx - lastRainIdx) : 99;
  const driedByStrongSun =
    hadRainEvent &&
    surfaceMoisture <= 0 &&
    sunnyHoursSinceRain >= 2 &&
    hoursSinceLastRain >= 3;

  const classicWetRisk = priorPrecipIn >= 0.03 || priorMaxRainChance >= 55;

  if (hadRainEvent) {
    if (driedByStrongSun) {
      wetCourtRisk = false;
      dryStatus = 'Dried';
      driedBeforePlayText = 'Prior rain dried by sun';
    } else if (classicWetRisk || surfaceMoisture > 0.015) {
      wetCourtRisk = true;
      let simMoisture = Math.max(surfaceMoisture, 0.03);
      let dryIdx = -1;
      const horizon = Math.min(hourly.length, startPlayIdx + 12);
      for (let j = startPlayIdx; j < horizon; j++) {
        const fh = hourly[j];
        if (!fh) break;
        if ((fh.precipIn || 0) >= 0.01 || (fh.rainChance || 0) >= 50) {
          simMoisture += Math.max(fh.precipIn || 0, 0.03);
          continue;
        }
        simMoisture = Math.max(0, simMoisture - evapRateForHour(fh));
        if (simMoisture <= 0) {
          dryIdx = j + 1;
          break;
        }
      }
      if (dryIdx >= 0 && hourly[dryIdx]) {
        const dh = hourly[dryIdx].hour;
        dryEtaText = `Dry ~${formatHourShort(dh)}`;
        dryStatus = dryEtaText;
      } else {
        dryEtaText = 'Slow dry (shade/cool)';
        dryStatus = 'Drying slowly';
      }
    }
  }

  return {
    priorPrecipIn: Number(priorPrecipIn.toFixed(2)),
    priorMaxRainChance: Math.round(priorMaxRainChance),
    prior12PrecipIn: Number(prior12PrecipIn.toFixed(2)),
    prior12MaxRainChance: Math.round(prior12MaxRainChance),
    wetCourtRisk,
    dryStatus,
    dryEtaText,
    driedBeforePlayText
  };
}

/**
 * Selects target day, hourly slice around poll play window(s) (or daytime default),
 * and computes tennis playability metrics.
 */
function buildHourlyWeatherView(forecast, options = {}) {
  const timeZone = forecast?.timezone || DEFAULT_TIMEZONE;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowParts = getZoneParts(new Date(nowMs), timeZone);
  const todayDateKey = nowParts.dateKey;

  const days = Array.isArray(forecast?.days) ? forecast.days : [];
  const hourly = Array.isArray(forecast?.hourly) ? forecast.hourly : [];

  const explicitTimeRange = options.timeRange || null;
  const allPollWindows = options.pollWindows || extractPollPlayWindows(options.activePolls, options.chatId, {
    timeZone,
    nowMs,
    recurringPolls: options.recurringPolls,
    forecastDateKeys: days.map((d) => d.date)
  });
  const forecastDateSet = new Set(days.map((d) => d.date));
  const forecastPollWindows = allPollWindows.filter((w) => forecastDateSet.has(w.dateKey));
  const todayWindows = forecastPollWindows.filter((w) => w.dateKey === todayDateKey);

  let targetDateKey = options.targetDateKey || null;
  if (targetDateKey && !forecastDateSet.has(targetDateKey) && days.length > 0) {
    // Clamp out-of-range explicit request gracefully
    targetDateKey = targetDateKey < days[0].date ? days[0].date : days[days.length - 1].date;
  }

  if (!targetDateKey) {
    if (!explicitTimeRange && todayWindows.length > 0) {
      targetDateKey = todayDateKey;
    } else if (
      nowParts.hour >= 22 &&
      (!explicitTimeRange || explicitTimeRange.endHourDecimal <= nowParts.decimalHour)
    ) {
      if (!explicitTimeRange && forecastPollWindows.length > 0) {
        targetDateKey = forecastPollWindows[0].dateKey;
      } else if (days.length > 1) {
        targetDateKey = days[1].date;
      } else {
        targetDateKey = days[0]?.date || todayDateKey;
      }
    } else {
      targetDateKey = days[0]?.date || todayDateKey;
    }
  }

  const dayInfo = days.find((d) => d.date === targetDateKey) || days[0] || {
    date: targetDateKey,
    maxTemp: null,
    minTemp: null,
    rainChance: 0,
    condition: 'Unknown',
    sunriseDecimal: null,
    sunsetDecimal: null
  };

  let dayWindows = forecastPollWindows.filter((w) => w.dateKey === dayInfo.date);
  if (explicitTimeRange && Number.isFinite(explicitTimeRange.startHourDecimal) && Number.isFinite(explicitTimeRange.endHourDecimal)) {
    const startHDec = explicitTimeRange.startHourDecimal;
    let endHDec = explicitTimeRange.endHourDecimal;
    let rangeLabel = explicitTimeRange.label;
    if (explicitTimeRange.isSingleTime && options.chatId) {
      const singleDurationMins = resolvePlayWindowDurationMins(null, options.chatId, options);
      if (Number.isFinite(singleDurationMins) && singleDurationMins > 0) {
        endHDec = Math.min(24, startHDec + singleDurationMins / 60);
        rangeLabel = `${formatDecimalTime(startHDec)} – ${endHDec >= 24 ? '12:00 AM' : formatDecimalTime(endHDec)}`;
      }
    }
    const durMins = Math.max(15, Math.round((endHDec - startHDec) * 60));
    const startHr = Math.floor(startHDec);
    const startMin = Math.round((startHDec - startHr) * 60);
    const endHr = endHDec >= 24 ? 23 : Math.floor(endHDec);
    const endMin = endHDec >= 24 ? 59 : Math.round((endHDec - endHr) * 60);
    const durHoursLabel = Number((durMins / 60).toFixed(1));
    const startMs = zonedDateTimeToMs(dayInfo.date, startHr, startMin, timeZone);
    const endMs = endHDec >= 24
      ? zonedDateTimeToMs(dayInfo.date, 23, 59, timeZone) + 60000
      : zonedDateTimeToMs(dayInfo.date, endHr, endMin, timeZone);
    dayWindows = [{
      pollId: 'custom_time_range',
      pollTitle: 'Requested Window',
      dateKey: dayInfo.date,
      startMs,
      endMs,
      startHourDecimal: startHDec,
      endHourDecimal: endHDec,
      durationMins: durMins,
      timeLabel: rangeLabel || `${formatDecimalTime(startHDec)} – ${formatDecimalTime(endHDec >= 24 ? 0 : endHDec)}`,
      shortTimeLabel: formatDecimalTime(startHDec),
      spotsLabel: `${durHoursLabel}h window`,
      isMultiSlot: false,
      isCustomTimeRange: true
    }];
  }
  const otherPollWindows = forecastPollWindows.filter((w) => w.dateKey !== dayInfo.date);

  const dayHours = hourly
    .filter((h) => h && h.date === dayInfo.date && Number.isFinite(h.hour))
    .sort((a, b) => a.hour - b.hour);

  let selectedHours = [];
  if (dayHours.length > 0) {
    let startHour;
    let endHour;

    if (dayWindows.length > 0) {
      const earliestStartDec = Math.min(...dayWindows.map((w) => w.startHourDecimal));
      const latestEndDec = Math.max(...dayWindows.map((w) => w.endHourDecimal));
      // Limit range to 2 hours before start of first play time through 2 hours after end of last play time
      startHour = Math.floor(earliestStartDec - 2);
      endHour = Math.ceil(latestEndDec + 2 - 1e-6) - 1;
      if (endHour < startHour) endHour = startHour;

      // Cap to 14 columns if multiple play sessions span a very wide gap
      if (endHour - startHour + 1 > 14) {
        const mid = Math.round((earliestStartDec + latestEndDec) / 2);
        startHour = Math.max(0, mid - 6);
        endHour = Math.min(23, startHour + 13);
      }
      startHour = Math.max(0, startHour);
      endHour = Math.min(23, endHour);
    } else if (dayInfo.date === todayDateKey) {
      // No play windows remaining today: show rest of the day from current hour through 10:00 PM (22:00)
      if (nowParts.hour >= 22) {
        const maxAvailHour = dayHours[dayHours.length - 1].hour;
        startHour = Math.max(0, maxAvailHour - 1);
        endHour = maxAvailHour;
      } else {
        endHour = 22;
        startHour = Math.max(0, nowParts.hour);
        if (endHour - startHour + 1 > 17) {
          // Very early morning (midnight–5am): keep chart uncluttered while showing prime hours through 10pm
          startHour = Math.max(0, endHour - 15);
        }
      }
    } else {
      // Future date with no poll: show prime tennis hours
      startHour = 8;
      endHour = 21;
    }

    selectedHours = dayHours.filter((h) => h.hour >= startHour && h.hour <= endHour);
    if (selectedHours.length === 0) {
      selectedHours = dayHours;
    }
  }

  // Enrich each hour with isPlayHour, isNight, dewSpread, and icon metadata
  const sunriseDec = dayInfo.sunriseDecimal;
  const sunsetDec = dayInfo.sunsetDecimal;
  const enrichedHours = selectedHours.map((h) => {
    const inPlayWindow = dayWindows.some((w) => (
      h.hour + 1 > w.startHourDecimal && h.hour < w.endHourDecimal
    ));
    const isNight = (sunsetDec !== null && h.hour >= Math.ceil(sunsetDec)) ||
      (sunriseDec !== null && h.hour < Math.floor(sunriseDec));
    const dewSpread = (typeof h.temp === 'number' && typeof h.dewPoint === 'number')
      ? Number((h.temp - h.dewPoint).toFixed(1))
      : null;
    return {
      ...h,
      inPlayWindow,
      isNight,
      dewSpread,
      iconType: getWeatherIconType(h.weatherCode, isNight),
      emoji: getWeatherEmoji(h.weatherCode, isNight)
    };
  });

  // Determine focus hours for KPI summary & verdict
  const focusHours = dayWindows.length > 0
    ? enrichedHours.filter((h) => h.inPlayWindow)
    : enrichedHours;
  const kpiHours = focusHours.length > 0 ? focusHours : enrichedHours;

  const temps = kpiHours.map((h) => h.temp).filter((v) => typeof v === 'number');
  const feels = kpiHours.map((h) => h.feelsLike).filter((v) => typeof v === 'number');
  const minTemp = temps.length > 0 ? Math.min(...temps) : (dayInfo.minTemp ?? 0);
  const maxTemp = temps.length > 0 ? Math.max(...temps) : (dayInfo.maxTemp ?? 0);
  const avgFeels = feels.length > 0 ? (feels.reduce((a, b) => a + b, 0) / feels.length) : ((minTemp + maxTemp) / 2);
  const maxRainChance = kpiHours.length > 0 ? Math.max(...kpiHours.map((h) => h.rainChance || 0)) : (dayInfo.rainChance || 0);
  const totalPrecipIn = kpiHours.reduce((acc, h) => acc + (h.precipIn || 0), 0);
  const maxWindMph = kpiHours.length > 0 ? Math.max(...kpiHours.map((h) => h.windMph || 0)) : 0;
  const maxGustMph = kpiHours.length > 0 ? Math.max(...kpiHours.map((h) => h.gustMph || 0)) : 0;

  // Dominant wind direction (wind-speed weighted circular mean)
  let sumSin = 0;
  let sumCos = 0;
  let windDirSamples = 0;
  for (const h of kpiHours) {
    if (typeof h.windDirDeg === 'number' && Number.isFinite(h.windDirDeg)) {
      const weight = Math.max(1, h.windMph || 1);
      const rad = (h.windDirDeg * Math.PI) / 180;
      sumSin += Math.sin(rad) * weight;
      sumCos += Math.cos(rad) * weight;
      windDirSamples += 1;
    }
  }
  const dominantWindDeg = windDirSamples > 0
    ? Math.round((((Math.atan2(sumSin, sumCos) * 180) / Math.PI) + 360) % 360)
    : null;
  const dominantWindDir = dominantWindDeg !== null ? degreesToCompass(dominantWindDeg) : null;

  // Dew / slick-court risk & humidity
  const dewSpreads = kpiHours.map((h) => h.dewSpread).filter((v) => typeof v === 'number');
  const minDewSpread = dewSpreads.length > 0 ? Math.min(...dewSpreads) : null;
  const humidities = kpiHours.map((h) => h.humidity).filter((v) => typeof v === 'number');
  const maxHumidity = humidities.length > 0 ? Math.round(Math.max(...humidities)) : null;
  const dewRisk = kpiHours.some((h) => {
    const lowSunOrDark =
      h.isNight ||
      (typeof h.solarWm2 === 'number' && h.solarWm2 < 150) ||
      (sunsetDec !== null && (h.hour + 1) >= sunsetDec) ||
      h.hour <= 8;
    const spread = h.dewSpread;
    const rh = h.humidity;
    if (lowSunOrDark && ((spread !== null && spread <= 3.5) || (typeof rh === 'number' && rh >= 88 && (spread === null || spread <= 5.5)))) {
      return true;
    }
    if (spread !== null && spread <= 2.5 && typeof rh === 'number' && rh >= 90) {
      return true;
    }
    return false;
  });

  // UV & Air Quality
  const uvValues = kpiHours.map((h) => h.uvIndex).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const maxUv = uvValues.length > 0 ? Number(Math.max(...uvValues).toFixed(1)) : null;
  const uvLabel = maxUv !== null ? getUvLevelLabel(maxUv) : null;

  const aqiValues = kpiHours.map((h) => h.aqi).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const maxAqi = aqiValues.length > 0 ? Math.round(Math.max(...aqiValues)) : null;
  const aqiLabel = maxAqi !== null ? getAqiLevelLabel(maxAqi) : null;

  // Dusk & court lights needed check
  let lightsNeeded = false;
  let lightsLabel = null;
  if (typeof sunsetDec === 'number') {
    const twilightEnd = Math.min(24, sunsetDec + 0.45);
    if (dayWindows.length > 0) {
      const earliestWinStart = Math.min(...dayWindows.map((w) => w.startHourDecimal));
      const latestWinEnd = Math.max(...dayWindows.map((w) => w.endHourDecimal));
      if (earliestWinStart >= twilightEnd) {
        lightsNeeded = true;
        lightsLabel = 'Court lights needed';
      } else if (latestWinEnd > twilightEnd - 0.1) {
        lightsNeeded = true;
        lightsLabel = `Lights after ${formatDecimalTime(twilightEnd)}`;
      }
    } else if (kpiHours.some((h) => h.hour + 1 > twilightEnd)) {
      lightsLabel = `Dusk ${formatDecimalTime(twilightEnd)}`;
    }
  }

  // Court dry-time estimation across prior 12h + play window
  const moisture = analyzeCourtMoisture(hourly, dayInfo, dayWindows, kpiHours);
  const { priorPrecipIn, priorMaxRainChance, wetCourtRisk, dryStatus, dryEtaText, driedBeforePlayText } = moisture;

  // Playability verdict
  let verdict = { label: 'GOOD FOR TENNIS', tone: 'good', color: '#22c55e', bg: '#052e16', border: '#16a34a' };
  if (maxRainChance >= 50 || totalPrecipIn >= 0.04) {
    verdict = { label: 'RAIN LIKELY', tone: 'bad', color: '#f87171', bg: '#450a0a', border: '#dc2626' };
  } else if (maxAqi !== null && maxAqi >= 151) {
    verdict = { label: 'POOR AIR QUALITY', tone: 'bad', color: '#f87171', bg: '#450a0a', border: '#dc2626' };
  } else if (maxRainChance >= 25 || totalPrecipIn >= 0.01) {
    verdict = { label: 'RAIN RISK', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (wetCourtRisk) {
    verdict = { label: 'WET COURT RISK', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (maxAqi !== null && maxAqi >= 101) {
    verdict = { label: 'AIR QUALITY ALERT', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (dewRisk) {
    verdict = { label: 'SLIPPERY / DEW RISK', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (maxGustMph >= 22 || maxWindMph >= 15) {
    verdict = { label: 'WINDY CONDITIONS', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (minTemp <= 45) {
    verdict = { label: 'CHILLY PLAY', tone: 'warn', color: '#38bdf8', bg: '#082f49', border: '#0284c7' };
  } else if (maxTemp >= 95) {
    verdict = { label: 'HIGH HEAT', tone: 'warn', color: '#fb923c', bg: '#431407', border: '#ea580c' };
  }

  // Concise tennis court insight chips (max 4 pills)
  const tennisTips = [];
  if (wetCourtRisk) {
    tennisTips.push({ label: dryEtaText ? `Wet Courts • ${dryEtaText}` : 'Wet Courts Risk', tone: 'warn' });
  } else if (driedBeforePlayText) {
    tennisTips.push({ label: driedBeforePlayText, tone: 'good' });
  }
  if (dewRisk) {
    tennisTips.push({ label: `Dew Slick Risk${minDewSpread !== null ? ` (${minDewSpread}° sp)` : ''}`, tone: 'warn' });
  }
  if (lightsNeeded && lightsLabel) {
    tennisTips.push({ label: lightsLabel, tone: 'info' });
  } else if (lightsLabel) {
    tennisTips.push({ label: lightsLabel, tone: 'info' });
  }
  if (maxAqi !== null) {
    const aqiTone = maxAqi >= 151 ? 'bad' : (maxAqi >= 101 ? 'warn' : (maxAqi >= 51 ? 'info' : 'good'));
    tennisTips.push({ label: `AQI ${maxAqi} (${aqiLabel})`, tone: aqiTone });
  }
  if (maxUv !== null && maxUv >= 3) {
    const uvTone = maxUv >= 8 ? 'bad' : (maxUv >= 6 ? 'warn' : 'info');
    tennisTips.push({ label: `UV ${Math.round(maxUv)} (${uvLabel})`, tone: uvTone });
  }
  if (maxTemp >= 92 || avgFeels >= 95) {
    tennisTips.push({ label: 'Heat: Hydrate + Shade', tone: 'warn' });
  } else if (maxTemp >= 82 && maxHumidity !== null && maxHumidity >= 65) {
    tennisTips.push({ label: `Muggy ${maxHumidity}% RH: Hydrate`, tone: 'warn' });
  } else if (minTemp <= 48) {
    tennisTips.push({ label: 'Cold Air: Lower Bounce', tone: 'info' });
  }
  if (tennisTips.length === 0 && maxHumidity !== null) {
    tennisTips.push({ label: `Dry Surface • RH ${maxHumidity}%`, tone: 'good' });
  }

  // Dominant condition inside focus hours
  const midHour = kpiHours[Math.floor(kpiHours.length / 2)] || enrichedHours[0];
  const focusCondition = midHour?.condition || dayInfo.condition || 'Clear';

  return {
    locationLabel: forecast.label,
    sourceLabel: forecast.sourceLabel || 'Open-Meteo Hourly Forecast',
    timezone: timeZone,
    todayDateKey,
    targetDateKey: dayInfo.date,
    dateHeading: formatDateHeading(dayInfo.date, todayDateKey),
    dayInfo,
    hours: enrichedHours,
    pollWindows: dayWindows,
    otherPollWindows,
    summary: {
      minTemp: Math.round(minTemp),
      maxTemp: Math.round(maxTemp),
      feelsLike: Math.round(avgFeels),
      maxRainChance: Math.round(maxRainChance),
      totalPrecipIn: Number(totalPrecipIn.toFixed(2)),
      maxWindMph: Math.round(maxWindMph),
      maxGustMph: Math.round(maxGustMph),
      dominantWindDir,
      dominantWindDeg,
      priorPrecipIn,
      priorMaxRainChance,
      wetCourtRisk,
      dryStatus,
      dryEtaText,
      driedBeforePlayText,
      dewRisk,
      minDewSpread,
      maxHumidity,
      maxUv,
      uvLabel,
      maxAqi,
      aqiLabel,
      lightsNeeded,
      lightsLabel,
      tennisTips: tennisTips.slice(0, 4),
      condition: focusCondition,
      sunriseText: sunriseDec !== null ? formatDecimalTime(sunriseDec) : null,
      sunsetText: sunsetDec !== null ? formatDecimalTime(sunsetDec) : null
    },
    verdict,
    outlookDays: days.slice(0, 3)
  };
}

function renderSvgWeatherIcon(iconType, cx, cy, scale = 1.45) {
  let inner = "";
  switch (iconType) {
    case 'clear': {
      const rays = [];
      for (let a = 0; a < 360; a += 45) {
        const rad = (a * Math.PI) / 180;
        const x1 = (Math.cos(rad) * 10).toFixed(1);
        const y1 = (Math.sin(rad) * 10).toFixed(1);
        const x2 = (Math.cos(rad) * 14).toFixed(1);
        const y2 = (Math.sin(rad) * 14).toFixed(1);
        rays.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#fbbf24" stroke-width="2" stroke-linecap="round"/>`);
      }
      inner = `${rays.join('')}<circle cx="0" cy="0" r="7" fill="#fbbf24"/>`;
      break;
    }
    case 'night':
      inner = `<path d="M4,-8 A9,9 0 1,0 8,5 A7,7 0 1,1 4,-8 Z" fill="#cbd5e1"/>`;
      break;
    case 'partly_cloudy':
      inner = (
        `<circle cx="-5" cy="-4" r="6" fill="#fbbf24"/>` +
        `<path d="M-8,7 h18 a5,5 0 0,0 0,-10 a7,7 0 0,0 -13,-1 a5,5 0 0,0 -5,11 Z" fill="#cbd5e1"/>`
      );
      break;
    case 'night_cloudy':
      inner = (
        `<circle cx="-5" cy="-4" r="5" fill="#94a3b8"/>` +
        `<path d="M-8,7 h18 a5,5 0 0,0 0,-10 a7,7 0 0,0 -13,-1 a5,5 0 0,0 -5,11 Z" fill="#94a3b8"/>`
      );
      break;
    case 'cloudy':
      inner = `<path d="M-9,7 h19 a5,5 0 0,0 0,-10 a7,7 0 0,0 -14,-1 a5,5 0 0,0 -5,11 Z" fill="#94a3b8"/>`;
      break;
    case 'fog':
      inner = (
        `<line x1="-11" y1="-5" x2="11" y2="-5" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round"/>` +
        `<line x1="-13" y1="0" x2="9" y2="0" stroke="#cbd5e1" stroke-width="2.2" stroke-linecap="round"/>` +
        `<line x1="-9" y1="5" x2="12" y2="5" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round"/>`
      );
      break;
    case 'drizzle':
    case 'rain': {
      const drops = iconType === 'rain' ? [-6, 0, 6] : [-4, 4];
      const dropLines = drops.map((dx) => (
        `<line x1="${dx}" y1="6" x2="${dx - 2}" y2="12" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>`
      )).join('');
      inner = (
        `<path d="M-9,3 h19 a4.5,4.5 0 0,0 0,-9 a6.5,6.5 0 0,0 -13,-1 a4.5,4.5 0 0,0 -6,10 Z" fill="#94a3b8"/>` +
        dropLines
      );
      break;
    }
    case 'thunderstorm':
      inner = (
        `<path d="M-9,2 h19 a4.5,4.5 0 0,0 0,-9 a6.5,6.5 0 0,0 -13,-1 a4.5,4.5 0 0,0 -6,10 Z" fill="#64748b"/>` +
        `<polygon points="-1,2 4,2 0,8 4,8 -4,15 -1,9 -4,9" fill="#fbbf24"/>`
      );
      break;
    case 'snow':
      inner = (
        `<path d="M-9,3 h19 a4.5,4.5 0 0,0 0,-9 a6.5,6.5 0 0,0 -13,-1 a4.5,4.5 0 0,0 -6,10 Z" fill="#cbd5e1"/>` +
        `<circle cx="-5" cy="9" r="1.8" fill="#e0f2fe"/>` +
        `<circle cx="1" cy="11" r="1.8" fill="#e0f2fe"/>` +
        `<circle cx="6" cy="8" r="1.8" fill="#e0f2fe"/>`
      );
      break;
    default:
      inner = `<circle cx="0" cy="0" r="7" fill="#fbbf24"/>`;
  }
  return `<g transform="translate(${cx.toFixed(1)}, ${cy.toFixed(1)}) scale(${scale})">${inner}</g>`;
}

function buildSmoothCurvePath(points) {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i];
    const p1 = points[i + 1];
    const cx = ((p0.x + p1.x) / 2).toFixed(1);
    d += ` C ${cx} ${p0.y.toFixed(1)}, ${cx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

/**
 * Generates an SVG string and renders it to a high-res PNG Buffer using @resvg/resvg-js.
 */
function renderWeatherInfographic(view, options = {}) {
  const W = 1200;
  const outputWidth = options.outputWidth || 1800;
  const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';
  const hours = view.hours || [];
  const summary = view.summary || {};
  const verdict = view.verdict || { label: 'PLAYABLE', color: '#22c55e', bg: '#052e16', border: '#16a34a' };
  const pollWindows = view.pollWindows || [];
  const tennisTips = Array.isArray(summary.tennisTips) ? summary.tennisTips : [];
  const hasTips = tennisTips.length > 0;

  const padX = 40;
  const chartLeft = padX;
  const chartRight = W - padX;
  const chartWidth = chartRight - chartLeft;

  const colCount = Math.max(1, hours.length);
  const isDense = colCount > 10;
  const colW = chartWidth / colCount;
  const xForCol = (idx) => chartLeft + (idx + 0.5) * colW;
  const xForHourDecimal = (decHour) => {
    if (hours.length === 0) return chartLeft;
    const firstHour = hours[0].hour;
    // Hour bucket i has its column center & temp dot at i + 0.5
    const rel = decHour - firstHour + 0.5;
    return chartLeft + Math.max(0, Math.min(colCount, rel)) * colW;
  };

  // Generous vertical layout for mobile readability
  const totalChartPrecipIn = Number(hours.reduce((acc, h) => acc + (h.precipIn || 0), 0).toFixed(2));
  const rawMaxHourPrecipIn = Math.max(0, ...hours.map((h) => Number(h.precipIn || 0)));
  const maxHourPrecipIn = Math.max(0.10, Math.ceil(rawMaxHourPrecipIn * 1.1 * 50) / 50);

  const kpiTop = 172;
  const kpiHeight = 120;
  const timelineTop = 326;
  const hourHeaderY = timelineTop + 44;
  const iconY = timelineTop + 88;
  const curveTop = timelineTop + 148;
  const curveBottom = timelineTop + 308;
  const rainTrackLabelY = curveBottom + 38;
  const rainTop = rainTrackLabelY + 18;
  const rainBarMaxH = 88;
  const rainGraphBottom = rainTop + rainBarMaxH;
  const rainBaseY = rainGraphBottom + 26;
  const rainInLabelY = rainBaseY + 20;
  const windTrackLabelY = rainInLabelY + 36;
  const windRowY = windTrackLabelY + 28;
  const timelineBottom = windRowY + 46;
  const tipsRowY = timelineBottom + 16;
  const footerTop = hasTips ? tipsRowY + 54 : timelineBottom + 22;
  const H = footerTop + 56;

  // Poll highlight band(s) snapped cleanly to covered hourly columns
  const playBandsSvg = pollWindows.map((w) => {
    const coveredIndices = [];
    for (let i = 0; i < hours.length; i++) {
      const hr = hours[i].hour;
      if (hr + 1 > w.startHourDecimal && hr < w.endHourDecimal) {
        coveredIndices.push(i);
      }
    }
    let x1;
    let x2;
    if (coveredIndices.length > 0) {
      x1 = chartLeft + coveredIndices[0] * colW + 4;
      x2 = chartLeft + (coveredIndices[coveredIndices.length - 1] + 1) * colW - 4;
    } else {
      x1 = Math.max(chartLeft, xForHourDecimal(w.startHourDecimal));
      x2 = Math.min(chartRight, xForHourDecimal(w.endHourDecimal));
    }
    if (x2 <= x1) return '';
    const bandW = x2 - x1;
    const midX = x1 + bandW / 2;
    const pillLabel = w.isCustomTimeRange
      ? w.timeLabel.replace(/\s+/g, ' ').toUpperCase()
      : `PLAY ${w.shortTimeLabel}`.toUpperCase();
    const pillFontSize = isDense ? 16 : 18;
    const desiredPillW = Math.max(185, pillLabel.length * (isDense ? 10.2 : 11.4) + 36);
    const pillW = Math.min(chartWidth - 12, Math.max(Math.max(142, bandW * 0.78), desiredPillW));
    const pillX = Math.max(chartLeft + 6, Math.min(chartRight - pillW - 6, midX - pillW / 2));
    return `
      <rect x="${x1.toFixed(1)}" y="${timelineTop}" width="${bandW.toFixed(1)}" height="${(timelineBottom - timelineTop).toFixed(1)}" rx="12" fill="rgba(16, 185, 129, 0.14)" stroke="#10b981" stroke-width="2" stroke-dasharray="6,5"/>
      <rect x="${pillX.toFixed(1)}" y="${timelineTop - 18}" width="${pillW.toFixed(1)}" height="36" rx="18" fill="#10b981"/>
      <text x="${(pillX + pillW / 2).toFixed(1)}" y="${timelineTop + 6}" text-anchor="middle" fill="#022c22" font-family="${FONT}" font-size="${pillFontSize}" font-weight="800" letter-spacing="0.5">${escapeXml(pillLabel)}</text>
    `;
  }).join('');

  // Sunset marker inside visible hourly range
  let sunsetSvg = '';
  const sunsetDec = view.dayInfo?.sunsetDecimal;
  if (typeof sunsetDec === 'number' && hours.length > 0) {
    const minH = hours[0].hour;
    const maxH = hours[hours.length - 1].hour + 1;
    if (sunsetDec >= minH && sunsetDec <= maxH) {
      const sx = xForHourDecimal(sunsetDec);
      const labelX = sx > chartRight - 180 ? sx - 8 : sx + 8;
      const anchor = sx > chartRight - 180 ? 'end' : 'start';
      sunsetSvg = `
        <line x1="${sx.toFixed(1)}" y1="${timelineTop + 18}" x2="${sx.toFixed(1)}" y2="${curveBottom + 14}" stroke="#f59e0b" stroke-width="2" stroke-dasharray="5,5"/>
        <text x="${labelX.toFixed(1)}" y="${curveTop - 22}" text-anchor="${anchor}" fill="#fbbf24" font-family="${FONT}" font-size="${isDense ? 16 : 18}" font-weight="700">Sunset ${escapeXml(summary.sunsetText || '')}</text>
      `;
    }
  }

  // Temperature points
  const validTemps = hours.map((h) => h.temp).filter((t) => typeof t === 'number');
  const tMin = validTemps.length > 0 ? Math.min(...validTemps) : 45;
  const tMax = validTemps.length > 0 ? Math.max(...validTemps) : 75;
  const tSpan = Math.max(8, tMax - tMin);
  const tLow = tMin - tSpan * 0.18;
  const tHigh = tMax + tSpan * 0.25;

  const tempPoints = hours.map((h, i) => {
    const x = xForCol(i);
    const val = typeof h.temp === 'number' ? h.temp : (tMin + tMax) / 2;
    const ratio = (val - tLow) / Math.max(1, tHigh - tLow);
    const y = curveBottom - ratio * (curveBottom - curveTop);
    return { x, y, val: Math.round(val), hour: h };
  });

  const curvePath = buildSmoothCurvePath(tempPoints);
  const areaPath = tempPoints.length >= 2
    ? `${curvePath} L ${tempPoints[tempPoints.length - 1].x.toFixed(1)} ${curveBottom + 14} L ${tempPoints[0].x.toFixed(1)} ${curveBottom + 14} Z`
    : '';

  // Precipitation probability curve + rainfall volume points
  const rainMidY = rainTop + rainBarMaxH * 0.5;
  const rainScaleFontSize = isDense ? 9.5 : 11;
  const rainScaleX = chartLeft + (isDense ? 5 : 8);
  const rainInScaleX = chartRight - (isDense ? 5 : 8);
  const precipGridSvg = `
    <line x1="${chartLeft + 8}" y1="${rainTop}" x2="${chartRight - 8}" y2="${rainTop}" stroke="rgba(148,163,184,0.14)" stroke-width="1" stroke-dasharray="4,4"/>
    <line x1="${chartLeft + 8}" y1="${rainMidY.toFixed(1)}" x2="${chartRight - 8}" y2="${rainMidY.toFixed(1)}" stroke="rgba(148,163,184,0.16)" stroke-width="1" stroke-dasharray="4,4"/>
    <line x1="${chartLeft + 8}" y1="${rainGraphBottom}" x2="${chartRight - 8}" y2="${rainGraphBottom}" stroke="rgba(148,163,184,0.30)" stroke-width="1.2"/>
    <text x="${rainScaleX}" y="${rainTop + 12}" fill="#64748b" font-family="${FONT}" font-size="${rainScaleFontSize}" font-weight="700">100%</text>
    <text x="${rainScaleX}" y="${(rainMidY - 4).toFixed(1)}" fill="#64748b" font-family="${FONT}" font-size="${rainScaleFontSize}" font-weight="700">50%</text>
    <text x="${rainScaleX}" y="${rainGraphBottom - 4}" fill="#64748b" font-family="${FONT}" font-size="${rainScaleFontSize}" font-weight="700">0%</text>
    <text x="${rainInScaleX}" y="${rainTop + 12}" text-anchor="end" fill="#a78bfa" opacity="0.85" font-family="${FONT}" font-size="${rainScaleFontSize}" font-weight="700">${maxHourPrecipIn.toFixed(2)}"</text>
    <text x="${rainInScaleX}" y="${(rainMidY - 4).toFixed(1)}" text-anchor="end" fill="#a78bfa" opacity="0.85" font-family="${FONT}" font-size="${rainScaleFontSize}" font-weight="700">${(maxHourPrecipIn * 0.5).toFixed(2)}"</text>
    <text x="${rainInScaleX}" y="${rainGraphBottom - 4}" text-anchor="end" fill="#a78bfa" opacity="0.85" font-family="${FONT}" font-size="${rainScaleFontSize}" font-weight="700">0.00"</text>
  `;

  const rainPoints = hours.map((h, i) => {
    const x = xForCol(i);
    const rainPct = Math.max(0, Math.min(100, Math.round(h.rainChance || 0)));
    const precipIn = Math.max(0, Number(h.precipIn || 0));
    const y = rainGraphBottom - (rainPct / 100) * rainBarMaxH;
    return { x, y, rainPct, precipIn, hour: h };
  });
  const precipCurvePath = buildSmoothCurvePath(rainPoints);

  const precipBarsSvg = rainPoints.map((rp) => {
    const barW = Math.min(34, Math.max(14, colW * 0.30));
    const volW = Math.min(18, Math.max(8, barW * 0.46));
    if (rp.precipIn >= 0.005) {
      const volH = Math.max(6, Math.min(rainBarMaxH, (rp.precipIn / maxHourPrecipIn) * rainBarMaxH));
      return `<rect x="${(rp.x - volW / 2).toFixed(1)}" y="${(rainGraphBottom - volH).toFixed(1)}" width="${volW.toFixed(1)}" height="${volH.toFixed(1)}" rx="3" fill="#c084fc"/>`;
    }
    if (rp.precipIn > 0) {
      const volH = 4;
      return `<rect x="${(rp.x - volW / 2).toFixed(1)}" y="${(rainGraphBottom - volH).toFixed(1)}" width="${volW.toFixed(1)}" height="${volH.toFixed(1)}" rx="2" fill="#c084fc" opacity="0.75"/>`;
    }
    return '';
  }).join('');

  // Columns: hour label, vector icon, temp dot+label, rain bar, wind speed
  const columnsSvg = tempPoints.map((pt, i) => {
    const h = pt.hour;
    const cx = pt.x;
    const isPlay = h.inPlayWindow;
    const hourColor = isPlay ? '#34d399' : '#94a3b8';
    const hourWeight = isPlay ? '800' : '600';

    // Grid divider
    const gridLine = i > 0
      ? `<line x1="${(chartLeft + i * colW).toFixed(1)}" y1="${timelineTop + 14}" x2="${(chartLeft + i * colW).toFixed(1)}" y2="${timelineBottom - 8}" stroke="rgba(148,163,184,0.10)" stroke-width="1"/>`
      : '';

    // Rain dot & labels
    const rp = rainPoints[i];
    const rainPct = rp.rainPct;
    const precipIn = rp.precipIn;
    const rainLabelColor = rainPct >= 25 ? '#a5b4fc' : '#94a3b8';
    const rainDotFill = rainPct >= 50 ? '#818cf8' : (rainPct >= 25 ? '#a5b4fc' : (isPlay ? '#34d399' : '#c7d2fe'));

    // Wind + direction arrow + gusts/compass sub-line
    const wMph = Math.round(h.windMph || 0);
    const gMph = Math.round(h.gustMph || 0);
    const isWindy = wMph >= 15 || gMph >= 20;
    const windColor = isWindy ? '#fbbf24' : '#e2e8f0';
    const windMain = isDense ? `${wMph}mph` : `${wMph} mph`;
    const dirLabel = h.windDirLabel || '';
    const windSub = gMph > wMph + 3
      ? (isDense ? `g${gMph}${dirLabel ? ' ' + dirLabel : ''}` : `gust ${gMph}`)
      : dirLabel;
    const hourFontSize = isDense ? 20 : 24;
    const iconScale = isDense ? 1.45 : 1.75;
    const tempFontSize = isDense ? 22 : 26;
    const rainFontSize = isDense ? 18 : 21;
    const rainInFontSize = isDense ? 13 : 15;
    const windFontSize = isDense ? 16 : 21;
    const windSubFontSize = isDense ? 13 : 15;

    const hasDirArrow = typeof h.windDirDeg === 'number' && Number.isFinite(h.windDirDeg);
    const estWindTextW = windMain.length * (isDense ? 10.2 : 12.0);
    const arrowScale = isDense ? 0.85 : 1.05;
    const windTextAnchor = hasDirArrow ? 'start' : 'middle';
    const windGroupLeft = cx - (estWindTextW + 14) / 2;
    const windTextX = hasDirArrow ? (windGroupLeft + 14) : cx;
    const arrowSvg = hasDirArrow
      ? renderWindDirectionArrowSvg(h.windDirDeg, windGroupLeft + 5, windRowY - 7, isWindy ? '#fbbf24' : '#7dd3fc', arrowScale)
      : '';

    return `
      ${gridLine}
      <text x="${cx.toFixed(1)}" y="${hourHeaderY}" text-anchor="middle" fill="${hourColor}" font-family="${FONT}" font-size="${hourFontSize}" font-weight="${hourWeight}">${escapeXml(formatHourShort(h.hour))}</text>
      ${renderSvgWeatherIcon(h.iconType, cx, iconY, iconScale)}
      <circle cx="${cx.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${isPlay ? '8' : '6'}" fill="${isPlay ? '#34d399' : '#f8fafc'}" stroke="#0f172a" stroke-width="2.5"/>
      <text x="${cx.toFixed(1)}" y="${(pt.y - 18).toFixed(1)}" text-anchor="middle" fill="${isPlay ? '#6ee7b7' : '#f8fafc'}" font-family="${FONT}" font-size="${tempFontSize}" font-weight="800">${pt.val}°</text>
      <circle cx="${cx.toFixed(1)}" cy="${rp.y.toFixed(1)}" r="${isPlay ? '5.5' : '4.5'}" fill="${rainDotFill}" stroke="#0f172a" stroke-width="2"/>
      <text x="${cx.toFixed(1)}" y="${rainBaseY}" text-anchor="middle" fill="${rainLabelColor}" font-family="${FONT}" font-size="${rainFontSize}" font-weight="${rainPct >= 25 ? '800' : '600'}">${rainPct}%</text>
      ${precipIn >= 0.005 ? `<text x="${cx.toFixed(1)}" y="${rainInLabelY}" text-anchor="middle" fill="#d8b4fe" font-family="${FONT}" font-size="${rainInFontSize}" font-weight="700">${precipIn.toFixed(2)}"</text>` : (precipIn > 0 ? `<text x="${cx.toFixed(1)}" y="${rainInLabelY}" text-anchor="middle" fill="#d8b4fe" font-family="${FONT}" font-size="${rainInFontSize}" font-weight="700">&lt;0.01"</text>` : `<text x="${cx.toFixed(1)}" y="${rainInLabelY}" text-anchor="middle" fill="#64748b" font-family="${FONT}" font-size="${rainInFontSize}" font-weight="600">0.00"</text>`)}
      ${arrowSvg}
      <text x="${windTextX.toFixed(1)}" y="${windRowY}" text-anchor="${windTextAnchor}" fill="${windColor}" font-family="${FONT}" font-size="${windFontSize}" font-weight="${isWindy ? '800' : '700'}">${escapeXml(windMain)}</text>
      ${windSub ? `<text x="${cx.toFixed(1)}" y="${windRowY + 22}" text-anchor="middle" fill="#94a3b8" font-family="${FONT}" font-size="${windSubFontSize}" font-weight="600">${escapeXml(windSub)}</text>` : ''}
    `;
  }).join('');

  // Poll banner text
  let subBannerText = `Hourly outdoor tennis forecast • ${summary.condition}`;
  if (pollWindows.length === 1) {
    const pw = pollWindows[0];
    if (pw.isCustomTimeRange) {
      subBannerText = `TIME WINDOW: ${pw.timeLabel} (${pw.spotsLabel})  •  ${summary.condition}`;
    } else {
      const cleanTitle = stripEmojiForSvg(pw.pollTitle).trim() || 'Match Poll';
      const prefix = pw.isRecurringUpcoming ? 'UPCOMING POLL' : 'POLL';
      subBannerText = `${prefix}: ${cleanTitle}  •  Play Time: ${pw.timeLabel} (${pw.spotsLabel})`;
    }
  } else if (pollWindows.length > 1) {
    const times = pollWindows.map((w) => w.shortTimeLabel).join(' & ');
    const cleanTitle = stripEmojiForSvg(pollWindows[0].pollTitle).trim() || 'Match Poll';
    const prefix = pollWindows.every((w) => w.isRecurringUpcoming) ? 'UPCOMING POLLS' : 'POLLS';
    subBannerText = `${prefix} (${pollWindows.length}): ${cleanTitle}  •  Play Times: ${times}`;
  }
  if (subBannerText.length > 82) {
    subBannerText = `${subBannerText.slice(0, 79)}...`;
  }

  // KPI Cards
  const kpiGap = 16;
  const kpiW = (chartWidth - kpiGap * 3) / 4;
  const tempDisplay = summary.minTemp === summary.maxTemp
    ? `${summary.maxTemp}°F`
    : `${summary.minTemp}°–${summary.maxTemp}°F`;
  const tempSub = summary.maxHumidity !== null
    ? `Feels ${summary.feelsLike}°F • ${summary.maxHumidity}% RH`
    : `Feels like ${summary.feelsLike}°F`;

  let rainSub;
  if (summary.wetCourtRisk) {
    rainSub = summary.dryEtaText || `Prior: ${summary.priorPrecipIn}" (${summary.priorMaxRainChance}%)`;
  } else if (summary.dewRisk) {
    rainSub = summary.minDewSpread !== null ? `Dew risk (${summary.minDewSpread}° sp)` : 'Dew slick court risk';
  } else if (summary.driedBeforePlayText) {
    rainSub = summary.driedBeforePlayText;
  } else if (pollWindows.length > 0) {
    rainSub = summary.totalPrecipIn > 0 ? `${summary.totalPrecipIn}" in window` : 'Prior rain: dry';
  } else {
    rainSub = summary.totalPrecipIn > 0 ? `Accum: ${summary.totalPrecipIn}"` : 'Dry courts expected';
  }

  const windSubText = summary.dominantWindDir
    ? `${summary.dominantWindDir} • Gusts ${summary.maxGustMph} mph`
    : `Gusts up to ${summary.maxGustMph} mph`;

  let condSubText = summary.sunsetText ? `Sunset ${summary.sunsetText}` : '7-day forecast';
  if (summary.lightsNeeded) {
    condSubText = summary.sunsetText ? `Sunset ${summary.sunsetText} • Lights` : 'Court lights needed';
  } else if (summary.maxUv !== null && summary.maxUv >= 3 && summary.sunsetText) {
    condSubText = `Sunset ${summary.sunsetText} • UV ${Math.round(summary.maxUv)}`;
  } else if (summary.maxAqi !== null && summary.sunsetText) {
    condSubText = `Sunset ${summary.sunsetText} • AQI ${summary.maxAqi}`;
  }

  const kpis = [
    {
      label: pollWindows.some((w) => w.isCustomTimeRange)
        ? 'WINDOW TEMP'
        : (pollWindows.length > 0 ? 'PLAY TEMP' : 'TEMP RANGE'),
      value: tempDisplay,
      sub: tempSub,
      accent: '#38bdf8'
    },
    {
      label: 'RAIN / COURTS',
      value: `${summary.maxRainChance}% max`,
      sub: rainSub,
      accent: summary.maxRainChance >= 25 || summary.wetCourtRisk || summary.dewRisk ? '#fbbf24' : '#34d399'
    },
    {
      label: 'WIND / GUSTS',
      value: `${summary.maxWindMph} mph`,
      sub: windSubText,
      accent: summary.maxWindMph >= 15 || summary.maxGustMph >= 20 ? '#fbbf24' : '#a78bfa'
    },
    {
      label: 'CONDITIONS',
      value: summary.condition.length > 14 ? `${summary.condition.slice(0, 13)}…` : summary.condition,
      sub: condSubText,
      accent: summary.maxAqi !== null && summary.maxAqi >= 101 ? '#f87171' : '#f59e0b'
    }
  ];

  // Court Insights pill strip
  let tipsSvg = '';
  if (hasTips) {
    const pills = [];
    let curX = chartLeft + 158;
    for (const tip of tennisTips) {
      const label = String(tip.label || '').trim();
      if (!label) continue;
      const pillW = Math.round(label.length * 9.8 + 28);
      if (curX + pillW > chartRight) break;
      const pal = getTipPalette(tip.tone);
      pills.push(`
        <rect x="${curX}" y="${tipsRowY}" width="${pillW}" height="34" rx="17" fill="${pal.bg}" stroke="${pal.border}" stroke-width="1.2"/>
        <text x="${(curX + pillW / 2).toFixed(1)}" y="${tipsRowY + 23}" text-anchor="middle" fill="${pal.text}" font-family="${FONT}" font-size="16" font-weight="700">${escapeXml(label)}</text>
      `);
      curX += pillW + 10;
    }
    if (pills.length > 0) {
      tipsSvg = `
        <text x="${chartLeft}" y="${tipsRowY + 23}" fill="#64748b" font-family="${FONT}" font-size="15" font-weight="800" letter-spacing="0.6">COURT INSIGHTS</text>
        ${pills.join('')}
      `;
    }
  }

  const kpisSvg = kpis.map((k, idx) => {
    const kx = chartLeft + idx * (kpiW + kpiGap);
    const valFontSize = k.value.length > 10 ? 27 : 31;
    return `
      <rect x="${kx.toFixed(1)}" y="${kpiTop}" width="${kpiW.toFixed(1)}" height="${kpiHeight}" rx="14" fill="#1e293b" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>
      <rect x="${kx.toFixed(1)}" y="${kpiTop + 16}" width="5" height="${kpiHeight - 32}" rx="2.5" fill="${k.accent}"/>
      <text x="${(kx + 20).toFixed(1)}" y="${kpiTop + 32}" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.7">${escapeXml(k.label)}</text>
      <text x="${(kx + 20).toFixed(1)}" y="${kpiTop + 72}" fill="#f8fafc" font-family="${FONT}" font-size="${valFontSize}" font-weight="800">${escapeXml(k.value)}</text>
      <text x="${(kx + 20).toFixed(1)}" y="${kpiTop + 102}" fill="#cbd5e1" font-family="${FONT}" font-size="18" font-weight="600">${escapeXml(k.sub)}</text>
    `;
  }).join('');

  // 3-Day outlook strip in footer
  const outlookText = (view.outlookDays || []).map((d) => {
    const name = formatShortDayName(d.date, view.todayDateKey);
    const minT = d.minTemp !== null ? Math.round(d.minTemp) : '?';
    const maxT = d.maxTemp !== null ? Math.round(d.maxTemp) : '?';
    return `${name}: ${minT}–${maxT}°F (${Math.round(d.rainChance || 0)}%)`;
  }).join('   •   ');

  const otherPollsNote = view.otherPollWindows && view.otherPollWindows.length > 0
    ? `Next poll: ${formatShortDayName(view.otherPollWindows[0].dateKey, view.todayDateKey)} ${view.otherPollWindows[0].shortTimeLabel}`
    : (view.sourceLabel || 'Open-Meteo Hourly Forecast');

  const titleText = view.locationLabel.length > 44 ? `${view.locationLabel.slice(0, 41)}...` : view.locationLabel;
  const titleFontSize = titleText.length > 34 ? 31 : (titleText.length > 26 ? 35 : 40);
  const subBannerWidth = Math.min(chartWidth, Math.max(400, subBannerText.length * 11.2 + 38));
  const precipLegendText = `Chance % (curve) • Rain in/hr (bars) • ${totalChartPrecipIn.toFixed(2)}" total`;

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
    <linearGradient id="tempFill" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.02"/>
    </linearGradient>
  </defs>

  <rect width="${W}" height="${H}" rx="24" fill="url(#bgGrad)"/>

  <!-- Header -->
  <text x="${padX}" y="60" fill="#f8fafc" font-family="${FONT}" font-size="${titleFontSize}" font-weight="800">${escapeXml(titleText)}</text>
  <text x="${padX}" y="96" fill="#94a3b8" font-family="${FONT}" font-size="23" font-weight="600">${escapeXml(view.dateHeading)}</text>
  <rect x="${padX}" y="114" width="${subBannerWidth.toFixed(1)}" height="38" rx="19" fill="${pollWindows.length > 0 ? 'rgba(16, 185, 129, 0.16)' : 'rgba(56, 189, 248, 0.14)'}" stroke="${pollWindows.length > 0 ? 'rgba(16, 185, 129, 0.45)' : 'rgba(56, 189, 248, 0.35)'}" stroke-width="1.2"/>
  <text x="${padX + 18}" y="139" fill="${pollWindows.length > 0 ? '#6ee7b7' : '#7dd3fc'}" font-family="${FONT}" font-size="19" font-weight="700">${escapeXml(subBannerText)}</text>

  <!-- Playability Badge -->
  <rect x="${W - padX - 296}" y="34" width="296" height="58" rx="29" fill="${verdict.bg}" stroke="${verdict.border}" stroke-width="2"/>
  <text x="${W - padX - 148}" y="70" text-anchor="middle" fill="${verdict.color}" font-family="${FONT}" font-size="21" font-weight="800" letter-spacing="0.7">${escapeXml(verdict.label)}</text>

  <!-- KPI Summary Strip -->
  ${kpisSvg}

  <!-- Main Timeline Container -->
  <rect x="${chartLeft}" y="${timelineTop}" width="${chartWidth}" height="${timelineBottom - timelineTop}" rx="16" fill="#172033" stroke="rgba(148,163,184,0.18)" stroke-width="1.2"/>

  <!-- Play Window Band & Sunset -->
  ${playBandsSvg}
  ${sunsetSvg}

  <!-- Track Labels -->
  <text x="${chartLeft + 14}" y="${rainTrackLabelY}" fill="#64748b" stroke="#172033" stroke-width="4" paint-order="stroke" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.7">PRECIPITATION</text>
  <text x="${chartRight - 14}" y="${rainTrackLabelY}" text-anchor="end" fill="#94a3b8" stroke="#172033" stroke-width="4" paint-order="stroke" font-family="${FONT}" font-size="14" font-weight="600">${escapeXml(precipLegendText)}</text>
  <text x="${chartLeft + 14}" y="${windTrackLabelY}" fill="#64748b" stroke="#172033" stroke-width="4" paint-order="stroke" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.7">WIND / GUSTS</text>

  <!-- Precipitation Graph Grid, Bars & Curve -->
  ${precipGridSvg}
  ${precipBarsSvg}
  ${precipCurvePath ? `<path d="${precipCurvePath}" fill="none" stroke="#818cf8" stroke-width="3" stroke-linecap="round"/>` : ''}

  <!-- Temperature Area & Curve -->
  ${areaPath ? `<path d="${areaPath}" fill="url(#tempFill)"/>` : ''}
  ${curvePath ? `<path d="${curvePath}" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linecap="round"/>` : ''}

  <!-- Hourly Columns -->
  ${columnsSvg}

  <!-- Court Insights Strip -->
  ${tipsSvg}

  <!-- Footer -->
  <line x1="${padX}" y1="${footerTop}" x2="${W - padX}" y2="${footerTop}" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
  <text x="${padX}" y="${footerTop + 36}" fill="#cbd5e1" font-family="${FONT}" font-size="19" font-weight="600">${escapeXml(outlookText)}</text>
  <text x="${W - padX}" y="${footerTop + 36}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="18" font-weight="600">${escapeXml(otherPollsNote)}</text>
</svg>`;

  if (options.returnSvg) {
    return { svg, buffer: null };
  }

  const fontFiles = Array.isArray(options.fontFiles) ? options.fontFiles : BUNDLED_FONT_FILES;
  const hasBundledFonts = fontFiles.length > 0;
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: outputWidth
    },
    font: {
      loadSystemFonts: options.loadSystemFonts ?? !hasBundledFonts,
      fontFiles,
      defaultFontFamily: hasBundledFonts ? 'Inter' : undefined,
      sansSerifFamily: hasBundledFonts ? 'Inter' : undefined
    }
  });
  return Buffer.from(resvg.render().asPng());
}

const _weatherAlertCache = new Map();

/**
 * Evaluates a contiguous slice of forecast hours (e.g. a 2-hour play window) for tennis suitability.
 */
function scoreTennisWindow(slice, dayInfo, hourly, options = {}) {
  const temps = slice.map((h) => h.temp).filter((v) => typeof v === 'number');
  const feels = slice.map((h) => h.feelsLike).filter((v) => typeof v === 'number');
  const avgTemp = temps.length > 0 ? temps.reduce((a, b) => a + b, 0) / temps.length : 65;
  const minTemp = temps.length > 0 ? Math.min(...temps) : avgTemp;
  const maxTemp = temps.length > 0 ? Math.max(...temps) : avgTemp;
  const avgFeels = feels.length > 0 ? feels.reduce((a, b) => a + b, 0) / feels.length : avgTemp;
  const maxRainChance = slice.length > 0 ? Math.max(...slice.map((h) => h.rainChance || 0)) : 0;
  const totalPrecipIn = slice.reduce((acc, h) => acc + (h.precipIn || 0), 0);
  const maxWindMph = slice.length > 0 ? Math.max(...slice.map((h) => h.windMph || 0)) : 0;
  const maxGustMph = slice.length > 0 ? Math.max(...slice.map((h) => h.gustMph || 0)) : 0;

  let sumSin = 0;
  let sumCos = 0;
  let dirCount = 0;
  for (const h of slice) {
    if (typeof h.windDirDeg === 'number' && Number.isFinite(h.windDirDeg)) {
      const w = Math.max(1, h.windMph || 1);
      const r = (h.windDirDeg * Math.PI) / 180;
      sumSin += Math.sin(r) * w;
      sumCos += Math.cos(r) * w;
      dirCount += 1;
    }
  }
  const windDirDeg = dirCount > 0 ? Math.round((((Math.atan2(sumSin, sumCos) * 180) / Math.PI) + 360) % 360) : null;
  const windDirLabel = windDirDeg !== null ? degreesToCompass(windDirDeg) : null;

  const aqiVals = slice.map((h) => h.aqi).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const maxAqi = aqiVals.length > 0 ? Math.round(Math.max(...aqiVals)) : null;
  const uvVals = slice.map((h) => h.uvIndex).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const maxUv = uvVals.length > 0 ? Number(Math.max(...uvVals).toFixed(1)) : null;

  const startHour = slice[0].hour;
  const endHour = slice[slice.length - 1].hour + 1;
  const sunsetDec = dayInfo?.sunsetDecimal ?? null;
  const twilightEnd = typeof sunsetDec === 'number' ? Math.min(24, sunsetDec + 0.45) : null;
  const lightsNeeded = twilightEnd !== null ? endHour > twilightEnd - 0.1 : false;

  const dewRisk = slice.some((h) => {
    const spread = (typeof h.temp === 'number' && typeof h.dewPoint === 'number') ? (h.temp - h.dewPoint) : null;
    const lowSunOrDark = (typeof h.solarWm2 === 'number' && h.solarWm2 < 150) || (sunsetDec !== null && (h.hour + 1) >= sunsetDec) || h.hour <= 8;
    if (lowSunOrDark && ((spread !== null && spread <= 3.5) || (typeof h.humidity === 'number' && h.humidity >= 88 && (spread === null || spread <= 5.5)))) {
      return true;
    }
    return spread !== null && spread <= 2.5 && typeof h.humidity === 'number' && h.humidity >= 90;
  });

  const moisture = analyzeCourtMoisture(hourly, dayInfo, [{ startHourDecimal: startHour, endHourDecimal: endHour }], slice);

  let score = 100;
  if (maxRainChance >= 60) score -= 55;
  else if (maxRainChance >= 35) score -= 35;
  else if (maxRainChance >= 20) score -= 18;
  else score -= maxRainChance * 0.4;

  if (totalPrecipIn >= 0.04) score -= 35;
  else if (totalPrecipIn > 0) score -= 15;

  if (moisture.wetCourtRisk) score -= 24;
  if (dewRisk) score -= 12;

  if (maxWindMph >= 18) score -= 28;
  else if (maxWindMph >= 14) score -= 15;
  else if (maxWindMph >= 10) score -= 6;

  if (maxGustMph >= 25) score -= 18;
  else if (maxGustMph >= 20) score -= 9;

  if (avgTemp < 60) score -= (60 - avgTemp) * 1.1;
  else if (avgTemp > 80) score -= (avgTemp - 80) * 1.3;

  if (maxAqi !== null) {
    if (maxAqi >= 151) score -= 45;
    else if (maxAqi >= 101) score -= 22;
    else if (maxAqi >= 65) score -= 5;
  }

  if (lightsNeeded) score -= 4;

  const finalScore = Math.max(0, Math.min(100, Math.round(score)));
  let rating = 'POOR';
  let tone = 'bad';
  if (finalScore >= 82) {
    rating = 'IDEAL';
    tone = 'good';
  } else if (finalScore >= 65) {
    rating = 'GOOD';
    tone = 'good';
  } else if (finalScore >= 45) {
    rating = 'FAIR';
    tone = 'warn';
  }

  const midHour = slice[Math.floor(slice.length / 2)] || slice[0];
  const sunriseDec = dayInfo?.sunriseDecimal ?? null;
  const isNight = (sunsetDec !== null && midHour.hour >= Math.ceil(sunsetDec)) ||
    (sunriseDec !== null && midHour.hour < Math.floor(sunriseDec));

  const tags = [];
  if (maxRainChance >= 35 || totalPrecipIn >= 0.02) tags.push('Rain Risk');
  else if (moisture.wetCourtRisk) tags.push(moisture.dryEtaText || 'Wet Courts');
  else tags.push('Dry Courts');
  if (dewRisk) tags.push('Dew Risk');
  if (maxWindMph >= 15 || maxGustMph >= 22) tags.push('Windy');
  else if (maxWindMph <= 8) tags.push('Calm');
  if (maxAqi !== null && maxAqi >= 101) tags.push(`AQI ${maxAqi}`);
  if (lightsNeeded) tags.push('Lights');
  else if (maxUv !== null && maxUv >= 6) tags.push(`UV ${Math.round(maxUv)}`);

  return {
    dateKey: dayInfo.date,
    startHour,
    endHour,
    timeLabel: `${formatDecimalTime(startHour)} – ${formatDecimalTime(endHour >= 24 ? 0 : endHour)}`,
    shortLabel: `${formatHourShort(startHour)}–${formatHourShort(endHour >= 24 ? 0 : endHour)}`,
    score: finalScore,
    rating,
    tone,
    avgTemp: Math.round(avgTemp),
    minTemp: Math.round(minTemp),
    maxTemp: Math.round(maxTemp),
    feelsLike: Math.round(avgFeels),
    maxRainChance: Math.round(maxRainChance),
    totalPrecipIn: Number(totalPrecipIn.toFixed(2)),
    maxWindMph: Math.round(maxWindMph),
    maxGustMph: Math.round(maxGustMph),
    windDirDeg,
    windDirLabel,
    maxAqi,
    maxUv,
    dewRisk,
    wetCourtRisk: moisture.wetCourtRisk,
    lightsNeeded,
    iconType: getWeatherIconType(midHour.weatherCode, isNight),
    condition: midHour.condition || dayInfo.condition || 'Clear',
    tags: tags.slice(0, 3)
  };
}

/**
 * Scans upcoming forecast days (or weekend / specific day) to find & rank the best 2-hour outdoor tennis windows.
 */
function findBestPlayWindows(forecast, options = {}) {
  const timeZone = forecast?.timezone || DEFAULT_TIMEZONE;
  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const nowParts = getZoneParts(new Date(nowMs), timeZone);
  const todayDateKey = nowParts.dateKey;
  const days = Array.isArray(forecast?.days) ? forecast.days : [];
  const hourly = Array.isArray(forecast?.hourly) ? forecast.hourly : [];

  let scope = options.bestScope || (options.targetDateKey ? 'day' : 'upcoming');
  let candidateDays = [];

  if (scope === 'day' && options.targetDateKey) {
    const match = days.find((d) => d.date === options.targetDateKey);
    candidateDays = match ? [match] : days.slice(0, 1);
  } else if (scope === 'weekend') {
    candidateDays = days.filter((d) => {
      const [y, m, day] = d.date.split('-').map(Number);
      const dow = new Date(Date.UTC(y, m - 1, day, 12, 0, 0)).getUTCDay();
      if (dow !== 0 && dow !== 6) return false;
      if (d.date < todayDateKey) return false;
      if (d.date === todayDateKey && nowParts.hour >= 20) return false;
      return true;
    });
    if (candidateDays.length === 0) {
      candidateDays = days.filter((d) => d.date >= todayDateKey).slice(0, 5);
      scope = 'upcoming';
    }
  } else {
    candidateDays = days.filter((d) => d.date >= todayDateKey && !(d.date === todayDateKey && nowParts.hour >= 20)).slice(0, 5);
    if (candidateDays.length === 0) candidateDays = days.slice(0, 5);
  }

  const allCandidates = [];
  for (const dayInfo of candidateDays) {
    const dayHours = hourly.filter((h) => h.date === dayInfo.date).sort((a, b) => a.hour - b.hour);
    const hourMap = new Map(dayHours.map((h) => [h.hour, h]));
    const minStart = dayInfo.date === todayDateKey ? Math.max(7, nowParts.hour) : 7;
    for (let h = minStart; h <= 19; h++) {
      const h0 = hourMap.get(h);
      const h1 = hourMap.get(h + 1);
      if (!h0 || !h1) continue;
      const win = scoreTennisWindow([h0, h1], dayInfo, hourly, options);
      win.dayName = formatShortDayName(dayInfo.date, todayDateKey);
      win.dateLabel = formatDateHeading(dayInfo.date, todayDateKey);
      allCandidates.push(win);
    }
  }

  allCandidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.maxRainChance !== b.maxRainChance) return a.maxRainChance - b.maxRainChance;
    if (a.dateKey !== b.dateKey) return a.dateKey < b.dateKey ? -1 : 1;
    return a.startHour - b.startHour;
  });

  const limit = options.limit || (scope === 'day' ? 5 : 6);
  const maxPerDay = scope === 'day' ? 5 : (scope === 'weekend' ? 3 : 2);
  const perDayCount = new Map();
  const selected = [];

  for (const cand of allCandidates) {
    if (selected.length >= limit) break;
    const countForDay = perDayCount.get(cand.dateKey) || 0;
    if (countForDay >= maxPerDay) continue;
    const overlapsSameDay = selected.some((s) => s.dateKey === cand.dateKey && Math.abs(s.startHour - cand.startHour) < 2);
    if (overlapsSameDay) continue;
    selected.push({ ...cand, rank: selected.length + 1 });
    perDayCount.set(cand.dateKey, countForDay + 1);
  }

  let scopeHeading = 'Next 5 Days • Best 2-Hour Play Windows';
  if (scope === 'weekend') {
    scopeHeading = 'Weekend Outlook • Best 2-Hour Play Windows';
  } else if (scope === 'day' && candidateDays[0]) {
    scopeHeading = `${formatDateHeading(candidateDays[0].date, todayDateKey)} • Best Play Windows`;
  }

  return {
    locationLabel: forecast.label,
    sourceLabel: forecast.sourceLabel ? `${forecast.sourceLabel} • Tennis Scorer` : 'Open-Meteo Tennis Scorer',
    timezone: timeZone,
    scope,
    scopeHeading,
    todayDateKey,
    windows: selected,
    outlookDays: candidateDays.slice(0, 5)
  };
}

/**
 * Renders ranked Best Play Windows infographic PNG Buffer (or SVG if options.returnSvg is true).
 */
function renderBestWindowsInfographic(bestView, options = {}) {
  const W = 1200;
  const outputWidth = options.outputWidth || 1800;
  const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';
  const padX = 40;
  const innerW = W - padX * 2;
  const windows = bestView?.windows || [];

  const listTop = 166;
  const rowH = 104;
  const rowGap = 14;
  const listHeight = windows.length > 0 ? windows.length * rowH + (windows.length - 1) * rowGap : 130;
  const footerTop = listTop + listHeight + 22;
  const H = footerTop + 56;

  const topScore = windows[0]?.score ?? null;
  let badge = { label: 'NO DRY WINDOWS', color: '#f87171', bg: '#450a0a', border: '#dc2626' };
  if (topScore !== null && topScore >= 82) {
    badge = { label: `TOP WINDOW ${topScore}/100`, color: '#22c55e', bg: '#052e16', border: '#16a34a' };
  } else if (topScore !== null && topScore >= 60) {
    badge = { label: `BEST ${topScore}/100`, color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (topScore !== null) {
    badge = { label: `BEST ${topScore}/100`, color: '#f87171', bg: '#450a0a', border: '#dc2626' };
  }

  const titleText = bestView.locationLabel.length > 44 ? `${bestView.locationLabel.slice(0, 41)}...` : bestView.locationLabel;
  const titleFontSize = titleText.length > 34 ? 31 : (titleText.length > 26 ? 35 : 40);
  const subBannerText = windows.length > 0
    ? `Ranked #1 to #${windows.length} by dry courts, calm winds, mild temps & air quality`
    : 'No upcoming 2-hour play windows found in forecast range';
  const subBannerW = Math.min(innerW, Math.max(420, subBannerText.length * 10.6 + 38));

  const rowsSvg = windows.length > 0 ? windows.map((w, idx) => {
    const ry = listTop + idx * (rowH + rowGap);
    const rankColors = [
      { bg: '#451a03', border: '#f59e0b', text: '#fcd34d' },
      { bg: '#1e293b', border: '#94a3b8', text: '#e2e8f0' },
      { bg: '#431407', border: '#ea580c', text: '#fdba74' }
    ];
    const rc = rankColors[idx] || { bg: '#0f172a', border: '#334155', text: '#94a3b8' };
    const scoreTone = w.tone === 'good'
      ? { bg: '#052e16', border: '#16a34a', text: '#34d399' }
      : (w.tone === 'warn'
        ? { bg: '#451a03', border: '#d97706', text: '#fbbf24' }
        : { bg: '#450a0a', border: '#dc2626', text: '#f87171' });
    const accentBar = w.tone === 'good' ? '#10b981' : (w.tone === 'warn' ? '#f59e0b' : '#ef4444');

    const windLabel = w.windDirLabel
      ? `${w.maxWindMph} mph ${w.windDirLabel}`
      : `${w.maxWindMph} mph`;
    const arrowSvg = typeof w.windDirDeg === 'number'
      ? renderWindDirectionArrowSvg(w.windDirDeg, padX + 676, ry + 37, w.maxWindMph >= 15 ? '#fbbf24' : '#7dd3fc', 1.0)
      : '';
    const tagsText = w.tags.join(' • ');

    return `
      <rect x="${padX}" y="${ry}" width="${innerW}" height="${rowH}" rx="16" fill="#172033" stroke="${idx === 0 ? 'rgba(16, 185, 129, 0.5)' : 'rgba(148,163,184,0.18)'}" stroke-width="${idx === 0 ? 1.8 : 1.2}"/>
      <rect x="${padX}" y="${ry + 14}" width="6" height="${rowH - 28}" rx="3" fill="${accentBar}"/>
      <rect x="${padX + 22}" y="${ry + 24}" width="54" height="54" rx="14" fill="${rc.bg}" stroke="${rc.border}" stroke-width="1.5"/>
      <text x="${padX + 49}" y="${ry + 60}" text-anchor="middle" fill="${rc.text}" font-family="${FONT}" font-size="24" font-weight="800">#${w.rank}</text>
      ${renderSvgWeatherIcon(w.iconType, padX + 114, ry + 52, 1.5)}
      <text x="${padX + 154}" y="${ry + 44}" fill="#f8fafc" font-family="${FONT}" font-size="24" font-weight="800">${escapeXml(w.dateLabel)}</text>
      <text x="${padX + 154}" y="${ry + 76}" fill="#6ee7b7" font-family="${FONT}" font-size="20" font-weight="700">${escapeXml(w.timeLabel)}</text>
      <text x="${padX + 510}" y="${ry + 44}" fill="#f8fafc" font-family="${FONT}" font-size="23" font-weight="800">${w.avgTemp}°F</text>
      <text x="${padX + 510}" y="${ry + 74}" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">Feels ${w.feelsLike}°F</text>
      <text x="${padX + 600}" y="${ry + 44}" fill="${w.maxRainChance >= 25 ? '#7dd3fc' : '#cbd5e1'}" font-family="${FONT}" font-size="22" font-weight="700">${w.maxRainChance}%</text>
      <text x="${padX + 600}" y="${ry + 74}" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">Rain</text>
      ${arrowSvg}
      <text x="${padX + 686}" y="${ry + 44}" fill="${w.maxWindMph >= 15 ? '#fbbf24' : '#e2e8f0'}" font-family="${FONT}" font-size="21" font-weight="700">${escapeXml(windLabel)}</text>
      <text x="${padX + 670}" y="${ry + 74}" fill="#94a3b8" font-family="${FONT}" font-size="16" font-weight="600">${escapeXml(tagsText)}</text>
      <rect x="${W - padX - 166}" y="${ry + 20}" width="144" height="64" rx="14" fill="${scoreTone.bg}" stroke="${scoreTone.border}" stroke-width="1.5"/>
      <text x="${W - padX - 94}" y="${ry + 51}" text-anchor="middle" fill="${scoreTone.text}" font-family="${FONT}" font-size="25" font-weight="800">${w.score}</text>
      <text x="${W - padX - 94}" y="${ry + 73}" text-anchor="middle" fill="${scoreTone.text}" font-family="${FONT}" font-size="14" font-weight="800" letter-spacing="0.6">${w.rating}</text>
    `;
  }).join('') : `
    <rect x="${padX}" y="${listTop}" width="${innerW}" height="110" rx="16" fill="#172033" stroke="rgba(148,163,184,0.18)"/>
    <text x="${W / 2}" y="${listTop + 62}" text-anchor="middle" fill="#cbd5e1" font-family="${FONT}" font-size="22" font-weight="700">No upcoming outdoor play windows found</text>
  `;

  const outlookText = (bestView.outlookDays || []).slice(0, 3).map((d) => {
    const name = formatShortDayName(d.date, bestView.todayDateKey);
    const minT = d.minTemp !== null ? Math.round(d.minTemp) : '?';
    const maxT = d.maxTemp !== null ? Math.round(d.maxTemp) : '?';
    return `${name}: ${minT}–${maxT}°F (${Math.round(d.rainChance || 0)}%)`;
  }).join('   •   ');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bgGradBest" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120"/>
      <stop offset="100%" stop-color="#111827"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" rx="24" fill="url(#bgGradBest)"/>
  <text x="${padX}" y="60" fill="#f8fafc" font-family="${FONT}" font-size="${titleFontSize}" font-weight="800">${escapeXml(titleText)}</text>
  <text x="${padX}" y="96" fill="#94a3b8" font-family="${FONT}" font-size="23" font-weight="600">${escapeXml(bestView.scopeHeading)}</text>
  <rect x="${padX}" y="114" width="${subBannerW.toFixed(1)}" height="36" rx="18" fill="rgba(16, 185, 129, 0.14)" stroke="rgba(16, 185, 129, 0.4)" stroke-width="1.2"/>
  <text x="${padX + 18}" y="138" fill="#6ee7b7" font-family="${FONT}" font-size="18" font-weight="700">${escapeXml(subBannerText)}</text>
  <rect x="${W - padX - 296}" y="34" width="296" height="58" rx="29" fill="${badge.bg}" stroke="${badge.border}" stroke-width="2"/>
  <text x="${W - padX - 148}" y="70" text-anchor="middle" fill="${badge.color}" font-family="${FONT}" font-size="21" font-weight="800" letter-spacing="0.7">${escapeXml(badge.label)}</text>
  ${rowsSvg}
  <line x1="${padX}" y1="${footerTop}" x2="${W - padX}" y2="${footerTop}" stroke="rgba(148,163,184,0.16)" stroke-width="1.2"/>
  <text x="${padX}" y="${footerTop + 36}" fill="#cbd5e1" font-family="${FONT}" font-size="18" font-weight="600">${escapeXml(outlookText)}</text>
  <text x="${W - padX}" y="${footerTop + 36}" text-anchor="end" fill="#64748b" font-family="${FONT}" font-size="18" font-weight="600">${escapeXml(bestView.sourceLabel || 'Open-Meteo Tennis Scorer')}</text>
</svg>`;

  if (options.returnSvg) {
    return { svg, buffer: null };
  }

  const fontFiles = Array.isArray(options.fontFiles) ? options.fontFiles : BUNDLED_FONT_FILES;
  const hasBundledFonts = fontFiles.length > 0;
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: outputWidth
    },
    font: {
      loadSystemFonts: options.loadSystemFonts ?? !hasBundledFonts,
      fontFiles,
      defaultFontFamily: hasBundledFonts ? 'Inter' : undefined,
      sansSerifFamily: hasBundledFonts ? 'Inter' : undefined
    }
  });
  return Buffer.from(resvg.render().asPng());
}

/**
 * Caption text for weather infographic replies (empty so only the infographic image is sent).
 */
function formatForecast(forecast, view = null) {
  if (!view && forecast) {
    view = buildHourlyWeatherView(forecast);
  }
  if (!view) {
    return 'No weather forecast available.';
  }
  return '';
}

/**
 * High-level helper that fetches forecast, aligns with group polls, renders PNG infographic,
 * and returns { image: Buffer, caption: string, view, bestView, forecast }.
 */
async function buildWeatherInfographicReply(location, options = {}) {
  const groupLoc = options.chatId && typeof groupsConfig.getWeatherLocation === 'function'
    ? groupsConfig.getWeatherLocation(options.chatId)
    : null;
  const effectiveLocation = location || groupLoc || DEFAULT_LOCATION;
  const forecast = await getForecast(effectiveLocation, options);
  let resolvedLocationLabel = options.locationLabel || null;
  if (!resolvedLocationLabel && !location && options.chatId && typeof groupsConfig.getWeatherLocationLabel === 'function') {
    resolvedLocationLabel = groupsConfig.getWeatherLocationLabel(options.chatId);
  }
  if (resolvedLocationLabel) {
    forecast.label = resolvedLocationLabel;
  }
  const aqiMap = await getAirQuality(forecast, options);
  attachAirQualityToForecast(forecast, aqiMap);

  const now = options.now || new Date();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  let targetDateKey = options.targetDateKey || null;
  let isBestWindows = Boolean(options.isBestWindows);
  let bestScope = options.bestScope || null;

  if (options.dayQuery) {
    const parsed = parseWeatherQuery(options.dayQuery, now, forecast.timezone);
    if (!targetDateKey) targetDateKey = parsed.targetDateKey;
    if (parsed.isBestWindows) {
      isBestWindows = true;
      if (!bestScope) bestScope = parsed.bestScope;
    }
  }

  if (isBestWindows) {
    const bestView = findBestPlayWindows(forecast, {
      targetDateKey,
      bestScope: bestScope || (targetDateKey ? 'day' : 'upcoming'),
      nowMs
    });
    const image = renderBestWindowsInfographic(bestView, options);
    return {
      image,
      caption: '',
      view: null,
      bestView,
      forecast
    };
  }

  let timeRange = options.timeRange || null;
  if (!timeRange && options.timeRangeQuery) {
    timeRange = parseWeatherQuery(options.timeRangeQuery, now, forecast.timezone).timeRange;
  }

  const view = buildHourlyWeatherView(forecast, {
    activePolls: options.activePolls,
    recurringPolls: options.recurringPolls,
    chatId: options.chatId,
    targetDateKey,
    timeRange,
    nowMs
  });

  const caption = formatForecast(forecast, view);
  const image = renderWeatherInfographic(view, options);

  return {
    image,
    caption,
    view,
    bestView: null,
    forecast
  };
}

function evaluatePollWeatherAlertReasons(view) {
  const summary = view?.summary || {};
  const reasons = [];
  let severityRank = 0; // 1 = warn, 2 = bad

  if (summary.maxRainChance >= 55 || summary.totalPrecipIn >= 0.05) {
    reasons.push(`Rain likely (${summary.maxRainChance}% max, ${summary.totalPrecipIn}" precip)`);
    severityRank = Math.max(severityRank, 2);
  } else if (summary.maxRainChance >= 40 || summary.totalPrecipIn >= 0.02) {
    reasons.push(`Rain risk (${summary.maxRainChance}% max)`);
    severityRank = Math.max(severityRank, 1);
  }

  if (summary.maxAqi !== null && summary.maxAqi >= 151) {
    reasons.push(`Unhealthy air quality (AQI ${summary.maxAqi})`);
    severityRank = Math.max(severityRank, 2);
  } else if (summary.maxAqi !== null && summary.maxAqi >= 101) {
    reasons.push(`Air quality alert (AQI ${summary.maxAqi})`);
    severityRank = Math.max(severityRank, 1);
  }

  if (summary.wetCourtRisk) {
    reasons.push(summary.dryEtaText ? `Wet courts (${summary.dryEtaText})` : 'Wet court risk from prior rain');
    severityRank = Math.max(severityRank, 1);
  }

  if (summary.maxWindMph >= 20 || summary.maxGustMph >= 28) {
    reasons.push(`High winds (${summary.maxWindMph} mph, gusts ${summary.maxGustMph} mph)`);
    severityRank = Math.max(severityRank, 1);
  }

  if (summary.maxTemp >= 95) {
    reasons.push(`High heat (${summary.maxTemp}°F)`);
    severityRank = Math.max(severityRank, 1);
  }

  return { reasons, severityRank };
}

function canClearPollWeatherAlert(view) {
  if (view?.verdict?.tone !== 'good') return false;
  const s = view?.summary || {};
  if (s.wetCourtRisk || s.dewRisk) return false;
  if ((s.maxRainChance || 0) > 15 || (s.totalPrecipIn || 0) > 0) return false;
  if ((s.maxWindMph || 0) > 12 || (s.maxGustMph || 0) > 18) return false;
  if (s.maxAqi !== null && s.maxAqi !== undefined && s.maxAqi > 80) return false;
  if (typeof s.maxTemp === 'number' && s.maxTemp > 90) return false;
  return true;
}

function saveWeatherAlertState(alertKey, state, pollObj, context, chatId) {
  _weatherAlertCache.set(alertKey, state);
  if (pollObj) {
    pollObj.weatherAlertState = pollObj.weatherAlertState || {};
    pollObj.weatherAlertState[alertKey] = state;
    if (typeof context?.persistPolls === 'function') {
      context.persistPolls(chatId);
    }
  }
}

/**
 * Periodically checks upcoming active polls (30m to 14h before play) and sends a proactive
 * weather alert + hourly infographic when adverse conditions are detected.
 */
async function checkAndSendPollWeatherAlerts(sock, context = {}, options = {}) {
  if (!sock || typeof sock.sendMessage !== 'function') return { alertsSent: 0 };
  const activePolls = context?.activePolls;
  if (!(activePolls instanceof Map) || activePolls.size === 0) return { alertsSent: 0 };

  const nowMs = Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const minLeadMs = 30 * 60 * 1000;
  const maxLeadMs = 14 * 60 * 60 * 1000;
  const cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : 6 * 60 * 60 * 1000;
  const escalationCooldownMs = Number.isFinite(options.escalationCooldownMs) ? options.escalationCooldownMs : 2 * 60 * 60 * 1000;
  const clearCooldownMs = Number.isFinite(options.clearCooldownMs) ? options.clearCooldownMs : 2 * 60 * 60 * 1000;
  const reAlertAfterClearCooldownMs = Number.isFinite(options.reAlertAfterClearCooldownMs) ? options.reAlertAfterClearCooldownMs : 4 * 60 * 60 * 1000;
  const alertDebounceMs = Number.isFinite(options.alertDebounceMs) ? options.alertDebounceMs : 15 * 60 * 1000;
  const clearDebounceMs = Number.isFinite(options.clearDebounceMs) ? options.clearDebounceMs : 20 * 60 * 1000;
  const maxAlertsPerWindow = Number.isFinite(options.maxAlertsPerWindow) ? options.maxAlertsPerWindow : 2;
  const maxClearsPerWindow = Number.isFinite(options.maxClearsPerWindow) ? options.maxClearsPerWindow : 1;

  const chatIds = new Set();
  for (const [, poll] of activePolls) {
    if (!poll || !poll.remoteJid) continue;
    const st = String(poll.status || 'active').toLowerCase();
    if (['cancelled', 'canceled', 'expired', 'completed', 'resolved'].includes(st)) continue;
    chatIds.add(poll.remoteJid);
  }

  const forecastCache = new Map();
  let alertsSent = 0;

  for (const chatId of chatIds) {
    if (typeof groupsConfig.isWeatherAlertsEnabled === 'function' && !groupsConfig.isWeatherAlertsEnabled(chatId)) {
      continue;
    }
    if (!options.bypassQuietHours && typeof groupsConfig.isInQuietHours === 'function' && groupsConfig.isInQuietHours(nowMs, chatId)) {
      continue;
    }

    const location = (typeof groupsConfig.getWeatherLocation === 'function' && groupsConfig.getWeatherLocation(chatId)) || DEFAULT_LOCATION;
    const cacheKey = typeof location === 'string' ? location : JSON.stringify(location);
    let forecast = forecastCache.get(cacheKey);
    if (!forecast) {
      try {
        forecast = await getForecast(location, options);
        if (typeof groupsConfig.getWeatherLocationLabel === 'function') {
          const courtDesc = groupsConfig.getWeatherLocationLabel(chatId);
          if (courtDesc) forecast.label = courtDesc;
        }
        const aqiMap = await getAirQuality(forecast, options);
        attachAirQualityToForecast(forecast, aqiMap);
        forecastCache.set(cacheKey, forecast);
      } catch (err) {
        console.error(`[weather-alert] Forecast failed for "${location}":`, err.message);
        continue;
      }
    }

    const timeZone = forecast.timezone || DEFAULT_TIMEZONE;
    const forecastDateKeys = (forecast.days || []).map((d) => d.date);
    const windows = extractPollPlayWindows(activePolls, chatId, {
      timeZone,
      nowMs,
      forecastDateKeys
    });

    for (const w of windows) {
      const leadMs = w.startMs - nowMs;
      if (leadMs < minLeadMs || leadMs > maxLeadMs) continue;

      const view = buildHourlyWeatherView(forecast, {
        pollWindows: [w],
        chatId,
        targetDateKey: w.dateKey,
        nowMs
      });
      const { reasons, severityRank } = evaluatePollWeatherAlertReasons(view);
      const alertKey = `${chatId}|${w.pollId}|${w.dateKey}|${Math.round(w.startHourDecimal * 60)}`;
      const pollObj = activePolls.get(w.pollId);
      const cached = _weatherAlertCache.get(alertKey) || pollObj?.weatherAlertState?.[alertKey] || null;
      const prevSeverity = cached?.severityRank || 0;
      const everAlerted = Boolean(cached?.everAlerted || prevSeverity > 0 || (cached?.clearedAt || 0) > 0);
      const alertCount = Number.isFinite(cached?.alertCount) ? cached.alertCount : (prevSeverity > 0 ? 1 : 0);
      const clearCount = Number.isFinite(cached?.clearCount) ? cached.clearCount : (cached?.clearedAt ? 1 : 0);
      const lastSentAt = cached?.lastSentAt || 0;
      const clearedAt = cached?.clearedAt || null;
      const pending = cached?.pendingTransition || null;

      if (reasons.length === 0 || severityRank <= 0) {
        if (!cached || prevSeverity <= 0) {
          if (pending) {
            saveWeatherAlertState(alertKey, {
              severityRank: 0, everAlerted, alertCount, clearCount, lastSentAt, clearedAt, pendingTransition: null
            }, pollObj, context, chatId);
          }
          continue;
        }
        if (clearCount >= maxClearsPerWindow || !canClearPollWeatherAlert(view)) {
          if (pending) {
            saveWeatherAlertState(alertKey, {
              severityRank: prevSeverity, everAlerted, alertCount, clearCount, lastSentAt, clearedAt, pendingTransition: null
            }, pollObj, context, chatId);
          }
          continue;
        }
        if (!pending || pending.kind !== 'clear') {
          saveWeatherAlertState(alertKey, {
            severityRank: prevSeverity, everAlerted, alertCount, clearCount, lastSentAt, clearedAt,
            pendingTransition: { kind: 'clear', severityRank: 0, firstSeenAt: nowMs }
          }, pollObj, context, chatId);
          continue;
        }
        if ((nowMs - pending.firstSeenAt) < clearDebounceMs) continue;
        const elapsed = nowMs - lastSentAt;
        if (elapsed < clearCooldownMs) continue;

        const title = stripEmojiForSvg(w.pollTitle).trim() || 'Match Poll';
        const s = view.summary || {};
        const tempRangeText = s.minTemp === s.maxTemp ? `${s.maxTemp}°F` : `${s.minTemp}–${s.maxTemp}°F`;
        const details = [tempRangeText, `${s.maxRainChance ?? 0}% rain`, `${s.maxWindMph ?? 0} mph wind`];
        if (s.maxAqi !== null && s.maxAqi !== undefined) details.push(`AQI ${s.maxAqi}`);
        const locLine = view.locationLabel ? `📍 *Location:* ${view.locationLabel}\n` : '';
        const caption =
          `☀️ *Weather Cleared — Good to Play!* — *${title}* (${view.dateHeading}, ${w.timeLabel})\n` +
          locLine +
          `• Forecast improved: ${details.join(' • ')}`;

        try {
          const image = renderWeatherInfographic(view, options);
          await sendMessageAndRecord(sock, chatId, { image, caption });
          const state = {
            severityRank: 0, everAlerted: true, alertCount, clearCount: clearCount + 1,
            lastSentAt: nowMs, clearedAt: nowMs, pendingTransition: null
          };
          saveWeatherAlertState(alertKey, state, pollObj, context, chatId);
          alertsSent += 1;
        } catch (sendErr) {
          console.error(`[weather-alert] Failed sending all-clear to ${chatId}:`, sendErr.message);
        }
        continue;
      }

      if (alertCount >= maxAlertsPerWindow) {
        if (pending) {
          saveWeatherAlertState(alertKey, {
            severityRank: prevSeverity, everAlerted, alertCount, clearCount, lastSentAt, clearedAt, pendingTransition: null
          }, pollObj, context, chatId);
        }
        continue;
      }

      const elapsed = lastSentAt > 0 ? (nowMs - lastSentAt) : Infinity;
      let cooldownBlocked = false;
      if (prevSeverity > 0) {
        if (severityRank <= prevSeverity && elapsed < cooldownMs) cooldownBlocked = true;
        else if (severityRank > prevSeverity && elapsed < escalationCooldownMs) cooldownBlocked = true;
      } else if (everAlerted) {
        const minReAlertWait = severityRank >= 2 ? escalationCooldownMs : reAlertAfterClearCooldownMs;
        if (elapsed < minReAlertWait) cooldownBlocked = true;
      }
      if (cooldownBlocked) {
        if (pending) {
          saveWeatherAlertState(alertKey, {
            severityRank: prevSeverity, everAlerted, alertCount, clearCount, lastSentAt, clearedAt, pendingTransition: null
          }, pollObj, context, chatId);
        }
        continue;
      }

      if (!pending || pending.kind !== 'alert') {
        saveWeatherAlertState(alertKey, {
          severityRank: prevSeverity, everAlerted, alertCount, clearCount, lastSentAt, clearedAt,
          pendingTransition: { kind: 'alert', severityRank, firstSeenAt: nowMs }
        }, pollObj, context, chatId);
        continue;
      }
      if ((nowMs - pending.firstSeenAt) < alertDebounceMs) continue;

      const icon = severityRank >= 2 ? '⛈️' : '⚠️';
      const title = stripEmojiForSvg(w.pollTitle).trim() || 'Match Poll';
      const locLine = view.locationLabel ? `📍 *Location:* ${view.locationLabel}\n` : '';
      const caption =
        `${icon} *Match-Day Weather Alert* — *${title}* (${view.dateHeading}, ${w.timeLabel})\n` +
        locLine +
        `• ${reasons.join('\n• ')}`;

      try {
        const image = renderWeatherInfographic(view, options);
        await sendMessageAndRecord(sock, chatId, { image, caption });
        const state = {
          severityRank, everAlerted: true, alertCount: alertCount + 1, clearCount,
          lastSentAt: nowMs, clearedAt, pendingTransition: null
        };
        saveWeatherAlertState(alertKey, state, pollObj, context, chatId);
        alertsSent += 1;
      } catch (sendErr) {
        console.error(`[weather-alert] Failed sending alert to ${chatId}:`, sendErr.message);
      }
    }
  }

  return { alertsSent };
}

module.exports = {
  BUNDLED_FONT_FILES,
  DEFAULT_LOCATION,
  WEATHER_CODES,
  parseLatLon,
  degreesToCompass,
  getForecast,
  getAirQuality,
  attachAirQualityToForecast,
  analyzeCourtMoisture,
  formatForecast,
  parseWeatherQuery,
  resolvePlayWindowDurationMins,
  extractRecurringPlayWindows,
  extractPollPlayWindows,
  buildHourlyWeatherView,
  renderSvgWeatherIcon,
  renderWeatherInfographic,
  findBestPlayWindows,
  renderBestWindowsInfographic,
  buildWeatherInfographicReply,
  evaluatePollWeatherAlertReasons,
  canClearPollWeatherAlert,
  checkAndSendPollWeatherAlerts,
  _weatherAlertCache
};
