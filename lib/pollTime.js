/**
 * Resolves a loosely-parsed day/time phrase (from extractPollDetails or Claude tools) into
 * an absolute Date in San Jose, California (Pacific Time: America/Los_Angeles).
 * Completely timezone-independent so it works consistently regardless of whether the host system
 * is running in UTC, PST, EST, etc.
 */

const DAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

const VALID_BOOKING_DURATIONS = [30, 60, 90, 120];
const DEFAULT_BOOKING_DURATION = 90;
const VALID_POLL_OPTION_LIMITS = [2, 4, 8, 12];
const DEFAULT_MAX_OPTIONS_PER_POLL = 12;

const WORD_TO_NUMBER = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fourteen: 14,
  sixteen: 16
};

const NUMBER_WORDS_PATTERN = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen|sixteen';

/**
 * Extracts wall-clock date/time components in America/Los_Angeles for a given Date.
 */
function getSanJoseDateKey(date = new Date()) {
  const sj = getSanJoseParts(date);
  return `${sj.year}-${String(sj.month + 1).padStart(2, "0")}-${String(sj.day).padStart(2, "0")}`;
}

function getSanJoseParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    weekday: 'short',
    hourCycle: 'h23'
  });

  const parts = formatter.formatToParts(date);
  const map = {};
  for (const p of parts) map[p.type] = p.value;

  const year = parseInt(map.year, 10);
  const month = parseInt(map.month, 10) - 1; // 0-indexed
  const day = parseInt(map.day, 10);
  const hour = parseInt(map.hour, 10);
  const minute = parseInt(map.minute, 10);
  const second = parseInt(map.second, 10);
  const weekday = map.weekday ? map.weekday.toLowerCase() : null;

  return { year, month, day, hour, minute, second, weekday };
}

/**
 * Returns current Date in San Jose, CA (Pacific Time).
 */
function getSanJoseNow(now = new Date()) {
  const parts = getSanJoseParts(now);
  return createSanJoseDate(parts.year, parts.month, parts.day, parts.hour, parts.minute, parts.second);
}

/**
 * Creates an exact absolute Date object representing the given wall-clock time
 * in San Jose, CA (America/Los_Angeles), handling Daylight Saving Time (PDT vs PST) properly.
 */
function createSanJoseDate(year, monthIndex, day, hour, minute, second = 0) {
  const pad = (n) => String(n).padStart(2, '0');
  const month = pad(monthIndex + 1);
  const d = pad(day);
  const h = pad(hour);
  const m = pad(minute);
  const s = pad(second);

  const isoGuess = `${year}-${month}-${d}T${h}:${m}:${s}Z`;
  const tempDate = new Date(isoGuess);

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    timeZoneName: 'shortOffset',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23'
  });

  const parts = formatter.formatToParts(tempDate);
  const tzPart = parts.find((p) => p.type === 'timeZoneName');
  const offsetMatch = tzPart?.value.match(/GMT([+-]\d+)(?::(\d+))?/);

  let offsetMinutes = -7 * 60; // default to PDT (-7)
  if (offsetMatch) {
    const hours = parseInt(offsetMatch[1], 10);
    const mins = offsetMatch[2] ? parseInt(offsetMatch[2], 10) : 0;
    offsetMinutes = hours * 60 + (hours < 0 ? -mins : mins);
  }

  const utcMs = Date.UTC(year, monthIndex, day, hour, minute, second) - (offsetMinutes * 60 * 1000);
  return new Date(utcMs);
}

function normalizeDayWord(word) {
  if (!word || typeof word !== 'string') return null;
  const w = word.toLowerCase().trim();
  if (w === 'today' || w === 'tonight' || /\b(?:today|tonight)\b/.test(w)) return 'today';
  if (w === 'tomorrow' || /\btomorrow\b/.test(w)) return 'tomorrow';

  // Check for day of the week keyword anywhere in the word/phrase
  const m = w.match(/\b(sun(?:days?)?|mon(?:days?)?|tue(?:s(?:days?)?)?|wed(?:nesdays?)?|thu(?:r(?:s(?:days?)?)?)?|fri(?:days?)?|sat(?:urdays?)?)\b/);
  if (m) {
    const key = m[1].slice(0, 3);
    if (key in DAY_INDEX) return DAY_INDEX[key];
  }

  const key = w.slice(0, 3);
  return key in DAY_INDEX ? DAY_INDEX[key] : null;
}

