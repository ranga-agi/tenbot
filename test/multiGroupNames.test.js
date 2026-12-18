const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const namesStore = require('../lib/names');
const ratings = require('../lib/ratings');
const playerActivity = require('../lib/playerActivity');
const groupsConfig = require('../lib/groupsConfig');
const groupSync = require('../lib/groupSync');
const tennisRecord = require('../lib/ratingProviders/tennisRecord');
const tennisDesk = require('../lib/ratingProviders/tennisDesk');
const ratingPacer = require('../lib/ratingProviders/ratingPacer');
const stats = require('../lib/stats');
const { getGroupMetadataCache } = require('../lib/commands/groupCommands');
const {
  handlePlayerCommand,
  executePlayerTool,
  knownPlayers,
  handleScoreCommand,
  handleReportScore,
  handleFreeformScore
} = require('../lib/commands/player');
const { matchScvccPlayerToGroupMember } = require('../lib/commands/poll/courts');
const { isSamePlayerName } = require('../lib/commands/lineupCommands');

describe('Multi-group names isolation and persisted group metadata', () => {
  const originalFetch = tennisRecord.fetchTennisRecordRating;
  const originalDeskFetch = tennisDesk.fetchTennisDeskRating;
  const group1Jid = '120363111111111111@g.us';
  const group1Name = 'Tennis Group One';
  const group2Jid = '120363222222222222@g.us';
  const group2Name = 'Tennis Group Two';

  let snapshotNames = null;
  let snapshotRatings = null;
  let snapshotPlayerActivity = null;
  let snapshotGroupsConfig = null;
  const snapshotGroupNamesFiles = new Map();
  let hadNamesGroupsDir = false;
  const snapshotActivityFiles = new Map();
  let hadActivityDir = false;
  const namesFile = path.resolve(__dirname, '../data/names.json');
  const namesGroupsDir = namesStore.NAMES_GROUPS_DIR;
  const ratingsFile = path.resolve(__dirname, '../data/ratings.json');
  const activityFile = path.resolve(__dirname, '../data/player-activity.json');
  const activityDir = playerActivity.ACTIVITY_DIR;
  const groupsConfigFile = path.resolve(__dirname, '../config/groups.json');

  before(() => {
    if (fs.existsSync(namesFile)) snapshotNames = fs.readFileSync(namesFile, 'utf8');
    if (fs.existsSync(namesGroupsDir)) {
      hadNamesGroupsDir = true;
      for (const file of fs.readdirSync(namesGroupsDir)) {
        if (file.endsWith('.json')) {
          snapshotGroupNamesFiles.set(file, fs.readFileSync(path.join(namesGroupsDir, file), 'utf8'));
        }
      }
    }
    if (fs.existsSync(ratingsFile)) snapshotRatings = fs.readFileSync(ratingsFile, 'utf8');
    if (fs.existsSync(activityFile)) snapshotPlayerActivity = fs.readFileSync(activityFile, 'utf8');
    if (fs.existsSync(activityDir)) {
      hadActivityDir = true;
      for (const file of fs.readdirSync(activityDir)) {
        if (file.endsWith('.json')) {
          snapshotActivityFiles.set(file, fs.readFileSync(path.join(activityDir, file), 'utf8'));
        }
      }
    }
    if (fs.existsSync(groupsConfigFile)) snapshotGroupsConfig = fs.readFileSync(groupsConfigFile, 'utf8');
  });

  beforeEach(() => {
    getGroupMetadataCache().clear();
    const namesData = namesStore.load();
    for (const k of Object.keys(namesData)) delete namesData[k];
    namesStore.save();

    const ratingsData = ratings.load();
    ratingsData.players = {};
    ratings.save();

    playerActivity.reset();
    namesStore.getAllGroupMemberships().clear();

    tennisDesk.fetchTennisDeskRating = async (name) => ({
      success: true,
      provider: 'thetennisdesk',
      rating: 3.5,
      profileUrl: `https://thetennisdesk.com/p/${encodeURIComponent(name)}`,
      location: 'San Jose (South Bay)',
      tennisRecord: true
    });
    tennisRecord.fetchTennisRecordRating = async (name) => ({
      rating: 3.5,
      profileUrl: `https://www.tennisrecord.com/adult/profile.aspx?playername=${encodeURIComponent(name)}`,
      location: 'San Jose, CA',
      tennisRecord: true
    });
  });

  after(() => {
    tennisRecord.fetchTennisRecordRating = originalFetch;
    tennisDesk.fetchTennisDeskRating = originalDeskFetch;
    ratingPacer.resetState();

    if (snapshotNames !== null) {
      try { namesStore.save(JSON.parse(snapshotNames)); } catch (_) { fs.writeFileSync(namesFile, snapshotNames, 'utf8'); }
    }
    if (hadNamesGroupsDir) {
      if (!fs.existsSync(namesGroupsDir)) fs.mkdirSync(namesGroupsDir, { recursive: true });
      for (const [file, content] of snapshotGroupNamesFiles.entries()) {
        fs.writeFileSync(path.join(namesGroupsDir, file), content, 'utf8');
      }
      namesStore.reload();
    }
    if (snapshotRatings !== null) {
      try { ratings.save(JSON.parse(snapshotRatings)); } catch (_) { fs.writeFileSync(ratingsFile, snapshotRatings, 'utf8'); }
    }
    if (snapshotPlayerActivity !== null) {
      try { playerActivity.save(JSON.parse(snapshotPlayerActivity)); } catch (_) { fs.writeFileSync(activityFile, snapshotPlayerActivity, 'utf8'); }
    }
    if (hadActivityDir) {
      if (!fs.existsSync(activityDir)) fs.mkdirSync(activityDir, { recursive: true });
      for (const file of fs.readdirSync(activityDir)) {
        if (!snapshotActivityFiles.has(file)) {
          try { fs.unlinkSync(path.join(activityDir, file)); } catch (_) {}
        }
      }
      for (const [file, content] of snapshotActivityFiles.entries()) {
        fs.writeFileSync(path.join(activityDir, file), content, 'utf8');
      }
      playerActivity.reload();
    } else if (fs.existsSync(activityDir)) {
      fs.rmSync(activityDir, { recursive: true, force: true });
    }
    if (snapshotGroupsConfig !== null) {
      fs.writeFileSync(groupsConfigFile, snapshotGroupsConfig, 'utf8');
      groupsConfig.reloadConfig();
    }
    namesStore.getAllGroupMemberships().clear();
    getGroupMetadataCache().clear();
  });

  it('persists per-group rosters in data/names/<group>.json and cleans up on group removal', async () => {
    groupsConfig.addGroup(group1Jid, { name: group1Name });
    groupsConfig.addGroup(group2Jid, { name: group2Name });

    const mockSock = {
      groupFetchAllParticipating: async () => ({
        [group1Jid]: {
          id: group1Jid,
          subject: group1Name,
          participants: [
            { id: '14155550001@s.whatsapp.net', lid: 'shared@lid', name: 'Shared Sam' },
            { id: '14155550002@s.whatsapp.net', lid: 'g1only@lid', name: 'G1 Only' }
          ]
        },
        [group2Jid]: {
          id: group2Jid,
          subject: group2Name,
          participants: [
            { id: '14155550001@s.whatsapp.net', lid: 'shared@lid', name: 'Shared Sam' },
            { id: '14155550003@s.whatsapp.net', lid: 'g2only@lid', name: 'G2 Only' }
          ]
        }
      }),
      groupMetadata: async (jid) => {
        if (jid === group1Jid) {
          return {
            id: group1Jid,
            subject: group1Name,
            participants: [
              { id: '14155550001@s.whatsapp.net', lid: 'shared@lid', name: 'Shared Sam' },
              { id: '14155550002@s.whatsapp.net', lid: 'g1only@lid', name: 'G1 Only' }
            ]
          };
        }
        if (jid === group2Jid) {
          return {
            id: group2Jid,
            subject: group2Name,
            participants: [
              { id: '14155550001@s.whatsapp.net', lid: 'shared@lid', name: 'Shared Sam' },
              { id: '14155550003@s.whatsapp.net', lid: 'g2only@lid', name: 'G2 Only' }
            ]
          };
        }
        return null;
      }
    };

    await groupSync.syncGroupMembership(mockSock);

    assert.deepEqual(namesStore.getGroupsForPlayer('shared@lid').sort(), [group1Jid, group2Jid].sort());
    // Global names.json should store groups list as array of group JIDs
    assert.deepEqual([...namesStore.load()['shared@lid'].groups].sort(), [group1Jid, group2Jid].sort());
    assert.deepEqual(namesStore.load()['g1only@lid'].groups, [group1Jid]);
    assert.deepEqual(namesStore.load()['g2only@lid'].groups, [group2Jid]);
    const diskNamesBeforeRemoval = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    assert.deepEqual([...diskNamesBeforeRemoval['shared@lid'].groups].sort(), [group1Jid, group2Jid].sort());
    assert.deepEqual(diskNamesBeforeRemoval['g1only@lid'].groups, [group1Jid]);
    assert.deepEqual(diskNamesBeforeRemoval['g2only@lid'].groups, [group2Jid]);

    // Per-group files store membership with compact {} when no group aliases exist
    const g1File = namesStore.getGroupFilePath(group1Jid);
    const g2File = namesStore.getGroupFilePath(group2Jid);
    assert.equal(fs.existsSync(g1File), true);
    assert.equal(fs.existsSync(g2File), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(g1File, 'utf8')), {
      'shared@lid': {},
      'g1only@lid': {}
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(g2File, 'utf8')), {
      'shared@lid': {},
      'g2only@lid': {}
    });

    // Remove group2 and re-sync -> g2only is pruned, shared keeps only group1, group2 file deleted
    groupsConfig.removeGroup(group2Jid);
    await groupSync.syncGroupMembership(mockSock);

    assert.equal(namesStore.load()['g2only@lid'], undefined);
    assert.equal(fs.existsSync(g2File), false);
    assert.equal(fs.existsSync(playerActivity.getGroupFilePath(group2Jid)), false);
    assert.equal(fs.existsSync(playerActivity.getGroupFilePath(group1Jid)), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(g1File, 'utf8')), {
      'shared@lid': {},
      'g1only@lid': {}
    });
    assert.deepEqual(namesStore.getGroupsForPlayer('shared@lid'), [group1Jid]);
    assert.deepEqual(namesStore.load()['shared@lid'].groups, [group1Jid]);
    const diskNamesAfterRemoval = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    assert.deepEqual(diskNamesAfterRemoval['shared@lid'].groups, [group1Jid]);
  });

  it('scopes !aliases, knownPlayers, SCVCC lookup, and stats canonicalization per group', async () => {
    groupsConfig.addGroup(group1Jid, { name: group1Name });
    groupsConfig.addGroup(group2Jid, { name: group2Name });

    // Two different people both named Alex in different groups
    namesStore.setName('alex1@lid', 'Alex', ['Al1'], '14155551001@s.whatsapp.net', 'Alex One');
    namesStore.setName('only1@lid', 'UniqueOne', ['U1'], '14155551002@s.whatsapp.net', 'Unique One');

    namesStore.setName('alex2@lid', 'Alex', ['Al2'], '14155552001@s.whatsapp.net', 'Alex Two');
    namesStore.setName('only2@lid', 'UniqueTwo', ['U2'], '14155552002@s.whatsapp.net', 'Unique Two');

    namesStore.setGroupMembers(group1Jid, [
      { id: '14155551001@s.whatsapp.net', lid: 'alex1@lid', name: 'Alex' },
      { id: '14155551002@s.whatsapp.net', lid: 'only1@lid', name: 'UniqueOne' }
    ]);
    namesStore.setGroupMembers(group2Jid, [
      { id: '14155552001@s.whatsapp.net', lid: 'alex2@lid', name: 'Alex' },
      { id: '14155552002@s.whatsapp.net', lid: 'only2@lid', name: 'UniqueTwo' }
    ]);

    const sock = { groupMetadata: async () => ({ participants: [] }) };

    // !aliases in Group 1 must not include Group 2 players
    const aliasesG1 = await handlePlayerCommand(sock, '!aliases', group1Jid, 'Alex', 'alex1@lid');
    assert.match(aliasesG1, /UniqueOne/);
    assert.match(aliasesG1, /Al1/);
    assert.doesNotMatch(aliasesG1, /UniqueTwo/);
    assert.doesNotMatch(aliasesG1, /Al2/);

    // !aliases in Group 2 must not include Group 1 players
    const aliasesG2 = await handlePlayerCommand(sock, '!aliases', group2Jid, 'Alex', 'alex2@lid');
    assert.match(aliasesG2, /UniqueTwo/);
    assert.match(aliasesG2, /Al2/);
    assert.doesNotMatch(aliasesG2, /UniqueOne/);
    assert.doesNotMatch(aliasesG2, /Al1/);

    // !aliases --group="<group2Name>" from DM scopes to Group 2
    const aliasesDmG2 = await handlePlayerCommand(sock, `!aliases --group="${group2Name}"`, '14155552001@s.whatsapp.net', 'Alex', 'alex2@lid');
    assert.match(aliasesDmG2, /UniqueTwo/);
    assert.doesNotMatch(aliasesDmG2, /UniqueOne/);

    // knownPlayers(group1) only knows group1 aliases
    const kp1 = knownPlayers(group1Jid);
    assert.equal(kp1.get('al1'), 'Alex');
    assert.equal(kp1.has('al2'), false);
    assert.equal(kp1.has('uniquetwo'), false);

    // SCVCC match scoped to group
    const scvcc1 = matchScvccPlayerToGroupMember('Alex One', group1Jid);
    assert.equal(scvcc1?.id, 'alex1@lid');
    assert.equal(matchScvccPlayerToGroupMember('Alex One', group2Jid), null);

    // stats.resolveCanonicalName scoped to group
    assert.equal(stats.resolveCanonicalName('U1', group1Jid), 'UniqueOne');
    assert.equal(stats.resolveCanonicalName('U2', group1Jid), 'U2'); // not in group1

    // isSamePlayerName scoped to group
    assert.equal(isSamePlayerName('Alex', 'Al1', group1Jid), true);
    assert.equal(isSamePlayerName('Alex', 'Al2', group1Jid), false);
    assert.equal(isSamePlayerName('Alex', 'Al2', group2Jid), true);
  });

  it('scopes !setalias and !deletealias per group under data/names/<groupJid>.json and supports --global', async () => {
    groupsConfig.addGroup(group1Jid, { name: group1Name });
    groupsConfig.addGroup(group2Jid, { name: group2Name });

    namesStore.setName('p1@lid', 'Pramod', [], '14155553001@s.whatsapp.net', 'Pramod One');
    namesStore.setName('p2@lid', 'Patrick', [], '14155553002@s.whatsapp.net', 'Patrick Two');
    namesStore.setGroupMembers(group1Jid, [
      { id: '14155553001@s.whatsapp.net', lid: 'p1@lid', name: 'Pramod' }
    ]);
    namesStore.setGroupMembers(group2Jid, [
      { id: '14155553001@s.whatsapp.net', lid: 'p1@lid', name: 'Pramod' },
      { id: '14155553002@s.whatsapp.net', lid: 'p2@lid', name: 'Patrick' }
    ]);

    const adminSock = {
      groupMetadata: async (jid) => ({
        participants: [
          { id: '14155553001@s.whatsapp.net', lid: 'p1@lid', admin: 'admin' },
          { id: '14155553002@s.whatsapp.net', lid: 'p2@lid', admin: null }
        ]
      })
    };

    // In Group 1, Pramod sets alias "Coach" -> stored in data/names/<group1Jid>.json ONLY
    const addG1 = await handlePlayerCommand(adminSock, '!setalias Coach', group1Jid, 'Pramod', 'p1@lid');
    assert.match(addG1, /Added alias "Coach" for player "Pramod" \(this group only\)/);
    const p1Entry = namesStore.load()['p1@lid'];
    assert.deepEqual(p1Entry.aliases, []);
    assert.deepEqual([...p1Entry.groups].sort(), [group1Jid, group2Jid].sort());
    assert.deepEqual(namesStore.getGroupAliases('p1@lid', group1Jid), ['Coach']);
    const g1OnDisk = JSON.parse(fs.readFileSync(namesStore.getGroupFilePath(group1Jid), 'utf8'));
    assert.deepEqual(g1OnDisk['p1@lid'], { aliases: ['Coach'] });

    // In Group 2, Patrick also sets alias "Coach" -> stored in data/names/<group2Jid>.json for p2
    const addG2 = await handlePlayerCommand(adminSock, '!setalias Coach', group2Jid, 'Patrick', 'p2@lid');
    assert.match(addG2, /Added alias "Coach" for player "Patrick" \(this group only\)/);
    assert.deepEqual(namesStore.getGroupAliases('p2@lid', group2Jid), ['Coach']);

    // Lookup "Coach" resolves differently in Group 1 vs Group 2
    assert.equal(namesStore.findIdByNameOrAlias('Coach', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('Coach', group2Jid)?.id, 'p2@lid');

    // !aliases in Group 2 shows Patrick with Coach, and Pramod without Coach
    const listG2 = await handlePlayerCommand(adminSock, '!aliases', group2Jid, 'Pramod', 'p1@lid');
    assert.match(listG2, /Patrick \(aliases: Coach/);
    assert.doesNotMatch(listG2, /Pramod \(aliases: Coach/);

    // Pramod sets global alias "PK" with --global -> visible in BOTH groups
    const addGlobal = await handlePlayerCommand(adminSock, '!setalias --global PK', group1Jid, 'Pramod', 'p1@lid');
    assert.match(addGlobal, /Added alias "PK" for player "Pramod" \(global\)/);
    assert.deepEqual(namesStore.load()['p1@lid'].aliases, ['PK']);
    assert.equal(namesStore.findIdByNameOrAlias('PK', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('PK', group2Jid)?.id, 'p1@lid');

    // !deletealias Coach in Group 1 removes only Pramod's Group 1 alias (leaving compact {}), leaves Patrick's Group 2 alias intact
    const delG1 = await handlePlayerCommand(adminSock, '!deletealias Coach', group1Jid, 'Pramod', 'p1@lid');
    assert.match(delG1, /Removed alias "Coach" from player "Pramod"/);
    assert.deepEqual(namesStore.getGroupAliases('p1@lid', group1Jid), []);
    const g1AfterDel = JSON.parse(fs.readFileSync(namesStore.getGroupFilePath(group1Jid), 'utf8'));
    assert.deepEqual(g1AfterDel['p1@lid'], {});
    assert.equal(namesStore.findIdByNameOrAlias('Coach', group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Coach', group2Jid)?.id, 'p2@lid');

    // !deletealias --global PK removes global alias
    const delGlobal = await handlePlayerCommand(adminSock, '!deletealias --global PK', group2Jid, 'Pramod', 'p1@lid');
    assert.match(delGlobal, /Removed alias "PK" from player "Pramod" \(global\)/);
    assert.deepEqual(namesStore.load()['p1@lid'].aliases, []);
  });

  it('auto-migrates legacy inline groups (array and object formats) from names.json into data/names/<group>.json on reload', () => {
    const raw = {
      'legacy1@lid': {
        name: 'Legacy One',
        fullName: 'Legacy One',
        pn: '14155554001@s.whatsapp.net',
        aliases: ['L1'],
        groups: [group1Jid, group2Jid]
      },
      'legacy2@lid': {
        name: 'Legacy Two',
        fullName: 'Legacy Two',
        pn: '14155554002@s.whatsapp.net',
        aliases: [],
        groups: {
          [group1Jid]: { aliases: ['Leg2'] }
        }
      }
    };
    fs.writeFileSync(namesFile, JSON.stringify(raw, null, 2));
    namesStore.reload();

    // Legacy inline groups normalized to group JID arrays on names.json while migrating aliases to per-group files
    const migratedGlobal = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    assert.deepEqual([...migratedGlobal['legacy1@lid'].groups].sort(), [group1Jid, group2Jid].sort());
    assert.deepEqual(migratedGlobal['legacy2@lid'].groups, [group1Jid]);

    // Per-group files populated cleanly
    assert.deepEqual(JSON.parse(fs.readFileSync(namesStore.getGroupFilePath(group1Jid), 'utf8')), {
      'legacy1@lid': {},
      'legacy2@lid': { aliases: ['Leg2'] }
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(namesStore.getGroupFilePath(group2Jid), 'utf8')), {
      'legacy1@lid': {}
    });
    assert.deepEqual(namesStore.getGroupsForPlayer('legacy1@lid').sort(), [group1Jid, group2Jid].sort());
    assert.equal(namesStore.findIdByNameOrAlias('Leg2', group1Jid)?.id, 'legacy2@lid');
  });

  it('keeps entry.groups in names.json synced across add/remove/syncAllowedGroups/reload/migration', () => {
    // 1. Entries initialized with groups: []
    namesStore.setName('p10@lid', 'PlayerTen', [], '14155559010@s.whatsapp.net', 'Player Ten');
    assert.deepEqual(namesStore.load()['p10@lid'].groups, []);

    // 2. addGroupMember / addGroupToEntry / removeGroupMember / removeGroupFromEntry keep entry.groups synced
    namesStore.addGroupMember(group1Jid, { id: '14155559010@s.whatsapp.net', lid: 'p10@lid', name: 'PlayerTen' });
    assert.deepEqual(namesStore.load()['p10@lid'].groups, [group1Jid]);
    namesStore.addGroupToEntry('p10@lid', group2Jid);
    assert.deepEqual([...namesStore.load()['p10@lid'].groups].sort(), [group1Jid, group2Jid].sort());

    namesStore.removeGroupMember(group1Jid, 'p10@lid');
    assert.deepEqual(namesStore.load()['p10@lid'].groups, [group2Jid]);

    // 3. Reload backfills entry.groups from data/names/<group>.json when missing on disk
    const rawWithoutGroups = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    delete rawWithoutGroups['p10@lid'].groups;
    fs.writeFileSync(namesFile, JSON.stringify(rawWithoutGroups, null, 2));
    namesStore.reload();
    assert.deepEqual(namesStore.load()['p10@lid'].groups, [group2Jid]);
    const diskAfterBackfill = JSON.parse(fs.readFileSync(namesFile, 'utf8'));
    assert.deepEqual(diskAfterBackfill['p10@lid'].groups, [group2Jid]);

    // 4. syncAllowedGroups prunes disallowed groups from entry.groups
    namesStore.addGroupToEntry('p10@lid', group1Jid);
    namesStore.syncAllowedGroups([group1Jid]);
    assert.deepEqual(namesStore.load()['p10@lid'].groups, [group1Jid]);

    // 5. setMapping migrates groups from PN entry into LID entry
    namesStore.setName('14155559011@s.whatsapp.net', 'PnUser');
    namesStore.addGroupToEntry('14155559011@s.whatsapp.net', group2Jid);
    namesStore.setMapping('p11@lid', '14155559011@s.whatsapp.net', 'PnUser');
    assert.equal(namesStore.load()['14155559011@s.whatsapp.net'], undefined);
    assert.deepEqual(namesStore.load()['p11@lid'].groups, [group2Jid]);

    // 6. removeGroupFromEntry removes group from entry.groups
    namesStore.removeGroupFromEntry('p11@lid', group2Jid);
    assert.deepEqual(namesStore.load()['p11@lid'].groups, []);
  });

  it('warns on same-group name ambiguity for !setalias, !deletealias, !setfullname while allowing self and full-name targeting', async () => {
    groupsConfig.addGroup(group1Jid, { name: group1Name });

    namesStore.setName('alice1@lid', 'Alice', [], '14155555001@s.whatsapp.net', 'Alice Smith');
    namesStore.setName('alice2@lid', 'Alice', [], '14155555002@s.whatsapp.net', 'Alice Jones');
    namesStore.setGroupMembers(group1Jid, [
      { id: '14155555001@s.whatsapp.net', lid: 'alice1@lid', name: 'Alice' },
      { id: '14155555002@s.whatsapp.net', lid: 'alice2@lid', name: 'Alice' },
      { id: '14155555003@s.whatsapp.net', lid: 'admin1@lid', name: 'AdminBob' }
    ]);

    const adminSock = {
      groupMetadata: async () => ({
        participants: [
          { id: '14155555003@s.whatsapp.net', lid: 'admin1@lid', admin: 'admin' },
          { id: '14155555001@s.whatsapp.net', lid: 'alice1@lid', admin: null },
          { id: '14155555002@s.whatsapp.net', lid: 'alice2@lid', admin: null }
        ]
      })
    };

    // Ambiguous !setalias Alice = A1 must warn and not mutate either Alice
    const ambigAdd = await handlePlayerCommand(adminSock, '!setalias Alice = A1', group1Jid, 'AdminBob', 'admin1@lid');
    assert.match(ambigAdd, /Multiple players in this group match "Alice"/);
    assert.match(ambigAdd, /Alice Smith/);
    assert.match(ambigAdd, /Alice Jones/);
    assert.deepEqual(namesStore.getAliases('alice1@lid', group1Jid), ['Smith']);
    assert.deepEqual(namesStore.getAliases('alice2@lid', group1Jid), ['Jones']);

    // Specifying full name succeeds cleanly
    const exactAdd = await handlePlayerCommand(adminSock, '!setalias Alice Jones = AJ', group1Jid, 'AdminBob', 'admin1@lid');
    assert.match(exactAdd, /Added alias "AJ" for player "Alice"/);
    assert.equal(namesStore.findIdByNameOrAlias('AJ', group1Jid)?.id, 'alice2@lid');
    assert.deepEqual(namesStore.getAliases('alice1@lid', group1Jid), ['Smith']);

    // Self !setalias by Alice Jones (even though two Alices exist) resolves via senderJid!
    const selfAdd = await handlePlayerCommand(adminSock, '!setalias AlJ', group1Jid, 'Alice', 'alice2@lid');
    assert.match(selfAdd, /Added alias "AlJ" for player "Alice"/);
    assert.equal(namesStore.findIdByNameOrAlias('AlJ', group1Jid)?.id, 'alice2@lid');
    assert.equal(namesStore.findIdByNameOrAlias('AlJ', group1Jid)?.id !== 'alice1@lid', true);

    // Self !fullname by Alice Jones updates alice2@lid, not alice1@lid
    const selfFull = await handlePlayerCommand(adminSock, '!fullname Alice Jones-Two', group1Jid, 'Alice', 'alice2@lid');
    assert.match(selfFull, /Updated full name/);
    assert.equal(namesStore.getFullName('alice2@lid'), 'Alice Jones-Two');
    assert.equal(namesStore.getFullName('alice1@lid'), 'Alice Smith');

    // Ambiguous !setfullname Alice = New Name warns
    const ambigFull = await handlePlayerCommand(adminSock, '!setfullname Alice = New Name', group1Jid, 'AdminBob', 'admin1@lid');
    assert.match(ambigFull, /Multiple players in this group match "Alice"/);

    // Both Alices given same group alias "Ace" directly -> ambiguous !deletealias Ace warns, full name works
    namesStore.addAlias('alice1@lid', 'Ace', group1Jid);
    namesStore.addAlias('alice2@lid', 'Ace', group1Jid);
    const ambigDel = await handlePlayerCommand(adminSock, '!deletealias Ace', group1Jid, 'AdminBob', 'admin1@lid');
    assert.match(ambigDel, /Multiple players in this group match "Ace"/);
    const exactDel = await handlePlayerCommand(adminSock, '!deletealias Alice Smith = Ace', group1Jid, 'AdminBob', 'admin1@lid');
    assert.match(exactDel, /Removed alias "Ace" from player "Alice"/);
    assert.equal(namesStore.findIdByNameOrAlias('Ace', group1Jid)?.id, 'alice2@lid');

    // !alias Alice shows both Alices in this group
    const queryBoth = await handlePlayerCommand(adminSock, '!alias Alice', group1Jid, 'AdminBob', 'admin1@lid');
    assert.match(queryBoth, /Alice Smith/);
    assert.match(queryBoth, /Alice Jones-Two/);
  });

  it('does not pick up another group player LID, name, or rating when reporting or editing scores', async () => {
    const scoreFile1 = stats.getScoresFilePath(group1Jid);
    const scoreFile2 = stats.getScoresFilePath(group2Jid);
    try { if (fs.existsSync(scoreFile1)) fs.unlinkSync(scoreFile1); } catch (_) {}
    try { if (fs.existsSync(scoreFile2)) fs.unlinkSync(scoreFile2); } catch (_) {}

    try {
      groupsConfig.addGroup(group1Jid, { name: group1Name });
      groupsConfig.addGroup(group2Jid, { name: group2Name });

      namesStore.setName('p1@lid', 'Pramod', [], '14155556001@s.whatsapp.net', 'Pramod One');
      namesStore.setName('a1@lid', 'Alex', [], '14155556002@s.whatsapp.net', 'Alex One');
      namesStore.setName('sam_g2@lid', 'Sam', ['Sammy'], '14155556999@s.whatsapp.net', 'Sam Outside');
      namesStore.setName('bob_g2@lid', 'Bob', ['Bobby'], '14155556998@s.whatsapp.net', 'Bob Outside');

      namesStore.setGroupMembers(group1Jid, [
        { id: '14155556001@s.whatsapp.net', lid: 'p1@lid', name: 'Pramod' },
        { id: '14155556002@s.whatsapp.net', lid: 'a1@lid', name: 'Alex' }
      ]);
      namesStore.setGroupMembers(group2Jid, [
        { id: '14155556999@s.whatsapp.net', lid: 'sam_g2@lid', name: 'Sam' },
        { id: '14155556998@s.whatsapp.net', lid: 'bob_g2@lid', name: 'Bob' }
      ]);

      assert.deepEqual(namesStore.load()['sam_g2@lid'].groups, [group2Jid]);
      assert.deepEqual(namesStore.load()['bob_g2@lid'].groups, [group2Jid]);

      ratings.setRating('p1@lid', 3.5, { jid: 'p1@lid', chatId: group1Jid });
      ratings.setRating('a1@lid', 3.5, { jid: 'a1@lid', chatId: group1Jid });
      ratings.setRating('sam_g2@lid', 4.2, { jid: 'sam_g2@lid', chatId: group2Jid });
      ratings.setRating('bob_g2@lid', 4.4, { jid: 'bob_g2@lid', chatId: group2Jid });

      // (a) With live groupMemberships populated:
      // knownPlayers(group1Jid) and freeform score detection must NOT know Group 2 players or aliases
      const kp1Live = knownPlayers(group1Jid);
      assert.equal(kp1Live.has('sam'), false);
      assert.equal(kp1Live.has('sammy'), false);
      assert.equal(kp1Live.has('sam outside'), false);
      const freeformReplyBefore = handleFreeformScore(
        ['Pramod beat Sam 6-4', 'Pramod beat Sammy 6-4'],
        group1Jid,
        'Pramod',
        new Map(),
        null,
        { senderJid: 'p1@lid' }
      );
      assert.equal(freeformReplyBefore, null);
      assert.equal(stats.loadGroupScores(group1Jid).length, 0);

      // !score with a plain name matching a Group 2 player must NOT resolve to sam_g2@lid or mutate 4.20
      const cmdReply = handleScoreCommand('!score Pramod vs Sam 6-4', group1Jid);
      assert.match(cmdReply, /Recorded: Pramod vs Sam \(6-4\)/);

      const g1ScoresAfterCmd = stats.loadGroupScores(group1Jid);
      assert.equal(g1ScoresAfterCmd.length, 1);
      assert.deepEqual(g1ScoresAfterCmd[0].winners, ['p1@lid']);
      assert.deepEqual(g1ScoresAfterCmd[0].losers, ['Sam']);
      assert.equal(g1ScoresAfterCmd[0].loser, 'Sam');
      const samChangeCmd = g1ScoresAfterCmd[0].ratingChanges.find((c) => c.name === 'Sam');
      assert.ok(samChangeCmd);
      assert.equal(samChangeCmd.id, undefined);
      assert.equal(ratings.load().players['sam_g2@lid'].rating, 4.2);

      // Tool-style handleReportScore using Group 2 alias "Sammy"
      const reportReply = handleReportScore({
        chatId: group1Jid,
        sender: 'Pramod',
        senderJid: 'p1@lid',
        side1: 'Pramod',
        side2: 'Sammy',
        score: '6-3'
      });
      assert.match(reportReply, /Recorded: Pramod vs Sammy \(6-3\)/);
      const g1ScoresAfterReport = stats.loadGroupScores(group1Jid);
      assert.equal(g1ScoresAfterReport.length, 2);
      assert.deepEqual(g1ScoresAfterReport[1].losers, ['Sammy']);
      assert.equal(g1ScoresAfterReport[1].ratingChanges.some((c) => c.id === 'sam_g2@lid'), false);
      assert.equal(ratings.load().players['sam_g2@lid'].rating, 4.2);

      // !editscore #1 in Group 1 must also never pick up sam_g2@lid
      const adminSock = {
        groupMetadata: async () => ({
          participants: [
            { id: '14155556001@s.whatsapp.net', lid: 'p1@lid', admin: 'admin' },
            { id: '14155556002@s.whatsapp.net', lid: 'a1@lid', admin: null }
          ]
        })
      };
      const editReply = await handlePlayerCommand(adminSock, '!editscore #1 Pramod vs Sammy 6-2', group1Jid, 'Pramod', 'p1@lid');
      assert.match(editReply, /Updated match score/);
      const latestAfterEdit = stats.loadGroupScores(group1Jid)[1];
      assert.deepEqual(latestAfterEdit.losers, ['Sammy']);
      assert.equal(latestAfterEdit.ratingChanges.some((c) => c.id === 'sam_g2@lid'), false);
      assert.equal(ratings.load().players['sam_g2@lid'].rating, 4.2);

      // (b) With live groupMemberships cleared (simulating startup init queries timeout or DM --group)
      namesStore.getAllGroupMemberships().clear();

      const kp1Persisted = knownPlayers(group1Jid);
      assert.equal(kp1Persisted.has('bob'), false);
      assert.equal(kp1Persisted.has('bobby'), false);
      assert.equal(kp1Persisted.has('bob outside'), false);
      assert.equal(kp1Persisted.has('sam outside'), false);

      const cmdReplyNoMem = handleScoreCommand('!score Alex vs Bob 6-4', group1Jid);
      assert.match(cmdReplyNoMem, /Recorded: Alex vs Bob \(6-4\)/);
      const g1ScoresNoMem = stats.loadGroupScores(group1Jid);
      assert.equal(g1ScoresNoMem.length, 3);
      assert.deepEqual(g1ScoresNoMem[2].winners, ['a1@lid']);
      assert.deepEqual(g1ScoresNoMem[2].losers, ['Bob']);
      assert.equal(g1ScoresNoMem[2].ratingChanges.some((c) => c.id === 'bob_g2@lid'), false);
      assert.equal(ratings.load().players['bob_g2@lid'].rating, 4.4);
      assert.equal(ratings.load().players['sam_g2@lid'].rating, 4.2);

      // !ratings and get_ratings tool for Bob/Sam in Group 1 must NOT leak Group 2 players' ratings (4.20 / 4.40)
      const ratingsListG1 = await handlePlayerCommand(adminSock, '!ratings --text', group1Jid, 'Pramod', 'p1@lid');
      assert.doesNotMatch(ratingsListG1, /4\.20/);
      assert.doesNotMatch(ratingsListG1, /4\.40/);
      const ratingsCardG1 = await handlePlayerCommand(adminSock, '!ratings', group1Jid, 'Pramod', 'p1@lid');
      assert.ok(ratingsCardG1 && Buffer.isBuffer(ratingsCardG1.image));
      const ratingsSamG1 = await executePlayerTool(adminSock, 'get_ratings', { player: 'Sam' }, 'Pramod', 'p1@lid', group1Jid);
      assert.doesNotMatch(ratingsSamG1, /4\.20/);
      const ratingsBobG1 = await executePlayerTool(adminSock, 'get_ratings', { player: 'Bob' }, 'Pramod', 'p1@lid', group1Jid);
      assert.doesNotMatch(ratingsBobG1, /4\.40/);
    } finally {
      try { if (fs.existsSync(scoreFile1)) fs.unlinkSync(scoreFile1); } catch (_) {}
      try { if (fs.existsSync(scoreFile2)) fs.unlinkSync(scoreFile2); } catch (_) {}
    }
  });

  it('resolves names in strict order: group alias > global alias > full name > last name > first name', () => {
    const scoreFile1 = stats.getScoresFilePath(group1Jid);
    try { if (fs.existsSync(scoreFile1)) fs.unlinkSync(scoreFile1); } catch (_) {}

    try {
      groupsConfig.addGroup(group1Jid, { name: group1Name });

      // Intentionally ordered from lowest priority to highest priority in store insertion order
      namesStore.setName('first@lid', 'Alan', [], '14155557001@s.whatsapp.net', 'Alan Firstonly');
      namesStore.setName('last@lid', 'Mike', [], '14155557002@s.whatsapp.net', 'Mike Alan');
      namesStore.setName('full@lid', 'Alan', [], '14155557003@s.whatsapp.net', 'Alan');
      namesStore.setName('global@lid', 'GPlayer', ['Alan'], '14155557004@s.whatsapp.net', 'GPlayer One');
      namesStore.setName('group@lid', 'LPlayer', [], '14155557005@s.whatsapp.net', 'LPlayer One');
      namesStore.setName('nick@lid', 'AlNick', [], '14155557006@s.whatsapp.net', 'Other Person');
      namesStore.setName('opp@lid', 'Opp', [], '14155557007@s.whatsapp.net', 'Opp Player');

      namesStore.setGroupMembers(group1Jid, [
        { id: '14155557001@s.whatsapp.net', lid: 'first@lid', name: 'Alan' },
        { id: '14155557002@s.whatsapp.net', lid: 'last@lid', name: 'Mike' },
        { id: '14155557003@s.whatsapp.net', lid: 'full@lid', name: 'Alan' },
        { id: '14155557004@s.whatsapp.net', lid: 'global@lid', name: 'GPlayer' },
        { id: '14155557005@s.whatsapp.net', lid: 'group@lid', name: 'LPlayer' },
        { id: '14155557006@s.whatsapp.net', lid: 'nick@lid', name: 'AlNick' },
        { id: '14155557007@s.whatsapp.net', lid: 'opp@lid', name: 'Opp' }
      ]);

      // Add group alias "Alan" on group@lid
      namesStore.addAlias('group@lid', 'Alan', group1Jid);

      // 1. Group alias wins over global alias, full name, last name, and first name
      assert.equal(namesStore.findIdByNameOrAlias('Alan', group1Jid)?.id, 'group@lid');
      assert.deepEqual(namesStore.findAllIdsByNameOrAlias('Alan', group1Jid).map((m) => m.id), ['group@lid']);
      assert.equal(knownPlayers(group1Jid).get('alan'), 'LPlayer');

      // 2. Remove group alias -> global alias wins over full name, last name, and first name
      namesStore.removeAlias('group@lid', 'Alan', group1Jid);
      assert.equal(namesStore.findIdByNameOrAlias('Alan', group1Jid)?.id, 'global@lid');
      assert.deepEqual(namesStore.findAllIdsByNameOrAlias('Alan', group1Jid).map((m) => m.id), ['global@lid']);
      assert.equal(knownPlayers(group1Jid).get('alan'), 'GPlayer');

      // 3. Remove global alias -> full name ("Alan") wins over last name and first name
      namesStore.removeAlias('global@lid', 'Alan');
      assert.equal(namesStore.findIdByNameOrAlias('Alan', group1Jid)?.id, 'full@lid');
      assert.deepEqual(namesStore.findAllIdsByNameOrAlias('Alan', group1Jid).map((m) => m.id), ['full@lid']);
      assert.equal(knownPlayers(group1Jid).get('alan'), 'Alan');

      // 4. Remove full@lid -> last name ("Mike Alan") wins over first name ("Alan Firstonly", even though display name is "Alan")
      namesStore.removeGroupMember(group1Jid, 'full@lid');
      assert.equal(namesStore.findIdByNameOrAlias('Alan', group1Jid)?.id, 'last@lid');
      assert.deepEqual(namesStore.findAllIdsByNameOrAlias('Alan', group1Jid).map((m) => m.id), ['last@lid']);
      assert.equal(knownPlayers(group1Jid).get('alan'), 'Mike');
      assert.equal(ratings.findPlayer('Alan', null, null, group1Jid), null);

      // Reporting a score with "Alan" resolves to last@lid (Mike) instead of first@lid (Alan)
      const freeformRes = handleFreeformScore(['Alan beat Opp 6-4'], group1Jid, 'Opp', new Map(), null, { senderJid: 'opp@lid' });
      assert.match(freeformRes, /Recorded: Mike vs Opp \(6-4\)/);
      const scoresAfterFreeform = stats.loadGroupScores(group1Jid);
      assert.deepEqual(scoresAfterFreeform[0].winners, ['last@lid']);

      // 5. Remove last@lid -> first name ("Alan Firstonly") matches
      namesStore.removeGroupMember(group1Jid, 'last@lid');
      assert.equal(namesStore.findIdByNameOrAlias('Alan', group1Jid)?.id, 'first@lid');
      assert.equal(knownPlayers(group1Jid).get('alan'), 'Alan');

      // 6. Distinct display name (pushName) still matches as fallback
      assert.equal(namesStore.findIdByNameOrAlias('AlNick', group1Jid)?.id, 'nick@lid');

      // 7. !score command resolves to higher-priority tier when re-added
      namesStore.addGroupMember(group1Jid, { id: '14155557005@s.whatsapp.net', lid: 'group@lid', name: 'LPlayer' });
      namesStore.addAlias('group@lid', 'Alan', group1Jid);
      const cmdRes = handleScoreCommand('!score Alan vs Opp 6-3', group1Jid);
      assert.match(cmdRes, /Recorded: LPlayer vs Opp \(6-3\)/);
      const scoresAfterCmd = stats.loadGroupScores(group1Jid);
      assert.deepEqual(scoresAfterCmd[1].winners, ['group@lid']);
    } finally {
      try { if (fs.existsSync(scoreFile1)) fs.unlinkSync(scoreFile1); } catch (_) {}
    }
  });

  it('provides !resolvename / !checkname for admins and superadmin with --group support', async () => {
    const origIsSuperAdmin = groupsConfig.isSuperAdmin;
    try {
      groupsConfig.addGroup(group1Jid, { name: group1Name });
      groupsConfig.addGroup(group2Jid, { name: group2Name });
      groupsConfig.isSuperAdmin = (jid) => jid === '9000099@lid' || jid === '14155559999@s.whatsapp.net';

      namesStore.setName('9000001@lid', 'Alan', [], '14155558001@s.whatsapp.net', 'Alan Smith');
      namesStore.setName('9000002@lid', 'Mike', [], '14155558002@s.whatsapp.net', 'Mike Alan');
      namesStore.setName('9000003@lid', 'AdminOne', [], '14155558003@s.whatsapp.net', 'Admin One');
      namesStore.setName('9000004@lid', 'Alan', [], '14155558004@s.whatsapp.net', 'Alan GroupTwo');
      namesStore.addAlias('9000002@lid', 'Al', group1Jid);
      ratings.setRating('9000002@lid', 3.75, { jid: '9000002@lid', chatId: group1Jid });

      namesStore.setGroupMembers(group1Jid, [
        { id: '14155558001@s.whatsapp.net', lid: '9000001@lid', name: 'Alan' },
        { id: '14155558002@s.whatsapp.net', lid: '9000002@lid', name: 'Mike' },
        { id: '14155558003@s.whatsapp.net', lid: '9000003@lid', name: 'AdminOne' }
      ]);
      namesStore.setGroupMembers(group2Jid, [
        { id: '14155558004@s.whatsapp.net', lid: '9000004@lid', name: 'Alan' }
      ]);

      const mockSock = {
        groupFetchAllParticipating: async () => ({
          [group1Jid]: {
            id: group1Jid,
            subject: group1Name,
            participants: [
              { id: '14155558003@s.whatsapp.net', lid: '9000003@lid', admin: 'admin' },
              { id: '14155558001@s.whatsapp.net', lid: '9000001@lid', admin: null },
              { id: '14155558002@s.whatsapp.net', lid: '9000002@lid', admin: null }
            ]
          },
          [group2Jid]: {
            id: group2Jid,
            subject: group2Name,
            participants: [
              { id: '14155558004@s.whatsapp.net', lid: '9000004@lid', admin: null }
            ]
          }
        }),
        groupMetadata: async (jid) => {
          if (jid === group1Jid) {
            return {
              id: group1Jid,
              subject: group1Name,
              participants: [
                { id: '14155558003@s.whatsapp.net', lid: '9000003@lid', admin: 'admin' },
                { id: '14155558001@s.whatsapp.net', lid: '9000001@lid', admin: null },
                { id: '14155558002@s.whatsapp.net', lid: '9000002@lid', admin: null }
              ]
            };
          }
          if (jid === group2Jid) {
            return {
              id: group2Jid,
              subject: group2Name,
              participants: [
                { id: '14155558004@s.whatsapp.net', lid: '9000004@lid', admin: null }
              ]
            };
          }
          return null;
        }
      };

      // 1. Non-admin member in group is rejected
      const nonAdminRes = await handlePlayerCommand(mockSock, '!resolvename Alan', group1Jid, 'Alan', '9000001@lid');
      assert.match(nonAdminRes, /Only group admins or the bot superadmin/);

      // 2. Non-admin in DM with --group is also rejected
      const nonAdminDm = await handlePlayerCommand(mockSock, `!resolvename Alan --group="${group1Name}"`, '14155558001@s.whatsapp.net', 'Alan', '9000001@lid');
      assert.match(nonAdminDm, /Only group admins or the bot superadmin/);

      // 3. Admin inside Group 1 checks "Alan" -> shows Last Name match 9000002@lid + overridden First Name 9000001@lid
      const adminG1Res = await handlePlayerCommand(mockSock, '!resolvename Alan', group1Jid, 'AdminOne', '9000003@lid');
      assert.match(adminG1Res, /Name Resolution for "Alan".*Tennis Group One/);
      assert.match(adminG1Res, /Resolves to:.*Mike.*Mike Alan/);
      assert.match(adminG1Res, /9000002@lid/);
      assert.match(adminG1Res, /Matched via: \*Last Name\*/);
      assert.match(adminG1Res, /Lower-priority matches/);
      assert.match(adminG1Res, /Alan.*Alan Smith.*9000001@lid.*First Name/);
      assert.doesNotMatch(adminG1Res, /9000004@lid/);

      // 4. Superadmin in DM uses --group for Group 2 via alias !checkname
      const superG2Res = await handlePlayerCommand(mockSock, `!checkname Alan --group="${group2Name}"`, '14155559999@s.whatsapp.net', 'Super', '9000099@lid');
      assert.match(superG2Res, /Tennis Group Two/);
      assert.match(superG2Res, /9000004@lid/);
      assert.match(superG2Res, /Matched via: \*First Name\*/);
      assert.doesNotMatch(superG2Res, /9000002@lid/);

      // 5. Superadmin in DM uses --group for Group 1 with group alias "Al"
      const superG1Alias = await handlePlayerCommand(mockSock, `!resolvename Al --group="${group1Name}"`, '14155559999@s.whatsapp.net', 'Super', '9000099@lid');
      assert.match(superG1Alias, /9000002@lid/);
      assert.match(superG1Alias, /Matched via: \*Group Alias\*/);
      assert.match(superG1Alias, /Rating: 3\.75/);

      // 6. Superadmin in DM without --group checks globally across all groups
      const superGlobal = await handlePlayerCommand(mockSock, '!resolvename Alan', '14155559999@s.whatsapp.net', 'Super', '9000099@lid');
      assert.match(superGlobal, /All groups \(global\)/);
      assert.match(superGlobal, /9000002@lid/);
      assert.match(superGlobal, /9000001@lid/);
      assert.match(superGlobal, /9000004@lid/);

      // 7. Group admin in DM with --group works, and --group inside a group chat is rejected
      const adminDmG1 = await handlePlayerCommand(mockSock, `!resolvename Alan Smith --group="${group1Name}"`, '14155558003@s.whatsapp.net', 'AdminOne', '9000003@lid');
      assert.match(adminDmG1, /9000001@lid/);
      assert.match(adminDmG1, /Matched via: \*Full Name\*/);

      const inGroupFlagErr = await handlePlayerCommand(mockSock, `!resolvename Alan --group="${group2Name}"`, group1Jid, 'AdminOne', '9000003@lid');
      assert.match(inGroupFlagErr, /--group option can only be used when sending commands in a direct message/);

      // 8. Unregistered guest name reports clear message
      const unknownRes = await handlePlayerCommand(mockSock, '!resolvename UnknownPerson', group1Jid, 'AdminOne', '9000003@lid');
      assert.match(unknownRes, /No registered player matches "UnknownPerson"/);
      assert.match(unknownRes, /unlinked guest name/);
    } finally {
      groupsConfig.isSuperAdmin = origIsSuperAdmin;
    }
  });
});
