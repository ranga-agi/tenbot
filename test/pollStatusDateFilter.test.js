process.env.NODE_ENV = 'test';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const commands = require('../lib/commands');
const pollCommands = require('../lib/commands/poll');
const { parsePollStatusDateRange } = require('../lib/commands/poll/status');
const { helpText } = require('../lib/help');

function createMockSock() {
  return {
    user: { id: 'bot@s.whatsapp.net', lid: 'bot@lid' },
    async sendMessage() {
      return { key: { id: 'm1', fromMe: true } };
    },
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: jid === 'groupA@g.us' ? 'Group A' : 'Group B',
        participants: [
          { id: 'admin@s.whatsapp.net', lid: 'admin@lid', admin: 'admin' },
          { id: 'user@s.whatsapp.net', lid: 'user@lid', admin: null }
        ]
      };
    }
  };
}

// Fixed reference time: Friday, Dec 4, 2026 12:00 PM PST
const FIXED_NOW = new Date('2026-12-04T20:00:00.000Z');
const FIXED_CUSTOM_SJ = { year: 2026, month: 11, day: 4, hour: 12, minute: 0, second: 0 };

function createSeededContext() {
  const activePolls = new Map([
    // Created Dec 4 (today), playing Dec 7 -> SHOULD match today
    ['p_created_today', {
      remoteJid: 'groupA@g.us',
      size: 4,
      when: 'Monday 7pm',
      status: 'active',
      createdAt: '2026-12-04T17:00:00.000Z', // 9:00 AM PST Dec 4
      playAt: '2026-12-08T03:00:00.000Z',    // 7:00 PM PST Dec 7
      options: ['Player 2', 'Player 3', 'Player 4'],
      voteBuffer: new Map()
    }],
    // Created Dec 1, playing Dec 4 (today) -> SHOULD match today
    ['p_playing_today', {
      remoteJid: 'groupA@g.us',
      size: 4,
      when: 'Friday 6pm',
      status: 'filled',
      createdAt: '2026-12-01T18:00:00.000Z', // 10:00 AM PST Dec 1
      playAt: '2026-12-05T02:00:00.000Z',    // 6:00 PM PST Dec 4
      options: ['Player 2', 'Player 3', 'Player 4'],
      voteBuffer: new Map()
    }],
    // Multi-time created Dec 2, slots Dec 4 (today) & Dec 6 -> SHOULD match today
    ['p_multitime_today_slot', {
      remoteJid: 'groupA@g.us',
      type: 'multi_time',
      when: 'Fri 5pm, Sun 9am',
      status: 'active',
      createdAt: '2026-12-02T18:00:00.000Z',
      playAt: '2026-12-05T01:00:00.000Z',
      timeSlots: [
        { label: 'Fri 5 PM', playAt: '2026-12-05T01:00:00.000Z', status: 'active' },
        { label: 'Sun 9 AM', playAt: '2026-12-06T17:00:00.000Z', status: 'active' }
      ],
      options: ['Fri 5 PM', 'Sun 9 AM', 'No'],
      voteBuffer: new Map()
    }],
    // Created Dec 1, played Dec 2 -> SHOULD NOT match today, SHOULD match Dec 1-2 or Dec 2
    ['p_past_dec2', {
      remoteJid: 'groupA@g.us',
      size: 4,
      when: 'Wednesday 7pm',
      status: 'resolved',
      scheduleId: 'rec_1',
      createdAt: '2026-12-01T16:00:00.000Z', // Dec 1 8am PST
      playAt: '2026-12-03T03:00:00.000Z',    // Dec 2 7pm PST
      options: ['Player 2', 'Player 3', 'Player 4'],
      voteBuffer: new Map()
    }],
    // Created Dec 3 (yesterday) via messageStore timestamp fallback, playing Dec 6 -> SHOULD match yesterday
    ['p_yesterday_msgstore', {
      remoteJid: 'groupA@g.us',
      size: 4,
      when: 'Sunday 4pm',
      status: 'active',
      playAt: '2026-12-07T00:00:00.000Z', // Dec 6 4pm PST
      options: ['Player 2', 'Player 3', 'Player 4'],
      voteBuffer: new Map()
    }],
    // Another group's poll created today -> SHOULD NOT leak into Group A, SHOULD appear in !pollstatus all
    ['p_groupB_today', {
      remoteJid: 'groupB@g.us',
      size: 4,
      when: 'Today 8pm',
      status: 'active',
      createdAt: '2026-12-04T18:00:00.000Z',
      playAt: '2026-12-05T04:00:00.000Z',
      options: ['Player 2', 'Player 3', 'Player 4'],
      voteBuffer: new Map()
    }]
  ]);

  const messageStore = new Map([
    ['groupA@g.us:p_yesterday_msgstore', {
      messageTimestamp: Math.floor(new Date('2026-12-03T18:00:00.000Z').getTime() / 1000) // Dec 3 10am PST
    }]
  ]);

  const recurringPolls = new Map([
    ['rec_1', {
      id: 'rec_1',
      remoteJid: 'groupA@g.us',
      daysDisplay: 'Wed',
      matchDisplay: '7 PM',
      postDisplay: '8 AM',
      enabled: true
    }]
  ]);

  return {
    activePolls,
    recurringPolls,
    messageStore,
    latestPollIdByChat: new Map(),
    persistPolls: () => {},
    customSanJoseParts: FIXED_CUSTOM_SJ
  };
}

