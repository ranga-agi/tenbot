const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const namesStore = require('../lib/names');

describe('names.json fullName sync when player name is replaced', () => {
  const namesFile = namesStore.NAMES_FILE;
  const namesGroupsDir = namesStore.NAMES_GROUPS_DIR;

  let snapshotNames = null;
  let hadNamesFile = false;
  let hadNamesGroupsDir = false;
  const snapshotGroupFiles = new Map();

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
    for (const key of Object.keys(store)) {
      delete store[key];
    }
    namesStore.save();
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

    namesStore.reload();
  });

  it('replaces placeholder fullName "Player" when name is replaced via setName', () => {
    const lid = '10000000000001@lid';
    namesStore.setName(lid, null);
    assert.equal(namesStore.getName(lid), 'Player');
    assert.equal(namesStore.getFullName(lid), 'Player');

    const updated = namesStore.setName(lid, 'Alice', [], '14085550001@s.whatsapp.net');
    assert.equal(updated.name, 'Alice');
    assert.equal(updated.fullName, 'Alice');
    assert.equal(namesStore.getName(lid), 'Alice');
    assert.equal(namesStore.getFullName(lid), 'Alice');
  });

  it('replaces fullName when it matched the previous display name (case-insensitive)', () => {
    const lid = '10000000000002@lid';
    namesStore.setName(lid, 'bob', [], '14085550002@s.whatsapp.net', 'Bob');
    assert.equal(namesStore.getName(lid), 'bob');
    assert.equal(namesStore.getFullName(lid), 'Bob');

    const updated = namesStore.setName(lid, 'Bobby B', [], '14085550002@s.whatsapp.net');
    assert.equal(updated.name, 'Bobby B');
    assert.equal(updated.fullName, 'Bobby B');
  });

  it('preserves a distinct fullName when the display name is replaced', () => {
    const lid = '10000000000003@lid';
    namesStore.setName(lid, 'Alice', [], '14085550003@s.whatsapp.net', 'Alice Wonderland');

    const updated = namesStore.setName(lid, 'Ali', [], '14085550003@s.whatsapp.net');
    assert.equal(updated.name, 'Ali');
    assert.equal(updated.fullName, 'Alice Wonderland');

    const lidPlaceholder = '10000000000004@lid';
    namesStore.setName(lidPlaceholder, 'Player', [], null, 'Charlie Brown');
    const updatedPlaceholder = namesStore.setName(lidPlaceholder, 'Charlie', [], '14085550004@s.whatsapp.net');
    assert.equal(updatedPlaceholder.name, 'Charlie');
    assert.equal(updatedPlaceholder.fullName, 'Charlie Brown');
  });

  it('updates matching fullName during setMapping and preserves distinct fullName', () => {
    const lid = '10000000000005@lid';
    const pn = '14085550005@s.whatsapp.net';

    namesStore.setName(lid, null);
    assert.equal(namesStore.getName(lid), 'Player');
    assert.equal(namesStore.getFullName(lid), 'Player');

    // Calling setMapping without a name keeps existing placeholder intact
    namesStore.setMapping(lid, pn, null);
    assert.equal(namesStore.getName(lid), 'Player');
    assert.equal(namesStore.getFullName(lid), 'Player');

    // Calling setMapping with a WhatsApp display name replaces both name and matching fullName
    namesStore.setMapping(lid, pn, 'David');
    assert.equal(namesStore.getName(lid), 'David');
    assert.equal(namesStore.getFullName(lid), 'David');

    // Once a distinct fullName is set, subsequent setMapping name changes preserve it
    namesStore.setFullName(lid, 'David Beckham');
    namesStore.setMapping(lid, pn, 'Dave');
    assert.equal(namesStore.getName(lid), 'Dave');
    assert.equal(namesStore.getFullName(lid), 'David Beckham');
  });

  it('replaces matching old fullName when migrating a PN entry into an LID entry', () => {
    const lid = '10000000000006@lid';
    const pn = '14085550006@s.whatsapp.net';
    namesStore.setName(pn, null);
    assert.equal(namesStore.getName(pn), 'Player');
    assert.equal(namesStore.getFullName(pn), 'Player');

    namesStore.setMapping(lid, pn, 'Evelyn');
    assert.equal(namesStore.getName(lid), 'Evelyn');
    assert.equal(namesStore.getFullName(lid), 'Evelyn');

    // Migrating a PN entry that has a distinct fullName preserves that distinct fullName
    const lid2 = '10000000000007@lid';
    const pn2 = '14085550007@s.whatsapp.net';
    namesStore.setName(pn2, 'Frank', [], pn2, 'Frank Sinatra');
    namesStore.setMapping(lid2, pn2, 'Frankie');
    assert.equal(namesStore.getName(lid2), 'Frankie');
    assert.equal(namesStore.getFullName(lid2), 'Frank Sinatra');
  });
});
