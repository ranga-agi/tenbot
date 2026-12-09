const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const groupsConfig = require('../lib/groupsConfig');
const { getGroupMetadataCache } = require('../lib/commands/groupCommands');
const { routeCommand, executeTool } = require('../lib/commands/index');
const scvcc = require('../lib/scvcc');
const weather = require('../lib/weather');
const messageHistory = require('../lib/messageHistory');
const courtCommands = require('../lib/commands/courtCommands');
const { CLAUDE_TOOLS } = require('../lib/claudeTools');

describe('DM --group / -g flag for court bookings, reset, weather, and simulatepoll', () => {
  const alphaJid = '120363111111111111@g.us';
  const alphaName = 'Alpha Tennis';
  const betaJid = '120363222222222222@g.us';
  const betaName = 'Beta Pickleball';
  const unallowedJid = '120363999999999999@g.us';
  const adminJid = '11111111111@s.whatsapp.net';
  const nonAdminJid = '22222222222@s.whatsapp.net';
  const dmChatId = '16028031085@s.whatsapp.net';

  let origRawConfig;
  let origIsSuperAdmin;
  let sentMessages;

  function createTestConfig() {
    return {
      groups: {
        [alphaJid]: {
          name: alphaName,
          alias: 'alpha',
          sport: 'tennis',
          courtBookingEnabled: true,
          weatherLocation: 'Sunnyvale, CA',
          weatherAlerts: true
        },
        [betaJid]: {
          name: betaName,
          alias: 'beta',
          sport: 'pickleball',
          courtBookingEnabled: false,
          weatherLocation: 'Saratoga, CA',
          weatherAlerts: false
        }
      }
    };
  }

  function createMockSock() {
    return {
      groupMetadata: async (jid) => {
        if (jid === alphaJid) {
          return {
            id: alphaJid,
            subject: alphaName,
            participants: [
              { id: adminJid, admin: 'admin' },
              { id: nonAdminJid, admin: null }
            ]
          };
        }
        if (jid === betaJid) {
          return {
            id: betaJid,
            subject: betaName,
            participants: [
              { id: adminJid, admin: 'admin' },
              { id: nonAdminJid, admin: null }
            ]
          };
        }
        if (jid === unallowedJid) {
          return {
            id: unallowedJid,
            subject: 'Unallowed Group',
            participants: [{ id: adminJid, admin: 'admin' }]
          };
        }
        return null;
      },
      groupFetchAllParticipating: async () => ({
        [alphaJid]: {
          id: alphaJid,
          subject: alphaName,
          participants: [
            { id: adminJid, admin: 'admin' },
            { id: nonAdminJid, admin: null }
          ]
        },
        [betaJid]: {
          id: betaJid,
          subject: betaName,
          participants: [
            { id: adminJid, admin: 'admin' },
            { id: nonAdminJid, admin: null }
          ]
        },
        [unallowedJid]: {
          id: unallowedJid,
          subject: 'Unallowed Group',
          participants: [{ id: adminJid, admin: 'admin' }]
        }
      }),
      sendMessage: async (jid, content, opts) => {
        const sent = {
          key: { id: `msg_${Date.now()}_${sentMessages.length}`, remoteJid: jid },
          message: content
        };
        sentMessages.push({ jid, content, opts, sent });
        return sent;
      }
    };
  }

  before(() => {
    origRawConfig = groupsConfig.loadRawConfig();
    origIsSuperAdmin = groupsConfig.isSuperAdmin;
  });

  after(() => {
    groupsConfig.isSuperAdmin = origIsSuperAdmin;
    if (origRawConfig) {
      groupsConfig.saveRawConfig(origRawConfig);
    }
    groupsConfig.reloadConfig();
    getGroupMetadataCache().clear();
    for (const gid of [alphaJid, betaJid]) {
      const fp = messageHistory.getChatFilePath(gid);
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch (_) {}
    }
  });

  beforeEach(() => {
    groupsConfig.saveRawConfig(createTestConfig());
    groupsConfig.reloadConfig();
    groupsConfig.isSuperAdmin = () => false;
    getGroupMetadataCache().clear();
    sentMessages = [];
  });

  describe('Court commands and tools with --group', () => {
    let origGetCourtBookings;
    let origCheckCourtAvailability;
    let origCancelCourtReservation;
    let origGetMyReservations;
    let origGetCourtWebcamSnapshot;
    let origBookCourt;

    beforeEach(() => {
      origGetCourtBookings = scvcc.getCourtBookings;
      origCheckCourtAvailability = scvcc.checkCourtAvailability;
      origCancelCourtReservation = scvcc.cancelCourtReservation;
      origGetMyReservations = scvcc.getMyReservations;
      origGetCourtWebcamSnapshot = scvcc.getCourtWebcamSnapshot;
      origBookCourt = scvcc.bookCourt;
    });

    afterEach(() => {
      scvcc.getCourtBookings = origGetCourtBookings;
      scvcc.checkCourtAvailability = origCheckCourtAvailability;
      scvcc.cancelCourtReservation = origCancelCourtReservation;
      scvcc.getMyReservations = origGetMyReservations;
      scvcc.getCourtWebcamSnapshot = origGetCourtWebcamSnapshot;
      scvcc.bookCourt = origBookCourt;
    });

    it('routes !courtbookings, !courts, and !mybookings with --group/-g from DM to target group', async () => {
      const sock = createMockSock();
      const calls = [];
      scvcc.getCourtBookings = async (params) => {
        calls.push({ fn: 'getCourtBookings', params });
        return { success: true, message: `Bookings for ${params.chatId} (${params.when || 'today'})` };
      };
      scvcc.checkCourtAvailability = async (params) => {
        calls.push({ fn: 'checkCourtAvailability', params });
        return { success: true, message: `Availability for ${params.chatId} (${params.when || 'today'})` };
      };
      scvcc.getMyReservations = async (targetChatId) => {
        calls.push({ fn: 'getMyReservations', chatId: targetChatId });
        return { success: true, message: `My reservations for ${targetChatId}` };
      };

      const msg = { key: { participant: nonAdminJid, remoteJid: dmChatId } };
      const ctx = { activePolls: new Map(), recurringPolls: new Map() };

      const bookingsRes = await routeCommand(sock, '!courtbookings tomorrow --group="Alpha Tennis"', dmChatId, 'User', msg, ctx);
      assert.match(bookingsRes, new RegExp(alphaJid));

      const courtsRes = await routeCommand(sock, '!courts tomorrow -g alpha', dmChatId, 'User', msg, ctx);
      assert.match(courtsRes, new RegExp(alphaJid));

      const myRes = await routeCommand(sock, '!mybookings --group="Beta Pickleball"', dmChatId, 'User', msg, ctx);
      assert.match(myRes, new RegExp(betaJid));

      assert.equal(calls.length, 3);
      assert.equal(calls[0].params.chatId, alphaJid);
      assert.equal(calls[0].params.when, 'tomorrow');
      assert.equal(calls[1].params.chatId, alphaJid);
      assert.equal(calls[1].params.when, 'tomorrow');
      assert.equal(calls[2].chatId, betaJid);
    });

    it('rejects !courtbookings and !courts with --group when called inside a group or targeting unallowed group', async () => {
      const sock = createMockSock();
      const ctx = { activePolls: new Map(), recurringPolls: new Map() };

      const inGroupRes = await routeCommand(
        sock,
        '!courtbookings --group="Beta Pickleball"',
        alphaJid,
        'Admin',
        { key: { participant: adminJid, remoteJid: alphaJid } },
        ctx
      );
      assert.match(inGroupRes, /only be used when sending commands in a direct message/i);

      const unallowedRes = await routeCommand(
        sock,
        '!courts --group="Unallowed Group"',
        dmChatId,
        'Admin',
        { key: { participant: adminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(unallowedRes, /not found or is not in the allowed list/i);
    });

    it('enforces admin check and resolves target group for !cancelcourt --group', async () => {
      const sock = createMockSock();
      const cancelledCalls = [];
      scvcc.cancelCourtReservation = async (resId, targetChatId) => {
        cancelledCalls.push({ resId, targetChatId });
        return { success: true, message: `Cancelled ${resId} for ${targetChatId}` };
      };

      const ctx = { activePolls: new Map(), recurringPolls: new Map() };

      const deniedRes = await routeCommand(
        sock,
        '!cancelcourt 194193 --group="Alpha Tennis"',
        dmChatId,
        'NonAdmin',
        { key: { participant: nonAdminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(deniedRes, /Only group admins.*can cancel court reservations for "Alpha Tennis"/);
      assert.equal(cancelledCalls.length, 0);

      const okRes = await routeCommand(
        sock,
        '!cancelcourt 194193 --group="Alpha Tennis"',
        dmChatId,
        'Admin',
        { key: { participant: adminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(okRes, new RegExp(`Cancelled 194193 for ${alphaJid}`));
      assert.deepEqual(cancelledCalls, [{ resId: '194193', targetChatId: alphaJid }]);
    });

    it('routes !webcam --group and get_court_webcam tool to target group config while replying to DM', async () => {
      const sock = createMockSock();
      const camCalls = [];
      scvcc.getCourtWebcamSnapshot = async (targetChatId) => {
        camCalls.push(targetChatId);
        return { success: true, imageBuffer: Buffer.from('fake-jpg') };
      };

      const ctx = { activePolls: new Map(), recurringPolls: new Map() };
      const nonAdminMsg = { key: { participant: nonAdminJid, remoteJid: dmChatId } };

      const disabledRes = await routeCommand(sock, '!webcam --group="Beta Pickleball"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(disabledRes, /not enabled for this group/i);
      assert.equal(camCalls.length, 0);

      const okCmdRes = await routeCommand(sock, '!webcam --group="Alpha Tennis"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.ok(Buffer.isBuffer(okCmdRes.image));
      assert.deepEqual(camCalls, [alphaJid]);

      const toolRes = await executeTool(
        sock,
        dmChatId,
        'User',
        { name: 'get_court_webcam', input: { group: 'Alpha Tennis' } },
        nonAdminMsg,
        ctx
      );
      assert.match(toolRes, /snapshot has been sent/i);
      assert.deepEqual(camCalls, [alphaJid, alphaJid]);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].jid, dmChatId);
    });

    it('supports !pausecourtbookings --group and !resumecourtbookings -g from DM', async () => {
      const sock = createMockSock();
      const ctx = { activePolls: new Map(), recurringPolls: new Map() };

      const denied = await routeCommand(
        sock,
        '!pausecourtbookings --group="Alpha Tennis"',
        dmChatId,
        'NonAdmin',
        { key: { participant: nonAdminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(denied, /Only group admins/i);
      assert.equal(groupsConfig.isCourtBookingEnabled(alphaJid), true);

      const paused = await routeCommand(
        sock,
        '!pausecourtbookings --group="Alpha Tennis"',
        dmChatId,
        'Admin',
        { key: { participant: adminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(paused, /Court bookings paused for "Alpha Tennis"/i);
      assert.equal(groupsConfig.isCourtBookingEnabled(alphaJid), false);

      const resumed = await routeCommand(
        sock,
        '!resumecourtbookings -g alpha',
        dmChatId,
        'Admin',
        { key: { participant: adminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(resumed, /Court bookings resumed for "Alpha Tennis"/i);
      assert.equal(groupsConfig.isCourtBookingEnabled(alphaJid), true);
    });

    it('supports group parameter on court LLM tools and exposes group in claudeTools schemas', async () => {
      const sock = createMockSock();
      const calls = [];
      scvcc.getCourtBookings = async (params) => {
        calls.push(['getCourtBookings', params.chatId]);
        return { success: true, message: `Tool bookings ${params.chatId}` };
      };
      scvcc.checkCourtAvailability = async (params) => {
        calls.push(['checkCourtAvailability', params.chatId]);
        return { success: true, message: `Tool avail ${params.chatId}` };
      };
      scvcc.cancelCourtReservation = async (resId, targetChatId) => {
        calls.push(['cancelCourtReservation', resId, targetChatId]);
        return { success: true, message: `Tool cancelled ${resId} ${targetChatId}` };
      };
      scvcc.bookCourt = async (params) => {
        calls.push(['bookCourt', params.chatId]);
        return { success: true, message: `Tool booked ${params.chatId}` };
      };

      const adminMsg = { key: { participant: adminJid, remoteJid: dmChatId } };
      const ctx = { activePolls: new Map(), recurringPolls: new Map() };

      await executeTool(sock, dmChatId, 'Admin', { name: 'get_court_bookings', input: { when: 'tomorrow', group: 'Alpha Tennis' } }, adminMsg, ctx);
      await executeTool(sock, dmChatId, 'Admin', { name: 'check_court_availability', input: { when: 'tomorrow', group: 'beta' } }, adminMsg, ctx);
      await executeTool(sock, dmChatId, 'Admin', { name: 'cancel_court_reservation', input: { reservationId: '194500', group: 'Alpha Tennis' } }, adminMsg, ctx);
      await executeTool(sock, dmChatId, 'Admin', { name: 'book_court', input: { time: '6pm', when: 'tomorrow', group: 'Alpha Tennis' } }, adminMsg, ctx);

      assert.deepEqual(calls, [
        ['getCourtBookings', alphaJid],
        ['checkCourtAvailability', betaJid],
        ['cancelCourtReservation', '194500', alphaJid],
        ['bookCourt', alphaJid]
      ]);

      for (const toolName of ['simulate_poll', 'get_court_bookings', 'check_court_availability', 'cancel_court_reservation', 'get_court_webcam']) {
        const schema = CLAUDE_TOOLS.find(t => t.name === toolName);
        assert.ok(schema, `Expected tool ${toolName} to exist`);
        assert.ok(schema.input_schema.properties.group, `Expected tool ${toolName} to expose group property`);
      }
    });
  });

  describe('!reset with --group', () => {
    it('clears chatHistories and messageHistory for target group when called by admin from DM', async () => {
      const sock = createMockSock();
      const chatHistories = new Map([
        [alphaJid, [{ role: 'user', content: 'hi alpha' }]],
        [betaJid, [{ role: 'user', content: 'hi beta' }]],
        [dmChatId, [{ role: 'user', content: 'hi dm' }]]
      ]);
      messageHistory.recordMessage(alphaJid, 'Alice', 'alpha log');
      messageHistory.recordMessage(betaJid, 'Bob', 'beta log');

      const ctx = { chatHistories, activePolls: new Map(), recurringPolls: new Map() };
      const res = await routeCommand(
        sock,
        '!reset --group="Alpha Tennis"',
        dmChatId,
        'Admin',
        { key: { participant: adminJid, remoteJid: dmChatId } },
        ctx
      );

      assert.match(res, /cleared for "Alpha Tennis"/i);
      assert.equal(chatHistories.has(alphaJid), false);
      assert.equal(chatHistories.has(betaJid), true);
      assert.equal(chatHistories.has(dmChatId), true);
      assert.equal(messageHistory.getRecentMessages(alphaJid).length, 0);
      assert.ok(messageHistory.getRecentMessages(betaJid).length >= 1);
    });

    it('rejects non-admin !reset --group and in-group !reset --group', async () => {
      const sock = createMockSock();
      const chatHistories = new Map([[alphaJid, [{ role: 'user', content: 'keep me' }]]]);
      const ctx = { chatHistories, activePolls: new Map(), recurringPolls: new Map() };

      const nonAdminRes = await routeCommand(
        sock,
        '!reset -g alpha',
        dmChatId,
        'NonAdmin',
        { key: { participant: nonAdminJid, remoteJid: dmChatId } },
        ctx
      );
      assert.match(nonAdminRes, /Only group admins.*can reset conversation history for "Alpha Tennis"/);
      assert.equal(chatHistories.has(alphaJid), true);

      const inGroupRes = await routeCommand(
        sock,
        '!reset --group="Beta Pickleball"',
        alphaJid,
        'Admin',
        { key: { participant: adminJid, remoteJid: alphaJid } },
        ctx
      );
      assert.match(inGroupRes, /only be used when sending commands in a direct message/i);
    });
  });

  describe('Weather and weatheralerts commands with --group', () => {
    let origBuildWeatherInfographicReply;
    let origGetWeatherLocation;
    let origGetWeatherLocationLabel;

    beforeEach(() => {
      origBuildWeatherInfographicReply = weather.buildWeatherInfographicReply;
      origGetWeatherLocation = groupsConfig.getWeatherLocation;
      origGetWeatherLocationLabel = groupsConfig.getWeatherLocationLabel;
      groupsConfig.getWeatherLocation = (jid) => (jid === betaJid ? 'Saratoga, CA' : (jid === alphaJid ? 'Sunnyvale, CA' : null));
      groupsConfig.getWeatherLocationLabel = (jid) => (jid === betaJid ? 'Saratoga Club' : (jid === alphaJid ? 'Sunnyvale Club' : null));
    });

    afterEach(() => {
      weather.buildWeatherInfographicReply = origBuildWeatherInfographicReply;
      groupsConfig.getWeatherLocation = origGetWeatherLocation;
      groupsConfig.getWeatherLocationLabel = origGetWeatherLocationLabel;
    });

    it('resolves group weather location and scopes poll windows for !weather --group and get_weather tool', async () => {
      const sock = createMockSock();
      const buildCalls = [];
      weather.buildWeatherInfographicReply = async (location, opts) => {
        buildCalls.push({ location, opts });
        return {
          image: Buffer.from('fake-png'),
          caption: `Weather for ${location}`,
          view: { locationLabel: location, hours: [] }
        };
      };

      const ctx = { activePolls: new Map(), recurringPolls: new Map() };
      const userMsg = { key: { participant: nonAdminJid, remoteJid: dmChatId } };

      const cmdRes = await routeCommand(sock, '!weather tomorrow --group="Beta Pickleball"', dmChatId, 'User', userMsg, ctx);
      assert.equal(cmdRes.caption, 'Weather for Saratoga, CA');
      assert.equal(buildCalls[0].location, 'Saratoga, CA');
      assert.equal(buildCalls[0].opts.chatId, betaJid);

      const toolRes = await executeTool(
        sock,
        dmChatId,
        'User',
        { name: 'get_weather', input: { group: 'Beta Pickleball', day: 'tomorrow' } },
        userMsg,
        ctx
      );
      assert.match(toolRes, /Weather for Saratoga, CA/);
      assert.equal(buildCalls[1].location, 'Saratoga, CA');
      assert.equal(buildCalls[1].opts.chatId, betaJid);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].jid, dmChatId);
    });

    it('supports !weatheralerts status and admin toggles with --group', async () => {
      const sock = createMockSock();
      const ctx = { activePolls: new Map(), recurringPolls: new Map() };
      const nonAdminMsg = { key: { participant: nonAdminJid, remoteJid: dmChatId } };
      const adminMsg = { key: { participant: adminJid, remoteJid: dmChatId } };

      const statusBeta = await routeCommand(sock, '!weatheralerts --group="Beta Pickleball"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(statusBeta, /Paused ⏸️/);
      assert.match(statusBeta, /Saratoga, CA/);

      const deniedOff = await routeCommand(sock, '!weatheralerts off --group="Alpha Tennis"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(deniedOff, /Only group admins/i);
      assert.equal(groupsConfig.isWeatherAlertsEnabled(alphaJid), true);

      const allowedOff = await routeCommand(sock, '!weatheralerts off --group="Alpha Tennis"', dmChatId, 'Admin', adminMsg, ctx);
      assert.match(allowedOff, /paused/i);
      assert.equal(groupsConfig.isWeatherAlertsEnabled(alphaJid), false);
      assert.equal(groupsConfig.isWeatherAlertsEnabled(betaJid), false);

      const allowedOnViaWeather = await routeCommand(sock, '!weather alerts on -g beta', dmChatId, 'Admin', adminMsg, ctx);
      assert.match(allowedOnViaWeather, /enabled.*Saratoga, CA/i);
      assert.equal(groupsConfig.isWeatherAlertsEnabled(betaJid), true);
    });
  });

  describe('!simulatepoll commands and simulate_poll tool with --group', () => {
    it('routes !simulatepoll direct and recurring commands with --group from DM while posting mock poll to DM', async () => {
      const sock = createMockSock();
      const recurringPolls = new Map([
        ['rec_alpha', {
          id: 'rec_alpha',
          remoteJid: alphaJid,
          size: 4,
          matchTime: '7:00PM',
          days: 'everyday',
          daysList: [0, 1, 2, 3, 4, 5, 6],
          daysDisplay: 'Every day',
          checkCourts: false,
          enabled: true,
          postedMatchDates: [],
          creator: { name: 'Admin', jid: adminJid }
        }],
        ['rec_beta', {
          id: 'rec_beta',
          remoteJid: betaJid,
          size: 8,
          matchTime: '6:00PM',
          days: 'everyday',
          daysList: [0, 1, 2, 3, 4, 5, 6],
          daysDisplay: 'Every day',
          checkCourts: false,
          enabled: true,
          postedMatchDates: [],
          creator: { name: 'Admin', jid: adminJid }
        }]
      ]);
      const activePolls = new Map();
      const ctx = { activePolls, recurringPolls };
      const nonAdminMsg = { key: { participant: nonAdminJid, remoteJid: dmChatId } };

      // 1. Direct !simulatepoll with --group from DM
      const directRes = await routeCommand(sock, '!simulatepoll 4 tomorrow 7pm --group="Alpha Tennis"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(directRes, /Mock Poll Simulation/i);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].jid, dmChatId, 'Mock poll must be sent to DM, not group');
      assert.equal(activePolls.size, 0);

      // 2. !simulatepoll recurring Friday --group="Alpha Tennis" selects rec_alpha cleanly
      const recKeywordRes = await routeCommand(sock, '!simulatepoll recurring Friday --group="Alpha Tennis"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(recKeywordRes, /Mock Poll Simulation/i);
      assert.match(recKeywordRes, /rec_alpha/);
      assert.equal(sentMessages.length, 2);
      assert.equal(sentMessages[1].jid, dmChatId, 'Recurring mock poll must be sent to DM, not Alpha group');

      // 3. !simulatepoll rec_beta Friday --group="Beta Pickleball"
      const recIdRes = await routeCommand(sock, '!simulatepoll rec_beta Friday -g beta', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(recIdRes, /Mock Poll Simulation/i);
      assert.match(recIdRes, /rec_beta/);
      assert.equal(sentMessages.length, 3);
      assert.equal(sentMessages[2].jid, dmChatId, 'Recurring mock poll must be sent to DM, not Beta group');

      // 4. Mismatched scheduleId + --group rejects cleanly
      const mismatchRes = await routeCommand(sock, '!simulatepoll rec_alpha Friday --group="Beta Pickleball"', dmChatId, 'User', nonAdminMsg, ctx);
      assert.match(mismatchRes, /was not found/i);

      // 5. simulate_poll tool with scheduleId + group from DM
      const toolRecRes = await executeTool(
        sock,
        dmChatId,
        'User',
        { name: 'simulate_poll', input: { scheduleId: 'rec_alpha', targetDayOrDate: 'Friday', group: 'Alpha Tennis' } },
        nonAdminMsg,
        ctx
      );
      assert.match(toolRecRes, /Mock Poll Simulation/i);
      assert.match(toolRecRes, /rec_alpha/);
      assert.equal(sentMessages.length, 4);
      assert.equal(sentMessages[3].jid, dmChatId);

      // 6. Reject --group inside a group chat
      const inGroupRes = await routeCommand(
        sock,
        '!simulatepoll recurring Friday --group="Beta Pickleball"',
        alphaJid,
        'Admin',
        { key: { participant: adminJid, remoteJid: alphaJid } },
        ctx
      );
      assert.match(inGroupRes, /only be used when sending commands in a direct message/i);
    });
  });
});
