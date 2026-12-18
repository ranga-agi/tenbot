const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseSide,
  parseSetRatingCommand,
  parseUnsetRatingCommand,
  handleUnsetRating,
  parseFullNameCommand,
  normalizePhoneNumber,
  parseMapLidLine,
  parseMapLidCommand,
  parseAliasCommand,
  handleScoreCommand,
  handleEditScore,
  parseMatchResultExpression,
  handleFreeformScore,
  handlePlayerCommand,
  splitScoreCommandEntries,
  nameFor,
  canUserManagePlayerAlias
} = require('../lib/commands/player');
const groupsConfig = require('../lib/groupsConfig');
const groupCommands = require('../lib/commands/groupCommands');
const namesStore = require('../lib/names');
const stats = require('../lib/stats');
const ratings = require('../lib/ratings');

describe('playerCommands', () => {
  describe('parseSide', () => {
    it('should split partners separated by &, and, +, or hyphen', () => {
      assert.deepEqual(parseSide('Mike & Sara'), ['Mike', 'Sara']);
      assert.deepEqual(parseSide('Mike and Sara'), ['Mike', 'Sara']);
      assert.deepEqual(parseSide('Mike + Sara'), ['Mike', 'Sara']);
      assert.deepEqual(parseSide('Mike-Sara'), ['Mike', 'Sara']);
      assert.deepEqual(parseSide('Mike - Sara'), ['Mike', 'Sara']);
      assert.deepEqual(parseSide('Mike/Sara'), ['Mike', 'Sara']);
      assert.deepEqual(parseSide('Mike / Sara'), ['Mike', 'Sara']);
    });

    it('should return a single player when no delimiter exists', () => {
      assert.deepEqual(parseSide('Roger'), ['Roger']);
    });
  });

  describe('parseUnsetRatingCommand', () => {
    it('should parse command with player name only', () => {
      const res = parseUnsetRatingCommand('!unsetrating Bob');
      assert.deepEqual(res, { name: 'Bob', rating: null });
    });

    it('should parse command with player name and explicit rating', () => {
      const res = parseUnsetRatingCommand('!unsetrating Bob = 3.5');
      assert.deepEqual(res, { name: 'Bob', rating: 3.5 });

      const res2 = parseUnsetRatingCommand('!unsetrating Bob 3.75');
      assert.deepEqual(res2, { name: 'Bob', rating: 3.75 });
    });

    it('should parse self unsetrating', () => {
      const res = parseUnsetRatingCommand('!unsetrating', 'Alice');
      assert.deepEqual(res, { name: 'Alice', rating: null });

      const res2 = parseUnsetRatingCommand('!unsetrating 3.5', 'Alice');
      assert.deepEqual(res2, { name: 'Alice', rating: 3.5 });
    });
  });

  describe('parseFullNameCommand', () => {
    it('should parse command with player name and full name', () => {
      const res = parseFullNameCommand('!setfullname John = Johnathan Smith');
      assert.deepEqual(res, { name: 'John', fullName: 'Johnathan Smith' });

      const res2 = parseFullNameCommand('!fullname John = Johnathan Smith');
      assert.deepEqual(res2, { name: 'John', fullName: 'Johnathan Smith' });

      const resTwoWord = parseFullNameCommand('!setfullname John D = Jonathan Doe');
      assert.deepEqual(resTwoWord, { name: 'John D', fullName: 'Jonathan Doe' });

      const resQuoted = parseFullNameCommand('!setfullname "John D" = "Jonathan Doe"');
      assert.deepEqual(resQuoted, { name: 'John D', fullName: 'Jonathan Doe' });
    });

    it('should parse command for sender when only full name provided', () => {
      const res = parseFullNameCommand('!fullname Johnathan Smith', 'John');
      assert.deepEqual(res, { name: 'John', fullName: 'Johnathan Smith' });
    });

    it('handles two-word WhatsApp names (including NBSP), @mentions, and avoids creating bogus entries when unmatched', async () => {
      const fs = require('node:fs');
      const { GROUPS_FILE } = require('../lib/paths');
      const origNamesRaw = fs.existsSync(namesStore.NAMES_FILE) ? fs.readFileSync(namesStore.NAMES_FILE, 'utf8') : null;
      const origRatingsRaw = fs.existsSync(ratings.RATINGS_FILE) ? fs.readFileSync(ratings.RATINGS_FILE, 'utf8') : null;
      const origGroupsRaw = fs.existsSync(GROUPS_FILE) ? fs.readFileSync(GROUPS_FILE, 'utf8') : null;
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;
      const groupId = '120363403838804888@g.us';
      const adminLid = '888000000001@lid';
      const johnLid = '888000000002@lid';
      const sock = {
        groupMetadata: async () => ({
          id: groupId,
          participants: [
            { id: '14085558001@s.whatsapp.net', lid: adminLid, admin: 'admin' },
            { id: '14085558002@s.whatsapp.net', lid: johnLid, admin: null }
          ]
        })
      };

      try {
        groupsConfig.isSuperAdmin = () => false;
        groupsConfig.saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: false, tennisRecordEnabled: false },
          groups: { [groupId]: { name: 'FullName Test Group', courtBookingEnabled: false, tennisRecordEnabled: false } }
        });
        namesStore.save({
          [adminLid]: { name: 'Admin', fullName: 'Admin', groups: [groupId] },
          // Simulate non-breaking space + double space from WhatsApp contact name
          [johnLid]: { name: 'John\u00A0 D', fullName: 'John\u00A0 D', pn: '14085558002@s.whatsapp.net', groups: [groupId] }
        });
        namesStore.setGroupMembers(groupId, [
          { id: '14085558001@s.whatsapp.net', lid: adminLid, name: 'Admin' },
          { id: '14085558002@s.whatsapp.net', lid: johnLid, name: 'John\u00A0 D' }
        ]);

        const resTwoWord = await handlePlayerCommand(sock, '!setfullname John D = Jonathan Doe', groupId, 'Admin', adminLid);
        assert.match(resTwoWord, /Updated full name for "John\u00A0 D" to "Jonathan Doe"/);
        assert.equal(namesStore.getFullName(johnLid), 'Jonathan Doe');
        assert.equal(namesStore.load()['John D'], undefined);

        const resMention = await handlePlayerCommand(
          sock,
          '!setfullname @John D = Johnny Doe',
          groupId,
          'Admin',
          adminLid,
          null,
          new Map(),
          { mentionedJids: [johnLid] }
        );
        assert.match(resMention, /Updated full name for "John\u00A0 D" to "Johnny Doe"/);
        assert.equal(namesStore.getFullName(johnLid), 'Johnny Doe');

        const resUnmatched = await handlePlayerCommand(sock, '!setfullname Unknown TwoWord = Ghost Player', groupId, 'Admin', adminLid);
        assert.match(resUnmatched, /No registered player matching "Unknown TwoWord" was found/);
        assert.equal(namesStore.load()['Unknown TwoWord'], undefined);
      } finally {
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        const gp = namesStore.getGroupFilePath(groupId);
        if (gp && fs.existsSync(gp)) fs.unlinkSync(gp);
        if (origNamesRaw !== null) fs.writeFileSync(namesStore.NAMES_FILE, origNamesRaw, 'utf8');
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsRaw !== null) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsRaw, 'utf8');
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsRaw !== null) fs.writeFileSync(GROUPS_FILE, origGroupsRaw, 'utf8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });
  });

  describe('parseAliasCommand', () => {
    it('should parse alias addition for self', () => {
      const res = parseAliasCommand('!setalias Johnny', 'John');
      assert.deepEqual(res, { name: 'John', alias: 'Johnny' });

      const resAdd = parseAliasCommand('!addalias Johnny', 'John');
      assert.deepEqual(resAdd, { name: 'John', alias: 'Johnny' });
    });

    it('should parse alias addition for another player', () => {
      const res = parseAliasCommand('!setalias John = Johnny');
      assert.deepEqual(res, { name: 'John', alias: 'Johnny' });

      const resDel = parseAliasCommand('!deletealias John = Johnny');
      assert.deepEqual(resDel, { name: 'John', alias: 'Johnny' });
    });
  });

  describe('!alias and !setalias commands', () => {
    it('should list caller aliases for !alias and named player aliases for !alias <name>', async () => {
      const origGetAllEntries = namesStore.getAllEntries;
      const origFind = namesStore.findIdByNameOrAlias;
      const origResolveId = namesStore.resolveCanonicalId;
      const origGetPn = namesStore.getPnByLid;

      const fakeEntries = [
        { id: '111@lid', name: 'Alice', fullName: 'Alice Wonderland', aliases: ['Ali', 'AW'] },
        { id: '222@lid', name: 'Bob', fullName: 'Robert Smith', aliases: ['Bobby'] }
      ];

      namesStore.getAllEntries = () => fakeEntries;
      namesStore.resolveCanonicalId = (id) => id;
      namesStore.getPnByLid = () => null;
      namesStore.findIdByNameOrAlias = (q) => {
        const lower = String(q).trim().toLowerCase();
        const found = fakeEntries.find(
          (e) =>
            e.id.toLowerCase() === lower ||
            e.name.toLowerCase() === lower ||
            e.fullName.toLowerCase() === lower ||
            e.aliases.some((a) => a.toLowerCase() === lower)
        );
        return found ? { id: found.id, entry: found } : null;
      };

      try {
        const sock = { groupMetadata: async () => ({ participants: [] }) };

        const selfRes = await handlePlayerCommand(sock, '!alias', '120363@g.us', 'Someone', '111@lid');
        assert.match(selfRes, /Aliases for "Alice"/);
        assert.match(selfRes, /Alice \(full name: Alice Wonderland\) \(aliases: Ali, AW\)/);

        const namedRes = await handlePlayerCommand(sock, '!alias Bob', '120363@g.us', 'Alice', '111@lid');
        assert.match(namedRes, /Aliases for "Bob"/);
        assert.match(namedRes, /Bob \(full name: Robert Smith\) \(aliases: Bobby\)/);

        const unknownRes = await handlePlayerCommand(sock, '!alias UnknownPlayer', '120363@g.us', 'Alice', '111@lid');
        assert.match(unknownRes, /No player or alias matching "UnknownPlayer" was found/);

        const noCallerRes = await handlePlayerCommand(sock, '!alias', '120363@g.us', 'Charlie', '999@lid');
        assert.match(noCallerRes, /No aliases recorded for "Charlie"/);
        assert.match(noCallerRes, /!setalias <alias>/);
      } finally {
        namesStore.getAllEntries = origGetAllEntries;
        namesStore.findIdByNameOrAlias = origFind;
        namesStore.resolveCanonicalId = origResolveId;
        namesStore.getPnByLid = origGetPn;
      }
    });

    it('should use !setalias to add an alias and return usage when missing args', async () => {
      const origAdd = namesStore.addAliasForPlayer;
      const calls = [];
      namesStore.addAliasForPlayer = (player, alias, senderJid, chatId) => {
        calls.push({ player, alias, senderJid, chatId });
        return { name: player, aliases: [alias] };
      };

      try {
        const sock = { groupMetadata: async () => ({ participants: [] }) };
        const badRes = await handlePlayerCommand(sock, '!setalias', '120363@g.us', 'Alice', '111@lid');
        assert.match(badRes, /!setalias <alias>/);

        const okRes = await handlePlayerCommand(sock, '!setalias Ali', '120363@g.us', 'Alice', '111@lid');
        assert.match(okRes, /Added alias "Ali" for player "Alice"/);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0], { player: 'Alice', alias: 'Ali', senderJid: '111@lid', chatId: '120363@g.us' });
      } finally {
        namesStore.addAliasForPlayer = origAdd;
      }
    });
  });

  describe('parseSetRatingCommand', () => {
    it('should parse "!setrating 4.0" as self rating', () => {
      const res = parseSetRatingCommand('!setrating 4.0', 'Alice');
      assert.deepEqual(res, { name: 'Alice', rating: 4.0 });
    });

    it('should parse "!setrating John = 3.75"', () => {
      const res = parseSetRatingCommand('!setrating John = 3.75');
      assert.deepEqual(res, { name: 'John', rating: 3.75 });
    });

    it('should parse "!setrating for John 3.5"', () => {
      const res = parseSetRatingCommand('!setrating for John 3.5');
      assert.deepEqual(res, { name: 'John', rating: 3.5 });
    });

    it('should return null for invalid text', () => {
      assert.equal(parseSetRatingCommand('!setrating'), null);
      assert.equal(parseSetRatingCommand('!setrating abc'), null);
    });
  });

  describe('handleScoreCommand', () => {
    it('should accept uneven sides (e.g. 2v1 "Canadian doubles") with def', () => {
      const res = handleScoreCommand('!score Mike & Sara def John 6-4 6-2');
      assert.match(res, /Recorded: Mike & Sara vs John/);
    });

    it('should reject invalid syntax', () => {
      const res = handleScoreCommand('!score Mike won against John');
      assert.match(res, /Couldn't parse that/);
    });

    it('should accept uneven sides with vs', () => {
      const res = handleScoreCommand('!score Mike & Sara vs John 6-4 6-2');
      assert.match(res, /Recorded: Mike & Sara vs John/);
    });

    it('should accept comma and "with" as player-name delimiters, matching the freeform parser', () => {
      assert.match(handleScoreCommand('!score Mike, Sara vs John, Alex 6-4 7-5'), /Recorded: Mike & Sara vs John & Alex/);
      assert.match(handleScoreCommand('!score Mike with Sara def John with Alex 6-4 7-5'), /Recorded: Mike & Sara vs John & Alex/);
    });

    it('should accept "and" as a set separator ("7-5 and 6-4") without it leaking into player names', () => {
      const res = handleScoreCommand('!score Jaideep & Daven vs Gaurav & Mausam 7-5 and 6-4');
      assert.match(res, /Recorded: Jaideep & Daven vs Gaurav & Mausam \(7-5 6-4\)/);
    });

    it('should reject an entire multi-score batch if any entry cannot be parsed', () => {
      const res = handleScoreCommand('!score Mike vs John 6-4 6-2\nAlice won against Bob');
      assert.match(res, /Couldn't parse entry #2/);
      assert.match(res, /No scores were recorded/);
    });

    it('should accept uneven sides within a multi-score batch', () => {
      const res = handleScoreCommand('!score Mike vs John 6-4; Alice & Sara vs Bob 6-2');
      assert.match(res, /Recorded 2 match scores/);
      assert.match(res, /Alice & Sara vs Bob/);
    });

    it('should record multiple period-separated scores while preserving vs., initials, and numbered prefixes', () => {
      const res = handleScoreCommand('!score Mike vs. John 6-4 6-2. Alice v. Bob 6-3 7-5.');
      assert.match(res, /Recorded 2 match scores/);
      assert.match(res, /1\. Mike vs John \(6-4 6-2\)/);
      assert.match(res, /2\. Alice vs Bob \(6-3 7-5\)/);

      const badRes = handleScoreCommand('!score Mike vs John 6-4. Alice won against Bob');
      assert.match(badRes, /Couldn\'t parse entry #2/);
      assert.match(badRes, /No scores were recorded/);
    });

    it('should parse "!score A/B vs C/D : 6-2" and resolve players cleanly without leaking punctuation', () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const { DATA_DIR } = require('../lib/paths');
      const GROUP_ID = '120363403838804992@g.us';
      const scoreFile = stats.getScoresFilePath(GROUP_ID);
      const NAMES_FILE = path.join(DATA_DIR, 'names.json');
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      const groupNamesFile = namesStore.getGroupFilePath(GROUP_ID);

      const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
      const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
      const origGroupNamesRaw = groupNamesFile && fs.existsSync(groupNamesFile) ? fs.readFileSync(groupNamesFile, 'utf-8') : null;

      try {
        if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
        namesStore.setName('101@lid', 'A');
        namesStore.setName('102@lid', 'B');
        namesStore.setName('103@lid', 'C');
        namesStore.setName('104@lid', 'D');
        namesStore.setGroupMembers(GROUP_ID, [
          { lid: '101@lid' },
          { lid: '102@lid' },
          { lid: '103@lid' },
          { lid: '104@lid' }
        ]);

        const res = handleScoreCommand('!score A/B vs C/D : 6-2', GROUP_ID);
        assert.match(res, /Recorded: A & B vs C & D \(6-2\)/);

        const saved = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
        assert.equal(saved.length, 1);
        assert.deepEqual(saved[0].winners, ['101@lid', '102@lid']);
        assert.deepEqual(saved[0].losers, ['103@lid', '104@lid']);
        assert.deepEqual(saved[0].sets, [[6, 2]]);
        assert.equal(saved[0].loser, 'C & D');

        const batchRes = handleScoreCommand(
          '!score Court 1: A/B vs C/D : 6-4\nCourt 2: @101/@102 beat @103/@104 - 6-3',
          GROUP_ID,
          { mentionedJids: ['101@lid', '102@lid', '103@lid', '104@lid'] }
        );
        assert.match(batchRes, /Recorded 2 match scores:/);
        assert.match(batchRes, /1\. A & B vs C & D \(6-4\)/);
        assert.match(batchRes, /2\. A & B vs C & D \(6-3\)/);
      } finally {
        if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
        if (origGroupNamesRaw !== null && groupNamesFile) fs.writeFileSync(groupNamesFile, origGroupNamesRaw);
        else if (groupNamesFile && fs.existsSync(groupNamesFile)) fs.unlinkSync(groupNamesFile);
        if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
        else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
        namesStore.reload();
        if (origRatingsRaw !== null) ratings.save(JSON.parse(origRatingsRaw));
        else if (fs.existsSync(RATINGS_FILE)) {
          fs.unlinkSync(RATINGS_FILE);
          ratings.save({ players: {} });
        }
      }
    });

    it('formats tapered 4.0+ win updates cleanly in score confirmations without showing ▲ 0.00', () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const { DATA_DIR } = require('../lib/paths');
      const namesStore = require('../lib/names');
      const ratings = require('../lib/ratings');
      const stats = require('../lib/stats');
      const GROUP_ID = '120363999000112233@g.us';
      const NAMES_FILE = path.join(DATA_DIR, 'names.json');
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      const scoreFile = stats.getScoresFilePath(GROUP_ID);
      const groupNamesFile = namesStore.getGroupFilePath(GROUP_ID);

      const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
      const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
      const origGroupNamesRaw = (groupNamesFile && fs.existsSync(groupNamesFile)) ? fs.readFileSync(groupNamesFile, 'utf-8') : null;
      const origScoresRaw = fs.existsSync(scoreFile) ? fs.readFileSync(scoreFile, 'utf-8') : null;

      try {
        namesStore.save({
          '401@lid': { name: 'Elena', fullName: 'Elena', groups: { [GROUP_ID]: {} } },
          '402@lid': { name: 'Marcus', fullName: 'Marcus', groups: { [GROUP_ID]: {} } }
        });
        ratings.save({
          players: {
            '401@lid': { rating: 4.2, locallyModified: true },
            '402@lid': { rating: 4.2, locallyModified: true }
          }
        });

        const msg = handleScoreCommand('!score Elena vs Marcus 6-4', GROUP_ID);
        // Elena moves 4.200 -> 4.204 (visually 4.20 -> 4.20 (▲ <0.01)), Marcus drops full -0.020
        assert.match(msg, /Elena: 4\.20 → 4\.20 \(▲ <0\.01\)/);
        assert.match(msg, /Marcus: 4\.20 → 4\.18 \(▼ 0\.02\)/);
        assert.equal(ratings.getRating('401@lid', null, GROUP_ID), 4.204);
      } finally {
        if (origScoresRaw !== null) fs.writeFileSync(scoreFile, origScoresRaw);
        else if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
        if (origGroupNamesRaw !== null && groupNamesFile) fs.writeFileSync(groupNamesFile, origGroupNamesRaw);
        else if (groupNamesFile && fs.existsSync(groupNamesFile)) fs.unlinkSync(groupNamesFile);
        if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
        else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
        namesStore.reload();
        if (origRatingsRaw !== null) ratings.save(JSON.parse(origRatingsRaw));
        else if (fs.existsSync(RATINGS_FILE)) {
          fs.unlinkSync(RATINGS_FILE);
          ratings.save({ players: {} });
        }
      }
    });
  });

  describe('splitScoreCommandEntries', () => {
    it('should split entries on newlines and semicolons and strip prefixes/headers', () => {
      assert.deepEqual(
        splitScoreCommandEntries('Mike vs John 6-4; Alice vs Bob 6-3 6-2'),
        ['Mike vs John 6-4', 'Alice vs Bob 6-3 6-2']
      );

      assert.deepEqual(
        splitScoreCommandEntries(
          'Set 1:\n- Court 1: Mike & Sara vs John & Alex 6-4 4-6\n2. Match 2: Alice vs Bob 6-3 7-5\n• C3: Charlie def Dave 6-1'
        ),
        [
          'Mike & Sara vs John & Alex 6-4 4-6',
          'Alice vs Bob 6-3 7-5',
          'Charlie def Dave 6-1'
        ]
      );

      assert.deepEqual(
        splitScoreCommandEntries('  1) Roger vs Rafa 6-4 6-4  \n  Round 2: \n  Novak vs Andy 7-5 6-3 '),
        ['Roger vs Rafa 6-4 6-4', 'Novak vs Andy 7-5 6-3']
      );
    });

    it('should split entries on periods while preserving abbreviations, initials, numbered prefixes, and JIDs', () => {
      assert.deepEqual(
        splitScoreCommandEntries('Mike vs John 6-4. Alice vs Bob 6-3 6-2.'),
        ['Mike vs John 6-4', 'Alice vs Bob 6-3 6-2']
      );

      assert.deepEqual(
        splitScoreCommandEntries('Mike vs. John 6-4. Alice v. Bob 6-3. Carol def. Dave 6-2. Eve d. Frank 6-1'),
        ['Mike vs. John 6-4', 'Alice v. Bob 6-3', 'Carol def. Dave 6-2', 'Eve d. Frank 6-1']
      );

      assert.deepEqual(
        splitScoreCommandEntries('1. Mike P. vs John K. (6-4, 7-5). 2. Dr. Alice vs Mr. Bob 7-6(4). 3. A.J. vs B.K. 6-6 (10-7 tiebreaker)'),
        ['Mike P. vs John K. (6-4, 7-5)', 'Dr. Alice vs Mr. Bob 7-6(4)', 'A.J. vs B.K. 6-6 (10-7 tiebreaker)']
      );

      assert.deepEqual(
        splitScoreCommandEntries('Court 1. Mike vs John 6-4.Alice vs Bob 6-3; Charlie vs Dave 6-2'),
        ['Mike vs John 6-4', 'Alice vs Bob 6-3', 'Charlie vs Dave 6-2']
      );

      assert.deepEqual(
        splitScoreCommandEntries('Set 1. Mike vs John 6-4. 123@s.whatsapp.net vs 456@s.whatsapp.net 6-3'),
        ['Mike vs John 6-4', '123@s.whatsapp.net vs 456@s.whatsapp.net 6-3']
      );
    });
  });

  describe('parseMatchResultExpression', () => {
    it('should parse vs, vs., versus, and v. preserving order and format=vs', () => {
      const resDef = parseMatchResultExpression('Mike def John 6-4 6-2');
      assert.deepEqual(resDef, { winners: ['Mike'], losers: ['John'], sets: [[6, 4], [6, 2]], format: 'vs' });

      const resA = parseMatchResultExpression('Mike vs John 6-4 6-2');
      assert.deepEqual(resA, { winners: ['Mike'], losers: ['John'], sets: [[6, 4], [6, 2]], format: 'vs' });

      const resSplit = parseMatchResultExpression('Mike vs John 6-4 4-6');
      assert.deepEqual(resSplit, { winners: ['Mike'], losers: ['John'], sets: [[6, 4], [4, 6]], format: 'vs' });

      const resDoubles = parseMatchResultExpression('Mike & Sara vs. John & Alex 4-6 6-3 10-8');
      assert.deepEqual(resDoubles, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[4, 6], [6, 3], [10, 8]],
        format: 'vs'
      });

      const resReversedSplit = parseMatchResultExpression('Mike versus John 6-4 3-6 7-6(4)');
      assert.deepEqual(resReversedSplit, { winners: ['Mike'], losers: ['John'], sets: [[6, 4], [3, 6], [7, 6]], format: 'vs' });

      const resVDot = parseMatchResultExpression('Alice v. Bob 3-6 6-4 6-7(5)');
      assert.deepEqual(resVDot, { winners: ['Alice'], losers: ['Bob'], sets: [[3, 6], [6, 4], [6, 7]], format: 'vs' });
    });

    it('should parse comma-separated scores, parenthesized scores, and hyphenated doubles sides', () => {
      const resComma = parseMatchResultExpression('Mike & Sara vs John & Alex 6-4, 7-5');
      assert.deepEqual(resComma, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[6, 4], [7, 5]],
        format: 'vs'
      });

      const resParens = parseMatchResultExpression('Mike & Sara vs John & Alex (6-4 7-5)');
      assert.deepEqual(resParens, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[6, 4], [7, 5]],
        format: 'vs'
      });

      const resParensCommaTiebreak = parseMatchResultExpression('Mike & Sara vs John & Alex (7-6(4), 6-4)');
      assert.deepEqual(resParensCommaTiebreak, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[7, 6], [6, 4]],
        format: 'vs'
      });

      const resHyphenPlayers = parseMatchResultExpression('Mike-Sara vs John-Alex 6-4 7-5');
      assert.deepEqual(resHyphenPlayers, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[6, 4], [7, 5]],
        format: 'vs'
      });

      const resCombined = parseMatchResultExpression('Mike-Sara vs John-Alex (6-4, 7-5)');
      assert.deepEqual(resCombined, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[6, 4], [7, 5]],
        format: 'vs'
      });

      const resSlashPlayers = parseMatchResultExpression('Mike/Sara vs John/Alex 6-4 7-5');
      assert.deepEqual(resSlashPlayers, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[6, 4], [7, 5]],
        format: 'vs'
      });

      const resSlashSpaced = parseMatchResultExpression('Mike / Sara beat John / Alex (6-4, 7-5)');
      assert.deepEqual(resSlashSpaced, {
        winners: ['Mike', 'Sara'],
        losers: ['John', 'Alex'],
        sets: [[6, 4], [7, 5]],
        format: 'vs'
      });

      const resTiedTiebreaker = parseMatchResultExpression('Joe and Rajah vs Mark and Karan 6-6 (10-7 tiebreaker)');
      assert.deepEqual(resTiedTiebreaker, {
        winners: ['Joe', 'Rajah'],
        losers: ['Mark', 'Karan'],
        sets: [[7, 6]],
        format: 'vs'
      });

      const resTiedTiebreakerLoss = parseMatchResultExpression('Joe and Rajah vs Mark and Karan 6-6 (7-10 tiebreaker)');
      assert.deepEqual(resTiedTiebreakerLoss, {
        winners: ['Joe', 'Rajah'],
        losers: ['Mark', 'Karan'],
        sets: [[6, 7]],
        format: 'vs'
      });

      const resSevenSixTiebreaker = parseMatchResultExpression('Joe and Rajah vs Mark and Karan 7-6 (10-7 tb)');
      assert.deepEqual(resSevenSixTiebreaker, {
        winners: ['Joe', 'Rajah'],
        losers: ['Mark', 'Karan'],
        sets: [[7, 6]],
        format: 'vs'
      });

      const resThirdSetTiebreaker = parseMatchResultExpression('Joe and Rajah vs Mark and Karan 6-4 4-6 (10-7 tiebreaker)');
      assert.deepEqual(resThirdSetTiebreaker, {
        winners: ['Joe', 'Rajah'],
        losers: ['Mark', 'Karan'],
        sets: [[6, 4], [4, 6], [10, 7]],
        format: 'vs'
      });
    });

    it('should parse scores preceded by colon, equals, or spaced dash separators', () => {
      assert.deepEqual(parseMatchResultExpression('A/B vs C/D : 6-2'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2]],
        format: 'vs'
      });
      assert.deepEqual(parseMatchResultExpression('A/B vs C/D: 6-2 6-4'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2], [6, 4]],
        format: 'vs'
      });
      assert.deepEqual(parseMatchResultExpression('A/B vs C/D:6-2'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2]],
        format: 'vs'
      });
      assert.deepEqual(parseMatchResultExpression('A/B vs C/D:(6-2, 6-4)'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2], [6, 4]],
        format: 'vs'
      });
      assert.deepEqual(parseMatchResultExpression('A/B beat C/D - 6-2'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2]],
        format: 'vs'
      });
      assert.deepEqual(parseMatchResultExpression('A/B vs C/D : 6:2'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2]],
        format: 'vs'
      });
      assert.deepEqual(parseMatchResultExpression('A/B vs C/D 6:2'), {
        winners: ['A', 'B'],
        losers: ['C', 'D'],
        sets: [[6, 2]],
        format: 'vs'
      });
    });

    it('should preserve a registered hyphenated player name in chat when matched as a single player', () => {
      const origFind = namesStore.findIdByNameOrAlias;
      namesStore.findIdByNameOrAlias = (name) => {
        if (name === 'Mary-Jane') return { id: 'mj@lid', entry: { name: 'Mary-Jane' } };
        if (name === 'Bob') return { id: 'bob@lid', entry: { name: 'Bob' } };
        return null;
      };
      try {
        const res = parseMatchResultExpression('Mary-Jane vs Bob 6-4 7-5', '120363@g.us');
        assert.deepEqual(res, {
          winners: ['Mary-Jane'],
          losers: ['Bob'],
          sets: [[6, 4], [7, 5]],
          format: 'vs'
        });
      } finally {
        namesStore.findIdByNameOrAlias = origFind;
      }
    });
  });

  describe('handleEditScore', () => {
    it('should support parenthesized and comma-separated scores as well as hyphenated sides', async () => {
      const origFindMatch = stats.findMatchByIdOrIndex;
      const origUpdateMatch = stats.updateMatch;
      const updates = [];

      const fakeMatch = {
        id: 'm_test_1',
        winner: 'Alice',
        loser: 'Bob',
        winners: ['Alice'],
        losers: ['Bob'],
        score: '6-4 6-4',
        sets: [[6, 4], [6, 4]]
      };
      stats.findMatchByIdOrIndex = () => fakeMatch;
      stats.updateMatch = (id, upd) => {
        updates.push({ id, upd });
        return { ...fakeMatch, ...upd };
      };

      try {
        const sock = { groupMetadata: async () => ({ participants: [] }) };
        const resScoreOnly = await handleEditScore(sock, '120363@g.us', 'alice@s.whatsapp.net', 'Alice', '#1 (6-4, 7-5)');
        assert.match(resScoreOnly, /Updated match score/);
        assert.deepEqual(updates[0].upd.sets, [[6, 4], [7, 5]]);
        assert.equal(updates[0].upd.score, '6-4 7-5');

        const resFull = await handleEditScore(sock, '120363@g.us', 'alice@s.whatsapp.net', 'Alice', '#1 Mike-Sara vs John-Alex (6-4 7-5)');
        assert.match(resFull, /Updated match score/);
        assert.deepEqual(updates[1].upd.winners, ['Mike', 'Sara']);
        assert.deepEqual(updates[1].upd.losers, ['John', 'Alex']);
        assert.deepEqual(updates[1].upd.sets, [[6, 4], [7, 5]]);

        const resColonFull = await handleEditScore(sock, '120363@g.us', 'alice@s.whatsapp.net', 'Alice', '#1 A/B vs C/D : 7-5');
        assert.match(resColonFull, /Updated match score/);
        assert.deepEqual(updates[2].upd.winners, ['A', 'B']);
        assert.deepEqual(updates[2].upd.losers, ['C', 'D']);
        assert.deepEqual(updates[2].upd.sets, [[7, 5]]);

        const resColonScoreOnly = await handleEditScore(sock, '120363@g.us', 'alice@s.whatsapp.net', 'Alice', '#1 : 6-2');
        assert.match(resColonScoreOnly, /Updated match score/);
        assert.deepEqual(updates[3].upd.sets, [[6, 2]]);
        assert.equal(updates[3].upd.score, '6-2');
      } finally {
        stats.findMatchByIdOrIndex = origFindMatch;
        stats.updateMatch = origUpdateMatch;
      }
    });
  });

  describe('nameFor', () => {
    it('should format phone number digits if no registered name exists', () => {
      const formatted = nameFor('14085551234@s.whatsapp.net');
      assert.match(formatted, /1234/);
    });

    it('should return "Player" or digits for bare numbers', () => {
      const formatted = nameFor('9999@s.whatsapp.net');
      assert.match(formatted, /9999/);
    });
  });

  describe('canUserManagePlayerAlias', () => {
    it('should allow user to manage alias for themselves', async () => {
      const sock = {};
      const res = await canUserManagePlayerAlias(sock, '120363@g.us', '123@s.whatsapp.net', 'Alice', 'Alice');
      assert.equal(res, true);

      const res2 = await canUserManagePlayerAlias(sock, '120363@g.us', '123@s.whatsapp.net', 'Alice', 'me');
      assert.equal(res2, true);
    });
  });

  describe('tennisRecord configuration commands', () => {
    it('should display configuration via !trconfig', async () => {
      const sock = {
        groupMetadata: async () => ({ participants: [] })
      };
      const res = await handlePlayerCommand(sock, '!trconfig', '120363@g.us', 'Alice', '123@s.whatsapp.net');
      assert.ok(res);
      assert.match(res, /TennisRecord Configuration/);
      assert.match(res, /URL/);
      assert.match(res, /Timeout/);
      assert.match(res, /Not-Found Recheck Interval/);
    });

    it('should display cert status via !certstatus', async () => {
      const sock = {
        groupMetadata: async () => ({ participants: [] })
      };
      const res = await handlePlayerCommand(sock, '!certstatus', '120363@g.us', 'Alice', '123@s.whatsapp.net');
      assert.ok(res);
      assert.match(res, /TennisRecord SSL certificate check status/);
    });

    it('should admin-update notFoundRefreshIntervalDays via !trconfig without affecting Tennis Desk', async () => {
      const fs = require('node:fs');
      const tennisRecordConfig = require('../lib/ratingProviders/tennisRecordConfig');
      const tennisDeskConfig = require('../lib/ratingProviders/tennisDeskConfig');
      const { TENNIS_RECORD_FILE } = require('../lib/paths');

      const TR_GROUP = '120363403838804778@g.us';
      const origRecordRaw = fs.existsSync(TENNIS_RECORD_FILE) ? fs.readFileSync(TENNIS_RECORD_FILE, 'utf8') : null;
      const origTdNotFoundDays = tennisDeskConfig.getNotFoundRefreshIntervalDays();
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;
      const metaCache = groupCommands.getGroupMetadataCache();
      const origMetaTr = metaCache.get(TR_GROUP);
      const trMeta = {
        id: TR_GROUP,
        subject: 'TR Test Group',
        participants: [
          { id: 'admin_tr@lid', admin: 'admin' },
          { id: 'member_tr@lid', admin: null }
        ]
      };
      const sock = {
        groupMetadata: async () => trMeta
      };

      try {
        groupsConfig.isSuperAdmin = () => false;
        metaCache.set(TR_GROUP, trMeta);

        const invalidRes = await handlePlayerCommand(sock, '!trconfig set notFoundRefreshIntervalDays=0', TR_GROUP, 'Admin', 'admin_tr@lid');
        assert.match(invalidRes, /Invalid notFoundRefreshIntervalDays/);

        const updatedRes = await handlePlayerCommand(sock, '!trconfig set notFoundRefreshIntervalDays=49', TR_GROUP, 'Admin', 'admin_tr@lid');
        assert.match(updatedRes, /Updated TennisRecord configuration/);
        assert.match(updatedRes, /49 days/);
        assert.equal(tennisRecordConfig.getNotFoundRefreshIntervalDays(), 49);
        assert.equal(tennisDeskConfig.getNotFoundRefreshIntervalDays(), origTdNotFoundDays);
      } finally {
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        if (origMetaTr) metaCache.set(TR_GROUP, origMetaTr);
        else metaCache.delete(TR_GROUP);
        if (origRecordRaw !== null) fs.writeFileSync(TENNIS_RECORD_FILE, origRecordRaw, 'utf8');
        else if (fs.existsSync(TENNIS_RECORD_FILE)) fs.unlinkSync(TENNIS_RECORD_FILE);
        tennisRecordConfig.reloadConfig();
      }
    });
  });

  describe('tennisDesk configuration commands', () => {
    it('should view and admin-update configuration via !tdconfig without affecting TennisRecord', async () => {
      const fs = require('node:fs');
      const tennisDeskConfig = require('../lib/ratingProviders/tennisDeskConfig');
      const tennisRecordConfig = require('../lib/ratingProviders/tennisRecordConfig');
      const { TENNIS_DESK_FILE } = require('../lib/paths');

      const TD_GROUP = '120363403838804777@g.us';
      const origDeskRaw = fs.existsSync(TENNIS_DESK_FILE) ? fs.readFileSync(TENNIS_DESK_FILE, 'utf8') : null;
      const origTrTimeout = tennisRecordConfig.getTimeout();
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;
      const metaCache = groupCommands.getGroupMetadataCache();
      const origMetaTd = metaCache.get(TD_GROUP);
      const tdMeta = {
        id: TD_GROUP,
        subject: 'TD Test Group',
        participants: [
          { id: 'admin_td@lid', admin: 'admin' },
          { id: 'member_td@lid', admin: null }
        ]
      };
      const sock = {
        groupMetadata: async () => tdMeta
      };

      try {
        groupsConfig.isSuperAdmin = () => false;
        metaCache.set(TD_GROUP, tdMeta);
        const viewRes = await handlePlayerCommand(sock, '!tdconfig', TD_GROUP, 'Member', 'member_td@lid');
        assert.match(viewRes, /The Tennis Desk Configuration/);
        assert.match(viewRes, /Request Pacing/);
        assert.match(viewRes, /Not-Found Recheck Interval/);

        const deniedRes = await handlePlayerCommand(sock, '!tdconfig set timeout=12000', TD_GROUP, 'Member', 'member_td@lid');
        assert.match(deniedRes, /Only group admins can update The Tennis Desk configuration/);

        const invalidDaysRes = await handlePlayerCommand(sock, '!tdconfig set notFoundRefreshIntervalDays=0', TD_GROUP, 'Admin', 'admin_td@lid');
        assert.match(invalidDaysRes, /Invalid notFoundRefreshIntervalDays/);

        const nanDaysRes = await handlePlayerCommand(sock, '!tdconfig set notFoundRefreshIntervalDays=abc', TD_GROUP, 'Admin', 'admin_td@lid');
        assert.match(nanDaysRes, /Invalid notFoundRefreshIntervalDays/);

        const updatedRes = await handlePlayerCommand(sock, '!tdconfig set minGapMs=2200', TD_GROUP, 'Admin', 'admin_td@lid');
        assert.match(updatedRes, /Updated The Tennis Desk configuration/);
        assert.match(updatedRes, /2200ms min gap/);
        assert.equal(tennisDeskConfig.getMinGapMs(), 2200);
        assert.equal(tennisRecordConfig.getTimeout(), origTrTimeout);

        const origTrNotFoundDays = tennisRecordConfig.getNotFoundRefreshIntervalDays();
        const notFoundRes = await handlePlayerCommand(sock, '!tdconfig set notFoundRefreshIntervalDays=21', TD_GROUP, 'Admin', 'admin_td@lid');
        assert.match(notFoundRes, /Updated The Tennis Desk configuration/);
        assert.match(notFoundRes, /21 days/);
        assert.equal(tennisDeskConfig.getNotFoundRefreshIntervalDays(), 21);
        assert.equal(tennisRecordConfig.getNotFoundRefreshIntervalDays(), origTrNotFoundDays);
      } finally {
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        if (origMetaTd) metaCache.set(TD_GROUP, origMetaTd);
        else metaCache.delete(TD_GROUP);
        if (origDeskRaw !== null) fs.writeFileSync(TENNIS_DESK_FILE, origDeskRaw, 'utf8');
        else if (fs.existsSync(TENNIS_DESK_FILE)) fs.unlinkSync(TENNIS_DESK_FILE);
        tennisDeskConfig.reloadConfig();
      }
    });
  });

  describe('WhatsApp mention (@digits) resolution across namesStore, ratings, and freeform scores', () => {
    it('should resolve @digits mentions and freeform score reports to canonical LIDs and display names', () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const { DATA_DIR } = require('../lib/paths');
      const GROUP_ID = '120363403838804991@g.us';
      const scoreFile = stats.getScoresFilePath(GROUP_ID);
      const NAMES_FILE = path.join(DATA_DIR, 'names.json');
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      const groupNamesFile = namesStore.getGroupFilePath(GROUP_ID);

      const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
      const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
      const origGroupNamesRaw = groupNamesFile && fs.existsSync(groupNamesFile) ? fs.readFileSync(groupNamesFile, 'utf-8') : null;

      try {
        if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
        namesStore.setName('111000111@lid', 'FFAlpha', [], '14085551111@s.whatsapp.net');
        namesStore.setName('12213414@lid', 'FFBravo', [], '14085552222@s.whatsapp.net');
        namesStore.setName('2131312313@lid', 'FFCharlie', [], '14085553333@s.whatsapp.net');
        namesStore.setName('1231233@lid', 'FFDelta', [], '14085554444@s.whatsapp.net');
        namesStore.setGroupMembers(GROUP_ID, [
          { lid: '111000111@lid', id: '14085551111@s.whatsapp.net' },
          { lid: '12213414@lid', id: '14085552222@s.whatsapp.net' },
          { lid: '2131312313@lid', id: '14085553333@s.whatsapp.net' },
          { lid: '1231233@lid', id: '14085554444@s.whatsapp.net' }
        ]);

        // namesStore.findIdByNameOrAlias should strip @ and resolve LID / PN mentions
        assert.equal(namesStore.findIdByNameOrAlias('@12213414', GROUP_ID)?.id, '12213414@lid');
        assert.equal(namesStore.findIdByNameOrAlias('@14085552222', GROUP_ID)?.id, '12213414@lid');

        // ratings.setRating with @digits should store under <digits>@lid, not literal '@digits'
        ratings.setRating('@12213414', 3.75);
        assert.equal(ratings.load().players['@12213414'], undefined);
        assert.equal(ratings.getRating('12213414@lid'), 3.75);

        // Free-form score report with bidi isolates & @mentions
        const msgText = 'FFAlpha & \u2068@12213414\u2069 beat @2131312313 & @1231233 7-5';
        const reply = handleFreeformScore(
          [msgText],
          GROUP_ID,
          'FFAlpha',
          new Map(),
          null,
          {
            senderJid: '111000111@lid',
            mentionedJids: ['12213414@lid', '2131312313@lid', '1231233@lid']
          }
        );
        assert.ok(reply);
        assert.match(reply, /Recorded: FFAlpha & FFBravo vs FFCharlie & FFDelta \(7-5\)/);

        const saved = JSON.parse(fs.readFileSync(scoreFile, 'utf-8'));
        assert.deepEqual(saved[0].winners, ['111000111@lid', '12213414@lid']);
        assert.deepEqual(saved[0].losers, ['2131312313@lid', '1231233@lid']);
      } finally {
        if (fs.existsSync(scoreFile)) fs.unlinkSync(scoreFile);
        if (origGroupNamesRaw !== null && groupNamesFile) fs.writeFileSync(groupNamesFile, origGroupNamesRaw);
        else if (groupNamesFile && fs.existsSync(groupNamesFile)) fs.unlinkSync(groupNamesFile);
        if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
        else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
        namesStore.reload();
        if (origRatingsRaw !== null) ratings.save(JSON.parse(origRatingsRaw));
        else if (fs.existsSync(RATINGS_FILE)) {
          fs.unlinkSync(RATINGS_FILE);
          ratings.save({ players: {} });
        }
      }
    });
  });

  describe('!maplid / !setlid / !mapphone phone-to-LID mapping command', () => {
    it('normalizes phone numbers and parses single-line and multi-line batch inputs', () => {
      assert.deepEqual(normalizePhoneNumber('(408) 555-1234'), {
        e164: '+14085551234',
        pnJid: '14085551234@s.whatsapp.net',
        digits: '14085551234'
      });
      assert.deepEqual(normalizePhoneNumber('\u202A+44 7700 900123\u202C'), {
        e164: '+447700900123',
        pnJid: '447700900123@s.whatsapp.net',
        digits: '447700900123'
      });
      assert.equal(normalizePhoneNumber('12345'), null);

      assert.equal(parseMapLidLine('John Doe = +14085551234')?.name, 'John Doe');
      assert.equal(parseMapLidLine('+14085551234 = John Doe')?.name, 'John Doe');
      assert.equal(parseMapLidLine('John Doe (408) 555-1234')?.e164, '+14085551234');
      assert.equal(parseMapLidLine('John, Jr., +447700900123')?.name, 'John, Jr.');
      assert.equal(parseMapLidLine('John 2 4085551234')?.name, 'John 2');
      assert.ok(parseMapLidLine('Player = +14085551234')?.error);

      const batch = parseMapLidCommand(
        '!mapphone\nAlice Smith = +14085551111\nBob Lee, (408) 555-2222\nbad line'
      );
      assert.equal(batch.entries.length, 2);
      assert.equal(batch.entries[0].name, 'Alice Smith');
      assert.equal(batch.entries[1].name, 'Bob Lee');
      assert.equal(batch.entries[1].pnJid, '14085552222@s.whatsapp.net');
      assert.equal(batch.errors.length, 1);
    });

    it('enforces admin/superadmin permission, resolves LIDs via sock.onWhatsApp, and saves names under LID in names.json', async () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const { DATA_DIR } = require('../lib/paths');
      const GROUP_A = '120363403838804992@g.us';
      const GROUP_B = '120363403838804993@g.us';
      const NAMES_FILE = path.join(DATA_DIR, 'names.json');
      const groupAFile = namesStore.getGroupFilePath(GROUP_A);
      const groupBFile = namesStore.getGroupFilePath(GROUP_B);

      const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
      const origGroupARaw = groupAFile && fs.existsSync(groupAFile) ? fs.readFileSync(groupAFile, 'utf-8') : null;
      const origGroupBRaw = groupBFile && fs.existsSync(groupBFile) ? fs.readFileSync(groupBFile, 'utf-8') : null;
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;
      const origIsGroupAllowed = groupsConfig.isGroupAllowed;
      const origGetGroupConfig = groupsConfig.getGroupConfig;
      const metaCache = groupCommands.getGroupMetadataCache();
      const origMetaA = metaCache.get(GROUP_A);
      const origMetaB = metaCache.get(GROUP_B);

      try {
        groupsConfig.isSuperAdmin = (jid) => jid === '999999999@lid';
        groupsConfig.isGroupAllowed = (gId) => gId === GROUP_A || gId === GROUP_B;
        groupsConfig.getGroupConfig = (gId) => ({ name: gId === GROUP_A ? 'Group A' : 'Group B' });

        metaCache.set(GROUP_A, {
          id: GROUP_A,
          subject: 'Group A',
          participants: [
            { id: 'adminA@lid', lid: 'adminA@lid', admin: 'admin' },
            { id: 'memberA@lid', lid: 'memberA@lid', admin: null },
            { id: '7777777777@lid', lid: '7777777777@lid', admin: null }
          ]
        });
        metaCache.set(GROUP_B, {
          id: GROUP_B,
          subject: 'Group B',
          participants: [
            { id: '8888888888@lid', lid: '8888888888@lid', admin: null }
          ]
        });

        // Seed placeholder "Player" entry with pn: null in GROUP_A and another player in GROUP_B
        namesStore.setName('7777777777@lid', 'Player', ['OldAlias'], null);
        namesStore.setGroupMembers(GROUP_A, metaCache.get(GROUP_A).participants);
        namesStore.setName('8888888888@lid', 'Other Group Player', [], null);
        namesStore.setGroupMembers(GROUP_B, metaCache.get(GROUP_B).participants);

        const sock = {
          groupFetchAllParticipating: async () => ({
            [GROUP_A]: metaCache.get(GROUP_A),
            [GROUP_B]: metaCache.get(GROUP_B)
          }),
          groupMetadata: async (gId) => metaCache.get(gId),
          onWhatsApp: async (...phones) => {
            const out = [];
            for (const p of phones) {
              if (p === '+14085557777') {
                out.push({ jid: '14085557777@s.whatsapp.net', exists: true, lid: '7777777777@lid' });
              } else if (p === '+14085558888') {
                out.push({ jid: '14085558888@s.whatsapp.net', exists: true, lid: '8888888888@lid' });
              } else if (p === '+14085556666') {
                out.push({ jid: '14085556666@s.whatsapp.net', exists: true, lid: '6666666666@lid' });
              }
            }
            return out;
          }
        };

        // 1. Regular non-admin member is rejected
        const nonAdminRes = await handlePlayerCommand(
          sock,
          '!maplid Karthi Velu = +14085557777',
          GROUP_A,
          'Member',
          'memberA@lid'
        );
        assert.match(nonAdminRes, /Only group admins or the bot superadmin/);

        // 2. Group admin in GROUP_A replaces "Player" placeholder & pn: null, preserving aliases
        const adminRes = await handlePlayerCommand(
          sock,
          '!maplid Karthi Velu = (408) 555-7777',
          GROUP_A,
          'AdminA',
          'adminA@lid'
        );
        assert.match(adminRes, /Mapped \*Karthi Velu\* \(\+14085557777\) → `7777777777@lid`/);
        assert.equal(namesStore.getName('7777777777@lid'), 'Karthi Velu');
        assert.equal(namesStore.getFullName('7777777777@lid'), 'Karthi Velu');
        assert.equal(namesStore.getPnByLid('7777777777@lid'), '14085557777@s.whatsapp.net');
        assert.ok(namesStore.getAliases('7777777777@lid').includes('OldAlias'));
        assert.equal(namesStore.findIdByNameOrAlias('Karthi Velu', GROUP_A)?.id, '7777777777@lid');

        // 3. Group A admin cannot overwrite a player belonging exclusively to Group B
        const crossGroupRes = await handlePlayerCommand(
          sock,
          '!maplid Hijack Name = +14085558888',
          GROUP_A,
          'AdminA',
          'adminA@lid'
        );
        assert.match(crossGroupRes, /belongs to another group you do not admin/);
        assert.equal(namesStore.getName('8888888888@lid'), 'Other Group Player');

        // 4. Superadmin via DM can batch-map across groups (including unresolved phone reporting)
        const superBatchRes = await handlePlayerCommand(
          sock,
          '!setlid\nVicky Sharma = +14085556666\nGroup B Update = +14085558888\nMissing User = +14085550000',
          '999999999@lid',
          'SuperAdmin',
          '999999999@lid'
        );
        assert.match(superBatchRes, /Mapped 2 player\(s\) to LID/);
        assert.match(superBatchRes, /Vicky Sharma/);
        assert.match(superBatchRes, /6666666666@lid/);
        assert.match(superBatchRes, /Could not resolve a WhatsApp LID for "Missing User"/);
        assert.equal(namesStore.getName('6666666666@lid'), 'Vicky Sharma');
        assert.equal(namesStore.getName('8888888888@lid'), 'Group B Update');

        // 5. Group admin via DM with --group flag
        const adminDmRes = await handlePlayerCommand(
          sock,
          '!linkphone Karthi V = 408-555-7777 --group="Group A"',
          'adminA@lid',
          'AdminA',
          'adminA@lid'
        );
        assert.match(adminDmRes, /Mapped \*Karthi V\*/);
        assert.equal(namesStore.getName('7777777777@lid'), 'Karthi V');

        // Verify persisted to disk in names.json
        const diskNames = JSON.parse(fs.readFileSync(NAMES_FILE, 'utf-8'));
        assert.equal(diskNames['7777777777@lid']?.name, 'Karthi V');
        assert.equal(diskNames['7777777777@lid']?.pn, '14085557777@s.whatsapp.net');
        assert.equal(diskNames['6666666666@lid']?.name, 'Vicky Sharma');
      } finally {
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        groupsConfig.isGroupAllowed = origIsGroupAllowed;
        groupsConfig.getGroupConfig = origGetGroupConfig;
        if (origMetaA) metaCache.set(GROUP_A, origMetaA);
        else metaCache.delete(GROUP_A);
        if (origMetaB) metaCache.set(GROUP_B, origMetaB);
        else metaCache.delete(GROUP_B);
        if (origGroupARaw !== null && groupAFile) fs.writeFileSync(groupAFile, origGroupARaw);
        else if (groupAFile && fs.existsSync(groupAFile)) fs.unlinkSync(groupAFile);
        if (origGroupBRaw !== null && groupBFile) fs.writeFileSync(groupBFile, origGroupBRaw);
        else if (groupBFile && fs.existsSync(groupBFile)) fs.unlinkSync(groupBFile);
        if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw);
        else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
        namesStore.reload();
      }
    });
  });

  describe('!ratingprovider and !refreshratings provider commands', () => {
    it('views and updates group ratingProvider in group chat and DM, enforces admin permissions, and reports active provider in !refreshratings', async () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const tennisDesk = require('../lib/ratingProviders/tennisDesk');
      const tennisRecord = require('../lib/ratingProviders/tennisRecord');
      const ratingPacer = require('../lib/ratingProviders/ratingPacer');
      const { GROUPS_FILE, DATA_DIR } = require('../lib/paths');
      const RATINGS_FILE = path.join(DATA_DIR, 'ratings.json');
      const NAMES_FILE = path.join(DATA_DIR, 'names.json');

      const GROUP_A = '120363403838804881@g.us';
      const GROUP_B = '120363403838804882@g.us';
      const ADMIN_A = 'adminA881@lid';
      const ADMIN_MULTI = 'adminMulti881@lid';
      const MEMBER_A = 'memberA881@lid';

      const origGroupsRaw = fs.existsSync(GROUPS_FILE) ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;
      const origRatingsRaw = fs.existsSync(RATINGS_FILE) ? fs.readFileSync(RATINGS_FILE, 'utf-8') : null;
      const origNamesRaw = fs.existsSync(NAMES_FILE) ? fs.readFileSync(NAMES_FILE, 'utf-8') : null;
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origTrFetch = tennisRecord.fetchTennisRecordRating;
      const metaCache = groupCommands.getGroupMetadataCache();
      const origMetaA = metaCache.get(GROUP_A);
      const origMetaB = metaCache.get(GROUP_B);

      try {
        groupsConfig.saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: false },
          groups: {
            [GROUP_A]: { name: 'Alpha Court' },
            [GROUP_B]: { name: 'Beta Court', ratingProvider: 'tennisrecord' }
          }
        });
        groupsConfig.isSuperAdmin = () => false;
        ratingPacer.resetState();

        metaCache.set(GROUP_A, {
          id: GROUP_A,
          subject: 'Alpha Court',
          participants: [
            { id: ADMIN_A, admin: 'admin' },
            { id: ADMIN_MULTI, admin: 'admin' },
            { id: MEMBER_A, admin: null }
          ]
        });
        metaCache.set(GROUP_B, {
          id: GROUP_B,
          subject: 'Beta Court',
          participants: [
            { id: ADMIN_MULTI, admin: 'admin' }
          ]
        });

        const sock = {
          groupMetadata: async (jid) => metaCache.get(jid),
          groupFetchAllParticipating: async () => ({
            [GROUP_A]: metaCache.get(GROUP_A),
            [GROUP_B]: metaCache.get(GROUP_B)
          })
        };

        // 1. View in group chat (non-admin allowed to view, sees default The Tennis Desk)
        const viewRes = await handlePlayerCommand(sock, '!ratingprovider', GROUP_A, 'Member', MEMBER_A);
        assert.match(viewRes, /Alpha Court.*The Tennis Desk.*`thetennisdesk`.*global default/);
        assert.match(viewRes, /Fallback: TennisRecord/);

        // 2. Non-admin cannot change provider
        const nonAdminSet = await handlePlayerCommand(sock, '!ratingprovider tennisrecord', GROUP_A, 'Member', MEMBER_A);
        assert.match(nonAdminSet, /Only group admins can change the rating provider setting/);

        // 3. Invalid provider value returns validation error
        const invalidSet = await handlePlayerCommand(sock, '!ratingprovider utr', GROUP_A, 'AdminA', ADMIN_A);
        assert.match(invalidSet, /Invalid rating provider/);

        // 4. Admin updates group provider via !ratingprovider / !setratingprovider in group chat
        const setTrRes = await handlePlayerCommand(sock, '!ratingprovider set tennisrecord', GROUP_A, 'AdminA', ADMIN_A);
        assert.match(setTrRes, /Updated rating provider for \*Alpha Court\* to \*TennisRecord\* \(`tennisrecord`, with The Tennis Desk automatic fallback\)/);
        assert.equal(groupsConfig.getRatingProvider(GROUP_A), 'tennisrecord');

        // 5. Single-group admin via DM auto-resolves group and disables lookups with 'none'
        const dmSingleRes = await handlePlayerCommand(sock, '!setratingprovider none', ADMIN_A, 'AdminA', ADMIN_A);
        assert.match(dmSingleRes, /Disabled external rating lookups for \*Alpha Court\*/);
        assert.equal(groupsConfig.getRatingProvider(GROUP_A), 'none');

        // 6. Multi-group admin via DM must specify --group
        const dmMultiPrompt = await handlePlayerCommand(sock, '!ratingprovider thetennisdesk', ADMIN_MULTI, 'AdminMulti', ADMIN_MULTI);
        assert.match(dmMultiPrompt, /admin of multiple groups.*--group=/);

        // 7. Reset via DM --group="Alpha Court" using !ratingprovider default
        const dmResetRes = await handlePlayerCommand(sock, '!ratingprovider default --group="Alpha Court"', ADMIN_MULTI, 'AdminMulti', ADMIN_MULTI);
        assert.match(dmResetRes, /Reset rating provider for \*Alpha Court\* to global default: \*The Tennis Desk\*/);
        assert.equal(groupsConfig.getRatingProvider(GROUP_A), 'thetennisdesk');

        // 8. !refreshratings reports The Tennis Desk vs TennisRecord.com per active group provider
        fs.writeFileSync(NAMES_FILE, JSON.stringify({
          'p1_881@lid': { name: 'Player One', fullName: 'Player One', groups: [GROUP_A] },
          'p2_881@lid': { name: 'Player Two', fullName: 'Player Two', groups: [GROUP_B] }
        }, null, 2));
        namesStore.reload();
        ratings.save({
          players: {
            'p1_881@lid': { name: 'Player One', rating: 3.5, tennisRecord: true, groups: [GROUP_A] },
            'p2_881@lid': { name: 'Player Two', rating: 3.6, tennisRecord: true, groups: [GROUP_B] }
          }
        });
        tennisDesk.fetchTennisDeskRating = async (name) => ({
          success: true,
          playerName: name,
          rating: 3.85,
          profileUrl: 'https://thetennisdesk.com/p/1',
          location: 'San Jose, CA'
        });
        tennisRecord.fetchTennisRecordRating = async (name) => ({
          success: true,
          playerName: name,
          rating: 3.9,
          profileUrl: 'https://www.tennisrecord.com/adult/profile.aspx?playername=Player%20Two',
          location: 'San Jose, CA'
        });

        const refreshTtdRes = await handlePlayerCommand(sock, '!refreshratings', GROUP_A, 'AdminA', ADMIN_A);
        assert.match(refreshTtdRes, /Checked \d+ player\(s\) on The Tennis Desk: updated \d+ rating\(s\)\./);

        const refreshTrRes = await handlePlayerCommand(sock, '!refreshratings', GROUP_B, 'AdminMulti', ADMIN_MULTI);
        assert.match(refreshTrRes, /Checked \d+ player\(s\) on TennisRecord\.com: updated \d+ rating\(s\)\./);
      } finally {
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        tennisRecord.fetchTennisRecordRating = origTrFetch;
        ratingPacer.resetState();
        if (origMetaA) metaCache.set(GROUP_A, origMetaA);
        else metaCache.delete(GROUP_A);
        if (origMetaB) metaCache.set(GROUP_B, origMetaB);
        else metaCache.delete(GROUP_B);
        if (origGroupsRaw !== null) fs.writeFileSync(GROUPS_FILE, origGroupsRaw, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
        if (origNamesRaw !== null) fs.writeFileSync(NAMES_FILE, origNamesRaw, 'utf-8');
        else if (fs.existsSync(NAMES_FILE)) fs.unlinkSync(NAMES_FILE);
        namesStore.reload();
        if (origRatingsRaw !== null) fs.writeFileSync(RATINGS_FILE, origRatingsRaw, 'utf-8');
        else if (fs.existsSync(RATINGS_FILE)) fs.unlinkSync(RATINGS_FILE);
        ratings.save(ratings.loadFromDisk());
      }
    });
  });
});
