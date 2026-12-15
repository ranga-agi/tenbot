process.env.NODE_ENV = 'test';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { parseMultiTimeSlots } = require('../lib/pollTime');
const {
  parsePollCreationText,
  createMatchPoll,
  resolveMultiTimePollRoster,
  processPollVoteEvent,
  generateMatchupsFromPoll,
  checkPendingLineupGenerations,
  handleSetPollSlots,
  handleReleasePollCourts,
  handleModifyPollInstance,
  pollStatusText,
  executePollTool,
  buildPollReminder,
  sendPollReminder,
  checkAndSendPollReminders
} = require('../lib/commands/poll');
const {
  extractCommonFlags,
  parseRecurringPollText,
  scheduleRecurringPoll,
  checkAndPostRecurringPolls,
  simulateRecurringPoll
} = require('../lib/recurringPolls');
const scvcc = require('../lib/scvcc');
const groupsConfig = require('../lib/groupsConfig');
const namesStore = require('../lib/names');

function hashOptionName(optName) {
  return crypto.createHash('sha256').update(Buffer.from(optName, 'utf8')).digest();
}

describe('Multi-Time Poll Feature', () => {
  describe('parseMultiTimeSlots', () => {
    it('parses multiple times on the same day with global default size or unlimited', () => {
      const slotsUnlimited = parseMultiTimeSlots('Saturday 8am, 9:30am, 4pm', 'Saturday', null);
      assert.ok(Array.isArray(slotsUnlimited));
      assert.equal(slotsUnlimited.length, 3);
      assert.equal(slotsUnlimited[0].dayWord, 'Saturday');
      assert.equal(slotsUnlimited[0].timeWord, '8am');
      assert.equal(slotsUnlimited[0].size, null);
      assert.equal(slotsUnlimited[1].dayWord, 'Saturday');
      assert.equal(slotsUnlimited[1].timeWord, '9:30am');
      assert.equal(slotsUnlimited[2].timeWord, '4pm');

      const slotsSized = parseMultiTimeSlots('Saturday 8am, 9:30am', 'Saturday', 4);
      assert.equal(slotsSized.length, 2);
      assert.equal(slotsSized[0].size, 4);
      assert.equal(slotsSized[1].size, 4);
    });

    it('parses per-slot capacities including parenthetical, colon, unlimited, and auto', () => {
      const slots = parseMultiTimeSlots('Saturday 8am(4), 9:30am(8), 4pm(unlimited)', 'Saturday', 4);
      assert.ok(Array.isArray(slots));
      assert.equal(slots.length, 3);
      assert.equal(slots[0].size, 4);
      assert.equal(slots[0].explicitSize, true);
      assert.equal(slots[1].size, 8);
      assert.equal(slots[1].explicitSize, true);
      assert.equal(slots[2].size, null);
      assert.equal(slots[2].explicitSize, true);

      const colonSlots = parseMultiTimeSlots('Sat 8am:4, Sun 9:30am:8', null, null);
      assert.ok(Array.isArray(colonSlots));
      assert.equal(colonSlots.length, 2);
      assert.equal(colonSlots[0].dayWord, 'Sat');
      assert.equal(colonSlots[0].size, 4);
      assert.equal(colonSlots[1].dayWord, 'Sun');
      assert.equal(colonSlots[1].size, 8);
    });

    it('returns null when only a single time is present', () => {
      const single = parseMultiTimeSlots('Saturday 8am', 'Saturday', 4);
      assert.equal(single, null);
    });
  });

  describe('parsePollCreationText & extractCommonFlags for multi-time polls', () => {
    it('extracts timeSlots, multiVote, and multiSessionMode flags', () => {
      const p1 = parsePollCreationText('!poll Saturday 8am(4), 9:30am(8), 4pm(unlimited)');
      assert.ok(p1);
      assert.ok(Array.isArray(p1.timeSlots));
      assert.equal(p1.timeSlots.length, 3);
      assert.equal(p1.multiVote, true);
      assert.equal(p1.multiSessionMode, 'independent');

      const p2 = parsePollCreationText('!poll 4 Saturday 8am, 9:30am --single-vote --single-session');
      assert.ok(p2);
      assert.ok(Array.isArray(p2.timeSlots));
      assert.equal(p2.timeSlots.length, 2);
      assert.equal(p2.multiVote, false);
      assert.equal(p2.multiSessionMode, 'single_session');

      // --single-vote automatically implies single_session mode
      const p3 = parsePollCreationText('!poll 4 Saturday 8am, 9:30am --single-vote');
      assert.ok(p3);
      assert.equal(p3.multiVote, false);
      assert.equal(p3.multiSessionMode, 'single_session');

      // --independent sets independent session mode
      const p4 = parsePollCreationText('!poll 4 Saturday 8am, 9:30am --independent');
      assert.ok(p4);
      assert.equal(p4.multiVote, true);
      assert.equal(p4.multiSessionMode, 'independent');
    });
  });

  describe('createMatchPoll for multi-time polls', () => {
    it('creates a multi-time poll with No / Can\'t play option, no creator auto-included, and selectableCount=0 by default', async () => {
      const sentMessages = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentMessages.push({ jid, content });
          return {
            key: { remoteJid: jid, id: 'multi_poll_1', fromMe: true },
            message: {
              pollCreationMessage: {
                name: content.poll.name,
                options: content.poll.values.map((v) => ({ optionName: v })),
                selectableOptionsCount: content.poll.selectableCount
              }
            }
          };
        }
      };
      const activePolls = new Map();
      const messageStore = new Map();
      const latestPollIdByChat = new Map();
      const context = {
        activePolls,
        messageStore,
        latestPollIdByChat,
        persistPolls: () => {}
      };

      const res = await createMatchPoll(
        mockSock,
        '120363403838804497@g.us',
        null,
        'Saturday 8am(4), 9:30am(8), 4pm',
        'Saturday',
        null,
        'Pramod',
        '11111@s.whatsapp.net',
        true, // even if true is passed, multi-time polls do not auto-include creator
        null,
        false,
        true,
        false,
        false, // checkCourts = false
        false,
        false,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        context,
        {}
      );

      assert.equal(res.err, null);
      assert.equal(res.isMultiTime, true);
      assert.equal(res.selectableCount, 0);
      assert.deepEqual(res.options, [
        '8 AM (4 spots)',
        '9:30 AM (8 spots)',
        '4 PM',
        "No / Can't play"
      ]);

      const state = activePolls.get('multi_poll_1');
      assert.ok(state);
      assert.equal(state.type, 'multi_time');
      assert.equal(state.creator, null);
      assert.equal(state.multiVote, true);
      assert.equal(state.multiSessionMode, 'independent');
      assert.equal(state.timeSlots.length, 3);
      assert.equal(state.timeSlots[0].slotLimit, 4);
      assert.equal(state.timeSlots[1].slotLimit, 8);
      assert.equal(state.timeSlots[2].slotLimit, null);
    });

    it('supports single-vote mode (selectableCount=1) and multi-day labels', async () => {
      const sentMessages = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentMessages.push({ jid, content });
          return { key: { remoteJid: jid, id: 'multi_poll_2', fromMe: true }, message: {} };
        }
      };
      const activePolls = new Map();
      const context = {
        activePolls,
        messageStore: new Map(),
        latestPollIdByChat: new Map(),
        persistPolls: () => {}
      };

      const res = await createMatchPoll(
        mockSock,
        '120363403838804497@g.us',
        4,
        'Friday 8am, Saturday 9:30am',
        null,
        null,
        'Pramod',
        '11111@s.whatsapp.net',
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
        context,
        { multiVote: false, multiSessionMode: 'single_session' }
      );

      assert.equal(res.err, null);
      assert.equal(res.selectableCount, 1);
      assert.equal(res.multiVote, false);
      assert.equal(res.multiSessionMode, 'single_session');
      assert.deepEqual(res.options, [
        'Friday 8 AM (4 spots)',
        'Saturday 9:30 AM (4 spots)',
        "No / Can't play"
      ]);
    });

    it('pre-seeds prebooked court players into slot.preseededPlayers when --pre-allocate-slots is enabled and court options are provided', async () => {
      const origCheckAvail = scvcc.checkCourtAvailability;
      const origGetBookings = scvcc.getCourtBookings;
      const origIsBookingEnabled = groupsConfig.isCourtBookingEnabled;
      try {
        groupsConfig.isCourtBookingEnabled = () => true;
        scvcc.checkCourtAvailability = async ({ time }) => ({
          slots: [{
            courts: [
              {
                court: time.toLowerCase().includes('8am') ? 'Court 2' : 'Court 3',
                status: 'prebooked',
                prebookedBy: time.toLowerCase().includes('8am') ? 'Conrad Rodricks' : 'Vijay Parthasarathy',
                prebookedFullName: time.toLowerCase().includes('8am') ? 'Conrad Rodricks' : 'Vijay Parthasarathy',
                durationMins: 90
              }
            ]
          }]
        });
        scvcc.getCourtBookings = async () => ({ bookings: [] });

        const activePolls = new Map();
        const context = {
          activePolls,
          messageStore: new Map(),
          latestPollIdByChat: new Map(),
          persistPolls: () => {}
        };
        const mockSock = {
          sendMessage: async (jid, content) => ({
            key: { remoteJid: jid, id: 'multi_poll_courts', fromMe: true },
            message: {}
          })
        };

        const res = await createMatchPoll(
          mockSock,
          '120363403838804497@g.us',
          4,
          'Saturday 8am, 9:30am',
          'Saturday',
          null,
          'Pramod',
          '11111@s.whatsapp.net',
          false,
          null,
          false,
          true,
          false,
          true, // checkCourts = true
          true, // includePrebookedSpots = true (--pre-allocate-slots)
          false,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          context,
          {}
        );

        assert.equal(res.err, null);
        const state = activePolls.get('multi_poll_courts');
        assert.ok(state);
        assert.ok(state.name.includes('✅ Court 2 (8 AM), Court 3 (9:30 AM)'), `Expected grouped booked courts in multi-time poll title: ${state.name}`);
        assert.equal(state.timeSlots[0].preseededPlayers.length, 1);
        assert.ok(state.timeSlots[0].preseededPlayers[0].defaultPlayer.toLowerCase().includes('conrad'));
        assert.equal(state.timeSlots[1].preseededPlayers.length, 1);
        assert.ok(state.timeSlots[1].preseededPlayers[0].defaultPlayer.toLowerCase().includes('vijay'));

        // Verify resolveMultiTimePollRoster includes preseededPlayers in the slot roster
        const rosters = resolveMultiTimePollRoster(state, []);
        assert.equal(rosters[0].players.length, 1);
        assert.ok(rosters[0].players[0].toLowerCase().includes('conrad'));
        assert.equal(rosters[1].players.length, 1);
        assert.ok(rosters[1].players[0].toLowerCase().includes('vijay'));
      } finally {
        scvcc.checkCourtAvailability = origCheckAvail;
        scvcc.getCourtBookings = origGetBookings;
        groupsConfig.isCourtBookingEnabled = origIsBookingEnabled;
      }
    });

    it('groups booked, available, tentative courts and closed slots by icon in multi-time poll titles', async () => {
      const origCheckAvail = scvcc.checkCourtAvailability;
      const origGetBookings = scvcc.getCourtBookings;
      const origIsBookingEnabled = groupsConfig.isCourtBookingEnabled;
      const origGetGroupConfig = groupsConfig.getGroupConfig;
      try {
        groupsConfig.isCourtBookingEnabled = () => true;
        groupsConfig.getGroupConfig = () => ({
          courtBookingEnabled: true,
          tentativeBookingTitles: ['Clinic'],
          clubClosedTitles: ['Club Closed']
        });
        scvcc.checkCourtAvailability = async ({ time }) => {
          const lower = time.toLowerCase();
          if (lower.includes('4pm')) {
            return { clubClosed: true, clubClosedTitle: 'Club Closed - Maintenance', slots: [{ courts: [] }] };
          }
          if (lower.includes('8am')) {
            return {
              slots: [{
                courts: [
                  { court: 'Court 2', status: 'prebooked', prebookedBy: 'Conrad Rodricks', prebookedFullName: 'Conrad Rodricks', durationMins: 90 },
                  { court: 'Court 1', status: 'available', availableMinutes: 90 }
                ]
              }]
            };
          }
          return {
            slots: [{
              courts: [
                { court: 'Court 3', status: 'available', availableMinutes: 90 },
                { court: 'Court 5', status: 'tentative', tentativeTitle: 'Tennis Clinic', durationMins: 90 }
              ]
            }]
          };
        };
        scvcc.getCourtBookings = async () => ({ bookings: [] });

        const activePolls = new Map();
        const context = {
          activePolls,
          messageStore: new Map(),
          latestPollIdByChat: new Map(),
          persistPolls: () => {}
        };
        const mockSock = {
          sendMessage: async (jid) => ({ key: { remoteJid: jid, id: 'multi_poll_icons', fromMe: true }, message: {} })
        };

        const res = await createMatchPoll(
          mockSock,
          '120363403838804497@g.us',
          8,
          'Saturday 8am, 9:30am, 4pm',
          'Saturday',
          null,
          'Pramod',
          '11111@s.whatsapp.net',
          false,
          null,
          false,
          true,
          false,
          true,
          false,
          false,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          context,
          {}
        );

        assert.equal(res.err, null);
        const state = activePolls.get('multi_poll_icons');
        assert.ok(state.name.includes('✅ Court 2 (8 AM)'));
        assert.ok(state.name.includes('🟢 Court 1 (8 AM), Court 3 (9:30 AM)'));
        assert.ok(state.name.includes('⏳ Court 5 (9:30 AM)'));
        assert.ok(state.name.includes('🚫 Club Closed: 4 PM (Maintenance)'));
      } finally {
        scvcc.checkCourtAvailability = origCheckAvail;
        scvcc.getCourtBookings = origGetBookings;
        groupsConfig.isCourtBookingEnabled = origIsBookingEnabled;
        groupsConfig.getGroupConfig = origGetGroupConfig;
      }
    });
  });

  describe('resolveMultiTimePollRoster & session modes', () => {
    it('supports independent mode (default) and single_session mode deduplication', () => {
      namesStore.setName('p1@s.whatsapp.net', 'Alice');
      namesStore.setName('p2@s.whatsapp.net', 'Bob');
      namesStore.setName('p3@s.whatsapp.net', 'Charlie');
      namesStore.setName('p4@s.whatsapp.net', 'Dave');
      namesStore.setName('p5@s.whatsapp.net', 'Eve');

      const baseSlots = () => [
        {
          label: '8:00am',
          optionLabel: '8:00am (4 spots)',
          size: 4,
          slotLimit: 4,
          status: 'active',
          preseededPlayers: []
        },
        {
          label: '9:30am',
          optionLabel: '9:30am (4 spots)',
          size: 4,
          slotLimit: 4,
          status: 'active',
          preseededPlayers: []
        }
      ];

      const aggregated = [
        {
          name: '8:00am (4 spots)',
          voters: ['p1@s.whatsapp.net', 'p2@s.whatsapp.net', 'p3@s.whatsapp.net', 'p4@s.whatsapp.net', 'p5@s.whatsapp.net']
        },
        {
          name: '9:30am (4 spots)',
          voters: ['p1@s.whatsapp.net', 'p2@s.whatsapp.net', 'p5@s.whatsapp.net']
        },
        {
          name: "No / Can't play",
          voters: []
        }
      ];

      // 1. Default (independent) mode: Alice & Bob are in BOTH 8:00am and 9:30am; Eve is excess (5th) in 8:00am and active in 9:30am
      const pollDefault = {
        type: 'multi_time',
        timeSlots: baseSlots(),
        voteBuffer: new Map()
      };
      const rDefault = resolveMultiTimePollRoster(pollDefault, aggregated);
      assert.deepEqual(rDefault[0].players, ['Alice', 'Bob', 'Charlie', 'Dave']);
      assert.deepEqual(rDefault[0].excessPlayers, ['Eve']);
      assert.equal(rDefault[0].isAllFilled, true);
      assert.deepEqual(rDefault[1].players, ['Alice', 'Bob', 'Eve']);
      assert.deepEqual(rDefault[1].skippedForOtherSession, []);

      // 2. Explicit single-session mode: same deduplication
      const pollSingleSession = {
        type: 'multi_time',
        multiSessionMode: 'single_session',
        timeSlots: baseSlots(),
        voteBuffer: new Map()
      };
      const rSingle = resolveMultiTimePollRoster(pollSingleSession, aggregated);
      assert.deepEqual(rSingle[0].players, ['Alice', 'Bob', 'Charlie', 'Dave']);
      assert.deepEqual(rSingle[1].players, ['Eve']);
      assert.deepEqual(rSingle[1].skippedForOtherSession, ['Alice', 'Bob']);

      // 3. Independent mode: Alice & Bob are in BOTH 8:00am and 9:30am; Eve is excess (5th) in 8:00am and active in 9:30am
      const pollIndependent = {
        type: 'multi_time',
        multiSessionMode: 'independent',
        timeSlots: baseSlots(),
        voteBuffer: new Map()
      };
      const rInd = resolveMultiTimePollRoster(pollIndependent, aggregated);
      assert.deepEqual(rInd[0].players, ['Alice', 'Bob', 'Charlie', 'Dave']);
      assert.deepEqual(rInd[0].excessPlayers, ['Eve']);
      assert.equal(rInd[0].isAllFilled, true);
      assert.deepEqual(rInd[1].players, ['Alice', 'Bob', 'Eve']);
    });
  });

  describe('Lineup generation modes, !setslots, and !pollstatus for multi-time polls', () => {
    it('auto-generates matchups for a filled slot in filled mode and warns excess voters', async () => {
      namesStore.setName('u1@s.whatsapp.net', 'Alice');
      namesStore.setName('u2@s.whatsapp.net', 'Bob');
      namesStore.setName('u3@s.whatsapp.net', 'Charlie');
      namesStore.setName('u4@s.whatsapp.net', 'Dave');
      namesStore.setName('u5@s.whatsapp.net', 'Eve');

      const sentTexts = [];
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          if (content.text || content.caption) sentTexts.push(content.text || content.caption);
          return {
            key: { remoteJid: jid, id: 'mt_poll_vote_1', fromMe: true },
            message: {
              pollCreationMessage: {
                name: '🎾 Saturday (Vote for time(s))',
                options: [
                  { optionName: '8 AM (4 spots)' },
                  { optionName: '9:30 AM' },
                  { optionName: "No / Can't play" }
                ],
                selectableOptionsCount: 0
              }
            }
          };
        }
      };

      const activePolls = new Map();
      const messageStore = new Map();
      const latestPollIdByChat = new Map();
      const context = {
        activePolls,
        messageStore,
        latestPollIdByChat,
        persistPolls: () => {}
      };

      await createMatchPoll(
        mockSock,
        '120363403838804497@g.us',
        null,
        'Saturday 8am(4), 9:30am(unlimited)',
        'Saturday',
        null,
        'Pramod',
        '11111@s.whatsapp.net',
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
        context,
        { lineupGeneration: 'filled', multiSessionMode: 'independent' }
      );

      const pollState = activePolls.get('mt_poll_vote_1');
      assert.ok(pollState);

      const opt8amHash = hashOptionName('8 AM (4 spots)');
      const opt930Hash = hashOptionName('9:30 AM');

      // 5 players vote for 8:00am (4 spots), and 2 players also vote for 9:30am
      const updates = [
        { pollUpdateMessageKey: { participant: 'u1@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash, opt930Hash] }, senderTimestampMs: 1000 },
        { pollUpdateMessageKey: { participant: 'u2@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash, opt930Hash] }, senderTimestampMs: 2000 },
        { pollUpdateMessageKey: { participant: 'u3@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 3000 },
        { pollUpdateMessageKey: { participant: 'u4@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 4000 },
        { pollUpdateMessageKey: { participant: 'u5@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 5000 }
      ];

      await processPollVoteEvent(
        mockSock,
        { remoteJid: '120363403838804497@g.us', id: 'mt_poll_vote_1' },
        updates,
        context
      );

      // Should have sent an excess warning for Eve on 8:00am AND generated matchups for 8:00am
      assert.ok(sentTexts.some((t) => t.includes('already full') && t.includes('8 AM')));
      assert.ok(sentTexts.some((t) => t.includes('8 AM') && /Matchups|Set 1/i.test(t)));
      assert.equal(pollState.timeSlots[0].status, 'resolved');
      assert.equal(pollState.timeSlots[1].status, 'active');

      // Test pollStatusText output
      const statusOut = pollStatusText('120363403838804497@g.us', {}, context);
      assert.ok(statusOut.includes('Multi-Time Poll'));
      assert.ok(statusOut.includes('*8 AM* [resolved] (4/4)'));
      assert.ok(statusOut.includes('Waitlist/Excess (1): Eve'));
      assert.ok(statusOut.includes('*9:30 AM* [active] (2 (unlimited))'));

      // Test !setslots on the 9:30am slot
      const setSlotsOut = await handleSetPollSlots(
        mockSock,
        '120363403838804497@g.us',
        'Pramod',
        '11111@s.whatsapp.net',
        '9:30 AM',
        '4',
        context
      );
      assert.ok(setSlotsOut.includes('Updated slot limit (4 spots)'));
      assert.equal(pollState.timeSlots[1].slotLimit, 4);
    });

    it('generates lineups at leadTime deadline for unlimited slots or fallback mode in checkPendingLineupGenerations', async () => {
      namesStore.setName('u1@s.whatsapp.net', 'Alice');
      namesStore.setName('u2@s.whatsapp.net', 'Bob');
      namesStore.setName('u3@s.whatsapp.net', 'Charlie');
      namesStore.setName('u4@s.whatsapp.net', 'Dave');

      const sentTexts = [];
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          if (content.text || content.caption) sentTexts.push(content.text || content.caption);
          return {
            key: { remoteJid: jid, id: 'mt_poll_deadline', fromMe: true },
            message: {
              pollCreationMessage: {
                name: '🎾 Saturday (Vote for time(s))',
                options: [
                  { optionName: '8 AM' },
                  { optionName: '9:30 AM' },
                  { optionName: "No / Can't play" }
                ],
                selectableOptionsCount: 0
              }
            }
          };
        }
      };

      const activePolls = new Map();
      const messageStore = new Map();
      const context = {
        activePolls,
        messageStore,
        latestPollIdByChat: new Map(),
        persistPolls: () => {}
      };

      await createMatchPoll(
        mockSock,
        '120363403838804497@g.us',
        null,
        'Saturday 8am, 9:30am',
        'Saturday',
        null,
        'Pramod',
        '11111@s.whatsapp.net',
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
        context,
        { lineupGeneration: 'filled', lineupLeadTime: 30 }
      );

      const pollState = activePolls.get('mt_poll_deadline');
      const opt8amHash = hashOptionName('8 AM');
      await processPollVoteEvent(
        mockSock,
        { remoteJid: '120363403838804497@g.us', id: 'mt_poll_deadline' },
        [
          { pollUpdateMessageKey: { participant: 'u1@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 1000 },
          { pollUpdateMessageKey: { participant: 'u2@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 2000 },
          { pollUpdateMessageKey: { participant: 'u3@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 3000 },
          { pollUpdateMessageKey: { participant: 'u4@s.whatsapp.net' }, vote: { selectedOptions: [opt8amHash] }, senderTimestampMs: 4000 }
        ],
        context
      );

      // Unlimited slot does not auto-generate immediately on 4th vote (since more players may vote)
      assert.equal(pollState.timeSlots[0].status, 'active');

      // Advance clock to 20 mins before 8:00am slot playAt (inside 30m lead time)
      const slot0PlayAtMs = new Date(pollState.timeSlots[0].playAt).getTime();
      const resIds = await checkPendingLineupGenerations(mockSock, context, slot0PlayAtMs - 20 * 60 * 1000);
      assert.ok(resIds.includes('mt_poll_deadline'));
      assert.equal(pollState.timeSlots[0].status, 'resolved');
      assert.ok(sentTexts.some((t) => t.includes('8 AM') && /Matchups|Set 1/i.test(t)));
    });

    it('posts manual lineup infographic at slot lead time for manual/fallback modes (even with reminders=false) and skips none mode', async () => {
      const sentPayloads = [];
      let msgSeq = 0;
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          msgSeq += 1;
          sentPayloads.push({ jid, content });
          return { key: { remoteJid: jid, id: `mt_manual_${msgSeq}`, fromMe: true }, message: {} };
        }
      };

      const activePolls = new Map();
      const context = {
        activePolls,
        messageStore: new Map(),
        latestPollIdByChat: new Map(),
        persistPolls: () => {}
      };

      const parsed = parsePollCreationText('!poll Saturday 8am, 9:30am');
      await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsed.size, parsed.when, parsed.dayWord, parsed.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context,
        { timeSlots: parsed.timeSlots, lineupGeneration: 'manual', lineupLeadTime: 30 }
      );
      const manualPollId = [...activePolls.keys()][0];
      const manualPoll = activePolls.get(manualPollId);
      assert.equal(manualPoll.reminders, false);
      manualPoll.timeSlots[0].status = 'resolved';
      manualPoll.timeSlots[0].manualLineupPosted = true;
      manualPoll.timeSlots[0].lastSchedule = {
        type: 'doubles',
        players: ['Alice', 'Bob', 'Charlie', 'Dave'],
        sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
      };

      // Fallback mode with manual lineup posted on slot 0
      await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsed.size, parsed.when, parsed.dayWord, parsed.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context,
        { timeSlots: parsed.timeSlots, lineupGeneration: 'fallback', lineupLeadTime: 30 }
      );
      const fallbackPollId = [...activePolls.keys()][1];
      const fallbackPoll = activePolls.get(fallbackPollId);
      fallbackPoll.timeSlots[0].status = 'resolved';
      fallbackPoll.timeSlots[0].manualLineupPosted = true;
      fallbackPoll.timeSlots[0].lastSchedule = {
        type: 'doubles',
        players: ['Eve', 'Frank', 'Grace', 'Henry'],
        sets: [{ set: 1, courts: [{ court: 1, teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Henry'] }] }]
      };

      // None mode with filled/manual data should never post or generate at lead time
      await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsed.size, parsed.when, parsed.dayWord, parsed.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context,
        { timeSlots: parsed.timeSlots, lineupGeneration: 'none', lineupLeadTime: 30 }
      );
      const nonePollId = [...activePolls.keys()][2];
      const nonePoll = activePolls.get(nonePollId);
      nonePoll.timeSlots[0].status = 'filled';
      nonePoll.timeSlots[0].manualLineupPosted = true;
      nonePoll.timeSlots[0].lastSchedule = {
        type: 'singles',
        players: ['Alice', 'Bob'],
        sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice'], teamB: ['Bob'] }] }]
      };

      // Filled mode on limited slot already posted when filled — should NOT post anything extra at lead time
      await createMatchPoll(
        mockSock, '120363403838804497@g.us', 4, parsed.when, parsed.dayWord, parsed.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context,
        { timeSlots: parsed.timeSlots.map((s) => ({ ...s, size: 4 })), lineupGeneration: 'filled', lineupLeadTime: 30 }
      );
      const filledPollId = [...activePolls.keys()][3];
      const filledPoll = activePolls.get(filledPollId);
      assert.equal(filledPoll.reminders, false);
      filledPoll.timeSlots[0].status = 'resolved';
      filledPoll.timeSlots[0].lastSchedule = {
        type: 'doubles',
        players: ['Ivy', 'Jack', 'Kate', 'Leo'],
        sets: [{ set: 1, courts: [{ court: 1, teamA: ['Ivy', 'Jack'], teamB: ['Kate', 'Leo'] }] }]
      };

      sentPayloads.length = 0;
      const slot0PlayAtMs = new Date(manualPoll.timeSlots[0].playAt).getTime();
      const sweepIds = await checkPendingLineupGenerations(mockSock, context, slot0PlayAtMs - 15 * 60 * 1000);

      assert.ok(sweepIds.includes(manualPollId));
      assert.ok(sweepIds.includes(fallbackPollId));
      assert.equal(sweepIds.includes(filledPollId), false);
      assert.equal(sweepIds.includes(nonePollId), false);
      const imgPayloads = sentPayloads.filter((s) => Buffer.isBuffer(s.content?.image));
      const pinPayloads = sentPayloads.filter((s) => s.content?.pin && s.content?.type === 1);
      assert.equal(imgPayloads.length, 2);
      assert.equal(pinPayloads.length, 2);
      for (const item of imgPayloads) {
        assert.ok(Buffer.isBuffer(item.content.image), 'Multi-time manual/fallback infographic should be PNG');
        assert.match(item.content.caption, /Match Reminder!/i);
        assert.match(item.content.caption, /Ball Duty/i);
      }
      assert.equal(manualPoll.timeSlots[0].lineupReminderSent, true);
      assert.equal(fallbackPoll.timeSlots[0].lineupReminderSent, true);
      assert.equal(filledPoll.timeSlots[0].lineupReminderSent, false);
      assert.equal(nonePoll.timeSlots[0].lineupReminderSent, false);

      // Clean up pair-history / player-activity test file if written
      const fs = require('fs');
      const path = require('path');
      const { DATA_DIR } = require('../lib/paths');
      for (const sub of ['pair-history', 'player-activity']) {
        const fp = path.join(DATA_DIR, sub, '120363403838804497@g.us.json');
        try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
      }
    });
  });

  describe('Recurring Multi-Time Polls', () => {
    it('schedules, formats, simulates, and posts a multi-time recurring poll', async () => {
      const parsed = parseRecurringPollText('!recurringpoll Saturday 8am(4), 9:30am(8) post at Friday 6pm --single-session');
      assert.ok(parsed);
      assert.equal(parsed.action, 'create');
      assert.ok(Array.isArray(parsed.timeSlots));
      assert.equal(parsed.timeSlots.length, 2);
      assert.equal(parsed.timeSlots[0].size, 4);
      assert.equal(parsed.timeSlots[1].size, 8);
      assert.equal(parsed.multiSessionMode, 'single_session');

      const recurringPolls = new Map();
      const cardMsg = await scheduleRecurringPoll({
        recurringPolls,
        persistPolls: () => {},
        targetChatId: '120363403838804497@g.us',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net',
        params: parsed
      });

      assert.ok(cardMsg.includes('Multi-time (2 time slots'));
      assert.ok(cardMsg.includes('1 session/player'));
      const sched = [...recurringPolls.values()][0];
      assert.ok(sched);
      assert.equal(sched.isMultiTime, true);
      assert.equal(sched.timeSlots.length, 2);

      // Simulate the recurring multi-time poll
      const simOut = await simulateRecurringPoll({
        sock: null,
        recurringPolls,
        scheduleId: sched.id,
        chatId: '120363403838804497@g.us',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net'
      });
      assert.ok(simOut.includes('Multi-time (2 time options'));
    });

    it('parses "at <postTime>", relative "at 1 day before at 6pm", and --post-time without polluting timeSlots', () => {
      const p1 = parseRecurringPollText('!recurringpoll 4 8am, 9:30am, 4pm on weekends at 1 day before at 6pm');
      assert.equal(p1.size, 4);
      assert.equal(p1.days, 'weekends');
      assert.equal(p1.postTime, '1 day before at 6pm');
      assert.equal(p1.timeSlots.length, 3);
      assert.deepEqual(p1.timeSlots.map((s) => s.timeWord), ['8am', '9:30am', '4pm']);

      const p2 = parseRecurringPollText('!recurringpoll 8am(4), 9:30am(8) on saturday at 8am --single-vote');
      assert.equal(p2.days, 'sat');
      assert.equal(p2.postTime, '8am');
      assert.equal(p2.multiVote, false);
      assert.equal(p2.timeSlots.length, 2);
      assert.deepEqual(p2.timeSlots.map((s) => s.size), [4, 8]);

      const p3 = parseRecurringPollText('!recurringpoll 4 8:30am+, 7pm+ on weekends at 1 day before at 6pm');
      assert.equal(p3.postTime, '1 day before at 6pm');
      assert.equal(p3.timeSlots.length, 2);
      assert.deepEqual(p3.timeSlots.map((s) => s.timeDisplay), ['8:30 AM+', '7 PM+']);

      const p4 = parseRecurringPollText('!recurringpoll 4 8am, 9:30am, 4pm on weekdays --post-time="7am"');
      assert.equal(p4.postTime, '7am');
      assert.equal(p4.days, 'weekdays');
      assert.equal(p4.timeSlots.length, 3);

      const p5 = parseRecurringPollText('!recurringpoll 4 8am, 9:30am, 4pm on weekends');
      assert.equal(p5.postTime, null);
      assert.equal(p5.multiSessionMode, 'independent');
      assert.equal(p5.timeSlots.length, 3);

      const pMod = parseRecurringPollText('!modifyrecurringpoll rec_1 8am, 9:30am');
      assert.equal(pMod.action, 'modify');
      assert.equal(pMod.updates.multiVote, undefined);
      assert.equal(pMod.updates.multiSessionMode, undefined);
    });

    it('formats relative today/tomorrow multi-day recurring slots using actual weekday names (e.g. Wed, Thu / Sat, Sun)', async () => {
      const origCheckAvail = scvcc.checkCourtAvailability;
      const origGetBookings = scvcc.getCourtBookings;
      scvcc.checkCourtAvailability = async () => null;
      scvcc.getCourtBookings = async () => ({ bookings: [] });
      try {
      const parsed = parseRecurringPollText(
        '!recurringpoll today 4pm 4:30pm 7pm+ tomorrow 6:30am 8:30am+ every day at 10am --pin --no-reminders'
      );
      assert.equal(parsed.postTime, '10am');
      assert.equal(parsed.days, 'everyday');
      assert.equal(parsed.timeSlots.length, 5);

      const recurringPolls = new Map();
      await scheduleRecurringPoll({
        recurringPolls,
        persistPolls: () => {},
        targetChatId: '120363403838804497@g.us',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net',
        params: parsed
      });
      const sched = [...recurringPolls.values()][0];
      const sent = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sent.push(content);
          return {
            key: { remoteJid: jid, id: `sim_wd_${sent.length}`, fromMe: true },
            message: {
              pollCreationMessage: {
                name: content.poll.name,
                options: content.poll.values.map((v) => ({ optionName: v })),
                selectableOptionsCount: content.poll.selectableCount
              }
            }
          };
        }
      };

      await simulateRecurringPoll({
        sock: mockSock,
        recurringPolls,
        scheduleId: sched.id,
        chatId: '120363403838804497@g.us',
        targetDayOrDate: 'Saturday',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net'
      });

      assert.equal(sent.length, 1);
      assert.equal(sent[0].poll.name, '🎾 [Simulation] Sat / Sun (Vote for time(s))');
      assert.deepEqual(sent[0].poll.values, [
        'Sat 4 PM',
        'Sat 4:30 PM',
        'Sat 7 PM+',
        'Sun 6:30 AM',
        'Sun 8:30 AM+',
        "No / Can't play"
      ]);
      } finally {
        scvcc.checkCourtAvailability = origCheckAvail;
        scvcc.getCourtBookings = origGetBookings;
      }
    });

    it('aborts without saving phantom sim_multi_ poll if live sock.sendMessage throws', async () => {
      let persisted = false;
      const activePolls = new Map();
      const latestPollIdByChat = new Map();
      const messageStore = new Map();
      const failingSock = {
        sendMessage: async () => {
          throw new Error('Connection Closed');
        }
      };

      const res = await createMatchPoll(
        failingSock,
        '120363403838804497@g.us',
        null,
        'Saturday 8am(4), 9:30am(8)',
        'Saturday',
        null,
        'Pramod',
        '11111@s.whatsapp.net',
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
        { activePolls, latestPollIdByChat, messageStore, persistPolls: () => { persisted = true; } }
      );

      assert.equal(res.sendFailed, true);
      assert.match(res.err, /Connection Closed/);
      assert.equal(activePolls.size, 0);
      assert.equal(latestPollIdByChat.size, 0);
      assert.equal(messageStore.size, 0);
      assert.equal(persisted, false);
    });
  });

  describe('Trailing "+" ("or later") Multi-Time Slots', () => {
    it('parses + in string and array specs with and without per-slot capacities', () => {
      const s1 = parseMultiTimeSlots('Saturday 8:30am+, 7pm+', 'Saturday', null);
      assert.ok(Array.isArray(s1));
      assert.equal(s1.length, 2);
      assert.equal(s1[0].timeWord, '8:30am');
      assert.equal(s1[0].timeDisplay, '8:30 AM+');
      assert.equal(s1[0].orLater, true);
      assert.equal(s1[0].size, null);
      assert.equal(s1[1].timeWord, '7pm');
      assert.equal(s1[1].timeDisplay, '7 PM+');
      assert.equal(s1[1].orLater, true);

      const s2 = parseMultiTimeSlots('8:30am+(4), 7pm+(8), 9:30pm', null, null);
      assert.equal(s2.length, 3);
      assert.equal(s2[0].timeWord, '8:30am');
      assert.equal(s2[0].timeDisplay, '8:30 AM+');
      assert.equal(s2[0].orLater, true);
      assert.equal(s2[0].size, 4);
      assert.equal(s2[1].timeWord, '7pm');
      assert.equal(s2[1].timeDisplay, '7 PM+');
      assert.equal(s2[1].orLater, true);
      assert.equal(s2[1].size, 8);
      assert.equal(s2[2].timeWord, '9:30pm');
      assert.equal(s2[2].timeDisplay, '9:30 PM');
      assert.equal(s2[2].orLater, false);

      const s3 = parseMultiTimeSlots('Sat 8:30am+:4, 19:00+ (unlimited)', null, null);
      assert.equal(s3.length, 2);
      assert.equal(s3[0].timeWord, '8:30am');
      assert.equal(s3[0].timeDisplay, '8:30 AM+');
      assert.equal(s3[0].orLater, true);
      assert.equal(s3[0].size, 4);
      assert.equal(s3[1].timeWord, '7pm');
      assert.equal(s3[1].timeDisplay, '7 PM+');
      assert.equal(s3[1].orLater, true);
      assert.equal(s3[1].size, null);

      const s4 = parseMultiTimeSlots([
        { time: '8:30am+', size: 4 },
        { time: '7pm', orLater: true, size: 8 }
      ]);
      assert.equal(s4.length, 2);
      assert.equal(s4[0].timeWord, '8:30am');
      assert.equal(s4[0].timeDisplay, '8:30 AM+');
      assert.equal(s4[0].orLater, true);
      assert.equal(s4[1].timeWord, '7pm');
      assert.equal(s4[1].timeDisplay, '7 PM+');
      assert.equal(s4[1].orLater, true);
    });

    it('parses !poll commands with + without leaking per-slot sizes or breaking postTime', () => {
      const parsed1 = parsePollCreationText('!poll Saturday 8:30am+(4), 7pm+(8)');
      assert.ok(parsed1);
      assert.equal(parsed1.size, null);
      assert.equal(parsed1.timeSlots.length, 2);
      assert.equal(parsed1.timeSlots[0].timeDisplay, '8:30 AM+');
      assert.equal(parsed1.timeSlots[0].orLater, true);
      assert.equal(parsed1.timeSlots[0].size, 4);
      assert.equal(parsed1.timeSlots[1].timeDisplay, '7 PM+');
      assert.equal(parsed1.timeSlots[1].orLater, true);
      assert.equal(parsed1.timeSlots[1].size, 8);

      const parsed2 = parsePollCreationText('!poll 4 Saturday 8:30am+, 7pm+ at 8am');
      assert.ok(parsed2);
      assert.equal(parsed2.size, 4);
      assert.equal(parsed2.postTime, '8am');
      assert.equal(parsed2.timeSlots.length, 2);
      assert.equal(parsed2.timeSlots[0].timeDisplay, '8:30 AM+');
      assert.equal(parsed2.timeSlots[1].timeDisplay, '7 PM+');
    });

    it('renders + labels, uses clean SCVCC queryTime, and supports matchups, setslots, releasecourt, and modifyPollInstance', async () => {
      namesStore.setName('p1@s.whatsapp.net', 'Alice');
      namesStore.setName('p2@s.whatsapp.net', 'Bob');
      namesStore.setName('p3@s.whatsapp.net', 'Charlie');
      namesStore.setName('p4@s.whatsapp.net', 'Dave');

      const origCheck = scvcc.checkCourtAvailability;
      const origBookings = scvcc.getCourtBookings;
      const origBook = scvcc.bookCourt;
      const queriedTimes = [];
      scvcc.checkCourtAvailability = async (opts) => {
        queriedTimes.push(opts.time);
        return { slots: [{ time: opts.time, courts: [{ court: 'Court 1', status: 'available', availableMinutes: 90 }] }] };
      };
      scvcc.getCourtBookings = async () => ({ bookings: [] });
      scvcc.bookCourt = async () => ({ success: false, error: 'mocked_in_test' });

      try {
        const parsed = parsePollCreationText('!poll Saturday 8:30am+(4), 7pm+(4) --courts-strategy=lookup');
        const sentPayloads = [];
        let pollSeq = 0;
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          groupMetadata: async (jid) => ({
            id: jid,
            subject: 'Test Tennis Group',
            participants: [{ id: '11111@s.whatsapp.net', admin: 'admin' }]
          }),
          sendMessage: async (jid, content) => {
            sentPayloads.push(content);
            if (content.poll) {
              pollSeq++;
              return {
                key: { remoteJid: jid, id: `plus_poll_${pollSeq}`, fromMe: true },
                message: {
                  pollCreationMessage: {
                    name: content.poll.name,
                    options: content.poll.values.map((v) => ({ optionName: v })),
                    selectableOptionsCount: content.poll.selectableCount
                  }
                }
              };
            }
            return { key: { remoteJid: jid, id: `msg_${Date.now()}` } };
          }
        };

        const activePolls = new Map();
        const messageStore = new Map();
        const latestPollIdByChat = new Map();
        const context = {
          activePolls,
          recurringPolls: new Map(),
          messageStore,
          latestPollIdByChat,
          persistPolls: () => {}
        };

        const res = await createMatchPoll(
          mockSock,
          '120363403838804497@g.us',
          parsed.size,
          parsed.when,
          parsed.dayWord,
          parsed.timeWord,
          'Pramod',
          '11111@s.whatsapp.net',
          true,
          null,
          false,
          true,
          false,
          true,
          false,
          false,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          context,
          { timeSlots: parsed.timeSlots, courtsStrategy: 'lookup', lineupGeneration: 'none' }
        );

        assert.ok(!res.err, res.err);
        assert.ok(queriedTimes.includes('8:30am'));
        assert.ok(queriedTimes.includes('7pm'));
        assert.ok(queriedTimes.every((t) => !String(t).includes('+')));

        const createdPollPayload = sentPayloads.find((p) => p.poll).poll;
        assert.deepEqual(createdPollPayload.values, ['8:30 AM+ (4 spots)', '7 PM+ (4 spots)', "No / Can't play"]);

        const state = activePolls.get('plus_poll_1');
        assert.equal(state.timeSlots[0].timeWord, '8:30am');
        assert.equal(state.timeSlots[0].queryTime, '8:30am');
        assert.equal(state.timeSlots[0].timeDisplay, '8:30 AM+');
        assert.equal(state.timeSlots[0].orLater, true);

        const statusMsg = pollStatusText('120363403838804497@g.us', {}, context);
        assert.ok(statusMsg.includes('8:30 AM+'));
        assert.ok(statusMsg.includes('7 PM+'));

        // Vote all 4 players into 8:30 AM+ (4 spots)
        const optPlusHash = hashOptionName('8:30 AM+ (4 spots)');
        await processPollVoteEvent(
          mockSock,
          { remoteJid: '120363403838804497@g.us', id: 'plus_poll_1' },
          ['p1@s.whatsapp.net', 'p2@s.whatsapp.net', 'p3@s.whatsapp.net', 'p4@s.whatsapp.net'].map((voter, idx) => ({
            pollUpdateMessageKey: { participant: voter },
            vote: { selectedOptions: [optPlusHash] },
            senderTimestampMs: 1000 + idx * 1000
          })),
          context
        );

        // !setslots targeting 8:30am+
        const setSlotsReply = await handleSetPollSlots(
          mockSock,
          '120363403838804497@g.us',
          'Pramod',
          '11111@s.whatsapp.net',
          '8:30am+',
          '8',
          context
        );
        assert.ok(setSlotsReply.includes('8:30 AM+'));
        assert.equal(state.timeSlots[0].size, 8);
        assert.equal(state.timeSlots[1].size, 4);

        // !matchups targeting 8:30am+
        const payloadCountBeforeMatchups = sentPayloads.length;
        const matchupsMsg = await generateMatchupsFromPoll(
          mockSock,
          '120363403838804497@g.us',
          null,
          '8:30am+',
          {},
          context
        );
        assert.equal(matchupsMsg, null);
        const sentMatchupTexts = sentPayloads.slice(payloadCountBeforeMatchups).map((p) => p.caption || p.text || '');
        assert.ok(sentMatchupTexts.some((t) => t.includes('8:30 AM+') && /Matchups|Set 1/i.test(t)));

        // Reset slot status for releasecourt + modifyPollInstance checks
        state.timeSlots[0].status = 'active';
        state.timeSlots[0].prebookedCourts = [{ court: 'Court 2', player: 'Alice' }];
        const relMsg = await handleReleasePollCourts(
          mockSock,
          '120363403838804497@g.us',
          'Pramod',
          '11111@s.whatsapp.net',
          '!releasecourt 8:30am+ 1',
          context
        );
        assert.ok(relMsg.includes('8:30 AM+'));
        assert.equal(state.timeSlots[0].prebookedCourts.length, 0);

        // handleModifyPollInstance preserves orLater & + on timeDisplay
        const modMsg = await handleModifyPollInstance(
          mockSock,
          '120363403838804497@g.us',
          'Pramod',
          '11111@s.whatsapp.net',
          'plus_poll_1',
          { title: 'Updated Plus Poll' },
          context
        );
        assert.ok(modMsg && modMsg.includes('Modified'), `Expected Modified message, got: ${modMsg}`);
        const latestPoll = sentPayloads.filter((p) => p.poll).pop().poll;
        assert.ok(latestPoll.values.some((v) => v.includes('8:30 AM+')));
        assert.ok(latestPoll.values.some((v) => v.includes('7 PM+')));
      } finally {
        scvcc.checkCourtAvailability = origCheck;
        scvcc.getCourtBookings = origBookings;
        scvcc.bookCourt = origBook;
      }
    });

    it('supports + in recurring multi-time polls', async () => {
      const parsed = parseRecurringPollText('!recurringpoll Saturday 8:30am+(4), 7pm+(8) post at Friday 6pm');
      assert.ok(parsed);
      assert.equal(parsed.action, 'create');
      assert.equal(parsed.timeSlots.length, 2);
      assert.equal(parsed.timeSlots[0].timeWord, '8:30am');
      assert.equal(parsed.timeSlots[0].timeDisplay, '8:30 AM+');
      assert.equal(parsed.timeSlots[0].orLater, true);
      assert.equal(parsed.timeSlots[0].size, 4);
      assert.equal(parsed.timeSlots[1].timeWord, '7pm');
      assert.equal(parsed.timeSlots[1].timeDisplay, '7 PM+');
      assert.equal(parsed.timeSlots[1].orLater, true);
      assert.equal(parsed.timeSlots[1].size, 8);

      const recurringPolls = new Map();
      const cardMsg = await scheduleRecurringPoll({
        recurringPolls,
        persistPolls: () => {},
        targetChatId: '120363403838804497@g.us',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net',
        params: parsed
      });
      assert.ok(cardMsg.includes('8:30 AM+'));
      assert.ok(cardMsg.includes('7 PM+'));
    });
  });

  describe('12-Slot Multi-Time Poll Option Limit', () => {
    it('omits "No / Can\'t play" when 12 time slots are specified (with unlimited per-slot capacity)', async () => {
      const sentPayloads = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentPayloads.push(content);
          return { key: { remoteJid: jid, id: 'multi_12_slots', fromMe: true }, message: {} };
        }
      };
      const activePolls = new Map();
      const messageStore = new Map();
      const context = {
        activePolls,
        messageStore,
        latestPollIdByChat: new Map(),
        persistPolls: () => {}
      };

      const parsed = parsePollCreationText(
        '!poll Saturday 8am, 9am, 10am, 11am, 12pm, 1pm, 2pm, 3pm, 4pm, 5pm, 6pm, 7pm'
      );
      assert.ok(parsed);
      assert.equal(parsed.size, null);
      assert.equal(parsed.timeSlots.length, 12);
      assert.ok(parsed.timeSlots.every((s) => s.size === null));

      const res = await createMatchPoll(
        mockSock,
        '120363403838804497@g.us',
        parsed.size,
        parsed.when,
        parsed.dayWord,
        parsed.timeWord,
        'Pramod',
        '11111@s.whatsapp.net',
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
        context,
        { timeSlots: parsed.timeSlots, lineupGeneration: 'none' }
      );

      assert.equal(res.err, null);
      assert.equal(res.isMultiTime, true);
      assert.equal(res.options.length, 12);
      assert.deepEqual(res.options, [
        '8 AM', '9 AM', '10 AM', '11 AM', '12 PM', '1 PM',
        '2 PM', '3 PM', '4 PM', '5 PM', '6 PM', '7 PM'
      ]);
      assert.ok(!res.options.includes("No / Can't play"));
      assert.equal(sentPayloads[0].poll.values.length, 12);

      const statusMsg = pollStatusText('120363403838804497@g.us', {}, context);
      assert.ok(statusMsg.includes('Multi-Time Poll (12 time slots)'));
      assert.ok(statusMsg.includes('0 (unlimited)'));
      assert.ok(!statusMsg.includes("No / Can't play"));
    });

    it('keeps "No / Can\'t play" for 11 time slots and rejects >12 time slots', async () => {
      const sentPayloads = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentPayloads.push(content);
          return { key: { remoteJid: jid, id: 'multi_11_slots', fromMe: true }, message: {} };
        }
      };
      const activePolls = new Map();
      const context = {
        activePolls,
        messageStore: new Map(),
        latestPollIdByChat: new Map(),
        persistPolls: () => {}
      };

      const parsed11 = parsePollCreationText(
        '!poll Saturday 8am, 9am, 10am, 11am, 12pm, 1pm, 2pm, 3pm, 4pm, 5pm, 6pm'
      );
      const res11 = await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsed11.size, parsed11.when, parsed11.dayWord, parsed11.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context, { timeSlots: parsed11.timeSlots }
      );
      assert.equal(res11.err, null);
      assert.equal(res11.options.length, 12);
      assert.equal(res11.options[11], "No / Can't play");
      const status11 = pollStatusText('120363403838804497@g.us', {}, context);
      assert.ok(status11.includes("No / Can't play"));

      const parsed13 = parsePollCreationText(
        '!poll Saturday 8am, 9am, 10am, 11am, 12pm, 1pm, 2pm, 3pm, 4pm, 5pm, 6pm, 7pm, 8pm'
      );
      assert.equal(parsed13.timeSlots.length, 13);
      const res13 = await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsed13.size, parsed13.when, parsed13.dayWord, parsed13.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context, { timeSlots: parsed13.timeSlots }
      );
      assert.ok(res13.err);
      assert.ok(res13.err.includes('12'));
      assert.equal(sentPayloads.length, 1);

      const recurringPolls = new Map();
      const rec12 = await scheduleRecurringPoll({
        recurringPolls,
        persistPolls: () => {},
        targetChatId: '120363403838804497@g.us',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net',
        params: parseRecurringPollText('!recurringpoll 8am, 9am, 10am, 11am, 12pm, 1pm, 2pm, 3pm, 4pm, 5pm, 6pm, 7pm post at 6am')
      });
      assert.ok(rec12.includes('Scheduled'));
      const rec13 = await scheduleRecurringPoll({
        recurringPolls,
        persistPolls: () => {},
        targetChatId: '120363403838804497@g.us',
        sender: 'Pramod',
        senderJid: '11111@s.whatsapp.net',
        params: parseRecurringPollText('!recurringpoll 8am, 9am, 10am, 11am, 12pm, 1pm, 2pm, 3pm, 4pm, 5pm, 6pm, 7pm, 8pm post at 6am')
      });
      assert.ok(rec13.includes('12'));
    });
  });

  describe('multi-time poll reminder defaults', () => {
    const fixedSanJoseParts = { year: 2026, month: 12, day: 14, hour: 10, minute: 0, weekday: 1 }; // Monday 10:00 AM PT

    it('defaults reminders to false for parsed and directly created multi-time polls, while keeping single-time at true and honoring explicit --reminders', async () => {
      const parsedMulti = parsePollCreationText('!poll Saturday 8am, 9:30am');
      assert.equal(parsedMulti.reminders, false);

      const parsedMultiExplicit = parsePollCreationText('!poll Saturday 8am, 9:30am --reminders');
      assert.equal(parsedMultiExplicit.reminders, true);

      const parsedSingle = parsePollCreationText('!poll 4 Saturday 8am');
      assert.equal(parsedSingle.reminders, true);

      const sentPayloads = [];
      let msgId = 0;
      const mockSock = {
        sendMessage: async (jid, content) => {
          msgId += 1;
          sentPayloads.push({ jid, content });
          return { key: { remoteJid: jid, id: `mt_rem_${msgId}`, fromMe: true }, message: {} };
        }
      };

      const activePolls = new Map();
      const context = {
        activePolls,
        messageStore: new Map(),
        latestPollIdByChat: new Map(),
        persistPolls: () => {},
        customSanJoseParts: fixedSanJoseParts
      };

      const multiRes = await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsedMulti.size, parsedMulti.when, parsedMulti.dayWord, parsedMulti.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context,
        { timeSlots: parsedMulti.timeSlots }
      );
      assert.equal(multiRes.err, null);
      assert.equal(multiRes.reminders, false);
      assert.equal(activePolls.get(multiRes.pollId).reminders, false);

      // Simulate time advancing — automated reminder check must skip multi-time poll with reminders: false
      const psMulti = activePolls.get(multiRes.pollId);
      const beforeCount = sentPayloads.length;
      await checkAndSendPollReminders(mockSock, {
        ...context,
        now: new Date(psMulti.playAt).getTime() - 2 * 3600000
      });
      assert.equal(sentPayloads.length, beforeCount);

      // Explicit reminders: true overrides default for multi-time poll
      const multiOnRes = await createMatchPoll(
        mockSock, '120363403838804497@g.us', parsedMultiExplicit.size, parsedMultiExplicit.when, parsedMultiExplicit.dayWord, parsedMultiExplicit.timeWord,
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context,
        { timeSlots: parsedMultiExplicit.timeSlots, reminders: true }
      );
      assert.equal(multiOnRes.err, null);
      assert.equal(multiOnRes.reminders, true);
      assert.equal(activePolls.get(multiOnRes.pollId).reminders, true);

      // Single-time poll still defaults to true when reminders is omitted
      const singleRes = await createMatchPoll(
        mockSock, '120363403838804497@g.us', 4, 'Saturday 8am', 'Saturday', '8am',
        'Pramod', '11111@s.whatsapp.net', false, null, false, true, false, false, false, false,
        null, null, null, null, null, null, null, context, {}
      );
      assert.equal(singleRes.err, null);
      assert.equal(singleRes.reminders, true);
      assert.equal(activePolls.get(singleRes.pollId).reminders, true);
    });

    it('defaults reminders to false for executePollTool (create_poll and simulate_poll) when multi-time unless reminders is true', async () => {
      let msgId = 0;
      const mockSock = {
        groupMetadata: async () => ({ participants: [{ id: '11111@s.whatsapp.net', admin: 'admin' }] }),
        sendMessage: async (jid) => {
          msgId += 1;
          return { key: { remoteJid: jid, id: `tool_rem_${msgId}`, fromMe: true }, message: {} };
        }
      };
      const activePolls = new Map();
      const context = {
        activePolls,
        messageStore: new Map(),
        latestPollIdByChat: new Map(),
        persistPolls: () => {},
        customSanJoseParts: fixedSanJoseParts
      };

      await executePollTool(
        mockSock, 'create_poll',
        { when: 'Saturday 8am, 9:30am', dayWord: 'Saturday' },
        'Pramod', '11111@s.whatsapp.net', '120363403838804497@g.us', {}, context
      );
      const createdMulti = activePolls.get('tool_rem_1');
      assert.equal(createdMulti.type, 'multi_time');
      assert.equal(createdMulti.reminders, false);

      await executePollTool(
        mockSock, 'create_poll',
        { when: 'Saturday 8am, 9:30am', dayWord: 'Saturday', reminders: true },
        'Pramod', '11111@s.whatsapp.net', '120363403838804497@g.us', {}, context
      );
      const createdMultiOn = activePolls.get('tool_rem_2');
      assert.equal(createdMultiOn.type, 'multi_time');
      assert.equal(createdMultiOn.reminders, true);

      await executePollTool(
        mockSock, 'create_poll',
        { size: 4, when: 'Saturday 8am', dayWord: 'Saturday', timeWord: '8am' },
        'Pramod', '11111@s.whatsapp.net', '120363403838804497@g.us', {}, context
      );
      const createdSingle = activePolls.get('tool_rem_3');
      assert.equal(createdSingle.reminders, true);

      const simMultiOut = await executePollTool(
        mockSock, 'simulate_poll',
        { when: 'Saturday 8am, 9:30am', dayWord: 'Saturday', courtsStrategy: 'none' },
        'Pramod', '11111@s.whatsapp.net', '120363403838804497@g.us', {}, context
      );
      assert.ok(simMultiOut.includes('Reminders:* Off'), simMultiOut);

      const simSingleOut = await executePollTool(
        mockSock, 'simulate_poll',
        { size: 4, when: 'Saturday 8am', dayWord: 'Saturday', timeWord: '8am', courtsStrategy: 'none' },
        'Pramod', '11111@s.whatsapp.net', '120363403838804497@g.us', {}, context
      );
      assert.ok(simSingleOut.includes('Reminders:* On'), simSingleOut);
    });
  });

  describe('Multi-time string normalization & reminder formatting/timing regression', () => {
    const fixedSanJoseParts = (d) => {
      const dt = d instanceof Date ? d : new Date(d || Date.now());
      const { getSanJoseParts } = require('../lib/pollTime');
      return getSanJoseParts(dt);
    };

    it('normalizes string-array timeSlots with compact times, strips duplicate title tennis emoji, and rejects unparseable slots', async () => {
      let msgId = 0;
      const sentPayloads = [];
      const mockSock = {
        groupMetadata: async () => ({ participants: [{ id: '11111@s.whatsapp.net', admin: 'admin' }] }),
        sendMessage: async (jid, content) => {
          msgId += 1;
          sentPayloads.push({ jid, content });
          return { key: { remoteJid: jid, id: `mt_norm_${msgId}`, fromMe: true }, message: {} };
        }
      };
      const activePolls = new Map();
      const context = {
        activePolls,
        messageStore: new Map(),
        latestPollIdByChat: new Map(),
        persistPolls: () => {},
        customSanJoseParts: fixedSanJoseParts
      };

      // 1. String-array timeSlots (e.g. from create_poll) with compact AM/PM times & pre-prefixed title
      const toolOut = await executePollTool(
        mockSock,
        'create_poll',
        {
          title: '🎾 Sat / Sun (Vote for time(s))',
          when: 'Sat',
          dayWord: 'Sat',
          courtsStrategy: 'none',
          timeSlots: [
            'Sat 3pm', '330pm', '4pm', '430pm', '5pm', '530pm',
            '6pm', '630pm', '7pm+', 'Sun 7am', 'Sun 730am', 'Sun 8am+'
          ]
        },
        'Pramod',
        '11111@s.whatsapp.net',
        '120363403838804497@g.us',
        {},
        context
      );
      assert.match(toolOut, /Poll created/i);
      const pollState = activePolls.get('mt_norm_1');
      assert.ok(pollState);
      assert.equal(pollState.type, 'multi_time');
      assert.equal(pollState.timeSlots.length, 12);
      assert.equal(pollState.timeSlots.every((s) => Boolean(s.label && s.label.trim())), true);
      assert.equal(pollState.timeSlots[0].label, 'Sat 3 PM');
      assert.equal(pollState.timeSlots[1].label, 'Sat 3:30 PM');
      assert.equal(pollState.timeSlots[10].label, 'Sun 7:30 AM');
      assert.equal(pollState.timeSlots[11].label, 'Sun 8 AM+');
      assert.equal(pollState.when.includes(', ,'), false);
      assert.equal((pollState.name.match(/🎾/gu) || []).length, 1);

      const slot0Parts = fixedSanJoseParts(new Date(pollState.timeSlots[0].playAt));
      assert.equal(slot0Parts.hour, 15);
      assert.equal(slot0Parts.minute, 0);

      // 2. Unparseable slots return an error instead of creating empty/"23:59" slots
      const invalidOut = await executePollTool(
        mockSock,
        'create_poll',
        {
          dayWord: 'Sat',
          courtsStrategy: 'none',
          timeSlots: ['Sat 3pm', { foo: 'bar' }]
        },
        'Pramod',
        '11111@s.whatsapp.net',
        '120363403838804497@g.us',
        {},
        context
      );
      assert.match(invalidOut, /Could not understand time slot/i);
      assert.equal(activePolls.has('mt_norm_2'), false);
    });

    it('formats multi_time reminders cleanly, matches 7.98h to 8h header, and targets next active slot after earlier slot passes', async () => {
      const nowMs = new Date('2026-12-12T16:00:00-08:00').getTime(); // Sat 4:00 PM
      const sat3pmMs = new Date('2026-12-12T15:00:00-08:00').getTime(); // passed
      const sat6pmMs = new Date('2026-12-12T18:00:00-08:00').getTime(); // 2h remaining
      const sun7amMs = new Date('2026-12-13T07:00:00-08:00').getTime(); // 15h remaining

      // 1. 7.98h rounds to 8 and must use the 8h header ("*8 Hours to Match Time!*"), not "*8 Hours Until Court Time!*"
      const r8 = buildPollReminder(
        8,
        {
          type: 'multi_time',
          title: '🎾 Sat / Sun (Vote for time(s))',
          when: 'Sat , , , ',
          timeSlots: [
            { dayDisplay: 'Sat', timeDisplay: '3 PM' },
            { dayDisplay: 'Sat', timeDisplay: '3:30 PM' },
            { dayDisplay: 'Sun', timeDisplay: '7 AM' },
            { dayDisplay: 'Sun', timeDisplay: '7:30 AM' }
          ]
        },
        0,
        0,
        'None yet',
        true,
        4,
        7.98,
        { multiTimeRosterBlock: '*Time Slots:*\n• *Sat 3:30 PM* (4): Alice, Bob, Charlie, Dave' }
      );
      assert.match(r8.text, /^🎾 \*8 Hours to Match Time!\* — \*Sat \/ Sun \(4 time slots\)\* \(\*4 player\(s\) in\*\)/);
      assert.doesNotMatch(r8.text, /Hours Until Court Time/i);
      assert.doesNotMatch(r8.text, /🎾.*🎾.*Sat/i);
      assert.doesNotMatch(r8.text, /,\s*,/);

      // 2. sendPollReminder groups open slots cleanly and uses next upcoming slot (Sat 6 PM = 2h) after 3 PM passed
      const sentPayloads = [];
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          sentPayloads.push({ jid, content });
          return { key: { id: 'rem_mt_1' } };
        }
      };
      const opt330Hash = hashOptionName('Sat 3:30 PM');
      const pollState = {
        remoteJid: '120363403838804497@g.us',
        type: 'multi_time',
        title: '🎾 Sat / Sun (Vote for time(s))',
        when: 'Sat 3pm, 3:30pm, 6pm, Sun 7am',
        playAt: new Date(sat3pmMs).toISOString(),
        latestPlayAt: new Date(sun7amMs).toISOString(),
        reminders: true,
        status: 'active',
        timeSlots: [
          { label: 'Sat 3 PM', optionLabel: 'Sat 3 PM', dayDisplay: 'Sat', timeDisplay: '3 PM', playAt: new Date(sat3pmMs).toISOString(), playAtMs: sat3pmMs, status: 'active' },
          { label: 'Sat 6 PM', optionLabel: 'Sat 6 PM', dayDisplay: 'Sat', timeDisplay: '6 PM', playAt: new Date(sat6pmMs).toISOString(), playAtMs: sat6pmMs, status: 'active' },
          { label: 'Sun 7 AM', optionLabel: 'Sun 7 AM', dayDisplay: 'Sun', timeDisplay: '7 AM', playAt: new Date(sun7amMs).toISOString(), playAtMs: sun7amMs, status: 'active' }
        ],
        voteBuffer: new Map([
          ['u1@s.whatsapp.net', { pollUpdateMessageKey: { participant: 'u1@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [opt330Hash] } }]
        ])
      };
      const ok = await sendPollReminder(mockSock, 'p_mt_next', pollState, false, { activePolls: new Map([['p_mt_next', pollState]]), persistPolls: () => {} }, nowMs);
      assert.equal(ok, true);
      assert.equal(sentPayloads.length, 1);
      assert.match(sentPayloads[0].content.text, /⚡ \*2 HOURS TO GO!\*/);
      assert.match(sentPayloads[0].content.text, /\*Open \(0 votes\):\* Sat 6 PM, Sun 7 AM/);
      assert.doesNotMatch(sentPayloads[0].content.text, /0: none yet/);

      // 3. checkAndSendPollReminders also advances to next upcoming active slot instead of treating passed slot 0 as expired
      sentPayloads.length = 0;
      pollState.createdAt = new Date(nowMs - 3 * 3600 * 1000).toISOString();
      pollState.sentReminders = [];
      await checkAndSendPollReminders(
        mockSock,
        { activePolls: new Map([['p_mt_next', pollState]]), persistPolls: () => {} },
        nowMs
      );
      assert.equal(sentPayloads.length, 1);
      assert.match(sentPayloads[0].content.text, /⚡ \*2 HOURS TO GO!\*/);
    });
  });
});
