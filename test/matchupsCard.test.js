const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  parseMatchupsArgs,
  buildCompactWeatherData,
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

function makeSampleWeatherView() {
  return {
    locationLabel: 'San Jose, CA',
    timezone: 'America/Los_Angeles',
    verdict: { label: 'GOOD FOR TENNIS', color: '#22c55e', bg: '#052e16', border: '#16a34a' },
    summary: {
      minTemp: 61,
      maxTemp: 67,
      maxRainChance: 0,
      maxWindMph: 5,
      dominantWindDir: 'NW',
      wetCourtRisk: false,
      dewRisk: false,
      maxHumidity: 54,
      maxAqi: 22,
      aqiLabel: 'Good',
      condition: 'Sunny'
    },
    hours: [
      { hour: 8, temp: 58, rainChance: 0, iconType: 'partly_cloudy', inPlayWindow: false },
      { hour: 9, temp: 61, rainChance: 0, iconType: 'partly_cloudy', inPlayWindow: true },
      { hour: 10, temp: 64, rainChance: 0, iconType: 'clear', inPlayWindow: true },
      { hour: 11, temp: 67, rainChance: 5, iconType: 'clear', inPlayWindow: false }
    ]
  };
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
    it('renders singles infographic with Ball Duty highlight, SVG streak icon, and no legacy top-right bubbles', () => {
      const chatId = 'test_card_singles@g.us';
      const schedule = generateMatchups(['Alice Smith', 'Bob Jones'], { chatId });
      const data = buildMatchupsCardData(schedule, {
        chatId,
        headerText: 'Sunday 9 AM',
        ratingMap: new Map([['alice smith', 3.75], ['bob jones', 3.55]]),
        streaksMap: new Map([['alice smith', { matchWinStreak: 4 }]])
      });
      const res = renderMatchupsInfographic(data);

      assert.ok(isValidPng(res.buffer));
      assert.match(res.svg, /Singles Matchup/);
      assert.match(res.svg, /Ball Duty:/);
      assert.match(res.svg, /Hot Streak: Alice W4/);
      assert.doesNotMatch(res.svg, /🔥/);
      assert.doesNotMatch(res.svg, /30-DAY FAIR BALL ROTATION/);
      assert.doesNotMatch(res.svg, />SINGLES MATCH</);
      assert.match(res.svg, /1 New Can/);
      // Must NOT expose individual numeric ratings
      assert.doesNotMatch(res.svg, /3\.75/);
      assert.doesNotMatch(res.svg, /3\.55/);
    });

    it('renders compact header weather card to the right of the title without increasing height', () => {
      const chatId = 'test_card_weather@g.us';
      const schedule = generateMatchups(['Alice', 'Bob', 'Charlie', 'Dave'], { chatId });
      const baseRes = renderMatchupsInfographic(schedule, { chatId, headerText: 'Saturday 9:00 AM' });
      const weatherRes = renderMatchupsInfographic(schedule, {
        chatId,
        headerText: 'Saturday 9:00 AM',
        weather: makeSampleWeatherView()
      });

      assert.ok(isValidPng(weatherRes.buffer));
      // Compact weather card keeps canvas height identical
      const baseH = baseRes.svg.match(/viewBox="0 0 1200 (\d+)"/)[1];
      const weatherH = weatherRes.svg.match(/viewBox="0 0 1200 (\d+)"/)[1];
      assert.equal(weatherH, baseH);

      assert.match(weatherRes.svg, /COURT WEATHER/);
      assert.match(weatherRes.svg, /GOOD FOR TENNIS/);
      assert.match(weatherRes.svg, /61°F.*64°F/);
      assert.match(weatherRes.svg, /Sunny • 5 mph NW • RH 54%/);
      assert.match(weatherRes.svg, /Courts: Dry/);
      assert.match(weatherRes.svg, /AQI 22 • Good/);
      assert.match(weatherRes.svg, /0% Precip/);
      assert.match(weatherRes.svg, /9:00 AM/);
      assert.match(weatherRes.svg, /SET 1/);
      assert.match(weatherRes.svg, /10:00 AM/);
      assert.match(weatherRes.svg, /SET 2/);
      assert.match(weatherRes.svg, /11:00 AM/);
      assert.doesNotMatch(weatherRes.svg, /DOUBLES ROTATION/);
      assert.doesNotMatch(weatherRes.svg, /30-DAY FAIR BALL ROTATION/);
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

  describe('buildCompactWeatherData & sendMatchupsAnnouncement weather integration', () => {
    it('extracts SET 1 / SET 2 / END slots and wet-court/dew alerts accurately', () => {
      const wetView = makeSampleWeatherView();
      wetView.verdict = { label: 'WET COURT RISK', color: '#fbbf24', bg: '#451a03', border: '#d97706' };
      wetView.summary.wetCourtRisk = true;
      wetView.summary.dryEtaText = 'Dry ~10:30 AM';
      wetView.summary.maxRainChance = 35;

      const compact = buildCompactWeatherData(wetView);
      assert.equal(compact.startTemp, 61);
      assert.equal(compact.endTemp, 64);
      assert.equal(compact.slots.length, 3);
      assert.deepEqual(compact.slots.map((s) => s.tag), ['SET 1', 'SET 2', 'END']);
      assert.equal(compact.chips[0].text, 'Dry ~10:30 AM');
      assert.equal(compact.chips[2].text, '35% Precip');
    });

    it('fetches play-window weather via fetchImpl and falls back gracefully if weather fails', async () => {
      const chatId = 'test_announce_weather@g.us';
      const schedule = generateMatchups(['Alice', 'Bob', 'Charlie', 'Dave'], { chatId });
      const sent = [];
      const mockSock = {
        user: { id: 'bot@s.whatsapp.net' },
        sendMessage: async (jid, content) => {
          sent.push({ jid, content });
          return { key: { id: `m_${sent.length}` } };
        }
      };

      const times = [];
      const temps = [];
      const codes = [];
      const rains = [];
      const winds = [];
      const dirs = [];
      const hums = [];
      const aqiTimes = [];
      const aqiVals = [];
      for (const date of ['2026-12-14', '2026-12-15']) {
        for (let h = 0; h < 24; h++) {
          const ts = `${date}T${String(h).padStart(2, '0')}:00`;
          times.push(ts);
          temps.push(55 + (h >= 9 && h <= 11 ? h - 3 : 0));
          codes.push(h === 9 ? 2 : 0);
          rains.push(0);
          winds.push(6);
          dirs.push(315);
          hums.push(50);
          aqiTimes.push(ts);
          aqiVals.push(24);
        }
      }

      const mockFetch = async (url) => {
        const u = String(url);
        if (u.includes('air-quality-api.open-meteo.com')) {
          return {
            ok: true,
            json: async () => ({ hourly: { time: aqiTimes, us_aqi: aqiVals } })
          };
        }
        return {
          ok: true,
          json: async () => ({
            timezone: 'America/Los_Angeles',
            hourly: {
              time: times,
              temperature_2m: temps,
              apparent_temperature: temps,
              precipitation_probability: rains,
              precipitation: rains,
              weather_code: codes,
              wind_speed_10m: winds,
              wind_gusts_10m: winds,
              wind_direction_10m: dirs,
              relative_humidity_2m: hums,
              dew_point_2m: temps.map((t) => t - 12),
              uv_index: temps.map(() => 3),
              cloud_cover: temps.map(() => 10)
            }
          })
        };
      };

      const okRes = await sendMatchupsAnnouncement(mockSock, chatId, schedule, {
        headerText: 'Today 9 AM',
        weatherLocation: '37.2654, -122.0230',
        now: new Date('2026-12-14T08:00:00-08:00'),
        fetchImpl: mockFetch
      });
      assert.equal(okRes.mode, 'image');
      assert.ok(isValidPng(okRes.image));
      assert.match(okRes.svg, /COURT WEATHER/);
      assert.match(okRes.svg, /61°F.*62°F/);
      assert.match(okRes.svg, /AQI 24/);

      // Failing weather fetch still sends infographic cleanly without crashing
      const failRes = await sendMatchupsAnnouncement(mockSock, chatId, schedule, {
        headerText: 'Today 9 AM',
        weatherLocation: '37.2654, -122.0230',
        now: new Date('2026-12-14T08:00:00-08:00'),
        fetchImpl: async () => { throw new Error('network down'); }
      });
      assert.equal(failRes.mode, 'image');
      assert.ok(isValidPng(failRes.image));
      assert.doesNotMatch(failRes.svg, /COURT WEATHER/);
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
      assert.doesNotMatch(sent[0].content.caption, /!matchups --text/);
      assert.equal(sent[0].content.caption.split('\n').length, 2);

      const txtRes = await sendMatchupsAnnouncement(mockSock, chatId, schedule, { headerText: 'Saturday 8 AM', textOnly: true });
      assert.equal(txtRes.mode, 'text');
      assert.equal(sent.length, 2);
      assert.match(sent[1].content.text, /📅 Saturday 8 AM/);
      assert.match(sent[1].content.text, /Set 1:/);
      assert.match(sent[1].content.text, /🎾 Ball Duty: /);

      const cap = formatMatchupsCaption(schedule, { headerText: 'Saturday 8 AM' });
      assert.match(cap, /Ball Duty:/);
      assert.equal(cap.split('\n').length, 2);

      const leadCap = formatMatchupsCaption(schedule, {
        headerText: 'Thu, Dec 17 at 8:00 PM',
        captionTitle: '⏰ *Match Reminder!* (30 mins to go)'
      });
      assert.equal(leadCap.split('\n').length, 2);
      assert.match(leadCap, /^⏰ \*Match Reminder!\* \(30 mins to go\) • 📅 Thu, Dec 17 at 8:00 PM\n🟡 \*Ball Duty:\*/);

      const noDutyCap = formatMatchupsCaption({ sets: [{ set: 1, courts: [] }] }, {
        headerText: 'Thu, Dec 17 at 8:00 PM',
        captionTitle: '⏰ *Match Reminder!* (30 mins to go)'
      });
      assert.equal(noDutyCap, '⏰ *Match Reminder!* (30 mins to go) • 📅 Thu, Dec 17 at 8:00 PM');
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
        const imgMsgs = sent.filter((s) => Buffer.isBuffer(s.content?.image));
        const pinMsgs = sent.filter((s) => s.content?.pin && s.content?.type === 1);
        assert.equal(imgMsgs.length, 1);
        assert.equal(pinMsgs.length, 1);
        assert.ok(isValidPng(sent[0].content.image));
        assert.match(sent[0].content.caption, /Ball Duty:/);

        await routeCommand(mockSock, '!matchups --text', CHAT_ID, 'Alice', senderMsg, ctx);
        const txtMsgs = sent.filter((s) => typeof s.content?.text === 'string');
        assert.equal(txtMsgs.length, 1);
        assert.equal(sent.filter((s) => s.content?.pin && s.content?.type === 1).length, 1);
        assert.match(txtMsgs[0].content.text, /Set 1:/);
        assert.match(txtMsgs[0].content.text, /🎾 Ball Duty: /);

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
