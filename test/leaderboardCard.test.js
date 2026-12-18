const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const leaderboardCard = require('../lib/leaderboardCard');
const groupBadges = require('../lib/groupBadges');
const h2h = require('../lib/h2h');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');
const namesStore = require('../lib/names');
const { formatMonthlyWinnersSummary } = require('../lib/commands/player/scores');
const { routeCommand, executeTool } = require('../lib/commands');
const { helpText } = require('../lib/help');
const { DATA_DIR } = require('../lib/paths');

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const TINY_PNG_BUFFER = Buffer.from(TINY_PNG_BASE64, 'base64');

describe('Unified Leaderboard & Club Honors Infographic (!leaderboard / --text)', () => {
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
  const EVE_LID = '555000555@lid';
  const ALICE_PN = '14085550101@s.whatsapp.net';
  const BOB_PN = '14085550202@s.whatsapp.net';
  const CAROL_PN = '14085550303@s.whatsapp.net';
  const DAVE_PN = '14085550404@s.whatsapp.net';
  const EVE_PN = '14085550505@s.whatsapp.net';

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

  function seedShowcaseSeason() {
    ratings.save({ players: {} });

    namesStore.setName(ALICE_LID, 'Alice', [], ALICE_PN);
    namesStore.setName(BOB_LID, 'Bob', [], BOB_PN);
    namesStore.setName(CAROL_LID, 'Carol', [], CAROL_PN);
    namesStore.setName(DAVE_LID, 'Dave', [], DAVE_PN);
    namesStore.setName(EVE_LID, 'Eve', [], EVE_PN);
    namesStore.setFullName(ALICE_LID, 'Alice Anderson');
    namesStore.setFullName(BOB_LID, 'Bob Barker');
    namesStore.setFullName(CAROL_LID, 'Carol Clark');
    namesStore.setFullName(DAVE_LID, 'Dave Davis');
    namesStore.setFullName(EVE_LID, 'Eve Evans');

    namesStore.setGroupMembers(GROUP_A, [
      { lid: ALICE_LID, id: ALICE_PN },
      { lid: BOB_LID, id: BOB_PN },
      { lid: CAROL_LID, id: CAROL_PN },
      { lid: DAVE_LID, id: DAVE_PN },
      { lid: EVE_LID, id: EVE_PN }
    ]);

    ratings.setRating(ALICE_LID, 3.80, null, GROUP_A);
    ratings.setRating(BOB_LID, 3.45, null, GROUP_A);
    ratings.setRating(CAROL_LID, 3.20, null, GROUP_A);
    ratings.setRating(DAVE_LID, 3.00, null, GROUP_A);
    ratings.setRating(EVE_LID, 3.10, null, GROUP_A);

    const nowMs = Date.now();
    stats.saveGroupScores(GROUP_A, [
      {
        id: 'm_g1',
        winners: [ALICE_LID, BOB_LID],
        losers: [CAROL_LID, DAVE_LID],
        sets: [[6, 0], [6, 1]],
        score: '6-0 6-1',
        ratingChanges: [
          { id: ALICE_LID, name: 'Alice', from: 3.75, to: 3.80, delta: 0.05 },
          { id: BOB_LID, name: 'Bob', from: 3.40, to: 3.45, delta: 0.05 },
          { id: CAROL_LID, name: 'Carol', from: 3.25, to: 3.20, delta: -0.05 },
          { id: DAVE_LID, name: 'Dave', from: 3.05, to: 3.00, delta: -0.05 }
        ],
        chatId: GROUP_A,
        date: new Date(nowMs - 5 * 3600 * 1000).toISOString()
      },
      {
        id: 'm_g2',
        winners: [ALICE_LID, BOB_LID],
        losers: [CAROL_LID, DAVE_LID],
        sets: [[6, 0], [7, 6]],
        score: '6-0 7-6',
        ratingChanges: [
          { id: ALICE_LID, name: 'Alice', from: 3.80, to: 3.83, delta: 0.03 },
          { id: BOB_LID, name: 'Bob', from: 3.45, to: 3.48, delta: 0.03 },
          { id: CAROL_LID, name: 'Carol', from: 3.20, to: 3.17, delta: -0.03 },
          { id: DAVE_LID, name: 'Dave', from: 3.00, to: 2.97, delta: -0.03 }
        ],
        chatId: GROUP_A,
        date: new Date(nowMs - 4 * 3600 * 1000).toISOString()
      },
      {
        id: 'm_g3',
        winners: [ALICE_LID],
        losers: [CAROL_LID],
        sets: [[7, 6], [6, 4]],
        score: '7-6 6-4',
        ratingChanges: [
          { id: ALICE_LID, name: 'Alice', from: 3.83, to: 3.85, delta: 0.02 },
          { id: CAROL_LID, name: 'Carol', from: 3.17, to: 3.15, delta: -0.02 }
        ],
        chatId: GROUP_A,
        date: new Date(nowMs - 3 * 3600 * 1000).toISOString()
      },
      {
        id: 'm_g4',
        winners: [DAVE_LID],
        losers: [BOB_LID],
        sets: [[6, 4], [7, 5]],
        score: '6-4 7-5',
        ratingChanges: [
          { id: DAVE_LID, name: 'Dave', from: 2.97, to: 3.19, delta: 0.22 },
          { id: BOB_LID, name: 'Bob', from: 3.48, to: 3.26, delta: -0.22 }
        ],
        chatId: GROUP_A,
        date: new Date(nowMs - 2 * 3600 * 1000).toISOString()
      },
      {
        id: 'm_g5',
        winners: [CAROL_LID],
        losers: [EVE_LID],
        sets: [[6, 3], [6, 4]],
        score: '6-3 6-4',
        ratingChanges: [
          { id: CAROL_LID, name: 'Carol', from: 3.15, to: 3.19, delta: 0.04 },
          { id: EVE_LID, name: 'Eve', from: 3.10, to: 3.06, delta: -0.04 }
        ],
        chatId: GROUP_A,
        date: new Date(nowMs - 1 * 3600 * 1000).toISOString()
      }
    ]);

    stats.saveGroupScores(GROUP_B, [
      {
        id: 'm_other_1',
        winners: [BOB_LID],
        losers: [ALICE_LID],
        sets: [[6, 2], [6, 3]],
        score: '6-2 6-3',
        chatId: GROUP_B,
        date: new Date(nowMs - 40 * 24 * 3600 * 1000).toISOString()
      }
    ]);
  }

  before(() => {
    snapshotData();
  });

  after(() => {
    restoreData();
  });

  beforeEach(() => {
    restoreData();
    seedShowcaseSeason();
  });

  describe('parseLeaderboardArguments & Superlatives Engine', () => {
    it('parses --all, -a, --text, -t flags cleanly', () => {
      assert.deepEqual(leaderboardCard.parseLeaderboardArguments(''), { allTime: false, textOnly: false });
      assert.deepEqual(leaderboardCard.parseLeaderboardArguments('--all'), { allTime: true, textOnly: false });
      assert.deepEqual(leaderboardCard.parseLeaderboardArguments('--text'), { allTime: false, textOnly: true });
      assert.deepEqual(leaderboardCard.parseLeaderboardArguments('--all --text'), { allTime: true, textOnly: true });
      assert.deepEqual(leaderboardCard.parseLeaderboardArguments('-t -a'), { allTime: true, textOnly: true });
    });

    it('computes Group Superlatives and omits redundant MVP tile inside unified leaderboard card data', () => {
      const summary = groupBadges.computeGroupBadges(GROUP_A);
      assert.equal(summary.totalMatches, 5);
      const byId = new Map(summary.awards.map((a) => [a.id, a]));
      assert.equal(byId.get('mvp')?.winnerName, 'Alice');
      assert.equal(byId.get('streak_master')?.winnerName, 'Alice');
      assert.equal(byId.get('giant_killer')?.winnerName, 'Dave');
      assert.equal(byId.get('baker')?.winnerName, 'Alice');
      assert.equal(byId.get('dynamic_duo')?.winnerName, 'Alice & Bob');
      assert.equal(byId.get('most_improved')?.winnerName, 'Dave');
      assert.match(byId.get('most_improved')?.statLine, /\+0\.14/);

      const data = leaderboardCard.buildLeaderboardCardData(GROUP_A);
      assert.equal(data.rows.length, 5);
      assert.equal(data.rows[0].name, 'Alice');
      assert.equal(data.awards.some((a) => a.id === 'mvp'), false);
      assert.ok(data.awards.some((a) => a.id === 'dynamic_duo'));
      assert.ok(data.awards.some((a) => a.id === 'giant_killer'));
    });

    it('supports allTime scope across groups', () => {
      const data = leaderboardCard.buildLeaderboardCardData(GROUP_A, { allTime: true });
      assert.equal(data.allTime, true);
      assert.equal(data.scopeLabel, 'ALL-TIME');
      assert.equal(data.totalMatches, 6);
    });
  });

  describe('PNG Infographic Rendering, --text Mode, Routing, Tool Execution & Help', () => {
    it('renders unified PNG infographic with Top 3 Podium, Ranked Table (#4+), Club Honors, and WhatsApp avatars', async () => {
      globalThis.fetch = async () => ({
        ok: true,
        headers: { get: () => 'image/png' },
        arrayBuffer: async () => TINY_PNG_BUFFER
      });

      const mockSock = {
        profilePictureUrl: async (jid) => (jid === ALICE_PN ? 'https://example.com/alice.png' : null)
      };

      const res = await leaderboardCard.handleLeaderboardCommand({
        sock: mockSock,
        chatId: GROUP_A
      });

      assert.ok(Buffer.isBuffer(res.image));
      assert.equal(res.image[0], 0x89);
      assert.equal(res.image[1], 0x50);
      assert.equal(res.image[2], 0x4e);
      assert.equal(res.image[3], 0x47);
      assert.match(res.svg, /Leaderboard &amp; Club Honors/);
      assert.match(res.svg, /1ST CHAMPION/);
      assert.match(res.svg, /2ND PLACE/);
      assert.match(res.svg, /3RD PLACE/);
      assert.match(res.svg, /#4/);
      assert.match(res.svg, /#5/);
      assert.match(res.svg, /CLUB SUPERLATIVES &amp; HONORS/);
      assert.match(res.svg, /Alice &amp; Bob/);
      // Eve only played 2 sets (<5 default), so she is marked provisional (*) in the table and explained in the footer
      assert.match(res.svg, /0W–2L\*/);
      assert.match(res.svg, /Provisional \(&lt;5 sets; ≥5 sets ranked first\)/);
    });

    it('renders clean overflow notice when more than 10 players are ranked', () => {
      const synthRows = Array.from({ length: 14 }, (_, i) => ({
        rank: i + 1,
        name: `Player ${i + 1}`,
        profile: { initials: `P${i + 1}` },
        score: 10 - i * 0.2,
        wins: 4,
        losses: 1,
        totalSets: 5,
        winPct: 80,
        points: 40,
        gamesWon: 28,
        gamesLost: 15,
        gameDiff: 13,
        matches: 3
      }));
      const { svg, buffer } = leaderboardCard.renderLeaderboardInfographic({
        allTime: false,
        scopeLabel: 'DECEMBER 2026',
        scoringBadge: 'SMOOTHED AVG',
        groupLabel: 'Test Club',
        totalMatches: 20,
        totalSets: 40,
        totalPlayers: 14,
        rows: synthRows,
        awards: []
      });
      assert.ok(Buffer.isBuffer(buffer));
      assert.match(svg, /#10/);
      assert.doesNotMatch(svg, />#11</);
      assert.match(svg, /\+4 more ranked players/);
    });

    it('returns plain text standings + superlatives for --text and empty message when no scores exist', async () => {
      const textRes = await routeCommand(null, '!leaderboard --text', GROUP_A, 'Alice', ALICE_LID, {}, new Map(), {});
      assert.equal(typeof textRes, 'string');
      assert.match(textRes, /🏆 \*Leaderboard/);
      assert.match(textRes, /🏅 \*Group Superlatives/);
      assert.match(textRes, /DYNAMIC DUO/);

      const allTextRes = await routeCommand(null, '!standings --all -t', GROUP_A, 'Alice', ALICE_LID, {}, new Map(), {});
      assert.equal(typeof allTextRes, 'string');
      assert.match(allTextRes, /All-Time/);

      stats.saveGroupScores(GROUP_A, []);
      const emptyRes = await routeCommand(null, '!leaderboard', GROUP_A, 'Alice', ALICE_LID, {}, new Map(), {});
      assert.equal(typeof emptyRes, 'string');
      assert.match(emptyRes, /No matches recorded/);
    });

    it('routes !leaderboard and !standings commands returning { image: Buffer } by default', async () => {
      for (const cmd of ['!leaderboard', '!standings', '!leaderboard --all']) {
        const res = await routeCommand(null, cmd, GROUP_A, 'Alice', ALICE_LID, {}, new Map(), {});
        assert.ok(res && Buffer.isBuffer(res.image), `Expected image Buffer for ${cmd}`);
      }
    });

    it('executes get_leaderboard Claude tool sending PNG by default and returning plain text when text=true', async () => {
      const sent = [];
      const mockSock = {
        sendMessage: async (jid, payload) => {
          sent.push({ jid, payload });
          return { key: { id: 'msg_1' } };
        }
      };

      const imgToolRes = await executeTool(
        mockSock,
        GROUP_A,
        'Alice',
        { name: 'get_leaderboard', input: {} },
        { key: { remoteJid: GROUP_A, participant: ALICE_LID }, pushName: 'Alice' },
        {}
      );
      assert.equal(sent.length, 1);
      assert.equal(sent[0].jid, GROUP_A);
      assert.ok(Buffer.isBuffer(sent[0].payload.image));
      assert.match(imgToolRes, /Leaderboard & club honors infographic sent to the chat/);
      assert.match(imgToolRes, /Alice/);

      const textToolRes = await executeTool(
        mockSock,
        GROUP_A,
        'Alice',
        { name: 'get_leaderboard', input: { text: true } },
        { key: { remoteJid: GROUP_A, participant: ALICE_LID }, pushName: 'Alice' },
        {}
      );
      assert.equal(sent.length, 1, 'text=true should not send an image');
      assert.match(textToolRes, /🏆 \*Leaderboard/);
      assert.match(textToolRes, /🏅 \*Group Superlatives/);
    });

    it('includes Monthly Superlatives block in formatMonthlyWinnersSummary and documents --text in !help leaderboard', () => {
      const winnersSummary = formatMonthlyWinnersSummary(GROUP_A, { skipPrune: true });
      assert.match(winnersSummary, /🏅 \*Group Superlatives/);
      assert.match(winnersSummary, /DYNAMIC DUO/);

      const help = helpText('leaderboard', { isDM: false, isAdmin: false });
      assert.match(help, /Leaderboard & Club Honors \(!leaderboard\)/);
      assert.match(help, /--text/);
      assert.equal(help.includes('--group='), false);
    });
  });
});
