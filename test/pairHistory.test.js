const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  pairsInSchedule,
  recordDraw,
  getPairWeights,
  prune,
  pruneExpiredDraws,
  load,
  save,
  reset,
  migrateLegacyHistoryFile,
  getGroupFilePath,
  pairKey,
  getBallDutyStats,
  assignBallDutyForSchedule,
  reassignBallDuty,
  formatBallDutyReport,
  HISTORY_FILE,
  HISTORY_DIR,
  DEFAULT_SCOPE
} = require('../lib/pairHistory');
const {
  LEADERBOARD_NOTIFICATIONS_FILE,
  markLeaderboardMonthPublished
} = require('../lib/stats');
const groupsConfig = require('../lib/groupsConfig');

describe('pairHistory', () => {
  let originalHistory = null;
  let originalDirExists = false;
  const originalGroupFiles = new Map();
  let originalNotifications = null;
  let notificationsExisted = false;

  before(() => {
    if (fs.existsSync(HISTORY_FILE)) {
      originalHistory = fs.readFileSync(HISTORY_FILE, 'utf-8');
    }
    originalDirExists = fs.existsSync(HISTORY_DIR);
    if (originalDirExists) {
      for (const f of fs.readdirSync(HISTORY_DIR)) {
        if (f.endsWith('.json')) {
          originalGroupFiles.set(f, fs.readFileSync(path.join(HISTORY_DIR, f), 'utf-8'));
        }
      }
    }
    notificationsExisted = fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE);
    if (notificationsExisted) {
      originalNotifications = fs.readFileSync(LEADERBOARD_NOTIFICATIONS_FILE, 'utf-8');
    }
  });

  beforeEach(() => {
    reset();
    if (fs.existsSync(HISTORY_FILE)) {
      fs.unlinkSync(HISTORY_FILE);
    }
  });

  after(() => {
    reset();
    if (originalDirExists) {
      fs.mkdirSync(HISTORY_DIR, { recursive: true });
      for (const [f, content] of originalGroupFiles.entries()) {
        fs.writeFileSync(path.join(HISTORY_DIR, f), content);
      }
    } else if (fs.existsSync(HISTORY_DIR)) {
      try { fs.rmdirSync(HISTORY_DIR); } catch (_) {}
    }
    if (originalHistory !== null) {
      fs.writeFileSync(HISTORY_FILE, originalHistory);
    } else if (fs.existsSync(HISTORY_FILE)) {
      fs.unlinkSync(HISTORY_FILE);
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

        save({ draws: [] }, chatId);
        const count = recordDraw('poll_zero', {
          sets: [{ courts: [{ teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
        }, jan02, chatId);
        assert.equal(count, 0);
      } finally {
        groupsConfig.getScoresRetentionMonths = origGetRetentionMonths;
      }
    });
  });

  describe('Per-group storage & legacy migration', () => {
    it('stores each group in its own data/pair-history/<chatId>.json file without cross-group leakage', () => {
      const now = Date.now();
      const groupA = '120363111111111111@g.us';
      const groupB = '120363222222222222@g.us';

      const schedA = {
        sets: [{ courts: [{ teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] }] }]
      };
      const schedB = {
        sets: [{ courts: [{ teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Heidi'] }] }]
      };

      recordDraw('poll_a1', schedA, now, groupA);
      recordDraw('poll_b1', schedB, now, groupB);

      const fileA = getGroupFilePath(groupA);
      const fileB = getGroupFilePath(groupB);
      assert.equal(fileA, path.join(HISTORY_DIR, `${groupA}.json`));
      assert.equal(fileB, path.join(HISTORY_DIR, `${groupB}.json`));
      assert.equal(fs.existsSync(fileA), true);
      assert.equal(fs.existsSync(fileB), true);
      assert.equal(fs.existsSync(HISTORY_FILE), false, 'Should not write to legacy flat file');

      const rawA = JSON.parse(fs.readFileSync(fileA, 'utf-8'));
      const rawB = JSON.parse(fs.readFileSync(fileB, 'utf-8'));
      assert.equal(rawA.draws.length, 1);
      assert.equal(rawA.draws[0].pollId, 'poll_a1');
      assert.equal(rawB.draws.length, 1);
      assert.equal(rawB.draws[0].pollId, 'poll_b1');

      assert.equal(load(now, groupA).draws.length, 1);
      assert.equal(load(now, groupB).draws.length, 1);
      assert.equal(getPairWeights(now, groupA).partner.has(pairKey('Eve', 'Frank')), false);
      assert.equal(getPairWeights(now, groupB).partner.has(pairKey('Alice', 'Bob')), false);
    });

    it('migrates legacy data/pair-history.json into per-group files automatically and deduplicates', () => {
      const now = Date.now();
      const iso1 = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString();
      const iso2 = new Date(now - 1 * 24 * 60 * 60 * 1000).toISOString();
      const groupA = '120363333333333333@g.us';
      const groupB = '120363444444444444@g.us';

      // Pre-existing per-group draw for groupA with the same pollId+at to verify deduplication
      save({
        draws: [
          {
            pollId: 'legacy_a1',
            chatId: groupA,
            at: iso1,
            partners: [['Alice', 'Bob']],
            opponents: [['Alice', 'Charlie']],
            ballDuty: [{ court: 'Court 1', playerId: 'Alice', playerName: 'Alice' }]
          }
        ]
      }, groupA);

      // Legacy flat file containing groupA (duplicate + another draw), groupB, and unscoped draw
      fs.writeFileSync(HISTORY_FILE, JSON.stringify({
        draws: [
          {
            pollId: 'legacy_a1',
            chatId: groupA,
            at: iso1,
            partners: [['Alice', 'Bob']],
            opponents: [['Alice', 'Charlie']],
            ballDuty: [{ court: 'Court 1', playerId: 'Alice', playerName: 'Alice' }]
          },
          {
            pollId: 'legacy_b1',
            chatId: groupB,
            at: iso2,
            partners: [['Eve', 'Frank']],
            opponents: [['Eve', 'Grace']],
            ballDuty: [{ court: 'Court 1', playerId: 'Eve', playerName: 'Eve' }]
          },
          {
            pollId: 'legacy_unscoped',
            chatId: null,
            at: iso2,
            partners: [['X', 'Y']],
            opponents: []
          }
        ]
      }, null, 2));

      const res = migrateLegacyHistoryFile();
      assert.equal(res.migrated, true);
      assert.equal(res.groups, 3);
      assert.equal(res.draws, 3);
      assert.equal(fs.existsSync(HISTORY_FILE), false, 'Legacy file removed after migration');

      const loadedA = load(now, groupA);
      assert.equal(loadedA.draws.length, 1, 'Duplicate draw was not duplicated');
      assert.equal(loadedA.draws[0].ballDuty[0].playerName, 'Alice');

      const loadedB = load(now, groupB);
      assert.equal(loadedB.draws.length, 1);
      assert.equal(loadedB.draws[0].ballDuty[0].playerName, 'Eve');

      const defaultFile = getGroupFilePath(DEFAULT_SCOPE);
      assert.equal(fs.existsSync(defaultFile), true);
      assert.equal(load(now).draws.length, 1);
      assert.equal(load(now).draws[0].pollId, 'legacy_unscoped');
    });

    it('pruneExpiredDraws sweeps all per-group files with each group retention policy', () => {
      const groupKeep = 'test_prune_keep@g.us';
      const groupDrop = 'test_prune_drop@g.us';
      const origGetRetentionMonths = groupsConfig.getScoresRetentionMonths;
      if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
        fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
      }

      try {
        const dec10 = new Date('2026-12-10T18:00:00Z').getTime();
        groupsConfig.getScoresRetentionMonths = (gid) => (gid === groupKeep ? 2 : 1);

        save({
          draws: [
            { pollId: 'keep_nov', chatId: groupKeep, at: '2026-11-05T18:00:00Z', partners: [['A', 'B']], opponents: [] },
            { pollId: 'keep_dec', chatId: groupKeep, at: '2026-12-05T18:00:00Z', partners: [['A', 'B']], opponents: [] }
          ]
        }, groupKeep);

        save({
          draws: [
            { pollId: 'drop_nov', chatId: groupDrop, at: '2026-11-05T18:00:00Z', partners: [['C', 'D']], opponents: [] },
            { pollId: 'drop_dec', chatId: groupDrop, at: '2026-12-05T18:00:00Z', partners: [['C', 'D']], opponents: [] }
          ]
        }, groupDrop);

        markLeaderboardMonthPublished(groupKeep, '2026-11');
        markLeaderboardMonthPublished(groupDrop, '2026-11');

        const pruned = pruneExpiredDraws(dec10);
        assert.equal(pruned, 1);

        const rawKeep = JSON.parse(fs.readFileSync(getGroupFilePath(groupKeep), 'utf-8'));
        const rawDrop = JSON.parse(fs.readFileSync(getGroupFilePath(groupDrop), 'utf-8'));
        assert.deepEqual(rawKeep.draws.map((d) => d.pollId), ['keep_nov', 'keep_dec']);
        assert.deepEqual(rawDrop.draws.map((d) => d.pollId), ['drop_dec']);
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

  describe('Ball Duty tracking & 30-day fair distribution inside per-group pair history', () => {
    it('stores ballDuty in data/pair-history/<chatId>.json, avoids repeat duty within 30 days, and does not double-count on rematch', () => {
      const chatId = 'test_ball_duty_fair@g.us';
      const origGetRetentionMonths = groupsConfig.getScoresRetentionMonths;
      groupsConfig.getScoresRetentionMonths = () => 1;

      try {
        save({ draws: [] }, chatId);
        const baseNow = new Date('2026-12-10T18:00:00Z').getTime();
        const players = ['Alice', 'Bob', 'Charlie', 'Dave'];

        const makeDoublesSchedule = () => ({
          type: 'doubles',
          sets: [
            { set: 1, courts: [{ court: 'Court 1', teamA: [players[0], players[1]], teamB: [players[2], players[3]] }] },
            { set: 2, courts: [{ court: 'Court 1', teamA: [players[0], players[2]], teamB: [players[1], players[3]] }] }
          ]
        });

        const chosenOrder = [];
        for (let s = 0; s < 4; s++) {
          const sched = makeDoublesSchedule();
          const ts = baseNow + s * 3 * 24 * 60 * 60 * 1000;
          const duties = assignBallDutyForSchedule(sched, { chatId, now: ts });
          assert.equal(duties.length, 1);
          assert.equal(sched.sets[0].courts[0].ballDuty.playerName, duties[0].playerName);
          assert.equal(sched.sets[1].courts[0].ballDuty, undefined, 'Set 2 must not get separate Ball Duty');
          chosenOrder.push(duties[0].playerName);
          recordDraw(`poll_bd_${s}`, sched, ts, chatId);
        }

        // Over 4 consecutive sessions, each of the 4 players should have been assigned Ball Duty exactly once
        assert.deepEqual([...new Set(chosenOrder)].sort(), [...players].sort());

        // Verify persisted inside per-group data/pair-history/<chatId>.json draw objects
        const raw = JSON.parse(fs.readFileSync(getGroupFilePath(chatId), 'utf-8'));
        assert.equal(raw.draws.length, 4);
        assert.ok(raw.draws.every((d) => Array.isArray(d.ballDuty) && d.ballDuty.length === 1));

        // Rematch (re-recording same pollId) replaces entry rather than adding a 5th draw
        const rematchSched = makeDoublesSchedule();
        const rematchTs = baseNow + 3 * 3 * 24 * 60 * 60 * 1000 + 60000;
        assignBallDutyForSchedule(rematchSched, { chatId, now: rematchTs, excludePollId: 'poll_bd_3' });
        recordDraw('poll_bd_3', rematchSched, rematchTs, chatId);
        const statsAfterRematch = getBallDutyStats(chatId, { now: rematchTs });
        assert.equal(statsAfterRematch.totalSessions, 4);
        assert.equal(statsAfterRematch.totalAssignedCans, 4);

        // Window expires after >30 days so counts reset to 0 in trailing 30-day stats
        const after35Days = baseNow + 45 * 24 * 60 * 60 * 1000;
        const expiredStats = getBallDutyStats(chatId, { now: after35Days });
        assert.equal(expiredStats.totalAssignedCans, 0);
      } finally {
        groupsConfig.getScoresRetentionMonths = origGetRetentionMonths;
      }
    });

    it('assigns distinct players per court in multi-court draws and defers away from prebooked court owners on ties', () => {
      const chatId = 'test_ball_duty_multi@g.us';
      const origGetRetentionMonths = groupsConfig.getScoresRetentionMonths;
      groupsConfig.getScoresRetentionMonths = () => 1;

      try {
        save({ draws: [] }, chatId);
        const now = Date.now();
        const sched = {
          type: 'doubles',
          sets: [
            {
              set: 1,
              courts: [
                { court: 'Court 2', teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] },
                { court: 'Court 3', teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Heidi'] }
              ]
            }
          ]
        };

        // On exact 0-can tie, bookers (Alice on Court 2, Eve on Court 3) should be deferred when non-bookers exist
        const duties = assignBallDutyForSchedule(sched, {
          chatId,
          now,
          prebookedCourts: [
            { court: 'Court 2', player: 'Alice' },
            { court: 'Court 3', player: 'Eve' }
          ]
        });
        assert.equal(duties.length, 2);
        assert.notEqual(duties[0].playerName, duties[1].playerName);
        assert.notEqual(duties[0].playerName, 'Alice');
        assert.notEqual(duties[1].playerName, 'Eve');
      } finally {
        groupsConfig.getScoresRetentionMonths = origGetRetentionMonths;
      }
    });

    it('supports reassignBallDuty (including multi-court prompt) and formatBallDutyReport', () => {
      const chatId = 'test_ball_duty_swap@g.us';
      const origGetRetentionMonths = groupsConfig.getScoresRetentionMonths;
      groupsConfig.getScoresRetentionMonths = () => 1;

      try {
        save({ draws: [] }, chatId);
        const now = Date.now();
        const sched = {
          type: 'doubles',
          sets: [
            {
              set: 1,
              courts: [
                { court: 'Court 1', teamA: ['Alice', 'Bob'], teamB: ['Charlie', 'Dave'] },
                { court: 'Court 2', teamA: ['Eve', 'Frank'], teamB: ['Grace', 'Heidi'] }
              ]
            }
          ]
        };
        assignBallDutyForSchedule(sched, { chatId, now });
        recordDraw('poll_swap_1', sched, now, chatId);

        // Without court specified on multi-court draw, returns helpful prompt
        const promptRes = reassignBallDuty({ chatId, playerQuery: 'Bob', now });
        assert.ok(promptRes.error);
        assert.match(promptRes.error, /Multiple courts exist/i);

        // Specifying Court 2 updates Court 2 cleanly
        const okRes = reassignBallDuty({ chatId, courtQuery: 'Court 2', playerQuery: 'Frank', now });
        assert.equal(okRes.ok, true);
        assert.equal(okRes.court, 'Court 2');
        assert.equal(okRes.playerName, 'Frank');

        const report = formatBallDutyReport(chatId, { now });
        assert.match(report, /Ball Duty — Last 30 Days/);
        assert.match(report, /Latest Matchup Assignments/);
        assert.match(report, /Court 2:\* Frank/);
        assert.match(report, /due next/i);
      } finally {
        groupsConfig.getScoresRetentionMonths = origGetRetentionMonths;
      }
    });
  });
});
