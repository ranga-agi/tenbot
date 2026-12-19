const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const playerTrendCard = require('../lib/playerTrendCard');
const h2h = require('../lib/h2h');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');
const namesStore = require('../lib/names');
const { routeCommand, executeTool } = require('../lib/commands');
const { helpText } = require('../lib/help');
const { DATA_DIR } = require('../lib/paths');

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const TINY_PNG_BUFFER = Buffer.from(TINY_PNG_BASE64, 'base64');

describe('Player Daily & Monthly Trend Cards (!dailytrend & !monthlytrend)', () => {
  const GROUP_A = '120363403838804497@g.us'; // Bot-testing
  const GROUP_B = '120363999888777666@g.us';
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

  // Saturday Dec 19, 2026 @ 12:00 PST (20:00 UTC) -> San Jose dateKey = '2026-12-19' (Saturday, dow=6)
  // Using Wednesday Dec 16, 2026 @ 20:00 UTC (dow=3) also tests future cells Thu-Sat in monthly grid!
  const FIXED_WED = new Date('2026-12-16T20:00:00Z');
  const FIXED_SAT = new Date('2026-12-19T20:00:00Z');

  let origNamesRaw = null;
  let origRatingsRaw = null;
  let origScoresFiles = new Map();
  let origNamesGroupFiles = new Map();
  const origFetch = globalThis.fetch;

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
    globalThis.fetch = origFetch;
    h2h.clearAvatarCache();

    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((x) => x.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(SCORES_DIR, f)); } catch (_) {}
      }
    }
    for (const [f, content] of origScoresFiles.entries()) {
      fs.writeFileSync(path.join(SCORES_DIR, f), content);
    }

    if (fs.existsSync(NAMES_GROUPS_DIR)) {
      for (const f of fs.readdirSync(NAMES_GROUPS_DIR).filter((x) => x.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(NAMES_GROUPS_DIR, f)); } catch (_) {}
      }
    }
    for (const [f, content] of origNamesGroupFiles.entries()) {
      fs.writeFileSync(path.join(NAMES_GROUPS_DIR, f), content);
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

  function seedPlayersAndRatings() {
    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((x) => x.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(SCORES_DIR, f)); } catch (_) {}
      }
    }
    ratings.save({ players: {} });

    namesStore.setName(ALICE_LID, 'Alice', [], ALICE_PN);
    namesStore.setName(BOB_LID, 'Bob', ['Bobby'], BOB_PN);
    namesStore.setName(CAROL_LID, 'Carol', [], '14085550303@s.whatsapp.net');
    namesStore.setName(DAVE_LID, 'Dave', [], '14085550404@s.whatsapp.net');
    namesStore.setFullName(ALICE_LID, 'Alice Vance');
    namesStore.setFullName(BOB_LID, 'Bob Park');
    namesStore.setGroupMembers(GROUP_A, [
      { lid: ALICE_LID, id: ALICE_PN },
      { lid: BOB_LID, id: BOB_PN },
      { lid: CAROL_LID, id: '14085550303@s.whatsapp.net' },
      { lid: DAVE_LID, id: '14085550404@s.whatsapp.net' }
    ]);

    ratings.setRating(ALICE_LID, 3.85);
    ratings.setRating(BOB_LID, 3.60);
    ratings.setRating(CAROL_LID, 3.95);
    ratings.setRating(DAVE_LID, 3.55);
  }

  before(() => {
    snapshotData();
  });

  after(() => {
    restoreData();
  });

  beforeEach(() => {
    globalThis.fetch = origFetch;
    h2h.clearAvatarCache();
    seedPlayersAndRatings();
  });

  describe('Date helpers', () => {
    it('buckets timestamps to America/Los_Angeles calendar keys and handles day math', () => {
      // 2026-12-02T03:00:00Z is Dec 1 at 7:00 PM PST
      assert.equal(playerTrendCard.toSjDateKey('2026-12-02T03:00:00Z'), '2026-12-01');
      assert.equal(playerTrendCard.addDaysToDateKey('2026-12-01', -1), '2026-11-30');
      assert.equal(playerTrendCard.addDaysToDateKey('2026-12-19', -30), '2026-11-19');
      assert.equal(playerTrendCard.getDowFromDateKey('2026-12-13'), 0); // Sunday
      assert.equal(playerTrendCard.getDowFromDateKey('2026-12-16'), 3); // Wednesday
      assert.equal(playerTrendCard.getDowFromDateKey('2026-12-19'), 6); // Saturday
    });
  });

  describe('computeTrendWindowStats', () => {
    it('computes current calendar month daily breakdown with rating seeding, future days, & weekday/weekend split', () => {
      // Now = Wednesday Dec 16, 2026 -> current month is Dec 1..31, 2026 (elapsed = 16 days)
      stats.saveGroupScores(GROUP_A, [
        // Prior-month match on Nov 30 -> excluded from December stats, seeds startRating at 3.74
        {
          id: 'pre1',
          date: '2026-11-30T18:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 4], [6, 3]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.70, to: 3.74, delta: 0.04 }]
        },
        // Dec 6 (Sun, weekend): 2-0 sets, 12-5 games (+7G) -> 3.70 -> 3.79
        {
          id: 'd1',
          date: '2026-12-06T18:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 2], [6, 3]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.70, to: 3.79, delta: 0.09 }]
        },
        // Dec 2 (Wed, weekday): pure loss 0-2 (3-6, 4-6 -> -5G), 3.74 -> 3.70
        {
          id: 'd2',
          date: '2026-12-02T18:00:00Z',
          chatId: GROUP_A,
          winners: [CAROL_LID],
          losers: [ALICE_LID],
          sets: [[6, 3], [6, 4]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.74, to: 3.70, delta: -0.04 }]
        },
        // Dec 9 (Wed, weekday): Split day 1-1 sets (6-4, 4-6)
        {
          id: 'd3',
          date: '2026-12-09T18:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 4], [4, 6]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.75, to: 3.76, delta: 0.01 }]
        },
        // Dec 15 (Tue, weekday): 2 matches on same day -> 2-0 (6-1, 6-2) + 1-0 (6-4) = 3-0 sets, 18-7 games (+11G) -> BEST DAY!
        {
          id: 'd4a',
          date: '2026-12-15T17:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 1], [6, 2]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.76, to: 3.81, delta: 0.05 }]
        },
        {
          id: 'd4b',
          date: '2026-12-15T19:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 4]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.81, to: 3.84, delta: 0.03 }]
        },
        // Future day Dec 18 (after FIXED_WED Dec 16) -> should be ignored
        {
          id: 'dfut',
          date: '2026-12-18T18:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 0], [6, 0]]
        }
      ]);

      // Also save a score in GROUP_B to verify --all vs group scope
      stats.saveGroupScores(GROUP_B, [
        {
          id: 'gb1',
          date: '2026-12-12T18:00:00Z', // Saturday
          chatId: GROUP_B,
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 0], [6, 0]]
        }
      ]);

      const player = { id: ALICE_LID, name: 'Alice', rating: 3.85 };
      const trend = playerTrendCard.computeTrendWindowStats(player, GROUP_A, { mode: 'daily', now: FIXED_WED });

      assert.equal(trend.mode, 'daily');
      assert.equal(trend.monthLabel, 'December 2026');
      assert.equal(trend.startKey, '2026-12-01');
      assert.equal(trend.endKey, '2026-12-16');
      assert.equal(trend.monthEndKey, '2026-12-31');
      assert.equal(trend.days.length, 31);
      assert.equal(trend.elapsedDaysCount, 16);
      assert.equal(trend.playDaysCount, 4);
      assert.equal(trend.totalMatches, 5);
      assert.equal(trend.setsWon, 6);
      assert.equal(trend.setsLost, 3);
      assert.equal(trend.gamesWon, 47);
      assert.equal(trend.gamesLost, 34);
      assert.equal(trend.gameDiff, 13);
      assert.equal(trend.dayWins, 2);
      assert.equal(trend.dayLosses, 1);
      assert.equal(trend.daySplits, 1);
      assert.equal(trend.weekendSetsW, 2);
      assert.equal(trend.weekendSetsL, 0);
      assert.equal(trend.weekdaySetsW, 4);
      assert.equal(trend.weekdaySetsL, 3);
      assert.equal(trend.bestDay.dateKey, '2026-12-15');
      assert.equal(trend.bestDay.setsW, 3);
      assert.equal(trend.bestDay.setsL, 0);
      assert.equal(trend.startRating, 3.74);
      assert.equal(trend.endRating, 3.84);
      assert.equal(trend.ratingDelta, 0.10);
      assert.equal(trend.days.find((d) => d.dateKey === '2026-12-16').isToday, true);
      assert.equal(trend.days.find((d) => d.dateKey === '2026-12-18').isFuture, true);
      assert.equal(trend.days.find((d) => d.dateKey === '2026-12-18').played, false);
      assert.equal(trend.days.find((d) => d.dateKey === '2026-12-18').rating, null);

      // Verify --all picks up GROUP_B match on Dec 12
      const allTrend = playerTrendCard.computeTrendWindowStats(player, GROUP_A, { mode: 'daily', now: FIXED_WED, allTime: true });
      assert.equal(allTrend.playDaysCount, 5);
      assert.equal(allTrend.setsWon, 8);
    });

    it('computes current calendar month Sun–Sat grid, ignores prior-month scores (seeding rating) & future days', () => {
      // Now = Wednesday Dec 16, 2026.
      // Dec 1, 2026 is Tue -> grid starts Sun Nov 29, 2026.
      // Dec 31, 2026 is Thu -> grid ends Sat Jan 2, 2027 (35 cells, 5 Sun–Sat rows).
      stats.saveGroupScores(GROUP_A, [
        {
          id: 'm1',
          date: '2026-11-30T18:00:00Z', // Mon Nov 30 (in leading grid padding, NOT December -> seeds startRating only!)
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 3], [6, 4]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.78, to: 3.82, delta: 0.04 }]
        },
        {
          id: 'mWed',
          date: '2026-12-09T18:00:00Z', // Wed Dec 9
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 3], [6, 4]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.82, to: 3.86, delta: 0.04 }]
        },
        {
          id: 'm2',
          date: '2026-12-14T18:00:00Z', // Mon Dec 14
          chatId: GROUP_A,
          winners: [CAROL_LID],
          losers: [ALICE_LID],
          sets: [[6, 4], [6, 2]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.82, to: 3.79, delta: -0.03 }]
        },
        // Dec 18 is strictly after todayKey (Dec 16) -> should be ignored as future
        {
          id: 'mFuture',
          date: '2026-12-18T18:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 0], [6, 0]]
        }
      ]);

      const player = { id: ALICE_LID, name: 'Alice', rating: 3.79 };
      const trend = playerTrendCard.computeTrendWindowStats(player, GROUP_A, { mode: 'monthly', now: FIXED_WED });

      assert.equal(trend.mode, 'monthly');
      assert.equal(trend.monthLabel, 'December 2026');
      assert.equal(trend.startKey, '2026-12-01');
      assert.equal(trend.gridStartKey, '2026-11-29');
      assert.equal(trend.endKey, '2026-12-16');
      assert.equal(trend.monthEndKey, '2026-12-31');
      assert.equal(trend.gridEndKey, '2027-01-02');
      assert.equal(trend.days.length, 35);
      assert.equal(trend.days[0].dow, 0); // Sunday
      assert.equal(trend.days[34].dow, 6); // Saturday
      assert.equal(trend.elapsedDaysCount, 16); // Dec 1 .. Dec 16 inclusive
      assert.equal(trend.playDaysCount, 2);
      assert.equal(trend.startRating, 3.82);
      assert.equal(trend.endRating, 3.79);
      assert.equal(trend.ratingDelta, -0.03);

      const nov30Cell = trend.days.find((d) => d.dateKey === '2026-11-30');
      assert.equal(nov30Cell.inMonth, false);
      assert.equal(nov30Cell.played, false);
      assert.equal(nov30Cell.rating, null);

      const todayCell = trend.days.find((d) => d.dateKey === '2026-12-16');
      assert.equal(todayCell.inMonth, true);
      assert.equal(todayCell.isToday, true);
      assert.equal(todayCell.isFuture, false);

      const dec18Cell = trend.days.find((d) => d.dateKey === '2026-12-18');
      assert.equal(dec18Cell.inMonth, true);
      assert.equal(dec18Cell.isFuture, true);
      assert.equal(dec18Cell.played, false);
      assert.equal(dec18Cell.rating, null);

      // Day-of-week stats: MON = 0-2 (0%), WED = 2-0 (100%)
      assert.equal(trend.dowStats[1].label, 'MON');
      assert.equal(trend.dowStats[1].setsW, 0);
      assert.equal(trend.dowStats[1].setsL, 2);
      assert.equal(trend.dowStats[1].winPct, 0);
      assert.equal(trend.dowStats[3].label, 'WED');
      assert.equal(trend.dowStats[3].setsW, 2);
      assert.equal(trend.dowStats[3].setsL, 0);
      assert.equal(trend.dowStats[3].winPct, 100);
      assert.equal(trend.dowStats[0].winPct, null);
    });

    it('handles 4-row (Feb 2026) and 6-row (Aug 2026) calendar months cleanly', () => {
      const player = { id: ALICE_LID, name: 'Alice', rating: 3.85 };
      const feb = playerTrendCard.computeTrendWindowStats(player, GROUP_A, {
        mode: 'monthly',
        now: new Date('2026-02-15T20:00:00Z')
      });
      assert.equal(feb.monthLabel, 'February 2026');
      assert.equal(feb.days.length, 28); // 4 Sun–Sat rows
      assert.equal(feb.elapsedDaysCount, 15);

      const aug = playerTrendCard.computeTrendWindowStats(player, GROUP_A, {
        mode: 'monthly',
        now: new Date('2026-08-20T20:00:00Z')
      });
      assert.equal(aug.monthLabel, 'August 2026');
      assert.equal(aug.days.length, 42); // 6 Sun–Sat rows
      assert.equal(aug.elapsedDaysCount, 20);
    });

    it('handles the 1st of the month cleanly in daily mode (single elapsed day)', async () => {
      const res = await playerTrendCard.handleDailyTrendCommand({
        sock: null,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: new Date('2026-12-01T20:00:00Z')
      });
      assert.equal(res.trend.rangeLabel, 'Dec 1, 2026');
      assert.equal(res.trend.elapsedDaysCount, 1);
      assert.equal(res.trend.days.length, 31);
      assert.ok(Buffer.isBuffer(res.image));
    });
  });

  describe('PNG & SVG Infographic Rendering', () => {
    it('renders valid PNGs and SVGs for both daily and monthly cards including avatar & fallback', async () => {
      const mockSock = {
        profilePictureUrl: async (jid) => {
          if (jid === ALICE_PN || jid === ALICE_LID) {
            return 'https://example.test/alice.png';
          }
          throw new Error('401 not-authorized');
        }
      };

      globalThis.fetch = async (url) => {
        assert.equal(url, 'https://example.test/alice.png');
        return {
          ok: true,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => TINY_PNG_BUFFER
        };
      };

      stats.saveGroupScores(GROUP_A, [
        {
          id: 'r1',
          date: '2026-12-08T18:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 2], [6, 4]],
          ratingChanges: [{ id: ALICE_LID, name: 'Alice', from: 3.80, to: 3.85, delta: 0.05 }]
        }
      ]);

      const dailyRes = await playerTrendCard.handleDailyTrendCommand({
        sock: mockSock,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: FIXED_SAT
      });
      assert.ok(Buffer.isBuffer(dailyRes.image));
      assert.ok(dailyRes.image.length > 5000);
      assert.deepEqual([...dailyRes.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      const dailySvg = playerTrendCard.renderDailyTrendInfographic({
        player: dailyRes.player,
        trend: dailyRes.trend,
        groupLabel: 'Bot-testing'
      }, { returnSvg: true }).svg;
      assert.match(dailySvg, /DAILY TREND • DECEMBER 2026/);
      assert.match(dailySvg, /<image href="data:image\/png;base64,/);
      assert.match(dailySvg, /NTRP RATING PROGRESSION BY DAY/);
      assert.match(dailySvg, /DAILY SETS WON vs LOST \(DECEMBER 2026\)/);
      assert.match(dailySvg, /DEC TOTALS/);

      const monthlyRes = await playerTrendCard.handleMonthlyTrendCommand({
        sock: null,
        chatId: GROUP_A,
        senderJid: BOB_LID,
        sender: 'Bob',
        rawArgs: '',
        now: FIXED_WED
      });
      assert.ok(Buffer.isBuffer(monthlyRes.image));
      assert.ok(monthlyRes.image.length > 5000);
      assert.deepEqual([...monthlyRes.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      const monthlySvg = playerTrendCard.renderMonthlyTrendInfographic({
        player: monthlyRes.player,
        trend: monthlyRes.trend,
        groupLabel: 'Bot-testing'
      }, { returnSvg: true }).svg;
      assert.match(monthlySvg, /MONTHLY TREND • DECEMBER 2026/);
      assert.match(monthlySvg, />BP<\/text>/); // Bob Park monogram fallback
      assert.match(monthlySvg, /DECEMBER 2026 PLAY HEATMAP/);
      assert.match(monthlySvg, /DAY-OF-WEEK SET WIN RATE/);
      assert.match(monthlySvg, /TODAY/);

      // Verify 6-row month PNG renders cleanly
      const augRes = await playerTrendCard.handleMonthlyTrendCommand({
        sock: null,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: new Date('2026-08-20T20:00:00Z')
      });
      assert.ok(Buffer.isBuffer(augRes.image));
      assert.equal(augRes.trend.days.length, 42);
      assert.deepEqual([...augRes.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    });

    it('renders cleanly with 0 matches for both commands', async () => {
      const dRes = await playerTrendCard.handleDailyTrendCommand({
        sock: null,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: FIXED_SAT
      });
      assert.ok(Buffer.isBuffer(dRes.image));
      assert.equal(dRes.trend.playDaysCount, 0);

      const mRes = await playerTrendCard.handleMonthlyTrendCommand({
        sock: null,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: FIXED_SAT
      });
      assert.ok(Buffer.isBuffer(mRes.image));
      assert.equal(mRes.trend.playDaysCount, 0);
    });
  });

  describe('Command Routing, Claude Tool Execution, and Help', () => {
    it('routes !dailytrend, !trend, !monthlytrend, !monthly and DM --group="..." returning { image: Buffer }', async () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'rt1', date: new Date().toISOString(), chatId: GROUP_A, winners: [ALICE_LID], losers: [BOB_LID], sets: [[6, 3], [6, 4]] }
      ]);

      const mockSock = {
        groupMetadata: async () => ({
          id: GROUP_A,
          subject: 'Bot-testing',
          participants: [{ id: ALICE_LID, admin: null }, { id: BOB_LID, admin: null }]
        }),
        groupFetchAllParticipating: async () => ({
          [GROUP_A]: {
            id: GROUP_A,
            subject: 'Bot-testing',
            participants: [{ id: ALICE_LID, admin: null }, { id: BOB_LID, admin: null }]
          }
        })
      };

      const msg = { key: { participant: ALICE_LID, remoteJid: GROUP_A } };
      for (const cmd of ['!dailytrend', '!trend Bob', '!monthlytrend', '!monthly Bobby --all']) {
        const reply = await routeCommand(mockSock, cmd, GROUP_A, 'Alice', msg, { activePolls: new Map() });
        assert.equal(typeof reply, 'object', `Expected image object for ${cmd}`);
        assert.ok(Buffer.isBuffer(reply.image), `Expected PNG buffer for ${cmd}`);
        assert.deepEqual([...reply.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      }

      const dmMsg = { key: { participant: ALICE_PN, remoteJid: ALICE_PN } };
      const dmMonthly = await routeCommand(
        mockSock,
        '!monthlytrend --group="Bot-testing"',
        ALICE_PN,
        'Alice',
        dmMsg,
        { activePolls: new Map() }
      );
      assert.ok(Buffer.isBuffer(dmMonthly.image));
    });

    it('executes get_daily_trend and get_monthly_trend tools sending PNGs to chat', async () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'tl1', date: new Date().toISOString(), chatId: GROUP_A, winners: [BOB_LID], losers: [ALICE_LID], sets: [[6, 2], [6, 3]] }
      ]);

      const sent = [];
      const mockSock = {
        sendMessage: async (jid, payload) => {
          sent.push({ jid, payload });
          return { key: { id: `sent_trend_${sent.length}`, remoteJid: jid } };
        }
      };

      const msg = { key: { participant: ALICE_LID, remoteJid: GROUP_A } };
      const dailyToolReply = await executeTool(
        mockSock,
        GROUP_A,
        'Alice',
        { name: 'get_daily_trend', input: { player: 'Bob' } },
        msg,
        { activePolls: new Map() }
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0].jid, GROUP_A);
      assert.ok(Buffer.isBuffer(sent[0].payload.image));
      assert.match(dailyToolReply, /Daily trend \(current month\) infographic sent to the chat/);
      assert.match(dailyToolReply, /Bob \(Current Month .*\): 1 play day, 2-0 sets, 12-5 games \(\+7\)/);

      const monthlyToolReply = await executeTool(
        mockSock,
        GROUP_A,
        'Alice',
        { name: 'get_monthly_trend', input: { player: 'Bob' } },
        msg,
        { activePolls: new Map() }
      );
      assert.equal(sent.length, 2);
      assert.ok(Buffer.isBuffer(sent[1].payload.image));
      assert.match(monthlyToolReply, /Monthly trend \(current month\) infographic sent to the chat/);
      assert.match(monthlyToolReply, /Bob \(Current Month .*\): 1 play day, 2-0 sets, 12-5 games \(\+7\)/);
    });

    it('documents !dailytrend and !monthlytrend in overview and !help topic output', () => {
      const overview = helpText(null, { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(overview, /!dailytrend \[player\]/);
      assert.match(overview, /!monthlytrend \[player\]/);

      const dailyGroup = helpText('dailytrend', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(dailyGroup, /Daily Trend Card \(!dailytrend\)/);
      assert.equal(dailyGroup.includes('--group='), false);

      const dailyDm = helpText('trend', { isGroup: false, isDM: true, isAdmin: false, isSuperAdmin: false });
      assert.match(dailyDm, /--group=/);

      const monthlyGroup = helpText('monthlytrend', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(monthlyGroup, /Monthly Calendar Trend \(!monthlytrend\)/);
      assert.equal(monthlyGroup.includes('--group='), false);

      const monthlyDm = helpText('monthly', { isGroup: false, isDM: true, isAdmin: false, isSuperAdmin: false });
      assert.match(monthlyDm, /--group=/);
    });
  });
});