describe('!pollstatus day and date range support', () => {
  describe('parsePollStatusDateRange', () => {
    it('parses single relative days, weekdays, and explicit dates accurately', () => {
      assert.deepEqual(
        { s: parsePollStatusDateRange('today', FIXED_NOW).startKey, e: parsePollStatusDateRange('today', FIXED_NOW).endKey },
        { s: '2026-12-04', e: '2026-12-04' }
      );
      assert.equal(parsePollStatusDateRange('yesterday', FIXED_NOW).startKey, '2026-12-03');
      assert.equal(parsePollStatusDateRange('tomorrow', FIXED_NOW).startKey, '2026-12-05');
      assert.equal(parsePollStatusDateRange('2026-12-02', FIXED_NOW).startKey, '2026-12-02');
      assert.equal(parsePollStatusDateRange('12/1', FIXED_NOW).startKey, '2026-12-01');
      assert.equal(parsePollStatusDateRange('Dec 3', FIXED_NOW).startKey, '2026-12-03');
      assert.equal(parsePollStatusDateRange('3rd December', FIXED_NOW).startKey, '2026-12-03');
      assert.equal(parsePollStatusDateRange('saturday', FIXED_NOW).startKey, '2026-12-05');
      assert.equal(parsePollStatusDateRange('last wednesday', FIXED_NOW).startKey, '2026-12-02');
      assert.equal(parsePollStatusDateRange('last friday', FIXED_NOW).startKey, '2026-11-27');
      assert.equal(parsePollStatusDateRange('next friday', FIXED_NOW).startKey, '2026-12-11');
      assert.ok(parsePollStatusDateRange('2026-02-30', FIXED_NOW).error);
    });

    it('parses date ranges and relative range phrases', () => {
      const r1 = parsePollStatusDateRange('Dec 1-3', FIXED_NOW);
      assert.equal(r1.startKey, '2026-12-01');
      assert.equal(r1.endKey, '2026-12-03');

      const r2 = parsePollStatusDateRange('12/1 to 12/5', FIXED_NOW);
      assert.equal(r2.startKey, '2026-12-01');
      assert.equal(r2.endKey, '2026-12-05');

      const r3 = parsePollStatusDateRange('2026-12-01..2026-12-04', FIXED_NOW);
      assert.equal(r3.startKey, '2026-12-01');
      assert.equal(r3.endKey, '2026-12-04');

      const r4 = parsePollStatusDateRange('between yesterday and tomorrow', FIXED_NOW);
      assert.equal(r4.startKey, '2026-12-03');
      assert.equal(r4.endKey, '2026-12-05');

      const r5 = parsePollStatusDateRange('last 3 days', FIXED_NOW);
      assert.equal(r5.startKey, '2026-12-01');
      assert.equal(r5.endKey, '2026-12-04');

      const r6 = parsePollStatusDateRange('this weekend', FIXED_NOW);
      assert.equal(r6.startKey, '2026-12-05');
      assert.equal(r6.endKey, '2026-12-06');

      const r7 = parsePollStatusDateRange('last week', FIXED_NOW);
      assert.equal(r7.startKey, '2026-11-22');
      assert.equal(r7.endKey, '2026-11-28');
    });

    it('returns null for non-date targetId strings so target lookup stays intact', () => {
      assert.equal(parsePollStatusDateRange('rec_1', FIXED_NOW), null);
      assert.equal(parsePollStatusDateRange('Sunday 4pm', FIXED_NOW), null);
      assert.equal(parsePollStatusDateRange('Twilight Cup', FIXED_NOW), null);
      assert.equal(parsePollStatusDateRange('manual', FIXED_NOW), null);
    });
  });

  describe('command behavior', () => {
    it('defaults !pollstatus with no argument to polls created or playing today', async () => {
      const sock = createMockSock();
      const ctx = createSeededContext();
      const msg = { key: { remoteJid: 'groupA@g.us', participant: 'user@s.whatsapp.net' } };

      const out = await commands.routeCommand(sock, '!pollstatus', 'groupA@g.us', 'User', msg, ctx);
      assert.match(out, /Poll p_created_today/);
      assert.match(out, /Poll p_playing_today/);
      assert.match(out, /Poll p_multitime_today_slot/);
      assert.equal(out.includes('p_past_dec2'), false);
      assert.equal(out.includes('p_yesterday_msgstore'), false);
      assert.equal(out.includes('p_groupB_today'), false);
    });

    it('filters by single day and date range on creation or play time', async () => {
      const sock = createMockSock();
      const ctx = createSeededContext();
      const msg = { key: { remoteJid: 'groupA@g.us', participant: 'user@s.whatsapp.net' } };

      // Dec 2 -> only p_past_dec2 (playAt Dec 2) and p_multitime_today_slot (createdAt Dec 2)
      const dec2Out = await commands.routeCommand(sock, '!pollstatus Dec 2', 'groupA@g.us', 'User', msg, ctx);
      assert.match(dec2Out, /Poll p_past_dec2/);
      assert.match(dec2Out, /Poll p_multitime_today_slot/);
      assert.equal(dec2Out.includes('p_created_today'), false);
      assert.equal(dec2Out.includes('p_playing_today'), false);

      // Yesterday (Dec 3) -> p_yesterday_msgstore (created Dec 3 via messageStore)
      const yestOut = await commands.routeCommand(sock, '!pollstatus yesterday', 'groupA@g.us', 'User', msg, ctx);
      assert.match(yestOut, /Poll p_yesterday_msgstore/);
      assert.equal(yestOut.includes('p_created_today'), false);

      // Range Dec 1-2 -> p_playing_today (created Dec 1), p_multitime_today_slot (created Dec 2), p_past_dec2 (created Dec 1 & play Dec 2)
      const rangeOut = await commands.routeCommand(sock, '!pollstatus Dec 1-2', 'groupA@g.us', 'User', msg, ctx);
      assert.match(rangeOut, /Poll p_playing_today/);
      assert.match(rangeOut, /Poll p_multitime_today_slot/);
      assert.match(rangeOut, /Poll p_past_dec2/);
      assert.equal(rangeOut.includes('p_created_today'), false);
      assert.equal(rangeOut.includes('p_yesterday_msgstore'), false);

      // Combined modifier: recurring Dec 1-3 -> only p_past_dec2
      const recRangeOut = await commands.routeCommand(sock, '!pollstatus recurring Dec 1-3', 'groupA@g.us', 'User', msg, ctx);
      assert.match(recRangeOut, /Poll p_past_dec2/);
      assert.equal(recRangeOut.includes('p_playing_today'), false);

      // Date with no matching polls returns friendly message containing "No poll on record"
      const emptyOut = await commands.routeCommand(sock, '!pollstatus 2026-11-15', 'groupA@g.us', 'User', msg, ctx);
      assert.match(emptyOut, /No poll on record for 2026-11-15/);
    });

    it('keeps targetId lookup and !pollstatus all existing behavior', async () => {
      const sock = createMockSock();
      const ctx = createSeededContext();
      const userMsg = { key: { remoteJid: 'groupA@g.us', participant: 'user@s.whatsapp.net' } };
      const adminMsg = { key: { remoteJid: 'groupA@g.us', participant: 'admin@s.whatsapp.net' } };

      // targetId with weekday+time continues to match target poll
      const targetOut = await commands.routeCommand(sock, '!pollstatus Sunday 4pm', 'groupA@g.us', 'User', userMsg, ctx);
      assert.match(targetOut, /Poll p_yesterday_msgstore/);

      // Non-admin !pollstatus all is blocked
      const nonAdminAll = await commands.routeCommand(sock, '!pollstatus all', 'groupA@g.us', 'User', userMsg, ctx);
      assert.match(nonAdminAll, /Only group admins/);

      // Admin !pollstatus all returns all polls across dates and groups
      const adminAll = await commands.routeCommand(sock, '!pollstatus all', 'groupA@g.us', 'Admin', adminMsg, ctx);
      assert.match(adminAll, /Poll p_created_today/);
      assert.match(adminAll, /Poll p_past_dec2/);
      assert.match(adminAll, /Poll p_yesterday_msgstore/);
      assert.match(adminAll, /Poll p_groupB_today/);
    });

    it('supports dateRange in get_poll_status tool and help text', async () => {
      const sock = createMockSock();
      const ctx = createSeededContext();
      const userMsg = { key: { remoteJid: 'groupA@g.us', participant: 'user@s.whatsapp.net' } };

      const toolOut = await commands.executeTool(sock, 'groupA@g.us', 'User', {
        name: 'get_poll_status',
        input: { dateRange: 'Dec 1-2' }
      }, userMsg, ctx);
      assert.match(toolOut, /Poll p_past_dec2/);
      assert.equal(toolOut.includes('p_created_today'), false);

      const helpOut = helpText('pollstatus', false);
      assert.match(helpOut, /Dec 1-4/);
      assert.match(helpOut, /!pollstatus all/);
    });
  });
});
