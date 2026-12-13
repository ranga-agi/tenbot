const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTimeString,
  parseMultiTimeSlots,
  matchTimeSlotsByQuery,
  resolvePlayDateTime,
  getSanJoseNow,
  getSanJoseParts,
  normalizeDayWord,
  WORD_TO_NUMBER
} = require('../lib/pollTime');

describe('pollTime', () => {
  describe('parseTimeString', () => {
    it('should parse 12-hour AM/PM times', () => {
      const t1 = parseTimeString('9am');
      assert.equal(t1.hour, 9);
      assert.equal(t1.minute, 0);
      assert.equal(t1.formatted, '9am');
      assert.equal(t1.display, '9 AM');

      const t2 = parseTimeString('6:30pm');
      assert.equal(t2.hour, 18);
      assert.equal(t2.minute, 30);
      assert.equal(t2.formatted, '6:30pm');
      assert.equal(t2.display, '6:30 PM');

      const t3 = parseTimeString('12pm');
      assert.equal(t3.hour, 12);
      assert.equal(t3.minute, 0);
      assert.equal(t3.formatted, '12pm');

      const t4 = parseTimeString('12am');
      assert.equal(t4.hour, 0);
      assert.equal(t4.minute, 0);
      assert.equal(t4.formatted, '12am');
    });

    it('should parse 24-hour times without AM/PM', () => {
      const t = parseTimeString('19:30');
      assert.equal(t.hour, 19);
      assert.equal(t.minute, 30);
      assert.equal(t.formatted, '7:30pm');
      assert.equal(t.display, '7:30 PM');
      assert.equal(t.orLater, false);
    });

    it('should parse trailing + ("or later") while keeping formatted time clean', () => {
      const t1 = parseTimeString('8:30am+');
      assert.equal(t1.hour, 8);
      assert.equal(t1.minute, 30);
      assert.equal(t1.formatted, '8:30am');
      assert.equal(t1.display, '8:30 AM+');
      assert.equal(t1.orLater, true);

      const t2 = parseTimeString('7pm+');
      assert.equal(t2.hour, 19);
      assert.equal(t2.minute, 0);
      assert.equal(t2.formatted, '7pm');
      assert.equal(t2.display, '7 PM+');
      assert.equal(t2.orLater, true);

      const t3 = parseTimeString('19:00+');
      assert.equal(t3.hour, 19);
      assert.equal(t3.minute, 0);
      assert.equal(t3.formatted, '7pm');
      assert.equal(t3.display, '7 PM+');
      assert.equal(t3.orLater, true);
    });

    it('should parse compact 3- and 4-digit AM/PM times such as 330pm, 730am, and 1130am+', () => {
      const t1 = parseTimeString('330pm');
      assert.equal(t1.hour, 15);
      assert.equal(t1.minute, 30);
      assert.equal(t1.formatted, '3:30pm');
      assert.equal(t1.display, '3:30 PM');
      assert.equal(t1.orLater, false);

      const t2 = parseTimeString('730am');
      assert.equal(t2.hour, 7);
      assert.equal(t2.minute, 30);
      assert.equal(t2.formatted, '7:30am');
      assert.equal(t2.display, '7:30 AM');

      const t3 = parseTimeString('1130am+');
      assert.equal(t3.hour, 11);
      assert.equal(t3.minute, 30);
      assert.equal(t3.formatted, '11:30am');
      assert.equal(t3.display, '11:30 AM+');
      assert.equal(t3.orLater, true);

      // Bare 3/4-digit numbers without AM/PM must NOT be misparsed as times
      assert.equal(parseTimeString('330'), null);
      assert.equal(parseTimeString('2026'), null);
    });

    it('should return null for invalid time strings', () => {
      assert.equal(parseTimeString('abc'), null);
      assert.equal(parseTimeString(''), null);
      assert.equal(parseTimeString(null), null);
    });
  });

  describe('normalizeDayWord', () => {
    it('should normalize abbreviations to day numbers', () => {
      assert.equal(normalizeDayWord('sun'), 0);
      assert.equal(normalizeDayWord('mon'), 1);
      assert.equal(normalizeDayWord('tue'), 2);
      assert.equal(normalizeDayWord('wed'), 3);
      assert.equal(normalizeDayWord('thu'), 4);
      assert.equal(normalizeDayWord('fri'), 5);
      assert.equal(normalizeDayWord('sat'), 6);
    });

    it('should return null for unrecognized days', () => {
      assert.equal(normalizeDayWord('someday'), null);
    });
  });

  describe('WORD_TO_NUMBER', () => {
    it('should map words to numeric values', () => {
      assert.equal(WORD_TO_NUMBER.two, 2);
      assert.equal(WORD_TO_NUMBER.four, 4);
      assert.equal(WORD_TO_NUMBER.eight, 8);
      assert.equal(WORD_TO_NUMBER.twelve, 12);
      assert.equal(WORD_TO_NUMBER.sixteen, 16);
    });
  });

  describe('getSanJoseNow and getSanJoseParts', () => {
    it('should return current date in San Jose timezone', () => {
      const now = getSanJoseNow();
      assert.ok(now instanceof Date);
      assert.equal(Number.isNaN(now.getTime()), false);

      const parts = getSanJoseParts(now);
      assert.equal(typeof parts.year, 'number');
      assert.equal(typeof parts.month, 'number');
      assert.equal(typeof parts.day, 'number');
      assert.equal(typeof parts.hour, 'number');
      assert.equal(typeof parts.minute, 'number');
    });
  });

  describe('resolvePlayDateTime', () => {
    it('should resolve tomorrow 9am correctly', () => {
      const playAt = resolvePlayDateTime('tomorrow', '9am');
      assert.ok(playAt instanceof Date);
      const parts = getSanJoseParts(playAt);
      assert.equal(parts.hour, 9);
      assert.equal(parts.minute, 0);
    });

    it('should resolve compact AM/PM times like 330pm to 15:30 instead of 23:59', () => {
      const refNow = new Date('2026-12-11T10:00:00-08:00');
      const playAt = resolvePlayDateTime('Saturday', '330pm', refNow);
      const parts = getSanJoseParts(playAt);
      assert.equal(parts.hour, 15);
      assert.equal(parts.minute, 30);
    });
  });

  describe('parseMultiTimeSlots compact times', () => {
    it('parses comma-separated Sat/Sun compact times and tracks day context across slots', () => {
      const slots = parseMultiTimeSlots(
        'Sat 3pm, 330pm, 4pm, 430pm, 5pm, 530pm, 6pm, 630pm, 7pm+, Sun 7am, Sun 730am, Sun 8am+',
        null,
        null
      );
      assert.ok(Array.isArray(slots));
      assert.equal(slots.length, 12);
      assert.equal(slots[1].dayWord, 'Sat');
      assert.equal(slots[1].timeDisplay, '3:30 PM');
      assert.equal(slots[1].timeWord, '3:30pm');
      assert.equal(slots[8].timeDisplay, '7 PM+');
      assert.equal(slots[9].dayWord, 'Sun');
      assert.equal(slots[10].dayWord, 'Sun');
      assert.equal(slots[10].timeDisplay, '7:30 AM');
      assert.equal(slots[11].dayWord, 'Sun');
      assert.equal(slots[11].timeDisplay, '8 AM+');
    });
  });

  describe('matchTimeSlotsByQuery', () => {
    const slots = [
      { label: 'Saturday 8:30 AM', optionLabel: '8:30 AM (4 spots)', timeWord: '8:30am', timeDisplay: '8:30 AM', orLater: false },
      { label: 'Saturday 8:30 AM+', optionLabel: '8:30 AM+ (4 spots)', timeWord: '8:30am', timeDisplay: '8:30 AM+', orLater: true },
      { label: 'Saturday 7 PM+', optionLabel: '7 PM+', timeWord: '7pm', timeDisplay: '7 PM+', orLater: true }
    ];

    it('prefers exact + vs non-+ match when both exist at the same clock time', () => {
      const exactPlus = matchTimeSlotsByQuery(slots, '8:30am+');
      assert.equal(exactPlus.length, 1);
      assert.equal(exactPlus[0].timeDisplay, '8:30 AM+');

      const exactPlain = matchTimeSlotsByQuery(slots, '8:30am');
      assert.equal(exactPlain.length, 1);
      assert.equal(exactPlain[0].timeDisplay, '8:30 AM');
    });

    it('matches 24h+ query and falls back cleanly when only + slot exists at that time', () => {
      const slotsOnlyPlus = parseMultiTimeSlots('Saturday 8:30am+, 7pm+', 'Saturday', 4);
      assert.equal(matchTimeSlotsByQuery(slotsOnlyPlus, '19:00+')[0].timeDisplay, '7 PM+');
      assert.equal(matchTimeSlotsByQuery(slotsOnlyPlus, '8:30am')[0].timeDisplay, '8:30 AM+');
      assert.equal(matchTimeSlotsByQuery(slotsOnlyPlus, '8:30 AM+')[0].timeDisplay, '8:30 AM+');
    });
  });
});
