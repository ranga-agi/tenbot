const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const scvcc = require('../lib/scvcc');
const courtCommands = require('../lib/commands/courtCommands');
const pollCommands = require('../lib/commands/poll');

describe('modifyCourtBooking & Poll State Updates', () => {
  describe('parseModifyCourtCommand', () => {
    it('should parse reservation ID and new court', () => {
      const parsed = scvcc.parseModifyCourtCommand('!modifycourt 194617 Court 1');
      assert.equal(parsed.reservationId, '194617');
      assert.equal(parsed.court, 'Court 1');
    });

    it('should parse reservation ID, court, time, and players', () => {
      const parsed = scvcc.parseModifyCourtCommand('!modifycourt 194617 Court 1 7pm with Alice, Bob');
      assert.equal(parsed.reservationId, '194617');
      assert.equal(parsed.court, 'Court 1');
      assert.equal(parsed.time, '7pm');
      assert.deepEqual(parsed.players, ['Alice', 'Bob']);
    });

    it('should parse "Court X to Court Y" syntax without reservation ID', () => {
      const parsed = scvcc.parseModifyCourtCommand('!modifycourt Court 2 tomorrow 6:30pm to Court 1 7pm');
      assert.equal(parsed.targetCourt, 'Court 2');
      assert.equal(parsed.court, 'Court 1');
      assert.equal(parsed.time, '7pm');
    });

    it('should parse !modifybooking, !modifyreservation, !updatecourt aliases', () => {
      const p1 = scvcc.parseModifyCourtCommand('!modifybooking 194617 Court 4');
      assert.equal(p1.reservationId, '194617');
      assert.equal(p1.court, 'Court 4');

      const p2 = scvcc.parseModifyCourtCommand('!updatecourt 194617 7:00 PM');
      assert.equal(p2.reservationId, '194617');
      assert.equal(p2.time, '7:00 PM');
    });
  });

  describe('updatePollStateForModifiedBooking', () => {
    it('should update advanceBookedCourts, prebookedCourts, autoBookedCourts, and poll title in activePolls', () => {
      const pollState = {
        name: '🎾 Tuesday 6:30pm (12 slots / 12)\n\nCourt 2 - Booked\nCourt 3 - Booked\n',
        when: 'Tuesday 6:30pm',
        queryTime: '6:30pm',
        court: 'Court 2',
        advanceBookedCourts: [
          {
            court: 'Court 2',
            players: ['Pramod Immaneni', 'Mausam Bhatt', 'Gaurav Puri', 'Ghufran Ahmed'],
            date: '11/4/2026',
            time: '6:30 PM',
            reservationId: '194617',
            duration: '90 Minutes',
            partySize: 'Doubles'
          },
          {
            court: 'Court 3',
            players: ['Conrad Rodricks', 'Amit Bhati', 'Vijay Parthasarathy', 'Vishal Singh'],
            date: '11/4/2026',
            time: '6:30 PM',
            reservationId: '194618',
            duration: '90 Minutes',
            partySize: 'Doubles'
          }
        ],
        prebookedCourts: [
          { court: 'Court 2', player: 'Pramod Immaneni', fullName: 'Pramod, Mausam, Gaurav, Ghufran', time: '6:30 PM', bookingType: 'auto' },
          { court: 'Court 3', player: 'Conrad Rodricks', fullName: 'Conrad, Amit, Vijay, Vishal', time: '6:30 PM', bookingType: 'auto' }
        ],
        autoBookedCourts: [
          { court: 'Court 2', players: ['Pramod Immaneni'], time: '6:30 PM' },
          { court: 'Court 3', players: ['Conrad Rodricks'], time: '6:30 PM' }
        ]
      };

      const activePolls = new Map([['poll_123', pollState]]);
      let persistCalled = false;
      const context = {
        activePolls,
        recurringPolls: new Map(),
        persistPolls: () => { persistCalled = true; }
      };

      const res = courtCommands.updatePollStateForModifiedBooking(context, {
        reservationId: '194617',
        oldCourt: 'Court 2',
        newCourt: 'Court 1',
        newTime: '7:00 PM',
        newDate: '11/4/2026',
        newPlayers: ['Pramod Immaneni', 'Mausam Bhatt', 'Vijay Parthasarathy', 'Roger Federer']
      });

      assert.equal(res.updated, true);
      assert.equal(persistCalled, true);

      // Verify advanceBookedCourts updated
      const adv2 = pollState.advanceBookedCourts.find(b => b.reservationId === '194617');
      assert.equal(adv2.court, 'Court 1');
      assert.equal(adv2.time, '7:00 PM');
      assert.deepEqual(adv2.players, ['Pramod Immaneni', 'Mausam Bhatt', 'Vijay Parthasarathy', 'Roger Federer']);

      // Verify other booking untouched
      const adv3 = pollState.advanceBookedCourts.find(b => b.reservationId === '194618');
      assert.equal(adv3.court, 'Court 3');

      // Verify prebookedCourts updated
      const pb1 = pollState.prebookedCourts.find(p => p.court === 'Court 1');
      assert.ok(pb1, 'Court 1 should be in prebookedCourts');
      assert.equal(pb1.time, '7:00 PM');
      assert.equal(pb1.player, 'Pramod Immaneni');

      // Verify poll title updated
      assert.ok(pollState.name.includes('Court 1 (7:00 PM) - Booked') || pollState.name.includes('Court 1 (7pm) - Booked'), `Poll title should have Court 1: ${pollState.name}`);
      assert.ok(!pollState.name.includes('Court 2 - Booked'), `Old court should not be Booked: ${pollState.name}`);
    });

    it('should update grouped icon poll titles on modify and cancel cleanly', () => {
      const pollState = {
        name: '🎾 Tuesday 6:30pm (12 slots / 12)\n\n✅ Court 2, Court 3\n🟢 Court 1\n',
        when: 'Tuesday 6:30pm',
        queryTime: '6:30pm',
        court: 'Court 2',
        advanceBookedCourts: [
          { court: 'Court 2', players: ['Pramod Immaneni'], date: '11/4/2026', time: '6:30 PM', reservationId: '194617' },
          { court: 'Court 3', players: ['Conrad Rodricks'], date: '11/4/2026', time: '6:30 PM', reservationId: '194618' }
        ],
        prebookedCourts: [
          { court: 'Court 2', player: 'Pramod', time: '6:30 PM', bookingType: 'auto' },
          { court: 'Court 3', player: 'Conrad', time: '6:30 PM', bookingType: 'auto' }
        ],
        autoBookedCourts: [
          { court: 'Court 2', players: ['Pramod Immaneni'], time: '6:30 PM' },
          { court: 'Court 3', players: ['Conrad Rodricks'], time: '6:30 PM' }
        ]
      };
      const context = { activePolls: new Map([['poll_icon_mod', pollState]]), recurringPolls: new Map(), persistPolls: () => {} };

      courtCommands.updatePollStateForModifiedBooking(context, {
        reservationId: '194617',
        oldCourt: 'Court 2',
        newCourt: 'Court 5',
        newTime: '7:00 PM',
        newDate: '11/4/2026'
      });
      assert.equal(pollState.name, '🎾 Tuesday 6:30pm (12 slots / 12)\n\n✅ Court 5 (7pm), Court 3\n🟢 Court 1\n');

      courtCommands.removePollStateForCancelledBooking(context, {
        reservationId: '194618',
        court: 'Court 3'
      });
      assert.equal(pollState.name, '🎾 Tuesday 6:30pm (12 slots / 12)\n\n✅ Court 5 (7pm)\n🟢 Court 1\n❌ Court 3\n');
    });

    it('should update recurringPolls advanceBookings', () => {
      const sched = {
        id: 'rec_test',
        advanceBookings: {
          '2026-11-04': {
            advanceBookedCourts: [
              { court: 'Court 2', reservationId: '194617', date: '11/4/2026', time: '6:30 PM' }
            ],
            prebookedCourts: [
              { court: 'Court 2', time: '6:30 PM' }
            ],
            autoBookedCourts: [
              { court: 'Court 2', time: '6:30 PM' }
            ]
          }
        }
      };

      const recurringPolls = new Map([['rec_test', sched]]);
      const context = {
        activePolls: new Map(),
        recurringPolls,
        messageStore: new Map(),
      latestPollIdByChat: new Map(),
      persistPolls: () => {}
      };

      const res = courtCommands.updatePollStateForModifiedBooking(context, {
        reservationId: '194617',
        newCourt: 'Court 5',
        newTime: '8:00 PM'
      });

      assert.equal(res.updated, true);
      const adv = sched.advanceBookings['2026-11-04'].advanceBookedCourts[0];
      assert.equal(adv.court, 'Court 5');
      assert.equal(adv.time, '8:00 PM');
      const pb = sched.advanceBookings['2026-11-04'].prebookedCourts[0];
      assert.equal(pb.court, 'Court 5');
    });
  });

  describe('findAdvanceBookingInPolls', () => {
    it('should find booking by court name when reservationId is unknown', () => {
      const pollState = {
        advanceBookedCourts: [
          { court: 'Court 2', date: '11/4/2026', time: '6:30 PM', reservationId: '194617' }
        ]
      };
      const context = {
        activePolls: new Map([['p1', pollState]]),
        recurringPolls: new Map()
      };

      const found = courtCommands.findAdvanceBookingInPolls(context, { court: 'Court 2', date: '11/4/2026' });
      assert.ok(found);
      assert.equal(found.reservationId, '194617');
    });
  });

  describe('handleCourtCommand and executeCourtTool for modify', () => {
    it('should handle !modifycourt command and update poll state', async () => {
      const originalModify = scvcc.modifyCourtBooking;
      let modifyCalledWith = null;
      scvcc.modifyCourtBooking = async (params) => {
        modifyCalledWith = params;
        return {
          success: true,
          reservationId: params.reservationId,
          court: params.court || 'Court 1',
          time: params.time || '6:30 PM',
          date: '11/4/2026',
          players: ['Pramod Immaneni', 'Mausam Bhatt'],
          duration: '90 Minutes',
          partySize: 'Doubles',
          message: '✅ Successfully updated court reservation `194617` at SCVCC.'
        };
      };

      const pollState = {
        advanceBookedCourts: [
          { court: 'Court 2', reservationId: '194617', date: '11/4/2026', time: '6:30 PM' }
        ],
        prebookedCourts: [{ court: 'Court 2', time: '6:30 PM' }]
      };
      let persistCalled = false;
      const context = {
        activePolls: new Map([['p1', pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => { persistCalled = true; }
      };

      try {
        const res = await courtCommands.handleCourtCommand(
          null,
          '!modifycourt 194617 Court 1',
          'test_chat',
          'Tester',
          'tester@lid',
          null,
          context
        );

        assert.ok(res.includes('Successfully updated'));
        assert.equal(modifyCalledWith.reservationId, '194617');
        assert.equal(modifyCalledWith.court, 'Court 1');
        assert.equal(pollState.advanceBookedCourts[0].court, 'Court 1');
        assert.equal(persistCalled, true);
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it('should handle modify_court_reservation tool', async () => {
      const originalModify = scvcc.modifyCourtBooking;
      scvcc.modifyCourtBooking = async (params) => ({
        success: true,
        reservationId: params.reservationId,
        court: params.court,
        time: '7:00 PM',
        date: '11/4/2026',
        players: [],
        duration: '90 Minutes',
        partySize: 'Doubles',
        message: 'Court reservation updated.'
      });

      const pollState = {
        advanceBookedCourts: [
          { court: 'Court 3', reservationId: '194618', date: '11/4/2026', time: '6:30 PM' }
        ]
      };
      const context = {
        activePolls: new Map([['p2', pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.executeCourtTool(
          null,
          'modify_court_reservation',
          { reservationId: '194618', court: 'Court 5', time: '7:00 PM' },
          'Tester',
          'test_chat',
          'tester@lid',
          context
        );

        assert.equal(res, 'Court reservation updated.');
        assert.equal(pollState.advanceBookedCourts[0].court, 'Court 5');
        assert.equal(pollState.advanceBookedCourts[0].time, '7:00 PM');
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });
  });

  describe('removePollStateForCancelledBooking', () => {
    it('should remove cancelled booking from advanceBookedCourts and mark released', () => {
      const pollState = {
        name: '🎾 Tuesday 6:30pm (12 slots / 12)\n\nCourt 2 - Booked\nCourt 3 - Booked\n',
        advanceBookedCourts: [
          { court: 'Court 2', reservationId: '194617', date: '11/4/2026', time: '6:30 PM' },
          { court: 'Court 3', reservationId: '194618', date: '11/4/2026', time: '6:30 PM' }
        ],
        prebookedCourts: [
          { court: 'Court 2', time: '6:30 PM' },
          { court: 'Court 3', time: '6:30 PM' }
        ]
      };

      let persistCalled = false;
      const context = {
        activePolls: new Map([['p_cancel', pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => { persistCalled = true; }
      };

      const res = courtCommands.removePollStateForCancelledBooking(context, { reservationId: '194617' });
      assert.equal(res.removed, true);
      assert.equal(persistCalled, true);
      assert.equal(pollState.advanceBookedCourts.length, 1);
      assert.equal(pollState.advanceBookedCourts[0].court, 'Court 3');
      assert.equal(pollState.prebookedCourts.length, 1);
      assert.equal(pollState.prebookedCourts[0].court, 'Court 3');
      assert.ok(pollState.releasedCourts.some(rc => rc.court === 'Court 2'));
      assert.ok(pollState.name.includes('Court 2 - Cancelled'));
    });
  });
});

describe('scvcc.modifyCourtBooking API execution', () => {
  it('should reject when reservationId is missing', async () => {
    const res = await scvcc.modifyCourtBooking({});
    assert.equal(res.success, false);
    assert.ok(res.message.includes('Reservation ID is required'));
  });

  it('should post update with lbBook to dialogUrl and return updated details', async () => {
    const originalAuthFetch = scvcc.authFetch;
    let postCall = null;

    scvcc.authFetch = async (url, options, retries, chatId) => {
      if (!options || !options.method || options.method === 'GET') {
        const sampleHtml = `
          <html><body>
            <input type="hidden" name="__VIEWSTATE" value="vs123" />
            <input type="hidden" name="__EVENTVALIDATION" value="ev123" />
            <input name="ctl00$ctrl_MakeBookingTime$drpStartResource$tCombo" value="Court 2" />
            <input name="ctl00$ctrl_MakeBookingTime$rdDate$tMDateBox" value="11/4/2026" />
            <input name="ctl00$ctrl_MakeBookingTime$drpTime$tCombo" value="6:30 PM" />
            <input name="ctl00$ctrl_MakeBookingTime$drpDuration$tCombo" value="90 Minutes" />
            <input name="ctl00$ctrl_MakeBookingTime$drpPartySize$tCombo" value="Doubles" />
            <input name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerName" value="Immaneni, Pramod" />
            <input name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerID" value="8916615" />
            <input name="ctl00$ctrl_MakeBookingTime$P2$PCombo$PlayerName" value="Bhatt, Mausam" />
            <input name="ctl00$ctrl_MakeBookingTime$P3$PCombo$PlayerName" value="Puri, Gaurav" />
            <input name="ctl00$ctrl_MakeBookingTime$P4$PCombo$PlayerName" value="Ahmed, Ghufran" />
          </body></html>
        `;
        return {
          ok: true,
          status: 200,
          text: async () => sampleHtml
        };
      }

      if (options.method === 'POST') {
        postCall = { url, body: options.body };
        return {
          ok: true,
          status: 200,
          text: async () => '1|#||4|28|pageRedirect||%2fdialog.aspx%3fp%3drbmPop%26tt%3dReturnbookingTime(194617)|'
        };
      }
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        court: 'Court 1',
        time: '7:00 PM',
        chatId: 'test_chat'
      });

      assert.equal(res.success, true);
      assert.equal(res.reservationId, '194617');
      assert.equal(res.court, 'Court 1');
      assert.equal(res.time, '7:00 PM');
      assert.ok(postCall);
      assert.ok(postCall.body.includes('ctl00%24ctrl_MakeBookingTime%24lbBook'));
      assert.ok(postCall.body.includes('Court+1'));
      assert.ok(postCall.body.includes('7%3A00+PM'));
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });

  it('should handle administrative override if restriction notice is returned', async () => {
    const originalAuthFetch = scvcc.authFetch;
    let overrideTriggered = false;

    scvcc.authFetch = async (url, options) => {
      if (!options || !options.method || options.method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => '<input type="hidden" name="__VIEWSTATE" value="vs1" /><input name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerName" value="Tester" />'
        };
      }

      if (options.method === 'POST') {
        if (!options.body.includes('OverrideBtn')) {
          return {
            ok: true,
            status: 200,
            text: async () => '<div>Notice: Advance limit reached.<input type="submit" name="ctl00$ctrl_MakeBookingTime$OverrideBtn" id="OverrideBtn" value="Override" /></div>'
          };
        } else {
          overrideTriggered = true;
          return {
            ok: true,
            status: 200,
            text: async () => 'Reservation Received'
          };
        }
      }
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        court: 'Court 5'
      });

      assert.equal(res.success, true);
      assert.equal(overrideTriggered, true);
      assert.equal(res.court, 'Court 5');
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });

  it('should follow up with duration-only lbBook when time change causes SCVCC to reset duration to 30 Minutes', async () => {
    const originalAuthFetch = scvcc.authFetch;
    const state = {
      court: 'Court 1',
      date: '11/4/2026',
      time: '7:00 AM',
      duration: '90 Minutes',
      vs: 'vs_initial'
    };
    const postBodies = [];

    const renderDialogHtml = () => `
      <html><body>
        <input type="hidden" name="__VIEWSTATE" value="${state.vs}" />
        <input name="ctl00$ctrl_MakeBookingTime$drpStartResource$tCombo" value="${state.court}" />
        <input name="ctl00$ctrl_MakeBookingTime$rdDate$tMDateBox" value="${state.date}" />
        <input name="ctl00$ctrl_MakeBookingTime$drpTime$tCombo" value="${state.time}" />
        <input name="ctl00$ctrl_MakeBookingTime$drpDuration$tCombo" value="${state.duration}" />
        <input name="ctl00$ctrl_MakeBookingTime$drpPartySize$tCombo" value="Doubles" />
        <input name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerName" value="Immaneni, Pramod" />
        <input name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerID" value="8916615" />
      </body></html>
    `;

    scvcc.authFetch = async (url, options) => {
      if (!options || !options.method || options.method === 'GET') {
        return { ok: true, status: 200, text: async () => renderDialogHtml() };
      }
      const params = new URLSearchParams(options.body);
      postBodies.push(params);
      const postedTime = params.get('ctl00$ctrl_MakeBookingTime$drpTime$tCombo');
      const postedDuration = params.get('ctl00$ctrl_MakeBookingTime$drpDuration$tCombo');
      // Simulate Clubessential AutoPostBack: if drpTime changed vs ViewState, drpDuration resets to 30 Minutes
      if (postedTime !== state.time) {
        state.time = postedTime;
        state.duration = '30 Minutes';
        state.vs = 'vs_after_time_change';
      } else {
        state.duration = postedDuration;
        state.vs = 'vs_after_duration_fixup';
      }
      return {
        ok: true,
        status: 200,
        text: async () => '1|#||4|28|pageRedirect||%2fdialog.aspx%3fp%3drbmPop%26tt%3dReturnbookingTime(194617)|'
      };
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        time: '7:30 AM',
        duration: '60 Minutes',
        chatId: 'test_chat'
      });

      assert.equal(res.success, true);
      assert.equal(res.time, '7:30 AM');
      assert.equal(res.duration, '60 Minutes');
      assert.equal(res.durationMismatch, undefined);
      assert.equal(postBodies.length, 2);
      assert.equal(postBodies[1].get('__VIEWSTATE'), 'vs_after_time_change');
      assert.equal(postBodies[1].get('ctl00$ctrl_MakeBookingTime$drpTime$tCombo'), '7:30 AM');
      assert.equal(postBodies[1].get('ctl00$ctrl_MakeBookingTime$drpDuration$tCombo'), '60 Minutes');
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });

  it('should restore existing duration via follow-up when time-only modify causes SCVCC to reset duration', async () => {
    const originalAuthFetch = scvcc.authFetch;
    const state = { time: '7:00 AM', duration: '90 Minutes' };
    let postCount = 0;

    scvcc.authFetch = async (url, options) => {
      if (!options || !options.method || options.method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => `
            <input type="hidden" name="__VIEWSTATE" value="vs_${postCount}" />
            <input name="ctl00$ctrl_MakeBookingTime$drpStartResource$tCombo" value="Court 2" />
            <input name="ctl00$ctrl_MakeBookingTime$rdDate$tMDateBox" value="11/4/2026" />
            <input name="ctl00$ctrl_MakeBookingTime$drpTime$tCombo" value="${state.time}" />
            <input name="ctl00$ctrl_MakeBookingTime$drpDuration$tCombo" value="${state.duration}" />
          `
        };
      }
      postCount++;
      const params = new URLSearchParams(options.body);
      const postedTime = params.get('ctl00$ctrl_MakeBookingTime$drpTime$tCombo');
      if (postedTime !== state.time) {
        state.time = postedTime;
        state.duration = '30 Minutes';
      } else {
        state.duration = params.get('ctl00$ctrl_MakeBookingTime$drpDuration$tCombo');
      }
      return { ok: true, status: 200, text: async () => 'ReturnbookingTime(194617)' };
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        time: '7:30 AM'
      });
      assert.equal(res.success, true);
      assert.equal(res.duration, '90 Minutes');
      assert.equal(postCount, 2);
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });

  it('should support administrative override during duration follow-up POST', async () => {
    const originalAuthFetch = scvcc.authFetch;
    const state = { time: '7:00 AM', duration: '90 Minutes' };
    let postCount = 0;
    let followUpOverrideTriggered = false;

    scvcc.authFetch = async (url, options) => {
      if (!options || !options.method || options.method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => `
            <input type="hidden" name="__VIEWSTATE" value="vs_${postCount}" />
            <input name="ctl00$ctrl_MakeBookingTime$drpStartResource$tCombo" value="Court 2" />
            <input name="ctl00$ctrl_MakeBookingTime$rdDate$tMDateBox" value="11/4/2026" />
            <input name="ctl00$ctrl_MakeBookingTime$drpTime$tCombo" value="${state.time}" />
            <input name="ctl00$ctrl_MakeBookingTime$drpDuration$tCombo" value="${state.duration}" />
          `
        };
      }
      postCount++;
      const params = new URLSearchParams(options.body);
      if (postCount === 1) {
        state.time = params.get('ctl00$ctrl_MakeBookingTime$drpTime$tCombo');
        state.duration = '30 Minutes';
        return { ok: true, status: 200, text: async () => 'ReturnbookingTime(194617)' };
      }
      if (!options.body.includes('OverrideBtn')) {
        return {
          ok: true,
          status: 200,
          text: async () => '<div>Override required<input type="submit" name="ctl00$ctrl_MakeBookingTime$OverrideBtn" value="Override" /></div>'
        };
      }
      followUpOverrideTriggered = true;
      state.duration = params.get('ctl00$ctrl_MakeBookingTime$drpDuration$tCombo');
      return { ok: true, status: 200, text: async () => 'ReturnbookingTime(194617)' };
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        time: '7:30 AM',
        duration: '60 Minutes'
      });
      assert.equal(res.success, true);
      assert.equal(followUpOverrideTriggered, true);
      assert.equal(res.duration, '60 Minutes');
      assert.equal(postCount, 3);
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });

  it('should not send redundant follow-up POST when verification GET confirms requested duration was saved', async () => {
    const originalAuthFetch = scvcc.authFetch;
    const state = { time: '7:00 AM', duration: '90 Minutes' };
    let postCount = 0;

    scvcc.authFetch = async (url, options) => {
      if (!options || !options.method || options.method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => `
            <input type="hidden" name="__VIEWSTATE" value="vs1" />
            <input name="ctl00$ctrl_MakeBookingTime$drpStartResource$tCombo" value="Court 3" />
            <input name="ctl00$ctrl_MakeBookingTime$rdDate$tMDateBox" value="11/4/2026" />
            <input name="ctl00$ctrl_MakeBookingTime$drpTime$tCombo" value="${state.time}" />
            <input name="ctl00$ctrl_MakeBookingTime$drpDuration$tCombo" value="${state.duration}" />
          `
        };
      }
      postCount++;
      const params = new URLSearchParams(options.body);
      if (!options.body.includes('OverrideBtn')) {
        return { ok: true, status: 200, text: async () => '<input type="submit" name="ctl00$ctrl_MakeBookingTime$OverrideBtn" value="Override" />' };
      }
      state.time = params.get('ctl00$ctrl_MakeBookingTime$drpTime$tCombo');
      state.duration = params.get('ctl00$ctrl_MakeBookingTime$drpDuration$tCombo');
      return { ok: true, status: 200, text: async () => 'ReturnbookingTime(194617)' };
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        time: '7:30 AM',
        duration: '60 Minutes'
      });
      assert.equal(res.success, true);
      assert.equal(res.duration, '60 Minutes');
      assert.equal(postCount, 2); // Only lbBook + OverrideBtn, no extra duration follow-up
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });

  it('should report actual saved duration and warning when follow-up duration extension is rejected by SCVCC', async () => {
    const originalAuthFetch = scvcc.authFetch;
    const state = { time: '7:00 AM', duration: '90 Minutes' };
    let postCount = 0;

    scvcc.authFetch = async (url, options) => {
      if (!options || !options.method || options.method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => `
            <input type="hidden" name="__VIEWSTATE" value="vs1" />
            <input name="ctl00$ctrl_MakeBookingTime$drpStartResource$tCombo" value="Court 1" />
            <input name="ctl00$ctrl_MakeBookingTime$rdDate$tMDateBox" value="11/4/2026" />
            <input name="ctl00$ctrl_MakeBookingTime$drpTime$tCombo" value="${state.time}" />
            <input name="ctl00$ctrl_MakeBookingTime$drpDuration$tCombo" value="${state.duration}" />
          `
        };
      }
      postCount++;
      if (postCount === 1) {
        state.time = '7:30 AM';
        state.duration = '30 Minutes';
        return { ok: true, status: 200, text: async () => 'ReturnbookingTime(194617)' };
      }
      return {
        ok: true,
        status: 200,
        text: async () => '<span class="rbm_Error">Only 30 minutes available before next booking.</span>'
      };
    };

    try {
      const res = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        time: '7:30 AM',
        duration: '60 Minutes'
      });
      assert.equal(res.success, true);
      assert.equal(res.time, '7:30 AM');
      assert.equal(res.duration, '30 Minutes');
      assert.equal(res.requestedDuration, '60 Minutes');
      assert.equal(res.durationMismatch, true);
      assert.match(res.message, /Requested duration \*60 Minutes\*, but SCVCC kept \*30 Minutes\*/);

      // Duration-only modify that gets rejected should return success: false
      postCount = 0;
      state.duration = '30 Minutes';
      const durOnlyRes = await scvcc.modifyCourtBooking({
        reservationId: '194617',
        duration: '60 Minutes'
      });
      assert.equal(durOnlyRes.success, false);
      assert.match(durOnlyRes.message, /Only 30 minutes available/);
    } finally {
      scvcc.authFetch = originalAuthFetch;
    }
  });
});

