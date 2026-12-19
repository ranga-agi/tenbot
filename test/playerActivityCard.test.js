const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('../lib/paths');
const playerActivity = require('../lib/playerActivity');
const playerActivityCard = require('../lib/playerActivityCard');
const namesStore = require('../lib/names');
const groupsConfig = require('../lib/groupsConfig');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');
const { routeCommand, executeTool } = require('../lib/commands');
const { helpText } = require('../lib/help');

const GROUP_SMALL = '120363910000000001@g.us';
const GROUP_LARGE = '120363910000000002@g.us';
const DM_CHAT = '15559990001@s.whatsapp.net';

const MS_DAY = 24 * 60 * 60 * 1000;
const MS_WEEK = 7 * MS_DAY;

function isPngBuffer(buf) {
  return Buffer.isBuffer(buf) &&
    buf.length > 1000 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47;
}

describe('Visual Activity Infographics (!activity / drill-downs / --text)', () => {
  let activityDirBackup;
  let groupsBackup;
  let namesBackup;
  let ratingsBackup;
  let scoresFilesBackup;
  let namesGroupsBackup;

  const groupsFile = path.resolve(__dirname, '../config/groups.json');
  const namesFile = path.join(DATA_DIR, 'names.json');
  const namesGroupsDir = path.join(DATA_DIR, 'names');
  const scoresDir = stats.SCORES_DIR;
  const ratingsFile = path.join(DATA_DIR, 'ratings.json');

  function syncDir(dir, backupMap) {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      if (!backupMap.has(f)) {
        try { fs.unlinkSync(path.join(dir, f)); } catch (_) {}
      }
    }
    for (const [f, content] of backupMap.entries()) {
      fs.writeFileSync(path.join(dir, f), content);
    }
  }

  beforeEach(() => {
    activityDirBackup = new Map();
    if (fs.existsSync(playerActivity.ACTIVITY_DIR)) {
      for (const f of fs.readdirSync(playerActivity.ACTIVITY_DIR)) {
        if (f.endsWith('.json')) {
          activityDirBackup.set(f, fs.readFileSync(path.join(playerActivity.ACTIVITY_DIR, f), 'utf-8'));
        }
      }
    }
    scoresFilesBackup = new Map();
    if (fs.existsSync(scoresDir)) {
      for (const f of fs.readdirSync(scoresDir).filter((x) => x.endsWith('.json'))) {
        scoresFilesBackup.set(f, fs.readFileSync(path.join(scoresDir, f), 'utf-8'));
      }
    }
    namesGroupsBackup = new Map();
    if (fs.existsSync(namesGroupsDir)) {
      for (const f of fs.readdirSync(namesGroupsDir).filter((x) => x.endsWith('.json'))) {
        namesGroupsBackup.set(f, fs.readFileSync(path.join(namesGroupsDir, f), 'utf-8'));
      }
    }
    groupsBackup = fs.existsSync(groupsFile) ? fs.readFileSync(groupsFile, 'utf-8') : null;
    namesBackup = fs.existsSync(namesFile) ? fs.readFileSync(namesFile, 'utf-8') : null;
    ratingsBackup = fs.existsSync(ratingsFile) ? fs.readFileSync(ratingsFile, 'utf-8') : null;

    fs.writeFileSync(groupsFile, JSON.stringify({ groups: {} }));
    groupsConfig.reloadConfig();

    if (fs.existsSync(namesGroupsDir)) {
      for (const f of fs.readdirSync(namesGroupsDir).filter((x) => x.endsWith('.json'))) {
        try { fs.unlinkSync(path.join(namesGroupsDir, f)); } catch (_) {}
      }
    }
    fs.writeFileSync(namesFile, '{}');
    namesStore.reload();
    namesStore.getAllGroupMemberships().clear();
    playerActivity.reset(GROUP_SMALL);
    playerActivity.reset(GROUP_LARGE);
    stats.saveGroupScores(GROUP_SMALL, []);
    ratings.save({ players: {} });
  });

  afterEach(() => {
    syncDir(playerActivity.ACTIVITY_DIR, activityDirBackup);
    syncDir(scoresDir, scoresFilesBackup);
    syncDir(namesGroupsDir, namesGroupsBackup);
    if (groupsBackup !== null) {
      fs.writeFileSync(groupsFile, groupsBackup);
      groupsConfig.reloadConfig();
    }
    if (namesBackup !== null) fs.writeFileSync(namesFile, namesBackup);
    else if (fs.existsSync(namesFile)) fs.unlinkSync(namesFile);
    if (ratingsBackup !== null) ratings.save(JSON.parse(ratingsBackup));
    namesStore.reload();
    namesStore.getAllGroupMemberships().clear();
    playerActivity.reload();
  });

  describe('Argument & Flag Parsing', () => {
    it('parses drill-down filters, --all, page=<N>, --text, and player targets cleanly', () => {
      assert.deepEqual(playerActivityCard.parseActivityArguments(''), {
        textOnly: false,
        filter: null,
        showAll: false,
        page: null,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('--text'), {
        textOnly: true,
        filter: null,
        showAll: false,
        page: null,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('Alice Vance -t'), {
        textOnly: true,
        filter: null,
        showAll: false,
        page: null,
        playerQuery: 'Alice Vance'
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('atrisk'), {
        textOnly: false,
        filter: 'atrisk',
        showAll: false,
        page: null,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('at risk'), {
        textOnly: false,
        filter: 'atrisk',
        showAll: false,
        page: null,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('75% --text'), {
        textOnly: true,
        filter: 'atrisk',
        showAll: false,
        page: null,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('--all page=2'), {
        textOnly: false,
        filter: null,
        showAll: true,
        page: 2,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.parseActivityArguments('cooling --page 3'), {
        textOnly: false,
        filter: 'cooling',
        showAll: false,
        page: 3,
        playerQuery: null
      });

      assert.deepEqual(playerActivityCard.extractTextFlag('30d --text'), {
        textOnly: true,
        remainingText: '30d'
      });
    });
  });

  describe('Single-Player Option 2: 3-Swimlane Weekly Activity Matrix', () => {
    it('renders 3-swimlane PNG/SVG with inactivity runway and supports Future Match + Cooling states', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Silicon Valley Hitters', inactivityPeriod: 12 });

      const charlieLid = '1001001@lid';
      const aliceLid = '1001002@lid';
      namesStore.setName(charlieLid, 'Charlie Barfield', ['CB'], '15551001001@s.whatsapp.net');
      namesStore.setName(aliceLid, 'Alice Vance', ['AV'], '15551001002@s.whatsapp.net');
      namesStore.setGroupMembers(GROUP_SMALL, [
        { lid: charlieLid, id: '15551001001@s.whatsapp.net', name: 'Charlie Barfield' },
        { lid: aliceLid, id: '15551001002@s.whatsapp.net', name: 'Alice Vance' }
      ]);

      // Charlie: cooling member silent for 7 weeks across 3 channels
      playerActivity.recordPlayed(charlieLid, nowMs - 8 * MS_WEEK, GROUP_SMALL);
      playerActivity.recordPlayed(charlieLid, nowMs - 7 * MS_WEEK, GROUP_SMALL);
      playerActivity.recordVoted(charlieLid, nowMs - 7.5 * MS_WEEK, GROUP_SMALL);
      playerActivity.recordMessaged(charlieLid, nowMs - 7 * MS_WEEK, GROUP_SMALL);

      const charlieRes = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_SMALL,
        rawArgs: 'Charlie Barfield',
        now: nowMs
      });

      assert.equal(charlieRes.mode, 'player');
      assert.ok(isPngBuffer(charlieRes.image));
      assert.ok(charlieRes.svg.includes('3-SWIMLANE WEEKLY ENGAGEMENT'));
      assert.ok(charlieRes.svg.includes('PLAYED (MATCHES)'));
      assert.ok(charlieRes.svg.includes('POLL VOTES'));
      assert.ok(charlieRes.svg.includes('CHAT MESSAGES'));
      assert.ok(charlieRes.svg.includes('50% COOLING'));
      assert.ok(charlieRes.svg.includes('12-WEEK INACTIVITY RUNWAY'));
      assert.ok(charlieRes.svg.includes('LAST PLAYED'));

      // Alice: future match booked (+2d)
      playerActivity.recordPlayed(aliceLid, nowMs + 2 * MS_DAY, GROUP_SMALL);
      playerActivity.recordVoted(aliceLid, nowMs - 2 * MS_DAY, GROUP_SMALL);
      playerActivity.recordMessaged(aliceLid, nowMs - 3 * 3600 * 1000, GROUP_SMALL);

      const aliceRes = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_SMALL,
        rawArgs: 'Alice',
        now: nowMs
      });

      assert.equal(aliceRes.mode, 'player');
      assert.ok(isPngBuffer(aliceRes.image));
      assert.ok(aliceRes.svg.includes('NEXT MATCH'));
      assert.ok(aliceRes.svg.includes('In 2 days'));
      assert.ok(aliceRes.svg.includes('PLAYER ACTIVITY • ACTIVE'));
    });

    it('returns existing text report with --text and error text for unknown players', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Silicon Valley Hitters', inactivityPeriod: 12 });
      playerActivity.recordPlayed('Alice', nowMs - 2 * MS_DAY, GROUP_SMALL);

      const textRes = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_SMALL,
        rawArgs: 'Alice --text',
        now: nowMs
      });
      assert.equal(textRes.mode, 'text');
      assert.ok(textRes.text.includes('📊 *Activity for Alice:*'));
      assert.ok(textRes.text.includes('Last Played:'));

      const missingRes = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_SMALL,
        rawArgs: 'GhostPlayer',
        now: nowMs
      });
      assert.ok(missingRes.error);
      assert.ok(missingRes.text.includes('No activity on record for "GhostPlayer"'));
    });
  });

  describe('Small Group Option 1: Multi-Channel Recency Timeline', () => {
    it('renders Cleveland dot timeline for small rosters across all inactivity thresholds', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Bot-testing', inactivityPeriod: 12 });

      const p1 = '2001@lid';
      const p2 = '2002@lid';
      const p3 = '2003@lid';
      const p4 = '2004@lid';
      namesStore.setName(p1, 'Alice Active', [], '15552001@s.whatsapp.net');
      namesStore.setName(p2, 'Bob Cooling', [], '15552002@s.whatsapp.net');
      namesStore.setName(p3, 'Charlie AtRisk', [], '15552003@s.whatsapp.net');
      namesStore.setName(p4, 'Dan Inactive', [], '15552004@s.whatsapp.net');
      namesStore.setGroupMembers(GROUP_SMALL, [
        { lid: p1, name: 'Alice Active' },
        { lid: p2, name: 'Bob Cooling' },
        { lid: p3, name: 'Charlie AtRisk' },
        { lid: p4, name: 'Dan Inactive' }
      ]);

      playerActivity.recordPlayed(p1, nowMs - 1 * MS_DAY, GROUP_SMALL);
      playerActivity.recordVoted(p1, nowMs - 2 * MS_DAY, GROUP_SMALL);
      playerActivity.recordMessaged(p1, nowMs - 12 * 3600 * 1000, GROUP_SMALL);

      playerActivity.recordPlayed(p2, nowMs - 8 * MS_WEEK, GROUP_SMALL);
      playerActivity.recordMessaged(p2, nowMs - 6.5 * MS_WEEK, GROUP_SMALL);

      playerActivity.recordVoted(p3, nowMs - 10 * MS_WEEK, GROUP_SMALL);
      playerActivity.recordMessaged(p3, nowMs - 9.5 * MS_WEEK, GROUP_SMALL);

      playerActivity.recordMessaged(p4, nowMs - 13 * MS_WEEK, GROUP_SMALL);

      const res = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_SMALL,
        rawArgs: '',
        now: nowMs
      });

      assert.equal(res.mode, 'group_timeline');
      assert.ok(isPngBuffer(res.image));
      assert.ok(res.svg.includes('Multi-Channel Recency Timeline'));
      assert.ok(res.svg.includes('12w (100%)'));
      assert.ok(res.svg.includes('9w (75%)'));
      assert.ok(res.svg.includes('6w (50%)'));
      assert.ok(res.svg.includes('Alice Active'));
      assert.ok(res.svg.includes('Dan Inactive'));
      assert.equal(res.data.counts.active, 1);
      assert.equal(res.data.counts.cooling, 1);
      assert.equal(res.data.counts.atrisk, 1);
      assert.equal(res.data.counts.inactive, 1);
    });
  });

  describe('Large Group (105 Members) Health Overview + Drill-Downs + Pagination', () => {
    it('uses 1-Page Club Health & Spotlight by default, caps avatars, and supports drill-downs & 48/page --all', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_LARGE, { name: 'Bay Area Tennis Club', inactivityPeriod: 12 });

      const groupMembers = [];
      for (let i = 1; i <= 105; i++) {
        const lid = `9900${String(i).padStart(3, '0')}@lid`;
        const pn = `1555900${String(i).padStart(4, '0')}@s.whatsapp.net`;
        const name = `Member ${String(i).padStart(3, '0')}`;
        namesStore.setName(lid, name, [], pn);
        groupMembers.push({ lid, id: pn, name });
      }
      namesStore.setGroupMembers(GROUP_LARGE, groupMembers);

      // Populate 105 members across the 4 buckets:
      // 1..60 Active (<6w), 61..80 Cooling (6-9w), 81..92 AtRisk (9-12w), 93..100 Inactive (12w+), 101..105 Never active
      for (let i = 1; i <= 60; i++) {
        const lid = `9900${String(i).padStart(3, '0')}@lid`;
        playerActivity.recordPlayed(lid, nowMs - ((i % 25) + 1) * MS_DAY, GROUP_LARGE);
        playerActivity.recordVoted(lid, nowMs - ((i % 14) + 1) * MS_DAY, GROUP_LARGE);
        playerActivity.recordMessaged(lid, nowMs - ((i % 10) + 1) * MS_DAY, GROUP_LARGE);
      }
      for (let i = 61; i <= 80; i++) {
        const lid = `9900${String(i).padStart(3, '0')}@lid`;
        playerActivity.recordMessaged(lid, nowMs - (6.2 + ((i - 61) % 2) * 1.1) * MS_WEEK, GROUP_LARGE);
      }
      for (let i = 81; i <= 92; i++) {
        const lid = `9900${String(i).padStart(3, '0')}@lid`;
        playerActivity.recordVoted(lid, nowMs - (9.3 + ((i - 81) % 2) * 1.4) * MS_WEEK, GROUP_LARGE);
      }
      for (let i = 93; i <= 100; i++) {
        const lid = `9900${String(i).padStart(3, '0')}@lid`;
        playerActivity.recordMessaged(lid, nowMs - (12.4 + (i - 93) * 0.4) * MS_WEEK, GROUP_LARGE);
      }

      let avatarLookupCount = 0;
      const lookedUpJids = new Set();
      const mockSock = {
        profilePictureUrl: async (jid) => {
          avatarLookupCount += 1;
          lookedUpJids.add(jid);
          return null;
        }
      };

      // 1. Default 100+ Club Health & Spotlight
      const healthRes = await playerActivityCard.handleActivityCommand({
        sock: mockSock,
        chatId: GROUP_LARGE,
        rawArgs: '',
        now: nowMs
      });

      assert.equal(healthRes.mode, 'group_health');
      assert.ok(isPngBuffer(healthRes.image));
      assert.ok(lookedUpJids.size <= 16, `expected <=16 distinct JIDs looked up, got ${lookedUpJids.size}`);
      assert.ok(avatarLookupCount <= 32, `expected <=32 total avatar calls, got ${avatarLookupCount}`);
      assert.ok(healthRes.svg.includes('Club Activity Health &amp; Spotlight'));
      assert.ok(healthRes.svg.includes('ROSTER RECENCY DISTRIBUTION'));
      assert.ok(healthRes.svg.includes('WEEKLY ACTIVE MEMBERS'));
      assert.ok(healthRes.svg.includes('MOST ACTIVE SPOTLIGHT (TOP 8)'));
      assert.ok(healthRes.svg.includes('AT RISK &amp; COOLING SPOTLIGHT'));
      assert.equal(healthRes.data.totalCount, 105);
      assert.equal(healthRes.data.counts.active, 60);
      assert.equal(healthRes.data.counts.cooling, 20);
      assert.equal(healthRes.data.counts.atrisk, 12);
      assert.equal(healthRes.data.counts.inactive, 13);
      assert.equal(healthRes.data.counts.neverActive, 5);

      // 2. Drill-down: `atrisk` (12 members -> 1 Recency Timeline PNG)
      const atriskRes = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_LARGE,
        rawArgs: 'atrisk',
        now: nowMs
      });
      assert.equal(atriskRes.mode, 'group_filtered');
      assert.equal(atriskRes.filter, 'atrisk');
      assert.ok(isPngBuffer(atriskRes.image));
      assert.ok(atriskRes.svg.includes('75% At Risk Members'));
      assert.ok(atriskRes.svg.includes('Member 081'));
      assert.ok(!atriskRes.svg.includes('Member 001'));

      // 3. Drill-down: `active` (60 members -> paginated 22/page timeline = 3 images)
      const activeRes = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_LARGE,
        rawArgs: 'active',
        now: nowMs
      });
      assert.equal(activeRes.mode, 'group_filtered');
      assert.ok(Array.isArray(activeRes.images));
      assert.equal(activeRes.images.length, 3); // 22 + 22 + 16
      assert.ok(activeRes.images.every(isPngBuffer));

      // Single-page drill-down (`!activity active page=2`)
      const activeP2 = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_LARGE,
        rawArgs: 'active page=2',
        now: nowMs
      });
      assert.ok(isPngBuffer(activeP2.image));
      assert.ok(activeP2.svg.includes('Page 2/3'));

      // 4. Full roster `--all` (105 members -> 3 pages @ 48/page, 0 avatar lookups!)
      avatarLookupCount = 0;
      const allRes = await playerActivityCard.handleActivityCommand({
        sock: mockSock,
        chatId: GROUP_LARGE,
        rawArgs: '--all',
        now: nowMs
      });
      assert.equal(avatarLookupCount, 0);
      assert.equal(allRes.mode, 'group_all_grid');
      assert.ok(Array.isArray(allRes.images));
      assert.equal(allRes.images.length, 3); // 48 + 48 + 9
      assert.ok(allRes.images.every(isPngBuffer));
      assert.ok(allRes.svgs[0].includes('Full Club Activity Roster'));
      assert.ok(allRes.svgs[0].includes('PAGE 1/3'));
      assert.ok(allRes.svgs[2].includes('PAGE 3/3'));

      // 5. Filtered `--text`
      const atRiskText = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_LARGE,
        rawArgs: 'atrisk --text',
        now: nowMs
      });
      assert.equal(atRiskText.mode, 'text');
      assert.ok(atRiskText.text.includes('75% At Risk Members'));
      assert.ok(atRiskText.text.includes('Member 081'));
      assert.ok(!atRiskText.text.includes('Member 001'));
    });
  });

  describe('Command Router, DM --group=, Trend --text, Claude Tools & Help', () => {
    it('routes !activity, !latestactivity, !inactive with drill-downs, DM --group, and --text', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Alpha Courts', inactivityPeriod: 8 });
      const aliceLid = '3301@lid';
      const bobLid = '3302@lid';
      namesStore.setName(aliceLid, 'Alice', [], '15553301@s.whatsapp.net');
      namesStore.setName(bobLid, 'Bob', [], '15553302@s.whatsapp.net');
      namesStore.setGroupMembers(GROUP_SMALL, [
        { lid: aliceLid, name: 'Alice' },
        { lid: bobLid, name: 'Bob' }
      ]);
      playerActivity.recordPlayed(aliceLid, nowMs - 2 * MS_DAY, GROUP_SMALL);
      playerActivity.recordMessaged(bobLid, nowMs - 7 * MS_WEEK, GROUP_SMALL); // 87.5% -> atrisk (6-8w)

      const aliceMsg = { key: { remoteJid: GROUP_SMALL, participant: aliceLid } };
      const ctx = { activePolls: new Map() };

      const imgRes = await routeCommand(null, '!activity', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.ok(isPngBuffer(imgRes?.image));

      const riskRes = await routeCommand(null, '!activity atrisk', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.ok(isPngBuffer(riskRes?.image));

      const textRes = await routeCommand(null, '!activity --text', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.equal(typeof textRes, 'string');
      assert.ok(textRes.includes('Player Activity Log'));

      const latestTextRes = await routeCommand(null, '!latestactivity Alice --text', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.equal(typeof latestTextRes, 'string');
      assert.ok(latestTextRes.includes('Latest Activity for Alice'));

      const inactiveTextRes = await routeCommand(null, '!inactive 30d -t', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.equal(typeof inactiveTextRes, 'string');
      assert.ok(inactiveTextRes.includes('Inactive Players'));

      // DM with --group="Alpha Courts"
      const dmMsg = { key: { remoteJid: DM_CHAT, participant: aliceLid } };
      const dmImg = await routeCommand(null, '!activity Alice --group="Alpha Courts"', DM_CHAT, 'Alice', dmMsg, ctx);
      assert.ok(isPngBuffer(dmImg?.image));

      // Trend commands also support --text cleanly
      stats.recordMatch(['Alice'], ['Bob'], '6-4 6-3', {
        chatId: GROUP_SMALL,
        timestamp: nowMs - 1 * MS_DAY
      });
      const dailyTxt = await routeCommand(null, '!dailytrend Alice --text', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.equal(typeof dailyTxt, 'string');
      assert.ok(dailyTxt.includes('Alice'));
      const monthlyTxt = await routeCommand(null, '!monthlytrend Alice -t', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.equal(typeof monthlyTxt, 'string');
      assert.ok(monthlyTxt.includes('Alice'));
    });

    it('executes get_player_activity tool sending PNG by default and plain text when textOnly=true', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Alpha Courts', inactivityPeriod: 12 });
      playerActivity.recordPlayed('Alice', nowMs - 2 * MS_DAY, GROUP_SMALL);

      const sentPayloads = [];
      const mockSock = {
        sendMessage: async (jid, payload) => {
          sentPayloads.push({ jid, payload });
          return { key: { id: `m_${sentPayloads.length}` } };
        }
      };

      const msg = { key: { remoteJid: GROUP_SMALL, participant: 'alice@lid' } };
      const ctx = { activePolls: new Map(), messageStore: new Map(), msg };

      const imgToolOut = await executeTool(
        mockSock,
        GROUP_SMALL,
        'Alice',
        { name: 'get_player_activity', input: { player: 'Alice' } },
        msg,
        ctx
      );
      assert.equal(sentPayloads.length, 1);
      assert.ok(isPngBuffer(sentPayloads[0].payload.image));
      assert.ok(imgToolOut.includes('Activity infographic sent to the chat'));

      const textToolOut = await executeTool(
        mockSock,
        GROUP_SMALL,
        'Alice',
        { name: 'get_player_activity', input: { player: 'Alice', textOnly: true } },
        msg,
        ctx
      );
      assert.equal(sentPayloads.length, 1); // No new image sent
      assert.ok(textToolOut.includes('📊 *Activity for Alice:*'));
    });

    it('documents drill-downs, 100+ mode, and --text in overview & !help activity', () => {
      const overview = helpText(null, { isDM: false, isAdmin: false });
      assert.match(overview, /!activity \[player\|active\|cooling\|atrisk\|inactive\|--all\] \[--text\]/);

      const topicGroup = helpText('activity', { isDM: false, isAdmin: false });
      assert.match(topicGroup, /3-Swimlane Weekly Activity Matrix/);
      assert.match(topicGroup, /atrisk/);
      assert.match(topicGroup, /--text/);
      assert.ok(!topicGroup.includes('--group='));

      const topicDm = helpText('activity', { isDM: true, isAdmin: false });
      assert.ok(topicDm.includes('--group='));
    });
  });

  describe('Score Report Played Activity & Backfill', () => {
    it('treats winners and losers in !score, freeform scores, report_score tool, and !editscore as played', async () => {
      const nowMs = Date.now();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Score Activity Club', inactivityPeriod: 12 });

      const aliceLid = '4101@lid';
      const bobLid = '4102@lid';
      const charlieLid = '4103@lid';
      const danLid = '4104@lid';
      const eveLid = '4105@lid';
      const alicePn = '15554101@s.whatsapp.net';
      const bobPn = '15554102@s.whatsapp.net';
      const charliePn = '15554103@s.whatsapp.net';
      const danPn = '15554104@s.whatsapp.net';
      const evePn = '15554105@s.whatsapp.net';

      namesStore.setName(aliceLid, 'Alice', [], alicePn);
      namesStore.setName(bobLid, 'Bob', [], bobPn);
      namesStore.setName(charlieLid, 'Charlie', [], charliePn);
      namesStore.setName(danLid, 'Dan', [], danPn);
      namesStore.setName(eveLid, 'Eve', [], evePn);
      namesStore.setGroupMembers(GROUP_SMALL, [
        { lid: aliceLid, id: alicePn, name: 'Alice' },
        { lid: bobLid, id: bobPn, name: 'Bob' },
        { lid: charlieLid, id: charliePn, name: 'Charlie' },
        { lid: danLid, id: danPn, name: 'Dan' },
        { lid: eveLid, id: evePn, name: 'Eve' }
      ]);

      // Bob was previously inactive (messaged 13w ago); Charlie had never played/messaged at all.
      playerActivity.recordMessaged(bobLid, nowMs - 13 * MS_WEEK, GROUP_SMALL);
      const bobStoreEntry = playerActivity.load(GROUP_SMALL)[bobLid];
      bobStoreEntry.status = 'inactive';
      bobStoreEntry.warnings = { halfwaySent: true, threeQuarterSent: true, inactiveSent: true };

      const aliceMsg = { key: { remoteJid: GROUP_SMALL, participant: aliceLid } };
      const ctx = { activePolls: new Map(), messageStore: new Map(), msg: aliceMsg };
      const adminSock = {
        groupMetadata: async () => ({
          participants: [
            { id: alicePn, lid: aliceLid, admin: 'admin' },
            { id: bobPn, lid: bobLid },
            { id: charliePn, lid: charlieLid },
            { id: danPn, lid: danLid },
            { id: evePn, lid: eveLid }
          ]
        })
      };

      // 1. !score marks both winners and losers as played (and reactivates Bob)
      const scoreReply = await routeCommand(adminSock, '!score Alice & Bob vs Charlie & Dan 6-4 6-3', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.ok(scoreReply.includes('Recorded: Alice & Bob vs Charlie & Dan'));

      for (const lid of [aliceLid, bobLid, charlieLid, danLid]) {
        const act = playerActivity.getPlayerActivity(lid, GROUP_SMALL);
        assert.ok(act?.played, `expected played timestamp for ${lid}`);
        assert.equal(act.latestType, 'played');
        assert.equal(act.status, 'active');
        assert.equal(act.warnings?.inactiveSent, false);
      }

      // Inactive check: Eve never played, while Bob/Charlie/Dan are active from the score report
      const inactiveRes = playerActivity.getInactivePlayers({ groupJid: GROUP_SMALL, period: '30d' });
      const inactiveNames = inactiveRes.inactivePlayers.map((p) => p.name);
      assert.deepEqual(inactiveNames, ['Eve']);

      // Single-player !activity card reflects the score-report match under PLAYED (MATCHES)
      const charlieCard = await playerActivityCard.handleActivityCommand({
        chatId: GROUP_SMALL,
        rawArgs: 'Charlie'
      });
      assert.equal(charlieCard.mode, 'player');
      assert.ok(isPngBuffer(charlieCard.image));
      assert.ok(charlieCard.svg.includes('PLAYED (MATCHES)'));
      assert.ok(charlieCard.svg.includes('PLAYER ACTIVITY • ACTIVE'));

      // 2. !editscore replacing Dan with Eve marks Eve as played
      const editReply = await routeCommand(adminSock, '!editscore #1 Alice & Bob vs Charlie & Eve 6-4 6-3', GROUP_SMALL, 'Alice', aliceMsg, ctx);
      assert.ok(editReply.includes('Updated match score'));
      const eveAct = playerActivity.getPlayerActivity(eveLid, GROUP_SMALL);
      assert.ok(eveAct?.played);
      assert.equal(eveAct.latestType, 'played');

      // 3. Freeform score report records played for participants
      const playerCommands = require('../lib/commands/player');
      playerActivity.reset(GROUP_SMALL);
      const freeformReply = playerCommands.handleFreeformScore(
        ['Alice & Bob beat Charlie & Dan 6-2 6-4'],
        GROUP_SMALL,
        'Alice',
        new Map(),
        null,
        { senderJid: aliceLid }
      );
      assert.ok(freeformReply && freeformReply.includes('Recorded:'));
      assert.ok(playerActivity.getPlayerActivity(aliceLid, GROUP_SMALL)?.played);
      assert.ok(playerActivity.getPlayerActivity(bobLid, GROUP_SMALL)?.played);
      assert.ok(playerActivity.getPlayerActivity(charlieLid, GROUP_SMALL)?.played);
      assert.ok(playerActivity.getPlayerActivity(danLid, GROUP_SMALL)?.played);

      // 4. report_score tool records played for participants
      playerActivity.reset(GROUP_SMALL);
      const toolReply = await executeTool(
        null,
        GROUP_SMALL,
        'Alice',
        {
          name: 'report_score',
          input: { side1: ['Bob'], side2: ['Eve'], score: '6-3 7-5' }
        },
        aliceMsg,
        ctx
      );
      assert.ok(toolReply.includes('Recorded: Bob vs Eve'));
      assert.ok(playerActivity.getPlayerActivity(bobLid, GROUP_SMALL)?.played);
      assert.ok(playerActivity.getPlayerActivity(eveLid, GROUP_SMALL)?.played);
    });

    it('idempotently backfills retained score reports via syncRecordedScoresToActivity and ignores DM scores', () => {
      const baseNow = Date.now();
      const olderIso = new Date(baseNow - 20 * MS_DAY).toISOString();
      const newerIso = new Date(baseNow - 3 * MS_DAY).toISOString();
      groupsConfig.addGroup(GROUP_SMALL, { name: 'Score Backfill Club', inactivityPeriod: 12 });

      const p1 = '4201@lid';
      const p2 = '4202@lid';
      namesStore.setName(p1, 'Frank', [], '15554201@s.whatsapp.net');
      namesStore.setName(p2, 'Grace', [], '15554202@s.whatsapp.net');
      namesStore.setGroupMembers(GROUP_SMALL, [
        { lid: p1, name: 'Frank' },
        { lid: p2, name: 'Grace' }
      ]);

      // Simulate historical retained matches saved before activity tracking was hooked
      stats.recordMatch(['Frank'], ['Grace'], '6-4 6-4', {
        chatId: GROUP_SMALL,
        date: olderIso,
        skipActivityRecording: true
      });
      stats.recordMatch(['Grace'], ['Frank'], '7-5 6-2', {
        chatId: GROUP_SMALL,
        date: newerIso,
        skipActivityRecording: true
      });
      // Simulate a DM score that must be skipped during activity sync
      stats.recordMatch(['DmWinner'], ['DmLoser'], '6-0 6-0', {
        chatId: DM_CHAT,
        date: newerIso,
        skipActivityRecording: true
      });

      assert.equal(playerActivity.getPlayerActivity(p1, GROUP_SMALL)?.played, null);
      assert.equal(playerActivity.getPlayerActivity(p2, GROUP_SMALL)?.played, null);

      const firstSync = playerActivity.syncRecordedScoresToActivity(GROUP_SMALL);
      assert.equal(firstSync.matchesChecked, 2);
      assert.ok(firstSync.updatedPlayers >= 2);

      const frankAct = playerActivity.getPlayerActivity(p1, GROUP_SMALL);
      const graceAct = playerActivity.getPlayerActivity(p2, GROUP_SMALL);
      assert.equal(frankAct.played, newerIso);
      assert.equal(graceAct.played, newerIso);

      const weekKey = playerActivity.getWeekKey(newerIso);
      assert.equal(frankAct.weekly[weekKey].lineups, 1);
      assert.equal(graceAct.weekly[weekKey].lineups, 1);

      // Running sync again does not duplicate weekly counts or rewrite unchanged records
      const secondSync = playerActivity.syncRecordedScoresToActivity(GROUP_SMALL);
      assert.equal(secondSync.updatedPlayers, 0);
      assert.equal(playerActivity.getPlayerActivity(p1, GROUP_SMALL).weekly[weekKey].lineups, 1);

      const dmSync = playerActivity.syncRecordedScoresToActivity(DM_CHAT);
      assert.equal(dmSync.updatedPlayers, 0);
      assert.equal(playerActivity.getLatestActivity('DmWinner', DM_CHAT), null);
      assert.equal(Object.keys(playerActivity.load(DM_CHAT)).length, 0);
    });
  });
});
