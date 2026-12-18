const path = require('path');
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const {
  setAvailable,
  removeAvailable,
  clearAvailability,
  getAvailability,
  recordMatch,
  getLeaderboard,
  evaluateSetWinner,
  scoreSetPoints,
  migrateDefMatchesToVs,
  migrateSlashRecordedMatches,
  migrateScoresToCanonicalIds,
  resolveMatchDisplaySides,
  getRecentMatches,
  getScores,
  findMatchByIdOrIndex,
  deleteMatch,
  updateMatch,
  pruneExpiredMatches,
  parseDateQuery,
  formatScoresList,
  splitPlayers,
  AVAILABILITY_DIR,
  SCORES_DIR,
  LEADERBOARD_NOTIFICATIONS_FILE,
  getPreviousMonthInfo,
  markLeaderboardMonthPublished,
  saveGroupScores,
  saveGroupAvailability
} = require('../lib/stats');
const {
  formatLeaderboard,
  buildMonthlyPerformanceAnalytics,
  publishMonthlyLeaderboards,
  formatMonthlyWinnersSummary,
  applyScoreReport,
  handleScoreCommand,
  handleListScores,
  handleDeleteScore,
  handleEditScore,
  handleFreeformScore,
  canUserManageScore
} = require('../lib/commands/player');
const ratings = require('../lib/ratings');
const namesStore = require('../lib/names');
const groupsConfig = require('../lib/groupsConfig');
const { DATA_DIR } = require('../lib/paths');

