const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  isIgnoredCourt,
  getAllCourtConfigs,
  getCourtConfig,
  getCourtDescription,
  findCourtDescriptionByName,
  normalizeConfigs,
  isTentativeBookingTitle,
  matchesTentativePattern,
  parseCourtClosingTime,
  getCourtClosingTime,
  updateCourtConfig,
  formatCourtConfig,
  loadRawConfig,
  saveRawConfig,
  reloadConfig,
  COURTS_FILE
} = require('../lib/courtsConfig');
const fs = require('fs');
const path = require('path');
const { handleGroupCommand } = require('../lib/commands/groupCommands');

describe('courtsConfig', () => {
  it('should retrieve court configuration by name (e.g. SCVCC)', () => {
    const config = getCourtConfig('SCVCC');
    if (config) {
      assert.equal(typeof config.name, 'string');
      assert.match(config.name, /SCVCC/i);
    }
  });

  it('should return all court configs as a map or array', () => {
    const all = getAllCourtConfigs();
    assert.ok(all);
    assert.equal(typeof all, 'object');
  });

  it('should return false for valid court when not configured as ignored', () => {
    assert.equal(isIgnoredCourt('Court 999'), false);
    assert.equal(isIgnoredCourt(''), false);
    assert.equal(isIgnoredCourt(null), false);
  });
  it("should support regex and string match for tentative booking titles in courtsConfig", () => {
    const courtsConfig = require("../lib/courtsConfig");
    const origGetTentative = courtsConfig.getTentativeBookingTitles;
    try {
      courtsConfig.getTentativeBookingTitles = () => [
        "Clinic",
        "/^Team Practice/i",
        "/Junior.*Clinic/i"
      ];
      assert.equal(isTentativeBookingTitle("Adult Tennis Clinic"), true);
      assert.equal(isTentativeBookingTitle("Team Practice Ct 1"), true);
      assert.equal(isTentativeBookingTitle("Early Team Practice"), false);
      assert.equal(isTentativeBookingTitle("Junior Tennis Clinic"), true);
      assert.equal(isTentativeBookingTitle("Private Lesson"), false);
    } finally {
      courtsConfig.getTentativeBookingTitles = origGetTentative;
    }
  });

  it('should normalize system-level and config-level description for courts', () => {
    const { configs, systems } = normalizeConfigs({
      scvcc: {
        host: 'https://www.scvcc.com',
        description: 'Silver Creek Valley Country Club',
        location: '37.28121, -121.76293',
        configs: [
          { name: 'SCVCC' },
          { name: 'SCVCC-North', description: 'SCVCC North Courts' }
        ]
      }
    });
    assert.equal(systems.get('scvcc').description, 'Silver Creek Valley Country Club');
    assert.equal(configs.get('scvcc').description, 'Silver Creek Valley Country Club');
    assert.equal(configs.get('scvcc-north').description, 'SCVCC North Courts');
    assert.equal(typeof getCourtDescription, 'function');
    assert.equal(typeof findCourtDescriptionByName, 'function');
  });

  it('should parse court closingTime in 12h/24h/midnight formats and default to 10:00 PM', () => {
    assert.deepEqual(parseCourtClosingTime('9:30pm'), {
      hour: 21, minute: 30, raw: '21:30', formatted: '9:30pm', display: '9:30 PM', isDefault: false
    });
    assert.deepEqual(parseCourtClosingTime('21:30'), {
      hour: 21, minute: 30, raw: '21:30', formatted: '9:30pm', display: '9:30 PM', isDefault: false
    });
    assert.deepEqual(parseCourtClosingTime('10pm'), {
      hour: 22, minute: 0, raw: '22:00', formatted: '10pm', display: '10:00 PM', isDefault: false
    });
    assert.deepEqual(parseCourtClosingTime('22'), {
      hour: 22, minute: 0, raw: '22:00', formatted: '10pm', display: '10:00 PM', isDefault: false
    });
    assert.deepEqual(parseCourtClosingTime('12am'), {
      hour: 24, minute: 0, raw: '24:00', formatted: '12am', display: '12:00 AM', isDefault: false
    });
    assert.equal(parseCourtClosingTime('default'), null);
    assert.equal(parseCourtClosingTime('none'), null);
    assert.equal(parseCourtClosingTime(null), null);
    assert.equal(parseCourtClosingTime('not-a-time'), undefined);
  });

  it('should resolve system-level closingTime from courts.json and fall back to 10:00 PM', () => {
    const origExists = fs.existsSync(COURTS_FILE);
    const origContent = origExists ? fs.readFileSync(COURTS_FILE, 'utf-8') : null;
    try {
      saveRawConfig({
        scvcc: {
          host: 'https://www.scvcc.com',
          closingTime: '9:30pm',
          configs: [
            { name: 'SCVCC' },
            { name: 'SCVCC-2' }
          ]
        },
        bayclub: {
          configs: [{ name: 'BayClub' }]
        }
      });
      assert.equal(getCourtClosingTime('SCVCC').raw, '21:30');
      assert.equal(getCourtClosingTime('SCVCC').isDefault, false);
      assert.equal(getCourtClosingTime('SCVCC-2').raw, '21:30');
      assert.equal(getCourtClosingTime('scvcc', 'scvcc').raw, '21:30');
      assert.equal(getCourtClosingTime('BayClub').raw, '22:00');
      assert.equal(getCourtClosingTime('BayClub').display, '10:00 PM');
      assert.equal(getCourtClosingTime('BayClub').isDefault, true);
      assert.equal(getCourtClosingTime('NonExistent').raw, '22:00');
      assert.equal(getCourtClosingTime('NonExistent').isDefault, true);

      // updateCourtConfig updates and resets closingTime cleanly
      const upd = updateCourtConfig('BayClub', { closingTime: '9pm' });
      assert.equal(upd.name, 'BayClub');
      assert.equal(getCourtClosingTime('BayClub').raw, '21:00');
      assert.equal(loadRawConfig().bayclub.closingTime, '21:00');
      assert.equal(loadRawConfig().bayclub.configs[0].closingTime, undefined);
      assert.match(formatCourtConfig('BayClub'), /\*Closing Time:\* 9:00 PM/);

      updateCourtConfig('BayClub', { closingTime: 'default' });
      assert.equal(getCourtClosingTime('BayClub').raw, '22:00');
      assert.equal(getCourtClosingTime('BayClub').isDefault, true);
      assert.equal(loadRawConfig().bayclub.closingTime, undefined);
      assert.match(formatCourtConfig('BayClub'), /\*Closing Time:\* 10:00 PM \(default\)/);

      assert.throws(() => updateCourtConfig('BayClub', { closingTime: 'badvalue' }), /Invalid court closing time/);
    } finally {
      if (origExists) fs.writeFileSync(COURTS_FILE, origContent, 'utf-8');
      else if (fs.existsSync(COURTS_FILE)) fs.unlinkSync(COURTS_FILE);
      reloadConfig();
    }
  });

  it('should support !courtconfig / !setcourtconfig at system level', async () => {
    const origCourtsExists = fs.existsSync(COURTS_FILE);
    const origCourtsContent = origCourtsExists ? fs.readFileSync(COURTS_FILE, 'utf-8') : null;
    const groupsConfig = require('../lib/groupsConfig');
    const superAdmins = groupsConfig.getSuperAdminLids();
    const superJid = superAdmins[0] || 'superadmin@lid';
    const origIsSuper = groupsConfig.isSuperAdmin;

    try {
      groupsConfig.isSuperAdmin = () => true;
      saveRawConfig({
        scvcc: {
          host: 'https://www.scvcc.com',
          configs: [{ name: 'SCVCC' }]
        }
      });

      // Default is 10:00 PM
      assert.equal(getCourtClosingTime('SCVCC').raw, '22:00');
      assert.equal(getCourtClosingTime('SCVCC').isDefault, true);

      // Superadmin sets system-level court closing time via !setcourtconfig
      const courtCmdRes = await handleGroupCommand({}, '!setcourtconfig scvcc closingTime=9:30pm', 'dm@s.whatsapp.net', superJid);
      assert.match(courtCmdRes, /\*Closing Time:\* 9:30 PM/);
      assert.equal(loadRawConfig().scvcc.closingTime, '21:30');
      assert.equal(getCourtClosingTime('SCVCC').raw, '21:30');
      assert.equal(getCourtClosingTime('SCVCC').isDefault, false);

      // View via !courtconfig
      const viewCourtRes = await handleGroupCommand({}, '!courtconfig scvcc', 'dm@s.whatsapp.net', superJid);
      assert.match(viewCourtRes, /\*Closing Time:\* 9:30 PM/);

      // Resetting to default falls back to 10:00 PM
      await handleGroupCommand({}, '!setcourtconfig scvcc closingTime=default', 'dm@s.whatsapp.net', superJid);
      assert.equal(loadRawConfig().scvcc.closingTime, undefined);
      assert.equal(getCourtClosingTime('SCVCC').raw, '22:00');
      assert.equal(getCourtClosingTime('SCVCC').isDefault, true);
    } finally {
      groupsConfig.isSuperAdmin = origIsSuper;
      if (origCourtsExists) fs.writeFileSync(COURTS_FILE, origCourtsContent, 'utf-8');
      else if (fs.existsSync(COURTS_FILE)) fs.unlinkSync(COURTS_FILE);
      reloadConfig();
    }
  });
});