describe('handleModifyPollInstance with advanceBookedCourts', () => {
  it('should modify SCVCC booking and keep preExistingBookings in new poll', async () => {
    const originalModify = scvcc.modifyCourtBooking;
    let modifyCalled = null;

    scvcc.modifyCourtBooking = async (params) => {
      modifyCalled = params;
      return {
        success: true,
        reservationId: params.reservationId,
        court: params.court,
        time: params.time || '6:30 PM',
        date: '11/4/2026',
        message: 'Updated'
      };
    };

    const pollState = {
      remoteJid: 'test_group@g.us',
      creator: { name: 'Admin', jid: 'admin@lid' },
      name: '🎾 Tuesday 6:30pm (12 slots / 12)\n\nCourt 2 - Booked\n',
      when: 'Tuesday 6:30pm',
      playAt: '2026-11-04T02:30:00.000Z',
      status: 'active',
      size: 12,
      scheduleId: 'rec_test1',
      advanceBookedCourts: [
        { court: 'Court 2', reservationId: '194617', date: '11/4/2026', time: '6:30 PM' }
      ],
      prebookedCourts: [
        { court: 'Court 2', player: 'Pramod', time: '6:30 PM', bookingType: 'auto' }
      ]
    };

    const activePolls = new Map([['p_inst1', pollState]]);
    const recurringPolls = new Map([
      ['rec_test1', { id: 'rec_test1', remoteJid: 'test_group@g.us', matchTime: '6:30 PM' }]
    ]);

    const context = {
      activePolls,
      recurringPolls,
      persistPolls: () => {}
    };

    try {
      const res = await pollCommands.handleModifyPollInstance(
        null,
        'test_group@g.us',
        'Admin',
        'admin@lid',
        'rec_test1',
        { court: 'Court 1' },
        context
      );

      assert.ok(modifyCalled);
      assert.equal(modifyCalled.reservationId, '194617');
      assert.equal(modifyCalled.court, 'Court 1');
      assert.ok(res.includes('Modified recurring poll instance'));
    } finally {
      scvcc.modifyCourtBooking = originalModify;
    }
  });

  describe("parseModifyCourtCommand group parameter", () => {
    it("should parse --group flag", () => {
      const parsed = scvcc.parseModifyCourtCommand("!modifycourt 194617 Court 1 --group=\"Bot-testing\"");
      assert.equal(parsed.reservationId, "194617");
      assert.equal(parsed.court, "Court 1");
      assert.equal(parsed.group, "Bot-testing");
    });

    it("should parse -g flag", () => {
      const parsed = scvcc.parseModifyCourtCommand("!modifycourt 194617 to Court 2 7pm -g Bot-testing");
      assert.equal(parsed.reservationId, "194617");
      assert.equal(parsed.court, "Court 2");
      assert.equal(parsed.time, "7pm");
      assert.equal(parsed.group, "Bot-testing");
    });

    it("should parse for group syntax", () => {
      const parsed = scvcc.parseModifyCourtCommand("!modifycourt Court 2 tomorrow to Court 1 for group \"Tennis Club\"");
      assert.equal(parsed.targetCourt, "Court 2");
      assert.equal(parsed.court, "Court 1");
      assert.equal(parsed.when, "tomorrow");
      assert.equal(parsed.group, "Tennis Club");
    });

    it("should parse group <name> syntax", () => {
      const parsed = scvcc.parseModifyCourtCommand("!modifycourt 194617 7:30pm group Bot-testing with Alice, Bob");
      assert.equal(parsed.reservationId, "194617");
      assert.equal(parsed.time, "7:30pm");
      assert.equal(parsed.group, "Bot-testing");
      assert.deepEqual(parsed.players, ["Alice", "Bob"]);
    });
  });

  describe("resolveTargetChatId and group admin permission checks", () => {
    const mockSock = {
      groupMetadata: async (jid) => ({
        id: jid,
        subject: "Bot-testing",
        participants: [
          { id: "admin_user@s.whatsapp.net", admin: "admin" },
          { id: "regular_user@s.whatsapp.net", admin: null }
        ]
      }),
      sendMessage: async () => {}
    };

    it("should resolve target group by name in groups.json", async () => {
      const res = await courtCommands.resolveTargetChatId(mockSock, "dm_chat", "admin_user@s.whatsapp.net", "Bot-testing");
      assert.equal(res.targetChatId, "120363403838804497@g.us");
      assert.equal(res.error, undefined);
    });

    it("should return error if group is not found", async () => {
      const res = await courtCommands.resolveTargetChatId(mockSock, "dm_chat", "admin_user@s.whatsapp.net", "NonExistentGroup123");
      assert.ok(res.error);
      assert.match(res.error, /Group "NonExistentGroup123" was not found/);
    });

    it("should reject if sender is not an admin of the target group", async () => {
      const res = await courtCommands.resolveTargetChatId(mockSock, "other_chat", "regular_user@s.whatsapp.net", "Bot-testing");
      assert.ok(res.error);
      assert.match(res.error, /Only group admins or the bot superadmin can modify court bookings/);
    });

    it("should allow if sender is superadmin", async () => {
      const res = await courtCommands.resolveTargetChatId(mockSock, "dm_chat", "90611059302558@lid", "Bot-testing");
      assert.equal(res.targetChatId, "120363403838804497@g.us");
      assert.equal(res.error, undefined);
    });

    it("should allow admin running !modifycourt with --group to update target group", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      let modifyCalledWith = null;
      scvcc.modifyCourtBooking = async (params) => {
        modifyCalledWith = params;
        return {
          success: true,
          court: "Court 1",
          time: "7:00 PM",
          date: "11/4/2026",
          players: ["Pramod"],
          message: "Updated"
        };
      };

      const targetGroupJid = "120363403838804497@g.us";
      const otherGroupJid = "other_group@g.us";

      const targetPollState = {
        remoteJid: targetGroupJid,
        name: "🎾 Tuesday 7pm\n\nCourt 2 - Booked\n",
        queryTime: "7pm",
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "194617", date: "11/4/2026", time: "7:00 PM" }
        ],
        prebookedCourts: [
          { court: "Court 2", player: "Pramod", time: "7:00 PM" }
        ]
      };

      const otherPollState = {
        remoteJid: otherGroupJid,
        name: "🎾 Tuesday 7pm\n\nCourt 2 - Booked\n",
        queryTime: "7pm",
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "999999", date: "11/4/2026", time: "7:00 PM" }
        ]
      };

      const context = {
        activePolls: new Map([
          ["p_target", targetPollState],
          ["p_other", otherPollState]
        ]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        // Run from DM as admin specifying group Bot-testing
        const res = await courtCommands.handleCourtCommand(
          mockSock,
          "!modifycourt 194617 to Court 1 --group=\"Bot-testing\"",
          "dm_chat_user",
          "Admin",
          "admin_user@s.whatsapp.net",
          null,
          context
        );

        assert.equal(res, "Updated");
        assert.ok(modifyCalledWith);
        assert.equal(modifyCalledWith.chatId, targetGroupJid);
        assert.equal(modifyCalledWith.court, "Court 1");

        // Target poll state should be updated to Court 1
        assert.equal(targetPollState.advanceBookedCourts[0].court, "Court 1");
        assert.ok(targetPollState.name.includes("Court 1 - Booked"));

        // Other group poll state must NOT be touched
        assert.equal(otherPollState.advanceBookedCourts[0].court, "Court 2");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it("should handle modifying just time without repeating court name (!modifycourt Court 3 tomorrow 6:30pm to 7pm)", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      let modifyCalledWith = null;
      scvcc.modifyCourtBooking = async (params) => {
        modifyCalledWith = params;
        return {
          success: true,
          court: "Court 3",
          time: "7:00 PM",
          date: "11/4/2026",
          message: "Updated to 7pm"
        };
      };

      const pollState = {
        remoteJid: "test_chat@g.us",
        name: "🎾 Wednesday 6:30pm\n\nCourt 3 - Booked\n",
        when: "Wednesday 6:30pm",
        queryTime: "6:30pm",
        advanceBookedCourts: [
          { court: "Court 3", reservationId: "194618", date: scvcc.resolveDateToMDY("tomorrow"), time: "6:30 PM" }
        ],
        prebookedCourts: [
          { court: "Court 3", time: "6:30 PM" }
        ]
      };

      const context = {
        activePolls: new Map([["p_wed", pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.handleCourtCommand(
          mockSock,
          "!modifycourt Court 3 tomorrow 6:30pm to 7pm",
          "test_chat@g.us",
          "Admin",
          "admin_user@s.whatsapp.net",
          null,
          context
        );

        assert.equal(res, "Updated to 7pm");
        assert.ok(modifyCalledWith);
        assert.equal(modifyCalledWith.reservationId, "194618");
        assert.equal(modifyCalledWith.court, "Court 3");
        assert.equal(modifyCalledWith.time, "7pm");
        assert.equal(pollState.advanceBookedCourts[0].time, "7:00 PM");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it("should handle modifying court with only day specified (!modifycourt Court 3 Thursday to 7pm)", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      let modifyCalledWith = null;
      scvcc.modifyCourtBooking = async (params) => {
        modifyCalledWith = params;
        return {
          success: true,
          court: "Court 3",
          time: "7:00 PM",
          date: "11/5/2026",
          message: "Updated Thursday to 7pm"
        };
      };

      const pollState = {
        remoteJid: "test_chat@g.us",
        name: "🎾 Thursday 6:30pm\n\nCourt 3 - Booked\n",
        when: "Thursday 6:30pm",
        queryTime: "6:30pm",
        advanceBookedCourts: [
          { court: "Court 3", reservationId: "194618", date: "11/5/2026", time: "6:30 PM" }
        ],
        prebookedCourts: [
          { court: "Court 3", time: "6:30 PM" }
        ]
      };

      const context = {
        activePolls: new Map([["p_thu", pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.handleCourtCommand(
          mockSock,
          "!modifycourt Court 3 Thursday to 7pm",
          "test_chat@g.us",
          "Admin",
          "admin_user@s.whatsapp.net",
          null,
          context
        );

        assert.equal(res, "Updated Thursday to 7pm");
        assert.ok(modifyCalledWith);
        assert.equal(modifyCalledWith.reservationId, "194618");
        assert.equal(modifyCalledWith.court, "Court 3");
        assert.equal(modifyCalledWith.time, "7pm");
        assert.equal(pollState.advanceBookedCourts[0].time, "7:00 PM");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it("should move all court bookings for a day to new time preserving court numbers (!modifycourt Thursday to 7pm)", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      const modifiedCourts = [];
      scvcc.modifyCourtBooking = async (params) => {
        modifiedCourts.push(params);
        return {
          success: true,
          court: params.court,
          time: "7:00 PM",
          date: params.date,
          reservationId: params.reservationId,
          message: `Updated ${params.court} to 7pm`
        };
      };

      const pollState = {
        remoteJid: "test_chat@g.us",
        name: "🎾 Thursday 6:30pm\n\nCourt 2 - Booked\nCourt 3 - Booked\n",
        when: "Thursday 6:30pm",
        queryTime: "6:30pm",
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "194617", date: "11/5/2026", time: "6:30 PM" },
          { court: "Court 3", reservationId: "194618", date: "11/5/2026", time: "6:30 PM" }
        ],
        prebookedCourts: [
          { court: "Court 2", time: "6:30 PM" },
          { court: "Court 3", time: "6:30 PM" }
        ]
      };

      const context = {
        activePolls: new Map([["p_thu_all", pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.handleCourtCommand(
          mockSock,
          "!modifycourt Thursday to 7pm",
          "test_chat@g.us",
          "Admin",
          "admin_user@s.whatsapp.net",
          null,
          context
        );

        assert.ok(res.includes("Successfully moved 2 court reservation(s)"));
        assert.ok(res.includes("Court 2") && res.includes("7:00 PM"));
        assert.ok(res.includes("Court 3") && res.includes("7:00 PM"));
        assert.equal(modifiedCourts.length, 2);

        // Court 2 preserved as Court 2
        assert.equal(modifiedCourts[0].court, "Court 2");
        assert.equal(modifiedCourts[0].time, "7pm");
        // Court 3 preserved as Court 3
        assert.equal(modifiedCourts[1].court, "Court 3");
        assert.equal(modifiedCourts[1].time, "7pm");

        // Both advance bookings in pollState updated to 7:00 PM
        assert.equal(pollState.advanceBookedCourts[0].time, "7:00 PM");
        assert.equal(pollState.advanceBookedCourts[1].time, "7:00 PM");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it("should not send duplicate notifications to command caller who receives the direct reply", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      scvcc.modifyCourtBooking = async () => ({
        success: true,
        court: "Court 1",
        time: "7:00 PM",
        date: "11/4/2026",
        message: "Updated"
      });

      const sentMessages = [];
      const notifSock = {
        groupMetadata: async () => ({ participants: [{ id: "admin@lid", admin: "admin" }] }),
        sendMessage: async (jid, msg) => {
          sentMessages.push({ jid, msg });
        }
      };

      // Mock groupsConfig.getNotifications to return admin@lid and other@lid
      const originalNotifs = require("../lib/groupsConfig").getNotifications;
      const originalBookingNotifs = require("../lib/groupsConfig").getBookingNotifications;
      require("../lib/groupsConfig").getNotifications = () => ["admin@lid", "other@lid"];
      require("../lib/groupsConfig").getBookingNotifications = () => ["admin@lid", "other@lid"];

      const pollState = {
        remoteJid: "120363402559062529@g.us",
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "194617", date: "11/4/2026", time: "6:30 PM" }
        ]
      };

      const context = {
        activePolls: new Map([["p_target", pollState]]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        // Admin calls from DM "admin@lid"
        const res = await courtCommands.handleCourtCommand(
          notifSock,
          "!modifycourt 194617 to Court 1 7pm --group=120363402559062529@g.us",
          "admin@lid",
          "Admin",
          "admin@lid",
          null,
          context
        );

        assert.equal(res, "Updated");
        // sentMessages should only contain other@lid, NOT admin@lid (who receives res directly)
        const recipientJids = sentMessages.map(m => m.jid);
        assert.ok(recipientJids.includes("other@lid"));
        assert.ok(!recipientJids.includes("admin@lid"), "admin@lid should not receive duplicate notification");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
        require("../lib/groupsConfig").getNotifications = originalNotifs;
        require("../lib/groupsConfig").getBookingNotifications = originalBookingNotifs;
      }
    });

    it("should allow modify_court_reservation tool with group parameter", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      let modifyCalledWith = null;
      scvcc.modifyCourtBooking = async (params) => {
        modifyCalledWith = params;
        return {
          success: true,
          court: "Court 3",
          time: "7:00 PM",
          date: "11/4/2026",
          message: "Tool Updated"
        };
      };

      const targetGroupJid = "120363403838804497@g.us";
      const targetPollState = {
        remoteJid: targetGroupJid,
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "194617", date: "11/4/2026", time: "7:00 PM" }
        ]
      };

      const context = {
        activePolls: new Map([["p_target", targetPollState]]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.executeCourtTool(
          mockSock,
          "modify_court_reservation",
          { reservationId: "194617", court: "Court 3", group: "Bot-testing" },
          "Admin",
          "dm_chat",
          "admin_user@s.whatsapp.net",
          context
        );

        assert.equal(res, "Tool Updated");
        assert.equal(modifyCalledWith.chatId, targetGroupJid);
        assert.equal(modifyCalledWith.court, "Court 3");
        assert.equal(targetPollState.advanceBookedCourts[0].court, "Court 3");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it("should allow admin to modify all court bookings for a group by day from DM (!modifycourt Thursday to 7pm --group=\"Bot-testing\")", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      const modifiedCourts = [];
      scvcc.modifyCourtBooking = async (params) => {
        modifiedCourts.push(params);
        return {
          success: true,
          court: params.court,
          time: "7:00 PM",
          date: params.date,
          reservationId: params.reservationId,
          message: `Updated ${params.court} to 7pm`
        };
      };

      const targetGroupJid = "120363403838804497@g.us";
      const otherGroupJid = "other_group@g.us";

      const targetPollState = {
        remoteJid: targetGroupJid,
        name: "🎾 Thursday 6:30pm\n\nCourt 2 - Booked\nCourt 3 - Booked\n",
        when: "Thursday 6:30pm",
        queryTime: "6:30pm",
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "194617", date: "11/5/2026", time: "6:30 PM" },
          { court: "Court 3", reservationId: "194618", date: "11/5/2026", time: "6:30 PM" }
        ],
        prebookedCourts: [
          { court: "Court 2", time: "6:30 PM" },
          { court: "Court 3", time: "6:30 PM" }
        ]
      };

      const otherPollState = {
        remoteJid: otherGroupJid,
        name: "🎾 Thursday 6:30pm\n\nCourt 2 - Booked\n",
        when: "Thursday 6:30pm",
        advanceBookedCourts: [
          { court: "Court 2", reservationId: "999999", date: "11/5/2026", time: "6:30 PM" }
        ]
      };

      const context = {
        activePolls: new Map([
          ["p_thu_target", targetPollState],
          ["p_thu_other", otherPollState]
        ]),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.handleCourtCommand(
          mockSock,
          "!modifycourt Thursday to 7pm --group=\"Bot-testing\"",
          "dm_chat_user",
          "Admin",
          "admin_user@s.whatsapp.net",
          null,
          context
        );

        assert.ok(res.includes("Successfully moved 2 court reservation(s)"));
        assert.ok(res.includes("Court 2") && res.includes("7:00 PM"));
        assert.ok(res.includes("Court 3") && res.includes("7:00 PM"));
        assert.equal(modifiedCourts.length, 2);

        // All modifications applied to target group
        assert.equal(modifiedCourts[0].chatId, targetGroupJid);
        assert.equal(modifiedCourts[0].court, "Court 2");
        assert.equal(modifiedCourts[1].chatId, targetGroupJid);
        assert.equal(modifiedCourts[1].court, "Court 3");

        // Target poll state updated
        assert.equal(targetPollState.advanceBookedCourts[0].time, "7:00 PM");
        assert.equal(targetPollState.advanceBookedCourts[1].time, "7:00 PM");

        // Other group poll untouched
        assert.equal(otherPollState.advanceBookedCourts[0].time, "6:30 PM");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
      }
    });

    it("should fallback to getMyReservations if court booking is not found in poll memory", async () => {
      const originalModify = scvcc.modifyCourtBooking;
      const originalGetMy = scvcc.getMyReservations;
      let modifyCalledWith = null;

      scvcc.getMyReservations = async (chatId) => ({
        success: true,
        reservations: [
          { id: "194625", date: scvcc.resolveDateToMDY("Thursday") || "11/5/2026", time: "6:30 PM", court: "Court 3" }
        ]
      });

      scvcc.modifyCourtBooking = async (params) => {
        modifyCalledWith = params;
        return {
          success: true,
          court: "Court 3",
          time: "7:00 PM",
          date: "11/5/2026",
          reservationId: params.reservationId,
          message: "Updated via SCVCC lookup"
        };
      };

      const context = {
        activePolls: new Map(),
        recurringPolls: new Map(),
        persistPolls: () => {}
      };

      try {
        const res = await courtCommands.handleCourtCommand(
          mockSock,
          "!modifycourt Court 3 Thursday to 7pm --group=\"Bot-testing\"",
          "dm_chat_user",
          "Admin",
          "admin_user@s.whatsapp.net",
          null,
          context
        );

        assert.equal(res, "Updated via SCVCC lookup");
        assert.ok(modifyCalledWith);
        assert.equal(modifyCalledWith.reservationId, "194625");
        assert.equal(modifyCalledWith.court, "Court 3");
        assert.equal(modifyCalledWith.time, "7pm");
      } finally {
        scvcc.modifyCourtBooking = originalModify;
        scvcc.getMyReservations = originalGetMy;
      }
    });
  });
});
