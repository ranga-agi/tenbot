process.env.NODE_ENV = 'test';
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const scvcc = require('../lib/scvcc');
const namesStore = require('../lib/names');
const pollCommands = require('../lib/commands/poll');
const groupsConfig = require('../lib/groupsConfig');
const { executeTool } = require('../lib/commands');
const {
  parseReleaseCourtsArgs,
  handleReleasePollCourts,
  parsePauseResumeCourtCancelArgs,
  handlePauseResumeCourtCancellation,
  parseMinKeepCourtsArgs,
  handleMinKeepCourts,
  checkCourtReleasesForPoll,
  pollStatusText,
  handlePollCommand,
  executePollTool
} = pollCommands;

describe('Release Courts for Poll', () => {
  describe('parseReleaseCourtsArgs', () => {
    it('should parse "all"', () => {
      const res = parseReleaseCourtsArgs('all');
      assert.deepEqual(res, { target: null, countOrAll: 'all', specificCourt: null });
    });

    it('should parse count only: "1", "2"', () => {
      assert.deepEqual(parseReleaseCourtsArgs('1'), { target: null, countOrAll: 1, specificCourt: null });
      assert.deepEqual(parseReleaseCourtsArgs('2'), { target: null, countOrAll: 2, specificCourt: null });
    });

    it('should parse specific court only: "Court 3", "ct 3", "c3"', () => {
      assert.deepEqual(parseReleaseCourtsArgs('Court 3'), { target: null, countOrAll: 1, specificCourt: 'Court 3' });
      assert.deepEqual(parseReleaseCourtsArgs('ct 3'), { target: null, countOrAll: 1, specificCourt: 'Court 3' });
      assert.deepEqual(parseReleaseCourtsArgs('c2'), { target: null, countOrAll: 1, specificCourt: 'Court 2' });
    });

    it('should parse poll target with count: "7pm 1", "rec_1 2"', () => {
      assert.deepEqual(parseReleaseCourtsArgs('7pm 1'), { target: '7pm', countOrAll: 1, specificCourt: null });
      assert.deepEqual(parseReleaseCourtsArgs('rec_1 2'), { target: 'rec_1', countOrAll: 2, specificCourt: null });
      assert.deepEqual(parseReleaseCourtsArgs('Monday 7pm 1'), { target: 'Monday 7pm', countOrAll: 1, specificCourt: null });
    });

    it('should parse poll target with all: "7pm all", "all 7pm", "rec_1 all"', () => {
      assert.deepEqual(parseReleaseCourtsArgs('7pm all'), { target: '7pm', countOrAll: 'all', specificCourt: null });
      assert.deepEqual(parseReleaseCourtsArgs('all 7pm'), { target: '7pm', countOrAll: 'all', specificCourt: null });
      assert.deepEqual(parseReleaseCourtsArgs('rec_1 all'), { target: 'rec_1', countOrAll: 'all', specificCourt: null });
    });

    it('should parse poll target with specific court: "7pm Court 3", "rec_1 Court 2"', () => {
      assert.deepEqual(parseReleaseCourtsArgs('7pm Court 3'), { target: '7pm', countOrAll: 1, specificCourt: 'Court 3' });
      assert.deepEqual(parseReleaseCourtsArgs('rec_1 Court 2'), { target: 'rec_1', countOrAll: 1, specificCourt: 'Court 2' });
    });

    it('should return target only if count is omitted', () => {
      assert.deepEqual(parseReleaseCourtsArgs('7pm'), { target: '7pm', countOrAll: null, specificCourt: null });
      assert.deepEqual(parseReleaseCourtsArgs(''), { target: null, countOrAll: null, specificCourt: null });
    });

    it('should parse --keep-size and aliases without breaking other positions', () => {
      assert.deepEqual(parseReleaseCourtsArgs('1 --keep-size'), { target: null, countOrAll: 1, specificCourt: null, keepSize: true });
      assert.deepEqual(parseReleaseCourtsArgs('--no-resize all'), { target: null, countOrAll: 'all', specificCourt: null, keepSize: true });
      assert.deepEqual(parseReleaseCourtsArgs('rec_1 Court 2 --keep-size'), { target: 'rec_1', countOrAll: 1, specificCourt: 'Court 2', keepSize: true });
      assert.deepEqual(parseReleaseCourtsArgs('7pm 1 --preserve-size'), { target: '7pm', countOrAll: 1, specificCourt: null, keepSize: true });
      assert.deepEqual(parseReleaseCourtsArgs('Court 3 --keep-poll-size'), { target: null, countOrAll: 1, specificCourt: 'Court 3', keepSize: true });
      assert.deepEqual(parseReleaseCourtsArgs('--no-size-change 7pm all'), { target: '7pm', countOrAll: 'all', specificCourt: null, keepSize: true });
    });
  });

  describe('handleReleasePollCourts', () => {
    const testChatId = '120363403838804497@g.us';
    let cancelledReservations = [];
    let sentMessages = [];
    let deletedPolls = [];

    const mockSock = {
      user: { id: 'tenbot@s.whatsapp.net' },
      groupMetadata: async () => ({
        participants: [
          { id: 'admin@s.whatsapp.net', admin: 'admin' },
          { id: 'alice@s.whatsapp.net', admin: null }
        ]
      }),
      sendMessage: async (jid, payload) => {
        if (payload.delete) {
          deletedPolls.push(payload.delete.id);
        } else {
          sentMessages.push({ jid, payload });
        }
        return { key: { id: `msg_${sentMessages.length}`, remoteJid: jid } };
      }
    };

    beforeEach(() => {
      cancelledReservations = [];
      sentMessages = [];
      deletedPolls = [];
      scvcc.cancelCourtReservation = async (resId, chatId) => {
        cancelledReservations.push({ resId, chatId });
        return { success: true, message: `Reservation #${resId} cancelled.` };
      };
    });

    it('should release 1 court from a 3-court (12-spot) poll and reduce size to 8', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_1';
      const pollState = {
        name: '🎾 Monday 7pm (12 spots) - Court 1, Court 2, Court 3 - Booked',
        when: 'Monday 7pm',
        size: 12,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '101' },
          { court: 'Court 2', reservationId: '102' },
          { court: 'Court 3', reservationId: '103' }
        ],
        autoBookedCourts: [
          { court: 'Court 1', reservationId: '101' },
          { court: 'Court 2', reservationId: '102' },
          { court: 'Court 3', reservationId: '103' }
        ]
      };
      activePolls.set(pollId, pollState);

      let persisted = false;
      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => { persisted = true; }
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt 1',
        context
      );

      assert.match(res, /Released 1 court/);
      assert.match(res, /Court 3/);
      assert.match(res, /8 spots/);
      assert.equal(pollState.size, 8);
      assert.equal(pollState.slotLimit, 8);
      assert.equal(pollState.prebookedCourts.length, 2);
      assert.equal(cancelledReservations.length, 1);
      assert.equal(cancelledReservations[0].resId, '103');
      assert.ok(persisted);
    });

    it('should update grouped icon poll title lines on partial release, keep-size release, and re-booking', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_icon_1';
      const pollState = {
        name: '🎾 Monday 7pm (12 spots)\n\n✅ Court 1, Court 2, Court 3\n🟢 Court 5\n',
        when: 'Monday 7pm',
        queryTime: '7pm',
        playAt: new Date(Date.now() + 86400000).toISOString(),
        size: 12,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '101' },
          { court: 'Court 2', reservationId: '102' },
          { court: 'Court 3', reservationId: '103' }
        ]
      };
      activePolls.set(pollId, pollState);
      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      await handleReleasePollCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!releasecourt 1 --keep-size', context);
      assert.equal(pollState.name, '🎾 Monday 7pm (12 spots)\n\n✅ Court 1, Court 2\n🟢 Court 5\n🔓 Court 3\n');

      // Re-booking Court 3 via handleBookPollCourts moves it back from 🔓 to ✅
      const origBookCourt = scvcc.bookCourt;
      const origAvail = scvcc.checkCourtAvailability;
      const origGetBookings = scvcc.getCourtBookings;
      scvcc.checkCourtAvailability = async () => ({ slots: [{ courts: [{ court: 'Court 3', status: 'available', availableMinutes: 90 }] }] });
      scvcc.getCourtBookings = async () => ({ bookings: [] });
      scvcc.bookCourt = async () => ({
        success: true,
        court: 'Court 3',
        time: '7:00 PM',
        players: ['Admin'],
        reservationId: '104',
        duration: '90 Minutes'
      });
      try {
        await pollCommands.handleBookPollCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', `!bookcourt ${pollId} Court 3`, context);
      } finally {
        scvcc.bookCourt = origBookCourt;
        scvcc.checkCourtAvailability = origAvail;
        scvcc.getCourtBookings = origGetBookings;
      }
      assert.equal(pollState.name, '🎾 Monday 7pm (12 spots)\n\n✅ Court 1, Court 2, Court 3\n🟢 Court 5\n');

      // Release all with --keep-size drops ✅ line leaving 🟢 and 🔓
      await handleReleasePollCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!releasecourt all --keep-size', context);
      assert.equal(pollState.name, '🎾 Monday 7pm (12 spots)\n\n🟢 Court 5\n🔓 Court 1, Court 2, Court 3\n');
    });

    it('should release all courts, stop poll, delete from WhatsApp, and notify group', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_all';
      const pollState = {
        name: '🎾 Tuesday 8pm (8 spots)',
        when: 'Tuesday 8pm',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '201' },
          { court: 'Court 2', reservationId: '202' }
        ],
        autoBookedCourts: [
          { court: 'Court 1', reservationId: '201' },
          { court: 'Court 2', reservationId: '202' }
        ]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt all',
        context
      );

      assert.match(res, /All courts released/i);
      assert.match(res, /Voting has been stopped and the poll has been closed/i);
      assert.equal(pollState.size, 0);
      assert.equal(pollState.status, 'stopped');
      assert.equal(pollState.prebookedCourts.length, 0);
      assert.equal(cancelledReservations.length, 2);
      assert.ok(deletedPolls.includes(pollId), 'Poll should be deleted from WhatsApp');
    });

    it('should release a specific court when court name is provided', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_spec';
      const pollState = {
        name: '🎾 Wed 7pm (8 spots)',
        when: 'Wed 7pm',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '301' },
          { court: 'Court 2', reservationId: '302' }
        ]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt Court 1',
        context
      );

      assert.match(res, /Released 1 court/);
      assert.match(res, /Court 1/);
      assert.equal(pollState.size, 4);
      assert.equal(pollState.prebookedCourts.length, 1);
      assert.equal(pollState.prebookedCourts[0].court, 'Court 2');
      assert.equal(cancelledReservations[0].resId, '301');
    });

    it('should reject non-admin and non-creator from releasing courts', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_perm';
      const pollState = {
        name: '🎾 Thursday 7pm',
        when: 'Thursday 7pm',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1' }]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Alice',
        'alice@s.whatsapp.net',
        '!releasecourt 1',
        context
      );

      assert.match(res, /Only the poll creator or group admins/i);
      assert.equal(pollState.size, 8);
    });

    it('should notify the group when executed from DM with --group', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_dm';
      const pollState = {
        name: '🎾 Friday 7pm (8 spots)',
        when: 'Friday 7pm',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1' }, { court: 'Court 2' }]
      };
      activePolls.set(pollId, pollState);

      const dmChatId = 'admin@s.whatsapp.net';
      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt all',
        context,
        testChatId,
        dmChatId
      );

      assert.match(res, /All courts released/i);
      // Group was notified
      const groupNotif = sentMessages.find(m => m.jid === testChatId);
      assert.ok(groupNotif, 'Group should receive notification message');
      assert.match(groupNotif.payload.text, /All courts released/i);
    });

    it('should execute through handlePollCommand with !releasecourts alias', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_alias';
      const pollState = {
        name: '🎾 Sat 7pm (12 spots)',
        when: 'Sat 7pm',
        size: 12,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1' }, { court: 'Court 2' }, { court: 'Court 3' }]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handlePollCommand(
        mockSock,
        '!releasecourts 1',
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        null,
        context
      );

      assert.match(res, /Released 1 court/);
      assert.equal(pollState.size, 8);
    });

    it('should execute through executePollTool with release_poll_courts', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_tool';
      const pollState = {
        name: '🎾 Sun 7pm (8 spots)',
        when: 'Sun 7pm',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1' }, { court: 'Court 2' }]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await executePollTool(
        mockSock,
        'release_poll_courts',
        { all: true },
        'Admin',
        'admin@s.whatsapp.net',
        testChatId,
        null,
        context
      );

      assert.match(res, /All courts released/i);
      assert.equal(pollState.size, 0);
      assert.equal(pollState.status, 'stopped');
    });

    it('should accept parentPollId of a split poll for partial release and sync state across siblings', async () => {
      const activePolls = new Map();
      const sessionId = 'session_split_rel';
      const courts = [
        { court: 'Court 1', reservationId: '701' },
        { court: 'Court 2', reservationId: '702' },
        { court: 'Court 3', reservationId: '703' },
        { court: 'Court 4', reservationId: '704' }
      ];
      const part1 = {
        id: 'poll_split_rel_1',
        parentPollId: sessionId,
        partNumber: 1,
        sessionTotalSize: 16,
        size: 12,
        name: '🎾 Saturday 8am (16 spots) - Part 1 - Court 4 - Booked',
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: courts.map((c) => ({ ...c })),
        autoBookedCourts: courts.map((c) => ({ ...c })),
        voteBuffer: new Map()
      };
      const part2 = {
        id: 'poll_split_rel_2',
        parentPollId: sessionId,
        partNumber: 2,
        sessionTotalSize: 16,
        size: 4,
        name: '🎾 Saturday 8am (16 spots) - Part 2 - Court 4 - Booked',
        when: 'Saturday 8am',
        status: 'filled',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: courts.map((c) => ({ ...c })),
        autoBookedCourts: courts.map((c) => ({ ...c })),
        voteBuffer: new Map()
      };
      activePolls.set('poll_split_rel_1', part1);
      activePolls.set('poll_split_rel_2', part2);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, 'poll_split_rel_2']]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        `!releasecourt ${sessionId} 1`,
        context
      );

      assert.match(res, /Released 1 court/);
      assert.match(res, /Court 4/);
      assert.match(res, /12 spots/);
      assert.equal(cancelledReservations.length, 1);
      assert.equal(cancelledReservations[0].resId, '704');
      assert.equal(part1.prebookedCourts.length, 3);
      assert.equal(part2.prebookedCourts.length, 3);
      assert.equal(part1.sessionTotalSize, 12);
      assert.equal(part2.sessionTotalSize, 12);
      assert.equal(part1.releasedCourts[0].court, 'Court 4');
      assert.equal(part2.releasedCourts[0].court, 'Court 4');
      assert.match(part1.name, /Court 4 - Released/);
      assert.match(part2.name, /Court 4 - Released/);
    });

    it('should accept parentPollId for releasing all courts, stopping and deleting all sibling polls, and handle targetless release', async () => {
      const activePolls = new Map();
      const sessionId = 'session_split_all';
      const part1 = {
        id: 'poll_split_all_1',
        parentPollId: sessionId,
        partNumber: 1,
        sessionTotalSize: 16,
        size: 12,
        when: 'Sunday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '801' }, { court: 'Court 2', reservationId: '802' }],
        siblingPollIds: ['poll_split_all_1', 'poll_split_all_2']
      };
      const part2 = {
        id: 'poll_split_all_2',
        parentPollId: sessionId,
        partNumber: 2,
        sessionTotalSize: 16,
        size: 4,
        when: 'Sunday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '801' }, { court: 'Court 2', reservationId: '802' }],
        siblingPollIds: ['poll_split_all_1', 'poll_split_all_2']
      };
      activePolls.set('poll_split_all_1', part1);
      activePolls.set('poll_split_all_2', part2);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, 'poll_split_all_2']]),
        persistPolls: () => {}
      };

      // Targetless release on single split session should not complain about duplicate polls
      const resOne = await handleReleasePollCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!releasecourt 1', context);
      assert.match(resOne, /Released 1 court/);
      assert.equal(part1.prebookedCourts.length, 1);
      assert.equal(part2.prebookedCourts.length, 1);

      // Release remaining with parentPollId + all
      const resAll = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        `!releasecourt ${sessionId} all`,
        context
      );

      assert.match(resAll, /All courts released/i);
      assert.equal(part1.status, 'stopped');
      assert.equal(part2.status, 'stopped');
      assert.equal(part1.size, 0);
      assert.equal(part2.size, 0);
      assert.equal(part1.sessionTotalSize, 0);
      assert.equal(part2.sessionTotalSize, 0);
      assert.ok(deletedPolls.includes('poll_split_all_1'));
      assert.ok(deletedPolls.includes('poll_split_all_2'));
    });

    it('should release 1 court with --keep-size without changing poll size or name spots', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_keep_partial';
      const pollState = {
        name: '🎾 Monday 7pm (12 spots) - Court 1, Court 2, Court 3 - Booked',
        when: 'Monday 7pm',
        size: 12,
        slotLimit: 12,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '901' },
          { court: 'Court 2', reservationId: '902' },
          { court: 'Court 3', reservationId: '903' }
        ],
        autoBookedCourts: [
          { court: 'Court 1', reservationId: '901' },
          { court: 'Court 2', reservationId: '902' },
          { court: 'Court 3', reservationId: '903' }
        ]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt 1 --keep-size',
        context
      );

      assert.match(res, /Released 1 court/i);
      assert.match(res, /Poll size preserved at \*12 spots\*/i);
      assert.equal(pollState.size, 12);
      assert.equal(pollState.slotLimit, 12);
      assert.equal(pollState.originalSize, undefined);
      assert.match(pollState.name, /\(12 spots\)/);
      assert.match(pollState.name, /Court 3 - Released/);
      assert.equal(pollState.prebookedCourts.length, 2);
      assert.equal(cancelledReservations.length, 1);
      assert.equal(cancelledReservations[0].resId, '903');
      assert.equal(deletedPolls.length, 0);
    });

    it('should release all courts with --keep-size, keep poll active and not delete WhatsApp poll, and reject repeat release', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_keep_all';
      const pollState = {
        name: '🎾 Tuesday 8pm (8 spots)',
        when: 'Tuesday 8pm',
        size: 8,
        slotLimit: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '911' },
          { court: 'Court 2', reservationId: '912' }
        ]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      // Release 1st court with specific court + --no-resize
      const resFirst = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt Court 1 --no-resize',
        context
      );
      assert.match(resFirst, /Poll size preserved at \*8 spots\*/i);
      assert.equal(pollState.size, 8);
      assert.equal(pollState.status, 'active');
      assert.equal(pollState.prebookedCourts.length, 1);
      assert.equal(deletedPolls.length, 0);

      // Release last remaining court with --keep-size
      const resLast = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt 1 --keep-size',
        context
      );
      assert.match(resLast, /All courts released/i);
      assert.match(resLast, /Poll size remains \*8 spots\* and voting stays open/i);
      assert.equal(pollState.size, 8);
      assert.equal(pollState.slotLimit, 8);
      assert.equal(pollState.status, 'active');
      assert.equal(pollState.prebookedCourts.length, 0);
      assert.equal(cancelledReservations.length, 2);
      assert.equal(deletedPolls.length, 0, 'WhatsApp poll should NOT be deleted when --keep-size is used');

      // Subsequent release should report no booked courts remaining instead of estimating from size
      const resRepeat = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        '!releasecourt 1 --keep-size',
        context
      );
      assert.match(resRepeat, /no booked courts remaining/i);
      assert.equal(cancelledReservations.length, 2);
    });

    it('should preserve split poll sessionTotalSize and sibling sizes with --keep-size', async () => {
      const activePolls = new Map();
      const sessionId = 'session_split_keep';
      const part1 = {
        id: 'poll_split_keep_1',
        parentPollId: sessionId,
        partNumber: 1,
        sessionTotalSize: 16,
        size: 12,
        name: '🎾 Saturday 8am (16 spots) - Part 1 - Court 4 - Booked',
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '921' },
          { court: 'Court 4', reservationId: '924' }
        ],
        siblingPollIds: ['poll_split_keep_1', 'poll_split_keep_2']
      };
      const part2 = {
        id: 'poll_split_keep_2',
        parentPollId: sessionId,
        partNumber: 2,
        sessionTotalSize: 16,
        size: 4,
        name: '🎾 Saturday 8am (16 spots) - Part 2 - Court 4 - Booked',
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '921' },
          { court: 'Court 4', reservationId: '924' }
        ],
        siblingPollIds: ['poll_split_keep_1', 'poll_split_keep_2']
      };
      activePolls.set('poll_split_keep_1', part1);
      activePolls.set('poll_split_keep_2', part2);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, 'poll_split_keep_2']]),
        persistPolls: () => {}
      };

      const resPartial = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        `!releasecourt ${sessionId} 1 --keep-size`,
        context
      );
      assert.match(resPartial, /Poll size preserved at \*16 spots\*/i);
      assert.equal(part1.sessionTotalSize, 16);
      assert.equal(part2.sessionTotalSize, 16);
      assert.equal(part1.size, 12);
      assert.equal(part2.size, 4);
      assert.match(part1.name, /\(16 spots\)/);
      assert.equal(part1.prebookedCourts.length, 1);

      const resAll = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        `!releasecourt ${sessionId} all --keep-size`,
        context
      );
      assert.match(resAll, /All courts released/i);
      assert.equal(part1.sessionTotalSize, 16);
      assert.equal(part2.sessionTotalSize, 16);
      assert.equal(part1.status, 'active');
      assert.equal(part2.status, 'active');
      assert.equal(deletedPolls.length, 0);
    });

    it('should preserve multi-time poll slot capacities and status with --keep-size', async () => {
      const activePolls = new Map();
      const pollId = 'poll_mt_keep';
      const pollState = {
        id: pollId,
        type: 'multi_time',
        name: '🎾 Multi-time Poll',
        when: 'Sunday',
        size: 16,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        timeSlots: [
          {
            label: '9:00 AM',
            timeWord: '9am',
            timeDisplay: '9:00 AM',
            size: 8,
            slotLimit: 8,
            status: 'active',
            prebookedCourts: [
              { court: 'Court 1', reservationId: '941' },
              { court: 'Court 2', reservationId: '942' }
            ]
          }
        ]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await handleReleasePollCourts(
        mockSock,
        testChatId,
        'Admin',
        'admin@s.whatsapp.net',
        `!releasecourt ${pollId} all --keep-size`,
        context
      );

      assert.match(res, /poll size preserved/i);
      assert.equal(pollState.status, 'active');
      assert.equal(pollState.timeSlots[0].size, 8);
      assert.equal(pollState.timeSlots[0].slotLimit, 8);
      assert.equal(pollState.timeSlots[0].status, 'active');
      assert.equal(pollState.timeSlots[0].prebookedCourts.length, 0);
      assert.equal(cancelledReservations.length, 2);
      assert.equal(deletedPolls.length, 0);
    });

    it('should execute through executePollTool with release_poll_courts and keepSize: true', async () => {
      const activePolls = new Map();
      const pollId = 'poll_rel_tool_keep';
      const pollState = {
        name: '🎾 Sun 7pm (8 spots)',
        when: 'Sun 7pm',
        size: 8,
        slotLimit: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [
          { court: 'Court 1', reservationId: '931' },
          { court: 'Court 2', reservationId: '932' }
        ]
      };
      activePolls.set(pollId, pollState);

      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const res = await executePollTool(
        mockSock,
        'release_poll_courts',
        { count: 1, keepSize: true },
        'Admin',
        'admin@s.whatsapp.net',
        testChatId,
        null,
        context
      );

      assert.match(res, /Poll size preserved at \*8 spots\*/i);
      assert.equal(pollState.size, 8);
      assert.equal(pollState.slotLimit, 8);
      assert.equal(pollState.prebookedCourts.length, 1);
      assert.equal(cancelledReservations[0].resId, '932');
    });
  });

  describe('Pause & Resume Automatic Court Cancellation', () => {
    const crypto = require('crypto');
    const testChatId = '120363403838804497@g.us';

    function makeOptHash(name) {
      return crypto.createHash('sha256').update(name).digest();
    }

    function buildMockSock(messagesSent = [], cancelledReservations = []) {
      return {
        user: { id: 'tenbot@s.whatsapp.net' },
        groupMetadata: async () => ({
          participants: [
            { id: 'admin@s.whatsapp.net', admin: 'admin' },
            { id: 'creator@s.whatsapp.net', admin: null },
            { id: 'other@s.whatsapp.net', admin: null }
          ]
        }),
        sendMessage: async (jid, msg) => {
          messagesSent.push({ jid, msg });
          return { key: { id: `msg_${messagesSent.length}`, remoteJid: jid } };
        },
        _cancelledReservations: cancelledReservations
      };
    }

    beforeEach(() => {
      scvcc.cancelCourtReservation = async (resId, chatId) => {
        return { success: true, message: `Reservation #${resId} cancelled.` };
      };
    });

    describe('parsePauseResumeCourtCancelArgs', () => {
      it('parses empty, all, and poll target forms across aliases', () => {
        assert.deepEqual(parsePauseResumeCourtCancelArgs('!pausecourtcancel'), { isAll: false, target: null });
        assert.deepEqual(parsePauseResumeCourtCancelArgs('!pausecourtcancel all'), { isAll: true, target: null });
        assert.deepEqual(parsePauseResumeCourtCancelArgs('!pausecourtcancel --all'), { isAll: true, target: null });
        assert.deepEqual(parsePauseResumeCourtCancelArgs('!resumecourtcancel 7pm'), { isAll: false, target: '7pm' });
        assert.deepEqual(parsePauseResumeCourtCancelArgs('!holdcourts rec_1 --group="SouthBay"'), { isAll: false, target: 'rec_1' });
        assert.deepEqual(parsePauseResumeCourtCancelArgs('!unholdcourts "Monday 7pm"'), { isAll: false, target: 'Monday 7pm' });
      });
    });

    it('pauses low-vote court cancellation across checkpoints, clears pending warning countdown, and resumes cleanly', async () => {
      const messagesSent = [];
      const cancelledReservations = [];
      scvcc.cancelCourtReservation = async (resId, chatId) => {
        cancelledReservations.push({ resId, chatId });
        return { success: true, message: `Reservation #${resId} cancelled.` };
      };
      const mockSock = buildMockSock(messagesSent, cancelledReservations);

      const t0 = new Date('2026-10-19T08:40:00.000Z').getTime();
      const playAt = new Date('2026-10-21T04:00:00.000Z').getTime();
      const tWarn70 = t0 + 1815 * 60 * 1000;
      const tCheck70 = t0 + 1820 * 60 * 1000;
      const tCheck80 = t0 + 2080 * 60 * 1000;
      const tCheck90 = t0 + 2340 * 60 * 1000;

      const pollId = 'poll_pause_chk';
      const options = Array.from({ length: 12 }, (_, i) => `Player ${i + 1}`);
      const voteBuffer = new Map();
      // 7 votes -> 3rd court (Court 3) is at risk at 70% mark
      for (let i = 1; i <= 7; i++) {
        voteBuffer.set(`voter${i}@s.whatsapp.net`, {
          pollUpdateMessageKey: { remoteJid: testChatId, participant: `voter${i}@s.whatsapp.net` },
          vote: { selectedOptions: [makeOptHash(`Player ${i}`)] }
        });
      }

      const pollState = {
        remoteJid: testChatId,
        when: 'Tuesday 9pm',
        createdAt: new Date(t0).toISOString(),
        playAt: new Date(playAt).toISOString(),
        options,
        size: 12,
        type: 'fixed',
        status: 'active',
        creator: { name: 'Creator', jid: 'creator@s.whatsapp.net' },
        voteBuffer,
        prebookedCourts: [
          { court: 'Court 1', player: 'P1', reservationId: 'res-1' },
          { court: 'Court 2', player: 'P2', reservationId: 'res-2' },
          { court: 'Court 3', player: 'P3', reservationId: 'res-3' }
        ],
        advanceBookedCourts: [
          { court: 'Court 1', reservationId: 'res-1' },
          { court: 'Court 2', reservationId: 'res-2' },
          { court: 'Court 3', reservationId: 'res-3' }
        ],
        courtReleaseWarningsSent: [],
        courtReleasesDone: [],
        invalidSlotVotesNotified: [],
        partialCourtReleasePending: {
          milestone: 70,
          warnedAt: tWarn70,
          releaseAt: tCheck70,
          courtsToReleaseCount: 1
        }
      };
      pollState.courtReleaseWarningsSent.push(70);

      const messageStore = new Map();
      messageStore.set(`${testChatId}:${pollId}`, {
        pollCreationMessage: {
          options: options.map((o) => ({ optionName: o }))
        }
      });

      let persistCount = 0;
      const activePolls = new Map([[pollId, pollState]]);
      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        messageStore,
        persistPolls: () => { persistCount++; }
      };

      // Creator pauses court cancellation via command router (!pausecourtcancel)
      const pauseRes = await handlePollCommand(mockSock, '!pausecourtcancel', testChatId, 'Creator', 'creator@s.whatsapp.net', null, context);
      assert.match(pauseRes, /Automatic court cancellation paused/i);
      assert.match(pauseRes, /Court 1, Court 2, Court 3/);
      assert.equal(pollState.courtReleasePaused, true);
      assert.equal(pollState.courtReleasePausedBy, 'Creator');
      assert.equal(pollState.partialCourtReleasePending, null);
      assert.equal(pollState.courtReleaseWarningsSent.includes(70), false, 'Uncompleted warning milestone should be cleared when paused');
      assert.equal(persistCount, 1);

      // Repeat pause is idempotent
      const repeatPauseRes = await handlePollCommand(mockSock, '!holdcourts', testChatId, 'Admin', 'admin@s.whatsapp.net', null, context);
      assert.match(repeatPauseRes, /already paused/i);

      // Poll status reflects paused state
      const statusPaused = pollStatusText(testChatId, { targetId: pollId }, context);
      assert.match(statusPaused, /Court Auto-Cancel: PAUSED \(by Creator\)/);

      // While paused, 70%, 80%, and 90% release checks do nothing
      assert.equal(await checkCourtReleasesForPoll(mockSock, pollId, pollState, context, tCheck70), false);
      assert.equal(await checkCourtReleasesForPoll(mockSock, pollId, pollState, context, tCheck80), false);
      assert.equal(await checkCourtReleasesForPoll(mockSock, pollId, pollState, context, tCheck90), false);
      assert.equal(pollState.prebookedCourts.length, 3);
      assert.equal(cancelledReservations.length, 0);
      assert.equal(messagesSent.length, 0);

      // Resume via !unholdcourts alias
      const resumeRes = await handlePollCommand(mockSock, '!unholdcourts', testChatId, 'Admin', 'admin@s.whatsapp.net', null, context);
      assert.match(resumeRes, /Automatic court cancellation resumed/i);
      assert.equal(pollState.courtReleasePaused, undefined);
      assert.equal(pollState.courtReleasePausedAt, undefined);
      assert.equal(pollState.courtReleasePausedBy, undefined);
      assert.equal(persistCount, 2);

      // Poll status no longer shows paused
      const statusResumed = pollStatusText(testChatId, { targetId: pollId }, context);
      assert.equal(statusResumed.includes('Court Auto-Cancel: PAUSED'), false);

      // Now checkCourtReleasesForPoll warns and cancels Court 3 again
      await checkCourtReleasesForPoll(mockSock, pollId, pollState, context, tWarn70);
      assert.equal(pollState.courtReleaseWarningsSent.includes(70), true);
      assert.equal(pollState.prebookedCourts.length, 3);

      await checkCourtReleasesForPoll(mockSock, pollId, pollState, context, tCheck70);
      assert.equal(pollState.courtReleasesDone.includes(70), true);
      assert.equal(pollState.prebookedCourts.length, 2);
      assert.equal(cancelledReservations.length, 1);
      assert.equal(cancelledReservations[0].resId, 'res-3');
    });

    it('enforces creator/admin permissions for single poll and admin-only for all', async () => {
      const mockSock = buildMockSock();
      const pollId = 'poll_perm_pause';
      const pollState = {
        remoteJid: testChatId,
        when: 'Wed 7pm',
        size: 8,
        status: 'active',
        creator: { name: 'Creator', jid: 'creator@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '101' }]
      };
      const context = {
        activePolls: new Map([[pollId, pollState]]),
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, pollId]]),
        persistPolls: () => {}
      };

      const nonCreatorRes = await handlePollCommand(mockSock, '!pausecourtcancel', testChatId, 'Other', 'other@s.whatsapp.net', null, context);
      assert.match(nonCreatorRes, /Only the poll creator or group admins/i);
      assert.equal(pollState.courtReleasePaused, undefined);

      const nonAdminAllRes = await handlePollCommand(mockSock, '!pausecourtcancel all', testChatId, 'Creator', 'creator@s.whatsapp.net', null, context);
      assert.match(nonAdminAllRes, /Only group admins can pause court cancellation for all polls/i);
      assert.equal(pollState.courtReleasePaused, undefined);
    });

    it('supports all-poll pause/resume, split-poll sibling sync, quoted poll targeting, and executeTool dispatch', async () => {
      const mockSock = buildMockSock();
      const sessionId = 'session_pause_split';
      const part1 = {
        id: 'poll_ps_1',
        parentPollId: sessionId,
        partNumber: 1,
        sessionTotalSize: 16,
        size: 12,
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '801' }, { court: 'Court 2', reservationId: '802' }],
        voteBuffer: new Map()
      };
      const part2 = {
        id: 'poll_ps_2',
        parentPollId: sessionId,
        partNumber: 2,
        sessionTotalSize: 16,
        size: 4,
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '801' }, { court: 'Court 2', reservationId: '802' }],
        voteBuffer: new Map()
      };
      const sundayPoll = {
        id: 'poll_ps_sun',
        when: 'Sunday 9am',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 5', reservationId: '905' }],
        voteBuffer: new Map()
      };
      const noCourtPoll = {
        id: 'poll_no_court',
        when: 'Monday 6pm',
        size: 4,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [],
        voteBuffer: new Map()
      };

      const activePolls = new Map([
        ['poll_ps_1', part1],
        ['poll_ps_2', part2],
        ['poll_ps_sun', sundayPoll],
        ['poll_no_court', noCourtPoll]
      ]);
      const context = {
        activePolls,
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, 'poll_ps_sun']]),
        messageStore: new Map(),
        persistPolls: () => {}
      };

      // Targetless with 2 court polls prompts disambiguation
      const disambig = await handlePollCommand(mockSock, '!pausecourtcancel', testChatId, 'Admin', 'admin@s.whatsapp.net', null, context);
      assert.match(disambig, /Please specify which poll/i);

      // Reply/quote targets specific split sibling & syncs across both siblings
      const quotedMsg = { message: { extendedTextMessage: { contextInfo: { stanzaId: 'poll_ps_2' } } } };
      const pauseQuoted = await handlePollCommand(mockSock, '!pausecourtcancel', testChatId, 'Admin', 'admin@s.whatsapp.net', quotedMsg, context);
      assert.match(pauseQuoted, /Saturday 8am/);
      assert.equal(part1.courtReleasePaused, true);
      assert.equal(part2.courtReleasePaused, true);
      assert.equal(sundayPoll.courtReleasePaused, undefined);

      // Split poll status shows paused line
      const splitStatus = pollStatusText(testChatId, { targetId: 'poll_ps_1' }, context);
      assert.match(splitStatus, /Court Auto-Cancel: PAUSED/);

      // Pause remaining via !pauseallcourtcancel
      const pauseAll = await handlePollCommand(mockSock, '!pauseallcourtcancel', testChatId, 'Admin', 'admin@s.whatsapp.net', null, context);
      assert.match(pauseAll, /Sunday 9am/);
      assert.equal(sundayPoll.courtReleasePaused, true);
      assert.equal(noCourtPoll.courtReleasePaused, undefined);

      // executeTool dispatches pause_court_cancellation & resume_court_cancellation
      const toolResumeOne = await executeTool(
        mockSock,
        testChatId,
        'Admin',
        { name: 'resume_court_cancellation', input: { pollId: sessionId } },
        { key: { remoteJid: testChatId, participant: 'admin@s.whatsapp.net' } },
        context
      );
      assert.match(toolResumeOne, /resumed/i);
      assert.equal(part1.courtReleasePaused, undefined);
      assert.equal(part2.courtReleasePaused, undefined);
      assert.equal(sundayPoll.courtReleasePaused, true);

      const toolPauseOne = await executeTool(
        mockSock,
        testChatId,
        'Admin',
        { name: 'pause_court_cancellation', input: { pollId: sessionId } },
        { key: { remoteJid: testChatId, participant: 'admin@s.whatsapp.net' } },
        context
      );
      assert.match(toolPauseOne, /paused/i);
      assert.equal(part1.courtReleasePaused, true);

      const toolResumeAll = await executeTool(
        mockSock,
        testChatId,
        'Admin',
        { name: 'resume_court_cancellation', input: { all: true } },
        { key: { remoteJid: testChatId, participant: 'admin@s.whatsapp.net' } },
        context
      );
      assert.match(toolResumeAll, /resumed/i);
      assert.equal(part1.courtReleasePaused, undefined);
      assert.equal(part2.courtReleasePaused, undefined);
      assert.equal(sundayPoll.courtReleasePaused, undefined);
    });
  });

  describe('Minimum Courts to Keep (minCourtsToKeep & !minkeepcourts)', () => {
    const crypto = require('crypto');
    const testChatId = '120363403838804497@g.us';

    function makeOptHash(name) {
      return crypto.createHash('sha256').update(name).digest();
    }

    function buildMockSock(messagesSent = [], cancelledReservations = []) {
      return {
        user: { id: 'tenbot@s.whatsapp.net' },
        groupMetadata: async () => ({
          participants: [
            { id: 'admin@s.whatsapp.net', admin: 'admin' },
            { id: 'creator@s.whatsapp.net', admin: null },
            { id: 'other@s.whatsapp.net', admin: null }
          ]
        }),
        sendMessage: async (jid, msg) => {
          messagesSent.push({ jid, msg });
          return { key: { id: `msg_${messagesSent.length}`, remoteJid: jid } };
        },
        _cancelledReservations: cancelledReservations
      };
    }

    beforeEach(() => {
      scvcc.cancelCourtReservation = async (resId) => ({
        success: true,
        message: `Reservation #${resId} cancelled.`
      });
    });

    describe('parseMinKeepCourtsArgs', () => {
      it('parses count, target + count, count + target, aliases, off, default, and invalid args', () => {
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts 1'), { isAll: false, target: null, rawValue: '1' });
        assert.deepEqual(parseMinKeepCourtsArgs('!keepmincourts 7pm 2'), { isAll: false, target: '7pm', rawValue: '2' });
        assert.deepEqual(parseMinKeepCourtsArgs('!mincourtstokeep 2 7pm'), { isAll: false, target: '7pm', rawValue: '2' });
        assert.deepEqual(parseMinKeepCourtsArgs('!setmincourts "Monday 7pm" 1'), { isAll: false, target: 'Monday 7pm', rawValue: '1' });
        assert.deepEqual(parseMinKeepCourtsArgs('!mincourts rec_1 2 courts'), { isAll: false, target: 'rec_1', rawValue: '2 courts' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts off'), { isAll: false, target: null, rawValue: 'off' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts default'), { isAll: false, target: null, rawValue: 'default' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts all 1'), { isAll: true, target: null, rawValue: '1' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts --no-min-keep-courts'), { isAll: false, target: null, rawValue: 'off' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts --default-min-keep-courts'), { isAll: false, target: null, rawValue: 'default' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts 25'), { isAll: false, target: null, rawValue: '25' });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts rec_1'), { isAll: false, target: 'rec_1', rawValue: null });
        assert.deepEqual(parseMinKeepCourtsArgs('!minkeepcourts Sunday 9am'), { isAll: false, target: 'Sunday 9am', rawValue: null });
      });
    });

    it('protects minCourtsToKeep booked courts across 70%/80%/90%, partial-court checkpoints, and cutoff alerts', async () => {
      const messagesSent = [];
      const cancelledReservations = [];
      scvcc.cancelCourtReservation = async (resId, chatId) => {
        cancelledReservations.push({ resId, chatId });
        return { success: true, message: `Reservation #${resId} cancelled.` };
      };
      const mockSock = buildMockSock(messagesSent, cancelledReservations);

      const t0 = new Date('2026-10-19T08:40:00.000Z').getTime();
      const playAt = new Date('2026-10-21T04:00:00.000Z').getTime();
      const tCheck70 = t0 + 1820 * 60 * 1000;
      const tCheck80 = t0 + 2080 * 60 * 1000;
      const tCheck90 = t0 + 2340 * 60 * 1000;

      // Case A: 2 booked courts, 0 votes, minCourtsToKeep=1 -> releases Court 2 at 70%, keeps Court 1 across 80% & 90%
      const pollZeroVotes = {
        remoteJid: testChatId,
        when: 'Tuesday 9pm',
        createdAt: new Date(t0).toISOString(),
        playAt: new Date(playAt).toISOString(),
        options: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
        size: 8,
        type: 'fixed',
        status: 'active',
        minCourtsToKeep: 1,
        creator: { name: 'Creator', jid: 'creator@s.whatsapp.net' },
        voteBuffer: new Map(),
        prebookedCourts: [
          { court: 'Court 1', player: 'P1', reservationId: 'res-keep-1' },
          { court: 'Court 2', player: 'P2', reservationId: 'res-keep-2' }
        ],
        advanceBookedCourts: [
          { court: 'Court 1', reservationId: 'res-keep-1' },
          { court: 'Court 2', reservationId: 'res-keep-2' }
        ],
        courtReleaseWarningsSent: [],
        courtReleasesDone: [],
        invalidSlotVotesNotified: []
      };
      const ctxA = {
        activePolls: new Map([['poll_keep1_0v', pollZeroVotes]]),
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, 'poll_keep1_0v']]),
        messageStore: new Map(),
        persistPolls: () => {}
      };

      await checkCourtReleasesForPoll(mockSock, 'poll_keep1_0v', pollZeroVotes, ctxA, tCheck70);
      assert.equal(pollZeroVotes.prebookedCourts.length, 1);
      assert.equal(pollZeroVotes.prebookedCourts[0].court, 'Court 1');
      assert.equal(cancelledReservations.length, 1);
      assert.equal(cancelledReservations[0].resId, 'res-keep-2');
      assert.equal(pollZeroVotes.status, 'active');

      await checkCourtReleasesForPoll(mockSock, 'poll_keep1_0v', pollZeroVotes, ctxA, tCheck80);
      await checkCourtReleasesForPoll(mockSock, 'poll_keep1_0v', pollZeroVotes, ctxA, tCheck90);
      assert.equal(pollZeroVotes.prebookedCourts.length, 1);
      assert.equal(cancelledReservations.length, 1);
      assert.equal(pollZeroVotes.status, 'active');

      // Case B: 2 booked courts, 5 votes, minCourtsToKeep=2 -> no partial court warning/cancellation
      const voteBuffer5 = new Map();
      for (let i = 1; i <= 5; i++) {
        voteBuffer5.set(`voter${i}@s.whatsapp.net`, {
          pollUpdateMessageKey: { remoteJid: testChatId, participant: `voter${i}@s.whatsapp.net` },
          vote: { selectedOptions: [makeOptHash(`Player ${i}`)] }
        });
      }
      const pollPartialProtected = {
        remoteJid: testChatId,
        when: 'Wed 9pm',
        createdAt: new Date(t0).toISOString(),
        playAt: new Date(playAt).toISOString(),
        options: Array.from({ length: 8 }, (_, i) => `Player ${i + 1}`),
        size: 8,
        type: 'fixed',
        status: 'active',
        minCourtsToKeep: 2,
        voteBuffer: voteBuffer5,
        prebookedCourts: [
          { court: 'Court 1', reservationId: 'res-p-1' },
          { court: 'Court 2', reservationId: 'res-p-2' }
        ],
        advanceBookedCourts: [
          { court: 'Court 1', reservationId: 'res-p-1' },
          { court: 'Court 2', reservationId: 'res-p-2' }
        ],
        courtReleaseWarningsSent: [],
        courtReleasesDone: []
      };
      await checkCourtReleasesForPoll(mockSock, 'poll_keep2_5v', pollPartialProtected, { activePolls: new Map([['poll_keep2_5v', pollPartialProtected]]), persistPolls: () => {} }, tCheck70);
      await checkCourtReleasesForPoll(mockSock, 'poll_keep2_5v', pollPartialProtected, { activePolls: new Map([['poll_keep2_5v', pollPartialProtected]]), persistPolls: () => {} }, tCheck90);
      assert.equal(pollPartialProtected.prebookedCourts.length, 2);
      assert.equal(pollPartialProtected.partialCourtReleasePending, undefined);
      assert.equal(cancelledReservations.length, 1);

      // Case C: withinCutoffAtCreation with minCourtsToKeep >= bookedCount suppresses cutoff alert
      const shortCreated = new Date(playAt - 3 * 60 * 60 * 1000).toISOString();
      const pollCutoffProtected = {
        remoteJid: testChatId,
        when: 'Tonight 9pm',
        createdAt: shortCreated,
        playAt: new Date(playAt).toISOString(),
        options: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'],
        size: 8,
        type: 'fixed',
        status: 'active',
        minCourtsToKeep: 2,
        voteBuffer: new Map(),
        prebookedCourts: [
          { court: 'Court 1', reservationId: 'res-c-1' },
          { court: 'Court 2', reservationId: 'res-c-2' }
        ],
        advanceBookedCourts: [
          { court: 'Court 1', reservationId: 'res-c-1' },
          { court: 'Court 2', reservationId: 'res-c-2' }
        ]
      };
      const cutoffChanged = await checkCourtReleasesForPoll(
        mockSock,
        'poll_cutoff_keep2',
        pollCutoffProtected,
        { activePolls: new Map([['poll_cutoff_keep2', pollCutoffProtected]]), persistPolls: () => {} },
        playAt - 2 * 60 * 60 * 1000
      );
      assert.equal(cutoffChanged, false);
      assert.equal(pollCutoffProtected.cutoffAutoReleaseAlerted, undefined);
    });

    it('inherits group/schedule default, allows 0/off override, reverts with default, and clears partialCourtReleasePending', async () => {
      const origGetMin = groupsConfig.getMinCourtsToKeep;
      groupsConfig.getMinCourtsToKeep = () => 1;
      try {
        const cancelledReservations = [];
        scvcc.cancelCourtReservation = async (resId, chatId) => {
          cancelledReservations.push({ resId, chatId });
          return { success: true, message: `Reservation #${resId} cancelled.` };
        };
        const messagesSent = [];
        const mockSock = buildMockSock(messagesSent, cancelledReservations);

        const t0 = new Date('2026-10-19T08:40:00.000Z').getTime();
        const playAt = new Date('2026-10-21T04:00:00.000Z').getTime();
        const tCheck70 = t0 + 1820 * 60 * 1000;

        const pollState = {
          remoteJid: testChatId,
          when: 'Thursday 9pm',
          createdAt: new Date(t0).toISOString(),
          playAt: new Date(playAt).toISOString(),
          options: ['Player 1', 'Player 2', 'Player 3', 'Player 4'],
          size: 4,
          type: 'fixed',
          status: 'active',
          creator: { name: 'Creator', jid: 'creator@s.whatsapp.net' },
          voteBuffer: new Map(),
          prebookedCourts: [{ court: 'Court 1', reservationId: 'res-inherit-1' }],
          advanceBookedCourts: [{ court: 'Court 1', reservationId: 'res-inherit-1' }],
          courtReleaseWarningsSent: [70],
          courtReleasesDone: [],
          partialCourtReleasePending: {
            milestone: 70,
            warningSentAt: t0 + 1790 * 60 * 1000,
            expiresAt: tCheck70,
            court: 'Court 1',
            baselineVotes: 0
          }
        };
        const context = {
          activePolls: new Map([['poll_inherit', pollState]]),
          recurringPolls: new Map(),
          latestPollIdByChat: new Map([[testChatId, 'poll_inherit']]),
          messageStore: new Map(),
          persistPolls: () => {}
        };

        // Status shows inherited group default 1
        const stDefault = pollStatusText(testChatId, { targetId: 'poll_inherit' }, context);
        assert.match(stDefault, /Min Courts to Keep: 1/);

        // Raise floor to 1 explicitly -> clears active partialCourtReleasePending & warning milestone 70
        const setOneRes = await handlePollCommand(mockSock, '!minkeepcourts 1', testChatId, 'Creator', 'creator@s.whatsapp.net', null, context);
        assert.match(setOneRes, /1 court/);
        assert.equal(pollState.partialCourtReleasePending, null);
        assert.equal(pollState.courtReleaseWarningsSent.includes(70), false);

        // Override group default to 0 via !minkeepcourts off -> shows 0 (override) and lets 70% cancel Court 1
        const setOffRes = await handlePollCommand(mockSock, '!minkeepcourts off', testChatId, 'Creator', 'creator@s.whatsapp.net', null, context);
        assert.match(setOffRes, /Disabled minimum courts to keep \(0\)/i);
        assert.equal(pollState.minCourtsToKeep, 0);
        assert.match(pollStatusText(testChatId, { targetId: 'poll_inherit' }, context), /Min Courts to Keep: 0 \(override\)/);

        // Reset to default deletes explicit override and inherits group default (1) again
        const resetRes = await handlePollCommand(mockSock, '!minkeepcourts default', testChatId, 'Creator', 'creator@s.whatsapp.net', null, context);
        assert.match(resetRes, /Reset minimum courts to keep.*default/i);
        assert.equal(pollState.minCourtsToKeep, undefined);
        assert.match(pollStatusText(testChatId, { targetId: 'poll_inherit' }, context), /Min Courts to Keep: 1/);

        // Explicitly set off again and confirm Court 1 cancels when 0 override is active
        await handlePollCommand(mockSock, '!minkeepcourts off', testChatId, 'Creator', 'creator@s.whatsapp.net', null, context);
        // Creator counts as 1 player -> 70% triggers 30m partial warning first, then cancels after lead window
        await checkCourtReleasesForPoll(mockSock, 'poll_inherit', pollState, context, tCheck70);
        assert.ok(pollState.partialCourtReleasePending, 'Expected 30-min partial warning for 1-player poll');
        await checkCourtReleasesForPoll(mockSock, 'poll_inherit', pollState, context, tCheck70 + 31 * 60 * 1000);
        assert.equal(pollState.prebookedCourts.length, 0);
        assert.equal(cancelledReservations.length, 1);
        assert.equal(cancelledReservations[0].resId, 'res-inherit-1');
      } finally {
        groupsConfig.getMinCourtsToKeep = origGetMin;
      }
    });

    it('enforces validation, auth, all-poll updates, quoted targeting, split-poll sync, idempotency, and executeTool', async () => {
      const mockSock = buildMockSock();
      const sessionId = 'session_mkc_split';
      const part1 = {
        id: 'poll_mkc_1',
        parentPollId: sessionId,
        partNumber: 1,
        sessionTotalSize: 16,
        size: 12,
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Creator', jid: 'creator@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '801' }, { court: 'Court 2', reservationId: '802' }],
        voteBuffer: new Map()
      };
      const part2 = {
        id: 'poll_mkc_2',
        parentPollId: sessionId,
        partNumber: 2,
        sessionTotalSize: 16,
        size: 4,
        when: 'Saturday 8am',
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Creator', jid: 'creator@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 1', reservationId: '801' }, { court: 'Court 2', reservationId: '802' }],
        voteBuffer: new Map()
      };
      const sundayPoll = {
        id: 'poll_mkc_sun',
        when: 'Sunday 9am',
        size: 8,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [{ court: 'Court 5', reservationId: '905' }],
        voteBuffer: new Map()
      };
      const noCourtPoll = {
        id: 'poll_mkc_nocourt',
        when: 'Monday 6pm',
        size: 4,
        status: 'active',
        remoteJid: testChatId,
        creator: { name: 'Admin', jid: 'admin@s.whatsapp.net' },
        prebookedCourts: [],
        voteBuffer: new Map()
      };

      const context = {
        activePolls: new Map([
          ['poll_mkc_1', part1],
          ['poll_mkc_2', part2],
          ['poll_mkc_sun', sundayPoll],
          ['poll_mkc_nocourt', noCourtPoll]
        ]),
        recurringPolls: new Map(),
        latestPollIdByChat: new Map([[testChatId, 'poll_mkc_sun']]),
        messageStore: new Map(),
        persistPolls: () => {}
      };

      // Invalid value & missing value
      assert.match(await handleMinKeepCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!minkeepcourts 25', context), /0 and 20/);
      assert.match(await handleMinKeepCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!minkeepcourts Sunday 9am', context), /Please specify the minimum number of courts to keep/i);

      // Multi-poll disambiguation when target omitted
      assert.match(await handleMinKeepCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!minkeepcourts 1', context), /Please specify which poll/i);

      // Permissions: non-creator cannot edit poll, non-admin cannot use 'all'
      assert.match(await handleMinKeepCourts(mockSock, testChatId, 'Other', 'other@s.whatsapp.net', '!minkeepcourts Sunday 9am 1', context), /Only the poll creator or group admins/i);
      assert.match(await handleMinKeepCourts(mockSock, testChatId, 'Creator', 'creator@s.whatsapp.net', '!minkeepcourts all 1', context), /Only group admins/i);

      // Quoted targeting + split sibling sync + idempotency
      const quotedRes = await handleMinKeepCourts(mockSock, testChatId, 'Creator', 'creator@s.whatsapp.net', '!minkeepcourts 1', { ...context, quotedPollId: 'poll_mkc_2' });
      assert.match(quotedRes, /Saturday 8am/);
      assert.equal(part1.minCourtsToKeep, 1);
      assert.equal(part2.minCourtsToKeep, 1);
      assert.equal(sundayPoll.minCourtsToKeep, undefined);
      assert.match(await handleMinKeepCourts(mockSock, testChatId, 'Creator', 'creator@s.whatsapp.net', '!minkeepcourts 1', { ...context, quotedPollId: 'poll_mkc_1' }), /already set to \*1 court\*/i);

      // Split poll status displays floor
      assert.match(pollStatusText(testChatId, { targetId: 'poll_mkc_1' }, context), /Min Courts to Keep: 1/);

      // Admin all updates remaining court poll only (skips no-court poll)
      const allRes = await handleMinKeepCourts(mockSock, testChatId, 'Admin', 'admin@s.whatsapp.net', '!minkeepcourts all 2', context);
      assert.match(allRes, /Saturday 8am/);
      assert.match(allRes, /Sunday 9am/);
      assert.equal(part1.minCourtsToKeep, 2);
      assert.equal(part2.minCourtsToKeep, 2);
      assert.equal(sundayPoll.minCourtsToKeep, 2);
      assert.equal(noCourtPoll.minCourtsToKeep, undefined);

      // executeTool dispatches set_min_keep_courts
      const toolRes = await executeTool(
        mockSock,
        testChatId,
        'Admin',
        { name: 'set_min_keep_courts', input: { pollId: sessionId, minCourtsToKeep: 1 } },
        { key: { remoteJid: testChatId, participant: 'admin@s.whatsapp.net' } },
        context
      );
      assert.match(toolRes, /1 court/);
      assert.equal(part1.minCourtsToKeep, 1);
      assert.equal(part2.minCourtsToKeep, 1);

      const toolDefaultAll = await executeTool(
        mockSock,
        testChatId,
        'Admin',
        { name: 'set_min_keep_courts', input: { all: true, minCourtsToKeep: 'default' } },
        { key: { remoteJid: testChatId, participant: 'admin@s.whatsapp.net' } },
        context
      );
      assert.match(toolDefaultAll, /Reset minimum courts to keep to default/i);
      assert.equal(part1.minCourtsToKeep, undefined);
      assert.equal(part2.minCourtsToKeep, undefined);
      assert.equal(sundayPoll.minCourtsToKeep, undefined);
    });
  });
});
