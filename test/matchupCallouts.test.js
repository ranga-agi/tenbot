const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const matchupCallouts = require('../lib/matchupCallouts');
const {
  generateMatchups,
  formatMatchups,
  formatScheduleSets,
  summarizeSchedule
} = require('../lib/matchups');
const {
  applyScoreReport,
  applyMultipleScoreReports,
  handleScoreCommand
} = require('../lib/commands/player/scores');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');
const namesStore = require('../lib/names');
const { routeCommand, executeTool } = require('../lib/commands');
const { helpText } = require('../lib/help');
const { DATA_DIR } = require('../lib/paths');

describe('Matchup Odds & Streak / Upset Callouts', () => {
  const GROUP_ID = '120363403838804497@g.us'; // Bot-testing
  const TEST_SCORES_GROUP = '120363999777666555@g.us';
  const NAMES_FILE = path.join(DATA_DIR, 'names.json');
  const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
  const SCORES_DIR = stats.SCORES_DIR;
  const NAMES_GROUPS_DIR = path.join(DATA_DIR, 'names');

  const ALICE_LID = '111000111@lid';
  const BOB_LID = '222000222@lid';
  const CAROL_LID = '333000333@lid';
  const DAVE_LID = '444000444@lid';
  const ALICE_PN = '14085550101@s.whatsapp.net';
  const BOB_PN = '14085550202@s.whatsapp.net';
  const CAROL_PN = '14085550303@s.whatsapp.net';
  const DAVE_PN = '14085550404@s.whatsapp.net';

  let origNamesRaw = null;
  let origRatingsRaw = null;
  let origScoresFiles = new Map();
  let origNamesGroupFiles = new Map();

  function snapshotData() {
    origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
    origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;

    origScoresFiles = new Map();
    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((x) => x.endsWith('.json'))) {
        origScoresFiles.set(f, fs.readFileSync(path.join(SCORES_DIR, f), 'utf-8'));
      }
    }

    origNamesGroupFiles = new Map();
    if (fs.existsSync(NAMES_GROUPS_DIR)) {
      for (const f of fs.readdirSync(NAMES_GROUPS_DIR).filter((x) => x.endsWith('.json'))) {
        origNamesGroupFiles.set(f, fs.readFileSync(path.join(NAMES_GROUPS_DIR, f), 'utf-8'));
      }
    }
  }

  function restoreData() {
    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((x) => x.endsWith('.json'))) {
        if (!origScoresFiles.has(f)) {
          fs.unlinkSync(path.join(SCORES_DIR, f));
        }
      }
      for (const [f, content] of origScoresFiles.entries()) {
        fs.writeFileSync(path.join(SCORES_DIR, f), content);
      }
    }

    if (fs.existsSync(NAMES_GROUPS_DIR)) {
      for (const f of fs.readdirSync(NAMES_GROUPS_DIR).filter((x) => x.endsWith('.json'))) {
        if (!origNamesGroupFiles.has(f)) {
          fs.unlinkSync(path.join(NAMES_GROUPS_DIR, f));
        }
      }
      for (const [f, content] of origNamesGroupFiles.entries()) {
        fs.writeFileSync(path.join(NAMES_GROUPS_DIR, f), content);
      }
    }

    if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
    else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
    namesStore.reload();

    if (origRatingsRaw !== null) ratings.save(JSON.parse(origRatingsRaw));
    else if (fs.existsSync(RATINGS_FILE)) {
      fs.unlinkSync(RATINGS_FILE);
      ratings.save({ players: {} });
    }
  }

  before(() => {
    snapshotData();
  });

  after(() => {
    restoreData();
  });

  beforeEach(() => {
    restoreData();

    ratings.save({ players: {} });
    namesStore.setName(ALICE_LID, 'Alice', [], ALICE_PN);
    namesStore.setName(BOB_LID, 'Bob', [], BOB_PN);
    namesStore.setName(CAROL_LID, 'Carol', [], CAROL_PN);
    namesStore.setName(DAVE_LID, 'Dave', [], DAVE_PN);
    namesStore.setFullName(ALICE_LID, 'Alice Anderson');
    namesStore.setFullName(BOB_LID, 'Bob Barker');
    namesStore.setFullName(CAROL_LID, 'Carol Clark');
    namesStore.setFullName(DAVE_LID, 'Dave Davis');
    namesStore.setGroupMembers(GROUP_ID, [
      { lid: ALICE_LID, id: ALICE_PN },
      { lid: BOB_LID, id: BOB_PN },
      { lid: CAROL_LID, id: CAROL_PN },
      { lid: DAVE_LID, id: DAVE_PN }
    ]);

    ratings.setRating(ALICE_LID, 3.80, null, GROUP_ID);
    ratings.setRating(BOB_LID, 3.40, null, GROUP_ID);
    ratings.setRating(CAROL_LID, 3.20, null, GROUP_ID);
    ratings.setRating(DAVE_LID, 3.00, null, GROUP_ID);

    stats.saveGroupScores(GROUP_ID, []);
    stats.saveGroupScores(TEST_SCORES_GROUP, []);
  });

  describe('computeMatchupOdds & formatCourtOddsBadge', () => {
    it('classifies balanced teams as coin_flip at ~50%/50%', () => {
      const ratingMap = new Map([
        ['Alice', 3.5],
        ['Bob', 3.5],
        ['Carol', 3.5],
        ['Dave', 3.5]
      ]);
      const odds = matchupCallouts.computeMatchupOdds(['Alice', 'Bob'], ['Carol', 'Dave'], { ratingMap });
      assert.equal(odds.pctA, 50);
      assert.equal(odds.pctB, 50);
      assert.equal(odds.tag, 'coin_flip');
      assert.equal(odds.favoriteSide, 'even');

      const badge = matchupCallouts.formatCourtOddsBadge(odds, ['Alice', 'Bob'], ['Carol', 'Dave']);
      assert.match(badge, /⚖️\s*Coin-flip\s*\(50% \/ 50%\)/);
    });

    it('classifies moderate rating gaps as edge and names the favorite', () => {
      const ratingMap = new Map([
        ['Alice', 3.65],
        ['Bob', 3.35], // 7.00
        ['Carol', 3.40],
        ['Dave', 3.30] // 6.70 -> gap +0.30 (~61%/39%)
      ]);
      const odds = matchupCallouts.computeMatchupOdds(['Alice', 'Bob'], ['Carol', 'Dave'], { ratingMap });
      assert.equal(odds.tag, 'edge');
      assert.equal(odds.favoriteSide, 'A');
      assert.equal(odds.pctA, 61);
      assert.equal(odds.pctB, 39);

      const badge = matchupCallouts.formatCourtOddsBadge(odds, ['Alice', 'Bob'], ['Carol', 'Dave']);
      assert.match(badge, /📊\s*Edge: Alice & Bob \(61% \/ 39%\)/);
    });

    it('classifies lopsided matchups as upset_watch', () => {
      const ratingMap = new Map([
        ['Alice', 4.10],
        ['Bob', 3.90], // 8.00
        ['Carol', 3.50],
        ['Dave', 3.50] // 7.00 -> gap +1.00 (~82%/18%)
      ]);
      const odds = matchupCallouts.computeMatchupOdds(['Alice', 'Bob'], ['Carol', 'Dave'], { ratingMap });
      assert.equal(odds.tag, 'upset_watch');
      assert.equal(odds.favoriteSide, 'A');
      assert.equal(odds.pctA, 82);
      assert.equal(odds.pctB, 18);

      const badge = matchupCallouts.formatCourtOddsBadge(odds, ['Alice', 'Bob'], ['Carol', 'Dave']);
      assert.match(badge, /🚨\s*Upset Watch: Carol & Dave underdog \(82% \/ 18%\)/);
    });

    it('scales singles ratings by 2x to match Elo doubles-equivalent sensitivity', () => {
      const ratingMap = new Map([
        ['Alice', 3.5],
        ['Bob', 3.0]
      ]);
      const odds = matchupCallouts.computeMatchupOdds(['Alice'], ['Bob'], { ratingMap });
      assert.equal(odds.teamARating, 7.0);
      assert.equal(odds.teamBRating, 6.0);
      assert.equal(odds.pctA, 82);
      assert.equal(odds.pctB, 18);
      assert.equal(odds.tag, 'upset_watch');
    });
  });

  describe('Lineups Integration (generateMatchups & formatMatchups)', () => {
    it('attaches and formats matchup odds in generateMatchups without leaking numeric ratings', () => {
      const playerRatings = new Map([
        ['Alice', 4.05],
        ['Bob', 3.05],
        ['Carol', 3.55],
        ['Dave', 3.55]
      ]);
      const schedule = generateMatchups(['Alice', 'Bob', 'Carol', 'Dave'], { playerRatings });
      const formatted = formatMatchups(schedule);

      assert.match(formatted, /\(\d+% \/ \d+%\)/);
      // Verify no individual NTRP numeric ratings appear in the public announcement
      assert.doesNotMatch(formatted, /4\.05|3\.05|3\.55/);
    });

    it('shows odds badges for singles when explicit ratings or chatId are provided', () => {
      const schedule = generateMatchups(['Alice', 'Dave'], { chatId: GROUP_ID });
      const formatted = formatMatchups(schedule);

      assert.match(formatted, /Singles/i);
      assert.match(formatted, /Alice vs Dave/);
      assert.match(formatted, /Upset Watch: Dave underdog \(\d+% \/ \d+%\)/);
      assert.doesNotMatch(formatted, /3\.80|3\.00/);
    });

    it('respects includeOdds: false in formatMatchups / formatScheduleSets and strips odds in summarizeSchedule', () => {
      const schedule = generateMatchups(['Alice', 'Dave'], { chatId: GROUP_ID });
      const plain = formatMatchups(schedule, { includeOdds: false });
      assert.doesNotMatch(plain, /%/);

      const summary = summarizeSchedule(schedule);
      assert.equal(summary.sets[0].courts[0].odds, undefined);
      assert.equal(formatScheduleSets(summary), "M1 (Singles):\n  Alice vs Dave");
    });
  });

  describe('Post-Match Streak & Upset Callouts (Scores)', () => {
    it('calls out Giant Killer upset (<=35% underdog) with pre-match underdog percentage', () => {
      // Dave (3.00 -> 6.00) beats Alice (3.80 -> 7.60): 1.60 gap => ~8% underdog
      const reply = applyScoreReport({
        winners: ['Dave'],
        losers: ['Alice'],
        winnerIds: [DAVE_LID],
        loserIds: [ALICE_LID],
        sets: [[6, 3]],
        chatId: GROUP_ID
      });

      assert.match(reply, /🚨 \*Giant Killer Upset!\* Dave \(\d+% underdog\) stunned Alice!/);
    });

    it('calls out regular upset (36%-49% underdog) cleanly', () => {
      ratings.setRating(BOB_LID, 3.30, null, GROUP_ID);
      ratings.setRating(CAROL_LID, 3.50, null, GROUP_ID);
      // Bob (3.30 -> 6.60) vs Carol (3.50 -> 7.00): 0.40 gap => 35.1%? Wait: gap 0.30 -> ~39%
      ratings.setRating(BOB_LID, 3.35, null, GROUP_ID);
      // 6.70 vs 7.00 => 39% underdog
      const reply = applyScoreReport({
        winners: ['Bob'],
        losers: ['Carol'],
        winnerIds: [BOB_LID],
        loserIds: [CAROL_LID],
        sets: [[6, 4]],
        chatId: GROUP_ID
      });

      assert.match(reply, /🚨 \*Upset!\* Bob \(39% underdog\) came through against Carol\./);
    });

    it('calls out Hot Streak at 3+ consecutive match wins (and groups doubles partners cleanly)', () => {
      // Pre-seed 2 prior match wins for Alice & Bob in GROUP_ID (chronologically earlier)
      const t1 = '2026-12-01T10:00:00Z';
      const t2 = '2026-12-02T10:00:00Z';
      stats.saveGroupScores(GROUP_ID, [
        {
          id: 'm_prev_1',
          winner: 'Alice & Bob',
          loser: 'Carol & Dave',
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          score: '6-3',
          sets: [[6, 3]],
          chatId: GROUP_ID,
          date: t1
        },
        {
          id: 'm_prev_2',
          winner: 'Alice & Bob',
          loser: 'Carol & Dave',
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          score: '6-4',
          sets: [[6, 4]],
          chatId: GROUP_ID,
          date: t2
        }
      ]);

      // 3rd win reported via !score using display names resolving to canonical LIDs
      const reply = handleScoreCommand('!score Alice & Bob vs Carol & Dave 6-2', GROUP_ID);
      assert.match(reply, /🔥 \*Hot Streak:\* Alice & Bob are each on a 3-match win streak!/);
    });

    it('calls out Streak Snapped when an opponent enters on a 3+ match win streak and loses', () => {
      const t1 = '2026-12-01T10:00:00Z';
      const t2 = '2026-12-02T10:00:00Z';
      const t3 = '2026-12-03T10:00:00Z';
      stats.saveGroupScores(GROUP_ID, [
        {
          id: 'm_a1',
          winners: [ALICE_LID],
          losers: [CAROL_LID],
          sets: [[6, 2]],
          score: '6-2',
          chatId: GROUP_ID,
          date: t1
        },
        {
          id: 'm_a2',
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 4]],
          score: '6-4',
          chatId: GROUP_ID,
          date: t2
        },
        {
          id: 'm_a3',
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 1]],
          score: '6-1',
          chatId: GROUP_ID,
          date: t3
        }
      ]);

      // Carol upsets Alice and snaps Alice's 3-match win streak!
      const reply = applyScoreReport({
        winners: ['Carol'],
        losers: ['Alice'],
        winnerIds: [CAROL_LID],
        loserIds: [ALICE_LID],
        sets: [[6, 4]],
        chatId: GROUP_ID
      });

      assert.match(reply, /❄️ \*Streak Snapped!\* Alice's 3-match win streak ended at the hands of Carol!/);
      assert.match(reply, /Upset/i);
    });

    it('handles multi-match batch reports cleanly without duplicate streak spam', () => {
      // Seed 1 win for Alice; then batch reports 2 more wins for Alice in one command
      stats.saveGroupScores(GROUP_ID, [
        {
          id: 'm_b0',
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 2]],
          score: '6-2',
          chatId: GROUP_ID,
          date: '2026-12-01T10:00:00Z'
        }
      ]);

      const reply = applyMultipleScoreReports([
        {
          winners: ['Alice'],
          losers: ['Carol'],
          winnerIds: [ALICE_LID],
          loserIds: [CAROL_LID],
          sets: [[6, 4]]
        },
        {
          winners: ['Alice'],
          losers: ['Bob'],
          winnerIds: [ALICE_LID],
          loserIds: [BOB_LID],
          sets: [[6, 3]]
        }
      ], { chatId: GROUP_ID });

      assert.match(reply, /Recorded 2 match scores:/);
      assert.match(reply, /🔥 \*Hot Streak:\* Alice is on a 3-match win streak!/);
    });

    it('calls out 6+ consecutive set wins when match streak is below 3', () => {
      // Alice won 2 matches with 3 sets each -> 6 sets total, wait 2 match wins + 2 sets + split would be <3 matches:
      // Let's do: Match 1 = Split (won Set 1 6-0, lost Set 2 0-6, then won Set 3? Wait tiebreak sets win match).
      // Actually: Match 1 Alice loses Set 1 (4-6) then wins Set 2 (6-4) and Set 3 (6-4) -> 2 sets, then split?
      // Simpler: Match 1 = 3-set split doesn't exist for 2-set: Match 1 lost Set 1 (2-6), won Set 2 (6-4) => 1 set streak (split outcome),
      // Match 2 won 6-2 6-3 (now 3 sets streak, 1 match win),
      // Match 3 won 6-1 6-2 6-3 (now 6 sets streak, 2 match wins -> triggers 6 consecutive sets!)
      stats.saveGroupScores(GROUP_ID, [
        {
          id: 'm_s1',
          winners: [ALICE_LID],
          losers: [CAROL_LID],
          sets: [[2, 6], [6, 2]], // 1-1 split, games 8-8 -> outcome 'S', ending set streak = 1
          score: '2-6 6-2',
          chatId: GROUP_ID,
          date: '2026-12-01T10:00:00Z'
        },
        {
          id: 'm_s2',
          winners: [ALICE_LID],
          losers: [CAROL_LID],
          sets: [[6, 2], [6, 3]], // +2 sets = 3 sets, matchWinStreak = 1
          score: '6-2 6-3',
          chatId: GROUP_ID,
          date: '2026-12-02T10:00:00Z'
        }
      ]);

      const reply = applyScoreReport({
        winners: ['Alice'],
        losers: ['Bob'],
        winnerIds: [ALICE_LID],
        loserIds: [BOB_LID],
        sets: [[6, 1], [6, 2], [6, 3]], // +3 sets = 6 consecutive sets, matchWinStreak = 2
        chatId: GROUP_ID
      });

      assert.match(reply, /🔥 \*Hot Streak:\* Alice has won 6 consecutive sets!/);
    });
  });

  describe('!odds command & get_matchup_odds tool', () => {
    it('returns probabilities, outlook, active streaks, and H2H via !odds', async () => {
      const nowMs = Date.now();
      stats.saveGroupScores(GROUP_ID, [
        {
          id: 'm_o1',
          winners: [ALICE_LID],
          losers: [CAROL_LID],
          sets: [[6, 3]],
          score: '6-3',
          chatId: GROUP_ID,
          date: new Date(nowMs - 2 * 3600 * 1000).toISOString()
        },
        {
          id: 'm_o2',
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 2]],
          score: '6-2',
          chatId: GROUP_ID,
          date: new Date(nowMs - 1 * 3600 * 1000).toISOString()
        }
      ]);

      const res = await routeCommand(
        null,
        '!odds Alice vs Carol',
        GROUP_ID,
        'Bob',
        BOB_LID,
        {},
        new Map(),
        {}
      );
      assert.ok(typeof res === 'string');
      assert.match(res, /Matchup Odds: Alice vs Carol/);
      assert.match(res, /Win Probability: \*Alice \d+%\* vs \*Carol \d+%\*/);
      assert.match(res, /Outlook:/);
      assert.match(res, /🔥 Alice \(2W streak\)/);
      assert.match(res, /Head-to-Head: Alice leads 1-0/);
    });

    it('supports single-player !odds using sender as first player and doubles syntax', async () => {
      const resSingle = await routeCommand(
        null,
        '!odds Dave',
        GROUP_ID,
        'Alice',
        ALICE_LID,
        {},
        new Map(),
        {}
      );
      assert.match(resSingle, /Matchup Odds: Alice vs Dave/);
      assert.match(resSingle, /🚨 Upset Watch/);

      const resTool = await executeTool(
        null,
        GROUP_ID,
        'Alice',
        { name: 'get_matchup_odds', input: { side1: 'Alice & Bob', side2: 'Carol & Dave' } },
        { key: { remoteJid: GROUP_ID, participant: ALICE_LID }, pushName: 'Alice' },
        {}
      );
      assert.match(resTool, /Matchup Odds: Alice & Bob vs Carol & Dave/);
    });

    it('provides !help odds documentation', () => {
      const text = helpText('odds', { isDM: false, isAdmin: false });
      assert.match(text, /Matchup Odds \(!odds\)/);
      assert.match(text, /!odds Alice\/Bob vs Carol\/Dave/);
    });
  });
});
