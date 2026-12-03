process.env.NODE_ENV = 'test';
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const scvcc = require('../lib/scvcc');
const groupsConfig = require('../lib/groupsConfig');

describe('SCVCC bookCourt fallback verification & resId preservation', () => {
  let origCheckAvail;
  let origAuthFetch;
  let origIsEnabled;
  let origGetPref;
  let origConsoleWarn;

  const dialogHtml = `
    <html><body>
      <input type="hidden" name="__VIEWSTATE" value="vs1" />
      <input type="hidden" name="__EVENTVALIDATION" value="ev1" />
      <input type="text" name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerName" value="Parthasarathy, Vijay" />
      <input type="hidden" name="ctl00$ctrl_MakeBookingTime$P1$PCombo$PlayerID" value="1001" />
    </body></html>
  `;

  beforeEach(() => {
    origCheckAvail = scvcc.checkCourtAvailability;
    origAuthFetch = scvcc.authFetch;
    origIsEnabled = groupsConfig.isCourtBookingEnabled;
    origGetPref = groupsConfig.getBookingCourtPreference;
    origConsoleWarn = console.warn;

    groupsConfig.isCourtBookingEnabled = () => true;
    groupsConfig.getBookingCourtPreference = () => [];
    console.warn = () => {};
  });

  afterEach(() => {
    scvcc.checkCourtAvailability = origCheckAvail;
    scvcc.authFetch = origAuthFetch;
    groupsConfig.isCourtBookingEnabled = origIsEnabled;
    groupsConfig.getBookingCourtPreference = origGetPref;
    console.warn = origConsoleWarn;
  });

  it('rejects booking when POST is unconfirmed and verify sheet shows Court 1 booked by someone else', async () => {
    let checkCall = 0;
    scvcc.checkCourtAvailability = async () => {
      checkCall++;
      if (checkCall === 1) {
        return {
          success: true,
          slots: [{
            time: '7:00 PM',
            courts: [
              { court: 'Court 1', resourceId: '1', resourceType: '1', status: 'available', availableMinutes: 90 }
            ]
          }]
        };
      }
      // Verify check after failed/unconfirmed POST: someone else grabbed Court 1
      return {
        success: true,
        slots: [{
          time: '7:00 PM',
          courts: [
            {
              court: 'Court 1',
              resourceId: '1',
              status: 'booked',
              prebookedPlayers: ['Someone, Else'],
              availableMinutes: 0
            }
          ]
        }]
      };
    };

    scvcc.authFetch = async (url, options = {}) => {
      if (url.includes('FilterPeople')) {
        return { ok: true, status: 200, json: async () => ({ d: { Items: [] } }) };
      }
      if (options.method === 'POST') {
        // Ambiguous response with no ReturnbookingTime / Reservation Received / showConfirm
        return { ok: true, status: 200, text: async () => '<span class="rbm_Error">Court 1 is no longer available.</span>' };
      }
      return { ok: true, status: 200, text: async () => dialogHtml };
    };

    const res = await scvcc.bookCourt({
      when: '12/10/2026',
      time: '7pm',
      players: ['Vijay Parthasarathy', 'Daven Mody', 'Amit Bhati', 'Srini Chinamilli'],
      requester: 'Vijay Parthasarathy',
      chatId: 'test-group@g.us'
    });

    assert.equal(res.success, false);
    assert.match(res.message, /no longer available/i);
    assert.equal(checkCall, 2);
  });

  it('rejects booking when POST is unconfirmed and verify sheet shows Court 1 still untitled-blocked (unavailable with no players)', async () => {
    let checkCall = 0;
    scvcc.checkCourtAvailability = async () => {
      checkCall++;
      return {
        success: true,
        slots: [{
          time: '7:00 PM',
          courts: [
            {
              court: 'Court 1',
              resourceId: '1',
              resourceType: '1',
              status: 'unavailable',
              availableMinutes: 0,
              overrideAvailableMinutes: 90,
              blockTitle: null,
              prebookedPlayers: []
            }
          ]
        }]
      };
    };

    scvcc.authFetch = async (url, options = {}) => {
      if (url.includes('FilterPeople')) {
        return { ok: true, status: 200, json: async () => ({ d: { Items: [] } }) };
      }
      if (options.method === 'POST') {
        return { ok: true, status: 200, text: async () => '<div>Override failed</div>' };
      }
      return { ok: true, status: 200, text: async () => dialogHtml };
    };

    const res = await scvcc.bookCourt({
      when: '12/10/2026',
      time: '7pm',
      players: ['Vijay Parthasarathy', 'Daven Mody'],
      requester: 'Vijay Parthasarathy',
      chatId: 'test-group@g.us'
    });

    assert.equal(res.success, false);
    assert.match(res.message, /did not confirm the reservation/i);
    assert.equal(checkCall, 2);
  });

  it('confirms booking and recovers reservationId from verify sheet when POST lacked ReturnbookingTime but sheet lists our players', async () => {
    let checkCall = 0;
    scvcc.checkCourtAvailability = async () => {
      checkCall++;
      if (checkCall === 1) {
        return {
          success: true,
          slots: [{
            time: '7:00 PM',
            courts: [
              { court: 'Court 1', resourceId: '1', resourceType: '1', status: 'available', availableMinutes: 90 }
            ]
          }]
        };
      }
      return {
        success: true,
        slots: [{
          time: '7:00 PM',
          courts: [
            {
              court: 'Court 1',
              resourceId: '1',
              status: 'prebooked',
              resId: '195395',
              prebookedPlayers: ['Parthasarathy, Vijay', 'Mody, Daven'],
              availableMinutes: 0
            }
          ]
        }]
      };
    };

    scvcc.authFetch = async (url, options = {}) => {
      if (url.includes('FilterPeople')) {
        return { ok: true, status: 200, json: async () => ({ d: { Items: [] } }) };
      }
      if (options.method === 'POST') {
        return { ok: true, status: 200, text: async () => '<script>GetRadWindow().close();</script>' };
      }
      return { ok: true, status: 200, text: async () => dialogHtml };
    };

    const res = await scvcc.bookCourt({
      when: '12/10/2026',
      time: '7pm',
      players: ['Vijay Parthasarathy', 'Daven Mody'],
      requester: 'Vijay Parthasarathy',
      chatId: 'test-group@g.us'
    });

    assert.equal(res.success, true);
    assert.equal(res.reservationId, '195395');
    assert.match(res.message, /Reservation ID:\* `195395`/);
  });

  it('rejects booking when verify sheet only shares one overlapping player with another reservation', async () => {
    let checkCall = 0;
    scvcc.checkCourtAvailability = async () => {
      checkCall++;
      if (checkCall === 1) {
        return {
          success: true,
          slots: [{
            time: '7:00 PM',
            courts: [
              { court: 'Court 1', resourceId: '1', resourceType: '1', status: 'available', availableMinutes: 90 }
            ]
          }]
        };
      }
      // Verify sheet has Vijay, but with 3 completely different players
      return {
        success: true,
        slots: [{
          time: '7:00 PM',
          courts: [
            {
              court: 'Court 1',
              resourceId: '1',
              status: 'booked',
              prebookedPlayers: ['Parthasarathy, Vijay', 'Other, Player1', 'Other, Player2', 'Other, Player3'],
              availableMinutes: 0
            }
          ]
        }]
      };
    };

    scvcc.authFetch = async (url, options = {}) => {
      if (url.includes('FilterPeople')) {
        return { ok: true, status: 200, json: async () => ({ d: { Items: [] } }) };
      }
      if (options.method === 'POST') {
        return { ok: true, status: 200, text: async () => '<div>Unconfirmed response</div>' };
      }
      return { ok: true, status: 200, text: async () => dialogHtml };
    };

    const res = await scvcc.bookCourt({
      when: '12/10/2026',
      time: '7pm',
      players: ['Vijay Parthasarathy', 'Daven Mody', 'Amit Bhati', 'Srini Chinamilli'],
      requester: 'Vijay Parthasarathy',
      chatId: 'test-group@g.us'
    });

    assert.equal(res.success, false);
    assert.match(res.message, /did not confirm the reservation/i);
    assert.equal(checkCall, 2);
  });

  it('parseCourtGridHtml preserves resId on booked courts', () => {
    const html = `
      <table>
        <tr>
          <td><div class="tscell">7:00 PM</div></td>
          <td rowspan="3" onclick="LaunchrbEditor(1, 1, '195395')">
            <div class="ncCourtNum">Court 1</div>
            <div class="playerName" title="Parthasarathy, Vijay">Parthasarathy, Vijay</div>
          </td>
        </tr>
      </table>
    `;
    const grid = scvcc.parseCourtGridHtml(html, null);
    assert.equal(grid.length, 1);
    const court1 = grid[0].courts.find((c) => c.court === 'Court 1');
    assert.equal(court1.resId, '195395');
    assert.deepEqual(court1.prebookedPlayers, ['Parthasarathy, Vijay']);
  });
});
