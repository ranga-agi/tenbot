const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const namesStore = require('../lib/names');
const stats = require('../lib/stats');
const { handlePlayerCommand, knownPlayers } = require('../lib/commands/player');
const { isSamePlayerName } = require('../lib/commands/lineupCommands');
const { extractMemberLabelUpdate, syncMemberLabelFromMessage } = require('../index');

describe('WhatsApp group member tag sync as group-scoped alias', () => {
  const group1Jid = '120363811111111111@g.us';
  const group2Jid = '120363822222222222@g.us';

  let snapshotNames = null;
  let hadNamesFile = false;
  let hadNamesGroupsDir = false;
  const snapshotGroupFiles = new Map();
  const namesFile = namesStore.NAMES_FILE;
  const namesGroupsDir = namesStore.NAMES_GROUPS_DIR;

  before(() => {
    if (fs.existsSync(namesFile)) {
      hadNamesFile = true;
      snapshotNames = fs.readFileSync(namesFile, 'utf8');
    }
    if (fs.existsSync(namesGroupsDir)) {
      hadNamesGroupsDir = true;
      for (const file of fs.readdirSync(namesGroupsDir)) {
        if (file.endsWith('.json')) {
          snapshotGroupFiles.set(file, fs.readFileSync(path.join(namesGroupsDir, file), 'utf8'));
        }
      }
    }
  });

  beforeEach(() => {
    const store = namesStore.load();
    for (const key of Object.keys(store)) delete store[key];
    namesStore.save();
    namesStore.getAllGroupMemberships().clear();
  });

  after(() => {
    if (hadNamesFile && snapshotNames !== null) {
      fs.writeFileSync(namesFile, snapshotNames, 'utf8');
    } else if (!hadNamesFile && fs.existsSync(namesFile)) {
      fs.unlinkSync(namesFile);
    }

    if (hadNamesGroupsDir) {
      if (!fs.existsSync(namesGroupsDir)) fs.mkdirSync(namesGroupsDir, { recursive: true });
      for (const file of fs.readdirSync(namesGroupsDir)) {
        if (!snapshotGroupFiles.has(file)) {
          try { fs.unlinkSync(path.join(namesGroupsDir, file)); } catch (_) {}
        }
      }
      for (const [file, content] of snapshotGroupFiles.entries()) {
        fs.writeFileSync(path.join(namesGroupsDir, file), content, 'utf8');
      }
    } else if (fs.existsSync(namesGroupsDir)) {
      fs.rmSync(namesGroupsDir, { recursive: true, force: true });
    }

    namesStore.getAllGroupMemberships().clear();
    namesStore.reload();
  });

  it('syncs GROUP_MEMBER_LABEL_CHANGE (add, update, clear) scoped strictly to the group', async () => {
    namesStore.setName('p1@lid', 'Pramod', ['PK'], '14155551111@s.whatsapp.net', 'Pramod Immaneni');
    namesStore.setName('p2@lid', 'Alice', [], '14155552222@s.whatsapp.net', 'Alice Smith');
    namesStore.setGroupMembers(group1Jid, [
      { id: '14155551111@s.whatsapp.net', lid: 'p1@lid', name: 'Pramod' },
      { id: '14155552222@s.whatsapp.net', lid: 'p2@lid', name: 'Alice' }
    ]);
    namesStore.setGroupMembers(group2Jid, [
      { id: '14155551111@s.whatsapp.net', lid: 'p1@lid', name: 'Pramod' },
      { id: '14155552222@s.whatsapp.net', lid: 'p2@lid', name: 'Alice' }
    ]);

    // Add manual group alias in group1 first to verify it is preserved across tag updates/clears
    namesStore.addAlias('p1@lid', 'CoachP', group1Jid);

    // 1. WhatsApp member sets group tag "Lefty" in group1
    const setMsg = {
      key: {
        remoteJid: group1Jid,
        participant: 'p1@lid',
        participantPn: '14155551111@s.whatsapp.net'
      },
      message: {
        protocolMessage: {
          type: 30, // GROUP_MEMBER_LABEL_CHANGE
          memberLabel: {
            label: 'Lefty',
            labelTimestamp: 1700000100
          }
        }
      }
    };

    const setRes = syncMemberLabelFromMessage(setMsg, 'Group 1');
    assert.equal(setRes?.changed, true);
    assert.equal(setRes?.memberTag, 'Lefty');
    assert.equal(namesStore.getGroupMemberTag('p1@lid', group1Jid), 'Lefty');
    assert.equal(namesStore.getGroupMemberTag('p1@lid', group2Jid), null);

    // Resolves in group1 (namesStore, knownPlayers, stats, isSamePlayerName, !aliases)
    assert.equal(namesStore.findIdByNameOrAlias('Lefty', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('Lefty', group2Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Lefty', null), null);
    assert.equal(knownPlayers(group1Jid).get('lefty'), 'Pramod');
    assert.equal(knownPlayers(group2Jid).has('lefty'), false);
    assert.equal(stats.resolveCanonicalName('Lefty', group1Jid), 'Pramod');
    assert.equal(stats.resolveCanonicalName('Lefty', group2Jid), 'Lefty');
    assert.equal(isSamePlayerName('Pramod', 'Lefty', group1Jid), true);
    assert.equal(isSamePlayerName('Pramod', 'Lefty', group2Jid), false);

    const aliasesOutput = await handlePlayerCommand({ groupMetadata: async () => ({ participants: [] }) }, '!aliases', group1Jid, 'Alice', 'p2@lid');
    assert.match(aliasesOutput, /Pramod.*Lefty/);
    assert.match(aliasesOutput, /Pramod.*CoachP/);

    // Reload from disk preserves memberTag and manual alias
    namesStore.reload();
    namesStore.setGroupMembers(group1Jid, [
      { id: '14155551111@s.whatsapp.net', lid: 'p1@lid', name: 'Pramod' },
      { id: '14155552222@s.whatsapp.net', lid: 'p2@lid', name: 'Alice' }
    ]);
    assert.equal(namesStore.getGroupMemberTag('p1@lid', group1Jid), 'Lefty');
    assert.equal(namesStore.findIdByNameOrAlias('Lefty', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('CoachP', group1Jid)?.id, 'p1@lid');

    // 2. Member updates group tag from "Lefty" -> "Captain" in group1
    const updateMsg = {
      key: { remoteJid: group1Jid, participant: 'p1@lid' },
      message: {
        protocolMessage: {
          type: 'GROUP_MEMBER_LABEL_CHANGE',
          memberLabel: {
            label: 'Captain',
            labelTimestamp: 1700000200
          }
        }
      }
    };
    const updateRes = syncMemberLabelFromMessage(updateMsg, 'Group 1');
    assert.equal(updateRes?.changed, true);
    assert.equal(updateRes?.previousTag, 'Lefty');
    assert.equal(updateRes?.memberTag, 'Captain');
    assert.equal(namesStore.findIdByNameOrAlias('Lefty', group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Captain', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('CoachP', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('PK', group1Jid)?.id, 'p1@lid');

    // 3. Member clears their group tag -> old tag gone, manual/global aliases preserved
    const clearMsg = {
      key: { remoteJid: group1Jid, participant: 'p1@lid' },
      message: {
        protocolMessage: {
          type: 30,
          memberLabel: {
            label: '',
            labelTimestamp: 1700000300
          }
        }
      }
    };
    const clearRes = syncMemberLabelFromMessage(clearMsg, 'Group 1');
    assert.equal(clearRes?.changed, true);
    assert.equal(clearRes?.memberTag, null);
    assert.equal(namesStore.getGroupMemberTag('p1@lid', group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Captain', group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('CoachP', group1Jid)?.id, 'p1@lid');
    assert.equal(namesStore.findIdByNameOrAlias('PK', group1Jid)?.id, 'p1@lid');

    // 4. Stale/delayed contextInfo message from before clear must NOT resurrect cleared tag
    const staleMsg = {
      key: { remoteJid: group1Jid, participant: 'p1@lid' },
      message: {
        extendedTextMessage: {
          text: 'playing today?',
          contextInfo: {
            memberLabel: {
              label: 'Captain',
              labelTimestamp: 1700000250
            }
          }
        }
      }
    };
    const staleRes = syncMemberLabelFromMessage(staleMsg, 'Group 1');
    assert.equal(staleRes?.changed, false);
    assert.equal(staleRes?.stale, true);
    assert.equal(namesStore.getGroupMemberTag('p1@lid', group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Captain', group1Jid), null);
  });

  it('extracts and syncs passive contextInfo.memberLabel from wrapped messages, poll creations, and edits', () => {
    namesStore.setName('bob@lid', 'Bob', [], '14155553333@s.whatsapp.net', 'Robert');
    namesStore.setGroupMembers(group1Jid, [
      { id: '14155553333@s.whatsapp.net', lid: 'bob@lid', name: 'Bob' }
    ]);

    // Standard extendedTextMessage inside ephemeralMessage wrapper
    const ephemeralMsg = {
      key: { remoteJid: group1Jid, participant: 'bob@lid' },
      message: {
        ephemeralMessage: {
          message: {
            extendedTextMessage: {
              text: 'Count me in',
              contextInfo: {
                memberLabel: {
                  label: '4.0 NTRP',
                  labelTimestamp: 1700001000
                }
              }
            }
          }
        }
      }
    };
    const extracted = extractMemberLabelUpdate(ephemeralMsg);
    assert.deepEqual(extracted, {
      isChangeEvent: false,
      label: '4.0 NTRP',
      labelTimestamp: 1700001000,
      messageTimestamp: null
    });
    const res1 = syncMemberLabelFromMessage(ephemeralMsg, 'Group 1');
    assert.equal(res1?.changed, true);
    assert.equal(namesStore.findIdByNameOrAlias('4.0 NTRP', group1Jid)?.id, 'bob@lid');

    // Newer pollCreationMessageV3 updates tag to "Singles Champ"
    const pollMsg = {
      key: { remoteJid: group1Jid, participant: 'bob@lid' },
      message: {
        pollCreationMessageV3: {
          name: 'Tonight 7pm',
          options: [{ optionName: 'Yes' }],
          contextInfo: {
            memberLabel: {
              label: 'Singles Champ',
              labelTimestamp: 1700002000
            }
          }
        }
      }
    };
    const res2 = syncMemberLabelFromMessage(pollMsg, 'Group 1');
    assert.equal(res2?.changed, true);
    assert.equal(namesStore.findIdByNameOrAlias('4.0 NTRP', group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Singles Champ', group1Jid)?.id, 'bob@lid');

    // Older stale message from timestamp 1700001500 does not revert "Singles Champ"
    const olderMsg = {
      key: { remoteJid: group1Jid, participant: 'bob@lid' },
      message: {
        imageMessage: {
          caption: 'court pic',
          contextInfo: {
            memberLabel: {
              label: '4.0 NTRP',
              labelTimestamp: 1700001500
            }
          }
        }
      }
    };
    const res3 = syncMemberLabelFromMessage(olderMsg, 'Group 1');
    assert.equal(res3?.changed, false);
    assert.equal(res3?.stale, true);
    assert.equal(namesStore.findIdByNameOrAlias('Singles Champ', group1Jid)?.id, 'bob@lid');
  });

  it('migrates PN-keyed member tags to LID, supports same tag for two players in same/different groups, and ignores DMs/Tenbot', async () => {
    const pnOnly = '14155554444@s.whatsapp.net';
    const lid = 'charlie@lid';

    // Message arrives with PN before LID mapping exists
    const pnMsg = {
      key: { remoteJid: group1Jid, participant: pnOnly },
      pushName: 'Charlie',
      message: {
        extendedTextMessage: {
          text: 'hi',
          contextInfo: {
            memberLabel: { label: 'Slicer', labelTimestamp: 1700003000 }
          }
        }
      }
    };
    syncMemberLabelFromMessage(pnMsg, 'Group 1');
    assert.equal(namesStore.findIdByNameOrAlias('Slicer', group1Jid)?.entry?.name, 'Charlie');

    // Later WhatsApp reveals PN <-> LID mapping: memberTag & timestamp migrate to LID
    namesStore.setMapping(lid, pnOnly, 'Charlie');
    assert.equal(namesStore.getGroupMemberTag(lid, group1Jid), 'Slicer');
    assert.equal(namesStore.findIdByNameOrAlias('Slicer', group1Jid)?.id, lid);

    // Different player in group2 has the SAME tag "Slicer" -> each group resolves to its own player
    namesStore.setName('dave@lid', 'Dave', [], '14155555555@s.whatsapp.net', 'Dave Miller');
    namesStore.setGroupMembers(group1Jid, [
      { id: pnOnly, lid, name: 'Charlie' }
    ]);
    namesStore.setGroupMembers(group2Jid, [
      { id: '14155555555@s.whatsapp.net', lid: 'dave@lid', name: 'Dave' }
    ]);
    syncMemberLabelFromMessage({
      key: { remoteJid: group2Jid, participant: 'dave@lid' },
      message: {
        protocolMessage: {
          type: 30,
          memberLabel: { label: 'Slicer', labelTimestamp: 1700003100 }
        }
      }
    }, 'Group 2');

    assert.equal(namesStore.findIdByNameOrAlias('Slicer', group1Jid)?.id, lid);
    assert.equal(namesStore.findIdByNameOrAlias('Slicer', group2Jid)?.id, 'dave@lid');

    // DM messages and Tenbot tags are ignored
    const dmRes = syncMemberLabelFromMessage({
      key: { remoteJid: pnOnly, participant: pnOnly },
      message: {
        protocolMessage: { type: 30, memberLabel: { label: 'DMTag' } }
      }
    });
    assert.equal(dmRes, null);

    const tenbotTagRes = syncMemberLabelFromMessage({
      key: { remoteJid: group1Jid, participant: lid },
      message: {
        protocolMessage: { type: 30, memberLabel: { label: 'tenbot', labelTimestamp: 1700004000 } }
      }
    });
    assert.equal(tenbotTagRes?.changed, false);
    assert.equal(namesStore.getGroupMemberTag(lid, group1Jid), 'Slicer');

    // !deletealias can also clear a synced memberTag without failing
    const delOut = await handlePlayerCommand(
      { groupMetadata: async () => ({ participants: [{ id: pnOnly, lid, admin: 'admin' }] }) },
      '!deletealias Slicer',
      group1Jid,
      'Charlie',
      lid
    );
    assert.match(delOut, /Removed alias "Slicer" from player "Charlie"/);
    assert.equal(namesStore.getGroupMemberTag(lid, group1Jid), null);
    assert.equal(namesStore.findIdByNameOrAlias('Slicer', group1Jid), null);
    // Group 2's Dave "Slicer" tag remains completely untouched
    assert.equal(namesStore.findIdByNameOrAlias('Slicer', group2Jid)?.id, 'dave@lid');
  });
});
