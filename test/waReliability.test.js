process.env.NODE_ENV = 'test';
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const waReliability = require('../lib/waReliability');
const pollPinning = require('../lib/pollPinning');
const pollCommands = require('../lib/commands/poll');
const recurringPollsModule = require('../lib/recurringPolls');
const groupsConfig = require('../lib/groupsConfig');
const anthropic = require('../lib/anthropic');
const llmRateLimit = require('../lib/llmRateLimit');
const { getResponse, handleIncomingPollCreation } = require('../index');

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
  const sent = [];
  let activeSends = 0;
  let maxConcurrentSends = 0;
  let counter = 0;

  const sock = {
    ws,
    events,
    sent,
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
      sent.push({ jid, content, options, sent: sentObj });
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

  describe("Poll option minimum (>= 2) and natural-language routing regressions", () => {
    const groupJid = groupsConfig.getGroupJid("Bot-testing") || "120363000000000001@g.us";

    it("lets conditional and court-check natural-language prompts fall through to Claude", () => {
      assert.equal(
        pollCommands.parsePollCreationText("check if there is court tomorrow at 8:30am and create a poll for one doubles if there is one"),
        null
      );
      assert.equal(
        pollCommands.parsePollCreationText("see if courts are open tomorrow 9am and create a poll if available"),
        null
      );
      assert.equal(
        pollCommands.parsePollCreationText("create a poll for 4 tomorrow 9am if a court is free"),
        null
      );
      assert.equal(
        pollCommands.parsePollCreationText("should we create a poll for tomorrow 8:30am?"),
        null
      );
    });

    it("parses N doubles and N singles cleanly in parsePollCreationText and parseRecurringPollText", () => {
      const p1 = pollCommands.parsePollCreationText("create a poll for one doubles tomorrow 8:30am");
      assert.ok(p1);
      assert.equal(p1.size, 4);

      const p2 = pollCommands.parsePollCreationText("!poll 2 doubles tomorrow 8:30am");
      assert.ok(p2);
      assert.equal(p2.size, 8);

      const p3 = pollCommands.parsePollCreationText("!poll one singles tomorrow 9am");
      assert.ok(p3);
      assert.equal(p3.size, 2);

      const rec = recurringPollsModule.parseRecurringPollText("!recurringpoll one doubles 8:30am mon post at 7am");
      assert.ok(rec);
      assert.equal(rec.size, 4);
    });

    it("rejects size=1 for fixed-spot match polls without sending or persisting a 1-option poll", async () => {
      const sock = createMockWsSock({ ackMode: "auto" });
      const ctx = createContext();

      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        1,
        "tomorrow 8:30am",
        "tomorrow",
        "8:30am",
        "Rahul",
        "rahul@s.whatsapp.net",
        true,
        null,
        false,
        false,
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
        ctx
      );

      assert.ok(res.err);
      assert.match(res.err, /at least 2 players/i);
      assert.equal(sock.sent.length, 0);
      assert.equal(ctx.activePolls.size, 0);
    });

    it("pads 1-slot singles poll (size=2 with creator) to 2 WhatsApp options and ignores No / Can't play votes", async () => {
      const crypto = require("crypto");
      const hashOpt = (s) => crypto.createHash("sha256").update(s).digest();
      const sock = createMockWsSock({ ackMode: "auto" });
      const ctx = createContext();

      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        2,
        "tomorrow 9am",
        "tomorrow",
        "9am",
        "Rahul",
        "rahul@s.whatsapp.net",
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
        { lineupGeneration: "none", pin: false },
        ctx
      );

      assert.equal(res.err, null);
      const sentPoll = sock.sent.find((s) => s.content?.poll);
      assert.ok(sentPoll);
      assert.equal(sentPoll.content.poll.values.length, 2);
      assert.deepEqual(sentPoll.content.poll.values, ["Player 2", "No / Can't play"]);

      const pollState = ctx.activePolls.get(res.pollId);
      assert.ok(pollState);

      // Suppose Bob votes "No / Can't play" first: should NOT fill slot 2
      await pollCommands.processPollVoteEvent(
        sock,
        { id: res.pollId, remoteJid: groupJid },
        [{ pollUpdateMessageKey: { participant: "bob@s.whatsapp.net" }, vote: { selectedOptions: [hashOpt("No / Can't play")] }, senderTimestampMs: 1000 }],
        ctx
      );
      assert.equal(pollState.status, "active");

      const aggAfterNo = [
        { name: "Player 2", voters: [] },
        { name: "No / Can't play", voters: ["bob@s.whatsapp.net"] }
      ];
      const rosterAfterNo = pollCommands.resolveFixedPollRoster(pollState, aggAfterNo);
      assert.equal(rosterAfterNo.filledCount, 1);
      assert.equal(rosterAfterNo.totalSlotsCount, 2);
      assert.equal(rosterAfterNo.isAllFilled, false);
      assert.deepEqual(rosterAfterNo.players, ["Rahul"]);

      // Now Alice votes "Player 2": should fill 2/2 cleanly
      await pollCommands.processPollVoteEvent(
        sock,
        { id: res.pollId, remoteJid: groupJid },
        [{ pollUpdateMessageKey: { participant: "alice@s.whatsapp.net" }, vote: { selectedOptions: [hashOpt("Player 2")] }, senderTimestampMs: 2000 }],
        ctx
      );
      assert.equal(pollState.status, "filled");
      assert.equal(pollState.lastPlayers.length, 2);
    });

    it("pads 1-slot Part 1 in maxOptionsPerPoll=2 doubles poll while keeping totalSlotsCount=4", async () => {
      const sock = createMockWsSock({ ackMode: "auto" });
      const ctx = createContext();

      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        4,
        "tomorrow 8am",
        "tomorrow",
        "8am",
        "Rahul",
        "rahul@s.whatsapp.net",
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
        { maxOptionsPerPoll: 2, lineupGeneration: "none", pin: false },
        ctx
      );

      assert.equal(res.err, null);
      const pollMsgs = sock.sent.filter((s) => s.content?.poll);
      assert.equal(pollMsgs.length, 2);
      assert.deepEqual(pollMsgs[0].content.poll.values, ["Player 2", "No / Can't play"]);
      assert.deepEqual(pollMsgs[1].content.poll.values, ["Player 3", "Player 4"]);

      const [part1State, part2State] = [...ctx.activePolls.values()];
      assert.ok(part1State);
      assert.ok(part2State);
      const roster1 = pollCommands.resolveFixedPollRoster(part1State, []);
      const roster2 = pollCommands.resolveFixedPollRoster(part2State, []);
      assert.equal(roster1.totalSlotsCount, 2);
      assert.equal(roster2.totalSlotsCount, 2);
      assert.deepEqual(roster1.players, ["Rahul"]);
    });

    it("routes all @tenbot natural-language poll & recurring-poll requests to Claude while keeping !commands direct", async () => {
      const origCallMessages = anthropic.callAnthropicMessages;
      const sock = createMockWsSock({ ackMode: "auto" });
      const ctx = createContext();
      const promptsSeen = [];
      try {
        llmRateLimit.resetDailyUsage();
        anthropic.callAnthropicMessages = async ({ messages }) => {
          const last = messages[messages.length - 1]?.content || "";
          promptsSeen.push(last);
          return {
            content: [{ type: "text", text: "LLM handled" }],
            usage: { input_tokens: 10, output_tokens: 5 }
          };
        };

        const makeMsg = (id) => ({ key: { remoteJid: groupJid, id, participant: "rahul@s.whatsapp.net" } });

        const r1 = await getResponse(
          sock,
          "@tenbot check if there is court tomorrow at 8:30am and create a poll for one doubles if there is one",
          groupJid,
          "Rahul",
          makeMsg("m_cond"),
          ctx
        );
        const r2 = await getResponse(
          sock,
          "@tenbot create a poll for 4 tomorrow 7pm",
          groupJid,
          "Rahul",
          makeMsg("m_direct_nl"),
          ctx
        );
        const r3 = await getResponse(
          sock,
          "@tenbot create a recurring poll for 4 every Monday at 8am",
          groupJid,
          "Rahul",
          makeMsg("m_rec_nl"),
          ctx
        );

        assert.equal(r1, "LLM handled");
        assert.equal(r2, "LLM handled");
        assert.equal(r3, "LLM handled");
        assert.equal(promptsSeen.length, 3);
        assert.equal(sock.sent.filter((s) => s.content?.poll).length, 0);

        // Free-form court cancellation & score reports addressed to @tenbot also route through Claude
        const r4 = await getResponse(
          sock,
          "@tenbot cancel court reservation 194617",
          groupJid,
          "Rahul",
          makeMsg("m_cancel_nl"),
          ctx
        );
        const r5 = await getResponse(
          sock,
          "@tenbot delete booking 194617",
          groupJid,
          "Rahul",
          makeMsg("m_delete_nl"),
          ctx
        );
        ctx.activePolls.set("p_score_roster", {
          remoteJid: groupJid,
          status: "filled",
          lastPlayers: ["Rahul", "Alice", "Bob", "Carol"]
        });
        const r6 = await getResponse(
          sock,
          "@tenbot Rahul & Alice beat Bob & Carol 6-4 6-3",
          groupJid,
          "Rahul",
          makeMsg("m_score_nl"),
          ctx
        );
        ctx.activePolls.delete("p_score_roster");

        assert.equal(r4, "LLM handled");
        assert.equal(r5, "LLM handled");
        assert.equal(r6, "LLM handled");
        assert.equal(promptsSeen.length, 6);

        // Explicit !commands (even with @tenbot prefix) still bypass LLM cleanly
        const rCmd = await getResponse(
          sock,
          "@tenbot !poll 2 doubles tomorrow 8:30am --no-matchups",
          groupJid,
          "Rahul",
          makeMsg("m_cmd"),
          ctx
        );
        assert.equal(promptsSeen.length, 6);
        assert.equal(sock.sent.filter((s) => s.content?.poll).length, 1);
        assert.equal(ctx.activePolls.size, 1);
        const created = [...ctx.activePolls.values()][0];
        assert.equal(created.size, 8);
        assert.equal(rCmd, "");
      } finally {
        anthropic.callAnthropicMessages = origCallMessages;
      }
    });

    it("does not run court-cancellation LLM detection on unaddressed messages without @tenbot", async () => {
      const { routeCommand, lineupCommands } = require("../lib/commands");
      const origIsConfigured = anthropic.isAnthropicConfigured;
      const origCallMessages = anthropic.callAnthropicMessages;
      const origCallJson = anthropic.callAnthropicJson;
      const origCheckCancel = lineupCommands.checkCourtCancellationWithLLM;
      const origParseLineup = lineupCommands.parseLineupWithLLM;
      const sock = createMockWsSock({ ackMode: "auto" });
      const ctx = createContext();
      let messagesCalls = 0;
      let jsonCalls = 0;
      let cancelCheckCalls = 0;
      try {
        llmRateLimit.resetDailyUsage();
        anthropic.isAnthropicConfigured = () => true;
        anthropic.callAnthropicMessages = async () => {
          messagesCalls += 1;
          return { content: [{ type: "text", text: "LLM handled" }], usage: { input_tokens: 10, output_tokens: 5 } };
        };
        anthropic.callAnthropicJson = async () => {
          jsonCalls += 1;
          return { isCourtCancelled: true, pollId: "p_active", reason: "cancelled" };
        };
        lineupCommands.checkCourtCancellationWithLLM = async (...args) => {
          cancelCheckCalls += 1;
          return origCheckCancel(...args);
        };
        lineupCommands.parseLineupWithLLM = async () => null;

        ctx.activePolls.set("p_active", {
          remoteJid: groupJid,
          status: "active",
          name: "Tomorrow 8:30am",
          when: "Tomorrow 8:30am"
        });

        const msg = { key: { remoteJid: groupJid, id: "m_unaddr_cancel", participant: "rahul@s.whatsapp.net" } };
        const routeRes = await routeCommand(
          sock,
          "Cancelled the court for tomorrow 8:30am",
          groupJid,
          "Rahul",
          msg,
          ctx
        );
        assert.equal(routeRes, null);
        assert.equal(cancelCheckCalls, 0);
        assert.equal(jsonCalls, 0);
        assert.equal(ctx.activePolls.get("p_active").status, "active");

        const unaddressedRes = await getResponse(
          sock,
          "Cancelled the court for tomorrow 8:30am",
          groupJid,
          "Rahul",
          msg,
          ctx
        );

        assert.equal(unaddressedRes, null);
        assert.equal(cancelCheckCalls, 0);
        assert.equal(jsonCalls, 0);
        assert.equal(messagesCalls, 0);
        assert.equal(ctx.activePolls.get("p_active").status, "active");
        assert.equal(sock.sent.filter((s) => s.content?.react).length, 0);

        const addressedRes = await getResponse(
          sock,
          "@tenbot Cancelled the court for tomorrow 8:30am",
          groupJid,
          "Rahul",
          { key: { remoteJid: groupJid, id: "m_addr_cancel", participant: "rahul@s.whatsapp.net" } },
          ctx
        );
        assert.equal(addressedRes, "LLM handled");
        assert.equal(cancelCheckCalls, 0);
        assert.equal(messagesCalls, 1);
      } finally {
        anthropic.isAnthropicConfigured = origIsConfigured;
        anthropic.callAnthropicMessages = origCallMessages;
        anthropic.callAnthropicJson = origCallJson;
        lineupCommands.checkCourtCancellationWithLLM = origCheckCancel;
        lineupCommands.parseLineupWithLLM = origParseLineup;
      }
    });
  });

  describe('Incoming pollCreationMessage race protection', () => {
    it('never overwrites a recurring multi-time poll with isManual=true when messages.upsert fires during ACK wait', async () => {
      const groupJid = '120363499999999999@g.us';
      const ctx = createContext({
        ackTimeoutMs: 500,
        pinDelayMs: 0,
        unpinGapMs: 0,
        postReplaceGapMs: 0
      });
      ctx.recurringPolls.set('rec_multi_1', {
        id: 'rec_multi_1',
        remoteJid: groupJid,
        enabled: true,
        title: 'Evening / Morning Play',
        lineupGeneration: 'filled'
      });

      let upsertPromise = null;
      let llmCalls = 0;
      const sock = createMockWsSock({
        ackMode: 'auto',
        sendDelayMs: 2,
        ackDelayMs: 35,
        onSendComplete: ({ jid, content, sent }) => {
          if (!content?.poll) return;
          // Simulate Baileys emitting messages.upsert for the bot-sent poll BEFORE the ACK resolves
          upsertPromise = handleIncomingPollCreation(
            sock,
            {
              key: { remoteJid: jid, id: sent.key.id, fromMe: true },
              message: sent.message
            },
            sent.message.pollCreationMessage,
            {
              activePolls: ctx.activePolls,
              messageStore: ctx.messageStore,
              latestPollIdByChat: ctx.latestPollIdByChat,
              persistPolls: ctx.persistPolls,
              pollContext: ctx,
              interpretManualPollWithLLM: async () => {
                llmCalls += 1;
                return { isMatchScheduling: true, type: 'manual', when: 'Today 6:00 PM' };
              }
            }
          );
        }
      });

      const res = await pollCommands.createMultiTimePoll({
        sock,
        remoteJid: groupJid,
        effectiveConfigJid: groupJid,
        timeSlotsInput: [
          { dayWord: 'today', timeWord: '6:00 PM' },
          { dayWord: 'tomorrow', timeWord: '9:00 AM' }
        ],
        isRecurring: true,
        scheduleId: 'rec_multi_1',
        effectiveLineupGen: 'filled',
        context: ctx
      });

      assert.equal(res.err, null);
      assert.ok(upsertPromise, 'Expected messages.upsert hook to fire during send');
      const manualTracked = await upsertPromise;
      assert.equal(manualTracked, false);
      assert.equal(llmCalls, 0);
      assert.equal(sock.sent.filter((s) => s.content?.react?.text === '🤖').length, 0);

      const state = ctx.activePolls.get(res.pollId);
      assert.ok(state);
      assert.equal(state.isManual, false);
      assert.equal(state.isRecurring, true);
      assert.equal(state.scheduleId, 'rec_multi_1');
      assert.equal(state.type, 'multi_time');
      assert.equal(pollCommands.isPendingBotPollId(res.pollId), false);
    });

    it('prevents slow manual LLM interpretation from clobbering activePolls and still tracks true user manual polls', async () => {
      const groupJid = '120363499999999998@g.us';
      const ctx = createContext();
      const sock = createMockWsSock({ ackMode: 'auto', sendDelayMs: 2, ackDelayMs: 5 });

      // 1. Even if an async LLM call started before activePolls was populated, re-check prevents overwrite
      const racePollId = 'race_multi_poll_id';
      let llmStartedResolve;
      const llmStarted = new Promise((r) => { llmStartedResolve = r; });
      let releaseLlm;
      const llmGate = new Promise((r) => { releaseLlm = r; });

      const racePromise = handleIncomingPollCreation(
        sock,
        {
          key: { remoteJid: groupJid, id: racePollId, fromMe: false, participant: 'alice@s.whatsapp.net' },
          pushName: 'Alice',
          message: {
            pollCreationMessage: {
              name: 'Today / Tomorrow (Vote for time(s))',
              options: [{ optionName: 'Today 6:00 PM' }, { optionName: 'Tomorrow 9:00 AM' }]
            }
          }
        },
        null,
        {
          activePolls: ctx.activePolls,
          messageStore: ctx.messageStore,
          latestPollIdByChat: ctx.latestPollIdByChat,
          persistPolls: ctx.persistPolls,
          pollContext: ctx,
          interpretManualPollWithLLM: async () => {
            llmStartedResolve();
            await llmGate;
            return { isMatchScheduling: true, type: 'manual', when: 'Today 6:00 PM' };
          }
        }
      );

      await llmStarted;
      // Recurring poll finishes registering while LLM call is in flight
      ctx.activePolls.set(racePollId, {
        remoteJid: groupJid,
        type: 'multi_time',
        status: 'active',
        isManual: false,
        isRecurring: true,
        scheduleId: 'rec_multi_2'
      });
      releaseLlm();

      const overwritten = await racePromise;
      assert.equal(overwritten, false);
      assert.equal(ctx.activePolls.get(racePollId).isManual, false);
      assert.equal(ctx.activePolls.get(racePollId).scheduleId, 'rec_multi_2');
      assert.equal(sock.sent.filter((s) => s.content?.react?.text === '🤖').length, 0);

      // 2. A genuine user-created manual poll (fromMe=false, not in activePolls or pending) is still tracked
      const manualPollId = 'user_manual_poll_1';
      const tracked = await handleIncomingPollCreation(
        sock,
        {
          key: { remoteJid: groupJid, id: manualPollId, fromMe: false, participant: 'alice@s.whatsapp.net' },
          pushName: 'Alice',
          message: {
            pollCreationMessage: {
              name: 'Doubles Tomorrow 7pm',
              options: [{ optionName: 'Player 1' }, { optionName: 'Player 2' }, { optionName: 'Player 3' }, { optionName: 'Player 4' }]
            }
          }
        },
        null,
        {
          activePolls: ctx.activePolls,
          messageStore: ctx.messageStore,
          latestPollIdByChat: ctx.latestPollIdByChat,
          persistPolls: ctx.persistPolls,
          pollContext: ctx,
          interpretManualPollWithLLM: async () => ({
            isMatchScheduling: true,
            type: 'manual',
            size: 4,
            when: 'Tomorrow 7pm',
            dayWord: 'tomorrow',
            timeWord: '7:00 PM'
          })
        }
      );

      assert.equal(tracked, true);
      assert.equal(ctx.activePolls.get(manualPollId).isManual, true);
      assert.equal(sock.sent.filter((s) => s.content?.react?.text === '🤖').length, 1);
    });
  });
});
