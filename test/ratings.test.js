const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  keyFor,
  isPlaceholder,
  pairRating,
  formatRating,
  applyResult,
  MIN_RATING,
  MAX_RATING
} = require('../lib/ratings');

describe('ratings', () => {
  describe('keyFor', () => {
    it('should normalize and lowercase names', () => {
      assert.equal(keyFor('Roger Federer'), 'roger federer');
      assert.equal(keyFor('  ALICE  '), 'alice');
    });

    it('should return empty string for null/undefined/empty', () => {
      assert.equal(keyFor(''), '');
      assert.equal(keyFor(null), '');
      assert.equal(keyFor(undefined), '');
    });
  });

  describe('isPlaceholder', () => {
    it('should return true for generic placeholders', () => {
      assert.equal(isPlaceholder('Player 1'), true);
      assert.equal(isPlaceholder('player 2'), true);
      assert.equal(isPlaceholder('someone'), true);
      assert.equal(isPlaceholder('me'), true);
      assert.equal(isPlaceholder('creator'), true);
      assert.equal(isPlaceholder(''), true);
    });

    it('should return false for actual player names', () => {
      assert.equal(isPlaceholder('Roger'), false);
      assert.equal(isPlaceholder('Alice'), false);
      assert.equal(isPlaceholder('Pramod Immaneni'), false);
    });
  });

  describe('pairRating', () => {
    it('should sum ratings of players from ratingMap', () => {
      const map = new Map([
        ['Alice', 3.5],
        ['Bob', 4.0]
      ]);
      assert.equal(pairRating(['Alice', 'Bob'], map), 7.5);
    });
  });

  describe('formatRating', () => {
    it('should format numbers with 2 decimal places', () => {
      assert.equal(formatRating(3.5), '3.50');
      assert.equal(formatRating(4), '4.00');
      assert.equal(formatRating(3.75), '3.75');
    });
  });

  describe('applyResult', () => {
    it('should adjust ratings upward for winners and downward for losers', () => {
      const winners = ['Alice'];
      const losers = ['Bob'];
      const sets = [[6, 4]];

      const res = applyResult(winners, losers, sets);
      assert.ok(res);
      assert.ok(Array.isArray(res.sets));
      assert.ok(Array.isArray(res.changes));

      const aliceChange = res.changes.find((c) => c.name === 'Alice');
      const bobChange = res.changes.find((c) => c.name === 'Bob');

      assert.ok(aliceChange);
      assert.ok(bobChange);
      assert.ok(aliceChange.to >= aliceChange.from);
      assert.ok(bobChange.to <= bobChange.from);
    });

    it('should adjust ratings for incomplete sets >= 4 games but skip sets under 4 games', () => {
      const resUnder4 = applyResult(['SetTestA'], ['SetTestB'], [[3, 2]]);
      assert.equal(resUnder4.sets.length, 0);
      assert.equal(resUnder4.changes[0].delta, 0);

      const resAt4 = applyResult(['SetTestA'], ['SetTestB'], [[4, 2]]);
      assert.equal(resAt4.sets.length, 1);
      assert.ok(resAt4.changes[0].delta > 0);
    });

    it('stores 3-decimal ratings internally while formatting 2 decimals and applying tapered upward dampening at 4.0+', () => {
      const fs = require('node:fs');
      const ratings = require('../lib/ratings');
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, 'utf-8') : null;

      try {
        ratings.save({ players: {} });

        // Visual formatter always floors 3rd decimal digit to 2 decimal places
        assert.equal(ratings.formatRating(3.999), '3.99');
        assert.equal(ratings.formatRating(4.004), '4.00');
        assert.equal(ratings.formatRating(4.005), '4.00');
        assert.equal(ratings.formatRating(4.009), '4.00');
        assert.equal(ratings.formatRating(4.208), '4.20');
        assert.equal(ratings.formatRating(4.356), '4.35');

        // 1. Under 4.0 gets full speed (1.0x)
        ratings.setRating('UnderFour', 3.98);
        ratings.setRating('OppA', 3.98);
        const underRes = ratings.applyResult(['UnderFour'], ['OppA'], [[6, 4]]);
        assert.equal(underRes.changes[0].from, 3.98);
        assert.equal(underRes.changes[0].to, 4.0);
        assert.equal(underRes.changes[0].delta, 0.02);
        assert.equal(underRes.changes[1].delta, -0.02);

        // 2. 4.00 - 4.19 tier gets 0.35x upward gain; accumulates in 0.001 steps across wins
        ratings.setRating('Tier400', 4.0);
        ratings.setRating('Tier400Opp', 4.0);
        const res400a = ratings.applyResult(['Tier400'], ['Tier400Opp'], [[6, 4]]);
        // base 0.020 * 0.35 = 0.007 -> 4.007 (floored visually to 4.00); loser still drops full -0.020
        assert.equal(res400a.changes[0].to, 4.007);
        assert.equal(res400a.changes[0].delta, 0.007);
        assert.equal(ratings.formatRating(res400a.changes[0].to), '4.00');
        assert.equal(res400a.changes[1].to, 3.98);
        assert.equal(res400a.changes[1].delta, -0.02);

        // Second 6-4 win at 4.007 crosses 4.010 -> visually ticks up to 4.01
        ratings.setRating('Tier400Opp', 4.0);
        const res400b = ratings.applyResult(['Tier400'], ['Tier400Opp'], [[6, 4]]);
        assert.equal(res400b.changes[0].from, 4.007);
        assert.equal(res400b.changes[0].to, 4.014);
        assert.equal(ratings.formatRating(res400b.changes[0].to), '4.01');
        assert.equal(res400b.changes[0].delta, 0.007);

        // 3. 4.20 - 4.34 tier gets 0.20x upward gain
        ratings.setRating('Tier420', 4.2);
        ratings.setRating('Tier420Opp', 4.2);
        const res420 = ratings.applyResult(['Tier420'], ['Tier420Opp'], [[6, 4]]);
        // base 0.020 * 0.20 = 0.004 -> 4.204 (visually 4.20 until next win crosses .205)
        assert.equal(res420.changes[0].to, 4.204);
        assert.equal(res420.changes[0].delta, 0.004);
        assert.equal(ratings.formatRating(res420.changes[0].to), '4.20');
        assert.equal(res420.changes[1].delta, -0.02);

        // 4. 4.35+ tier gets 0.10x upward gain
        ratings.setRating('Tier435', 4.35);
        ratings.setRating('Tier435Opp', 4.35);
        const res435 = ratings.applyResult(['Tier435'], ['Tier435Opp'], [[6, 4], [7, 6]]);
        // Set 1 (6-4): 0.020 * 0.10 = 0.002 -> 4.352
        // Set 2 (7-6): 0.010 * 0.10 = 0.001 -> 4.353
        assert.equal(res435.changes[0].to, 4.353);
        assert.equal(res435.changes[0].delta, 0.003);
        assert.equal(res435.changes[1].delta, -0.03);

        // 5. Doubles per-player upward-only: 4.10+ partner is dampened, <4.0 partner gets full gain, losers lose full speed
        ratings.setRating('HighPartner', 4.1);
        ratings.setRating('LowPartner', 3.6);
        ratings.setRating('LoseOpp1', 3.8);
        ratings.setRating('LoseOpp2', 3.8);
        const dblRes = ratings.applyResult(
          ['HighPartner', 'LowPartner'],
          ['LoseOpp1', 'LoseOpp2'],
          [[6, 3]]
        );
        // margin 3 -> base 0.030; HighPartner gets Math.round(30 * 0.35) = +0.011; LowPartner gets +0.030; losers lose -0.030
        assert.equal(dblRes.changes.find((c) => c.name === 'HighPartner').delta, 0.011);
        assert.equal(dblRes.changes.find((c) => c.name === 'HighPartner').to, 4.111);
        assert.equal(dblRes.changes.find((c) => c.name === 'LowPartner').delta, 0.03);
        assert.equal(dblRes.changes.find((c) => c.name === 'LowPartner').to, 3.63);
        assert.equal(dblRes.changes.find((c) => c.name === 'LoseOpp1').delta, -0.03);
        assert.equal(dblRes.changes.find((c) => c.name === 'LoseOpp2').delta, -0.03);

        // 6. Losses for 4.0+ players remain full speed
        ratings.setRating('HighLoser', 4.25);
        ratings.setRating('EqualOpp', 4.25);
        const lossRes = ratings.applyResult(['EqualOpp'], ['HighLoser'], [[6, 4]]);
        assert.equal(lossRes.changes.find((c) => c.name === 'EqualOpp').delta, 0.004);
        assert.equal(lossRes.changes.find((c) => c.name === 'HighLoser').delta, -0.02);
        assert.equal(lossRes.changes.find((c) => c.name === 'HighLoser').to, 4.23);

        // 7. Upsets by a 4.0+ winner are also tapered per-player while higher-rated loser drops full baseMove
        ratings.setRating('UpsetHigh', 4.05);
        ratings.setRating('FavoredTop', 4.45);
        const upsetRes = ratings.applyResult(['UpsetHigh'], ['FavoredTop'], [[6, 0]]);
        // gap 0.40, fraction 6/12=0.5 -> baseMove = (0.40/2)*0.5 = 0.100; UpsetHigh 0.35x = +0.035; FavoredTop = -0.100
        assert.equal(upsetRes.changes[0].delta, 0.035);
        assert.equal(upsetRes.changes[0].to, 4.085);
        assert.equal(upsetRes.changes[1].delta, -0.1);
        assert.equal(upsetRes.changes[1].to, 4.35);

        // 8. revertResult restores exact 3-decimal ratings
        ratings.revertResult(upsetRes.changes);
        assert.equal(ratings.getRating('UpsetHigh'), 4.05);
        assert.equal(ratings.getRating('FavoredTop'), 4.45);

        // 9. Multi-set match crossing 4.000 applies full gain until >= 4.000, then tapers subsequent sets
        ratings.setRating('CrossPlayer', 3.99);
        ratings.setRating('CrossOpp', 3.99);
        const crossRes = ratings.applyResult(['CrossPlayer'], ['CrossOpp'], [[6, 4], [6, 2]]);
        // Set 1 (6-4): 3.990 < 4.000 -> +0.020 -> 4.010
        // Set 2 (6-2): 4.010 >= 4.000 -> 0.040 * 0.35 = +0.014 -> 4.024
        assert.equal(crossRes.changes[0].to, 4.024);
        assert.equal(crossRes.changes[0].delta, 0.034);

        // 10. Clamps cleanly at MAX_RATING (4.5)
        ratings.setRating('NearMax', 4.499);
        ratings.setRating('MaxOpp', 4.4);
        const capRes = ratings.applyResult(['NearMax'], ['MaxOpp'], [[6, 0]]);
        assert.equal(capRes.changes[0].to, ratings.MAX_RATING);
      } finally {
        if (origRatingsExists && origRatingsContent !== null) {
          fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, 'utf-8');
        } else if (fs.existsSync(ratings.RATINGS_FILE)) {
          fs.unlinkSync(ratings.RATINGS_FILE);
        }
        ratings.load().players = ratings.loadFromDisk().players;
      }
    });
  });

  describe("tennisRecord location classification", () => {
    const {
      isSanJoseLocation,
      isSanJoseOrNearbyLocation,
      rankLocation
    } = require("../lib/ratingProviders/tennisRecord");

    it("should correctly identify San Jose locations", () => {
      assert.equal(isSanJoseLocation("San Jose, CA"), true);
      assert.equal(isSanJoseLocation("San Jose"), true);
      assert.equal(isSanJoseLocation("Santa Clara, CA"), false);
      assert.equal(isSanJoseLocation("Dallas, TX"), false);
      assert.equal(isSanJoseLocation(""), false);
    });

    it("should correctly identify San Jose and nearby Bay Area locations", () => {
      assert.equal(isSanJoseOrNearbyLocation("San Jose, CA"), true);
      assert.equal(isSanJoseOrNearbyLocation("Santa Clara, CA"), true);
      assert.equal(isSanJoseOrNearbyLocation("Sunnyvale, CA"), true);
      assert.equal(isSanJoseOrNearbyLocation("Fremont, CA"), true);
      assert.equal(isSanJoseOrNearbyLocation("Dallas, TX"), false);
      assert.equal(isSanJoseOrNearbyLocation("Austin, TX"), false);
      assert.equal(isSanJoseOrNearbyLocation("New York, NY"), false);
      assert.equal(isSanJoseOrNearbyLocation(""), false);
    });
  });

  describe("tennisRecord: false handling and superadmin alerts", () => {
    const tennisRecord = require("../lib/ratingProviders/tennisRecord");
    const tennisDesk = require("../lib/ratingProviders/tennisDesk");
    const ratingPacer = require("../lib/ratingProviders/ratingPacer");
    const ratings = require("../lib/ratings");
    const origFetch = tennisRecord.fetchTennisRecordRating;
    const origDeskFetch = tennisDesk.fetchTennisDeskRating;

    function restore() {
      tennisRecord.fetchTennisRecordRating = origFetch;
      tennisDesk.fetchTennisDeskRating = origDeskFetch;
      ratingPacer.resetState();
      ratings.clearAlertsCache();
      ratings.setBotSocket(null);
    }

    it("should set tennisRecord: false and rating to 3.0 and alert superadmin when profile not found", async () => {
      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });

      const sentAlerts = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentAlerts.push({ jid, content });
          return { key: { id: "alert-1" } };
        }
      };
      ratings.setBotSocket(mockSock);

      try {
        const res = await ratings.updateRatingFromFullName("test_player_not_found", "Unknown Person", { sock: mockSock });
        assert.equal(res.rating, 3.0);
        assert.equal(res.tennisRecord, false);
        assert.equal(res.failureReason, "not_found");

        assert.equal(sentAlerts.length >= 1, true, "Superadmin should have received an alert message");
        assert.match(sentAlerts[0].content.text, /Profile not found on (?:TennisRecord\.com|The Tennis Desk \/ TennisRecord)/);
        assert.match(sentAlerts[0].content.text, /Unknown Person/);
        assert.match(sentAlerts[0].content.text, /tennisRecord: false/);
      } finally {
        restore();
      }
    });

    it("should set tennisRecord: false, rating to 3.0 and alert superadmin when not in San Jose or nearby areas", async () => {
      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_in_area",
        details: { locations: ["Dallas, TX", "Austin, TX"] }
      });
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_in_area",
        details: { locations: ["Dallas, TX", "Austin, TX"] }
      });

      const sentAlerts = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentAlerts.push({ jid, content });
          return { key: { id: "alert-2" } };
        }
      };
      ratings.setBotSocket(mockSock);

      try {
        const res = await ratings.updateRatingFromFullName("test_player_tx", "Texas Player", { sock: mockSock });
        assert.equal(res.rating, 3.0);
        assert.equal(res.tennisRecord, false);
        assert.equal(res.failureReason, "not_in_area");

        assert.equal(sentAlerts.length >= 1, true);
        assert.match(sentAlerts[0].content.text, /not within San Jose or nearby areas/);
        assert.match(sentAlerts[0].content.text, /Dallas, TX/);
      } finally {
        restore();
      }
    });

    it("should set tennisRecord: false, rating to 3.0 and alert superadmin when multiple players found in San Jose", async () => {
      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        rating: null,
        profileUrl: null,
        location: "San Jose, CA",
        reason: "multiple_in_san_jose",
        details: {
          sanJoseCount: 2,
          candidates: [
            { pName: "David Lee", location: "San Jose, CA" },
            { pName: "David Lee", location: "San Jose, CA" }
          ]
        }
      });
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: "San Jose, CA",
        reason: "multiple_in_san_jose",
        details: {
          sanJoseCount: 2,
          candidates: [
            { pName: "David Lee", location: "San Jose, CA" },
            { pName: "David Lee", location: "San Jose, CA" }
          ]
        }
      });

      const sentAlerts = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentAlerts.push({ jid, content });
          return { key: { id: "alert-3" } };
        }
      };
      ratings.setBotSocket(mockSock);

      try {
        const res = await ratings.updateRatingFromFullName("test_player_multiple", "David Lee", { sock: mockSock });
        assert.equal(res.rating, 3.0);
        assert.equal(res.tennisRecord, false);
        assert.equal(res.failureReason, "multiple_in_san_jose");

        assert.equal(sentAlerts.length >= 1, true);
        assert.match(sentAlerts[0].content.text, /Multiple players \(2\) with the name "\*David Lee\*" were found in San Jose/);
      } finally {
        restore();
      }
    });

    it("should send alert to the superadmin configured in .env (SUPERADMIN_ACCOUNT)", async () => {
      const origEnvSuperadmin = process.env.SUPERADMIN_ACCOUNT;
      process.env.SUPERADMIN_ACCOUNT = "1234567890@lid";
      ratings.clearAlertsCache();

      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });

      const sentAlerts = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentAlerts.push({ jid, content });
          return { key: { id: "alert-env" } };
        }
      };

      try {
        await ratings.updateRatingFromFullName("test_player_env", "Unknown Player", { sock: mockSock });
        assert.equal(sentAlerts.length, 1);
        assert.equal(sentAlerts[0].jid, "1234567890@lid");
        assert.match(sentAlerts[0].content.text, /Profile not found on (?:TennisRecord\.com|The Tennis Desk \/ TennisRecord)/);
      } finally {
        process.env.SUPERADMIN_ACCOUNT = origEnvSuperadmin;
        restore();
      }
    });

    it("should not try to update rating from tennisrecord.com when tennisRecord is false in refreshPeriodicRatings", async () => {
      const fetchedNames = [];
      tennisDesk.fetchTennisDeskRating = async (name) => {
        fetchedNames.push(name);
        return { success: true, tennisRecord: true, provider: "thetennisdesk", rating: 3.5, profileUrl: "https://thetennisdesk.com/p/1" };
      };
      tennisRecord.fetchTennisRecordRating = async (name) => {
        fetchedNames.push(name);
        return { success: true, tennisRecord: true, rating: 3.5, profileUrl: "https://example.com" };
      };

      const data = ratings.load();
      data.players["mock_false_tr@lid"] = {
        rating: 3.0,
        locallyModified: false,
        tennisRecord: false,
        tennisRecordUrl: null,
        tennisRecordLocation: null,
        lastRefreshedAt: "2020-01-01T00:00:00.000Z"
      };

      try {
        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0 });
        assert.equal(fetchedNames.includes("mock_false_tr@lid"), false, "Should NOT call fetchTennisRecordRating for player with tennisRecord: false");
      } finally {
        delete data.players["mock_false_tr@lid"];
        restore();
      }
    });

    it("should update player rating when includePaused is true in refreshPeriodicRatings", async () => {
      const namesStore = require("../lib/names");
      namesStore.setName("mock_paused_tr@lid", "Paused Player");

      const fetchedNames = [];
      tennisDesk.fetchTennisDeskRating = async () => (
        { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" }
      );
      tennisRecord.fetchTennisRecordRating = async (name) => {
        fetchedNames.push(name);
        return { success: true, tennisRecord: true, rating: 4.0, profileUrl: "https://example.com/paused" };
      };

      const data = ratings.load();
      data.players["mock_paused_tr@lid"] = {
        rating: 3.0,
        locallyModified: false,
        tennisRecord: false,
        tennisRecordUrl: null,
        tennisRecordLocation: null,
        lastRefreshedAt: "2020-01-01T00:00:00.000Z"
      };

      try {
        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0, includePaused: true });
        assert.ok(fetchedNames.includes("Paused Player"), "Should call fetchTennisRecordRating when includePaused: true");
        assert.equal(data.players["mock_paused_tr@lid"].rating, 4.0);
        assert.equal(data.players["mock_paused_tr@lid"].tennisRecord, true);
      } finally {
        delete data.players["mock_paused_tr@lid"];
        restore();
      }
    });

    it("should keep old rating already in file if fetching rating fails during a refresh", async () => {
      const namesStore = require("../lib/names");
      namesStore.setName("mock_refresh_fetch_fail@lid", "Fetch Fail Player");

      tennisDesk.fetchTennisDeskRating = async () => (
        { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" }
      );
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });

      const data = ratings.load();
      data.players["mock_refresh_fetch_fail@lid"] = {
        rating: 4.15,
        locallyModified: false,
        tennisRecord: true,
        tennisRecordUrl: "https://example.com/fetch_fail",
        tennisRecordLocation: "San Jose, CA",
        lastRefreshedAt: "2020-01-01T00:00:00.000Z"
      };

      try {
        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0 });
        const updated = data.players["mock_refresh_fetch_fail@lid"];
        assert.equal(updated.rating, 4.15, "Rating should remain 4.15 (old rating in file) when fetching fails");
        assert.equal(updated.tennisRecord, false, "tennisRecord flag should be false");
      } finally {
        delete data.players["mock_refresh_fetch_fail@lid"];
        restore();
      }
    });

    it("should keep old rating already in file if decoding rating fails during a refresh", async () => {
      const namesStore = require("../lib/names");
      namesStore.setName("mock_refresh_decode_fail@lid", "Decode Fail Player");

      tennisDesk.fetchTennisDeskRating = async () => (
        { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" }
      );
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: true,
        tennisRecord: true,
        rating: null,
        profileUrl: "https://example.com/decode_fail",
        location: "San Jose, CA"
      });

      const data = ratings.load();
      data.players["mock_refresh_decode_fail@lid"] = {
        rating: 3.85,
        locallyModified: false,
        tennisRecord: true,
        tennisRecordUrl: "https://example.com/decode_fail",
        tennisRecordLocation: "San Jose, CA",
        lastRefreshedAt: "2020-01-01T00:00:00.000Z"
      };

      try {
        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0 });
        const updated = data.players["mock_refresh_decode_fail@lid"];
        assert.equal(updated.rating, 3.85, "Rating should remain 3.85 (old rating in file) when decoding rating fails");
        assert.equal(updated.tennisRecord, true);
      } finally {
        delete data.players["mock_refresh_decode_fail@lid"];
        restore();
      }
    });

    it("should not try to query tennisrecord.com on resetRating when tennisRecord is false", async () => {
      let fetchCalled = false;
      tennisDesk.fetchTennisDeskRating = async () => {
        fetchCalled = true;
        return { success: true, tennisRecord: true, provider: "thetennisdesk", rating: 4.0, profileUrl: "https://thetennisdesk.com/p/1" };
      };
      tennisRecord.fetchTennisRecordRating = async () => {
        fetchCalled = true;
        return { success: true, tennisRecord: true, rating: 4.0, profileUrl: "https://example.com" };
      };

      const data = ratings.load();
      data.players["mock_false_reset@lid"] = {
        rating: 3.8,
        locallyModified: true,
        tennisRecord: false,
        tennisRecordUrl: null,
        tennisRecordLocation: null
      };

      try {
        const res = await ratings.resetRating("mock_false_reset@lid");
        assert.equal(fetchCalled, false, "Should NOT call fetchTennisRecordRating on resetRating if tennisRecord: false");
        assert.equal(res.rating, 3.0);
        assert.equal(res.tennisRecord, false);
      } finally {
        delete data.players["mock_false_reset@lid"];
        restore();
      }
    });
  });

  describe("unsetRating", () => {
    const ratings = require("../lib/ratings");
    it("should mark a player as tennisRecord: false, clear URL/location, and set default rating 3.0", () => {
      const data = ratings.load();
      const lid = "test_unset_player@lid";
      data.players[lid] = {
        rating: 4.25,
        locallyModified: true,
        tennisRecord: true,
        tennisRecordUrl: "https://example.com/test",
        tennisRecordLocation: "San Jose, CA"
      };

      const res = ratings.unsetRating(lid);
      assert.ok(res);
      assert.equal(res.rating, 3.0);
      assert.equal(res.tennisRecord, false);
      assert.strictEqual(res.tennisRecordUrl, null);
      assert.strictEqual(res.tennisRecordLocation, null);

      assert.equal(data.players[lid].rating, 3.0);
      assert.equal(data.players[lid].tennisRecord, false);
      assert.strictEqual(data.players[lid].tennisRecordUrl, null);
    });

    it("should accept an explicit rating when unsetting TennisRecord profile", () => {
      const data = ratings.load();
      const lid = "test_unset_explicit@lid";

      const res = ratings.unsetRating(lid, 3.75);
      assert.ok(res);
      assert.equal(res.rating, 3.75);
      assert.equal(res.tennisRecord, false);
      assert.equal(res.locallyModified, true);
      assert.equal(data.players[lid].rating, 3.75);
    });
  });

  describe("loadFromDisk and startup sync regression tests", () => {
    const fs = require("fs");
    const ratings = require("../lib/ratings");
    const namesStore = require("../lib/names");
    const tennisRecord = require("../lib/ratingProviders/tennisRecord");
    const tennisDesk = require("../lib/ratingProviders/tennisDesk");

    it("should preserve player entries whose name field is undefined (standard ratings.json schema)", () => {
      const origFile = fs.readFileSync(ratings.RATINGS_FILE, "utf8");
      try {
        const testPayload = {
          players: {
            "123456789@lid": {
              rating: 4.15,
              locallyModified: true,
              tennisRecord: true,
              tennisRecordUrl: "https://www.tennisrecord.com/adult/profile.aspx?playername=Real%20Player",
              tennisRecordLocation: "San Jose, CA"
            },
            "tenbot": { rating: 3.0 },
            "24104010813588@lid": { rating: 3.0 },
            "placeholder@lid": { rating: 3.0, name: "Player 1" }
          }
        };
        fs.writeFileSync(ratings.RATINGS_FILE, JSON.stringify(testPayload, null, 2), "utf8");

        const loaded = ratings.loadFromDisk();
        assert.ok(loaded.players["123456789@lid"], "Real player entry must NOT be deleted");
        assert.equal(loaded.players["123456789@lid"].rating, 4.15);
        assert.strictEqual(loaded.players["tenbot"], undefined, "tenbot must be filtered out");
        assert.strictEqual(loaded.players["24104010813588@lid"], undefined, "bot LID must be filtered out");
        assert.strictEqual(loaded.players["placeholder@lid"], undefined, "explicit placeholder name must be filtered out");
      } finally {
        fs.writeFileSync(ratings.RATINGS_FILE, origFile, "utf8");
      }
    });

    it("syncRatingsWithNames should never overwrite existing player ratings or alert superadmin for them", async () => {
      const data = ratings.load();
      const existingLid = "existing_player_test@lid";
      data.players[existingLid] = {
        rating: 4.5,
        locallyModified: false,
        tennisRecord: true,
        tennisRecordUrl: "https://example.com/existing",
        tennisRecordLocation: "San Jose, CA"
      };

      namesStore.setName(existingLid, "Existing Player");

      const calledPlayers = [];
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      tennisDesk.fetchTennisDeskRating = async (name) => {
        calledPlayers.push(name);
        return { success: false, tennisRecord: false, provider: "thetennisdesk", rating: null, reason: "not_found" };
      };
      tennisRecord.fetchTennisRecordRating = async (name) => {
        calledPlayers.push(name);
        return { success: false, tennisRecord: false, rating: null, reason: "not_found" };
      };

      const alerts = [];
      ratings.setBotSocket({
        sendMessage: async (jid, content) => {
          alerts.push({ jid, content });
          return { key: { id: "m1" } };
        }
      });

      try {
        await ratings.syncRatingsWithNames();
        assert.equal(data.players[existingLid].rating, 4.5, "Existing rating must remain 4.5");
        assert.equal(calledPlayers.includes("Existing Player"), false, "TennisRecord lookup must NOT be called for existing player");
        assert.equal(alerts.some((a) => a.content?.text?.includes("Existing Player")), false, "No superadmin alert should be sent for existing player");
      } finally {
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        delete data.players[existingLid];
        ratings.setBotSocket(null);
      }
    });

    it("parseProfileRatingDetails should extract Estimated Dynamic Rating and update date, and distinguish NTRP-only profiles", () => {
      const dynamicHtml = `
        <div>Player Profile</div>
        <table>
          <tr>
            <td><span style="font-weight:bold;">3.5 C</span><br><span>12/31/2025</span></td>
          </tr>
          <tr>
            <td style="text-align:left;">Estimated Dynamic Rating</td>
            <td style="text-align:right;">
              <span style="font-weight:bold;">3.4950 </span><br><span class="responsive12">11/5/2026</span>
            </td>
          </tr>
        </table>
      `;
      const parsedDynamic = tennisRecord.parseProfileRatingDetails(dynamicHtml);
      assert.equal(parsedDynamic.rating, 3.5);
      assert.equal(parsedDynamic.dynamicRating, 3.5);
      assert.equal(parsedDynamic.dynamicRatingDate, "2026-11-05");
      assert.equal(parsedDynamic.isDynamicRating, true);

      const ntrpOnlyHtml = `
        <div>Player Profile</div>
        <table>
          <tr>
            <td><span style="font-weight:bold;">4.0 B</span><br><span>12/31/2013</span></td>
          </tr>
          <tr>
            <td style="text-align:left;">Estimated Dynamic Rating</td>
            <td style="text-align:right;">
              ------<br><span class="responsive12">----------</span>
            </td>
          </tr>
        </table>
      `;
      const parsedNtrp = tennisRecord.parseProfileRatingDetails(ntrpOnlyHtml);
      assert.equal(parsedNtrp.rating, 4.0);
      assert.equal(parsedNtrp.dynamicRating, null);
      assert.equal(parsedNtrp.dynamicRatingDate, null);
      assert.equal(parsedNtrp.isDynamicRating, false);
    });

    it("refreshPeriodicRatings should overwrite locallyModified rating only when dynamic rating is both higher AND has a newer update date", async () => {
      const namesStore = require("../lib/names");
      const data = ratings.load();
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origFile = fs.readFileSync(ratings.RATINGS_FILE, "utf8");

      const pHigherNewer = "mock_tr_higher_newer@lid";
      const pHigherOlder = "mock_tr_higher_older@lid";
      const pHigherSameDay = "mock_tr_higher_same@lid";
      const pLowerNewer = "mock_tr_lower_newer@lid";
      const pNtrpOnly = "mock_tr_ntrp_only@lid";

      namesStore.setName(pHigherNewer, "Higher Newer");
      namesStore.setName(pHigherOlder, "Higher Older");
      namesStore.setName(pHigherSameDay, "Higher SameDay");
      namesStore.setName(pLowerNewer, "Lower Newer");
      namesStore.setName(pNtrpOnly, "NTRP Only");

      const mockProfiles = {
        "Higher Newer": { rating: 3.85, dynamicRating: 3.85, dynamicRatingDate: "2026-11-10", isDynamicRating: true },
        "Higher Older": { rating: 3.90, dynamicRating: 3.90, dynamicRatingDate: "2026-11-01", isDynamicRating: true },
        "Higher SameDay": { rating: 3.90, dynamicRating: 3.90, dynamicRatingDate: "2026-11-05", isDynamicRating: true },
        "Lower Newer": { rating: 3.40, dynamicRating: 3.40, dynamicRatingDate: "2026-11-15", isDynamicRating: true },
        "NTRP Only": { rating: 4.00, dynamicRating: null, dynamicRatingDate: null, isDynamicRating: false }
      };

      tennisDesk.fetchTennisDeskRating = async () => (
        { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" }
      );
      tennisRecord.fetchTennisRecordRating = async (name) => ({
        success: true,
        tennisRecord: true,
        ...(mockProfiles[name] || { rating: 3.0, dynamicRating: null, dynamicRatingDate: null, isDynamicRating: false }),
        profileUrl: `https://example.com/${encodeURIComponent(name)}`,
        location: "San Jose, CA"
      });

      const localTs = "2026-11-05T18:00:00.000Z"; // 2026-11-05 10:00 PT
      for (const lid of [pHigherNewer, pHigherOlder, pHigherSameDay, pLowerNewer, pNtrpOnly]) {
        data.players[lid] = {
          rating: 3.60,
          locallyModified: true,
          locallyModifiedAt: localTs,
          tennisRecord: true,
          tennisRecordUrl: "https://example.com/player",
          tennisRecordLocation: "San Jose, CA",
          lastRefreshedAt: "2026-10-01T00:00:00.000Z",
          updatedAt: localTs
        };
      }

      try {
        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0 });

        assert.equal(
          data.players[pHigherNewer].rating,
          3.85,
          "Higher dynamic rating with newer date must overwrite local rating"
        );
        assert.equal(
          data.players[pHigherOlder].rating,
          3.60,
          "Higher dynamic rating with older date must NOT overwrite local rating"
        );
        assert.equal(
          data.players[pHigherSameDay].rating,
          3.60,
          "Higher dynamic rating on the same calendar date must NOT overwrite local rating"
        );
        assert.equal(
          data.players[pLowerNewer].rating,
          3.60,
          "Lower dynamic rating even with newer date must NOT overwrite local rating"
        );
        assert.equal(
          data.players[pNtrpOnly].rating,
          3.60,
          "Higher NTRP-only benchmark rating without dynamic date must NOT overwrite local rating"
        );
      } finally {
        for (const lid of [pHigherNewer, pHigherOlder, pHigherSameDay, pLowerNewer, pNtrpOnly]) {
          delete data.players[lid];
        }
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        fs.writeFileSync(ratings.RATINGS_FILE, origFile, "utf8");
      }
    });

    it("respects per-group tennisRecordEnabled setting across ensureRated, syncRatingsWithNames, refreshPeriodicRatings, updateRatingFromFullName, resetRating, and player commands", async () => {
      const fs = require("node:fs");
      const { GROUPS_FILE } = require("../lib/paths");
      const groupsConfig = require("../lib/groupsConfig");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const tennisRecord = require("../lib/ratingProviders/tennisRecord");
      const tennisDesk = require("../lib/ratingProviders/tennisDesk");
      const ratingPacer = require("../lib/ratingProviders/ratingPacer");
      const { handlePlayerCommand } = require("../lib/commands/player");

      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;

      const disabledGroupJid = "120363000000091111@g.us";
      const enabledGroupJid = "120363000000092222@g.us";
      const onlyDisabledLid = "91111000000001@lid";
      const bothGroupsLid = "92222000000002@lid";
      const unratedDisabledLid = "93333000000003@lid";

      const fetchedNames = [];
      tennisRecord.config.isEnabled = () => true;
      tennisDesk.fetchTennisDeskRating = async (name) => {
        fetchedNames.push(name);
        return {
          success: true,
          tennisRecord: true,
          provider: "thetennisdesk",
          rating: 4.0,
          profileUrl: `https://thetennisdesk.com/p/${encodeURIComponent(name)}`,
          location: "San Jose, CA"
        };
      };
      tennisRecord.fetchTennisRecordRating = async (name) => {
        fetchedNames.push(name);
        return {
          success: true,
          tennisRecord: true,
          rating: 4.0,
          profileUrl: `https://example.com/${encodeURIComponent(name)}`,
          location: "San Jose, CA"
        };
      };

      try {
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, tennisRecordEnabled: true },
          groups: {
            [disabledGroupJid]: { name: "Pickleball Group", sport: "pickleball", tennisRecordEnabled: false },
            [enabledGroupJid]: { name: "Tennis Group", sport: "tennis", tennisRecordEnabled: true }
          }
        });

        namesStore.save({
          [onlyDisabledLid]: {
            name: "Disabled Only Player",
            fullName: "Disabled Only Player",
            groups: { [disabledGroupJid]: {} }
          },
          [bothGroupsLid]: {
            name: "Shared Player",
            fullName: "Shared Player",
            groups: { [disabledGroupJid]: {}, [enabledGroupJid]: {} }
          },
          [unratedDisabledLid]: {
            name: "Vote Disabled Player",
            fullName: "Vote Disabled Player",
            groups: { [disabledGroupJid]: {} }
          }
        });

        const data = ratings.load();
        delete data.players[onlyDisabledLid];
        delete data.players[bothGroupsLid];
        delete data.players[unratedDisabledLid];

        // 1. ensureRated with disabled chatId skips lookup and does NOT pollute ratings.json
        const countDisabled = await ratings.ensureRated(
          [{ name: "Vote Disabled Player", lid: unratedDisabledLid }],
          { chatId: disabledGroupJid }
        );
        assert.equal(countDisabled, 0);
        assert.equal(fetchedNames.includes("Vote Disabled Player"), false);
        assert.equal(data.players[unratedDisabledLid], undefined);

        // 2. syncRatingsWithNames skips disabled-only player, fetches player in enabled group
        await ratings.syncRatingsWithNames();
        assert.equal(fetchedNames.includes("Disabled Only Player"), false);
        assert.equal(fetchedNames.includes("Shared Player"), true);
        assert.equal(data.players[onlyDisabledLid], undefined);
        assert.equal(data.players[bothGroupsLid]?.rating, 4.0);

        // 3. refreshPeriodicRatings skips disabled-only player (even if they had a manual rating), refreshes shared player
        fetchedNames.length = 0;
        data.players[onlyDisabledLid] = {
          rating: 3.5,
          locallyModified: false,
          tennisRecord: true,
          tennisRecordUrl: "https://example.com/disabled-only",
          lastRefreshedAt: "2020-01-01T00:00:00.000Z"
        };
        data.players[bothGroupsLid].lastRefreshedAt = "2020-01-01T00:00:00.000Z";

        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0 });
        assert.equal(fetchedNames.includes("Disabled Only Player"), false);
        assert.equal(fetchedNames.includes("Shared Player"), true);

        const groupSpecificRefresh = await ratings.refreshPeriodicRatings({
          force: true,
          delayMs: 0,
          chatId: disabledGroupJid
        });
        assert.deepEqual(groupSpecificRefresh, { checkedCount: 0, updatedCount: 0 });

        // 4. updateRatingFromFullName & resetRating skip TennisRecord fetch when chatId is disabled
        fetchedNames.length = 0;
        const fullRes = await ratings.updateRatingFromFullName(bothGroupsLid, "Shared Player Updated", {
          chatId: disabledGroupJid
        });
        assert.equal(fullRes.skipped, true);
        assert.equal(fetchedNames.length, 0);

        const resetRes = await ratings.resetRating(onlyDisabledLid, { chatId: disabledGroupJid });
        assert.equal(resetRes.disabledByGroup, true);
        assert.equal(resetRes.rating, ratings.INITIAL_RATING);
        assert.equal(fetchedNames.length, 0);

        // 5. Player commands (!refreshratings, !fullname) in disabled group skip TennisRecord fetches cleanly
        const mockSock = {
          groupMetadata: async () => ({
            id: disabledGroupJid,
            participants: [{ id: "14085551234@s.whatsapp.net", lid: onlyDisabledLid, admin: "admin" }]
          })
        };
        const refreshCmdOut = await handlePlayerCommand(
          mockSock,
          "!refreshratings",
          disabledGroupJid,
          "Disabled Only Player",
          onlyDisabledLid
        );
        assert.match(refreshCmdOut, /TennisRecord rating fetches are disabled for this group/i);

        const fullCmdOut = await handlePlayerCommand(
          mockSock,
          "!fullname New Full Name",
          disabledGroupJid,
          "Disabled Only Player",
          onlyDisabledLid
        );
        assert.match(fullCmdOut, /TennisRecord lookup skipped — disabled for this group/i);
        assert.equal(fetchedNames.length, 0);
      } finally {
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratingPacer.resetState();

        for (const cg of [disabledGroupJid, enabledGroupJid]) {
          const fp = namesStore.getGroupFilePath(cg);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();

        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        const reloadedRatings = ratings.loadFromDisk();
        ratings.load().players = reloadedRatings.players;

        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });

    it("respects per-group defaultRating across getRating, getRatingMap, resetRating, unsetRating, applyResult, ensureRated, lookup fallbacks, matchups, and commands", async () => {
      const fs = require("node:fs");
      const { GROUPS_FILE } = require("../lib/paths");
      const groupsConfig = require("../lib/groupsConfig");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const matchups = require("../lib/matchups");
      const tennisRecord = require("../lib/ratingProviders/tennisRecord");
      const tennisDesk = require("../lib/ratingProviders/tennisDesk");
      const ratingPacer = require("../lib/ratingProviders/ratingPacer");
      const { handlePlayerCommand } = require("../lib/commands/player");

      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;

      const group350Jid = "120363000000093501@g.us";
      const group400Jid = "120363000000094001@g.us";
      const groupTrFallbackJid = "120363000000093751@g.us";

      const playerA = "94001000000001@lid";
      const playerB = "94001000000002@lid";
      const playerC = "94001000000003@lid";
      const playerD = "94001000000004@lid";
      const playerTrFail = "94001000000005@lid";

      tennisRecord.config.isEnabled = () => true;
      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "not_found"
      });

      try {
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, tennisRecordEnabled: true, defaultRating: 3.25 },
          groups: {
            [group350Jid]: { name: "Group 3.5", tennisRecordEnabled: false, defaultRating: 3.5 },
            [group400Jid]: { name: "Group 4.0", tennisRecordEnabled: false, defaultRating: 4.0 },
            [groupTrFallbackJid]: { name: "Group 3.75 TR", tennisRecordEnabled: true, defaultRating: 3.75 }
          }
        });

        namesStore.save({
          [playerA]: { name: "DR Player A", fullName: "DR Player A", groups: { [group350Jid]: {} } },
          [playerB]: { name: "DR Player B", fullName: "DR Player B", groups: { [group350Jid]: {} } },
          [playerC]: { name: "DR Player C", fullName: "DR Player C", groups: { [group400Jid]: {} } },
          [playerD]: { name: "DR Player D", fullName: "DR Player D", groups: { [group400Jid]: {} } },
          [playerTrFail]: { name: "DR Fallback", fullName: "DR Fallback", groups: { [groupTrFallbackJid]: {} } }
        });

        const data = ratings.load();
        for (const id of [playerA, playerB, playerC, playerD, playerTrFail]) {
          delete data.players[id];
        }

        // 1. Unrated players resolve group defaultRating via getDefaultRating, getRating, getRatingMap
        assert.equal(ratings.getDefaultRating(null, null), 3.25);
        assert.equal(ratings.getDefaultRating(null, group350Jid), 3.5);
        assert.equal(ratings.getDefaultRating(null, group400Jid), 4.0);
        assert.equal(ratings.getDefaultRating(playerA, null), 3.5);
        assert.equal(ratings.getRating("DR Player A", null, group350Jid), 3.5);
        assert.equal(ratings.getRating("DR Player C", null, group400Jid), 4.0);

        const rMap = ratings.getRatingMap(["DR Player A", "DR Player C"], group400Jid);
        assert.equal(rMap.get("DR Player C"), 4.0);
        // Explicit chatId overrides unrated fallback cleanly
        assert.equal(rMap.get("DR Player A"), 4.0);

        // 2. Matchups pass chatId into getRatingMap for unrated players
        const draw = matchups.generateMatchups(
          [
            { id: playerA, name: "DR Player A" },
            { id: playerB, name: "DR Player B" },
            { id: "94001000000099@lid", name: "Rated Pro" },
            { id: "94001000000098@lid", name: "DR Extra" }
          ],
          { chatId: group400Jid }
        );
        assert.equal(draw.type, "doubles");

        // 3. resetRating & unsetRating use the group's defaultRating when not explicitly overridden
        const unsetRes = ratings.unsetRating(playerA, null, { chatId: group350Jid });
        assert.equal(unsetRes.rating, 3.5);
        assert.equal(data.players[playerA].rating, 3.5);

        ratings.setRating(playerA, 4.2, { jid: playerA });
        const resetRes = await ratings.resetRating(playerA, { chatId: group350Jid });
        assert.equal(resetRes.rating, 3.5);
        assert.equal(data.players[playerA].rating, 3.5);

        // 4. applyResult uses group defaultRating as baseline for unrated players
        const applyRes = ratings.applyResult(["DR Player C"], ["DR Player D"], [[6, 4]], group400Jid);
        assert.equal(applyRes.changes[0].from, 4.0);
        assert.equal(applyRes.changes[1].from, 4.0);
        assert.ok(applyRes.changes[0].to > 4.0);
        assert.ok(applyRes.changes[1].to < 4.0);

        // 5. TennisRecord failure in ensureRated falls back to group's defaultRating (3.75) and alerts with 3.75
        const sentAlerts = [];
        const mockSock = {
          groupMetadata: async () => ({
            id: group350Jid,
            participants: [{ id: "14085559999@s.whatsapp.net", lid: playerB, admin: "admin" }]
          }),
          sendMessage: async (jid, content) => {
            sentAlerts.push({ jid, content });
            return { key: { id: "alert-dr" } };
          }
        };
        const origSuper = process.env.SUPERADMIN_ACCOUNT;
        process.env.SUPERADMIN_ACCOUNT = "1234567890@lid";
        ratings.clearAlertsCache();
        ratings.setBotSocket(mockSock);

        try {
          await ratings.ensureRated([{ name: "DR Fallback", lid: playerTrFail }], { chatId: groupTrFallbackJid });
          assert.equal(data.players[playerTrFail].rating, 3.75);
          assert.ok(sentAlerts.length >= 1);
          assert.match(sentAlerts[0].content.text, /3\.75/);
        } finally {
          if (origSuper !== undefined) process.env.SUPERADMIN_ACCOUNT = origSuper;
          else delete process.env.SUPERADMIN_ACCOUNT;
          ratings.setBotSocket(null);
          ratings.clearAlertsCache();
        }

        // 6. get_ratings tool & !unsetrating / !resetrating commands respect the group's defaultRating
        const { executePlayerTool } = require("../lib/commands/player");
        const getRatingsOut = await executePlayerTool(mockSock, "get_ratings", { player: "DR Player B" }, playerB, "DR Player B", group350Jid);
        assert.match(getRatingsOut, /default starting rating is 3\.50/);

        delete data.players[playerB];
        const unsetCmdOut = await handlePlayerCommand(mockSock, "!unsetrating", group350Jid, "DR Player B", playerB);
        assert.match(unsetCmdOut, /3\.50/);
        assert.equal(data.players[playerB].rating, 3.5);

        const resetCmdOut = await handlePlayerCommand(mockSock, "!resetrating", group350Jid, "DR Player B", playerB);
        assert.match(resetCmdOut, /3\.50/);
      } finally {
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratingPacer.resetState();

        for (const cg of [group350Jid, group400Jid, groupTrFallbackJid]) {
          const fp = namesStore.getGroupFilePath(cg);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();

        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        const reloadedRatings = ratings.loadFromDisk();
        ratings.load().players = reloadedRatings.players;

        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });
  });

  describe("TennisRecord browser verification PoW & transient error protection", () => {
    const http = require("node:http");
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const tennisRecord = require("../lib/ratingProviders/tennisRecord");
    const tennisDesk = require("../lib/ratingProviders/tennisDesk");
    const ratingPacer = require("../lib/ratingProviders/ratingPacer");
    const ratings = require("../lib/ratings");
    const namesStore = require("../lib/names");
    const { TENNIS_RECORD_FILE } = require("../lib/paths");

    it("solvePoWChallenge finds a valid counter matching TennisRecord SHA-256 difficulty", () => {
      const token = "a".repeat(64);
      const counter = tennisRecord.solvePoWChallenge(token);
      assert.equal(typeof counter, "number");
      const digest = crypto.createHash("sha256").update(`${token}:${counter}`).digest();
      assert.equal(digest[0], 0);
      assert.equal(digest[1] & 0xF0, 0);
      assert.equal(tennisRecord.isBrowserVerificationPage("<!DOCTYPE html><html><head><title>Browser Verification</title></head><script src='/javascript/browser-protection.js'></script></html>"), true);
      assert.equal(tennisRecord.isBrowserVerificationPage("<div>Player Profile</div>"), false);
    });

    it("automatically solves Browser Verification PoW challenge, caches cookie, and fetches profile rating", async () => {
      const challengeToken = "testtoken_" + "b".repeat(54);
      let challengeRequests = 0;
      let verifyRequests = 0;
      let challengeHTMLServed = 0;

      const server = http.createServer((req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        const cookies = req.headers.cookie || "";
        const isVerified = cookies.includes("BrowserVerified=ok123");

        if (url.pathname === "/BrowserChallenge.ashx" && url.searchParams.get("action") === "challenge") {
          challengeRequests++;
          res.writeHead(200, { "Content-Type": "application/json" });
          return res.end(JSON.stringify({ token: challengeToken }));
        }

        if (url.pathname === "/BrowserChallenge.ashx" && url.searchParams.get("action") === "verify") {
          let body = "";
          req.on("data", (c) => { body += c; });
          req.on("end", () => {
            verifyRequests++;
            const parsed = JSON.parse(body || "{}");
            const digest = crypto.createHash("sha256").update(`${parsed.token}:${parsed.counter}`).digest();
            const valid = parsed.token === challengeToken && digest[0] === 0 && (digest[1] & 0xF0) === 0;
            res.writeHead(200, {
              "Content-Type": "application/json",
              ...(valid ? { "Set-Cookie": "BrowserVerified=ok123; Path=/; HttpOnly" } : {})
            });
            res.end(JSON.stringify({ verified: valid }));
          });
          return;
        }

        if (!isVerified) {
          challengeHTMLServed++;
          res.writeHead(200, { "Content-Type": "text/html" });
          return res.end(
            "<!DOCTYPE html><html><head><title>Browser Verification</title></head>" +
            "<body><h2>Checking your browser...</h2><p id='securityStatus'>Please wait.</p>" +
            "<script src='/javascript/browser-protection.js'></script></body></html>"
          );
        }

        if (url.pathname === "/adult/search.aspx") {
          res.writeHead(200, { "Content-Type": "text/html" });
          return res.end(`
            <input name="firstname" /><input name="lastname" />
            <table>
              <tr>
                <td><a href="/adult/profile.aspx?playername=Chandra%20Cheruku">Chandra Cheruku</a></td>
                <td>San Jose, CA</td>
                <td>M</td>
                <td>3.0 C</td>
              </tr>
            </table>
          `);
        }

        if (url.pathname === "/adult/profile.aspx") {
          res.writeHead(200, { "Content-Type": "text/html" });
          return res.end(`
            <div>Player Profile</div>
            <table>
              <tr><td>Location</td><td>San Jose, CA</td></tr>
              <tr>
                <td>Estimated Dynamic Rating</td>
                <td><span style="font-weight:bold;">3.3800 </span><br><span>12/01/2026</span></td>
              </tr>
            </table>
          `);
        }

        res.writeHead(404);
        res.end("Not found");
      });

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      const origConfigExists = fs.existsSync(TENNIS_RECORD_FILE);
      const origConfigContent = origConfigExists ? fs.readFileSync(TENNIS_RECORD_FILE, "utf8") : null;

      try {
        tennisRecord.clearBrowserCookies();
        tennisRecord.updateConfig({ url: `http://127.0.0.1:${port}`, enabled: true });

        const res1 = await tennisRecord.fetchTennisRecordRating("Chandra Cheruku");
        assert.equal(res1.success, true);
        assert.equal(res1.tennisRecord, true);
        assert.equal(res1.rating, 3.38);
        assert.equal(res1.dynamicRatingDate, "2026-12-01");
        assert.equal(res1.location, "San Jose, CA");
        assert.equal(challengeRequests, 1);
        assert.equal(verifyRequests, 1);
        assert.equal(challengeHTMLServed, 1);

        // Second request reuses cached BrowserVerified cookie without re-solving challenge
        const res2 = await tennisRecord.fetchTennisRecordRating("Chandra Cheruku");
        assert.equal(res2.success, true);
        assert.equal(res2.rating, 3.38);
        assert.equal(challengeRequests, 1, "Cookie should be cached across requests");
        assert.equal(verifyRequests, 1);
      } finally {
        tennisRecord.clearBrowserCookies();
        ratingPacer.resetState();
        await new Promise((resolve) => server.close(resolve));
        if (origConfigExists) fs.writeFileSync(TENNIS_RECORD_FILE, origConfigContent, "utf8");
        else if (fs.existsSync(TENNIS_RECORD_FILE)) fs.unlinkSync(TENNIS_RECORD_FILE);
        tennisRecord.reloadConfig();
      }
    });

    it("classifies persistent verification block or HTTP 503 as transient instead of not_found", async () => {
      const server = http.createServer((req, res) => {
        const url = new URL(req.url, "http://127.0.0.1");
        if (url.pathname === "/adult/search.aspx") {
          res.writeHead(200, { "Content-Type": "text/html" });
          return res.end(`
            <input name="firstname" />
            <table><tr>
              <td><a href="/adult/profile.aspx?playername=Test%20Player">Test Player</a></td>
              <td>San Jose, CA</td><td>M</td><td>3.5 C</td>
            </tr></table>
          `);
        }
        if (url.pathname === "/adult/profile.aspx") {
          res.writeHead(503, { "Content-Type": "text/html" });
          return res.end("Service Unavailable");
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = server.address().port;
      const origConfigExists = fs.existsSync(TENNIS_RECORD_FILE);
      const origConfigContent = origConfigExists ? fs.readFileSync(TENNIS_RECORD_FILE, "utf8") : null;

      try {
        tennisRecord.clearBrowserCookies();
        tennisRecord.updateConfig({ url: `http://127.0.0.1:${port}`, enabled: true });
        const res = await tennisRecord.fetchTennisRecordRating("Test Player");
        assert.equal(res.success, false);
        assert.equal(res.transient, true);
        assert.equal(res.reason, "fetch_error");
      } finally {
        tennisRecord.clearBrowserCookies();
        ratingPacer.resetState();
        await new Promise((resolve) => server.close(resolve));
        if (origConfigExists) fs.writeFileSync(TENNIS_RECORD_FILE, origConfigContent, "utf8");
        else if (fs.existsSync(TENNIS_RECORD_FILE)) fs.unlinkSync(TENNIS_RECORD_FILE);
        tennisRecord.reloadConfig();
      }
    });

    it("does NOT set tennisRecord: false, reset rating to default, or send false alerts on transient lookup errors", async () => {
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf8") : null;

      const existingLid = "98765432101234@lid";
      const newLid = "98765432101235@lid";
      const sentAlerts = [];
      const mockSock = {
        sendMessage: async (jid, content) => {
          sentAlerts.push({ jid, content });
          return { key: { id: "alert-transient" } };
        }
      };

      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "rate_limited"
      });
      tennisRecord.fetchTennisRecordRating = async () => ({
        success: false,
        tennisRecord: false,
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: "browser_verification"
      });
      ratings.clearAlertsCache();
      ratings.setBotSocket(mockSock);

      try {
        namesStore.setName(existingLid, "Transient Existing");
        namesStore.setFullName(existingLid, "Transient Existing");
        namesStore.setName(newLid, "Transient New");

        const data = ratings.load();
        data.players[existingLid] = {
          rating: 4.10,
          locallyModified: false,
          tennisRecord: true,
          tennisRecordUrl: "https://www.tennisrecord.com/adult/profile.aspx?playername=Transient%20Existing",
          tennisRecordLocation: "San Jose, CA",
          lastRefreshedAt: "2020-01-01T00:00:00.000Z",
          updatedAt: "2020-01-01T00:00:00.000Z"
        };
        delete data.players[newLid];

        // 1. refreshPeriodicRatings preserves rating, tennisRecord: true, and does not send alert
        await ratings.refreshPeriodicRatings({ force: true, delayMs: 0 });
        assert.equal(data.players[existingLid].rating, 4.10);
        assert.equal(data.players[existingLid].tennisRecord, true);

        // 2. updateRatingFromFullName preserves existing rating & URL on transient error
        const fullRes = await ratings.updateRatingFromFullName(existingLid, "Transient Existing", { sock: mockSock });
        assert.equal(fullRes.transient, true);
        assert.equal(fullRes.rating, 4.10);
        assert.equal(data.players[existingLid].rating, 4.10);
        assert.equal(data.players[existingLid].tennisRecord, true);
        assert.ok(data.players[existingLid].tennisRecordUrl);

        // 3. resetRating preserves existing rating & tennisRecord: true on transient error
        const resetRes = await ratings.resetRating(existingLid, { sock: mockSock });
        assert.equal(resetRes.transient, true);
        assert.equal(resetRes.rating, 4.10);
        assert.equal(data.players[existingLid].rating, 4.10);
        assert.equal(data.players[existingLid].tennisRecord, true);

        // 4. ensureRated on new player sets tennisRecord: true & lastRefreshedAt: null for retry, with no false alert
        await ratings.ensureRated([{ name: "Transient New", lid: newLid }]);
        assert.equal(data.players[newLid].tennisRecord, true);
        assert.equal(data.players[newLid].lastRefreshedAt, null);
        assert.equal(sentAlerts.length, 0, "Should NOT send false 'Profile not found' superadmin alerts on transient error");
      } finally {
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        ratingPacer.resetState();
        ratings.clearAlertsCache();
        ratings.setBotSocket(null);
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        const reloadedRatings = ratings.loadFromDisk();
        ratings.load().players = reloadedRatings.players;
      }
    });
  });

  describe("!refreshratings --group support", () => {
    const fs = require("node:fs");
    const { GROUPS_FILE } = require("../lib/paths");
    const groupsConfig = require("../lib/groupsConfig");
    const namesStore = require("../lib/names");
    const ratings = require("../lib/ratings");
    const tennisRecord = require("../lib/ratingProviders/tennisRecord");
    const tennisDesk = require("../lib/ratingProviders/tennisDesk");
    const ratingPacer = require("../lib/ratingProviders/ratingPacer");
    const { handlePlayerCommand } = require("../lib/commands/player");
    const { getGroupMetadataCache } = require("../lib/commands/groupCommands");

    it("supports --group and --all --group from DM, enforces target group admin, and scopes refresh to group members", async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;

      const groupA = "120363000000081111@g.us";
      const groupB = "120363000000082222@g.us";
      const disabledGroup = "120363000000083333@g.us";
      const adminALid = "81111000000001@lid";
      const superLid = "89999000000000@lid";
      const playerALid = "81111000000002@lid";
      const playerBLid = "82222000000001@lid";
      const playerBPausedLid = "82222000000002@lid";

      const metaCache = getGroupMetadataCache();
      const origMetaA = metaCache.get(groupA);
      const origMetaB = metaCache.get(groupB);
      const origMetaDis = metaCache.get(disabledGroup);

      const fetched = [];
      tennisRecord.config.isEnabled = () => true;
      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        reason: "not_found"
      });
      tennisRecord.fetchTennisRecordRating = async (name) => {
        fetched.push(name);
        return {
          success: true,
          tennisRecord: true,
          rating: 4.15,
          profileUrl: `https://example.com/${encodeURIComponent(name)}`,
          location: "San Jose, CA"
        };
      };
      groupsConfig.isSuperAdmin = (jid) => jid === superLid;

      const sock = {
        groupFetchAllParticipating: async () => ({
          [groupA]: {
            id: groupA,
            subject: "Morning Group A",
            participants: [
              { id: "14085550001@s.whatsapp.net", lid: adminALid, admin: "admin" },
              { id: "14085550002@s.whatsapp.net", lid: playerALid, admin: null }
            ]
          },
          [groupB]: {
            id: groupB,
            subject: "Evening Group B",
            participants: [
              { id: "14085550003@s.whatsapp.net", lid: playerBLid, admin: null },
              { id: "14085550004@s.whatsapp.net", lid: playerBPausedLid, admin: null }
            ]
          },
          [disabledGroup]: {
            id: disabledGroup,
            subject: "Casual Disabled Group",
            participants: [
              { id: "14085550001@s.whatsapp.net", lid: adminALid, admin: "admin" }
            ]
          }
        }),
        groupMetadata: async (gid) => {
          const all = await sock.groupFetchAllParticipating();
          return all[gid];
        }
      };

      try {
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, tennisRecordEnabled: true },
          groups: {
            [groupA]: { name: "Morning Group A", tennisRecordEnabled: true, ratingProvider: "tennisrecord" },
            [groupB]: { name: "Evening Group B", tennisRecordEnabled: true, ratingProvider: "tennisrecord" },
            [disabledGroup]: { name: "Casual Disabled Group", tennisRecordEnabled: false }
          }
        });

        namesStore.save({
          [adminALid]: { name: "Admin A", fullName: "Admin A", groups: { [groupA]: {}, [disabledGroup]: {} } },
          [playerALid]: { name: "Alice Group A", fullName: "Alice Group A", groups: { [groupA]: {} } },
          [playerBLid]: { name: "Bob Group B", fullName: "Bob Group B", groups: { [groupB]: {} } },
          [playerBPausedLid]: { name: "Paused Group B", fullName: "Paused Group B", groups: { [groupB]: {} } }
        });

        const data = ratings.load();
        data.players = {
          [playerALid]: { rating: 3.5, locallyModified: false, tennisRecord: true, lastRefreshedAt: "2020-01-01T00:00:00.000Z" },
          [playerBLid]: { rating: 3.5, locallyModified: false, tennisRecord: true, lastRefreshedAt: "2020-01-01T00:00:00.000Z" },
          [playerBPausedLid]: { rating: 3.5, locallyModified: false, tennisRecord: false, lastRefreshedAt: "2020-01-01T00:00:00.000Z" }
        };

        // 1. DM with --group="Morning Group A" refreshes only Group A members
        const dmGroupARes = await handlePlayerCommand(
          sock,
          '!refreshratings --group="Morning Group A"',
          adminALid,
          "Admin A",
          adminALid
        );
        assert.match(dmGroupARes, /Checked 1 player\(s\) in \*Morning Group A\* on TennisRecord\.com: updated 1 rating\(s\)/);
        assert.deepEqual(fetched, ["Alice Group A"]);
        assert.equal(data.players[playerALid].rating, 4.15);
        assert.equal(data.players[playerBLid].rating, 3.5);

        // 2. Group A admin (not superadmin) cannot target Group B via --group
        fetched.length = 0;
        const unauthorizedRes = await handlePlayerCommand(
          sock,
          '!refreshratings --group="Evening Group B"',
          adminALid,
          "Admin A",
          adminALid
        );
        assert.match(unauthorizedRes, /Only group admins or the bot superadmin can use !refreshratings for "Evening Group B"/);
        assert.equal(fetched.length, 0);

        // 3. Superadmin can run !refreshratings --all --group="Evening Group B" to refresh + unpause only Group B
        const dmGroupBAllRes = await handlePlayerCommand(
          sock,
          '!refreshratings --all --group="Evening Group B"',
          superLid,
          "SuperAdmin",
          superLid
        );
        assert.match(dmGroupBAllRes, /Checked 2 player\(s\) in \*Evening Group B\* on TennisRecord\.com: updated 2 rating\(s\)/);
        assert.deepEqual(fetched.sort(), ["Bob Group B", "Paused Group B"]);
        assert.equal(data.players[playerBLid].rating, 4.15);
        assert.equal(data.players[playerBPausedLid].rating, 4.15);
        assert.equal(data.players[playerBPausedLid].tennisRecord, true);

        // 4. Using --group inside a group chat is rejected cleanly
        const inGroupFlagRes = await handlePlayerCommand(
          sock,
          '!refreshratings --group="Evening Group B"',
          groupA,
          "Admin A",
          adminALid
        );
        assert.match(inGroupFlagRes, /--group option can only be used when sending commands in a direct message/i);

        // 5. Targeting a group with TennisRecord disabled informs cleanly
        const disabledGroupRes = await handlePlayerCommand(
          sock,
          '!refreshratings --group="Casual Disabled Group"',
          adminALid,
          "Admin A",
          adminALid
        );
        assert.match(disabledGroupRes, /TennisRecord rating fetches are disabled for \*Casual Disabled Group\*/);

        // 6. Without --all, paused players in target group are reported with a helpful --all hint
        data.players[playerBLid].tennisRecord = false;
        data.players[playerBPausedLid].tennisRecord = false;
        const pausedOnlyRes = await handlePlayerCommand(
          sock,
          '!refreshratings --group="Evening Group B"',
          superLid,
          "SuperAdmin",
          superLid
        );
        assert.match(pausedOnlyRes, /Checked 0 player\(s\) in \*Evening Group B\* on TennisRecord\.com: updated 0 rating\(s\)/);
        assert.match(pausedOnlyRes, /2 paused player\(s\) \(`tennisRecord: false`\) were skipped/);
        assert.match(pausedOnlyRes, /!refreshratings --all --group="Evening Group B"/);
      } finally {
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratingPacer.resetState();
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        if (origMetaA) metaCache.set(groupA, origMetaA); else metaCache.delete(groupA);
        if (origMetaB) metaCache.set(groupB, origMetaB); else metaCache.delete(groupB);
        if (origMetaDis) metaCache.set(disabledGroup, origMetaDis); else metaCache.delete(disabledGroup);

        for (const cg of [groupA, groupB, disabledGroup]) {
          const fp = namesStore.getGroupFilePath(cg);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();

        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        const reloadedRatings = ratings.loadFromDisk();
        ratings.load().players = reloadedRatings.players;

        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });
  });

  describe("unmigrated PN ratings & !ratings group resolution", () => {
    it("syncRatingsWithNames preserves unmigrated @s.whatsapp.net ratings when names.json has pn: null", async () => {
      const fs = require("node:fs");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origFetch = require("../lib/ratingProviders/tennisRecord").fetchTennisRecordRating;
      const tennisDesk = require("../lib/ratingProviders/tennisDesk");
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      tennisDesk.fetchTennisDeskRating = async () => ({
        success: false,
        tennisRecord: false,
        provider: "thetennisdesk",
        reason: "not_found"
      });
      require("../lib/ratingProviders/tennisRecord").fetchTennisRecordRating = async () => ({
        success: true,
        tennisRecord: true,
        rating: 3.5,
        profileUrl: "https://www.tennisrecord.com/adult/profile.aspx?playername=Test",
        location: "San Jose, CA"
      });

      try {
        namesStore.save({
          "777000111@lid": { name: "Unmapped Person", fullName: "Unmapped Person", pn: null, aliases: [] }
        });
        const data = ratings.load();
        data.players = {
          "14085557777@s.whatsapp.net": {
            rating: 3.88,
            locallyModified: false,
            tennisRecord: true
          },
          "777000111@lid": {
            rating: 3.5,
            locallyModified: false,
            tennisRecord: true
          }
        };
        ratings.save();

        await ratings.syncRatingsWithNames();
        assert.equal(ratings.load().players["14085557777@s.whatsapp.net"]?.rating, 3.88);
      } finally {
        require("../lib/ratingProviders/tennisRecord").fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
      }
    });

    it("formatRatings matches group members via namesStore canonical LID or PN mapping", () => {
      const fs = require("node:fs");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const { formatRatings } = require("../lib/commands/player/ratings");
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const groupJid = "120363000000099111@g.us";

      try {
        namesStore.save({
          "888000111@lid": { name: "PN Group Player", fullName: "PN Group Player", pn: "14085558888@s.whatsapp.net", aliases: [] }
        });
        namesStore.setGroupMembers(groupJid, [
          { id: "14085558888@s.whatsapp.net", name: "PN Group Player" }
        ]);
        ratings.load().players = {
          "888000111@lid": {
            rating: 3.92,
            locallyModified: false,
            tennisRecord: true
          }
        };

        const out = formatRatings(groupJid);
        assert.match(out, /PN Group Player — 3\.92/);
      } finally {
        if (namesStore.getAllGroupMemberships) namesStore.getAllGroupMemberships().delete(groupJid);
        const fp = namesStore.getGroupFilePath(groupJid);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
      }
    });

    it("getAllRatings, formatRatings, and handleGetRatings respect displayNameStyle=fullname with WhatsApp fallback", () => {
      const fs = require("node:fs");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const groupsConfig = require("../lib/groupsConfig");
      const { formatRatings, handleGetRatings } = require("../lib/commands/player/ratings");
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origGetDisplayNameStyle = groupsConfig.getDisplayNameStyle;
      const groupJid = "120363000000099222@g.us";
      let currentStyle = "fullname";

      try {
        groupsConfig.getDisplayNameStyle = (id) => (id === groupJid ? currentStyle : "whatsapp");
        namesStore.save({
          "111000222@lid": { name: "AliceWA", fullName: "Alice Anderson", pn: "14085550111@s.whatsapp.net", aliases: ["Ali"] },
          "222000333@lid": { name: "BobWA", fullName: null, pn: "14085550222@s.whatsapp.net", aliases: [] }
        });
        namesStore.setGroupMembers(groupJid, [
          { lid: "111000222@lid", id: "14085550111@s.whatsapp.net", name: "AliceWA" },
          { lid: "222000333@lid", id: "14085550222@s.whatsapp.net", name: "BobWA" }
        ]);
        ratings.load().players = {
          "111000222@lid": { rating: 3.90, locallyModified: false, tennisRecord: true },
          "222000333@lid": { rating: 3.45, locallyModified: false, tennisRecord: true }
        };

        const allFull = ratings.getAllRatings(groupJid);
        assert.deepEqual(allFull.map((p) => p.name), ["Alice Anderson", "BobWA"]);

        const listFull = formatRatings(groupJid);
        assert.match(listFull, /1\. Alice Anderson — 3\.90/);
        assert.match(listFull, /2\. BobWA — 3\.45/);

        const singleFull = handleGetRatings({ player: "Ali", chatId: groupJid });
        assert.match(singleFull, /Alice Anderson: 3\.90/);

        currentStyle = "whatsapp";
        const allWa = ratings.getAllRatings(groupJid);
        assert.deepEqual(allWa.map((p) => p.name), ["AliceWA", "BobWA"]);

        const listWa = formatRatings(groupJid);
        assert.match(listWa, /1\. AliceWA — 3\.90/);

        const singleWa = handleGetRatings({ player: "Ali", chatId: groupJid });
        assert.match(singleWa, /AliceWA: 3\.90/);
      } finally {
        groupsConfig.getDisplayNameStyle = origGetDisplayNameStyle;
        if (namesStore.getAllGroupMemberships) namesStore.getAllGroupMemberships().delete(groupJid);
        const fp = namesStore.getGroupFilePath(groupJid);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
      }
    });
  });

  describe("group-scoped named rating entries and !maplid migration with TennisRecord snap", () => {
    it("isolates same-named unmapped players by group in ratings.json, getAllRatings, and formatRatings", () => {
      const fs = require("node:fs");
      const { GROUPS_FILE } = require("../lib/paths");
      const groupsConfig = require("../lib/groupsConfig");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const { formatRatings } = require("../lib/commands/player/ratings");

      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;

      const groupA = "120363000000071111@g.us";
      const groupB = "120363000000072222@g.us";
      const otherGroupMemberLid = "71111000000099@lid";

      try {
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, tennisRecordEnabled: false },
          groups: {
            [groupA]: { name: "Group Alpha" },
            [groupB]: { name: "Group Beta" }
          }
        });
        namesStore.save({
          [otherGroupMemberLid]: { name: "Member B", fullName: "Member B", groups: { [groupB]: {} } }
        });
        namesStore.setGroupMembers(groupA, []);
        namesStore.setGroupMembers(groupB, [{ lid: otherGroupMemberLid, name: "Member B" }]);
        ratings.load().players = {};

        // Report scores for unmapped "Alex" in Group A and another unmapped "Alex" in Group B
        ratings.applyResult(["Alex"], ["Carl"], [[6, 4]], groupA);
        ratings.applyResult(["Dan"], ["Alex"], [[6, 4]], groupB);

        const players = ratings.load().players;
        assert.ok(players["alex"], "First unmapped Alex should use base key 'alex'");
        assert.deepEqual(players["alex"].groups, [groupA]);
        assert.equal(players["alex"].name, "Alex");
        assert.equal(players["alex"].rating, 3.02);

        const scopedKeyB = "alex::120363000000072222";
        assert.ok(players[scopedKeyB], "Second group's unmapped Alex must get a group-scoped key");
        assert.deepEqual(players[scopedKeyB].groups, [groupB]);
        assert.equal(players[scopedKeyB].name, "Alex");
        assert.equal(players[scopedKeyB].rating, 2.98);

        // Per-group findPlayer & getRating resolve strictly to each group's Alex
        assert.equal(ratings.findPlayer("Alex", null, null, groupA)?.key, "alex");
        assert.equal(ratings.getRating("Alex", null, groupA), 3.02);
        assert.equal(ratings.findPlayer("Alex", null, null, groupB)?.key, scopedKeyB);
        assert.equal(ratings.getRating("Alex", null, groupB), 2.98);

        // getAllRatings & formatRatings isolate Group A vs Group B entries (including unmapped entries not in WhatsApp roster)
        const listA = formatRatings(groupA);
        assert.match(listA, /Alex — 3\.02/);
        assert.doesNotMatch(listA, /Alex — 2\.98/);

        const listB = formatRatings(groupB);
        assert.match(listB, /Alex — 2\.98/);
        assert.doesNotMatch(listB, /Alex — 3\.02/);
      } finally {
        for (const cg of [groupA, groupB]) {
          if (namesStore.getAllGroupMemberships) namesStore.getAllGroupMemberships().delete(cg);
          const fp = namesStore.getGroupFilePath(cg);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });

    it("migrates matching group-scoped named entry and scores on !maplid, snapping to TennisRecord when found and preserving rating otherwise", async () => {
      const fs = require("node:fs");
      const { GROUPS_FILE } = require("../lib/paths");
      const groupsConfig = require("../lib/groupsConfig");
      const namesStore = require("../lib/names");
      const ratings = require("../lib/ratings");
      const stats = require("../lib/stats");
      const tennisRecord = require("../lib/ratingProviders/tennisRecord");
      const tennisDesk = require("../lib/ratingProviders/tennisDesk");
      const ratingPacer = require("../lib/ratingProviders/ratingPacer");
      const { handlePlayerCommand } = require("../lib/commands/player");
      const { getGroupMetadataCache } = require("../lib/commands/groupCommands");

      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origFetch = tennisRecord.fetchTennisRecordRating;
      const origDeskFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;
      const origIsSuperAdmin = groupsConfig.isSuperAdmin;
      const metaCache = getGroupMetadataCache();

      const groupA = "120363000000073333@g.us";
      const groupB = "120363000000074444@g.us";
      const origMetaA = metaCache.get(groupA);
      const origMetaB = metaCache.get(groupB);
      const scoresFileA = stats.getScoresFilePath(groupA);
      const scoresFileB = stats.getScoresFilePath(groupB);
      const origScoresA = fs.existsSync(scoresFileA) ? fs.readFileSync(scoresFileA, "utf-8") : null;
      const origScoresB = fs.existsSync(scoresFileB) ? fs.readFileSync(scoresFileB, "utf-8") : null;

      const adminBLid = "74444000000001@lid";
      const alexBLid = "74444000000002@lid";
      const samBLid = "74444000000003@lid";
      const patBLid = "74444000000004@lid";

      try {
        tennisRecord.config.isEnabled = () => true;
        groupsConfig.isSuperAdmin = () => false;
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, tennisRecordEnabled: true },
          groups: {
            [groupA]: { name: "Group A", tennisRecordEnabled: true, ratingProvider: "tennisrecord" },
            [groupB]: { name: "Group B", tennisRecordEnabled: true, ratingProvider: "tennisrecord" }
          }
        });

        metaCache.set(groupA, { id: groupA, subject: "Group A", participants: [] });
        metaCache.set(groupB, {
          id: groupB,
          subject: "Group B",
          participants: [
            { id: "14085554401@s.whatsapp.net", lid: adminBLid, admin: "admin" },
            { id: alexBLid, lid: alexBLid, admin: null },
            { id: samBLid, lid: samBLid, admin: null },
            { id: patBLid, lid: patBLid, admin: null }
          ]
        });

        namesStore.save({
          [adminBLid]: { name: "Admin B", fullName: "Admin B", groups: { [groupB]: {} } },
          [alexBLid]: { name: "Player", fullName: null, groups: { [groupB]: {} } },
          [samBLid]: { name: "Player", fullName: null, groups: { [groupB]: {} } },
          [patBLid]: { name: "Player", fullName: null, groups: { [groupB]: {} } }
        });
        namesStore.setGroupMembers(groupA, []);
        namesStore.setGroupMembers(groupB, metaCache.get(groupB).participants);

        // Seed unmapped entries in both groups + scores recorded before !maplid
        ratings.load().players = {
          "alex": { name: "Alex", groups: [groupA], rating: 3.12, locallyModified: true, tennisRecord: true },
          "alex::120363000000074444": { name: "Alex", groups: [groupB], rating: 3.04, locallyModified: true, tennisRecord: true },
          "sam::120363000000074444": { name: "Sam", groups: [groupB], rating: 3.06, locallyModified: true, tennisRecord: true },
          "pat::120363000000074444": { name: "Pat", groups: [groupB], rating: 3.08, locallyModified: true, tennisRecord: true }
        };
        ratings.save();

        stats.recordMatch(["Alex"], ["Opp A"], "6-3", { sets: [[6, 3]], chatId: groupA });
        stats.recordMatch(["Alex", "Sam"], ["Opp B1", "Opp B2"], "6-4", { sets: [[6, 4]], chatId: groupB });

        tennisDesk.fetchTennisDeskRating = async () => ({
          success: false,
          tennisRecord: false,
          provider: "thetennisdesk",
          reason: "not_found"
        });
        tennisRecord.fetchTennisRecordRating = async (name) => {
          if (/alex/i.test(name)) {
            return {
              success: true,
              tennisRecord: true,
              rating: 3.75,
              profileUrl: "https://www.tennisrecord.com/adult/profile.aspx?playername=Alex",
              location: "San Jose, CA"
            };
          }
          if (/pat/i.test(name)) {
            return {
              success: true,
              tennisRecord: true,
              rating: null,
              profileUrl: "https://www.tennisrecord.com/adult/profile.aspx?playername=Pat",
              location: "Unrated"
            };
          }
          return {
            success: false,
            tennisRecord: false,
            rating: null,
            profileUrl: null,
            location: null,
            reason: "not_found"
          };
        };

        const sock = {
          groupMetadata: async (gId) => metaCache.get(gId),
          onWhatsApp: async (...phones) => {
            const out = [];
            for (const p of phones) {
              if (p === "+14085552222") out.push({ jid: "14085552222@s.whatsapp.net", exists: true, lid: alexBLid });
              if (p === "+14085553333") out.push({ jid: "14085553333@s.whatsapp.net", exists: true, lid: samBLid });
              if (p === "+14085554444") out.push({ jid: "14085554444@s.whatsapp.net", exists: true, lid: patBLid });
            }
            return out;
          }
        };

        // 1. Map Alex in Group B -> migrates Group B's alex entry, snaps to TR 3.75, leaves Group A's alex intact
        const resAlex = await handlePlayerCommand(sock, "!maplid Alex = +14085552222", groupB, "Admin B", adminBLid);
        assert.match(resAlex, /Mapped \*Alex\*/);
        assert.match(resAlex, /TennisRecord rating 3\.75/);

        const players = ratings.load().players;
        assert.ok(players["alex"], "Group A's same-named 'alex' entry must NOT be stolen or removed");
        assert.equal(players["alex"].rating, 3.12);
        assert.equal(players["alex::120363000000074444"], undefined, "Group B's named key must be removed");
        assert.equal(players[alexBLid]?.rating, 3.75);
        assert.equal(players[alexBLid]?.locallyModified, false);
        assert.equal(players[alexBLid]?.tennisRecord, true);
        assert.equal(players[alexBLid]?.tennisRecordLocation, "San Jose, CA");
        assert.equal(players[alexBLid]?.groups, undefined);

        // 2. Map Sam in Group B -> TR not_found -> migrates named entry & preserves score-adjusted rating 3.06
        const resSam = await handlePlayerCommand(sock, "!maplid Sam = +14085553333", groupB, "Admin B", adminBLid);
        assert.match(resSam, /Mapped \*Sam\*/);
        assert.match(resSam, /Migrated existing rating entry \(3\.06\) to LID/);
        assert.equal(players["sam::120363000000074444"], undefined);
        assert.equal(players[samBLid]?.rating, 3.06);
        assert.equal(players[samBLid]?.tennisRecord, false);

        // 3. Map Pat in Group B -> TR profile exists but Unrated (rating: null) -> preserves 3.08 and saves URL
        const resPat = await handlePlayerCommand(sock, "!maplid Pat = +14085554444", groupB, "Admin B", adminBLid);
        assert.match(resPat, /Mapped \*Pat\*/);
        assert.match(resPat, /Migrated existing rating entry \(3\.08\) to LID/);
        assert.equal(players["pat::120363000000074444"], undefined);
        assert.equal(players[patBLid]?.rating, 3.08);
        assert.equal(players[patBLid]?.locallyModified, true);
        assert.equal(players[patBLid]?.tennisRecord, true);
        assert.equal(players[patBLid]?.tennisRecordUrl, "https://www.tennisrecord.com/adult/profile.aspx?playername=Pat");

        // 4. Past scores in Group B were migrated to canonical LIDs, while Group A scores stayed intact
        const diskScoresB = JSON.parse(fs.readFileSync(scoresFileB, "utf-8"));
        assert.deepEqual(diskScoresB[0].winners, [alexBLid, samBLid]);
        const diskScoresA = JSON.parse(fs.readFileSync(scoresFileA, "utf-8"));
        assert.deepEqual(diskScoresA[0].winners, ["Alex"]);
      } finally {
        tennisRecord.fetchTennisRecordRating = origFetch;
        tennisDesk.fetchTennisDeskRating = origDeskFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratingPacer.resetState();
        groupsConfig.isSuperAdmin = origIsSuperAdmin;
        if (origMetaA) metaCache.set(groupA, origMetaA); else metaCache.delete(groupA);
        if (origMetaB) metaCache.set(groupB, origMetaB); else metaCache.delete(groupB);
        if (origScoresA !== null) fs.writeFileSync(scoresFileA, origScoresA, "utf-8");
        else if (fs.existsSync(scoresFileA)) fs.unlinkSync(scoresFileA);
        if (origScoresB !== null) fs.writeFileSync(scoresFileB, origScoresB, "utf-8");
        else if (fs.existsSync(scoresFileB)) fs.unlinkSync(scoresFileB);
        for (const cg of [groupA, groupB]) {
          if (namesStore.getAllGroupMemberships) namesStore.getAllGroupMemberships().delete(cg);
          const fp = namesStore.getGroupFilePath(cg);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });
  });

  describe("Multi-provider fallback, cooldown deferrals, and paced refresh batching", () => {
    const fs = require("node:fs");
    const { GROUPS_FILE } = require("../lib/paths");
    const groupsConfig = require("../lib/groupsConfig");
    const namesStore = require("../lib/names");
    const ratings = require("../lib/ratings");
    const tennisRecord = require("../lib/ratingProviders/tennisRecord");
    const tennisDesk = require("../lib/ratingProviders/tennisDesk");
    const ratingPacer = require("../lib/ratingProviders/ratingPacer");

    it("uses The Tennis Desk by default and falls back to TennisRecord on not_found / not_in_area / ambiguous / rate_limited", async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origTrFetch = tennisRecord.fetchTennisRecordRating;
      const origTdFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;

      const groupTd = "120363000000068111@g.us";
      const groupTr = "120363000000068222@g.us";
      const lid1 = "68111000000001@lid";
      const lid2 = "68111000000002@lid";
      const lid3 = "68222000000003@lid";
      const calls = [];

      try {
        tennisRecord.config.isEnabled = () => true;
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, ratingProvider: "thetennisdesk" },
          groups: {
            [groupTd]: { name: "Desk Primary Group" },
            [groupTr]: { name: "TR Primary Group", ratingProvider: "tennisrecord" }
          }
        });

        namesStore.save({
          [lid1]: { name: "Desk Hit", fullName: "Desk Hit", groups: { [groupTd]: {} } },
          [lid2]: { name: "Fallback Hit", fullName: "Fallback Hit", groups: { [groupTd]: {} } },
          [lid3]: { name: "Reverse Hit", fullName: "Reverse Hit", groups: { [groupTr]: {} } }
        });
        ratings.load().players = {};

        tennisDesk.fetchTennisDeskRating = async (name) => {
          calls.push(`td:${name}`);
          if (name === "Desk Hit") {
            return {
              success: true,
              tennisRecord: true,
              provider: "thetennisdesk",
              rating: 3.77,
              dynamicRating: 3.77,
              dynamicRatingDate: "2026-10-05",
              isDynamicRating: true,
              profileUrl: "https://thetennisdesk.com/p/101",
              location: "Silver Creek Valley Country Club (Lower Peninsula)"
            };
          }
          if (name === "Fallback Hit") {
            return { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_in_area" };
          }
          if (name === "Reverse Hit") {
            return {
              success: true,
              tennisRecord: true,
              provider: "thetennisdesk",
              rating: 4.12,
              profileUrl: "https://thetennisdesk.com/p/303",
              location: "San Jose (South Bay)"
            };
          }
          return { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" };
        };

        tennisRecord.fetchTennisRecordRating = async (name) => {
          calls.push(`tr:${name}`);
          if (name === "Fallback Hit") {
            return {
              success: true,
              tennisRecord: true,
              provider: "tennisrecord",
              rating: 3.64,
              profileUrl: "https://www.tennisrecord.com/adult/profile.aspx?playername=Fallback%20Hit",
              location: "San Jose, CA"
            };
          }
          if (name === "Reverse Hit") {
            return { success: false, tennisRecord: false, provider: "tennisrecord", transient: true, reason: "browser_verification" };
          }
          return { success: false, tennisRecord: false, provider: "tennisrecord", reason: "not_found" };
        };

        // 1. TTD hit avoids TR completely
        await ratings.ensureRated([{ name: "Desk Hit", lid: lid1 }], { chatId: groupTd });
        assert.deepEqual(calls, ["td:Desk Hit"]);
        assert.equal(ratings.load().players[lid1].rating, 3.77);
        assert.equal(ratings.load().players[lid1].ratingProvider, "thetennisdesk");

        // 2. TTD not_in_area falls back to TR cleanly
        calls.length = 0;
        await ratings.ensureRated([{ name: "Fallback Hit", lid: lid2 }], { chatId: groupTd });
        assert.deepEqual(calls, ["td:Fallback Hit", "tr:Fallback Hit"]);
        assert.equal(ratings.load().players[lid2].rating, 3.64);
        assert.equal(ratings.load().players[lid2].ratingProvider, "tennisrecord");

        // 3. TR primary failing with browser_verification falls back to TTD cleanly
        calls.length = 0;
        await ratings.ensureRated([{ name: "Reverse Hit", lid: lid3 }], { chatId: groupTr });
        assert.deepEqual(calls, ["tr:Reverse Hit", "td:Reverse Hit"]);
        assert.equal(ratings.load().players[lid3].rating, 4.12);
        assert.equal(ratings.load().players[lid3].ratingProvider, "thetennisdesk");
      } finally {
        tennisRecord.fetchTennisRecordRating = origTrFetch;
        tennisDesk.fetchTennisDeskRating = origTdFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratingPacer.resetState();
        for (const cg of [groupTd, groupTr]) {
          const fp = namesStore.getGroupFilePath(cg);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });

    it("stops periodic sweep on active cooldown and batches non-forced refreshes oldest-first (cap 8)", async () => {
      const origGroupsExists = fs.existsSync(GROUPS_FILE);
      const origGroupsContent = origGroupsExists ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origNamesExists = fs.existsSync(namesStore.NAMES_FILE);
      const origNamesContent = origNamesExists ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsExists = fs.existsSync(ratings.RATINGS_FILE);
      const origRatingsContent = origRatingsExists ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origTrFetch = tennisRecord.fetchTennisRecordRating;
      const origTdFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;

      const groupId = "120363000000068333@g.us";
      const fetched = [];

      try {
        tennisRecord.config.isEnabled = () => true;
        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: true, ratingProvider: "thetennisdesk" },
          groups: {
            [groupId]: { name: "Batch Refresh Group" }
          }
        });

        const namesPayload = {};
        const playersPayload = {};
        for (let i = 1; i <= 10; i++) {
          const lid = `683330000000${String(i).padStart(2, "0")}@lid`;
          const label = `Batch Player ${String(i).padStart(2, "0")}`;
          namesPayload[lid] = { name: label, fullName: label, groups: { [groupId]: {} } };
          // Player 1 has never refreshed (null); Players 2..10 ordered oldest -> newest in 2020-01
          playersPayload[lid] = {
            rating: 3.5,
            locallyModified: false,
            ratingProvider: "thetennisdesk",
            tennisRecord: true,
            tennisRecordUrl: `https://thetennisdesk.com/p/${1000 + i}`,
            lastRefreshedAt: i === 1 ? null : `2020-01-${String(i).padStart(2, "0")}T00:00:00.000Z`
          };
        }
        namesStore.save(namesPayload);
        ratings.load().players = playersPayload;
        ratings.save();

        tennisDesk.fetchTennisDeskRating = async (name) => {
          fetched.push(name);
          return {
            success: true,
            tennisRecord: true,
            provider: "thetennisdesk",
            rating: 3.8,
            profileUrl: `https://thetennisdesk.com/p/${encodeURIComponent(name)}`,
            location: "San Jose (South Bay)"
          };
        };
        tennisRecord.fetchTennisRecordRating = async () => ({
          success: false,
          tennisRecord: false,
          provider: "tennisrecord",
          reason: "not_found"
        });

        // 1. Non-forced sweep defaults to cap of 8, picking null + oldest first (Players 1..8)
        const batchRes = await ratings.refreshPeriodicRatings({ force: false, delayMs: 0, chatId: groupId });
        assert.equal(batchRes.checkedCount, ratings.DEFAULT_PERIODIC_REFRESH_BATCH_SIZE);
        assert.equal(batchRes.updatedCount, 8);
        assert.equal(batchRes.deferredCount, 2);
        assert.deepEqual(fetched, [
          "Batch Player 01",
          "Batch Player 02",
          "Batch Player 03",
          "Batch Player 04",
          "Batch Player 05",
          "Batch Player 06",
          "Batch Player 07",
          "Batch Player 08"
        ]);

        // 2. When all active providers are in cooldown, remaining players defer with 0 outbound calls
        fetched.length = 0;
        ratingPacer.recordFailure("thetennisdesk", "rate_limited", 429, 120_000);
        ratingPacer.recordFailure("tennisrecord", "rate_limited", 429, 120_000);

        const cooldownRes = await ratings.refreshPeriodicRatings({ force: false, delayMs: 0, chatId: groupId });
        assert.equal(cooldownRes.checkedCount, 0);
        assert.equal(fetched.length, 0);

        // Also check ensureRated queues null-refreshed default without hitting external network when in cooldown
        const unratedLid = "68333000000099@lid";
        await ratings.ensureRated([{ name: "Deferred New", lid: unratedLid }], { chatId: groupId });
        assert.equal(fetched.length, 0);
        assert.equal(ratings.load().players[unratedLid].lastRefreshedAt, null);
        assert.equal(ratings.load().players[unratedLid].tennisRecord, true);
      } finally {
        tennisRecord.fetchTennisRecordRating = origTrFetch;
        tennisDesk.fetchTennisDeskRating = origTdFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratingPacer.resetState();
        const fp = namesStore.getGroupFilePath(groupId);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        if (origNamesExists) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsExists) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsExists) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });

    it("re-checks tennisRecord: false players once every 5 weeks during periodic sweeps without re-alerting", async () => {
      const fs = require("node:fs");
      const namesStore = require("../lib/names");
      const groupsConfig = require("../lib/groupsConfig");
      const { GROUPS_FILE } = require("../lib/paths");
      const origTrFetch = tennisRecord.fetchTennisRecordRating;
      const origTdFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;
      const origBotSock = ratings.getBotSocket();
      const origSuperadminEnv = process.env.SUPERADMIN_ACCOUNT;
      const origNamesContent = fs.existsSync(namesStore.NAMES_FILE) ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsContent = fs.existsSync(ratings.RATINGS_FILE) ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origGroupsContent = fs.existsSync(GROUPS_FILE) ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const groupId = "120363000000068444@g.us";
      const recentUnfoundLid = "68444000000001@lid";
      const dueNowFoundLid = "68444000000002@lid";
      const dueStillUnfoundLid = "68444000000003@lid";

      try {
        ratingPacer.resetState();
        ratings.clearAlertsCache();
        tennisRecord.config.isEnabled = () => true;
        process.env.SUPERADMIN_ACCOUNT = "99999000000001@lid";
        const sentAlerts = [];
        ratings.setBotSocket({
          sendMessage: async (to, msg) => {
            sentAlerts.push({ to, msg });
          }
        });

        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: false, ratingProvider: "thetennisdesk" },
          groups: {
            [groupId]: { name: "FiveWeekGroup", courtBookingEnabled: false, ratingProvider: "thetennisdesk" }
          }
        });

        const threeWeeksAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString();
        const sixWeeksAgo = new Date(Date.now() - 42 * 24 * 60 * 60 * 1000).toISOString();

        namesStore.save({
          [recentUnfoundLid]: { name: "Recent Unfound", fullName: "Recent Unfound", groups: [groupId] },
          [dueNowFoundLid]: { name: "Due Now Found", fullName: "Due Now Found", groups: [groupId] },
          [dueStillUnfoundLid]: { name: "Due Still Unfound", fullName: "Due Still Unfound", groups: [groupId] }
        });
        ratings.load().players = {
          [recentUnfoundLid]: {
            rating: 3.0,
            locallyModified: false,
            tennisRecord: false,
            tennisRecordUrl: null,
            tennisRecordLocation: null,
            lastRefreshedAt: threeWeeksAgo,
            updatedAt: threeWeeksAgo
          },
          [dueNowFoundLid]: {
            rating: 3.0,
            locallyModified: false,
            tennisRecord: false,
            tennisRecordUrl: null,
            tennisRecordLocation: null,
            lastRefreshedAt: sixWeeksAgo,
            updatedAt: sixWeeksAgo
          },
          [dueStillUnfoundLid]: {
            rating: 3.25,
            locallyModified: true,
            tennisRecord: false,
            tennisRecordUrl: null,
            tennisRecordLocation: null,
            lastRefreshedAt: sixWeeksAgo,
            updatedAt: sixWeeksAgo
          }
        };
        ratings.save();

        const fetched = [];
        tennisDesk.fetchTennisDeskRating = async (name) => {
          fetched.push(name);
          if (name === "Due Now Found") {
            return {
              success: true,
              tennisRecord: true,
              provider: "thetennisdesk",
              rating: 3.78,
              profileUrl: "https://thetennisdesk.com/p/777",
              location: "San Jose (South Bay)"
            };
          }
          return { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" };
        };
        tennisRecord.fetchTennisRecordRating = async () => ({
          success: false,
          tennisRecord: false,
          provider: "tennisrecord",
          reason: "not_found"
        });

        const res = await ratings.refreshPeriodicRatings({ force: false, delayMs: 0, chatId: groupId });
        assert.equal(res.checkedCount, 2);
        assert.equal(res.updatedCount, 1);
        assert.equal(res.skippedPausedCount, 1);
        assert.equal(fetched.includes("Recent Unfound"), false);
        assert.ok(fetched.includes("Due Now Found"));
        assert.ok(fetched.includes("Due Still Unfound"));
        assert.equal(sentAlerts.length, 0, "Should not re-send superadmin alerts for already tennisRecord=false players");

        const playersAfter = ratings.load().players;
        assert.equal(playersAfter[dueNowFoundLid].tennisRecord, true);
        assert.equal(playersAfter[dueNowFoundLid].rating, 3.78);
        assert.equal(playersAfter[dueNowFoundLid].ratingProvider, "thetennisdesk");
        assert.equal(playersAfter[dueNowFoundLid].tennisRecordUrl, "https://thetennisdesk.com/p/777");

        assert.equal(playersAfter[dueStillUnfoundLid].tennisRecord, false);
        assert.equal(playersAfter[dueStillUnfoundLid].rating, 3.25);
        assert.notEqual(playersAfter[dueStillUnfoundLid].lastRefreshedAt, sixWeeksAgo);
        assert.equal(playersAfter[dueStillUnfoundLid].updatedAt, sixWeeksAgo);
      } finally {
        tennisRecord.fetchTennisRecordRating = origTrFetch;
        tennisDesk.fetchTennisDeskRating = origTdFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        ratings.setBotSocket(origBotSock);
        if (origSuperadminEnv === undefined) delete process.env.SUPERADMIN_ACCOUNT;
        else process.env.SUPERADMIN_ACCOUNT = origSuperadminEnv;
        ratingPacer.resetState();
        const fp = namesStore.getGroupFilePath(groupId);
        if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        if (origNamesContent !== null) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsContent !== null) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsContent !== null) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
      }
    });

    it("uses independent per-provider notFoundRefreshIntervalDays for tennisRecord: false rechecks", async () => {
      const fs = require("node:fs");
      const namesStore = require("../lib/names");
      const groupsConfig = require("../lib/groupsConfig");
      const { GROUPS_FILE, TENNIS_DESK_FILE, TENNIS_RECORD_FILE } = require("../lib/paths");
      const origTrFetch = tennisRecord.fetchTennisRecordRating;
      const origTdFetch = tennisDesk.fetchTennisDeskRating;
      const origTrEnabled = tennisRecord.config.isEnabled;
      const origTdEnabled = tennisDesk.config.isEnabled;
      const origBotSock = ratings.getBotSocket();
      const origNamesContent = fs.existsSync(namesStore.NAMES_FILE) ? fs.readFileSync(namesStore.NAMES_FILE, "utf-8") : null;
      const origRatingsContent = fs.existsSync(ratings.RATINGS_FILE) ? fs.readFileSync(ratings.RATINGS_FILE, "utf-8") : null;
      const origGroupsContent = fs.existsSync(GROUPS_FILE) ? fs.readFileSync(GROUPS_FILE, "utf-8") : null;
      const origDeskContent = fs.existsSync(TENNIS_DESK_FILE) ? fs.readFileSync(TENNIS_DESK_FILE, "utf-8") : null;
      const origRecordContent = fs.existsSync(TENNIS_RECORD_FILE) ? fs.readFileSync(TENNIS_RECORD_FILE, "utf-8") : null;

      const groupTd = "120363000000068551@g.us";
      const groupTr = "120363000000068552@g.us";
      const tdPlayerLid = "68551000000001@lid";
      const trPlayerLid = "68552000000001@lid";

      try {
        ratingPacer.resetState();
        ratings.clearAlertsCache();
        tennisDesk.config.updateConfig({ enabled: true, notFoundRefreshIntervalDays: 7 });
        tennisRecord.config.updateConfig({ enabled: true, notFoundRefreshIntervalDays: 60 });
        tennisDesk.config.isEnabled = () => true;
        tennisRecord.config.isEnabled = () => true;
        ratings.setBotSocket({ sendMessage: async () => {} });

        groupsConfig.saveRawConfig({
          defaults: { sport: "tennis", courtBookingEnabled: false, ratingProvider: "thetennisdesk" },
          groups: {
            [groupTd]: { name: "TD Custom Interval", courtBookingEnabled: false, ratingProvider: "thetennisdesk" },
            [groupTr]: { name: "TR Custom Interval", courtBookingEnabled: false, ratingProvider: "tennisrecord" }
          }
        });

        const twentyOneDaysAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString();
        namesStore.save({
          [tdPlayerLid]: { name: "TD Unfound Player", fullName: "TD Unfound Player", groups: [groupTd] },
          [trPlayerLid]: { name: "TR Unfound Player", fullName: "TR Unfound Player", groups: [groupTr] }
        });
        ratings.load().players = {
          [tdPlayerLid]: {
            rating: 3.0,
            locallyModified: false,
            tennisRecord: false,
            tennisRecordUrl: null,
            tennisRecordLocation: null,
            lastRefreshedAt: twentyOneDaysAgo,
            updatedAt: twentyOneDaysAgo
          },
          [trPlayerLid]: {
            rating: 3.0,
            locallyModified: false,
            tennisRecord: false,
            tennisRecordUrl: null,
            tennisRecordLocation: null,
            lastRefreshedAt: twentyOneDaysAgo,
            updatedAt: twentyOneDaysAgo
          }
        };
        ratings.save();

        const tdFetched = [];
        const trFetched = [];
        tennisDesk.fetchTennisDeskRating = async (name) => {
          tdFetched.push(name);
          if (name === "TD Unfound Player") {
            return {
              success: true,
              tennisRecord: true,
              provider: "thetennisdesk",
              rating: 3.85,
              profileUrl: "https://thetennisdesk.com/p/8551",
              location: "San Jose (South Bay)"
            };
          }
          return { success: false, tennisRecord: false, provider: "thetennisdesk", reason: "not_found" };
        };
        tennisRecord.fetchTennisRecordRating = async (name) => {
          trFetched.push(name);
          return { success: false, tennisRecord: false, provider: "tennisrecord", reason: "not_found" };
        };

        const res = await ratings.refreshPeriodicRatings({ force: false, delayMs: 0 });
        assert.equal(res.checkedCount, 1);
        assert.equal(res.updatedCount, 1);
        assert.equal(res.skippedPausedCount, 1);
        assert.deepEqual(tdFetched, ["TD Unfound Player"]);
        assert.deepEqual(trFetched, []);

        const playersAfter = ratings.load().players;
        assert.equal(playersAfter[tdPlayerLid].tennisRecord, true);
        assert.equal(playersAfter[tdPlayerLid].rating, 3.85);
        assert.equal(playersAfter[tdPlayerLid].ratingProvider, "thetennisdesk");
        assert.equal(playersAfter[trPlayerLid].tennisRecord, false);
        assert.equal(playersAfter[trPlayerLid].lastRefreshedAt, twentyOneDaysAgo);
      } finally {
        tennisRecord.fetchTennisRecordRating = origTrFetch;
        tennisDesk.fetchTennisDeskRating = origTdFetch;
        tennisRecord.config.isEnabled = origTrEnabled;
        tennisDesk.config.isEnabled = origTdEnabled;
        ratings.setBotSocket(origBotSock);
        ratingPacer.resetState();
        for (const gid of [groupTd, groupTr]) {
          const fp = namesStore.getGroupFilePath(gid);
          if (fp && fs.existsSync(fp)) fs.unlinkSync(fp);
        }
        if (origNamesContent !== null) fs.writeFileSync(namesStore.NAMES_FILE, origNamesContent, "utf-8");
        else if (fs.existsSync(namesStore.NAMES_FILE)) fs.unlinkSync(namesStore.NAMES_FILE);
        namesStore.reload();
        if (origRatingsContent !== null) fs.writeFileSync(ratings.RATINGS_FILE, origRatingsContent, "utf-8");
        else if (fs.existsSync(ratings.RATINGS_FILE)) fs.unlinkSync(ratings.RATINGS_FILE);
        ratings.load().players = ratings.loadFromDisk().players;
        if (origGroupsContent !== null) fs.writeFileSync(GROUPS_FILE, origGroupsContent, "utf-8");
        else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
        groupsConfig.reloadConfig();
        if (origDeskContent !== null) fs.writeFileSync(TENNIS_DESK_FILE, origDeskContent, "utf-8");
        else if (fs.existsSync(TENNIS_DESK_FILE)) fs.unlinkSync(TENNIS_DESK_FILE);
        tennisDesk.config.reloadConfig();
        if (origRecordContent !== null) fs.writeFileSync(TENNIS_RECORD_FILE, origRecordContent, "utf-8");
        else if (fs.existsSync(TENNIS_RECORD_FILE)) fs.unlinkSync(TENNIS_RECORD_FILE);
        tennisRecord.config.reloadConfig();
      }
    });
  });
});
