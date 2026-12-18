/**
 * Poll Status Formatting, Queries & Inspection
 */

const {
  getAggregateVotesInPollMessage,
  jidNormalizedUser
} = require('@whiskeysockets/baileys');

const ratings = require('../../ratings');
const groupsConfig = require('../../groupsConfig');
const { isActivePollStatus } = require('../../pollStore');
const { formatScheduleSets } = require('../../matchups');
const pollTime = require('../../pollTime');
const { formatLookAround, DEFAULT_MAX_OPTIONS_PER_POLL } = pollTime;

const {
  TRIGGER_PREFIX,
  MAX_POLL_REMINDERS,
  storeKey,
  nameFor,
  capitalize,
  hasTimeSpecifiedInTitle,
  getFirstSlotNumber,
  resolveManualPollPlayers,
  resolveFixedPollRoster,
  resolveMultiTimePollRoster,
  getPollVoters,
  normalizeVotePayload,
  getPollDayWord,
  getUntimedPollDayExpiryMs,
  formatLineupGenDesc,
  isNonSlotPollOption,
  isAutoCreatedPoll,
  getPollScheduleId
} = require('./roster');
const { formatCourtLabel } = require('./courts');
const { formatPinDuration } = require('../../pollPinning');

function formatSanJoseDateTime(value) {
  if (!value || value === 'unknown') return null;
  let date;
  if (typeof value === 'number') {
    date = new Date(value < 1e12 ? value * 1000 : value);
  } else if (typeof value === 'object' && typeof value.toNumber === 'function') {
    const n = value.toNumber();
    date = new Date(n < 1e12 ? n * 1000 : n);
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    date = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    date = new Date(value);
  }
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short'
  }).format(date);
}

function formatPollCreatedAt(pollState, pollId, messageStore) {
  const rawCreated = pollState?.createdAt || pollState?.createdDate || pollState?.created;
  const formatted = formatSanJoseDateTime(rawCreated);
  if (formatted) return formatted;

  if (messageStore && typeof messageStore.get === 'function' && pollState?.remoteJid && pollId) {
    const msg = messageStore.get(storeKey(pollState.remoteJid, pollId));
    const msgTs = msg?.messageTimestamp ?? msg?.key?.timestamp;
    const msgFormatted = formatSanJoseDateTime(msgTs);
    if (msgFormatted) return msgFormatted;
  }
  return 'unknown';
}

function getPollDisplayTitle(pollState, { grouped = false } = {}) {
  if (!pollState) return null;
  if (pollState.title && String(pollState.title).trim()) {
    return String(pollState.title).trim();
  }
  if (pollState.name && String(pollState.name).trim()) {
    const rawName = String(pollState.name).trim();
    if (pollState.isManual) {
      return rawName.replace(/\s*\r?\n+\s*/g, ' ').trim();
    }
    const firstLine = rawName.split(/\r?\n/)[0].trim();
    if (grouped) {
      return firstLine.replace(/\s*\(Part\s+\d+\/\d+[^)]*\)/i, '').trim() || firstLine;
    }
    return firstLine;
  }
  if (pollState.isManual) {
    return 'Match Poll';
  }
  return null;
}

