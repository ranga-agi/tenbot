const fs = require('node:fs');
const path = require('node:path');
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const ratingsCard = require('../lib/ratingsCard');
const h2h = require('../lib/h2h');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');
const namesStore = require('../lib/names');
const playerActivity = require('../lib/playerActivity');
const groupsConfig = require('../lib/groupsConfig');
const { routeCommand, executeTool } = require('../lib/commands');
const { helpText } = require('../lib/help');
const { DATA_DIR } = require('../lib/paths');

const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1sAAAAASUVORK5CYII=';
const TINY_PNG_BUFFER = Buffer.from(TINY_PNG_BASE64, 'base64');

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length > 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
}

describe('Adaptive Ratings Infographics (!ratings)', () => {
  const GROUP_A = '120363403838804497@g.us';
  const GROUP_B = '120363999888777666@g.us';
  const NAMES_FILE = path.join(DATA_DIR, 'names.json');
  const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
  const SCORES_DIR = stats.SCORES_DIR;
  const NAMES_GROUPS_DIR = path.join(DATA_DIR, 'names');
  const ACTIVITY_DIR = playerActivity.ACTIVITY_DIR;

  let origNamesRaw = null;
  let origRatingsRaw = null;
  let origGroupsConfigRaw = null;
  let origScoresFiles = new Map();
  let origNamesGroupFiles = new Map();
  let origActivityFiles = new Map();
  const origFetch = globalThis.fetch;

  function snapshotData() {
    origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
    origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
    origGroupsConfigRaw = fs.existsSync(groupsConfig.CONFIG_FILE) ? fs.readFileSync(groupsConfig.CONFIG_FILE, 'utf-8') : null;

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

    origActivityFiles = new Map();
    if (fs.existsSync(ACTIVITY_DIR)) {
      for (const f of fs.readdirSync(ACTIVITY_DIR).filter((x) => x.endsWith('.json'))) {
        origActivityFiles.set(f, fs.readFileSync(path.join(ACTIVITY_DIR, f), 'utf-8'));
      }
    }
  }

  function restoreData() {
    globalThis.fetch = origFetch;
    h2h.clearAvatarCache();

    const syncDir = (dir, origMap) => {
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
        if (!origMap.has(f)) {
          fs.unlinkSync(path.join(dir, f));
        }
      }
      for (const [f, content] of origMap.entries()) {
        fs.writeFileSync(path.join(dir, f), content);
      }
    };

    syncDir(SCORES_DIR, origScoresFiles);
    syncDir(NAMES_GROUPS_DIR, origNamesGroupFiles);
    syncDir(ACTIVITY_DIR, origActivityFiles);

    if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
    else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);

    if (origRatingsRaw !== null) fs.writeFileSync(RATINGS_FILE, origRatingsRaw);
    else if (fs.existsSync(RATINGS_FILE)) fs.unlinkSync(RATINGS_FILE);

    if (origGroupsConfigRaw !== null) fs.writeFileSync(groupsConfig.CONFIG_FILE, origGroupsConfigRaw);

    namesStore.reload();
    namesStore.getAllGroupMemberships().clear();
    ratings.save(ratings.loadFromDisk());
    playerActivity.reload();
  }

  function seedSyntheticRoster(chatId, count, options = {}) {
    const firstNames = [
      'Alice', 'Bob', 'Carol', 'Dave', 'Elena', 'Frank', 'Grace', 'Hank', 'Ivy', 'Jack',
      'Kiran', 'Liam', 'Maya', 'Noah', 'Olivia', 'Priya', 'Quinn', 'Rohan', 'Sofia', 'Tariq',
      'Uma', 'Vikram', 'Wendy', 'Xavier', 'Yara', 'Zane'
    ];
    const playersObj = {};
    const members = [];

    for (let i = 0; i < count; i++) {
      const lid = `90000${String(i + 1).padStart(4, '0')}@lid`;
      const pn = `1408555${String(1000 + i)}@s.whatsapp.net`;
      const suffix = Math.floor(i / firstNames.length) > 0 ? ` ${Math.floor(i / firstNames.length) + 1}` : '';
      const name = i === 0 && options.ampersandName
        ? `O'Connor & Co`
        : `${firstNames[i % firstNames.length]}${suffix}`;
      const ratingVal = Number((4.35 - (i * (1.6 / Math.max(1, count - 1)))).toFixed(2));
      const clamped = Math.max(2.60, Math.min(4.40, ratingVal));

      namesStore.setName(lid, name, [], pn, name);
      members.push({ id: pn, lid, name });
      playersObj[lid] = {
        rating: clamped,
        locallyModified: i % 3 === 1,
        tennisRecord: i % 3 !== 2,
        tennisRecordUrl: i % 3 !== 2 ? `https://www.tennisrecord.com/player/${i + 1}` : null,
        updatedAt: new Date().toISOString()
      };
    }

    namesStore.setGroupMembers(chatId, members);
    ratings.save({ players: playersObj });
    return { playersObj, members };
  }

  before(() => {
    snapshotData();
  });

  after(() => {
    restoreData();
  });

  beforeEach(() => {
    restoreData();
    fs.writeFileSync(NAMES_FILE, JSON.stringify({}, null, 2));
    fs.writeFileSync(RATINGS_FILE, JSON.stringify({ players: {} }, null, 2));
    if (fs.existsSync(SCORES_DIR)) {
      for (const f of fs.readdirSync(SCORES_DIR).filter((x) => x.endsWith('.json'))) {
        fs.unlinkSync(path.join(SCORES_DIR, f));
      }
    }
    if (fs.existsSync(ACTIVITY_DIR)) {
      for (const f of fs.readdirSync(ACTIVITY_DIR).filter((x) => x.endsWith('.json'))) {
        fs.unlinkSync(path.join(ACTIVITY_DIR, f));
      }
    }
    namesStore.reload();
    namesStore.getAllGroupMemberships().clear();
    ratings.save({ players: {} });
    playerActivity.reset();
  });

  it('parses !ratings arguments cleanly (text, active, tier filters, player names)', () => {
    assert.deepEqual(ratingsCard.parseRatingsArguments(''), {
      textOnly: false,
      activeOnly: false,
      tierFilter: null,
      playerQuery: null
    });

    const pText = ratingsCard.parseRatingsArguments('--text');
    assert.equal(pText.textOnly, true);
    assert.equal(pText.playerQuery, null);

    const pTier = ratingsCard.parseRatingsArguments('3.5 active -t');
    assert.equal(pTier.textOnly, true);
    assert.equal(pTier.activeOnly, true);
    assert.equal(pTier.tierFilter?.key, '3.5');
    assert.equal(pTier.playerQuery, null);

    const pUnder = ratingsCard.parseRatingsArguments('<3.0');
    assert.equal(pUnder.tierFilter?.key, '<3.0');
    assert.equal(pUnder.playerQuery, null);

    const pPlayer = ratingsCard.parseRatingsArguments('Elena Vance');
    assert.equal(pPlayer.textOnly, false);
    assert.equal(pPlayer.tierFilter, null);
    assert.equal(pPlayer.playerQuery, 'Elena Vance');

    const pSelfText = ratingsCard.parseRatingsArguments('me --text');
    assert.equal(pSelfText.textOnly, true);
    assert.equal(pSelfText.playerQuery, 'me');
  });

  it('renders Concept 1 Tiered Ladder + Spectrum for <=15 players with WhatsApp avatars & XML safety', async () => {
    seedSyntheticRoster(GROUP_A, 10, { ampersandName: true });
    // Fetch one avatar for first player
    globalThis.fetch = async () => ({
      ok: true,
      headers: { get: () => 'image/png' },
      arrayBuffer: async () => TINY_PNG_BUFFER
    });
    const mockSock = {
      profilePictureUrl: async (jid) => (String(jid).includes('900000001') ? 'https://example.com/pic.png' : null)
    };

    const res = await ratingsCard.handleRatingsCommand({
      sock: mockSock,
      chatId: GROUP_A,
      rawArgs: ''
    });

    assert.equal(res.layout, 'ladder');
    assert.ok(isPngBuffer(res.image), 'Expected valid PNG buffer');
    assert.match(res.svg, /GROUP NTRP LADDER/);
    assert.match(res.svg, /CLUB DISTRIBUTION SPECTRUM/);
    assert.match(res.svg, /O&apos;Connor &amp; Co/);
    assert.match(res.svg, /data:image\/png;base64,/);
    assert.match(res.svg, /CLUB MEDIAN &amp; SPREAD/);
    assert.doesNotMatch(res.svg, /TR SYNC|TENNISRECORD|TennisRecord|Local Rating|SOURCE/);
  });

  it('renders Concept 2 2-column Ticker Grid for 16–24 players', async () => {
    seedSyntheticRoster(GROUP_A, 18);

    const res = await ratingsCard.handleRatingsCommand({
      sock: null,
      chatId: GROUP_A,
      rawArgs: ''
    });

    assert.equal(res.layout, 'grid');
    assert.ok(isPngBuffer(res.image));
    assert.match(res.svg, /POWER TIER GRID/);
    assert.match(res.svg, /18 Rated Players/);
    assert.match(res.svg, /Median \d\.\d{2}/);
    assert.doesNotMatch(res.svg, /TR SYNC|TENNISRECORD|TennisRecord|Local Rating|● TR|○ Local/);
  });

  it('renders Concept 3-col Matrix + 6-bucket Histogram for 25–48 players', async () => {
    seedSyntheticRoster(GROUP_A, 40);

    const res = await ratingsCard.handleRatingsCommand({
      sock: null,
      chatId: GROUP_A,
      rawArgs: ''
    });

    assert.equal(res.layout, 'matrix');
    assert.ok(isPngBuffer(res.image));
    assert.match(res.svg, /NTRP DISTRIBUTION HISTOGRAM \(40 PLAYERS\)/);
    assert.match(res.svg, /40-PLAYER COMPACT VIEW/);
    assert.match(res.svg, /&lt;3\.0/);
    assert.match(res.svg, /MEDIAN NTRP/);
    assert.doesNotMatch(res.svg, /TR SYNC|TENNISRECORD|TennisRecord|Local Rating|● TR|○ Local/);
  });

  it('auto-paginates cleanly across multiple PNGs when >48 players exist', async () => {
    seedSyntheticRoster(GROUP_A, 55);

    const res = await ratingsCard.handleRatingsCommand({
      sock: null,
      chatId: GROUP_A,
      rawArgs: ''
    });

    assert.equal(res.layout, 'paginated-matrix');
    assert.equal(res.image, undefined);
    assert.ok(Array.isArray(res.images));
    assert.equal(res.images.length, 2);
    assert.ok(isPngBuffer(res.images[0]));
    assert.ok(isPngBuffer(res.images[1]));
    assert.match(res.svgs[0], /PAGE 1 OF 2/);
    assert.match(res.svgs[1], /PAGE 2 OF 2/);
    assert.match(res.svgs[0], /#48/);
    assert.match(res.svgs[1], /#49/);
    assert.match(res.svgs[1], /#55/);
  });

  it('supports tier filter (!ratings 3.5), active filter (!ratings active), and --text fallback', async () => {
    seedSyntheticRoster(GROUP_A, 8);
    const now = Date.now();
    // Mark first 3 players active recently, others inactive
    for (let i = 1; i <= 3; i++) {
      playerActivity.recordPlayed(`90000000${i}@lid`, now - 2 * 24 * 60 * 60 * 1000, GROUP_A);
    }
    playerActivity.recordPlayed('900000004@lid', now - 150 * 24 * 60 * 60 * 1000, GROUP_A);

    const tierRes = await ratingsCard.handleRatingsCommand({
      chatId: GROUP_A,
      rawArgs: '3.5'
    });
    assert.ok(isPngBuffer(tierRes.image));
    assert.ok(tierRes.data.rows.every((r) => r.rating >= 3.5 && r.rating < 4.0));

    const activeRes = await ratingsCard.handleRatingsCommand({
      chatId: GROUP_A,
      rawArgs: 'active --text'
    });
    assert.equal(typeof activeRes.text, 'string');
    assert.ok(activeRes.data.rows.length <= 3, `Expected active players only, got ${activeRes.data.rows.length}`);

    const plainRes = await ratingsCard.handleRatingsCommand({
      chatId: GROUP_A,
      rawArgs: '--text'
    });
    assert.equal(typeof plainRes.text, 'string');
    assert.match(plainRes.text, /📊 Player ratings/);
  });

  it('renders Single-Player Scout Card with trajectory sparkline, doubles window, and 0-match fallback', async () => {
    seedSyntheticRoster(GROUP_A, 12);
    const aliceLid = '900000001@lid';
    const bobLid = '900000002@lid';
    const carolLid = '900000003@lid';
    const daveLid = '900000004@lid';
    const quietLid = '900000012@lid';

    // Record 3 matches with ratingChanges for Alice
    const t0 = Date.now() - 10 * 24 * 60 * 60 * 1000;
    stats.recordMatch([aliceLid, bobLid], [carolLid, daveLid], '6-4, 6-3', {
      chatId: GROUP_A,
      date: new Date(t0).toISOString(),
      ratingChanges: [
        { id: aliceLid, name: 'Alice', from: 4.25, to: 4.29, delta: 0.04 },
        { id: carolLid, name: 'Carol', from: 4.00, to: 3.96, delta: -0.04 }
      ]
    });
    stats.recordMatch([carolLid, daveLid], [aliceLid, bobLid], '6-3, 6-4', {
      chatId: GROUP_A,
      date: new Date(t0 + 3 * 86400000).toISOString(),
      ratingChanges: [
        { id: aliceLid, name: 'Alice', from: 4.29, to: 4.26, delta: -0.03 }
      ]
    });
    stats.recordMatch([aliceLid, bobLid], [carolLid, daveLid], '7-5, 6-2', {
      chatId: GROUP_A,
      date: new Date(t0 + 6 * 86400000).toISOString(),
      ratingChanges: [
        { id: aliceLid, name: 'Alice', from: 4.26, to: 4.35, delta: 0.09 }
      ]
    });

    const aliceRes = await ratingsCard.handleRatingsCommand({
      chatId: GROUP_A,
      sender: 'Alice',
      senderJid: aliceLid,
      rawArgs: 'me'
    });

    assert.equal(aliceRes.mode, 'player');
    assert.ok(isPngBuffer(aliceRes.image));
    assert.match(aliceRes.svg, /TENBOT RATING SCOUT/);
    assert.match(aliceRes.svg, /RATING TRAJECTORY \(LAST 3 MATCHES\)/);
    assert.match(aliceRes.svg, /BALANCED DOUBLES WINDOW/);
    assert.match(aliceRes.svg, /Within Tenbot ±0\.49 pair gap rule/);
    assert.match(aliceRes.svg, /#1 OF 12/);
    assert.match(aliceRes.svg, /3 scored matches • Avg/);
    assert.doesNotMatch(aliceRes.svg, /TR SYNC|TENNISRECORD|TennisRecord|Local Rating|Source:/);

    // Player with 0 matches renders empty-state trajectory gracefully
    const quietName = namesStore.getName(quietLid);
    const quietRes = await ratingsCard.handleRatingsCommand({
      chatId: GROUP_A,
      rawArgs: quietName
    });
    assert.equal(quietRes.mode, 'player');
    assert.ok(isPngBuffer(quietRes.image));
    assert.match(quietRes.svg, /No scored match history in current retention window/);
  });

  it('routes !ratings via routeCommand and get_ratings tool cleanly', async () => {
    seedSyntheticRoster(GROUP_A, 6);
    const aliceLid = '900000001@lid';
    const sent = [];
    const mockSock = {
      sendMessage: async (jid, payload) => {
        sent.push({ jid, payload });
      }
    };
    const dummyCtx = {
      chatHistories: new Map(),
      activePolls: new Map(),
      latestPollIdByChat: new Map(),
      recurringPolls: new Map()
    };

    const cmdImg = await routeCommand(mockSock, '!ratings', GROUP_A, 'Alice', { key: { remoteJid: GROUP_A, participant: aliceLid } }, dummyCtx);
    assert.ok(cmdImg && isPngBuffer(cmdImg.image));

    const cmdText = await routeCommand(mockSock, '!ratings --text', GROUP_A, 'Alice', { key: { remoteJid: GROUP_A, participant: aliceLid } }, dummyCtx);
    assert.equal(typeof cmdText, 'string');
    assert.match(cmdText, /Alice — 4\.35/);

    const toolNullSock = await executeTool(null, GROUP_A, 'Alice', { name: 'get_ratings', input: { player: 'Alice' } }, { key: { remoteJid: GROUP_A, participant: aliceLid } }, dummyCtx);
    assert.equal(typeof toolNullSock, 'string');
    assert.match(toolNullSock, /Alice: 4\.35/);

    const toolWithSock = await executeTool(mockSock, GROUP_A, 'Alice', { name: 'get_ratings', input: {} }, { key: { remoteJid: GROUP_A, participant: aliceLid } }, dummyCtx);
    assert.match(toolWithSock, /Ratings infographic sent to the chat/);
    assert.equal(sent.length, 1);
    assert.ok(isPngBuffer(sent[0].payload.image));

    // Help docs include !ratings options cleanly
    const ratingsHelp = helpText('ratings', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false });
    assert.match(ratingsHelp, /!ratings <player>/);
    assert.match(ratingsHelp, /--text/);
  });

  it('maintains group isolation for both group and player scout queries', async () => {
    seedSyntheticRoster(GROUP_A, 4);
    namesStore.setName('other_g2@lid', 'Outsider', [], '14155559999@s.whatsapp.net', 'Outsider');
    namesStore.setGroupMembers(GROUP_B, [{ id: '14155559999@s.whatsapp.net', lid: 'other_g2@lid', name: 'Outsider' }]);
    const playersObj = JSON.parse(fs.readFileSync(RATINGS_FILE, 'utf-8')).players;
    playersObj['other_g2@lid'] = { rating: 4.49, locallyModified: true };
    fs.writeFileSync(RATINGS_FILE, JSON.stringify({ players: playersObj }, null, 2));
    ratings.save({ players: playersObj });

    const gARes = await ratingsCard.handleRatingsCommand({ chatId: GROUP_A });
    assert.equal(gARes.svg.includes('Outsider'), false);
    assert.equal(gARes.svg.includes('4.49'), false);

    const scoutOutsider = await ratingsCard.handleRatingsCommand({ chatId: GROUP_A, rawArgs: 'Outsider' });
    assert.ok(scoutOutsider.error);
    assert.equal(scoutOutsider.image, undefined);
  });

  it('accumulates 3-decimal match deltas across 30d window while displaying 2-decimal ratings cleanly', async () => {
    const pHigh = '920000001@lid';
    const pOpp = '920000002@lid';
    const pSub = '920000003@lid';
    namesStore.setName(pHigh, 'High Climber', [], '14085552001@s.whatsapp.net', 'High Climber');
    namesStore.setName(pOpp, 'Steady Opp', [], '14085552002@s.whatsapp.net', 'Steady Opp');
    namesStore.setName(pSub, 'Micro Mover', [], '14085552003@s.whatsapp.net', 'Micro Mover');
    namesStore.setGroupMembers(GROUP_A, [
      { id: '14085552001@s.whatsapp.net', lid: pHigh, name: 'High Climber' },
      { id: '14085552002@s.whatsapp.net', lid: pOpp, name: 'Steady Opp' },
      { id: '14085552003@s.whatsapp.net', lid: pSub, name: 'Micro Mover' }
    ]);
    ratings.save({
      players: {
        [pHigh]: { rating: 4.212, locallyModified: true },
        [pOpp]: { rating: 4.18, locallyModified: true },
        [pSub]: { rating: 4.208, locallyModified: true }
      }
    });
    stats.recordMatch([pHigh], [pOpp], '6-4', {
      chatId: GROUP_A,
      date: new Date().toISOString(),
      ratingChanges: [
        { id: pHigh, name: 'High Climber', from: 4.200, to: 4.206, delta: 0.006 }
      ]
    });
    stats.recordMatch([pHigh], [pOpp], '6-4', {
      chatId: GROUP_A,
      date: new Date().toISOString(),
      ratingChanges: [
        { id: pHigh, name: 'High Climber', from: 4.206, to: 4.212, delta: 0.006 }
      ]
    });
    stats.recordMatch([pSub], [pOpp], '6-4', {
      chatId: GROUP_A,
      date: new Date().toISOString(),
      ratingChanges: [
        { id: pSub, name: 'Micro Mover', from: 4.200, to: 4.208, delta: 0.008 }
      ]
    });

    const groupRes = await ratingsCard.handleRatingsCommand({ chatId: GROUP_A });
    const highRow = groupRes.data.rows.find((r) => r.id === pHigh);
    const subRow = groupRes.data.rows.find((r) => r.id === pSub);
    assert.equal(highRow.delta, 0.012);
    assert.equal(subRow.delta, 0.008);
    // Rating floored to 2 decimal places (4.212 -> 4.21, 4.208 -> 4.20), 30d delta floored cleanly (0.012 -> +0.01, 0.008 -> <0.01)
    assert.match(groupRes.svg, /4\.21/);
    assert.match(groupRes.svg, /4\.20/);
    assert.match(groupRes.svg, /▲ \+0\.01/);
    assert.match(groupRes.svg, /▲ &lt;0\.01/);
  });

  it('labels The Tennis Desk (TTD), TennisRecord (TR), and LOCAL rating sources accurately', () => {
    const pTtdLid = '910000001@lid';
    const pTrLid = '910000002@lid';
    const pTtdEloLid = '910000003@lid';
    const pLocalLid = '910000004@lid';

    namesStore.setName(pTtdLid, 'Desk Verified', [], '14085551001@s.whatsapp.net', 'Desk Verified');
    namesStore.setName(pTrLid, 'Record Verified', [], '14085551002@s.whatsapp.net', 'Record Verified');
    namesStore.setName(pTtdEloLid, 'Desk Elo', [], '14085551003@s.whatsapp.net', 'Desk Elo');
    namesStore.setName(pLocalLid, 'Local Only', [], '14085551004@s.whatsapp.net', 'Local Only');
    namesStore.setGroupMembers(GROUP_A, [
      { id: '14085551001@s.whatsapp.net', lid: pTtdLid, name: 'Desk Verified' },
      { id: '14085551002@s.whatsapp.net', lid: pTrLid, name: 'Record Verified' },
      { id: '14085551003@s.whatsapp.net', lid: pTtdEloLid, name: 'Desk Elo' },
      { id: '14085551004@s.whatsapp.net', lid: pLocalLid, name: 'Local Only' }
    ]);

    ratings.save({
      players: {
        [pTtdLid]: {
          rating: 4.1,
          tennisRecord: true,
          tennisRecordUrl: 'https://thetennisdesk.com/p/101',
          ratingProvider: 'thetennisdesk'
        },
        [pTrLid]: {
          rating: 3.9,
          tennisRecord: true,
          tennisRecordUrl: 'https://www.tennisrecord.com/adult/profile.aspx?playername=Record%20Verified',
          ratingProvider: 'tennisrecord'
        },
        [pTtdEloLid]: {
          rating: 3.7,
          locallyModified: true,
          tennisRecord: true,
          tennisRecordUrl: 'https://thetennisdesk.com/p/103'
        },
        [pLocalLid]: {
          rating: 3.3,
          locallyModified: true,
          tennisRecord: false,
          tennisRecordUrl: null
        }
      }
    });

    const groupData = ratingsCard.buildGroupRatingsCardData(GROUP_A);
    const byId = new Map(groupData.rows.map((r) => [r.id, r]));
    assert.equal(byId.get(pTtdLid).source, 'TTD');
    assert.equal(byId.get(pTtdLid).providerId, 'thetennisdesk');
    assert.equal(byId.get(pTrLid).source, 'TR');
    assert.equal(byId.get(pTrLid).providerId, 'tennisrecord');
    assert.equal(byId.get(pTtdEloLid).source, 'TTD');
    assert.equal(byId.get(pTtdEloLid).providerId, 'thetennisdesk');
    assert.equal(byId.get(pLocalLid).source, 'LOCAL');
    assert.equal(groupData.trCount, 3);
    assert.equal(groupData.localCount, 1);
    assert.equal(groupData.trPct, 75);

    const ttdScout = ratingsCard.buildPlayerRatingsCardData('Desk Verified', { chatId: GROUP_A });
    assert.equal(ttdScout.sourceLabel, 'The Tennis Desk Verified');
    const ttdEloScout = ratingsCard.buildPlayerRatingsCardData('Desk Elo', { chatId: GROUP_A });
    assert.equal(ttdEloScout.sourceLabel, 'The Tennis Desk + Elo');
    const trScout = ratingsCard.buildPlayerRatingsCardData('Record Verified', { chatId: GROUP_A });
    assert.equal(trScout.sourceLabel, 'TennisRecord Verified');
    const localScout = ratingsCard.buildPlayerRatingsCardData('Local Only', { chatId: GROUP_A });
    assert.equal(localScout.sourceLabel, 'Local Rating + Elo');
  });
});
