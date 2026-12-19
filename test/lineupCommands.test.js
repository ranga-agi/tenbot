const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../lib/paths');
const {
  isSamePlayerName,
  levenshteinDistance,
  computeNameMatchScore,
  findClosestCandidate,
  buildCandidatePools,
  resolvePlayerWithFallback,
  extractTimeFromLineupMessage,
  getPollMatchTime,
  findBestMatchingPollForLineup,
  parseSetLineupCommand,
  parsePublishLineupCommand,
  mergeLineups,
  reconcileMissingPlayer,
  handleManualLineup,
  handleLineupCommand,
  handlePublishLineupCommand,
  executeLineupTool,
  LINEUP_PARSER_TOOL
} = require('../lib/commands/lineupCommands');
const { routeCommand } = require('../lib/commands/index');
const groupsConfig = require('../lib/groupsConfig');
const { getGroupMetadataCache } = require('../lib/commands/groupCommands');
const ratings = require('../lib/ratings');

describe('lineupCommands', () => {
  describe('LINEUP_PARSER_TOOL', () => {
    it('should be defined with valid tool name and schema', () => {
      assert.equal(LINEUP_PARSER_TOOL.name, 'parse_lineup');
      assert.equal(typeof LINEUP_PARSER_TOOL.description, 'string');
      assert.ok(LINEUP_PARSER_TOOL.description.length > 0);
      assert.equal(LINEUP_PARSER_TOOL.input_schema.type, 'object');
      assert.ok(LINEUP_PARSER_TOOL.input_schema.properties.isLineup);
      assert.ok(LINEUP_PARSER_TOOL.input_schema.properties.players);
      assert.ok(LINEUP_PARSER_TOOL.input_schema.properties.sets);
      assert.deepEqual(LINEUP_PARSER_TOOL.input_schema.required, ['isLineup']);
    });
  });

  describe('isSamePlayerName', () => {
    it('should match identical names case-insensitively', () => {
      assert.equal(isSamePlayerName('Roger Federer', 'roger federer'), true);
      assert.equal(isSamePlayerName('Alice', 'ALICE'), true);
    });

    it('should match first name and full name prefixes', () => {
      assert.equal(isSamePlayerName('Pramod Immaneni', 'Pramod'), true);
      assert.equal(isSamePlayerName('Pramod', 'Pramod Immaneni'), true);
    });

    it('should return false for different names', () => {
      assert.equal(isSamePlayerName('Alice', 'Bob'), false);
      assert.equal(isSamePlayerName('John', 'David'), false);
    });

    it('should return false for placeholders', () => {
      assert.equal(isSamePlayerName('Player 1', 'Player 2'), false);
      assert.equal(isSamePlayerName('Alice', 'Player 1'), false);
    });
  });

  describe('extractTimeFromLineupMessage', () => {
    it('should extract 12-hour formatted times', () => {
      const res1 = extractTimeFromLineupMessage('Matchup at 7:00pm on Court 3');
      assert.deepEqual(res1, { hour: 19, minute: 0, display: '7:00pm' });

      const res2 = extractTimeFromLineupMessage('Starting at 9am');
      assert.deepEqual(res2, { hour: 9, minute: 0, display: '9am' });
    });

    it('should extract 24-hour formatted times', () => {
      const res = extractTimeFromLineupMessage('Matches at 18:30 on courts 1-2');
      assert.deepEqual(res, { hour: 18, minute: 30, display: '18:30' });
    });

    it('should return null if no time is mentioned', () => {
      const res = extractTimeFromLineupMessage('Court 1: Alice & Bob vs Charlie & David');
      assert.equal(res, null);
    });
  });

  describe('getPollMatchTime', () => {
    it('should extract time from playAt ISO string', () => {
      const pollState = {
        playAt: '2026-11-14T17:00:00.000Z' // 9:00 AM PST
      };
      const res = getPollMatchTime(pollState);
      assert.ok(res);
      assert.equal(typeof res.hour, 'number');
      assert.equal(typeof res.minute, 'number');
    });

    it('should extract time from when string', () => {
      const pollState = {
        when: 'Saturday 7:00pm'
      };
      const res = getPollMatchTime(pollState);
      assert.deepEqual(res, { hour: 19, minute: 0 });
    });
  });

  describe('findBestMatchingPollForLineup', () => {
    it('should match Tier 1 poll when both players and time match exactly', () => {
      const poll1 = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 7:00pm',
        size: 4,
        status: 'active',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'David']
      };
      const poll2 = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 9:00am',
        size: 4,
        status: 'active',
        lastPlayers: ['Eve', 'Frank', 'Grace', 'Heidi']
      };
      const activePolls = new Map([
        ['poll_7pm', poll1],
        ['poll_9am', poll2]
      ]);

      const lineup = {
        type: 'doubles',
        time: '7:00pm',
        players: ['Alice', 'Bob', 'Charlie', 'David']
      };

      const res = findBestMatchingPollForLineup({
        activePolls,
        latestPollIdByChat: new Map([['test_chat@g.us', 'poll_9am']]),
        chatId: 'test_chat@g.us',
        lineup,
        messageText: 'Lineup at 7:00pm: Alice, Bob, Charlie, David'
      });

      assert.equal(res.targetPollId, 'poll_7pm');
      assert.equal(res.targetPollState, poll1);
      assert.match(res.matchInfo, /exact_players_and_time/);
    });

    it('should match Tier 2 poll when message has no time but player overlap is >= 50%', () => {
      const poll1 = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 8:00pm',
        size: 4,
        status: 'active',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'David']
      };
      const activePolls = new Map([['poll_8pm', poll1]]);

      const lineup = {
        type: 'doubles',
        players: ['Alice', 'Bob', 'Stranger1', 'Stranger2']
      };

      const res = findBestMatchingPollForLineup({
        activePolls,
        latestPollIdByChat: new Map([['test_chat@g.us', 'poll_8pm']]),
        chatId: 'test_chat@g.us',
        lineup,
        messageText: 'Lineup: Alice & Bob vs Stranger1 & Stranger2'
      });

      assert.equal(res.targetPollId, 'poll_8pm');
      assert.match(res.matchInfo, /qualifying_match/);
    });

    it('should reject match when player overlap is below 50%', () => {
      const poll1 = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 8:00pm',
        size: 4,
        status: 'active',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'David']
      };
      const activePolls = new Map([['poll_8pm', poll1]]);

      const lineup = {
        type: 'doubles',
        players: ['Alice', 'X1', 'X2', 'X3']
      };

      const res = findBestMatchingPollForLineup({
        activePolls,
        latestPollIdByChat: new Map([['test_chat@g.us', 'poll_8pm']]),
        chatId: 'test_chat@g.us',
        lineup,
        messageText: 'Lineup: Alice & X1 vs X2 & X3'
      });

      assert.equal(res.targetPollId, null);
      assert.equal(res.targetPollState, null);
    });

    it('should match a resolved poll when updating matchups even if another poll is active in the same chat', () => {
      const resolvedPoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Morning Match',
        when: 'Today 9:00am',
        size: 4,
        status: 'resolved',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave']
      };
      const activePoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Evening Match',
        when: 'Today 6:00pm',
        size: 4,
        status: 'active',
        lastPlayers: ['Eve', 'Frank', 'Grace', 'Heidi']
      };
      const activePolls = new Map([
        ['poll_morning', resolvedPoll],
        ['poll_evening', activePoll]
      ]);

      const updatedLineup = {
        type: 'doubles',
        time: '9:00am',
        players: ['Alice', 'Charlie', 'Bob', 'Dave'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Alice', 'Charlie'], teamB: ['Bob', 'Dave'] }]
        }]
      };

      const res = findBestMatchingPollForLineup({
        activePolls,
        latestPollIdByChat: new Map([['test_chat@g.us', 'poll_evening']]),
        chatId: 'test_chat@g.us',
        lineup: updatedLineup,
        messageText: 'Updated matchups: Court 1: Alice & Charlie vs Bob & Dave 9am'
      });

      assert.equal(res.targetPollId, 'poll_morning');
      assert.equal(res.targetPollState, resolvedPoll);
      assert.match(res.matchInfo, /exact_players_and_time/);
    });

    it('should match a resolved poll on player overlap when updating matchups without time', () => {
      const resolvedPoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Morning Match',
        when: 'Today 9:00am',
        size: 4,
        status: 'resolved',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave']
      };
      const activePoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Evening Match',
        when: 'Today 6:00pm',
        size: 4,
        status: 'active',
        lastPlayers: ['Eve', 'Frank', 'Grace', 'Heidi']
      };
      const activePolls = new Map([
        ['poll_morning', resolvedPoll],
        ['poll_evening', activePoll]
      ]);

      const updatedLineup = {
        type: 'doubles',
        players: ['Alice', 'Charlie', 'Bob', 'Dave'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Alice', 'Charlie'], teamB: ['Bob', 'Dave'] }]
        }]
      };

      const res = findBestMatchingPollForLineup({
        activePolls,
        latestPollIdByChat: new Map([['test_chat@g.us', 'poll_evening']]),
        chatId: 'test_chat@g.us',
        lineup: updatedLineup,
        messageText: 'Change matchups: Court 1: Alice & Charlie vs Bob & Dave'
      });

      assert.equal(res.targetPollId, 'poll_morning');
      assert.equal(res.targetPollState, resolvedPoll);
      assert.match(res.matchInfo, /qualifying_match/);
    });
  });

  describe('reconcileMissingPlayer', () => {
    it('should reconcile singles match when 1 player is detected instead of 2', () => {
      const lineup = {
        type: 'singles',
        players: ['Alice'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Alice'], teamB: [] }]
        }]
      };

      reconcileMissingPlayer(lineup, 'poll_singles', {
        size: 2,
        courtBookingType: 'singles',
        creator: { name: 'Bob', jid: 'bob@s.whatsapp.net' }
      }, 'Bob', 'bot@s.whatsapp.net', new Map());

      assert.equal(lineup.players.length, 2);
      assert.ok(lineup.players.includes('Bob'));
      assert.deepEqual(lineup.sets[0].courts[0].teamB, ['Bob']);
    });

    it('should reconcile 2-court doubles match when 7 players are detected instead of 8', () => {
      const lineup = {
        type: 'doubles',
        players: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'],
        sets: [{
          set: 1,
          courts: [
            { court: 1, teamA: ['P1', 'P2'], teamB: ['P3', 'P4'] },
            { court: 2, teamA: ['P5', 'P6'], teamB: ['P7'] }
          ]
        }]
      };

      reconcileMissingPlayer(lineup, 'poll_8', {
        size: 8,
        creator: { name: 'Player8', jid: 'p8@s.whatsapp.net' },
        lastPlayers: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'Player8']
      }, 'Player8', 'bot@s.whatsapp.net', new Map());

      assert.equal(lineup.players.length, 8);
      assert.ok(lineup.players.includes('Player8'));
      assert.deepEqual(lineup.sets[0].courts[1].teamB, ['P7', 'Player8']);
    });

    it('should reconcile 3-court doubles match when 11 players are detected instead of 12', () => {
      const lineup = {
        type: 'doubles',
        players: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11'],
        sets: [{
          set: 1,
          courts: [
            { court: 1, teamA: ['P1', 'P2'], teamB: ['P3', 'P4'] },
            { court: 2, teamA: ['P5', 'P6'], teamB: ['P7', 'P8'] },
            { court: 3, teamA: ['P9', 'P10'], teamB: ['P11'] }
          ]
        }]
      };

      reconcileMissingPlayer(lineup, 'poll_12', {
        size: 12,
        creator: { name: 'P12', jid: 'p12@s.whatsapp.net' },
        lastPlayers: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8', 'P9', 'P10', 'P11', 'P12']
      }, 'P12', 'bot@s.whatsapp.net', new Map());

      assert.equal(lineup.players.length, 12);
      assert.ok(lineup.players.includes('P12'));
      assert.deepEqual(lineup.sets[0].courts[2].teamB, ['P11', 'P12']);
    });

    it('should reconcile standalone lineup without active poll using sender', () => {
      const lineup = {
        type: 'doubles',
        players: ['Alice', 'Bob', 'Charlie'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie'] }]
        }]
      };

      reconcileMissingPlayer(lineup, null, null, 'Dave', 'bot@s.whatsapp.net', new Map());

      assert.equal(lineup.players.length, 4);
      assert.ok(lineup.players.includes('Dave'));
      assert.deepEqual(lineup.sets[0].courts[0].teamB, ['Charlie', 'Dave']);
    });

    it('should not modify lineup when player count is already a valid configuration', () => {
      const lineup = {
        type: 'doubles',
        players: ['Alice', 'Bob', 'Charlie', 'Dave'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }]
        }]
      };

      reconcileMissingPlayer(lineup, 'poll_4', {
        size: 4,
        creator: { name: 'Eve' }
      }, 'Eve', 'bot@s.whatsapp.net', new Map());

      assert.equal(lineup.players.length, 4);
      assert.equal(lineup.players.includes('Eve'), false);
    });
  });

  describe('resolvePlayerWithFallback', () => {
    it('should resolve typos to voters who voted (Priority 1)', () => {
      const voterCandidates = [
        { canonicalName: 'Terence Park', name: 'Terence Park', fullName: 'Terence Park', aliases: [] },
        { canonicalName: 'Somnath Mani', name: 'Somnath Mani', fullName: 'Somnath Mani', aliases: [] }
      ];
      const groupCandidates = [
        { canonicalName: 'David S', name: 'David S', fullName: 'David S', aliases: [] }
      ];

      // "Terrence" (edit distance 1) should resolve to voter "Terence Park"
      const res1 = resolvePlayerWithFallback('Terrence', voterCandidates, groupCandidates);
      assert.equal(res1, 'Terence Park');

      // "Som" (prefix) should resolve to voter "Somnath Mani"
      const res2 = resolvePlayerWithFallback('Som', voterCandidates, groupCandidates);
      assert.equal(res2, 'Somnath Mani');
    });

    it('should resolve to group members when not found among voters (Priority 2)', () => {
      const voterCandidates = [
        { canonicalName: 'Alice', name: 'Alice', fullName: 'Alice', aliases: [] }
      ];
      const groupCandidates = [
        { canonicalName: 'David Smith', name: 'David Smith', fullName: 'David Smith', aliases: ['Dave'] }
      ];

      // "Dave" is not a voter, but is in groupCandidates aliases
      const res = resolvePlayerWithFallback('Dave', voterCandidates, groupCandidates);
      assert.equal(res, 'David Smith');
    });

    it('should prioritize voters over group members if both have potential matches', () => {
      const voterCandidates = [
        { canonicalName: 'John Miller', name: 'John Miller', fullName: 'John Miller', aliases: [] }
      ];
      const groupCandidates = [
        { canonicalName: 'Johnathan Smith', name: 'Johnathan Smith', fullName: 'Johnathan Smith', aliases: [] }
      ];

      // Query "John" matches voter "John Miller" first
      const res = resolvePlayerWithFallback('John', voterCandidates, groupCandidates);
      assert.equal(res, 'John Miller');
    });

    it('should leave unknown names untouched without error', () => {
      const voterCandidates = [
        { canonicalName: 'Alice', name: 'Alice', fullName: 'Alice', aliases: [] }
      ];
      const groupCandidates = [
        { canonicalName: 'Bob', name: 'Bob', fullName: 'Bob', aliases: [] }
      ];

      const res = resolvePlayerWithFallback('Mysterious Stranger', voterCandidates, groupCandidates);
      assert.equal(res, 'Mysterious Stranger');
    });
  });

  describe('handleManualLineup', () => {
    it('should update lastPlayers, lastSchedule and send 🤖 reaction on a resolved poll', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Morning Match',
        when: 'Today 9:00am',
        size: 4,
        status: 'resolved',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
        lastSchedule: null
      };

      const activePolls = new Map([['poll_resolved', targetPoll]]);
      const sentReactions = [];
      const dummySock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, payload) => {
          if (payload.react) {
            sentReactions.push({ jid, react: payload.react });
          }
          return { key: { id: 'msg1' } };
        }
      };

      const updatedLineup = {
        type: 'doubles',
        time: '9:00am',
        players: ['Alice', 'Charlie', 'Bob', 'Dave'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Alice', 'Charlie'], teamB: ['Bob', 'Dave'] }]
        }]
      };

      let persisted = false;
      const context = {
        activePolls,
        persistPolls: () => { persisted = true; },
        messageStore: new Map()
      };

      const dummyMsg = {
        key: { remoteJid: 'test_chat@g.us', id: 'lineup_msg_123', fromMe: false }
      };

      await handleManualLineup(
        dummySock,
        'test_chat@g.us',
        'Alice',
        updatedLineup,
        dummyMsg,
        'Change matchups: Court 1: Alice & Charlie vs Bob & Dave 9am',
        context
      );

      assert.equal(targetPoll.status, 'resolved');
      assert.equal(targetPoll.manualLineupPosted, true);
      assert.deepEqual(targetPoll.lastPlayers, ['Alice', 'Charlie', 'Bob', 'Dave']);
      assert.equal(targetPoll.lastSchedule, updatedLineup);
      assert.equal(persisted, true);
      assert.equal(sentReactions.length, 1);
      assert.equal(sentReactions[0].react.text, '🤖');
      assert.deepEqual(sentReactions[0].react.key, dummyMsg.key);
    });

    it('should automatically add poll creator as 4th player when 3 players are posted for a 4-player doubles court', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 7:00am',
        size: 4,
        status: 'active',
        creator: { name: 'Pramod Immaneni', jid: 'pramod@s.whatsapp.net' },
        lastPlayers: ['Pramod Immaneni', 'Srinivas Chinnamalli', 'Vikram Takru', 'Ghufran Ahmed'],
        lastSchedule: null
      };

      const activePolls = new Map([['poll_7am', targetPoll]]);
      const sentMessages = [];
      const dummySock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, payload) => {
          sentMessages.push({ jid, payload });
          return { key: { id: 'msg1' } };
        }
      };

      // 3 players tagged by the creator on Court 3
      const threePlayerLineup = {
        type: 'singles',
        time: '7:00am',
        players: ['Srinivas Chinnamalli', 'Vikram Takru', 'Ghufran Ahmed'],
        sets: [{
          set: 1,
          courts: [{ court: 3, teamA: ['Srinivas Chinnamalli', 'Vikram Takru'], teamB: ['Ghufran Ahmed'] }]
        }]
      };

      let persisted = false;
      const context = {
        activePolls,
        persistPolls: () => { persisted = true; },
        messageStore: new Map()
      };

      const dummyMsg = {
        key: { remoteJid: 'test_chat@g.us', id: 'lineup_msg_456', fromMe: false }
      };

      await handleManualLineup(
        dummySock,
        'test_chat@g.us',
        'Pramod Immaneni',
        threePlayerLineup,
        dummyMsg,
        '@Srinivas Chinnamalli @Vikram Takru @Ghufran Ahmed Court 3 7.00 AM',
        context
      );

      assert.equal(targetPoll.status, 'resolved');
      assert.equal(threePlayerLineup.type, 'doubles');
      assert.equal(threePlayerLineup.players.length, 4);
      assert.ok(threePlayerLineup.players.includes('Pramod Immaneni'));
      const court3 = threePlayerLineup.sets[0].courts[0];
      assert.equal(court3.teamA.length + court3.teamB.length, 4);
      assert.ok(court3.teamB.includes('Pramod Immaneni'));
      assert.equal(persisted, true);
    });

    it('should reconcile 2-court doubles match when 7 players are posted for an 8-player poll', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 8:00am',
        size: 8,
        status: 'active',
        creator: { name: 'Player8', jid: 'p8@s.whatsapp.net' },
        lastPlayers: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'Player8'],
        lastSchedule: null
      };

      const activePolls = new Map([['poll_8am', targetPoll]]);
      const dummySock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'msg1' } })
      };

      const sevenPlayerLineup = {
        type: 'doubles',
        time: '8:00am',
        players: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7'],
        sets: [{
          set: 1,
          courts: [
            { court: 1, teamA: ['P1', 'P2'], teamB: ['P3', 'P4'] },
            { court: 2, teamA: ['P5', 'P6'], teamB: ['P7'] }
          ]
        }]
      };

      let persisted = false;
      const context = {
        activePolls,
        persistPolls: () => { persisted = true; },
        messageStore: new Map()
      };

      const dummyMsg = {
        key: { remoteJid: 'test_chat@g.us', id: 'lineup_msg_789', fromMe: false }
      };

      await handleManualLineup(
        dummySock,
        'test_chat@g.us',
        'Player8',
        sevenPlayerLineup,
        dummyMsg,
        'Court 1: P1 & P2 vs P3 & P4, Court 2: P5 & P6 vs P7',
        context
      );

      assert.equal(targetPoll.status, 'resolved');
      assert.equal(sevenPlayerLineup.players.length, 8);
      assert.ok(sevenPlayerLineup.players.includes('Player8'));
      assert.deepEqual(sevenPlayerLineup.sets[0].courts[1].teamB, ['P7', 'Player8']);
      assert.equal(persisted, true);
    });

    it('should NOT call ratings.ensureRated and should resolve typos to voters', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        when: 'Today 9:00am',
        size: 4,
        status: 'active',
        lastPlayers: ['Terence Park', 'Bob', 'Alice', 'Charlie'],
        lastSchedule: null
      };

      const activePolls = new Map([['poll_typo_test', targetPoll]]);
      const dummySock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'msg1' } })
      };

      // Notice "Terrence" (with double 'r') is posted in manual lineup
      const lineupWithTypo = {
        type: 'doubles',
        time: '9:00am',
        players: ['Terrence', 'Bob', 'Alice', 'Charlie'],
        sets: [{
          set: 1,
          courts: [{ court: 1, teamA: ['Terrence', 'Bob'], teamB: ['Alice', 'Charlie'] }]
        }]
      };

      let ensureRatedCalled = false;
      const origEnsureRated = ratings.ensureRated;
      ratings.ensureRated = async () => {
        ensureRatedCalled = true;
      };

      try {
        const context = {
          activePolls,
          persistPolls: () => {},
          messageStore: new Map()
        };

        await handleManualLineup(
          dummySock,
          'test_chat@g.us',
          'Bob',
          lineupWithTypo,
          { key: { remoteJid: 'test_chat@g.us', id: 'msg_typo' } },
          'Court 1: Terrence & Bob vs Alice & Charlie 9am',
          context
        );

        // 1. ratings.ensureRated MUST NOT be called!
        assert.equal(ensureRatedCalled, false, 'ratings.ensureRated should not be called from manual lineups');

        // 2. "Terrence" typo must resolve to voter "Terence Park"
        assert.ok(lineupWithTypo.players.includes('Terence Park'), 'Terrence should resolve to voter Terence Park');
        assert.equal(lineupWithTypo.players.includes('Terrence'), false);
        assert.deepEqual(lineupWithTypo.sets[0].courts[0].teamA, ['Terence Park', 'Bob']);
      } finally {
        ratings.ensureRated = origEnsureRated;
      }
    });

    it('keeps active status when posting a manual lineup for a poll with open spots (8/12)', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        when: 'Tomorrow 7:00pm',
        size: 12,
        status: 'active',
        lineupGeneration: 'fallback',
        lastPlayers: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'],
        lastSchedule: null
      };
      const ctx = {
        activePolls: new Map([['poll_12_open', targetPoll]]),
        persistPolls: () => {},
        messageStore: new Map()
      };
      const partialLineup = {
        type: 'doubles',
        time: '7:00pm',
        players: ['P1', 'P2', 'P3', 'P4', 'P5', 'P6', 'P7', 'P8'],
        sets: [{
          set: 1,
          courts: [
            { court: 1, teamA: ['P1', 'P2'], teamB: ['P3', 'P4'] },
            { court: 2, teamA: ['P5', 'P6'], teamB: ['P7', 'P8'] }
          ]
        }]
      };
      await handleManualLineup(
        { user: { id: 'bot@s.whatsapp.net' }, sendMessage: async () => ({ key: { id: 'r1' } }) },
        'test_chat@g.us',
        'P1',
        partialLineup,
        { key: { remoteJid: 'test_chat@g.us', id: 'msg_12_open' } },
        '7pm\nCourt 1: P1 & P2 vs P3 & P4\nCourt 2: P5 & P6 vs P7 & P8',
        ctx
      );
      assert.equal(targetPoll.status, 'active');
      assert.equal(targetPoll.manualLineupPosted, true);
      assert.equal(targetPoll.lastSchedule, partialLineup);
    });
  });

  describe('executeLineupTool', () => {
    it('should parse deterministic lineup text and record to matching poll', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Tennis 9am',
        when: 'Today 9:00am',
        size: 4,
        status: 'active',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave']
      };
      const activePolls = new Map([['poll_9am', targetPoll]]);
      let persisted = false;
      const context = {
        activePolls,
        persistPolls: () => { persisted = true; },
        messageStore: new Map()
      };

      const dummySock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'msg1' } })
      };

      const res = await executeLineupTool(
        dummySock,
        'parse_lineup',
        { text: 'Court 1: Alice & Bob vs Charlie & Dave 9am' },
        'Alice',
        'test_chat@g.us',
        { key: { remoteJid: 'test_chat@g.us', id: 'm1' } },
        context
      );

      assert.match(res, /Successfully parsed and recorded lineup/);
      assert.equal(targetPoll.status, 'resolved');
      assert.equal(persisted, true);
    });

    it('should handle pre-structured lineup input directly', async () => {
      const targetPoll = {
        remoteJid: 'test_chat@g.us',
        name: 'Tennis 6pm',
        when: 'Today 6:00pm',
        size: 4,
        status: 'active',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave']
      };
      const activePolls = new Map([['poll_6pm', targetPoll]]);
      const context = {
        activePolls,
        persistPolls: () => {},
        messageStore: new Map()
      };

      const dummySock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'msg1' } })
      };

      const res = await executeLineupTool(
        dummySock,
        'parse_lineup',
        {
          pollId: 'poll_6pm',
          lineup: {
            type: 'doubles',
            time: '6:00pm',
            players: ['Alice', 'Charlie', 'Bob', 'Dave'],
            sets: [{
              set: 1,
              courts: [{ court: 1, teamA: ['Alice', 'Charlie'], teamB: ['Bob', 'Dave'] }]
            }]
          }
        },
        'Alice',
        'test_chat@g.us',
        { key: { remoteJid: 'test_chat@g.us', id: 'm2' } },
        context
      );

      assert.match(res, /Successfully parsed and recorded lineup/);
      assert.equal(targetPoll.status, 'resolved');
    });

    it('should return helpful error message when input cannot be parsed', async () => {
      const context = {
        activePolls: new Map(),
        persistPolls: () => {},
        messageStore: new Map()
      };

      const res = await executeLineupTool(
        null,
        'parse_lineup',
        { text: 'Are we playing tennis today?' },
        'Alice',
        'test_chat@g.us',
        null,
        context
      );

      assert.match(res, /Could not parse a valid match lineup/);
    });

    it('should parse courts without vs with 4 players (first two vs next two) and 3 players (first two vs third)', () => {
      const { parseLineup } = require('../lib/lineupParser');
      const text = `LINEUPS FOR TODAY

FIRST SET 7.00 pm

COURT 2 - JJ - Conrad vs Mausam - Amit
COURT 3 - Deepak - Mehul vs Chandra - Vik
COURT 5 - VJ - Anupam vs Som - Kej

SECOND SET -
COURT 3 - Mausam - Kej vs Mehul - Chandra
COURT 2 - Amit - Conrad vs JJ - Deepak
COURT 5 - Anupam - Som - Vik - VJ`;
      const roster = ['JJ', 'Conrad', 'Mausam', 'Amit', 'Deepak', 'Mehul', 'Chandra', 'Vik', 'VJ', 'Anupam', 'Som', 'Kej'];

      const res = parseLineup(text, roster);
      assert.ok(res);
      assert.equal(res.sets.length, 2);
      assert.equal(res.sets[1].courts.length, 3);

      const court5Set2 = res.sets[1].courts.find((c) => c.court === 5);
      assert.ok(court5Set2);
      assert.deepEqual(court5Set2.teamA, ['Anupam', 'Som']);
      assert.deepEqual(court5Set2.teamB, ['Vik', 'VJ']);

      // 3-player court test: first two vs third
      const text3 = `COURT 5 - Anupam - Som - Vik`;
      const res3 = parseLineup(text3, roster);
      assert.ok(res3);
      assert.equal(res3.sets[0].courts.length, 1);
      assert.deepEqual(res3.sets[0].courts[0].teamA, ['Anupam', 'Som']);
      assert.deepEqual(res3.sets[0].courts[0].teamB, ['Vik']);
    });
  });

  describe('parseSetLineupCommand & mergeLineups', () => {
    it('parses flags, poll targets, curly quotes, and preserves multiline sets', () => {
      const p1 = parseSetLineupCommand('!setlineup --group=“Alpha Tennis” 7pm Court 1: Alice & Bob vs Charlie & Dave');
      assert.equal(p1.command, 'setlineup');
      assert.equal(p1.groupQuery, 'Alpha Tennis');
      assert.equal(p1.pollTarget, '7pm');
      assert.equal(p1.append, false);
      assert.equal(p1.lineupText, 'Court 1: Alice & Bob vs Charlie & Dave');

      const p2 = parseSetLineupCommand('!appendlineup --group=EMT 9:30am\nSet 1:\nCourt 2: Eve & Frank vs Grace & Henry');
      assert.equal(p2.command, 'appendlineup');
      assert.equal(p2.groupQuery, 'EMT');
      assert.equal(p2.pollTarget, '9:30am');
      assert.equal(p2.append, true);
      assert.equal(p2.lineupText, 'Set 1:\nCourt 2: Eve & Frank vs Grace & Henry');
    });

    it('merges new courts and sets onto existing schedule without colliding court numbers', () => {
      const existing = {
        type: 'doubles',
        time: '7:00pm',
        players: ['Alice', 'Bob', 'Charlie', 'Dave'],
        sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
      };
      const added = {
        type: 'doubles',
        time: null,
        players: ['Eve', 'Frank', 'Grace', 'Henry'],
        sets: [
          { set: 1, courts: [{ court: 1, teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Henry'] }] },
          { set: 2, courts: [{ court: 1, teamA: ['Alice', 'Charlie'], teamB: ['Bob', 'Dave'] }] }
        ]
      };
      const merged = mergeLineups(existing, added);
      assert.equal(merged.sets.length, 2);
      assert.equal(merged.sets[0].courts.length, 2);
      assert.equal(merged.sets[0].courts[0].court, 1);
      assert.equal(merged.sets[0].courts[1].court, 2);
      assert.equal(merged.sets[1].courts[0].court, 1);
      assert.equal(merged.players.length, 8);
    });
  });

  describe('!setlineup / !appendlineup command & DM --group', () => {
    after(() => {
      for (const gid of ['120363555555555555@g.us', '120363555555555556@g.us', '120363666666666666@g.us']) {
        for (const sub of ['pair-history', 'player-activity']) {
          const fp = path.join(DATA_DIR, sub, `${gid}.json`);
          try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
        }
      }
    });

    it('sets and appends multiline lineups in a group chat via routeCommand', async () => {
      const groupJid = '120363555555555555@g.us';
      const senderJid = '11111111111@s.whatsapp.net';
      const poll = {
        remoteJid: groupJid,
        name: 'Evening Doubles 7pm',
        when: 'Today 7:00pm',
        size: 8,
        status: 'filled',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave', 'Eve', 'Frank', 'Grace', 'Henry'],
        lastSchedule: null
      };
      const activePolls = new Map([['poll_7pm', poll]]);
      let persistedCount = 0;
      const ctx = {
        activePolls,
        latestPollIdByChat: new Map([[groupJid, 'poll_7pm']]),
        persistPolls: () => { persistedCount++; },
        messageStore: new Map()
      };
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async () => ({ key: { id: 'msg_1' } })
      };
      const msg = { key: { remoteJid: groupJid, participant: senderJid, id: 'cmd_1' } };

      const setRes = await routeCommand(
        mockSock,
        '!setlineup 7pm\nSet 1:\nCourt 1: Alice & Bob vs Charlie & Dave\nSet 2:\nCourt 1: Alice & Charlie vs Bob & Dave',
        groupJid,
        'Alice',
        msg,
        ctx
      );
      assert.match(setRes, /Set lineup for/);
      assert.equal(poll.status, 'resolved');
      assert.equal(poll.manualLineupPosted, true);
      assert.equal(poll.lastSchedule.sets.length, 2);
      assert.equal(persistedCount, 1);

      const appendRes = await routeCommand(
        mockSock,
        '!appendlineup 7pm Court 2: Eve & Frank vs Grace & Henry',
        groupJid,
        'Alice',
        msg,
        ctx
      );
      assert.match(appendRes, /Appended to lineup for/);
      assert.equal(poll.lastSchedule.sets[0].courts.length, 2);
      assert.equal(poll.lastSchedule.players.length, 8);
      assert.equal(persistedCount, 2);
    });

    it('targets a specific multi_time slot when setting a lineup', async () => {
      const groupJid = '120363555555555556@g.us';
      const senderJid = '11111111111@s.whatsapp.net';
      const slot8 = { label: '8:00 AM', timeDisplay: '8:00 AM', status: 'active', lastPlayers: [], lastSchedule: null };
      const slot930 = { label: '9:30 AM', timeDisplay: '9:30 AM', status: 'active', lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'], lastSchedule: null };
      const poll = {
        remoteJid: groupJid,
        type: 'multi_time',
        name: 'Saturday Sessions',
        when: 'Saturday 8am, 9:30am',
        status: 'active',
        timeSlots: [slot8, slot930]
      };
      const ctx = {
        activePolls: new Map([['poll_multi', poll]]),
        persistPolls: () => {},
        messageStore: new Map()
      };

      const res = await handleLineupCommand(
        { user: { id: 'bot@s.whatsapp.net' } },
        '!setlineup 9:30am Alice & Bob vs Charlie & Dave',
        groupJid,
        'Alice',
        senderJid,
        null,
        ctx
      );
      assert.match(res, /Set lineup for "Saturday Sessions" \(9:30 AM\)/);
      assert.equal(slot930.manualLineupPosted, true);
      assert.equal(slot930.status, 'resolved');
      assert.equal(slot8.lastSchedule, null);
      assert.equal(poll.status, 'active');
    });

    it('supports --group from DM (admin allowed, non-admin rejected) and executeLineupTool group/append', async () => {
      const origRaw = groupsConfig.loadRawConfig();
      const origIsSuper = groupsConfig.isSuperAdmin;
      const groupJid = '120363666666666666@g.us';
      const adminJid = '33333333333@s.whatsapp.net';
      const memberJid = '44444444444@s.whatsapp.net';
      const dmChatId = adminJid;

      try {
        groupsConfig.saveRawConfig({
          groups: {
            [groupJid]: { name: 'EMT', alias: 'emt', sport: 'tennis' }
          }
        });
        groupsConfig.reloadConfig();
        groupsConfig.isSuperAdmin = () => false;
        getGroupMetadataCache().clear();

        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          groupMetadata: async (jid) => jid === groupJid ? {
            id: groupJid,
            subject: 'EMT',
            participants: [
              { id: adminJid, admin: 'admin' },
              { id: memberJid, admin: null }
            ]
          } : null,
          groupFetchAllParticipating: async () => ({
            [groupJid]: {
              id: groupJid,
              subject: 'EMT',
              participants: [
                { id: adminJid, admin: 'admin' },
                { id: memberJid, admin: null }
              ]
            }
          }),
          sendMessage: async () => ({ key: { id: 'm_dm' } })
        };

        const poll = {
          remoteJid: groupJid,
          name: 'EMT 7pm',
          when: 'Today 7:00pm',
          size: 8,
          status: 'active',
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave']
        };
        const ctx = {
          activePolls: new Map([['poll_emt', poll]]),
          persistPolls: () => {},
          messageStore: new Map()
        };

        const denied = await handleLineupCommand(
          mockSock,
          '!setlineup --group=EMT 7pm Court 1: Alice & Bob vs Charlie & Dave',
          memberJid,
          'Member',
          memberJid,
          null,
          ctx
        );
        assert.match(denied, /Only group admins/i);

        const dmSet = await handleLineupCommand(
          mockSock,
          '!setlineup --group=EMT 7pm Court 1: Alice & Bob vs Charlie & Dave',
          dmChatId,
          'Admin',
          adminJid,
          null,
          ctx
        );
        assert.match(dmSet, /Set lineup for "EMT 7pm" in \*EMT\*/);
        assert.equal(poll.lastSchedule.sets[0].courts.length, 1);

        const toolAppend = await executeLineupTool(
          mockSock,
          'parse_lineup',
          {
            group: 'EMT',
            pollName: '7pm',
            append: true,
            text: 'Court 2: Eve & Frank vs Grace & Henry'
          },
          'Admin',
          dmChatId,
          { key: { remoteJid: dmChatId, participant: adminJid, id: 'm_tool' } },
          ctx
        );
        assert.match(toolAppend, /Successfully appended to lineup/);
        assert.equal(poll.lastSchedule.sets[0].courts.length, 2);
      } finally {
        groupsConfig.isSuperAdmin = origIsSuper;
        if (origRaw) groupsConfig.saveRawConfig(origRaw);
        groupsConfig.reloadConfig();
        getGroupMetadataCache().clear();
      }
    });

    it('ignores and rejects lineupGeneration=none polls in passive parsing, !setlineup, !appendlineup, and parse_lineup while matching manual polls', async () => {
      const { parseLineupWithLLM } = require('../lib/commands/lineupCommands');
      const { handleGroupLineup } = require('../index');
      const groupJid = '120363555555555557@g.us';
      const senderJid = '11111111111@s.whatsapp.net';

      const nonePoll = {
        remoteJid: groupJid,
        name: 'Social Hit 7pm',
        when: 'Today 7:00pm',
        size: 4,
        status: 'filled',
        lineupGeneration: 'none',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
        lastSchedule: null
      };
      const manualPoll = {
        remoteJid: groupJid,
        name: 'Competitive Doubles 7pm',
        when: 'Today 7:00pm',
        size: 4,
        status: 'filled',
        lineupGeneration: 'manual',
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
        lastSchedule: null
      };

      // 1. Only a 'none' poll in chat: findBestMatchingPollForLineup, parseLineupWithLLM, handleGroupLineup, !setlineup, !appendlineup, parse_lineup
      const noneOnlyPolls = new Map([['poll_none_only', nonePoll]]);
      const matchNone = findBestMatchingPollForLineup({
        activePolls: noneOnlyPolls,
        latestPollIdByChat: new Map([[groupJid, 'poll_none_only']]),
        chatId: groupJid,
        lineup: { time: '7pm', players: ['Alice', 'Bob', 'Charlie', 'Dave'] }
      });
      assert.equal(matchNone?.targetPollId || null, null);

      const llmNone = await parseLineupWithLLM('Alice & Bob vs Charlie & Dave at 7pm', groupJid, noneOnlyPolls, 'Alice');
      assert.equal(llmNone, null);

      const sentReactions = [];
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          sentReactions.push({ jid, content });
          return { key: { id: 'react_1' } };
        }
      };
      const groupNoneRes = await handleGroupLineup(
        mockSock,
        'Court 1: Alice & Bob vs Charlie & Dave',
        groupJid,
        'Alice',
        { key: { remoteJid: groupJid, id: 'msg_none_grp' } },
        { activePolls: noneOnlyPolls, latestPollIdByChat: new Map([[groupJid, 'poll_none_only']]), persistPolls: () => {}, messageStore: new Map() }
      );
      assert.equal(groupNoneRes, null);
      assert.equal(sentReactions.length, 0);

      const ctxNoneOnly = {
        activePolls: noneOnlyPolls,
        latestPollIdByChat: new Map([[groupJid, 'poll_none_only']]),
        persistPolls: () => {},
        messageStore: new Map()
      };
      const setErrExplicit = await handleLineupCommand(
        mockSock,
        '!setlineup poll_none_only Court 1: Alice & Bob vs Charlie & Dave',
        groupJid,
        'Alice',
        senderJid,
        null,
        ctxNoneOnly
      );
      assert.match(setErrExplicit, /lineup handling is disabled|lineups=none/i);

      const appendErrChat = await handleLineupCommand(
        mockSock,
        '!appendlineup Court 2: Eve & Frank vs Grace & Henry',
        groupJid,
        'Alice',
        senderJid,
        null,
        ctxNoneOnly
      );
      assert.match(appendErrChat, /lineup handling is disabled|lineups=none/i);

      const toolErrExplicit = await executeLineupTool(
        mockSock,
        'parse_lineup',
        { pollName: 'Social Hit', text: 'Court 1: Alice & Bob vs Charlie & Dave' },
        'Alice',
        groupJid,
        { key: { remoteJid: groupJid, participant: senderJid, id: 'm_none_tool' } },
        ctxNoneOnly
      );
      assert.match(toolErrExplicit, /lineup handling is disabled|lineups=none/i);
      assert.equal(nonePoll.lastSchedule, null);

      // 2. When both 'none' and 'manual' polls exist, passive matching & tools choose 'manual' poll
      const mixedPolls = new Map([
        ['poll_none_only', nonePoll],
        ['poll_manual_target', manualPoll]
      ]);
      const matchMixed = findBestMatchingPollForLineup({
        activePolls: mixedPolls,
        latestPollIdByChat: new Map([[groupJid, 'poll_none_only']]),
        chatId: groupJid,
        lineup: { time: '7pm', players: ['Alice', 'Bob', 'Charlie', 'Dave'] }
      });
      assert.ok(matchMixed);
      assert.equal(matchMixed.targetPollId, 'poll_manual_target');
    });

    it('handleManualLineup assigns Ball Duty immediately without ensureRated and preserves !ballduty swap across edits', async () => {
      const pairHistory = require('../lib/pairHistory');
      const groupJid = '120363555555555558@g.us';
      const origEnsureRated = ratings.ensureRated;
      let ensureRatedCalled = false;
      ratings.ensureRated = async () => {
        ensureRatedCalled = true;
      };

      try {
        pairHistory.reset(groupJid);
        const targetPoll = {
          remoteJid: groupJid,
          name: 'Manual Ball Duty Poll',
          when: 'Today 7pm',
          size: 8,
          status: 'filled',
          lineupGeneration: 'manual',
          prebookedCourts: [{ court: 'Court 1', player: 'Alice' }],
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
          lastSchedule: null
        };
        const ctx = {
          activePolls: new Map([['poll_bd_manual', targetPoll]]),
          latestPollIdByChat: new Map([[groupJid, 'poll_bd_manual']]),
          persistPolls: () => {},
          messageStore: new Map()
        };
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          sendMessage: async () => ({ key: { id: 'react_bd' } })
        };

        // 1. Initial manual lineup assigns Ball Duty onto lastSchedule & pairHistory
        await handleManualLineup(
          mockSock,
          groupJid,
          'Alice',
          {
            time: '7pm',
            players: ['Alice', 'Bob', 'Charlie', 'Dave'],
            sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
          },
          { key: { remoteJid: groupJid, id: 'm_bd_1' } },
          'Court 1: Alice & Bob vs Charlie & Dave',
          ctx
        );
        assert.equal(ensureRatedCalled, false);
        assert.ok(targetPoll.lastSchedule.sets[0].courts[0].ballDuty?.playerName);
        assert.equal(targetPoll.lastSchedule.ballDuty.length, 1);

        // 2. Swap ball duty to a different player via pairHistory.reassignBallDuty
        const initialDutyPlayer = targetPoll.lastSchedule.sets[0].courts[0].ballDuty.playerName;
        const swappedTarget = ['Bob', 'Charlie', 'Dave'].find((p) => p !== initialDutyPlayer);
        const swapRes = pairHistory.reassignBallDuty({ chatId: groupJid, pollId: 'poll_bd_manual', playerQuery: swappedTarget });
        assert.equal(swapRes.ok, true);

        // 3. Append Court 2 -> Court 1 keeps swapped player, Court 2 gets assigned a player
        await handleManualLineup(
          mockSock,
          groupJid,
          'Alice',
          {
            time: '7pm',
            players: ['Eve', 'Frank', 'Grace', 'Henry'],
            sets: [{ set: 1, courts: [{ court: 2, teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Henry'] }] }]
          },
          { key: { remoteJid: groupJid, id: 'm_bd_2' } },
          '!appendlineup Court 2: Eve & Frank vs Grace & Henry',
          ctx,
          { append: true, targetPollId: 'poll_bd_manual', targetPollState: targetPoll }
        );
        assert.equal(targetPoll.lastSchedule.sets[0].courts[0].ballDuty.playerName, swappedTarget);
        assert.ok(targetPoll.lastSchedule.sets[0].courts[1].ballDuty?.playerName);

        // 4. Non-append edit removing swappedTarget from Court 1 -> re-assigns Court 1 to an active player on Court 1
        const remainingPlayers = ['Alice', 'Bob', 'Charlie', 'Dave'].filter((p) => p !== swappedTarget).concat(['Zack']);
        await handleManualLineup(
          mockSock,
          groupJid,
          'Alice',
          {
            time: '7pm',
            players: remainingPlayers,
            sets: [{ set: 1, courts: [{ court: 1, teamA: remainingPlayers.slice(0, 2), teamB: remainingPlayers.slice(2, 4) }] }]
          },
          { key: { remoteJid: groupJid, id: 'm_bd_3' } },
          `!setlineup Court 1: ${remainingPlayers[0]} & ${remainingPlayers[1]} vs ${remainingPlayers[2]} & ${remainingPlayers[3]}`,
          ctx,
          { targetPollId: 'poll_bd_manual', targetPollState: targetPoll }
        );
        assert.notEqual(targetPoll.lastSchedule.sets[0].courts[0].ballDuty.playerName, swappedTarget);
        assert.ok(remainingPlayers.includes(targetPoll.lastSchedule.sets[0].courts[0].ballDuty.playerName));
      } finally {
        ratings.ensureRated = origEnsureRated;
        pairHistory.reset(groupJid);
        for (const sub of ['pair-history', 'player-activity']) {
          const fp = path.join(DATA_DIR, sub, `${groupJid}.json`);
          try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
        }
      }
    });

    describe('!publishlineup / !postlineup', () => {
      it('parses !publishlineup and !postlineup options and targets', () => {
        assert.deepEqual(parsePublishLineupCommand('!publishlineup'), {
          command: 'publishlineup',
          groupQuery: null,
          pollTarget: null,
          textOnly: false
        });
        assert.deepEqual(parsePublishLineupCommand('!postlineup 7pm --text'), {
          command: 'postlineup',
          groupQuery: null,
          pollTarget: '7pm',
          textOnly: true
        });
        assert.deepEqual(parsePublishLineupCommand('!publishlineup --group="EMT" --poll=rec_1'), {
          command: 'publishlineup',
          groupQuery: 'EMT',
          pollTarget: 'rec_1',
          textOnly: false
        });
        assert.equal(parsePublishLineupCommand('!matchups 7pm'), null);
      });

      it('re-publishes the saved manual lineup infographic on demand for a fallback poll', async () => {
        const pairHistory = require('../lib/pairHistory');
        const groupJid = '120363888888888801@g.us';
        const senderJid = '99999999901@s.whatsapp.net';
        pairHistory.reset(groupJid);

        const sentPayloads = [];
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          sendMessage: async (jid, payload) => {
            sentPayloads.push({ jid, payload });
            return { key: { remoteJid: jid, id: `sent_${sentPayloads.length}`, fromMe: true } };
          }
        };

        const targetPoll = {
          remoteJid: groupJid,
          name: 'Evening Doubles 7pm',
          when: 'Tomorrow 7:00pm',
          playAt: '2026-12-17T03:00:00.000Z', // Tomorrow 7:00 PM PST
          size: 4,
          status: 'filled',
          lineupGeneration: 'fallback',
          lineupLeadTime: 30,
          lineupReminderSent: true,
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
          lastSchedule: null
        };
        const ctx = {
          activePolls: new Map([['poll_fallback_pub', targetPoll]]),
          latestPollIdByChat: new Map([[groupJid, 'poll_fallback_pub']]),
          persistPolls: () => {},
          messageStore: new Map()
        };

        try {
          // Record manual lineup message (e.g. posted in chat for a fallback poll)
          await handleManualLineup(
            mockSock,
            groupJid,
            'Alice',
            {
              time: '7pm',
              players: ['Alice', 'Bob', 'Charlie', 'Dave'],
              sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
            },
            { key: { remoteJid: groupJid, id: 'manual_msg_1' } },
            'Court 1: Alice & Bob vs Charlie & Dave',
            ctx
          );
          sentPayloads.length = 0; // ignore 🤖 reaction

          // Any group member (not admin) can publish the saved manual lineup infographic on demand
          const msg = { key: { remoteJid: groupJid, participant: senderJid, id: 'cmd_pub_1' } };
          const res = await routeCommand(mockSock, '!publishlineup', groupJid, 'Bob', msg, ctx);
          assert.equal(res, '');

          const imageMsgs = sentPayloads.filter((s) => Buffer.isBuffer(s.payload?.image));
          assert.equal(imageMsgs.length, 1);
          assert.equal(imageMsgs[0].jid, groupJid);
          assert.match(imageMsgs[0].payload.caption, /Matchups & Ball Duty/);
          assert.match(imageMsgs[0].payload.caption, /Ball Duty:/);

          // Plain text via !postlineup --text preserves exact manual pairings
          sentPayloads.length = 0;
          const textRes = await routeCommand(mockSock, '!postlineup 7pm --text', groupJid, 'Bob', msg, ctx);
          assert.equal(textRes, '');
          const textMsgs = sentPayloads.filter((s) => typeof s.payload?.text === 'string');
          assert.equal(textMsgs.length, 1);
          assert.match(textMsgs[0].payload.text, /Alice & Bob vs Charlie & Dave/);
        } finally {
          pairHistory.reset(groupJid);
          for (const sub of ['pair-history', 'player-activity']) {
            const fp = path.join(DATA_DIR, sub, `${groupJid}.json`);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
          }
        }
      });

      it('publishes infographic when quoting a manual lineup message or targeting a multi_time slot', async () => {
        const pairHistory = require('../lib/pairHistory');
        const groupJid = '120363888888888802@g.us';
        const senderJid = '99999999902@s.whatsapp.net';
        pairHistory.reset(groupJid);

        const sentPayloads = [];
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          sendMessage: async (jid, payload) => {
            sentPayloads.push({ jid, payload });
            return { key: { remoteJid: jid, id: `sent_m_${sentPayloads.length}`, fromMe: true } };
          }
        };

        const slot8 = {
          label: '8:00 AM',
          timeDisplay: '8:00 AM',
          dayDisplay: 'Saturday',
          status: 'resolved',
          manualLineupPosted: true,
          manualLineupText: '8am\nCourt 1: Alice & Bob vs Charlie & Dave',
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
          lastSchedule: {
            type: 'doubles',
            sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
          }
        };
        const slot930 = {
          label: '9:30 AM',
          timeDisplay: '9:30 AM',
          dayDisplay: 'Saturday',
          status: 'resolved',
          manualLineupPosted: true,
          manualLineupText: '9:30am\nCourt 2: Eve & Frank vs Grace & Henry',
          lastPlayers: ['Eve', 'Frank', 'Grace', 'Henry'],
          lastSchedule: {
            type: 'doubles',
            sets: [{ set: 1, courts: [{ court: 2, teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Henry'] }] }]
          }
        };
        const multiPoll = {
          remoteJid: groupJid,
          type: 'multi_time',
          name: 'Weekend Sessions',
          when: 'Saturday 8am, 9:30am',
          status: 'resolved',
          lineupGeneration: 'fallback',
          timeSlots: [slot8, slot930]
        };
        const ctx = {
          activePolls: new Map([['poll_multi_pub', multiPoll]]),
          latestPollIdByChat: new Map([[groupJid, 'poll_multi_pub']]),
          persistPolls: () => {},
          messageStore: new Map()
        };

        try {
          // 1. Target specific multi_time slot
          const msgSlot = { key: { remoteJid: groupJid, participant: senderJid, id: 'cmd_slot_pub' } };
          const resSlot = await routeCommand(mockSock, '!publishlineup 9:30am --text', groupJid, 'Eve', msgSlot, ctx);
          assert.equal(resSlot, '');
          assert.equal(sentPayloads.length, 1);
          assert.match(sentPayloads[0].payload.text, /9:30 AM/);
          assert.match(sentPayloads[0].payload.text, /Eve & Frank vs Grace & Henry/);

          // 2. Quote a manual lineup message without passing pollTarget
          sentPayloads.length = 0;
          const quoteMsg = {
            key: { remoteJid: groupJid, participant: senderJid, id: 'cmd_quote_pub' },
            message: {
              extendedTextMessage: {
                text: '!publishlineup --text',
                contextInfo: {
                  stanzaId: 'quoted_lineup_1',
                  participant: senderJid,
                  quotedMessage: { conversation: '8am\nCourt 1: Alice & Bob vs Charlie & Dave' }
                }
              }
            }
          };
          const resQuote = await routeCommand(mockSock, '!publishlineup --text', groupJid, 'Alice', quoteMsg, ctx);
          assert.equal(resQuote, '');
          assert.equal(sentPayloads.length, 1);
          assert.match(sentPayloads[0].payload.text, /8:00 AM/);
          assert.match(sentPayloads[0].payload.text, /Alice & Bob vs Charlie & Dave/);
        } finally {
          pairHistory.reset(groupJid);
          for (const sub of ['pair-history', 'player-activity']) {
            const fp = path.join(DATA_DIR, sub, `${groupJid}.json`);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
          }
        }
      });

      it('returns a helpful message when no poll has a saved lineup and supports DM --group', async () => {
        const origRaw = groupsConfig.loadRawConfig();
        const origIsSuper = groupsConfig.isSuperAdmin;
        const groupJid = '120363888888888803@g.us';
        const adminJid = '33333333399@s.whatsapp.net';
        const memberJid = '44444444499@s.whatsapp.net';

        try {
          groupsConfig.saveRawConfig({
            groups: { [groupJid]: { name: 'EMT', alias: 'emt', sport: 'tennis' } }
          });
          groupsConfig.reloadConfig();
          groupsConfig.isSuperAdmin = () => false;
          getGroupMetadataCache().clear();

          const sentPayloads = [];
          const mockSock = {
            user: { id: 'bot@s.whatsapp.net' },
            groupMetadata: async (jid) => jid === groupJid ? {
              id: groupJid,
              subject: 'EMT',
              participants: [
                { id: adminJid, admin: 'admin' },
                { id: memberJid, admin: null }
              ]
            } : null,
            groupFetchAllParticipating: async () => ({}),
            sendMessage: async (jid, payload) => {
              sentPayloads.push({ jid, payload });
              return { key: { remoteJid: jid, id: `sent_dm_${sentPayloads.length}`, fromMe: true } };
            }
          };

          const emptyCtx = { activePolls: new Map(), latestPollIdByChat: new Map(), persistPolls: () => {}, messageStore: new Map() };
          const emptyRes = await handlePublishLineupCommand(mockSock, '!publishlineup', groupJid, 'Alice', adminJid, null, emptyCtx);
          assert.match(emptyRes, /No saved lineup found/);

          // DM non-admin rejected
          const dmMemberRes = await handlePublishLineupCommand(mockSock, '!publishlineup --group=EMT', memberJid, 'Bob', memberJid, null, emptyCtx);
          assert.match(dmMemberRes, /Only group admins/);

          // DM admin publishes into target group and gets DM confirmation
          const pollWithLineup = {
            remoteJid: groupJid,
            name: 'DM Pub Test 7pm',
            when: 'Tomorrow 7:00pm',
            playAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
            status: 'resolved',
            manualLineupPosted: true,
            lastSchedule: {
              type: 'doubles',
              sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
            }
          };
          const dmCtx = { activePolls: new Map([['poll_dm_pub', pollWithLineup]]), latestPollIdByChat: new Map([[groupJid, 'poll_dm_pub']]), persistPolls: () => {}, messageStore: new Map() };
          const dmAdminRes = await handlePublishLineupCommand(mockSock, '!publishlineup --group=EMT --text', adminJid, 'Admin', adminJid, null, dmCtx);
          assert.match(dmAdminRes, /Published lineup infographic.*EMT/);
          assert.equal(sentPayloads.length, 1);
          assert.equal(sentPayloads[0].jid, groupJid);
          assert.match(sentPayloads[0].payload.text, /Alice & Bob vs Charlie & Dave/);
        } finally {
          groupsConfig.saveRawConfig(origRaw);
          groupsConfig.reloadConfig();
          groupsConfig.isSuperAdmin = origIsSuper;
          getGroupMetadataCache().clear();
        }
      });
    });

    describe('Full & partial manual lineup parsing, silent court corrections, placeholders, and mentions', () => {
      it('parses standalone court headers, multiline vs, placeholders (?, need 1, TBD), and multi-word roster mentions', () => {
        const { parseLineup } = require('../lib/lineupParser');
        const { expandMentionsInLineupText } = require('../lib/commands/lineupCommands');
        const namesStore = require('../lib/names');

        // 1. Standalone court header line above players
        const twoLine = parseLineup('Court 2\nEve & Bob vs Grace & Henry');
        assert.ok(twoLine);
        assert.equal(twoLine.hasExplicitCourtNumbers, true);
        assert.equal(twoLine.sets[0].courts[0].court, 2);
        assert.deepEqual(twoLine.sets[0].courts[0].teamA, ['Eve', 'Bob']);
        assert.deepEqual(twoLine.sets[0].courts[0].teamB, ['Grace', 'Henry']);

        // 2. Multiline "vs" split
        const multiVs = parseLineup('Court 3\nAlice & Dave\nvs\nCharlie & Frank');
        assert.ok(multiVs);
        assert.equal(multiVs.sets[0].courts[0].court, 3);
        assert.deepEqual(multiVs.sets[0].courts[0].teamA, ['Alice', 'Dave']);
        assert.deepEqual(multiVs.sets[0].courts[0].teamB, ['Charlie', 'Frank']);

        // 3. Explicit open-spot placeholders ("?", "(need 1)", "TBD")
        const qPlaceholder = parseLineup('Court 5 7pm: Alice & Bob vs Charlie & ?');
        assert.ok(qPlaceholder);
        assert.equal(qPlaceholder.hasExplicitPlaceholders, true);
        assert.deepEqual(qPlaceholder.players, ['Alice', 'Bob', 'Charlie']);
        assert.deepEqual(qPlaceholder.sets[0].courts[0].teamB, ['Charlie', 'TBD']);

        const needOne = parseLineup('Court 5: Alice & Bob vs Charlie (need 1)');
        assert.ok(needOne);
        assert.equal(needOne.hasExplicitPlaceholders, true);
        assert.deepEqual(needOne.players, ['Alice', 'Bob', 'Charlie']);
        assert.deepEqual(needOne.sets[0].courts[0].teamB, ['Charlie', 'TBD']);

        const singlesOpen = parseLineup('Court 1: Alice vs TBD');
        assert.ok(singlesOpen);
        assert.equal(singlesOpen.type, 'singles');
        assert.equal(singlesOpen.hasExplicitPlaceholders, true);
        assert.deepEqual(singlesOpen.players, ['Alice']);
        assert.deepEqual(singlesOpen.sets[0].courts[0].teamB, ['TBD']);

        // 4. Expand @digits WhatsApp mentions and parse multi-word roster players cleanly
        const lid1 = '991100010001@lid';
        const lid2 = '991100010002@lid';
        const lid3 = '991100010003@lid';
        const lid4 = '991100010004@lid';
        namesStore.setName(lid1, 'Srinivas Chinnamalli');
        namesStore.setName(lid2, 'Vikram Takru');
        namesStore.setName(lid3, 'Ghufran Ahmed');
        namesStore.setName(lid4, 'Pramod Immaneni');
        const expanded = expandMentionsInLineupText(
          'Court 6: @991100010001 @991100010002 vs @991100010003 @991100010004',
          null,
          null
        );
        assert.equal(expanded, 'Court 6: Srinivas Chinnamalli Vikram Takru vs Ghufran Ahmed Pramod Immaneni');
        const parsedMentions = parseLineup(expanded, ['Srinivas Chinnamalli', 'Vikram Takru', 'Ghufran Ahmed', 'Pramod Immaneni']);
        assert.ok(parsedMentions);
        assert.equal(parsedMentions.sets[0].courts[0].court, 6);
        assert.deepEqual(parsedMentions.sets[0].courts[0].teamA, ['Srinivas Chinnamalli', 'Vikram Takru']);
        assert.deepEqual(parsedMentions.sets[0].courts[0].teamB, ['Ghufran Ahmed', 'Pramod Immaneni']);
      });

      it('handles silent court correction/swap and player substitution without change keyword via handleGroupLineup', async () => {
        const { handleGroupLineup } = require('../index');
        const pairHistory = require('../lib/pairHistory');
        const groupJid = '120363888888888811@g.us';
        pairHistory.reset(groupJid);

        const poll = {
          remoteJid: groupJid,
          name: 'Evening Doubles 7pm',
          when: 'Today 7:00pm',
          size: 8,
          status: 'resolved',
          lineupGeneration: 'manual',
          manualLineupPosted: true,
          manualLineupText: 'Court 1: Alice & Dave vs Charlie & Frank\nCourt 2: Eve & Henry vs Grace & Bob',
          lastPlayers: ['Alice', 'Dave', 'Charlie', 'Frank', 'Eve', 'Henry', 'Grace', 'Bob'],
          lastSchedule: {
            type: 'doubles',
            time: '7:00pm',
            players: ['Alice', 'Dave', 'Charlie', 'Frank', 'Eve', 'Henry', 'Grace', 'Bob'],
            sets: [{
              set: 1,
              courts: [
                { court: 1, teamA: ['Alice', 'Dave'], teamB: ['Charlie', 'Frank'], ballDuty: { court: '1', playerId: 'Alice', playerName: 'Alice' } },
                { court: 2, teamA: ['Eve', 'Henry'], teamB: ['Grace', 'Bob'], ballDuty: { court: '2', playerId: 'Henry', playerName: 'Henry' } }
              ]
            }]
          }
        };

        const ctx = {
          activePolls: new Map([['poll_2ct', poll]]),
          latestPollIdByChat: new Map([[groupJid, 'poll_2ct']]),
          persistPolls: () => {},
          messageStore: new Map()
        };
        const reactions = [];
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          sendMessage: async (jid, payload) => {
            if (payload?.react) reactions.push(payload.react.text);
            return { key: { id: 'r_upsert' } };
          }
        };

        try {
          // 1. Silent swap on Court 2 (no "change" keyword, Court 2 on its own header line)
          const handled1 = await handleGroupLineup(
            mockSock,
            'Court 2\nEve & Bob vs Grace & Henry',
            groupJid,
            'Eve',
            { key: { remoteJid: groupJid, id: 'm_swap_1' } },
            ctx
          );
          assert.equal(handled1, true);
          assert.equal(poll.lastSchedule.sets[0].courts.length, 2, 'should update Court 2 in place instead of creating Court 3');
          assert.deepEqual(poll.lastSchedule.sets[0].courts[0].teamA, ['Alice', 'Dave']);
          assert.deepEqual(poll.lastSchedule.sets[0].courts[0].teamB, ['Charlie', 'Frank']);
          assert.equal(poll.lastSchedule.sets[0].courts[0].ballDuty.playerName, 'Alice');
          assert.equal(poll.lastSchedule.sets[0].courts[1].court, 2);
          assert.deepEqual(poll.lastSchedule.sets[0].courts[1].teamA, ['Eve', 'Bob']);
          assert.deepEqual(poll.lastSchedule.sets[0].courts[1].teamB, ['Grace', 'Henry']);
          assert.equal(poll.lastSchedule.sets[0].courts[1].ballDuty.playerName, 'Henry');

          // 2. Player substitution on Court 2 (ZackSub replaces Henry who had Ball Duty)
          const handled2 = await handleGroupLineup(
            mockSock,
            'Court 2\nEve & Bob vs Grace & ZackSub',
            groupJid,
            'Eve',
            { key: { remoteJid: groupJid, id: 'm_sub_2' } },
            ctx
          );
          assert.equal(handled2, true);
          assert.equal(poll.lastSchedule.sets[0].courts.length, 2);
          assert.deepEqual(poll.lastSchedule.sets[0].courts[1].teamB, ['Grace', 'ZackSub']);
          assert.equal(poll.lastPlayers.includes('Henry'), false, 'subbed-out player should be removed from lastPlayers');
          assert.equal(poll.lastPlayers.includes('ZackSub'), true, 'subbed-in player should be included in lastPlayers');
          assert.notEqual(poll.lastSchedule.sets[0].courts[1].ballDuty.playerName, 'Henry');
          assert.ok(['Eve', 'Bob', 'Grace', 'ZackSub'].includes(poll.lastSchedule.sets[0].courts[1].ballDuty.playerName));
          assert.equal(reactions.length, 2);
        } finally {
          pairHistory.reset(groupJid);
          for (const sub of ['pair-history', 'player-activity']) {
            const fp = path.join(DATA_DIR, sub, `${groupJid}.json`);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
          }
        }
      });

      it('merges court-by-court posts and separate Set 2 posts automatically without --append', async () => {
        const { handleGroupLineup } = require('../index');
        const pairHistory = require('../lib/pairHistory');
        const groupJid = '120363888888888812@g.us';
        pairHistory.reset(groupJid);

        const poll = {
          remoteJid: groupJid,
          name: 'Incremental 8p Doubles',
          when: 'Tomorrow 7:00pm',
          size: 8,
          status: 'active',
          lineupGeneration: 'manual',
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave', 'Eve', 'Frank', 'Grace', 'Henry'],
          lastSchedule: null
        };
        const ctx = {
          activePolls: new Map([['poll_inc', poll]]),
          latestPollIdByChat: new Map([[groupJid, 'poll_inc']]),
          persistPolls: () => {},
          messageStore: new Map()
        };
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          sendMessage: async () => ({ key: { id: 'r_inc' } })
        };

        try {
          // 1. Court 1 posted first -> keeps poll active (4/8)
          await handleGroupLineup(
            mockSock,
            'Court 1: Alice & Bob vs Charlie & Dave',
            groupJid,
            'Alice',
            { key: { remoteJid: groupJid, id: 'inc_1' } },
            ctx
          );
          assert.equal(poll.status, 'active');
          assert.equal(poll.lastSchedule.sets[0].courts.length, 1);
          assert.equal(poll.lastPlayers.length, 4);

          // 2. Court 2 posted later without --append -> merges alongside Court 1 and resolves poll (8/8)
          await handleGroupLineup(
            mockSock,
            'Court 2\nEve & Frank vs Grace & Henry',
            groupJid,
            'Eve',
            { key: { remoteJid: groupJid, id: 'inc_2' } },
            ctx
          );
          assert.equal(poll.status, 'resolved');
          assert.equal(poll.lastSchedule.sets[0].courts.length, 2);
          assert.equal(poll.lastPlayers.length, 8);

          // 3. Set 2 posted later without --append -> adds Set 2 while keeping Set 1 intact
          await handleGroupLineup(
            mockSock,
            'Set 2:\nCourt 1: Alice & Charlie vs Bob & Dave',
            groupJid,
            'Alice',
            { key: { remoteJid: groupJid, id: 'inc_3' } },
            ctx
          );
          assert.equal(poll.lastSchedule.sets.length, 2);
          assert.equal(poll.lastSchedule.sets[0].courts.length, 2);
          assert.equal(poll.lastSchedule.sets[1].set, 2);
          assert.deepEqual(poll.lastSchedule.sets[1].courts[0].teamA, ['Alice', 'Charlie']);
        } finally {
          pairHistory.reset(groupJid);
          for (const sub of ['pair-history', 'player-activity']) {
            const fp = path.join(DATA_DIR, sub, `${groupJid}.json`);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
          }
        }
      });

      it('preserves explicit open-spot placeholders without auto-reconciling creator/TBD ball duty, and excludes already-seated creator on Court 2', async () => {
        const { handleGroupLineup } = require('../index');
        const pairHistory = require('../lib/pairHistory');
        const groupJid = '120363888888888813@g.us';
        pairHistory.reset(groupJid);

        const poll = {
          remoteJid: groupJid,
          name: 'Open Spot Poll',
          when: 'Tomorrow 8:00pm',
          size: 4,
          status: 'active',
          lineupGeneration: 'manual',
          creator: { name: 'Pramod', jid: 'pramod@s.whatsapp.net' },
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Pramod'],
          lastSchedule: null
        };
        const poll8 = {
          remoteJid: groupJid,
          name: 'Two Court Poll',
          when: 'Tomorrow 6:00pm',
          size: 8,
          status: 'active',
          lineupGeneration: 'manual',
          creator: { name: 'Alice', jid: 'alice@s.whatsapp.net' },
          lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave', 'Eve', 'Frank', 'Grace', 'Henry'],
          lastSchedule: {
            type: 'doubles',
            time: '6:00pm',
            players: ['Alice', 'Bob', 'Charlie', 'Dave'],
            sets: [{ set: 1, courts: [{ court: 1, teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
          }
        };
        const ctx = {
          activePolls: new Map([
            ['poll_open_tbd', poll],
            ['poll_two_ct', poll8]
          ]),
          latestPollIdByChat: new Map([[groupJid, 'poll_open_tbd']]),
          persistPolls: () => {},
          messageStore: new Map()
        };
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          sendMessage: async () => ({ key: { id: 'r_tbd' } })
        };

        try {
          // 1. "(need 1)" keeps TBD and does NOT auto-add poll creator Pramod, keeps poll active, and avoids TBD ball duty
          await handleGroupLineup(
            mockSock,
            'Court 1 8pm: Alice & Bob vs Charlie (need 1)',
            groupJid,
            'Alice',
            { key: { remoteJid: groupJid, id: 'tbd_1' } },
            ctx
          );
          assert.equal(poll.status, 'active');
          assert.deepEqual(poll.lastPlayers, ['Alice', 'Bob', 'Charlie']);
          assert.deepEqual(poll.lastSchedule.sets[0].courts[0].teamB, ['Charlie', 'TBD']);
          assert.notEqual(poll.lastSchedule.sets[0].courts[0].ballDuty?.playerName, 'TBD');
          assert.ok(['Alice', 'Bob', 'Charlie'].includes(poll.lastSchedule.sets[0].courts[0].ballDuty?.playerName));

          // 2. Quoted poll targeting works even when guests/subs have low voter overlap
          const quotedMsg = {
            key: { remoteJid: groupJid, id: 'quoted_guest_1' },
            message: {
              extendedTextMessage: {
                text: 'Court 1: GuestAlpha & GuestBeta vs GuestGamma & GuestDelta',
                contextInfo: { stanzaId: 'poll_open_tbd' }
              }
            }
          };
          await handleGroupLineup(mockSock, 'Court 1: GuestAlpha & GuestBeta vs GuestGamma & GuestDelta', groupJid, 'Alice', quotedMsg, ctx);
          assert.equal(poll.status, 'resolved');
          assert.deepEqual(poll.lastPlayers, ['GuestAlpha', 'GuestBeta', 'GuestGamma', 'GuestDelta']);

          // 3. Reconciling 3-player Court 2 when creator Alice is already on Court 1 picks Henry instead of duplicating Alice
          await handleGroupLineup(
            mockSock,
            'Court 2 6pm: Eve & Frank vs Grace',
            groupJid,
            'Alice',
            { key: { remoteJid: groupJid, id: 'reconcile_ct2' } },
            ctx
          );
          assert.equal(poll8.status, 'resolved');
          assert.deepEqual(poll8.lastSchedule.sets[0].courts[1].teamB, ['Grace', 'Henry']);
          assert.equal(poll8.lastPlayers.filter((p) => p === 'Alice').length, 1);
        } finally {
          pairHistory.reset(groupJid);
          for (const sub of ['pair-history', 'player-activity']) {
            const fp = path.join(DATA_DIR, sub, `${groupJid}.json`);
            try { if (fs.existsSync(fp)) fs.unlinkSync(fp); } catch (_) {}
          }
        }
      });
    });
  });
});
