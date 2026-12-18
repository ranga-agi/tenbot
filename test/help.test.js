const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { helpText, COMMAND_HELP } = require('../lib/help');
const { routeCommand } = require('../lib/commands/index');
const groupsConfig = require('../lib/groupsConfig');

describe('help', () => {
  it('should return general help text when no command is specified', () => {
    const text = helpText(null, false);
    assert.match(text, /Tennis Group Bot Commands:/);
    assert.match(text, /!poll/);
    assert.match(text, /!simulatepoll/);
    assert.match(text, /!matchups/);
    assert.match(text, /!score/);
    assert.match(text, /!ratings/);
    assert.match(text, /!checkinactivity/);
    // When isSuper is false, superadmin group commands should not appear
    assert.equal(text.includes('!groups – (Superadmin only via DM)'), false);
  });

  it('should include superadmin commands in general help when isSuper is true', () => {
    const text = helpText(null, true);
    assert.match(text, /!groups/);
    assert.match(text, /Superadmin only/);
  });

  it('should return detailed help for "!help poll" including option descriptions', () => {
    const text = helpText('poll', false);
    assert.match(text, /Create Match Poll \(!poll\)/);
    assert.match(text, /Usage:/);
    assert.match(text, /Options:/);
    assert.match(text, /`\[at <postTime>\]` — When to create and post the poll/);
    assert.match(text, /future poll creation time using the at option/);
    assert.match(text, /`--courts-strategy=book\|lookup\|none`/);
    assert.equal(text.includes('`--no-matchups`'), false);
    assert.match(text, /`--single-vote` \/ `--multi-vote`/);
    assert.match(text, /`--single-session` \/ `--independent-sessions`/);
    assert.match(text, /`--lineups=filled\|fallback\|manual\|none` — Lineup generation mode/);
    assert.match(text, /`--lineup-lead-time=<duration>` — Lead time before play time/);
    assert.match(text, /`--slot-check` \/ `--no-slot-check` — Enable or disable slot conflict checking/);
    assert.match(text, /`--pre-allocate-slots` — Include pre-allocated court slots/);
    assert.match(text, /`--reminders` \/ `--no-reminders`/);
    assert.equal(text.includes('`--court-booking-type`'), false);
    assert.match(text, /`--booking-court-preference="<order>"` \(or `--court-preference="<order>"`\)/);
    assert.match(text, /`--look-around="<window>"` — Time window to search/);
    assert.match(text, /Examples:/);
  });

  it('should return detailed help for "!help courts" including option descriptions', () => {
    const text = helpText('courts', false);
    assert.match(text, /Court Availability \(!courts\)/);
    assert.match(text, /Options:/);
    assert.match(text, /`\[when\]` — Date or day of the week to check availability/);
    assert.match(text, /`\[time\]` — Filter availability by start time/);
    assert.match(text, /`\[court\]` — Filter availability to a specific court/);
    assert.match(text, /`\[pb\]` — Check pickleball court availability/);
    assert.match(text, /SCVCC/);
  });

  it('should return detailed help for "!help recurringpoll" including option descriptions', () => {
    const text = helpText('recurringpoll', false);
    assert.match(text, /Recurring Daily Polls \(!recurringpoll\)/);
    assert.match(text, /Options:/);
    assert.match(text, /`<matchTime>` — Scheduled match play time/);
    assert.match(text, /`\[at <postTime>\]` — When to post the poll/);
    assert.match(text, /`\[days\]` — Days of the week to post/);
    assert.match(text, /`--single-vote` \/ `--multi-vote`/);
    assert.match(text, /`--single-session` \/ `--independent-sessions`/);
    assert.match(text, /`--booking-strategy=advanced\|standard` — Booking strategy/);
    assert.match(text, /`--booking-schedule="<offset>"` — Advance booking trigger schedule/);
    assert.match(text, /`--booking-court-preference="<order>"` \(or `--court-preference="<order>"`\)/);
    assert.match(text, /poll creation time/i);
    assert.match(text, /`--look-around="<window>"`/);
    assert.match(text, /`--pre-allocate-slots` — Include pre-allocated court slots/);
    assert.match(text, /advance court pre-booking/i);
    assert.match(text, /!recurringpoll advancedbookings/i);
    assert.match(text, /!triggerrecurring/i);
    assert.equal(helpText('triggerrecurring', false), text);
  });

  it('should return detailed help for "!help setslots" including multi-time slot limits', () => {
    const text = helpText('setslots', false);
    assert.match(text, /Limit Poll Slots \(!setslots\)/);
    assert.match(text, /`<slotTime> <count\/unlimited>`/);
    assert.match(text, /!setslots 9:30am 4/);
    assert.match(text, /!setslots 9:30am unlimited/);
  });

  it('should gate !help resolvename to admins/superadmins and show group flag options', () => {
    assert.match(helpText('resolvename', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false }), /Unknown command/);
    const adminHelp = helpText('checkname', { isGroup: false, isDM: true, isAdmin: true, isSuperAdmin: false });
    assert.match(adminHelp, /Inspect Name Resolution \(!resolvename\)/);
    assert.match(adminHelp, /--group="<groupName>"/);
    assert.match(helpText(null, { isGroup: true, isDM: false, isAdmin: true, isSuperAdmin: false }), /!resolvename/);
  });

  it('should return detailed help for "!help checkinactivity" alias', () => {
    const text = helpText('checkinactivity', false);
    assert.match(text, /Inactive Players & Milestone Checks/);
    assert.match(text, /`!checkinactivity`/);
  });

  it('should return detailed help for "!help bookcourt" including option descriptions', () => {
    const text = helpText('bookcourt', false);
    assert.match(text, /Book Court/);
    assert.match(text, /Options:/);
    assert.match(text, /`<time>` — Booking start time/);
    assert.match(text, /`\[singles\/doubles\]` — Match format/);
    assert.match(text, /`\[duration\]` — Length of booking/);
  });

  it('should return detailed help for "!help modifycourt" including option descriptions', () => {
    const text = helpText('modifycourt', false);
    assert.match(text, /Modify Court Booking/);
    assert.match(text, /Options:/);
    assert.match(text, /`<reservationId>`/);
    assert.match(text, /to \[Court <N>\]/);
    assert.match(text, /\[time\]/);
    assert.match(text, /Examples:/);

    // Also test alias
    const aliasText = helpText('updatecourt', false);
    assert.equal(aliasText, text);
  });

  it('should return detailed help for "!help modifyinstance" including option descriptions', () => {
    const text = helpText('modifyinstance', false);
    assert.match(text, /Modify Poll Instance/);
    assert.match(text, /Options:/);
    assert.match(text, /`<scheduleId\/pollId>` — Target poll ID/);
    assert.match(text, /`--single-vote` \/ `--multi-vote`/);
    assert.match(text, /`--single-session` \/ `--independent-sessions`/);
    assert.match(text, /`--lineups=filled\|fallback\|manual\|none`/);
    assert.match(text, /`--booking-court-preference="<order>"` \(or `--court-preference="<order>"`\)/);
    assert.match(text, /`--pre-allocate-slots` — Include pre-allocated court slots/);
  });

  it('should return detailed help for "!help score" including option descriptions', () => {
    const text = helpText('score', false);
    assert.match(text, /Match Score Reporting \(!score\)/);
    assert.match(text, /Options:/);
    assert.match(text, /`<side1>` — Name\(s\) of the first player/);
    assert.match(text, /`<side2>` — Name\(s\) of the second player/);
    assert.match(text, /`vs` — Records per-set W\/L and points/);
    assert.match(text, /`<score>` — Match scores by set/);
    assert.equal(/\bdef\b/i.test(text), false);
  });

  it('should provide options descriptions for all registered commands in COMMAND_HELP', () => {
    for (const [topicKey, item] of Object.entries(COMMAND_HELP)) {
      assert.ok(Array.isArray(item.options), `Command "${topicKey}" must have an options array`);
      assert.ok(item.options.length > 0, `Command "${topicKey}" options array must not be empty`);
      const formatted = helpText(topicKey, true);
      assert.match(formatted, /Options:/, `Command "${topicKey}" help must include Options section`);
    }
  });

  it('should return general help with notice for unknown command topic', () => {
    const text = helpText('unknown_xyz_topic', false);
    assert.match(text, /Unknown command/);
  });

  describe('caller-aware filtering', () => {
    it('filters admin, superadmin, and --group commands/options for regular group members', () => {
      const caps = {
        isSuperAdmin: false,
        isAdmin: false,
        isGroup: true,
        isDM: false,
        courtBookingEnabled: true,
        tennisRecordEnabled: true
      };

      const overview = helpText(null, caps);
      assert.match(overview, /!poll\b/);
      assert.match(overview, /!courts\b/);
      assert.match(overview, /!cancelpoll\b/);
      assert.match(overview, /!certstatus\b/);
      assert.match(overview, /!weatheralerts \[status\]/);

      assert.equal(overview.includes('!groups'), false);
      assert.equal(overview.includes('!groupconfig'), false);
      assert.equal(overview.includes('!pausecourtbookings'), false);
      assert.equal(overview.includes('!pauseallcourtbookings'), false);
      assert.equal(overview.includes('!syncmembers'), false);
      assert.equal(overview.includes('!reset '), false);
      assert.equal(overview.includes('!clearfree'), false);
      assert.equal(overview.includes('!cancelallpolls'), false);
      assert.equal(overview.includes('!clearallpolls'), false);
      assert.equal(overview.includes('!clearallrecurringpolls'), false);
      assert.equal(overview.includes('!refreshratings'), false);
      assert.equal(overview.includes('!suspendcert'), false);

      // No --group options inside group chat
      for (const topic of ['courts', 'bookings', 'bookcourt', 'modifycourt', 'cancelcourt', 'mybookings', 'webcam', 'pausecourtcancel', 'simulatepoll', 'alias', 'weather', 'h2h', 'stats', 'odds', 'leaderboard', 'setlineup', 'publishlineup']) {
        const topicHelp = helpText(topic, caps);
        assert.equal(topicHelp.includes('--group='), false, `Topic "${topic}" should not advertise --group inside group chat`);
      }

      // Shared commands filter admin-only options/aliases/examples
      const freeHelp = helpText('free', caps);
      assert.equal(freeHelp.includes('!clearfree'), false);

      const statusHelp = helpText('pollstatus', caps);
      assert.equal(statusHelp.includes('!allpolls'), false);
      assert.equal(statusHelp.includes('!cleanuppolls'), false);

      const pauseCancelHelp = helpText('pausecourtcancel', caps);
      assert.match(pauseCancelHelp, /!pausecourtcancel/);
      assert.equal(pauseCancelHelp.includes('!pauseallcourtcancel'), false);
      assert.equal(pauseCancelHelp.includes('!holdallcourts'), false);
      assert.equal(pauseCancelHelp.includes('(Admin only)'), false);

      const cancelHelp = helpText('cancelpoll', caps);
      assert.equal(cancelHelp.includes('!cancelallpolls'), false);
      assert.equal(cancelHelp.includes('!clearallpolls'), false);

      const recHelp = helpText('recurringpoll', caps);
      assert.equal(recHelp.includes('!clearallrecurringpolls'), false);
      assert.equal(recHelp.includes('!pauserecurringpoll all'), false);

      const ratingsHelp = helpText('ratings', caps);
      assert.equal(ratingsHelp.includes('!refreshratings'), false);
      assert.equal(ratingsHelp.includes('!setrating John = 3.75'), false);
      assert.equal(ratingsHelp.includes('!setrating <player>'), false);
      assert.equal(ratingsHelp.includes('!unsetrating John'), false);
      assert.equal(ratingsHelp.includes('!suspendcert'), false);

      const aliasHelp = helpText('alias', caps);
      assert.equal(aliasHelp.includes('!setalias <player> = <alias>'), false);

      const fullNameHelp = helpText('fullname', caps);
      assert.equal(fullNameHelp.includes('Johnathan Smith'), false);

      const certHelp = helpText('certstatus', caps);
      assert.match(certHelp, /!certstatus/);
      assert.equal(certHelp.includes('!suspendcert'), false);

      // Admin/superadmin-only topics return Unknown command
      for (const restricted of ['reset', 'clearfree', 'cancelallpolls', 'cleanuppolls', 'refreshratings', 'pausecourtbookings', 'suspendcert', 'groups', 'superadmin']) {
        assert.match(helpText(restricted, caps), /Unknown command/, `Command "${restricted}" should be hidden from non-admin member`);
      }
    });

    it('differentiates group admin in group chat vs DM and superadmin in group vs DM', () => {
      const groupAdminCaps = {
        isSuperAdmin: false,
        isAdmin: true,
        isGroup: true,
        isDM: false,
        courtBookingEnabled: true,
        tennisRecordEnabled: true
      };
      const groupOverview = helpText(null, groupAdminCaps);
      assert.match(groupOverview, /!pausecourtbookings \[group\]/);
      assert.match(groupOverview, /!syncmembers/);
      assert.match(groupOverview, /!reset\b/);
      assert.equal(groupOverview.includes('!groups'), false);
      assert.equal(groupOverview.includes('!pauseallcourtbookings'), false);
      assert.equal(helpText('reset', groupAdminCaps).includes('--group='), false);
      assert.equal(helpText('pausecourtbookings', groupAdminCaps).includes('!pauseallcourtbookings'), false);
      assert.match(helpText('groups', groupAdminCaps), /Unknown command/);

      const dmAdminCaps = { ...groupAdminCaps, isGroup: false, isDM: true };
      assert.match(helpText('courts', dmAdminCaps), /--group=/);
      assert.match(helpText('reset', dmAdminCaps), /--group=/);
      assert.match(helpText('modifycourt', dmAdminCaps), /--group=/);
      assert.match(helpText('setlineup', dmAdminCaps), /--group=/);
      assert.match(helpText('ratings', dmAdminCaps), /!refreshratings .*--group=/);
      assert.match(helpText('groups', dmAdminCaps), /Unknown command/);

      const dmMemberCaps = {
        isSuperAdmin: false,
        isAdmin: false,
        isGroup: false,
        isDM: true,
        courtBookingEnabled: true,
        tennisRecordEnabled: true
      };
      assert.match(helpText('poll', dmMemberCaps), /Unknown command/);
      assert.match(helpText('modifycourt', dmMemberCaps), /Unknown command/);
      assert.match(helpText('courts', dmMemberCaps), /--group=/);
      assert.equal(helpText('cancelcourt', dmMemberCaps).includes('--group='), false);

      const groupSuperCaps = {
        isSuperAdmin: true,
        isAdmin: true,
        isGroup: true,
        isDM: false,
        courtBookingEnabled: true,
        tennisRecordEnabled: true
      };
      assert.match(helpText('groups', groupSuperCaps), /Unknown command/);
      assert.match(helpText('superadmin', groupSuperCaps), /Unknown command/);
      assert.match(helpText(null, groupSuperCaps), /!pauseallcourtbookings/);
      assert.equal(helpText(null, groupSuperCaps).includes('!groups –'), false);

      const dmSuperCaps = { ...groupSuperCaps, isGroup: false, isDM: true };
      assert.match(helpText('groups', dmSuperCaps), /Group List & IDs/);
      assert.match(helpText('superadmin', dmSuperCaps), /Superadmin Group Management/);
    });

    it('hides court and TennisRecord commands/options when disabled for group', () => {
      const noFeaturesAdminCaps = {
        isSuperAdmin: false,
        isAdmin: true,
        isGroup: true,
        isDM: false,
        courtBookingEnabled: false,
        tennisRecordEnabled: false
      };

      const overview = helpText(null, noFeaturesAdminCaps);
      assert.equal(overview.includes('Courts & Club'), false);
      assert.equal(overview.includes('!courts'), false);
      assert.equal(overview.includes('!bookcourt'), false);
      assert.equal(overview.includes('!releasecourt'), false);
      assert.equal(overview.includes('!pausecourtcancel'), false);
      assert.equal(overview.includes('!refreshratings'), false);
      assert.equal(overview.includes('!certstatus'), false);
      assert.equal(overview.includes('--courts-strategy'), false);
      assert.match(overview, /!poll \[size\/opt-in/);
      assert.match(overview, /!reset\b/);

      for (const hiddenCmd of ['courts', 'bookings', 'bookcourt', 'modifycourt', 'cancelcourt', 'mybookings', 'webcam', 'releasecourt', 'pausecourtcancel', 'resumecourtcancel', 'holdcourts', 'pausecourtbookings', 'certstatus', 'trconfig', 'refreshratings']) {
        assert.match(helpText(hiddenCmd, noFeaturesAdminCaps), /Unknown command/, `Command "${hiddenCmd}" should be hidden when disabled`);
      }

      const pollHelp = helpText('poll', noFeaturesAdminCaps);
      assert.equal(pollHelp.includes('--courts-strategy'), false);
      assert.equal(pollHelp.includes('--pre-book-courts'), false);
      assert.equal(pollHelp.includes('--booking-duration'), false);
      assert.equal(pollHelp.includes('--look-around'), false);
      assert.equal(pollHelp.includes('SCVCC'), false);
      assert.match(pollHelp, /--pin/);

      const recHelp = helpText('recurringpoll', noFeaturesAdminCaps);
      assert.equal(recHelp.includes('--booking-strategy'), false);
      assert.equal(recHelp.includes('advancedbookings'), false);
      assert.match(recHelp, /!recurringpolls/);

      const ratingsHelp = helpText('ratings', noFeaturesAdminCaps);
      assert.equal(ratingsHelp.includes('!refreshratings'), false);
      assert.equal(ratingsHelp.includes('!trconfig'), false);
      assert.equal(ratingsHelp.includes('!tdconfig'), false);
      assert.equal(ratingsHelp.includes('!certstatus'), false);

      const fullNameHelp = helpText('fullname', noFeaturesAdminCaps);
      assert.equal(fullNameHelp.includes('TennisRecord'), false);
    });

    it('resolves caller role, chat type, and group feature flags through routeCommand', async () => {
      const origGetConfig = groupsConfig.getGroupConfig;
      const origIsCourt = groupsConfig.isCourtBookingEnabled;
      const origIsTR = groupsConfig.isTennisRecordEnabled;
      const origIsSuper = groupsConfig.isSuperAdmin;
      const origIsAllowed = groupsConfig.isGroupAllowed;

      const groupNoCourts = '999000111@g.us';
      const memberJid = '11111@s.whatsapp.net';
      const adminJid = '22222@s.whatsapp.net';
      const superJid = '33333@s.whatsapp.net';

      const fakeSock = {
        groupMetadata: async (jid) => ({
          id: jid,
          subject: 'NoCourts Casual',
          participants: [
            { id: memberJid, admin: null },
            { id: adminJid, admin: 'admin' }
          ]
        }),
        groupFetchAllParticipating: async () => ({
          [groupNoCourts]: {
            id: groupNoCourts,
            subject: 'NoCourts Casual',
            participants: [
              { id: memberJid, admin: null },
              { id: adminJid, admin: 'admin' }
            ]
          }
        })
      };

      const dummyCtx = {
        chatHistories: new Map(),
        activePolls: new Map(),
        latestPollIdByChat: new Map(),
        recurringPolls: new Map()
      };

      try {
        groupsConfig.getGroupConfig = (jid) => jid === groupNoCourts ? { name: 'NoCourts Casual', courtBookingEnabled: false, tennisRecordEnabled: false } : {};
        groupsConfig.isCourtBookingEnabled = (jid) => jid !== groupNoCourts;
        groupsConfig.isTennisRecordEnabled = (jid) => jid !== groupNoCourts;
        groupsConfig.isSuperAdmin = (jid) => jid === superJid;
        groupsConfig.isGroupAllowed = (jid) => jid === groupNoCourts;

        // Non-admin member in group without courts or TR
        const memberGroupHelp = await routeCommand(fakeSock, '!help', groupNoCourts, 'Member', { key: { remoteJid: groupNoCourts, participant: memberJid } }, dummyCtx);
        assert.equal(memberGroupHelp.includes('Courts & Club'), false);
        assert.equal(memberGroupHelp.includes('!reset '), false);
        assert.equal(memberGroupHelp.includes('!refreshratings'), false);
        assert.equal(memberGroupHelp.includes('!certstatus'), false);
        assert.equal(memberGroupHelp.includes('!groups'), false);

        const memberCourtsHelp = await routeCommand(fakeSock, '!help courts', groupNoCourts, 'Member', { key: { remoteJid: groupNoCourts, participant: memberJid } }, dummyCtx);
        assert.match(memberCourtsHelp, /Unknown command/);

        // Admin in same group: sees !reset, still no courts/TR/--group/!groups
        const adminGroupHelp = await routeCommand(fakeSock, '!help', groupNoCourts, 'Admin', { key: { remoteJid: groupNoCourts, participant: adminJid } }, dummyCtx);
        assert.match(adminGroupHelp, /!reset\b/);
        assert.equal(adminGroupHelp.includes('Courts & Club'), false);
        assert.equal(adminGroupHelp.includes('!groups'), false);

        // Superadmin in DM: sees !groups and --group
        const superDmHelp = await routeCommand(fakeSock, '!help groups', superJid, 'Super', { key: { remoteJid: superJid } }, dummyCtx);
        assert.match(superDmHelp, /Group List & IDs/);

        // Superadmin in DM targeting NoCourts Casual via --group
        const superDmTargetedPollHelp = await routeCommand(fakeSock, '!help poll --group="NoCourts Casual"', superJid, 'Super', { key: { remoteJid: superJid } }, dummyCtx);
        assert.match(superDmTargetedPollHelp, /Create Match Poll/);
        assert.equal(superDmTargetedPollHelp.includes('--courts-strategy'), false);
      } finally {
        groupsConfig.getGroupConfig = origGetConfig;
        groupsConfig.isCourtBookingEnabled = origIsCourt;
        groupsConfig.isTennisRecordEnabled = origIsTR;
        groupsConfig.isSuperAdmin = origIsSuper;
        groupsConfig.isGroupAllowed = origIsAllowed;
      }
    });

    it('scopes ratingProvider help accurately across member, admin, and superadmin capabilities', () => {
      const memberRatingsHelp = helpText('ratings', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false, tennisRecordEnabled: true });
      assert.match(memberRatingsHelp, /!ratingprovider\b/);
      assert.equal(memberRatingsHelp.includes('thetennisdesk|tennisrecord|none|default'), false);
      assert.equal(memberRatingsHelp.includes('!setratingprovider'), false);

      const memberSetProviderHelp = helpText('setratingprovider', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false, tennisRecordEnabled: true });
      assert.match(memberSetProviderHelp, /Unknown command/);

      const adminProviderHelp = helpText('ratingprovider', { isGroup: true, isDM: false, isAdmin: true, isSuperAdmin: false, tennisRecordEnabled: true });
      assert.match(adminProviderHelp, /!ratingprovider \[thetennisdesk\|tennisrecord\|none\|default\]/);
      assert.match(adminProviderHelp, /!setratingprovider/);
      assert.match(adminProviderHelp, /!tdconfig/);

      const memberOverview = helpText(null, { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false, tennisRecordEnabled: true });
      assert.match(memberOverview, /`!ratingprovider` – View active group rating provider/);

      const adminOverview = helpText(null, { isGroup: true, isDM: false, isAdmin: true, isSuperAdmin: false, tennisRecordEnabled: true });
      assert.match(adminOverview, /`!ratingprovider \[thetennisdesk\|tennisrecord\|none\|default\]`/);

      const superAdminHelp = helpText('superadmin', { isGroup: false, isDM: true, isAdmin: true, isSuperAdmin: true });
      assert.match(superAdminHelp, /ratingProvider="thetennisdesk"\|"tennisrecord"\|"none"\|"default"/);
      assert.match(superAdminHelp, /!setgroupconfig Bot-testing ratingProvider=tennisrecord/);
      assert.match(superAdminHelp, /minCourtsToKeep=<N\|"off"\|"default">/);
    });

    it('scopes !minkeepcourts and --min-keep-courts options by courtBookingEnabled, admin, and DM status', () => {
      const fullOverview = helpText(null, { isGroup: true, isDM: false, isAdmin: true, isSuperAdmin: false, courtBookingEnabled: true });
      assert.match(fullOverview, /!minkeepcourts \[id\/time\/all\] <N\|off\|default>/);

      const memberOverview = helpText(null, { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false, courtBookingEnabled: true });
      assert.match(memberOverview, /!minkeepcourts \[id\/time\] <N\|off\|default>/);

      const noCourtOverview = helpText(null, { isGroup: true, isDM: false, isAdmin: true, isSuperAdmin: false, courtBookingEnabled: false });
      assert.equal(noCourtOverview.includes('!minkeepcourts'), false);
      assert.match(helpText('minkeepcourts', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: false }), /Unknown command/);

      const aliasHelp = helpText('keepmincourts', { isGroup: true, isDM: false, isAdmin: true, isSuperAdmin: false, courtBookingEnabled: true });
      assert.match(aliasHelp, /Minimum Courts to Keep \(!minkeepcourts\)/);
      assert.equal(aliasHelp.includes('--group='), false);
      assert.match(aliasHelp, /!minkeepcourts all 1/);

      const memberTopicHelp = helpText('minkeepcourts', { isGroup: true, isDM: false, isAdmin: false, isSuperAdmin: false, courtBookingEnabled: true });
      assert.equal(memberTopicHelp.includes('(Admin only)'), false);

      const dmAdminTopicHelp = helpText('minkeepcourts', { isGroup: false, isDM: true, isAdmin: true, isSuperAdmin: false, courtBookingEnabled: true });
      assert.match(dmAdminTopicHelp, /--group="<groupName>"/);

      assert.match(helpText('poll', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: true }), /--min-keep-courts/);
      assert.equal(helpText('poll', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: false }).includes('--min-keep-courts'), false);
      assert.match(helpText('modifyinstance', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: true }), /--min-keep-courts/);
      assert.equal(helpText('modifyinstance', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: false }).includes('--min-keep-courts'), false);
      assert.match(helpText('recurringpoll', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: true }), /--min-keep-courts/);
      assert.equal(helpText('recurringpoll', { isGroup: true, isDM: false, isAdmin: true, courtBookingEnabled: false }).includes('--min-keep-courts'), false);
    });
  });
});
