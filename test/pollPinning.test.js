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
    it('parses and formats pin durations accurately and resolves Baileys pin duration', () => {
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

      assert.equal(pollPinning.parsePinCount, undefined);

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

    it('parses recurring pin and pinDuration flags without removed pinCount', () => {
      const r1 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --pin');
      assert.equal(r1.pin, true);
      assert.equal(r1.pinCount, undefined);

      const r2 = recurringPollsModule.parseRecurringPollText('!recurringpoll 4 7pm weekdays --pin --pin-duration=30d');
      assert.equal(r2.pin, true);
      assert.equal(r2.pinDuration, 2592000);
      assert.equal(r2.pinCount, undefined);

      const m1 = recurringPollsModule.parseRecurringPollText('!modifyrecurringpoll rec_1 --pin --pin-duration=24h');
      assert.equal(m1.action, 'modify');
      assert.equal(m1.updates.pin, true);
      assert.equal(m1.updates.pinDuration, 86400);
      assert.equal(m1.updates.pinCount, undefined);

      const m2 = recurringPollsModule.parseRecurringPollText('!modifyrecurringpoll rec_1 --no-pin');
      assert.equal(m2.action, 'modify');
      assert.equal(m2.updates.pin, false);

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

  describe('recurring poll pinning, lifecycle, in-place modifications, and auto-unpin on expiry', () => {
    const groupJid = groupsConfig.getGroupJid('Bot-testing') || '120363000000000001@g.us';

    it('pins each recurring poll instance without unpinning earlier upcoming ones, and unpins active instances when disabled via modifyRecurringPoll', async () => {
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
      assert.match(schedMsg, /Pin Poll:\* Yes/);
      const [schedId, sched] = [...ctx.recurringPolls.entries()][0];
      assert.equal(sched.pin, true);
      assert.equal(sched.pinCount, undefined);
      assert.equal(sched.pinnedInstances, undefined);

      const day0 = pollTime.getSanJoseParts(new Date(Date.now()));
      const day1 = pollTime.getSanJoseParts(new Date(Date.now() + 86400 * 1000));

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
      assert.equal(ctx.activePolls.size, 1);
      const [poll1Id] = [...ctx.activePolls.keys()];
      assert.equal(ctx.activePolls.get(poll1Id).pinned, true);

      // Post 2 (tomorrow 8:05 AM PT -> posts day+2 match poll while day+1 hasn't reached 7pm yet)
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
      // Only pins the new poll — does NOT unpin still-upcoming poll1Id
      assert.equal(day2PinOps.length, 1);
      assert.equal(day2PinOps[0].content.type, 1);
      const poll2Id = day2PinOps[0].content.pin.id;
      assert.notEqual(poll2Id, poll1Id);
      assert.equal(ctx.activePolls.get(poll1Id).pinned, true);
      assert.equal(ctx.activePolls.get(poll2Id).pinned, true);

      // Disable pinning via modifyRecurringPoll -> unpins active pinned instances for this schedule
      const beforeOff = sock.sent.length;
      const modOffMsg = await recurringPollsModule.modifyRecurringPoll({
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
      assert.match(modOffMsg, /Pin Poll: \*Disabled\*/);
      const offOps = sock.sent.slice(beforeOff).filter((s) => s.content?.pin);
      assert.equal(offOps.length, 2);
      assert.ok(offOps.every((op) => op.content.type === 2));
      assert.equal(ctx.activePolls.get(poll1Id).pinned, false);
      assert.equal(ctx.activePolls.get(poll2Id).pinned, false);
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
          pinDuration: 86400
        }
      });
      const [, sched] = [...ctx.recurringPolls.entries()][0];
      const card = recurringPollsModule.formatRecurringScheduleCard(sched);
      assert.match(card, /Pin Poll:\* Yes \(24h\)/);

      await recurringPollsModule.checkAndPostRecurringPolls({
        sock,
        recurringPolls: ctx.recurringPolls,
        activePolls: ctx.activePolls,
        persistPolls: ctx.persistPolls,
        createMatchPoll: pollCommands.createMatchPoll,
        getTargetGroupJid: () => groupJid,
        customSanJoseParts: { year: 2026, month: 5, day: 10, hour: 8, minute: 5, second: 0 }
      });
      const [pollId] = [...ctx.activePolls.keys()];

      const statusOut = pollCommands.pollStatusText(groupJid, { targetId: pollId }, ctx);
      assert.match(statusOut, /Pinned: Yes \(24h\)/);

      // Cancel/delete unpins first
      const beforeCancel = sock.sent.length;
      await pollCommands.cancelOrDeletePoll(sock, groupJid, pollId, ctx);
      const cancelOps = sock.sent.slice(beforeCancel);
      const unpinIdx = cancelOps.findIndex((s) => s.content?.pin?.id === pollId && s.content?.type === 2);
      const delIdx = cancelOps.findIndex((s) => s.content?.delete?.id === pollId);
      assert.ok(unpinIdx >= 0);
      assert.ok(delIdx > unpinIdx);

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

    it('automatically unpins polls at 10 PM PT on play day (active, resolved, multi-time, late-night, untimed, and reconnect)', async () => {
      const sock = createMockSock();
      const ctx = createContext();
      const { createSanJoseDate } = require('../lib/pollTime');

      // 7:00 PM PT on Dec 10, 2026 -> unpins at 10:00 PM PT Dec 10, 2026
      const day1Morning = createSanJoseDate(2026, 11, 10, 8, 0, 0).getTime();
      const day1Play = createSanJoseDate(2026, 11, 10, 19, 0, 0).getTime();
      const day1TenPm = createSanJoseDate(2026, 11, 10, 22, 0, 0).getTime();
      // 10:30 PM PT on Dec 10, 2026 -> stays pinned until 10:30 PM PT (after 10 PM PT)
      const day1LatePlay = createSanJoseDate(2026, 11, 10, 22, 30, 0).getTime();
      // Multi-day multi-time poll: Dec 10 4:00 PM PT and Dec 11 9:00 AM PT -> unpins Dec 11 10:00 PM PT
      const day2Play = createSanJoseDate(2026, 11, 11, 9, 0, 0).getTime();
      const day2TenPm = createSanJoseDate(2026, 11, 11, 22, 0, 0).getTime();

      ctx.activePolls.set('p_single', {
        remoteJid: groupJid,
        status: 'active',
        name: 'Single 7pm',
        playAt: new Date(day1Play).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'p_single', fromMe: true }
      });

      ctx.activePolls.set('p_resolved', {
        remoteJid: groupJid,
        status: 'resolved',
        name: 'Resolved 7pm',
        playAt: new Date(day1Play).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'p_resolved', fromMe: true }
      });

      ctx.activePolls.set('p_multi_same_day', {
        remoteJid: groupJid,
        type: 'multi_time',
        status: 'active',
        name: 'Multi Same-Day 8am / 7pm',
        playAt: new Date(day1Morning).toISOString(),
        latestPlayAt: new Date(day1Play).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'p_multi_same_day', fromMe: true }
      });

      ctx.activePolls.set('p_multi_multiday', {
        remoteJid: groupJid,
        type: 'multi_time',
        status: 'active',
        name: 'Multi Day Dec 10 7pm / Dec 11 9am',
        playAt: new Date(day1Play).toISOString(),
        latestPlayAt: new Date(day2Play).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'p_multi_multiday', fromMe: true }
      });

      ctx.activePolls.set('p_late', {
        remoteJid: groupJid,
        status: 'active',
        name: 'Late 10:30pm',
        playAt: new Date(day1LatePlay).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'p_late', fromMe: true }
      });

      // Immediately after 7:00 PM PT play time (e.g. 7:05 PM PT): expires status in cleanup, but does NOT unpin yet
      pollCommands.cleanupExpiredPolls({ ...ctx, botSock: sock }, day1Play + 5 * 60 * 1000);
      assert.equal(ctx.activePolls.get('p_single').status, 'expired');
      assert.equal(ctx.activePolls.get('p_single').pinned, true);
      const before10Pm = await pollCommands.unpinExpiredPolls(sock, ctx, day1TenPm - 60 * 1000);
      assert.deepEqual(before10Pm, []);
      assert.equal(ctx.activePolls.get('p_single').pinned, true);
      assert.equal(ctx.activePolls.get('p_resolved').pinned, true);
      assert.equal(ctx.activePolls.get('p_multi_same_day').pinned, true);
      assert.equal(ctx.activePolls.get('p_multi_multiday').pinned, true);
      assert.equal(ctx.activePolls.get('p_late').pinned, true);

      // Without socket at 10:00 PM PT: keeps pinned: true so it retries once connected
      const disconnectedRes = await pollCommands.unpinExpiredPolls(null, ctx, day1TenPm + 1000);
      assert.deepEqual(disconnectedRes, []);
      assert.equal(ctx.activePolls.get('p_single').pinned, true);

      // At 10:01 PM PT on Dec 10: unpins p_single, p_resolved, and p_multi_same_day; keeps p_late (10:30 PM) & p_multi_multiday (Dec 11) pinned
      const afterDay1TenPm = await pollCommands.unpinExpiredPolls(sock, ctx, day1TenPm + 60 * 1000);
      assert.deepEqual(afterDay1TenPm.sort(), ['p_multi_same_day', 'p_resolved', 'p_single']);
      assert.equal(ctx.activePolls.get('p_single').pinned, false);
      assert.equal(ctx.activePolls.get('p_resolved').pinned, false);
      assert.equal(ctx.activePolls.get('p_multi_same_day').pinned, false);
      assert.equal(ctx.activePolls.get('p_late').pinned, true);
      assert.equal(ctx.activePolls.get('p_multi_multiday').pinned, true);

      const unpinOpsT1 = sock.sent.filter((s) => s.content?.pin && s.content?.type === 2).map((s) => s.content.pin.id);
      assert.deepEqual(unpinOpsT1.sort(), ['p_multi_same_day', 'p_resolved', 'p_single']);

      // Re-running at 10:02 PM PT doesn't send duplicate unpins
      const repeatT1 = await pollCommands.unpinExpiredPolls(sock, ctx, day1TenPm + 2 * 60 * 1000);
      assert.deepEqual(repeatT1, []);

      // At 10:31 PM PT on Dec 10: unpins p_late; p_multi_multiday remains pinned
      const afterLate = await pollCommands.unpinExpiredPolls(sock, ctx, day1LatePlay + 60 * 1000);
      assert.deepEqual(afterLate, ['p_late']);
      assert.equal(ctx.activePolls.get('p_late').pinned, false);
      assert.equal(ctx.activePolls.get('p_multi_multiday').pinned, true);

      // On Dec 11 at 9:05 AM PT (right after 2nd slot): still pinned until 10 PM PT on Dec 11
      const afterDay2Slot = await pollCommands.unpinExpiredPolls(sock, ctx, day2Play + 5 * 60 * 1000);
      assert.deepEqual(afterDay2Slot, []);
      assert.equal(ctx.activePolls.get('p_multi_multiday').pinned, true);

      // At 10:00 PM PT on Dec 11: unpins p_multi_multiday
      const afterDay2TenPm = await pollCommands.unpinExpiredPolls(sock, ctx, day2TenPm + 1000);
      assert.deepEqual(afterDay2TenPm, ['p_multi_multiday']);
      assert.equal(ctx.activePolls.get('p_multi_multiday').pinned, false);

      // Also works synchronously via cleanupExpiredPolls when context.botSock is set
      ctx.activePolls.set('p_cleanup', {
        remoteJid: groupJid,
        status: 'active',
        name: 'Cleanup Unpin',
        playAt: new Date(day1Play).toISOString(),
        pinned: true,
        messageKey: { remoteJid: groupJid, id: 'p_cleanup', fromMe: true }
      });
      pollCommands.cleanupExpiredPolls({ ...ctx, botSock: sock }, day1TenPm + 1000);
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(ctx.activePolls.get('p_cleanup').status, 'expired');
      assert.equal(ctx.activePolls.get('p_cleanup').pinned, false);
      assert.ok(sock.sent.some((s) => s.content?.pin?.id === 'p_cleanup' && s.content?.type === 2));
    });

    it('uses configured court closing time for unpinning (defaulting to 10 PM PT when omitted)', async () => {
      const sock = createMockSock();
      const ctx = createContext();
      const { createSanJoseDate } = require('../lib/pollTime');
      const courtsConfig = require('../lib/courtsConfig');
      const origGetClosing = courtsConfig.getCourtClosingTime;

      try {
        // Configure 9:00 PM PT court system closing time
        courtsConfig.getCourtClosingTime = () => ({
          hour: 21,
          minute: 0,
          raw: '21:00',
          formatted: '9pm',
          display: '9:00 PM',
          isDefault: false
        });

        const playMs = createSanJoseDate(2026, 11, 10, 18, 0, 0).getTime(); // 6:00 PM PT
        const ninePmMs = createSanJoseDate(2026, 11, 10, 21, 0, 0).getTime(); // 9:00 PM PT

        ctx.activePolls.set('p_early_close', {
          remoteJid: groupJid,
          status: 'active',
          name: 'Early Closing Court 6pm',
          playAt: new Date(playMs).toISOString(),
          pinned: true,
          messageKey: { remoteJid: groupJid, id: 'p_early_close', fromMe: true }
        });

        // At 8:55 PM PT: still pinned
        assert.deepEqual(await pollCommands.unpinExpiredPolls(sock, ctx, ninePmMs - 5 * 60 * 1000), []);
        assert.equal(ctx.activePolls.get('p_early_close').pinned, true);

        // At 9:01 PM PT (past configured 9 PM court closing time): unpinned
        assert.deepEqual(await pollCommands.unpinExpiredPolls(sock, ctx, ninePmMs + 60 * 1000), ['p_early_close']);
        assert.equal(ctx.activePolls.get('p_early_close').pinned, false);
      } finally {
        courtsConfig.getCourtClosingTime = origGetClosing;
      }
    });
  });
});
