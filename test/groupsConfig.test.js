const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { GROUPS_FILE, COURTS_FILE } = require('../lib/paths');
const {
  normalizeBookingPlayerLists,
  parseBookingSchedule,
  isSuperAdmin,
  loadRawConfig,
  saveRawConfig,
  getGroupJid,
  pauseCourtBookings,
  resumeCourtBookings,
  isTentativeBookingTitle,
  matchesTentativePattern,
  getClubClosedTitles,
  isClubClosedTitle,
  getGroupConfig,
  getCourtConfigName,
  isCourtBookingEnabled,
  isTennisRecordEnabled,
  getWeatherLocation,
  getWeatherLocationLabel,
  updateGroupConfig,
  formatGroupConfig,
  formatAllGroupsConfig,
  getQuietHours,
  parseQuietHours,
  parseLeaderboardScoring,
  normalizeLeaderboardScoring,
  getLeaderboardScoringMode,
  DEFAULT_LEADERBOARD_MIN_SETS,
  parseLeaderboardMinSets,
  normalizeLeaderboardMinSets,
  getLeaderboardMinSets,
  DEFAULT_RECURRING_POST_GRACE_MINUTES,
  parseRecurringPostGraceMinutes,
  normalizeRecurringPostGraceMinutes,
  getRecurringPostGraceMinutes,
  DEFAULT_PLAY_DURATION_MINUTES,
  parsePlayDuration,
  normalizePlayDuration,
  getPlayDuration,
  getConfiguredPlayDuration,
  resolveBookingDurationFromPlayDuration,
  getDefaultBookingDuration,
  addGroup,
  removeGroup,
  getChatHistoryRetentionDays,
  parseChatHistoryRetentionDays,
  formatChatHistoryRetentionLabel,
  getPollStateRetentionDays,
  parsePollStateRetentionDays,
  formatPollStateRetentionLabel,
  getScoresRetentionMonths,
  parseScoresRetentionMonths,
  formatScoresRetentionLabel,
  DEFAULT_PLAYER_RATING,
  parseDefaultRating,
  normalizeDefaultRating,
  formatDefaultRatingLabel,
  getDefaultRating,
  DEFAULT_MAX_LLM_CALLS_PER_DAY,
  parseMaxLlmCallsPerDay,
  normalizeMaxLlmCallsPerDay,
  formatMaxLlmCallsPerDayLabel,
  getMaxLlmCallsPerDay,
  DEFAULT_MIN_PLAYERS_TO_KEEP_COURT,
  parseMinPlayersToKeepCourt,
  normalizeMinPlayersToKeepCourt,
  formatMinPlayersToKeepCourtLabel,
  getMinPlayersToKeepCourt,
  DEFAULT_MIN_COURTS_TO_KEEP,
  parseMinCourtsToKeep,
  normalizeMinCourtsToKeep,
  formatMinCourtsToKeepLabel,
  getMinCourtsToKeep,
  DEFAULT_RATING_PROVIDER,
  VALID_RATING_PROVIDERS,
  parseRatingProvider,
  normalizeRatingProvider,
  formatRatingProviderLabel,
  getRatingProvider,
  isRatingLookupEnabled,
  getSuperAdminLids
} = require('../lib/groupsConfig');
const { handleGroupCommand, executeGroupTool } = require('../lib/commands/groupCommands');

