process.env.NODE_ENV = 'test';
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const waReliability = require('../lib/waReliability');
const pollPinning = require('../lib/pollPinning');
const pollCommands = require('../lib/commands/poll');
const recurringPollsModule = require('../lib/recurringPolls');
const groupsConfig = require('../lib/groupsConfig');

function createMockWsSock({
  ackMode = 'auto', // 'auto' | 'fast' | 'error' | 'timeout' | 'close'
  ackError = '406',
  sendDelayMs = 5,
  ackDelayMs = 5,
  onSendComplete = null
} = {}) {
  const ws = new EventEmitter();
  ws.isOpen = true;
  ws.isClosed = false;
  ws.isClosing = false;

  const events = [];
  let activeSends = 0;
  let maxConcurrentSends = 0;
  let counter = 0;

  const sock = {
    ws,
    events,
    user: { id: 'bot@s.whatsapp.net', lid: 'bot@lid' },
    getMaxConcurrentSends: () => maxConcurrentSends,
    async sendMessage(jid, content, options = {}) {
      activeSends += 1;
      if (activeSends > maxConcurrentSends) maxConcurrentSends = activeSends;

      counter += 1;
      const msgId = options?.messageId || `msg_${counter}`;
      const kind = content?.poll
        ? 'poll'
        : (content?.pin ? (content.type === 2 ? 'unpin' : 'pin') : (content?.delete ? 'delete' : 'text'));

      events.push({ phase: 'send_start', kind, msgId, jid, at: Date.now() });

      const emitAck = () => {
        const node = {
          tag: 'ack',
          attrs: {
            id: msgId,
            class: 'message',
            from: jid,
            t: String(Math.floor(Date.now() / 1000)),
            ...(ackMode === 'error' ? { error: ackError } : {})
          }
        };
        events.push({ phase: 'ack_emit', kind, msgId, error: node.attrs.error || null, at: Date.now() });
        ws.emit('CB:ack,class:message', node);
        ws.emit(`TAG:${msgId}`, node);
      };

      if (ackMode === 'fast') {
        emitAck();
      }

      if (sendDelayMs > 0) {
        await new Promise((r) => setTimeout(r, sendDelayMs));
      }

      activeSends -= 1;
      events.push({ phase: 'send_end', kind, msgId, jid, at: Date.now() });

      if (ackMode === 'auto' || ackMode === 'error') {
        setTimeout(emitAck, ackDelayMs);
      } else if (ackMode === 'close') {
        setTimeout(() => {
          ws.isOpen = false;
          ws.isClosed = true;
          ws.emit('close');
        }, ackDelayMs);
      }

      const sentObj = {
        key: { remoteJid: jid, id: msgId, fromMe: true },
        message: content?.poll
          ? {
              pollCreationMessage: {
                name: content.poll.name,
                options: content.poll.values.map((v) => ({ optionName: v }))
              }
            }
          : content
      };
      if (typeof onSendComplete === 'function') {
        onSendComplete({ jid, content, sent: sentObj });
      }
      return sentObj;
    }
  };

  waReliability.wrapSocketSendQueue(sock);
  waReliability.attachAckTracker(sock);
  return sock;
}

function createContext(overrides = {}) {
  let persistCalls = 0;
  return {
    activePolls: new Map(),
    recurringPolls: new Map(),
    messageStore: new Map(),
    latestPollIdByChat: new Map(),
    persistPolls: () => { persistCalls += 1; },
    getPersistCalls: () => persistCalls,
    ackTimeoutMs: 120,
    unpinGapMs: 25,
    postReplaceGapMs: 25,
    postUnpinGapMs: 15,
    pinDelayMs: 25,
    ...overrides
  };
}