/**
 * Parses a time string (e.g. "7pm", "7:30pm", "19:00", "8am", "8:30 AM") into hour, minute, and display strings.
 */
function parseTimeString(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const trimmed = timeStr.trim();
  const compactM = trimmed.match(/^(1[0-2]|0?[1-9])([0-5]\d)\s*(am|pm)\s*(\+)?$/i);
  const m = compactM ? null : trimmed.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(\+)?$/i);
  if (!compactM && !m) return null;
  const match = compactM || m;
  let rawHour = parseInt(match[1], 10);
  const minute = match[2] ? parseInt(match[2], 10) : 0;
  if (minute < 0 || minute > 59) return null;
  let hour = rawHour;
  const ampm = match[3] ? match[3].toLowerCase() : null;
  if (ampm && (rawHour < 1 || rawHour > 12)) return null;
  if (!ampm && (rawHour < 0 || rawHour > 23)) return null;
  const orLater = Boolean(match[4]);

  if (ampm) {
    hour = rawHour % 12;
    if (ampm === 'pm') hour += 12;
  } else {
    if (hour >= 1 && hour <= 6) hour += 12;
  }

  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  const displayMinute = minute > 0 ? `:${String(minute).padStart(2, '0')}` : '';
  const formatted = `${displayHour}${displayMinute}${period.toLowerCase()}` ;

  return {
    hour,
    minute,
    formatted,
    display: `${displayHour}${displayMinute} ${period}${orLater ? '+' : ''}`,
    orLater
  };
}