describe('groupsConfig', () => {
  describe('normalizeBookingPlayerLists', () => {
    it('should normalize comma/semicolon delimited string to array of arrays', () => {
      const res = normalizeBookingPlayerLists('Alice, Bob; Charlie');
      assert.deepEqual(res, [['Alice', 'Bob'], ['Charlie']]);
    });

    it('should normalize 1D array of player names to 2D array', () => {
      const res = normalizeBookingPlayerLists(['Alice', 'Bob']);
      assert.deepEqual(res, [['Alice', 'Bob']]);
    });

    it('should preserve 2D array for multi-court bookings', () => {
      const input = [['Alice', 'Bob'], ['Charlie', 'Dave']];
      const res = normalizeBookingPlayerLists(input);
      assert.deepEqual(res, [['Alice', 'Bob'], ['Charlie', 'Dave']]);
    });

    it('should return empty array for null/undefined/empty input', () => {
      assert.deepEqual(normalizeBookingPlayerLists(null), []);
      assert.deepEqual(normalizeBookingPlayerLists(''), []);
      assert.deepEqual(normalizeBookingPlayerLists([]), []);
    });
  });

  describe('parseBookingSchedule', () => {
    it('should parse "-7days 7:00AM"', () => {
      const res = parseBookingSchedule('-7days 7:00AM');
      assert.ok(res);
      assert.equal(res.daysBefore, 7);
      assert.equal(res.hour, 7);
      assert.equal(res.minute, 0);
      assert.equal(res.formatted, '7am');
    });

    it('should parse "-1day 8:30pm"', () => {
      const res = parseBookingSchedule('-1day 8:30pm');
      assert.ok(res);
      assert.equal(res.daysBefore, 1);
      assert.equal(res.hour, 20);
      assert.equal(res.minute, 30);
      assert.equal(res.formatted, '8:30pm');
    });

    it('should return null for empty input', () => {
      assert.equal(parseBookingSchedule(''), null);
      assert.equal(parseBookingSchedule(null), null);
    });
  });

  describe('isSuperAdmin', () => {
    it('should return false for null or undefined sender', () => {
      assert.equal(isSuperAdmin(null), false);
      assert.equal(isSuperAdmin(undefined), false);
    });
  });

  describe('getGroupJid', () => {
    it('should resolve group JID by name, alias, or direct JID', () => {
      const jidByName = getGroupJid('Bot-testing');
      assert.ok(jidByName);
      assert.ok(jidByName.endsWith('@g.us'));
      const jidByDirect = getGroupJid(jidByName);
      assert.equal(jidByDirect, jidByName);
    });
  });

  describe('pauseCourtBookings and resumeCourtBookings', () => {
    it('should pause and resume court bookings for a specific group while preserving courtConfig', () => {
      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        const resPause = pauseCourtBookings('Bot-testing');
        assert.ok(resPause);
        assert.equal(resPause.all, false);
        const cfgPaused = loadRawConfig();
        const groupKey = resPause.jid;
        assert.equal(cfgPaused.groups[groupKey].courtBookingEnabled, false);
        assert.equal(cfgPaused.groups[groupKey].courtConfig, 'SCVCC');

        const resResume = resumeCourtBookings('Bot-testing');
        assert.ok(resResume);
        assert.equal(resResume.all, false);
        const cfgResumed = loadRawConfig();
        assert.equal(cfgResumed.groups[groupKey].courtBookingEnabled, true);
        assert.equal(cfgResumed.groups[groupKey].courtConfig, 'SCVCC');
      } finally {
        saveRawConfig(origConfig);
      }
    });

    it('should pause and resume court bookings for all groups', () => {
      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        const resPause = pauseCourtBookings('all');
        assert.ok(resPause);
        assert.equal(resPause.all, true);
        assert.ok(Array.isArray(resPause.affected));
        const cfgPaused = loadRawConfig();
        assert.equal(cfgPaused.defaults.courtBookingEnabled, false);
        for (const g of Object.values(cfgPaused.groups)) {
          assert.equal(g.courtBookingEnabled, false);
        }

        const resResume = resumeCourtBookings('all');
        assert.ok(resResume);
        assert.equal(resResume.all, true);
        const cfgResumed = loadRawConfig();
        assert.equal(cfgResumed.defaults.courtBookingEnabled, true);
        for (const g of Object.values(cfgResumed.groups)) {
          assert.equal(g.courtBookingEnabled, true);
        }
      } finally {
        saveRawConfig(origConfig);
      }
    });
  });

  describe("isTentativeBookingTitle and matchesTentativePattern", () => {
    it("should match plain string substrings case-insensitively", () => {
      assert.equal(matchesTentativePattern("Adult Tennis Clinic", "Clinic"), true);
      assert.equal(matchesTentativePattern("tennis clinic", "Clinic"), true);
      assert.equal(matchesTentativePattern("Private Lesson", "Clinic"), false);
      assert.equal(matchesTentativePattern(null, "Clinic"), false);
      assert.equal(matchesTentativePattern("Clinic", null), false);
    });

    it("should match regex literal string in /pattern/flags format", () => {
      assert.equal(matchesTentativePattern("Team Practice - Ct 1", "/^Team Practice/i"), true);
      assert.equal(matchesTentativePattern("team practice", "/^Team Practice/i"), true);
      assert.equal(matchesTentativePattern("Morning Team Practice", "/^Team Practice/i"), false);

      assert.equal(matchesTentativePattern("Junior Tennis Clinic", "/Junior.*Clinic/i"), true);
      assert.equal(matchesTentativePattern("Adult Clinic", "/Junior.*Clinic/i"), false);

      // Exact matching with ^...$
      assert.equal(matchesTentativePattern("Club Event", "/^Club Event$/i"), true);
      assert.equal(matchesTentativePattern("Club Event Special", "/^Club Event$/i"), false);
    });

    it("should match raw regex pattern strings", () => {
      assert.equal(matchesTentativePattern("Junior Tennis Clinic", "^Junior.*Clinic"), true);
      assert.equal(matchesTentativePattern("Adult Clinic", "^Junior.*Clinic"), false);
      assert.equal(matchesTentativePattern("Clinic Match Play", "^Clinic.*Play$"), true);
      assert.equal(matchesTentativePattern("Sunday Clinic Match Play", "^Clinic.*Play$"), false);
    });

    it("should support RegExp instances", () => {
      assert.equal(matchesTentativePattern("Adult Clinic", /^Adult Clinic$/i), true);
      assert.equal(matchesTentativePattern("Junior Clinic", /^Adult Clinic$/i), false);
    });

    it("should safely handle invalid regex strings without throwing", () => {
      assert.equal(matchesTentativePattern("Some Title", "/[unclosed/i"), false);
      assert.equal(matchesTentativePattern("Some Title", "[unclosed"), false);
    });

    it("should evaluate tentative booking titles using isTentativeBookingTitle", () => {
      const groupsConfig = require("../lib/groupsConfig");
      const origGetConfig = groupsConfig.getGroupConfig;
      try {
        groupsConfig.getGroupConfig = () => ({
          tentativeBookingTitles: [
            "Clinic",
            "/^Team Practice/i",
            "/Junior.*Clinic/i",
            "/^Club Event$/i"
          ]
        });
        assert.equal(isTentativeBookingTitle("Adult Tennis Clinic"), true);
        assert.equal(isTentativeBookingTitle("Team Practice - 1"), true);
        assert.equal(isTentativeBookingTitle("Early Team Practice"), false);
        assert.equal(isTentativeBookingTitle("Junior League Clinic"), true);
        assert.equal(isTentativeBookingTitle("Club Event"), true);
        assert.equal(isTentativeBookingTitle("Club Event Party"), false);
        assert.equal(isTentativeBookingTitle("Regular Booking"), false);
        assert.equal(isTentativeBookingTitle(""), false);
        assert.equal(isTentativeBookingTitle(null), false);
      } finally {
        groupsConfig.getGroupConfig = origGetConfig;
      }
    });
  });

  describe("quietHours in groupsConfig", () => {
    it("should include quietHours in getGroupConfig", () => {
      const cfg = getGroupConfig("Bot-testing");
      assert.ok(cfg.quietHours);
      assert.ok(cfg.quietHoursParsed);
      assert.ok(cfg.reminderQuietHours);
      assert.equal(cfg.quietHours, "22:00-07:00");
      assert.equal(cfg.reminderQuietHours, "10:00 PM – 7:00 AM");
    });

    it("should update quietHours in updateGroupConfig", () => {
      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        const updated = updateGroupConfig("Bot-testing", { quietHours: "11pm to 6am" });
        assert.ok(updated);
        assert.equal(updated.quietHours, "23:00-06:00");
        const cfg = getGroupConfig("Bot-testing");
        assert.equal(cfg.quietHours, "23:00-06:00");
        assert.equal(cfg.reminderQuietHours, "11:00 PM – 6:00 AM");
      } finally {
        saveRawConfig(origConfig);
      }
    });

    it("should display quietHours in formatGroupConfig and formatAllGroupsConfig", () => {
      const formatted = formatGroupConfig("Bot-testing");
      assert.match(formatted, /\*Reminder Quiet Hours:\* 10:00 PM – 7:00 AM/);

      const allFormatted = formatAllGroupsConfig();
      assert.match(allFormatted, /• Reminder Quiet Hours: 10:00 PM – 7:00 AM/);
    });
  });

  describe("clubClosedTitles in groupsConfig", () => {
    it("should support configuring, updating, clearing, and formatting clubClosedTitles", () => {
      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        const updated = updateGroupConfig("Bot-testing", {
          clubClosedTitles: "Club Closed, /^Thanksgiving/i"
        });
        assert.ok(updated);
        assert.deepEqual(updated.clubClosedTitles, ["Club Closed", "/^Thanksgiving/i"]);

        const cfg = getGroupConfig("Bot-testing");
        assert.deepEqual(cfg.clubClosedTitles, ["Club Closed", "/^Thanksgiving/i"]);
        assert.deepEqual(getClubClosedTitles("Bot-testing"), ["Club Closed", "/^Thanksgiving/i"]);

        const formatted = formatGroupConfig("Bot-testing");
        assert.match(formatted, /\*Club Closed Booking Titles:\* Club Closed, \/\^Thanksgiving\/i/);

        assert.equal(isClubClosedTitle("Club Closed - Maintenance", "Bot-testing"), true);
        assert.equal(isClubClosedTitle("Thanksgiving Holiday", "Bot-testing"), true);
        assert.equal(isClubClosedTitle("3.0+ Live Ball", "Bot-testing"), false);

        // Clearing via "none"
        const cleared = updateGroupConfig("Bot-testing", { clubClosedTitles: "none" });
        assert.deepEqual(cleared.clubClosedTitles, []);
        assert.equal(isClubClosedTitle("Club Closed - Maintenance", "Bot-testing"), false);
      } finally {
        saveRawConfig(origConfig);
      }
    });

    it("should support alias keys like closedBookingTitles in getGroupConfig mock", () => {
      const groupsConfig = require("../lib/groupsConfig");
      const origGetConfig = groupsConfig.getGroupConfig;
      try {
        groupsConfig.getGroupConfig = () => ({
          closedBookingTitles: ["Holiday Closure", "/^Maintenance/i"]
        });
        assert.equal(isClubClosedTitle("Holiday Closure"), true);
        assert.equal(isClubClosedTitle("Maintenance Window"), true);
        assert.equal(isClubClosedTitle("Normal Booking"), false);
      } finally {
        groupsConfig.getGroupConfig = origGetConfig;
      }
    });
  });

  describe("leaderboardScoring in groupsConfig and groupCommands", () => {
    it("should parse, normalize, update, format, validate, and reset leaderboardScoring", async () => {
      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        assert.equal(parseLeaderboardScoring("raw"), "raw");
        assert.equal(parseLeaderboardScoring("standard"), "raw");
        assert.equal(parseLeaderboardScoring("scaled"), "scaled");
        assert.equal(parseLeaderboardScoring("rating-scaled"), "scaled");
        assert.equal(parseLeaderboardScoring("approach2"), "scaled");
        assert.equal(parseLeaderboardScoring("elo"), "elo");
        assert.equal(parseLeaderboardScoring("expected"), "elo");
        assert.equal(parseLeaderboardScoring("approach1"), "elo");
        assert.equal(parseLeaderboardScoring("default"), null);
        assert.equal(parseLeaderboardScoring("reset"), null);
        assert.equal(parseLeaderboardScoring("invalid_mode"), undefined);
        assert.equal(normalizeLeaderboardScoring("invalid_mode", "raw"), "raw");

        const jid = getGroupJid("Bot-testing");
        assert.equal(getLeaderboardScoringMode(jid), "raw");

        const updatedScaled = updateGroupConfig("Bot-testing", { scoringMode: "scaled" });
        assert.equal(updatedScaled.leaderboardScoring, "scaled");
        assert.equal(updatedScaled.scoringMode, undefined);
        assert.equal(getLeaderboardScoringMode(jid), "scaled");
        assert.equal(getGroupConfig(jid).leaderboardScoring, "scaled");
        assert.match(formatGroupConfig("Bot-testing"), /\*Leaderboard Scoring:\* scaled \(Rating-Scaled Win\/Loss\)/);

        const updatedElo = updateGroupConfig("Bot-testing", { leaderboardScoring: "elo" });
        assert.equal(updatedElo.leaderboardScoring, "elo");
        assert.equal(getLeaderboardScoringMode(jid), "elo");
        assert.match(formatGroupConfig("Bot-testing"), /\*Leaderboard Scoring:\* elo \(Elo Expected vs Actual\)/);

        assert.throws(
          () => updateGroupConfig("Bot-testing", { leaderboardScoring: "bogus" }),
          /Invalid leaderboard scoring mode/
        );

        const resetRes = updateGroupConfig("Bot-testing", { leaderboardScoring: "default" });
        assert.equal(resetRes.leaderboardScoring, undefined);
        assert.equal(getLeaderboardScoringMode(jid), "raw");

        // Verify addGroup accepts object options + validates leaderboardScoring
        const tempJid = "99999999999999@g.us";
        const added = addGroup(tempJid, { name: "Temp Scoring Group", leaderboardScoring: "approach2" });
        assert.equal(added.name, "Temp Scoring Group");
        assert.equal(added.leaderboardScoring, "scaled");
        assert.equal(getLeaderboardScoringMode(tempJid), "scaled");
        removeGroup(tempJid);

        // Verify !setgroupconfig / !groupconfig and executeGroupTool
        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand(
            {},
            "!setgroupconfig Bot-testing leaderboardScoring=scaled",
            "dm@s.whatsapp.net",
            superJid
          );
          assert.match(cmdRes, /\*Leaderboard Scoring:\* scaled/);
          assert.equal(getLeaderboardScoringMode(jid), "scaled");

          const getCmdRes = await handleGroupCommand(
            {},
            "!groupconfig Bot-testing",
            "dm@s.whatsapp.net",
            superJid
          );
          assert.match(getCmdRes, /\*Leaderboard Scoring:\* scaled/);

          const badCmdRes = await handleGroupCommand(
            {},
            "!setgroupconfig Bot-testing leaderboardScoring=badvalue",
            "dm@s.whatsapp.net",
            superJid
          );
          assert.match(badCmdRes, /Invalid leaderboard scoring mode/);

          const toolRes = await executeGroupTool(
            {},
            "update_group_config",
            { jidOrName: "Bot-testing", leaderboardScoring: "elo" },
            superJid,
            "dm@s.whatsapp.net"
          );
          assert.match(toolRes, /\*Leaderboard Scoring:\* elo/);
          assert.equal(getLeaderboardScoringMode(jid), "elo");

          const toolResetRes = await executeGroupTool(
            {},
            "update_group_config",
            { jidOrName: "Bot-testing", leaderboardScoring: "default" },
            superJid,
            "dm@s.whatsapp.net"
          );
          assert.match(toolResetRes, /\*Leaderboard Scoring:\* raw \(Standard\)/);
          assert.equal(getLeaderboardScoringMode(jid), "raw");
        }
      } finally {
        saveRawConfig(origConfig);
      }
    });
  });

  describe("leaderboardMinSets in groupsConfig and groupCommands", () => {
    it("should parse, normalize, update, format, validate, and reset leaderboardMinSets (and alias leaderboardMinSet)", async () => {
      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        assert.equal(DEFAULT_LEADERBOARD_MIN_SETS, 5);
        assert.equal(parseLeaderboardMinSets(5), 5);
        assert.equal(parseLeaderboardMinSets("8"), 8);
        assert.equal(parseLeaderboardMinSets("6 sets"), 6);
        assert.equal(parseLeaderboardMinSets("off"), 0);
        assert.equal(parseLeaderboardMinSets("disabled"), 0);
        assert.equal(parseLeaderboardMinSets(0), 0);
        assert.equal(parseLeaderboardMinSets("default"), null);
        assert.equal(parseLeaderboardMinSets("reset"), null);
        assert.equal(parseLeaderboardMinSets(null), null);
        assert.equal(parseLeaderboardMinSets(-1), undefined);
        assert.equal(parseLeaderboardMinSets(105), undefined);
        assert.equal(parseLeaderboardMinSets(2.5), undefined);
        assert.equal(parseLeaderboardMinSets("bogus"), undefined);
        assert.equal(normalizeLeaderboardMinSets("bogus", 5), 5);

        const jid = getGroupJid("Bot-testing");
        assert.equal(getLeaderboardMinSets(jid), 5);
        assert.equal(getGroupConfig(jid).leaderboardMinSets, 5);
        assert.match(formatGroupConfig("Bot-testing"), /\*Leaderboard Min Sets:\* 5 sets \(Default\)/);

        const cfgWithDefaults = JSON.parse(JSON.stringify(loadRawConfig() || {}));
        cfgWithDefaults.defaults = cfgWithDefaults.defaults || { sport: "tennis", courtBookingEnabled: true };
        saveRawConfig(cfgWithDefaults);
        assert.match(formatAllGroupsConfig(), /• Leaderboard Min Sets: 5 sets \(Default\)/);

        cfgWithDefaults.defaults.leaderboardMinSet = 6;
        saveRawConfig(cfgWithDefaults);
        assert.equal(getLeaderboardMinSets(jid), 6);
        assert.match(formatAllGroupsConfig(), /• Leaderboard Min Sets: 6 sets/);

        delete cfgWithDefaults.defaults.leaderboardMinSet;
        if (!origConfig.defaults) delete cfgWithDefaults.defaults;
        saveRawConfig(cfgWithDefaults);
        assert.equal(getLeaderboardMinSets(jid), 5);

        const updatedViaAlias = updateGroupConfig("Bot-testing", { leaderboardMinSet: 8 });
        assert.equal(updatedViaAlias.leaderboardMinSets, 8);
        assert.equal(updatedViaAlias.leaderboardMinSet, undefined);
        assert.equal(getLeaderboardMinSets(jid), 8);
        assert.equal(getGroupConfig(jid).leaderboardMinSets, 8);
        assert.match(formatGroupConfig("Bot-testing"), /\*Leaderboard Min Sets:\* 8 sets/);

        const disabledRes = updateGroupConfig("Bot-testing", { leaderboardMinSets: "off" });
        assert.equal(disabledRes.leaderboardMinSets, 0);
        assert.equal(getLeaderboardMinSets(jid), 0);
        assert.match(formatGroupConfig("Bot-testing"), /\*Leaderboard Min Sets:\* 0 \(Disabled\)/);

        assert.throws(
          () => updateGroupConfig("Bot-testing", { leaderboardMinSets: -3 }),
          /Invalid leaderboard minimum sets/
        );

        const resetRes = updateGroupConfig("Bot-testing", { leaderboardMinSets: "default" });
        assert.equal(resetRes.leaderboardMinSets, undefined);
        assert.equal(getLeaderboardMinSets(jid), 5);

        const tempJid = "99999999999998@g.us";
        const added = addGroup(tempJid, { name: "Temp MinSets Group", leaderboardMinSet: 3 });
        assert.equal(added.name, "Temp MinSets Group");
        assert.equal(added.leaderboardMinSets, 3);
        assert.equal(getLeaderboardMinSets(tempJid), 3);
        removeGroup(tempJid);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand(
            {},
            "!setgroupconfig Bot-testing leaderboardMinSet=7",
            "dm@s.whatsapp.net",
            superJid
          );
          assert.match(cmdRes, /\*Leaderboard Min Sets:\* 7 sets/);
          assert.equal(getLeaderboardMinSets(jid), 7);

          const badCmdRes = await handleGroupCommand(
            {},
            "!setgroupconfig Bot-testing leaderboardMinSets=bad",
            "dm@s.whatsapp.net",
            superJid
          );
          assert.match(badCmdRes, /Invalid leaderboard minimum sets/);

          const toolRes = await executeGroupTool(
            {},
            "update_group_config",
            { jidOrName: "Bot-testing", leaderboardMinSets: 4 },
            superJid,
            "dm@s.whatsapp.net"
          );
          assert.match(toolRes, /\*Leaderboard Min Sets:\* 4 sets/);
          assert.equal(getLeaderboardMinSets(jid), 4);

          const toolResetRes = await executeGroupTool(
            {},
            "update_group_config",
            { jidOrName: "Bot-testing", leaderboardMinSets: "default" },
            superJid,
            "dm@s.whatsapp.net"
          );
          assert.match(toolResetRes, /\*Leaderboard Min Sets:\* 5 sets \(Default\)/);
          assert.equal(getLeaderboardMinSets(jid), 5);
        }
      } finally {
        saveRawConfig(origConfig);
      }
    });
  });

  describe('recurringPostGraceMinutes in groupsConfig and groupCommands', () => {
    it('should parse, normalize, update, format, validate, and reset recurringPostGraceMinutes', async () => {
      assert.equal(DEFAULT_RECURRING_POST_GRACE_MINUTES, 90);
      assert.equal(parseRecurringPostGraceMinutes(90), 90);
      assert.equal(parseRecurringPostGraceMinutes('45m'), 45);
      assert.equal(parseRecurringPostGraceMinutes('1.5h'), 90);
      assert.equal(parseRecurringPostGraceMinutes('2 hours'), 120);
      assert.equal(parseRecurringPostGraceMinutes('default'), null);
      assert.equal(parseRecurringPostGraceMinutes('reset'), null);
      assert.equal(parseRecurringPostGraceMinutes(null), null);
      assert.equal(parseRecurringPostGraceMinutes(0), undefined);
      assert.equal(parseRecurringPostGraceMinutes(-10), undefined);
      assert.equal(parseRecurringPostGraceMinutes(2000), undefined);
      assert.equal(parseRecurringPostGraceMinutes('invalid'), undefined);
      assert.equal(normalizeRecurringPostGraceMinutes('bad', 90), 90);

      const origConfig = JSON.parse(JSON.stringify(loadRawConfig() || {}));
      try {
        const jid = getGroupJid('Bot-testing');
        assert.ok(jid, 'Bot-testing JID should exist');

        assert.equal(getRecurringPostGraceMinutes(jid), 90);
        assert.equal(getGroupConfig(jid).recurringPostGraceMinutes, 90);

        updateGroupConfig('Bot-testing', { recurringPostGraceMinutes: '2h' });
        assert.equal(getRecurringPostGraceMinutes(jid), 120);
        assert.match(formatGroupConfig('Bot-testing'), /\*Recurring Poll Post Grace:\* 120 mins/);
        assert.match(formatAllGroupsConfig(), /\*Recurring Poll Post Grace:\* 120 mins/);

        updateGroupConfig('Bot-testing', { postGraceMinutes: '30m' });
        assert.equal(getRecurringPostGraceMinutes(jid), 30);
        assert.equal(loadRawConfig().groups[jid].postGraceMinutes, undefined);
        assert.equal(loadRawConfig().groups[jid].recurringPostGraceMinutes, 30);

        assert.throws(() => updateGroupConfig('Bot-testing', { recurringPostGraceMinutes: '0' }), /Invalid recurring post grace window/);
        assert.throws(() => updateGroupConfig('Bot-testing', { recurringPostGraceMinutes: 'abc' }), /Invalid recurring post grace window/);

        updateGroupConfig('Bot-testing', { recurringPostGraceMinutes: 'default' });
        assert.equal(getRecurringPostGraceMinutes(jid), 90);
        assert.equal(loadRawConfig().groups[jid].recurringPostGraceMinutes, undefined);

        const tempJid = '999999999999999@g.us';
        addGroup(tempJid, { name: 'GraceTestGroup', recurringPostGraceMinutes: '45m' });
        assert.equal(getRecurringPostGraceMinutes(tempJid), 45);
        removeGroup(tempJid);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand(
            {},
            '!setgroupconfig Bot-testing recurringPostGraceMinutes=60m',
            'dm@s.whatsapp.net',
            superJid
          );
          assert.match(cmdRes, /\*Recurring Poll Post Grace:\* 60 mins/);
          assert.equal(getRecurringPostGraceMinutes(jid), 60);

          const toolResetRes = await executeGroupTool(
            {},
            'update_group_config',
            { jidOrName: 'Bot-testing', recurringPostGraceMinutes: 'default' },
            superJid,
            'dm@s.whatsapp.net'
          );
          assert.match(toolResetRes, /\*Recurring Poll Post Grace:\* 90 mins/);
          assert.equal(getRecurringPostGraceMinutes(jid), 90);
        }
      } finally {
        saveRawConfig(origConfig);
      }
    });
  });

  describe('playDuration in groupsConfig and groupCommands', () => {
    it('should parse, normalize, inherit defaults, derive booking duration, update, format, validate, reset, and ignore sessionDuration/bookingDuration', async () => {
      assert.equal(DEFAULT_PLAY_DURATION_MINUTES, 90);
      assert.equal(parsePlayDuration(90), 90);
      assert.equal(parsePlayDuration(120), 120);
      assert.equal(parsePlayDuration('90m'), 90);
      assert.equal(parsePlayDuration('1.5h'), 90);
      assert.equal(parsePlayDuration('2 hours'), 120);
      assert.equal(parsePlayDuration('1h 30m'), 90);
      assert.equal(parsePlayDuration('two hours'), 120);
      assert.equal(parsePlayDuration('default'), null);
      assert.equal(parsePlayDuration('reset'), null);
      assert.equal(parsePlayDuration(null), null);
      assert.equal(parsePlayDuration(0), undefined);
      assert.equal(parsePlayDuration(-15), undefined);
      assert.equal(parsePlayDuration(10), undefined);
      assert.equal(parsePlayDuration(800), undefined);
      assert.equal(parsePlayDuration('invalid'), undefined);
      assert.equal(normalizePlayDuration('bad', 90), 90);

      const origExists = fs.existsSync(GROUPS_FILE);
      const origContent = origExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;
      try {
        const groupJid = '120363000000099999@g.us';
        saveRawConfig({
          defaults: {
            sport: 'tennis',
            courtBookingEnabled: true
          },
          groups: {
            [groupJid]: {
              name: 'PlayDurationTestGroup',
              courtBookingEnabled: true,
              sessionDuration: 180,
              bookingDuration: 60
            }
          }
        });

        // Default fallback when unset (and sessionDuration is not supported)
        assert.equal(getPlayDuration(groupJid), 90);
        assert.equal(getConfiguredPlayDuration(groupJid), null);
        assert.equal(getGroupConfig(groupJid).playDuration, 90);
        assert.equal(getGroupConfig(groupJid).playDurationConfigured, false);
        assert.equal(getGroupConfig(groupJid).bookingDuration, undefined);
        assert.equal(getDefaultBookingDuration(groupJid), 90);

        // Global defaults inheritance
        saveRawConfig({
          defaults: {
            sport: 'tennis',
            playDuration: 150
          },
          groups: {
            [groupJid]: {
              name: 'PlayDurationTestGroup',
              courtBookingEnabled: true
            }
          }
        });
        assert.equal(getPlayDuration(groupJid), 150);
        assert.equal(getConfiguredPlayDuration(groupJid), 150);
        assert.equal(getDefaultBookingDuration(groupJid), 120);
        assert.equal(resolveBookingDurationFromPlayDuration(60), 60);
        assert.equal(resolveBookingDurationFromPlayDuration(45), 30);
        assert.equal(resolveBookingDurationFromPlayDuration(105), 90);
        assert.match(formatAllGroupsConfig(), /• Play Duration: 150 mins/);

        // Group override via updateGroupConfig & canonical key normalization
        updateGroupConfig('PlayDurationTestGroup', { defaultPlayDuration: '2h' });
        assert.equal(getPlayDuration(groupJid), 120);
        assert.equal(getConfiguredPlayDuration(groupJid), 120);
        assert.equal(loadRawConfig().groups[groupJid].defaultPlayDuration, undefined);
        assert.equal(loadRawConfig().groups[groupJid].playDuration, 120);
        assert.equal(getDefaultBookingDuration(groupJid), 120);
        assert.match(formatGroupConfig('PlayDurationTestGroup'), /\*Play Duration:\* 120 mins/);

        // Invalid value rejection
        assert.throws(() => updateGroupConfig('PlayDurationTestGroup', { playDuration: '5' }), /Invalid play duration/);
        assert.throws(() => updateGroupConfig('PlayDurationTestGroup', { playDuration: 'abc' }), /Invalid play duration/);

        // Reset to inherited / default
        updateGroupConfig('PlayDurationTestGroup', { playDuration: 'default' });
        assert.equal(loadRawConfig().groups[groupJid].playDuration, undefined);
        assert.equal(getPlayDuration(groupJid), 150);

        // bookingDuration in updateGroupConfig / addGroup is ignored (not stored)
        updateGroupConfig('PlayDurationTestGroup', { bookingDuration: '60m', playDuration: '60m' });
        assert.equal(loadRawConfig().groups[groupJid].bookingDuration, undefined);
        assert.equal(loadRawConfig().groups[groupJid].playDuration, 60);
        assert.equal(getDefaultBookingDuration(groupJid), 60);
        updateGroupConfig('PlayDurationTestGroup', { playDuration: 'default' });

        // addGroup with playDuration (and verifying sessionDuration is ignored)
        const tempJid = '999999999999888@g.us';
        addGroup(tempJid, { name: 'AddedPlayGroup', playDuration: '1h 45m' });
        assert.equal(getPlayDuration(tempJid), 105);
        assert.equal(getConfiguredPlayDuration(tempJid), 105);
        removeGroup(tempJid);

        addGroup(tempJid, { name: 'IgnoredSessionGroup', sessionDuration: '2h', bookingDuration: '60m' });
        assert.equal(loadRawConfig().groups[tempJid].playDuration, undefined);
        assert.equal(loadRawConfig().groups[tempJid].bookingDuration, undefined);
        removeGroup(tempJid);

        // !setgroupconfig and update_group_config tool
        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand({}, '!setgroupconfig PlayDurationTestGroup playDuration=180', 'dm@s.whatsapp.net', superJid);
          assert.match(cmdRes, /\*Play Duration:\* 180 mins/);
          assert.equal(getConfiguredPlayDuration(groupJid), 180);

          const toolRes = await executeGroupTool({}, 'update_group_config', { jidOrName: 'PlayDurationTestGroup', playDuration: 'default' }, superJid, 'dm@s.whatsapp.net');
          assert.match(toolRes, /\*Play Duration:\* 150 mins/);
          assert.equal(loadRawConfig().groups[groupJid].playDuration, undefined);
        }
      } finally {
        if (origExists) fs.writeFileSync(GROUPS_FILE, origContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('courtConfig metadata when courtBookingEnabled is false', () => {
    it('preserves courtConfig for weather, closingTime, addGroup, updateGroupConfig, and formatGroupConfig', () => {
      const courtsConfig = require('../lib/courtsConfig');
      const { getPollUnpinAtMs } = require('../lib/commands/poll/lifecycle');
      const { createSanJoseDate } = require('../lib/pollTime');

      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;
      const origCourtsExists = fs.existsSync(COURTS_FILE);
      const origCourtsContent = origCourtsExists ? fs.readFileSync(COURTS_FILE, 'utf-8') : null;

      try {
        fs.writeFileSync(COURTS_FILE, JSON.stringify({
          scvcc: {
            host: 'https://www.scvcc.com',
            description: 'SCVCC Tennis Courts',
            location: '37.2812, -121.7629',
            closingTime: '10:00pm',
            configs: [{ name: 'SCVCC' }]
          },
          bayclub: {
            host: 'https://www.example.com',
            description: 'BayClub Tennis',
            location: '37.3861, -121.9682',
            closingTime: '9:30pm',
            configs: [{ name: 'BayClub' }]
          }
        }, null, 2));
        courtsConfig.reloadConfig();

        const groupJid = '120363000000088888@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true, courtConfig: 'SCVCC' },
          groups: {}
        });

        // addGroup with string 'false' preserves courtConfig
        const added = addGroup(groupJid, {
          name: 'BayClub Social',
          courtBookingEnabled: 'false',
          courtConfig: 'BayClub'
        });
        assert.equal(added.courtBookingEnabled, false);
        assert.equal(added.courtConfig, 'BayClub');

        // Booking/lookup remains disabled, while courtConfig metadata resolves directly
        assert.equal(isCourtBookingEnabled(groupJid), false);
        assert.equal(getCourtConfigName(groupJid), 'BayClub');
        const resolvedCfg = getGroupConfig(groupJid);
        assert.equal(resolvedCfg.courtBookingEnabled, false);
        assert.equal(resolvedCfg.courtConfig, 'BayClub');
        assert.equal(getWeatherLocation(groupJid), 'BayClub Tennis (37.3861, -121.9682)');
        assert.equal(getWeatherLocationLabel(groupJid), 'BayClub Tennis');

        // formatGroupConfig still shows Court Config and Weather Location
        const formatted = formatGroupConfig(groupJid);
        assert.match(formatted, /\*Court Booking Enabled:\* No/);
        assert.match(formatted, /\*Court Config:\* BayClub/);
        assert.match(formatted, /\*Weather Location:\* BayClub Tennis \(37\.3861, -121\.9682\)/);

        // resolvePollClosingTime / getPollUnpinAtMs respects BayClub's 9:30pm closing time
        const playMs = createSanJoseDate(2026, 11, 10, 20, 0, 0).getTime(); // 8:00 PM PT
        const expectedClosingMs = createSanJoseDate(2026, 11, 10, 21, 30, 0).getTime(); // 9:30 PM PT
        const unpinMs = getPollUnpinAtMs({
          remoteJid: groupJid,
          playAt: new Date(playMs).toISOString(),
          unpinAtClosingTime: true
        });
        assert.equal(unpinMs, expectedClosingMs);

        // updateGroupConfig normalizes string 'false'/'true' and clears courtConfig with 'none'
        updateGroupConfig(groupJid, { courtBookingEnabled: 'true' });
        assert.equal(isCourtBookingEnabled(groupJid), true);
        assert.equal(getCourtConfigName(groupJid), 'BayClub');

        updateGroupConfig(groupJid, { courtBookingEnabled: 'false' });
        assert.equal(isCourtBookingEnabled(groupJid), false);
        assert.equal(getCourtConfigName(groupJid), 'BayClub');

        updateGroupConfig(groupJid, { courtConfig: 'none' });
        assert.equal(loadRawConfig().groups[groupJid].courtConfig, undefined);
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();

        if (origCourtsExists) fs.writeFileSync(COURTS_FILE, origCourtsContent, 'utf-8');
        else if (fs.existsSync(COURTS_FILE)) fs.unlinkSync(COURTS_FILE);
        courtsConfig.reloadConfig();
      }
    });
  });

  describe('tennisRecordEnabled per-group configuration', () => {
    it('defaults to true, supports defaults.tennisRecordEnabled, addGroup, updateGroupConfig, and formatGroupConfig', () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000077771@g.us';
        const groupB = '120363000000077772@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true },
          groups: {}
        });

        assert.equal(getGroupConfig().tennisRecordEnabled, true);
        assert.equal(isTennisRecordEnabled(null), true);

        const addedA = addGroup(groupA, {
          name: 'Pickleball Social',
          sport: 'pickleball',
          tennisRecordEnabled: 'false'
        });
        assert.equal(addedA.tennisRecordEnabled, false);
        assert.equal(isTennisRecordEnabled(groupA), false);
        assert.equal(getGroupConfig(groupA).tennisRecordEnabled, false);

        const addedB = addGroup(groupB, {
          name: 'Tennis Competitive',
          sport: 'tennis'
        });
        assert.equal(addedB.tennisRecordEnabled, undefined);
        assert.equal(isTennisRecordEnabled(groupB), true);

        assert.match(formatGroupConfig(groupA), /\*TennisRecord Enabled:\* No/);
        assert.match(formatGroupConfig(groupB), /\*TennisRecord Enabled:\* Yes/);
        assert.match(formatAllGroupsConfig(), /• TennisRecord Enabled: Yes/);

        updateGroupConfig(groupA, { tennisRecordEnabled: 'true' });
        assert.equal(isTennisRecordEnabled(groupA), true);

        // Resetting groupA to 'default' clears explicit override and inherits defaults.tennisRecordEnabled
        updateGroupConfig(groupA, { tennisRecordEnabled: 'default' });
        assert.equal(loadRawConfig().groups[groupA].tennisRecordEnabled, undefined);

        const cfg = loadRawConfig();
        cfg.defaults.tennisRecordEnabled = false;
        saveRawConfig(cfg);
        assert.equal(isTennisRecordEnabled(groupA), false);
        assert.equal(isTennisRecordEnabled(groupB), false);
        assert.match(formatAllGroupsConfig(), /• TennisRecord Enabled: No/);
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('configurable data retention settings (chatHistoryRetentionDays, pollStateRetentionDays, scoresRetentionMonths)', () => {
    it('defaults to 14d / 14d / 1m, supports parsing/validation, defaults inheritance, updateGroupConfig reset, and formatting', () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000088881@g.us';
        const groupB = '120363000000088882@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis' },
          groups: {}
        });

        assert.equal(getChatHistoryRetentionDays(null), 14);
        assert.equal(getPollStateRetentionDays(null), 14);
        assert.equal(getScoresRetentionMonths(null), 1);
        assert.equal(parseChatHistoryRetentionDays('2w'), 14);
        assert.equal(parsePollStateRetentionDays('21d'), 21);
        assert.equal(parseScoresRetentionMonths('2m'), 2);
        assert.equal(parseScoresRetentionMonths(0), 0);
        assert.equal(formatChatHistoryRetentionLabel(14), '14 days');
        assert.equal(formatPollStateRetentionLabel(1), '1 day');
        assert.equal(formatScoresRetentionLabel(0), '0 months (No scores kept)');
        assert.equal(formatScoresRetentionLabel(1), '1 month');
        assert.equal(formatScoresRetentionLabel(2), '2 months');

        addGroup(groupA, {
          name: 'Retention Group A',
          chatHistoryRetentionDays: '30d',
          pollStateRetentionDays: '3w',
          scoresRetentionMonths: 2
        });
        addGroup(groupB, { name: 'Retention Group B' });

        assert.equal(getChatHistoryRetentionDays(groupA), 30);
        assert.equal(getPollStateRetentionDays(groupA), 21);
        assert.equal(getScoresRetentionMonths(groupA), 2);
        assert.equal(getChatHistoryRetentionDays(groupB), 14);
        assert.equal(getPollStateRetentionDays(groupB), 14);
        assert.equal(getScoresRetentionMonths(groupB), 1);

        const fmtA = formatGroupConfig(groupA);
        assert.match(fmtA, /\*Chat History Retention:\* 30 days/);
        assert.match(fmtA, /\*Poll State Retention:\* 21 days/);
        assert.match(fmtA, /\*Scores Retention:\* 2 months/);

        assert.throws(() => updateGroupConfig(groupA, { chatHistoryRetentionDays: 0 }), /Invalid chat history retention/i);
        assert.throws(() => updateGroupConfig(groupA, { pollStateRetentionDays: 5000 }), /Invalid poll state retention/i);
        assert.throws(() => updateGroupConfig(groupA, { scoresRetentionMonths: -1 }), /Invalid scores retention/i);

        updateGroupConfig(groupA, { scoresRetentionMonths: 0 });
        assert.equal(getScoresRetentionMonths(groupA), 0);
        assert.match(formatGroupConfig(groupA), /\*Scores Retention:\* 0 months \(No scores kept\)/);

        updateGroupConfig(groupA, { chatHistoryRetentionDays: 'default', pollStateRetentionDays: 'default', scoresRetentionMonths: 'default' });
        const raw = loadRawConfig();
        assert.equal(raw.groups[groupA].chatHistoryRetentionDays, undefined);
        assert.equal(raw.groups[groupA].pollStateRetentionDays, undefined);
        assert.equal(raw.groups[groupA].scoresRetentionMonths, undefined);
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('defaultRating per-group configuration', () => {
    it('defaults to 3.0, validates [2.5, 4.5], supports defaults inheritance, updateGroupConfig, reset, and formatting', async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000099991@g.us';
        const groupB = '120363000000099992@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true },
          groups: {}
        });

        assert.equal(DEFAULT_PLAYER_RATING, 3.0);
        assert.equal(getGroupConfig().defaultRating, 3.0);
        assert.equal(getDefaultRating(null), 3.0);
        assert.equal(parseDefaultRating('3.75'), 3.75);
        assert.equal(parseDefaultRating('3.756'), 3.76);
        assert.equal(parseDefaultRating('2.4'), undefined);
        assert.equal(parseDefaultRating('4.6'), undefined);
        assert.equal(parseDefaultRating('default'), null);
        assert.equal(normalizeDefaultRating(null, 3.25), 3.25);
        assert.equal(formatDefaultRatingLabel(3.5), '3.50');

        const addedA = addGroup(groupA, {
          name: 'DefaultRatingGroupA',
          defaultRating: '3.75'
        });
        assert.equal(addedA.defaultRating, 3.75);
        assert.equal(getDefaultRating(groupA), 3.75);
        assert.equal(getGroupConfig(groupA).defaultRating, 3.75);

        const addedB = addGroup(groupB, {
          name: 'DefaultRatingGroupB'
        });
        assert.equal(addedB.defaultRating, undefined);
        assert.equal(getDefaultRating(groupB), 3.0);

        assert.throws(() => addGroup('120363000000099993@g.us', { name: 'BadGroup', defaultRating: '2.0' }), /Invalid default rating/);
        assert.throws(() => updateGroupConfig(groupA, { defaultRating: '4.6' }), /Invalid default rating/);
        assert.throws(() => updateGroupConfig(groupA, { defaultRating: 'abc' }), /Invalid default rating/);

        assert.match(formatGroupConfig(groupA), /\*Default Rating:\* 3\.75/);
        assert.match(formatGroupConfig(groupB), /\*Default Rating:\* 3\.00/);
        assert.match(formatAllGroupsConfig(), /• Default Rating: 3\.00/);

        // Alias normalization + canonical storage
        updateGroupConfig(groupA, { initialRating: '4.0' });
        assert.equal(getDefaultRating(groupA), 4.0);
        assert.equal(loadRawConfig().groups[groupA].initialRating, undefined);
        assert.equal(loadRawConfig().groups[groupA].defaultRating, 4.0);

        // Reset to 'default' removes group override and inherits defaults.defaultRating
        updateGroupConfig(groupA, { defaultRating: 'default' });
        assert.equal(loadRawConfig().groups[groupA].defaultRating, undefined);

        const cfg = loadRawConfig();
        cfg.defaults.defaultRating = 3.5;
        saveRawConfig(cfg);
        assert.equal(getDefaultRating(null), 3.5);
        assert.equal(getDefaultRating(groupA), 3.5);
        assert.equal(getDefaultRating(groupB), 3.5);
        assert.match(formatAllGroupsConfig(), /• Default Rating: 3\.50/);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand({}, '!setgroupconfig DefaultRatingGroupA defaultRating=4.25', 'dm@s.whatsapp.net', superJid);
          assert.match(cmdRes, /\*Default Rating:\* 4\.25/);
          assert.equal(getDefaultRating(groupA), 4.25);

          const toolRes = await executeGroupTool({}, 'update_group_config', { jidOrName: 'DefaultRatingGroupA', defaultRating: 'default' }, superJid, 'dm@s.whatsapp.net');
          assert.match(toolRes, /\*Default Rating:\* 3\.50/);
          assert.equal(loadRawConfig().groups[groupA].defaultRating, undefined);
        }
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('maxLlmCallsPerDay per-group configuration', () => {
    it('defaults to unlimited (null), validates >= 0 integers, supports defaults inheritance, unlimited override, default reset, and formatting', async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000077771@g.us';
        const groupB = '120363000000077772@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true },
          groups: {}
        });

        assert.equal(DEFAULT_MAX_LLM_CALLS_PER_DAY, null);
        assert.equal(getGroupConfig().maxLlmCallsPerDay, null);
        assert.equal(getMaxLlmCallsPerDay(null), null);
        assert.equal(parseMaxLlmCallsPerDay('25'), 25);
        assert.equal(parseMaxLlmCallsPerDay(0), 0);
        assert.equal(parseMaxLlmCallsPerDay('unlimited'), null);
        assert.equal(parseMaxLlmCallsPerDay('default'), null);
        assert.equal(parseMaxLlmCallsPerDay(-1), undefined);
        assert.equal(parseMaxLlmCallsPerDay(3.5), undefined);
        assert.equal(parseMaxLlmCallsPerDay('abc'), undefined);
        assert.equal(normalizeMaxLlmCallsPerDay('unlimited', 20), null);
        assert.equal(normalizeMaxLlmCallsPerDay(10, 20), 10);
        assert.equal(formatMaxLlmCallsPerDayLabel(null), 'Unlimited');
        assert.equal(formatMaxLlmCallsPerDayLabel(0), '0 / day (Disabled)');
        assert.equal(formatMaxLlmCallsPerDayLabel(1), '1 call / day');
        assert.equal(formatMaxLlmCallsPerDayLabel(20), '20 calls / day');

        const addedA = addGroup(groupA, {
          name: 'LlmLimitGroupA',
          maxLlmCallsPerDay: '15'
        });
        assert.equal(addedA.maxLlmCallsPerDay, 15);
        assert.equal(getMaxLlmCallsPerDay(groupA), 15);
        assert.equal(getGroupConfig(groupA).maxLlmCallsPerDay, 15);

        const addedB = addGroup(groupB, { name: 'LlmLimitGroupB' });
        assert.equal(addedB.maxLlmCallsPerDay, undefined);
        assert.equal(getMaxLlmCallsPerDay(groupB), null);

        assert.throws(() => addGroup('120363000000077773@g.us', { name: 'BadLlmGroup', maxLlmCallsPerDay: -5 }), /Invalid daily LLM call limit/);
        assert.throws(() => updateGroupConfig(groupA, { maxLlmCallsPerDay: '2.5' }), /Invalid daily LLM call limit/);
        assert.throws(() => updateGroupConfig(groupA, { maxLlmCallsPerDay: 'abc' }), /Invalid daily LLM call limit/);

        assert.match(formatGroupConfig(groupA), /\*Max LLM Calls Per Day:\* 15 calls \/ day/);
        assert.match(formatGroupConfig(groupB), /\*Max LLM Calls Per Day:\* Unlimited/);
        assert.match(formatAllGroupsConfig(), /• Max LLM Calls Per Day: Unlimited/);

        // Alias normalization + canonical storage
        updateGroupConfig(groupA, { dailyLlmCallLimit: '0' });
        assert.equal(getMaxLlmCallsPerDay(groupA), 0);
        assert.equal(loadRawConfig().groups[groupA].dailyLlmCallLimit, undefined);
        assert.equal(loadRawConfig().groups[groupA].maxLlmCallsPerDay, 0);
        assert.match(formatGroupConfig(groupA), /\*Max LLM Calls Per Day:\* 0 \/ day \(Disabled\)/);

        // Set global default and verify groupA inherits after 'default', while 'unlimited' overrides global default
        const cfg = loadRawConfig();
        cfg.defaults.maxLlmCallsPerDay = 30;
        saveRawConfig(cfg);
        assert.equal(getMaxLlmCallsPerDay(null), 30);
        assert.equal(getMaxLlmCallsPerDay(groupB), 30);
        assert.equal(getMaxLlmCallsPerDay(groupA), 0);
        assert.match(formatAllGroupsConfig(), /• Max LLM Calls Per Day: 30 calls \/ day/);

        updateGroupConfig(groupA, { maxLlmCallsPerDay: 'unlimited' });
        assert.equal(loadRawConfig().groups[groupA].maxLlmCallsPerDay, null);
        assert.equal(getMaxLlmCallsPerDay(groupA), null);
        assert.match(formatGroupConfig(groupA), /\*Max LLM Calls Per Day:\* Unlimited/);

        updateGroupConfig(groupA, { maxLlmCallsPerDay: 'default' });
        assert.equal(loadRawConfig().groups[groupA].maxLlmCallsPerDay, undefined);
        assert.equal(getMaxLlmCallsPerDay(groupA), 30);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand({}, '!setgroupconfig LlmLimitGroupA maxLlmCallsPerDay=12', 'dm@s.whatsapp.net', superJid);
          assert.match(cmdRes, /\*Max LLM Calls Per Day:\* 12 calls \/ day/);
          assert.equal(getMaxLlmCallsPerDay(groupA), 12);

          const toolRes = await executeGroupTool({}, 'update_group_config', { jidOrName: 'LlmLimitGroupA', maxLlmCallsPerDay: 'default' }, superJid, 'dm@s.whatsapp.net');
          assert.match(toolRes, /\*Max LLM Calls Per Day:\* 30 calls \/ day/);
          assert.equal(loadRawConfig().groups[groupA].maxLlmCallsPerDay, undefined);
        }
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('minPlayersToKeepCourt per-group configuration', () => {
    it('defaults to 3, validates [2, 4], supports defaults inheritance, alias normalization, reset, and formatting', async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000088881@g.us';
        const groupB = '120363000000088882@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true },
          groups: {}
        });

        assert.equal(DEFAULT_MIN_PLAYERS_TO_KEEP_COURT, 3);
        assert.equal(getGroupConfig().minPlayersToKeepCourt, 3);
        assert.equal(getMinPlayersToKeepCourt(null), 3);
        assert.equal(parseMinPlayersToKeepCourt(2), 2);
        assert.equal(parseMinPlayersToKeepCourt('4'), 4);
        assert.equal(parseMinPlayersToKeepCourt('default'), null);
        assert.equal(parseMinPlayersToKeepCourt(1), undefined);
        assert.equal(parseMinPlayersToKeepCourt(5), undefined);
        assert.equal(parseMinPlayersToKeepCourt(2.5), undefined);
        assert.equal(parseMinPlayersToKeepCourt('abc'), undefined);
        assert.equal(normalizeMinPlayersToKeepCourt(null, 2), 2);
        assert.equal(formatMinPlayersToKeepCourtLabel(2), '2 players');
        assert.equal(formatMinPlayersToKeepCourtLabel(3), '3 players (Default)');

        const addedA = addGroup(groupA, {
          name: 'MinKeepGroupA',
          minPlayersToKeepCourt: '2'
        });
        assert.equal(addedA.minPlayersToKeepCourt, 2);
        assert.equal(getMinPlayersToKeepCourt(groupA), 2);
        assert.equal(getGroupConfig(groupA).minPlayersToKeepCourt, 2);

        const addedB = addGroup(groupB, { name: 'MinKeepGroupB' });
        assert.equal(addedB.minPlayersToKeepCourt, undefined);
        assert.equal(getMinPlayersToKeepCourt(groupB), 3);

        assert.throws(() => addGroup('120363000000088883@g.us', { name: 'BadMinKeep', minPlayersToKeepCourt: 1 }), /Invalid minimum players to keep court/);
        assert.throws(() => updateGroupConfig(groupA, { minPlayersToKeepCourt: '5' }), /Invalid minimum players to keep court/);
        assert.throws(() => updateGroupConfig(groupA, { minPlayersToKeepCourt: 'abc' }), /Invalid minimum players to keep court/);

        assert.match(formatGroupConfig(groupA), /\*Min Players To Keep Court:\* 2 players/);
        assert.match(formatGroupConfig(groupB), /\*Min Players To Keep Court:\* 3 players \(Default\)/);
        assert.match(formatAllGroupsConfig(), /• Min Players To Keep Court: 3 players \(Default\)/);

        // Alias normalization + canonical storage
        updateGroupConfig(groupA, { minDoublesPlayersToKeepCourt: '4' });
        assert.equal(getMinPlayersToKeepCourt(groupA), 4);
        assert.equal(loadRawConfig().groups[groupA].minDoublesPlayersToKeepCourt, undefined);
        assert.equal(loadRawConfig().groups[groupA].minPlayersToKeepCourt, 4);

        // Reset to 'default' removes group override and inherits defaults.minPlayersToKeepCourt
        updateGroupConfig(groupA, { minPlayersToKeepCourt: 'default' });
        assert.equal(loadRawConfig().groups[groupA].minPlayersToKeepCourt, undefined);

        const cfg = loadRawConfig();
        cfg.defaults.minPlayersToKeepCourt = 2;
        saveRawConfig(cfg);
        assert.equal(getMinPlayersToKeepCourt(null), 2);
        assert.equal(getMinPlayersToKeepCourt(groupA), 2);
        assert.equal(getMinPlayersToKeepCourt(groupB), 2);
        assert.match(formatAllGroupsConfig(), /• Min Players To Keep Court: 2 players/);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand({}, '!setgroupconfig MinKeepGroupA minPlayersToKeepCourt=3', 'dm@s.whatsapp.net', superJid);
          assert.match(cmdRes, /\*Min Players To Keep Court:\* 3 players \(Default\)/);
          assert.equal(getMinPlayersToKeepCourt(groupA), 3);

          const toolRes = await executeGroupTool({}, 'update_group_config', { jidOrName: 'MinKeepGroupA', minPlayersToKeepCourt: 'default' }, superJid, 'dm@s.whatsapp.net');
          assert.match(toolRes, /\*Min Players To Keep Court:\* 2 players/);
          assert.equal(loadRawConfig().groups[groupA].minPlayersToKeepCourt, undefined);
        }
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('ratingProvider per-group configuration', () => {
    it('defaults to thetennisdesk, parses aliases, supports inheritance, reset, tennisRecordEnabled interaction, and formatting', async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000066661@g.us';
        const groupB = '120363000000066662@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true },
          groups: {}
        });

        assert.equal(DEFAULT_RATING_PROVIDER, 'thetennisdesk');
        assert.deepEqual(VALID_RATING_PROVIDERS, ['thetennisdesk', 'tennisrecord', 'none']);
        assert.equal(getRatingProvider(null), 'thetennisdesk');
        assert.equal(isRatingLookupEnabled(null), true);

        assert.equal(parseRatingProvider('ttd'), 'thetennisdesk');
        assert.equal(parseRatingProvider('td'), 'thetennisdesk');
        assert.equal(parseRatingProvider('tennis-desk'), 'thetennisdesk');
        assert.equal(parseRatingProvider('tr'), 'tennisrecord');
        assert.equal(parseRatingProvider('tennisrecord'), 'tennisrecord');
        assert.equal(parseRatingProvider('off'), 'none');
        assert.equal(parseRatingProvider(false), 'none');
        assert.equal(parseRatingProvider('default'), null);
        assert.equal(parseRatingProvider('invalid-provider'), undefined);
        assert.equal(normalizeRatingProvider(null, 'tennisrecord'), 'tennisrecord');
        assert.equal(formatRatingProviderLabel('thetennisdesk'), 'The Tennis Desk');
        assert.equal(formatRatingProviderLabel('tennisrecord'), 'TennisRecord');
        assert.equal(formatRatingProviderLabel('none'), 'Disabled (none)');

        const addedA = addGroup(groupA, {
          name: 'ProviderGroupA',
          ratingProvider: 'tr'
        });
        assert.equal(addedA.ratingProvider, 'tennisrecord');
        assert.equal(getRatingProvider(groupA), 'tennisrecord');
        assert.equal(isRatingLookupEnabled(groupA), true);
        assert.equal(isTennisRecordEnabled(groupA), true);

        const addedB = addGroup(groupB, { name: 'ProviderGroupB' });
        assert.equal(addedB.ratingProvider, undefined);
        assert.equal(getRatingProvider(groupB), 'thetennisdesk');

        assert.throws(() => addGroup('120363000000066663@g.us', { name: 'BadProv', ratingProvider: 'utr' }), /Invalid rating provider/);
        assert.throws(() => updateGroupConfig(groupA, { ratingProvider: 'bad' }), /Invalid rating provider/);

        assert.match(formatGroupConfig(groupA), /\*Rating Provider:\* TennisRecord/);
        assert.match(formatGroupConfig(groupB), /\*Rating Provider:\* The Tennis Desk/);
        assert.match(formatAllGroupsConfig(), /• Rating Provider: The Tennis Desk/);

        // Alias normalization & disabling via ratingProvider: 'none'
        updateGroupConfig(groupA, { rating_provider: 'none' });
        assert.equal(getRatingProvider(groupA), 'none');
        assert.equal(isRatingLookupEnabled(groupA), false);
        assert.equal(isTennisRecordEnabled(groupA), false);
        assert.equal(loadRawConfig().groups[groupA].rating_provider, undefined);
        assert.equal(loadRawConfig().groups[groupA].ratingProvider, 'none');

        // Switching back to an active provider restores enabled state even if tennisRecordEnabled was false
        updateGroupConfig(groupA, { tennisRecordEnabled: false });
        assert.equal(getRatingProvider(groupA), 'none');
        updateGroupConfig(groupA, { ratingProvider: 'td' });
        assert.equal(getRatingProvider(groupA), 'thetennisdesk');
        assert.equal(isRatingLookupEnabled(groupA), true);
        assert.equal(isTennisRecordEnabled(groupA), true);
        assert.equal(loadRawConfig().groups[groupA].tennisRecordEnabled, undefined);

        // Reset to 'default' inherits defaults.ratingProvider
        updateGroupConfig(groupA, { ratingProvider: 'default' });
        assert.equal(loadRawConfig().groups[groupA].ratingProvider, undefined);

        const cfg = loadRawConfig();
        cfg.defaults.ratingProvider = 'tennisrecord';
        saveRawConfig(cfg);
        assert.equal(getRatingProvider(null), 'tennisrecord');
        assert.equal(getRatingProvider(groupA), 'tennisrecord');
        assert.equal(getRatingProvider(groupB), 'tennisrecord');
        assert.match(formatAllGroupsConfig(), /• Rating Provider: TennisRecord/);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand({}, '!setgroupconfig ProviderGroupA ratingProvider=thetennisdesk', 'dm@s.whatsapp.net', superJid);
          assert.match(cmdRes, /\*Rating Provider:\* The Tennis Desk/);
          assert.equal(getRatingProvider(groupA), 'thetennisdesk');

          const toolRes = await executeGroupTool({}, 'update_group_config', { jidOrName: 'ProviderGroupA', ratingProvider: 'default' }, superJid, 'dm@s.whatsapp.net');
          assert.match(toolRes, /\*Rating Provider:\* TennisRecord/);
          assert.equal(loadRawConfig().groups[groupA].ratingProvider, undefined);
        }
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });

  describe('minCourtsToKeep per-group configuration', () => {
    it('defaults to 0, validates 0-20 / off / default, supports inheritance, override to 0, reset, and formatting', async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

      try {
        const groupA = '120363000000055551@g.us';
        const groupB = '120363000000055552@g.us';
        saveRawConfig({
          defaults: { sport: 'tennis', courtBookingEnabled: true },
          groups: {}
        });

        assert.equal(DEFAULT_MIN_COURTS_TO_KEEP, 0);
        assert.equal(getGroupConfig().minCourtsToKeep, 0);
        assert.equal(getMinCourtsToKeep(null), 0);
        assert.equal(parseMinCourtsToKeep(0), 0);
        assert.equal(parseMinCourtsToKeep('off'), 0);
        assert.equal(parseMinCourtsToKeep('none'), 0);
        assert.equal(parseMinCourtsToKeep(false), 0);
        assert.equal(parseMinCourtsToKeep('2'), 2);
        assert.equal(parseMinCourtsToKeep('2 courts'), 2);
        assert.equal(parseMinCourtsToKeep(20), 20);
        assert.equal(parseMinCourtsToKeep('default'), null);
        assert.equal(parseMinCourtsToKeep('reset'), null);
        assert.equal(parseMinCourtsToKeep(null), null);
        assert.equal(parseMinCourtsToKeep(-1), undefined);
        assert.equal(parseMinCourtsToKeep(21), undefined);
        assert.equal(parseMinCourtsToKeep(1.5), undefined);
        assert.equal(parseMinCourtsToKeep('abc'), undefined);
        assert.equal(normalizeMinCourtsToKeep('abc', 1), 1);
        assert.equal(formatMinCourtsToKeepLabel(0), '0 (Off / Default)');
        assert.equal(formatMinCourtsToKeepLabel(1), '1 court');
        assert.equal(formatMinCourtsToKeepLabel(2), '2 courts');

        const addedA = addGroup(groupA, {
          name: 'FloorGroupA',
          minKeepCourts: '2'
        });
        assert.equal(addedA.minCourtsToKeep, 2);
        assert.equal(addedA.minKeepCourts, undefined);
        assert.equal(getMinCourtsToKeep(groupA), 2);
        assert.equal(getGroupConfig(groupA).minCourtsToKeep, 2);

        const addedB = addGroup(groupB, { name: 'FloorGroupB' });
        assert.equal(addedB.minCourtsToKeep, undefined);
        assert.equal(getMinCourtsToKeep(groupB), 0);

        assert.throws(() => addGroup('120363000000055553@g.us', { name: 'BadFloor', minCourtsToKeep: 25 }), /Invalid minimum courts to keep/);
        assert.throws(() => updateGroupConfig(groupA, { minCourtsToKeep: -1 }), /Invalid minimum courts to keep/);

        assert.match(formatGroupConfig(groupA), /\*Min Courts To Keep:\* 2 courts/);
        assert.match(formatGroupConfig(groupB), /\*Min Courts To Keep:\* 0 \(Off \/ Default\)/);
        assert.match(formatAllGroupsConfig(), /• Min Courts To Keep: 0 \(Off \/ Default\)/);

        // Global default inheritance & explicit 0 override
        const cfg = loadRawConfig();
        cfg.defaults.minCourtsToKeep = 1;
        saveRawConfig(cfg);
        assert.equal(getMinCourtsToKeep(null), 1);
        assert.equal(getMinCourtsToKeep(groupB), 1);
        assert.equal(getMinCourtsToKeep(groupA), 2);

        updateGroupConfig(groupA, { minCourtsToKeep: 'off' });
        assert.equal(getMinCourtsToKeep(groupA), 0);
        assert.equal(loadRawConfig().groups[groupA].minCourtsToKeep, 0);

        updateGroupConfig(groupA, { minCourtsToKeep: 'default' });
        assert.equal(loadRawConfig().groups[groupA].minCourtsToKeep, undefined);
        assert.equal(getMinCourtsToKeep(groupA), 1);

        const superAdmins = [...getSuperAdminLids()];
        const superJid = superAdmins[0];
        if (superJid) {
          const cmdRes = await handleGroupCommand({}, '!setgroupconfig FloorGroupA minCourtsToKeep=3', 'dm@s.whatsapp.net', superJid);
          assert.match(cmdRes, /\*Min Courts To Keep:\* 3 courts/);
          assert.equal(getMinCourtsToKeep(groupA), 3);

          const toolRes = await executeGroupTool({}, 'update_group_config', { jidOrName: 'FloorGroupA', minCourtsToKeep: 'default' }, superJid, 'dm@s.whatsapp.net');
          assert.match(toolRes, /\*Min Courts To Keep:\* 1 court/);
          assert.equal(loadRawConfig().groups[groupA].minCourtsToKeep, undefined);
        }
      } finally {
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, 'utf-8');
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        require('../lib/groupsConfig').reloadConfig();
      }
    });
  });
});
