/**
 * Poll Lifecycle: Stop/Resume, Cancellation, Cleanup & Deletion
 */

const recurringPollsModule = require('../../recurringPolls');
const pollTime = require('../../pollTime');
const groupsConfig = require('../../groupsConfig');
const courtsConfig = require('../../courtsConfig');
const { isUserAdmin, isSameUser } = require('../groupCommands');

const {
  isNonSlotPollOption,
  getPollStateRetentionDays,
  getPollStateRetentionMs,
  deletePollFromWhatsApp,
  getUntimedPollDayExpiryMs
} = require('./roster');
const { releaseAllCourtsForPollState } = require('./courts');
const {
  hasAnyPinnedMessage,
  collectPinnedMessageEntries,
  unpinMessageKeysSequentially,
  unpinPollAndInfographics
} = require('../../pollPinning');
const { hasLiveWs, delayMs } = require('../../waReliability');

function handlePollDeleted(remoteJid, pollId, context) {
  if (!pollId || !context) return;
  const { activePolls, messageStore, latestPollIdByChat, persistPolls } = context;
  let changed = false;

  let chatId = remoteJid;
  if (activePolls.has(pollId)) {
    const pollState = activePolls.get(pollId);
    if (!chatId) chatId = pollState.remoteJid;
    const pollName = pollState.name || 'Match Poll';
    console.log(`[poll] Tracked poll ${pollId} ("${pollName}") was deleted in WhatsApp chat ${chatId}. Removing from active polls.`);
    activePolls.delete(pollId);
    changed = true;
  }

  if (messageStore) {
    for (const key of messageStore.keys()) {
      if (key.endsWith(`:${pollId}`)) {
        messageStore.delete(key);
        changed = true;
      }
    }
  }

  if (chatId && latestPollIdByChat && latestPollIdByChat.get(chatId) === pollId) {
    latestPollIdByChat.delete(chatId);
    for (const [id, state] of [...activePolls.entries()].reverse()) {
      if (state.remoteJid === chatId && (state.status === 'active' || state.status === 'filled')) {
        latestPollIdByChat.set(chatId, id);
        break;
      }
    }
    changed = true;
  } else if (latestPollIdByChat) {
    for (const [cId, id] of latestPollIdByChat.entries()) {
      if (id === pollId) {
        latestPollIdByChat.delete(cId);
        for (const [otherId, state] of [...activePolls.entries()].reverse()) {
          if (state.remoteJid === cId && (state.status === 'active' || state.status === 'filled')) {
            latestPollIdByChat.set(cId, otherId);
            break;
          }
        }
        changed = true;
      }
    }
  }

  if (changed) {
    persistPolls();
  }
}

