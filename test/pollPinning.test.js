process.env.NODE_ENV = 'test';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const pollPinning = require('../lib/pollPinning');
const recurringPollsModule = require('../lib/recurringPolls');
const pollCommands = require('../lib/commands/poll');
const groupsConfig = require('../lib/groupsConfig');
const pollTime = require('../lib/pollTime');

function createMockSock({ failNextPollSend = false, failPinSend = false } = {}) {
  const sent = [];
  let counter = 0;
  return {
    sent,
    failNextPollSend,
    failPinSend,
    user: { id: 'bot@s.whatsapp.net', lid: 'bot@lid' },
    async sendMessage(jid, content) {
      if (content?.poll && this.failNextPollSend) {
        this.failNextPollSend = false;
        throw new Error('simulated poll send failure');
      }
      if (content?.pin && this.failPinSend) {
        throw new Error('simulated pin protocol failure');
      }
      counter += 1;
      const msgId = content?.poll
        ? `poll_${counter}`
        : (content?.pin ? `pinop_${counter}` : (content?.delete ? `del_${counter}` : `txt_${counter}`));
      const msg = {
        key: { remoteJid: jid, id: msgId, fromMe: true },
        message: content?.poll ? {
          pollCreationMessage: {
            name: content.poll.name,
            options: content.poll.values.map((v) => ({ optionName: v }))
          }
        } : content
      };
      sent.push({ jid, content, msg });
      return msg;
    },
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: 'Bot-testing',
        participants: [
          { id: 'admin@s.whatsapp.net', lid: 'admin@lid', admin: 'admin' },
          { id: 'user@s.whatsapp.net', lid: 'user@lid', admin: null }
        ]
      };
    }
  };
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
    ...overrides
  };
}

function adminMsg(groupJid) {
  return { key: { remoteJid: groupJid, participant: 'admin@s.whatsapp.net' } };
}