function resolvePlayDateTime(dayWord, timeWord, now = new Date()) {
  const nowParts = getSanJoseParts(now);

  let isDayOfWeek = false;
  let targetYear = nowParts.year;
  let targetMonth = nowParts.month;
  let targetDay = nowParts.day;

  let hasExplicitDay = false;
  if (dayWord) {
    if (dayWord instanceof Date && !isNaN(dayWord.getTime())) {
      const parts = getSanJoseParts(dayWord);
      targetYear = parts.year;
      targetMonth = parts.month;
      targetDay = parts.day;
      hasExplicitDay = true;
    } else {
      const norm = normalizeDayWord(dayWord);
      if (norm === "tomorrow") {
        const temp = new Date(Date.UTC(targetYear, targetMonth, targetDay + 1));
        targetYear = temp.getUTCFullYear();
        targetMonth = temp.getUTCMonth();
        targetDay = temp.getUTCDate();
        hasExplicitDay = true;
      } else if (typeof norm === "number") {
        isDayOfWeek = true;
        const isNextWeek = /\bnext\b/i.test(dayWord);
        const currentDow = DAY_INDEX[nowParts.weekday] !== undefined ? DAY_INDEX[nowParts.weekday] : (new Date(now).getDay());
        let diff = norm - currentDow;
        if (isNextWeek) {
          diff = diff <= 0 ? diff + 7 : diff + 7;
        } else if (diff < 0) {
          diff += 7;
        }
        const temp = new Date(Date.UTC(targetYear, targetMonth, targetDay + diff));
        targetYear = temp.getUTCFullYear();
        targetMonth = temp.getUTCMonth();
        targetDay = temp.getUTCDate();
        hasExplicitDay = true;
      } else if (norm === "today") {
        hasExplicitDay = true;
      } else {
        const cleanDay = String(dayWord).trim();
        const isoMatch = cleanDay.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        const slashMatch = cleanDay.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
        const monthDayMatch = cleanDay.match(/^([a-z]+)\s+(\d{1,2})(?:[,\s]+(\d{4}))?$/i) ||
          cleanDay.match(/^(\d{1,2})\s+([a-z]+)(?:[,\s]+(\d{4}))?$/i);
        const MONTH_MAP = {
          jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2,
          apr: 3, april: 3, may: 4, jun: 5, june: 5,
          jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
          oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
        };
        if (isoMatch) {
          targetYear = parseInt(isoMatch[1], 10);
          targetMonth = parseInt(isoMatch[2], 10) - 1;
          targetDay = parseInt(isoMatch[3], 10);
          hasExplicitDay = true;
        } else if (slashMatch) {
          targetMonth = parseInt(slashMatch[1], 10) - 1;
          targetDay = parseInt(slashMatch[2], 10);
          targetYear = slashMatch[3] ? parseInt(slashMatch[3], 10) : nowParts.year;
          if (targetYear < 100) targetYear += 2000;
          if (!slashMatch[3] && (targetMonth < nowParts.month || (targetMonth === nowParts.month && targetDay < nowParts.day))) {
            targetYear += 1;
          }
          hasExplicitDay = true;
        } else if (monthDayMatch) {
          const mPart = isNaN(monthDayMatch[1]) ? monthDayMatch[1].toLowerCase() : monthDayMatch[2].toLowerCase();
          const dPart = isNaN(monthDayMatch[1]) ? monthDayMatch[2] : monthDayMatch[1];
          if (MONTH_MAP[mPart] !== undefined) {
            targetMonth = MONTH_MAP[mPart];
            targetDay = parseInt(dPart, 10);
            targetYear = monthDayMatch[3] ? parseInt(monthDayMatch[3], 10) : nowParts.year;
            if (!monthDayMatch[3] && (targetMonth < nowParts.month || (targetMonth === nowParts.month && targetDay < nowParts.day))) {
              targetYear += 1;
            }
            hasExplicitDay = true;
          }
        }
      }
    }
  }

  let hour = 23;
  let minute = 59;
  let hasTime = false;
  let hasAmPm = false;

  if (timeWord) {
    const rawTime = String(timeWord).trim();
    const compactM = rawTime.match(/\b(1[0-2]|0?[1-9])([0-5]\d)\s*(am|pm)\b/i);
    const m = compactM ? null : rawTime.match(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b/i);
    const match = compactM || m;
    if (match) {
      hasTime = true;
      hour = parseInt(match[1], 10) % 12;
      minute = match[2] ? parseInt(match[2], 10) : 0;
      const ampm = match[3] ? match[3].toLowerCase() : (rawTime.match(/\b(am|pm)\b/i)?.[1]?.toLowerCase() || null);
      if (ampm) {
        hasAmPm = true;
        if (ampm === "pm") hour += 12;
      } else {
        if (hour >= 1 && hour <= 6) hour += 12;
      }
    }
  }

  let targetDate = createSanJoseDate(targetYear, targetMonth, targetDay, hour, minute, 0);

  // If no explicit AM/PM was given, and the target is in the past today,
  // but the PM version (hour + 12) is upcoming today, resolve to today evening!
  if (hasTime && !hasAmPm && hour < 12 && targetDate.getTime() <= now.getTime()) {
    const pmDate = createSanJoseDate(targetYear, targetMonth, targetDay, hour + 12, minute, 0);
    if (pmDate.getTime() > now.getTime()) {
      targetDate = pmDate;
    }
  }

  // If no day was specified and the time has already passed today, roll over to tomorrow!
  if (!hasExplicitDay && hasTime && targetDate.getTime() <= now.getTime()) {
    const temp = new Date(Date.UTC(targetYear, targetMonth, targetDay + 1));
    targetDate = createSanJoseDate(temp.getUTCFullYear(), temp.getUTCMonth(), temp.getUTCDate(), hour, minute, 0);
  } else if (isDayOfWeek && hasTime && targetDate.getTime() <= now.getTime()) {
    // If a day of the week (e.g. "Saturday") was specified and that time has already passed today, roll forward to next week!
    const temp = new Date(Date.UTC(targetYear, targetMonth, targetDay + 7));
    targetDate = createSanJoseDate(temp.getUTCFullYear(), temp.getUTCMonth(), temp.getUTCDate(), hour, minute, 0);
  }

  return targetDate;
}

/**
 * Parses look-around period/window string or number into total minutes.
 * Supports: "1 hour", "1h", "1.5 hours", "60m", "30 mins", 60, "half an hour", "one hour", etc.
 */
function parseLookAround(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === 'number') {
    return val > 0 ? val : null;
  }
  const str = String(val).trim().toLowerCase();
  if (!str || str === 'none' || str === '0' || str === 'false') return null;

  const hrMatch = str.match(/^(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/) ||
    str.match(/\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b/) ||
    (str.match(/\b(one|two|three|four)\s+hours?\b/) ? [null, WORD_TO_NUMBER[str.match(/\b(one|two|three|four)\s+hours?\b/)[1]]] : null) ||
    (str.match(/\bhalf\s+(?:an?\s+)?hour\b/) ? [null, '0.5'] : null);

  if (hrMatch) {
    const hours = parseFloat(hrMatch[1]);
    return Math.round(hours * 60);
  }

  const minMatch = str.match(/^(\d+)\s*(?:minutes?|mins?|m)\b/) || str.match(/\b(\d+)\s*(?:minutes?|mins?|m)\b/);
  if (minMatch) {
    return parseInt(minMatch[1], 10);
  }

  if (/^\d+$/.test(str)) {
    return parseInt(str, 10);
  }

  return null;
}

