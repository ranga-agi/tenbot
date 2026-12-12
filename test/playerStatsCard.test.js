const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const playerStatsCard = require('../lib/playerStatsCard');
const h2h = require('../lib/h2h');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');
const namesStore = require('../lib/names');
const { routeCommand, executeTool } = require('../lib/commands');
const { helpText } = require('../lib/help');
const { DATA_DIR } = require('../lib/paths');

// Valid 1x1 PNG pixel for testing @resvg/resvg-js <image data:image/png;base64,...> decoding
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const TINY_PNG_BUFFER = Buffer.from(TINY_PNG_BASE64, 'base64');

describe('Player Stats Infographic Card (!stats / get_player_stats)', () => {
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

  const FIXED_NOW = new Date('2026-12-12T12:00:00Z');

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

  describe('parseStatsArguments', () => {
    it('defaults to sender when args are empty, "me", or "--all"', () => {
      const empty = playerStatsCard.parseStatsArguments('', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID
      });
      assert.equal(empty.error, undefined);
      assert.equal(empty.usedSenderDefault, true);
      assert.equal(empty.allTime, false);
      assert.equal(empty.player.id, ALICE_LID);

      const meAll = playerStatsCard.parseStatsArguments('me --all', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID
      });
      assert.equal(meAll.error, undefined);
      assert.equal(meAll.allTime, true);
      assert.equal(meAll.player.id, ALICE_LID);

      const allOnly = playerStatsCard.parseStatsArguments('all', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID
      });
      assert.equal(allOnly.error, undefined);
      assert.equal(allOnly.allTime, true);
      assert.equal(allOnly.player.id, ALICE_LID);
    });

    it('resolves explicit player names, aliases, and @mentions', () => {
      const byAlias = playerStatsCard.parseStatsArguments('Bobby -a', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID
      });
      assert.equal(byAlias.error, undefined);
      assert.equal(byAlias.allTime, true);
      assert.equal(byAlias.player.id, BOB_LID);
      assert.equal(byAlias.player.name, 'Bob');

      const byMention = playerStatsCard.parseStatsArguments('@222000222', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID,
        mentionedJids: [BOB_LID]
      });
      assert.equal(byMention.error, undefined);
      assert.equal(byMention.player.id, BOB_LID);
    });

    it('errors gracefully when sender is missing and no player is passed', () => {
      const res = playerStatsCard.parseStatsArguments('', GROUP_A, {});
      assert.match(res.error, /Could not identify the message sender/);
    });
  });

  describe('computePlayerStats', () => {
    it('aggregates singles/doubles, tiebreaks, close sets, bagels, streaks, best partner, nemesis, upsets, and badges', () => {
      stats.saveGroupScores(GROUP_A, [
        // 1. Doubles win w/ Bob vs Carol & Dave: 6-0, 7-6 -> bagel, tiebreak, close set, UPSET (Alice/Bob 3.725 vs Carol/Dave 3.75? let's make delta >= 0.05)
        {
          id: 's1',
          date: '2026-12-01T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 0], [7, 6]],
          ratingChanges: [
            { id: ALICE_LID, name: 'Alice', from: 3.75, to: 3.82, delta: 0.07 },
            { id: BOB_LID, name: 'Bob', from: 3.55, to: 3.62, delta: 0.07 },
            { id: CAROL_LID, name: 'Carol', from: 3.95, to: 3.88, delta: -0.07 },
            { id: DAVE_LID, name: 'Dave', from: 3.55, to: 3.48, delta: -0.07 }
          ]
        },
        // 2. Singles loss to Carol: 4-6, 3-6 (legacy plain names mixed in)
        {
          id: 's2',
          date: '2026-12-03T10:00:00Z',
          chatId: GROUP_A,
          winners: ['Carol'],
          losers: ['Alice'],
          sets: [[6, 4], [6, 3]],
          ratingChanges: [
            { id: CAROL_LID, name: 'Carol', from: 3.88, to: 3.91, delta: 0.03 },
            { id: ALICE_LID, name: 'Alice', from: 3.82, to: 3.79, delta: -0.03 }
          ]
        },
        // 3. Singles loss to Carol: 5-7, 6-7 (nemesis = Carol 0-2!)
        {
          id: 's3',
          date: '2026-12-05T10:00:00Z',
          chatId: GROUP_A,
          winners: [CAROL_LID],
          losers: [ALICE_LID],
          sets: [[7, 5], [7, 6]],
          ratingChanges: [
            { id: CAROL_LID, name: 'Carol', from: 3.91, to: 3.94, delta: 0.03 },
            { id: ALICE_LID, name: 'Alice', from: 3.79, to: 3.76, delta: -0.03 }
          ]
        },
        // 4. Doubles win w/ Bob vs Carol & Dave: 6-1, 6-4 (breadstick!)
        {
          id: 's4',
          date: '2026-12-07T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 1], [6, 4]],
          ratingChanges: [
            { id: ALICE_LID, name: 'Alice', from: 3.76, to: 3.81, delta: 0.05 },
            { id: BOB_LID, name: 'Bob', from: 3.62, to: 3.67, delta: 0.05 }
          ]
        },
        // 5. Singles win vs Dave: 6-4, 6-3 (current streak = W2)
        {
          id: 's5',
          date: '2026-12-09T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [DAVE_LID],
          sets: [[6, 4], [6, 3]],
          ratingChanges: [
            { id: ALICE_LID, name: 'Alice', from: 3.81, to: 3.85, delta: 0.04 }
          ]
        }
      ]);

      const { player } = playerStatsCard.parseStatsArguments('', GROUP_A, { sender: 'Alice', senderJid: ALICE_LID });
      const summary = playerStatsCard.computePlayerStats(player, GROUP_A, { now: FIXED_NOW });

      assert.equal(summary.totalMatches, 5);
      assert.equal(summary.matchWins, 3);
      assert.equal(summary.matchLosses, 2);
      assert.equal(summary.singlesWins, 1);
      assert.equal(summary.singlesLosses, 2);
      assert.equal(summary.doublesWins, 2);
      assert.equal(summary.doublesLosses, 0);
      assert.equal(summary.setsWon, 6);
      assert.equal(summary.setsLost, 4);
      assert.equal(summary.tiebreaksWon, 1);
      assert.equal(summary.tiebreaksLost, 1);
      assert.equal(summary.bagelsServed, 1);
      assert.equal(summary.breadsticksServed, 1);
      assert.equal(summary.upsetsWon, 1); // s1: 3.65 avg vs 3.75 avg
      assert.equal(summary.ratingDelta, 0.10); // 0.07 - 0.03 - 0.03 + 0.05 + 0.04 = 0.10
      assert.equal(summary.currentMatchStreakType, 'W');
      assert.equal(summary.currentMatchStreakCount, 2);
      assert.deepEqual(summary.recentForm, ['W', 'L', 'L', 'W', 'W']);

      // Best partner: Bob (2-0)
      assert.ok(summary.bestPartner);
      assert.equal(summary.bestPartner.player.id, BOB_LID);
      assert.equal(summary.bestPartner.wins, 2);
      assert.equal(summary.bestPartner.losses, 0);

      // Nemesis: Carol (s1 W, s2 L, s3 L, s4 W -> wait: s1 & s4 were doubles wins vs Carol, so 2-2! Wait let's check!)
      // In s1 (W vs Carol), s2 (L vs Carol), s3 (L vs Carol), s4 (W vs Carol): Alice vs Carol is 2-2 (4-4 sets)!
      // Let's verify nemesis fallback: since Alice is 2-2 vs Carol (not losing overall!), rivalMode should be 'top_rival' and rival should be Carol (most meetings: 4)!
      assert.ok(summary.rival);
      assert.equal(summary.rival.player.id, CAROL_LID);
      assert.equal(summary.rival.matches, 4);

      // Rank should exist on leaderboard
      assert.ok(summary.rank >= 1);
      assert.ok(summary.leaderboardAvg > 0);

      // Badges cap cleanly at 4 and include podium, GIANT KILLER x1, CLUTCH GENE, THE BAKER
      const badgeLabels = summary.badges.map((b) => b.label);
      assert.equal(badgeLabels.length, 4);
      assert.ok(badgeLabels.some((l) => l === '#1 LEADER' || l.includes('PODIUM')));
      assert.ok(badgeLabels.some((l) => l.startsWith('GIANT KILLER')));
      assert.ok(badgeLabels.includes('CLUTCH GENE'));
      assert.ok(badgeLabels.includes('THE BAKER'));
    });

    it('identifies true nemesis when player has a losing H2H against an opponent and supports --all across groups', () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'ga1', date: '2026-12-02T10:00:00Z', chatId: GROUP_A, winners: [BOB_LID], losers: [ALICE_LID], sets: [[6, 3], [6, 4]] },
        { id: 'ga2', date: '2026-12-04T10:00:00Z', chatId: GROUP_A, winners: [BOB_LID], losers: [ALICE_LID], sets: [[6, 2], [6, 4]] }
      ]);
      // Prior month in another group -> only counted when allTime = true
      stats.saveGroupScores(GROUP_B, [
        { id: 'gb1', date: '2026-11-15T10:00:00Z', chatId: GROUP_B, winners: [ALICE_LID], losers: [DAVE_LID], sets: [[6, 1], [6, 2]] }
      ]);

      const { player } = playerStatsCard.parseStatsArguments('Alice', GROUP_A);
      const monthOnly = playerStatsCard.computePlayerStats(player, GROUP_A, { now: FIXED_NOW, allTime: false });
      assert.equal(monthOnly.totalMatches, 2);
      assert.equal(monthOnly.rivalMode, 'nemesis');
      assert.equal(monthOnly.rival.player.id, BOB_LID);
      assert.equal(monthOnly.rival.wins, 0);
      assert.equal(monthOnly.rival.losses, 2);

      const allTime = playerStatsCard.computePlayerStats(player, GROUP_A, { now: FIXED_NOW, allTime: true });
      assert.equal(allTime.totalMatches, 3);
      assert.equal(allTime.matchWins, 1);
      assert.equal(allTime.matchLosses, 2);
    });
  });

  describe('Avatars & PNG Infographic Rendering', () => {
    it('embeds WhatsApp avatars for player and rival/partner, falls back to monograms, and renders valid PNG', async () => {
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
          id: 'p1',
          date: '2026-12-08T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 2], [6, 4]]
        }
      ]);

      const res = await playerStatsCard.handleStatsCommand({
        sock: mockSock,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: FIXED_NOW
      });

      assert.ok(Buffer.isBuffer(res.image));
      assert.ok(res.image.length > 5000);
      assert.deepEqual([...res.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.ok(res.player.avatarDataUri.startsWith('data:image/png;base64,'));
      assert.equal(res.summary.bestPartner.player.avatarDataUri, null);

      const rendered = playerStatsCard.renderStatsInfographic({
        player: res.player,
        summary: res.summary,
        groupLabel: 'Bot-testing',
        scopeLabel: 'December 2026'
      });
      assert.match(rendered.svg, /<image href="data:image\/png;base64,/);
      assert.match(rendered.svg, />BP<\/text>/); // Bob Park initials fallback in Best Partner card
      assert.ok(Buffer.isBuffer(rendered.buffer));
    });

    it('renders cleanly with 0 recorded matches', async () => {
      const res = await playerStatsCard.handleStatsCommand({
        sock: null,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: '',
        now: FIXED_NOW
      });
      assert.ok(Buffer.isBuffer(res.image));
      assert.deepEqual([...res.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.equal(res.summary.totalMatches, 0);
    });
  });

  describe('Command Routing, Claude Tool Execution, and Help', () => {
    it('routes !stats, !mycard, and !stats <player> --group="..." returning { image: Buffer }', async () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'c1', date: new Date().toISOString(), chatId: GROUP_A, winners: [ALICE_LID], losers: [BOB_LID], sets: [[6, 3], [6, 4]] }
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
      const selfReply = await routeCommand(mockSock, '!stats', GROUP_A, 'Alice', msg, { activePolls: new Map() });
      assert.equal(typeof selfReply, 'object');
      assert.ok(Buffer.isBuffer(selfReply.image));
      assert.deepEqual([...selfReply.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      const dmMsg = { key: { participant: ALICE_PN, remoteJid: ALICE_PN } };
      const dmReply = await routeCommand(
        mockSock,
        '!mycard --group="Bot-testing"',
        ALICE_PN,
        'Alice',
        dmMsg,
        { activePolls: new Map() }
      );
      assert.equal(typeof dmReply, 'object');
      assert.ok(Buffer.isBuffer(dmReply.image));
    });

    it('executes get_player_stats tool sending image to chat and returning summary', async () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'gt1', date: new Date().toISOString(), chatId: GROUP_A, winners: [BOB_LID], losers: [ALICE_LID], sets: [[6, 2], [6, 2]] }
      ]);

      const sent = [];
      const mockSock = {
        sendMessage: async (jid, payload) => {
          sent.push({ jid, payload });
          return { key: { id: 'sent_stats_1', remoteJid: jid } };
        }
      };

      const msg = { key: { participant: ALICE_LID, remoteJid: GROUP_A } };
      const toolReply = await executeTool(
        mockSock,
        GROUP_A,
        'Alice',
        { name: 'get_player_stats', input: { player: 'Bob' } },
        msg,
        { activePolls: new Map() }
      );

      assert.equal(sent.length, 1);
      assert.equal(sent[0].jid, GROUP_A);
      assert.ok(Buffer.isBuffer(sent[0].payload.image));
      assert.match(toolReply, /Player stats infographic sent to the chat/);
      assert.match(toolReply, /Bob .*: 1-0 matches, 2-0 sets, 12-4 games/);
    });

    it('documents !stats in general help and !help stats / !help card', () => {
      const overview = helpText(null, { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(overview, /!stats \[player\]/);

      const groupHelp = helpText('stats', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(groupHelp, /Player Stats Card \(!stats\)/);
      assert.equal(groupHelp.includes('--group='), false);

      const dmHelp = helpText('card', { isGroup: false, isDM: true, isAdmin: false, isSuperAdmin: false });
      assert.match(dmHelp, /--group=/);
    });
  });
});
