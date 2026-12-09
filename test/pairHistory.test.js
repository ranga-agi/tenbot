const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const {
  pairsInSchedule,
  recordDraw,
  getPairWeights,
  prune,
  load,
  save,
  pairKey,
  HISTORY_FILE
} = require('../lib/pairHistory');
const {
  LEADERBOARD_NOTIFICATIONS_FILE,
  markLeaderboardMonthPublished
} = require('../lib/stats');
const groupsConfig = require('../lib/groupsConfig');

describe('pairHistory', () => {
  let originalHistory = null;
  let originalNotifications = null;
  let notificationsExisted = false;

  before(() => {
    if (fs.existsSync(HISTORY_FILE)) {
      originalHistory = fs.readFileSync(HISTORY_FILE, 'utf-8');
    }
    notificationsExisted = fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE);
    if (notificationsExisted) {
      originalNotifications = fs.readFileSync(LEADERBOARD_NOTIFICATIONS_FILE, 'utf-8');
    }
  });

  after(() => {
    if (originalHistory !== null) {
      fs.writeFileSync(HISTORY_FILE, originalHistory);
    }
    if (notificationsExisted) {
      fs.writeFileSync(LEADERBOARD_NOTIFICATIONS_FILE, originalNotifications);
    } else if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
      fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
    }
  });

  describe('pairsInSchedule', () => {
    it('should extract partners and opponents when players are plain strings (manual lineups)', () => {
      const schedule = {
        type: 'doubles',
        sets: [
          {
            set: 1,
            courts: [
              {
                court: 1,
                teamA: ['Alice', 'Bob'],
                teamB: ['Charlie', 'Dave']
              }
            ]
          }
        ]
      };

      const { partners, opponents } = pairsInSchedule(schedule);

      assert.deepEqual(partners, [
        ['Alice', 'Bob'],
        ['Charlie', 'Dave']
      ]);

      assert.deepEqual(opponents, [
        ['Alice', 'Charlie'],
        ['Alice', 'Dave'],
        ['Bob', 'Charlie'],
        ['Bob', 'Dave']
      ]);
    });

    it('should extract partners and opponents when players are objects with id', () => {
      const schedule = {
        sets: [
          {
            courts: [
              {
                teamA: [{ id: 'p1', name: 'Alice' }, { id: 'p2', name: 'Bob' }],
                teamB: [{ id: 'p3', name: 'Charlie' }, { id: 'p4', name: 'Dave' }]
              }
            ]
          }
        ]
      };

      const { partners, opponents } = pairsInSchedule(schedule);

      assert.deepEqual(partners, [
        ['p1', 'p2'],
        ['p3', 'p4']
      ]);

      assert.deepEqual(opponents, [
        ['p1', 'p3'],
        ['p1', 'p4'],
        ['p2', 'p3'],
        ['p2', 'p4']
      ]);
    });

    it('should extract player name when player object lacks id property', () => {
      const schedule = {
        sets: [
          {
            courts: [
              {
                teamA: [{ name: 'Alice' }, { name: 'Bob' }],
                teamB: [{ name: 'Charlie' }, { name: 'Dave' }]
              }
            ]
          }
        ]
      };

      const { partners, opponents } = pairsInSchedule(schedule);

      assert.deepEqual(partners, [
        ['Alice', 'Bob'],
        ['Charlie', 'Dave']
      ]);
    });

    it('should extract opponents without partners for singles matches', () => {
      const schedule = {
        type: 'singles',
        sets: [
          {
            set: 1,
            courts: [
              {
                court: 1,
                teamA: ['Alice'],
                teamB: ['Bob']
              }
            ]
          }
        ]
      };

      const { partners, opponents } = pairsInSchedule(schedule);

      assert.deepEqual(partners, []);
      assert.deepEqual(opponents, [['Alice', 'Bob']]);
    });

    it('should never produce null or self-paired entries if players contain invalid data', () => {
      const schedule = {
        sets: [
          {
            courts: [
              {
                teamA: [null, undefined, '', 'Alice'],
                teamB: [{ id: '' }, { name: '   ' }, 'Bob']
              }
            ]
          }
        ]
      };

      const { partners, opponents } = pairsInSchedule(schedule);

      for (const pair of [...partners, ...opponents]) {
        assert.ok(pair[0] && pair[1], 'Pair elements must not be null/empty');
        assert.notEqual(pair[0], pair[1], 'Pair elements must not be equal');
      }
      assert.deepEqual(opponents, [['Alice', 'Bob']]);
    });
  });

  describe('prune and load sanitization', () => {
    it('should drop null pairs and discard empty draws from corrupted history', () => {
      const corruptedDraws = [
        {
          pollId: 'poll_corrupt',
          chatId: 'chat@g.us',
          at: new Date().toISOString(),
          partners: [[null, null], [null, null]],
          opponents: [[null, null], [null, null]]
        },
        {
          pollId: 'poll_mixed',
          chatId: 'chat@g.us',
          at: new Date().toISOString(),
          partners: [[null, null], ['Alice', 'Bob']],
          opponents: [['Alice', 'Charlie'], [null, null]]
        }
      ];

      const cleaned = prune(corruptedDraws);
      assert.equal(cleaned.length, 1);
      assert.equal(cleaned[0].pollId, 'poll_mixed');
      assert.deepEqual(cleaned[0].partners, [['Alice', 'Bob']]);
      assert.deepEqual(cleaned[0].opponents, [['Alice', 'Charlie']]);
    });

    it('should match scores retention policy across calendar months and leaderboard publishing (0, 1, 2)', () => {
      const chatId = 'test_pair_retention@g.us';
      const origGetRetentionMonths = groupsConfig.getScoresRetentionMonths;
      if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
        fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
      }

      try {
        const draws = [
          { pollId: 'p_oct', chatId, at: '2026-10-15T18:00:00Z', partners: [['Alice', 'Bob']], opponents: [] },
          { pollId: 'p_nov', chatId, at: '2026-11-05T18:00:00Z', partners: [['Alice', 'Bob']], opponents: [] },
          { pollId: 'p_dec', chatId, at: '2026-12-05T18:00:00Z', partners: [['Alice', 'Bob']], opponents: [] }
        ];

        // Default (1 month): Nov 5 (more than 21 days old!) + Dec 5 kept on Dec 10 BEFORE Nov leaderboard posts
        groupsConfig.getScoresRetentionMonths = () => 1;
        const dec10 = new Date('2026-12-10T18:00:00Z').getTime();
        let cleaned = prune(draws, dec10, chatId);
        assert.deepEqual(cleaned.map((d) => d.pollId), ['p_nov', 'p_dec']);

        // Once Nov leaderboard posts: Nov draw is removed under retention=1, Dec stays
        markLeaderboardMonthPublished(chatId, '2026-11');
        cleaned = prune(draws, dec10, chatId);
        assert.deepEqual(cleaned.map((d) => d.pollId), ['p_dec']);

        // With retention=2: Nov stays even after Nov leaderboard posts; once Dec ends & Dec leaderboard posts in Jan 2027, Nov is pruned
        groupsConfig.getScoresRetentionMonths = () => 2;
        cleaned = prune(draws, dec10, chatId);
        assert.deepEqual(cleaned.map((d) => d.pollId), ['p_nov', 'p_dec']);

        const jan02 = new Date('2027-01-02T18:00:00Z').getTime();
        cleaned = prune(draws, jan02, chatId);
        assert.deepEqual(cleaned.map((d) => d.pollId), ['p_nov', 'p_dec']);

        markLeaderboardMonthPublished(chatId, '2026-12');
        cleaned = prune(draws, jan02, chatId);
        assert.deepEqual(cleaned.map((d) => d.pollId), ['p_dec']);

        // With retention=0: no draws are kept
        groupsConfig.getScoresRetentionMonths = () => 0;
        assert.deepEqual(prune(draws, jan02, chatId), []);

        save({ draws: [] });
        const count = recordDraw('poll_zero', {
          sets: [{ courts: [{ teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
        }, jan02, chatId);
        assert.equal(count, 0);
      } finally {
        groupsConfig.getScoresRetentionMonths = origGetRetentionMonths;
      }
    });
  });

  describe('recordDraw and getPairWeights', () => {
    it('should record manual string lineups and reflect in getPairWeights', () => {
      const now = Date.now();
      const testPollId = 'test_manual_poll_123';
      const testChatId = 'test_group_pair@g.us';

      const schedule = {
        sets: [
          {
            courts: [
              {
                teamA: ['PlayerA', 'PlayerB'],
                teamB: ['PlayerC', 'PlayerD']
              }
            ]
          }
        ]
      };

      recordDraw(testPollId, schedule, now, testChatId);

      const { partner, opponent } = getPairWeights(now, testChatId);

      const abKey = pairKey('PlayerA', 'PlayerB');
      const acKey = pairKey('PlayerA', 'PlayerC');

      assert.ok(partner.has(abKey), 'PlayerA-PlayerB should have partner weight');
      assert.ok(partner.get(abKey) > 0.99, 'Recent partner weight should be ~1.0');
      assert.ok(opponent.has(acKey), 'PlayerA-PlayerC should have opponent weight');
      assert.ok(opponent.get(acKey) > 0.99, 'Recent opponent weight should be ~1.0');

      // Check group isolation
      const otherGroupWeights = getPairWeights(now, 'other_group@g.us');
      assert.equal(otherGroupWeights.partner.has(abKey), false, 'Should not leak to other group');
    });
  });
});