/**
 * Formats look-around minutes into a human-readable display string (e.g. "1 hour", "30 mins", "1.5 hours").
 */
function formatLookAround(mins) {
  const num = parseInt(mins, 10);
  if (!Number.isFinite(num) || num <= 0) return null;
  if (num % 60 === 0) {
    const hrs = num / 60;
    return hrs + ' hour' + (hrs === 1 ? '' : 's');
  }
  if (num === 30) return '30 mins';
  if (num === 90) return '1.5 hours';
  return num + ' mins';
}

/**
 * Parses a court booking duration input into one of the valid SCVCC durations: 30, 60, 90, 120 (minutes).
 * Returns:
 *   - 30 | 60 | 90 | 120 for valid booking durations
 *   - null for explicit clear/reset values (null, 'none', 'default', 'clear', 'reset')
 *   - undefined when input is undefined, empty, or an unsupported/unrecognized value
 */
function parseBookingDuration(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return undefined;
    const rounded = Math.round(val);
    return VALID_BOOKING_DURATIONS.includes(rounded) ? rounded : undefined;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (str === 'none' || str === 'default' || str === 'clear' || str === 'reset') {
    return null;
  }

  // Compound hour + minute form like "1h 30m", "1 hr 30 mins", "1 hour 30 minutes"
  const compoundMatch = str.match(/^(\d+)\s*(?:hours?|hrs?|h)\s*(?:and\s+)?(\d+)\s*(?:minutes?|mins?|m)$/);
  if (compoundMatch) {
    const total = parseInt(compoundMatch[1], 10) * 60 + parseInt(compoundMatch[2], 10);
    return VALID_BOOKING_DURATIONS.includes(total) ? total : undefined;
  }

  // Word-based hour expressions
  if (/^half\s+(?:an?\s+)?hour$/.test(str)) return 30;
  if (/^one\s+hour$/.test(str)) return 60;
  if (/^two\s+hours$/.test(str)) return 120;

  // Hour expressions like "1h", "1.5h", "1.5 hours", "2 hrs", "0.5h"
  const hrMatch = str.match(/^(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)$/);
  if (hrMatch) {
    const mins = Math.round(parseFloat(hrMatch[1]) * 60);
    return VALID_BOOKING_DURATIONS.includes(mins) ? mins : undefined;
  }

  // Minute expressions like "60m", "60 min", "90 mins", "120 Minutes", or bare "30"|"60"|"90"|"120"
  const minMatch = str.match(/^(\d+)\s*(?:minutes?|mins?|m)?$/);
  if (minMatch) {
    const mins = parseInt(minMatch[1], 10);
    return VALID_BOOKING_DURATIONS.includes(mins) ? mins : undefined;
  }

  return undefined;
}

/**
 * Normalizes a booking duration value to one of 30 | 60 | 90 | 120, or returns fallback.
 */
