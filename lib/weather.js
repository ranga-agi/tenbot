/**
 * Weather forecasts & hourly play-window infographics via Open-Meteo
 * (https://open-meteo.com -- free, no API key required).
 * Renders crisp PNG infographics using @resvg/resvg-js (°F, mph, inches).
 */

const fs = require('fs');
const path = require('path');
const { Resvg } = require('@resvg/resvg-js');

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
    .trim();

  return {
    location: remaining || null,
    targetDateKey,
    dayQueryLabel,
    timeRange
  };
}

async function geocode(location, fetchFn = fetch) {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1`;
  const res = await fetchFn(url);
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
}

/**
 * Returns a 7-day daily + hourly forecast in °F, mph, and inches for the given location.
 */
async function getForecast(location = DEFAULT_LOCATION, options = {}) {
  const fetchFn = options.fetchImpl || fetch;
  const geo = await geocode(location || DEFAULT_LOCATION, fetchFn);

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${geo.latitude}&longitude=${geo.longitude}` +
    `&hourly=temperature_2m,apparent_temperature,precipitation_probability,precipitation,wind_speed_10m,wind_gusts_10m,weather_code,cloud_cover` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code,sunrise,sunset` +
    `&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch` +
    `&timezone=auto&forecast_days=7`;

  const res = await fetchFn(url);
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
      weatherCode: code,
      condition: WEATHER_CODES[code] || 'Unknown',
      cloudCover: hourlyData.cloud_cover?.[i] ?? null
    };
  });

  return {
    label: geo.label,
    timezone,
    days,
    hourly
  };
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
    const durationMins = (typeof sched.bookingDuration === 'number' && sched.bookingDuration > 0)
      ? sched.bookingDuration
      : 90;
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

    const durationMins = (typeof poll.bookingDuration === 'number' && poll.bookingDuration > 0)
      ? poll.bookingDuration
      : 90;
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
    const endHDec = explicitTimeRange.endHourDecimal;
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
      timeLabel: explicitTimeRange.label || `${formatDecimalTime(startHDec)} – ${formatDecimalTime(endHDec >= 24 ? 0 : endHDec)}`,
      shortTimeLabel: formatDecimalTime(startHDec),
      spotsLabel: `${durHoursLabel}h window`,
      isMultiSlot: false,
      isCustomTimeRange: true
    }];
  }
  const otherPollWindows = forecastPollWindows.filter((w) => w.dateKey !== dayInfo.date);

  const dayHourlyIndices = [];
  for (let i = 0; i < hourly.length; i++) {
    if (hourly[i].date === dayInfo.date) dayHourlyIndices.push(i);
  }

  let selectedHours = [];
  if (dayHourlyIndices.length > 0) {
    const firstDayIdx = dayHourlyIndices[0];
    const lastDayIdx = dayHourlyIndices[dayHourlyIndices.length - 1];

    let startOffset;
    let endOffset;

    if (dayWindows.length > 0) {
      const earliestStartDec = Math.min(...dayWindows.map((w) => w.startHourDecimal));
      const latestEndDec = Math.max(...dayWindows.map((w) => w.endHourDecimal));
      // Limit range to 2 hours before start of first play time through 2 hours after end of last play time
      startOffset = Math.floor(earliestStartDec - 2);
      endOffset = Math.ceil(latestEndDec + 2 - 1e-6) - 1;
      if (endOffset < startOffset) endOffset = startOffset;

      // Cap to 14 columns if multiple play sessions span a very wide gap
      if (endOffset - startOffset + 1 > 14) {
        const mid = Math.round((earliestStartDec + latestEndDec) / 2);
        startOffset = Math.max(0, mid - 6);
        endOffset = Math.min(23, startOffset + 13);
      }
      startOffset = Math.max(0, startOffset);
      endOffset = Math.min(dayHourlyIndices.length - 1, endOffset);
    } else if (dayInfo.date === todayDateKey) {
      // No play windows remaining today: show rest of the day from current hour through 10:00 PM (22:00)
      if (nowParts.hour >= 22) {
        startOffset = Math.min(dayHourlyIndices.length - 1, Math.max(0, dayHourlyIndices.length - 2));
        endOffset = dayHourlyIndices.length - 1;
      } else {
        endOffset = Math.min(dayHourlyIndices.length - 1, 22);
        startOffset = Math.max(0, nowParts.hour);
        if (endOffset - startOffset + 1 > 17) {
          // Very early morning (midnight–5am): keep chart uncluttered while showing prime hours through 10pm
          startOffset = Math.max(0, endOffset - 15);
        }
      }
    } else {
      // Future date with no poll: show prime tennis hours
      startOffset = 7;
      endOffset = Math.min(dayHourlyIndices.length - 1, Math.max(startOffset + 10, 21));
      if (endOffset - startOffset + 1 > 14) {
        startOffset = Math.max(0, endOffset - 13);
      }
    }

    const sliceStart = firstDayIdx + startOffset;
    const sliceEnd = Math.min(lastDayIdx, firstDayIdx + endOffset);
    selectedHours = hourly.slice(sliceStart, sliceEnd + 1);
  }

  // Enrich each hour with isPlayHour and isNight
  const sunriseDec = dayInfo.sunriseDecimal;
  const sunsetDec = dayInfo.sunsetDecimal;
  const enrichedHours = selectedHours.map((h) => {
    const inPlayWindow = dayWindows.some((w) => (
      h.hour + 1 > w.startHourDecimal && h.hour < w.endHourDecimal
    ));
    const isNight = (sunsetDec !== null && h.hour >= Math.ceil(sunsetDec)) ||
      (sunriseDec !== null && h.hour < Math.floor(sunriseDec));
    return {
      ...h,
      inPlayWindow,
      isNight,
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

  // Check prior 4 hours before earliest play window for wet-court risk
  let priorPrecipIn = 0;
  let priorMaxRainChance = 0;
  if (dayWindows.length > 0 && hourly.length > 0) {
    const earliestStartHour = Math.floor(Math.min(...dayWindows.map((w) => w.startHourDecimal)));
    const dayFirstIdx = hourly.findIndex((h) => h.date === dayInfo.date && h.hour === 0);
    if (dayFirstIdx >= 0) {
      const checkFrom = Math.max(0, dayFirstIdx + earliestStartHour - 4);
      const checkTo = Math.max(0, dayFirstIdx + earliestStartHour);
      for (let i = checkFrom; i < checkTo; i++) {
        priorPrecipIn += hourly[i]?.precipIn || 0;
        priorMaxRainChance = Math.max(priorMaxRainChance, hourly[i]?.rainChance || 0);
      }
    }
  }
  const wetCourtRisk = priorPrecipIn >= 0.03 || priorMaxRainChance >= 55;

  // Playability verdict
  let verdict = { label: 'GOOD FOR TENNIS', tone: 'good', color: '#22c55e', bg: '#052e16', border: '#16a34a' };
  if (maxRainChance >= 50 || totalPrecipIn >= 0.04) {
    verdict = { label: 'RAIN LIKELY', tone: 'bad', color: '#f87171', bg: '#450a0a', border: '#dc2626' };
  } else if (maxRainChance >= 25 || totalPrecipIn >= 0.01) {
    verdict = { label: 'RAIN RISK', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (wetCourtRisk) {
    verdict = { label: 'WET COURT RISK', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (maxGustMph >= 22 || maxWindMph >= 15) {
    verdict = { label: 'WINDY CONDITIONS', tone: 'warn', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
  } else if (minTemp <= 45) {
    verdict = { label: 'CHILLY PLAY', tone: 'warn', color: '#38bdf8', bg: '#082f49', border: '#0284c7' };
  } else if (maxTemp >= 95) {
    verdict = { label: 'HIGH HEAT', tone: 'warn', color: '#fb923c', bg: '#431407', border: '#ea580c' };
  }

  // Dominant condition inside focus hours
  const midHour = kpiHours[Math.floor(kpiHours.length / 2)] || enrichedHours[0];
  const focusCondition = midHour?.condition || dayInfo.condition || 'Clear';

  return {
    locationLabel: forecast.label,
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
      priorPrecipIn: Number(priorPrecipIn.toFixed(2)),
      priorMaxRainChance: Math.round(priorMaxRainChance),
      wetCourtRisk,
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
  const H = 980;
  const outputWidth = options.outputWidth || 1800;
  const FONT = 'Inter, Helvetica Neue, Helvetica, Arial, sans-serif';
  const hours = view.hours || [];
  const summary = view.summary || {};
  const verdict = view.verdict || { label: 'PLAYABLE', color: '#22c55e', bg: '#052e16', border: '#16a34a' };
  const pollWindows = view.pollWindows || [];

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
  const kpiTop = 172;
  const kpiHeight = 120;
  const timelineTop = 326;
  const hourHeaderY = timelineTop + 44;
  const iconY = timelineTop + 88;
  const curveTop = timelineTop + 148;
  const curveBottom = timelineTop + 308;
  const rainTrackLabelY = curveBottom + 36;
  const rainTop = rainTrackLabelY + 14;
  const rainBarMaxH = 82;
  const rainBaseY = rainTop + rainBarMaxH + 28;
  const windTrackLabelY = rainBaseY + 38;
  const windRowY = windTrackLabelY + 28;
  const timelineBottom = windRowY + 38;
  const footerTop = timelineBottom + 22;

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

    // Rain bar
    const rainPct = Math.max(0, Math.min(100, Math.round(h.rainChance || 0)));
    const barH = Math.max(rainPct > 0 ? 6 : 3, (rainPct / 100) * rainBarMaxH);
    const barW = Math.min(38, Math.max(18, colW * 0.38));
    const barColor = rainPct >= 50 ? '#38bdf8' : (rainPct >= 25 ? '#60a5fa' : '#334155');
    const rainLabelColor = rainPct >= 25 ? '#7dd3fc' : '#94a3b8';

    // Wind + gusts
    const wMph = Math.round(h.windMph || 0);
    const gMph = Math.round(h.gustMph || 0);
    const isWindy = wMph >= 15 || gMph >= 20;
    const windColor = isWindy ? '#fbbf24' : '#e2e8f0';
    const windMain = isDense ? `${wMph}mph` : `${wMph} mph`;
    const windSub = gMph > wMph + 3 ? `gust ${gMph}` : '';
    const hourFontSize = isDense ? 20 : 24;
    const iconScale = isDense ? 1.45 : 1.75;
    const tempFontSize = isDense ? 22 : 26;
    const rainFontSize = isDense ? 18 : 22;
    const windFontSize = isDense ? 17 : 21;
    const windSubFontSize = isDense ? 14 : 16;

    return `
      ${gridLine}
      <text x="${cx.toFixed(1)}" y="${hourHeaderY}" text-anchor="middle" fill="${hourColor}" font-family="${FONT}" font-size="${hourFontSize}" font-weight="${hourWeight}">${escapeXml(formatHourShort(h.hour))}</text>
      ${renderSvgWeatherIcon(h.iconType, cx, iconY, iconScale)}
      <circle cx="${cx.toFixed(1)}" cy="${pt.y.toFixed(1)}" r="${isPlay ? '8' : '6'}" fill="${isPlay ? '#34d399' : '#f8fafc'}" stroke="#0f172a" stroke-width="2.5"/>
      <text x="${cx.toFixed(1)}" y="${(pt.y - 18).toFixed(1)}" text-anchor="middle" fill="${isPlay ? '#6ee7b7' : '#f8fafc'}" font-family="${FONT}" font-size="${tempFontSize}" font-weight="800">${pt.val}°</text>
      <rect x="${(cx - barW / 2).toFixed(1)}" y="${(rainTop + rainBarMaxH - barH).toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}" rx="5" fill="${barColor}"/>
      <text x="${cx.toFixed(1)}" y="${rainBaseY}" text-anchor="middle" fill="${rainLabelColor}" font-family="${FONT}" font-size="${rainFontSize}" font-weight="${rainPct >= 25 ? '800' : '600'}">${rainPct}%</text>
      <text x="${cx.toFixed(1)}" y="${windRowY}" text-anchor="middle" fill="${windColor}" font-family="${FONT}" font-size="${windFontSize}" font-weight="${isWindy ? '800' : '700'}">${escapeXml(windMain)}</text>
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
  const rainSub = pollWindows.length > 0
    ? (summary.wetCourtRisk
        ? `Prior 4h: ${summary.priorPrecipIn}" (${summary.priorMaxRainChance}%)`
        : (summary.totalPrecipIn > 0 ? `${summary.totalPrecipIn}" in window` : 'Prior 4h: dry'))
    : (summary.totalPrecipIn > 0 ? `Accum: ${summary.totalPrecipIn}"` : 'Low precip expected');

  const kpis = [
    {
      label: pollWindows.some((w) => w.isCustomTimeRange)
        ? 'WINDOW TEMP'
        : (pollWindows.length > 0 ? 'PLAY TEMP' : 'TEMP RANGE'),
      value: tempDisplay,
      sub: `Feels like ${summary.feelsLike}°F`,
      accent: '#38bdf8'
    },
    {
      label: 'RAIN / COURTS',
      value: `${summary.maxRainChance}% max`,
      sub: rainSub,
      accent: summary.maxRainChance >= 25 || summary.wetCourtRisk ? '#fbbf24' : '#34d399'
    },
    {
      label: 'WIND / GUSTS',
      value: `${summary.maxWindMph} mph`,
      sub: `Gusts up to ${summary.maxGustMph} mph`,
      accent: summary.maxWindMph >= 15 || summary.maxGustMph >= 20 ? '#fbbf24' : '#a78bfa'
    },
    {
      label: 'CONDITIONS',
      value: summary.condition.length > 14 ? `${summary.condition.slice(0, 13)}…` : summary.condition,
      sub: summary.sunsetText ? `Sunset ${summary.sunsetText}` : '7-day forecast',
      accent: '#f59e0b'
    }
  ];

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
    : 'Open-Meteo Hourly Forecast';

  const titleText = view.locationLabel.length > 36 ? `${view.locationLabel.slice(0, 33)}...` : view.locationLabel;
  const titleFontSize = titleText.length > 26 ? 35 : 40;
  const subBannerWidth = Math.min(chartWidth, Math.max(400, subBannerText.length * 11.2 + 38));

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

  <!-- Track Labels -->
  <text x="${chartLeft + 14}" y="${rainTrackLabelY}" fill="#64748b" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.7">PRECIP CHANCE</text>
  <text x="${chartLeft + 14}" y="${windTrackLabelY}" fill="#64748b" font-family="${FONT}" font-size="16" font-weight="800" letter-spacing="0.7">WIND / GUSTS</text>

  <!-- Play Window Band & Sunset -->
  ${playBandsSvg}
  ${sunsetSvg}

  <!-- Temperature Area & Curve -->
  ${areaPath ? `<path d="${areaPath}" fill="url(#tempFill)"/>` : ''}
  ${curvePath ? `<path d="${curvePath}" fill="none" stroke="#38bdf8" stroke-width="4" stroke-linecap="round"/>` : ''}

  <!-- Hourly Columns -->
  ${columnsSvg}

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
 * and returns { image: Buffer, caption: string, view, forecast }.
 */
async function buildWeatherInfographicReply(location, options = {}) {
  const effectiveLocation = location || DEFAULT_LOCATION;
  const forecast = await getForecast(effectiveLocation, options);
  const now = options.now || new Date();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();

  let targetDateKey = options.targetDateKey || null;
  if (!targetDateKey && options.dayQuery) {
    const parsed = parseWeatherQuery(options.dayQuery, now, forecast.timezone);
    targetDateKey = parsed.targetDateKey;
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
    forecast
  };
}

module.exports = {
  BUNDLED_FONT_FILES,
  DEFAULT_LOCATION,
  WEATHER_CODES,
  getForecast,
  formatForecast,
  parseWeatherQuery,
  extractRecurringPlayWindows,
  extractPollPlayWindows,
  buildHourlyWeatherView,
  renderWeatherInfographic,
  buildWeatherInfographicReply
};