describe('Poll Pinning Support', () => {
  describe('lib/pollPinning helpers', () => {
    it('parses and formats pin durations accurately', () => {
      assert.equal(pollPinning.parsePinDuration('24h'), 86400);
      assert.equal(pollPinning.parsePinDuration('1d'), 86400);
      assert.equal(pollPinning.parsePinDuration(86400), 86400);
      assert.equal(pollPinning.parsePinDuration('7d'), 604800);
      assert.equal(pollPinning.parsePinDuration('1week'), 604800);
      assert.equal(pollPinning.parsePinDuration('30d'), 2592000);
      assert.equal(pollPinning.parsePinDuration('1month'), 2592000);
      assert.equal(pollPinning.parsePinDuration('default'), null);
      assert.equal(pollPinning.parsePinDuration('auto'), null);
      assert.equal(pollPinning.parsePinDuration(null), null);
      assert.equal(pollPinning.parsePinDuration('12h'), undefined);
      assert.equal(pollPinning.parsePinDuration(undefined), undefined);

      assert.equal(pollPinning.formatPinDuration(86400), '24h');
      assert.equal(pollPinning.formatPinDuration(604800), '7d');
      assert.equal(pollPinning.formatPinDuration(2592000), '30d');
      assert.equal(pollPinning.formatPinDuration(null), 'auto');
    });

    it('parses pin count values and resolves Baileys pin duration', () => {
      assert.equal(pollPinning.parsePinCount(2), 2);
      assert.equal(pollPinning.parsePinCount('3'), 3);
      assert.equal(pollPinning.parsePinCount(0), 0);
      assert.equal(pollPinning.parsePinCount('default'), null);
      assert.equal(pollPinning.parsePinCount('reset'), null);
      assert.equal(pollPinning.parsePinCount(-1), undefined);
      assert.equal(pollPinning.parsePinCount(1.5), undefined);
      assert.equal(pollPinning.parsePinCount('abc'), undefined);

      const now = Date.now();
      assert.equal(pollPinning.resolveBaileysPinSeconds(now + 2 * 86400 * 1000, null), 604800);
      assert.equal(pollPinning.resolveBaileysPinSeconds(now + 10 * 86400 * 1000, null), 2592000);
      assert.equal(pollPinning.resolveBaileysPinSeconds(now + 10 * 86400 * 1000, 86400), 86400);
    });
  });

  describe('command and NL parsers', () => {
    it('parses pin flags without consuming player count after bare --pin', () => {
      const p1 = pollCommands.parsePollCreationText('!poll --pin 4 tomorrow 7pm');
      assert.equal(p1.pin, true);
      assert.equal(p1.size, 4);
      assert.equal(p1.dayWord, 'tomorrow');

      const p2 = pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm --pin --pin-duration=24h');
      assert.equal(p2.pin, true);
      assert.equal(p2.pinDuration, 86400);
      assert.equal(p2.size, 4);

      const p3 = pollCommands.parsePollCreationText('create a pinned poll for 4 at 7pm tomorrow');
      assert.equal(p3.pin, true);
      assert.equal(p3.size, 4);

      const p4 = pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm --no-pin');
      assert.equal(p4.pin, false);
      assert.equal(p4.size, 4);

      const p5 = pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm --pin-duration=12h');
      assert.equal(p5.pinDurationInvalid, '12h');
    });

    it('parses recurring pin and pinCount flags and NL phrases', () => {
      const r1 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --pin');
      assert.equal(r1.pin, true);
      assert.equal(r1.pinCount, undefined);

      const r2 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --pin-count=2');
      assert.equal(r2.pin, true);
      assert.equal(r2.pinCount, 2);

      const r3 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --keep-pinned 3');
      assert.equal(r3.pin, true);
      assert.equal(r3.pinCount, 3);

      const r4 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --pinned-instances=2 --pin-duration=30d');
      assert.equal(r4.pin, true);
      assert.equal(r4.pinCount, 2);
      assert.equal(r4.pinDuration, 2592000);

      const r5 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays keep last 2 pinned');
      assert.equal(r5.pin, true);
      assert.equal(r5.pinCount, 2);

      const r6 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --pin-count=0');
      assert.equal(r6.pin, false);
      assert.equal(r6.pinCount, null);

      const m1 = recurringPollsModule.parseRecurringPollText('!modifyrecurringpoll rec_1 --keep-pinned=2');
      assert.equal(m1.action, 'modify');
      assert.equal(m1.updates.pin, true);
      assert.equal(m1.updates.pinCount, 2);

      const m2 = recurringPollsModule.parseRecurringPollText('!modifyrecurringpoll rec_1 --pin-count=default');
      assert.equal(m2.action, 'modify');
      assert.equal(m2.updates.pinCount, null);

      const m3 = recurringPollsModule.parseRecurringPollText('!modifyrecurringpoll rec_1 --no-pin');
      assert.equal(m3.action, 'modify');
      assert.equal(m3.updates.pin, false);

      const mi1 = pollCommands.parseModifyInstanceCommand('!modifyinstance rec_1 --pin');
      assert.equal(mi1.targetId, 'rec_1');
      assert.equal(mi1.updates.pin, true);

      const mi2 = pollCommands.parseModifyInstanceCommand('!modifyinstance rec_1 --unpin');
      assert.equal(mi2.targetId, 'rec_1');
      assert.equal(mi2.updates.pin, false);
    });
  });

  describe('single, multi-time, simulation, and scheduled one-time poll pinning', () => {
    const groupJid = groupsConfig.getGroupJid('Bot-testing') || '120363000000000001@g.us';

    it('pins a single poll created via !poll --pin and executePollTool create_poll', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      await pollCommands.handleDirectPollCreation(
        sock,
        groupJid,
        'Admin',
        adminMsg(groupJid),
        pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm --pin --pin-duration=24h'),
        { isCommand: true },
        ctx
      );

      const pollMsgs = sock.sent.filter((s) => s.content?.poll);
      const pinMsgs = sock.sent.filter((s) => s.content?.pin);
      assert.equal(pollMsgs.length, 1);
      assert.equal(pinMsgs.length, 1);
      assert.equal(pinMsgs[0].content.type, 1);
      assert.equal(pinMsgs[0].content.time, 86400);
      assert.equal(pinMsgs[0].content.pin.id, pollMsgs[0].msg.key.id);

      const state = ctx.activePolls.get(pollMsgs[0].msg.key.id);
      assert.equal(state.pinned, true);
      assert.equal(state.pinDuration, 86400);

      // Tool path
      const sock2 = createMockSock();
      const ctx2 = createContext();
      const toolOut = await pollCommands.executePollTool(
        sock2,
        'create_poll',
        { size: 4, when: 'tomorrow 8pm', pin: true, pinDuration: '7d' },
        'Admin',
        'admin@s.whatsapp.net',
        groupJid,
        adminMsg(groupJid),
        ctx2
      );
      assert.match(toolOut, /created/i);
      const pinMsgs2 = sock2.sent.filter((s) => s.content?.pin);
      assert.equal(pinMsgs2.length, 1);
      assert.equal(pinMsgs2[0].content.type, 1);
      assert.equal(pinMsgs2[0].content.time, 604800);
    });

    it('simulates pinning in !simulatepoll without sending any WhatsApp pin message', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      const reply = await pollCommands.handleDirectPollCreation(
        sock,
        groupJid,
        'Admin',
        adminMsg(groupJid),
        pollCommands.parsePollCreationText('!simulatepoll 4 tomorrow 7pm --courts-strategy=none --pin --pin-duration=24h'),
        { isCommand: true, isSimulation: true },
        ctx
      );

      assert.match(reply, /Pin Poll:\* Yes \(24h\)/);
      const pinMsgs = sock.sent.filter((s) => s.content?.pin);
      assert.equal(pinMsgs.length, 0);
      assert.equal(ctx.activePolls.size, 0);
    });

    it('preserves pin config for future scheduled one-time polls (!poll ... at <postTime>)', async () => {
      const sock = createMockSock();
      const ctx = createContext({ customSanJoseParts: { year: 2026, month: 5, day: 10, hour: 15, minute: 0, second: 0 } });

      const reply = await pollCommands.handleDirectPollCreation(
        sock,
        groupJid,
        'Admin',
        adminMsg(groupJid),
        pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm at 11pm --pin --pin-duration=7d'),
        { isCommand: true },
        ctx
      );

      assert.match(reply, /Pin Poll:\* Yes \(7d\)/);
      assert.equal(ctx.recurringPolls.size, 1);
      const sched = [...ctx.recurringPolls.values()][0];
      assert.equal(sched.oneTime, true);
      assert.equal(sched.pin, true);
      assert.equal(sched.pinDuration, 604800);
    });

    it('pins a multi-time poll when pin: true is passed', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      const res = await pollCommands.createMatchPoll(
        sock,
        groupJid,
        4,
        'Saturday 8am, 9:30am',
        'Saturday',
        null,
        'Admin',
        'admin@s.whatsapp.net',
        false,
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
        ctx,
        {
          pin: true,
          timeSlots: [
            { dayWord: 'Saturday', timeWord: '8am', timeDisplay: '8:00 AM', size: 4 },
            { dayWord: 'Saturday', timeWord: '9:30am', timeDisplay: '9:30 AM', size: 4 }
          ]
        }
      );

      assert.equal(res.pinned, true);
      const pinMsgs = sock.sent.filter((s) => s.content?.pin);
      assert.equal(pinMsgs.length, 1);
      assert.equal(pinMsgs[0].content.type, 1);
      const state = ctx.activePolls.get(res.pollId);
      assert.equal(state.pinned, true);
    });
  });

  describe('recurring poll pin rotation, safety, lifecycle, and in-place modifications', () => {
    const groupJid = groupsConfig.getGroupJid('Bot-testing') || '120363000000000001@g.us';

    it('unpins the previous instance BEFORE pinning the new one when pinCount is unspecified (default 1)', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      const schedMsg = await recurringPollsModule.scheduleRecurringPoll({
        recurringPolls: ctx.recurringPolls,
        persistPolls: ctx.persistPolls,
        targetChatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        params: {
          size: 4,
          matchTime: '7pm',
          postTime: '1 day before at 8am',
          days: 'everyday',
          courtsStrategy: 'none',
          pin: true
        }
      });
      assert.match(schedMsg, /Pin Poll:\* Yes \(keep 1 pinned — unpins previous\)/);
      const [schedId, sched] = [...ctx.recurringPolls.entries()][0];
      assert.equal(sched.pin, true);
      assert.equal(sched.pinCount, null);

      const day0 = pollTime.getSanJoseParts(new Date(Date.now()));
      const day1 = pollTime.getSanJoseParts(new Date(Date.now() + 86400 * 1000));
      const day2 = pollTime.getSanJoseParts(new Date(Date.now() + 2 * 86400 * 1000));
      const pad2 = (n) => String(n).padStart(2, '0');
      const day2TargetKey = `${day2.year}-${pad2(day2.month + 1)}-${pad2(day2.day)}`;
      const day3Date = pollTime.getSanJoseParts(new Date(Date.now() + 3 * 86400 * 1000));
      const day3TargetKey = `${day3Date.year}-${pad2(day3Date.month + 1)}-${pad2(day3Date.day)}`;

      // Post 1 (today 8:05 AM PT -> posts tomorrow's match poll)
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { ...day0, hour: 8, minute: 5, second: 0 }
      });
      assert.equal(sched.pinnedInstances.length, 1);
      const poll1Id = sched.pinnedInstances[0].pollId;
      assert.equal(ctx.activePolls.get(poll1Id).pinned, true);

      // Post 2 (tomorrow 8:05 AM PT -> posts day+2 match poll)
      const beforeDay2Len = sock.sent.length;
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { ...day1, hour: 8, minute: 5, second: 0 }
      });
      const day2PinOps = sock.sent.slice(beforeDay2Len).filter((s) => s.content?.pin);
      assert.equal(day2PinOps.length, 2);
      // Unpin previous MUST happen BEFORE pin new
      assert.equal(day2PinOps[0].content.type, 2);
      assert.equal(day2PinOps[0].content.pin.id, poll1Id);
      assert.equal(day2PinOps[1].content.type, 1);

      const poll2Id = day2PinOps[1].content.pin.id;
      assert.notEqual(poll2Id, poll1Id);
      assert.equal(ctx.activePolls.get(poll1Id).pinned, false);
      assert.equal(ctx.activePolls.get(poll2Id).pinned, true);
      assert.deepEqual(sched.pinnedInstances.map((e) => e.pollId), [poll2Id]);

      // Day 3 via triggerRecurringPoll
      const beforeDay3Len = sock.sent.length;
      const trigRes = await recurringPollsModule.triggerRecurringPoll({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        scheduleId: schedId,
        targetDayOrDate: day3TargetKey,
        force: false,
        chatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        createMatchPoll: pollCommands.createMatchPoll,
        context: ctx,
        customSanJoseParts: { ...day1, hour: 9, minute: 0, second: 0 }
      });
      assert.match(trigRes, /Triggered poll for recurring schedule/);
      const day3PinOps = sock.sent.slice(beforeDay3Len).filter((s) => s.content?.pin);
      assert.equal(day3PinOps.length, 2);
      assert.equal(day3PinOps[0].content.type, 2);
      assert.equal(day3PinOps[0].content.pin.id, poll2Id);
      assert.equal(day3PinOps[1].content.type, 1);
    });

    it('keeps up to N pinned instances when pinCount=2 and only unpins oldest when exceeded', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      await recurringPollsModule.scheduleRecurringPoll({
        recurringPolls: ctx.recurringPolls,
        persistPolls: ctx.persistPolls,
        targetChatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        params: {
          size: 4,
          matchTime: '7pm',
          postTime: '1 day before at 8am',
          days: 'everyday',
          courtsStrategy: 'none',
          pin: true,
          pinCount: 2
        }
      });
      const [schedId, sched] = [...ctx.recurringPolls.entries()][0];
      const d0 = pollTime.getSanJoseParts(new Date(Date.now()));
      const d1 = pollTime.getSanJoseParts(new Date(Date.now() + 86400 * 1000));
      const d2 = pollTime.getSanJoseParts(new Date(Date.now() + 2 * 86400 * 1000));

      // Post 1
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { ...d0, hour: 8, minute: 5, second: 0 }
      });
      const id1 = sched.pinnedInstances[0].pollId;

      // Post 2 -> should NOT unpin #1
      const before2 = sock.sent.length;
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { ...d1, hour: 8, minute: 5, second: 0 }
      });
      const ops2 = sock.sent.slice(before2).filter((s) => s.content?.pin);
      assert.equal(ops2.length, 1);
      assert.equal(ops2[0].content.type, 1);
      const id2 = sched.pinnedInstances[1].pollId;
      assert.equal(ctx.activePolls.get(id1).pinned, true);
      assert.equal(ctx.activePolls.get(id2).pinned, true);

      // Post 3 -> should unpin #1 BEFORE pinning #3, keeping [#2, #3]
      const before3 = sock.sent.length;
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { ...d2, hour: 8, minute: 5, second: 0 }
      });
      const ops3 = sock.sent.slice(before3).filter((s) => s.content?.pin);
      assert.equal(ops3.length, 2);
      assert.equal(ops3[0].content.type, 2);
      assert.equal(ops3[0].content.pin.id, id1);
      assert.equal(ops3[1].content.type, 1);
      const id3 = ops3[1].content.pin.id;

      assert.equal(ctx.activePolls.get(id1).pinned, false);
      assert.equal(ctx.activePolls.get(id2).pinned, true);
      assert.equal(ctx.activePolls.get(id3).pinned, true);
      assert.deepEqual(sched.pinnedInstances.map((e) => e.pollId), [id2, id3]);

      // Lower pinCount to 1 via modifyRecurringPoll -> unpins oldest (#2), leaving [#3]
      const beforeMod = sock.sent.length;
      const modReply = await recurringPollsModule.modifyRecurringPoll({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        targetChatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        scheduleId: schedId,
        updates: { pinCount: 1 }
      });
      assert.match(modReply, /Pin Poll:\* Yes \(keep latest 1 pinned/);
      const modOps = sock.sent.slice(beforeMod).filter((s) => s.content?.pin);
      assert.equal(modOps.length, 1);
      assert.equal(modOps[0].content.type, 2);
      assert.equal(modOps[0].content.pin.id, id2);
      assert.equal(ctx.activePolls.get(id2).pinned, false);
      assert.deepEqual(sched.pinnedInstances.map((e) => e.pollId), [id3]);

      // Disable pinning via modifyRecurringPoll -> unpins #3
      const beforeOff = sock.sent.length;
      await recurringPollsModule.modifyRecurringPoll({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        targetChatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        scheduleId: schedId,
        updates: { pin: false }
      });
      const offOps = sock.sent.slice(beforeOff).filter((s) => s.content?.pin);
      assert.equal(offOps.length, 1);
      assert.equal(offOps[0].content.type, 2);
      assert.equal(offOps[0].content.pin.id, id3);
      assert.equal(sched.pinnedInstances.length, 0);
    });

    it('does NOT unpin the previous poll if creating/sending the new recurring poll fails', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      await recurringPollsModule.scheduleRecurringPoll({
        recurringPolls: ctx.recurringPolls,
        persistPolls: ctx.persistPolls,
        targetChatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        params: {
          size: 4,
          matchTime: '7pm',
          postTime: '8am',
          days: 'everyday',
          courtsStrategy: 'none',
          pin: true
        }
      });
      const [, sched] = [...ctx.recurringPolls.entries()][0];

      // Post 1 succeeds
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { year: 2026, month: 5, day: 10, hour: 8, minute: 5, second: 0 }
      });
      const id1 = sched.pinnedInstances[0].pollId;
      assert.equal(ctx.activePolls.get(id1).pinned, true);

      // Fail Day 2 poll send
      sock.failNextPollSend = true;
      const beforeFail = sock.sent.length;
      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { year: 2026, month: 5, day: 11, hour: 8, minute: 5, second: 0 }
      });

      const opsAfterFail = sock.sent.slice(beforeFail).filter((s) => s.content?.pin);
      assert.equal(opsAfterFail.length, 0);
      assert.equal(ctx.activePolls.get(id1).pinned, true);
      assert.deepEqual(sched.pinnedInstances.map((e) => e.pollId), [id1]);
    });

    it('unpins on cancelOrDeletePoll, shows pin state in status/schedule cards, and handles pin failures gracefully', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      await recurringPollsModule.scheduleRecurringPoll({
        recurringPolls: ctx.recurringPolls,
        persistPolls: ctx.persistPolls,
        targetChatId: groupJid,
        sender: 'Admin',
        senderJid: 'admin@s.whatsapp.net',
        params: {
          size: 4,
          matchTime: '7pm',
          postTime: '8am',
          days: 'everyday',
          courtsStrategy: 'none',
          pin: true,
          pinCount: 2,
          pinDuration: 86400
        }
      });
      const [, sched] = [...ctx.recurringPolls.entries()][0];
      const card = recurringPollsModule.formatRecurringScheduleCard(sched);
      assert.match(card, /Pin Poll:\* Yes \(keep latest 2 pinned, duration: 24h\)/);

      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { year: 2026, month: 5, day: 10, hour: 8, minute: 5, second: 0 }
      });
      const pollId = sched.pinnedInstances[0].pollId;

      const statusOut = pollCommands.pollStatusText(groupJid, { targetId: pollId }, ctx);
      assert.match(statusOut, /Pinned: Yes \(24h\)/);

      // Cancel/delete unpins first and cleans pinnedInstances
      const beforeCancel = sock.sent.length;
      await pollCommands.cancelOrDeletePoll(sock, groupJid, pollId, ctx);
      const cancelOps = sock.sent.slice(beforeCancel);
      const unpinIdx = cancelOps.findIndex((s) => s.content?.pin?.id === pollId && s.content?.type === 2);
      const delIdx = cancelOps.findIndex((s) => s.content?.delete?.id === pollId);
      assert.ok(unpinIdx >= 0);
      assert.ok(delIdx > unpinIdx);
      assert.equal(sched.pinnedInstances.length, 0);

      // Resilient pin error doesn't crash poll creation
      const failPinSock = createMockSock({ failPinSend: true });
      const ctxFail = createContext();
      await pollCommands.handleDirectPollCreation(
        failPinSock,
        groupJid,
        'Admin',
        adminMsg(groupJid),
        pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm --pin'),
        { isCommand: true },
        ctxFail
      );
      assert.equal(ctxFail.activePolls.size, 1);
      const failState = [...ctxFail.activePolls.values()][0];
      assert.equal(failState.pinned, false);
    });

    it('supports in-place --pin / --unpin and structural pin preservation in !modifyinstance', async () => {
      const sock = createMockSock();
      const ctx = createContext();

      await pollCommands.handleDirectPollCreation(
        sock,
        groupJid,
        'Admin',
        adminMsg(groupJid),
        pollCommands.parsePollCreationText('!poll 4 tomorrow 7pm'),
        { isCommand: true },
        ctx
      );
      const pollId = [...ctx.activePolls.keys()][0];
      assert.equal(ctx.activePolls.get(pollId).pinned, false);

      // In-place --pin
      const pinReply = await pollCommands.handleModifyPollInstance(
        sock, groupJid, 'Admin', 'admin@s.whatsapp.net', pollId, { pin: true, pinDuration: 86400 }, ctx
      );
      assert.match(pinReply, /Pin: \*Yes \(24h\)\*/);
      assert.equal(ctx.activePolls.get(pollId).pinned, true);

      // Structural change (size -> 8) without pin override preserves pinned status on new poll
      const structReply = await pollCommands.handleModifyPollInstance(
        sock, groupJid, 'Admin', 'admin@s.whatsapp.net', pollId, { size: 8 }, ctx
      );
      assert.match(structReply, /Pinned:\* Yes \(24h\)/);
      const newPollId = [...ctx.activePolls.keys()][0];
      assert.notEqual(newPollId, pollId);
      assert.equal(ctx.activePolls.get(newPollId).pinned, true);

      // In-place --unpin
      const unpinReply = await pollCommands.handleModifyPollInstance(
        sock, groupJid, 'Admin', 'admin@s.whatsapp.net', newPollId, { pin: false }, ctx
      );
      assert.match(unpinReply, /Pin: \*Unpinned\*/);
      assert.equal(ctx.activePolls.get(newPollId).pinned, false);

      // Manual poll in-place --pin
      const manualId = 'MANUAL_1';
      ctx.activePolls.set(manualId, {
        remoteJid: groupJid,
        status: 'active',
        isManual: true,
        type: 'fixed',
        size: 4,
        when: 'Tomorrow 6pm',
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        messageKey: { remoteJid: groupJid, id: manualId, fromMe: false }
      });
      const manReply = await pollCommands.handleModifyPollInstance(
        sock, groupJid, 'Admin', 'admin@s.whatsapp.net', manualId, { pin: true }, ctx
      );
      assert.match(manReply, /Pin: \*Yes/);
      assert.equal(ctx.activePolls.get(manualId).pinned, true);
    });
  });
});