function normalizeBookingDuration(val, fallback = null) {
  const parsed = parseBookingDuration(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

/**
 * Formats a booking duration in minutes into a concise human-readable label (e.g. "60 mins").
 */
function formatBookingDuration(mins) {
  const normalized = normalizeBookingDuration(mins, DEFAULT_BOOKING_DURATION);
  return `${normalized} mins`;
}

/**
 * Formats a booking duration in minutes into the SCVCC reservation dropdown string (e.g. "60 Minutes").
 */
function formatScvccDuration(mins) {
  const normalized = normalizeBookingDuration(mins, DEFAULT_BOOKING_DURATION);
  return `${normalized} Minutes`;
}

/**
 * Parses a per-poll option limit into one of the valid WhatsApp/player-count configurations: 2, 4, 8, or 12.
 * Returns:
 *   - 2 | 4 | 8 | 12 for valid limits (up to WhatsApp's 12-option limit)
 *   - null for explicit clear/reset values (null, 'none', 'default', 'clear', 'reset', 'null')
 *   - undefined when input is undefined, empty, > 12, or not in {2, 4, 8, 12}
 */
function parseMaxOptionsPerPoll(val) {
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (typeof val === 'boolean') return undefined;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val)) return undefined;
    return VALID_POLL_OPTION_LIMITS.includes(val) ? val : undefined;
  }

  const str = String(val).trim().toLowerCase();
  if (!str) return undefined;
  if (str === 'none' || str === 'default' || str === 'clear' || str === 'reset' || str === 'null') {
    return null;
  }

  const wordMap = { two: 2, four: 4, eight: 8, twelve: 12 };
  if (wordMap[str] !== undefined) {
    return wordMap[str];
  }

  const match = str.match(/^(\d+)(?:\s*(?:options?|choices?|spots?|players?|slots?)(?:\s*per\s*poll)?)?$/);
  if (match) {
    const num = parseInt(match[1], 10);
    return VALID_POLL_OPTION_LIMITS.includes(num) ? num : undefined;
  }

  const wordUnitMatch = str.match(/^(two|four|eight|twelve)\s*(?:options?|choices?|spots?|players?|slots?)(?:\s*per\s*poll)?$/);
  if (wordUnitMatch) {
    return wordMap[wordUnitMatch[1]];
  }

  return undefined;
}

/**
 * Normalizes a per-poll option limit to one of 2 | 4 | 8 | 12, or returns fallback.
 */
function normalizeMaxOptionsPerPoll(val, fallback = null) {
  const parsed = parseMaxOptionsPerPoll(val);
  return typeof parsed === 'number' ? parsed : fallback;
}

function formatInvalidMaxOptionsError(rawVal) {
  return `⚠️ Invalid poll option limit "${rawVal}". Must not exceed 12 (WhatsApp max) and must be a valid player count configuration: 2, 4, 8, or 12 (or "default").`;
}

/**
 * Generates an array of start time strings beginning at timeStr and stepping
 * forward in 30-minute intervals across the lookAround period.
 * For example: '6:30pm' with 60 mins look around -> ['6:30pm', '7pm', '7:30pm'].
 */
function getCandidateTimes(timeStr, lookAroundMinutes = 0) {
  if (!timeStr) return [];
  const parsed = parseTimeString(timeStr);
  if (!parsed) return [timeStr];

  const candidateTimes = [parsed.formatted];
  const lookAround = parseLookAround(lookAroundMinutes) || 0;
  if (lookAround <= 0) {
    return candidateTimes;
  }

  const baseMinutes = parsed.hour * 60 + parsed.minute;
  for (let offset = 30; offset <= lookAround; offset += 30) {
    const totalMins = (baseMinutes + offset) % (24 * 60);
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    const period = h >= 12 ? 'pm' : 'am';
    const displayH = h % 12 === 0 ? 12 : h % 12;
    const displayM = m > 0 ? (':' + String(m).padStart(2, '0')) : '';
    const formatted = displayH + displayM + period;
    if (!candidateTimes.includes(formatted)) {
      candidateTimes.push(formatted);
    }
  }

  return candidateTimes;
}


/**
 * Parses a text string (or array of time/slot specs) for multiple time slots.
 * Supports:
 *   - "Saturday 8am, 9:30am, 4pm"
 *   - "Saturday 8am(4), 9:30am(8), 4pm(unlimited)"
 *   - "Sat 8am:4, Sun 9am:8"
 *   - "8am (1 court), 10am (2 courts)"
 * Returns an array of timeSlot descriptors if >= 2 time slots are detected (or if input is an explicit array),
 * otherwise returns null.
 */