describe('WhatsApp Socket Reliability & Poll Separation', () => {
  beforeEach(() => {
    waReliability.clearUnpinActivity();
  });

  describe('FIFO socket send queue', () => {
    it('serializes concurrent sock.sendMessage and sendMessageAndVerifyAck calls without overlapping', async () => {
      const sock = createMockWsSock({ ackMode: 'auto', sendDelayMs: 15, ackDelayMs: 5 });
      const groupJid = '120363000000000010@g.us';

      const p1 = sock.sendMessage(groupJid, { text: 'first' }, { messageId: 'id_1' });
      const p2 = waReliability.sendMessageAndVerifyAck(sock, groupJid, { text: 'second' }, { messageId: 'id_2' }, { ackTimeoutMs: 500 });
      const p3 = sock.sendMessage(groupJid, { text: 'third' }, { messageId: 'id_3' });

      const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
      assert.equal(r1.key.id, 'id_1');
      assert.equal(r2.key.id, 'id_2');
      assert.equal(r3.key.id, 'id_3');
      assert.equal(sock.getMaxConcurrentSends(), 1);

      const startOrder = sock.events.filter((e) => e.phase === 'send_start').map((e) => e.msgId);
      assert.deepEqual(startOrder, ['id_1', 'id_2', 'id_3']);

      // Confirm id_1 ended before id_2 started, and id_2 ended before id_3 started
      const end1 = sock.events.find((e) => e.phase === 'send_end' && e.msgId === 'id_1');
      const start2 = sock.events.find((e) => e.phase === 'send_start' && e.msgId === 'id_2');
      const end2 = sock.events.find((e) => e.phase === 'send_end' && e.msgId === 'id_2');
      const start3 = sock.events.find((e) => e.phase === 'send_start' && e.msgId === 'id_3');
      assert.ok(end1.at <= start2.at);
      assert.ok(end2.at <= start3.at);
    });

    it('continues processing subsequent queued sends after a rejection', async () => {
      const sock = {
        calls: [],
        async sendMessage(jid, content) {
          this.calls.push(content.text);
          if (content.text === 'boom') {
            throw new Error('send failed');
          }
          return { key: { remoteJid: jid, id: `ok_${content.text}`, fromMe: true } };
        }
      };
      waReliability.wrapSocketSendQueue(sock);

      await assert.rejects(
        () => waReliability.sendMessageAndVerifyAck(sock, '1@g.us', { text: 'boom' }),
        /send failed/
      );
      const ok = await sock.sendMessage('1@g.us', { text: 'after' });
      assert.equal(ok.key.id, 'ok_after');
      assert.deepEqual(sock.calls, ['boom', 'after']);
    });
  });

  describe('Server ACK verification', () => {
    it('succeeds when server ACK arrives during send (fast-ACK race) and fails on error ACK, timeout, or ws close', async () => {
      const fastSock = createMockWsSock({ ackMode: 'fast', sendDelayMs: 10 });
      const fastSent = await waReliability.sendMessageAndVerifyAck(fastSock, '1@g.us', { text: 'fast' }, { messageId: 'fast_1' }, { ackTimeoutMs: 200 });
      assert.equal(fastSent.key.id, 'fast_1');

      const errSock = createMockWsSock({ ackMode: 'error', ackError: '479', sendDelayMs: 5, ackDelayMs: 5 });
      await assert.rejects(
        () => waReliability.sendMessageAndVerifyAck(errSock, '1@g.us', { text: 'err' }, { messageId: 'err_1' }, { ackTimeoutMs: 200 }),
        (err) => err.ackError === '479' && /rejected message err_1/i.test(err.message)
      );

      const timeoutSock = createMockWsSock({ ackMode: 'timeout', sendDelayMs: 5 });
      await assert.rejects(
        () => waReliability.sendMessageAndVerifyAck(timeoutSock, '1@g.us', { text: 'to' }, { messageId: 'to_1' }, { ackTimeoutMs: 30 }),
        (err) => err.ackTimeout === true && /Timed out/i.test(err.message)
      );

      const closeSock = createMockWsSock({ ackMode: 'close', sendDelayMs: 5, ackDelayMs: 10 });
      await assert.rejects(
        () => waReliability.sendMessageAndVerifyAck(closeSock, '1@g.us', { text: 'cls' }, { messageId: 'cls_1' }, { ackTimeoutMs: 200 }),
        /closed before server ACK/i
      );
    });
  });

  describe('Poll send failure prevention & rollback', () => {
    const groupJid = groupsConfig.getGroupJid('Bot-testing') || '120363000000000001@g.us';

    it('keeps recurring schedule unmarked when multi-time poll ACK fails and succeeds on retry', async () => {
      const errSock = createMockWsSock({ ackMode: 'error', ackError: '479', sendDelayMs: 5, ackDelayMs: 5 });
      const ctx = createContext();

      const now = new Date();
      const { getSanJoseParts } = require('../lib/pollTime');
      const sj = getSanJoseParts(now);
      const todayKey = `${sj.year}-${String(sj.month + 1).padStart(2, '0')}-${String(sj.day).padStart(2, '0')}`;
      const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const DAY_MAP = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
      const todayIdx = DAY_MAP[sj.weekday];

      const sched = {
        id: 'rec_fail_test',
        remoteJid: groupJid,
        days: DAY_NAMES[todayIdx],
        daysList: [todayIdx],
        matchTime: '11:30pm',
        matchHour: 23,
        matchMinute: 30,
        postHour: 8,
        postMinute: 0,
        postTime: '8am',
        postDaysBefore: 0,
        type: 'opt_in',
        lineupGeneration: 'none',
        pin: true,
        timeSlots: [
          { dayWord: 'today', timeWord: '4pm', timeDisplay: '4 PM', size: null },
          { dayWord: 'today', timeWord: '5pm', timeDisplay: '5 PM', size: null }
        ],
        oneTime: true,
        enabled: true,
        completed: false,
        postedMatchDates: [],
        lastPostedMatchDate: null,
        advanceBookings: {
          [todayKey]: { completed: false, pollCreated: false, autoBookedCourts: [] }
        }
      };
      ctx.recurringPolls.set(sched.id, sched);

      await recurringPollsModule.checkAndPostRecurringPolls({
        sock: errSock,
        recurringPolls: ctx.recurringPolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: (...args) => pollCommands.createMatchPoll(...args, ctx),
        getTargetGroupJid: async () => groupJid,
        activePolls: ctx.activePolls,
        customSanJoseParts: { ...sj, hour: 8, minute: 5 }
      });

      // Because ACK failed, activePolls must remain empty and postedMatchDates must remain unmarked
      assert.equal(ctx.activePolls.size, 0);
      assert.deepEqual(sched.postedMatchDates, []);
      assert.equal(sched.lastPostedMatchDate, null);
      assert.equal(sched.enabled, true);
      assert.equal(sched.completed, false);
      assert.equal(sched.advanceBookings[todayKey].pollCreated, false);

      // Now retry with a healthy socket
      const okSock = createMockWsSock({ ackMode: 'auto', sendDelayMs: 5, ackDelayMs: 5 });
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock: okSock,
        recurringPolls: ctx.recurringPolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: (...args) => pollCommands.createMatchPoll(...args, ctx),
        getTargetGroupJid: async () => groupJid,
        activePolls: ctx.activePolls,
        customSanJoseParts: { ...sj, hour: 8, minute: 10 }
      });

      assert.equal(ctx.activePolls.size, 1);
      assert.deepEqual(sched.postedMatchDates, [todayKey]);
      assert.equal(sched.lastPostedMatchDate, todayKey);
      assert.equal(sched.completed, true);
      assert.equal(sched.enabled, false);
      const createdPoll = [...ctx.activePolls.values()][0];
      assert.equal(createdPoll.pinned, true);
      assert.equal(createdPoll.targetMatchDateKey, todayKey);
    });

    it('stops retrying recurring poll after MAX_POST_RETRIES on repeated server ACK errors', async () => {
      const errSock = createMockWsSock({ ackMode: 'error', ackError: '479', sendDelayMs: 5, ackDelayMs: 5 });
      const ctx = createContext();

      const now = new Date();
      const { getSanJoseParts } = require('../lib/pollTime');
      const sj = getSanJoseParts(now);
      const todayKey = `${sj.year}-${String(sj.month + 1).padStart(2, '0')}-${String(sj.day).padStart(2, '0')}`;
      const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
      const DAY_MAP = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
      const todayIdx = DAY_MAP[sj.weekday];

      const sched = {
        id: 'rec_ack_cap_test',
        remoteJid: groupJid,
        days: DAY_NAMES[todayIdx],
        daysList: [todayIdx],
        matchTime: '11:30pm',
        matchHour: 23,
        matchMinute: 30,
        postHour: 8,
        postMinute: 0,
        postTime: '8am',
        postDaysBefore: 0,
        type: 'opt_in',
        lineupGeneration: 'none',
        timeSlots: [
          { dayWord: 'today', timeWord: '4pm', timeDisplay: '4 PM', size: null },
          { dayWord: 'today', timeWord: '5pm', timeDisplay: '5 PM', size: null }
        ],
        oneTime: true,
        enabled: true,
        completed: false,
        postedMatchDates: [],
        lastPostedMatchDate: null
      };
      ctx.recurringPolls.set(sched.id, sched);

      for (let i = 0; i < 5; i++) {
        await recurringPollsModule.checkAndPostRecurringPolls({
          sock: errSock,
          recurringPolls: ctx.recurringPolls,
          persistPolls: ctx.persistPolls,
          createMatchPoll: (...args) => pollCommands.createMatchPoll(...args, ctx),
          getTargetGroupJid: async () => groupJid,
          activePolls: ctx.activePolls,
          customSanJoseParts: { ...sj, hour: 8, minute: 5 + i }
        });
      }

      const pollSends = errSock.events.filter((e) => e.phase === 'send_start' && e.kind === 'poll');
      const notifSends = errSock.events.filter((e) => e.phase === 'send_start' && e.kind === 'text');
      assert.equal(pollSends.length, 3, 'Should stop after 1 initial send + MAX_POST_RETRIES (2) retries');
      assert.equal(notifSends.length, 1, 'Should send at most 1 failure notification when retries are exhausted');
      assert.equal(ctx.activePolls.size, 0);
      assert.deepEqual(sched.postedMatchDates, []);
      assert.equal(sched.lastPostedMatchDate, null);
      assert.equal(sched.completed, false);
      assert.equal(sched.postAttempts[todayKey]?.exhausted, true);
    });

    it('handlePollSendFailed rolls back activePolls and recurring schedule state on WAMessageStatus.ERROR', () => {
      const ctx = createContext();
      const targetKey = '2026-12-12';
      const sched = {
        id: 'rec_err_rollback',
        remoteJid: groupJid,
        oneTime: true,
        enabled: false,
        completed: true,
        postedMatchDates: ['2026-12-05', targetKey],
        lastPostedMatchDate: targetKey,
        advanceBookings: {
          [targetKey]: { completed: true, pollCreated: true }
        }
      };
      ctx.recurringPolls.set(sched.id, sched);

      ctx.activePolls.set('poll_failed_1', {
        remoteJid: groupJid,
        name: 'Sat / Sun (Vote for time(s))',
        type: 'multi_time',
        scheduleId: sched.id,
        targetMatchDateKey: targetKey,
        createdAt: new Date().toISOString(),
        status: 'active'
      });
      ctx.latestPollIdByChat.set(groupJid, 'poll_failed_1');
      ctx.messageStore.set(`${groupJid}:poll_failed_1`, { fake: true });

      const didRollback = pollCommands.handlePollSendFailed(groupJid, 'poll_failed_1', ctx, { errorParams: ['479'] });
      assert.equal(didRollback, true);
      assert.equal(ctx.activePolls.has('poll_failed_1'), false);
      assert.equal(ctx.latestPollIdByChat.has(groupJid), false);
      assert.equal(ctx.messageStore.has(`${groupJid}:poll_failed_1`), false);
      assert.deepEqual(sched.postedMatchDates, ['2026-12-05']);
      assert.equal(sched.lastPostedMatchDate, '2026-12-05');
      assert.equal(sched.enabled, true);
      assert.equal(sched.completed, false);
      assert.equal(sched.advanceBookings[targetKey].pollCreated, false);
      assert.equal(sched.advanceBookings[targetKey].completed, false);
    });

    it('aborts pinning and returns sendFailed when poll is rolled back during pinDelayMs', async () => {
      const ctx = createContext({
        pinDelayMs: 60,
        unpinGapMs: 10
      });
      const sock = createMockWsSock({
        ackMode: 'auto',
        sendDelayMs: 5,
        ackDelayMs: 5,
        onSendComplete: ({ jid, content, sent }) => {
          if (content?.poll && sent?.key?.id) {
            setTimeout(() => {
              pollCommands.handlePollSendFailed(jid, sent.key.id, ctx, { errorParams: ['406'] });
            }, 20);
          }
        }
      });

      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        4,
        'tomorrow 7pm',
        'tomorrow',
        '7pm',
        'Admin',
        'admin@s.whatsapp.net',
        true,
        null,
        false,
        true,
        false,
        false,
        false,
        false,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { pin: true },
        ctx
      );

      assert.equal(res.sendFailed, true);
      assert.equal(res.rolledBack, true);
      assert.equal(ctx.activePolls.size, 0);
      // Pin should NOT have been sent
      const pinEvents = sock.events.filter((e) => e.kind === 'pin');
      assert.equal(pinEvents.length, 0);
    });
  });

  describe('Separation of unpinning old poll, creating new poll, and pinning new poll', () => {
    const groupJid = groupsConfig.getGroupJid('Bot-testing') || '120363000000000001@g.us';

    it('enforces unpin -> gap -> create -> gap -> pin sequence across expired unpin sweep and replacement', async () => {
      const sock = createMockWsSock({ ackMode: 'auto', sendDelayMs: 5, ackDelayMs: 5 });
      const ctx = createContext({
        unpinGapMs: 40,
        postReplaceGapMs: 30,
        postUnpinGapMs: 20,
        pinDelayMs: 40
      });

      // Create an expired pinned poll that unpinExpiredPolls will unpin
      const pastPlayMs = Date.now() - 3 * 60 * 60 * 1000;
      ctx.activePolls.set('old_expired_poll', {
        remoteJid: groupJid,
        status: 'expired',
        name: 'Expired Poll',
        playAt: new Date(pastPlayMs).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'old_expired_poll', fromMe: true }
      });

      await pollCommands.unpinExpiredPolls(sock, ctx, Date.now());
      assert.equal(ctx.activePolls.get('old_expired_poll').pinned, false);

      // Immediately create a new pinned multi-time poll in the same chat
      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        null,
        'tomorrow 4pm, tomorrow 5pm',
        'tomorrow',
        null,
        'Admin',
        'admin@s.whatsapp.net',
        false,
        null,
        false,
        true,
        true,
        false,
        false,
        true,
        'rec_sep_test',
        null,
        null,
        null,
        null,
        null,
        null,
        {
          pin: true,
          timeSlots: [
            { dayWord: 'tomorrow', timeWord: '4pm', timeDisplay: '4 PM', size: null },
            { dayWord: 'tomorrow', timeWord: '5pm', timeDisplay: '5 PM', size: null }
          ]
        },
        ctx
      );

      assert.equal(res.err, null);
      assert.equal(res.pinned, true);

      const sendStarts = sock.events.filter((e) => e.phase === 'send_start');
      const sendEnds = sock.events.filter((e) => e.phase === 'send_end');
      assert.deepEqual(sendStarts.map((e) => e.kind), ['unpin', 'poll', 'pin']);

      const unpinEnd = sendEnds.find((e) => e.kind === 'unpin');
      const pollStart = sendStarts.find((e) => e.kind === 'poll');
      const pollEnd = sendEnds.find((e) => e.kind === 'poll');
      const pinStart = sendStarts.find((e) => e.kind === 'pin');

      assert.ok(pollStart.at - unpinEnd.at >= 30, `Expected >=30ms unpin->poll gap, got ${pollStart.at - unpinEnd.at}ms`);
      assert.ok(pinStart.at - pollEnd.at >= 30, `Expected >=30ms poll->pin gap, got ${pinStart.at - pollEnd.at}ms`);
    });

    it('separates unpin, delete, create, and pin when replacing an active pinned poll', async () => {
      const sock = createMockWsSock({ ackMode: 'auto', sendDelayMs: 5, ackDelayMs: 5 });
      const ctx = createContext({
        unpinGapMs: 35,
        postReplaceGapMs: 35,
        postUnpinGapMs: 20,
        pinDelayMs: 35
      });

      ctx.activePolls.set('old_active_poll', {
        remoteJid: groupJid,
        status: 'active',
        name: 'Old Active Poll',
        playAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        pinned: true,
        isManual: false,
        messageKey: { remoteJid: groupJid, id: 'old_active_poll', fromMe: true }
      });

      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        4,
        'tomorrow 7pm',
        'tomorrow',
        '7pm',
        'Admin',
        'admin@s.whatsapp.net',
        true,
        'old_active_poll',
        false,
        true,
        false,
        false,
        false,
        false,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { pin: true },
        ctx
      );

      assert.equal(res.err, null);
      assert.equal(res.replacedOldPoll, true);
      assert.equal(res.pinned, true);

      const sendStarts = sock.events.filter((e) => e.phase === 'send_start');
      const sendEnds = sock.events.filter((e) => e.phase === 'send_end');
      assert.deepEqual(sendStarts.map((e) => e.kind), ['unpin', 'delete', 'poll', 'pin']);

      const unpinEnd = sendEnds.find((e) => e.kind === 'unpin');
      const deleteStart = sendStarts.find((e) => e.kind === 'delete');
      const deleteEnd = sendEnds.find((e) => e.kind === 'delete');
      const pollStart = sendStarts.find((e) => e.kind === 'poll');
      const pollEnd = sendEnds.find((e) => e.kind === 'poll');
      const pinStart = sendStarts.find((e) => e.kind === 'pin');

      assert.ok(deleteStart.at - unpinEnd.at >= 15, `Expected unpin->delete gap, got ${deleteStart.at - unpinEnd.at}ms`);
      assert.ok(pollStart.at - deleteEnd.at >= 25, `Expected delete->poll gap, got ${pollStart.at - deleteEnd.at}ms`);
      assert.ok(pinStart.at - pollEnd.at >= 25, `Expected poll->pin gap, got ${pinStart.at - pollEnd.at}ms`);
    });
  });
});