describe('stats', () => {
  let originalNotifications = null;
  let notificationsExisted = false;
  let originalScoresFiles = new Map();
  let originalAvailFiles = new Map();

  function resetStatsStore({ availability = [], matches = [] } = {}) {
    for (const dir of [SCORES_DIR, AVAILABILITY_DIR]) {
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      for (const f of fs.readdirSync(dir).filter((name) => name.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(dir, f)); } catch (_) {}
      }
    }
    const byGroupMatches = new Map();
    for (const m of matches) {
      const key = (m && m.chatId) || null;
      if (!byGroupMatches.has(key)) byGroupMatches.set(key, []);
      byGroupMatches.get(key).push(m);
    }
    for (const [cid, list] of byGroupMatches.entries()) {
      saveGroupScores(cid, list);
    }
    const byGroupAvail = new Map();
    for (const a of availability) {
      const key = (a && a.chatId) || null;
      if (!byGroupAvail.has(key)) byGroupAvail.set(key, []);
      byGroupAvail.get(key).push(a);
    }
    for (const [cid, list] of byGroupAvail.entries()) {
      saveGroupAvailability(cid, list);
    }
  }

  before(() => {
    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((name) => name.endsWith('.json'))) {
        originalScoresFiles.set(f, fs.readFileSync(path.join(SCORES_DIR, f), 'utf-8'));
      }
    }
    if (fs.existsSync(AVAILABILITY_DIR)) {
      for (const f of fs.readdirSync(AVAILABILITY_DIR).filter((name) => name.endsWith('.json'))) {
        originalAvailFiles.set(f, fs.readFileSync(path.join(AVAILABILITY_DIR, f), 'utf-8'));
      }
    }
    if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
      notificationsExisted = true;
      originalNotifications = fs.readFileSync(LEADERBOARD_NOTIFICATIONS_FILE, 'utf-8');
    }
  });

  after(() => {
    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((name) => name.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(SCORES_DIR, f)); } catch (_) {}
      }
      for (const [f, content] of originalScoresFiles.entries()) {
        fs.writeFileSync(path.join(SCORES_DIR, f), content);
      }
    }
    if (fs.existsSync(AVAILABILITY_DIR)) {
      for (const f of fs.readdirSync(AVAILABILITY_DIR).filter((name) => name.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(AVAILABILITY_DIR, f)); } catch (_) {}
      }
      for (const [f, content] of originalAvailFiles.entries()) {
        fs.writeFileSync(path.join(AVAILABILITY_DIR, f), content);
      }
    }
    if (notificationsExisted) {
      fs.writeFileSync(LEADERBOARD_NOTIFICATIONS_FILE, originalNotifications);
    } else if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
      try { fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE); } catch (_) {}
    }
  });

  describe('availability', () => {
    it('should add, get, update, and remove availability', () => {
      clearAvailability();
      assert.deepEqual(getAvailability(), []);

      setAvailable('Alice', 'tomorrow 9am');
      const list1 = getAvailability();
      assert.equal(list1.length, 1);
      assert.equal(list1[0].player, 'Alice');
      assert.equal(list1[0].when, 'tomorrow 9am');

      // Update same player
      setAvailable('Alice', 'Saturday 10am');
      const list2 = getAvailability();
      assert.equal(list2.length, 1);
      assert.equal(list2[0].when, 'Saturday 10am');

      // Remove player
      removeAvailable('Alice');
      assert.deepEqual(getAvailability(), []);
    });
  });

  describe('splitPlayers', () => {
    it('should split side strings with &, +, and, or comma', () => {
      assert.deepEqual(splitPlayers('Alice & Bob'), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers('Alice + Bob'), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers('Alice and Bob'), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers('Alice, Bob'), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers('Alice/Bob'), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers('Alice / Bob'), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers('Single Player'), ['Single Player']);
      assert.deepEqual(splitPlayers(['Alice', 'Bob']), ['Alice', 'Bob']);
      assert.deepEqual(splitPlayers(''), []);
    });
  });

  describe('match results & individual leaderboard', () => {
    it('should record singles matches and calculate individual leaderboard', () => {
      resetStatsStore();

      recordMatch('TestWinner', 'TestLoser', '6-4 6-2');

      const recent = getRecentMatches(5);
      assert.ok(recent.length > 0);
      assert.equal(recent[0].winner, 'TestWinner');
      assert.equal(recent[0].loser, 'TestLoser');
      assert.equal(recent[0].format, 'vs');

      const leaderboard = getLeaderboard();
      const winnerEntry = leaderboard.find((p) => p.name === 'TestWinner');
      const loserEntry = leaderboard.find((p) => p.name === 'TestLoser');

      assert.ok(winnerEntry);
      assert.ok(loserEntry);
      assert.equal(winnerEntry.wins, 2);
      assert.equal(winnerEntry.losses, 0);
      assert.equal(winnerEntry.matches, 1);
      assert.equal(winnerEntry.winRate, 1.0);

      assert.equal(loserEntry.wins, 0);
      assert.equal(loserEntry.losses, 2);
      assert.equal(loserEntry.matches, 1);
      assert.equal(loserEntry.winRate, 0.0);
    });

    it('should credit individual players in doubles matches', () => {
      resetStatsStore();

      // Doubles match with string pairing
      recordMatch('Alice & Bob', 'Charlie & Dave', '6-4');

      const leaderboard = getLeaderboard();
      assert.equal(leaderboard.length, 4);

      const alice = leaderboard.find((p) => p.name === 'Alice');
      const bob = leaderboard.find((p) => p.name === 'Bob');
      const charlie = leaderboard.find((p) => p.name === 'Charlie');
      const dave = leaderboard.find((p) => p.name === 'Dave');

      assert.ok(alice, 'Alice should have an individual ranking');
      assert.ok(bob, 'Bob should have an individual ranking');
      assert.ok(charlie, 'Charlie should have an individual ranking');
      assert.ok(dave, 'Dave should have an individual ranking');

      assert.equal(alice.wins, 1);
      assert.equal(alice.losses, 0);
      assert.equal(bob.wins, 1);
      assert.equal(bob.losses, 0);

      assert.equal(charlie.wins, 0);
      assert.equal(charlie.losses, 1);
      assert.equal(dave.wins, 0);
      assert.equal(dave.losses, 1);
    });

    it('should aggregate records across multiple matches with rotating partners', () => {
      resetStatsStore();

      // Match 1: Alice & Bob beat Charlie & Dave
      recordMatch('Alice & Bob', 'Charlie & Dave', '6-4');
      // Match 2: Alice & Charlie beat Bob & Dave
      recordMatch('Alice & Charlie', 'Bob & Dave', '6-3');
      // Match 3: Singles - Dave beats Charlie
      recordMatch('Dave', 'Charlie', '7-5');

      const leaderboard = getLeaderboard();

      // Alice: 2-0 (100%)
      const alice = leaderboard.find((p) => p.name === 'Alice');
      assert.equal(alice.wins, 2);
      assert.equal(alice.losses, 0);
      assert.equal(alice.winRate, 1.0);

      // Bob: 1-1 (50%)
      const bob = leaderboard.find((p) => p.name === 'Bob');
      assert.equal(bob.wins, 1);
      assert.equal(bob.losses, 1);
      assert.equal(bob.winRate, 0.5);

      // Dave: 1-2 (33.3%)
      const dave = leaderboard.find((p) => p.name === 'Dave');
      assert.equal(dave.wins, 1);
      assert.equal(dave.losses, 2);

      // Charlie: 1-2 (33.3%)
      const charlie = leaderboard.find((p) => p.name === 'Charlie');
      assert.equal(charlie.wins, 1);
      assert.equal(charlie.losses, 2);

      // Points breakdown (Win: 10+margin, Loss: 6-margin; smoothed (pts+16)/(sets+4)):
      // Alice: 6-4 win (12) + 6-3 win (13) = 25 pts, 2 sets -> (25+16)/6 = 6.83
      assert.equal(alice.points, 25);
      assert.equal(alice.score, 6.83);
      assert.equal(alice.gamesWon, 12);
      assert.equal(alice.gamesLost, 7);

      // Bob: 6-4 win (12) + 3-6 loss (3) = 15 pts, 2 sets -> (15+16)/6 = 5.17
      assert.equal(bob.points, 15);
      assert.equal(bob.score, 5.17);

      // Charlie: 4-6 loss (4) + 6-3 win (13) + 5-7 loss (4) = 21 pts, 3 sets -> (21+16)/7 = 5.29
      assert.equal(charlie.points, 21);
      assert.equal(charlie.score, 5.29);

      // Dave: 4-6 loss (4) + 3-6 loss (3) + 7-5 win (12) = 19 pts, 3 sets -> (19+16)/7 = 5.00
      assert.equal(dave.points, 19);
      assert.equal(dave.score, 5.00);
      assert.equal(dave.gamesLost, 17);

      // Ranking by conservative smoothed score: Alice (6.83) > Charlie (5.29) > Bob (5.17) > Dave (5.00)
      assert.equal(leaderboard[0].name, 'Alice');
      assert.equal(leaderboard[1].name, 'Charlie');
      assert.equal(leaderboard[2].name, 'Bob');
      assert.equal(leaderboard[3].name, 'Dave');
    });

    it('should format individual leaderboard cleanly with points and games', () => {
      resetStatsStore();

      recordMatch('Alice & Bob', 'Charlie & Dave', '6-4');

      const formatted = formatLeaderboard();
      assert.match(formatted, /🏆 \*Leaderboard/);
      assert.match(formatted, /🥇 \*Alice\* — \*5\.60 avg\*\n   1W–0L sets • 12 pts • 6–4 games \(\+2\)/);
      assert.match(formatted, /🥈 \*Bob\* — \*5\.60 avg\*\n   1W–0L sets • 12 pts • 6–4 games \(\+2\)/);
      assert.match(formatted, /🥉 \*Charlie\* — \*4\.00 avg\*\n   0W–1L sets • 4 pts • 4–6 games \(-2\)/);
      assert.match(formatted, /4\. \*Dave\* — \*4\.00 avg\*\n   0W–1L sets • 4 pts • 4–6 games \(-2\)/);
      assert.match(formatted, /_Scoring: smoothed pts\/set \(Win: 10\+margin, Loss: 6-margin; \+16 pts \/ \+4 sets baseline\) • Tiebreaker: total pts, game diff_/);
    });

    it('should integrate individual stats through handleScoreCommand', () => {
      resetStatsStore();

      const res = handleScoreCommand('!score Roger & Rafa def Novak & Andy 6-4 6-2');
      assert.match(res, /Recorded: Roger & Rafa vs Novak & Andy/);

      const leaderboard = getLeaderboard();
      const roger = leaderboard.find((p) => p.name === 'Roger');
      const rafa = leaderboard.find((p) => p.name === 'Rafa');
      const novak = leaderboard.find((p) => p.name === 'Novak');
      const andy = leaderboard.find((p) => p.name === 'Andy');

      assert.ok(roger && roger.wins === 2);
      assert.ok(rafa && rafa.wins === 2);
      assert.ok(novak && novak.losses === 2);
      assert.ok(andy && andy.losses === 2);
    });

    it('should record vs directly and count W-L on sets even when second side wins', () => {
      resetStatsStore();

      const res = handleScoreCommand('!score Novak & Andy vs Roger & Rafa 4-6 2-6');
      assert.match(res, /Recorded: Novak & Andy vs Roger & Rafa \(4-6 2-6\)\./);

      const leaderboard = getLeaderboard();
      const roger = leaderboard.find((p) => p.name === 'Roger');
      const rafa = leaderboard.find((p) => p.name === 'Rafa');
      const novak = leaderboard.find((p) => p.name === 'Novak');
      const andy = leaderboard.find((p) => p.name === 'Andy');

      assert.equal(roger.wins, 2);
      assert.equal(rafa.wins, 2);
      assert.equal(novak.losses, 2);
      assert.equal(andy.losses, 2);
      assert.equal(roger.gamesWon, 12);
      assert.equal(roger.gamesLost, 6);

      const scoresList = handleListScores();
      assert.match(scoresList, /\*Novak & Andy\* vs \*Roger & Rafa\* \(4-6 2-6\)/);
    });

    it('should support 2-set split matches recorded as vs and count W-L per set', () => {
      resetStatsStore();

      const res = handleScoreCommand('!score Alice & Bob vs Charlie & Dave 6-4 3-6');
      assert.match(res, /Recorded: Alice & Bob vs Charlie & Dave \(6-4 3-6\)\./);

      const leaderboard = getLeaderboard();
      const alice = leaderboard.find((p) => p.name === 'Alice');
      const charlie = leaderboard.find((p) => p.name === 'Charlie');

      // Alice & Bob: 6-4 (12) + 3-6 (3) = 15 pts, (15+16)/6 = 5.17
      assert.equal(alice.points, 15);
      assert.equal(alice.score, 5.17);
      assert.equal(alice.gamesWon, 9);
      assert.equal(alice.gamesLost, 10);
      assert.equal(alice.setsWon, 1);
      assert.equal(alice.setsLost, 1);
      assert.equal(alice.wins, 1);
      assert.equal(alice.losses, 1);

      // Charlie & Dave: 4-6 (4) + 6-3 (13) = 17 pts, (17+16)/6 = 5.50
      assert.equal(charlie.points, 17);
      assert.equal(charlie.score, 5.50);
      assert.equal(charlie.wins, 1);
      assert.equal(charlie.losses, 1);

      const formatted = formatLeaderboard();
      assert.match(formatted, /🥇 \*Charlie\* — \*5\.50 avg\*\n   1W–1L sets • 17 pts • 10–9 games \(\+1\)/);
    });

    it('should resolve tied-set tiebreaker scores like "6-6 (10-7 tiebreaker)" via handleScoreCommand', () => {
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
      try {
        resetStatsStore();
        const res = handleScoreCommand('!score Joe and Rajah vs Mark and Karan 6-6 (10-7 tiebreaker)');
        assert.match(res, /Recorded: Joe & Rajah vs Mark & Karan \(7-6\)\./);

        const leaderboard = getLeaderboard();
        const joe = leaderboard.find((p) => p.name === 'Joe');
        const mark = leaderboard.find((p) => p.name === 'Mark');
        assert.equal(joe.wins, 1);
        assert.equal(joe.losses, 0);
        assert.equal(joe.points, 11);
        assert.equal(joe.gamesWon, 7);
        assert.equal(joe.gamesLost, 6);
        assert.equal(mark.wins, 0);
        assert.equal(mark.losses, 1);
        assert.equal(mark.points, 5);
      } finally {
        if (origRatingsRaw !== null) {
          ratings.save(JSON.parse(origRatingsRaw));
        } else if (fs.existsSync(RATINGS_FILE)) {
          fs.unlinkSync(RATINGS_FILE);
          ratings.save({ players: {} });
        }
      }
    });

    it('should treat incomplete sets as a win only when leader won at least 4 games', () => {
      assert.equal(evaluateSetWinner(4, 2), 'A');
      assert.equal(evaluateSetWinner(3, 5), 'B');
      assert.equal(evaluateSetWinner(3, 2), null);
      assert.equal(evaluateSetWinner(4, 4), null);

      resetStatsStore();
      handleScoreCommand('!score Alice vs Bob 4-2 3-2 4-4');

      const leaderboard = getLeaderboard();
      const alice = leaderboard.find((p) => p.name === 'Alice');
      const bob = leaderboard.find((p) => p.name === 'Bob');

      // Only 4-2 counts as a decided set (12 vs 4); 3-2 and 4-4 don't alter set average
      // Alice: 12 pts, 1W 0L -> (12+16)/5 = 5.60
      assert.equal(alice.points, 12);
      assert.equal(alice.score, 5.60);
      assert.equal(alice.setsWon, 1);
      assert.equal(alice.setsLost, 0);
      assert.equal(alice.wins, 1);
      assert.equal(alice.losses, 0);

      // Bob: 4 pts, 0W 1L -> (4+16)/5 = 4.00
      assert.equal(bob.points, 4);
      assert.equal(bob.score, 4.00);
      assert.equal(bob.setsWon, 0);
      assert.equal(bob.setsLost, 1);
      assert.equal(bob.wins, 0);
      assert.equal(bob.losses, 1);
    });

    it('should convert legacy def matches to vs format via migrateDefMatchesToVs', () => {
      const legacy = {
        availability: [],
        matches: [
          { id: 'm_legacy1', winner: 'Alice', loser: 'Bob', score: '6-4', date: new Date().toISOString() },
          { id: 'm_legacy2', winner: 'Charlie', loser: 'Dave', score: '6-2', format: 'def', date: new Date().toISOString() }
        ]
      };
      resetStatsStore(legacy);

      const converted = migrateDefMatchesToVs();
      assert.equal(converted, 2);

      const recent = getRecentMatches(5);
      assert.equal(recent.every((m) => m.format === 'vs'), true);

      const listed = handleListScores();
      assert.match(listed, /\*Alice\* vs \*Bob\* \(6-4\)/);
      assert.match(listed, /\*Charlie\* vs \*Dave\* \(6-2\)/);
    });
  });

  describe('monthly-reset score retention and calendar month reset', () => {
    it('should retain matches >14 days old within the month and keep prior month until monthly leaderboard resets', () => {
      const GROUP_ID = '120363000000000999@g.us';
      const groupScoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
      if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
        fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
      }

      const matches = [
        { id: 'm_oct31', chatId: GROUP_ID, winner: 'Alice', loser: 'Bob', score: '6-4', date: '2026-10-31T18:00:00Z' },
        { id: 'm_nov01', chatId: GROUP_ID, winner: 'Alice', loser: 'Bob', score: '6-4', date: '2026-11-01T18:00:00Z' },
        { id: 'm_nov15', chatId: GROUP_ID, winner: 'Alice', loser: 'Bob', score: '6-4', date: '2026-11-15T18:00:00Z' },
        { id: 'm_nov28', chatId: GROUP_ID, winner: 'Alice', loser: 'Bob', score: '6-4', date: '2026-11-28T18:00:00Z' },
        { id: 'm_dec01', chatId: GROUP_ID, winner: 'Alice', loser: 'Bob', score: '6-4', date: '2026-12-01T09:00:00Z' }
      ];
      resetStatsStore({ matches });

      try {
        // 1. On Nov 30 PT: Nov 1 (29d old) and Nov 15 (15d old) are still retained; Oct 31 (unpublished prev month) is kept too
        const nov30 = new Date('2026-11-30T20:00:00Z').getTime();
        const prunedNov = pruneExpiredMatches(null, nov30, GROUP_ID);
        assert.equal(prunedNov, 0, 'Should not prune current-month matches older than 14 days');

        // 2. On Dec 1 at 2:00 AM PT (before Nov leaderboard reset/publish):
        //    Oct 31 is now >1 month behind and pruned, while all Nov matches remain preserved for publishing!
        const dec1Quiet = new Date('2026-12-01T10:00:00Z').getTime();
        const prunedBeforePublish = pruneExpiredMatches(null, dec1Quiet, GROUP_ID);
        assert.equal(prunedBeforePublish, 1, 'Should prune only 2-month-old Oct match before Nov leaderboard resets');

        let savedIds = JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')).map((m) => m.id);
        assert.deepEqual(savedIds, ['m_nov01', 'm_nov15', 'm_nov28', 'm_dec01']);

        // 3. After Nov leaderboard is published/reset for December: all Nov matches are pruned, Dec 1 stays
        markLeaderboardMonthPublished(GROUP_ID, '2026-11');
        const dec1Morning = new Date('2026-12-01T16:00:00Z').getTime();
        const prunedAfterPublish = pruneExpiredMatches(null, dec1Morning, GROUP_ID);
        assert.equal(prunedAfterPublish, 3, 'Should prune Nov matches once Nov leaderboard has been published/reset');

        savedIds = JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')).map((m) => m.id);
        assert.deepEqual(savedIds, ['m_dec01']);
        assert.match(formatScoresList([]), /until the next monthly leaderboard reset/);
      } finally {
        if (fs.existsSync(groupScoreFile)) fs.unlinkSync(groupScoreFile);
        resetStatsStore();
      }
    });

    it('should respect configurable scoresRetentionMonths (0, 1, 2) with calendar-month leaderboard publishing', () => {
      const GROUP_ID = '120363403838804499@g.us';
      const groupScoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
      const origGetRetentionMonths = groupsConfig.getScoresRetentionMonths;
      const makeMatch = (id, isoDate) => ({
        id,
        winner: 'Alice',
        loser: 'Bob',
        winners: ['Alice'],
        losers: ['Bob'],
        score: '6-4',
        sets: [[6, 4]],
        format: 'vs',
        chatId: GROUP_ID,
        date: isoDate
      });

      try {
        // Scenario 1: scoresRetentionMonths = 2
        groupsConfig.getScoresRetentionMonths = () => 2;
        if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
        resetStatsStore({
          matches: [
            makeMatch('m_oct15', '2026-10-15T18:00:00Z'),
            makeMatch('m_nov10', '2026-11-10T18:00:00Z'),
            makeMatch('m_dec05', '2026-12-05T18:00:00Z'),
            makeMatch('m_jan02', '2027-01-02T18:00:00Z')
          ]
        });

        // On Dec 10, 2026 after Nov 2026 leaderboard is published:
        // retention=2 keeps current (Dec) AND previous (Nov), while deleting Oct (2 months back boundary once Nov posts)
        markLeaderboardMonthPublished(GROUP_ID, '2026-11');
        const dec10 = new Date('2026-12-10T18:00:00Z').getTime();
        pruneExpiredMatches(null, dec10, GROUP_ID);
        let savedIds = JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')).map((m) => m.id);
        assert.ok(savedIds.includes('m_dec05'), 'Current month kept');
        assert.ok(savedIds.includes('m_nov10'), 'Previous month kept even after Nov leaderboard published when retention=2');
        assert.ok(!savedIds.includes('m_oct15'), '2-month-old Oct match deleted once Nov leaderboard posted');

        // Once Dec finishes and Jan 2027 begins BEFORE Dec leaderboard is posted: Nov (2 months back) stays until Dec leaderboard posts
        const jan02Quiet = new Date('2027-01-02T10:00:00Z').getTime();
        pruneExpiredMatches(null, jan02Quiet, GROUP_ID);
        savedIds = JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')).map((m) => m.id);
        assert.deepEqual(savedIds, ['m_nov10', 'm_dec05', 'm_jan02']);

        // Once Dec 2026 leaderboard is posted in Jan 2027: Nov scores are deleted, Dec + Jan stay
        markLeaderboardMonthPublished(GROUP_ID, '2026-12');
        const jan02Morning = new Date('2027-01-02T17:00:00Z').getTime();
        pruneExpiredMatches(null, jan02Morning, GROUP_ID);
        savedIds = JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')).map((m) => m.id);
        assert.deepEqual(savedIds, ['m_dec05', 'm_jan02']);

        // Scenario 2: scoresRetentionMonths = 0 keeps no scores and recordMatch does not retain new scores
        groupsConfig.getScoresRetentionMonths = () => 0;
        const prunedZero = pruneExpiredMatches(null, jan02Morning, GROUP_ID);
        assert.equal(prunedZero, 2, 'Should prune all stored scores when retention is 0');
        assert.deepEqual(JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')), []);

        const recorded = recordMatch('Alice', 'Bob', '6-4', {
          winners: ['Alice'],
          losers: ['Bob'],
          sets: [[6, 4]],
          chatId: GROUP_ID,
          date: '2027-01-02T18:00:00Z'
        });
        assert.deepEqual(recorded, []);
        assert.deepEqual(JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')), []);

        // Scenario 3: scoresRetentionMonths = 1 removes Dec immediately when Dec leaderboard was already published
        groupsConfig.getScoresRetentionMonths = () => 1;
        resetStatsStore({ matches: [makeMatch('m_dec05', '2026-12-05T18:00:00Z'), makeMatch('m_jan02', '2027-01-02T18:00:00Z')] });
        pruneExpiredMatches(null, jan02Morning, GROUP_ID);
        assert.deepEqual(JSON.parse(fs.readFileSync(groupScoreFile, 'utf-8')).map((m) => m.id), ['m_jan02']);
      } finally {
        groupsConfig.getScoresRetentionMonths = origGetRetentionMonths;
        if (fs.existsSync(groupScoreFile)) fs.unlinkSync(groupScoreFile);
        resetStatsStore();
      }
    });

    it('should still support explicit numeric maxAgeMs override when passed to pruneExpiredMatches', () => {
      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;

      const matches = [
        { id: 'm_fresh', winner: 'Alice', loser: 'Bob', score: '6-4', date: new Date(now - 2 * dayMs).toISOString() },
        { id: 'm_border', winner: 'Alice', loser: 'Bob', score: '6-4', date: new Date(now - 13 * dayMs).toISOString() },
        { id: 'm_expired', winner: 'Alice', loser: 'Bob', score: '6-4', date: new Date(now - 15 * dayMs).toISOString() }
      ];
      resetStatsStore({ matches });

      const pruned = pruneExpiredMatches(14 * dayMs, now);
      assert.equal(pruned, 1, 'Should prune 1 match older than explicit 14-day maxAgeMs');

      const recent = getRecentMatches(10);
      assert.equal(recent.length, 2);
      assert.ok(recent.some(m => m.id === 'm_fresh'));
      assert.ok(recent.some(m => m.id === 'm_border'));
      assert.ok(!recent.some(m => m.id === 'm_expired'));
    });

    it('should reset leaderboard at the start of a calendar month', () => {
      if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
        fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
      }
      // Simulate today being Nov 2, 2026
      const now = new Date(2026, 10, 2, 12, 0, 0);

      // Match on Nov 1 (current calendar month, yesterday)
      const matchCurMonth = {
        id: 'm_cur',
        winner: 'Novak',
        loser: 'Carlos',
        winners: ['Novak'],
        losers: ['Carlos'],
        score: '6-4',
        date: new Date(2026, 10, 1, 14, 0, 0).toISOString()
      };

      // Match on Oct 31 (previous calendar month, 2 days ago, within 14-day window)
      const matchPrevMonth = {
        id: 'm_prev',
        winner: 'Carlos',
        loser: 'Novak',
        winners: ['Carlos'],
        losers: ['Novak'],
        score: '6-4',
        date: new Date(2026, 9, 31, 14, 0, 0).toISOString()
      };

      resetStatsStore({ matches: [matchCurMonth, matchPrevMonth] });

      // By default: current month only
      const monthlyLeaderboard = getLeaderboard(null, { now });
      const novak = monthlyLeaderboard.find(p => p.name === 'Novak');
      const carlos = monthlyLeaderboard.find(p => p.name === 'Carlos');

      assert.ok(novak);
      assert.equal(novak.wins, 1, 'Novak should have 1 win from current month');
      assert.equal(novak.losses, 0, 'Novak should have 0 losses from current month');

      assert.ok(carlos);
      assert.equal(carlos.wins, 0, 'Carlos should have 0 wins in current month');
      assert.equal(carlos.losses, 1, 'Carlos should have 1 loss in current month');

      // With allTime: true: includes previous month
      const allTimeBoard = getLeaderboard(null, { allTime: true, now });
      const novakAll = allTimeBoard.find(p => p.name === 'Novak');
      const carlosAll = allTimeBoard.find(p => p.name === 'Carlos');
      assert.equal(novakAll.wins, 1);
      assert.equal(novakAll.losses, 1);
      assert.equal(carlosAll.wins, 1);
      assert.equal(carlosAll.losses, 1);
    });
  });

  describe('listing, querying, modifying, and deleting scores', () => {
    it('should query scores by day and date range via parseDateQuery and getScores', () => {
      const now = new Date();
      const dayMs = 24 * 60 * 60 * 1000;

      const mToday = {
        id: 'm_today',
        winner: 'Alice',
        loser: 'Bob',
        score: '6-4',
        date: now.toISOString()
      };
      const mYesterday = {
        id: 'm_yesterday',
        winner: 'Charlie',
        loser: 'Dave',
        score: '6-2',
        date: new Date(now.getTime() - dayMs).toISOString()
      };
      const m5DaysAgo = {
        id: 'm_5d',
        winner: 'Bob',
        loser: 'Dave',
        score: '7-5',
        date: new Date(now.getTime() - 5 * dayMs).toISOString()
      };

      resetStatsStore({ matches: [mToday, mYesterday, m5DaysAgo] });

      // Query today
      const todayQuery = parseDateQuery('today', now);
      const todayScores = getScores(todayQuery);
      assert.equal(todayScores.length, 1);
      assert.equal(todayScores[0].id, 'm_today');

      // Query yesterday
      const yestQuery = parseDateQuery('yesterday', now);
      const yestScores = getScores(yestQuery);
      assert.equal(yestScores.length, 1);
      assert.equal(yestScores[0].id, 'm_yesterday');

      // Query limit
      const limitQuery = parseDateQuery('2', now);
      const limitScores = getScores({}, { limit: limitQuery.limit });
      assert.equal(limitScores.length, 2);

      // handleListScores formatting with empty line before first listing and newline after each
      const listOutput = handleListScores(null, 'week');
      assert.match(listOutput, /🎾 \*Match Scores — Last 7 Days \(\d+\):\*\n\n#1/);
      assert.match(listOutput, /#1 .+\n\n#2 /);
      assert.match(listOutput, /Alice/);
      assert.match(listOutput, /Bob/);
    });

    it('should delete a score and revert rating changes', () => {
      resetStatsStore();

      // Record a match with known ratings
      ratings.setRating('PlayerOne', 3.50);
      ratings.setRating('PlayerTwo', 3.50);

      const scoreRes = handleScoreCommand('!score PlayerOne def PlayerTwo 6-0 6-0');
      assert.match(scoreRes, /Recorded:/);

      const r1After = ratings.getRating('PlayerOne');
      const r2After = ratings.getRating('PlayerTwo');
      assert.ok(r1After > 3.50, 'Winner rating should increase');
      assert.ok(r2After < 3.50, 'Loser rating should decrease');

      // Delete the score via #1
      const mockSock = {
        groupMetadata: async () => ({
          participants: [{ id: 'admin@s.whatsapp.net', admin: 'admin' }]
        })
      };

      const delRes = handleDeleteScore(mockSock, 'test@g.us', 'admin@s.whatsapp.net', 'Admin', '#1');
      // handleDeleteScore is async
      return Promise.resolve(delRes).then((res) => {
        assert.match(res, /Deleted match score/);

        // Ratings should be reverted to baseline 3.50
        const r1Reverted = ratings.getRating('PlayerOne');
        const r2Reverted = ratings.getRating('PlayerTwo');
        assert.equal(r1Reverted, 3.50);
        assert.equal(r2Reverted, 3.50);

        // Retained matches should be empty
        const remaining = getRecentMatches(5);
        assert.equal(remaining.length, 0);
      });
    });

    it('should edit an existing score and update ratings', async () => {
      resetStatsStore();

      ratings.setRating('PlayerA', 3.50);
      ratings.setRating('PlayerB', 3.50);

      handleScoreCommand('!score PlayerA def PlayerB 6-4 6-4');

      const mockSock = {
        groupMetadata: async () => ({
          participants: [{ id: 'admin@s.whatsapp.net', admin: 'admin' }]
        })
      };

      // Edit match #1 to a more decisive score: 6-0 6-0
      const editRes = await handleEditScore(mockSock, 'test@g.us', 'admin@s.whatsapp.net', 'Admin', '#1 6-0 6-0');
      assert.match(editRes, /Updated match score/);
      assert.match(editRes, /6-0 6-0/);

      const recent = getRecentMatches(1);
      assert.equal(recent[0].score, '6-0 6-0');
    });

    it('should edit an existing score using vs and preserve vs format', async () => {
      resetStatsStore();
      handleScoreCommand('!score PlayerA def PlayerB 6-4 6-4');

      const mockSock = {
        groupMetadata: async () => ({
          participants: [{ id: 'admin@s.whatsapp.net', admin: 'admin' }]
        })
      };

      const editRes = await handleEditScore(mockSock, 'test@g.us', 'admin@s.whatsapp.net', 'Admin', '#1 PlayerA vs PlayerB 6-4 4-6');
      assert.match(editRes, /Updated match score/);
      assert.match(editRes, /\*Now:\* PlayerA vs PlayerB \(6-4 4-6\)/);

      const recent = getRecentMatches(1);
      assert.equal(recent[0].winner, 'PlayerA');
      assert.equal(recent[0].loser, 'PlayerB');
      assert.equal(recent[0].score, '6-4 4-6');
      assert.equal(recent[0].format, 'vs');
    });

    it('should reject unauthorized users from deleting or editing scores', async () => {
      resetStatsStore();

      recordMatch('Hero', 'Villain', '6-4');

      const mockSock = {
        groupMetadata: async () => ({
          participants: [
            { id: 'admin@s.whatsapp.net', admin: 'admin' },
            { id: 'stranger@s.whatsapp.net', admin: null }
          ]
        })
      };

      const resDel = await handleDeleteScore(mockSock, 'test@g.us', 'stranger@s.whatsapp.net', 'Stranger', '#1');
      assert.match(resDel, /Only group admins or players involved/);

      const resEdit = await handleEditScore(mockSock, 'test@g.us', 'stranger@s.whatsapp.net', 'Stranger', '#1 6-0');
      assert.match(resEdit, /Only group admins or players involved/);
    });
  });

  describe("separate storage files and group-based scoring", () => {
    it("should store availability and scores in per-group folder structure availability/<group>.json and scores/<group>.json", () => {
      resetStatsStore();

      const GID_1 = "120363403838804497@g.us";
      const GID_2 = "120363402559062529@g.us";

      // Set availability in GID_1
      setAvailable("PlayerOne", "Friday 9am", GID_1);
      // Set availability in GID_2
      setAvailable("PlayerTwo", "Saturday 10am", GID_2);

      // Verify files in data/availability/
      const file1 = path.join(AVAILABILITY_DIR, `${GID_1}.json`);
      const file2 = path.join(AVAILABILITY_DIR, `${GID_2}.json`);
      assert.equal(fs.existsSync(file1), true);
      assert.equal(fs.existsSync(file2), true);

      const availG1 = JSON.parse(fs.readFileSync(file1, "utf-8"));
      const availG2 = JSON.parse(fs.readFileSync(file2, "utf-8"));
      assert.equal(availG1.some(a => a.player === "PlayerOne"), true);
      assert.equal(availG1.some(a => a.player === "PlayerTwo"), false);
      assert.equal(availG2.some(a => a.player === "PlayerTwo"), true);
      assert.equal(availG2.some(a => a.player === "PlayerOne"), false);

      // Record match in GID_1
      recordMatch("PlayerOne", "OpponentA", "6-2 6-4", { chatId: GID_1 });
      // Record match in GID_2
      recordMatch("PlayerTwo", "OpponentB", "6-3 6-3", { chatId: GID_2 });

      // Verify files in data/scores/
      const scoreFile1 = path.join(SCORES_DIR, `${GID_1}.json`);
      const scoreFile2 = path.join(SCORES_DIR, `${GID_2}.json`);
      assert.equal(fs.existsSync(scoreFile1), true);
      assert.equal(fs.existsSync(scoreFile2), true);

      const scoresG1 = JSON.parse(fs.readFileSync(scoreFile1, "utf-8"));
      const scoresG2 = JSON.parse(fs.readFileSync(scoreFile2, "utf-8"));
      assert.equal(scoresG1.some(m => m.winner === "PlayerOne"), true);
      assert.equal(scoresG1.some(m => m.winner === "PlayerTwo"), false);
      assert.equal(scoresG2.some(m => m.winner === "PlayerTwo"), true);
      assert.equal(scoresG2.some(m => m.winner === "PlayerOne"), false);

      // Clear availability for GID_1 only
      clearAvailability(GID_1);
      assert.deepEqual(getAvailability(GID_1), []);
      assert.equal(getAvailability(GID_2).length, 1);
    });

    it("should store availability and scores separately per group without legacy aggregate files", () => {
      const legacyFiles = [
        path.join(DATA_DIR, "stats.json"),
        path.join(DATA_DIR, "scores.json"),
        path.join(DATA_DIR, "availability.json")
      ];
      for (const f of legacyFiles) {
        if (fs.existsSync(f)) fs.unlinkSync(f);
      }

      resetStatsStore();
      setAvailable("Eve", "Sunday 8am");

      const defaultAvailFile = path.join(AVAILABILITY_DIR, "default.json");
      assert.equal(fs.existsSync(defaultAvailFile), true);
      const availRaw = JSON.parse(fs.readFileSync(defaultAvailFile, "utf-8"));
      assert.equal(Array.isArray(availRaw), true);
      assert.equal(availRaw.some(a => a.player === "Eve"), true);

      recordMatch("Eve", "Frank", "6-2 6-3");
      const defaultScoresFile = path.join(SCORES_DIR, "default.json");
      assert.equal(fs.existsSync(defaultScoresFile), true);
      const scoresRaw = JSON.parse(fs.readFileSync(defaultScoresFile, "utf-8"));
      assert.equal(Array.isArray(scoresRaw), true);
      assert.equal(scoresRaw.some(m => m.winner === "Eve" && m.loser === "Frank"), true);

      for (const f of legacyFiles) {
        assert.equal(fs.existsSync(f), false, `Legacy aggregate file ${path.basename(f)} should not be created`);
      }
    });

    it("should calculate symmetric set points and apply tiebreaker by fewer games lost when tied", () => {
      assert.deepEqual(scoreSetPoints(6, 0), { a: 16, b: 0, decided: true });
      assert.deepEqual(scoreSetPoints(6, 4), { a: 12, b: 4, decided: true });
      assert.deepEqual(scoreSetPoints(7, 5), { a: 12, b: 4, decided: true });
      assert.deepEqual(scoreSetPoints(7, 6), { a: 11, b: 5, decided: true });
      assert.deepEqual(scoreSetPoints(10, 2), { a: 16, b: 0, decided: true });
      assert.deepEqual(scoreSetPoints(3, 2), { a: 0, b: 0, decided: false });
      assert.deepEqual(scoreSetPoints(4, 4), { a: 0, b: 0, decided: false });

      resetStatsStore();

      // Both PlayerX and PlayerY earn 16 pts across 2 sets (game diff = 0), PlayerX lost fewer games (10 vs 12)
      recordMatch("PlayerX", "Opponent1", "6-4 4-6");
      recordMatch("PlayerY", "Opponent2", "7-5 5-7");

      const board = getLeaderboard();
      const pX = board.find(p => p.name === "PlayerX");
      const pY = board.find(p => p.name === "PlayerY");

      assert.equal(pX.points, 16);
      assert.equal(pX.score, 5.33);
      assert.equal(pX.gamesLost, 10);
      assert.equal(pY.points, 16);
      assert.equal(pY.score, 5.33);
      assert.equal(pY.gamesLost, 12);

      const idxX = board.findIndex(p => p.name === "PlayerX");
      const idxY = board.findIndex(p => p.name === "PlayerY");
      assert.ok(idxX < idxY, "PlayerX (10 games lost) must rank higher than PlayerY (12 games lost) when tied");
    });

    it("should rank fairly across uneven play volume using conservative smoothed average", () => {
      resetStatsStore();

      // Bob: 4-0 (54 pts, 4 sets -> (54+16)/8 = 8.75)
      recordMatch("Bob", "OppA", "6-2 6-3 6-4 6-1");
      // Alice: 1-0 (16 pts, 1 set -> (16+16)/5 = 6.40)
      recordMatch("Alice", "OppB", "6-0");
      // Charlie: 6-4 across 10 sets (90 pts, 10 sets -> (90+16)/14 = 7.57)
      recordMatch("Charlie", "OppC", "6-4 6-4 6-4 6-3 6-3 6-2 4-6 4-6 3-6 3-6");
      // Dave: 3-9 across 12 sets (66 pts, 12 sets -> (66+16)/16 = 5.13)
      recordMatch("Dave", "OppD", "6-4 6-4 6-3 4-6 4-6 4-6 4-6 4-6 3-6 2-6 2-6 2-6");
      // Eve: 0-1 (4 pts, 1 set -> (4+16)/5 = 4.00)
      recordMatch("Eve", "OppE", "4-6");

      // Pure smoothed average without minSets qualification (minSets: 0): Bob > Charlie > Alice > Dave > Eve
      const pureBoard = getLeaderboard(null, { minSets: 0 });
      const pureBob = pureBoard.find(p => p.name === "Bob");
      const pureCharlie = pureBoard.find(p => p.name === "Charlie");
      const pureAlice = pureBoard.find(p => p.name === "Alice");
      const pureDave = pureBoard.find(p => p.name === "Dave");
      const pureEve = pureBoard.find(p => p.name === "Eve");

      assert.equal(pureBob.score, 8.75);
      assert.equal(pureCharlie.score, 7.57);
      assert.equal(pureAlice.score, 6.40);
      assert.equal(pureDave.score, 5.13);
      assert.equal(pureEve.score, 4.00);

      const pureOrder = [pureBob, pureCharlie, pureAlice, pureDave, pureEve].map(p => pureBoard.indexOf(p));
      assert.ok(pureOrder[0] < pureOrder[1] && pureOrder[1] < pureOrder[2] && pureOrder[2] < pureOrder[3] && pureOrder[3] < pureOrder[4]);

      // Default minSets=5: qualified (>=5 sets: Charlie, Dave) rank before provisional (<5 sets: Bob, Alice, Eve)
      const defaultBoard = getLeaderboard();
      const charlieDef = defaultBoard.find(p => p.name === "Charlie");
      const daveDef = defaultBoard.find(p => p.name === "Dave");
      const bobDef = defaultBoard.find(p => p.name === "Bob");
      const aliceDef = defaultBoard.find(p => p.name === "Alice");
      const eveDef = defaultBoard.find(p => p.name === "Eve");
      assert.equal(charlieDef.qualified, true);
      assert.equal(daveDef.qualified, true);
      assert.equal(bobDef.qualified, false);
      const defaultOrder = [charlieDef, daveDef, bobDef, aliceDef, eveDef].map(p => defaultBoard.indexOf(p));
      assert.ok(defaultOrder[0] < defaultOrder[1] && defaultOrder[1] < defaultOrder[2] && defaultOrder[2] < defaultOrder[3] && defaultOrder[3] < defaultOrder[4]);
    });

    it("should prefer players with >= leaderboardMinSets (default 5) over high-avg 2-set players and respect per-group config", () => {
      const GROUP_ID = '120363403838804888@g.us';
      const scoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
      const groupsConfig = require('../lib/groupsConfig');
      const origGetCfg = groupsConfig.getGroupConfig;
      const origGetMinSets = groupsConfig.getLeaderboardMinSets;

      try {
        resetStatsStore();
        // Dominant 2-set player: 6-0 6-0 = 32 pts -> (32+16)/6 = 8.00 avg
        recordMatch("TwoSetChamp", "Opp1", "6-0 6-0", { chatId: GROUP_ID });
        // 5-set player: 3-2 -> 6-3 (13) + 6-4 (12) + 6-4 (12) + 4-6 (4) + 3-6 (3) = 44 pts -> (44+16)/9 = 6.67 avg
        recordMatch("FiveSetRegular", "Opp2", "6-3 6-4 6-4 4-6 3-6", { chatId: GROUP_ID });
        // 3-set player: 6-1 6-1 6-2 = 44 pts -> (44+16)/7 = 8.57 avg
        recordMatch("ThreeSetStarter", "Opp3", "6-1 6-1 6-2", { chatId: GROUP_ID });

        // 1. Default minSets = 5: FiveSetRegular (5 sets) ranks #1 ahead of Opp3 (3 sets), ThreeSetStarter (3 sets), TwoSetChamp (2 sets)
        groupsConfig.getGroupConfig = () => ({ name: 'MinSets-Test' });
        groupsConfig.getLeaderboardMinSets = () => 5;
        const defBoard = getLeaderboard(GROUP_ID, { skipPrune: true });
        assert.equal(defBoard[0].name, "FiveSetRegular");
        assert.equal(defBoard[0].qualified, true);
        assert.equal(defBoard[0].minSets, 5);
        const twoSetEntry = defBoard.find(p => p.name === "TwoSetChamp");
        assert.equal(twoSetEntry.qualified, false);
        assert.ok(defBoard.indexOf(defBoard[0]) < defBoard.indexOf(twoSetEntry));

        const defText = formatLeaderboard(GROUP_ID, { skipPrune: true });
        assert.match(defText, /TwoSetChamp\* — \*8\.00 avg\*\n   2W–0L sets .* • Provisional \(<5 sets\)/);
        assert.match(defText, /_Qualification: Players with ≥5 sets rank above provisional \(<5 sets\) players_/);

        // 2. Per-group override leaderboardMinSet=3 promotes ThreeSetStarter (8.57 avg, 3 sets) & Opp3 ahead of TwoSetChamp (2 sets), with ThreeSetStarter > FiveSetRegular
        groupsConfig.getGroupConfig = () => ({ name: 'MinSets-Test', leaderboardMinSet: 3 });
        groupsConfig.getLeaderboardMinSets = () => 3;
        const threeBoard = getLeaderboard(GROUP_ID, { skipPrune: true });
        assert.equal(threeBoard[0].name, "ThreeSetStarter");
        assert.equal(threeBoard[0].qualified, true);
        assert.equal(threeBoard[1].name, "FiveSetRegular");
        assert.equal(threeBoard[1].qualified, true);
        assert.equal(threeBoard.find(p => p.name === "TwoSetChamp").qualified, false);

        // 3. Per-group override 0 (disabled): ranks purely by smoothed average (ThreeSetStarter 8.57 > TwoSetChamp 8.00 > FiveSetRegular 6.67)
        groupsConfig.getLeaderboardMinSets = () => 0;
        const disabledBoard = getLeaderboard(GROUP_ID, { skipPrune: true });
        assert.equal(disabledBoard[0].name, "ThreeSetStarter");
        assert.equal(disabledBoard[1].name, "TwoSetChamp");
        assert.equal(disabledBoard[2].name, "FiveSetRegular");
        assert.equal(disabledBoard.every(p => p.qualified === true), true);
      } finally {
        groupsConfig.getGroupConfig = origGetCfg;
        groupsConfig.getLeaderboardMinSets = origGetMinSets;
        if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
        resetStatsStore();
      }
    });

    it("should isolate scores by group chatId", () => {
      resetStatsStore();

      const GROUP_A = "120363000000000001@g.us";
      const GROUP_B = "120363000000000002@g.us";

      recordMatch("Alpha", "Beta", "6-3", { chatId: GROUP_A });
      recordMatch("Gamma", "Delta", "6-4", { chatId: GROUP_B });

      const boardA = getLeaderboard(GROUP_A);
      const boardB = getLeaderboard(GROUP_B);

      assert.equal(boardA.some(p => p.name === "Alpha"), true);
      assert.equal(boardA.some(p => p.name === "Gamma"), false);

      assert.equal(boardB.some(p => p.name === "Gamma"), true);
      assert.equal(boardB.some(p => p.name === "Alpha"), false);
    });

    it("should support handleScoreCommand with group parameter or targeting", () => {
      resetStatsStore();

      const TARGET_GROUP = "120363000000000003@g.us";
      const res = handleScoreCommand("!score Serena def Venus 6-4 6-4", TARGET_GROUP);
      assert.match(res, /Recorded: Serena vs Venus/);

      const board = getLeaderboard(TARGET_GROUP);
      assert.equal(board.length, 2);
      const serena = board.find(p => p.name === "Serena");
      const venus = board.find(p => p.name === "Venus");

      // Serena won 6-4 6-4 -> 12 + 12 = 24 pts, (24+16)/6 = 6.67
      assert.equal(serena.points, 24);
      assert.equal(serena.score, 6.67);
      assert.equal(serena.gamesWon, 12);
      assert.equal(serena.gamesLost, 8);
      // Venus lost 4-6 4-6 -> 4 + 4 = 8 pts, (8+16)/6 = 4.00
      assert.equal(venus.points, 8);
      assert.equal(venus.score, 4.00);
      assert.equal(venus.gamesWon, 8);
      assert.equal(venus.gamesLost, 12);
    });

    describe('multi-score batch reporting', () => {
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      let originalRatings = null;

      before(() => {
        if (fs.existsSync(RATINGS_FILE)) {
          originalRatings = fs.readFileSync(RATINGS_FILE, 'utf-8');
        }
      });

      after(() => {
        if (originalRatings !== null) {
          fs.writeFileSync(RATINGS_FILE, originalRatings);
        }
      });

      it('should record multi-line batch scores with individual IDs and support individual edit/delete', async () => {
        resetStatsStore();

        ratings.setRating('BatchP1', 3.50);
        ratings.setRating('BatchP2', 3.50);
        ratings.setRating('BatchP3', 3.50);
        ratings.setRating('BatchP4', 3.50);

        const res = handleScoreCommand(
          '!score\nCourt 1: BatchP1 vs BatchP2 6-4 6-2\nCourt 2: BatchP3 vs BatchP4 6-3 4-6'
        );

        assert.match(res, /Recorded 2 match scores:/);
        assert.match(res, /1\. BatchP1 vs BatchP2 \(6-4 6-2\) `(m_[^`]+)`/);
        assert.match(res, /2\. BatchP3 vs BatchP4 \(6-3 4-6\) `(m_[^`]+)`/);
        assert.match(res, /Rating updates:/);

        const matches = getRecentMatches(10);
        assert.equal(matches.length, 2);
        assert.notEqual(matches[0].id, matches[1].id);

        const idMatches = [...res.matchAll(/`(m_[^`]+)`/g)].map((m) => m[1]);
        assert.equal(idMatches.length, 2);
        const [id1, id2] = idMatches;

        const mockSock = {
          groupMetadata: async () => ({
            participants: [{ id: 'admin@s.whatsapp.net', admin: 'admin' }]
          })
        };

        // Edit only match 1 by its individual ID
        const editRes = await handleEditScore(mockSock, 'test@g.us', 'admin@s.whatsapp.net', 'Admin', `${id1} 6-0 6-0`);
        assert.match(editRes, /Updated match score/);
        assert.equal(findMatchByIdOrIndex(id1).score, '6-0 6-0');
        assert.equal(findMatchByIdOrIndex(id2).score, '6-3 4-6');

        // Delete only match 1 by its individual ID; match 2 remains intact
        const delRes = await handleDeleteScore(mockSock, 'test@g.us', 'admin@s.whatsapp.net', 'Admin', id1);
        assert.match(delRes, /Deleted match score/);
        assert.equal(findMatchByIdOrIndex(id1), null);
        assert.ok(findMatchByIdOrIndex(id2));
        assert.equal(ratings.getRating('BatchP1'), 3.50);
        assert.equal(ratings.getRating('BatchP2'), 3.50);
      });

      it('should consolidate net rating updates when a player appears in multiple batch matches', () => {
        resetStatsStore();

        ratings.setRating('NetAlice', 3.50);
        ratings.setRating('NetBob', 3.50);
        ratings.setRating('NetCharlie', 3.50);

        const res = handleScoreCommand('!score NetAlice vs NetBob 6-2; NetAlice vs NetCharlie 6-1');
        assert.match(res, /Recorded 2 match scores:/);

        // NetAlice should appear once in Rating updates with final rating matching stored rating
        const ratingSection = res.split('Rating updates:')[1] || '';
        const aliceLines = ratingSection.split('\n').filter((l) => l.includes('NetAlice:'));
        assert.equal(aliceLines.length, 1);
        assert.ok(aliceLines[0].includes('3.50 → '));
        assert.ok(aliceLines[0].includes(ratings.formatRating(ratings.getRating('NetAlice'))));
      });

      it('should not record any match in stats when a multi-score batch has an error on entry #2', () => {
        resetStatsStore();

        const res = handleScoreCommand('!score BatchOk1 vs BatchOk2 6-4; BadLineWithoutScore');
        assert.match(res, /Couldn't parse entry #2/);
        assert.match(res, /No scores were recorded/);
        assert.equal(getRecentMatches(10).length, 0);
      });

      it('should record multiple matches from free-form @tenbot chat messages and deduplicate repeats', () => {
        resetStatsStore();
        const chatId = '120363000000000099@g.us';
        const activePolls = new Map([
          ['poll_1', { remoteJid: chatId, lastPlayers: ['FreeP1', 'FreeP2', 'FreeP3', 'FreeP4'] }]
        ]);
        const candidates = [
          '@tenbot\nFreeP1 vs FreeP2 6-4\nFreeP3 vs FreeP4 6-3',
          'FreeP1 vs FreeP2 6-4\nFreeP3 vs FreeP4 6-3'
        ];

        const res = handleFreeformScore(candidates, chatId, 'FreeP1', activePolls);
        assert.ok(res);
        assert.match(res, /Recorded 2 match scores:/);
        assert.match(res, /FreeP1 vs FreeP2 \(6-4\)/);
        assert.match(res, /FreeP3 vs FreeP4 \(6-3\)/);

        // Immediate repeat is ignored
        const repeatRes = handleFreeformScore(candidates, chatId, 'FreeP1', activePolls);
        assert.equal(repeatRes, null);
      });
    });

    describe('monthly leaderboard reset notifications', () => {
      let originalNotifFile = null;
      let notifFileExisted = false;

      before(() => {
        if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
          notifFileExisted = true;
          originalNotifFile = fs.readFileSync(LEADERBOARD_NOTIFICATIONS_FILE, 'utf-8');
        }
      });

      after(() => {
        if (notifFileExisted && originalNotifFile !== null) {
          fs.writeFileSync(LEADERBOARD_NOTIFICATIONS_FILE, originalNotifFile);
        } else if (!notifFileExisted && fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
          fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
        }
      });

      it('should compute previous month info including year rollover', () => {
        const dec = getPreviousMonthInfo(new Date('2026-12-01T16:00:00Z')); // Dec 1 8am PT
        assert.equal(dec.year, 2026);
        assert.equal(dec.month, 10); // November
        assert.equal(dec.monthKey, '2026-11');
        assert.equal(dec.currentYear, 2026);
        assert.equal(dec.currentMonth, 11);

        const jan = getPreviousMonthInfo(new Date('2027-01-01T16:00:00Z')); // Jan 1 8am PT
        assert.equal(jan.year, 2026);
        assert.equal(jan.month, 11); // December
        assert.equal(jan.monthKey, '2026-12');
        assert.equal(jan.currentYear, 2027);
        assert.equal(jan.currentMonth, 0);
      });

      it('should publish old monthly leaderboard to the group on month reset without duplicates and respecting quiet hours', async () => {
        const GROUP_ID = '120363403838804497@g.us';
        const NO_NOTIF_GROUP = '120363403838804999@g.us';
        const EMPTY_GROUP = '120363000000000777@g.us';
        const OTHER_MONTH_ONLY_GROUP = '120363000000000888@g.us';
        const NOTIF_1 = '90611059302558@lid';
        const NOTIF_2 = '165777365799110@lid';

        if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
          fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
        }
        resetStatsStore({
          availability: [],
          matches: [
            {
              id: 'm_nov_1',
              winner: 'NovWinner',
              loser: 'NovLoser',
              winners: ['NovWinner'],
              losers: ['NovLoser'],
              score: '6-2 6-3',
              sets: [[6, 2], [6, 3]],
              format: 'vs',
              chatId: GROUP_ID,
              date: '2026-11-28T18:00:00Z'
            },
            {
              id: 'm_nov_2',
              winner: 'OtherWinner',
              loser: 'OtherLoser',
              winners: ['OtherWinner'],
              losers: ['OtherLoser'],
              score: '6-4 6-4',
              sets: [[6, 4], [6, 4]],
              format: 'vs',
              chatId: NO_NOTIF_GROUP,
              date: '2026-11-29T18:00:00Z'
            },
            {
              id: 'm_oct_only',
              winner: 'OctWinner',
              loser: 'OctLoser',
              winners: ['OctWinner'],
              losers: ['OctLoser'],
              score: '6-1 6-1',
              sets: [[6, 1], [6, 1]],
              format: 'vs',
              chatId: OTHER_MONTH_ONLY_GROUP,
              date: '2026-10-25T18:00:00Z'
            },
            {
              id: 'm_dec_only',
              winner: 'DecWinner',
              loser: 'DecLoser',
              winners: ['DecWinner'],
              losers: ['DecLoser'],
              score: '6-2 6-2',
              sets: [[6, 2], [6, 2]],
              format: 'vs',
              chatId: OTHER_MONTH_ONLY_GROUP,
              date: '2026-12-01T15:00:00Z'
            }
          ]
        });

        const sent = [];
        const mockSock = {
          sendMessage: async (jid, content) => {
            sent.push({ jid, text: content?.text || '' });
            return { key: { id: `msg_${sent.length}` } };
          }
        };

        const origLoad = groupsConfig.loadRawConfig;
        const origGetCfg = groupsConfig.getGroupConfig;
        const origQuiet = groupsConfig.isInQuietHours;

        groupsConfig.loadRawConfig = () => ({
          groups: {
            [GROUP_ID]: { name: 'Bot-testing', notifications: [NOTIF_1, NOTIF_2] },
            [NO_NOTIF_GROUP]: { name: 'No-Notifs-Group' },
            [EMPTY_GROUP]: { name: 'Empty-Group', notifications: [NOTIF_1] },
            [OTHER_MONTH_ONLY_GROUP]: { name: 'Other-Month-Only-Group' }
          }
        });
        groupsConfig.getGroupConfig = (gid) => ({
          name: gid === GROUP_ID
            ? 'Bot-testing'
            : (gid === NO_NOTIF_GROUP
              ? 'No-Notifs-Group'
              : (gid === OTHER_MONTH_ONLY_GROUP ? 'Other-Month-Only-Group' : 'Empty-Group'))
        });
        groupsConfig.isInQuietHours = (nowMs) => new Date(nowMs).getUTCHours() === 8; // 00:00 PT = 08:00 UTC (quiet hours)

        try {
          // 1. During quiet hours (Dec 1 00:00 PT = 08:00 UTC): deferred
          const quietRes = await publishMonthlyLeaderboards(mockSock, { now: new Date('2026-12-01T08:00:00Z') });
          assert.equal(quietRes.length, 0);
          assert.equal(sent.length, 0);

          // 2. Outside quiet hours (Dec 1 08:00 PT = 16:00 UTC): posts November leaderboard directly to each group with Nov scores, skips EMPTY_GROUP and OTHER_MONTH_ONLY_GROUP
          const res1 = await publishMonthlyLeaderboards(mockSock, { now: new Date('2026-12-01T16:00:00Z') });
          assert.equal(res1.length, 2);
          assert.deepEqual(res1.map((r) => r.chatId), [GROUP_ID, NO_NOTIF_GROUP]);
          assert.ok(res1.every((r) => r.monthKey === '2026-11'));
          assert.ok(res1.every((r) => r.winnersPublished === true));
          assert.equal(sent.length, 4);
          assert.deepEqual(sent.map((m) => m.jid), [GROUP_ID, GROUP_ID, NO_NOTIF_GROUP, NO_NOTIF_GROUP]);
          assert.match(sent[0].text, /Final Monthly Leaderboard — November 2026/);
          assert.match(sent[0].text, /November 2026/);
          assert.match(sent[0].text, /December 2026/);
          assert.match(sent[0].text, /NovWinner/);
          assert.match(sent[0].text, /NovLoser/);
          assert.match(sent[1].text, /November 2026 — Top 2 Winners & Performance Insights/);
          assert.match(sent[1].text, /🥇 \*1st Place — Champion: NovWinner\*/);
          assert.match(sent[1].text, /🥈 \*2nd Place — Runner-Up: NovLoser\*/);
          assert.match(sent[2].text, /Final Monthly Leaderboard — November 2026/);
          assert.match(sent[2].text, /OtherWinner/);
          assert.match(sent[3].text, /OtherWinner/);

          // 3. Running again in the same new month must NOT resend
          const res2 = await publishMonthlyLeaderboards(mockSock, { now: new Date('2026-12-02T16:00:00Z') });
          assert.equal(res2.length, 0);
          assert.equal(sent.length, 4);
        } finally {
          groupsConfig.loadRawConfig = origLoad;
          groupsConfig.getGroupConfig = origGetCfg;
          groupsConfig.isInQuietHours = origQuiet;
        }
      });

      it('should send a second message declaring Top 3 winners with performance summaries and insights', async () => {
        const GROUP_ID = '120363403838804497@g.us';
        if (fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) {
          fs.unlinkSync(LEADERBOARD_NOTIFICATIONS_FILE);
        }

        resetStatsStore({
          availability: [],
          matches: [
            {
              id: 'm_1',
              winner: 'Alice & Bob',
              loser: 'Charlie & Dave',
              winners: ['Alice', 'Bob'],
              losers: ['Charlie', 'Dave'],
              score: '6-0 6-4',
              sets: [[6, 0], [6, 4]],
              format: 'vs',
              ratingChanges: [
                { name: 'Alice', delta: 0.04 },
                { name: 'Bob', delta: 0.04 },
                { name: 'Charlie', delta: -0.04 },
                { name: 'Dave', delta: -0.04 }
              ],
              chatId: GROUP_ID,
              date: '2026-11-10T18:00:00Z'
            },
            {
              id: 'm_2',
              winner: 'Alice & Bob',
              loser: 'Charlie & Eve',
              winners: ['Alice', 'Bob'],
              losers: ['Charlie', 'Eve'],
              score: '6-2 7-6',
              sets: [[6, 2], [7, 6]],
              format: 'vs',
              ratingChanges: [
                { name: 'Alice', delta: 0.03 },
                { name: 'Bob', delta: 0.03 },
                { name: 'Charlie', delta: -0.03 },
                { name: 'Eve', delta: -0.03 }
              ],
              chatId: GROUP_ID,
              date: '2026-11-20T18:00:00Z'
            },
            {
              id: 'm_3',
              winner: 'Charlie',
              loser: 'Dave',
              winners: ['Charlie'],
              losers: ['Dave'],
              score: '6-1 6-2',
              sets: [[6, 1], [6, 2]],
              format: 'vs',
              ratingChanges: [
                { name: 'Charlie', delta: 0.05 },
                { name: 'Dave', delta: -0.05 }
              ],
              chatId: GROUP_ID,
              date: '2026-11-25T18:00:00Z'
            },
            {
              id: 'm_4',
              winner: 'Alice',
              loser: 'Eve',
              winners: ['Alice'],
              losers: ['Eve'],
              score: '6-2 6-3',
              sets: [[6, 2], [6, 3]],
              format: 'vs',
              ratingChanges: [
                { name: 'Alice', delta: 0.02 },
                { name: 'Eve', delta: -0.02 }
              ],
              chatId: GROUP_ID,
              date: '2026-11-27T18:00:00Z'
            }
          ]
        });

        const sent = [];
        const mockSock = {
          sendMessage: async (jid, content) => {
            sent.push({ jid, text: content?.text || '' });
            return { key: { id: `msg_${sent.length}` } };
          }
        };

        const origLoad = groupsConfig.loadRawConfig;
        const origGetCfg = groupsConfig.getGroupConfig;
        const origQuiet = groupsConfig.isInQuietHours;

        groupsConfig.loadRawConfig = () => ({
          groups: {
            [GROUP_ID]: { name: 'Top3-Test-Group', leaderboardMinSets: 4 }
          }
        });
        groupsConfig.getGroupConfig = () => ({ name: 'Top3-Test-Group', leaderboardMinSets: 4 });
        groupsConfig.isInQuietHours = () => false;

        try {
          const res = await publishMonthlyLeaderboards(mockSock, { now: new Date('2026-12-01T16:00:00Z') });
          assert.equal(res.length, 1);
          assert.equal(res[0].winnersPublished, true);
          assert.equal(sent.length, 2);

          // First message: Final Monthly Leaderboard
          assert.match(sent[0].text, /Final Monthly Leaderboard — November 2026/);
          assert.match(sent[0].text, /🏆 \*Leaderboard \(November 2026\)\*/);

          // Second message: Top 3 Winners & Performance Insights
          const winnersMsg = sent[1].text;
          assert.match(winnersMsg, /November 2026 — Top 3 Winners & Performance Insights/);
          assert.match(winnersMsg, /Congratulations to our \*Top 3\* winners for \*November 2026\*!/);
          assert.match(winnersMsg, /🥇 \*1st Place — Champion: Alice\*/);
          assert.match(winnersMsg, /🥈 \*2nd Place — Runner-Up: Bob\*/);
          assert.match(winnersMsg, /🥉 \*3rd Place: Charlie\*/);
          assert.doesNotMatch(winnersMsg, /\b4\.|Dave|Eve\b/);
          assert.match(winnersMsg, /Took #1 by \+\d+\.\d{2} avg ahead of #2 \(Bob\)/);
          assert.match(winnersMsg, /Unbeaten month: Swept all 6 sets/);
          assert.match(winnersMsg, /bagel \(6-0\)/);
          assert.match(winnersMsg, /Monthly rating move: ▲ \+0\.09/);
          assert.match(winnersMsg, /Top doubles pairing: 4–0 in sets with Alice/);
          assert.match(winnersMsg, /November 2026 Recap:\* 4 matches • 8 sets • 5 ranked players/);
          assert.match(winnersMsg, /December 2026/);

          // Direct formatter returns same structure
          const direct = formatMonthlyWinnersSummary(GROUP_ID, { year: 2026, month: 10, nextMonthLabel: 'December 2026', skipPrune: true });
          assert.equal(direct, winnersMsg);

          // With default minSets=5, Charlie (6 sets) outranks provisional Bob (4 sets) cleanly without '0.00 avg behind'
          const qualDirect = formatMonthlyWinnersSummary(GROUP_ID, { year: 2026, month: 10, minSets: 5, skipPrune: true });
          assert.match(qualDirect, /🥈 \*2nd Place — Runner-Up: Charlie\*/);
          assert.match(qualDirect, /🥉 \*3rd Place: Bob\*[\s\S]*Provisional \(<5 sets\): Ranked below qualified #2 \(Charlie\)/);
          assert.doesNotMatch(qualDirect, /0\.00 avg behind/);
        } finally {
          groupsConfig.loadRawConfig = origLoad;
          groupsConfig.getGroupConfig = origGetCfg;
          groupsConfig.isInQuietHours = origQuiet;
        }
      });
    });

    describe('configurable leaderboard scoring modes (raw, scaled, elo)', () => {
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      let originalRatings = null;

      before(() => {
        if (fs.existsSync(RATINGS_FILE)) {
          originalRatings = fs.readFileSync(RATINGS_FILE, 'utf-8');
        }
      });

      after(() => {
        if (originalRatings !== null) {
          fs.writeFileSync(RATINGS_FILE, originalRatings);
        }
      });

      it('should calculate scoreSetPoints identically on balanced teams and adjust correctly for mismatches', () => {
        for (const mode of ['raw', 'scaled', 'elo']) {
          assert.deepEqual(scoreSetPoints(6, 0, { mode, ratingA: 7.0, ratingB: 7.0 }), { a: 16, b: 0, decided: true });
          assert.deepEqual(scoreSetPoints(6, 4, { mode, ratingA: 7.0, ratingB: 7.0 }), { a: 12, b: 4, decided: true });
        }

        // Approach 2 ('scaled'): Strong 7.50 vs Weak 6.50 (factors 0.75 vs 1.25)
        assert.deepEqual(scoreSetPoints(6, 0, { mode: 'scaled', ratingA: 7.5, ratingB: 6.5 }), { a: 12, b: 0, decided: true });
        assert.deepEqual(scoreSetPoints(6, 2, { mode: 'scaled', ratingA: 7.5, ratingB: 6.5 }), { a: 10.5, b: 2.5, decided: true });
        assert.deepEqual(scoreSetPoints(6, 4, { mode: 'scaled', ratingA: 7.5, ratingB: 6.5 }), { a: 9, b: 5, decided: true });

        // Approach 2 ('scaled') keeps winner > loser even on 7-6 at max cap (0.70 vs 1.30)
        assert.deepEqual(scoreSetPoints(7, 6, { mode: 'scaled', ratingA: 8.5, ratingB: 6.0 }), { a: 7.7, b: 6.5, decided: true });

        // Approach 2 ('scaled') upset: 6.50 beats 7.50 (1.25 vs 0.75) -> 6-4 gives 15 vs 3, 6-0 capped at 16 vs 0
        assert.deepEqual(scoreSetPoints(6, 4, { mode: 'scaled', ratingA: 6.5, ratingB: 7.5 }), { a: 15, b: 3, decided: true });
        assert.deepEqual(scoreSetPoints(6, 0, { mode: 'scaled', ratingA: 6.5, ratingB: 7.5 }), { a: 16, b: 0, decided: true });

        // Approach 1 ('elo'): Strong 7.50 vs Weak 6.50
        assert.deepEqual(scoreSetPoints(6, 0, { mode: 'elo', ratingA: 7.5, ratingB: 6.5 }), { a: 10.84, b: 5.16, decided: true });
        assert.deepEqual(scoreSetPoints(6, 2, { mode: 'elo', ratingA: 7.5, ratingB: 6.5 }), { a: 8.84, b: 7.16, decided: true });
        assert.deepEqual(scoreSetPoints(6, 4, { mode: 'elo', ratingA: 7.5, ratingB: 6.5 }), { a: 6.84, b: 9.16, decided: true });

        // Approach 1 ('elo') upset: 6.50 beats 7.50 6-4 -> clamped to [0, 16]
        assert.deepEqual(scoreSetPoints(6, 4, { mode: 'elo', ratingA: 6.5, ratingB: 7.5 }), { a: 16, b: 0, decided: true });
      });

      it('should apply configured group scoring mode to newly recorded matches and retroactively to existing month matches via delta reconstruction', () => {
        const GROUP_ID = '120363000000000123@g.us';
        const origGetCfg = groupsConfig.getGroupConfig;
        const scoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
        const now = new Date();
        const sjNow = require('../lib/stats').getSanJoseParts(now);
        const d1 = new Date(Date.UTC(sjNow.year, sjNow.month, sjNow.day, 15, 0, 0)).toISOString();
        const d2 = new Date(Date.UTC(sjNow.year, sjNow.month, sjNow.day, 17, 0, 0)).toISOString();
        const d3 = new Date(Date.UTC(sjNow.year, sjNow.month, sjNow.day, 19, 0, 0)).toISOString();

        try {
          resetStatsStore();
          if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);

          // Current ratings after two legacy matches already recorded earlier this month without `from`
          ratings.setRating('LegacyStrong1', 4.08);
          ratings.setRating('LegacyStrong2', 3.56);
          ratings.setRating('LegacyWeak1', 3.42);
          ratings.setRating('LegacyWeak2', 2.94);

          const legacyMatches = [
            {
              id: 'm_legacy_1',
              winner: 'LegacyStrong1 & LegacyStrong2',
              loser: 'LegacyWeak1 & LegacyWeak2',
              winners: ['LegacyStrong1', 'LegacyStrong2'],
              losers: ['LegacyWeak1', 'LegacyWeak2'],
              score: '6-0',
              sets: [[6, 0]],
              format: 'vs',
              ratingChanges: [
                { name: 'LegacyStrong1', delta: 0.06 },
                { name: 'LegacyStrong2', delta: 0.06 },
                { name: 'LegacyWeak1', delta: -0.06 },
                { name: 'LegacyWeak2', delta: -0.06 }
              ],
              chatId: GROUP_ID,
              date: d1
            },
            {
              id: 'm_legacy_2',
              winner: 'LegacyStrong1',
              loser: 'LegacyWeak1',
              winners: ['LegacyStrong1'],
              losers: ['LegacyWeak1'],
              score: '6-4',
              sets: [[6, 4]],
              format: 'vs',
              ratingChanges: [
                { name: 'LegacyStrong1', delta: 0.02 },
                { name: 'LegacyWeak1', delta: -0.02 }
              ],
              chatId: GROUP_ID,
              date: d2
            }
          ];
          resetStatsStore({ matches: legacyMatches });

          // Record a new match in the same month (captures `from` & `to` in ratingChanges)
          const scoreRes = applyScoreReport({
            winners: ['LegacyStrong2'],
            losers: ['LegacyWeak2'],
            sets: [[6, 0]],
            chatId: GROUP_ID,
            date: d3
          });
          assert.match(scoreRes, /Recorded: LegacyStrong2 vs LegacyWeak2 \(6-0\)/);

          const allSaved = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
          const newest = allSaved[allSaved.length - 1];
          assert.equal(newest.ratingChanges[0].from, 3.56);
          assert.equal(typeof newest.ratingChanges[0].to, 'number');

          // 1. Mode = 'raw'
          groupsConfig.getGroupConfig = () => ({ name: 'Scoring-Test', leaderboardScoring: 'raw' });
          const rawBoard = getLeaderboard(GROUP_ID, { now, skipPrune: true });
          assert.equal(rawBoard.find((p) => p.name === 'LegacyStrong2').points, 32);
          assert.match(formatLeaderboard(GROUP_ID, { now, skipPrune: true }), /Scoring: smoothed pts\/set/);

          // 2. Switch group config to 'scaled' -> retroactively applies to legacy matches & new match
          groupsConfig.getGroupConfig = () => ({ name: 'Scoring-Test', leaderboardScoring: 'scaled' });
          const scaledBoard = getLeaderboard(GROUP_ID, { now, skipPrune: true });
          assert.equal(scaledBoard.find((p) => p.name === 'LegacyStrong2').points, 23.2);
          assert.equal(scaledBoard.find((p) => p.name === 'LegacyWeak2').points, 0);

          const scaledText = formatLeaderboard(GROUP_ID, { now, skipPrune: true });
          assert.match(scaledText, /rating-scaled smoothed pts\/set/);
          assert.match(scaledText, /23\.2 pts/);

          const scaledAnalytics = buildMonthlyPerformanceAnalytics(GROUP_ID, { now });
          assert.equal(scaledAnalytics.playerDetails.get('legacystrong2').points, 23.2);
          const scaledSummary = formatMonthlyWinnersSummary(GROUP_ID, { now, skipPrune: true });
          assert.match(scaledSummary, /23\.2 pts/);

          // 3. Switch group config to 'elo'
          groupsConfig.getGroupConfig = () => ({ name: 'Scoring-Test', leaderboardScoring: 'elo' });
          const eloBoard = getLeaderboard(GROUP_ID, { now, skipPrune: true });
          const eloWeak2 = eloBoard.find((p) => p.name === 'LegacyWeak2');
          assert.ok(eloWeak2.points > 10 && eloWeak2.points < 13);
          assert.match(formatLeaderboard(GROUP_ID, { now, skipPrune: true }), /Elo-adjusted smoothed pts\/set/);
        } finally {
          groupsConfig.getGroupConfig = origGetCfg;
          if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
          resetStatsStore();
        }
      });
    });

    describe('migrateSlashRecordedMatches', () => {
      it('should split old A/B vs C/D score records, fix ratings, remove composite keys, and be idempotent', () => {
        const GROUP_ID = '120363403838804777@g.us';
        const scoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
        const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
        const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;

        try {
          resetStatsStore();
          ratings.setRating('SlashAlice', 3.0);
          ratings.setRating('SlashBob', 3.0);
          ratings.setRating('SlashCharlie', 3.0);
          ratings.setRating('SlashDave', 3.0);
          // Simulate bogus composite entries created by an old unsplit "A/B vs C/D" report
          ratings.setRating('SlashAlice/SlashBob', 3.06);
          ratings.setRating('SlashCharlie/SlashDave', 2.94);

          const oldMatch = {
            id: 'm_slash_legacy_1',
            winner: 'SlashAlice/SlashBob',
            loser: 'SlashCharlie/SlashDave',
            winners: ['SlashAlice/SlashBob'],
            losers: ['SlashCharlie/SlashDave'],
            score: '6-4 6-2',
            sets: [[6, 4], [6, 2]],
            format: 'vs',
            ratingChanges: [
              { name: 'SlashAlice/SlashBob', delta: 0.06, from: 3.0, to: 3.06 },
              { name: 'SlashCharlie/SlashDave', delta: -0.06, from: 3.0, to: 2.94 }
            ],
            date: new Date().toISOString(),
            chatId: GROUP_ID
          };
          saveGroupScores(GROUP_ID, [oldMatch]);

          const migratedCount = migrateSlashRecordedMatches();
          assert.equal(migratedCount, 1);

          const updated = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
          assert.equal(updated.length, 1);
          assert.equal(updated[0].winner, 'SlashAlice & SlashBob');
          assert.equal(updated[0].loser, 'SlashCharlie & SlashDave');
          assert.deepEqual(updated[0].winners, ['SlashAlice', 'SlashBob']);
          assert.deepEqual(updated[0].losers, ['SlashCharlie', 'SlashDave']);
          assert.deepEqual(updated[0].ratingChanges.map((c) => c.name), [
            'SlashAlice',
            'SlashBob',
            'SlashCharlie',
            'SlashDave'
          ]);

          // Composite bogus rating entries removed; individual players received 6-4 6-2 (+0.06 / -0.06)
          assert.equal(ratings.findPlayer('SlashAlice/SlashBob'), null);
          assert.equal(ratings.findPlayer('SlashCharlie/SlashDave'), null);
          assert.equal(ratings.getRating('SlashAlice'), 3.06);
          assert.equal(ratings.getRating('SlashBob'), 3.06);
          assert.equal(ratings.getRating('SlashCharlie'), 2.94);
          assert.equal(ratings.getRating('SlashDave'), 2.94);

          // Leaderboard now credits all 4 individual players instead of A/B
          const board = getLeaderboard(GROUP_ID, { skipPrune: true });
          assert.deepEqual(
            board.map((p) => p.name).sort(),
            ['SlashAlice', 'SlashBob', 'SlashCharlie', 'SlashDave']
          );

          // Second run is a no-op and does not double-apply ratings
          const secondRun = migrateSlashRecordedMatches();
          assert.equal(secondRun, 0);
          assert.equal(ratings.getRating('SlashAlice'), 3.06);
          assert.equal(ratings.getRating('SlashCharlie'), 2.94);
        } finally {
          if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
          if (origRatingsRaw !== null) {
            ratings.save(JSON.parse(origRatingsRaw));
          } else if (fs.existsSync(RATINGS_FILE)) {
            fs.unlinkSync(RATINGS_FILE);
            ratings.save({ players: {} });
          }
          resetStatsStore();
        }
      });
    });

    describe('canonical LID storage, dynamic name resolution, and migrateScoresToCanonicalIds', () => {
      it('should store canonical LIDs for @mentions and registered players, resolve display names dynamically across outputs, and survive renames', async () => {
        const GROUP_ID = '120363403838804888@g.us';
        const scoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
        const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
        const NAMES_FILE = path.join(DATA_DIR, 'names.json');
        const groupNamesFile = namesStore.getGroupFilePath(GROUP_ID);
        const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
        const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
        const origGroupNamesRaw = groupNamesFile && fs.existsSync(groupNamesFile) ? fs.readFileSync(groupNamesFile, 'utf-8') : null;

        try {
          resetStatsStore();
          namesStore.setName('12000111@lid', 'TestAlpha', [], '14085550111@s.whatsapp.net');
          namesStore.setName('12213414@lid', 'TestBravo', [], '14085550222@s.whatsapp.net');
          namesStore.setName('2131312313@lid', 'TestCharlie', [], '14085550333@s.whatsapp.net');
          namesStore.setName('1231233@lid', 'TestDelta', [], '14085550444@s.whatsapp.net');
          namesStore.setGroupMembers(GROUP_ID, [
            { lid: '12000111@lid', id: '14085550111@s.whatsapp.net' },
            { lid: '12213414@lid', id: '14085550222@s.whatsapp.net' },
            { lid: '2131312313@lid', id: '14085550333@s.whatsapp.net' },
            { lid: '1231233@lid', id: '14085550444@s.whatsapp.net' },
            { lid: '99998888@lid' }
          ]);
          ratings.setRating('12000111@lid', 3.5);
          ratings.setRating('12213414@lid', 3.5);
          ratings.setRating('2131312313@lid', 3.5);
          ratings.setRating('1231233@lid', 3.5);

          const reply = handleScoreCommand(
            '!score TestAlpha & \u2068@12213414\u2069 beat @2131312313 & @1231233 7-5',
            GROUP_ID,
            { mentionedJids: ['12213414@lid', '2131312313@lid', '1231233@lid'] }
          );
          assert.match(reply, /Recorded: TestAlpha & TestBravo vs TestCharlie & TestDelta \(7-5\)/);
          assert.equal(reply.includes('@12213414'), false);
          assert.equal(reply.includes('@2131312313'), false);
          assert.equal(reply.includes('@1231233'), false);

          const stored = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
          assert.equal(stored.length, 1);
          assert.deepEqual(stored[0].winners, ['12000111@lid', '12213414@lid']);
          assert.deepEqual(stored[0].losers, ['2131312313@lid', '1231233@lid']);
          assert.equal(stored[0].winner, 'TestAlpha & TestBravo');
          assert.equal(stored[0].loser, 'TestCharlie & TestDelta');
          assert.deepEqual(stored[0].ratingChanges.map((c) => c.id), [
            '12000111@lid',
            '12213414@lid',
            '2131312313@lid',
            '1231233@lid'
          ]);
          assert.deepEqual(stored[0].ratingChanges.map((c) => c.name), [
            'TestAlpha',
            'TestBravo',
            'TestCharlie',
            'TestDelta'
          ]);

          // Rename TestBravo -> BravoRenamed in names.json without modifying scores/<group>.json
          namesStore.setName('12213414@lid', 'BravoRenamed', [], '14085550222@s.whatsapp.net');

          const listOut = handleListScores(GROUP_ID, '@12213414');
          assert.match(listOut, /Player: BravoRenamed/);
          assert.match(listOut, /TestAlpha & BravoRenamed/);

          const board = getLeaderboard(GROUP_ID, { skipPrune: true });
          const bravoEntry = board.find((p) => p.id === '12213414@lid');
          assert.ok(bravoEntry);
          assert.equal(bravoEntry.name, 'BravoRenamed');

          const winnersSummary = formatMonthlyWinnersSummary(GROUP_ID);
          assert.match(winnersSummary, /BravoRenamed/);

          // Ownership check by LID even if pushName is stale/different
          const sock = { groupMetadata: async () => ({ participants: [] }) };
          const canEdit = await canUserManageScore(sock, GROUP_ID, '12213414@lid', 'StalePushName', stored[0]);
          assert.equal(canEdit, true);

          // Unregistered @99998888 gets stored as 99998888@lid and auto-resolves once registered later
          const unregReply = handleScoreCommand(
            '!score TestAlpha vs @99998888 6-2',
            GROUP_ID,
            { mentionedJids: ['99998888@lid'] }
          );
          assert.match(unregReply, /Recorded: TestAlpha vs Player \(8888\) \(6-2\)/);
          const storedAfterUnreg = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
          assert.deepEqual(storedAfterUnreg[1].losers, ['99998888@lid']);
          assert.equal(storedAfterUnreg[1].ratingChanges[1].id, '99998888@lid');
          assert.equal(storedAfterUnreg[1].ratingChanges[1].name, 'Player (8888)');

          // Now register 99998888@lid as "Newcomer" -> dynamically resolved everywhere
          namesStore.setName('99998888@lid', 'Newcomer');
          assert.match(handleListScores(GROUP_ID, '2'), /Newcomer/);
          const boardAfterReg = getLeaderboard(GROUP_ID, { skipPrune: true });
          assert.ok(boardAfterReg.some((p) => p.id === '99998888@lid' && p.name === 'Newcomer'));
        } finally {
          if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
          if (origGroupNamesRaw !== null && groupNamesFile) {
            fs.writeFileSync(groupNamesFile, origGroupNamesRaw);
          } else if (groupNamesFile && fs.existsSync(groupNamesFile)) {
            fs.unlinkSync(groupNamesFile);
          }
          if (origNamesRaw !== null) {
            fs.writeFileSync(NAMES_FILE, origNamesRaw);
          } else if (fs.existsSync(NAMES_FILE)) {
            fs.unlinkSync(NAMES_FILE);
          }
          namesStore.reload();
          if (origRatingsRaw !== null) {
            ratings.save(JSON.parse(origRatingsRaw));
          } else if (fs.existsSync(RATINGS_FILE)) {
            fs.unlinkSync(RATINGS_FILE);
            ratings.save({ players: {} });
          }
          resetStatsStore();
        }
      });

      it('should migrate legacy scores with @digits mentions and unambiguous names to canonical LIDs idempotently', () => {
        const GROUP_ID = '120363403838804889@g.us';
        const OTHER_GROUP_ID = '120363403838804890@g.us';
        const scoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
        const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
        const NAMES_FILE = path.join(DATA_DIR, 'names.json');
        const groupNamesFile = namesStore.getGroupFilePath(GROUP_ID);
        const otherGroupNamesFile = namesStore.getGroupFilePath(OTHER_GROUP_ID);
        const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
        const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
        const origGroupNamesRaw = groupNamesFile && fs.existsSync(groupNamesFile) ? fs.readFileSync(groupNamesFile, 'utf-8') : null;
        const origOtherGroupNamesRaw = otherGroupNamesFile && fs.existsSync(otherGroupNamesFile) ? fs.readFileSync(otherGroupNamesFile, 'utf-8') : null;

        try {
          resetStatsStore();
          namesStore.setName('12000111@lid', 'MigAlpha');
          namesStore.setName('12213414@lid', 'MigBravo');
          namesStore.setName('2131312313@lid', 'MigCharlie');
          namesStore.setName('3331111@lid', 'MigSam');
          namesStore.setName('3332222@lid', 'MigSam');
          namesStore.setGroupMembers(GROUP_ID, [
            { lid: '12000111@lid' },
            { lid: '12213414@lid' },
            { lid: '2131312313@lid' },
            { lid: '3331111@lid' },
            { lid: '3332222@lid' }
          ]);

          // Simulate orphaned @12213414 key in ratings.json
          const rData = ratings.load();
          rData.players['@12213414'] = { rating: 3.6, locallyModified: true, updatedAt: new Date().toISOString() };
          ratings.save(rData);

          const legacyMatch = {
            id: 'm_mig_canon_1',
            winner: 'MigAlpha & @12213414',
            loser: '@2131312313 & UnregisteredGuest',
            winners: ['MigAlpha', '@12213414'],
            losers: ['@2131312313', 'UnregisteredGuest'],
            score: '7-5',
            sets: [[7, 5]],
            format: 'vs',
            ratingChanges: [
              { name: 'MigAlpha', delta: 0.04, from: 3.0, to: 3.04 },
              { name: '@12213414', delta: 0.04, from: 3.56, to: 3.6 },
              { name: '@2131312313', delta: -0.04, from: 3.0, to: 2.96 },
              { name: 'UnregisteredGuest', delta: -0.04, from: 3.0, to: 2.96 }
            ],
            date: new Date().toISOString(),
            chatId: GROUP_ID
          };
          const ambiguousMatch = {
            id: 'm_mig_canon_2',
            winner: 'MigSam',
            loser: 'UnregisteredGuest',
            winners: ['MigSam'],
            losers: ['UnregisteredGuest'],
            score: '6-4',
            sets: [[6, 4]],
            format: 'vs',
            ratingChanges: [],
            date: new Date().toISOString(),
            chatId: GROUP_ID
          };
          saveGroupScores(GROUP_ID, [legacyMatch, ambiguousMatch]);

          const migratedCount = migrateScoresToCanonicalIds(GROUP_ID);
          assert.equal(migratedCount, 1);

          const updated = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
          assert.deepEqual(updated[0].winners, ['12000111@lid', '12213414@lid']);
          assert.deepEqual(updated[0].losers, ['2131312313@lid', 'UnregisteredGuest']);
          assert.equal(updated[0].winner, 'MigAlpha & MigBravo');
          assert.equal(updated[0].loser, 'MigCharlie & UnregisteredGuest');
          assert.equal(updated[0].ratingChanges[0].id, '12000111@lid');
          assert.equal(updated[0].ratingChanges[1].id, '12213414@lid');
          assert.equal(updated[0].ratingChanges[1].name, 'MigBravo');
          assert.equal(updated[0].ratingChanges[2].id, '2131312313@lid');
          assert.equal(updated[0].ratingChanges[2].name, 'MigCharlie');
          assert.equal(updated[0].ratingChanges[3].id, undefined);
          assert.equal(updated[0].ratingChanges[3].name, 'UnregisteredGuest');

          // Ambiguous name in same group is left untouched to avoid guessing wrong person
          assert.deepEqual(updated[1].winners, ['MigSam']);

          // Orphaned @12213414 key in ratings.json was migrated to 12213414@lid
          const rAfter = ratings.load();
          assert.equal(rAfter.players['@12213414'], undefined);
          assert.equal(rAfter.players['12213414@lid'].rating, 3.6);

          // Second run is idempotent
          const secondCount = migrateScoresToCanonicalIds(GROUP_ID);
          assert.equal(secondCount, 0);
        } finally {
          if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
          for (const [gf, raw] of [[groupNamesFile, origGroupNamesRaw], [otherGroupNamesFile, origOtherGroupNamesRaw]]) {
            if (raw !== null && gf) fs.writeFileSync(gf, raw);
            else if (gf && fs.existsSync(gf)) fs.unlinkSync(gf);
          }
          if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
          else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
          namesStore.reload();
          if (origRatingsRaw !== null) ratings.save(JSON.parse(origRatingsRaw));
          else if (fs.existsSync(RATINGS_FILE)) {
            fs.unlinkSync(RATINGS_FILE);
            ratings.save({ players: {} });
          }
          resetStatsStore();
        }
      });

      it('should display full names across !score, !scores, !scores <player>, and legacy match display when displayNameStyle=fullname', () => {
        const GROUP_ID = '120363403838804891@g.us';
        const scoreFile = path.join(SCORES_DIR, `${GROUP_ID}.json`);
        const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
        const NAMES_FILE = path.join(DATA_DIR, 'names.json');
        const groupNamesFile = namesStore.getGroupFilePath(GROUP_ID);
        const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
        const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
        const origGroupNamesRaw = groupNamesFile && fs.existsSync(groupNamesFile) ? fs.readFileSync(groupNamesFile, 'utf-8') : null;
        const origGetDisplayNameStyle = groupsConfig.getDisplayNameStyle;
        const { loadGroupScores } = require('../lib/stats');
        let currentStyle = 'fullname';

        try {
          resetStatsStore();
          groupsConfig.getDisplayNameStyle = (id) => (id === GROUP_ID ? currentStyle : 'whatsapp');
          namesStore.setName('5551001@lid', 'AliceWA', ['Ali'], '14085551001@s.whatsapp.net');
          namesStore.setFullName('5551001@lid', 'Alice Anderson');
          namesStore.setName('5551002@lid', 'BobWA', [], '14085551002@s.whatsapp.net');
          namesStore.setFullName('5551002@lid', 'Bob Barker');
          namesStore.setName('5551003@lid', 'CarolWA', [], '14085551003@s.whatsapp.net');
          namesStore.setGroupMembers(GROUP_ID, [
            { lid: '5551001@lid', id: '14085551001@s.whatsapp.net' },
            { lid: '5551002@lid', id: '14085551002@s.whatsapp.net' },
            { lid: '5551003@lid', id: '14085551003@s.whatsapp.net' }
          ]);
          ratings.setRating('5551001@lid', 3.5, { jid: '5551001@lid', chatId: GROUP_ID });
          ratings.setRating('5551002@lid', 3.5, { jid: '5551002@lid', chatId: GROUP_ID });
          ratings.setRating('5551003@lid', 3.5, { jid: '5551003@lid', chatId: GROUP_ID });

          const scoreOut = handleScoreCommand('!score Ali vs BobWA 6-4 6-3', GROUP_ID);
          assert.match(scoreOut, /Recorded: Alice Anderson vs Bob Barker \(6-4 6-3\)\./);
          assert.match(scoreOut, /Alice Anderson: 3\.50 →/);
          assert.match(scoreOut, /Bob Barker: 3\.50 →/);

          // Also record a match using WA name without IDs (legacy shape) plus a player with no fullName
          const existing = loadGroupScores(GROUP_ID);
          existing.push({
            id: 'm_legacy_name_only',
            winner: 'AliceWA',
            loser: 'CarolWA',
            winners: ['AliceWA'],
            losers: ['CarolWA'],
            score: '6-2 6-2',
            sets: [[6, 2], [6, 2]],
            format: 'vs',
            ratingChanges: [],
            date: new Date(Date.now() - 60000).toISOString(),
            chatId: GROUP_ID
          });
          saveGroupScores(GROUP_ID, existing);

          const scoresFull = handleListScores(GROUP_ID);
          assert.match(scoresFull, /\*Alice Anderson\* vs \*Bob Barker\*/);
          assert.match(scoresFull, /\*Alice Anderson\* vs \*CarolWA\*/);

          const filteredFull = handleListScores(GROUP_ID, 'Ali');
          assert.match(filteredFull, /Player: Alice Anderson/);
          assert.match(filteredFull, /\*Alice Anderson\* vs \*Bob Barker\*/);
          assert.match(filteredFull, /\*Alice Anderson\* vs \*CarolWA\*/);

          // Switching back to whatsapp dynamically changes !scores output
          currentStyle = 'whatsapp';
          const scoresWa = handleListScores(GROUP_ID);
          assert.match(scoresWa, /\*AliceWA\* vs \*BobWA\*/);
          assert.match(scoresWa, /\*AliceWA\* vs \*CarolWA\*/);

          const filteredWa = handleListScores(GROUP_ID, 'Ali');
          assert.match(filteredWa, /Player: AliceWA/);
          assert.match(filteredWa, /\*AliceWA\* vs \*BobWA\*/);
        } finally {
          groupsConfig.getDisplayNameStyle = origGetDisplayNameStyle;
          if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
          if (origGroupNamesRaw !== null && groupNamesFile) fs.writeFileSync(groupNamesFile, origGroupNamesRaw);
          else if (groupNamesFile && fs.existsSync(groupNamesFile)) fs.unlinkSync(groupNamesFile);
          if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
          else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
          namesStore.reload();
          if (origRatingsRaw !== null) ratings.save(JSON.parse(origRatingsRaw));
          else if (fs.existsSync(RATINGS_FILE)) {
            fs.unlinkSync(RATINGS_FILE);
            ratings.save({ players: {} });
          }
          resetStatsStore();
        }
      });
    });
  });
});