const STATUS_MONTH_MAP = {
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

const STATUS_MONTH_PATTERN = 'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';

const STATUS_WEEKDAY_MAP = {
  sun: 0, sunday: 0,
  mon: 1, monday: 1,
  tue: 2, tues: 2, tuesday: 2,
  wed: 3, weds: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, thursday: 4,
  fri: 5, friday: 5,
  sat: 6, saturday: 6
};

const STATUS_WEEKDAY_PATTERN = 'sundays?|sun|mondays?|mon|tuesdays?|tues|tue|wednesdays?|weds|wed|thursdays?|thurs|thur|thu|fridays?|fri|saturdays?|sat';
const STATUS_WEEKDAY_INDEX = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function addDaysToSanJoseParts(sjParts, offsetDays) {
  const dt = new Date(Date.UTC(sjParts.year, sjParts.month, sjParts.day + offsetDays, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function isValidCalendarDate(year, month1, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month1) || !Number.isInteger(day)) return false;
  if (month1 < 1 || month1 > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month1 - 1, day, 12, 0, 0));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month1 - 1 && dt.getUTCDate() === day;
}

function formatDateKeyYMD(year, month1, day) {
  return `${year}-${String(month1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function inferYearForMonthDay(month1, day, sjParts) {
  let yy = sjParts.year;
  const todayMonth1 = sjParts.month + 1;
  const candidate = formatDateKeyYMD(yy, month1, day);
  const todayKey = formatDateKeyYMD(sjParts.year, todayMonth1, sjParts.day);
  if (candidate < todayKey && todayMonth1 >= 11 && month1 <= 2) {
    yy += 1;
  } else if (candidate > todayKey && todayMonth1 <= 2 && month1 >= 11) {
    yy -= 1;
  }
  return yy;
}

/**
 * Parse a single day/date token (full string match) into { dateKey, explicitYear, month, day } or { error }.
 * Returns null if the token is not a recognized day/date format.
 */
function parseSinglePollStatusDateToken(rawToken, nowDate = new Date()) {
  const tok = String(rawToken || '').trim();
  if (!tok) return null;

  const sjParts = pollTime.getSanJoseParts(nowDate);
  const todayDow = STATUS_WEEKDAY_INDEX[sjParts.weekday] ?? new Date(Date.UTC(sjParts.year, sjParts.month, sjParts.day, 12, 0, 0)).getUTCDay();
  const lower = tok.toLowerCase();

  if (/^(?:today|tod|tonight)$/.test(lower)) {
    return { dateKey: addDaysToSanJoseParts(sjParts, 0), isRelativeToday: true };
  }
  if (/^(?:tomorrow|tom|tmrw)$/.test(lower)) {
    return { dateKey: addDaysToSanJoseParts(sjParts, 1) };
  }
  if (/^(?:yesterday|yest)$/.test(lower)) {
    return { dateKey: addDaysToSanJoseParts(sjParts, -1) };
  }

  // Optional qualifier + weekday: e.g. "monday", "last friday", "next mon", "this wed"
  const wdMatch = lower.match(new RegExp(`^(?:(last|past|prev|previous|next|this)\\s+)?(${STATUS_WEEKDAY_PATTERN})$`, 'i'));
  if (wdMatch) {
    const qual = wdMatch[1] ? wdMatch[1].toLowerCase() : null;
    const wdNorm = wdMatch[2].toLowerCase().replace(/s$/, '');
    const targetDow = STATUS_WEEKDAY_MAP[wdNorm] ?? STATUS_WEEKDAY_MAP[wdMatch[2].toLowerCase()];
    if (targetDow !== undefined) {
      let diff;
      if (qual === 'last' || qual === 'past' || qual === 'prev' || qual === 'previous') {
        diff = -((todayDow - targetDow + 7) % 7 || 7);
      } else if (qual === 'next') {
        diff = (targetDow - todayDow + 7) % 7 || 7;
      } else {
        diff = (targetDow - todayDow + 7) % 7;
      }
      return { dateKey: addDaysToSanJoseParts(sjParts, diff) };
    }
  }

  // YYYY-MM-DD
  const isoMatch = tok.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const yy = parseInt(isoMatch[1], 10);
    const mm = parseInt(isoMatch[2], 10);
    const dd = parseInt(isoMatch[3], 10);
    if (!isValidCalendarDate(yy, mm, dd)) {
      return { error: `⚠️ Invalid date "${tok}".` };
    }
    return { dateKey: formatDateKeyYMD(yy, mm, dd), explicitYear: true, year: yy, month: mm, day: dd };
  }

  // MM/DD or MM/DD/YYYY (or MM/DD/YY)
  const slashMatch = tok.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (slashMatch) {
    const mm = parseInt(slashMatch[1], 10);
    const dd = parseInt(slashMatch[2], 10);
    const explicitYear = Boolean(slashMatch[3]);
    let yy = explicitYear ? parseInt(slashMatch[3], 10) : inferYearForMonthDay(mm, dd, sjParts);
    if (explicitYear && yy < 100) yy += 2000;
    if (!isValidCalendarDate(yy, mm, dd)) {
      return { error: `⚠️ Invalid date "${tok}".` };
    }
    return { dateKey: formatDateKeyYMD(yy, mm, dd), explicitYear, year: yy, month: mm, day: dd };
  }

  // Month + Day [Year] (e.g. "Dec 3", "December 3rd, 2026")
  const monthFirstRe = new RegExp(`^(${STATUS_MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?$`, 'i');
  const mfMatch = tok.match(monthFirstRe);
  if (mfMatch) {
    const mm = STATUS_MONTH_MAP[mfMatch[1].toLowerCase()];
    const dd = parseInt(mfMatch[2], 10);
    const explicitYear = Boolean(mfMatch[3]);
    const yy = explicitYear ? parseInt(mfMatch[3], 10) : inferYearForMonthDay(mm, dd, sjParts);
    if (!isValidCalendarDate(yy, mm, dd)) {
      return { error: `⚠️ Invalid date "${tok}".` };
    }
    return { dateKey: formatDateKeyYMD(yy, mm, dd), explicitYear, year: yy, month: mm, day: dd };
  }

  // Day + Month [Year] (e.g. "3 Dec", "3rd December 2026")
  const dayFirstRe = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${STATUS_MONTH_PATTERN})\\.?(?:\\s*,?\\s*(\\d{4}))?$`, 'i');
  const dfMatch = tok.match(dayFirstRe);
  if (dfMatch) {
    const dd = parseInt(dfMatch[1], 10);
    const mm = STATUS_MONTH_MAP[dfMatch[2].toLowerCase()];
    const explicitYear = Boolean(dfMatch[3]);
    const yy = explicitYear ? parseInt(dfMatch[3], 10) : inferYearForMonthDay(mm, dd, sjParts);
    if (!isValidCalendarDate(yy, mm, dd)) {
      return { error: `⚠️ Invalid date "${tok}".` };
    }
    return { dateKey: formatDateKeyYMD(yy, mm, dd), explicitYear, year: yy, month: mm, day: dd };
  }

  return null;
}

/**
 * Parse a day or date range argument for `!pollstatus`.
 * Returns `{ startKey, endKey, label }`, `{ error }`, or `null` if input is not a day/date range.
 */
function parsePollStatusDateRange(rawInput, nowDate = new Date()) {
  let text = String(rawInput || '').trim();
  if (!text) return null;

  const sjParts = pollTime.getSanJoseParts(nowDate);
  const todayKey = addDaysToSanJoseParts(sjParts, 0);
  const todayDow = STATUS_WEEKDAY_INDEX[sjParts.weekday] ?? new Date(Date.UTC(sjParts.year, sjParts.month, sjParts.day, 12, 0, 0)).getUTCDay();

  text = text.replace(/^(?:for|on)\s+/i, '').trim();
  const lower = text.toLowerCase();

  // Relative multi-day range phrases
  const lastNextDaysMatch = lower.match(/^(last|past|next)\s+(\d+)\s+days?$/i);
  if (lastNextDaysMatch) {
    const dir = lastNextDaysMatch[1].toLowerCase();
    const n = parseInt(lastNextDaysMatch[2], 10);
    if (Number.isFinite(n) && n >= 0) {
      if (dir === 'next') {
        return { startKey: todayKey, endKey: addDaysToSanJoseParts(sjParts, n), label: text };
      }
      return { startKey: addDaysToSanJoseParts(sjParts, -n), endKey: todayKey, label: text };
    }
  }

  if (/^(?:this\s+)?weekend$/i.test(lower)) {
    if (todayDow === 0) {
      return { startKey: addDaysToSanJoseParts(sjParts, -1), endKey: todayKey, label: 'this weekend' };
    }
    const satOffset = (6 - todayDow + 7) % 7;
    return { startKey: addDaysToSanJoseParts(sjParts, satOffset), endKey: addDaysToSanJoseParts(sjParts, satOffset + 1), label: 'this weekend' };
  }
  if (/^(?:last|past|prev|previous)\s+weekend$/i.test(lower)) {
    const lastSunOffset = todayDow === 0 ? -7 : -todayDow;
    return { startKey: addDaysToSanJoseParts(sjParts, lastSunOffset - 1), endKey: addDaysToSanJoseParts(sjParts, lastSunOffset), label: 'last weekend' };
  }
  if (/^next\s+weekend$/i.test(lower)) {
    const satOffset = todayDow === 6 ? 7 : (6 - todayDow + 7) % 7;
    return { startKey: addDaysToSanJoseParts(sjParts, satOffset), endKey: addDaysToSanJoseParts(sjParts, satOffset + 1), label: 'next weekend' };
  }
  if (/^this\s+week$/i.test(lower)) {
    return { startKey: addDaysToSanJoseParts(sjParts, -todayDow), endKey: addDaysToSanJoseParts(sjParts, 6 - todayDow), label: 'this week' };
  }
  if (/^(?:last|past|prev|previous)\s+week$/i.test(lower)) {
    return { startKey: addDaysToSanJoseParts(sjParts, -todayDow - 7), endKey: addDaysToSanJoseParts(sjParts, -todayDow - 1), label: 'last week' };
  }
  if (/^next\s+week$/i.test(lower)) {
    return { startKey: addDaysToSanJoseParts(sjParts, 7 - todayDow), endKey: addDaysToSanJoseParts(sjParts, 13 - todayDow), label: 'next week' };
  }

  // Compact same-month range: "Dec 1-4", "Dec 1 to 4, 2026", "1-4 Dec"
  const compactMonthFirstRe = new RegExp(`^(${STATUS_MONTH_PATTERN})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|to|thru|through)\\s*(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*,?\\s*(\\d{4}))?$`, 'i');
  const cmf = text.match(compactMonthFirstRe);
  if (cmf) {
    const mm = STATUS_MONTH_MAP[cmf[1].toLowerCase()];
    const d1 = parseInt(cmf[2], 10);
    const d2 = parseInt(cmf[3], 10);
    const explicitYear = Boolean(cmf[4]);
    const yy = explicitYear ? parseInt(cmf[4], 10) : inferYearForMonthDay(mm, d1, sjParts);
    if (!isValidCalendarDate(yy, mm, d1) || !isValidCalendarDate(yy, mm, d2)) {
      return { error: `⚠️ Invalid date range "${text}".` };
    }
    let k1 = formatDateKeyYMD(yy, mm, d1);
    let k2 = formatDateKeyYMD(yy, mm, d2);
    if (k1 > k2) [k1, k2] = [k2, k1];
    return { startKey: k1, endKey: k2, label: text };
  }

  const compactDayFirstRe = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|to|thru|through)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(${STATUS_MONTH_PATTERN})\\.?(?:\\s*,?\\s*(\\d{4}))?$`, 'i');
  const cdf = text.match(compactDayFirstRe);
  if (cdf) {
    const d1 = parseInt(cdf[1], 10);
    const d2 = parseInt(cdf[2], 10);
    const mm = STATUS_MONTH_MAP[cdf[3].toLowerCase()];
    const explicitYear = Boolean(cdf[4]);
    const yy = explicitYear ? parseInt(cdf[4], 10) : inferYearForMonthDay(mm, d1, sjParts);
    if (!isValidCalendarDate(yy, mm, d1) || !isValidCalendarDate(yy, mm, d2)) {
      return { error: `⚠️ Invalid date range "${text}".` };
    }
    let k1 = formatDateKeyYMD(yy, mm, d1);
    let k2 = formatDateKeyYMD(yy, mm, d2);
    if (k1 > k2) [k1, k2] = [k2, k1];
    return { startKey: k1, endKey: k2, label: text };
  }

  // Two-endpoint range: "from X to Y", "between X and Y", "X to Y", "X - Y", "X-Y"
  let leftRaw = null;
  let rightRaw = null;
  const betweenMatch = text.match(/^between\s+(.+?)\s+and\s+(.+)$/i);
  const fromToMatch = text.match(/^from\s+(.+?)\s+(?:to|thru|through|until|till)\s+(.+)$/i);
  const wordConnMatch = text.match(/^(.+?)\s+(?:to|thru|through|until|till)\s+(.+)$/i);
  const dashOrDotsMatch = text.match(/^(.+?)(?:\s+[-–—]\s+|\s*[–—]\s*|\s*\.\.\s*)(.+)$/);
  const tightHyphenMatch = (!/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) ? text.match(/^([^-]+)-([^-]+)$/) : null;

  const rangeMatch = betweenMatch || fromToMatch || wordConnMatch || dashOrDotsMatch || tightHyphenMatch;
  if (rangeMatch) {
    leftRaw = rangeMatch[1].trim();
    rightRaw = rangeMatch[2].trim();
    const leftParsed = parseSinglePollStatusDateToken(leftRaw, nowDate);
    const rightParsed = parseSinglePollStatusDateToken(rightRaw, nowDate);
    if (leftParsed?.error) return leftParsed;
    if (rightParsed?.error) return rightParsed;
    if (leftParsed?.dateKey && rightParsed?.dateKey) {
      let startKey = leftParsed.dateKey;
      let endKey = rightParsed.dateKey;
      if (!rightParsed.explicitYear && rightParsed.month && leftParsed.month && endKey < startKey && leftParsed.month >= 10 && rightParsed.month <= 3) {
        const nextYy = (leftParsed.year || sjParts.year) + 1;
        if (isValidCalendarDate(nextYy, rightParsed.month, rightParsed.day)) {
          endKey = formatDateKeyYMD(nextYy, rightParsed.month, rightParsed.day);
        }
      }
      if (startKey > endKey) [startKey, endKey] = [endKey, startKey];
      return { startKey, endKey, label: text };
    }
  }

  // Single day/date
  const singleParsed = parseSinglePollStatusDateToken(text, nowDate);
  if (singleParsed?.error) return singleParsed;
  if (singleParsed?.dateKey) {
    return { startKey: singleParsed.dateKey, endKey: singleParsed.dateKey, label: text };
  }

  return null;
}

function valueToSanJoseDateKey(value) {
  if (!value || value === 'unknown') return null;
  let date;
  if (typeof value === 'number') {
    date = new Date(value < 1e12 ? value * 1000 : value);
  } else if (typeof value === 'object' && typeof value.toNumber === 'function') {
    const n = value.toNumber();
    date = new Date(n < 1e12 ? n * 1000 : n);
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    date = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    date = new Date(value);
  }
  if (Number.isNaN(date.getTime())) return null;
  return pollTime.getSanJoseDateKey(date);
}

function doesPollMatchDateRange(pollId, pollState, dateRange, messageStore) {
  if (!dateRange || !dateRange.startKey || !dateRange.endKey || !pollState) return true;
  const { startKey, endKey } = dateRange;
  const inRange = (k) => Boolean(k && k >= startKey && k <= endKey);

  // Check creation time (pollState fields or messageStore timestamp fallback)
  const rawCreated = pollState.createdAt || pollState.createdDate || pollState.created;
  if (inRange(valueToSanJoseDateKey(rawCreated))) return true;
  if (!rawCreated && messageStore && typeof messageStore.get === 'function' && pollState.remoteJid && pollId) {
    const msg = messageStore.get(storeKey(pollState.remoteJid, pollId));
    const msgTs = msg?.messageTimestamp ?? msg?.key?.timestamp;
    if (inRange(valueToSanJoseDateKey(msgTs))) return true;
  }

  // Check play time(s)
  if (inRange(valueToSanJoseDateKey(pollState.playAt))) return true;
  if (inRange(valueToSanJoseDateKey(pollState.latestPlayAt))) return true;
  if (pollState.type === 'multi_time' && Array.isArray(pollState.timeSlots)) {
    for (const slot of pollState.timeSlots) {
      if (inRange(valueToSanJoseDateKey(slot?.playAt ?? slot?.playAtMs))) return true;
    }
  }

  return false;
}

function resolveStatusNowDate(optsOrContext = {}) {
  if (optsOrContext instanceof Date) return optsOrContext;
  if (optsOrContext?.now) return new Date(optsOrContext.now);
  const p = optsOrContext?.customSanJoseParts;
  if (p && Number.isFinite(p.year) && Number.isFinite(p.month) && Number.isFinite(p.day)) {
    return pollTime.createSanJoseDate(p.year, p.month, p.day, p.hour ?? 12, p.minute ?? 0, p.second ?? 0);
  }
  return new Date();
}

function getDefaultTodayDateRange(contextOrNow = new Date()) {
  const nowDate = resolveStatusNowDate(contextOrNow);
  const sjParts = pollTime.getSanJoseParts(nowDate);
  const todayKey = addDaysToSanJoseParts(sjParts, 0);
  return {
    startKey: todayKey,
    endKey: todayKey,
    label: `today (${todayKey})`,
    isTodayDefault: true
  };
}

function pollStatusText(chatId = null, opts = {}, context) {
  const { activePolls, recurringPolls, messageStore, targetGroupJid } = context;
  const targetId = opts.targetId ? opts.targetId.trim() : null;
  const isDM = Boolean(chatId && !chatId.endsWith('@g.us'));
  let effectiveChatId = isDM ? (targetGroupJid || null) : chatId;
  let isAll = (!effectiveChatId && !targetId) || (!chatId && !targetId);
  const upcomingOnly = opts.upcomingOnly === true;
  const activeOnly = opts.activeOnly === true;
  const recurringOnly = opts.recurringOnly === true;
  const nowDate = opts.now ? new Date(opts.now) : resolveStatusNowDate(context);
  const now = nowDate.getTime();
  let dateRange = opts.dateRange || null;
  if (!dateRange && opts.dateQuery) {
    const parsedDR = parsePollStatusDateRange(opts.dateQuery, nowDate);
    if (parsedDR?.error) return parsedDR.error;
    dateRange = parsedDR;
  }

  let chatPolls = [...activePolls.entries()];

  let chatRecurring = [];
  if (recurringPolls) {
    if (effectiveChatId) {
      chatRecurring = [...recurringPolls.values()].filter((s) => s.remoteJid === effectiveChatId);
    }
    if (chatRecurring.length === 0 && (isDM || !chatId)) {
      chatRecurring = [...recurringPolls.values()];
    }
  }

  if (targetId) {
    const targetLower = targetId.toLowerCase();
    const isTargetManual = targetLower === 'manual' || targetLower === 'adhoc';
    const isTargetRecurring = targetLower === 'recurring' || targetLower === 'scheduled';

    const matchesPoll = (pollId, state) => {
      if (pollId.toLowerCase() === targetLower) return true;
      const sId = getPollScheduleId(state, recurringPolls);
      if (sId && sId.toLowerCase() === targetLower) return true;
      if (isTargetManual && state.isManual) return true;
      if (isTargetRecurring && (state.isRecurring || Boolean(state.scheduleId))) return true;
      const pName = (state.name || '').toLowerCase();
      const pTitle = (state.title || '').toLowerCase();
      const pWhen = (state.when || '').toLowerCase();
      if (pName.includes(targetLower) || (pTitle && pTitle.includes(targetLower)) || pWhen.includes(targetLower)) return true;
      if (state.creator?.name && state.creator.name.toLowerCase().includes(targetLower)) return true;
      return false;
    };

    const matched = chatPolls.filter(([pollId, state]) => {
      if (chatId && chatId.endsWith('@g.us') && state.remoteJid !== chatId) return false;
      return matchesPoll(pollId, state);
    });

    if (matched.length > 0) {
      chatPolls = matched;
    } else {
      const globalMatched = [...activePolls.entries()].filter(([pollId, state]) => matchesPoll(pollId, state));
      if (globalMatched.length > 0) {
        chatPolls = globalMatched;
      } else {
        let targetSched = null;
        if (recurringPolls) {
          for (const [key, sched] of recurringPolls.entries()) {
            const sid = sched.id || sched.scheduleId || key;
            if (key.toLowerCase() === targetLower || sid.toLowerCase() === targetLower) {
              targetSched = sched;
              break;
            }
          }
        }
        if (targetSched) {
          const sid = targetSched.id || targetSched.scheduleId || targetId;
          const titleStr = targetSched.title ? ` "${targetSched.title}"` : '';
          const daysStr = targetSched.daysDisplay || targetSched.days || 'unspecified days';
          const matchStr = targetSched.matchDisplay || targetSched.matchTime || 'unspecified time';
          const postStr = targetSched.postDisplay || targetSched.postTime || 'unspecified post time';
          const statusStr = targetSched.enabled === false ? 'PAUSED' : (targetSched.status ? targetSched.status.toUpperCase() : 'ACTIVE');
          const isPreBook = targetSched.courtBookingType === 'pre-book' || targetSched.bookingStrategy === 'advanced' || Boolean(targetSched.bookingSchedule);
          const bookingTypeDesc = isPreBook ? 'Pre-book' : 'None';
          return `ℹ️ Recurring schedule \`${sid}\`${titleStr} (${statusStr}) is configured for ${daysStr} at ${matchStr} (posts at ${postStr}, court booking type: ${bookingTypeDesc}), but there is no active poll instance currently on record in active polls.\nUse "!recurringpolls" to inspect all schedules or wait for the next scheduled trigger.`;
        }
        return `⚠️ No active poll instance or recurring schedule found matching "${targetId}". Use "!pollstatus" to view current polls or "!recurringpolls" for schedule IDs.`;
      }
    }
  } else if (!isAll) {
    if (effectiveChatId) {
      const filtered = chatPolls.filter(([, state]) => state.remoteJid === effectiveChatId);
      if (filtered.length > 0) {
        chatPolls = filtered;
      } else if (isDM) {
        isAll = true;
      } else {
        chatPolls = [];
      }
    }
  }

  if (recurringOnly) {
    chatPolls = chatPolls.filter(([, state]) => Boolean(state.scheduleId || state.isRecurring));
  } else if (activeOnly) {
    chatPolls = chatPolls.filter(([, state]) => isActivePollStatus(state.status));
  } else if (upcomingOnly) {
    chatPolls = chatPolls.filter(([pollId, state]) => {
      if (state.status === 'cancelled' || state.status === 'expired') return false;
      if (state.playAt && state.playAt !== 'unknown') {
        const playAtMs = new Date(state.playAt).getTime();
        return Number.isNaN(playAtMs) || playAtMs > now;
      }
      const dayExpiryMs = getUntimedPollDayExpiryMs(state, pollId, messageStore);
      return dayExpiryMs === null || dayExpiryMs > now;
    });
  }

  if (dateRange && !targetId) {
    chatPolls = chatPolls.filter(([pollId, state]) => doesPollMatchDateRange(pollId, state, dateRange, messageStore));
  }

  let recurringSummary = '';
  if (chatRecurring.length > 0 && !targetId && !activeOnly && !upcomingOnly && !dateRange) {
    const schedLines = chatRecurring.map((s) => {
      const sid = s.id || s.scheduleId;
      const schedTitleStr = s.title ? ` [${s.title}]` : '';
      const daysStr = s.daysDisplay || s.days || 'everyday';
      const matchStr = s.matchDisplay || s.matchTime || 'unspecified time';
      const postStr = s.postDisplay || s.postTime || 'unspecified post time';
      const statusStr = s.enabled === false ? 'PAUSED' : 'ACTIVE';
      const linkedPolls = [...activePolls.entries()].filter(([, p]) => (p.scheduleId === sid || getPollScheduleId(p, recurringPolls) === sid));
      let instanceDesc = 'no active poll instance right now';
      if (linkedPolls.length > 0) {
        const groupedLinked = [];
        const seenParentIds = new Set();
        for (const [id, p] of linkedPolls) {
          if (p.parentPollId) {
            if (seenParentIds.has(p.parentPollId)) continue;
            seenParentIds.add(p.parentPollId);
            const siblings = linkedPolls
              .filter(([, s]) => s.parentPollId === p.parentPollId)
              .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
            if (siblings.length > 1) {
              const allFilled = siblings.every(([, s]) => s.status === 'filled');
              const anyActive = siblings.some(([, s]) => s.status === 'active');
              const sessStatus = anyActive ? 'active' : (allFilled ? 'filled' : siblings[0][1].status);
              groupedLinked.push(`Poll Session \`${p.parentPollId}\`${p.title ? ` "${p.title}"` : ''} (${p.when || sessStatus}, ${siblings.length} parts: ${siblings.map(([sId]) => `\`${sId}\``).join(', ')}) — Status: ${sessStatus}`);
              continue;
            }
          }
          groupedLinked.push(`Poll \`${id}\`${p.title ? ` "${p.title}"` : ''} (${p.when || p.status}) — Status: ${p.status}`);
        }
        instanceDesc = groupedLinked.join(', ');
      }
      const isPreBook = s.courtBookingType === 'pre-book' || s.bookingStrategy === 'advanced' || Boolean(s.bookingSchedule);
      const bookingTypeStr = isPreBook ? ', court booking: Pre-book' : '';
      const schedMaxCourts = s.maxCourts || s['max-courts'] || null;
      const maxCourtsStr = schedMaxCourts ? `, max courts: ${schedMaxCourts}` : '';
      return `• \`${sid}\`${schedTitleStr} (${statusStr}): ${daysStr} at ${matchStr} (posts at ${postStr}${bookingTypeStr}${maxCourtsStr})\n  └ Current Instance: ${instanceDesc}`;
    });
    recurringSummary = `\n\n━━━━━━━━━━━━━━━━━━━━━\n🔁 *Recurring Poll Schedules & Created Instances:*\n${schedLines.join('\n')}`;
  }

  if (chatPolls.length === 0) {
    if (activeOnly) {
      return '🎾 No active, filled, or stopped match polls on record.';
    }
    if (upcomingOnly) {
      return '📅 No upcoming match polls on record whose play time has not passed yet.';
    }
    if (dateRange) {
      const rangeLabel = dateRange.isTodayDefault
        ? `today (${dateRange.startKey})`
        : (dateRange.startKey === dateRange.endKey ? dateRange.startKey : `${dateRange.startKey} to ${dateRange.endKey}`);
      if (recurringOnly) {
        return `🔁 No poll on record from recurring schedules for ${rangeLabel}${isAll ? '' : ' in this chat'} (created or playing). Use "!pollstatus all" to view all polls.`;
      }
      return `📅 No poll on record for ${rangeLabel}${isAll ? '' : ' in this chat'} (created or playing). Use "!pollstatus all" to view all polls.`;
    }
    if (recurringOnly) {
      if (chatRecurring.length > 0) {
        return `🔁 No poll instances created from recurring schedules found on record.${recurringSummary}`;
      }
      return '🔁 No recurring poll schedules or instances on record.';
    }
    if (chatRecurring.length > 0) {
      return `No active ad-hoc match polls on record for this chat.${recurringSummary}`;
    }
    return isAll
      ? 'No polls on record in bot storage.'
      : 'No poll on record for this chat -- create one with "' + TRIGGER_PREFIX + ' create a poll".';
  }

  const mePn = jidNormalizedUser(context.botSock?.user?.id || context.botSock?.authState?.creds?.me?.id || '');

  const groupedChatPolls = [];
  const seenSessionGroups = new Set();
  for (const [pollId, pollState] of chatPolls) {
    if (pollState.parentPollId) {
      if (seenSessionGroups.has(pollState.parentPollId)) continue;
      seenSessionGroups.add(pollState.parentPollId);
      let groupEntries = chatPolls
        .filter(([, s]) => s && s.parentPollId === pollState.parentPollId)
        .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
      if (targetId && groupEntries.length === 1 && activePolls && typeof activePolls.entries === 'function') {
        const allSiblings = [...activePolls.entries()]
          .filter(([, s]) => s && s.parentPollId === pollState.parentPollId && s.status !== 'cancelled')
          .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
        if (allSiblings.length > 1) {
          groupEntries = allSiblings;
        }
      }
      groupedChatPolls.push(groupEntries);
    } else {
      groupedChatPolls.push([[pollId, pollState]]);
    }
  }

  const formatGroupedSession = (groupEntries) => {
    const [primaryPollId, primaryPollState] = groupEntries[0];
    const bookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
    const tentativeCourts = Array.isArray(primaryPollState.tentativeCourts) ? primaryPollState.tentativeCourts : [];
    let courtsLine = null;
    if (bookedCourts.length > 0 || tentativeCourts.length > 0) {
      const botCourtNames = new Set([
        ...(primaryPollState.autoBookedCourts || []).map((b) => (b.court || "").toLowerCase().trim()),
        ...(primaryPollState.advanceBookedCourts || []).map((b) => (b.court || "").toLowerCase().trim())
      ]);
      const courtDescs = bookedCourts.map((c) => {
        const cName = formatCourtLabel(typeof c === "string" ? c : c.court || "Court");
        const rawName = typeof c === "string" ? c : c.court || "";
        const isAuto = (c && c.bookingType === "auto") || botCourtNames.has(rawName.toLowerCase().trim());
        if (isAuto) {
          return `${cName} (auto booked)`;
        }
        const who = (c && (c.player || c.fullName)) || null;
        return who ? `${cName} (manually booked by ${who})` : `${cName} (manually booked)`;
      });
      for (const tc of tentativeCourts) {
        const cName = formatCourtLabel(typeof tc === "string" ? tc : tc.court || "Court");
        courtDescs.push(`${cName} (tentative)`);
      }
      courtsLine = `Courts: ${courtDescs.join(", ")}`;
    }
    const anyCourtReleasePaused = bookedCourts.length > 0 && groupEntries.some(([, s]) => s.courtReleasePaused === true);
    const pausedByHolder = anyCourtReleasePaused ? groupEntries.find(([, s]) => s.courtReleasePausedBy)?.[1] : null;
    const courtCancelStatusLine = anyCourtReleasePaused
      ? `Court Auto-Cancel: PAUSED${pausedByHolder?.courtReleasePausedBy ? ` (by ${pausedByHolder.courtReleasePausedBy})` : ''}`
      : null;
    const minCourtsKeepLine = (() => {
      const explicitVal = groupEntries.map(([, s]) => s?.minCourtsToKeep).find((v) => typeof v === 'number' && Number.isInteger(v));
      const hasExplicitMin = typeof explicitVal === 'number';
      const schedId = getPollScheduleId(primaryPollState, recurringPolls);
      const sched = schedId && recurringPolls ? recurringPolls.get(schedId) : null;
      const schedDefault = (typeof sched?.minCourtsToKeep === 'number' && Number.isInteger(sched.minCourtsToKeep)) ? sched.minCourtsToKeep : undefined;
      const groupDefault = typeof groupsConfig.getMinCourtsToKeep === 'function' ? groupsConfig.getMinCourtsToKeep(primaryPollState.remoteJid) : 0;
      const inheritedDefault = schedDefault !== undefined ? schedDefault : groupDefault;
      const effectiveMin = hasExplicitMin ? explicitVal : inheritedDefault;
      if (bookedCourts.length > 0 && effectiveMin > 0) return `Min Courts to Keep: ${effectiveMin}`;
      if (bookedCourts.length > 0 && hasExplicitMin && effectiveMin === 0 && inheritedDefault > 0) return 'Min Courts to Keep: 0 (override)';
      if (hasExplicitMin && effectiveMin > 0) return `Min Courts to Keep: ${effectiveMin}`;
      return null;
    })();

    let timeRemainingNote = '';
    if (primaryPollState.playAt) {
      const playAtMs = new Date(primaryPollState.playAt).getTime();
      if (!Number.isNaN(playAtMs)) {
        const diffMs = playAtMs - now;
        if (diffMs > 0) {
          const totalMins = Math.round(diffMs / (60 * 1000));
          const hrs = Math.floor(totalMins / 60);
          const mins = totalMins % 60;
          timeRemainingNote = ` (in ${hrs > 0 ? `${hrs}h ` : ''}${mins}m)`;
        } else {
          timeRemainingNote = ' (play time passed)';
        }
      }
    }
    let playAtLocal = 'unknown';
    if (primaryPollState.playAt && primaryPollState.playAt !== 'unknown') {
      const sjFormatted = formatSanJoseDateTime(primaryPollState.playAt);
      if (sjFormatted) {
        playAtLocal = `${sjFormatted}${timeRemainingNote}`;
      }
    }
    let createdAtLocal = 'unknown';
    for (const [pId, pState] of groupEntries) {
      const candidate = formatPollCreatedAt(pState, pId, messageStore);
      if (candidate !== 'unknown') {
        createdAtLocal = candidate;
        break;
      }
    }

    const groupName = isAll
      ? (context.groupMetadataCache?.get(primaryPollState.remoteJid)?.subject || primaryPollState.remoteJid)
      : null;
    const groupHeader = isAll ? `Chat/Group: ${groupName}\n` : '';
    const displayTitle = getPollDisplayTitle(primaryPollState, { grouped: true });
    const titleLine = displayTitle ? `Title: ${displayTitle}` : null;

    const mergedRemindersSet = new Set();
    let maxReminderCount = 0;
    let anyRemindersPaused = false;
    for (const [, s] of groupEntries) {
      if (Array.isArray(s.sentReminders)) {
        for (const h of s.sentReminders) mergedRemindersSet.add(h);
      }
      if ((s.reminderCount || 0) > maxReminderCount) maxReminderCount = s.reminderCount || 0;
      if (s.reminders === false) anyRemindersPaused = true;
    }
    const mergedReminders = [...mergedRemindersSet];
    const remindersStr = mergedReminders.length > 0
      ? mergedReminders.map((h) => (typeof h === 'number' && h < 1) ? `${Math.round(h * 60)}m` : (typeof h === 'number' ? `${h}h` : `${h}`)).join(', ')
      : '(none yet)';
    const isAutoPoll = isAutoCreatedPoll(primaryPollState);
    const stoppedAfter2h = !primaryPollState.isManual && maxReminderCount >= 4 && mergedReminders.includes(2);
    const countStr = isAutoPoll
      ? `(${maxReminderCount} sent${stoppedAfter2h ? ' - stopped after 2h' : ''})`
      : `(${maxReminderCount}/${MAX_POLL_REMINDERS} sent)`;
    const remindersLine = anyRemindersPaused
      ? `Reminders: PAUSED (sent so far: [${remindersStr}] ${countStr})`
      : `Sent reminders: [${remindersStr}] ${countStr}`;

    const lineupHolder = groupEntries.find(([, s]) => s.lastSchedule || s.manualLineupText)?.[1] || primaryPollState;
    const lineupText = formatScheduleSets(lineupHolder.lastSchedule) || (lineupHolder.manualLineupText ? lineupHolder.manualLineupText.trim() : null);
    const lineupHeader = lineupHolder.manualLineupPosted ? 'Lineup (manual):' : 'Lineup:';
    const lineupLine = lineupText
      ? `${lineupHeader}\n${lineupText.split('\n').map((l) => (l.trim() ? `  ${l}` : '')).join('\n')}`
      : null;

    const combinedPlayers = [];
    const combinedPlayerKeys = new Set();
    const combinedExcessPlayers = [];
    let openTotalSlots = 0;
    const partLines = [];
    const plannedTotalParts = primaryPollState.totalParts
      || (Array.isArray(primaryPollState.plannedBatches) ? primaryPollState.plannedBatches.length : groupEntries.length);

    for (let idx = 0; idx < groupEntries.length; idx++) {
      const [pId, pState] = groupEntries[idx];
      const { aggregated } = getPollVoters(pId, pState, mePn, messageStore);
      const roster = resolveFixedPollRoster(pState, aggregated);
      let partPlayers = roster.players || [];
      if (
        partPlayers.length === 0 &&
        Array.isArray(pState.lastPlayers) &&
        pState.lastPlayers.length > 0 &&
        (pState.status === 'filled' || pState.status === 'resolved')
      ) {
        partPlayers = pState.lastPlayers;
      }
      const partFilled = Math.max(roster.filledCount || 0, partPlayers.length);
      const partCap = roster.totalSlotsCount || pState.size || (pState.options ? pState.options.length : 0);
      openTotalSlots += partCap;

      for (const p of partPlayers) {
        const key = ratings.keyFor(p);
        if (!key || !combinedPlayerKeys.has(key)) {
          if (key) combinedPlayerKeys.add(key);
          combinedPlayers.push(p);
        }
      }
      for (const ep of (roster.excessPlayers || [])) {
        if (!combinedExcessPlayers.includes(ep)) combinedExcessPlayers.push(ep);
      }

      const partNum = pState.partNumber || (idx + 1);
      const slotRange = (pState.startSlot && pState.endSlot) ? `Spots ${pState.startSlot}–${pState.endSlot}, ` : '';
      partLines.push(
        `  • Part ${partNum}/${plannedTotalParts} (${slotRange}ID: \`${pId}\`) [${pState.status}]: ${partFilled}/${partCap} — ${partPlayers.length ? partPlayers.join(', ') : '(none yet)'}`
      );
    }

    const sessionTotalSize = primaryPollState.sessionTotalSize
      || (Array.isArray(primaryPollState.plannedBatches) ? primaryPollState.plannedBatches.reduce((sum, b) => sum + (b.size || b), 0) : null)
      || openTotalSlots;
    const filledCount = combinedPlayers.length;
    const sportType = primaryPollState.courtBookingType === 'singles' ? 'Singles' : 'Doubles';
    const partsSummaryNote = groupEntries.length < plannedTotalParts
      ? `${groupEntries.length}/${plannedTotalParts} parts created`
      : `split into ${groupEntries.length} polls`;

    const filledParts = groupEntries.filter(([, s]) => s.status === 'filled' || s.status === 'resolved').length;
    const activeParts = groupEntries.filter(([, s]) => s.status === 'active').length;
    let statusLine;
    if (activeParts > 0 && filledParts > 0) {
      statusLine = `Status: active (${filledParts}/${groupEntries.length} parts filled)`;
    } else if (activeParts > 0) {
      statusLine = 'Status: active';
    } else if (filledParts === groupEntries.length) {
      const allResolved = groupEntries.every(([, s]) => s.status === 'resolved');
      statusLine = `Status: ${allResolved ? 'resolved' : 'filled'}`;
    } else {
      statusLine = `Status: ${primaryPollState.status}`;
    }

    const hasPrebooked = Array.isArray(primaryPollState.prebookedPlayers) && primaryPollState.prebookedPlayers.length > 0;
    const prebookedNote = hasPrebooked
      ? ` (pre-booked: ${primaryPollState.prebookedPlayers.map((p) => typeof p === 'string' ? `${p}'s Spot` : p.slotName).join(', ')})`
      : '';
    const slotsFilledLine = sessionTotalSize > openTotalSlots
      ? `Slots filled: ${filledCount}/${sessionTotalSize} (${filledCount}/${openTotalSlots} currently open)${prebookedNote}`
      : `Slots filled: ${filledCount}/${sessionTotalSize}${prebookedNote}`;

    const firstSlotNum = getFirstSlotNumber(primaryPollState.options || []);
    const leadingSpots = (firstSlotNum && firstSlotNum > 1) ? (firstSlotNum - 1) : (primaryPollState.creator && !hasPrebooked ? 1 : 0);
    const creatorDesc = leadingSpots > 1
      ? `Creator: ${primaryPollState.creator?.name || 'Creator'} (holding spots 1..${leadingSpots})`
      : (primaryPollState.creator && !hasPrebooked ? `Creator (Player 1): ${primaryPollState.creator.name || 'Player 1'}` : 'Creator: None (all spots open)');

    const lookAroundNote = primaryPollState.lookAround ? ` (look-around: ${primaryPollState.lookAroundDisplay || formatLookAround(primaryPollState.lookAround)})` : '';
    const excessLine = combinedExcessPlayers.length > 0
      ? `⚠️ Excess votes not considered (${combinedExcessPlayers.length}): ${combinedExcessPlayers.join(', ')}`
      : null;

    const lines = [
      `${groupHeader}Poll Session ${primaryPollState.parentPollId}${primaryPollState.when ? ` (${primaryPollState.when})` : ''}: ${sessionTotalSize} spots (${sportType}, ${partsSummaryNote})${lookAroundNote}.`,
      titleLine,
      getPollScheduleId(primaryPollState, recurringPolls) ? `🔁 Recurring Schedule: \`${getPollScheduleId(primaryPollState, recurringPolls)}\` (created as per schedule)` : (primaryPollState.isRecurring ? '🔁 Recurring Schedule: (created as per schedule)' : null),
      primaryPollState.courtsStrategy ? `Courts Strategy: ${capitalize(primaryPollState.courtsStrategy)}` : (primaryPollState.courtBookingType ? `Court Booking Type: ${primaryPollState.courtBookingType === 'pre-book' ? 'Pre-book' : primaryPollState.courtBookingType}` : null),
      primaryPollState.slotOverride ? `Slot Override: ${primaryPollState.slotOverride === 'opt-in' ? 'Opt-in (Yes/No)' : `${primaryPollState.slotOverride} slots`}` : null,
      primaryPollState.maxCourts ? `Max Courts: ${primaryPollState.maxCourts}` : null,
      primaryPollState.bookingCourtPreference ? `Court Preference: [${primaryPollState.bookingCourtPreference.join(", ")}]` : null,
      primaryPollState.bookingDuration ? `Booking Duration: ${primaryPollState.bookingDuration} mins` : null,
      (primaryPollState.maxOptionsPerPoll && primaryPollState.maxOptionsPerPoll < 12) ? `Max Options Per Poll: ${primaryPollState.maxOptionsPerPoll}` : null,
      creatorDesc,
      primaryPollState.slotCheck !== undefined ? `Slot check: ${primaryPollState.slotCheck ? 'Enabled' : 'Disabled'}` : null,
      primaryPollState.lineupGeneration ? `Lineup Generation: ${formatLineupGenDesc(primaryPollState.lineupGeneration, primaryPollState.lineupLeadTime)}` : null,
      courtsLine,
      courtCancelStatusLine,
      minCourtsKeepLine,
      primaryPollState.pinned ? `Pinned: Yes${primaryPollState.pinDuration ? ` (${formatPinDuration(primaryPollState.pinDuration)})` : ''} — unpins ${primaryPollState.unpinAtClosingTime ? 'at court closing' : 'after play'}` : null,
      statusLine,
      `Created: ${createdAtLocal}`,
      `Play time: ${playAtLocal} ${(!primaryPollState.playAt || primaryPollState.playAt === 'unknown') ? '(kept for 2 weeks after created date)' : '(kept for 2 weeks after scheduled play time)'}`,
      remindersLine,
      slotsFilledLine,
      `Currently playing (${combinedPlayers.length}): ${combinedPlayers.length ? combinedPlayers.join(', ') : '(none yet)'}`,
      `Split Poll Parts (${groupEntries.length}):\n${partLines.join('\n')}`,
      excessLine,
      lineupLine
    ];
    return lines.filter(Boolean).join('\n');
  };

  const sections = groupedChatPolls.map((groupEntries) => {
    if (groupEntries.length > 1) {
      return formatGroupedSession(groupEntries);
    }
    const [pollId, pollState] = groupEntries[0];
    const bookedCourts = Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts : [];
    const tentativeCourts = Array.isArray(pollState.tentativeCourts) ? pollState.tentativeCourts : [];
    let courtsLine = null;
    if (bookedCourts.length > 0 || tentativeCourts.length > 0) {
      const botCourtNames = new Set([
        ...(pollState.autoBookedCourts || []).map((b) => (b.court || "").toLowerCase().trim()),
        ...(pollState.advanceBookedCourts || []).map((b) => (b.court || "").toLowerCase().trim())
      ]);
      const courtDescs = bookedCourts.map((c) => {
        const cName = formatCourtLabel(typeof c === "string" ? c : c.court || "Court");
        const rawName = typeof c === "string" ? c : c.court || "";
        const isAuto = (c && c.bookingType === "auto") || botCourtNames.has(rawName.toLowerCase().trim());
        if (isAuto) {
          return `${cName} (auto booked)`;
        } else {
          const who = (c && (c.player || c.fullName)) || null;
          return who ? `${cName} (manually booked by ${who})` : `${cName} (manually booked)`;
        }
      });
      for (const tc of tentativeCourts) {
        const cName = formatCourtLabel(typeof tc === "string" ? tc : tc.court || "Court");
        courtDescs.push(`${cName} (tentative)`);
      }
      courtsLine = `Courts: ${courtDescs.join(", ")}`;
    }
    const courtCancelStatusLine = (bookedCourts.length > 0 && pollState.courtReleasePaused === true)
      ? `Court Auto-Cancel: PAUSED${pollState.courtReleasePausedBy ? ` (by ${pollState.courtReleasePausedBy})` : ''}`
      : null;
    const minCourtsKeepLine = (() => {
      const hasExplicitMin = typeof pollState.minCourtsToKeep === 'number' && Number.isInteger(pollState.minCourtsToKeep);
      const schedId = getPollScheduleId(pollState, recurringPolls);
      const sched = schedId && recurringPolls ? recurringPolls.get(schedId) : null;
      const schedDefault = (typeof sched?.minCourtsToKeep === 'number' && Number.isInteger(sched.minCourtsToKeep)) ? sched.minCourtsToKeep : undefined;
      const groupDefault = typeof groupsConfig.getMinCourtsToKeep === 'function' ? groupsConfig.getMinCourtsToKeep(pollState.remoteJid) : 0;
      const inheritedDefault = schedDefault !== undefined ? schedDefault : groupDefault;
      const effectiveMin = hasExplicitMin ? pollState.minCourtsToKeep : inheritedDefault;
      if (bookedCourts.length > 0 && effectiveMin > 0) return `Min Courts to Keep: ${effectiveMin}`;
      if (bookedCourts.length > 0 && hasExplicitMin && effectiveMin === 0 && inheritedDefault > 0) return 'Min Courts to Keep: 0 (override)';
      if (hasExplicitMin && effectiveMin > 0) return `Min Courts to Keep: ${effectiveMin}`;
      return null;
    })();
    let timeRemainingNote = '';
    if (pollState.playAt) {
      const playAtMs = new Date(pollState.playAt).getTime();
      if (!Number.isNaN(playAtMs)) {
        const diffMs = playAtMs - now;
        if (diffMs > 0) {
          const totalMins = Math.round(diffMs / (60 * 1000));
          const hrs = Math.floor(totalMins / 60);
          const mins = totalMins % 60;
          timeRemainingNote = ` (in ${hrs > 0 ? `${hrs}h ` : ''}${mins}m)`;
        } else {
          timeRemainingNote = ' (play time passed)';
        }
      }
    }
    let playAtLocal = 'unknown';
    if (pollState.playAt && pollState.playAt !== 'unknown') {
      const sjFormatted = formatSanJoseDateTime(pollState.playAt);
      if (sjFormatted) {
        playAtLocal = `${sjFormatted}${timeRemainingNote}`;
      }
    }
    const createdAtLocal = formatPollCreatedAt(pollState, pollId, messageStore);

    const groupName = isAll
      ? (context.groupMetadataCache?.get(pollState.remoteJid)?.subject || pollState.remoteJid)
      : null;
    const groupHeader = isAll ? `Chat/Group: ${groupName}\n` : '';
    const displayTitle = getPollDisplayTitle(pollState, { grouped: false });
    const titleLine = displayTitle ? `Title: ${displayTitle}` : null;
    const remindersStr = Array.isArray(pollState.sentReminders) && pollState.sentReminders.length > 0
      ? pollState.sentReminders.map((h) => h < 1 ? `${Math.round(h * 60)}m` : `${h}h`).join(', ')
      : '(none yet)';
    const isAutoPoll = isAutoCreatedPoll(pollState);
    const stoppedAfter2h = !pollState.isManual && (pollState.reminderCount || 0) >= 4 && (pollState.sentReminders || []).includes(2);
    const countStr = isAutoPoll
      ? `(${pollState.reminderCount || 0} sent${stoppedAfter2h ? ' - stopped after 2h' : ''})`
      : `(${pollState.reminderCount || 0}/${MAX_POLL_REMINDERS} sent)`;
    const isUntimedManual = pollState.isManual && (!pollState.playAt || pollState.playAt === 'unknown' || !hasTimeSpecifiedInTitle(pollState));
    const dayWord = isUntimedManual ? getPollDayWord(pollState) : null;
    let remindersLine;
    if (isUntimedManual) {
      if (!dayWord) {
        remindersLine = "Reminders: Disabled (no match time or day specified)";
      } else if (pollState.reminders === false) {
        remindersLine = "Reminders: PAUSED (scheduled for day before match at 12:00 PM)";
      } else if (Array.isArray(pollState.sentReminders) && (pollState.sentReminders.includes('day_before_12pm') || pollState.sentReminders.includes('day_before_6pm'))) {
        remindersLine = "Reminders: Sent day before match at 12:00 PM";
      } else {
        remindersLine = "Reminders: Scheduled for day before match at 12:00 PM";
      }
    } else {
      remindersLine = pollState.reminders === false
        ? `Reminders: PAUSED (sent so far: [${remindersStr}] ${countStr})`
        : `Sent reminders: [${remindersStr}] ${countStr}`;
    }

    const lineupText = formatScheduleSets(pollState.lastSchedule) || (pollState.manualLineupText ? pollState.manualLineupText.trim() : null);
    const lineupHeader = pollState.manualLineupPosted ? 'Lineup (manual):' : 'Lineup:';
    const lineupLine = lineupText
      ? `${lineupHeader}\n${lineupText.split('\n').map((l) => (l.trim() ? `  ${l}` : '')).join('\n')}`
      : null;

    if (pollState.type === "multi_time" && Array.isArray(pollState.timeSlots)) {
      const { aggregated } = getPollVoters(pollId, pollState, mePn, messageStore);
      const slotRosters = resolveMultiTimePollRoster(pollState, aggregated);
      const noOpt = aggregated.find((o) => /^(no|out|can't play|cannot play|no\s*\/\s*can't play)$/i.test(o.name.trim()));
      const noVoters = noOpt ? noOpt.voters.map((v) => nameFor(v)) : [];
      const hasNoOption = Boolean(noOpt) || (Array.isArray(pollState.options)
        ? pollState.options.some((o) => /^(no|out|can't play|cannot play|no\s*\/\s*can't play)$/i.test(String(o).trim()))
        : pollState.timeSlots.length < DEFAULT_MAX_OPTIONS_PER_POLL);

      const slotLines = slotRosters.map((sr) => {
        const capStr = sr.slotLimit ? `${sr.filledCount}/${sr.slotLimit}` : `${sr.filledCount} (unlimited)`;
        const pList = sr.players.length ? sr.players.join(", ") : "(none yet)";
        const preseedNote = sr.preseededPlayers && sr.preseededPlayers.length > 0 ? ` [pre-allocated: ${sr.preseededPlayers.join(", ")}]` : "";
        const waitNote = sr.excessPlayers.length > 0 ? `\n    ⚠️ Waitlist/Excess (${sr.excessPlayers.length}): ${sr.excessPlayers.join(", ")}` : "";
        const skipNote = sr.skippedForOtherSession && sr.skippedForOtherSession.length > 0 ? `\n    ℹ️ Assigned to earlier session: ${sr.skippedForOtherSession.join(", ")}` : "";
        const sLineup = formatScheduleSets(sr.slot.lastSchedule);
        const sLineupNote = sLineup ? `\n    Lineup:\n${sLineup.split("\n").map((l) => (l.trim() ? `      ${l}` : "")).join("\n")}` : "";
        return `  • *${sr.slot.label}* [${sr.slot.status || "active"}] (${capStr}${preseedNote}): ${pList}${waitNote}${skipNote}${sLineupNote}`;
      });

      const voteModeDesc = pollState.multiVote !== false ? "Multiple time slots allowed" : "Single time slot only";
      const sessionModeDesc = pollState.multiSessionMode === "single_session" ? "Single session per player" : "Independent sessions";

      const lines = [
        `${groupHeader}Poll ${pollId}${pollState.when ? ` (${pollState.when})` : ""}: Multi-Time Poll (${pollState.timeSlots.length} time slots).`,
        titleLine,
        getPollScheduleId(pollState, recurringPolls) ? `🔁 Recurring Schedule: \`${getPollScheduleId(pollState, recurringPolls)}\` (created as per schedule)` : (pollState.isRecurring ? "🔁 Recurring Schedule: (created as per schedule)" : null),
        `Vote Mode: ${voteModeDesc} | Session Mode: ${sessionModeDesc}`,
        pollState.courtsStrategy ? `Courts Strategy: ${capitalize(pollState.courtsStrategy)}` : (pollState.courtBookingType ? `Court Booking Type: ${pollState.courtBookingType === "pre-book" ? "Pre-book" : pollState.courtBookingType}` : null),
        pollState.maxCourts ? `Max Courts: ${pollState.maxCourts}` : null,
        pollState.bookingCourtPreference ? `Court Preference: [${pollState.bookingCourtPreference.join(", ")}]` : null,
        pollState.bookingDuration ? `Booking Duration: ${pollState.bookingDuration} mins` : null,
        pollState.lookAround ? `Look Around: ${pollState.lookAroundDisplay || formatLookAround(pollState.lookAround)}` : null,
        pollState.lineupGeneration ? `Lineup Generation: ${formatLineupGenDesc(pollState.lineupGeneration, pollState.lineupLeadTime)}` : null,
        courtsLine,
        courtCancelStatusLine,
        minCourtsKeepLine,
        pollState.pinned ? `Pinned: Yes${pollState.pinDuration ? ` (${formatPinDuration(pollState.pinDuration)})` : ''} — unpins ${pollState.unpinAtClosingTime ? 'at court closing' : 'after play'}` : null,
        `Status: ${pollState.status}`,
        `Created: ${createdAtLocal}`,
        `Play time (earliest): ${playAtLocal}`,
        remindersLine,
        `Time Slots:\n${slotLines.join("\n")}`,
        hasNoOption ? `No / Can't play (${noVoters.length}): ${noVoters.length ? noVoters.join(", ") : "(none yet)"}` : null
      ];
      return lines.filter(Boolean).join("\n");
    }

    const isOptIn = pollState.type === 'opt_in' || pollState.size === null || pollState.options?.some((o) => /^yes$/i.test(o.trim()));

    if (isOptIn) {
      let yesVoters = [];
      let noVoters = [];
      try {
        const pollCreationMessage = messageStore.get(storeKey(pollState.remoteJid, pollId));
        if (pollCreationMessage) {
          const merged = [...pollState.voteBuffer.values()].map((u) => ({
            ...u,
            vote: normalizeVotePayload(u.vote)
          }));
          const aggregated = getAggregateVotesInPollMessage({ message: pollCreationMessage, pollUpdates: merged }, mePn);
          const yesOpt = aggregated.find((o) => /^yes$/i.test(o.name.trim()));
          const noOpt = aggregated.find((o) => /^no$/i.test(o.name.trim()));
          yesVoters = yesOpt ? yesOpt.voters.map((v) => nameFor(v)) : [];
          noVoters = noOpt ? noOpt.voters.map((v) => nameFor(v)) : [];
        }
      } catch (e) { }

      const manualDesc = pollState.isManual ? ' (Passively tracked)' : '';
      const optInLimit = (typeof pollState.slotLimit === 'number' && pollState.slotLimit > 0)
        ? pollState.slotLimit
        : ((pollState.type === 'opt_in' && typeof pollState.size === 'number' && pollState.size > 0) ? pollState.size : null);
      const formatDesc = optInLimit ? `Opt-in (Yes/No, ${optInLimit} spots max)` : 'Opt-in (Yes/No)';
      const activeYesVoters = optInLimit ? yesVoters.slice(0, optInLimit) : yesVoters;
      const waitlistYesVoters = optInLimit ? yesVoters.slice(optInLimit) : [];
      const lines = [
        `${groupHeader}Poll ${pollId}${pollState.when ? ` (${pollState.when})` : ''}: ${formatDesc}.`,
        titleLine,
        getPollScheduleId(pollState, recurringPolls) ? `🔄 Recurring Schedule: \`${getPollScheduleId(pollState, recurringPolls)}\` (created as per schedule)` : (pollState.isRecurring ? '🔄 Recurring Schedule: (created as per schedule)' : null),
        pollState.courtsStrategy ? `Courts Strategy: ${capitalize(pollState.courtsStrategy)}` : (pollState.courtBookingType ? `Court Booking Type: ${pollState.courtBookingType === 'pre-book' ? 'Pre-book' : pollState.courtBookingType}` : null),
        pollState.maxCourts ? `Max Courts: ${pollState.maxCourts}` : null,
        pollState.bookingCourtPreference ? `Court Preference: [${pollState.bookingCourtPreference.join(", ")}]` : null,
        pollState.bookingDuration ? `Booking Duration: ${pollState.bookingDuration} mins` : null,
        pollState.creator?.name ? `Creator: ${pollState.creator.name}` : null,
        pollState.lookAround ? `Look Around: ${pollState.lookAroundDisplay || formatLookAround(pollState.lookAround)}` : null,
        pollState.slotCheck !== undefined ? `Slot check: ${pollState.slotCheck ? 'Enabled' : 'Disabled'}` : null,
        pollState.lineupGeneration ? `Lineup Generation: ${formatLineupGenDesc(pollState.lineupGeneration, pollState.lineupLeadTime)}` : null,
        courtsLine,
        courtCancelStatusLine,
        minCourtsKeepLine,
        pollState.pinned ? `Pinned: Yes${pollState.pinDuration ? ` (${formatPinDuration(pollState.pinDuration)})` : ''} — unpins ${pollState.unpinAtClosingTime ? 'at court closing' : 'after play'}` : null,
        `Status: ${pollState.status}${manualDesc}`,
        `Created: ${createdAtLocal}`,
        `Play time: ${playAtLocal} ${(!pollState.playAt || pollState.playAt === 'unknown') ? '(kept for 2 weeks after created date)' : '(kept for 2 weeks after scheduled play time)'}`,
        remindersLine,
        `Yes votes (${optInLimit ? `${activeYesVoters.length}/${optInLimit}` : yesVoters.length}): ${activeYesVoters.length ? activeYesVoters.join(', ') : '(none yet)'}`,
        waitlistYesVoters.length > 0 ? `Waitlist (${waitlistYesVoters.length}): ${waitlistYesVoters.join(', ')}` : null,
        `No votes (${noVoters.length}): ${noVoters.length ? noVoters.join(', ') : '(none yet)'}`,
        lineupLine || 'Matchups: Waiting for user prompt (!matchups or "@tenbot generate matchups")'
      ];
      return lines.filter(Boolean).join('\n');
    }

    if (pollState.isManual) {
      const { aggregated, interestedPlayers } = getPollVoters(pollId, pollState, mePn, messageStore);
      const optionSummaries = aggregated.map((opt) => `${opt.name} (${opt.voters.length}): ${opt.voters.map(nameFor).join(', ') || '(none)'}`);
      const { players: playingPlayers, addedFromLabel, addedFromValidCount } = resolveManualPollPlayers(pollState, interestedPlayers);
      const creatorName = pollState.creator?.name || 'Someone';

      let additionNotes = [];
      if (addedFromLabel.length > 0) additionNotes.push(`${addedFromLabel.join(', ')} from poll slot labels / title`);
      if (addedFromValidCount.length > 0) additionNotes.push(`${addedFromValidCount.join(', ')} to reach valid player count`);
      const additionStr = additionNotes.length > 0 ? ` (includes ${additionNotes.join(' and ')})` : '';

      const lines = [
        `${groupHeader}Poll ${pollId}: User-Created Manual Match Poll.`,
        titleLine,
        getPollScheduleId(pollState, recurringPolls) ? `🔄 Recurring Schedule: \`${getPollScheduleId(pollState, recurringPolls)}\` (created as per schedule)` : (pollState.isRecurring ? '🔄 Recurring Schedule: (created as per schedule)' : null),
        `Creator: ${creatorName}`,
        pollState.slotCheck !== undefined ? `Slot check: ${pollState.slotCheck ? 'Enabled' : 'Disabled'}` : null,
        pollState.lineupGeneration ? `Lineup Generation: ${formatLineupGenDesc(pollState.lineupGeneration, pollState.lineupLeadTime)}` : null,
        courtsLine,
        courtCancelStatusLine,
        minCourtsKeepLine,
        pollState.pinned ? `Pinned: Yes${pollState.pinDuration ? ` (${formatPinDuration(pollState.pinDuration)})` : ''} — unpins ${pollState.unpinAtClosingTime ? 'at court closing' : 'after play'}` : null,
        `Status: ${pollState.status} (Passively tracked)`,
        `Created: ${createdAtLocal}`,
        `Play time: ${playAtLocal} (when: "${pollState.when || 'unspecified'}")`,
        remindersLine,
        `Total votes buffered: ${pollState.voteBuffer.size}`,
        `Options & Votes:\n  ${optionSummaries.length ? optionSummaries.join('\n  ') : '(none)'}`,
        `Voted so far (${interestedPlayers.length}): ${interestedPlayers.length ? interestedPlayers.join(', ') : '(none yet)'}`,
        `Currently playing (${playingPlayers.length}): ${playingPlayers.join(', ')}${additionStr}`,
        lineupLine || 'Matchups: Passively tracked -- will generate matchups only upon explicit user request (!matchups or "@tenbot generate matchups")'
      ];
      return lines.filter(Boolean).join('\n');
    }

    const { aggregated } = getPollVoters(pollId, pollState, mePn, messageStore);
    const { players: currentPlayers, excessPlayers, filledCount, totalSlotsCount, naturalTotalSlots } = resolveFixedPollRoster(pollState, aggregated);
    const options = (pollState.options || []).filter((o) => !isNonSlotPollOption(o));
    const firstSlotNum = getFirstSlotNumber(options);
    const hasPrebooked = Array.isArray(pollState.prebookedPlayers) && pollState.prebookedPlayers.length > 0;
    const leadingSpots = (firstSlotNum && firstSlotNum > 1) ? (firstSlotNum - 1) : (pollState.creator && !hasPrebooked ? 1 : 0);
    const creatorDesc = leadingSpots > 1
      ? `Creator: ${pollState.creator?.name || 'Creator'} (holding spots 1..${leadingSpots})`
      : (pollState.creator && !hasPrebooked ? `Creator (Player 1): ${pollState.creator.name || 'Player 1'}` : 'Creator: None (all spots open)');

    const prebookedNote = hasPrebooked
      ? ` (pre-booked: ${pollState.prebookedPlayers.map((p) => typeof p === 'string' ? `${p}'s Spot` : p.slotName).join(', ')})`
      : '';

    const limitNote = pollState.slotLimit ? ` (limit: ${pollState.slotLimit} spots, original: ${pollState.originalSize || naturalTotalSlots})` : '';
    const excessLine = (excessPlayers && excessPlayers.length > 0) ? `⚠️ Excess votes not considered (${excessPlayers.length}): ${excessPlayers.join(', ')}` : null;

    const lookAroundNote = pollState.lookAround ? ` (look-around: ${pollState.lookAroundDisplay || formatLookAround(pollState.lookAround)})` : '';
    const lines = [
      `${groupHeader}Poll ${pollId}${pollState.when ? ` (${pollState.when})` : ''}: ${pollState.size} spots (${pollState.size === 2 ? 'Singles' : 'Doubles'})${limitNote}${lookAroundNote}.`,
      titleLine,
      getPollScheduleId(pollState, recurringPolls) ? `🔁 Recurring Schedule: \`${getPollScheduleId(pollState, recurringPolls)}\` (created as per schedule)` : (pollState.isRecurring ? '🔁 Recurring Schedule: (created as per schedule)' : null),
      pollState.courtsStrategy ? `Courts Strategy: ${capitalize(pollState.courtsStrategy)}` : (pollState.courtBookingType ? `Court Booking Type: ${pollState.courtBookingType === 'pre-book' ? 'Pre-book' : pollState.courtBookingType}` : null),
      pollState.slotOverride ? `Slot Override: ${pollState.slotOverride === 'opt-in' ? 'Opt-in (Yes/No)' : `${pollState.slotOverride} slots`}` : null,
      pollState.maxCourts ? `Max Courts: ${pollState.maxCourts}` : null,
      pollState.bookingCourtPreference ? `Court Preference: [${pollState.bookingCourtPreference.join(", ")}]` : null,
      pollState.bookingDuration ? `Booking Duration: ${pollState.bookingDuration} mins` : null,
      (pollState.maxOptionsPerPoll && pollState.maxOptionsPerPoll < 12) ? `Max Options Per Poll: ${pollState.maxOptionsPerPoll}` : null,
      creatorDesc,
      pollState.slotCheck !== undefined ? `Slot check: ${pollState.slotCheck ? 'Enabled' : 'Disabled'}` : null,
      pollState.lineupGeneration ? `Lineup Generation: ${formatLineupGenDesc(pollState.lineupGeneration, pollState.lineupLeadTime)}` : null,
      courtsLine,
      courtCancelStatusLine,
      minCourtsKeepLine,
      pollState.pinned ? `Pinned: Yes${pollState.pinDuration ? ` (${formatPinDuration(pollState.pinDuration)})` : ''} — unpins ${pollState.unpinAtClosingTime ? 'at court closing' : 'after play'}` : null,
      `Status: ${pollState.status}`,
      `Created: ${createdAtLocal}`,
      `Play time: ${playAtLocal} ${(!pollState.playAt || pollState.playAt === 'unknown') ? '(kept for 2 weeks after created date)' : '(kept for 2 weeks after scheduled play time)'}`,
      remindersLine,
      `Slots filled: ${filledCount}/${totalSlotsCount}${prebookedNote}`,
      `Currently playing (${currentPlayers.length}): ${currentPlayers.join(', ')}`,
      excessLine,
      lineupLine
    ];
    return lines.filter(Boolean).join('\n');
  });

  return sections.join('\n\n---\n\n') + recurringSummary;
}

module.exports = {
  pollStatusText,
  parsePollStatusDateRange,
  doesPollMatchDateRange,
  resolveStatusNowDate,
  getDefaultTodayDateRange
};
