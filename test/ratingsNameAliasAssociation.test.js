const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { GROUPS_FILE } = require('../lib/paths');
const groupsConfig = require('../lib/groupsConfig');
const namesStore = require('../lib/names');
const ratings = require('../lib/ratings');
const tennisRecord = require('../lib/ratingProviders/tennisRecord');
const tennisDesk = require('../lib/ratingProviders/tennisDesk');
const ratingPacer = require('../lib/ratingProviders/ratingPacer');
const { handlePlayerCommand, executePlayerTool } = require('../lib/commands/player');
const { getGroupMetadataCache } = require('../lib/commands/groupCommands');

describe('Associating named rating entries when full name or alias is set', () => {
  it('associates matching named rating entries on !fullname and set_full_name across TR enabled, disabled, URL/paused, and conflict cases', async () => {
    const origGroupsExists = fs.existsSync(GROUPS_FILE);
    const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;
    const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
    const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, 'utf-8') : null;
    const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
    const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, 'utf-8') : null;
    const origFetch = tennisRecord.fetchTennisRecordRating;
    const origDeskFetch = tennisDesk.fetchTennisDeskRating;
    const origTrEnabled = tennisRecord.config.isEnabled;
    const origIsSuperAdmin = groupsConfig.isSuperAdmin;
    const origEnvSuperadmin = process.env.SUPERADMIN_ACCOUNT;
    const metaCache = getGroupMetadataCache();

    const groupA = '120363000000061111@g.us';
    const groupB = '120363000000062222@g.us';
    const groupDisabled = '120363000000063333@g.us';
    const origMetaA = metaCache.get(groupA);
    const origMetaB = metaCache.get(groupB);
    const origMetaD = metaCache.get(groupDisabled);

    const adminLid = '62222000000001@lid';
    const johnLid = '62222000000002@lid';
    const samLid = '62222000000003@lid';
    const evaLid = '62222000000004@lid';
    const maxLid = '62222000000005@lid';
    const patLid = '63333000000006@lid';
    const danLid = '62222000000007@lid';

    const sentAlerts = [];
    const fetchedNames = [];

    try {
      process.env.SUPERADMIN_ACCOUNT = '69999000000000@lid';
      ratings.clearAlertsCache();
      tennisRecord.config.isEnabled = () => true;
      groupsConfig.isSuperAdmin = () => false;
      groupsConfig.saveRawConfig({
        defaults: { sport: 'tennis', courtBookingEnabled: true, tennisRecordEnabled: true },
        groups: {
          [groupA]: { name: 'Group A', tennisRecordEnabled: true, ratingProvider: 'tennisrecord' },
          [groupB]: { name: 'Group B', tennisRecordEnabled: true, ratingProvider: 'tennisrecord' },
          [groupDisabled]: { name: 'Group Disabled', tennisRecordEnabled: false }
        }
      });

      metaCache.set(groupA, { id: groupA, subject: 'Group A', participants: [] });
      metaCache.set(groupB, {
        id: groupB,
        subject: 'Group B',
        participants: [
          { id: '14085556201@s.whatsapp.net', lid: adminLid, admin: 'admin' },
          { id: johnLid, lid: johnLid, admin: null },
          { id: samLid, lid: samLid, admin: null },
          { id: evaLid, lid: evaLid, admin: null },
          { id: maxLid, lid: maxLid, admin: null },
          { id: danLid, lid: danLid, admin: null }
        ]
      });
      metaCache.set(groupDisabled, {
        id: groupDisabled,
        subject: 'Group Disabled',
        participants: [
          { id: '14085556201@s.whatsapp.net', lid: adminLid, admin: 'admin' },
          { id: patLid, lid: patLid, admin: null }
        ]
      });

      namesStore.save({
        [adminLid]: { name: 'Admin B', fullName: 'Admin B', groups: { [groupB]: {}, [groupDisabled]: {} } },
        [johnLid]: { name: 'John', fullName: 'John', groups: { [groupB]: {} } },
        [samLid]: { name: 'Sam', fullName: 'Sam', groups: { [groupB]: {} } },
        [evaLid]: { name: 'Eva', fullName: 'Eva', groups: { [groupB]: {} } },
        [maxLid]: { name: 'Max', fullName: 'Max', groups: { [groupB]: {} } },
        [danLid]: { name: 'Dan', fullName: 'Dan', groups: { [groupB]: {} } },
        [patLid]: { name: 'Pat', fullName: 'Pat', groups: { [groupDisabled]: {} } }
      });
      namesStore.setGroupMembers(groupA, []);
      namesStore.setGroupMembers(groupB, metaCache.get(groupB).participants);
      namesStore.setGroupMembers(groupDisabled, metaCache.get(groupDisabled).participants);

      ratings.load().players = {
        [adminLid]: { rating: 4.20, locallyModified: true, tennisRecord: true },
        'johnathan doe': { name: 'Johnathan Doe', groups: [groupA], rating: 3.12, locallyModified: true, tennisRecord: true },
        'johnathan doe::120363000000062222': { name: 'Johnathan Doe', groups: [groupB], rating: 3.18, locallyModified: true, tennisRecord: true },
        'sam wise': { name: 'Sam Wise', groups: [groupB], rating: 3.62, locallyModified: true, tennisRecord: true },
        'eva green': { name: 'Eva Green', groups: [groupB], rating: 3.74, locallyModified: true, tennisRecord: false },
        [maxLid]: { rating: 3.0, locallyModified: false, tennisRecord: false },
        'maximus lee': { name: 'Maximus Lee', groups: [groupB], rating: 3.82, locallyModified: true, tennisRecord: false },
        'daniel cho': {
          name: 'Daniel Cho',
          groups: [groupB],
          rating: 4.10,
          locallyModified: false,
          tennisRecord: true,
          tennisRecordUrl: 'https://www.tennisrecord.com/adult/profile.aspx?playername=Daniel%20Cho',
          tennisRecordLocation: 'San Jose, CA'
        },
        'patterson roy': { name: 'Patterson Roy', groups: [groupDisabled], rating: 3.48, locallyModified: true, tennisRecord: true }
      };
      ratings.save();

      tennisDesk.fetchTennisDeskRating = async (name) => {
        fetchedNames.push(name);
        return {
          success: false,
          tennisRecord: false,
          provider: 'thetennisdesk',
          reason: 'not_found'
        };
      };
      tennisRecord.fetchTennisRecordRating = async (name) => {
        fetchedNames.push(name);
        if (/johnathan doe/i.test(name)) {
          return {
            success: true,
            tennisRecord: true,
            rating: 3.95,
            profileUrl: 'https://www.tennisrecord.com/adult/profile.aspx?playername=Johnathan%20Doe',
            location: 'San Jose, CA'
          };
        }
        return {
          success: false,
          tennisRecord: false,
          rating: null,
          profileUrl: null,
          location: null,
          reason: 'not_found'
        };
      };

      const sock = {
        groupMetadata: async (gId) => metaCache.get(gId),
        sendMessage: async (jid, content) => {
          sentAlerts.push({ jid, content });
          return { key: { id: 'alert-fullname' } };
        }
      };
      ratings.setBotSocket(sock);

      const players = ratings.load().players;

      // 1. No LID entry yet, TR enabled & found -> migrates Group B's entry, snaps to TR 3.95, keeps Group A's entry intact
      const resJohn = await handlePlayerCommand(sock, '!fullname Johnathan Doe', groupB, 'John', johnLid);
      assert.match(resJohn, /Associated existing rating entry and updated to TennisRecord rating 3\.95/);
      assert.equal(players['johnathan doe::120363000000062222'], undefined);
      assert.equal(players['johnathan doe']?.rating, 3.12);
      assert.equal(players[johnLid]?.rating, 3.95);
      assert.equal(players[johnLid]?.locallyModified, false);
      assert.equal(players[johnLid]?.tennisRecord, true);

      // 2. No LID entry yet, TR enabled & NOT FOUND -> migrates to Sam's LID and keeps migrated 3.62
      const resSam = await handlePlayerCommand(sock, '!fullname Sam Wise', groupB, 'Sam', samLid);
      assert.match(resSam, /Associated existing rating entry \(3\.62\).*kept rating at 3\.62/i);
      assert.equal(players['sam wise'], undefined);
      assert.equal(players[samLid]?.rating, 3.62);
      assert.equal(players[samLid]?.locallyModified, true);
      assert.equal(players[samLid]?.tennisRecord, false);
      assert.equal(sentAlerts.length, 1);
      assert.match(sentAlerts[0].content.text, /3\.62/);

      // 3. Named entry has tennisRecord: false -> associates to Eva's LID and preserves 3.74 without fetching TR
      fetchedNames.length = 0;
      const resEva = await handlePlayerCommand(sock, '!fullname Eva Green', groupB, 'Eva', evaLid);
      assert.match(resEva, /Associated existing rating entry \(3\.74\)/);
      assert.equal(fetchedNames.length, 0);
      assert.equal(players['eva green'], undefined);
      assert.equal(players[evaLid]?.rating, 3.74);
      assert.equal(players[evaLid]?.tennisRecord, false);

      // 4. Named entry already has tennisRecordUrl -> associates via set_full_name tool and preserves without re-fetching TR
      const resDan = await executePlayerTool(
        sock,
        'set_full_name',
        { player: 'Dan', fullName: 'Daniel Cho' },
        'Admin B',
        adminLid,
        groupB
      );
      assert.match(resDan, /Associated existing rating entry \(4\.10\)/);
      assert.equal(fetchedNames.length, 0);
      assert.equal(players['daniel cho'], undefined);
      assert.equal(players[danLid]?.rating, 4.10);
      assert.equal(players[danLid]?.tennisRecordUrl, 'https://www.tennisrecord.com/adult/profile.aspx?playername=Daniel%20Cho');

      // 5. Conflict: Max's LID had unedited default 3.0 (TR false), named entry has locallyModified 3.82 (TR false) -> adopts 3.82
      const resMax = await handlePlayerCommand(sock, '!fullname Maximus Lee', groupB, 'Max', maxLid);
      assert.match(resMax, /Associated "maximus lee" rating entry \(3\.82\)/);
      assert.equal(players['maximus lee'], undefined);
      assert.equal(players[maxLid]?.rating, 3.82);
      assert.equal(players[maxLid]?.locallyModified, true);

      // 6. Disabled TR group -> still associates named entry to Pat's LID and skips TR lookup
      fetchedNames.length = 0;
      const resPat = await handlePlayerCommand(sock, '!fullname Patterson Roy', groupDisabled, 'Pat', patLid);
      assert.match(resPat, /Associated existing rating entry \(3\.48\)/);
      assert.match(resPat, /TennisRecord lookup skipped/);
      assert.equal(fetchedNames.length, 0);
      assert.equal(players['patterson roy'], undefined);
      assert.equal(players[patLid]?.rating, 3.48);

      // 7. Admin runs !setfullname for an unmapped guest -> must NOT clobber admin's own LID rating (4.20)
      await handlePlayerCommand(sock, '!setfullname UnmappedGuest = Robert Guest', groupB, 'Admin B', adminLid);
      assert.equal(players[adminLid]?.rating, 4.20);
    } finally {
      process.env.SUPERADMIN_ACCOUNT = origEnvSuperadmin;
      ratings.clearAlertsCache();
      ratings.setBotSocket(null);
      tennisRecord.fetchTennisRecordRating = origFetch;
      tennisDesk.fetchTennisDeskRating = origDeskFetch;
      tennisRecord.config.isEnabled = origTrEnabled;
      ratingPacer.resetState();
      groupsConfig.isSuperAdmin = origIsSuperAdmin;
      if (origMetaA) metaCache.set(groupA, origMetaA); else metaCache.delete(groupA);
      if (origMetaB) metaCache.set(groupB, origMetaB); else metaCache.delete(groupB);
      if (origMetaD) metaCache.set(groupDisabled, origMetaD); else metaCache.delete(groupDisabled);
      for (const cg of [groupA, groupB, groupDisabled]) {
        if (namesStore.getAllGroupMemberships) namesStore.getAllGroupMemberships().delete(cg);
        const fp = namesStore.getGroupFilePath(cg);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
      }
      if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, 'utf-8');
      else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
      namesStore.reload();
      if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, 'utf-8');
      else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
      ratings.load().players = ratings.loadFromDisk().players;
      if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
      else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
      groupsConfig.reloadConfig();
    }
  });

  it('associates matching named rating entries on !setalias and add_alias tool (migration, group-scoping, and conflict resolution)', async () => {
    const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
    const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, 'utf-8') : null;
    const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
    const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, 'utf-8') : null;

    const groupA = '120363000000051111@g.us';
    const groupB = '120363000000052222@g.us';
    const adminLid = '52222000000099@lid';
    const pramodLid = '52222000000001@lid';
    const vikLid = '52222000000002@lid';
    const rajLid = '52222000000003@lid';
    const leoLid = '52222000000004@lid';

    try {
      namesStore.save({
        [adminLid]: { name: 'Admin', fullName: 'Admin', groups: { [groupB]: {} } },
        [pramodLid]: { name: 'Pramod', fullName: 'Pramod K', groups: { [groupB]: {} } },
        [vikLid]: { name: 'Vik', fullName: 'Vikram S', groups: { [groupB]: {} } },
        [rajLid]: { name: 'Raj', fullName: 'Rajesh P', groups: { [groupB]: {} } },
        [leoLid]: { name: 'Leo', fullName: 'Leo T', groups: { [groupB]: {} } }
      });
      namesStore.setGroupMembers(groupA, []);
      namesStore.setGroupMembers(groupB, [
        { lid: adminLid, name: 'Admin' },
        { lid: pramodLid, name: 'Pramod' },
        { lid: vikLid, name: 'Vik' },
        { lid: rajLid, name: 'Raj' },
        { lid: leoLid, name: 'Leo' }
      ]);

      ratings.load().players = {
        'pk': { name: 'PK', groups: [groupA], rating: 3.15, locallyModified: true, tennisRecord: true },
        'pk::120363000000052222': { name: 'PK', groups: [groupB], rating: 3.88, locallyModified: true, tennisRecord: true },
        [vikLid]: { rating: 3.0, locallyModified: false, tennisRecord: false },
        'vicky': {
          name: 'Vicky',
          groups: [groupB],
          rating: 3.72,
          locallyModified: false,
          tennisRecord: true,
          tennisRecordUrl: 'https://example.com/vicky',
          tennisRecordLocation: 'San Jose, CA'
        },
        [rajLid]: {
          rating: 4.05,
          locallyModified: false,
          tennisRecord: true,
          tennisRecordUrl: 'https://example.com/raj',
          tennisRecordLocation: 'San Jose, CA'
        },
        'raj2': { name: 'Raj2', groups: [groupB], rating: 3.0, locallyModified: false, tennisRecord: false },
        [leoLid]: {
          rating: 3.60,
          locallyModified: false,
          tennisRecord: true,
          tennisRecordUrl: 'https://example.com/leo',
          tennisRecordLocation: 'San Jose, CA'
        },
        'leoj': { name: 'LeoJ', groups: [groupB], rating: 3.92, locallyModified: true, tennisRecord: true }
      };
      ratings.save();

      const sock = {
        groupMetadata: async () => ({
          id: groupB,
          participants: [{ id: '14085555299@s.whatsapp.net', lid: adminLid, admin: 'admin' }]
        })
      };
      const players = ratings.load().players;

      // 1. Player has no LID rating -> migrates Group B's "pk::..." entry to Pramod's LID and keeps Group A's "pk"
      const resPk = await handlePlayerCommand(sock, '!setalias PK', groupB, 'Pramod', pramodLid);
      assert.match(resPk, /Added alias "PK" for player "Pramod" \(this group only\)/);
      assert.match(resPk, /Associated existing rating entry \(3\.88\)/);
      assert.equal(players['pk::120363000000052222'], undefined);
      assert.equal(players['pk']?.rating, 3.15);
      assert.equal(players[pramodLid]?.rating, 3.88);
      assert.equal(players[pramodLid]?.groups, undefined);

      // 2. Player had unedited default 3.0 -> adopts TennisRecord-verified "vicky" (3.72)
      const resVik = await handlePlayerCommand(sock, '!setalias Vicky', groupB, 'Vik', vikLid);
      assert.match(resVik, /Associated "vicky" rating entry \(3\.72\)/);
      assert.equal(players['vicky'], undefined);
      assert.equal(players[vikLid]?.rating, 3.72);
      assert.equal(players[vikLid]?.tennisRecordUrl, 'https://example.com/vicky');

      // 3. Player already had verified 4.05 -> keeps 4.05 and removes duplicate "raj2" default entry
      const resRaj = await handlePlayerCommand(sock, '!setalias Raj2', groupB, 'Raj', rajLid);
      assert.match(resRaj, /Merged duplicate "raj2" rating entry \(kept 4\.05\)/);
      assert.equal(players['raj2'], undefined);
      assert.equal(players[rajLid]?.rating, 4.05);

      // 4. Via add_alias tool: LID had TR-verified 3.60, named "leoj" had locallyModified 3.92 -> adopts 3.92 and preserves TR URL
      const resLeo = await executePlayerTool(
        sock,
        'add_alias',
        { player: 'Leo', alias: 'LeoJ' },
        'Admin',
        adminLid,
        groupB
      );
      assert.match(resLeo, /Associated "leoj" rating entry \(3\.92\)/);
      assert.equal(players['leoj'], undefined);
      assert.equal(players[leoLid]?.rating, 3.92);
      assert.equal(players[leoLid]?.locallyModified, true);
      assert.equal(players[leoLid]?.tennisRecordUrl, 'https://example.com/leo');
    } finally {
      for (const cg of [groupA, groupB]) {
        if (namesStore.getAllGroupMemberships) namesStore.getAllGroupMemberships().delete(cg);
        const fp = namesStore.getGroupFilePath(cg);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
      }
      if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, 'utf-8');
      else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
      namesStore.reload();
      if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, 'utf-8');
      else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
      ratings.load().players = ratings.loadFromDisk().players;
    }
  });
});
