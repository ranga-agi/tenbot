const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  parseMatchupsArgs,
  buildMatchupsCardData,
  renderMatchupsInfographic,
  formatMatchupsCaption,
  sendMatchupsAnnouncement
} = require('../lib/matchupsCard');
const { generateMatchups } = require('../lib/matchups');
const pairHistory = require('../lib/pairHistory');
const ratings = require('../lib/ratings');
const groupsConfig = require('../lib/groupsConfig');
const { routeCommand, executeTool } = require('../lib/commands/index');
const { helpText } = require('../lib/help');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isValidPng(buf) {
  return Buffer.isBuffer(buf) && buf.length > 500 && buf.subarray(0, 8).equals(PNG_SIG);
}

describe('matchupsCard, Infographic Dispatch & !ballduty', () => {
  let originalHistory = null;
  let originalDirExists = false;
  const originalGroupFiles = new Map();
  let origEnsureRated = null;

  before(() => {
    if (fs.existsSync(pairHistory.HISTORY_FILE)) {
      originalHistory = fs.readFileSync(pairHistory.HISTORY_FILE, 'utf-8');
    }
    originalDirExists = fs.existsSync(pairHistory.HISTORY_DIR);
    if (originalDirExists) {
      for (const f of fs.readdirSync(pairHistory.HISTORY_DIR)) {
        if (f.endsWith('.json')) {
          originalGroupFiles.set(f, fs.readFileSync(path.join(pairHistory.HISTORY_DIR, f), 'utf-8'));
        }
      }
    }
    origEnsureRated = ratings.ensureRated;
  });

  after(() => {
    ratings.ensureRated = origEnsureRated;
    pairHistory.reset();
    if (originalDirExists) {
      fs.mkdirSync(pairHistory.HISTORY_DIR, { recursive: true });
      for (const [f, content] of originalGroupFiles.entries()) {
        fs.writeFileSync(path.join(pairHistory.HISTORY_DIR, f), content);
      }
    } else if (fs.existsSync(pairHistory.HISTORY_DIR)) {
      try { fs.rmdirSync(pairHistory.HISTORY_DIR); } catch (_) {}
    }
    if (originalHistory !== null) {
      fs.writeFileSync(pairHistory.HISTORY_FILE, originalHistory);
    } else if (fs.existsSync(pairHistory.HISTORY_FILE)) {
      fs.unlinkSync(pairHistory.HISTORY_FILE);
    }
  });

  beforeEach(() => {
    pairHistory.reset();
    ratings.ensureRated = async () => {};
  });

  afterEach(() => {
    ratings.ensureRated = origEnsureRated;
  });

  describe('parseMatchupsArgs', () => {
    it('extracts --text and -t while preserving poll filters', () => {
      assert.deepEqual(parseMatchupsArgs(''), { textOnly: false, remainingText: '' });
      assert.deepEqual(parseMatchupsArgs('--text'), { textOnly: true, remainingText: '' });
      assert.deepEqual(parseMatchupsArgs('9am -t'), { textOnly: true, remainingText: '9am' });
      assert.deepEqual(parseMatchupsArgs('--TEXT Saturday 8am'), { textOnly: true, remainingText: 'Saturday 8am' });
      assert.deepEqual(parseMatchupsArgs('Jean-Thomas 8am'), { textOnly: false, remainingText: 'Jean-Thomas 8am' });
    });
  });

  describe('renderMatchupsInfographic', () => {
    it('renders singles infographic with Ball Duty highlight and valid PNG bytes', () => {
      const chatId = 'test_card_singles@g.us';
      const schedule = generateMatchups(['Alice Smith', 'Bob Jones'], { chatId });
      const data = buildMatchupsCardData(schedule, {
        chatId,
        headerText: 'Sunday 9 AM',
        ratingMap: new Map([['alice smith', 3.75], ['bob jones', 3.55]])
      });
      const res = renderMatchupsInfographic(data);

      assert.ok(isValidPng(res.buffer));
      assert.match(res.svg, /Singles Matchup/);
      assert.match(res.svg, /Ball Duty:/);
      assert.match(res.svg, /30-DAY FAIR BALL ROTATION/);
      assert.match(res.svg, /1 New Can/);
      // Must NOT expose individual numeric ratings
      assert.doesNotMatch(res.svg, /3\.75/);
      assert.doesNotMatch(res.svg, /3\.55/);
    });

    it('renders 1-, 3-, and 4-court doubles infographics cleanly with Set 1 Ball Duty and Set 2 clean rotation', () => {
      const chatId = 'test_card_doubles@g.us';
      for (const count of [4, 12, 16]) {
        const players = Array.from({ length: count }, (_, i) => `Player ${i + 1}`);
        const schedule = generateMatchups(players, {
          chatId,
          prebookedCourts: [
            { court: 'Court 1', player: 'Player 1' },
            { court: 'Court 2', player: 'Player 5' }
          ]
        });
        const data = buildMatchupsCardData(schedule, {
          chatId,
          headerText: 'Saturday 8 AM',
          prebookedCourts: [
            { court: 'Court 1', player: 'Player 1' },
            { court: 'Court 2', player: 'Player 5' }
          ]
        });
        const res = renderMatchupsInfographic(data);

        assert.ok(isValidPng(res.buffer), `Expected valid PNG for ${count} players`);
        assert.match(res.svg, /Matchups &amp; Rotations/);
        assert.match(res.svg, /Uses Set 1 court balls/);
        assert.match(res.svg, /!ballduty to check monthly duty/);
        assert.match(res.svg, /!matchups --text/);
        assert.match(res.svg, /Booked by Player 1/);
      }
    });
  });

  describe('sendMatchupsAnnouncement & caption', () => {
    it('sends { image, caption } by default and { text } when textOnly=true', async () => {
      const chatId = 'test_announce@g.us';
      const schedule = generateMatchups(['Alice', 'Bob', 'Charlie', 'Dave'], { chatId });
      const sent = [];
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          sent.push({ jid, content });
          return { key: { id: `m_${sent.length}` } };
        }
      };

      const imgRes = await sendMatchupsAnnouncement(mockSock, chatId, schedule, { headerText: 'Saturday 8 AM' });
      assert.equal(imgRes.mode, 'image');
      assert.equal(sent.length, 1);
      assert.ok(isValidPng(sent[0].content.image));
      assert.match(sent[0].content.caption, /📅 Saturday 8 AM/);
      assert.match(sent[0].content.caption, /Ball Duty:/);
      assert.match(sent[0].content.caption, /!matchups --text/);

      const txtRes = await sendMatchupsAnnouncement(mockSock, chatId, schedule, { headerText: 'Saturday 8 AM', textOnly: true });
      assert.equal(txtRes.mode, 'text');
      assert.equal(sent.length, 2);
      assert.match(sent[1].content.text, /📅 Saturday 8 AM/);
      assert.match(sent[1].content.text, /Set 1:/);
      assert.match(sent[1].content.text, /🎾 Ball Duty: /);

      const cap = formatMatchupsCaption(schedule, { headerText: 'Saturday 8 AM' });
      assert.match(cap, /Ball Duty:/);
    });
  });

  describe('Command & Tool integration (!matchups --text, !ballduty, get_ball_duty, !help)', () => {
    const CHAT_ID = '120363999888777666@g.us';
    const SENDER_JID = '11111111111@s.whatsapp.net';

    function makePollContext() {
      const pollId = 'poll_card_int_1';
      const activePolls = new Map([[pollId, {
        name: '🎾 Match Poll',
        when: 'Saturday 8 AM',
        status: 'filled',
        remoteJid: CHAT_ID,
        type: 'fixed',
        size: 4,
        lastPlayers: ['Alice', 'Bob', 'Charlie', 'Dave'],
        voteBuffer: new Map()
      }]]);
      return {
        activePolls,
        latestPollIdByChat: new Map([[CHAT_ID, pollId]]),
        persistPolls: () => {},
        messageStore: new Map(),
        recurringPolls: new Map()
      };
    }

    it('routes !matchups as infographic image by default and !matchups --text as plain text', async () => {
      const origIsGroupAllowed = groupsConfig.isGroupAllowed;
      groupsConfig.isGroupAllowed = () => true;
      try {
        const ctx = makePollContext();
        const sent = [];
        const mockSock = {
          user: { id: 'bot@s.whatsapp.net' },
          groupMetadata: async () => ({ subject: 'Test Group', participants: [] }),
          sendMessage: async (jid, content) => {
            sent.push({ jid, content });
            return { key: { id: `msg_${sent.length}` } };
          }
        };
        const senderMsg = { key: { remoteJid: CHAT_ID, participant: SENDER_JID } };

        await routeCommand(mockSock, '!matchups', CHAT_ID, 'Alice', senderMsg, ctx);
        assert.equal(sent.length, 1);
        assert.ok(isValidPng(sent[0].content.image));
        assert.match(sent[0].content.caption, /Ball Duty:/);

        await routeCommand(mockSock, '!matchups --text', CHAT_ID, 'Alice', senderMsg, ctx);
        assert.equal(sent.length, 2);
        assert.equal(sent[1].content.image, undefined);
        assert.match(sent[1].content.text, /Set 1:/);
        assert.match(sent[1].content.text, /🎾 Ball Duty: /);

        // !ballduty shows the saved 30-day ledger & latest draw assignment
        const report = await routeCommand(mockSock, '!ballduty', CHAT_ID, 'Alice', senderMsg, ctx);
        assert.match(report, /Ball Duty — Last 30 Days/);
        assert.match(report, /Latest Matchup Assignments/);

        // !ballduty swap Charlie updates M1 in data/pair-history/<chatId>.json
        const swapReply = await routeCommand(mockSock, '!ballduty swap Charlie', CHAT_ID, 'Alice', senderMsg, ctx);
        assert.match(swapReply, /Ball Duty updated.*M1.*Charlie/i);

        // get_ball_duty tool views and swaps
        const toolView = await executeTool(mockSock, CHAT_ID, 'Alice', {
          name: 'get_ball_duty',
          input: { action: 'view' }
        }, senderMsg, ctx);
        assert.match(toolView, /M1:\* Charlie/);

        const toolSwap = await executeTool(mockSock, CHAT_ID, 'Alice', {
          name: 'get_ball_duty',
          input: { action: 'swap', player: 'Dave', court: 'M1' }
        }, senderMsg, ctx);
        assert.match(toolSwap, /Ball Duty updated.*M1.*Dave.*was Charlie/i);

        // generate_matchups tool with text: true sends text
        const toolMatchText = await executeTool(mockSock, CHAT_ID, 'Alice', {
          name: 'generate_matchups',
          input: { text: true }
        }, senderMsg, ctx);
        assert.match(toolMatchText, /Matchups generated and posted/);
        assert.match(sent[sent.length - 1].content.text, /🎾 Ball Duty: /);
      } finally {
        groupsConfig.isGroupAllowed = origIsGroupAllowed;
      }
    });

    it('documents !ballduty and !matchups --text in !help', () => {
      const overview = helpText(null, false);
      assert.match(overview, /!ballduty/);
      assert.match(overview, /!matchups \[pollName\/time\] \[--text\]/);

      const bdHelp = helpText('ballduty', false);
      assert.match(bdHelp, /Ball Duty Tracker \(!ballduty\)/);
      assert.match(bdHelp, /!ballduty swap/);
      assert.equal(helpText('ballduties', false), bdHelp);

      const mHelp = helpText('matchups', false);
      assert.match(mHelp, /--text/);
      assert.match(mHelp, /Ball Duty/);
    });
  });
});
