/**
 * Court Pre-Booking, On-Demand Booking, Release & Cancellation
 */

const { jidNormalizedUser } = require('@whiskeysockets/baileys');

const ratings = require('../../ratings');
const namesStore = require('../../names');
const { sendMessageAndRecord, isValidQuotedMessage } = require('../../botMessage');
const scvcc = require('../../scvcc');
const groupsConfig = require('../../groupsConfig');
const courtsConfig = require('../../courtsConfig');
const pollTime = require('../../pollTime');
const pairHistory = require('../../pairHistory');
const playerActivity = require('../../playerActivity');
const {
  generateMatchups,
  formatMatchups,
  summarizeSchedule
} = require('../../matchups');
const { sendMatchupsAnnouncement } = require('../../matchupsCard');
const { hasAnyPinnedMessage, unpinPollAndInfographics } = require('../../pollPinning');
const { normalizeCommandDashes } = require('../../textNormalize');
const { isUserAdmin, isSameUser, extractGroupFlag, getTargetGroupJid } = require('../groupCommands');
const courtCommands = require('../courtCommands');
const {
  sendBookingNotifications,
  POLL_COURT_STATUS_ICONS,
  formatCourtBookingTitleLine,
  formatCourtAvailableTitleLine,
  formatCourtTentativeTitleLine,
  formatPollCourtStatusLines,
  formatPollCourtStatusBlock,
  parsePollTitleCourtBlock,
  updatePollNameCourtStatuses
} = courtCommands;

const { getSanJoseParts, parseLookAround, getCandidateTimes, parseTimeString, matchTimeSlotsByQuery, parseBookingDuration, normalizeBookingDuration, formatScvccDuration } = pollTime;

const {
  storeKey,
  isCourtSkipped,
  nameFor,
  isNonSlotPollOption,
  isValidPlayerCount,
  resolveManualPollPlayers,
  resolveFixedPollRoster,
  resolveMultiTimePollRoster,
  getPollVoters,
  deletePollFromWhatsApp,
  shouldAutoGenerateLineupOnFill,
  findSpecificPoll,
  getPollScheduleId,
  formatMatchHeaderTime,
  isDayOrDateStr,
  checkAndNotifyInvalidSlotVotes,
  notifyPollFullIfNeeded,
  resolveContextNowMs,
  hasPollPlayStarted,
  buildQuotedPollMessage,
  hasExactManualLineupRoster
} = require('./roster');

async function cancelScvccReservationWithNotification(sock, chatId, reservationId, label, logContext = '') {
  if (!reservationId) return { success: false, skipped: true };
  const ctxSuffix = logContext ? ` ${logContext}` : '';
  const notifyFn = courtCommands.sendBookingNotifications || sendBookingNotifications;
  try {
    console.log(`[poll] Cancelling SCVCC reservation ${reservationId} for ${label}${ctxSuffix}`);
    const cancelRes = await scvcc.cancelCourtReservation(reservationId, chatId);
    if (cancelRes && cancelRes.success) {
      if (cancelRes.message && sock && chatId) {
        await notifyFn(sock, chatId, cancelRes.message);
      }
      return cancelRes;
    }
    const errDetail = cancelRes?.message || `SCVCC returned unsuccessful cancellation status for reservation ${reservationId}.`;
    console.error(`[poll] Failed to cancel SCVCC reservation ${reservationId} for ${label}${ctxSuffix}:`, errDetail);
    if (sock && chatId) {
      const failNotif = `⚠️ Failed to auto-cancel SCVCC reservation \`${reservationId}\` for ${label}${ctxSuffix}. Please cancel manually at SCVCC.`;
      await notifyFn(sock, chatId, failNotif);
    }
    return { success: false, message: errDetail };
  } catch (err) {
    console.error(`[poll] Failed to cancel SCVCC reservation ${reservationId} for ${label}${ctxSuffix}:`, err.message);
    if (sock && chatId) {
      const failNotif = `⚠️ Failed to auto-cancel SCVCC reservation \`${reservationId}\` for ${label}${ctxSuffix}. Please cancel manually at SCVCC.`;
      await notifyFn(sock, chatId, failNotif);
    }
    return { success: false, message: err.message };
  }
}

async function releaseAllCourtsForPollState(sock, pollState, remoteJid, context) {
  if (!pollState) return [];
  const pollChatId = pollState.remoteJid || remoteJid;
  const releasedCourts = [];
  const cancelledReservationIds = new Set();

  const cancelReservation = async (resId, label) => {
    if (!resId || cancelledReservationIds.has(resId)) return;
    cancelledReservationIds.add(resId);
    await cancelScvccReservationWithNotification(
      sock,
      pollChatId,
      resId,
      label,
      pollState.id ? `on poll ${pollState.id}` : ''
    );
  };

  // 1. Multi-time slots
  if (Array.isArray(pollState.timeSlots)) {
    for (const slot of pollState.timeSlots) {
      const slotCourts = Array.isArray(slot.prebookedCourts) ? [...slot.prebookedCourts] : [];
      const additional = [
        ...(Array.isArray(slot.autoBookedCourts) ? slot.autoBookedCourts : []),
        ...(Array.isArray(slot.advanceBookedCourts) ? slot.advanceBookedCourts : []),
        ...(Array.isArray(slot.manuallyBookedCourts) ? slot.manuallyBookedCourts : [])
      ];
      for (const addCourt of additional) {
        const addLabel = formatCourtLabel(typeof addCourt === "string" ? addCourt : addCourt?.court).toLowerCase();
        if (!slotCourts.some(sc => formatCourtLabel(typeof sc === "string" ? sc : sc?.court).toLowerCase() === addLabel)) {
          slotCourts.push(addCourt);
        }
      }

      for (const sc of slotCourts) {
        const rawC = typeof sc === "string" ? sc : sc?.court;
        const cLabel = rawC ? formatCourtLabel(rawC) : "Court";
        const displayLabel = `${cLabel} (${slot.timeDisplay || slot.label || "slot"})`;
        releasedCourts.push(displayLabel);

        let resId = sc?.reservationId || null;
        if (!resId && Array.isArray(slot.advanceBookedCourts)) {
          const adv = slot.advanceBookedCourts.find(b => b && formatCourtLabel(typeof b === "string" ? b : b.court).toLowerCase() === cLabel.toLowerCase());
          if (adv?.reservationId) resId = adv.reservationId;
        }
        if (!resId && Array.isArray(slot.autoBookedCourts)) {
          const ab = slot.autoBookedCourts.find(b => b && formatCourtLabel(typeof b === "string" ? b : b.court).toLowerCase() === cLabel.toLowerCase());
          if (ab?.reservationId) resId = ab.reservationId;
        }
        await cancelReservation(resId, displayLabel);
      }

      slot.prebookedCourts = [];
      slot.autoBookedCourts = [];
      slot.advanceBookedCourts = [];
      slot.manuallyBookedCourts = [];
      slot.size = 0;
      slot.slotLimit = 0;
      slot.status = "stopped";
    }
  }

  // 2. Single-time / top-level courts
  const prebooked = Array.isArray(pollState.prebookedCourts) ? [...pollState.prebookedCourts] : [];
  const autoBooked = Array.isArray(pollState.autoBookedCourts) ? [...pollState.autoBookedCourts] : [];
  const advanceBooked = Array.isArray(pollState.advanceBookedCourts) ? [...pollState.advanceBookedCourts] : [];
  const manuallyBooked = Array.isArray(pollState.manuallyBookedCourts) ? [...pollState.manuallyBookedCourts] : [];

  const allTopCourts = [...prebooked];
  for (const c of [...autoBooked, ...advanceBooked, ...manuallyBooked]) {
    const cLabel = formatCourtLabel(typeof c === "string" ? c : c?.court).toLowerCase();
    if (!allTopCourts.some(tc => formatCourtLabel(typeof tc === "string" ? tc : tc?.court).toLowerCase() === cLabel)) {
      allTopCourts.push(c);
    }
  }
  if (pollState.court) {
    const cLabel = formatCourtLabel(pollState.court).toLowerCase();
    if (!allTopCourts.some(tc => formatCourtLabel(typeof tc === "string" ? tc : tc?.court).toLowerCase() === cLabel)) {
      allTopCourts.push(pollState.court);
    }
  }

  for (const c of allTopCourts) {
    const rawCourt = typeof c === "string" ? c : c?.court;
    const courtLabel = rawCourt ? formatCourtLabel(rawCourt) : "Court";
    releasedCourts.push(courtLabel);

    let reservationId = c?.reservationId || null;
    if (!reservationId) {
      const adv = [...autoBooked, ...advanceBooked, ...manuallyBooked].find(
        (b) => b && formatCourtLabel(typeof b === "string" ? b : b.court).toLowerCase() === courtLabel.toLowerCase()
      );
      if (adv?.reservationId) reservationId = adv.reservationId;
    }
    await cancelReservation(reservationId, courtLabel);
  }

  pollState.size = 0;
  pollState.slotLimit = 0;
  pollState.status = "stopped";
  pollState.prebookedCourts = [];
  pollState.autoBookedCourts = [];
  pollState.advanceBookedCourts = [];
  pollState.manuallyBookedCourts = [];
  pollState.court = null;

  return [...new Set(releasedCourts)];
}

function parseReleaseCourtsArgs(raw) {
  if (!raw || !raw.trim()) {
    return { target: null, countOrAll: null, specificCourt: null };
  }
  let trimmed = normalizeCommandDashes(raw).trim();

  const keepSizeRegex = /(?:^|\s)(--(?:keep-size|keep-poll-size|no-resize|no-size-change|preserve-size))(?=\s|$)/ig;
  const keepSize = keepSizeRegex.test(trimmed);
  if (keepSize) {
    trimmed = trimmed.replace(keepSizeRegex, ' ').replace(/\s+/g, ' ').trim();
  }
  const finish = (res) => (keepSize ? { ...res, keepSize: true } : res);
  if (!trimmed) {
    return finish({ target: null, countOrAll: null, specificCourt: null });
  }

  // Check if whole string is "all"
  if (/^all$/i.test(trimmed)) {
    return finish({ target: null, countOrAll: 'all', specificCourt: null });
  }

  // Check if whole string is just a number (e.g. "1", "2")
  if (/^\d+$/.test(trimmed)) {
    return finish({ target: null, countOrAll: parseInt(trimmed, 10), specificCourt: null });
  }

  // Check if whole string is a court name (e.g. "Court 3", "ct 3", "c3")
  if (/^(?:court\s*\d+|ct\s*\d+|c\d+)$/i.test(trimmed)) {
    return finish({ target: null, countOrAll: 1, specificCourt: formatCourtLabel(trimmed) });
  }

  // Split by whitespace
  const parts = trimmed.split(/\s+/);

  // Check if last part is "all"
  if (/^all$/i.test(parts[parts.length - 1])) {
    const target = parts.slice(0, -1).join(' ').trim();
    return finish({ target: target || null, countOrAll: 'all', specificCourt: null });
  }

  // Check if first part is "all" (e.g. "all 7pm")
  if (/^all$/i.test(parts[0])) {
    const target = parts.slice(1).join(' ').trim();
    return finish({ target: target || null, countOrAll: 'all', specificCourt: null });
  }

  // Check if last parts are a court name (e.g. "7pm Court 3" or "rec_1 Court 2")
  if (parts.length >= 2) {
    const lastTwo = parts.slice(-2).join(' ');
    if (/^(?:court\s*\d+|ct\s*\d+|c\d+)$/i.test(lastTwo)) {
      const target = parts.slice(0, -2).join(' ').trim();
      return finish({ target: target || null, countOrAll: 1, specificCourt: formatCourtLabel(lastTwo) });
    }
    const lastOne = parts[parts.length - 1];
    if (/^(?:court\s*\d+|ct\s*\d+|c\d+)$/i.test(lastOne)) {
      const target = parts.slice(0, -1).join(' ').trim();
      return finish({ target: target || null, countOrAll: 1, specificCourt: formatCourtLabel(lastOne) });
    }
  }

  // Check if last part is a number (e.g. "7pm 1", "rec_1 2")
  if (/^\d+$/.test(parts[parts.length - 1])) {
    const count = parseInt(parts[parts.length - 1], 10);
    const target = parts.slice(0, -1).join(' ').trim();
    return finish({ target: target || null, countOrAll: count, specificCourt: null });
  }

  // Check if first part is a number (e.g. "1 7pm")
  if (/^\d+$/.test(parts[0])) {
    const count = parseInt(parts[0], 10);
    const target = parts.slice(1).join(' ').trim();
    return finish({ target: target || null, countOrAll: count, specificCourt: null });
  }

  // Otherwise, treat whole string as target poll
  return finish({ target: trimmed, countOrAll: null, specificCourt: null });
}