function parseMultiTimeSlots(input, defaultDayWord = null, defaultSize = undefined) {
  if (!input) return null;

  const parseSlotCap = (capRaw) => {
    if (capRaw === undefined || capRaw === null || capRaw === "") return undefined;
    const s = String(capRaw).trim().toLowerCase();
    if (/^(?:unlimited|none|open|no[-_\s]*limit|any|0|null)$/i.test(s)) return null;
    if (/^auto$/i.test(s)) return "auto";
    const courtM = s.match(/^(\d+)\s*courts?$/i);
    if (courtM) return parseInt(courtM[1], 10) * 4;
    const numM = s.match(/^(\d+)(?:\s*(?:spots?|players?|slots?|people))?$/i);
    if (numM) {
      const n = parseInt(numM[1], 10);
      return n > 0 ? n : null;
    }
    if (WORD_TO_NUMBER[s]) return WORD_TO_NUMBER[s];
    return undefined;
  };

  if (Array.isArray(input)) {
    const results = [];
    let currentDay = defaultDayWord || null;
    for (const item of input) {
      if (!item) continue;
      if (typeof item === "object") {
        const dWord = item.dayWord || item.day || currentDay || null;
        if (dWord) currentDay = dWord;
        const hasExplicitCap = item.slotLimit !== undefined || item.size !== undefined || item.maxPlayers !== undefined;
        const rawCapVal = item.slotLimit !== undefined ? item.slotLimit : (item.size !== undefined ? item.size : item.maxPlayers);
        let cap;
        if (hasExplicitCap) {
          cap = (rawCapVal === null) ? null : parseSlotCap(rawCapVal);
          if (cap === undefined) cap = defaultSize !== undefined ? defaultSize : null;
        } else {
          cap = defaultSize !== undefined ? defaultSize : null;
        }
        const tWord = item.timeWord || item.time || item.startTime || null;
        const parsedT = tWord ? parseTimeString(String(tWord)) : null;
        if (!parsedT) {
          const fallbackStr = String(item.label || item.optionLabel || item.timeDisplay || item.when || tWord || '').trim();
          if (!fallbackStr) continue;
          const sub = parseMultiTimeSlots(fallbackStr, currentDay, cap, true);
          if (sub && sub.length > 0) {
            for (const s of sub) {
              if (s.dayWord) currentDay = s.dayWord;
              if (item.orLater || item.or_later) {
                s.orLater = true;
                if (!s.timeDisplay.endsWith('+')) s.timeDisplay += '+';
              }
              if (hasExplicitCap) s.explicitSize = item.explicitSize !== undefined ? Boolean(item.explicitSize) : true;
              results.push(s);
            }
          }
          continue;
        }
        const orLater = Boolean(
          item.orLater ||
          item.or_later ||
          parsedT.orLater ||
          (typeof item.timeDisplay === 'string' && item.timeDisplay.trim().endsWith('+')) ||
          (typeof item.label === 'string' && item.label.trim().endsWith('+'))
        );
        const timeDisplay = orLater
          ? (parsedT.display.endsWith('+') ? parsedT.display : `${parsedT.display}+`)
          : parsedT.display.replace(/\+$/, '');
        results.push({
          dayWord: currentDay,
          timeWord: parsedT.formatted,
          timeDisplay,
          orLater,
          hour: parsedT.hour,
          minute: parsedT.minute,
          size: cap,
          explicitSize: item.explicitSize !== undefined ? Boolean(item.explicitSize) : hasExplicitCap
        });
      } else if (typeof item === "string") {
        const sub = parseMultiTimeSlots(item, currentDay, defaultSize, true);
        if (sub && sub.length > 0) {
          for (const s of sub) {
            if (s.dayWord) currentDay = s.dayWord;
            results.push(s);
          }
        }
      }
    }
    return results.length > 0 ? results : null;
  }

  const text = String(input).trim();
  if (!text) return null;

  // Match pattern: optional day word before time, time expression, optional capacity in (...) or :N or /N
  // Be careful not to match post time phrases (which should already be stripped when called on remainingText)
  const tokenRegex = /(?:\b(today|tonight|tomorrow|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\s+)?\b((?:1[0-2]|0?[1-9])[0-5]\d\s*(?:am|pm)\b|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b|\d{1,2}[:.]\d{2}\b)(\+)?(?:\s*(?:\(\s*([^)]+?)\s*\)|\bfor\s+(\d+\s*(?:spots?|players?|courts?)|unlimited|open)|[:/](\d+|unlimited|open|none|auto)\b))?/gi;

  const matches = [];
  let m;
  let currentDay = defaultDayWord ? String(defaultDayWord).replace(/s$/i, "") : null;

  while ((m = tokenRegex.exec(text)) !== null) {
    const rawDay = m[1] ? m[1].replace(/s$/i, "").trim() : null;
    const rawTime = m[2].replace(/\./g, ":").trim();
    const orLater = Boolean(m[3]);
    const rawCap = m[4] || m[5] || m[6] || null;

    // Skip if this looks like a date ratio or score unless it has am/pm or valid time
    const parsedT = parseTimeString(rawTime);
    if (!parsedT) continue;

    if (rawDay) {
      currentDay = rawDay;
    }

    const parsedCap = rawCap !== null ? parseSlotCap(rawCap) : undefined;
    const effectiveSize = parsedCap !== undefined ? parsedCap : (defaultSize !== undefined ? defaultSize : null);
    const timeDisplay = orLater ? `${parsedT.display}+` : parsedT.display;

    matches.push({
      dayWord: currentDay,
      explicitDay: Boolean(rawDay),
      timeWord: parsedT.formatted,
      timeDisplay,
      orLater,
      hour: parsedT.hour,
      minute: parsedT.minute,
      size: effectiveSize,
      explicitSize: parsedCap !== undefined
    });
  }

  const allowSingle = arguments[3] === true;
  if (matches.length < (allowSingle ? 1 : 2)) {
    return null;
  }

  return matches;
}