function handlePollSendFailed(remoteJid, pollId, context, { errorParams = [] } = {}) {
  if (!pollId || !context) return false;
  const { activePolls, recurringPolls, persistPolls } = context;
  const pollState = activePolls?.get(pollId);
  if (!pollState) return false;

  const targetChat = remoteJid || pollState.remoteJid;
  const errDesc = Array.isArray(errorParams) && errorParams.length > 0 ? errorParams.join(', ') : 'unknown';
  console.error(`[poll] WhatsApp reported send failure (WAMessageStatus.ERROR, params: [${errDesc}]) for poll ${pollId} ("${pollState.name || pollState.when}") in ${targetChat}. Rolling back.`);

  let rolledBackSchedule = false;
  const schedId = pollState.scheduleId || pollState.recurringScheduleId;
  if (schedId && recurringPolls && typeof recurringPolls.get === 'function') {
    const sched = recurringPolls.get(schedId);
    if (sched) {
      const createdMs = pollState.createdAt ? new Date(pollState.createdAt).getTime() : NaN;
      const isRecent = !Number.isNaN(createdMs) && (Date.now() - createdMs) <= 30 * 60 * 1000;
      if (isRecent) {
        const dateKeysToRevert = new Set();
        if (pollState.targetMatchDateKey) {
          dateKeysToRevert.add(pollState.targetMatchDateKey);
        }
        const addMdyAsKey = (mdyStr) => {
          const m = String(mdyStr || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
          if (m) {
            dateKeysToRevert.add(`${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`);
          }
        };
        if (pollState.targetDateMDY) addMdyAsKey(pollState.targetDateMDY);
        if (Array.isArray(pollState.timeSlots)) {
          for (const slot of pollState.timeSlots) {
            if (slot?.targetDateMDY) addMdyAsKey(slot.targetDateMDY);
          }
        }
        if (sched.lastPostedMatchDate && (dateKeysToRevert.size === 0 || dateKeysToRevert.has(sched.lastPostedMatchDate))) {
          dateKeysToRevert.add(sched.lastPostedMatchDate);
        }

        if (Array.isArray(sched.postedMatchDates) && dateKeysToRevert.size > 0) {
          const beforeLen = sched.postedMatchDates.length;
          sched.postedMatchDates = sched.postedMatchDates.filter((d) => !dateKeysToRevert.has(d));
          if (sched.postedMatchDates.length !== beforeLen) {
            rolledBackSchedule = true;
          }
        }
        if (sched.lastPostedMatchDate && dateKeysToRevert.has(sched.lastPostedMatchDate)) {
          sched.lastPostedMatchDate = (Array.isArray(sched.postedMatchDates) && sched.postedMatchDates.length > 0)
            ? sched.postedMatchDates[sched.postedMatchDates.length - 1]
            : null;
          rolledBackSchedule = true;
        }
        if (sched.oneTime && sched.completed) {
          sched.enabled = true;
          sched.completed = false;
          rolledBackSchedule = true;
        }
        if (sched.advanceBookings && dateKeysToRevert.size > 0) {
          for (const dk of dateKeysToRevert) {
            if (sched.advanceBookings[dk] && sched.advanceBookings[dk].pollCreated) {
              sched.advanceBookings[dk].pollCreated = false;
              sched.advanceBookings[dk].completed = false;
              rolledBackSchedule = true;
            }
          }
        }
        if (rolledBackSchedule) {
          if (!sched.postErrorRollbacks) sched.postErrorRollbacks = {};
          for (const dk of dateKeysToRevert) {
            sched.postErrorRollbacks[dk] = (sched.postErrorRollbacks[dk] || 0) + 1;
          }
          console.log(`[recurring-poll] Rolled back posted state for schedule ${schedId} (dates: ${[...dateKeysToRevert].join(', ') || 'lastPosted'}) after send failure of poll ${pollId}.`);
        }
      }
    }
  }

  const siblingIds = Array.isArray(pollState.siblingPollIds) ? [...pollState.siblingPollIds] : [];
  handlePollDeleted(targetChat, pollId, context);
  for (const sibId of siblingIds) {
    if (sibId !== pollId && activePolls.has(sibId)) {
      handlePollDeleted(targetChat, sibId, context);
    }
  }

  if (rolledBackSchedule && persistPolls) {
    persistPolls();
  }
  return true;
}

async function cancelOrDeletePoll(sock, remoteJid, pollId, context, options = {}) {
  if (!pollId) return { releasedCourts: [] };
  const pollState = context?.activePolls?.get(pollId);
  const siblingIds = (pollState && Array.isArray(pollState.siblingPollIds)) ? [...pollState.siblingPollIds] : [];

  if (hasAnyPinnedMessage(pollState)) {
    const unpinRes = await unpinPollAndInfographics(sock, remoteJid || pollState?.remoteJid, pollId, pollState, { context });
    const postUnpinGap = context?.postUnpinGapMs ?? (hasLiveWs(sock) ? 500 : 0);
    if (unpinRes?.anyUnpinned && postUnpinGap > 0) {
      await delayMs(postUnpinGap);
    }
  }

  let releasedCourts = [];
  if (options.releaseCourts !== false && pollState) {
    const released = await releaseAllCourtsForPollState(sock, pollState, remoteJid, context);
    if (released && released.length > 0) {
      releasedCourts.push(...released);
    }
  }

  handlePollDeleted(remoteJid, pollId, context);
  await deletePollFromWhatsApp(sock, remoteJid, pollId);

  if (siblingIds.length > 0) {
    for (const sibId of siblingIds) {
      if (sibId !== pollId && context?.activePolls?.has(sibId)) {
        const sibState = context.activePolls.get(sibId);
        if (hasAnyPinnedMessage(sibState)) {
          const sibUnpinRes = await unpinPollAndInfographics(sock, remoteJid || sibState.remoteJid, sibId, sibState, { context });
          const postUnpinGap = context?.postUnpinGapMs ?? (hasLiveWs(sock) ? 500 : 0);
          if (sibUnpinRes?.anyUnpinned && postUnpinGap > 0) {
            await delayMs(postUnpinGap);
          }
        }
        if (options.releaseCourts !== false && sibState) {
          const sibReleased = await releaseAllCourtsForPollState(sock, sibState, remoteJid, context);
          if (sibReleased && sibReleased.length > 0) {
            releasedCourts.push(...sibReleased);
          }
        }
        handlePollDeleted(remoteJid, sibId, context);
        await deletePollFromWhatsApp(sock, remoteJid, sibId);
      }
    }
  }

  releasedCourts = [...new Set(releasedCourts)];
  return { releasedCourts };
}

async function handleDeleteAllPolls(sock, chatId, senderJid, context) {
  const { activePolls, latestPollIdByChat, persistPolls } = context;
  const isAdmin = await isUserAdmin(sock, chatId, senderJid);
  if (!isAdmin) {
    return '⚠️ Only group admins can cancel or delete all polls.';
  }

  const isAll = !chatId || !chatId.endsWith('@g.us');
  const matchingEntries = [...activePolls.entries()].filter(([, pollState]) => (
    isAll || !pollState?.remoteJid || pollState.remoteJid === chatId
  ));
  if (matchingEntries.length === 0) {
    return 'No polls on record to cancel.';
  }

  let deletedCount = 0;
  let allReleasedCourts = [];
  for (const [pollId, pollState] of matchingEntries) {
    if (!activePolls.has(pollId)) continue;
    const targetChat = pollState.remoteJid || chatId;
    try {
      const res = await cancelOrDeletePoll(sock, targetChat, pollId, context);
      if (res?.releasedCourts?.length) {
        allReleasedCourts.push(...res.releasedCourts);
      }
      const sibCount = Array.isArray(pollState?.siblingPollIds)
        ? pollState.siblingPollIds.filter((id) => id && id !== pollId && matchingEntries.some(([mId]) => mId === id)).length
        : 0;
      deletedCount += 1 + sibCount;
    } catch (err) {
      console.error(`[poll] Failed to cancel/delete poll ${pollId}:`, err.message);
    }
  }

  if (isAll) {
    activePolls.clear();
    if (latestPollIdByChat) latestPollIdByChat.clear();
  } else if (latestPollIdByChat && chatId) {
    latestPollIdByChat.delete(chatId);
  }
  if (persistPolls) persistPolls();

  console.log(`[poll] Admin cancelled and deleted ${deletedCount} poll(s) from storage and WhatsApp (${isAll ? 'all chats' : chatId}).`);
  let reply = `🗑️ Cancelled and deleted ${deletedCount} poll(s) from storage and WhatsApp.`;
  if (allReleasedCourts.length > 0) {
    reply += `\n🎾 Released court reservation(s): ${[...new Set(allReleasedCourts)].join(", ")}.`;
  }
  return reply;
}

async function handleClearAllPolls(sock, chatId, senderJid, context) {
  const { activePolls, latestPollIdByChat, persistPolls } = context;
  const isAdmin = await isUserAdmin(sock, chatId, senderJid);
  if (!isAdmin) {
    return '⚠️ Only group admins can clear all polls.';
  }

  const count = activePolls.size;
  if (count === 0) {
    return 'No polls on record to clear.';
  }

  activePolls.clear();
  latestPollIdByChat.clear();
  persistPolls();

  console.log(`[poll] Admin cleared all ${count} poll(s) from state (kept on WhatsApp).`);
  return `🧹 Cleared ${count} poll(s) from bot state (polls remain on WhatsApp).`;
}

function resolvePollClosingTime(pollState) {
  const defaultRes = {
    hour: courtsConfig.DEFAULT_COURT_CLOSING_HOUR ?? 22,
    minute: courtsConfig.DEFAULT_COURT_CLOSING_MINUTE ?? 0,
    display: '10:00 PM',
    isDefault: true
  };
  if (!pollState) {
    return typeof courtsConfig.getCourtClosingTime === 'function'
      ? courtsConfig.getCourtClosingTime()
      : defaultRes;
  }

  const explicitVenue = pollState.courtConfig || pollState.venue || pollState.court
    || (pollState.remoteJid && typeof groupsConfig.getCourtConfigName === 'function'
      ? groupsConfig.getCourtConfigName(pollState.remoteJid)
      : null);
  if (typeof courtsConfig.getCourtClosingTime === 'function') {
    return courtsConfig.getCourtClosingTime(explicitVenue);
  }
  return defaultRes;
}

function getSanJoseClosingTimeMs(timestampMs, closingTime = null) {
  const parts = pollTime.getSanJoseParts(new Date(timestampMs));
  const hour = closingTime && typeof closingTime.hour === 'number' ? closingTime.hour : 22;
  const minute = closingTime && typeof closingTime.minute === 'number' ? closingTime.minute : 0;
  if (hour === 24 && minute === 0) {
    const nextDayUtc = new Date(Date.UTC(parts.year, parts.month, parts.day + 1));
    return pollTime.createSanJoseDate(
      nextDayUtc.getUTCFullYear(),
      nextDayUtc.getUTCMonth(),
      nextDayUtc.getUTCDate(),
      0, 0, 0
    ).getTime();
  }
  return pollTime.createSanJoseDate(parts.year, parts.month, parts.day, hour, minute, 0).getTime();
}

function getEffectivePlayAtMs(pollState) {
  if (!pollState) return NaN;
  const effectivePlayAtStr = pollState.latestPlayAt || pollState.playAt;
  if (effectivePlayAtStr && effectivePlayAtStr !== 'unknown') {
    const ms = new Date(effectivePlayAtStr).getTime();
    if (!Number.isNaN(ms)) return ms;
  }
  if (pollState.type === 'multi_time' && Array.isArray(pollState.timeSlots) && pollState.timeSlots.length > 0) {
    let maxMs = NaN;
    for (const s of pollState.timeSlots) {
      const sMs = typeof s?.playAtMs === 'number' ? s.playAtMs : (s?.playAt ? new Date(s.playAt).getTime() : NaN);
      if (!Number.isNaN(sMs) && (Number.isNaN(maxMs) || sMs > maxMs)) {
        maxMs = sMs;
      }
    }
    if (!Number.isNaN(maxMs)) return maxMs;
  }
  return NaN;
}

function parseBookingEntryDurationMins(entry) {
  if (!entry || typeof entry !== 'object') return null;
  for (const rawNum of [entry.durationMins, entry.totalDurationMins]) {
    if (typeof rawNum === 'number' && Number.isFinite(rawNum) && rawNum > 0) {
      return Math.round(rawNum);
    }
  }
  if (entry.duration !== undefined && entry.duration !== null && entry.duration !== '') {
    if (typeof groupsConfig.parsePlayDuration === 'function') {
      const parsedPlay = groupsConfig.parsePlayDuration(entry.duration);
      if (typeof parsedPlay === 'number' && parsedPlay > 0) return parsedPlay;
    }
    if (typeof pollTime.parseBookingDuration === 'function') {
      const parsedBook = pollTime.parseBookingDuration(entry.duration);
      if (typeof parsedBook === 'number' && parsedBook > 0) return parsedBook;
    }
  }
  return null;
}

function resolvePlayCompletionDurationMins(pollState, slot = null) {
  const remoteJid = pollState?.remoteJid || null;
  const courtBookingEnabled = typeof groupsConfig.isCourtBookingEnabled === 'function'
    ? groupsConfig.isCourtBookingEnabled(remoteJid)
    : true;

  if (courtBookingEnabled) {
    const target = slot || pollState;
    const entries = [];
    for (const field of ['advanceBookedCourts', 'autoBookedCourts', 'manuallyBookedCourts', 'prebookedCourts']) {
      if (Array.isArray(target?.[field])) {
        entries.push(...target[field]);
      }
    }
    const entryDurations = entries
      .map(parseBookingEntryDurationMins)
      .filter((d) => typeof d === 'number' && d > 0);
    if (entryDurations.length > 0) {
      return Math.max(...entryDurations);
    }

    const explicitPollBookingDur = pollTime.normalizeBookingDuration(slot?.bookingDuration ?? pollState?.bookingDuration);
    if (typeof explicitPollBookingDur === 'number' && explicitPollBookingDur > 0) {
      return explicitPollBookingDur;
    }

    const groupDefaultBookingDur = typeof groupsConfig.getDefaultBookingDuration === 'function'
      ? groupsConfig.getDefaultBookingDuration(remoteJid)
      : 90;
    return (typeof groupDefaultBookingDur === 'number' && groupDefaultBookingDur > 0) ? groupDefaultBookingDur : 90;
  }

  // Court booking is disabled: use play duration directly without booking-duration quantization
  const explicitPlayDur = typeof groupsConfig.parsePlayDuration === 'function'
    ? groupsConfig.parsePlayDuration(slot?.playDuration ?? pollState?.playDuration)
    : null;
  if (typeof explicitPlayDur === 'number' && explicitPlayDur > 0) {
    return explicitPlayDur;
  }
  const groupPlayDur = typeof groupsConfig.getPlayDuration === 'function'
    ? groupsConfig.getPlayDuration(remoteJid)
    : 90;
  return (typeof groupPlayDur === 'number' && groupPlayDur > 0) ? groupPlayDur : 90;
}

function getPollUnpinAtMs(pollState, pollId, messageStore) {
  if (!pollState) return null;
  const closingTime = resolvePollClosingTime(pollState);

  if (pollState.unpinAtClosingTime) {
    const playAtMs = getEffectivePlayAtMs(pollState);
    if (!Number.isNaN(playAtMs)) {
      const closingMs = getSanJoseClosingTimeMs(playAtMs, closingTime);
      // Unpin at court closing time (default 10:00 PM PT) on the day play time passes (or at playAt itself if play time is >= closing time)
      return Math.max(playAtMs, closingMs);
    }
    const dayExpiryMs = getUntimedPollDayExpiryMs(pollState, pollId, messageStore);
    if (dayExpiryMs !== null) {
      // dayExpiryMs is 00:00 PT the next day, so (dayExpiryMs - 1) is the target play day
      return getSanJoseClosingTimeMs(dayExpiryMs - 1, closingTime);
    }
    return null;
  }

  // Default behavior: unpin when play is completed (start play + court booking duration or play duration)
  if (pollState.type === 'multi_time' && Array.isArray(pollState.timeSlots) && pollState.timeSlots.length > 0) {
    let maxEndMs = NaN;
    for (const s of pollState.timeSlots) {
      const sMs = typeof s?.playAtMs === 'number' ? s.playAtMs : (s?.playAt ? new Date(s.playAt).getTime() : NaN);
      if (!Number.isNaN(sMs)) {
        const durMins = resolvePlayCompletionDurationMins(pollState, s);
        const endMs = sMs + durMins * 60 * 1000;
        if (Number.isNaN(maxEndMs) || endMs > maxEndMs) {
          maxEndMs = endMs;
        }
      }
    }
    if (!Number.isNaN(maxEndMs)) return maxEndMs;
  }

  const playAtMs = getEffectivePlayAtMs(pollState);
  if (!Number.isNaN(playAtMs)) {
    const durMins = resolvePlayCompletionDurationMins(pollState, null);
    return playAtMs + durMins * 60 * 1000;
  }

  const dayExpiryMs = getUntimedPollDayExpiryMs(pollState, pollId, messageStore);
  if (dayExpiryMs !== null) {
    // Untimed manual poll has no start play time; keep fallback to closing time on target play day
    return getSanJoseClosingTimeMs(dayExpiryMs - 1, closingTime);
  }
  return null;
}

function shouldUnpinPollAt(pollState, pollId, messageStore, nowMs = Date.now()) {
  if (!pollState) return false;
  const unpinAtMs = getPollUnpinAtMs(pollState, pollId, messageStore);
  if (unpinAtMs !== null) {
    return nowMs >= unpinAtMs;
  }
  return pollState.status === 'expired';
}

async function unpinExpiredPolls(sock, context, nowMs = Date.now()) {
  if (!context || !(context.activePolls instanceof Map)) return [];
  const effectiveSock = sock || context.botSock || context.sock || null;
  if (!effectiveSock || typeof effectiveSock.sendMessage !== 'function') return [];

  const { activePolls, messageStore, persistPolls } = context;
  const unpinnedIds = [];
  let changed = false;

  for (const [pollId, pollState] of activePolls.entries()) {
    if (!hasAnyPinnedMessage(pollState)) continue;
    if (!shouldUnpinPollAt(pollState, pollId, messageStore, nowMs)) continue;

    const res = await unpinPollAndInfographics(effectiveSock, pollState.remoteJid, pollId, pollState, { context });
    if (res.changed) {
      changed = true;
    }
    if (res.anyUnpinned) {
      unpinnedIds.push(pollId);
      const reasonDesc = pollState.unpinAtClosingTime ? 'after court closing time on play day' : 'after play completed';
      const whatParts = [];
      if (res.pollUnpinned) whatParts.push('poll');
      if (res.infographicUnpinnedCount > 0) whatParts.push(res.infographicUnpinnedCount > 1 ? `${res.infographicUnpinnedCount} infographics` : 'infographic');
      console.log(`[poll] Unpinned ${whatParts.join(' & ')} for ${pollId} ("${pollState.name || pollState.when}") ${reasonDesc}.`);
    }
  }

  if (changed && persistPolls) {
    persistPolls();
  }
  return unpinnedIds;
}

function cleanupExpiredPolls(context, nowMs = Date.now()) {
  const { activePolls, messageStore, latestPollIdByChat, persistPolls } = context;
  const now = nowMs;
  const removed = [];
  let statusChanged = false;
  const cleanupSock = context?.botSock || context?.sock || null;
  const canUnpin = Boolean(cleanupSock && typeof cleanupSock.sendMessage === 'function');

  for (const [pollId, pollState] of activePolls.entries()) {
    if (pollState.type === "multi_time" && Array.isArray(pollState.timeSlots)) {
      for (const s of pollState.timeSlots) {
        if (s.playAt) {
          const spMs = new Date(s.playAt).getTime();
          if (!Number.isNaN(spMs) && now >= spMs && (s.status === "active" || s.status === "filled" || s.status === "stopped")) {
            s.status = "expired";
            statusChanged = true;
          }
        }
      }
    }
    const effectivePlayAtStr = pollState.latestPlayAt || pollState.playAt;
    const hasPlayAt = Boolean(effectivePlayAtStr && effectivePlayAtStr !== 'unknown');
    const playAtMs = hasPlayAt ? new Date(effectivePlayAtStr).getTime() : NaN;
    const isValidPlayAt = !Number.isNaN(playAtMs);

    const retentionDays = getPollStateRetentionDays(pollState.remoteJid);
    const graceMs = retentionDays * 24 * 60 * 60 * 1000;
    if (isValidPlayAt) {
      if (now >= playAtMs && (pollState.status === 'active' || pollState.status === 'filled' || pollState.status === 'stopped')) {
        pollState.status = 'expired';
        statusChanged = true;
        console.log(`[poll] Match play time passed for poll ${pollId} ("${pollState.name || pollState.when}"): status automatically set to expired.`);
      }

      if (hasAnyPinnedMessage(pollState) && canUnpin && shouldUnpinPollAt(pollState, pollId, messageStore, now)) {
        const keysToUnpin = collectPinnedMessageEntries(pollId, pollState).map((e) => e.keyOrId).filter(Boolean);
        pollState.pinned = false;
        if (pollState.infographicPinned) {
          pollState.infographicPinned = false;
          delete pollState.infographicMessageKey;
          delete pollState.infographicPinDuration;
        }
        if (Array.isArray(pollState.timeSlots)) {
          for (const slot of pollState.timeSlots) {
            if (slot && slot.infographicPinned) {
              slot.infographicPinned = false;
              delete slot.infographicMessageKey;
              delete slot.infographicPinDuration;
            }
          }
        }
        statusChanged = true;
        unpinMessageKeysSequentially(cleanupSock, pollState.remoteJid, keysToUnpin, {
          ackTimeoutMs: context?.ackTimeoutMs,
          postUnpinGapMs: context?.postUnpinGapMs
        }).catch(() => {});
        const reasonDesc = pollState.unpinAtClosingTime ? 'after court closing time on play day' : 'after play completed';
        console.log(`[poll] Unpinned poll ${pollId} ("${pollState.name || pollState.when}") ${reasonDesc}.`);
      }

      if (now > playAtMs + graceMs) {
        console.log(`[poll] Deleting old poll ${pollId} ("${pollState.name || pollState.when}"): playAt=${pollState.playAt}, now=${new Date(now).toISOString()} (exceeded ${retentionDays}-day retention)`);
        if (context?.recurringPolls && (pollState.scheduleId || pollState.recurringScheduleId)) {
          const schedId = pollState.scheduleId || pollState.recurringScheduleId;
          const sched = context.recurringPolls.get(schedId);
          const dateKey = pollState.targetDateKey || (pollState.playAt ? pollTime.getSanJoseDateKey(new Date(pollState.playAt)) : null);
          if (sched?.instanceSlotOverrides && dateKey && sched.instanceSlotOverrides[dateKey] !== undefined) {
            delete sched.instanceSlotOverrides[dateKey];
            if (Object.keys(sched.instanceSlotOverrides).length === 0) {
              delete sched.instanceSlotOverrides;
            }
            statusChanged = true;
            console.log(`[recurring-poll] Pruned instance slot override for ${dateKey} on schedule ${schedId} as poll ${pollId} exceeded ${retentionDays}-day retention.`);
          }
          if (sched?.instanceCourtSkips && dateKey && sched.instanceCourtSkips[dateKey] !== undefined) {
            delete sched.instanceCourtSkips[dateKey];
            if (Object.keys(sched.instanceCourtSkips).length === 0) {
              delete sched.instanceCourtSkips;
            }
            statusChanged = true;
            console.log(`[recurring-poll] Pruned instance court skips for ${dateKey} on schedule ${schedId} as poll ${pollId} exceeded ${retentionDays}-day retention.`);
          }
        }
        activePolls.delete(pollId);
        if (messageStore) {
          for (const key of messageStore.keys()) {
            if (key.endsWith(`:${pollId}`)) {
              messageStore.delete(key);
            }
          }
        }
        if (latestPollIdByChat) {
          for (const [chatId, latestId] of latestPollIdByChat.entries()) {
            if (latestId === pollId) latestPollIdByChat.delete(chatId);
          }
        }
        removed.push(pollId);
      }
    } else {
      const dayExpiryMs = getUntimedPollDayExpiryMs(pollState, pollId, messageStore);
      if (dayExpiryMs !== null && now >= dayExpiryMs && (pollState.status === 'active' || pollState.status === 'filled' || pollState.status === 'stopped')) {
        pollState.status = 'expired';
        statusChanged = true;
        console.log(`[poll] Target day passed for untimed manual poll ${pollId} ("${pollState.name || pollState.when}"): status automatically set to expired.`);
      }

      if (hasAnyPinnedMessage(pollState) && canUnpin && shouldUnpinPollAt(pollState, pollId, messageStore, now)) {
        const keysToUnpin = collectPinnedMessageEntries(pollId, pollState).map((e) => e.keyOrId).filter(Boolean);
        pollState.pinned = false;
        if (pollState.infographicPinned) {
          pollState.infographicPinned = false;
          delete pollState.infographicMessageKey;
          delete pollState.infographicPinDuration;
        }
        if (Array.isArray(pollState.timeSlots)) {
          for (const slot of pollState.timeSlots) {
            if (slot && slot.infographicPinned) {
              slot.infographicPinned = false;
              delete slot.infographicMessageKey;
              delete slot.infographicPinDuration;
            }
          }
        }
        statusChanged = true;
        unpinMessageKeysSequentially(cleanupSock, pollState.remoteJid, keysToUnpin, {
          ackTimeoutMs: context?.ackTimeoutMs,
          postUnpinGapMs: context?.postUnpinGapMs
        }).catch(() => {});
        console.log(`[poll] Unpinned untimed poll ${pollId} ("${pollState.name || pollState.when}") after court closing time on target day.`);
      }

      // If playAt time is null or unspecified, use the created date for the poll-state retention check
      const createdDateVal = pollState.createdDate || pollState.createdAt || pollState.created;
      if (createdDateVal) {
        const createdMs = new Date(createdDateVal).getTime();
        if (!Number.isNaN(createdMs) && now > createdMs + graceMs) {
          console.log(`[poll] Deleting old untimed poll ${pollId} ("${pollState.name || pollState.when}"): playAt is null, createdDate=${createdDateVal}, now=${new Date(now).toISOString()} (exceeded ${retentionDays}-day retention)`);
          if (context?.recurringPolls && (pollState.scheduleId || pollState.recurringScheduleId)) {
            const schedId = pollState.scheduleId || pollState.recurringScheduleId;
            const sched = context.recurringPolls.get(schedId);
            const dateKey = pollState.targetDateKey || (createdDateVal ? pollTime.getSanJoseDateKey(new Date(createdDateVal)) : null);
            if (sched?.instanceSlotOverrides && dateKey && sched.instanceSlotOverrides[dateKey] !== undefined) {
              delete sched.instanceSlotOverrides[dateKey];
              if (Object.keys(sched.instanceSlotOverrides).length === 0) {
                delete sched.instanceSlotOverrides;
              }
              statusChanged = true;
            }
            if (sched?.instanceCourtSkips && dateKey && sched.instanceCourtSkips[dateKey] !== undefined) {
              delete sched.instanceCourtSkips[dateKey];
              if (Object.keys(sched.instanceCourtSkips).length === 0) {
                delete sched.instanceCourtSkips;
              }
              statusChanged = true;
              console.log(`[recurring-poll] Pruned instance court skips for ${dateKey} on schedule ${schedId} as poll ${pollId} exceeded ${retentionDays}-day retention.`);
            }
          }
          activePolls.delete(pollId);
          if (messageStore) {
            for (const key of messageStore.keys()) {
              if (key.endsWith(`:${pollId}`)) {
                messageStore.delete(key);
              }
            }
          }
          if (latestPollIdByChat) {
            for (const [chatId, latestId] of latestPollIdByChat.entries()) {
              if (latestId === pollId) latestPollIdByChat.delete(chatId);
            }
          }
          removed.push(pollId);
        }
      }
    }
  }

  // Also prune extra/orphaned non-poll messages in messageStore past poll-state retention
  if (messageStore) {
    for (const [key, msg] of messageStore.entries()) {
      const isPollMsg = [...activePolls.keys()].some((pId) => key.endsWith(`:${pId}`));
      if (!isPollMsg) {
        let ts = msg?.messageTimestamp ?? msg?.timestamp;
        if (typeof ts === 'object' && ts !== null && typeof ts.low === 'number') ts = ts.low;
        const n = Number(ts);
        const tsMs = (Number.isFinite(n) && n > 0) ? (n < 1e11 ? n * 1000 : n) : null;
        if (tsMs) {
          const colonIdx = typeof key === 'string' ? key.indexOf(':') : -1;
          const msgChatId = colonIdx > 0 ? key.slice(0, colonIdx) : null;
          const msgCutoff = now - getPollStateRetentionMs(msgChatId);
          if (tsMs < msgCutoff) {
            messageStore.delete(key);
            statusChanged = true;
          }
        }
      }
    }
  }

  if (context?.recurringPolls && typeof recurringPollsModule?.pruneExpiredAdvanceBookings === 'function') {
    recurringPollsModule.pruneExpiredAdvanceBookings(context.recurringPolls, now, persistPolls);
  }

  if (removed.length > 0 || statusChanged) {
    if (persistPolls) persistPolls();
    if (removed.length > 0) {
      console.log(`[poll] Cleaned up ${removed.length} expired/completed poll(s) past retention window: ${removed.join(', ')}`);
    }
  }
  return removed;
}

function computeResumedPollStatus(pollState) {
  let newStatus = 'active';
  const isOptIn = pollState.type === 'opt_in' || pollState.options?.some((o) => /^yes$/i.test(o));

  if (!isOptIn) {
    if (pollState.isManual) {
      const totalOptionsCount = pollState.options ? pollState.options.filter((o) => !isNonSlotPollOption(o)).length : 0;
      const filledCount = pollState.voteBuffer ? pollState.voteBuffer.size : 0;
      if (totalOptionsCount > 0 && filledCount >= totalOptionsCount) {
        newStatus = 'filled';
      }
    } else {
      const slotOptionsLen = pollState.options ? pollState.options.filter((o) => !isNonSlotPollOption(o)).length : 0;
      const totalSpots = pollState.size || (slotOptionsLen || 4);
      const neededVotes = pollState.creator ? totalSpots - 1 : totalSpots;
      const filledVotes = pollState.voteBuffer ? pollState.voteBuffer.size : 0;
      if (neededVotes > 0 && filledVotes >= neededVotes) {
        newStatus = 'filled';
      }
    }
  }
  return newStatus;
}

async function handleStopPoll(sock, chatId, sender, senderJid, specificPollId = null, context) {
  const { activePolls, latestPollIdByChat, persistPolls } = context;
  let targetPollId = specificPollId || null;
  if (!targetPollId) {
    for (const [pollId, pollState] of [...activePolls.entries()].reverse()) {
      if (pollState.remoteJid === chatId && (pollState.status === 'active' || pollState.status === 'filled')) {
        targetPollId = pollId;
        break;
      }
    }
  }
  if (!targetPollId) {
    targetPollId = latestPollIdByChat.get(chatId);
  }
  if (!targetPollId || !activePolls.has(targetPollId)) {
    return 'No active poll to stop.';
  }

  const targetPollState = activePolls.get(targetPollId);
  if (targetPollState.status === 'stopped') {
    return `Poll "${targetPollState.name || targetPollState.when || targetPollId}" is already stopped.`;
  }
  if (targetPollState.status === 'cancelled') {
    return 'This poll was cancelled.';
  }

  const creatorObj = targetPollState.creator || targetPollState.createdBy;
  const isCreator = creatorObj ? isSameUser(creatorObj.jid, senderJid, creatorObj.name, sender) : false;
  const isAdmin = await isUserAdmin(sock, chatId, senderJid);

  if (!isCreator && !isAdmin) {
    return '⚠️ Only the poll creator or group admins can stop voting on this poll.';
  }

  targetPollState.status = 'stopped';
  if (targetPollState.parentPollId && activePolls && typeof activePolls.values === 'function') {
    for (const s of activePolls.values()) {
      if (s && s !== targetPollState && s.parentPollId === targetPollState.parentPollId && s.status !== 'cancelled' && s.status !== 'expired') {
        s.status = 'stopped';
      }
    }
  }
  persistPolls();

  const pollName = targetPollState.name || targetPollState.when || 'Match Poll';
  console.log(`[poll] Poll ${targetPollId} ("${pollName}") in ${chatId} status set to stopped by ${sender}`);
  return `🛑 Voting has been stopped for "${pollName}". Reminders and automatic court releases are halted, and status is set to stopped. You can generate matchups anytime with "!matchups".`;
}

async function handleResumePoll(sock, chatId, sender, senderJid, specificPollId = null, context) {
  const { activePolls, latestPollIdByChat, persistPolls } = context;
  let targetPollId = specificPollId || null;
  if (!targetPollId) {
    for (const [pollId, pollState] of [...activePolls.entries()].reverse()) {
      if (pollState.remoteJid === chatId && pollState.status === 'stopped') {
        targetPollId = pollId;
        break;
      }
    }
  }
  if (!targetPollId) {
    targetPollId = latestPollIdByChat.get(chatId);
  }
  if (!targetPollId || !activePolls.has(targetPollId)) {
    return 'No stopped poll to resume.';
  }

  const targetPollState = activePolls.get(targetPollId);
  if (targetPollState.status === 'active' || targetPollState.status === 'filled') {
    return `Poll "${targetPollState.name || targetPollState.when || targetPollId}" is already active.`;
  }
  if (targetPollState.status === 'resolved') {
    return `Poll "${targetPollState.name || targetPollState.when || targetPollId}" has already been resolved/drawn.`;
  }
  if (targetPollState.status === 'cancelled') {
    return 'This poll was cancelled and cannot be resumed.';
  }
  if (targetPollState.status === 'expired') {
    return `Poll "${targetPollState.name || targetPollState.when || targetPollId}" has expired (scheduled match play time has passed).`;
  }

  const creatorObj = targetPollState.creator || targetPollState.createdBy;
    const isCreator = creatorObj ? isSameUser(creatorObj.jid, senderJid, creatorObj.name, sender) : false;
  const isAdmin = await isUserAdmin(sock, chatId, senderJid);

  if (!isCreator && !isAdmin) {
    return '⚠️ Only the poll creator or group admins can resume voting on this poll.';
  }

  const newStatus = computeResumedPollStatus(targetPollState);
  targetPollState.status = newStatus;
  if (targetPollState.parentPollId && activePolls && typeof activePolls.values === 'function') {
    for (const s of activePolls.values()) {
      if (s && s !== targetPollState && s.parentPollId === targetPollState.parentPollId && s.status === 'stopped') {
        s.status = computeResumedPollStatus(s);
      }
    }
  }
  latestPollIdByChat.set(chatId, targetPollId);
  persistPolls();

  const pollName = targetPollState.name || targetPollState.when || 'Match Poll';
  const reminderNote = newStatus === 'filled' ? 'all spots are currently filled (waiting for matchup request)' : 'reminders and automatic court releases are active';
  console.log(`[poll] Poll ${targetPollId} ("${pollName}") in ${chatId} status resumed to ${newStatus} by ${sender}`);
  return `▶️ Voting has been resumed for "${pollName}". Status is now ${newStatus} and ${reminderNote}.`;
}

function findTargetPollToCancel(activePolls, targetChatId, senderJid, sender) {
  if (!activePolls || !targetChatId) return null;
  const chatPolls = [...activePolls.entries()]
    .filter(([_, pollState]) => pollState.remoteJid === targetChatId && (pollState.status === "active" || !pollState.status))
    .reverse();

  if (chatPolls.length === 0) return null;

  // 1. Look at active polls created by the user and pick the most recent one
  for (const [pollId, pollState] of chatPolls) {
    const creatorObj = pollState.creator || (!pollState.isAuto && !pollState.isRecurring && pollState.createdBy);
    if (creatorObj && isSameUser(creatorObj.jid, senderJid, creatorObj.name, sender)) {
      return pollId;
    }
  }

  // 2. If one is not available then look for the most recent active poll with no creator (such as a recurring poll instance)
  for (const [pollId, pollState] of chatPolls) {
    const hasNoCreator = !pollState.creator || pollState.isAuto || pollState.isRecurring || pollState.isAutoCreated;
    if (hasNoCreator) {
      return pollId;
    }
  }

  // 3. Fallback to the most recent active poll in the chat
  return chatPolls[0][0];
}

module.exports = {
  handlePollDeleted,
  handlePollSendFailed,
  cancelOrDeletePoll,
  handleDeleteAllPolls,
  handleClearAllPolls,
  cleanupExpiredPolls,
  resolvePlayCompletionDurationMins,
  getPollUnpinAtMs,
  shouldUnpinPollAt,
  unpinExpiredPolls,
  handleStopPoll,
  handleResumePoll,
  findTargetPollToCancel
};