async function handleReleasePollCourts(
  sock,
  targetChatId,
  sender,
  senderJid,
  text,
  context,
  groupQueryChatId = null,
  originChatId = null,
  overrideOptions = null
) {
  const { activePolls, recurringPolls, latestPollIdByChat, persistPolls } = context || {};
  let target = null;
  let countOrAll = null;
  let specificCourt = null;
  let keepSize = false;

  if (overrideOptions && typeof overrideOptions === 'object') {
    target = overrideOptions.target || null;
    countOrAll = overrideOptions.countOrAll !== undefined ? overrideOptions.countOrAll : null;
    specificCourt = overrideOptions.specificCourt || null;
    keepSize = Boolean(overrideOptions.keepSize || overrideOptions.keep_size || overrideOptions.noResize || overrideOptions.no_resize || overrideOptions.preserveSize);
  } else if (text) {
    const cleanCmd = text.replace(/^!(?:releasecourts?|releasepollcourts?)\s*/i, '').trim();
    const { remainingText } = extractGroupFlag(cleanCmd);
    const parsed = parseReleaseCourtsArgs(remainingText);
    target = parsed.target;
    countOrAll = parsed.countOrAll;
    specificCourt = parsed.specificCourt;
    keepSize = Boolean(parsed.keepSize);
  }

  const effectiveChatId = groupQueryChatId || targetChatId;

  // If no count/all and no specific court was provided, show usage help
  if (countOrAll === null && !specificCourt) {
    return 'Please specify how many courts to release or "all":\n' +
      '• Usage: !releasecourt [pollId/time] <count/all>\n' +
      '• Examples: "!releasecourt 1", "!releasecourt all", "!releasecourt 7pm 1", "!releasecourt Court 3"';
  }

  let matchedPollId = null;
  let matchedPollState = null;

  if (target) {
    const restrictChatId = groupQueryChatId || (effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null);
    if (activePolls) {
      const tLower = target.toLowerCase().trim();
      const matchesChat = (state) => (!restrictChatId || state?.remoteJid === restrictChatId);

      // 1. Exact poll ID match
      for (const [id, state] of activePolls.entries()) {
        if (!matchesChat(state)) continue;
        if (id.toLowerCase() === tLower) {
          matchedPollId = id;
          matchedPollState = state;
          break;
        }
      }

      // 2. Match parentPollId (split-poll session)
      if (!matchedPollState) {
        const parentSiblings = [...activePolls.entries()]
          .filter(([, s]) => matchesChat(s) && s?.parentPollId && String(s.parentPollId).toLowerCase() === tLower)
          .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
        const activeSib = parentSiblings.find(([, s]) => s.status !== 'cancelled' && s.status !== 'expired') || parentSiblings[0];
        if (activeSib) {
          matchedPollId = activeSib[0];
          matchedPollState = activeSib[1];
        }
      }
    }

    // 3. Fallback to findSpecificPoll / substring match
    if (!matchedPollState) {
      const scopedMap = restrictChatId && activePolls
        ? new Map([...activePolls.entries()].filter(([, s]) => s?.remoteJid === restrictChatId))
        : activePolls;
      const found = findSpecificPoll(target, scopedMap, recurringPolls);
      if (found) {
        matchedPollId = found.pollId;
        matchedPollState = found.pollState;
      } else if (activePolls) {
        const tLower = target.toLowerCase().trim();
        for (const [id, state] of activePolls.entries()) {
          if (restrictChatId && state?.remoteJid !== restrictChatId) continue;
          const pName = (state.name || '').toLowerCase();
          const pWhen = (state.when || '').toLowerCase();
          if (pName.includes(tLower) || pWhen.includes(tLower) || (pWhen && tLower.includes(pWhen))) {
            matchedPollId = id;
            matchedPollState = state;
            break;
          }
          if (state.type === 'multi_time' && Array.isArray(state.timeSlots) && matchTimeSlotsByQuery(state.timeSlots, target).length > 0) {
            matchedPollId = id;
            matchedPollState = state;
            break;
          }
        }
      }
    }

    if (!matchedPollState) {
      return `⚠️ No active match poll found matching "${target}". Use "!activepolls" or "!pollstatus" to check active polls.`;
    }
  } else if (activePolls) {
    const chatPolls = [];
    const seenParents = new Set();
    for (const [id, state] of activePolls.entries()) {
      const matchesChat = effectiveChatId ? (state.remoteJid === effectiveChatId) : true;
      if (matchesChat && (state.status === 'active' || state.status === 'filled')) {
        if (state.parentPollId) {
          if (seenParents.has(state.parentPollId)) continue;
          seenParents.add(state.parentPollId);
        }
        chatPolls.push([id, state]);
      }
    }
    if (chatPolls.length === 1) {
      matchedPollId = chatPolls[0][0];
      matchedPollState = chatPolls[0][1];
    } else if (chatPolls.length > 1) {
      const descriptions = chatPolls
        .map(([id, state]) => `"${state.when || state.name || id}"`)
        .join(', ');
      const countExample = countOrAll || '1';
      return `Please specify which poll to release courts from: ${descriptions}. Example: "!releasecourt ${chatPolls[0][1].when || chatPolls[0][0]} ${countExample}"`;
    } else {
      const latestId = latestPollIdByChat?.get(effectiveChatId);
      if (latestId && activePolls.has(latestId)) {
        matchedPollId = latestId;
        matchedPollState = activePolls.get(latestId);
      }
    }
  }

  if (!matchedPollState) {
    return '⚠️ No active match poll found in this chat.';
  }

  // Group split-poll siblings sharing parentPollId so release updates all parts consistently
  let sessionEntries = [[matchedPollId, matchedPollState]];
  if (matchedPollState.parentPollId && activePolls && typeof activePolls.entries === 'function') {
    const siblings = [...activePolls.entries()]
      .filter(([, s]) => s && s.parentPollId === matchedPollState.parentPollId && s.status !== 'cancelled' && s.status !== 'expired')
      .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
    if (siblings.length > 0) {
      sessionEntries = siblings;
    }
  }
  const [primaryPollId, primaryPollState] = sessionEntries[0];

  // Permission check
  const schedId = getPollScheduleId(primaryPollState, recurringPolls);
  const sched = schedId && recurringPolls ? recurringPolls.get(schedId) : null;
  const isSchedCreator = sched?.creator ? isSameUser(sched.creator.jid, senderJid, sched.creator.name, sender) : false;
  const isPollCreator = sessionEntries.some(([, s]) => {
    const c = s?.creator || s?.createdBy || null;
    return c ? isSameUser(c.jid, senderJid, c.name, sender) : false;
  });
  const pollChatId = primaryPollState.remoteJid || effectiveChatId;
  const isAdmin = await isUserAdmin(sock, pollChatId, senderJid);

  if (!isSchedCreator && !isPollCreator && !isAdmin) {
    return '⚠️ Only the poll creator or group admins can release courts for this poll.';
  }

  if (sessionEntries.every(([, s]) => s.status === 'cancelled')) {
    return '⚠️ This poll has already been cancelled.';
  }
  if (sessionEntries.every(([, s]) => s.status === 'resolved')) {
    return '⚠️ Matchups have already been generated and recorded for this poll.';
  }

  const rawSizeForType = Number(primaryPollState.sessionTotalSize || primaryPollState.originalSize || primaryPollState.size || 0);
  const playersPerCourt = (primaryPollState.courtBookingType === 'singles' || rawSizeForType === 2) ? 2 : 4;
  const pollTitle = primaryPollState.when || primaryPollState.name || 'Match Poll';

  // Multi-time poll handling
  if (matchedPollState.type === 'multi_time' && Array.isArray(matchedPollState.timeSlots)) {
    let targetSlots = matchedPollState.timeSlots;
    if (target) {
      const matchedSlots = matchTimeSlotsByQuery(matchedPollState.timeSlots, target);
      if (matchedSlots.length > 0) {
        targetSlots = matchedSlots;
      }
    }

    const cancelledSlotCourts = [];
    const isAllMulti = (countOrAll === 'all');
    const numReleaseMulti = isAllMulti ? 999 : (parseInt(countOrAll, 10) || 1);

    for (const slot of targetSlots) {
      const slotCourts = Array.isArray(slot.prebookedCourts) ? slot.prebookedCourts : [];
      let slotNumToRelease = isAllMulti ? (slotCourts.length || Math.ceil((slot.size || 4) / playersPerCourt)) : numReleaseMulti;
      if (slotCourts.length > 0 && slotNumToRelease > slotCourts.length) {
        slotNumToRelease = slotCourts.length;
      }

      const toRelease = slotCourts.slice(-slotNumToRelease);
      for (const sc of toRelease) {
        const rawC = typeof sc === 'string' ? sc : sc?.court;
        const cLabel = rawC ? formatCourtLabel(rawC) : 'Court';
        cancelledSlotCourts.push(`${cLabel} (${slot.timeDisplay || slot.label})`);

        let resId = sc?.reservationId || null;
        if (!resId && Array.isArray(slot.advanceBookedCourts)) {
          const adv = slot.advanceBookedCourts.find(b => b && formatCourtLabel(b.court).toLowerCase() === cLabel.toLowerCase());
          if (adv?.reservationId) resId = adv.reservationId;
        }
        if (resId) {
          await cancelScvccReservationWithNotification(sock, pollChatId, resId, cLabel, `on poll ${matchedPollId}`);
        }

        if (Array.isArray(slot.prebookedCourts)) {
          slot.prebookedCourts = slot.prebookedCourts.filter(pb => formatCourtLabel(typeof pb === 'string' ? pb : pb.court).toLowerCase() !== cLabel.toLowerCase());
        }
        if (Array.isArray(slot.autoBookedCourts)) {
          slot.autoBookedCourts = slot.autoBookedCourts.filter(b => formatCourtLabel(b.court).toLowerCase() !== cLabel.toLowerCase());
          slot.advanceBookedCourts = slot.autoBookedCourts;
        } else if (Array.isArray(slot.advanceBookedCourts)) {
          slot.advanceBookedCourts = slot.advanceBookedCourts.filter(b => formatCourtLabel(b.court).toLowerCase() !== cLabel.toLowerCase());
        }
        if (Array.isArray(slot.manuallyBookedCourts)) {
          slot.manuallyBookedCourts = slot.manuallyBookedCourts.filter(b => formatCourtLabel(b.court).toLowerCase() !== cLabel.toLowerCase());
        }
        if (Array.isArray(slot.prebookedPlayers)) {
          slot.prebookedPlayers = slot.prebookedPlayers.filter(pb => formatCourtLabel(pb.court || '').toLowerCase() !== cLabel.toLowerCase());
        }
        if (!Array.isArray(slot.releasedCourts)) slot.releasedCourts = [];
        if (!slot.releasedCourts.some(rc => formatCourtLabel(typeof rc === 'string' ? rc : rc?.court).toLowerCase() === cLabel.toLowerCase())) {
          slot.releasedCourts.push({ court: cLabel, time: sc?.time || slot.timeDisplay || null, releasedAt: Date.now() });
        }
        const stillUsedInOtherSlot = matchedPollState.timeSlots.some(otherSlot =>
          otherSlot !== slot &&
          Array.isArray(otherSlot.prebookedCourts) &&
          otherSlot.prebookedCourts.some(pb => formatCourtLabel(typeof pb === 'string' ? pb : pb.court).toLowerCase() === cLabel.toLowerCase())
        );
        if (!stillUsedInOtherSlot) {
          if (Array.isArray(matchedPollState.prebookedCourts)) {
            matchedPollState.prebookedCourts = matchedPollState.prebookedCourts.filter(pb => formatCourtLabel(typeof pb === 'string' ? pb : pb.court).toLowerCase() !== cLabel.toLowerCase());
          }
          if (!Array.isArray(matchedPollState.releasedCourts)) matchedPollState.releasedCourts = [];
          if (!matchedPollState.releasedCourts.some(rc => formatCourtLabel(typeof rc === 'string' ? rc : rc?.court).toLowerCase() === cLabel.toLowerCase())) {
            matchedPollState.releasedCourts.push({ court: cLabel, time: sc?.time || slot.timeDisplay || null, releasedAt: Date.now() });
          }
          if (matchedPollState.name && typeof matchedPollState.name === 'string') {
            matchedPollState.name = updatePollNameCourtStatuses(matchedPollState.name, { release: { court: cLabel } });
          }
        }
      }

      if (!keepSize) {
        const newSlotSize = Math.max(0, (slot.size || 0) - slotNumToRelease * playersPerCourt);
        slot.size = newSlotSize;
        slot.slotLimit = newSlotSize;
        if (newSlotSize === 0) {
          slot.status = 'stopped';
        }
      }
    }

    if (keepSize) {
      if (isAllMulti) {
        for (const s of targetSlots) {
          s.prebookedCourts = [];
        }
        if (targetSlots.length === matchedPollState.timeSlots.length) {
          matchedPollState.prebookedCourts = [];
        }
      }
      if (persistPolls) persistPolls();
      const summaryLines = targetSlots.map(s => `• *${s.label}*: ${s.size} spots (Active, size preserved)`);
      const resultMsg = `🎾 *Released courts for multi-time poll *${pollTitle}* (poll size preserved):\n` +
        (cancelledSlotCourts.length ? `• Released: ${cancelledSlotCourts.join(', ')}\n` : '') +
        `• Slot capacities unchanged:\n${summaryLines.join('\n')}`;
      if (originChatId && originChatId !== pollChatId) {
        await sendMessageAndRecord(sock, pollChatId, { text: resultMsg });
      }
      return resultMsg;
    }

    const allSlotsStopped = matchedPollState.timeSlots.every(s => (s.size === 0 || s.status === 'stopped'));
    if (allSlotsStopped || isAllMulti) {
      matchedPollState.size = 0;
      matchedPollState.slotLimit = 0;
      matchedPollState.status = 'stopped';
      if (hasAnyPinnedMessage(matchedPollState)) {
        await unpinPollAndInfographics(sock, pollChatId, matchedPollId, matchedPollState, { context });
      }
      await deletePollFromWhatsApp(sock, pollChatId, matchedPollId);
      if (persistPolls) persistPolls();

      const notifMsg = `🛑 *All courts released* for multi-time poll *${pollTitle}*.\n• Voting has been stopped and the poll has been closed.`;
      if (originChatId && originChatId !== pollChatId) {
        await sendMessageAndRecord(sock, pollChatId, { text: notifMsg });
      }
      return notifMsg;
    }

    if (persistPolls) persistPolls();
    const summaryLines = targetSlots.map(s => `• *${s.label}*: ${s.size} spots (${s.size === 0 ? 'Stopped' : 'Active'})`);
    const resultMsg = `🎾 *Released courts for multi-time poll *${pollTitle}*:\n` +
      (cancelledSlotCourts.length ? `• Released: ${cancelledSlotCourts.join(', ')}\n` : '') +
      `• Updated slot capacities:\n${summaryLines.join('\n')}`;

    if (originChatId && originChatId !== pollChatId) {
      await sendMessageAndRecord(sock, pollChatId, { text: resultMsg });
    }
    return resultMsg;
  }

  // Standard (single-time or opt-in) poll handling
  const courtState = collectBookedCourtState(sessionEntries, primaryPollState.skippedCourts);
  const prebooked = Array.isArray(primaryPollState.prebookedCourts) && primaryPollState.prebookedCourts.length > 0
    ? [...primaryPollState.prebookedCourts]
    : [...courtState.existingPrebookedCourts];
  const autoBooked = Array.isArray(primaryPollState.autoBookedCourts) && primaryPollState.autoBookedCourts.length > 0
    ? [...primaryPollState.autoBookedCourts]
    : [...courtState.existingAdvanceBookedCourts];
  const advanceBooked = Array.isArray(primaryPollState.advanceBookedCourts) && primaryPollState.advanceBookedCourts.length > 0
    ? [...primaryPollState.advanceBookedCourts]
    : [...courtState.existingAdvanceBookedCourts];

  let currentCourtsCount = courtState.count || prebooked.length;
  const hasReleasedCourtsBefore = sessionEntries.some(([, s]) => Array.isArray(s?.releasedCourts) && s.releasedCourts.length > 0);
  if (currentCourtsCount === 0) {
    if (autoBooked.length > 0) currentCourtsCount = autoBooked.length;
    else if (advanceBooked.length > 0) currentCourtsCount = advanceBooked.length;
    else if (primaryPollState.court) currentCourtsCount = 1;
    else if (hasReleasedCourtsBefore) currentCourtsCount = 0;
    else if (primaryPollState.sessionTotalSize || primaryPollState.size) currentCourtsCount = Math.max(1, Math.ceil((primaryPollState.sessionTotalSize || primaryPollState.size) / playersPerCourt));
    else currentCourtsCount = 1;
  }

  if (currentCourtsCount === 0 || (sessionEntries.length === 1 && primaryPollState.size === 0) || (sessionEntries.length > 1 && primaryPollState.sessionTotalSize === 0)) {
    if (hasReleasedCourtsBefore && currentCourtsCount === 0) {
      return `ℹ️ Poll "${primaryPollState.when || primaryPollState.name || primaryPollId}" has no booked courts remaining.`;
    }
    return `ℹ️ Poll "${primaryPollState.when || primaryPollState.name || primaryPollId}" has no booked courts or spots remaining.`;
  }

  let isAll = false;
  let numToRelease = 1;
  let courtsToRelease = [];

  if (specificCourt) {
    const targetLabel = formatCourtLabel(specificCourt).toLowerCase();
    const pool = prebooked.length > 0 ? prebooked : (autoBooked.length > 0 ? autoBooked : advanceBooked);
    const match = pool.find((c) => formatCourtLabel(typeof c === 'string' ? c : c?.court).toLowerCase() === targetLabel);
    if (!match && primaryPollState.court && formatCourtLabel(primaryPollState.court).toLowerCase() === targetLabel) {
      courtsToRelease = [{ court: primaryPollState.court }];
    } else if (match) {
      courtsToRelease = [match];
    } else {
      courtsToRelease = [{ court: specificCourt }];
    }
    numToRelease = 1;
    if (currentCourtsCount <= 1) isAll = true;
  } else if (countOrAll === 'all') {
    isAll = true;
    numToRelease = currentCourtsCount;
    courtsToRelease = prebooked.length > 0 ? prebooked : (autoBooked.length > 0 ? autoBooked : advanceBooked);
  } else {
    const parsedCount = parseInt(countOrAll, 10);
    if (isNaN(parsedCount) || parsedCount <= 0) {
      return 'Please specify a valid number of courts to release or "all", e.g. "!releasecourt 1" or "!releasecourt all".';
    }
    numToRelease = parsedCount;
    if (numToRelease >= currentCourtsCount) {
      isAll = true;
      numToRelease = currentCourtsCount;
      courtsToRelease = prebooked.length > 0 ? prebooked : (autoBooked.length > 0 ? autoBooked : advanceBooked);
    } else {
      const pool = prebooked.length > 0 ? prebooked : (autoBooked.length > 0 ? autoBooked : advanceBooked);
      courtsToRelease = pool.slice(-numToRelease);
    }
  }

  const cancelledCourtLabels = [];
  for (const c of courtsToRelease) {
    const rawCourt = typeof c === 'string' ? c : c?.court;
    const courtLabel = rawCourt ? formatCourtLabel(rawCourt) : 'Court';
    cancelledCourtLabels.push(courtLabel);

    let reservationId = c?.reservationId || null;
    if (!reservationId) {
      const adv = [...autoBooked, ...advanceBooked].find(
        (b) => b && formatCourtLabel(b.court).toLowerCase() === courtLabel.toLowerCase()
      );
      if (adv?.reservationId) reservationId = adv.reservationId;
    }

    if (reservationId) {
      await cancelScvccReservationWithNotification(sock, pollChatId, reservationId, courtLabel, `on poll ${primaryPollId}`);
    }

    for (const [, s] of sessionEntries) {
      if (!s) continue;
      if (Array.isArray(s.prebookedCourts)) {
        s.prebookedCourts = s.prebookedCourts.filter(
          (pb) => formatCourtLabel(typeof pb === 'string' ? pb : pb.court).toLowerCase() !== courtLabel.toLowerCase()
        );
      }
      if (Array.isArray(s.autoBookedCourts)) {
        s.autoBookedCourts = s.autoBookedCourts.filter(
          (b) => formatCourtLabel(b.court).toLowerCase() !== courtLabel.toLowerCase()
        );
        s.advanceBookedCourts = s.autoBookedCourts;
      } else if (Array.isArray(s.advanceBookedCourts)) {
        s.advanceBookedCourts = s.advanceBookedCourts.filter(
          (b) => formatCourtLabel(b.court).toLowerCase() !== courtLabel.toLowerCase()
        );
      }
      if (Array.isArray(s.manuallyBookedCourts)) {
        s.manuallyBookedCourts = s.manuallyBookedCourts.filter(
          (b) => formatCourtLabel(b.court).toLowerCase() !== courtLabel.toLowerCase()
        );
      }
      if (Array.isArray(s.prebookedPlayers)) {
        s.prebookedPlayers = s.prebookedPlayers.filter(
          (pb) => formatCourtLabel(pb.court || '').toLowerCase() !== courtLabel.toLowerCase()
        );
      }
      if (s.court && formatCourtLabel(s.court).toLowerCase() === courtLabel.toLowerCase()) {
        s.court = null;
      }

      if (!Array.isArray(s.releasedCourts)) s.releasedCourts = [];
      if (!s.releasedCourts.some((rc) => formatCourtLabel(rc.court).toLowerCase() === courtLabel.toLowerCase())) {
        s.releasedCourts.push({
          court: courtLabel,
          time: c?.time || s.time || null,
          releasedAt: Date.now()
        });
      }

      if (s.name && typeof s.name === 'string') {
        s.name = updatePollNameCourtStatuses(s.name, {
          release: { court: courtLabel }
        });
      }
    }
  }

  const remainingCourtsCount = Math.max(0, currentCourtsCount - numToRelease);
  const currentTrackedSize = Number(
    sessionEntries.length > 1
      ? (primaryPollState.sessionTotalSize || primaryPollState.size || 0)
      : (primaryPollState.size ?? primaryPollState.slotLimit ?? 0)
  );
  const newSize = remainingCourtsCount * playersPerCourt;
  const effectiveSize = keepSize ? currentTrackedSize : newSize;

  if (!keepSize) {
    for (const [, s] of sessionEntries) {
      if (!s) continue;
      if (!s.originalSize) {
        s.originalSize = s.size;
      }
      if (sessionEntries.length > 1 && s.sessionTotalSize && !s.originalSessionTotalSize) {
        s.originalSessionTotalSize = s.sessionTotalSize;
      }
    }
  }

  const courtNamesStr = cancelledCourtLabels.length > 0 ? ` (*${cancelledCourtLabels.join(', ')}*)` : '';

  if (isAll || remainingCourtsCount === 0) {
    if (keepSize) {
      for (const [, s] of sessionEntries) {
        if (!s) continue;
        s.prebookedCourts = [];
        s.autoBookedCourts = [];
        s.advanceBookedCourts = [];
        s.manuallyBookedCourts = [];
        s.court = null;
      }

      if (persistPolls) persistPolls();

      const sizeInfo = effectiveSize > 0 ? ` Poll size remains *${effectiveSize} spots* and voting stays open.` : ' Voting stays open.';
      const groupMsg = `🎾 *All courts released*${courtNamesStr} for poll *${pollTitle}*.${sizeInfo}`;

      if (originChatId && originChatId !== pollChatId) {
        await sendMessageAndRecord(sock, pollChatId, { text: groupMsg });
      }

      return groupMsg;
    }

    const pollIdsToDelete = new Set(sessionEntries.map(([sId]) => sId));
    for (const [, s] of sessionEntries) {
      if (!s) continue;
      s.size = 0;
      s.slotLimit = 0;
      if (typeof s.sessionTotalSize === 'number') {
        s.sessionTotalSize = 0;
      }
      s.status = 'stopped';
      s.prebookedCourts = [];
      s.autoBookedCourts = [];
      s.advanceBookedCourts = [];
      s.manuallyBookedCourts = [];
      s.court = null;
      if (Array.isArray(s.siblingPollIds)) {
        for (const sibId of s.siblingPollIds) {
          pollIdsToDelete.add(sibId);
        }
      }
    }

    // Delete poll message from WhatsApp if bot created it
    for (const delId of pollIdsToDelete) {
      const delState = context?.activePolls?.get(delId);
      if (hasAnyPinnedMessage(delState)) {
        await unpinPollAndInfographics(sock, pollChatId, delId, delState, { context });
      }
      await deletePollFromWhatsApp(sock, pollChatId, delId);
    }

    if (persistPolls) persistPolls();

    const groupMsg = `🛑 *All courts released*${courtNamesStr} for poll *${pollTitle}*.\n• Voting has been stopped and the poll has been closed.`;

    if (originChatId && originChatId !== pollChatId) {
      await sendMessageAndRecord(sock, pollChatId, { text: groupMsg });
    }

    return groupMsg;
  }

  if (!keepSize) {
    if (sessionEntries.length > 1) {
      for (const [, s] of sessionEntries) {
        if (!s) continue;
        s.sessionTotalSize = newSize;
        if (s.name) {
          s.name = s.name.replace(/\(\d+\s*spots\b/i, `(${newSize} spots`);
        }
      }
    } else {
      primaryPollState.size = newSize;
      primaryPollState.slotLimit = newSize;
      if (primaryPollState.name) {
        primaryPollState.name = primaryPollState.name.replace(/\(\d+\s*spots\b/i, `(${newSize} spots`);
      }
    }
  }

  const mePn = jidNormalizedUser(sock?.user?.id || sock?.authState?.creds?.me?.id || '');

  let players = [];
  let excessPlayers = [];
  let isAllFilled = false;
  let filledCount = 0;

  if (sessionEntries.length > 1) {
    const combinedPlayers = [];
    const combinedKeys = new Set();
    for (const [pId, pState] of sessionEntries) {
      const { aggregated, interestedPlayers } = getPollVoters(pId, pState, mePn, context?.messageStore);
      let partPlayers = [];
      if (pState.type === 'opt_in' || pState.options?.some((o) => /^yes$/i.test(o))) {
        const yesOption = aggregated.find((o) => /^yes$/i.test(o.name.trim()));
        partPlayers = yesOption ? yesOption.voters.map(nameFor) : interestedPlayers;
      } else {
        const roster = resolveFixedPollRoster(pState, aggregated);
        partPlayers = (roster.allPlayers && roster.allPlayers.length > 0)
          ? roster.allPlayers
          : (interestedPlayers.length > 0
            ? interestedPlayers
            : ((Array.isArray(pState.lastPlayers) && (pState.status === 'filled' || pState.status === 'resolved')) ? pState.lastPlayers : []));
      }
      for (const p of partPlayers) {
        if (!p) continue;
        const key = ratings.keyFor(p) || String(p).toLowerCase().trim();
        if (!combinedKeys.has(key)) {
          combinedKeys.add(key);
          combinedPlayers.push(p);
        }
      }
    }
    players = effectiveSize > 0 ? combinedPlayers.slice(0, effectiveSize) : combinedPlayers;
    excessPlayers = effectiveSize > 0 ? combinedPlayers.slice(effectiveSize) : [];
    filledCount = players.length;
    isAllFilled = (effectiveSize > 0 && combinedPlayers.length >= effectiveSize);
  } else if (primaryPollState.type === 'opt_in' || primaryPollState.options?.some((o) => /^yes$/i.test(o))) {
    const { aggregated, interestedPlayers } = getPollVoters(primaryPollId, primaryPollState, mePn, context?.messageStore);
    const yesOption = aggregated.find((o) => /^yes$/i.test(o.name.trim()));
    const yesVoters = yesOption ? yesOption.voters.map(nameFor) : interestedPlayers;
    players = effectiveSize > 0 ? yesVoters.slice(0, effectiveSize) : yesVoters;
    excessPlayers = effectiveSize > 0 ? yesVoters.slice(effectiveSize) : [];
    filledCount = players.length;
    isAllFilled = (effectiveSize > 0 && yesVoters.length >= effectiveSize);
  } else {
    const { aggregated } = getPollVoters(primaryPollId, primaryPollState, mePn, context?.messageStore);
    const roster = resolveFixedPollRoster(primaryPollState, aggregated);
    players = roster.players;
    excessPlayers = roster.excessPlayers;
    filledCount = roster.filledCount;
    isAllFilled = roster.isAllFilled;
  }

  const wasFilledBeforeRelease = sessionEntries.every(([, s]) => !s || s.status === 'filled' || s.status === 'resolved');
  if (isAllFilled) {
    for (const [, s] of sessionEntries) {
      if (!s) continue;
      s.status = 'filled';
      s.lastPlayers = players;
    }
  } else {
    for (const [, s] of sessionEntries) {
      if (s && s.status === 'filled') {
        s.status = 'active';
        s.fullNotified = false;
      }
    }
  }

  let excessWarning = '';
  if (excessPlayers.length > 0) {
    primaryPollState.lastExcessSignature = excessPlayers.join('|');
    excessWarning = `\n⚠️ *Waitlist/Excess:* Votes from [${excessPlayers.join(', ')}] now exceed the ${keepSize ? 'current' : 'new'} ${effectiveSize}-spot limit and will not be considered.`;
  }

  let autoMatchupNote = '';
  if (isAllFilled && !primaryPollState.isManual && isValidPlayerCount(players.length) && shouldAutoGenerateLineupOnFill(primaryPollState)) {
    for (const [, s] of sessionEntries) {
      if (s) {
        s.status = 'resolved';
        s.fullNotified = true;
      }
    }
    if (persistPolls) persistPolls();
    setTimeout(async () => {
      try {
        await ratings.ensureRated(players, { chatId: pollChatId });
        const prebookedCourts = await getPrebookedCourtsForPoll(primaryPollState, pollChatId);
        const schedule = generateMatchups(players, { prebookedCourts, chatId: pollChatId, excludePollId: primaryPollId });
        const whenHeader = formatMatchHeaderTime(primaryPollState);
        await sendMatchupsAnnouncement(sock, pollChatId, schedule, {
          headerText: whenHeader,
          prebookedCourts,
          pollState: primaryPollState,
          sessionStates: sessionEntries.map(([, s]) => s).filter(Boolean),
          context,
          persistPolls
        });
        pairHistory.recordDraw(primaryPollId, schedule, Date.now(), pollChatId);
        const playAtMs = primaryPollState?.playAt ? new Date(primaryPollState.playAt).getTime() : Date.now();
        playerActivity.recordPlayed(players, playAtMs, pollChatId);
        const summary = summarizeSchedule(schedule);
        for (const [, s] of sessionEntries) {
          if (s) s.lastSchedule = summary;
        }
        if (persistPolls) persistPolls();
      } catch (err) {
        console.error('[poll] Auto matchups error after releasing court:', err);
      }
    }, 500);
    autoMatchupNote = '\n🎉 Poll is now filled! Auto-generating matchups...';
  } else if (isAllFilled && (!wasFilledBeforeRelease || !sessionEntries.some(([, s]) => s && s.fullNotified))) {
    await notifyPollFullIfNeeded(sock, primaryPollId, primaryPollState, {
      players,
      totalSpots: effectiveSize || players.length,
      sessionEntries,
      context
    });
  }

  if (persistPolls) persistPolls();

  const statusNote = isAllFilled
    ? '*FILLED*'
    : (effectiveSize > 0 ? `${Math.max(0, effectiveSize - filledCount)} spot(s) remaining` : `${filledCount} player(s) voted`);
  const sizeLine = keepSize
    ? (effectiveSize > 0 ? `• Poll size preserved at *${effectiveSize} spots* (${remainingCourtsCount} booked court(s) remaining).` : `• Poll size preserved (${remainingCourtsCount} booked court(s) remaining).`)
    : `• Poll size updated to *${newSize} spots* (${remainingCourtsCount} court(s)).`;
  const resultMsg = `🎾 *Released ${numToRelease} court(s)*${courtNamesStr} for poll *${pollTitle}*:\n` +
    `${sizeLine}\n` +
    `• Current status: ${statusNote}.${excessWarning}${autoMatchupNote}`;

  if (originChatId && originChatId !== pollChatId) {
    await sendMessageAndRecord(sock, pollChatId, { text: resultMsg });
  }

  return resultMsg;
}

function normalizeSpecificCourtArg(rawCourt) {
  if (!rawCourt) return null;
  const s = String(rawCourt).trim();
  const pbMatch = s.match(/^(?:pickleball\s*(?:ct|court)?|pb)\s*(\d+[ab]?)$/i);
  if (pbMatch) {
    const suffix = pbMatch[1].toUpperCase();
    return /[AB]$/.test(suffix) ? `Pickleball Ct ${suffix}` : `Pickleball ${suffix}`;
  }
  return formatCourtLabel(s);
}

function parseBookPollCourtsArgs(rawArgs, context = null) {
  if (!rawArgs || typeof rawArgs !== 'string') return null;
  let cleaned = normalizeCommandDashes(rawArgs).trim();
  if (!cleaned) return null;

  cleaned = cleaned.replace(/^!(?:bookcourt|reservecourt|book\s*court|reserve\s*court|book|reserve)\b\s*/i, '').trim();
  if (!cleaned) return null;

  cleaned = extractGroupFlag(cleaned).remainingText.trim();
  if (!cleaned) return null;

  let explicitPollFlag = false;
  let explicitPollTarget = null;
  let afterPollFlag = cleaned;
  const quotedPollFlagMatch = cleaned.match(/^(?:--poll\s*=?\s*|poll\s*:\s*)(?:"([^"]+)"|'([^']+)'|“([^”]+)”)(.*)$/i);
  if (quotedPollFlagMatch) {
    explicitPollTarget = (quotedPollFlagMatch[1] || quotedPollFlagMatch[2] || quotedPollFlagMatch[3] || '').trim();
    afterPollFlag = (quotedPollFlagMatch[4] || '').trim();
    explicitPollFlag = true;
  } else {
    const pollFlagMatch = cleaned.match(/^(?:--poll\s*=?\s*|poll\s*:\s*|poll\s+)(.+)$/i);
    if (pollFlagMatch) {
      afterPollFlag = pollFlagMatch[1].trim();
      explicitPollFlag = true;
    }
  }

  // Extract explicit booking duration flags before scanning for direct-booking tokens
  let bookingDuration = null;
  const explicitBdRegex = /(?:^|\s)--(?:booking-?duration|court-?booking-?duration|court-?duration|duration)(?:\s*=\s*|\s+)(?:"([^"]+)"|'([^']+)'|(\d+\s*(?:hours?|hrs?|h)\s*(?:and\s+)?\d+\s*(?:minutes?|mins?|m)|\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m)?\b|(?:half\s+(?:an?\s+)?hour|one\s+hour|two\s+hours)\b))/i;
  const explicitBdMatch = afterPollFlag.match(explicitBdRegex);
  if (explicitBdMatch) {
    const rawVal = explicitBdMatch[1] || explicitBdMatch[2] || explicitBdMatch[3];
    const parsedBD = parseBookingDuration(rawVal);
    if (typeof parsedBD === 'number') {
      bookingDuration = parsedBD;
      afterPollFlag = afterPollFlag.replace(explicitBdMatch[0], ' ').replace(/\s+/g, ' ').trim();
    }
  }

  // Reject direct-booking syntax tokens so !bookcourt <time> ... stays untouched
  const textToScanForDirect = explicitPollFlag ? afterPollFlag : cleaned;
  if (/(?:\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b|\b\d{1,2}:\d{2}\b|\b(?:with|players?|for)\b|\b(?:singles|doubles)\b)/i.test(textToScanForDirect)) {
    return null;
  }
  if (!explicitPollTarget && !afterPollFlag) return null;

  // Extract natural booking duration shorthand (e.g. "60min", "1h", "1.5 hours") from poll booking command
  if (bookingDuration === null) {
    const naturalBdRegex = /(?:\b(\d+\s*(?:hours?|hrs?|h)\s*(?:and\s+)?\d+\s*(?:minutes?|mins?|m)|(?:30|60|90|120)\s*(?:minutes?|mins?|m)|(?:0\.5|1(?:\.0|\.5)?|2(?:\.0)?)\s*(?:hours?|hrs?|h)|(?:half\s+(?:an?\s+)?hour|one\s+hour|two\s+hours))\b)/i;
    const natMatch = afterPollFlag.match(naturalBdRegex);
    if (natMatch && natMatch[1]) {
      const parsedBD = parseBookingDuration(natMatch[1]);
      if (typeof parsedBD === 'number') {
        bookingDuration = parsedBD;
        afterPollFlag = afterPollFlag.replace(natMatch[0], ' ').replace(/\s+/g, ' ').trim();
      }
    }
  }

  if (!explicitPollTarget && !afterPollFlag) return null;

  const isKnownPollToken = (tok) => {
    if (!tok || !context) return false;
    const tLower = tok.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (!tLower) return false;
    if (context.activePolls && typeof context.activePolls.entries === 'function') {
      for (const [id, state] of context.activePolls.entries()) {
        if (!state) continue;
        if (id.toLowerCase() === tLower) return true;
        if (state.parentPollId && String(state.parentPollId).toLowerCase() === tLower) return true;
        if (state.scheduleId && String(state.scheduleId).toLowerCase() === tLower) return true;
        if (state.recurringScheduleId && String(state.recurringScheduleId).toLowerCase() === tLower) return true;
      }
    }
    if (context.recurringPolls && typeof context.recurringPolls.entries === 'function') {
      for (const [k, s] of context.recurringPolls.entries()) {
        if (k.toLowerCase() === tLower) return true;
        if (s?.id && String(s.id).toLowerCase() === tLower) return true;
        if (s?.scheduleId && String(s.scheduleId).toLowerCase() === tLower) return true;
      }
    }
    return false;
  };

  const looksLikePollId = (tok) => {
    const cleanTok = tok.replace(/^["']|["']$/g, '').trim();
    if (!cleanTok) return false;
    if (isDayOrDateStr(cleanTok) || /^-?\d+$/.test(cleanTok) || /^all$/i.test(cleanTok) || /^(?:pb|pickleball|tennis)$/i.test(cleanTok)) return false;
    if (isKnownPollToken(cleanTok)) return true;
    if (/^(?:mock_poll_|poll_|session_|rec_|sim_)/i.test(cleanTok)) return true;
    if (/^[A-F0-9]{10,}$/i.test(cleanTok)) return true;
    if (explicitPollFlag) return true;
    if (/^[A-Za-z0-9_-]{6,}$/.test(cleanTok) && /[A-Za-z]/.test(cleanTok) && /\d/.test(cleanTok)) return true;
    return false;
  };

  // Extract optional specific court (e.g. "Court 3", "ct 3", "c3", "pb 1")
  let specificCourt = null;
  let remainingAfterCourt = afterPollFlag;
  const courtTokenRegex = /(?:^|\s)((?:court\s*\d{1,2}|ct\s*\d{1,2}|c\d{1,2}|pickleball\s*(?:ct|court)?\s*\d{1,2}[ab]?|pb\s*\d{1,2}[ab]?))(?=\s|$)/i;
  const courtMatch = remainingAfterCourt.match(courtTokenRegex);
  if (courtMatch && !isKnownPollToken(courtMatch[1])) {
    specificCourt = normalizeSpecificCourtArg(courtMatch[1]);
    remainingAfterCourt = remainingAfterCourt.replace(courtMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  const stripQuotes = (s) => String(s || '').replace(/^["']|["']$/g, '').trim();
  const parts = remainingAfterCourt ? remainingAfterCourt.split(/\s+/).filter(Boolean) : [];
  const withCourt = (obj) => ({
    ...obj,
    ...(specificCourt ? { specificCourt } : {}),
    ...(bookingDuration !== null ? { bookingDuration } : {})
  });

  if (explicitPollTarget) {
    if (parts.length === 0) {
      return withCourt({
        target: explicitPollTarget,
        mode: specificCourt ? 'count' : 'votes',
        count: specificCourt ? 1 : null
      });
    }
    if (parts.length === 1) {
      const tok = stripQuotes(parts[0]);
      if (/^all$/i.test(tok)) {
        return withCourt({ target: explicitPollTarget, mode: 'all', count: null });
      }
      if (/^-?\d+$/.test(tok)) {
        return withCourt({ target: explicitPollTarget, mode: 'count', count: parseInt(tok, 10) });
      }
    }
    return null;
  }

  if (parts.length === 0) return null;

  if (parts.length === 1) {
    const tok = stripQuotes(parts[0]);
    if (/^all$/i.test(tok) || /^-?\d+$/.test(tok)) return null;
    if (looksLikePollId(tok)) {
      return withCourt({
        target: tok,
        mode: specificCourt ? 'count' : 'votes',
        count: specificCourt ? 1 : null
      });
    }
    return null;
  }

  if (parts.length === 2) {
    const [p0, p1] = parts.map(stripQuotes);
    if (/^all$/i.test(p1) && looksLikePollId(p0)) {
      return withCourt({ target: p0, mode: 'all', count: null });
    }
    if (/^all$/i.test(p0) && looksLikePollId(p1)) {
      return withCourt({ target: p1, mode: 'all', count: null });
    }
    if (/^-?\d+$/.test(p1) && looksLikePollId(p0)) {
      return withCourt({ target: p0, mode: 'count', count: parseInt(p1, 10) });
    }
    if (/^-?\d+$/.test(p0) && looksLikePollId(p1)) {
      return withCourt({ target: p1, mode: 'count', count: parseInt(p0, 10) });
    }
  }

  if (explicitPollFlag) {
    if (parts.length >= 2 && /^all$/i.test(parts[parts.length - 1])) {
      return withCourt({ target: stripQuotes(parts.slice(0, -1).join(' ')), mode: 'all', count: null });
    }
    if (parts.length >= 2 && /^-?\d+$/.test(parts[parts.length - 1])) {
      return withCourt({ target: stripQuotes(parts.slice(0, -1).join(' ')), mode: 'count', count: parseInt(parts[parts.length - 1], 10) });
    }
    return withCourt({
      target: stripQuotes(parts.join(' ')),
      mode: specificCourt ? 'count' : 'votes',
      count: specificCourt ? 1 : null
    });
  }

  return null;
}

function collectBookedCourtState(entries, skippedCourts = null) {
  const uniqueCourtKeys = new Set();
  const existingPrebookedCourts = [];
  const existingAdvanceBookedCourts = [];
  const seenPreKeys = new Set();
  const seenAdvKeys = new Set();

  const addCourtKey = (rawCourt) => {
    if (!rawCourt) return null;
    const label = formatCourtLabel(rawCourt);
    if (!label || isCourtSkipped(label, skippedCourts)) return null;
    const key = label.toLowerCase().trim();
    uniqueCourtKeys.add(key);
    return key;
  };

  for (const [, s] of entries) {
    if (!s) continue;
    if (Array.isArray(s.prebookedCourts)) {
      for (const pb of s.prebookedCourts) {
        const raw = typeof pb === 'string' ? pb : pb?.court;
        const key = addCourtKey(raw);
        if (key && !seenPreKeys.has(key)) {
          seenPreKeys.add(key);
          existingPrebookedCourts.push(typeof pb === 'string' ? { court: pb } : { ...pb });
        }
      }
    }
    for (const arr of [s.advanceBookedCourts, s.autoBookedCourts]) {
      if (!Array.isArray(arr)) continue;
      for (const b of arr) {
        const raw = typeof b === 'string' ? b : b?.court;
        const key = addCourtKey(raw);
        if (key && !seenAdvKeys.has(key)) {
          seenAdvKeys.add(key);
          existingAdvanceBookedCourts.push(typeof b === 'string' ? { court: b } : { ...b });
        }
        if (key && !seenPreKeys.has(key)) {
          seenPreKeys.add(key);
          existingPrebookedCourts.push({
            court: raw,
            player: b?.requester || (Array.isArray(b?.players) && b.players[0]) || 'Member',
            fullName: Array.isArray(b?.players) && b.players.length > 0 ? b.players.join(', ') : (b?.requester || 'Member'),
            time: b?.time || null,
            bookingType: 'auto'
          });
        }
      }
    }
    if (Array.isArray(s.manuallyBookedCourts)) {
      for (const mb of s.manuallyBookedCourts) {
        const raw = typeof mb === 'string' ? mb : mb?.court;
        const key = addCourtKey(raw);
        if (key && !seenPreKeys.has(key)) {
          seenPreKeys.add(key);
          existingPrebookedCourts.push(typeof mb === 'string' ? { court: mb } : { ...mb });
        }
      }
    }
    if (s.court) {
      const key = addCourtKey(s.court);
      if (key && !seenPreKeys.has(key)) {
        seenPreKeys.add(key);
        existingPrebookedCourts.push({ court: s.court, player: s.creator?.name || s.createdBy || 'Member' });
      }
    }
  }

  return {
    count: uniqueCourtKeys.size,
    uniqueCourtKeys,
    existingPrebookedCourts,
    existingAdvanceBookedCourts
  };
}

function resolvePollQueryTime(pollState) {
  if (!pollState) return null;
  if (pollState.queryTime) return pollState.queryTime;
  if (pollState.playAt && pollState.playAt !== 'unknown') {
    const d = new Date(pollState.playAt);
    if (!Number.isNaN(d.getTime())) {
      const sjParts = getSanJoseParts(d);
      const h = sjParts.hour === 0 ? 12 : (sjParts.hour > 12 ? sjParts.hour - 12 : sjParts.hour);
      const m = String(sjParts.minute).padStart(2, '0');
      const ampm = sjParts.hour >= 12 ? 'pm' : 'am';
      return `${h}:${m}${ampm}`;
    }
  }
  for (const src of [pollState.time, pollState.timeWord, pollState.when, pollState.name]) {
    if (!src || typeof src !== 'string') continue;
    const m = src.match(/\b(\d{1,2}(?::\d{2})?\s*(?:am|pm))\b/i);
    if (m) return m[1];
  }
  return null;
}

function mergePollBookingState(sessionEntries, newlyBookedAdv, newlyBookedPre, closedTimes, pollStateUpdates = {}) {
  const { newSize, clearSlotLimit, isOptIn, currentVotes, playersPerCourt } = pollStateUpdates;
  for (const [, s] of sessionEntries) {
    if (!s) continue;
    if (!Array.isArray(s.prebookedCourts)) s.prebookedCourts = [];
    for (const pb of newlyBookedPre) {
      const pbLabel = formatCourtLabel(pb?.court).toLowerCase();
      if (!s.prebookedCourts.some((c) => formatCourtLabel(typeof c === 'string' ? c : c?.court).toLowerCase() === pbLabel)) {
        s.prebookedCourts.push({ ...pb, bookingType: 'auto' });
      }
    }

    if (!Array.isArray(s.autoBookedCourts)) s.autoBookedCourts = [];
    if (!Array.isArray(s.advanceBookedCourts)) s.advanceBookedCourts = s.autoBookedCourts;
    for (const adv of newlyBookedAdv) {
      const advLabel = formatCourtLabel(adv?.court).toLowerCase();
      const entry = { ...adv, bookedAt: adv.bookedAt || new Date().toISOString(), bookedSource: 'manual_poll_book' };
      if (!s.autoBookedCourts.some((c) => formatCourtLabel(c?.court).toLowerCase() === advLabel)) {
        s.autoBookedCourts.push(entry);
      }
      if (s.advanceBookedCourts !== s.autoBookedCourts && !s.advanceBookedCourts.some((c) => formatCourtLabel(c?.court).toLowerCase() === advLabel)) {
        s.advanceBookedCourts.push(entry);
      }
    }

    const newlyBookedLabels = new Set(newlyBookedPre.map((pb) => formatCourtLabel(pb?.court).toLowerCase()));
    if (Array.isArray(s.releasedCourts)) {
      s.releasedCourts = s.releasedCourts.filter((c) => !newlyBookedLabels.has(formatCourtLabel(typeof c === 'string' ? c : c?.court).toLowerCase()));
    }
    if (Array.isArray(s.unbookedCourts)) {
      s.unbookedCourts = s.unbookedCourts.filter((c) => !newlyBookedLabels.has(formatCourtLabel(typeof c === 'string' ? c : c?.court).toLowerCase()));
    }
    if (Array.isArray(s.tentativeCourts)) {
      s.tentativeCourts = s.tentativeCourts.filter((c) => !newlyBookedLabels.has(formatCourtLabel(typeof c === 'string' ? c : c?.court).toLowerCase()));
    }
    if (Array.isArray(closedTimes) && closedTimes.length > 0) {
      s.closedTimes = closedTimes;
    }

    const updatedBookedCount = collectBookedCourtState([['s', s]], s.skippedCourts).count;
    const updatedCap = updatedBookedCount * playersPerCourt;

    if (clearSlotLimit && typeof s.slotLimit === 'number' && s.slotLimit < updatedCap) {
      delete s.slotLimit;
      s.invalidSlotVotesNotified = [];
    }

    if (!isOptIn) {
      if (sessionEntries.length > 1) {
        if (!s.originalSize && s.size) s.originalSize = s.size;
        if (typeof s.sessionTotalSize === 'number' && s.sessionTotalSize < newSize) {
          s.sessionTotalSize = newSize;
        }
      } else if (typeof s.size === 'number' && s.size < newSize) {
        s.size = newSize;
      }

      if (s.name && typeof s.name === 'string') {
        for (const pb of newlyBookedPre) {
          const label = formatCourtLabel(pb?.court);
          s.name = updatePollNameCourtStatuses(s.name, {
            book: { court: label, time: pb?.time, baseTime: s.queryTime }
          });
        }
        if (sessionEntries.length === 1 && typeof s.size === 'number') {
          s.name = s.name.replace(/\(\d+\s*spots\b/i, `(${s.size} spots`);
        }
      }

      if (s.status === 'stopped') {
        s.status = 'active';
        s.fullNotified = false;
      } else if (s.status === 'filled' && updatedCap > currentVotes && sessionEntries.length === 1) {
        s.status = 'active';
        s.fullNotified = false;
      }
    } else {
      const isCappedOptIn = (typeof s.size === 'number' && s.size > 0) || (typeof s.slotLimit === 'number' && s.slotLimit > 0);
      if (s.name && typeof s.name === 'string') {
        for (const pb of newlyBookedPre) {
          const label = formatCourtLabel(pb?.court);
          s.name = updatePollNameCourtStatuses(s.name, {
            book: { court: label, time: pb?.time, baseTime: s.queryTime }
          });
        }
      }
      if (isCappedOptIn && typeof s.size === 'number' && s.size < newSize) {
        s.size = newSize;
        if (s.name && typeof s.name === 'string') {
          s.name = s.name.replace(/\(\d+\s*spots\b/i, `(${s.size} spots`);
        }
      }
      if (s.status === 'stopped') {
        s.status = 'active';
        s.fullNotified = false;
      } else if (s.status === 'filled' && updatedCap > currentVotes) {
        s.status = 'active';
        s.fullNotified = false;
      }
    }
  }
}

async function handleBookPollCourts(
  sock,
  targetChatId,
  sender,
  senderJid,
  text,
  context,
  groupQueryChatId = null,
  originChatId = null,
  overrideOptions = null
) {
  const { activePolls, recurringPolls, persistPolls, messageStore } = context || {};
  let target = null;
  let mode = 'votes';
  let count = null;
  let specificCourt = null;
  let bookingDurationOverride = null;

  if (overrideOptions && typeof overrideOptions === 'object') {
    target = overrideOptions.target || overrideOptions.pollId || overrideOptions.poll_id || null;
    const rawCourt = overrideOptions.specificCourt || overrideOptions.court || overrideOptions.targetCourt || null;
    specificCourt = rawCourt ? normalizeSpecificCourtArg(rawCourt) : null;
    if (overrideOptions.mode) {
      mode = overrideOptions.mode;
      count = overrideOptions.count !== undefined ? overrideOptions.count : null;
    } else if (
      overrideOptions.all === true ||
      overrideOptions.all === 'all' ||
      String(overrideOptions.count || '').toLowerCase() === 'all'
    ) {
      mode = 'all';
      count = null;
    } else if (overrideOptions.count !== undefined && overrideOptions.count !== null) {
      mode = 'count';
      count = parseInt(overrideOptions.count, 10);
    } else if (specificCourt) {
      mode = 'count';
      count = 1;
    } else {
      mode = 'votes';
      count = null;
    }
    const rawBD = overrideOptions.bookingDuration ?? overrideOptions.duration ?? overrideOptions.booking_duration ?? overrideOptions.courtDuration;
    if (rawBD !== undefined && rawBD !== null) {
      const parsedBD = parseBookingDuration(rawBD);
      if (typeof parsedBD === 'number') bookingDurationOverride = parsedBD;
    }
  } else if (text) {
    const parsed = parseBookPollCourtsArgs(text, context);
    if (parsed) {
      target = parsed.target;
      mode = parsed.mode;
      count = parsed.count;
      specificCourt = parsed.specificCourt ? normalizeSpecificCourtArg(parsed.specificCourt) : null;
      if (parsed.bookingDuration) bookingDurationOverride = parsed.bookingDuration;
    }
  }

  if (!target) {
    return '⚠️ Please specify a poll ID to book courts for, e.g. `!bookcourt <pollId>`, `!bookcourt <pollId> all`, or `!bookcourt <pollId> 2`.';
  }

  if (mode === 'count' && (!Number.isFinite(count) || count <= 0)) {
    return `⚠️ Please specify a positive number of courts to book (or "all"), e.g. \`!bookcourt ${target} 1\` or \`!bookcourt ${target} all\`.`;
  }

  const effectiveChatId = groupQueryChatId || targetChatId;
  const restrictChatId = groupQueryChatId || (effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null);

  let matchedPollId = null;
  let matchedPollState = null;

  if (activePolls && typeof activePolls.entries === 'function') {
    const tLower = String(target).replace(/^["']|["']$/g, '').trim().toLowerCase();
    const chatFilter = (state) => (!restrictChatId || state?.remoteJid === restrictChatId);

    // 1. Exact poll ID match
    for (const [id, state] of activePolls.entries()) {
      if (!chatFilter(state)) continue;
      if (id.toLowerCase() === tLower) {
        matchedPollId = id;
        matchedPollState = state;
        break;
      }
    }

    // 2. Match parentPollId (split-poll session)
    if (!matchedPollState) {
      const siblings = [...activePolls.entries()]
        .filter(([, s]) => chatFilter(s) && s?.parentPollId && String(s.parentPollId).toLowerCase() === tLower)
        .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
      const activeSibling = siblings.find(([, s]) => s.status !== 'cancelled' && s.status !== 'expired') || siblings[0];
      if (activeSibling) {
        matchedPollId = activeSibling[0];
        matchedPollState = activeSibling[1];
      }
    }

    // 3. Match scheduleId / recurringScheduleId
    if (!matchedPollState) {
      const schedMatches = [...activePolls.entries()].filter(([, s]) => {
        if (!chatFilter(s)) return false;
        const sid = getPollScheduleId(s, recurringPolls);
        return (sid && sid.toLowerCase() === tLower) ||
          (s.scheduleId && s.scheduleId.toLowerCase() === tLower) ||
          (s.recurringScheduleId && s.recurringScheduleId.toLowerCase() === tLower);
      });
      const activeSched = schedMatches.find(([, s]) => s.status !== 'cancelled' && s.status !== 'expired') || schedMatches[0];
      if (activeSched) {
        matchedPollId = activeSched[0];
        matchedPollState = activeSched[1];
      }
    }

    // 4. Fallback findSpecificPoll
    if (!matchedPollState) {
      const scopedMap = restrictChatId
        ? new Map([...activePolls.entries()].filter(([, s]) => s?.remoteJid === restrictChatId))
        : activePolls;
      const found = findSpecificPoll(target, scopedMap, recurringPolls);
      if (found) {
        matchedPollId = found.pollId;
        matchedPollState = found.pollState;
      }
    }
  }

  if (!matchedPollState) {
    return `⚠️ No poll found matching "${target}". Use \`!activepolls\` or \`!pollstatus\` to check active poll IDs.`;
  }

  let sessionEntries = [[matchedPollId, matchedPollState]];
  if (matchedPollState.parentPollId && activePolls && typeof activePolls.entries === 'function') {
    const siblings = [...activePolls.entries()]
      .filter(([, s]) => s && s.parentPollId === matchedPollState.parentPollId && s.status !== 'cancelled' && s.status !== 'expired')
      .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
    if (siblings.length > 0) {
      sessionEntries = siblings;
    }
  }

  const [primaryPollId, primaryPollState] = sessionEntries[0];
  const pollChatId = primaryPollState.remoteJid || effectiveChatId;
  const pollTitle = primaryPollState.when || primaryPollState.name || primaryPollId;

  if (primaryPollState.status === 'cancelled') {
    return '⚠️ This poll has already been cancelled.';
  }
  if (primaryPollState.status === 'expired') {
    return '⚠️ This poll has expired.';
  }

  // Permission check: poll creator, schedule creator, group admin, or superadmin
  const schedId = getPollScheduleId(primaryPollState, recurringPolls);
  const sched = schedId && recurringPolls ? recurringPolls.get(schedId) : null;
  const isSchedCreator = sched?.creator ? isSameUser(sched.creator.jid, senderJid, sched.creator.name, sender) : false;
  const isPollCreator = sessionEntries.some(([, s]) => {
    const creator = s?.creator || s?.createdBy || null;
    return creator ? isSameUser(creator.jid, senderJid, creator.name, sender) : false;
  });
  const isAdmin = await isUserAdmin(sock, pollChatId, senderJid);

  if (!isSchedCreator && !isPollCreator && !isAdmin) {
    return '⚠️ Only the poll creator or group admins can book courts for this poll.';
  }

  if (pollChatId && !groupsConfig.isCourtBookingEnabled(pollChatId)) {
    return '⚠️ Court booking is not enabled (or currently paused) for this group.';
  }

  const mePn = jidNormalizedUser(sock?.user?.id || sock?.authState?.creds?.me?.id || '');
  const rawSizeForType = Number(primaryPollState.sessionTotalSize || primaryPollState.originalSize || primaryPollState.size || 0);
  const playersPerCourt = (primaryPollState.courtBookingType === 'singles' || rawSizeForType === 2) ? 2 : 4;
  const targetDateMDY = primaryPollState.targetDateMDY || scvcc.resolveDateToMDY(primaryPollState.playAt || primaryPollState.when || 'today');
  const excludeJids = [senderJid, originChatId].filter(Boolean);

  const effectiveSkippedCourts = (specificCourt && Array.isArray(primaryPollState.skippedCourts))
    ? primaryPollState.skippedCourts.filter((sc) => normalizeSpecificCourtArg(sc).toLowerCase() !== specificCourt.toLowerCase())
    : (primaryPollState.skippedCourts || null);
  const specificCourtKey = specificCourt ? specificCourt.toLowerCase().trim() : null;

  const effectiveBookingDuration = bookingDurationOverride ||
    normalizeBookingDuration(primaryPollState.bookingDuration) ||
    normalizeBookingDuration(sched?.bookingDuration) ||
    groupsConfig.getDefaultBookingDuration(pollChatId) ||
    90;

  // Multi-time poll handling
  if (primaryPollState.type === 'multi_time' && Array.isArray(primaryPollState.timeSlots)) {
    const { aggregated } = getPollVoters(primaryPollId, primaryPollState, mePn, messageStore);
    const slotRosters = resolveMultiTimePollRoster(primaryPollState, aggregated);
    const activeSlots = slotRosters.filter((sr) => sr.slot && sr.slot.status !== 'stopped');
    if (activeSlots.length === 0) {
      return `⚠️ Multi-time poll *${pollTitle}* has no active time slots to book courts for.`;
    }

    const allBookedSummaries = [];
    let totalNewBooked = 0;
    let totalRequestedNew = 0;
    let specificAlreadyBookedCount = 0;
    let anyClubClosed = false;

    for (const sr of activeSlots) {
      const slot = sr.slot;
      const slotQueryTime = slot.queryTime || parseTimeString(slot.timeWord)?.formatted || slot.timeWord || parseTimeString(slot.timeDisplay)?.formatted || resolvePollQueryTime({ when: slot.label }) || resolvePollQueryTime(primaryPollState);
      if (!slotQueryTime) continue;

      const slotCourtState = collectBookedCourtState([['slot', slot]], primaryPollState.skippedCourts);
      const specificBookedInSlot = Boolean(specificCourtKey && slotCourtState.uniqueCourtKeys.has(specificCourtKey));
      if (specificBookedInSlot) {
        specificAlreadyBookedCount++;
      }
      const slotBooked = slotCourtState.count;
      const slotVotes = Math.max(sr.allPlayers?.length || 0, sr.filledCount || 0);
      const slotSize = (slot.size && slot.size > 0 ? slot.size : null) || slot.originalSize || slot.slotLimit || null;

      let slotAdditional = 0;
      if (mode === 'votes') {
        slotAdditional = slotVotes > 0 ? Math.max(0, Math.ceil(slotVotes / playersPerCourt) - slotBooked) : 0;
      } else if (mode === 'all') {
        slotAdditional = slotSize ? Math.max(0, Math.ceil(slotSize / playersPerCourt) - slotBooked) : 0;
      } else {
        if (specificBookedInSlot && count === 1) continue;
        slotAdditional = count;
      }

      if (slotAdditional <= 0) continue;
      totalRequestedNew += slotAdditional;
      const desiredSlotCourts = slotBooked + slotAdditional;

      const beforePre = slotCourtState.existingPrebookedCourts.length;
      const beforeAdv = slotCourtState.existingAdvanceBookedCourts.length;

      const slotSpecificCourt = (specificCourt && !specificBookedInSlot) ? specificCourt : null;
      const res = await preBookCourtsForMatch({
        sock,
        remoteJid: pollChatId,
        targetDateMDY,
        queryTime: slotQueryTime,
        court: slotSpecificCourt,
        targetCourt: slotSpecificCourt,
        strictCourt: Boolean(slotSpecificCourt),
        size: null,
        preBookCourts: desiredSlotCourts,
        maxCourts: desiredSlotCourts,
        playersPerCourt,
        bookingPlayers: primaryPollState.bookingPlayers || null,
        creatorName: primaryPollState.creator?.name || sender || 'Member',
        creatorJid: primaryPollState.creator?.jid || senderJid || null,
        existingAdvanceBookedCourts: slotCourtState.existingAdvanceBookedCourts,
        existingPrebookedCourts: slotCourtState.existingPrebookedCourts,
        isAdvanceBooking: true,
        minAvailableMinutes: effectiveBookingDuration,
        bookingDuration: effectiveBookingDuration,
        lookAround: primaryPollState.lookAround || groupsConfig.getGroupConfig(pollChatId)?.lookAround || null,
        skippedCourts: effectiveSkippedCourts,
        courtPreference: primaryPollState.courtPreference || null,
        bookingCourtPreference: primaryPollState.bookingCourtPreference || null,
        closedTimes: slot.closedTimes || primaryPollState.closedTimes || null,
        excludeJids
      });

      if (res?.clubClosed) anyClubClosed = true;
      const newPre = (res?.prebookedCourts || []).slice(beforePre).map((p) => ({ ...p, bookingType: 'auto' }));
      const newAdv = (res?.advanceBookedCourts || []).slice(beforeAdv);
      const bookedHere = newPre.length || newAdv.length;
      if (bookedHere > 0) {
        totalNewBooked += bookedHere;
        mergePollBookingState([['slot', slot]], newAdv, newPre, res.closedTimes, {
          newSize: (slotBooked + bookedHere) * playersPerCourt,
          clearSlotLimit: true,
          isOptIn: false,
          currentVotes: slotVotes,
          playersPerCourt
        });
        mergePollBookingState(sessionEntries, newAdv, newPre, res.closedTimes, {
          newSize: primaryPollState.size || 0,
          clearSlotLimit: false,
          isOptIn: true,
          currentVotes: slotVotes,
          playersPerCourt
        });
        for (let i = 0; i < newAdv.length; i++) {
          const b = newAdv[i];
          const label = formatCourtLabel(b.court || newPre[i]?.court || 'Court');
          const resNote = b.reservationId ? ` (Res #${b.reservationId})` : '';
          allBookedSummaries.push(`${label} for ${slot.label}${resNote}`);
        }
      }
    }

    if (totalRequestedNew === 0) {
      if (specificCourt && specificAlreadyBookedCount > 0) {
        return `ℹ️ *${specificCourt}* is already booked for multi-time poll *${pollTitle}*.`;
      }
      return `ℹ️ Multi-time poll *${pollTitle}* already has enough booked courts (${mode === 'votes' ? 'for current votes' : 'for configured slot sizes'}). No additional courts needed.`;
    }
    if (totalNewBooked === 0) {
      if (persistPolls) persistPolls();
      if (anyClubClosed) {
        return `🚫 Could not book additional courts for multi-time poll *${pollTitle}* (${targetDateMDY}): Club is closed.`;
      }
      if (specificCourt) {
        return `❌ Could not book *${specificCourt}* for multi-time poll *${pollTitle}* (${targetDateMDY}) — *${specificCourt}* is not available with at least ${effectiveBookingDuration} minutes open.`;
      }
      return `❌ Could not book any additional courts for multi-time poll *${pollTitle}* (${targetDateMDY}) — no available courts with at least ${effectiveBookingDuration} minutes open.`;
    }

    if (persistPolls) persistPolls();
    const partialNote = totalNewBooked < totalRequestedNew
      ? `\n⚠️ Requested *${totalRequestedNew}* additional court(s), booked *${totalNewBooked}* (no more available ${effectiveBookingDuration}-minute courts).`
      : '';
    const multiMsg = `🎾 *Booked ${totalNewBooked} additional court(s)* for multi-time poll *${pollTitle}*:\n• Courts booked: ${allBookedSummaries.join(', ')}${partialNote}`;
    if (originChatId && originChatId !== pollChatId) {
      await sendMessageAndRecord(sock, pollChatId, { text: multiMsg });
    }
    return multiMsg;
  }

  // Standard single-time or split-poll handling
  const queryTime = resolvePollQueryTime(primaryPollState);
  if (!queryTime) {
    return `⚠️ Could not determine the match time for poll *${pollTitle}* to check SCVCC court availability.`;
  }

  const courtState = collectBookedCourtState(sessionEntries, primaryPollState.skippedCourts);
  const currentBookedCourts = courtState.count;

  if (specificCourtKey && courtState.uniqueCourtKeys.has(specificCourtKey)) {
    return `ℹ️ *${specificCourt}* is already booked for poll *${pollTitle}*.`;
  }

  const isOptIn = primaryPollState.type === 'opt_in' || primaryPollState.options?.some((o) => /^yes$/i.test(String(o).trim()));

  // Calculate current votes across single poll or split-poll siblings
  let currentVotes = 0;
  if (sessionEntries.length > 1) {
    const uniqueVoterKeys = new Set();
    let voteBufferSum = 0;
    for (const [pId, pState] of sessionEntries) {
      const { aggregated, interestedPlayers } = getPollVoters(pId, pState, mePn, messageStore);
      voteBufferSum += pState.voteBuffer?.size || 0;
      let partPlayers = [];
      if (pState.type === 'opt_in' || pState.options?.some((o) => /^yes$/i.test(String(o).trim()))) {
        partPlayers = interestedPlayers;
      } else {
        const roster = resolveFixedPollRoster(pState, aggregated);
        partPlayers = (roster.allPlayers && roster.allPlayers.length > 0)
          ? roster.allPlayers
          : (interestedPlayers.length > 0
            ? interestedPlayers
            : ((Array.isArray(pState.lastPlayers) && (pState.status === 'filled' || pState.status === 'resolved')) ? pState.lastPlayers : []));
      }
      for (const p of partPlayers) {
        if (!p) continue;
        const key = ratings.keyFor(p) || String(p).toLowerCase().trim();
        if (key) uniqueVoterKeys.add(key);
      }
    }
    currentVotes = Math.max(uniqueVoterKeys.size, voteBufferSum);
  } else if (isOptIn) {
    const { interestedPlayers } = getPollVoters(primaryPollId, primaryPollState, mePn, messageStore);
    currentVotes = interestedPlayers.length;
  } else if (primaryPollState.isManual) {
    const { interestedPlayers } = getPollVoters(primaryPollId, primaryPollState, mePn, messageStore);
    const resolved = resolveManualPollPlayers(primaryPollState, interestedPlayers);
    currentVotes = resolved.players.length;
  } else {
    const { aggregated, interestedPlayers } = getPollVoters(primaryPollId, primaryPollState, mePn, messageStore);
    const roster = resolveFixedPollRoster(primaryPollState, aggregated);
    const fallbackLast = (Array.isArray(primaryPollState.lastPlayers) && (primaryPollState.status === 'filled' || primaryPollState.status === 'resolved'))
      ? primaryPollState.lastPlayers.length
      : 0;
    currentVotes = Math.max(roster.allPlayers?.length || 0, roster.filledCount || 0, interestedPlayers.length, fallbackLast);
  }

  // Determine target poll size
  let pollSize = null;
  if (sessionEntries.length > 1) {
    const sumSiblingSizes = sessionEntries.reduce((sum, [, s]) => {
      const slotOptsLen = Array.isArray(s.options) ? s.options.filter((o) => !isNonSlotPollOption(o)).length : 0;
      const sz = (s.size && s.size > 0 ? s.size : null) || s.originalSize || slotOptsLen;
      return sum + (sz || 0);
    }, 0);
    pollSize = primaryPollState.sessionTotalSize || sumSiblingSizes || primaryPollState.originalSize || null;
  } else if (!isOptIn) {
    const primarySlotOptsLen = Array.isArray(primaryPollState.options) ? primaryPollState.options.filter((o) => !isNonSlotPollOption(o)).length : 0;
    pollSize = (primaryPollState.size && primaryPollState.size > 0 ? primaryPollState.size : null) ||
      primaryPollState.originalSize ||
      (primarySlotOptsLen > 0 ? primarySlotOptsLen : null);
  } else {
    pollSize = (typeof primaryPollState.slotLimit === 'number' && primaryPollState.slotLimit > 0)
      ? primaryPollState.slotLimit
      : ((typeof primaryPollState.size === 'number' && primaryPollState.size > 0) ? primaryPollState.size : null);
  }

  let additionalCourtsNeeded = 0;
  let desiredTotalCourts = currentBookedCourts;

  if (mode === 'votes') {
    if (currentVotes === 0) {
      return `ℹ️ Poll *${pollTitle}* currently has 0 votes (${currentBookedCourts} court(s) booked). Specify \`all\` or a court count (e.g. \`!bookcourt ${target} 1\`) to book courts.`;
    }
    const neededForVotes = Math.ceil(currentVotes / playersPerCourt);
    additionalCourtsNeeded = Math.max(0, neededForVotes - currentBookedCourts);
    if (additionalCourtsNeeded <= 0) {
      const capSpots = currentBookedCourts * playersPerCourt;
      return `ℹ️ Poll *${pollTitle}* already has *${currentBookedCourts}* court(s) booked (${capSpots} player spots), which is enough for *${currentVotes}* current vote(s). No additional courts needed.`;
    }
    desiredTotalCourts = currentBookedCourts + additionalCourtsNeeded;
  } else if (mode === 'all') {
    if (pollSize && pollSize > 0) {
      const neededForSize = Math.ceil(pollSize / playersPerCourt);
      additionalCourtsNeeded = Math.max(0, neededForSize - currentBookedCourts);
      if (additionalCourtsNeeded <= 0) {
        return `ℹ️ Poll *${pollTitle}* already has *${currentBookedCourts}* court(s) booked, covering the full poll size of *${pollSize}* spots. No additional courts needed.`;
      }
      desiredTotalCourts = currentBookedCourts + additionalCourtsNeeded;
    } else if (primaryPollState.maxCourts && primaryPollState.maxCourts > 0) {
      additionalCourtsNeeded = Math.max(0, primaryPollState.maxCourts - currentBookedCourts);
      if (additionalCourtsNeeded <= 0) {
        return `ℹ️ Poll *${pollTitle}* already has *${currentBookedCourts}* court(s) booked (at maxCourts=${primaryPollState.maxCourts}). No additional courts needed.`;
      }
      desiredTotalCourts = currentBookedCourts + additionalCourtsNeeded;
    } else {
      return `⚠️ Opt-in poll *${pollTitle}* does not have a fixed poll size. Please specify the number of courts to book, e.g. \`!bookcourt ${target} 2\`.`;
    }
  } else {
    additionalCourtsNeeded = count;
    desiredTotalCourts = currentBookedCourts + additionalCourtsNeeded;
  }

  const beforePreCount = courtState.existingPrebookedCourts.length;
  const beforeAdvCount = courtState.existingAdvanceBookedCourts.length;

  const preBookResult = await preBookCourtsForMatch({
    sock,
    remoteJid: pollChatId,
    targetDateMDY,
    queryTime,
    court: specificCourt || null,
    targetCourt: specificCourt || null,
    strictCourt: Boolean(specificCourt),
    size: null,
    preBookCourts: desiredTotalCourts,
    maxCourts: desiredTotalCourts,
    playersPerCourt,
    bookingPlayers: primaryPollState.bookingPlayers || null,
    creatorName: primaryPollState.creator?.name || sender || 'Member',
    creatorJid: primaryPollState.creator?.jid || senderJid || null,
    existingAdvanceBookedCourts: courtState.existingAdvanceBookedCourts,
    existingPrebookedCourts: courtState.existingPrebookedCourts,
    isAdvanceBooking: true,
    minAvailableMinutes: effectiveBookingDuration,
    bookingDuration: effectiveBookingDuration,
    lookAround: primaryPollState.lookAround || groupsConfig.getGroupConfig(pollChatId)?.lookAround || null,
    skippedCourts: effectiveSkippedCourts,
    courtPreference: primaryPollState.courtPreference || null,
    bookingCourtPreference: primaryPollState.bookingCourtPreference || null,
    closedTimes: primaryPollState.closedTimes || null,
    excludeJids
  });

  const newlyBookedAdv = (preBookResult?.advanceBookedCourts || []).slice(beforeAdvCount);
  const newlyBookedPre = (preBookResult?.prebookedCourts || []).slice(beforePreCount).map((p) => ({ ...p, bookingType: 'auto' }));
  const newlyBookedCount = newlyBookedPre.length || newlyBookedAdv.length;

  if (newlyBookedCount === 0) {
    if (Array.isArray(preBookResult?.closedTimes) && preBookResult.closedTimes.length > 0) {
      for (const [, s] of sessionEntries) {
        if (s) s.closedTimes = preBookResult.closedTimes;
      }
      if (persistPolls) persistPolls();
    }
    if (preBookResult?.clubClosed) {
      return `🚫 Could not book additional courts for poll *${pollTitle}* (${targetDateMDY} at ${queryTime}): Club is closed${preBookResult.clubClosedTitle ? ` (${preBookResult.clubClosedTitle})` : ''}.`;
    }
    if (specificCourt) {
      return `❌ Could not book *${specificCourt}* for poll *${pollTitle}* (${targetDateMDY} at ${queryTime}) — *${specificCourt}* is not available with at least ${effectiveBookingDuration} minutes open.`;
    }
    return `❌ Could not book any additional courts for poll *${pollTitle}* (${targetDateMDY} at ${queryTime}) — no available courts with at least ${effectiveBookingDuration} minutes open.`;
  }

  const newTotalCourtsCount = currentBookedCourts + newlyBookedCount;
  const newTotalCapacity = newTotalCourtsCount * playersPerCourt;

  mergePollBookingState(sessionEntries, newlyBookedAdv, newlyBookedPre, preBookResult?.closedTimes, {
    newSize: newTotalCapacity,
    clearSlotLimit: true,
    isOptIn,
    currentVotes,
    playersPerCourt
  });

  if (persistPolls) persistPolls();

  const bookedDetails = [];
  const detailCount = Math.max(newlyBookedAdv.length, newlyBookedPre.length);
  for (let i = 0; i < detailCount; i++) {
    const adv = newlyBookedAdv[i] || {};
    const pre = newlyBookedPre[i] || {};
    const label = formatCourtLabel(adv.court || pre.court || 'Court');
    const t = adv.time || pre.time;
    const timeNote = t ? ` at ${t}` : '';
    const resNote = adv.reservationId ? ` (Res #${adv.reservationId})` : '';
    bookedDetails.push(`${label}${timeNote}${resNote}`);
  }

  const partialWarning = newlyBookedCount < additionalCourtsNeeded
    ? `\n⚠️ Requested *${additionalCourtsNeeded}* additional court(s), booked *${newlyBookedCount}* (no more available ${effectiveBookingDuration}-minute courts).`
    : '';

  const resultMsg =
    `🎾 *Booked ${newlyBookedCount} additional court(s)* for poll *${pollTitle}*:\n` +
    `• Courts booked: ${bookedDetails.join(', ')}\n` +
    `• Total courts for poll: *${newTotalCourtsCount}* (${newTotalCapacity} player spots).` +
    partialWarning;

  if (originChatId && originChatId !== pollChatId) {
    await sendMessageAndRecord(sock, pollChatId, { text: resultMsg });
  }

  return resultMsg;
}

async function getPrebookedCourtsForPoll(pollState, chatId = null) {
  if (!pollState) return [];
  const courts = [];

  if (Array.isArray(pollState.prebookedCourts)) {
    for (const c of pollState.prebookedCourts) {
      const courtName = typeof c === 'string' ? c : c?.court;
      if (courtName && !courtsConfig.isIgnoredCourt(courtName)) {
        courts.push(typeof c === 'string' ? { court: c } : c);
      }
    }
  }

  if (pollState.court && !courtsConfig.isIgnoredCourt(pollState.court)) {
    if (!courts.some((c) => (c.court || c).toLowerCase() === pollState.court.toLowerCase())) {
      courts.push({ court: pollState.court, player: pollState.createdBy || pollState.creator?.name || 'Member' });
    }
  }

  if (Array.isArray(pollState.prebookedPlayers)) {
    for (const pb of pollState.prebookedPlayers) {
      if (pb && pb.court && !courtsConfig.isIgnoredCourt(pb.court)) {
        courts.push({
          court: pb.court,
          player: pb.defaultPlayer || pb.name || pb.fullName
        });
      }
    }
  }

  if (pollState.name) {
    const iconLineRegex = /(?:^|\n)\s*✅\s+((?:Court|PB|Pickleball)\b[^\n]+)/gi;
    let im;
    while ((im = iconLineRegex.exec(pollState.name)) !== null) {
      const items = im[1].split(',').map((s) => s.trim()).filter(Boolean);
      for (const item of items) {
        const cm = item.match(/^(Court\s*\d+|PB\s*\d+|Pickleball\s*(?:Ct\s*)?\d+[AB]?)(?:\s*\(([^)\n]+)\))?/i);
        if (cm) {
          if (courtsConfig.isIgnoredCourt(cm[1])) continue;
          courts.push({ court: cm[1], player: 'Member', time: cm[2]?.trim() || null });
        }
      }
    }

    const bookingRegex = /(?:^|\n)\s*(Court\s*\d+|PB\s*\d+|Pickleball\s*\d+)(?:\s*\(([^)\n]+)\))?\s*-\s*(?:([^'\n]+?)(?:\'s)?\s*Booking|Booked)(?:\s*\(([^)\n]+)\))?/gi;
    let m;
    while ((m = bookingRegex.exec(pollState.name)) !== null) {
      if (courtsConfig.isIgnoredCourt(m[1])) continue;
      const courtName = m[1];
      const courtTime = m[2] || m[4] || null;
      courts.push({ court: courtName, player: m[3]?.trim() || 'Member', time: courtTime });
    }
  }

  const releasedCourtKeys = new Set();
  if (Array.isArray(pollState.releasedCourts)) {
    for (const rc of pollState.releasedCourts) {
      const rawRc = typeof rc === 'string' ? rc : rc?.court;
      if (!rawRc) continue;
      const normRc = formatCourtLabel(rawRc).toLowerCase().trim();
      const rawKey = String(rawRc).toLowerCase().trim();
      if (normRc) releasedCourtKeys.add(normRc);
      if (rawKey) releasedCourtKeys.add(rawKey);
    }
  }
  if (pollState.name) {
    const titleBlock = parsePollTitleCourtBlock(pollState.name);
    if (titleBlock?.categories) {
      for (const tok of [...(titleBlock.categories.released || []), ...(titleBlock.categories.cancelled || [])]) {
        const label = String(tok || '').replace(/\s*\([^)]+\)\s*$/, '').trim();
        if (!label) continue;
        releasedCourtKeys.add(formatCourtLabel(label).toLowerCase().trim());
        releasedCourtKeys.add(label.toLowerCase());
      }
    }
  }

  const unique = [];
  const seenCourts = new Set();
  for (const c of courts) {
    const rawCourt = typeof c === 'string' ? c : c?.court;
    if (!rawCourt) continue;
    const rawKey = String(rawCourt).trim().toLowerCase();
    const normKey = formatCourtLabel(rawCourt).toLowerCase().trim();
    if (
      courtsConfig.isIgnoredCourt(rawCourt) ||
      isCourtSkipped(rawCourt, pollState?.skippedCourts) ||
      releasedCourtKeys.has(normKey) ||
      releasedCourtKeys.has(rawKey)
    ) {
      continue;
    }
    const dedupKey = normKey || rawKey;
    if (dedupKey && !seenCourts.has(dedupKey)) {
      seenCourts.add(dedupKey);
      unique.push(typeof c === 'string' ? { court: c } : c);
    }
  }
  return unique;
}

const COURT_RELEASE_WARNING_LEAD_MS = 5 * 60 * 1000;
const PARTIAL_COURT_RELEASE_WARNING_LEAD_MS = 30 * 60 * 1000;
const MIN_MILESTONE_GAP_MS = 30 * 60 * 1000;
const MIN_SHORT_POLL_LEAD_MS = 10 * 60 * 1000;
const MIN_HARD_CUTOFF_MARGIN_MS = 10 * 60 * 1000;
const EVENING_RELEASE_START_HOUR = 17; // 5:00 PM San Jose time
const EVENING_RELEASE_SKIP_HOUR = 19; // 7:00 PM San Jose time (skip auto-cancel & alert for morning matches)
const EVENING_RELEASE_MIN_VOTING_WINDOW_MS = 6 * 60 * 60 * 1000; // 6-hour minimum voting window

function shiftSanJoseMs(year, month, day, deltaDays, hour, minute) {
  const utc = new Date(Date.UTC(year, month, day + deltaDays));
  return pollTime.createSanJoseDate(
    utc.getUTCFullYear(),
    utc.getUTCMonth(),
    utc.getUTCDate(),
    hour,
    minute,
    0
  ).getTime();
}

/**
 * Returns the active San Jose quiet-hours window `{ startMs, endMs }` containing `tsMs`, or `null`.
 */
function getQuietHoursWindowForMs(tsMs, qh) {
  if (!qh || !qh.enabled || !Number.isFinite(tsMs)) return null;
  const startMins = qh.startHour * 60 + qh.startMinute;
  const endMins = qh.endHour * 60 + qh.endMinute;
  if (startMins === endMins) return null;

  const p = getSanJoseParts(new Date(tsMs));
  const curMins = p.hour * 60 + p.minute;

  if (startMins > endMins) {
    if (curMins >= startMins) {
      return {
        startMs: shiftSanJoseMs(p.year, p.month, p.day, 0, qh.startHour, qh.startMinute),
        endMs: shiftSanJoseMs(p.year, p.month, p.day, 1, qh.endHour, qh.endMinute)
      };
    }
    if (curMins < endMins) {
      return {
        startMs: shiftSanJoseMs(p.year, p.month, p.day, -1, qh.startHour, qh.startMinute),
        endMs: shiftSanJoseMs(p.year, p.month, p.day, 0, qh.endHour, qh.endMinute)
      };
    }
    return null;
  }

  if (curMins >= startMins && curMins < endMins) {
    return {
      startMs: shiftSanJoseMs(p.year, p.month, p.day, 0, qh.startHour, qh.startMinute),
      endMs: shiftSanJoseMs(p.year, p.month, p.day, 0, qh.endHour, qh.endMinute)
    };
  }
  return null;
}

/**
 * Checks whether `checkpointMs` or its 5-min warning (`checkpointMs - 5m`) falls in quiet hours.
 */
function findQuietHoursCollision(checkpointMs, qh, warningLeadMs = COURT_RELEASE_WARNING_LEAD_MS) {
  return (
    getQuietHoursWindowForMs(checkpointMs, qh) ||
    getQuietHoursWindowForMs(checkpointMs - warningLeadMs, qh)
  );
}

function resolveEffectiveCutoffConfig(pollState, chatId, options = {}) {
  const parseOptNum = (v) => {
    if (v === undefined || v === null || v === '') return null;
    if (v === false) return 0;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  let groupCfg = null;
  try {
    if (chatId && typeof groupsConfig.getGroupConfig === 'function') {
      groupCfg = groupsConfig.getGroupConfig(chatId);
    }
  } catch (_) {}

  const venue = pollState?.venue || groupCfg?.courtConfig || null;
  const cutoffMinutes =
    parseOptNum(options.cutoffMinutes) ??
    parseOptNum(pollState?.cancelCutoffMinutes) ??
    parseOptNum(groupCfg?.cancelCutoffMinutes) ??
    courtsConfig.getCancelCutoffMinutes(venue);

  const safetyBufferMinutes =
    parseOptNum(options.safetyBufferMinutes) ??
    parseOptNum(pollState?.cancelSafetyBufferMinutes) ??
    parseOptNum(groupCfg?.cancelSafetyBufferMinutes) ??
    courtsConfig.getCancelSafetyBufferMinutes(venue);

  return { cutoffMinutes, safetyBufferMinutes };
}

/**
 * Computes court release milestones for a poll while respecting:
 * - Venue advance cancellation cutoff + safety buffer (default 4h + 15m before play time)
 * - Short-order polls (clamping and collapsing closely spaced checkpoints into the 90% sweep)
 * - Ultra-short polls created inside/against the cutoff (skipping online auto-cancel)
 * - Quiet hours:
 *   - Case 1 (intermediate milestone in quiet hours before deadline): defer to quietEnd + 5m (warn at quietEnd)
 *   - Case 2 (Option B: deadline inside quiet hours covering cutoff):
 *     - Polls created >= 7:00 PM evening before morning match: skip auto-cancel & alert to manage manually
 *     - Polls created < 7:00 PM: release 1 extra court per hour starting at 5:00 PM (with a 6h min voting window),
 *       ending with a final sweep of remaining extra courts at quietStart - 5m (warn at quietStart - 10m)
 */
function computeCourtReleaseSchedule(pollState, options = {}) {
  const createdAtMs = typeof options.createdAtMs === 'number'
    ? options.createdAtMs
    : new Date(pollState?.createdAt).getTime();
  const playAtMs = typeof options.playAtMs === 'number'
    ? options.playAtMs
    : new Date(pollState?.playAt).getTime();
  const chatId = options.chatId ?? pollState?.remoteJid ?? null;

  if (!Number.isFinite(createdAtMs) || !Number.isFinite(playAtMs) || playAtMs - createdAtMs <= 0) {
    return {
      checkpoints: [],
      withinCutoffAtCreation: false,
      reason: 'invalid_times',
      optionBApplied: false,
      cutoffMinutes: 0,
      hardCutoffMs: null,
      latestSafeCancelMs: null,
      effectiveFinalCancelMs: null
    };
  }

  const totalDurationMs = playAtMs - createdAtMs;
  const { cutoffMinutes, safetyBufferMinutes } = resolveEffectiveCutoffConfig(pollState, chatId, options);
  const hasCutoff = cutoffMinutes > 0;
  const hardCutoffMs = hasCutoff ? playAtMs - cutoffMinutes * 60 * 1000 : playAtMs;
  const latestSafeCancelMs = hasCutoff
    ? playAtMs - (cutoffMinutes + safetyBufferMinutes) * 60 * 1000
    : playAtMs;

  if (hasCutoff && createdAtMs >= hardCutoffMs) {
    return {
      checkpoints: [],
      withinCutoffAtCreation: true,
      reason: 'within_cutoff',
      optionBApplied: false,
      cutoffMinutes,
      hardCutoffMs,
      latestSafeCancelMs,
      effectiveFinalCancelMs: null
    };
  }

  const qh = options.quietHours !== undefined
    ? options.quietHours
    : (typeof groupsConfig.getQuietHours === 'function' ? groupsConfig.getQuietHours(chatId) : null);

  let effectiveFinalCancelMs = latestSafeCancelMs;
  let optionBApplied = false;
  let eveningRefParts = null;

  const qwFinal = findQuietHoursCollision(latestSafeCancelMs, qh);
  if (qwFinal) {
    const safeDeferCeilingMs = hasCutoff
      ? hardCutoffMs - MIN_HARD_CUTOFF_MARGIN_MS
      : playAtMs - COURT_RELEASE_WARNING_LEAD_MS;

    if (qwFinal.endMs + COURT_RELEASE_WARNING_LEAD_MS <= safeDeferCeilingMs) {
      effectiveFinalCancelMs = qwFinal.endMs + COURT_RELEASE_WARNING_LEAD_MS;
    } else {
      // Case 2 (Option B): latest safe cancel lands in quiet hours and cannot safely defer past quietEnd.
      const beforeQuietMs = qwFinal.startMs - COURT_RELEASE_WARNING_LEAD_MS;
      eveningRefParts = getSanJoseParts(new Date(qwFinal.startMs - 1));
      const eveningSkipMs = Math.min(
        shiftSanJoseMs(eveningRefParts.year, eveningRefParts.month, eveningRefParts.day, 0, EVENING_RELEASE_SKIP_HOUR, 0),
        beforeQuietMs - MIN_SHORT_POLL_LEAD_MS
      );

      if (createdAtMs >= eveningSkipMs) {
        return {
          checkpoints: [],
          withinCutoffAtCreation: true,
          reason: 'too_close_to_quiet_hours',
          optionBApplied: true,
          cutoffMinutes,
          hardCutoffMs,
          latestSafeCancelMs,
          effectiveFinalCancelMs: null
        };
      }

      effectiveFinalCancelMs = beforeQuietMs;
      optionBApplied = true;
    }
  }

  if (effectiveFinalCancelMs - createdAtMs < MIN_SHORT_POLL_LEAD_MS && hasCutoff && !optionBApplied) {
    const tighterSafeMs = hardCutoffMs - COURT_RELEASE_WARNING_LEAD_MS;
    if (
      tighterSafeMs - createdAtMs >= MIN_SHORT_POLL_LEAD_MS &&
      !findQuietHoursCollision(tighterSafeMs, qh)
    ) {
      effectiveFinalCancelMs = tighterSafeMs;
    }
  }

  if (effectiveFinalCancelMs - createdAtMs < MIN_SHORT_POLL_LEAD_MS) {
    return {
      checkpoints: [],
      withinCutoffAtCreation: true,
      reason: 'insufficient_lead_time',
      optionBApplied,
      cutoffMinutes,
      hardCutoffMs,
      latestSafeCancelMs,
      effectiveFinalCancelMs
    };
  }

  if (optionBApplied) {
    const minVotingDeadlineMs = createdAtMs + EVENING_RELEASE_MIN_VOTING_WINDOW_MS;
    const checkpoints = [];

    for (let hour = EVENING_RELEASE_START_HOUR; hour <= 23; hour++) {
      const slotMs = shiftSanJoseMs(eveningRefParts.year, eveningRefParts.month, eveningRefParts.day, 0, hour, 0);
      if (effectiveFinalCancelMs - slotMs < MIN_MILESTONE_GAP_MS) break;
      if (slotMs < minVotingDeadlineMs) continue;
      if (findQuietHoursCollision(slotMs, qh)) continue;

      const displayHour = hour > 12 ? hour - 12 : (hour === 0 ? 12 : hour);
      const period = hour >= 12 ? 'PM' : 'AM';
      checkpoints.push({
        milestone: `${displayHour}${period.toLowerCase()}`,
        label: `${displayHour}:00 ${period} checkpoint`,
        isFinal: false,
        checkpointTime: slotMs,
        warningTime: Math.max(createdAtMs, slotMs - COURT_RELEASE_WARNING_LEAD_MS)
      });
    }

    const finalParts = getSanJoseParts(new Date(effectiveFinalCancelMs));
    const finalHour12 = finalParts.hour % 12 === 0 ? 12 : finalParts.hour % 12;
    const finalPeriod = finalParts.hour >= 12 ? 'PM' : 'AM';
    const finalMinStr = String(finalParts.minute).padStart(2, '0');
    checkpoints.push({
      milestone: 'before_quiet',
      label: `${finalHour12}:${finalMinStr} ${finalPeriod} final checkpoint`,
      isFinal: true,
      checkpointTime: effectiveFinalCancelMs,
      warningTime: Math.max(createdAtMs, effectiveFinalCancelMs - COURT_RELEASE_WARNING_LEAD_MS)
    });

    return {
      checkpoints,
      withinCutoffAtCreation: false,
      reason: null,
      optionBApplied,
      cutoffMinutes,
      hardCutoffMs,
      latestSafeCancelMs,
      effectiveFinalCancelMs
    };
  }

  const rawMilestones = [70, 80, 90].map((m) => {
    const rawTime = createdAtMs + (m / 100) * totalDurationMs;
    let checkpointTime = Math.min(rawTime, effectiveFinalCancelMs);

    // Case 1: defer checkpoints falling in quiet hours until quietEnd + 5m if before deadline
    const qw = findQuietHoursCollision(checkpointTime, qh);
    if (qw && qw.endMs + COURT_RELEASE_WARNING_LEAD_MS <= effectiveFinalCancelMs) {
      checkpointTime = qw.endMs + COURT_RELEASE_WARNING_LEAD_MS;
    }

    return {
      milestone: m,
      rawTime,
      checkpointTime
    };
  });

  const kept = [rawMilestones[2]];
  for (let i = 1; i >= 0; i--) {
    const candidate = rawMilestones[i];
    const nextKept = kept[0];
    if (
      nextKept.checkpointTime - candidate.checkpointTime >= MIN_MILESTONE_GAP_MS &&
      candidate.checkpointTime - createdAtMs >= MIN_SHORT_POLL_LEAD_MS
    ) {
      kept.unshift(candidate);
    }
  }

  const checkpoints = kept.map((item) => ({
    milestone: item.milestone,
    label: `${item.milestone}% mark`,
    isFinal: item.milestone === 90,
    checkpointTime: item.checkpointTime,
    warningTime: Math.max(createdAtMs, item.checkpointTime - COURT_RELEASE_WARNING_LEAD_MS)
  }));

  return {
    checkpoints,
    withinCutoffAtCreation: false,
    reason: null,
    optionBApplied,
    cutoffMinutes,
    hardCutoffMs,
    latestSafeCancelMs,
    effectiveFinalCancelMs
  };
}

/**
 * Checks and releases booked courts if 70%, 80%, or 90% of time has elapsed
 * between poll creation and play time and there are not enough players to fill the courts.
 * Sends a 5-minute warning before each checkpoint cancellation and sends a message once cancelled.
 * At 90%, cancels all remaining extra courts.
 */
async function checkCourtReleasesForPoll(sock, pollId, pollState, context, now = Date.now()) {
  if (!pollState) return false;
  if (pollState.status === 'cancelled' || pollState.status === 'expired' || pollState.status === 'stopped') return false;
  if (pollState.onDemandBookingInProgress) return false;

  let sessionEntries = [[pollId, pollState]];
  if (pollState.parentPollId && context?.activePolls && typeof context.activePolls.entries === 'function') {
    const matched = [...context.activePolls.entries()]
      .filter(([, s]) => s && s.parentPollId === pollState.parentPollId && s.status !== 'cancelled' && s.status !== 'expired')
      .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
    if (matched.length > 0) {
      sessionEntries = matched;
    }
  }

  if (sessionEntries.some(([, s]) => s.onDemandBookingInProgress)) return false;
  if (sessionEntries.some(([, s]) => s.status === 'stopped')) return false;
  if (sessionEntries.some(([, s]) => s.courtReleasePaused === true)) return false;

  const [primaryPollId, primaryPollState] = sessionEntries[0];
  const bookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
  if (bookedCourts.length === 0) return false;

  if (!primaryPollState.createdAt || !primaryPollState.playAt) return false;
  const createdAtMs = new Date(primaryPollState.createdAt).getTime();
  const playAtMs = new Date(primaryPollState.playAt).getTime();
  if (Number.isNaN(createdAtMs) || Number.isNaN(playAtMs)) return false;

  const totalDurationMs = playAtMs - createdAtMs;
  if (totalDurationMs <= 0 || now >= playAtMs) return false;
  if (
    hasPollPlayStarted(primaryPollState, { pollId: primaryPollId, messageStore: context?.messageStore, activePolls: context?.activePolls, nowMs: now })
  ) {
    return false;
  }

  const mergedWarnings = new Set();
  const mergedReleasesDone = new Set();
  for (const [, s] of sessionEntries) {
    if (Array.isArray(s.courtReleaseWarningsSent)) {
      for (const m of s.courtReleaseWarningsSent) mergedWarnings.add(m);
    }
    if (Array.isArray(s.courtReleasesDone)) {
      for (const m of s.courtReleasesDone) mergedReleasesDone.add(m);
    }
  }
  primaryPollState.courtReleaseWarningsSent = [...mergedWarnings];
  primaryPollState.courtReleasesDone = [...mergedReleasesDone];
  const syncMilestoneArrays = () => {
    for (const [, s] of sessionEntries) {
      if (s !== primaryPollState) {
        s.courtReleaseWarningsSent = [...primaryPollState.courtReleaseWarningsSent];
        s.courtReleasesDone = [...primaryPollState.courtReleasesDone];
      }
    }
  };
  syncMilestoneArrays();

  if (!primaryPollState.partialCourtReleasePending) {
    const siblingPending = sessionEntries.map(([, s]) => s.partialCourtReleasePending).find(Boolean) || null;
    if (siblingPending) {
      primaryPollState.partialCourtReleasePending = { ...siblingPending };
    }
  }
  const syncPartialPending = () => {
    for (const [, s] of sessionEntries) {
      if (s !== primaryPollState) {
        s.partialCourtReleasePending = primaryPollState.partialCourtReleasePending
          ? { ...primaryPollState.partialCourtReleasePending }
          : null;
      }
    }
  };

  const playersPerCourt = primaryPollState.courtBookingType === 'singles' ? 2 : 4;
  const mePn = jidNormalizedUser(sock?.user?.id || sock?.authState?.creds?.me?.id || '');
  let currentVotesCount = 0;
  if (sessionEntries.length === 1) {
    const { interestedPlayers, aggregated } = getPollVoters(primaryPollId, primaryPollState, mePn, context?.messageStore);
    const isOptIn = primaryPollState.type === 'opt_in' || primaryPollState.options?.some((o) => /^yes$/i.test(o.trim()));
    if (isOptIn) {
      currentVotesCount = interestedPlayers ? interestedPlayers.length : 0;
    } else if (primaryPollState.isManual) {
      const manualRoster = resolveManualPollPlayers(primaryPollState, interestedPlayers);
      currentVotesCount = manualRoster.players.length;
    } else {
      const roster = resolveFixedPollRoster(primaryPollState, aggregated);
      currentVotesCount = Math.max(
        roster.filledCount,
        interestedPlayers ? interestedPlayers.length : 0,
        primaryPollState.voteBuffer ? primaryPollState.voteBuffer.size : 0
      );
    }
  } else {
    const uniquePlayerKeys = new Set();
    let fallbackRawCount = 0;
    for (const [sId, sState] of sessionEntries) {
      const { interestedPlayers, aggregated } = getPollVoters(sId, sState, mePn, context?.messageStore);
      const sIsOptIn = sState.type === 'opt_in' || sState.options?.some((o) => /^yes$/i.test(o.trim()));
      let partPlayers = [];
      if (sIsOptIn) {
        partPlayers = interestedPlayers || [];
      } else if (sState.isManual) {
        partPlayers = resolveManualPollPlayers(sState, interestedPlayers).players || [];
      } else {
        const roster = resolveFixedPollRoster(sState, aggregated);
        partPlayers = roster.players || [];
        if (
          partPlayers.length === 0 &&
          Array.isArray(sState.lastPlayers) &&
          sState.lastPlayers.length > 0 &&
          (sState.status === 'filled' || sState.status === 'resolved')
        ) {
          partPlayers = sState.lastPlayers;
        }
      }
      for (const p of partPlayers) {
        const key = ratings.keyFor(p);
        if (key) uniquePlayerKeys.add(key);
      }
      for (const p of (interestedPlayers || [])) {
        const key = ratings.keyFor(p);
        if (key) uniquePlayerKeys.add(key);
      }
      if ((!partPlayers || partPlayers.length === 0) && (!interestedPlayers || interestedPlayers.length === 0) && sState.voteBuffer) {
        fallbackRawCount += sState.voteBuffer.size;
      }
    }
    currentVotesCount = Math.max(uniquePlayerKeys.size, fallbackRawCount);
  }

  const schedule = computeCourtReleaseSchedule(primaryPollState, {
    createdAtMs,
    playAtMs,
    chatId: primaryPollState.remoteJid
  });
  const schedIdForFloor = getPollScheduleId(primaryPollState, context?.recurringPolls);
  const schedForFloor = schedIdForFloor && context?.recurringPolls ? context.recurringPolls.get(schedIdForFloor) : null;
  const rawPollMinCourtsKeep = sessionEntries
    .map(([, s]) => s?.minCourtsToKeep)
    .find((v) => typeof v === 'number' && Number.isInteger(v));
  const rawSchedMinCourtsKeep = (typeof schedForFloor?.minCourtsToKeep === 'number' && Number.isInteger(schedForFloor.minCourtsToKeep))
    ? schedForFloor.minCourtsToKeep
    : undefined;
  const configuredMinCourtsToKeep = rawPollMinCourtsKeep !== undefined
    ? rawPollMinCourtsKeep
    : (rawSchedMinCourtsKeep !== undefined
      ? rawSchedMinCourtsKeep
      : (typeof groupsConfig.getMinCourtsToKeep === 'function'
        ? groupsConfig.getMinCourtsToKeep(primaryPollState.remoteJid)
        : 0));
  const baseMinCourtsToKeep = Math.max(0, Math.round(Number(configuredMinCourtsToKeep) || 0));
  let stateChanged = false;

  if (schedule.withinCutoffAtCreation || schedule.checkpoints.length === 0) {
    const currentBookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
    const currentBookedCount = currentBookedCourts.length;
    const rawCourtsNeeded = currentVotesCount > 0 ? Math.ceil(currentVotesCount / playersPerCourt) : 0;
    const currentCourtsNeeded = Math.max(rawCourtsNeeded, Math.min(currentBookedCount, baseMinCourtsToKeep));
    const extraCourts = Math.max(0, currentBookedCount - currentCourtsNeeded);

    if (
      extraCourts > 0 &&
      !primaryPollState.cutoffAutoReleaseAlerted &&
      now >= createdAtMs + Math.min(30 * 60 * 1000, 0.5 * totalDurationMs)
    ) {
      const extraCourtSlice = currentBookedCourts.slice(-extraCourts);
      const hasScvccReservation = extraCourtSlice.some((c) => {
        const label = formatCourtLabel(typeof c === 'string' ? c : c?.court).toLowerCase();
        return c?.reservationId || (Array.isArray(primaryPollState.advanceBookedCourts) &&
          primaryPollState.advanceBookedCourts.some((b) => formatCourtLabel(b.court).toLowerCase() === label && b.reservationId));
      });
      if (hasScvccReservation) {
        const courtLabels = extraCourtSlice.map((c) => formatCourtLabel(typeof c === 'string' ? c : c.court)).join(' and ');
        primaryPollState.cutoffAutoReleaseAlerted = true;
        for (const [, s] of sessionEntries) {
          if (s !== primaryPollState) s.cutoffAutoReleaseAlerted = true;
        }
        stateChanged = true;
        const notifyFn = courtCommands.sendBookingNotifications || sendBookingNotifications;
        const cutoffHrsLabel = schedule.cutoffMinutes % 60 === 0
          ? `${schedule.cutoffMinutes / 60}-hour`
          : `${schedule.cutoffMinutes}-minute`;
        const isTooCloseToQuiet = schedule.reason === 'too_close_to_quiet_hours';
        if (isTooCloseToQuiet) {
          console.log(`[poll] Poll ${primaryPollId} created at/after 7:00 PM before overnight quiet hours; skipping auto-release for ${courtLabels}`);
        } else {
          console.log(`[poll] Poll ${primaryPollId} created within ${cutoffHrsLabel} SCVCC cutoff; skipping auto-release for ${courtLabels}`);
        }
        if (sock && primaryPollState.remoteJid && typeof notifyFn === 'function') {
          const alertMsg = isTooCloseToQuiet
            ? `⚠️ *Auto-Cancellation Skipped:* Poll ${primaryPollId} has unfilled pre-booked court(s) (*${courtLabels}*), but was created too late in the evening before quiet hours for safe auto-release. Please manage manually at SCVCC if needed.`
            : `⚠️ *Auto-Cancellation Skipped:* Poll ${primaryPollId} has unfilled pre-booked court(s) (*${courtLabels}*), but was created inside SCVCC's ${cutoffHrsLabel} cancellation cutoff. Please manage manually at SCVCC if needed.`;
          await notifyFn(sock, primaryPollState.remoteJid, alertMsg);
        }
      }
    }

    if (stateChanged && context?.persistPolls) {
      context.persistPolls();
    }
    return stateChanged;
  }

  const rawPollMinKeep = primaryPollState.minPlayersToKeepCourt;
  const configuredMinKeep = (typeof rawPollMinKeep === 'number' && Number.isFinite(rawPollMinKeep))
    ? rawPollMinKeep
    : (typeof groupsConfig.getMinPlayersToKeepCourt === 'function'
      ? groupsConfig.getMinPlayersToKeepCourt(primaryPollState.remoteJid)
      : 3);
  const minPlayersToKeepCourt = playersPerCourt === 2 ? 2 : Math.min(playersPerCourt, Math.max(2, Math.round(configuredMinKeep)));
  const maxSafeDeadlineMs = Number.isFinite(schedule.effectiveFinalCancelMs)
    ? schedule.effectiveFinalCancelMs
    : playAtMs;
  const inQuietHoursNow = typeof groupsConfig.isInQuietHours === 'function' &&
    groupsConfig.isInQuietHours(now, primaryPollState.remoteJid);

  const computeCourtStatus = (bookedCount) => {
    const effMinKeep = Math.max(0, Math.min(bookedCount, baseMinCourtsToKeep));
    const rawOccupied = currentVotesCount > 0 ? Math.ceil(currentVotesCount / playersPerCourt) : 0;
    const occupiedCourts = Math.max(rawOccupied, effMinKeep);
    const emptyExtraCourts = Math.max(0, bookedCount - occupiedCourts);
    const rawSafe = currentVotesCount > 0
      ? Math.floor((currentVotesCount + (playersPerCourt - minPlayersToKeepCourt)) / playersPerCourt)
      : 0;
    const safeCourtsNeeded = Math.max(rawSafe, effMinKeep);
    const hasPartialCourt = bookedCount > 0 && emptyExtraCourts === 0 && bookedCount > safeCourtsNeeded;
    return { occupiedCourts, emptyExtraCourts, safeCourtsNeeded, hasPartialCourt, effMinKeep };
  };

  const sendPollQuotedText = async (text) => {
    if (!sock || !primaryPollState.remoteJid) return;
    const quotedMsg = buildQuotedPollMessage(primaryPollId, primaryPollState, context);
    const sendOpts = quotedMsg ? { quoted: quotedMsg } : undefined;
    await sendMessageAndRecord(sock, primaryPollState.remoteJid, { text }, sendOpts);
  };

  const cancelTopCourts = async (countToCancel, reasonLabel, { keepOpenWhenVotesRemain = false } = {}) => {
    const cancelledCourts = [];
    for (let i = 0; i < countToCancel; i++) {
      if (!Array.isArray(primaryPollState.prebookedCourts) || primaryPollState.prebookedCourts.length === 0) break;
      const courtToCancel = primaryPollState.prebookedCourts[primaryPollState.prebookedCourts.length - 1];
      const courtLabel = formatCourtLabel(typeof courtToCancel === 'string' ? courtToCancel : courtToCancel.court);

      let reservationId = null;
      if (Array.isArray(primaryPollState.advanceBookedCourts)) {
        const advIdx = primaryPollState.advanceBookedCourts.findIndex(
          (b) => formatCourtLabel(b.court).toLowerCase() === courtLabel.toLowerCase()
        );
        if (advIdx !== -1) {
          reservationId = primaryPollState.advanceBookedCourts[advIdx].reservationId;
          primaryPollState.advanceBookedCourts.splice(advIdx, 1);
        }
      }

      primaryPollState.prebookedCourts.pop();
      if (Array.isArray(primaryPollState.autoBookedCourts)) {
        primaryPollState.autoBookedCourts = primaryPollState.autoBookedCourts.filter(
          (b) => formatCourtLabel(b.court).toLowerCase() !== courtLabel.toLowerCase()
        );
        primaryPollState.advanceBookedCourts = primaryPollState.autoBookedCourts;
      }
      if (Array.isArray(primaryPollState.manuallyBookedCourts)) {
        primaryPollState.manuallyBookedCourts = primaryPollState.manuallyBookedCourts.filter(
          (b) => formatCourtLabel(b.court).toLowerCase() !== courtLabel.toLowerCase()
        );
      }
      cancelledCourts.push(courtLabel);

      if (!Array.isArray(primaryPollState.releasedCourts)) primaryPollState.releasedCourts = [];
      const existingReleased = primaryPollState.releasedCourts.find(
        (rc) => formatCourtLabel(rc.court).toLowerCase() === courtLabel.toLowerCase()
      );
      if (!existingReleased) {
        primaryPollState.releasedCourts.push({
          court: courtLabel,
          time: courtToCancel.time || null,
          releasedAtVotesCount: currentVotesCount
        });
      } else {
        existingReleased.releasedAtVotesCount = currentVotesCount;
      }

      if (Array.isArray(primaryPollState.prebookedPlayers)) {
        primaryPollState.prebookedPlayers = primaryPollState.prebookedPlayers.filter(
          (pb) => formatCourtLabel(pb.court || '').toLowerCase() !== courtLabel.toLowerCase()
        );
      }
      if (primaryPollState.court && formatCourtLabel(primaryPollState.court).toLowerCase() === courtLabel.toLowerCase()) {
        primaryPollState.court = null;
      }
      if (primaryPollState.name && typeof primaryPollState.name === 'string') {
        primaryPollState.name = updatePollNameCourtStatuses(primaryPollState.name, {
          release: { court: courtLabel }
        });
      }

      if (reservationId) {
        await cancelScvccReservationWithNotification(sock, primaryPollState.remoteJid, reservationId, courtLabel, reasonLabel);
      }
    }

    for (const [, s] of sessionEntries) {
      if (s !== primaryPollState) {
        s.prebookedCourts = [...primaryPollState.prebookedCourts];
        if (Array.isArray(primaryPollState.advanceBookedCourts)) {
          s.advanceBookedCourts = [...primaryPollState.advanceBookedCourts];
        }
        if (Array.isArray(primaryPollState.autoBookedCourts)) {
          s.autoBookedCourts = [...primaryPollState.autoBookedCourts];
        }
        if (Array.isArray(primaryPollState.manuallyBookedCourts)) {
          s.manuallyBookedCourts = [...primaryPollState.manuallyBookedCourts];
        }
        if (Array.isArray(primaryPollState.prebookedPlayers)) {
          s.prebookedPlayers = primaryPollState.prebookedPlayers.map((pb) => ({ ...pb }));
        }
        if (Array.isArray(primaryPollState.releasedCourts)) {
          s.releasedCourts = primaryPollState.releasedCourts.map((rc) => ({ ...rc }));
        }
        for (const cancelledLabel of cancelledCourts) {
          if (s.court && formatCourtLabel(s.court).toLowerCase() === cancelledLabel.toLowerCase()) {
            s.court = null;
          }
          if (s.name && typeof s.name === 'string') {
            s.name = updatePollNameCourtStatuses(s.name, {
              release: { court: cancelledLabel }
            });
          }
        }
      }
    }

    const remainingBookedCount = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts.length : 0;
    const validSlotsCount = remainingBookedCount * playersPerCourt;
    if (validSlotsCount === 0) {
      if (!keepOpenWhenVotesRemain || currentVotesCount === 0) {
        for (const [, s] of sessionEntries) {
          s.status = 'stopped';
        }
      } else {
        for (const [, s] of sessionEntries) {
          if (s.status === 'filled' || s.status === 'resolved') {
            s.status = 'active';
            s.fullNotified = false;
          }
        }
      }
    } else if (sessionEntries.length === 1 && primaryPollState.status === 'filled' && currentVotesCount < validSlotsCount) {
      primaryPollState.status = 'active';
      primaryPollState.fullNotified = false;
    }

    if (cancelledCourts.length > 0) {
      const courtNames = cancelledCourts.join(' and ');
      const courtWord = cancelledCourts.length === 1 ? 'booking' : 'bookings';
      const cancelMsg = `⚠️ *${courtNames}* ${courtWord} has been cancelled due to insufficient players.`;
      try {
        await sendPollQuotedText(cancelMsg);
        console.log(`[poll] Sent court cancellation notice ${reasonLabel} for ${courtNames} in ${primaryPollState.remoteJid}`);
      } catch (sendErr) {
        console.error('[poll] Error sending court cancellation notice:', sendErr.message);
      }
    }
    return cancelledCourts;
  };

  // Handle any active 30-min warning timer for a partially filled court (< minPlayersToKeepCourt players)
  if (primaryPollState.partialCourtReleasePending) {
    const pending = primaryPollState.partialCourtReleasePending;
    const currentBookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
    const currentBookedCount = currentBookedCourts.length;
    const status = computeCourtStatus(currentBookedCount);
    const pendingCheckpoint = schedule.checkpoints.find((c) => c.milestone === pending.milestone);
    const pendingCheckpointTime = pendingCheckpoint ? pendingCheckpoint.checkpointTime : (pending.checkpointTime || pending.expiresAt);
    const pendingLabel = pendingCheckpoint?.label || pending.label || (typeof pending.milestone === 'number' ? `${pending.milestone}% mark` : String(pending.milestone));

    if (currentBookedCount === 0 || status.emptyExtraCourts > 0) {
      primaryPollState.partialCourtReleasePending = null;
      syncPartialPending();
      stateChanged = true;
    } else if (!status.hasPartialCourt) {
      primaryPollState.partialCourtReleasePending = null;
      syncPartialPending();
      if (now >= pendingCheckpointTime) {
        if (!primaryPollState.courtReleasesDone.includes(pending.milestone)) {
          primaryPollState.courtReleasesDone.push(pending.milestone);
        }
      } else {
        primaryPollState.courtReleaseWarningsSent = primaryPollState.courtReleaseWarningsSent.filter((wm) => wm !== pending.milestone);
      }
      syncMilestoneArrays();
      stateChanged = true;
      console.log(`[poll] Partial court cancellation skipped for poll ${primaryPollId} (${currentVotesCount} votes for ${currentBookedCount} courts)`);
    } else {
      const prevPeak = typeof pending.peakVotesSinceWarning === 'number' ? pending.peakVotesSinceWarning : pending.baselineVotes;
      if (currentVotesCount > prevPeak) {
        const newExpiresAt = Math.max(pending.expiresAt, Math.min(now + PARTIAL_COURT_RELEASE_WARNING_LEAD_MS, maxSafeDeadlineMs));
        pending.baselineVotes = currentVotesCount;
        pending.peakVotesSinceWarning = currentVotesCount;
        pending.warningSentAt = now;
        if (newExpiresAt > pending.expiresAt) {
          pending.expiresAt = newExpiresAt;
          const leadMins = Math.max(1, Math.round((newExpiresAt - now) / 60000));
          const targetCourt = currentBookedCourts[currentBookedCourts.length - 1];
          const targetCourtLabel = formatCourtLabel(typeof targetCourt === 'string' ? targetCourt : targetCourt.court);
          pending.court = targetCourtLabel;
          const minNeeded = (status.safeCourtsNeeded * playersPerCourt) + minPlayersToKeepCourt;
          const warnMsg = `⚠️ *Warning:* *${targetCourtLabel}* booking will be cancelled in ${leadMins} mins due to insufficient players (${currentVotesCount}/${minNeeded} minimum needed to keep the court). Vote now to keep the court!`;
          if (!inQuietHoursNow) {
            try {
              await sendPollQuotedText(warnMsg);
              console.log(`[poll] Reset partial court cancellation timer (${leadMins}m) for ${targetCourtLabel} in ${primaryPollState.remoteJid} (${currentVotesCount} votes)`);
            } catch (sendErr) {
              console.error('[poll] Error sending partial court timer reset warning:', sendErr.message);
            }
          }
        }
        syncPartialPending();
        stateChanged = true;
      }

      if (now >= pending.expiresAt) {
        if (!primaryPollState.courtReleasesDone.includes(pending.milestone)) {
          primaryPollState.courtReleasesDone.push(pending.milestone);
        }
        if (!primaryPollState.courtReleaseWarningsSent.includes(pending.milestone)) {
          primaryPollState.courtReleaseWarningsSent.push(pending.milestone);
        }
        syncMilestoneArrays();
        primaryPollState.partialCourtReleasePending = null;
        syncPartialPending();
        stateChanged = true;
        await cancelTopCourts(1, `at ${pendingLabel}`, { keepOpenWhenVotesRemain: true });
        if (context?.persistPolls) context.persistPolls();
        return true;
      }

      if (stateChanged && context?.persistPolls) {
        context.persistPolls();
      }
      return stateChanged;
    }
  }

  for (const { milestone: m, isFinal, label, checkpointTime, warningTime } of schedule.checkpoints) {
    const isFinalCheckpoint = typeof isFinal === 'boolean' ? isFinal : (m === 90);
    const milestoneLabel = label || (typeof m === 'number' ? `${m}% mark` : String(m));
    const currentBookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
    const currentBookedCount = currentBookedCourts.length;
    if (currentBookedCount === 0) break;
    if (primaryPollState.courtReleasesDone.includes(m)) continue;

    const { emptyExtraCourts, safeCourtsNeeded, hasPartialCourt } = computeCourtStatus(currentBookedCount);

    // 1. Completely empty extra courts (5-min warning & checkpoint cancellation)
    if (emptyExtraCourts > 0) {
      if (now >= warningTime && now < checkpointTime && !primaryPollState.courtReleaseWarningsSent.includes(m)) {
        const countToWarn = isFinalCheckpoint ? emptyExtraCourts : 1;
        const courtsToWarn = currentBookedCourts.slice(-countToWarn);
        const courtLabels = courtsToWarn.map((c) => formatCourtLabel(typeof c === 'string' ? c : c.court)).join(' and ');
        const courtWord = countToWarn === 1 ? 'booking' : 'bookings';
        const warnMsg = `⚠️ *Warning:* *${courtLabels}* ${courtWord} will be cancelled in 5 mins due to insufficient players. Vote now to keep the court!`;

        if (!inQuietHoursNow) {
          try {
            await sendPollQuotedText(warnMsg);
            console.log(`[poll] Sent 5-min cancellation warning for ${milestoneLabel} in ${primaryPollState.remoteJid} for ${courtLabels}`);
          } catch (sendErr) {
            console.error('[poll] Error sending 5-min cancellation warning:', sendErr.message);
          }
        }

        primaryPollState.courtReleaseWarningsSent.push(m);
        syncMilestoneArrays();
        stateChanged = true;
      }

      if (now >= checkpointTime) {
        primaryPollState.courtReleasesDone.push(m);
        if (!primaryPollState.courtReleaseWarningsSent.includes(m)) {
          primaryPollState.courtReleaseWarningsSent.push(m);
        }
        syncMilestoneArrays();
        stateChanged = true;

        const countToCancel = isFinalCheckpoint ? emptyExtraCourts : 1;
        await cancelTopCourts(countToCancel, `at ${milestoneLabel}`, { keepOpenWhenVotesRemain: true });

        const remainingAfter = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
        const afterStatus = computeCourtStatus(remainingAfter.length);
        if (isFinalCheckpoint && afterStatus.hasPartialCourt && !primaryPollState.partialCourtReleasePending) {
          if (now < maxSafeDeadlineMs) {
            const targetCourt = remainingAfter[remainingAfter.length - 1];
            const targetCourtLabel = formatCourtLabel(typeof targetCourt === 'string' ? targetCourt : targetCourt.court);
            const expiresAt = Math.min(now + PARTIAL_COURT_RELEASE_WARNING_LEAD_MS, maxSafeDeadlineMs);
            const leadMins = Math.max(1, Math.round((expiresAt - now) / 60000));
            const minNeeded = (afterStatus.safeCourtsNeeded * playersPerCourt) + minPlayersToKeepCourt;
            const warnMsg = `⚠️ *Warning:* *${targetCourtLabel}* booking will be cancelled in ${leadMins} mins due to insufficient players (${currentVotesCount}/${minNeeded} minimum needed to keep the court). Vote now to keep the court!`;
            if (!inQuietHoursNow) {
              try {
                await sendPollQuotedText(warnMsg);
              } catch (sendErr) {
                console.error('[poll] Error sending partial court cancellation warning:', sendErr.message);
              }
            }
            primaryPollState.partialCourtReleasePending = {
              milestone: `${m}_partial`,
              label: milestoneLabel,
              checkpointTime: expiresAt,
              court: targetCourtLabel,
              baselineVotes: currentVotesCount,
              peakVotesSinceWarning: currentVotesCount,
              warningSentAt: now,
              expiresAt
            };
            syncPartialPending();
            break;
          } else {
            await cancelTopCourts(1, `at ${milestoneLabel}`, { keepOpenWhenVotesRemain: true });
          }
        }
      }
    } else if (hasPartialCourt) {
      // 2. Partially filled court (< minPlayersToKeepCourt players): 30-min warning timer
      const partialWarningTime = Math.max(createdAtMs, checkpointTime - PARTIAL_COURT_RELEASE_WARNING_LEAD_MS);
      if (now >= partialWarningTime) {
        if (inQuietHoursNow && now < maxSafeDeadlineMs) {
          continue;
        }
        if (now >= maxSafeDeadlineMs && !primaryPollState.courtReleaseWarningsSent.includes(m)) {
          primaryPollState.courtReleasesDone.push(m);
          primaryPollState.courtReleaseWarningsSent.push(m);
          syncMilestoneArrays();
          stateChanged = true;
          await cancelTopCourts(1, `at ${milestoneLabel}`, { keepOpenWhenVotesRemain: true });
        } else if (!primaryPollState.partialCourtReleasePending) {
          const expiresAt = Math.min(Math.max(checkpointTime, now + PARTIAL_COURT_RELEASE_WARNING_LEAD_MS), maxSafeDeadlineMs);
          const leadMins = Math.max(1, Math.round((expiresAt - now) / 60000));
          const targetCourt = currentBookedCourts[currentBookedCourts.length - 1];
          const targetCourtLabel = formatCourtLabel(typeof targetCourt === 'string' ? targetCourt : targetCourt.court);
          const minNeeded = (safeCourtsNeeded * playersPerCourt) + minPlayersToKeepCourt;
          const warnMsg = `⚠️ *Warning:* *${targetCourtLabel}* booking will be cancelled in ${leadMins} mins due to insufficient players (${currentVotesCount}/${minNeeded} minimum needed to keep the court). Vote now to keep the court!`;
          if (!inQuietHoursNow) {
            try {
              await sendPollQuotedText(warnMsg);
              console.log(`[poll] Sent ${leadMins}-min partial court cancellation warning for ${milestoneLabel} in ${primaryPollState.remoteJid} for ${targetCourtLabel}`);
            } catch (sendErr) {
              console.error('[poll] Error sending partial court cancellation warning:', sendErr.message);
            }
          }
          if (!primaryPollState.courtReleaseWarningsSent.includes(m)) {
            primaryPollState.courtReleaseWarningsSent.push(m);
            syncMilestoneArrays();
          }
          primaryPollState.partialCourtReleasePending = {
            milestone: m,
            label: milestoneLabel,
            checkpointTime,
            court: targetCourtLabel,
            baselineVotes: currentVotesCount,
            peakVotesSinceWarning: currentVotesCount,
            warningSentAt: now,
            expiresAt
          };
          syncPartialPending();
          stateChanged = true;
          break;
        }
      }
    } else {
      // 3. Enough players on all booked courts (>= minPlayersToKeepCourt per court)
      if (now >= checkpointTime) {
        primaryPollState.courtReleasesDone.push(m);
        if (!primaryPollState.courtReleaseWarningsSent.includes(m)) {
          primaryPollState.courtReleaseWarningsSent.push(m);
        }
        syncMilestoneArrays();
        stateChanged = true;
        console.log(`[poll] At ${milestoneLabel} for poll ${primaryPollId}: enough players to fill booked courts (${currentVotesCount} for ${currentBookedCount} courts). Court cancellation averted.`);
      }
    }
  }

  if (stateChanged && context?.persistPolls) {
    context.persistPolls();
  }

  return stateChanged;
}

async function checkCourtReleases(sock, context, now = Date.now()) {
  if (!context?.activePolls) return;
  const processedSessions = new Set();
  for (const [pollId, pollState] of context.activePolls.entries()) {
    if (pollState?.parentPollId) {
      if (processedSessions.has(pollState.parentPollId)) continue;
      processedSessions.add(pollState.parentPollId);
    }
    try {
      await checkCourtReleasesForPoll(sock, pollId, pollState, context, now);
    } catch (err) {
      console.error(`[poll] Error checking court releases for poll ${pollId}:`, err.message);
    }
  }
}

function parsePauseResumeCourtCancelArgs(rawArg = '') {
  const clean = normalizeCommandDashes(rawArg || '')
    .trim()
    .replace(/^!(?:(?:pause|resume|unpause)(?:all)?court(?:cancel(?:lation)?s?|releases?|cancels?)|(?:pause|resume|unpause)autoreleases?|(?:hold|unhold)(?:all)?courts?)\b\s*/i, '')
    .trim();
  const { remainingText } = extractGroupFlag(clean);
  const body = String(remainingText || '').replace(/^["']|["']$/g, '').trim();
  if (!body) {
    return { isAll: false, target: null };
  }
  const tokens = body.split(/\s+/).filter(Boolean);
  let isAll = false;
  const targetTokens = [];
  for (const tok of tokens) {
    if (/^(?:--all|all)$/i.test(tok)) {
      isAll = true;
    } else {
      targetTokens.push(tok);
    }
  }
  const target = targetTokens.join(' ').trim() || null;
  return { isAll, target };
}

async function handlePauseResumeCourtCancellation(
  sock,
  targetChatId,
  sender,
  senderJid,
  rawText,
  context = {},
  groupQueryChatId = null,
  originChatId = null,
  overrideOptions = null
) {
  const { activePolls, recurringPolls, latestPollIdByChat, persistPolls } = context;
  const action = String(overrideOptions?.action || 'pause').toLowerCase() === 'resume' ? 'resume' : 'pause';
  const isPause = action === 'pause';

  let effectiveChatId = groupQueryChatId || targetChatId;
  if (effectiveChatId && !effectiveChatId.endsWith('@g.us')) {
    effectiveChatId = context?.targetGroupJid || (typeof getTargetGroupJid === 'function' ? await getTargetGroupJid(sock) : null) || null;
  }

  let parsed = { isAll: false, target: null };
  if (overrideOptions && overrideOptions.target !== undefined) {
    const rawT = overrideOptions.target !== null ? String(overrideOptions.target).replace(/^["']|["']$/g, '').trim() : '';
    parsed = {
      isAll: Boolean(overrideOptions.all) || /^all$/i.test(rawT),
      target: (rawT && !/^all$/i.test(rawT)) ? rawT : null
    };
  } else if (rawText) {
    parsed = parsePauseResumeCourtCancelArgs(rawText);
  }
  if (overrideOptions?.all) parsed.isAll = true;
  if (overrideOptions?.isAllCommand) parsed.isAll = true;

  const target = (!parsed.target && !parsed.isAll && context?.quotedPollId && activePolls?.has(context.quotedPollId))
    ? context.quotedPollId
    : parsed.target;

  const getSessionEntries = (pollId, pollState) => {
    if (pollState?.parentPollId && activePolls && typeof activePolls.entries === 'function') {
      const siblings = [...activePolls.entries()]
        .filter(([, s]) => s && s.parentPollId === pollState.parentPollId && s.status !== 'cancelled' && s.status !== 'expired')
        .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
      if (siblings.length > 0) return siblings;
    }
    return [[pollId, pollState]];
  };

  const applyPauseOrResume = (sessionEntries) => {
    const nowIso = new Date().toISOString();
    for (const [, s] of sessionEntries) {
      if (isPause) {
        s.courtReleasePaused = true;
        s.courtReleasePausedAt = nowIso;
        if (sender) s.courtReleasePausedBy = sender;
        if (s.partialCourtReleasePending) {
          const pendingMilestone = s.partialCourtReleasePending.milestone;
          s.partialCourtReleasePending = null;
          if (
            pendingMilestone !== undefined &&
            Array.isArray(s.courtReleaseWarningsSent) &&
            (!Array.isArray(s.courtReleasesDone) || !s.courtReleasesDone.includes(pendingMilestone))
          ) {
            s.courtReleaseWarningsSent = s.courtReleaseWarningsSent.filter((wm) => wm !== pendingMilestone);
          }
        }
      } else {
        delete s.courtReleasePaused;
        delete s.courtReleasePausedAt;
        delete s.courtReleasePausedBy;
      }
    }
  };

  if (parsed.isAll && !target) {
    const adminCheckChat = effectiveChatId || originChatId || targetChatId;
    const isAdmin = await isUserAdmin(sock, adminCheckChat, senderJid);
    if (!isAdmin) {
      return `⚠️ Only group admins can ${action} court cancellation for all polls.`;
    }
    if (!activePolls || typeof activePolls.entries !== 'function') {
      return 'ℹ️ No active polls found.';
    }
    const seenParents = new Set();
    const allCandidates = [];
    for (const [id, state] of activePolls.entries()) {
      if (!state) continue;
      if (effectiveChatId && state.remoteJid !== effectiveChatId) continue;
      if (state.status !== 'active' && state.status !== 'filled') continue;
      const entries = getSessionEntries(id, state);
      const [primaryId, primaryState] = entries[0];
      if (primaryState.parentPollId) {
        if (seenParents.has(primaryState.parentPollId)) continue;
        seenParents.add(primaryState.parentPollId);
      }
      const booked = Array.isArray(primaryState.prebookedCourts) ? primaryState.prebookedCourts : [];
      if (booked.length === 0) continue;
      allCandidates.push({ primaryId, primaryState, entries, booked });
    }

    if (allCandidates.length === 0) {
      return isPause
        ? 'ℹ️ No active polls with pre-booked courts found to pause court cancellation for.'
        : 'ℹ️ No active polls with pre-booked courts found to resume court cancellation for.';
    }

    const toUpdate = allCandidates.filter(({ entries }) =>
      isPause
        ? entries.some(([, s]) => s.courtReleasePaused !== true)
        : entries.some(([, s]) => s.courtReleasePaused === true)
    );
    if (toUpdate.length === 0) {
      return isPause
        ? '⏸️ Automatic court cancellation is already paused for all active polls with booked courts.'
        : '▶️ Automatic court cancellation is already active for all active polls with booked courts.';
    }

    const updatedLabels = [];
    for (const { primaryId, primaryState, entries, booked } of toUpdate) {
      applyPauseOrResume(entries);
      const label = primaryState.when || primaryState.name || primaryId;
      const courtList = booked.map((c) => formatCourtLabel(typeof c === 'string' ? c : c.court)).join(', ');
      updatedLabels.push(`"${label}" (${courtList})`);
    }
    if (persistPolls) persistPolls();
    console.log(`[poll] Automatic court cancellation ${isPause ? 'paused' : 'resumed'} for ${toUpdate.length} poll(s) in ${effectiveChatId || targetChatId} by ${sender}`);
    return isPause
      ? `⏸️ Automatic court cancellation paused for ${updatedLabels.join(', ')}.\nBooked courts will not be auto-cancelled for low votes until resumed with "!resumecourtcancel all".`
      : `▶️ Automatic court cancellation resumed for ${updatedLabels.join(', ')}.\nAutomatic vote checkpoints are active again.`;
  }

  let matchedPollId = null;
  let matchedPollState = null;
  const restrictChatId = groupQueryChatId || (effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null);

  if (target && activePolls) {
    const tLower = target.toLowerCase().trim();
    const matchesChat = (state) => (!restrictChatId || state?.remoteJid === restrictChatId);

    for (const [id, state] of activePolls.entries()) {
      if (!matchesChat(state)) continue;
      if (id.toLowerCase() === tLower) {
        matchedPollId = id;
        matchedPollState = state;
        break;
      }
    }
    if (!matchedPollState) {
      const parentSiblings = [...activePolls.entries()]
        .filter(([, s]) => matchesChat(s) && s?.parentPollId && String(s.parentPollId).toLowerCase() === tLower)
        .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
      const activeSib = parentSiblings.find(([, s]) => s.status !== 'cancelled' && s.status !== 'expired') || parentSiblings[0];
      if (activeSib) {
        matchedPollId = activeSib[0];
        matchedPollState = activeSib[1];
      }
    }
    if (!matchedPollState) {
      const scopedMap = restrictChatId
        ? new Map([...activePolls.entries()].filter(([, s]) => s?.remoteJid === restrictChatId))
        : activePolls;
      const found = findSpecificPoll(target, scopedMap, recurringPolls);
      if (found) {
        matchedPollId = found.pollId;
        matchedPollState = found.pollState;
      } else {
        for (const [id, state] of activePolls.entries()) {
          if (!matchesChat(state)) continue;
          const pName = (state.name || '').toLowerCase();
          const pWhen = (state.when || '').toLowerCase();
          if (pName.includes(tLower) || pWhen.includes(tLower) || (pWhen && tLower.includes(pWhen))) {
            matchedPollId = id;
            matchedPollState = state;
            break;
          }
          if (state.type === 'multi_time' && Array.isArray(state.timeSlots) && matchTimeSlotsByQuery(state.timeSlots, target).length > 0) {
            matchedPollId = id;
            matchedPollState = state;
            break;
          }
        }
      }
    }
    if (!matchedPollState) {
      return `⚠️ No active match poll found matching "${target}". Use "!activepolls" or "!pollstatus" to check active polls.`;
    }
  } else if (activePolls) {
    const chatPolls = [];
    const seenParents = new Set();
    for (const [id, state] of activePolls.entries()) {
      const matchesChat = restrictChatId ? (state?.remoteJid === restrictChatId) : true;
      if (matchesChat && (state?.status === 'active' || state?.status === 'filled')) {
        if (state.parentPollId) {
          if (seenParents.has(state.parentPollId)) continue;
          seenParents.add(state.parentPollId);
        }
        chatPolls.push([id, state]);
      }
    }
    const pollsWithCourts = chatPolls.filter(([, s]) => Array.isArray(s.prebookedCourts) && s.prebookedCourts.length > 0);
    if (pollsWithCourts.length === 1) {
      [matchedPollId, matchedPollState] = pollsWithCourts[0];
    } else if (pollsWithCourts.length > 1) {
      const descriptions = pollsWithCourts.map(([id, state]) => `"${state.when || state.name || id}"`).join(', ');
      const sampleTarget = pollsWithCourts[0][1].when || pollsWithCourts[0][0];
      return `Please specify which poll to ${action} court cancellation for: ${descriptions}. Example: "!${action}courtcancel ${sampleTarget}" or "!${action}courtcancel all"`;
    } else if (chatPolls.length === 1) {
      [matchedPollId, matchedPollState] = chatPolls[0];
    } else if (chatPolls.length > 1) {
      return 'ℹ️ None of the active polls in this chat have pre-booked courts managed by automatic court cancellation.';
    } else if (restrictChatId && latestPollIdByChat?.get(restrictChatId) && activePolls.has(latestPollIdByChat.get(restrictChatId))) {
      const latestId = latestPollIdByChat.get(restrictChatId);
      matchedPollId = latestId;
      matchedPollState = activePolls.get(latestId);
    }
  }

  if (!matchedPollState) {
    return '⚠️ No active match poll found in this chat.';
  }

  const sessionEntries = getSessionEntries(matchedPollId, matchedPollState);
  const [primaryPollId, primaryPollState] = sessionEntries[0];
  const schedId = getPollScheduleId(primaryPollState, recurringPolls);
  const sched = schedId && recurringPolls ? recurringPolls.get(schedId) : null;
  const isSchedCreator = sched?.creator ? isSameUser(sched.creator.jid, senderJid, sched.creator.name, sender) : false;
  const isPollCreator = sessionEntries.some(([, s]) => {
    const c = s?.creator || s?.createdBy || null;
    return c ? isSameUser(c.jid, senderJid, c.name, sender) : false;
  });
  const pollChatId = primaryPollState.remoteJid || effectiveChatId || originChatId || targetChatId;
  const isAdmin = await isUserAdmin(sock, pollChatId, senderJid);

  if (!isSchedCreator && !isPollCreator && !isAdmin) {
    return `⚠️ Only the poll creator or group admins can ${action} court cancellation for this poll.`;
  }

  const pollLabel = primaryPollState.when || primaryPollState.name || primaryPollId;
  if (sessionEntries.every(([, s]) => s.status === 'cancelled')) {
    return `ℹ️ Poll "${pollLabel}" was cancelled.`;
  }
  if (sessionEntries.every(([, s]) => s.status === 'expired')) {
    return `ℹ️ Poll "${pollLabel}" has expired (scheduled match play time has passed).`;
  }
  if (sessionEntries.every(([, s]) => s.status === 'resolved')) {
    return `ℹ️ Poll "${pollLabel}" has already been resolved and drawn.`;
  }
  if (sessionEntries.every(([, s]) => s.status === 'stopped')) {
    return `ℹ️ Voting is stopped for "${pollLabel}", so automatic court cancellation is already halted.`;
  }

  const bookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
  if (bookedCourts.length === 0) {
    return `ℹ️ Poll "${pollLabel}" has no pre-booked courts, so automatic court cancellation isn't active for it.`;
  }

  const courtNames = bookedCourts.map((c) => formatCourtLabel(typeof c === 'string' ? c : c.court)).join(', ');
  const displayRef = schedId || (primaryPollState.when ? primaryPollState.when : primaryPollId);

  if (isPause) {
    if (sessionEntries.every(([, s]) => s.courtReleasePaused === true)) {
      return `⏸️ Automatic court cancellation is already paused for "${pollLabel}" (${courtNames}). Use "!resumecourtcancel ${displayRef}" to resume it anytime.`;
    }
    applyPauseOrResume(sessionEntries);
    if (persistPolls) persistPolls();
    console.log(`[poll] Automatic court cancellation paused for poll ${primaryPollId} ("${pollLabel}") in ${pollChatId} by ${sender}`);
    return `⏸️ Automatic court cancellation paused for "${pollLabel}" (${courtNames}).\nBooked courts will NOT be auto-cancelled for low votes until you run "!resumecourtcancel ${displayRef}".`;
  }

  if (sessionEntries.every(([, s]) => s.courtReleasePaused !== true)) {
    return `▶️ Automatic court cancellation is already active for "${pollLabel}" (${courtNames}).`;
  }
  applyPauseOrResume(sessionEntries);
  if (persistPolls) persistPolls();
  console.log(`[poll] Automatic court cancellation resumed for poll ${primaryPollId} ("${pollLabel}") in ${pollChatId} by ${sender}`);
  return `▶️ Automatic court cancellation resumed for "${pollLabel}" (${courtNames}).\nAutomatic vote checkpoints are active again.`;
}

function parseMinKeepCourtsArgs(rawArg = '') {
  const clean = normalizeCommandDashes(rawArg || '')
    .trim()
    .replace(/^!(?:min(?:imum)?keepcourts?|mincourtstokeep|keepmincourts?|setmin(?:imum)?(?:keep)?courts?|setmincourtstokeep|mincourts?)\b\s*/i, '')
    .trim();
  const { remainingText } = extractGroupFlag(clean);
  const body = String(remainingText || '').replace(/^["']|["']$/g, '').trim();
  if (!body) {
    return { isAll: false, target: null, rawValue: null };
  }
  const tokens = body.split(/\s+/).filter(Boolean);
  let isAll = false;
  const remTokens = [];
  for (const tok of tokens) {
    if (/^(?:--all|all)$/i.test(tok)) {
      isAll = true;
    } else if (/^--no-?(?:min-?keep-?courts?|min-?courts?-?to-?keep|keep-?min-?courts?|min-?courts?)$/i.test(tok)) {
      remTokens.push('off');
    } else if (/^--(?:default|reset|clear)-?(?:min-?keep-?courts?|min-?courts?-?to-?keep|keep-?min-?courts?|min-?courts?)$/i.test(tok)) {
      remTokens.push('default');
    } else {
      remTokens.push(tok);
    }
  }
  if (remTokens.length === 0) {
    return { isAll, target: null, rawValue: null };
  }
  const stripQuotes = (s) => (s ? String(s).replace(/^["']|["']$/g, '').trim() : null);
  const isExplicitValTok = (t) => {
    if (!t) return false;
    const c = t.replace(/^["']|["']$/g, '').trim();
    if (groupsConfig.parseMinCourtsToKeep(c) !== undefined) return true;
    return /^-?\d+(?:\.\d+)?$/.test(c);
  };
  const looksLikeTargetTok = (t) => {
    if (!t) return false;
    const c = t.replace(/^["']|["']$/g, '').trim();
    return /^(?:rec_[a-z0-9_]+|3eb0[a-z0-9]+)$/i.test(c) ||
      /^\d{1,2}(?::\d{2})?\s*(?:am|pm)$/i.test(c) ||
      /^(?:today|tomorrow|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)$/i.test(c);
  };

  if (remTokens.length === 1) {
    const only = remTokens[0];
    if (!isAll && looksLikeTargetTok(only)) {
      return { isAll: false, target: stripQuotes(only), rawValue: null };
    }
    return { isAll, target: null, rawValue: stripQuotes(only) };
  }

  const lastTwo = remTokens.slice(-2).join(' ').replace(/^["']|["']$/g, '').trim();
  if (/^\d+\s+courts?$/i.test(lastTwo)) {
    const target = stripQuotes(remTokens.slice(0, -2).join(' '));
    return { isAll, target: target || null, rawValue: lastTwo };
  }

  const last = remTokens[remTokens.length - 1];
  if (isExplicitValTok(last)) {
    const target = stripQuotes(remTokens.slice(0, -1).join(' '));
    return { isAll, target: target || null, rawValue: stripQuotes(last) };
  }

  const first = remTokens[0];
  if (isExplicitValTok(first)) {
    const target = stripQuotes(remTokens.slice(1).join(' '));
    return { isAll, target: target || null, rawValue: stripQuotes(first) };
  }

  if (!isAll && looksLikeTargetTok(last)) {
    return { isAll: false, target: stripQuotes(remTokens.join(' ')), rawValue: null };
  }

  const target = stripQuotes(remTokens.slice(0, -1).join(' '));
  return { isAll, target: target || null, rawValue: stripQuotes(last) };
}

async function handleMinKeepCourts(
  sock,
  targetChatId,
  sender,
  senderJid,
  rawText,
  context = {},
  groupQueryChatId = null,
  originChatId = null,
  overrideOptions = null
) {
  const { activePolls, recurringPolls, latestPollIdByChat, persistPolls } = context;

  let effectiveChatId = groupQueryChatId || targetChatId;
  if (effectiveChatId && !effectiveChatId.endsWith('@g.us')) {
    effectiveChatId = context?.targetGroupJid || (typeof getTargetGroupJid === 'function' ? await getTargetGroupJid(sock) : null) || null;
  }

  let parsed = { isAll: false, target: null, rawValue: null };
  let hasOverrideValue = false;
  if (overrideOptions && overrideOptions.minCourtsToKeep !== undefined) {
    hasOverrideValue = true;
    const rawT = overrideOptions.target !== undefined && overrideOptions.target !== null
      ? String(overrideOptions.target).replace(/^["']|["']$/g, '').trim()
      : '';
    parsed = {
      isAll: Boolean(overrideOptions.all) || /^all$/i.test(rawT),
      target: (rawT && !/^all$/i.test(rawT)) ? rawT : null,
      rawValue: overrideOptions.minCourtsToKeep
    };
  } else if (rawText) {
    parsed = parseMinKeepCourtsArgs(rawText);
  }
  if (overrideOptions?.all) parsed.isAll = true;

  if (!hasOverrideValue && (parsed.rawValue === null || parsed.rawValue === undefined || String(parsed.rawValue).trim() === '')) {
    return 'Please specify the minimum number of courts to keep, e.g. "!minkeepcourts 1", "!minkeepcourts 7pm 2", "!minkeepcourts off" (0), or "!minkeepcourts default".';
  }

  const parsedVal = groupsConfig.parseMinCourtsToKeep(parsed.rawValue);
  if (parsedVal === undefined) {
    return groupsConfig.formatInvalidMinCourtsToKeepError(parsed.rawValue);
  }

  const target = (!parsed.target && !parsed.isAll && context?.quotedPollId && activePolls?.has(context.quotedPollId))
    ? context.quotedPollId
    : parsed.target;

  const getSessionEntries = (pollId, pollState) => {
    if (pollState?.parentPollId && activePolls && typeof activePolls.entries === 'function') {
      const siblings = [...activePolls.entries()]
        .filter(([, s]) => s && s.parentPollId === pollState.parentPollId && s.status !== 'cancelled' && s.status !== 'expired')
        .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
      if (siblings.length > 0) return siblings;
    }
    return [[pollId, pollState]];
  };

  const resolveDefaultFloor = (primaryState) => {
    const sId = getPollScheduleId(primaryState, recurringPolls);
    const sc = sId && recurringPolls ? recurringPolls.get(sId) : null;
    if (typeof sc?.minCourtsToKeep === 'number' && Number.isInteger(sc.minCourtsToKeep)) {
      return sc.minCourtsToKeep;
    }
    return typeof groupsConfig.getMinCourtsToKeep === 'function'
      ? groupsConfig.getMinCourtsToKeep(primaryState?.remoteJid || effectiveChatId)
      : 0;
  };

  const applyMinCourts = (sessionEntries, primaryState) => {
    const effFloor = parsedVal !== null ? parsedVal : resolveDefaultFloor(primaryState);
    for (const [, s] of sessionEntries) {
      if (parsedVal !== null) {
        s.minCourtsToKeep = parsedVal;
      } else {
        delete s.minCourtsToKeep;
      }
      const bookedCnt = Array.isArray(s.prebookedCourts) ? s.prebookedCourts.length : 0;
      if (s.partialCourtReleasePending && bookedCnt <= effFloor) {
        const pendingMilestone = s.partialCourtReleasePending.milestone;
        s.partialCourtReleasePending = null;
        if (
          pendingMilestone !== undefined &&
          Array.isArray(s.courtReleaseWarningsSent) &&
          (!Array.isArray(s.courtReleasesDone) || !s.courtReleasesDone.includes(pendingMilestone))
        ) {
          s.courtReleaseWarningsSent = s.courtReleaseWarningsSent.filter((wm) => wm !== pendingMilestone);
        }
      }
    }
    return effFloor;
  };

  const formatFloorVal = (n) => (n === 0 ? '0 (Off)' : `${n} court${n === 1 ? '' : 's'}`);

  if (parsed.isAll && !target) {
    const adminCheckChat = effectiveChatId || originChatId || targetChatId;
    const isAdmin = await isUserAdmin(sock, adminCheckChat, senderJid);
    if (!isAdmin) {
      return '⚠️ Only group admins can update minimum courts to keep for all polls.';
    }
    if (!activePolls || typeof activePolls.entries !== 'function') {
      return 'ℹ️ No active polls found.';
    }
    const seenParents = new Set();
    const allCandidates = [];
    for (const [id, state] of activePolls.entries()) {
      if (!state) continue;
      if (effectiveChatId && state.remoteJid !== effectiveChatId) continue;
      if (state.status !== 'active' && state.status !== 'filled') continue;
      const entries = getSessionEntries(id, state);
      const [primaryId, primaryState] = entries[0];
      if (primaryState.parentPollId) {
        if (seenParents.has(primaryState.parentPollId)) continue;
        seenParents.add(primaryState.parentPollId);
      }
      const booked = Array.isArray(primaryState.prebookedCourts) ? primaryState.prebookedCourts : [];
      if (booked.length === 0) continue;
      allCandidates.push({ primaryId, primaryState, entries, booked });
    }

    if (allCandidates.length === 0) {
      return 'ℹ️ No active polls with pre-booked courts found.';
    }

    const toUpdate = allCandidates.filter(({ entries }) =>
      parsedVal === null
        ? entries.some(([, s]) => typeof s.minCourtsToKeep === 'number')
        : entries.some(([, s]) => s.minCourtsToKeep !== parsedVal)
    );
    if (toUpdate.length === 0) {
      if (parsedVal === null) {
        return '🛡️ All active polls with booked courts are already using the default minimum courts to keep setting.';
      }
      return `🛡️ Minimum courts to keep is already set to *${formatFloorVal(parsedVal)}* for all active polls with booked courts.`;
    }

    const updatedLabels = [];
    for (const { primaryId, primaryState, entries, booked } of toUpdate) {
      applyMinCourts(entries, primaryState);
      const label = primaryState.when || primaryState.name || primaryId;
      const courtList = booked.map((c) => formatCourtLabel(typeof c === 'string' ? c : c.court)).join(', ');
      updatedLabels.push(`"${label}" (${courtList})`);
    }
    if (persistPolls) persistPolls();
    console.log(`[poll] Updated minCourtsToKeep=${parsedVal === null ? 'default' : parsedVal} for ${toUpdate.length} poll(s) in ${effectiveChatId || targetChatId} by ${sender}`);
    if (parsedVal === null) {
      return `🛡️ Reset minimum courts to keep to default for ${updatedLabels.join(', ')}.`;
    }
    if (parsedVal === 0) {
      return `🛡️ Disabled minimum courts to keep (0) for ${updatedLabels.join(', ')}.\nAll unfilled extra courts will follow normal automatic cancellation checkpoints.`;
    }
    return `🛡️ Minimum courts to keep set to *${formatFloorVal(parsedVal)}* for ${updatedLabels.join(', ')}.\nAt least ${parsedVal} booked court${parsedVal === 1 ? '' : 's'} will be protected from low-vote automatic cancellation.`;
  }

  let matchedPollId = null;
  let matchedPollState = null;
  const restrictChatId = groupQueryChatId || (effectiveChatId && effectiveChatId.endsWith('@g.us') ? effectiveChatId : null);

  if (target && activePolls) {
    const tLower = target.toLowerCase().trim();
    const matchesChat = (state) => (!restrictChatId || state?.remoteJid === restrictChatId);

    for (const [id, state] of activePolls.entries()) {
      if (!matchesChat(state)) continue;
      if (id.toLowerCase() === tLower) {
        matchedPollId = id;
        matchedPollState = state;
        break;
      }
    }
    if (!matchedPollState) {
      const parentSiblings = [...activePolls.entries()]
        .filter(([, s]) => matchesChat(s) && s?.parentPollId && String(s.parentPollId).toLowerCase() === tLower)
        .sort((a, b) => (a[1].partNumber || 1) - (b[1].partNumber || 1));
      const activeSib = parentSiblings.find(([, s]) => s.status !== 'cancelled' && s.status !== 'expired') || parentSiblings[0];
      if (activeSib) {
        matchedPollId = activeSib[0];
        matchedPollState = activeSib[1];
      }
    }
    if (!matchedPollState) {
      const scopedMap = restrictChatId
        ? new Map([...activePolls.entries()].filter(([, s]) => s?.remoteJid === restrictChatId))
        : activePolls;
      const found = findSpecificPoll(target, scopedMap, recurringPolls);
      if (found) {
        matchedPollId = found.pollId;
        matchedPollState = found.pollState;
      } else {
        for (const [id, state] of activePolls.entries()) {
          if (!matchesChat(state)) continue;
          const pName = (state.name || '').toLowerCase();
          const pWhen = (state.when || '').toLowerCase();
          if (pName.includes(tLower) || pWhen.includes(tLower) || (pWhen && tLower.includes(pWhen))) {
            matchedPollId = id;
            matchedPollState = state;
            break;
          }
          if (state.type === 'multi_time' && Array.isArray(state.timeSlots) && matchTimeSlotsByQuery(state.timeSlots, target).length > 0) {
            matchedPollId = id;
            matchedPollState = state;
            break;
          }
        }
      }
    }
    if (!matchedPollState) {
      return `⚠️ No active match poll found matching "${target}". Use "!activepolls" or "!pollstatus" to check active polls.`;
    }
  } else if (activePolls) {
    const chatPolls = [];
    const seenParents = new Set();
    for (const [id, state] of activePolls.entries()) {
      const matchesChat = restrictChatId ? (state?.remoteJid === restrictChatId) : true;
      if (matchesChat && (state?.status === 'active' || state?.status === 'filled')) {
        if (state.parentPollId) {
          if (seenParents.has(state.parentPollId)) continue;
          seenParents.add(state.parentPollId);
        }
        chatPolls.push([id, state]);
      }
    }
    const pollsWithCourts = chatPolls.filter(([, s]) => Array.isArray(s.prebookedCourts) && s.prebookedCourts.length > 0);
    if (pollsWithCourts.length === 1) {
      [matchedPollId, matchedPollState] = pollsWithCourts[0];
    } else if (pollsWithCourts.length > 1) {
      const descriptions = pollsWithCourts.map(([id, state]) => `"${state.when || state.name || id}"`).join(', ');
      const sampleTarget = pollsWithCourts[0][1].when || pollsWithCourts[0][0];
      return `Please specify which poll to set minimum courts to keep for: ${descriptions}. Example: "!minkeepcourts ${sampleTarget} 1" or "!minkeepcourts all 1"`;
    } else if (chatPolls.length === 1) {
      [matchedPollId, matchedPollState] = chatPolls[0];
    } else if (chatPolls.length > 1) {
      return 'ℹ️ None of the active polls in this chat have pre-booked courts managed by automatic court cancellation.';
    } else if (restrictChatId && latestPollIdByChat?.get(restrictChatId) && activePolls.has(latestPollIdByChat.get(restrictChatId))) {
      const latestId = latestPollIdByChat.get(restrictChatId);
      matchedPollId = latestId;
      matchedPollState = activePolls.get(latestId);
    }
  }

  if (!matchedPollState) {
    return '⚠️ No active match poll found in this chat.';
  }

  const sessionEntries = getSessionEntries(matchedPollId, matchedPollState);
  const [primaryPollId, primaryPollState] = sessionEntries[0];
  const schedId = getPollScheduleId(primaryPollState, recurringPolls);
  const sched = schedId && recurringPolls ? recurringPolls.get(schedId) : null;
  const isSchedCreator = sched?.creator ? isSameUser(sched.creator.jid, senderJid, sched.creator.name, sender) : false;
  const isPollCreator = sessionEntries.some(([, s]) => {
    const c = s?.creator || s?.createdBy || null;
    return c ? isSameUser(c.jid, senderJid, c.name, sender) : false;
  });
  const pollChatId = primaryPollState.remoteJid || effectiveChatId || originChatId || targetChatId;
  const isAdmin = await isUserAdmin(sock, pollChatId, senderJid);

  if (!isSchedCreator && !isPollCreator && !isAdmin) {
    return '⚠️ Only the poll creator or group admins can change minimum courts to keep for this poll.';
  }

  const pollLabel = primaryPollState.when || primaryPollState.name || primaryPollId;
  if (sessionEntries.every(([, s]) => s.status === 'cancelled')) {
    return `ℹ️ Poll "${pollLabel}" was cancelled.`;
  }
  if (sessionEntries.every(([, s]) => s.status === 'expired')) {
    return `ℹ️ Poll "${pollLabel}" has expired (scheduled match play time has passed).`;
  }
  if (sessionEntries.every(([, s]) => s.status === 'resolved')) {
    return `ℹ️ Poll "${pollLabel}" has already been resolved and drawn.`;
  }
  if (sessionEntries.every(([, s]) => s.status === 'stopped')) {
    return `ℹ️ Voting is stopped for "${pollLabel}", so automatic court cancellation is already halted.`;
  }

  const bookedCourts = Array.isArray(primaryPollState.prebookedCourts) ? primaryPollState.prebookedCourts : [];
  if (bookedCourts.length === 0) {
    return `ℹ️ Poll "${pollLabel}" has no pre-booked courts, so automatic court cancellation isn't active for it.`;
  }

  const courtNames = bookedCourts.map((c) => formatCourtLabel(typeof c === 'string' ? c : c.court)).join(', ');
  const defaultFloor = resolveDefaultFloor(primaryPollState);

  if (parsedVal === null) {
    if (sessionEntries.every(([, s]) => typeof s.minCourtsToKeep !== 'number')) {
      return `🛡️ Poll "${pollLabel}" (${courtNames}) is already using the default minimum courts to keep (*${formatFloorVal(defaultFloor)}*).`;
    }
    applyMinCourts(sessionEntries, primaryPollState);
    if (persistPolls) persistPolls();
    console.log(`[poll] Reset minCourtsToKeep to default (${defaultFloor}) for poll ${primaryPollId} ("${pollLabel}") in ${pollChatId} by ${sender}`);
    return `🛡️ Reset minimum courts to keep for "${pollLabel}" (${courtNames}) to default (*${formatFloorVal(defaultFloor)}*).`;
  }

  if (sessionEntries.every(([, s]) => s.minCourtsToKeep === parsedVal)) {
    return `🛡️ Minimum courts to keep is already set to *${formatFloorVal(parsedVal)}* for "${pollLabel}" (${courtNames}).`;
  }

  applyMinCourts(sessionEntries, primaryPollState);
  if (persistPolls) persistPolls();
  console.log(`[poll] Set minCourtsToKeep=${parsedVal} for poll ${primaryPollId} ("${pollLabel}") in ${pollChatId} by ${sender}`);

  if (parsedVal === 0) {
    return `🛡️ Disabled minimum courts to keep (0) for "${pollLabel}" (${courtNames}).\nAll unfilled courts will follow normal automatic cancellation checkpoints.`;
  }
  const exceedNote = parsedVal > bookedCourts.length
    ? `\n(All ${bookedCourts.length} currently booked court${bookedCourts.length === 1 ? '' : 's'} will be protected from low-vote automatic cancellation.)`
    : `\nAt least ${parsedVal} booked court${parsedVal === 1 ? '' : 's'} will be protected from low-vote automatic cancellation; courts above ${parsedVal} still follow normal vote checkpoints.`;
  return `🛡️ Minimum courts to keep set to *${formatFloorVal(parsedVal)}* for "${pollLabel}" (${courtNames}).${exceedNote}`;
}

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

async function preBookCourtsForMatch({
  sock,
  remoteJid,
  targetDateMDY,
  queryTime,
  court = null,
  targetCourt = null,
  strictCourt = false,
  size = null,
  isAuto = false,
  preBookCourts = null,
  bookingPlayers = null,
  creatorName = 'Member',
  creatorJid = null,
  playersPerCourt: explicitPlayersPerCourt = null,
  existingAdvanceBookedCourts = null,
  existingPrebookedCourts = null,
  isAdvanceBooking = false,
  minAvailableMinutes = null,
  bookingDuration = null,
  duration = null,
  lookAround = null,
  retryDelayMs = null,
  maxCourts = null,
  excludeCourts = null,
  skippedCourts = null,
  courtPreference = null,
  bookingCourtPreference = null,
  closedTimes = null,
  excludeJids = []
}) {
  const advanceBookedCourts = Array.isArray(existingAdvanceBookedCourts) ? [...existingAdvanceBookedCourts] : [];
  const prebookedCourts = Array.isArray(existingPrebookedCourts) ? [...existingPrebookedCourts] : [];
  const normalizeTimeKey = (t) => (typeof scvcc.normalizeGridTime === 'function' ? scvcc.normalizeGridTime(t) : null) || String(t || '').trim().toLowerCase();
  const closedTimesMap = new Map();
  if (Array.isArray(closedTimes)) {
    for (const ct of closedTimes) {
      const rawT = typeof ct === 'string' ? ct : ct?.time;
      if (!rawT) continue;
      const k = normalizeTimeKey(rawT);
      if (k && !closedTimesMap.has(k)) {
        closedTimesMap.set(k, {
          time: rawT,
          title: (typeof ct === 'object' ? ct?.title : null) || null
        });
      }
    }
  }

  if (!groupsConfig.isCourtBookingEnabled(remoteJid)) {
    return { advanceBookedCourts, prebookedCourts, closedTimes: [...closedTimesMap.values()], clubClosed: false, clubClosedTitle: null };
  }

  const rawPreBookCourtPref = courtPreference || bookingCourtPreference;
  const effectiveCourtPreference = (rawPreBookCourtPref && (Array.isArray(rawPreBookCourtPref) ? rawPreBookCourtPref.length > 0 : Boolean(rawPreBookCourtPref)))
    ? normalizeCourtPreference(rawPreBookCourtPref)
    : groupsConfig.getBookingCourtPreference(remoteJid);

  const groupCfg = groupsConfig.getGroupConfig(remoteJid);
  const sport = groupCfg?.sport || 'tennis';
  const effectiveDurationMins =
    normalizeBookingDuration(bookingDuration || duration) ||
    normalizeBookingDuration(minAvailableMinutes) ||
    groupsConfig.getDefaultBookingDuration(remoteJid) ||
    90;
  const effectiveMinAvailableMins = (typeof minAvailableMinutes === 'number' && minAvailableMinutes > 0) ? minAvailableMinutes : effectiveDurationMins;
  const scvccDurationStr = formatScvccDuration(effectiveDurationMins);

  const playersPerCourt = (explicitPlayersPerCourt && parseInt(explicitPlayersPerCourt, 10) > 0)
    ? parseInt(explicitPlayersPerCourt, 10)
    : ((!isAuto && size && parseInt(size, 10) === 2) ? 2 : 4);
  let targetCourtsCount = 1;
  const explicitCourts = (preBookCourts !== undefined && preBookCourts !== null && parseInt(preBookCourts, 10) > 0)
    ? parseInt(preBookCourts, 10)
    : null;
  const explicitMax = (maxCourts !== undefined && maxCourts !== null && parseInt(maxCourts, 10) > 0)
    ? parseInt(maxCourts, 10)
    : null;
  const capMaxCourts = explicitMax || ((groupCfg?.maxCourts !== undefined && groupCfg?.maxCourts !== null && parseInt(groupCfg.maxCourts, 10) > 0)
    ? parseInt(groupCfg.maxCourts, 10)
    : null);

  const isNumericSize = size && parseInt(size, 10) > 0 && String(size).toLowerCase() !== "auto";
  if (isNumericSize) {
    const numPlayers = parseInt(size, 10);
    targetCourtsCount = explicitCourts || explicitMax || Math.max(1, Math.ceil(numPlayers / playersPerCourt));
    if (capMaxCourts) {
      targetCourtsCount = Math.min(targetCourtsCount, capMaxCourts);
    }
  } else {
    const cfgCourts = (groupCfg?.preBookCourts !== undefined && groupCfg?.preBookCourts !== null && parseInt(groupCfg.preBookCourts, 10) > 0)
      ? parseInt(groupCfg.preBookCourts, 10)
      : (groupCfg?.preBookCourtsCount !== undefined && groupCfg?.preBookCourtsCount !== null && parseInt(groupCfg.preBookCourtsCount, 10) > 0
        ? parseInt(groupCfg.preBookCourtsCount, 10)
        : null);

    targetCourtsCount = explicitCourts || explicitMax || cfgCourts || 0;
    if (capMaxCourts && targetCourtsCount > 0) {
      targetCourtsCount = Math.min(targetCourtsCount, capMaxCourts);
    }
  }

  if (targetCourtsCount <= 0) {
    console.log(`[poll] Pre-book court calculation for ${remoteJid}: targetCourtsCount is 0 (opt-in poll without explicit preBookCourts). Skipping booking.`);
    return { advanceBookedCourts, prebookedCourts };
  }

  console.log(`[poll] Pre-book court calculation for ${remoteJid}: size=${size}, isAuto=${isAuto}, targetCourtsCount=${targetCourtsCount}`);

  const shuffleArray = (arr) => {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  };

  const directNames = groupCfg?.directCourtBookingAccounts || [];
  const directBookingPlayers = [];
  const directKeysSet = new Set();
  for (const name of directNames) {
    const resolved = namesStore.resolveFullName(name);
    const key = resolved.toLowerCase().trim();
    if (!directBookingPlayers.some((dp) => dp.toLowerCase().trim() === key)) {
      directBookingPlayers.push(resolved);
    }
    directKeysSet.add(key);
  }

  let rawPool = [];
  if (bookingPlayers) {
    rawPool = Array.isArray(bookingPlayers) ? bookingPlayers : (typeof bookingPlayers === 'string' ? bookingPlayers.split(/[,;]+/).map((s) => s.trim()).filter(Boolean) : []);
  }
  if (!rawPool || rawPool.length === 0) {
    rawPool = groupsConfig.getDefaultBookingPlayers(remoteJid);
  }
  if (!rawPool || rawPool.length === 0) {
    rawPool = [creatorName || 'Member'];
  }

  const seenTeammateNames = new Set();
  const defaultBookingPool = [];
  for (const p of rawPool) {
    if (!p) continue;
    const names = Array.isArray(p) ? p : [p];
    for (const nameItem of names) {
      if (!nameItem || typeof nameItem !== "string") continue;
      const resolved = namesStore.resolveFullName(nameItem) || nameItem;
      const key = resolved.toLowerCase().trim();
      if (!directKeysSet.has(key) && !seenTeammateNames.has(key)) {
        seenTeammateNames.add(key);
        defaultBookingPool.push(resolved);
      }
    }
  }

  const bookedPlayerKeys = new Set();
  for (const b of advanceBookedCourts) {
    if (Array.isArray(b.players)) {
      for (const p of b.players) {
        if (p) bookedPlayerKeys.add(p.toLowerCase().trim());
      }
    }
  }
  for (const pb of prebookedCourts) {
    if (Array.isArray(pb.players)) {
      for (const p of pb.players) {
        if (p) bookedPlayerKeys.add(p.toLowerCase().trim());
      }
    }
    if (pb.player) {
      bookedPlayerKeys.add(pb.player.toLowerCase().trim());
    }
    if (pb.fullName) {
      const splitNames = pb.fullName.split(/[,;&+]|\band\b/i).map((s) => s.trim()).filter(Boolean);
      for (const name of splitNames) {
        bookedPlayerKeys.add(name.toLowerCase().trim());
      }
    }
  }
  let availableDirectAccounts = shuffleArray(directBookingPlayers).filter((p) => !bookedPlayerKeys.has(p.toLowerCase().trim()));

  const uniqueSecuredCourts = new Set([
    ...advanceBookedCourts.map((b) => b.court?.toLowerCase().trim()).filter(Boolean),
    ...prebookedCourts.map((b) => b.court?.toLowerCase().trim()).filter(Boolean)
  ]);
  const alreadyBookedCount = uniqueSecuredCourts.size;
  if (alreadyBookedCount >= targetCourtsCount) {
    console.log(`[poll] Target courts count (${targetCourtsCount}) already reached for ${remoteJid} on ${targetDateMDY} (${alreadyBookedCount} secured: ${[...uniqueSecuredCourts].join(', ')}).`);
    return { advanceBookedCourts, prebookedCourts, closedTimes: [...closedTimesMap.values()], clubClosed: false, clubClosedTitle: null };
  }

  const candidateTimes = getCandidateTimes(queryTime, lookAround);
  console.log(`[poll] Pre-book candidate times with look around (${lookAround || 0}m):`, candidateTimes);

  for (const currentTime of candidateTimes) {
    const timeKey = normalizeTimeKey(currentTime);
    if (closedTimesMap.has(timeKey)) {
      const knownClosed = closedTimesMap.get(timeKey);
      console.log(`[poll] Skipping pre-booking for ${remoteJid} on ${targetDateMDY} at ${currentTime}: club is closed${knownClosed?.title ? ` (${knownClosed.title})` : ''}.`);
      continue;
    }

    const currentUniqueSecured = new Set([
      ...advanceBookedCourts.map((b) => b.court?.toLowerCase().trim()).filter(Boolean),
      ...prebookedCourts.map((b) => b.court?.toLowerCase().trim()).filter(Boolean)
    ]);
    const currentBookedCount = currentUniqueSecured.size;
    if (currentBookedCount >= targetCourtsCount) {
      console.log(`[poll] Target courts count (${targetCourtsCount}) already reached for ${remoteJid} on ${targetDateMDY} (${currentBookedCount} secured: ${[...currentUniqueSecured].join(', ')}).`);
      break;
    }

    const neededCourts = targetCourtsCount - currentBookedCount;
    for (let c = 0; c < neededCourts; c++) {
      const courtIdx = currentBookedCount + c;
      let courtBooked = false;
      let hitClubClosed = false;
      const MAX_RETRIES = 3;
      const RETRY_DELAY_MS = retryDelayMs !== null ? retryDelayMs : ((process.env.NODE_ENV === 'test' || process.env.npm_lifecycle_event === 'test' || process.execArgv.includes('--test') || Boolean(process.env.NODE_TEST_CONTEXT) || typeof describe === 'function') ? 10 : 45 * 1000);
      const MAX_ATTEMPTS = 1 + MAX_RETRIES;
      const triedSetsForCourt = new Set();

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const unbookedDirect = availableDirectAccounts.filter((p) => !bookedPlayerKeys.has(p.toLowerCase().trim()));
        let unbookedTeammates = defaultBookingPool.filter((p) => !bookedPlayerKeys.has(p.toLowerCase().trim()));

        let p1 = null;
        if (unbookedDirect.length > 0) {
          const shuffledDirect = shuffleArray(unbookedDirect);
          p1 = shuffledDirect[0];
        } else {
          const shuffledTeammates = shuffleArray(unbookedTeammates);
          p1 = shuffledTeammates[0] || (creatorName || 'Member');
        }

        const availableTeammates = unbookedTeammates.filter((p) => p.toLowerCase().trim() !== p1.toLowerCase().trim());
        const neededTeammates = Math.max(0, playersPerCourt - 1);
        let selectedTeammates = [];

        if (availableTeammates.length > 0 && neededTeammates > 0) {
          let foundNewCombo = false;
          for (let sampleTry = 0; sampleTry < 15; sampleTry++) {
            const shuffledTeammates = shuffleArray(availableTeammates);
            const candidateTeammates = shuffledTeammates.slice(0, neededTeammates);
            const setSig = [p1, ...candidateTeammates].map((x) => x.toLowerCase().trim()).sort().join('|');
            if (!triedSetsForCourt.has(setSig)) {
              selectedTeammates = candidateTeammates;
              triedSetsForCourt.add(setSig);
              foundNewCombo = true;
              break;
            }
          }
          if (!foundNewCombo) {
            selectedTeammates = shuffleArray(availableTeammates).slice(0, neededTeammates);
            const setSig = [p1, ...selectedTeammates].map((x) => x.toLowerCase().trim()).sort().join('|');
            triedSetsForCourt.add(setSig);
          }
        } else {
          const setSig = [p1].map((x) => x.toLowerCase().trim()).join('|');
          triedSetsForCourt.add(setSig);
        }

        const currentCourtPlayers = [p1, ...selectedTeammates];
        const retryLabel = attempt > 1 ? ` (retry ${attempt - 1}/${MAX_RETRIES})` : '';
        console.log(`[poll] Pre-booking court ${courtIdx + 1}/${targetCourtsCount}${retryLabel} for ${remoteJid} on ${targetDateMDY} at ${currentTime} with players:`, currentCourtPlayers);

        try {
          const rawExcluded = [
            ...(Array.isArray(excludeCourts) ? excludeCourts : (excludeCourts ? [excludeCourts] : [])),
            ...(Array.isArray(skippedCourts) ? skippedCourts : (skippedCourts ? [skippedCourts] : []))
          ];
          const alreadyBookedCourtNames = [
            ...advanceBookedCourts.map((b) => b.court).filter(Boolean),
            ...prebookedCourts.map((b) => b.court).filter(Boolean),
            ...rawExcluded
          ];
          const requestedSpecificCourt = (court || targetCourt) ? formatCourtLabel(court || targetCourt) : null;
          const isRequestedCourtAlreadySecured = requestedSpecificCourt
            ? advanceBookedCourts.some((b) => formatCourtLabel(b.court).toLowerCase() === requestedSpecificCourt.toLowerCase()) ||
              prebookedCourts.some((b) => formatCourtLabel(b.court).toLowerCase() === requestedSpecificCourt.toLowerCase())
            : true;
          const specificCourt = (!isRequestedCourtAlreadySecured && c === 0) ? (court || targetCourt) : null;
          const useStrictCourt = Boolean(strictCourt && specificCourt);
          const bookRes = await scvcc.bookCourt({
            when: targetDateMDY,
            date: targetDateMDY,
            time: currentTime,
            court: specificCourt,
            strictCourt: useStrictCourt,
            minAvailableMinutes: effectiveMinAvailableMins,
            duration: scvccDurationStr,
            players: currentCourtPlayers,
            requester: currentCourtPlayers[0] || creatorName || 'Member',
            requestedBy: creatorName || 'Member',
            sport,
            chatId: remoteJid,
            courtPreference: effectiveCourtPreference,
            excludeCourts: alreadyBookedCourtNames
          });

          if (bookRes && bookRes.success) {
            advanceBookedCourts.push({
              court: bookRes.court,
              players: bookRes.players || currentCourtPlayers,
              date: bookRes.date,
              time: bookRes.time || currentTime,
              reservationId: bookRes.reservationId || null,
              duration: bookRes.duration || scvccDurationStr,
              partySize: bookRes.partySize || (playersPerCourt === 2 ? 'Singles' : 'Doubles')
            });
            prebookedCourts.push({
              court: bookRes.court,
              player: currentCourtPlayers[0] || creatorName || 'Member',
              fullName: (currentCourtPlayers && currentCourtPlayers.length > 0) ? currentCourtPlayers.join(', ') : (creatorName || 'Member'),
              time: bookRes.time || currentTime
            });

            currentCourtPlayers.forEach((p) => bookedPlayerKeys.add(p.toLowerCase().trim()));
            availableDirectAccounts = availableDirectAccounts.filter((p) => p.toLowerCase().trim() !== p1.toLowerCase().trim());

            if (sock && remoteJid && bookRes.message) {
              await sendBookingNotifications(sock, remoteJid, bookRes.message, excludeJids);
            }

            courtBooked = true;
            break;
          } else {
            if (bookRes && bookRes.clubClosed) {
              hitClubClosed = true;
              closedTimesMap.set(timeKey, {
                time: bookRes.time || currentTime,
                title: bookRes.clubClosedTitle || null
              });
              console.warn(`[poll] Club is closed at ${currentTime}${bookRes.clubClosedTitle ? ` (${bookRes.clubClosedTitle})` : ''}; stopping pre-booking attempts for this time.`);
              break;
            }
            if (bookRes && bookRes.courtUnavailable) {
              console.warn(`[poll] No matching court available at ${currentTime}${specificCourt ? ` for ${specificCourt}` : ''}; skipping player retries for this time.`);
              break;
            }
            console.warn(`[poll] Advance court booking failed for court ${courtIdx + 1}/${targetCourtsCount} at ${currentTime}${retryLabel}:`, bookRes?.message);
          }
        } catch (bookErr) {
          console.error(`[poll] Error during advance court booking for court ${courtIdx + 1}/${targetCourtsCount} at ${currentTime}${retryLabel}:`, bookErr.message);
        }

        if (!courtBooked && !hitClubClosed && attempt <= MAX_RETRIES) {
          console.log(`[poll] Waiting 45s before retrying court ${courtIdx + 1}/${targetCourtsCount} with another set of random players...`);
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
      }

      if (!courtBooked) {
        if (hitClubClosed) {
          console.warn(`[poll] Skipping remaining court attempts at ${currentTime} because club is closed.`);
        } else {
          console.warn(`[poll] Advance court booking failed for court ${courtIdx + 1}/${targetCourtsCount} at ${currentTime} after all ${MAX_ATTEMPTS} attempts. Will try next candidate time if available.`);
        }
        break; // break to try next currentTime in candidateTimes
      }
    }
  }

  const finalClosedTimes = [...closedTimesMap.values()];
  const allTimesClosed = candidateTimes.length > 0 && candidateTimes.every((t) => closedTimesMap.has(normalizeTimeKey(t)));
  const firstClosedTitle = finalClosedTimes.find((ct) => ct.title)?.title || null;

  if (!isAdvanceBooking && sock && remoteJid) {
    const currentSecuredCount = new Set([
      ...advanceBookedCourts.map((b) => b.court?.toLowerCase().trim()).filter(Boolean),
      ...prebookedCourts.map((b) => b.court?.toLowerCase().trim()).filter(Boolean)
    ]).size;
    const isAllBooked = currentSecuredCount >= targetCourtsCount && targetCourtsCount > 0;
    const summaryMsg = scvcc.buildBookingSummaryMessage({
      targetDateMDY,
      queryTime,
      sport,
      targetCourtsCount,
      advanceBookedCourts,
      prebookedCourts,
      isExhausted: !isAllBooked && !allTimesClosed,
      clubClosed: allTimesClosed && currentSecuredCount === 0,
      clubClosedTitle: firstClosedTitle
    });
    console.log(`[poll] Sending booking summary notification for ${remoteJid}:\n${summaryMsg}`);
    await sendBookingNotifications(sock, remoteJid, summaryMsg);
  }

  return {
    advanceBookedCourts,
    prebookedCourts,
    closedTimes: finalClosedTimes,
    clubClosed: allTimesClosed,
    clubClosedTitle: firstClosedTitle
  };
}

function normalizeCourtPreference(pref) {
  if (!pref) return [];
  if (Array.isArray(pref)) {
    return pref.map((p) => String(p).trim()).filter(Boolean);
  }
  if (typeof pref === "string") {
    return pref
      .replace(/^\[|\]$/g, "")
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [String(pref).trim()];
}

function getCourtPreferenceRank(courtIdentifierOrObj, preferences) {
  if (!preferences || !Array.isArray(preferences) || preferences.length === 0) return 999999;
  const courtStr = typeof courtIdentifierOrObj === "string"
    ? courtIdentifierOrObj
    : (courtIdentifierOrObj?.court || courtIdentifierOrObj?.courtName || courtIdentifierOrObj?.name || "");
  const cName = courtStr.toLowerCase().trim();
  const cNum = courtStr.match(/\d+/)?.[0];
  const rId = String(courtIdentifierOrObj?.resourceId || "");

  for (let i = 0; i < preferences.length; i++) {
    const pref = String(preferences[i]).toLowerCase().trim();
    const prefNum = pref.match(/\d+/)?.[0];
    if (pref === cName || pref.replace(/\s+/g, "") === cName.replace(/\s+/g, "")) return i;
    if (rId && pref === rId) return i;
    if (cNum && (pref === cNum || prefNum === cNum)) return i;
  }
  return 999999;
}

function sortCourtsByPreference(courtsList, preferences) {
  if (!Array.isArray(courtsList) || courtsList.length <= 1) return courtsList;
  if (!preferences || !Array.isArray(preferences) || preferences.length === 0) return courtsList;
  return [...courtsList].sort((a, b) => {
    const rankA = getCourtPreferenceRank(a, preferences);
    const rankB = getCourtPreferenceRank(b, preferences);
    return rankA - rankB;
  });
}

function formatCourtLabel(court) {
  if (!court) return 'Court';
  const str = String(court).trim();
  const m = str.match(/^(?:court|ct)\s*(\d+)/i) || str.match(/^c(\d+)$/i);
  if (m) {
    return `Court ${m[1]}`;
  }
  if (/^\d+$/.test(str)) {
    return `Court ${str}`;
  }
  return str;
}

/**
 * Books an available court on demand when player openings fall below 3.
 * If booking fails, posts a message to the group that the court is no longer available,
 * sets pollState.slotLimit to the valid number of slots, and notifies voters on invalid slots.
 */
async function handleOnDemandCourtBooking(sock, pollId, pollState, aggregated, context = {}, options = {}) {
  if (pollState.onDemandBookingInProgress && pollState._bookingActive) return;
  const entryNowMs = resolveContextNowMs(context);
  if (
    pollState.status === 'cancelled' ||
    pollState.status === 'expired' ||
    hasPollPlayStarted(pollState, { pollId, messageStore: context?.messageStore, activePolls: context?.activePolls, nowMs: entryNowMs })
  ) {
    pollState.onDemandBookingInProgress = false;
    pollState._bookingActive = false;
    return;
  }

  const isRebooking = Boolean(options.isRebooking);
  const targetCourtParam = options.targetCourt || null;
  const hasUnbooked = Array.isArray(pollState.unbookedCourts) && pollState.unbookedCourts.length > 0;
  const hasTentative = Array.isArray(pollState.tentativeCourts) && pollState.tentativeCourts.length > 0;

  if (isRebooking && !targetCourtParam) return;
  if (!isRebooking && !hasUnbooked && !hasTentative) return;

  pollState.onDemandBookingInProgress = true;
  pollState._bookingActive = true;
  const remoteJid = pollState.remoteJid;
  const effectiveCourtPreference = (pollState.bookingCourtPreference && pollState.bookingCourtPreference.length > 0)
    ? pollState.bookingCourtPreference
    : groupsConfig.getBookingCourtPreference(remoteJid);
  if (Array.isArray(pollState.unbookedCourts) && pollState.unbookedCourts.length > 1) {
    pollState.unbookedCourts = sortCourtsByPreference(pollState.unbookedCourts, effectiveCourtPreference);
  }
  if (Array.isArray(pollState.tentativeCourts) && pollState.tentativeCourts.length > 1) {
    pollState.tentativeCourts = sortCourtsByPreference(pollState.tentativeCourts, effectiveCourtPreference);
  }
  const playersPerCourt = pollState.courtBookingType === 'singles' ? 2 : 4;
  const sport = 'tennis';
  const effectiveBookingDuration = normalizeBookingDuration(pollState.bookingDuration) || groupsConfig.getDefaultBookingDuration(remoteJid) || 90;
  const scvccDurationStr = formatScvccDuration(effectiveBookingDuration);

  try {
    const targetDateMDY = pollState.targetDateMDY || scvcc.resolveDateToMDY(pollState.playAt || pollState.when || 'today');
    let queryTime = pollState.queryTime;
    if (!queryTime && pollState.playAt) {
      const sjParts = getSanJoseParts(new Date(pollState.playAt));
      const h = sjParts.hour === 0 ? 12 : (sjParts.hour > 12 ? sjParts.hour - 12 : sjParts.hour);
      const m = String(sjParts.minute).padStart(2, '0');
      const ampm = sjParts.hour >= 12 ? 'pm' : 'am';
      queryTime = `${h}:${m}${ampm}`;
    }

    const groupCfg = groupsConfig.getGroupConfig(remoteJid);
    const lookAroundMins = parseLookAround(pollState.lookAround || groupCfg?.lookAround || null);
    const baseCandidateTimes = getCandidateTimes(queryTime, lookAroundMins);
    const normalizeTimeKey = (t) => (typeof scvcc.normalizeGridTime === 'function' ? scvcc.normalizeGridTime(t) : null) || String(t || '').trim().toLowerCase();
    const detectClosedSafe = typeof scvcc.detectClubClosed === 'function' ? scvcc.detectClubClosed : () => ({ clubClosed: false, title: null });
    const closedTimeKeys = new Set();
    if (Array.isArray(pollState.closedTimes)) {
      for (const ct of pollState.closedTimes) {
        const rawT = typeof ct === 'string' ? ct : ct?.time;
        if (rawT) closedTimeKeys.add(normalizeTimeKey(rawT));
      }
    }
    const recordClosedTime = (timeStr, title = null) => {
      const k = normalizeTimeKey(timeStr);
      if (!k || closedTimeKeys.has(k)) return;
      closedTimeKeys.add(k);
      if (!Array.isArray(pollState.closedTimes)) pollState.closedTimes = [];
      pollState.closedTimes.push({ time: timeStr, title: title || null });
    };

    // Cache availability calls by time to avoid duplicate requests during this booking pass
    const availCache = new Map();
    const getAvailForTime = async (t) => {
      if (!t) return null;
      if (availCache.has(t)) return availCache.get(t);
      const res = await scvcc.checkCourtAvailability({ when: targetDateMDY, time: t, sport, chatId: remoteJid }).catch(() => null);
      availCache.set(t, res);
      return res;
    };

    // Helper: determine candidate times to try for a specific court object
    const getCandidateTimesForCourt = (courtObj) => {
      let knownTime = courtObj?.time || null;
      if (!knownTime && courtObj?.court && pollState.name) {
        const courtLabel = formatCourtLabel(courtObj.court);
        const escaped = courtLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const m = pollState.name.match(new RegExp(`${escaped}\\s*\\(([^)]+)\\)`, 'i'));
        if (m && parseTimeString(m[1].trim())) {
          knownTime = m[1].trim();
        }
      }

      if (knownTime) {
        const normKnown = parseTimeString(knownTime)?.formatted || knownTime;
        const others = baseCandidateTimes.filter((t) => {
          const normT = parseTimeString(t)?.formatted || t;
          return normT.toLowerCase() !== normKnown.toLowerCase();
        });
        return [knownTime, ...others];
      }

      return baseCandidateTimes.length > 0 ? baseCandidateTimes : [queryTime];
    };

    // 1. Identify players already on prebooked courts bookings to exclude them
    const bookedPlayerKeys = new Set();
    if (Array.isArray(pollState.advanceBookedCourts)) {
      for (const b of pollState.advanceBookedCourts) {
        if (Array.isArray(b.players)) {
          for (const p of b.players) {
            if (p) {
              bookedPlayerKeys.add(p.toLowerCase().trim());
              const resolved = namesStore.resolveFullName(p);
              if (resolved) bookedPlayerKeys.add(resolved.toLowerCase().trim());
            }
          }
        }
        if (b.requester) {
          bookedPlayerKeys.add(b.requester.toLowerCase().trim());
          const resolved = namesStore.resolveFullName(b.requester);
          if (resolved) bookedPlayerKeys.add(resolved.toLowerCase().trim());
        }
      }
    }
    if (Array.isArray(pollState.prebookedCourts)) {
      for (const pb of pollState.prebookedCourts) {
        if (pb.player) {
          bookedPlayerKeys.add(pb.player.toLowerCase().trim());
          const resolved = namesStore.resolveFullName(pb.player);
          if (resolved) bookedPlayerKeys.add(resolved.toLowerCase().trim());
        }
        if (pb.fullName) {
          const names = String(pb.fullName).split(/[,;]+/).map((s) => s.trim()).filter(Boolean);
          for (const n of names) {
            bookedPlayerKeys.add(n.toLowerCase().trim());
            const resolved = namesStore.resolveFullName(n);
            if (resolved) bookedPlayerKeys.add(resolved.toLowerCase().trim());
          }
        }
      }
    }

    // 2. Collect players that have voted so far
    const votedPlayers = [];
    if (Array.isArray(aggregated)) {
      for (const opt of aggregated) {
        if (!opt || !Array.isArray(opt.voters)) continue;
        if (/^(no|out|can't play|cannot play)$/i.test(opt.name.trim())) continue;
        for (const vJid of opt.voters) {
          const pName = nameFor(vJid);
          if (pName && !ratings.isPlaceholder(pName)) {
            votedPlayers.push(pName);
          }
        }
      }
    }
    const tempRoster = resolveFixedPollRoster(pollState, aggregated);
    if (Array.isArray(tempRoster?.allPlayers)) {
      for (const p of tempRoster.allPlayers) {
        if (p && !ratings.isPlaceholder(p) && !votedPlayers.includes(p)) {
          votedPlayers.push(p);
        }
      }
    }

    // 3. Collect default booking players
    let rawDefaultPool = [];
    if (pollState.bookingPlayers) {
      rawDefaultPool = Array.isArray(pollState.bookingPlayers)
        ? pollState.bookingPlayers
        : (typeof pollState.bookingPlayers === 'string' ? pollState.bookingPlayers.split(/[,;]+/).map((s) => s.trim()).filter(Boolean) : []);
    }
    if (!rawDefaultPool || rawDefaultPool.length === 0) {
      rawDefaultPool = groupsConfig.getDefaultBookingPlayers(remoteJid) || [];
    }

    // 4. Build candidate booking pool (voted players + default booking players, excluding prebooked courts players)
    const candidateBookingPool = [];
    const seenCandidateKeys = new Set();

    const addCandidate = (name) => {
      if (!name) return;
      const resolved = namesStore.resolveFullName(name);
      const key = resolved.toLowerCase().trim();
      if (bookedPlayerKeys.has(key)) return; // Exclude players on prebooked courts
      if (seenCandidateKeys.has(key)) return;
      seenCandidateKeys.add(key);
      candidateBookingPool.push(resolved);
    };

    for (const p of votedPlayers) {
      addCandidate(p);
    }
    for (const p of rawDefaultPool) {
      addCandidate(p);
    }

    // 5. Direct booking accounts
    const directNames = groupCfg?.directCourtBookingAccounts || [];
    const directBookingPlayers = [];
    for (const name of directNames) {
      const resolved = namesStore.resolveFullName(name);
      const key = resolved.toLowerCase().trim();
      if (!bookedPlayerKeys.has(key) && !directBookingPlayers.some((dp) => dp.toLowerCase().trim() === key)) {
        directBookingPlayers.push(resolved);
      }
    }

    // Exclude other courts from SCVCC so only target court can be booked
    const alreadyBookedCourtNames = (pollState.advanceBookedCourts || []).map((b) => b.court);
    if (Array.isArray(pollState.prebookedCourts)) {
      alreadyBookedCourtNames.push(...pollState.prebookedCourts.map((pb) => pb.court));
    }

    const MAX_RETRIES = 2;
    const MAX_ATTEMPTS = 1 + MAX_RETRIES;
    const RETRY_DELAY_MS = (process.env.NODE_ENV === 'test' || typeof describe === 'function') ? 10 : 2000;

    // Helper: is a court free on SCVCC
    const isCourtFree = (courtName, slotCourts) => {
      if (!courtName || !Array.isArray(slotCourts)) return false;
      const targetLabel = formatCourtLabel(courtName).toLowerCase();
      const c = slotCourts.find((sc) => sc.court && formatCourtLabel(sc.court).toLowerCase() === targetLabel);
      if (!c) return false;
      const effectiveMins = Math.max(c.availableMinutes || 0, c.overrideAvailableMinutes || 0);
      if (c.status === 'available') {
        return c.availableMinutes == null || effectiveMins >= effectiveBookingDuration;
      }
      if (!c.blockTitle && (!Array.isArray(c.prebookedPlayers) || c.prebookedPlayers.length === 0) && (c.overrideAvailableMinutes || 0) >= effectiveBookingDuration) {
        return true;
      }
      return false;
    };

    // Helper: attempts to book a given court with retries
    const attemptBookCourt = async (courtObj, slotContext) => {
      const courtTime = courtObj.time || queryTime;
      const otherCourts = slotContext?.courts
        ? slotContext.courts.filter((c) => formatCourtLabel(c.court).toLowerCase() !== formatCourtLabel(courtObj.court).toLowerCase()).map((c) => c.court)
        : [];
      const excludeCourts = [...new Set([...alreadyBookedCourtNames, ...otherCourts])];

      const triedSetsForCourt = new Set();
      let isSuccess = false;
      let isClubClosed = false;
      let lastBookRes = null;
      let lastCourtPlayers = null;

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        const unbookedDirect = directBookingPlayers.filter((p) => !bookedPlayerKeys.has(p.toLowerCase().trim()));
        let p1 = null;
        if (unbookedDirect.length > 0) {
          p1 = shuffleArray(unbookedDirect)[0];
        } else if (candidateBookingPool.length > 0) {
          p1 = candidateBookingPool[0];
        } else {
          p1 = pollState.creator?.name || 'Member';
        }

        const availableTeammates = candidateBookingPool.filter((p) => p.toLowerCase().trim() !== p1.toLowerCase().trim());
        const neededTeammates = Math.max(0, playersPerCourt - 1);
        let selectedTeammates = [];

        if (availableTeammates.length > 0 && neededTeammates > 0) {
          let foundNewCombo = false;
          for (let sampleTry = 0; sampleTry < 15; sampleTry++) {
            const shuffledTeammates = shuffleArray(availableTeammates);
            const candidateTeammates = shuffledTeammates.slice(0, neededTeammates);
            const setSig = [p1, ...candidateTeammates].map((x) => x.toLowerCase().trim()).sort().join('|');
            if (!triedSetsForCourt.has(setSig)) {
              selectedTeammates = candidateTeammates;
              triedSetsForCourt.add(setSig);
              foundNewCombo = true;
              break;
            }
          }
          if (!foundNewCombo) {
            selectedTeammates = shuffleArray(availableTeammates).slice(0, neededTeammates);
            const setSig = [p1, ...selectedTeammates].map((x) => x.toLowerCase().trim()).sort().join('|');
            triedSetsForCourt.add(setSig);
          }
        } else {
          const setSig = [p1].map((x) => x.toLowerCase().trim()).join('|');
          triedSetsForCourt.add(setSig);
        }

        const currentCourtPlayers = [p1, ...selectedTeammates];
        lastCourtPlayers = currentCourtPlayers;

        const retryLabel = attempt > 1 ? ` (retry ${attempt - 1}/${MAX_RETRIES})` : '';
        console.log(`[poll] On-demand booking attempting court ${courtObj.court}${retryLabel} for ${remoteJid} on ${targetDateMDY} at ${courtTime} with players:`, currentCourtPlayers);

        const bookRes = await scvcc.bookCourt({
          when: targetDateMDY,
          date: targetDateMDY,
          time: courtTime,
          court: courtObj.court,
          minAvailableMinutes: effectiveBookingDuration,
          duration: scvccDurationStr,
          players: currentCourtPlayers,
          requester: currentCourtPlayers[0] || 'Member',
          requestedBy: currentCourtPlayers[0] || 'Member',
          sport,
          chatId: remoteJid,
          courtPreference: effectiveCourtPreference,
          excludeCourts
        }).catch((err) => {
          console.error(`[poll] Error during on-demand booking for court ${courtObj.court}${retryLabel}:`, err.message);
          return { success: false, message: err.message };
        });

        lastBookRes = bookRes;

        if (bookRes && bookRes.success && (!bookRes.court || formatCourtLabel(bookRes.court).toLowerCase() === formatCourtLabel(courtObj.court).toLowerCase())) {
          isSuccess = true;
          break;
        }
        if (bookRes && bookRes.clubClosed) {
          isClubClosed = true;
          recordClosedTime(courtTime, bookRes.clubClosedTitle || null);
          break;
        }

        if (attempt < MAX_ATTEMPTS) {
          console.log(`[poll] On-demand booking failed for court ${courtObj.court}${retryLabel}. Waiting ${RETRY_DELAY_MS}ms before retry...`);
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
      }

      return { isSuccess, isClubClosed, lastBookRes, lastCourtPlayers };
    };

    if (isRebooking) {
      const courtToBook = targetCourtParam;
      const rebookCandidateTimes = getCandidateTimesForCourt(courtToBook);
      let isSuccess = false;
      let lastBookRes = null;
      let lastCourtPlayers = null;
      let rebookedTime = queryTime;

      for (let i = 0; i < rebookCandidateTimes.length; i++) {
        const t = rebookCandidateTimes[i];
        if (closedTimeKeys.has(normalizeTimeKey(t))) continue;
        const availAtTime = await getAvailForTime(t);
        const closedCheck = detectClosedSafe({ avail: availAtTime, time: t, chatId: remoteJid });
        if (closedCheck.clubClosed) {
          recordClosedTime(t, closedCheck.title);
          continue;
        }
        const slotAtTime = availAtTime?.slots?.find((s) => s.time === t) || availAtTime?.slots?.[0];
        if (i === 0 || isCourtFree(courtToBook.court, slotAtTime?.courts)) {
          const res = await attemptBookCourt({ ...courtToBook, time: t }, slotAtTime);
          lastBookRes = res.lastBookRes;
          lastCourtPlayers = res.lastCourtPlayers;
          if (res.isClubClosed || res.lastBookRes?.clubClosed) {
            recordClosedTime(t, res.lastBookRes?.clubClosedTitle || null);
          }
          if (res.isSuccess) {
            isSuccess = true;
            rebookedTime = t;
            break;
          }
        }
      }

      if (isSuccess) {
        console.log(`[poll] Re-booking succeeded for ${courtToBook.court} on ${targetDateMDY} at ${rebookedTime}`);
        if (!Array.isArray(pollState.prebookedCourts)) pollState.prebookedCourts = [];
        pollState.prebookedCourts.push({
          court: lastBookRes.court || courtToBook.court,
          player: lastCourtPlayers[0] || 'Member',
          fullName: lastCourtPlayers.join(', '),
          time: rebookedTime,
          bookingType: 'auto'
        });

        if (!Array.isArray(pollState.autoBookedCourts)) pollState.autoBookedCourts = [];
        const autoBookingEntry = {
          court: lastBookRes.court || courtToBook.court,
          players: lastBookRes.players || lastCourtPlayers,
          time: rebookedTime,
          reservationId: lastBookRes.reservationId || null,
          duration: lastBookRes.duration || scvccDurationStr,
          partySize: lastBookRes.partySize || (playersPerCourt === 2 ? 'Singles' : 'Doubles'),
          bookedAt: new Date().toISOString(),
          bookedSource: 'on-demand'
        };
        pollState.autoBookedCourts.push(autoBookingEntry);
        if (!Array.isArray(pollState.advanceBookedCourts)) pollState.advanceBookedCourts = [];
        if (pollState.advanceBookedCourts !== pollState.autoBookedCourts) {
          pollState.advanceBookedCourts.push(autoBookingEntry);
        }

        if (Array.isArray(pollState.releasedCourts)) {
          pollState.releasedCourts = pollState.releasedCourts.filter(
            (c) => formatCourtLabel(c.court).toLowerCase() !== formatCourtLabel(courtToBook.court).toLowerCase()
          );
        }
        const newTotalCapacity = (Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts.length : 0) * playersPerCourt;
        delete pollState.slotLimit;
        if ((pollState.size || 0) < newTotalCapacity) {
          pollState.size = newTotalCapacity;
        }
        pollState.invalidSlotVotesNotified = [];

        // On successful booking: do NOT send booking notifications to the group chat,
        // only send DMs to those listed in notifications.
        if (sock && remoteJid && lastBookRes.message) {
          await sendBookingNotifications(sock, remoteJid, lastBookRes.message);
        }

        // Send a simple one liner message to the group that court x is booked and how many players can now play
        const totalPlayersCanPlay = (Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts.length : 0) * playersPerCourt;
        const playerWord = totalPlayersCanPlay === 1 ? 'player' : 'players';
        const courtLabel = formatCourtLabel(lastBookRes.court || courtToBook.court);

        const qParsed = queryTime ? parseTimeString(queryTime) : null;
        const cParsed = rebookedTime ? parseTimeString(rebookedTime) : null;
        const isDiff = Boolean(cParsed && qParsed && (cParsed.hour !== qParsed.hour || cParsed.minute !== qParsed.minute));
        const timeSuffix = isDiff ? ` (${cParsed.formatted})` : '';

        const bookedGroupMsg = `🎾 *${courtLabel}${timeSuffix}* is booked! *${totalPlayersCanPlay} ${playerWord}* can now play.`;

        if (sock && remoteJid) {
          try {
            await sendMessageAndRecord(sock, remoteJid, { text: bookedGroupMsg });
            console.log(`[poll] Sent re-booking notification to group ${remoteJid}: "${bookedGroupMsg}"`);
          } catch (sendErr) {
            console.error('[poll] Error sending re-booking court booked notification to group:', sendErr.message);
          }
        }

        if (pollState.name && typeof pollState.name === 'string') {
          pollState.name = updatePollNameCourtStatuses(pollState.name, {
            book: {
              court: lastBookRes.court || courtToBook.court,
              time: rebookedTime,
              baseTime: queryTime
            }
          });
        }
        if (context.persistPolls) context.persistPolls();

        // Check if poll is now filled with the new court
        const currentRoster = resolveFixedPollRoster(pollState, aggregated);
        if (
          currentRoster.isAllFilled &&
          pollState.status !== 'resolved' &&
          pollState.status !== 'cancelled' &&
          pollState.status !== 'stopped' &&
          pollState.status !== 'expired' &&
          !hasPollPlayStarted(pollState, { pollId, messageStore: context?.messageStore, activePolls: context?.activePolls, nowMs: resolveContextNowMs(context) })
        ) {
          const wasFilledBefore = pollState.status === 'filled';
          if (hasExactManualLineupRoster(pollState, currentRoster.players)) {
            pollState.status = 'resolved';
            pollState.lastPlayers = currentRoster.players;
            if (context.persistPolls) context.persistPolls();
          } else if (pollState.isManual || !isValidPlayerCount(currentRoster.players.length) || !shouldAutoGenerateLineupOnFill(pollState)) {
            if (pollState.status !== 'filled') {
              pollState.status = 'filled';
              pollState.lastPlayers = currentRoster.players;
              if (context.persistPolls) context.persistPolls();
            }
            if (!wasFilledBefore || !pollState.fullNotified) {
              await notifyPollFullIfNeeded(sock, pollId, pollState, {
                players: currentRoster.players,
                totalSpots: currentRoster.totalSlotsCount || pollState.slotLimit || pollState.size,
                context
              });
            }
          } else {
            pollState.status = 'resolved';
            pollState.lastPlayers = currentRoster.players;
            pollState.fullNotified = true;
            if (context.persistPolls) context.persistPolls();
            await ratings.ensureRated(currentRoster.players, { chatId: pollState.remoteJid });
            const prebookedCourts = await getPrebookedCourtsForPoll(pollState, pollState.remoteJid);
            const schedule = generateMatchups(currentRoster.players, { prebookedCourts, chatId: pollState.remoteJid, excludePollId: pollId });
            const whenHeader = formatMatchHeaderTime(pollState);
            await sendMatchupsAnnouncement(sock, pollState.remoteJid, schedule, { headerText: whenHeader, prebookedCourts, pollState, context });
            pairHistory.recordDraw(pollId, schedule, Date.now(), pollState.remoteJid);
            const playAtMs = pollState?.playAt ? new Date(pollState.playAt).getTime() : Date.now();
            playerActivity.recordPlayed(currentRoster.players, playAtMs, pollState.remoteJid);
            pollState.lastSchedule = summarizeSchedule(schedule);
            if (context.persistPolls) context.persistPolls();
          }
        }
      } else {
        console.warn(`[poll] Re-booking failed for ${courtToBook.court} after ${MAX_ATTEMPTS} attempts: ${lastBookRes?.message || 'Court not available'}`);

        if (Array.isArray(pollState.releasedCourts)) {
          pollState.releasedCourts = pollState.releasedCourts.filter(
            (c) => formatCourtLabel(c.court).toLowerCase() !== formatCourtLabel(courtToBook.court).toLowerCase()
          );
        }
        const validSlotsCount = (Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts.length : 0) * playersPerCourt;
        pollState.slotLimit = validSlotsCount;
        pollState.size = validSlotsCount;

        // Quote the user who triggered rebooking that slots are filled and their vote will not be considered
        const triggeringVoterJid = options.triggeringVoterJid;
        const triggeringVoteMsgKey = options.triggeringVoteMsgKey;

        if (triggeringVoterJid) {
          const norm = jidNormalizedUser(triggeringVoterJid);
          const pn = namesStore.getPnByLid(norm) || (norm?.endsWith('@s.whatsapp.net') ? norm : null);
          const lid = namesStore.resolveCanonicalId(norm) || (norm?.endsWith('@lid') ? norm : null);
          const voterName = nameFor(triggeringVoterJid);
          const phoneDigits = (pn || norm || lid || triggeringVoterJid).split('@')[0].replace(/\D/g, '');
          const tagStr = phoneDigits ? `@${phoneDigits}` : `@${voterName}`;
          const uniqueMentions = [...new Set([pn, lid, norm, triggeringVoterJid].filter(Boolean))];

          const failUserMsg = validSlotsCount > 0
            ? `⚠️ ${tagStr}, all *${validSlotsCount} voting slots* are filled and no additional courts could be booked. Your vote will not be considered.`
            : `⚠️ ${tagStr}, previously booked courts were released and no additional courts could be booked right now. Your vote could not restore a court.`;

          let quotedMsg = null;
          if (triggeringVoteMsgKey && triggeringVoteMsgKey.id && context.messageStore) {
            const voteChatId = triggeringVoteMsgKey.remoteJid || pollState.remoteJid;
            const voteMessage = voteChatId ? context.messageStore.get(storeKey(voteChatId, triggeringVoteMsgKey.id)) : null;
            if (isValidQuotedMessage({ key: triggeringVoteMsgKey, message: voteMessage })) {
              quotedMsg = { key: triggeringVoteMsgKey, message: voteMessage };
            }
          }
          if (!quotedMsg) {
            quotedMsg = buildQuotedPollMessage(pollId, pollState, context) || null;
          }

          if (sock && remoteJid) {
            try {
              const sendOpts = quotedMsg ? { quoted: quotedMsg } : undefined;
              await sendMessageAndRecord(sock, remoteJid, {
                text: failUserMsg,
                mentions: uniqueMentions
              }, sendOpts);
              console.log(`[poll] Sent rebooking failure notice${quotedMsg ? ' (quoted)' : ''} tagging ${tagStr} in ${remoteJid}`);
            } catch (sendErr) {
              console.error('[poll] Error sending rebooking failure message:', sendErr.message);
              if (quotedMsg) {
                try {
                  await sendMessageAndRecord(sock, remoteJid, {
                    text: failUserMsg,
                    mentions: uniqueMentions
                  });
                  console.log(`[poll] Sent rebooking failure notice (unquoted fallback) tagging ${tagStr} in ${remoteJid}`);
                } catch (fallbackErr) {
                  console.error('[poll] Error sending unquoted fallback rebooking failure message:', fallbackErr.message);
                }
              }
            }
          }

          if (!Array.isArray(pollState.invalidSlotVotesNotified)) pollState.invalidSlotVotesNotified = [];
          pollState.invalidSlotVotesNotified.push(`${triggeringVoterJid}:${validSlotsCount}`);
        } else if (sock && remoteJid) {
          const failGroupMsg = validSlotsCount > 0
            ? `⚠️ No court booking available right now. Only *${validSlotsCount} voting slots* are valid for this match poll.`
            : `⚠️ No court booking available right now to restore the released court.`;
          const quotedPoll = buildQuotedPollMessage(pollId, pollState, context) || null;
          try {
            await sendMessageAndRecord(sock, remoteJid, { text: failGroupMsg }, quotedPoll ? { quoted: quotedPoll } : undefined);
            console.log(`[poll] Sent group rebooking failure notice in ${remoteJid}`);
          } catch (sendErr) {
            console.error('[poll] Error sending group rebooking failure message:', sendErr.message);
            if (quotedPoll) {
              try {
                await sendMessageAndRecord(sock, remoteJid, { text: failGroupMsg });
              } catch (fallbackErr) {
                console.error('[poll] Error sending unquoted group rebooking failure message:', fallbackErr.message);
              }
            }
          }
        }

        if (context.persistPolls) context.persistPolls();

        await checkAndNotifyInvalidSlotVotes(sock, pollId, pollState, aggregated, context);

        // Check if poll is filled after setting slotLimit
        const currentRoster = resolveFixedPollRoster(pollState, aggregated);
        if (
          currentRoster.isAllFilled &&
          pollState.status !== 'resolved' &&
          pollState.status !== 'cancelled' &&
          pollState.status !== 'stopped' &&
          pollState.status !== 'expired' &&
          !hasPollPlayStarted(pollState, { pollId, messageStore: context?.messageStore, activePolls: context?.activePolls, nowMs: resolveContextNowMs(context) })
        ) {
          const wasFilledBefore = pollState.status === 'filled';
          if (hasExactManualLineupRoster(pollState, currentRoster.players)) {
            pollState.status = 'resolved';
            pollState.lastPlayers = currentRoster.players;
            if (context.persistPolls) context.persistPolls();
          } else if (pollState.isManual || !isValidPlayerCount(currentRoster.players.length) || !shouldAutoGenerateLineupOnFill(pollState)) {
            if (pollState.status !== 'filled') {
              pollState.status = 'filled';
              pollState.lastPlayers = currentRoster.players;
              if (context.persistPolls) context.persistPolls();
            }
            if (!wasFilledBefore || !pollState.fullNotified) {
              await notifyPollFullIfNeeded(sock, pollId, pollState, {
                players: currentRoster.players,
                totalSpots: currentRoster.totalSlotsCount || pollState.slotLimit || pollState.size,
                context
              });
            }
          } else {
            pollState.status = 'resolved';
            pollState.lastPlayers = currentRoster.players;
            pollState.fullNotified = true;
            if (context.persistPolls) context.persistPolls();
            await ratings.ensureRated(currentRoster.players, { chatId: pollState.remoteJid });
            const prebookedCourts = await getPrebookedCourtsForPoll(pollState, pollState.remoteJid);
            const schedule = generateMatchups(currentRoster.players, { prebookedCourts, chatId: pollState.remoteJid, excludePollId: pollId });
            const whenHeader = formatMatchHeaderTime(pollState);
            await sendMatchupsAnnouncement(sock, pollState.remoteJid, schedule, { headerText: whenHeader, prebookedCourts, pollState, context });
            pairHistory.recordDraw(pollId, schedule, Date.now(), pollState.remoteJid);
            const playAtMs = pollState?.playAt ? new Date(pollState.playAt).getTime() : Date.now();
            playerActivity.recordPlayed(currentRoster.players, playAtMs, pollState.remoteJid);
            pollState.lastSchedule = summarizeSchedule(schedule);
            if (context.persistPolls) context.persistPolls();
          }
        }
      }
      return;
    }

    // On-demand booking: Available courts first, then tentative courts
    let bookedCourt = null;
    let bookingResult = null;
    let bookedTime = null;
    let isTentativeBooking = false;

    const hasUnbooked = Array.isArray(pollState.unbookedCourts) && pollState.unbookedCourts.length > 0;

    // Phase 1: Check available courts first
    if (hasUnbooked) {
      const courtToBook = pollState.unbookedCourts[0];
      const candidateTimes = getCandidateTimesForCourt(courtToBook);

      for (let i = 0; i < candidateTimes.length; i++) {
        const t = candidateTimes[i];
        if (closedTimeKeys.has(normalizeTimeKey(t))) continue;
        const availAtTime = await getAvailForTime(t);
        const closedCheck = detectClosedSafe({ avail: availAtTime, time: t, chatId: remoteJid });
        if (closedCheck.clubClosed) {
          recordClosedTime(t, closedCheck.title);
          continue;
        }
        const slotAtTime = availAtTime?.slots?.find((s) => s.time === t) || availAtTime?.slots?.[0];

        if (i === 0 || isCourtFree(courtToBook.court, slotAtTime?.courts)) {
          const courtWithTime = { ...courtToBook, time: t };
          const res = await attemptBookCourt(courtWithTime, slotAtTime);
          if (res.isClubClosed || res.lastBookRes?.clubClosed) {
            recordClosedTime(t, res.lastBookRes?.clubClosedTitle || null);
          }
          if (res.isSuccess) {
            bookedCourt = courtWithTime;
            bookingResult = res;
            bookedTime = t;
            isTentativeBooking = false;
            break;
          }
        }
      }

      if (!bookedCourt) {
        console.warn(`[poll] On-demand booking failed for available court ${courtToBook.court} across candidate times (${candidateTimes.join(', ')}): not available`);
        pollState.unbookedCourts = pollState.unbookedCourts.filter(
          (c) => formatCourtLabel(c.court).toLowerCase() !== formatCourtLabel(courtToBook.court).toLowerCase()
        );
        if (pollState.name && typeof pollState.name === 'string') {
          pollState.name = updatePollNameCourtStatuses(pollState.name, {
            removeAvailable: { court: courtToBook.court }
          });
        }

        const remainingTentativeCount = Array.isArray(pollState.tentativeCourts) ? pollState.tentativeCourts.length : 0;
        const validSlotsCount = (Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts.length : 0) * playersPerCourt;
        const courtLabel = formatCourtLabel(courtToBook.court);
        const failMsg = remainingTentativeCount === 0
          ? `⚠️ *${courtLabel}* is no longer available. Only *${validSlotsCount} voting slots* are valid for this match poll.`
          : `⚠️ *${courtLabel}* is no longer available.`;

        if (sock && remoteJid) {
          try {
            await sendMessageAndRecord(sock, remoteJid, { text: failMsg });
            console.log(`[poll] Sent court unavailable notification to group ${remoteJid}: "${failMsg}"`);
          } catch (sendErr) {
            console.error('[poll] Error sending court unavailable notification to group:', sendErr.message);
          }
          try {
            await sendBookingNotifications(sock, remoteJid, failMsg);
          } catch (sendErr) {
            console.error('[poll] Error sending court unavailable notification to notifications:', sendErr.message);
          }
        }
      }
    }

    // Phase 2: If available court was not booked, check if any tentative court has become free
    if (!bookedCourt && Array.isArray(pollState.tentativeCourts) && pollState.tentativeCourts.length > 0) {
      if (hasUnbooked) {
        availCache.clear(); // Clear cache so tentative check gets fresh availability
      }

      let freeTentative = null;
      let freeTentativeSlot = null;
      let freeTentativeTime = null;

      for (const tc of pollState.tentativeCourts) {
        const tcCandidateTimes = getCandidateTimesForCourt(tc);
        for (const t of tcCandidateTimes) {
          if (closedTimeKeys.has(normalizeTimeKey(t))) continue;
          const availAtTime = await getAvailForTime(t);
          const closedCheck = detectClosedSafe({ avail: availAtTime, time: t, chatId: remoteJid });
          if (closedCheck.clubClosed) {
            recordClosedTime(t, closedCheck.title);
            continue;
          }
          const slotAtTime = availAtTime?.slots?.find((s) => s.time === t) || availAtTime?.slots?.[0];
          if (isCourtFree(tc.court, slotAtTime?.courts)) {
            freeTentative = tc;
            freeTentativeSlot = slotAtTime;
            freeTentativeTime = t;
            break;
          }
        }
        if (freeTentative) break;
      }

      if (freeTentative) {
        console.log(`[poll] Tentative court ${freeTentative.court} is free on SCVCC at ${freeTentativeTime}. Attempting on-demand booking...`);
        const courtWithTime = { ...freeTentative, time: freeTentativeTime };
        const res = await attemptBookCourt(courtWithTime, freeTentativeSlot);
        if (res.isClubClosed || res.lastBookRes?.clubClosed) {
          recordClosedTime(freeTentativeTime, res.lastBookRes?.clubClosedTitle || null);
        }
        if (res.isSuccess) {
          bookedCourt = courtWithTime;
          bookingResult = res;
          bookedTime = freeTentativeTime;
          isTentativeBooking = true;
        } else if (!res.isClubClosed) {
          console.warn(`[poll] On-demand booking failed for free tentative court ${freeTentative.court} at ${freeTentativeTime} after ${MAX_ATTEMPTS} attempts: ${res.lastBookRes?.message || 'Court not available'}`);
          // Do not filter out tentative court, do not limit slots, and do not send failure message to the group.
          // The tentative court remains pending so booking can be retried on subsequent votes.
          if (sock && remoteJid) {
            try {
              const courtLabel = formatCourtLabel(freeTentative.court);
              const failMsg = `⚠️ Tentative *${courtLabel}* became available but could not be booked.`;
              await sendBookingNotifications(sock, remoteJid, failMsg);
            } catch (sendErr) {
              console.error('[poll] Error sending tentative court unavailable notification to notifications:', sendErr.message);
            }
          }
        }
      } else {
        console.log(`[poll] Tentative courts checked, but none are free yet on SCVCC (${pollState.tentativeCourts.map((c) => c.court).join(', ')})`);
      }
    }

    if (bookedCourt) {
      const finalBookedTime = bookingResult.lastBookRes?.time || bookedCourt.time || bookedTime || queryTime;
      console.log(`[poll] On-demand booking succeeded for ${bookedCourt.court} on ${targetDateMDY} at ${finalBookedTime}`);

      if (!Array.isArray(pollState.prebookedCourts)) pollState.prebookedCourts = [];
      pollState.prebookedCourts.push({
        court: bookingResult.lastBookRes?.court || bookedCourt.court,
        player: bookingResult.lastCourtPlayers[0] || 'Member',
        fullName: bookingResult.lastCourtPlayers.join(', '),
        time: finalBookedTime,
        bookingType: 'auto'
      });

      if (!Array.isArray(pollState.autoBookedCourts)) pollState.autoBookedCourts = [];
      const autoBookingEntry = {
        court: bookingResult.lastBookRes?.court || bookedCourt.court,
        players: bookingResult.lastBookRes?.players || bookingResult.lastCourtPlayers,
        time: finalBookedTime,
        reservationId: bookingResult.lastBookRes?.reservationId || null,
        duration: bookingResult.lastBookRes?.duration || scvccDurationStr,
        partySize: bookingResult.lastBookRes?.partySize || (playersPerCourt === 2 ? 'Singles' : 'Doubles'),
        bookedAt: new Date().toISOString(),
        bookedSource: 'on-demand'
      };
      pollState.autoBookedCourts.push(autoBookingEntry);
      if (!Array.isArray(pollState.advanceBookedCourts)) pollState.advanceBookedCourts = [];
      if (pollState.advanceBookedCourts !== pollState.autoBookedCourts) {
        pollState.advanceBookedCourts.push(autoBookingEntry);
      }

      if (isTentativeBooking) {
        pollState.tentativeCourts = pollState.tentativeCourts.filter(
          (c) => formatCourtLabel(c.court).toLowerCase() !== formatCourtLabel(bookedCourt.court).toLowerCase()
        );
      } else {
        pollState.unbookedCourts = pollState.unbookedCourts.filter(
          (c) => formatCourtLabel(c.court).toLowerCase() !== formatCourtLabel(bookedCourt.court).toLowerCase()
        );
      }
      if (Array.isArray(pollState.releasedCourts)) {
        const bookedLabelLower = formatCourtLabel(bookingResult.lastBookRes?.court || bookedCourt.court).toLowerCase();
        pollState.releasedCourts = pollState.releasedCourts.filter(
          (rc) => formatCourtLabel(typeof rc === 'string' ? rc : rc?.court).toLowerCase() !== bookedLabelLower
        );
      }

      // On successful booking: do NOT send booking notifications to the group chat,
      // only send DMs to those listed in notifications.
      if (sock && remoteJid && bookingResult.lastBookRes?.message) {
        await sendBookingNotifications(sock, remoteJid, bookingResult.lastBookRes.message);
      }

      // Send a simple one liner message to the group that court x is booked and how many players can now play
      const totalPlayersCanPlay = (Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts.length : 0) * playersPerCourt;
      const playerWord = totalPlayersCanPlay === 1 ? 'player' : 'players';
      const courtLabel = formatCourtLabel(bookingResult.lastBookRes?.court || bookedCourt.court);

      const qParsed = queryTime ? parseTimeString(queryTime) : null;
      const cParsed = finalBookedTime ? parseTimeString(finalBookedTime) : null;
      const isDiff = Boolean(cParsed && qParsed && (cParsed.hour !== qParsed.hour || cParsed.minute !== qParsed.minute));
      const timeSuffix = isDiff ? ` (${cParsed.formatted})` : '';

      const bookedGroupMsg = `🎾 *${courtLabel}${timeSuffix}* is booked! *${totalPlayersCanPlay} ${playerWord}* can now play.`;

      if (sock && remoteJid) {
        try {
          await sendMessageAndRecord(sock, remoteJid, { text: bookedGroupMsg });
          console.log(`[poll] Sent on-demand booking notification to group ${remoteJid}: "${bookedGroupMsg}"`);
        } catch (sendErr) {
          console.error('[poll] Error sending on-demand court booked notification to group:', sendErr.message);
        }
      }

      if (pollState.name && typeof pollState.name === 'string') {
        pollState.name = updatePollNameCourtStatuses(pollState.name, {
          book: {
            court: bookingResult.lastBookRes?.court || bookedCourt.court,
            time: finalBookedTime,
            baseTime: queryTime
          }
        });
      }
      if (context.persistPolls) context.persistPolls();

      // Check if poll is now filled with the new court
      const currentRoster = resolveFixedPollRoster(pollState, aggregated);
      if (
        currentRoster.isAllFilled &&
        pollState.status !== 'resolved' &&
        pollState.status !== 'cancelled' &&
        pollState.status !== 'stopped' &&
        pollState.status !== 'expired' &&
        !hasPollPlayStarted(pollState, { pollId, messageStore: context?.messageStore, activePolls: context?.activePolls, nowMs: resolveContextNowMs(context) })
      ) {
        const wasFilledBefore = pollState.status === 'filled';
        if (hasExactManualLineupRoster(pollState, currentRoster.players)) {
          pollState.status = 'resolved';
          pollState.lastPlayers = currentRoster.players;
          if (context.persistPolls) context.persistPolls();
        } else if (pollState.isManual || !isValidPlayerCount(currentRoster.players.length) || !shouldAutoGenerateLineupOnFill(pollState)) {
          if (pollState.status !== 'filled') {
            pollState.status = 'filled';
            pollState.lastPlayers = currentRoster.players;
            if (context.persistPolls) context.persistPolls();
          }
          if (!wasFilledBefore || !pollState.fullNotified) {
            await notifyPollFullIfNeeded(sock, pollId, pollState, {
              players: currentRoster.players,
              totalSpots: currentRoster.totalSlotsCount || pollState.slotLimit || pollState.size,
              context
            });
          }
        } else {
          pollState.status = 'resolved';
          pollState.lastPlayers = currentRoster.players;
          pollState.fullNotified = true;
          if (context.persistPolls) context.persistPolls();
          await ratings.ensureRated(currentRoster.players, { chatId: pollState.remoteJid });
          const prebookedCourts = await getPrebookedCourtsForPoll(pollState, pollState.remoteJid);
          const schedule = generateMatchups(currentRoster.players, { prebookedCourts, chatId: pollState.remoteJid, excludePollId: pollId });
          const whenHeader = formatMatchHeaderTime(pollState);
          await sendMatchupsAnnouncement(sock, pollState.remoteJid, schedule, { headerText: whenHeader, prebookedCourts, pollState, context });
          pairHistory.recordDraw(pollId, schedule, Date.now(), pollState.remoteJid);
          const playAtMs = pollState?.playAt ? new Date(pollState.playAt).getTime() : Date.now();
          playerActivity.recordPlayed(currentRoster.players, playAtMs, pollState.remoteJid);
          pollState.lastSchedule = summarizeSchedule(schedule);
          if (context.persistPolls) context.persistPolls();
        }
      }
    } else {
      const remainingUnbooked = Array.isArray(pollState.unbookedCourts) ? pollState.unbookedCourts.length : 0;
      const remainingTentative = Array.isArray(pollState.tentativeCourts) ? pollState.tentativeCourts.length : 0;

      if (remainingUnbooked === 0 && remainingTentative === 0) {
        const validSlotsCount = (Array.isArray(pollState.prebookedCourts) ? pollState.prebookedCourts.length : 0) * playersPerCourt;
        pollState.slotLimit = validSlotsCount;
        pollState.size = validSlotsCount;

        if (context.persistPolls) context.persistPolls();

        await checkAndNotifyInvalidSlotVotes(sock, pollId, pollState, aggregated, context);

        // Check if poll is filled after setting slotLimit
        const currentRoster = resolveFixedPollRoster(pollState, aggregated);
        if (
          currentRoster.isAllFilled &&
          pollState.status !== 'resolved' &&
          pollState.status !== 'cancelled' &&
          pollState.status !== 'stopped' &&
          pollState.status !== 'expired' &&
          !hasPollPlayStarted(pollState, { pollId, messageStore: context?.messageStore, activePolls: context?.activePolls, nowMs: resolveContextNowMs(context) })
        ) {
          const wasFilledBefore = pollState.status === 'filled';
          if (hasExactManualLineupRoster(pollState, currentRoster.players)) {
            pollState.status = 'resolved';
            pollState.lastPlayers = currentRoster.players;
            if (context.persistPolls) context.persistPolls();
          } else if (pollState.isManual || !isValidPlayerCount(currentRoster.players.length) || !shouldAutoGenerateLineupOnFill(pollState)) {
            if (pollState.status !== 'filled') {
              pollState.status = 'filled';
              pollState.lastPlayers = currentRoster.players;
              if (context.persistPolls) context.persistPolls();
            }
            if (!wasFilledBefore || !pollState.fullNotified) {
              await notifyPollFullIfNeeded(sock, pollId, pollState, {
                players: currentRoster.players,
                totalSpots: currentRoster.totalSlotsCount || pollState.slotLimit || pollState.size,
                context
              });
            }
          } else {
            pollState.status = 'resolved';
            pollState.lastPlayers = currentRoster.players;
            pollState.fullNotified = true;
            if (context.persistPolls) context.persistPolls();
            await ratings.ensureRated(currentRoster.players, { chatId: pollState.remoteJid });
            const prebookedCourts = await getPrebookedCourtsForPoll(pollState, pollState.remoteJid);
            const schedule = generateMatchups(currentRoster.players, { prebookedCourts, chatId: pollState.remoteJid, excludePollId: pollId });
            const whenHeader = formatMatchHeaderTime(pollState);
            await sendMatchupsAnnouncement(sock, pollState.remoteJid, schedule, { headerText: whenHeader, prebookedCourts, pollState, context });
            pairHistory.recordDraw(pollId, schedule, Date.now(), pollState.remoteJid);
            const playAtMs = pollState?.playAt ? new Date(pollState.playAt).getTime() : Date.now();
            playerActivity.recordPlayed(currentRoster.players, playAtMs, pollState.remoteJid);
            pollState.lastSchedule = summarizeSchedule(schedule);
            if (context.persistPolls) context.persistPolls();
          }
        }
      } else {
        console.log(`[poll] On-demand booking did not book a court; unbooked remaining: ${remainingUnbooked}, tentative remaining: ${remainingTentative}`);
      }
    }
  } catch (err) {
    console.error('[poll] Unexpected error in handleOnDemandCourtBooking:', err.message);
  } finally {
    pollState.onDemandBookingInProgress = false;
    pollState._bookingActive = false;
  }
}

function isDirectBookingUser(member, chatId = null) {
  if (!member) return false;
  const directAccounts = groupsConfig.getDirectCourtBookingAccounts(chatId);
  if (directAccounts.size === 0) return false;

  const id = (member.id || '').toLowerCase();
  const idNum = id.split('@')[0];
  const pn = (member.pn || '').toLowerCase();
  const pnNum = pn.split('@')[0];
  const full = (member.fullName || '').toLowerCase().trim();
  const disp = (member.name || '').toLowerCase().trim();

  return directAccounts.has(id) || directAccounts.has(idNum) || (pn && (directAccounts.has(pn) || directAccounts.has(pnNum))) || (full && directAccounts.has(full)) || (disp && directAccounts.has(disp));
}

function isPlaceholderPlayer(name) {
  if (!name) return true;
  const c = name.trim().toLowerCase();
  return !c || c === 'tbd' || c === 'blocked';
}

function getPlayerShortName(entry) {
  if (!entry) return '';
  const name = entry.name || entry.fullName || '';
  const words = name.trim().split(/\s+/);
  return words.length > 1 ? words[0] : name.trim();
}

function matchScvccPlayerToGroupMember(scvccPlayerName, chatId = null) {
  if (!scvccPlayerName) return null;
  const clean = scvccPlayerName.trim().toLowerCase();
  if (!clean || clean === 'tbd' || clean === 'blocked') return null;

  const scvccWords = clean.split(/[^a-z0-9]+/i).filter(Boolean);
  if (scvccWords.length === 0) return null;

  const allEntries = namesStore.getAllEntries(chatId);

  for (const entry of allEntries) {
    const full = (entry.fullName || '').trim().toLowerCase();
    const disp = (entry.name || '').trim().toLowerCase();
    if (full && clean === full) return entry;
    if (disp && clean === disp) return entry;
  }

  if (clean.includes(',')) {
    const [last, first] = clean.split(',').map((s) => s.trim());
    if (first && last) {
      const reordered = `${first} ${last}`.toLowerCase();
      for (const entry of allEntries) {
        const full = (entry.fullName || '').trim().toLowerCase();
        if (full && reordered === full) return entry;
        const disp = (entry.name || '').trim().toLowerCase();
        if (disp && reordered === disp) return entry;
      }
    }
  }

  if (scvccWords.length >= 2) {
    const scvccFirst = scvccWords[0];
    const scvccLast = scvccWords[scvccWords.length - 1];

    for (const entry of allEntries) {
      const full = (entry.fullName || '').trim().toLowerCase();
      if (full) {
        const fullWords = full.split(/[^a-z0-9]+/i).filter(Boolean);
        if (fullWords.length >= 2) {
          if (scvccFirst === fullWords[0] && scvccLast === fullWords[fullWords.length - 1]) {
            return entry;
          }
        }
      }
    }
  }

  const byAlias = namesStore.findIdByNameOrAlias(scvccPlayerName, chatId);
  if (byAlias && byAlias.entry) {
    return byAlias.entry;
  }

  return null;
}

function detectPrebookedCourt(booking, chatId = null) {
  if (!booking || !Array.isArray(booking.players)) return null;
  if (courtsConfig.isIgnoredCourt(booking.court)) return null;

  const actualPlayers = booking.players.filter((p) => !isPlaceholderPlayer(p));
  if (actualPlayers.length === 0) return null;

  let directBookingMember = null;
  let allMembers = true;
  const matchedMembers = [];

  for (const p of actualPlayers) {
    const member = matchScvccPlayerToGroupMember(p, chatId);
    if (member) {
      matchedMembers.push(member);
      if (isDirectBookingUser(member, chatId)) {
        if (!directBookingMember) directBookingMember = member;
      }
    } else {
      allMembers = false;
    }
  }

  if (directBookingMember) {
    const playerName = getPlayerShortName(directBookingMember);
    return {
      isPrebooked: true,
      player: playerName,
      fullName: directBookingMember.fullName || directBookingMember.name,
      member: directBookingMember
    };
  }

  if (allMembers && matchedMembers.length > 0) {
    const ownerMember = matchedMembers[0];
    const playerName = getPlayerShortName(ownerMember);
    return {
      isPrebooked: true,
      player: playerName,
      fullName: ownerMember.fullName || ownerMember.name,
      member: ownerMember
    };
  }

  return null;
}

module.exports = {
  releaseAllCourtsForPollState,
  parseReleaseCourtsArgs,
  parseBookPollCourtsArgs,
  handleReleasePollCourts,
  parsePauseResumeCourtCancelArgs,
  handlePauseResumeCourtCancellation,
  parseMinKeepCourtsArgs,
  handleMinKeepCourts,
  handleBookPollCourts,
  getPrebookedCourtsForPoll,
  getQuietHoursWindowForMs,
  findQuietHoursCollision,
  computeCourtReleaseSchedule,
  checkCourtReleasesForPoll,
  checkCourtReleases,
  shuffleArray,
  preBookCourtsForMatch,
  normalizeCourtPreference,
  getCourtPreferenceRank,
  sortCourtsByPreference,
  formatCourtLabel,
  POLL_COURT_STATUS_ICONS,
  formatCourtBookingTitleLine,
  formatCourtAvailableTitleLine,
  formatCourtTentativeTitleLine,
  formatPollCourtStatusLines,
  formatPollCourtStatusBlock,
  updatePollNameCourtStatuses,
  handleOnDemandCourtBooking,
  isDirectBookingUser,
  isPlaceholderPlayer,
  getPlayerShortName,
  matchScvccPlayerToGroupMember,
  detectPrebookedCourt
};