function matchTimeSlotsByQuery(timeSlots, query) {
  if (!Array.isArray(timeSlots) || timeSlots.length === 0 || !query) return [];
  const q = String(query).toLowerCase().trim();
  if (!q) return [];
  const qCompact = q.replace(/\s+/g, '');

  const isSlotOrLater = (s) => Boolean(
    s?.orLater ||
    /\+$/.test(String(s?.timeDisplay || '').trim()) ||
    /\+$/.test(String(s?.timeWord || '').trim())
  );

  const stringMatched = timeSlots.filter((s) => {
    if (!q.includes('+') && isSlotOrLater(s)) return false;
    const candidates = [s?.label, s?.optionLabel, s?.timeDisplay, s?.timeWord]
      .filter(Boolean)
      .map((v) => String(v).toLowerCase().trim());
    for (const c of candidates) {
      const cCompact = c.replace(/\s+/g, '');
      if (c === q || cCompact === qCompact) return true;
      if (c.includes(q) || cCompact.includes(qCompact)) {
        return true;
      }
    }
    return false;
  });
  if (stringMatched.length > 0) return stringMatched;

  const looseStringMatched = timeSlots.filter((s) => {
    const candidates = [s?.label, s?.optionLabel, s?.timeDisplay, s?.timeWord]
      .filter(Boolean)
      .map((v) => String(v).toLowerCase().trim());
    return candidates.some((c) => c.includes(q) || c.replace(/\s+/g, '').includes(qCompact));
  });
  if (looseStringMatched.length > 0) return looseStringMatched;

  const parsedT = parseTimeString(q) || (() => {
    const tm = q.match(/\b((?:1[0-2]|0?[1-9])[0-5]\d\s*(?:am|pm)\b\+?|\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b\+?|\d{1,2}[:.]\d{2}\b\+?)/i);
    return tm ? parseTimeString(tm[1]) : null;
  })();

  if (parsedT) {
    const sameClock = timeSlots.filter((s) => {
      const sp = s?.timeWord
        ? parseTimeString(s.timeWord)
        : (typeof s?.hour === 'number' ? { hour: s.hour, minute: s.minute || 0 } : null);
      return sp && sp.hour === parsedT.hour && sp.minute === parsedT.minute;
    });
    if (sameClock.length > 0) {
      if (parsedT.orLater) {
        return sameClock.filter((s) => isSlotOrLater(s));
      }
      const nonPlus = sameClock.filter((s) => !isSlotOrLater(s));
      return nonPlus.length > 0 ? nonPlus : sameClock;
    }
  }

  return [];
}

module.exports = {
  parseMultiTimeSlots,
  matchTimeSlotsByQuery,
  resolvePlayDateTime,
  getSanJoseNow,
  getSanJoseParts,
  getSanJoseDateKey,
  createSanJoseDate,
  normalizeDayWord,
  parseTimeString,
  parseLookAround,
  formatLookAround,
  parseBookingDuration,
  normalizeBookingDuration,
  formatBookingDuration,
  formatScvccDuration,
  VALID_BOOKING_DURATIONS,
  DEFAULT_BOOKING_DURATION,
  VALID_POLL_OPTION_LIMITS,
  DEFAULT_MAX_OPTIONS_PER_POLL,
  parseMaxOptionsPerPoll,
  normalizeMaxOptionsPerPoll,
  formatInvalidMaxOptionsError,
  getCandidateTimes,
  WORD_TO_NUMBER,
  NUMBER_WORDS_PATTERN
};
