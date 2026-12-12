const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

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

describe('Head-to-Head Infographic (!h2h / get_head_to_head)', () => {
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
    ratings.setRating(CAROL_LID, 3.70);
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

  describe('parseH2hArguments', () => {
    it('uses the message sender as the first player when only a single opponent name is passed', () => {
      const parsed = h2h.parseH2hArguments('Bob', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID
      });
      assert.equal(parsed.error, undefined);
      assert.equal(parsed.usedSenderDefault, true);
      assert.equal(parsed.isDoubles, false);
      assert.equal(parsed.sideA[0].id, ALICE_LID);
      assert.equal(parsed.sideA[0].name, 'Alice');
      assert.equal(parsed.sideB[0].id, BOB_LID);
      assert.equal(parsed.sideB[0].name, 'Bob');
    });

    it('uses the message sender when only a single @mention is passed', () => {
      const parsed = h2h.parseH2hArguments('@222000222', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID,
        mentionedJids: [BOB_LID]
      });
      assert.equal(parsed.error, undefined);
      assert.equal(parsed.usedSenderDefault, true);
      assert.equal(parsed.sideA[0].id, ALICE_LID);
      assert.equal(parsed.sideB[0].id, BOB_LID);
    });

    it('supports explicit A vs B, me vs B, doubles A/B vs C/D, and --all flag', () => {
      const p1 = h2h.parseH2hArguments('Alice vs Bob --all', GROUP_A);
      assert.equal(p1.error, undefined);
      assert.equal(p1.allTime, true);
      assert.equal(p1.usedSenderDefault, false);
      assert.equal(p1.sideA[0].id, ALICE_LID);
      assert.equal(p1.sideB[0].id, BOB_LID);

      const pMe = h2h.parseH2hArguments('me vs Bobby', GROUP_A, {
        sender: 'Alice',
        senderJid: ALICE_LID
      });
      assert.equal(pMe.error, undefined);
      assert.equal(pMe.sideA[0].id, ALICE_LID);
      assert.equal(pMe.sideB[0].id, BOB_LID);

      const pDoubles = h2h.parseH2hArguments('Alice/Bob vs Carol/Dave', GROUP_A);
      assert.equal(pDoubles.error, undefined);
      assert.equal(pDoubles.isDoubles, true);
      assert.deepEqual(pDoubles.sideA.map((x) => x.id), [ALICE_LID, BOB_LID]);
      assert.deepEqual(pDoubles.sideB.map((x) => x.id), [CAROL_LID, DAVE_LID]);
    });

    it('returns helpful errors on empty args, self-comparison, unseparated team, or mismatched sides', () => {
      const empty = h2h.parseH2hArguments('', GROUP_A, { sender: 'Alice', senderJid: ALICE_LID });
      assert.match(empty.error, /Usage: `!h2h <player>`/);

      const selfSingle = h2h.parseH2hArguments('Alice', GROUP_A, { sender: 'Alice', senderJid: ALICE_LID });
      assert.match(selfSingle.error, /against yourself/);

      const selfExplicit = h2h.parseH2hArguments('Alice vs Alice', GROUP_A);
      assert.match(selfExplicit.error, /appears on both sides/);

      const mismatch = h2h.parseH2hArguments('Alice/Bob vs Carol', GROUP_A);
      assert.match(mismatch.error, /1v1 or 2v2/);

      const singleTeam = h2h.parseH2hArguments('Alice/Bob', GROUP_A, { sender: 'Alice', senderJid: ALICE_LID });
      assert.match(singleTeam.error, /separate sides with `vs`/);
    });
  });

  describe('computeH2hStats', () => {
    it('computes 1v1 stats across singles & doubles, tiebreaks, close sets, bagels, streaks, upsets, and partner record', () => {
      const matches = [
        // 1. Singles: Alice wins 6-0, 7-6 -> bagel + tiebreak + close set
        {
          id: 'm1',
          date: '2026-06-01T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 0], [7, 6]],
          ratingChanges: [
            { id: ALICE_LID, name: 'Alice', from: 3.80, to: 3.85 },
            { id: BOB_LID, name: 'Bob', from: 3.60, to: 3.55 }
          ]
        },
        // 2. Doubles opponents: Bob/Carol def Alice/Dave 3-6, 6-4, 10-8 -> Bob wins super TB, UPSET (Bob+Carol avg 3.625 vs Alice+Dave avg 3.70)
        {
          id: 'm2',
          date: '2026-06-03T10:00:00Z',
          chatId: GROUP_A,
          winners: [BOB_LID, CAROL_LID],
          losers: [ALICE_LID, DAVE_LID],
          sets: [[3, 6], [6, 4], [10, 8]],
          ratingChanges: [
            { id: BOB_LID, name: 'Bob', from: 3.55, to: 3.60 },
            { id: CAROL_LID, name: 'Carol', from: 3.70, to: 3.75 },
            { id: ALICE_LID, name: 'Alice', from: 3.85, to: 3.80 },
            { id: DAVE_LID, name: 'Dave', from: 3.55, to: 3.50 }
          ]
        },
        // 3. Doubles partners: Alice & Bob def Carol & Dave 6-1, 6-4
        {
          id: 'm3',
          date: '2026-06-05T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 1], [6, 4]]
        },
        // 4. Singles split (legacy plain name match!): Bob vs Alice 6-4, 4-6 (same games -> split, resets streak)
        {
          id: 'm4',
          date: '2026-06-07T10:00:00Z',
          chatId: GROUP_A,
          winners: ['Bob'],
          losers: ['Alice'],
          sets: [[6, 4], [4, 6]]
        },
        // 5. Singles: Alice wins 6-1, 6-4 -> breadstick, current streak Alice W1
        {
          id: 'm5',
          date: '2026-06-09T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID],
          losers: [BOB_LID],
          sets: [[6, 1], [6, 4]]
        }
      ];
      stats.saveGroupScores(GROUP_A, matches);

      const parsed = h2h.parseH2hArguments('Bob', GROUP_A, { sender: 'Alice', senderJid: ALICE_LID });
      const summary = h2h.computeH2hStats(parsed.sideA, parsed.sideB, GROUP_A);

      assert.equal(summary.totalMatches, 4);
      assert.equal(summary.matchesA, 2); // Alice wins m1, m5
      assert.equal(summary.matchesB, 1); // Bob wins m2
      assert.equal(summary.splits, 1);   // m4 split
      assert.equal(summary.setsA, 6);    // m1(2) + m2(1) + m4(1) + m5(2) = 6
      assert.equal(summary.setsB, 3);    // m1(0) + m2(2) + m4(1) + m5(0) = 3
      assert.equal(summary.tiebreaksA, 1); // 7-6 in m1
      assert.equal(summary.tiebreaksB, 1); // 10-8 in m2
      assert.equal(summary.bagelsA, 1);    // 6-0 in m1
      assert.equal(summary.breadsticksA, 1); // 6-1 in m5
      assert.equal(summary.partnerMatchesW, 1); // m3 together
      assert.equal(summary.partnerMatchesL, 0);
      assert.equal(summary.streakSide, 'A');
      assert.equal(summary.streakCount, 1);
      assert.equal(summary.recentMeetings.length, 4);
      assert.equal(summary.recentMeetings[0].id, 'm5');
      assert.equal(summary.recentMeetings[2].id, 'm2');
      assert.equal(summary.recentMeetings[2].tag, 'UPSET');
      assert.equal(summary.recentMeetings[3].id, 'm1');
      assert.equal(summary.recentMeetings[3].tag, 'BAGEL');
    });

    it('correctly computes sets count (2+1+1+2=6 vs 0+2+1+0=3) and 2v2 doubles team records', () => {
      stats.saveGroupScores(GROUP_A, [
        {
          id: 'd1',
          date: '2026-06-01T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, BOB_LID],
          losers: [CAROL_LID, DAVE_LID],
          sets: [[6, 4], [7, 5]]
        },
        {
          id: 'd2',
          date: '2026-06-02T10:00:00Z',
          chatId: GROUP_A,
          winners: [ALICE_LID, CAROL_LID],
          losers: [BOB_LID, DAVE_LID],
          sets: [[6, 2], [6, 3]]
        }
      ]);

      const parsed = h2h.parseH2hArguments('Alice/Bob vs Carol/Dave', GROUP_A);
      const summary = h2h.computeH2hStats(parsed.sideA, parsed.sideB, GROUP_A);
      assert.equal(summary.isDoubles, true);
      assert.equal(summary.totalMatches, 1);
      assert.equal(summary.matchesA, 1);
      assert.equal(summary.matchesB, 0);
      assert.equal(summary.setsA, 2);
      assert.equal(summary.setsB, 0);
    });

    it('respects allTime scope across multiple groups', () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'ga1', date: '2026-06-01T10:00:00Z', chatId: GROUP_A, winners: [ALICE_LID], losers: [BOB_LID], sets: [[6, 3], [6, 4]] }
      ]);
      stats.saveGroupScores(GROUP_B, [
        { id: 'gb1', date: '2026-06-02T10:00:00Z', chatId: GROUP_B, winners: [BOB_LID], losers: [ALICE_LID], sets: [[6, 2], [6, 2]] }
      ]);

      const parsed = h2h.parseH2hArguments('Bob', GROUP_A, { sender: 'Alice', senderJid: ALICE_LID });
      const groupOnly = h2h.computeH2hStats(parsed.sideA, parsed.sideB, GROUP_A, { allTime: false });
      const allTime = h2h.computeH2hStats(parsed.sideA, parsed.sideB, GROUP_A, { allTime: true });

      assert.equal(groupOnly.totalMatches, 1);
      assert.equal(groupOnly.matchesA, 1);
      assert.equal(allTime.totalMatches, 2);
      assert.equal(allTime.matchesA, 1);
      assert.equal(allTime.matchesB, 1);
    });
  });

  describe('Avatars & PNG Infographic Rendering', () => {
    it('fetches, caches, and embeds WhatsApp avatars into valid PNG output, and falls back to monograms on privacy/missing photos', async () => {
      let profileCalls = 0;
      let fetchCalls = 0;

      const mockSock = {
        profilePictureUrl: async (jid) => {
          profileCalls += 1;
          if (jid === ALICE_PN || jid === ALICE_LID) {
            return 'https://example.test/alice.png';
          }
          throw new Error('401 not-authorized (privacy hidden)');
        }
      };

      globalThis.fetch = async (url) => {
        fetchCalls += 1;
        assert.equal(url, 'https://example.test/alice.png');
        return {
          ok: true,
          headers: { get: () => 'image/png' },
          arrayBuffer: async () => TINY_PNG_BUFFER
        };
      };

      stats.saveGroupScores(GROUP_A, [
        { id: 'm1', date: '2026-06-01T10:00:00Z', chatId: GROUP_A, winners: [ALICE_LID], losers: [BOB_LID], sets: [[6, 4], [6, 2]] }
      ]);

      const res = await h2h.handleH2hCommand({
        sock: mockSock,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: 'Bob'
      });

      assert.ok(Buffer.isBuffer(res.image));
      assert.ok(res.image.length > 5000);
      // Verify PNG magic signature
      assert.deepEqual([...res.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.ok(res.sideA[0].avatarDataUri.startsWith('data:image/png;base64,'));
      assert.equal(res.sideB[0].avatarDataUri, null);

      const rendered = h2h.renderH2hInfographic({
        sideA: res.sideA,
        sideB: res.sideB,
        summary: res.summary,
        groupLabel: 'Bot-testing'
      });
      // Alice uses real <image>; Bob uses crisp monogram initials "BP"
      assert.match(rendered.svg, /<image href="data:image\/png;base64,/);
      assert.match(rendered.svg, />BP<\/text>/);
      assert.ok(Buffer.isBuffer(rendered.buffer));

      // Second call uses avatarCache instead of re-fetching Alice's photo
      const prevFetchCalls = fetchCalls;
      const prevProfileCalls = profileCalls;
      await h2h.handleH2hCommand({
        sock: mockSock,
        chatId: GROUP_A,
        senderJid: ALICE_LID,
        sender: 'Alice',
        rawArgs: 'Bob'
      });
      assert.equal(fetchCalls, prevFetchCalls);
      assert.equal(profileCalls, prevProfileCalls);
    });
  });

  describe('Command Routing, Claude Tool Execution, and Help', () => {
    it('routes !h2h single-name and explicit A vs B commands and returns { image: Buffer }', async () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 'r1', date: '2026-06-05T10:00:00Z', chatId: GROUP_A, winners: [ALICE_LID], losers: [BOB_LID], sets: [[6, 3], [6, 4]] }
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
      const reply1 = await routeCommand(mockSock, '!h2h Bob', GROUP_A, 'Alice', msg, { activePolls: new Map() });
      assert.equal(typeof reply1, 'object');
      assert.ok(Buffer.isBuffer(reply1.image));
      assert.deepEqual([...reply1.image.slice(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

      // Alias !rivalry from DM with --group flag
      const dmMsg = { key: { participant: ALICE_PN, remoteJid: ALICE_PN } };
      const replyDm = await routeCommand(
        mockSock,
        '!rivalry Bob --group="Bot-testing"',
        ALICE_PN,
        'Alice',
        dmMsg,
        { activePolls: new Map() }
      );
      assert.equal(typeof replyDm, 'object');
      assert.ok(Buffer.isBuffer(replyDm.image));
    });

    it('executes get_head_to_head tool with omitted player1 (sender default) and sends image to chat', async () => {
      stats.saveGroupScores(GROUP_A, [
        { id: 't1', date: '2026-06-05T10:00:00Z', chatId: GROUP_A, winners: [ALICE_LID], losers: [BOB_LID], sets: [[6, 2], [6, 2]] }
      ]);

      const sent = [];
      const mockSock = {
        sendMessage: async (jid, payload) => {
          sent.push({ jid, payload });
          return { key: { id: 'sent_h2h_1', remoteJid: jid } };
        }
      };

      const msg = { key: { participant: ALICE_LID, remoteJid: GROUP_A } };
      const toolReply = await executeTool(
        mockSock,
        GROUP_A,
        'Alice',
        { name: 'get_head_to_head', input: { player2: 'Bob' } },
        msg,
        { activePolls: new Map() }
      );

      assert.equal(sent.length, 1);
      assert.equal(sent[0].jid, GROUP_A);
      assert.ok(Buffer.isBuffer(sent[0].payload.image));
      assert.match(toolReply, /Head-to-head infographic sent to the chat/);
      assert.match(toolReply, /Alice vs Bob: 1-0 matches, 2-0 sets, 12-4 games/);
    });

    it('documents !h2h in general help and !help h2h / !help rivalry', () => {
      const overview = helpText(null, { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(overview, /!h2h <player>/);

      const groupHelp = helpText('h2h', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
      assert.match(groupHelp, /Head-to-Head Rivalry \(!h2h\)/);
      assert.match(groupHelp, /compare yourself against them/);
      assert.equal(groupHelp.includes('--group='), false);

      const dmHelp = helpText('rivalry', { isGroup: false, isDM: true, isAdmin: false, isSuperAdmin: false });
      assert.match(dmHelp, /--group=/);
    });
  });
});
