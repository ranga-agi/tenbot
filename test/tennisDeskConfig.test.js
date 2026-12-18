const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const tennisDeskConfig = require('../lib/ratingProviders/tennisDeskConfig');
const tennisRecordConfig = require('../lib/ratingProviders/tennisRecordConfig');
const tennisDesk = require('../lib/ratingProviders/tennisDesk');
const { TENNIS_DESK_FILE, TENNIS_RECORD_FILE } = require('../lib/paths');

describe('tennisDeskConfig', () => {
  let origDeskFileContent = null;
  let origRecordFileContent = null;
  const testConfigFile = TENNIS_DESK_FILE;

  beforeEach(() => {
    origDeskFileContent = fs.existsSync(testConfigFile) ? fs.readFileSync(testConfigFile, 'utf8') : null;
    origRecordFileContent = fs.existsSync(TENNIS_RECORD_FILE) ? fs.readFileSync(TENNIS_RECORD_FILE, 'utf8') : null;
    tennisDeskConfig.reloadConfig();
    tennisRecordConfig.reloadConfig();
  });

  afterEach(() => {
    delete process.env.TENNISDESK_URL;
    delete process.env.TENNISDESK_TIMEOUT;
    delete process.env.TENNISDESK_USER_AGENT;
    delete process.env.TENNISDESK_ENABLED;
    delete process.env.TENNISDESK_PREFERRED_LOCATION;
    delete process.env.TENNISDESK_REFRESH_INTERVAL_DAYS;
    delete process.env.TENNISDESK_NOT_FOUND_REFRESH_INTERVAL_DAYS;
    delete process.env.TENNIS_DESK_NOT_FOUND_REFRESH_INTERVAL_DAYS;
    delete process.env.TENNISDESK_MIN_GAP_MS;
    delete process.env.TENNISDESK_JITTER_MS;
    delete process.env.TENNISRECORD_URL;
    delete process.env.TENNISRECORD_TIMEOUT;
    delete process.env.TENNISRECORD_USER_AGENT;
    delete process.env.TENNISRECORD_ENABLED;
    delete process.env.TENNISRECORD_PREFERRED_LOCATION;
    delete process.env.TENNISRECORD_REFRESH_INTERVAL_DAYS;
    delete process.env.TENNISRECORD_NOT_FOUND_REFRESH_INTERVAL_DAYS;
    delete process.env.TENNIS_RECORD_NOT_FOUND_REFRESH_INTERVAL_DAYS;

    if (origDeskFileContent !== null) {
      fs.writeFileSync(testConfigFile, origDeskFileContent, 'utf8');
    } else if (fs.existsSync(testConfigFile)) {
      fs.unlinkSync(testConfigFile);
    }
    if (origRecordFileContent !== null) {
      fs.writeFileSync(TENNIS_RECORD_FILE, origRecordFileContent, 'utf8');
    } else if (fs.existsSync(TENNIS_RECORD_FILE)) {
      fs.unlinkSync(TENNIS_RECORD_FILE);
    }
    tennisDeskConfig.reloadConfig();
    tennisRecordConfig.reloadConfig();
  });

  describe('normalization and defaults', () => {
    it('normalizes URLs and timeouts and returns standalone defaults', () => {
      assert.equal(tennisDeskConfig.normalizeUrl('thetennisdesk.com/'), 'https://thetennisdesk.com');
      assert.equal(tennisDeskConfig.normalizeUrl('http://localhost:4000///'), 'http://localhost:4000');
      assert.equal(tennisDeskConfig.normalizeUrl(null), 'https://thetennisdesk.com');

      assert.equal(tennisDeskConfig.normalizeTimeout(9000), 9000);
      assert.equal(tennisDeskConfig.normalizeTimeout(10), 10000);
      assert.equal(tennisDeskConfig.normalizeTimeout(null), 8000);
      assert.equal(tennisDeskConfig.normalizeTimeout(-1), 8000);

      const cfg = tennisDeskConfig.getConfig();
      assert.equal(cfg.url, 'https://thetennisdesk.com');
      assert.equal(cfg.suggestUrl, 'https://thetennisdesk.com/api/pages/suggest');
      assert.equal(cfg.timeout, 8000);
      assert.equal(cfg.minGapMs, 1500);
      assert.equal(cfg.jitterMs, 600);
      assert.equal(cfg.enabled, true);
      assert.equal(cfg.refreshIntervalDays, 14);
      assert.equal(cfg.notFoundRefreshIntervalDays, 35);
      assert.equal(cfg.notFoundRefreshIntervalMs, 35 * 86400000);
      assert.equal(cfg.preferredCity, 'San Jose');
      assert.ok(Array.isArray(cfg.bayAreaSlugs) && cfg.bayAreaSlugs.includes('south-bay'));
      assert.ok(Array.isArray(cfg.southBaySlugs) && cfg.southBaySlugs.includes('lower-peninsula'));
    });

    it('is completely independent of tennisRecordConfig and never falls back to TENNISRECORD settings', () => {
      // Change tennisRecordConfig and TENNISRECORD_* env vars and verify tennisDeskConfig is unaffected
      process.env.TENNISRECORD_TIMEOUT = '22222';
      process.env.TENNISRECORD_USER_AGENT = 'CustomTRBot/9.9';
      process.env.TENNISRECORD_ENABLED = 'false';
      process.env.TENNISRECORD_PREFERRED_LOCATION = 'Sacramento, CA';
      process.env.TENNISRECORD_REFRESH_INTERVAL_DAYS = '30';
      process.env.TENNISRECORD_NOT_FOUND_REFRESH_INTERVAL_DAYS = '90';

      tennisRecordConfig.updateConfig({
        timeout: 22222,
        userAgent: 'CustomTRBot/9.9',
        preferredLocation: 'Sacramento, CA',
        preferredCity: 'Sacramento',
        nearbyCities: ['davis'],
        refreshIntervalDays: 30,
        notFoundRefreshIntervalDays: 90,
        enabled: false
      });

      // Remove tennisdesk.json temporarily to ensure defaults don't fall back to tennisRecordConfig
      if (fs.existsSync(testConfigFile)) {
        fs.unlinkSync(testConfigFile);
      }
      const tdCfg = tennisDeskConfig.reloadConfig();
      assert.equal(tdCfg.timeout, 8000);
      assert.match(tdCfg.userAgent, /Chrome\/120\.0\.0\.0/);
      assert.equal(tdCfg.enabled, true);
      assert.equal(tdCfg.preferredLocation, 'San Jose, CA');
      assert.equal(tdCfg.preferredCity, 'San Jose');
      assert.equal(tdCfg.refreshIntervalDays, 14);
      assert.equal(tdCfg.notFoundRefreshIntervalDays, 35);
      assert.ok(tdCfg.nearbyCities.includes('santa clara'));
      assert.equal(tdCfg.nearbyCities.includes('davis'), false);
    });

    it('respects TENNISDESK_* environment overrides', () => {
      process.env.TENNISDESK_URL = 'https://custom-td.example.com/';
      process.env.TENNISDESK_TIMEOUT = '12000';
      process.env.TENNISDESK_USER_AGENT = 'CustomDeskAgent/1.0';
      process.env.TENNISDESK_ENABLED = 'false';
      process.env.TENNISDESK_PREFERRED_LOCATION = 'Sunnyvale, CA';
      process.env.TENNISDESK_REFRESH_INTERVAL_DAYS = '7';
      process.env.TENNISDESK_NOT_FOUND_REFRESH_INTERVAL_DAYS = '28';
      process.env.TENNISDESK_MIN_GAP_MS = '2500';
      process.env.TENNISDESK_JITTER_MS = '900';

      const cfg = tennisDeskConfig.reloadConfig();
      assert.equal(cfg.url, 'https://custom-td.example.com');
      assert.equal(cfg.suggestUrl, 'https://custom-td.example.com/api/pages/suggest');
      assert.equal(cfg.timeout, 12000);
      assert.equal(cfg.userAgent, 'CustomDeskAgent/1.0');
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.preferredLocation, 'Sunnyvale, CA');
      assert.equal(cfg.preferredCity, 'Sunnyvale');
      assert.equal(cfg.refreshIntervalDays, 7);
      assert.equal(cfg.notFoundRefreshIntervalDays, 28);
      assert.equal(cfg.notFoundRefreshIntervalMs, 28 * 86400000);
      assert.equal(cfg.minGapMs, 2500);
      assert.equal(cfg.jitterMs, 900);
    });
  });

  describe('persistence, formatting, and tennisDesk integration', () => {
    it('updates and persists configuration to tennisdesk.json and formats readable output', () => {
      const updated = tennisDeskConfig.updateConfig({
        timeout: 11000,
        minGapMs: 2000,
        jitterMs: 500,
        notFoundRefreshIntervalDays: 42,
        bayAreaSlugs: ['south-bay', 'east-bay']
      });
      assert.equal(updated.timeout, 11000);
      assert.equal(updated.minGapMs, 2000);
      assert.equal(updated.jitterMs, 500);
      assert.equal(updated.notFoundRefreshIntervalDays, 42);
      assert.equal(tennisDeskConfig.getNotFoundRefreshIntervalDays(), 42);
      assert.equal(tennisDeskConfig.getNotFoundRefreshIntervalMs(), 42 * 86400000);
      assert.deepEqual(updated.bayAreaSlugs, ['south-bay', 'east-bay']);

      assert.ok(fs.existsSync(testConfigFile));
      const parsed = JSON.parse(fs.readFileSync(testConfigFile, 'utf8'));
      assert.equal(parsed.timeout, 11000);
      assert.equal(parsed.minGapMs, 2000);
      assert.equal(parsed.notFoundRefreshIntervalDays, 42);
      assert.deepEqual(parsed.bayAreaSlugs, ['south-bay', 'east-bay']);

      const formatted = tennisDeskConfig.formatConfig();
      assert.ok(formatted.includes('The Tennis Desk Configuration'));
      assert.ok(formatted.includes('2000ms min gap'));
      assert.ok(formatted.includes('Not-Found Recheck Interval'));
      assert.ok(formatted.includes('42 days'));
    });

    it('returns disabled reason when The Tennis Desk is disabled in tennisDeskConfig', async () => {
      tennisDesk.updateConfig({ enabled: false });
      try {
        const res = await tennisDesk.fetchTennisDeskRating('Roger Federer');
        assert.ok(res);
        assert.equal(res.success, false);
        assert.equal(res.disabled, true);
        assert.equal(res.reason, 'disabled');
        assert.equal(res.provider, 'thetennisdesk');
      } finally {
        tennisDesk.updateConfig({ enabled: true });
      }
    });
  });
});
