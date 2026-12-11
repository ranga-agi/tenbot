const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const weather = require('../lib/weather');
const { routeCommand, executeTool } = require('../lib/commands/index');
const groupsConfig = require('../lib/groupsConfig');

function createMockForecast({
  date = '2026-12-01',
  hourlyOverrides = {},
  sunset = '2026-12-01T16:51'
} = {}) {
  const days = [
    {
      date,
      maxTemp: 62,
      minTemp: 46,
      rainChance: 15,
      weatherCode: 2,
      condition: 'Partly cloudy',
      sunrise: `${date}T07:04`,
      sunset,
      sunriseDecimal: 7.07,
      sunsetDecimal: 16.85
    },
    {
      date: '2026-12-02',
      maxTemp: 59,
      minTemp: 44,
      rainChance: 40,
      weatherCode: 61,
      condition: 'Slight rain',
      sunrise: '2026-12-02T07:05',
      sunset: '2026-12-02T16:51',
      sunriseDecimal: 7.08,
      sunsetDecimal: 16.85
    },
    {
      date: '2026-12-03',
      maxTemp: 64,
      minTemp: 47,
      rainChance: 5,
      weatherCode: 0,
      condition: 'Clear sky',
      sunrise: '2026-12-03T07:06',
      sunset: '2026-12-03T16:51',
      sunriseDecimal: 7.1,
      sunsetDecimal: 16.85
    }
  ];

  const hourly = [];
  for (const d of days) {
    for (let h = 0; h < 24; h++) {
      const ov = (d.date === date && hourlyOverrides[h]) ? hourlyOverrides[h] : {};
      hourly.push({
        time: `${d.date}T${String(h).padStart(2, '0')}:00`,
        date: d.date,
        hour: h,
        temp: 55,
        feelsLike: 53,
        rainChance: 5,
        precipIn: 0,
        windMph: 6,
        gustMph: 10,
        weatherCode: h >= 17 ? 1 : 2,
        condition: h >= 17 ? 'Mainly clear' : 'Partly cloudy',
        cloudCover: 20,
        ...ov
      });
    }
  }

  return {
    label: 'San Jose, California, United States',
    timezone: 'America/Los_Angeles',
    days,
    hourly
  };
}

describe('weather hourly infographic & poll integration', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    if (weather._weatherAlertCache) weather._weatherAlertCache.clear();
  });

  it('parseWeatherQuery separates day/date queries from city names without mangling Sun Valley', () => {
    const now = new Date('2026-12-01T14:00:00-08:00');
    assert.deepEqual(weather.parseWeatherQuery('', now), {
      location: null,
      targetDateKey: null,
      dayQueryLabel: null,
      timeRange: null
    });

    const tom = weather.parseWeatherQuery('tomorrow Sunnyvale', now);
    assert.equal(tom.location, 'Sunnyvale');
    assert.equal(tom.targetDateKey, '2026-12-02');
    assert.equal(tom.timeRange, null);

    const fri = weather.parseWeatherQuery('Friday', now);
    assert.equal(fri.location, null);
    assert.equal(fri.targetDateKey, '2026-12-04');

    const sunValley = weather.parseWeatherQuery('Sun Valley', now);
    assert.equal(sunValley.location, 'Sun Valley');
    assert.equal(sunValley.targetDateKey, null);

    const range1 = weather.parseWeatherQuery('tomorrow 6-8pm Sunnyvale', now);
    assert.equal(range1.location, 'Sunnyvale');
    assert.equal(range1.targetDateKey, '2026-12-02');
    assert.equal(range1.timeRange.startHourDecimal, 18);
    assert.equal(range1.timeRange.endHourDecimal, 20);
    assert.equal(range1.timeRange.label, '6:00 PM – 8:00 PM');

    const range2 = weather.parseWeatherQuery('11-1pm Toronto', now);
    assert.equal(range2.location, 'Toronto');
    assert.equal(range2.timeRange.startHourDecimal, 11);
    assert.equal(range2.timeRange.endHourDecimal, 13);

    const range3 = weather.parseWeatherQuery('between 8:30am and 10:30am 12/05', now);
    assert.equal(range3.targetDateKey, '2026-12-05');
    assert.equal(range3.location, null);
    assert.equal(range3.timeRange.startHourDecimal, 8.5);
    assert.equal(range3.timeRange.endHourDecimal, 10.5);

    const range4 = weather.parseWeatherQuery('18:00-20:00', now);
    assert.equal(range4.timeRange.startHourDecimal, 18);
    assert.equal(range4.timeRange.endHourDecimal, 20);

    const single = weather.parseWeatherQuery('7pm', now);
    assert.equal(single.timeRange.startHourDecimal, 19);
    assert.equal(single.timeRange.endHourDecimal, 20.5);
    assert.equal(single.timeRange.isSingleTime, true);

    const qMonthDay1 = weather.parseWeatherQuery('Dec 3', now);
    assert.equal(qMonthDay1.targetDateKey, '2026-12-03');
    assert.equal(qMonthDay1.location, null);

    const qMonthDay2 = weather.parseWeatherQuery('December 5th 6pm-8pm Sunnyvale', now);
    assert.equal(qMonthDay2.targetDateKey, '2026-12-05');
    assert.equal(qMonthDay2.timeRange.startHourDecimal, 18);
    assert.equal(qMonthDay2.timeRange.endHourDecimal, 20);
    assert.equal(qMonthDay2.location, 'Sunnyvale');

    const qMonthDay3 = weather.parseWeatherQuery('4 Jan SCVCC', new Date('2026-12-20T18:00:00Z'));
    assert.equal(qMonthDay3.targetDateKey, '2027-01-04');
    assert.equal(qMonthDay3.location, 'SCVCC');

    const qMonthDay4 = weather.parseWeatherQuery('May 6pm', now);
    assert.equal(qMonthDay4.targetDateKey, null);
    assert.equal(qMonthDay4.timeRange.startHourDecimal, 18);

    const qMonthDayInvalid = weather.parseWeatherQuery('Feb 30', now);
    assert.equal(qMonthDayInvalid.targetDateKey, null);
  });

  it('getForecast requests °F, mph, inches, and 7-day hourly data from Open-Meteo', async () => {
    const requestedUrls = [];
    const mockFetch = async (url) => {
      requestedUrls.push(url);
      if (url.includes('geocoding-api.open-meteo.com')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ latitude: 37.3382, longitude: -121.8863, name: 'San Jose', admin1: 'California', country: 'United States', timezone: 'America/Los_Angeles' }]
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          timezone: 'America/Los_Angeles',
          daily: {
            time: ['2026-12-01'],
            temperature_2m_max: [63],
            temperature_2m_min: [47],
            precipitation_probability_max: [10],
            weather_code: [1],
            sunrise: ['2026-12-01T07:04'],
            sunset: ['2026-12-01T16:51']
          },
          hourly: {
            time: ['2026-12-01T18:00', '2026-12-01T19:00'],
            temperature_2m: [58, 55],
            apparent_temperature: [56, 53],
            precipitation_probability: [5, 10],
            precipitation: [0, 0],
            wind_speed_10m: [7, 8],
            wind_gusts_10m: [11, 13],
            weather_code: [1, 0],
            cloud_cover: [15, 5]
          }
        })
      };
    };

    const forecast = await weather.getForecast('San Jose, CA', { fetchImpl: mockFetch });
    assert.equal(requestedUrls.length, 2);
    assert.match(requestedUrls[1], /temperature_unit=fahrenheit/);
    assert.match(requestedUrls[1], /wind_speed_unit=mph/);
    assert.match(requestedUrls[1], /precipitation_unit=inch/);
    assert.match(requestedUrls[1], /hourly=/);
    assert.match(requestedUrls[1], /forecast_days=7/);
    assert.equal(forecast.hourly.length, 2);
    assert.equal(forecast.hourly[1].temp, 55);
    assert.equal(forecast.days[0].sunsetDecimal > 16, true);
  });

  it('extractPollPlayWindows and buildHourlyWeatherView highlight single-time and multi-time polls', () => {
    const forecast = createMockForecast({
      hourlyOverrides: {
        19: { temp: 56, rainChance: 10, windMph: 8, gustMph: 12 },
        20: { temp: 54, rainChance: 10, windMph: 7, gustMph: 11 }
      }
    });

    const activePolls = new Map([
      ['other_chat', { remoteJid: 'other@g.us', status: 'active', playAt: '2026-12-01T17:00:00Z' }],
      ['stopped_poll', { remoteJid: 'chat@g.us', status: 'stopped', playAt: '2026-12-02T03:00:00.000Z' }],
      ['poll_single', {
        remoteJid: 'chat@g.us',
        title: 'Tuesday 7pm Tennis',
        status: 'active',
        size: 8,
        bookingDuration: 90,
        playAt: '2026-12-02T03:00:00.000Z' // Dec 1 7:00 PM PST
      }]
    ]);

    const view = weather.buildHourlyWeatherView(forecast, {
      activePolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T14:00:00-08:00').getTime()
    });

    assert.equal(view.pollWindows.length, 1);
    assert.equal(view.pollWindows[0].pollId, 'poll_single');
    assert.equal(view.verdict.label, 'GOOD FOR TENNIS');
    const playHours = view.hours.filter((h) => h.inPlayWindow).map((h) => h.hour);
    assert.deepEqual(playHours, [19, 20]);
    assert.deepEqual(view.hours.map((h) => h.hour), [17, 18, 19, 20, 21, 22]);

    // Multi-time poll on same day
    const multiPolls = new Map([
      ['poll_multi', {
        remoteJid: 'chat@g.us',
        title: 'Multi-Time Tennis',
        type: 'multi_time',
        status: 'active',
        bookingDuration: 60,
        timeSlots: [
          { status: 'active', timeDisplay: '9:00 AM', playAtMs: new Date('2026-12-01T09:00:00-08:00').getTime(), size: 4 },
          { status: 'active', timeDisplay: '5:00 PM', playAtMs: new Date('2026-12-01T17:00:00-08:00').getTime(), size: 8 }
        ]
      }]
    ]);

    const multiWindows = weather.extractPollPlayWindows(multiPolls, 'chat@g.us', {
      nowMs: new Date('2026-12-01T08:00:00-08:00').getTime()
    });
    assert.equal(multiWindows.length, 2);
    assert.equal(multiWindows[0].shortTimeLabel, '9:00 AM');
    assert.equal(multiWindows[1].shortTimeLabel, '5:00 PM');

    // Resolved polls/slots whose play time has not yet passed should be included; expired ones excluded
    const resolvedPolls = new Map([
      ['poll_resolved_upcoming', {
        remoteJid: 'chat@g.us',
        title: 'Resolved Evening Match',
        status: 'resolved',
        size: 8,
        bookingDuration: 90,
        playAt: '2026-12-02T03:00:00.000Z' // Dec 1 7:00 PM PST
      }],
      ['poll_resolved_past', {
        remoteJid: 'chat@g.us',
        title: 'Resolved Morning Match',
        status: 'resolved',
        size: 4,
        bookingDuration: 90,
        playAt: '2026-12-01T17:00:00.000Z' // Dec 1 9:00 AM PST (already ended)
      }],
      ['poll_multi_resolved', {
        remoteJid: 'chat@g.us',
        title: 'Multi Resolved',
        type: 'multi_time',
        status: 'resolved',
        bookingDuration: 60,
        timeSlots: [
          { status: 'resolved', timeDisplay: '5:00 PM', playAtMs: new Date('2026-12-01T17:00:00-08:00').getTime(), size: 4 },
          { status: 'stopped', timeDisplay: '6:00 PM', playAtMs: new Date('2026-12-01T18:00:00-08:00').getTime(), size: 4 }
        ]
      }]
    ]);

    const resolvedWindows = weather.extractPollPlayWindows(resolvedPolls, 'chat@g.us', {
      nowMs: new Date('2026-12-01T16:30:00-08:00').getTime()
    });
    assert.equal(resolvedWindows.length, 2);
    assert.equal(resolvedWindows[0].shortTimeLabel, '5:00 PM');
    assert.equal(resolvedWindows[1].pollId, 'poll_resolved_upcoming');
  });

  it('picks upcoming uncreated play windows from recurringPolls (respecting skips, pauses, multi-time, and posted instances)', () => {
    const nowMs = new Date('2026-12-01T18:00:00-08:00').getTime(); // Tue Dec 1, 2026 6:00 PM PST
    const activePolls = new Map([
      ['p_tue', {
        remoteJid: 'chat@g.us',
        scheduleId: 'rec_weeknights',
        title: 'Weeknight Doubles',
        status: 'resolved',
        size: 8,
        bookingDuration: 90,
        playAt: '2026-12-02T03:00:00.000Z' // Tue Dec 1 7:00 PM PST (already created & resolved)
      }]
    ]);
    const recurringPolls = new Map([
      ['rec_weeknights', {
        id: 'rec_weeknights',
        remoteJid: 'chat@g.us',
        title: 'Weeknight Doubles',
        size: 8,
        matchHour: 19,
        matchMinute: 0,
        bookingDuration: 90,
        daysList: [1, 2, 3, 4, 5], // Mon-Fri
        enabled: true,
        skippedMatchDates: ['2026-12-03'], // Skip Thu Dec 3
        postedMatchDates: ['2026-12-01']
      }],
      ['rec_weekend_multi', {
        id: 'rec_weekend_multi',
        remoteJid: 'chat@g.us',
        title: 'Weekend Sessions',
        type: 'multi_time',
        isMultiTime: true,
        bookingDuration: 60,
        daysList: [0, 6], // Sun, Sat
        enabled: false,
        pausedUntil: '2026-12-05', // Resumes Sat Dec 5
        timeSlots: [
          { dayWord: 'Saturday', hour: 8, minute: 30, timeDisplay: '8:30 AM', size: 4 },
          { dayWord: 'Sunday', hour: 16, minute: 0, timeDisplay: '4:00 PM', size: 8 }
        ]
      }],
      ['rec_paused_forever', {
        id: 'rec_paused_forever',
        remoteJid: 'chat@g.us',
        title: 'Paused Poll',
        size: 4,
        matchHour: 12,
        matchMinute: 0,
        daysList: [3],
        enabled: false
      }],
      ['rec_onetime_future', {
        id: 'rec_onetime_future',
        remoteJid: 'chat@g.us',
        title: 'Friday Night Lights',
        oneTime: true,
        targetMatchDateKey: '2026-12-04',
        size: 12,
        matchHour: 20,
        matchMinute: 0,
        bookingDuration: 90,
        daysList: [5],
        enabled: true
      }]
    ]);

    const forecast = createMockForecast();
    const wedView = weather.buildHourlyWeatherView(forecast, {
      activePolls,
      recurringPolls,
      chatId: 'chat@g.us',
      targetDateKey: '2026-12-02', // Wed Dec 2 (instance not created yet)
      nowMs
    });
    assert.equal(wedView.pollWindows.length, 1);
    assert.equal(wedView.pollWindows[0].isRecurringUpcoming, true);
    assert.equal(wedView.pollWindows[0].shortTimeLabel, '7:00 PM');
    const { svg: wedSvg } = weather.renderWeatherInfographic(wedView, { returnSvg: true });
    assert.match(wedSvg, /UPCOMING POLL: Weeknight Doubles/);

    const allWindows = weather.extractPollPlayWindows(activePolls, 'chat@g.us', {
      recurringPolls,
      nowMs,
      forecastDateKeys: ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']
    });
    // Expect:
    // - Tue 12/01 7pm (concrete resolved poll from activePolls, not duplicated)
    // - Wed 12/02 7pm (rec_weeknights)
    // - Thu 12/03 skipped
    // - Fri 12/04 7pm (rec_weeknights) + Fri 12/04 8pm (rec_onetime_future)
    // - Sat 12/05 8:30am (rec_weekend_multi Saturday slot only; Sunday 4pm filtered out on Sat)
    // - Sun 12/06 4:00pm (rec_weekend_multi Sunday slot only)
    // - Mon 12/07 7pm (rec_weeknights)
    const summaryKeys = allWindows.map((w) => `${w.dateKey}@${w.shortTimeLabel}:${w.isRecurringUpcoming ? 'rec' : 'live'}`);
    assert.deepEqual(summaryKeys, [
      '2026-12-01@7:00 PM:live',
      '2026-12-02@7:00 PM:rec',
      '2026-12-04@7:00 PM:rec',
      '2026-12-04@8:00 PM:rec',
      '2026-12-05@8:30 AM:rec',
      '2026-12-06@4:00 PM:rec',
      '2026-12-07@7:00 PM:rec'
    ]);
  });

  it('flags WET COURT RISK when prior hours had rain even if play hour is dry', () => {
    const forecast = createMockForecast({
      hourlyOverrides: {
        16: { rainChance: 70, precipIn: 0.08, weatherCode: 61, condition: 'Slight rain' },
        19: { temp: 55, rainChance: 10, precipIn: 0, windMph: 5, gustMph: 9 },
        20: { temp: 53, rainChance: 5, precipIn: 0, windMph: 5, gustMph: 8 }
      }
    });

    const activePolls = new Map([[
      'poll_wet',
      {
        remoteJid: 'chat@g.us',
        title: 'Evening Match',
        status: 'active',
        bookingDuration: 90,
        playAt: '2026-12-02T03:00:00.000Z'
      }
    ]]);

    const view = weather.buildHourlyWeatherView(forecast, {
      activePolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T14:00:00-08:00').getTime()
    });

    assert.equal(view.summary.wetCourtRisk, true);
    assert.equal(view.verdict.label, 'WET COURT RISK');
  });

  it('renderWeatherInfographic produces a valid PNG Buffer', () => {
    const forecast = createMockForecast();
    const activePolls = new Map([[
      'poll_png',
      {
        remoteJid: 'chat@g.us',
        title: '🎾 Singles & Doubles',
        status: 'active',
        size: 8,
        bookingDuration: 90,
        playAt: '2026-12-02T03:00:00.000Z'
      }
    ]]);
    const view = weather.buildHourlyWeatherView(forecast, {
      activePolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T14:00:00-08:00').getTime()
    });

    assert.equal(weather.BUNDLED_FONT_FILES.length, 4);

    const { svg } = weather.renderWeatherInfographic(view, { returnSvg: true });
    assert.match(svg, /Singles &amp; Doubles/);
    assert.doesNotMatch(svg, /🎾/);
    assert.match(svg, /55°/);
    assert.match(svg, /PRECIPITATION/);
    assert.match(svg, /stroke="#818cf8"/);
    assert.doesNotMatch(svg, /url\(#precipFill\)/);
    assert.match(svg, />100%</);
    assert.match(svg, />50%</);
    assert.match(svg, />0%</);
    assert.match(svg, />0\.10"</);
    assert.match(svg, />0\.05"</);
    assert.match(svg, />0\.00"</);
    assert.match(svg, /Rain in\/hr \(bars\) • 0\.00&quot; total/);
    assert.match(svg, /font-size="24"/);
    assert.match(svg, /font-size="26"/);
    assert.match(svg, /font-size="31"/);
    assert.match(svg, /font-size="21"/);

    const png = weather.renderWeatherInfographic(view, { loadSystemFonts: false });
    assert.equal(Buffer.isBuffer(png), true);
    assert.equal(png.slice(0, 4).toString('hex'), '89504e47');
    assert.ok(png.length > 10000);

    const noFontPng = weather.renderWeatherInfographic(view, {
      loadSystemFonts: false,
      fontFiles: []
    });
    assert.ok(
      png.length > noFontPng.length + 25000,
      `expected bundled fonts to render text (${png.length} vs ${noFontPng.length} bytes)`
    );

    // Rainy forecast includes both probability curve and hourly rainfall amount bars/labels
    const rainyForecast = createMockForecast({
      hourlyOverrides: {
        17: { rainChance: 15, precipIn: 0 },
        18: { rainChance: 45, precipIn: 0.03, weatherCode: 61, condition: 'Slight rain' },
        19: { rainChance: 80, precipIn: 0.12, weatherCode: 63, condition: 'Moderate rain' },
        20: { rainChance: 65, precipIn: 0.07, weatherCode: 61, condition: 'Slight rain' },
        21: { rainChance: 25, precipIn: 0.003, weatherCode: 51, condition: 'Light drizzle' },
        22: { rainChance: 10, precipIn: 0 }
      }
    });
    const rainyView = weather.buildHourlyWeatherView(rainyForecast, {
      activePolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T14:00:00-08:00').getTime()
    });
    const { svg: rainySvg } = weather.renderWeatherInfographic(rainyView, { returnSvg: true });
    assert.match(rainySvg, /Rain in\/hr \(bars\)/);
    assert.match(rainySvg, /0\.22&quot; total/);
    assert.match(rainySvg, /0\.12"/);
    assert.match(rainySvg, /&lt;0\.01"/);
    assert.match(rainySvg, /fill="#c084fc"/);
    const rainyPng = weather.renderWeatherInfographic(rainyView, { loadSystemFonts: false });
    assert.equal(rainyPng.slice(0, 4).toString('hex'), '89504e47');
  });

  it('supports explicit time range in buildHourlyWeatherView and infographic rendering', () => {
    const forecast = createMockForecast({
      hourlyOverrides: {
        8: { temp: 49, rainChance: 30, windMph: 10, gustMph: 16 },
        9: { temp: 52, rainChance: 25, windMph: 12, gustMph: 18 },
        19: { temp: 60, rainChance: 0, windMph: 4, gustMph: 6 }
      }
    });
    const parsed = weather.parseWeatherQuery('8am-10am', new Date('2026-12-01T07:00:00-08:00'));
    const view = weather.buildHourlyWeatherView(forecast, {
      timeRange: parsed.timeRange,
      nowMs: new Date('2026-12-01T07:00:00-08:00').getTime()
    });

    assert.equal(view.pollWindows.length, 1);
    assert.equal(view.pollWindows[0].isCustomTimeRange, true);
    assert.deepEqual(view.hours.map((h) => h.hour), [6, 7, 8, 9, 10, 11]);
    assert.deepEqual(view.hours.filter((h) => h.inPlayWindow).map((h) => h.hour), [8, 9]);
    assert.equal(view.summary.minTemp, 49);
    assert.equal(view.summary.maxTemp, 52);
    assert.equal(view.summary.maxRainChance, 30);

    const { svg } = weather.renderWeatherInfographic(view, { returnSvg: true });
    assert.match(svg, /WINDOW TEMP/);
    assert.match(svg, /TIME WINDOW: 8:00 AM – 10:00 AM/);
  });

  it('handles partial-day hourly arrays starting mid-day (e.g. hours 8..23) without returning an empty graph', () => {
    const full = createMockForecast();
    const partial = {
      ...full,
      hourly: full.hourly.filter((h) => h.date !== '2026-12-01' || h.hour >= 8)
    };
    const parsed = weather.parseWeatherQuery('7pm', new Date('2026-12-01T14:27:00-08:00'));
    const view = weather.buildHourlyWeatherView(partial, {
      timeRange: parsed.timeRange,
      nowMs: new Date('2026-12-01T14:27:00-08:00').getTime()
    });
    assert.deepEqual(view.hours.map((h) => h.hour), [17, 18, 19, 20, 21, 22]);
    assert.deepEqual(view.hours.filter((h) => h.inPlayWindow).map((h) => h.hour), [19, 20]);
  });

  it('limits chart range to 2h before first play window and 2h after last play window', () => {
    const forecast = createMockForecast();
    const eveningPolls = new Map([[
      'p_8pm',
      { remoteJid: 'chat@g.us', title: '8pm Courts', status: 'active', bookingDuration: 90, playAt: '2026-12-01T20:00:00-08:00' }
    ]]);
    const eveningView = weather.buildHourlyWeatherView(forecast, {
      activePolls: eveningPolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T14:00:00-08:00').getTime()
    });
    assert.deepEqual(eveningView.hours.map((h) => h.hour), [18, 19, 20, 21, 22, 23]);

    // Multi-window span (9:00 AM – 10:00 AM and 5:00 PM – 6:30 PM) -> 7:00 AM through 8:30 PM (7..20 = 14 cols)
    const dualPolls = new Map([[
      'p_dual',
      {
        remoteJid: 'chat@g.us',
        title: 'Dual Sessions',
        type: 'multi_time',
        status: 'active',
        bookingDuration: 60,
        timeSlots: [
          { status: 'active', timeDisplay: '9:00 AM', playAtMs: new Date('2026-12-01T09:00:00-08:00').getTime(), size: 4 },
          { status: 'active', timeDisplay: '5:00 PM', playAtMs: new Date('2026-12-01T17:00:00-08:00').getTime(), size: 4 }
        ]
      }
    ]]);
    const dualView = weather.buildHourlyWeatherView(forecast, {
      activePolls: dualPolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T07:00:00-08:00').getTime()
    });
    assert.deepEqual(dualView.hours.map((h) => h.hour), [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const { svg: dualSvg } = weather.renderWeatherInfographic(dualView, { returnSvg: true });
    assert.match(dualSvg, /font-size="20"/);
    const dualPng = weather.renderWeatherInfographic(dualView, { loadSystemFonts: false });
    assert.equal(dualPng.slice(0, 4).toString('hex'), '89504e47');
  });

  it('shows remaining hours today through 10pm when no play windows remain today, rolling after 10pm', () => {
    const forecast = createMockForecast({
      hourlyOverrides: {
        18: { temp: 60, rainChance: 5, windMph: 6, gustMph: 10 },
        19: { temp: 57, rainChance: 5, windMph: 5, gustMph: 9 },
        20: { temp: 54, rainChance: 10, windMph: 4, gustMph: 8 },
        21: { temp: 52, rainChance: 10, windMph: 4, gustMph: 7 },
        22: { temp: 50, rainChance: 15, windMph: 3, gustMph: 6 }
      }
    });

    // Today had a morning poll (already ended), tomorrow (Wed Dec 2) has a recurring 7pm poll
    const activePolls = new Map([[
      'p_morning_done',
      {
        remoteJid: 'chat@g.us',
        title: 'Morning Singles',
        status: 'resolved',
        bookingDuration: 90,
        playAt: '2026-12-01T09:00:00-08:00'
      }
    ]]);
    const recurringPolls = new Map([[
      'rec_wed',
      {
        id: 'rec_wed',
        remoteJid: 'chat@g.us',
        title: 'Wednesday Night Hit',
        size: 8,
        matchHour: 19,
        matchMinute: 0,
        bookingDuration: 90,
        daysList: [3], // Wednesday
        enabled: true
      }
    ]]);

    // At 6:28 PM with no play windows remaining today -> stay on today, show 6pm..10pm
    const eveningView = weather.buildHourlyWeatherView(forecast, {
      activePolls,
      recurringPolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T18:28:00-08:00').getTime()
    });
    assert.equal(eveningView.targetDateKey, '2026-12-01');
    assert.equal(eveningView.pollWindows.length, 0);
    assert.deepEqual(eveningView.hours.map((h) => h.hour), [18, 19, 20, 21, 22]);
    assert.equal(eveningView.otherPollWindows.length, 1);
    assert.equal(eveningView.otherPollWindows[0].dateKey, '2026-12-02');
    const { svg: eveningSvg } = weather.renderWeatherInfographic(eveningView, { returnSvg: true });
    assert.match(eveningSvg, /Next poll: Wed 7:00 PM/);
    assert.match(eveningSvg, /10p/);

    // If today DOES have a remaining 8pm poll at 6:28pm -> still picks today and highlights it
    const withTonightPoll = new Map(activePolls);
    withTonightPoll.set('p_tonight', {
      remoteJid: 'chat@g.us',
      title: 'Tonight 8pm Hit',
      status: 'active',
      bookingDuration: 90,
      playAt: '2026-12-01T20:00:00-08:00'
    });
    const tonightView = weather.buildHourlyWeatherView(forecast, {
      activePolls: withTonightPoll,
      recurringPolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T18:28:00-08:00').getTime()
    });
    assert.equal(tonightView.targetDateKey, '2026-12-01');
    assert.equal(tonightView.pollWindows.length, 1);
    assert.equal(tonightView.pollWindows[0].shortTimeLabel, '8:00 PM');

    // After 10pm (e.g. 10:15 PM) with no play windows remaining today -> rolls to upcoming poll day
    const lateView = weather.buildHourlyWeatherView(forecast, {
      activePolls,
      recurringPolls,
      chatId: 'chat@g.us',
      nowMs: new Date('2026-12-01T22:15:00-08:00').getTime()
    });
    assert.equal(lateView.targetDateKey, '2026-12-02');
    assert.equal(lateView.pollWindows.length, 1);
    assert.equal(lateView.pollWindows[0].shortTimeLabel, '7:00 PM');
  });

  it('!weather command returns { image, caption } and get_weather tool sends infographic to sock', async () => {
    global.fetch = async (url) => {
      if (url.includes('geocoding-api.open-meteo.com')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ latitude: 37.3382, longitude: -121.8863, name: 'San Jose', admin1: 'California', country: 'United States', timezone: 'America/Los_Angeles' }]
          })
        };
      }
      const baseHour = new Date();
      const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(baseHour);
      return {
        ok: true,
        json: async () => ({
          timezone: 'America/Los_Angeles',
          daily: {
            time: [todayKey],
            temperature_2m_max: [65],
            temperature_2m_min: [48],
            precipitation_probability_max: [10],
            weather_code: [1],
            sunrise: [`${todayKey}T07:04`],
            sunset: [`${todayKey}T16:51`]
          },
          hourly: {
            time: Array.from({ length: 24 }, (_, h) => `${todayKey}T${String(h).padStart(2, '0')}:00`),
            temperature_2m: Array.from({ length: 24 }, () => 58),
            apparent_temperature: Array.from({ length: 24 }, () => 56),
            precipitation_probability: Array.from({ length: 24 }, () => 10),
            precipitation: Array.from({ length: 24 }, () => 0),
            wind_speed_10m: Array.from({ length: 24 }, () => 7),
            wind_gusts_10m: Array.from({ length: 24 }, () => 12),
            weather_code: Array.from({ length: 24 }, () => 1),
            cloud_cover: Array.from({ length: 24 }, () => 15)
          }
        })
      };
    };

    const dummyContext = {
      chatHistories: new Map(),
      groupMetadataCache: new Map(),
      messageStore: new Map(),
      activePolls: new Map(),
      latestPollIdByChat: new Map(),
      recurringPolls: new Map(),
      persistPolls: () => {},
      nameFor: (jid) => jid || 'Someone'
    };

    const cmdRes = await routeCommand(null, '!weather', 'chat@g.us', 'Alice', {}, dummyContext);
    assert.equal(typeof cmdRes, 'object');
    assert.equal(Buffer.isBuffer(cmdRes.image), true);
    assert.equal(cmdRes.image.slice(0, 4).toString('hex'), '89504e47');
    assert.equal(cmdRes.caption, undefined);

    const pollTimeIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const pollContext = {
      ...dummyContext,
      activePolls: new Map([['p1', { remoteJid: 'chat@g.us', title: 'Evening Hit', status: 'active', bookingDuration: 90, playAt: pollTimeIso }]])
    };
    const pollCmdRes = await routeCommand(null, '!weather', 'chat@g.us', 'Alice', {}, pollContext);
    assert.equal(Buffer.isBuffer(pollCmdRes.image), true);
    assert.equal(pollCmdRes.caption, undefined);

    const recurringContext = {
      ...dummyContext,
      recurringPolls: new Map([
        ['rec_1', { id: 'rec_1', remoteJid: 'chat@g.us', title: 'Tomorrow Hit', size: 8, matchHour: 19, matchMinute: 0, bookingDuration: 90, daysList: [0, 1, 2, 3, 4, 5, 6], enabled: true }]
      ])
    };
    const recCmdRes = await routeCommand(null, '!weather tomorrow', 'chat@g.us', 'Alice', {}, recurringContext);
    assert.equal(Buffer.isBuffer(recCmdRes.image), true);

    const rangeCmdRes = await routeCommand(null, '!weather 6pm-8pm San Jose, CA', 'chat@g.us', 'Alice', {}, pollContext);
    assert.equal(Buffer.isBuffer(rangeCmdRes.image), true);

    const sent = [];
    const mockSock = {
      sendMessage: async (jid, payload) => {
        sent.push({ jid, payload });
        return { key: { id: 'w1' } };
      }
    };

    const toolRes = await executeTool(
      mockSock,
      'chat@g.us',
      'Alice',
      { name: 'get_weather', input: { location: 'San Jose, CA' } },
      { key: { remoteJid: 'chat@g.us', participant: 'alice@s.whatsapp.net' } },
      dummyContext
    );
    assert.equal(sent.length, 1);
    assert.equal(Buffer.isBuffer(sent[0].payload.image), true);
    assert.equal(sent[0].payload.caption, undefined);
    assert.match(toolRes, /Hourly weather infographic image has been sent/);

    const toolRangeRes = await executeTool(
      mockSock, 'chat@g.us', 'Alice',
      { name: 'get_weather', input: { location: 'San Jose, CA', time_range: '8am-10am' } },
      { key: { remoteJid: 'chat@g.us', participant: 'alice@s.whatsapp.net' } }, dummyContext
    );
    assert.equal(sent.length, 2);
    assert.match(toolRangeRes, /Hourly weather infographic image has been sent/);
  });

  it('parseWeatherQuery recognizes best/weekend window finder queries', () => {
    const now = new Date('2026-12-01T14:00:00-08:00');
    const b1 = weather.parseWeatherQuery('best', now);
    assert.equal(b1.isBestWindows, true);
    assert.equal(b1.bestScope, 'upcoming');
    assert.equal(b1.location, null);

    const b2 = weather.parseWeatherQuery('weekend', now);
    assert.equal(b2.isBestWindows, true);
    assert.equal(b2.bestScope, 'weekend');

    const b3 = weather.parseWeatherQuery('best Friday Sunnyvale', now);
    assert.equal(b3.isBestWindows, true);
    assert.equal(b3.bestScope, 'day');
    assert.equal(b3.targetDateKey, '2026-12-04');
    assert.equal(b3.location, 'Sunnyvale');
  });

  it('getAirQuality attaches hourly us_aqi and getForecast exposes tennis fields', async () => {
    global.fetch = async (url) => {
      if (url.includes('geocoding-api.open-meteo.com')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ latitude: 37.3382, longitude: -121.8863, name: 'San Jose', admin1: 'California', country: 'United States', timezone: 'America/Los_Angeles' }]
          })
        };
      }
      if (url.includes('air-quality-api.open-meteo.com')) {
        return {
          ok: true,
          json: async () => ({
            hourly: {
              time: ['2026-12-01T17:00', '2026-12-01T18:00'],
              us_aqi: [45, 112]
            }
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          timezone: 'America/Los_Angeles',
          daily: {
            time: ['2026-12-01'],
            temperature_2m_max: [65],
            temperature_2m_min: [48],
            precipitation_probability_max: [10],
            weather_code: [1],
            sunrise: ['2026-12-01T07:04'],
            sunset: ['2026-12-01T16:51']
          },
          hourly: {
            time: ['2026-12-01T17:00', '2026-12-01T18:00'],
            temperature_2m: [58, 55],
            apparent_temperature: [56, 53],
            precipitation_probability: [5, 10],
            precipitation: [0, 0],
            wind_speed_10m: [7, 5],
            wind_gusts_10m: [12, 9],
            wind_direction_10m: [315, 270],
            dew_point_2m: [50, 52.5],
            relative_humidity_2m: [75, 92],
            uv_index: [1.2, 0],
            shortwave_radiation: [120, 0],
            weather_code: [1, 1],
            cloud_cover: [10, 10]
          }
        })
      };
    };

    const forecast = await weather.getForecast('San Jose, CA');
    assert.equal(forecast.hourly[0].windDirDeg, 315);
    assert.equal(forecast.hourly[0].windDirLabel, 'NW');
    assert.equal(forecast.hourly[1].windDirLabel, 'W');
    assert.equal(forecast.hourly[1].dewPoint, 52.5);
    assert.equal(forecast.hourly[1].solarWm2, 0);

    const aqiMap = await weather.getAirQuality(forecast);
    weather.attachAirQualityToForecast(forecast, aqiMap);
    assert.equal(forecast.hourly[0].aqi, 45);
    assert.equal(forecast.hourly[1].aqi, 112);
  });

  it('detects dew slickness, solar court drying, AQI verdict, UV/lights/cold tips', () => {
    // 1. Evening dew risk + lights needed
    const dewForecast = createMockForecast({
      hourlyOverrides: {
        19: { temp: 52, dewPoint: 50, humidity: 93, solarWm2: 0, windMph: 4, windDirDeg: 300, windDirLabel: 'NW', aqi: 42 },
        20: { temp: 50, dewPoint: 48.5, humidity: 94, solarWm2: 0, windMph: 3, windDirDeg: 280, windDirLabel: 'W', aqi: 45 }
      }
    });
    const dewPolls = new Map([['p_dew', { remoteJid: 'c@g.us', title: 'Dew Night', status: 'active', bookingDuration: 90, playAt: '2026-12-01T19:00:00-08:00' }]]);
    const dewView = weather.buildHourlyWeatherView(dewForecast, {
      activePolls: dewPolls,
      chatId: 'c@g.us',
      nowMs: new Date('2026-12-01T15:00:00-08:00').getTime()
    });
    assert.equal(dewView.summary.dewRisk, true);
    assert.equal(dewView.verdict.label, 'SLIPPERY / DEW RISK');
    assert.equal(dewView.summary.lightsNeeded, true);
    assert.equal(dewView.summary.dominantWindDir, 'W');
    assert.ok(dewView.summary.tennisTips.some((t) => /Dew Slick Risk/.test(t.label)));
    assert.ok(dewView.summary.tennisTips.some((t) => /Court lights needed/.test(t.label)));

    // 2. Morning rain dried by midday sunshine & breeze before 3pm play
    const dryForecast = createMockForecast({
      hourlyOverrides: {
        7: { precipIn: 0.04, rainChance: 60, solarWm2: 60, windMph: 8 },
        10: { temp: 64, dewPoint: 45, solarWm2: 480, windMph: 10 },
        11: { temp: 67, dewPoint: 46, solarWm2: 560, windMph: 11 },
        12: { temp: 69, dewPoint: 46, solarWm2: 580, windMph: 11 },
        13: { temp: 70, dewPoint: 47, solarWm2: 520, windMph: 10 },
        14: { temp: 70, dewPoint: 47, solarWm2: 400, windMph: 9 },
        15: { temp: 68, dewPoint: 47, solarWm2: 320, windMph: 8, uvIndex: 6.5, aqi: 160 }
      }
    });
    const aftPolls = new Map([['p_aft', { remoteJid: 'c@g.us', title: 'Afternoon Match', status: 'active', bookingDuration: 90, playAt: '2026-12-01T15:00:00-08:00' }]]);
    const aftView = weather.buildHourlyWeatherView(dryForecast, {
      activePolls: aftPolls,
      chatId: 'c@g.us',
      nowMs: new Date('2026-12-01T11:00:00-08:00').getTime()
    });
    assert.equal(aftView.summary.wetCourtRisk, false);
    assert.ok(aftView.summary.driedBeforePlayText);
    assert.equal(aftView.verdict.label, 'POOR AIR QUALITY');
    assert.equal(aftView.summary.maxAqi, 160);
    assert.equal(aftView.summary.maxUv, 6.5);
  });

  it('findBestPlayWindows ranks calm dry windows above rainy windows and routes !weather best / tool', async () => {
    const forecast = createMockForecast({
      hourlyOverrides: {
        9: { temp: 68, rainChance: 5, windMph: 5, gustMph: 8, windDirDeg: 315, windDirLabel: 'NW', solarWm2: 420 },
        10: { temp: 70, rainChance: 5, windMph: 6, gustMph: 9, windDirDeg: 315, windDirLabel: 'NW', solarWm2: 480 },
        15: { temp: 58, rainChance: 70, precipIn: 0.08, windMph: 18, gustMph: 26, windDirDeg: 180, windDirLabel: 'S', solarWm2: 120 },
        16: { temp: 57, rainChance: 65, precipIn: 0.06, windMph: 17, gustMph: 25, windDirDeg: 180, windDirLabel: 'S', solarWm2: 80 }
      }
    });
    const best = weather.findBestPlayWindows(forecast, {
      targetDateKey: '2026-12-01',
      bestScope: 'day',
      nowMs: new Date('2026-12-01T07:00:00-08:00').getTime()
    });
    assert.ok(best.windows.length >= 2);
    assert.equal(best.windows[0].rank, 1);
    assert.ok(best.windows[0].score > best.windows[best.windows.length - 1].score);
    assert.ok(best.windows[0].startHour >= 8 && best.windows[0].startHour <= 11);

    const { svg } = weather.renderBestWindowsInfographic(best, { returnSvg: true });
    assert.match(svg, /#1/);
    assert.match(svg, /IDEAL|GOOD/);
    const png = weather.renderBestWindowsInfographic(best, { loadSystemFonts: false });
    assert.equal(png.slice(0, 4).toString('hex'), '89504e47');

    global.fetch = async (url) => {
      if (url.includes('geocoding-api.open-meteo.com')) {
        return { ok: true, json: async () => ({ results: [{ latitude: 37.3382, longitude: -121.8863, name: 'San Jose', admin1: 'California', country: 'United States', timezone: 'America/Los_Angeles' }] }) };
      }
      if (url.includes('air-quality-api.open-meteo.com')) {
        return { ok: true, json: async () => ({ hourly: { time: [], us_aqi: [] } }) };
      }
      return {
        ok: true,
        json: async () => ({
          timezone: 'America/Los_Angeles',
          daily: {
            time: ['2026-12-05', '2026-12-06'],
            temperature_2m_max: [68, 70],
            temperature_2m_min: [48, 50],
            precipitation_probability_max: [5, 10],
            weather_code: [0, 1],
            sunrise: ['2026-12-05T07:08', '2026-12-06T07:09'],
            sunset: ['2026-12-05T16:51', '2026-12-06T16:51']
          },
          hourly: ['2026-12-05', '2026-12-06'].reduce((acc, d) => {
            for (let h = 0; h < 24; h++) {
              acc.time.push(`${d}T${String(h).padStart(2, '0')}:00`);
              acc.temperature_2m.push(68);
              acc.apparent_temperature.push(67);
              acc.precipitation_probability.push(5);
              acc.precipitation.push(0);
              acc.wind_speed_10m.push(5);
              acc.wind_gusts_10m.push(8);
              acc.weather_code.push(1);
              acc.cloud_cover.push(10);
            }
            return acc;
          }, { time: [], temperature_2m: [], apparent_temperature: [], precipitation_probability: [], precipitation: [], wind_speed_10m: [], wind_gusts_10m: [], weather_code: [], cloud_cover: [] })
        })
      };
    };

    const sent = [];
    const mockSock = { sendMessage: async (jid, payload) => { sent.push({ jid, payload }); return { key: { id: 'b1' } }; } };
    const toolBest = await executeTool(
      mockSock, 'chat@g.us', 'Alice',
      { name: 'get_weather', input: { location: 'San Jose, CA', mode: 'best', day: 'weekend' } },
      { key: { remoteJid: 'chat@g.us', participant: 'alice@s.whatsapp.net' } },
      { activePolls: new Map(), recurringPolls: new Map() }
    );
    assert.equal(sent.length, 1);
    assert.equal(sent[0].payload.image.slice(0, 4).toString('hex'), '89504e47');
    assert.match(toolBest, /Best play windows infographic image has been sent/);
  });

  it('handles !weatheralerts command status/toggle and proactive checkAndSendPollWeatherAlerts', async () => {
    const fs = require('fs');
    const courtsConfig = require('../lib/courtsConfig');
    const origGetGroupConfig = groupsConfig.getGroupConfig;
    const origUpdateGroupConfig = groupsConfig.updateGroupConfig;
    const origIsInQuietHours = groupsConfig.isInQuietHours;
    const origCourtsExists = fs.existsSync(courtsConfig.COURTS_FILE);
    const origCourtsContent = origCourtsExists ? fs.readFileSync(courtsConfig.COURTS_FILE, 'utf-8') : null;

    const groupStore = {
      'group1@g.us': { jid: 'group1@g.us', name: 'Test Tennis', courtConfig: 'SunnyvaleClub', weatherAlerts: true }
    };

    groupsConfig.getGroupConfig = (jid) => groupStore[jid] || null;
    groupsConfig.updateGroupConfig = (jid, upd) => {
      groupStore[jid] = { ...groupStore[jid], ...upd };
      return groupStore[jid];
    };
    groupsConfig.isInQuietHours = () => false;

    try {
      courtsConfig.saveRawConfig({
        sunnyvale: {
          host: 'https://example.com',
          location: 'Sunnyvale, CA',
          configs: [{ name: 'SunnyvaleClub' }]
        }
      });
      assert.equal(groupsConfig.getWeatherLocation('group1@g.us'), 'Sunnyvale, CA');
      assert.equal(groupsConfig.isWeatherAlertsEnabled('group1@g.us'), true);

      const adminSock = {
        groupMetadata: async () => ({
          participants: [{ id: 'admin@s.whatsapp.net', admin: 'admin' }, { id: 'member@s.whatsapp.net', admin: null }]
        })
      };
      const dummyCtx = { activePolls: new Map(), recurringPolls: new Map() };

      const statusMsg = await routeCommand(adminSock, '!weatheralerts status', 'group1@g.us', 'Bob', { key: { participant: 'member@s.whatsapp.net' } }, dummyCtx);
      assert.match(statusMsg, /Enabled ✅/);
      assert.match(statusMsg, /Sunnyvale, CA/);

      const deniedMsg = await routeCommand(adminSock, '!weatheralerts off', 'group1@g.us', 'Bob', { key: { participant: 'member@s.whatsapp.net' } }, dummyCtx);
      assert.match(deniedMsg, /Only group admins/);

      const offMsg = await routeCommand(adminSock, '!weatheralerts off', 'group1@g.us', 'Admin', { key: { participant: 'admin@s.whatsapp.net' } }, dummyCtx);
      assert.match(offMsg, /paused/);
      assert.equal(groupsConfig.isWeatherAlertsEnabled('group1@g.us'), false);

      const onMsg = await routeCommand(adminSock, '!weatheralerts on', 'group1@g.us', 'Admin', { key: { participant: 'admin@s.whatsapp.net' } }, dummyCtx);
      assert.match(onMsg, /enabled/);
      assert.equal(groupsConfig.isWeatherAlertsEnabled('group1@g.us'), true);

      let rainChancePlay = 45;
      let precipPlay = 0.02;
      global.fetch = async (url) => {
        if (url.includes('geocoding-api.open-meteo.com')) {
          return { ok: true, json: async () => ({ results: [{ latitude: 37.3688, longitude: -122.0363, name: 'Sunnyvale', admin1: 'California', country: 'United States', timezone: 'America/Los_Angeles' }] }) };
        }
        if (url.includes('air-quality-api.open-meteo.com')) {
          return { ok: true, json: async () => ({ hourly: { time: [], us_aqi: [] } }) };
        }
        const dateKey = '2026-12-01';
        return {
          ok: true,
          json: async () => ({
            timezone: 'America/Los_Angeles',
            daily: {
              time: [dateKey],
              temperature_2m_max: [62],
              temperature_2m_min: [46],
              precipitation_probability_max: [rainChancePlay],
              weather_code: [61],
              sunrise: [`${dateKey}T07:04`],
              sunset: [`${dateKey}T16:51`]
            },
            hourly: {
              time: Array.from({ length: 24 }, (_, h) => `${dateKey}T${String(h).padStart(2, '0')}:00`),
              temperature_2m: Array.from({ length: 24 }, () => 56),
              apparent_temperature: Array.from({ length: 24 }, () => 54),
              precipitation_probability: Array.from({ length: 24 }, (_, h) => (h >= 19 && h <= 20 ? rainChancePlay : 5)),
              precipitation: Array.from({ length: 24 }, (_, h) => (h >= 19 && h <= 20 ? precipPlay : 0)),
              wind_speed_10m: Array.from({ length: 24 }, () => 7),
              wind_gusts_10m: Array.from({ length: 24 }, () => 12),
              wind_direction_10m: Array.from({ length: 24 }, () => 270),
              weather_code: Array.from({ length: 24 }, () => 61),
              cloud_cover: Array.from({ length: 24 }, () => 80)
            }
          })
        };
      };

      const sentAlerts = [];
      const alertSock = { sendMessage: async (jid, payload) => { sentAlerts.push({ jid, payload }); return { key: { id: 'a1' } }; } };
      let persisted = 0;
      const activePolls = new Map([['poll_alert_1', {
        remoteJid: 'group1@g.us',
        title: 'Evening Doubles',
        status: 'active',
        bookingDuration: 90,
        playAt: '2026-12-01T19:00:00-08:00'
      }]]);

      const min = 60 * 1000;
      const nowMs = new Date('2026-12-01T09:00:00-08:00').getTime();
      const persistFn = () => { persisted += 1; };

      // 1. Transient bad blip (< 15m debounce) does NOT fire when it clears before confirmation
      const blip1 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs, loadSystemFonts: false });
      assert.equal(blip1.alertsSent, 0);
      rainChancePlay = 10;
      precipPlay = 0;
      const blipReset = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 10 * min, loadSystemFonts: false });
      assert.equal(blipReset.alertsSent, 0);

      // 2. Sustained bad forecast (starts at +15m, confirmed at +30m) sends Alert #1
      rainChancePlay = 45;
      precipPlay = 0.02;
      const r1Pending = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 15 * min, loadSystemFonts: false });
      assert.equal(r1Pending.alertsSent, 0);
      const r1Wait = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 25 * min, loadSystemFonts: false });
      assert.equal(r1Wait.alertsSent, 0);
      const r1Sent = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 30 * min, loadSystemFonts: false });
      assert.equal(r1Sent.alertsSent, 1);
      assert.match(sentAlerts[0].payload.caption, /Match-Day Weather Alert/);
      assert.match(sentAlerts[0].payload.caption, /Rain risk/);
      assert.equal(sentAlerts[0].payload.image.slice(0, 4).toString('hex'), '89504e47');
      assert.ok(persisted >= 1);

      // 3. Cooldown dedupes same severity within 6h
      const r2 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 60 * min, loadSystemFonts: false });
      assert.equal(r2.alertsSent, 0);

      // 4. Hysteresis: 20% rain (verdict.tone='good' but >15% clear buffer) does NOT start or trigger all-clear
      rainChancePlay = 20;
      precipPlay = 0;
      const rHyst1 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 155 * min, loadSystemFonts: false });
      const rHyst2 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 185 * min, loadSystemFonts: false });
      assert.equal(rHyst1.alertsSent, 0);
      assert.equal(rHyst2.alertsSent, 0);

      // 5. Genuine clear (10% rain <= 15%, 0" precip) waits 20m clear debounce AND >=2h after alert before sending All-Clear
      rainChancePlay = 10;
      precipPlay = 0;
      const rClearStart = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 190 * min, loadSystemFonts: false });
      assert.equal(rClearStart.alertsSent, 0);
      const rClearWait = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 205 * min, loadSystemFonts: false });
      assert.equal(rClearWait.alertsSent, 0);
      const rClearSent = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 210 * min, loadSystemFonts: false });
      assert.equal(rClearSent.alertsSent, 1);
      assert.match(sentAlerts[1].payload.caption, /Weather Cleared — Good to Play!/);
      assert.equal(sentAlerts[1].payload.image.slice(0, 4).toString('hex'), '89504e47');

      // Subsequent sweep while still clear does NOT re-send all-clear
      const rClearRepeat = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 240 * min, loadSystemFonts: false });
      assert.equal(rClearRepeat.alertsSent, 0);

      // 6. Mild warning (rank 1) within 4h of all-clear is blocked by reAlertAfterClearCooldownMs
      rainChancePlay = 45;
      precipPlay = 0.02;
      const rMild1 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 340 * min, loadSystemFonts: false });
      const rMild2 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 360 * min, loadSystemFonts: false });
      assert.equal(rMild1.alertsSent, 0);
      assert.equal(rMild2.alertsSent, 0);

      // 7. Severe rain (>=2h after all-clear) confirms after 15m debounce and sends Alert #2
      rainChancePlay = 75;
      precipPlay = 0.08;
      const rSevereStart = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 365 * min, loadSystemFonts: false });
      assert.equal(rSevereStart.alertsSent, 0);
      const rSevereSent = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls, persistPolls: persistFn }, { nowMs: nowMs + 380 * min, loadSystemFonts: false });
      assert.equal(rSevereSent.alertsSent, 1);
      assert.match(sentAlerts[2].payload.caption, /Rain likely/);

      // 8. Caps: max 1 all-clear and max 2 alerts per poll window (prevents bad<->good ping-pong)
      rainChancePlay = 5;
      precipPlay = 0;
      const rSecondClear1 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 510 * min, loadSystemFonts: false });
      const rSecondClear2 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls }, { nowMs: nowMs + 535 * min, loadSystemFonts: false });
      assert.equal(rSecondClear1.alertsSent, 0);
      assert.equal(rSecondClear2.alertsSent, 0);
      assert.equal(sentAlerts.length, 3);

      // Clear poll that never received an alert sends nothing
      const cleanPolls = new Map([['poll_clean_1', {
        remoteJid: 'group1@g.us',
        title: 'Afternoon Clean',
        status: 'active',
        bookingDuration: 90,
        playAt: '2026-12-01T16:00:00-08:00'
      }]]);
      const r9 = await weather.checkAndSendPollWeatherAlerts(alertSock, { activePolls: cleanPolls }, { nowMs, loadSystemFonts: false });
      assert.equal(r9.alertsSent, 0);
    } finally {
      groupsConfig.getGroupConfig = origGetGroupConfig;
      groupsConfig.updateGroupConfig = origUpdateGroupConfig;
      groupsConfig.isInQuietHours = origIsInQuietHours;
      if (origCourtsExists) fs.writeFileSync(courtsConfig.COURTS_FILE, origCourtsContent, 'utf-8');
      else if (fs.existsSync(courtsConfig.COURTS_FILE)) fs.unlinkSync(courtsConfig.COURTS_FILE);
      courtsConfig.reloadConfig();
    }
  });

  it('enforces higher-impact alert triggers and clear hysteresis thresholds', () => {
    // Minor dew risk and 16 mph wind do NOT trigger proactive alerts
    assert.equal(weather.evaluatePollWeatherAlertReasons({
      summary: { maxRainChance: 10, totalPrecipIn: 0, maxAqi: 30, wetCourtRisk: false, dewRisk: true, minDewSpread: 2.5, maxWindMph: 16, maxGustMph: 24, maxTemp: 75 }
    }).severityRank, 0);
    // 35% rain does not alert; 40% alerts; 20 mph wind alerts
    assert.equal(weather.evaluatePollWeatherAlertReasons({
      summary: { maxRainChance: 35, totalPrecipIn: 0, maxAqi: 30, wetCourtRisk: false, dewRisk: false, maxWindMph: 10, maxGustMph: 15, maxTemp: 75 }
    }).severityRank, 0);
    assert.equal(weather.evaluatePollWeatherAlertReasons({
      summary: { maxRainChance: 40, totalPrecipIn: 0, maxAqi: 30, wetCourtRisk: false, dewRisk: false, maxWindMph: 10, maxGustMph: 15, maxTemp: 75 }
    }).severityRank, 1);
    assert.equal(weather.evaluatePollWeatherAlertReasons({
      summary: { maxRainChance: 5, totalPrecipIn: 0, maxAqi: 30, wetCourtRisk: false, dewRisk: false, maxWindMph: 20, maxGustMph: 24, maxTemp: 75 }
    }).severityRank, 1);

    // Clear hysteresis: requires verdict.tone='good' AND comfortable buffers (<=15% rain, <=12 mph wind, <=80 AQI)
    assert.equal(weather.canClearPollWeatherAlert({
      verdict: { tone: 'good' },
      summary: { maxRainChance: 20, totalPrecipIn: 0, maxWindMph: 8, maxGustMph: 14, maxAqi: 40, maxTemp: 70, wetCourtRisk: false, dewRisk: false }
    }), false);
    assert.equal(weather.canClearPollWeatherAlert({
      verdict: { tone: 'good' },
      summary: { maxRainChance: 10, totalPrecipIn: 0, maxWindMph: 14, maxGustMph: 18, maxAqi: 40, maxTemp: 70, wetCourtRisk: false, dewRisk: false }
    }), false);
    assert.equal(weather.canClearPollWeatherAlert({
      verdict: { tone: 'good' },
      summary: { maxRainChance: 10, totalPrecipIn: 0, maxWindMph: 10, maxGustMph: 16, maxAqi: 40, maxTemp: 70, wetCourtRisk: false, dewRisk: false }
    }), true);
  });

  it('supports lat/long coordinates in parseLatLon, parseWeatherQuery, getForecast, courtsConfig, and !weather', async () => {
    const fs = require('fs');
    const courtsConfig = require('../lib/courtsConfig');

    // 1. parseLatLon formats & validation
    assert.deepEqual(weather.parseLatLon('37.3382, -121.8863'), {
      latitude: 37.3382, longitude: -121.8863, label: null, timezone: null
    });
    assert.deepEqual(weather.parseLatLon('37.3382,-121.8863'), {
      latitude: 37.3382, longitude: -121.8863, label: null, timezone: null
    });
    assert.deepEqual(weather.parseLatLon('37.3382 -121.8863'), {
      latitude: 37.3382, longitude: -121.8863, label: null, timezone: null
    });
    assert.deepEqual(weather.parseLatLon('37.3382° N, 121.8863° W'), {
      latitude: 37.3382, longitude: -121.8863, label: null, timezone: null
    });
    assert.deepEqual(weather.parseLatLon('121.8863W, 37.3382N'), {
      latitude: 37.3382, longitude: -121.8863, label: null, timezone: null
    });
    assert.deepEqual(weather.parseLatLon('SCVCC (37.2654, -122.0230)'), {
      latitude: 37.2654, longitude: -122.023, label: 'SCVCC', timezone: null
    });
    assert.deepEqual(weather.parseLatLon({ lat: 37.2654, lng: -122.023, label: 'Court Club' }), {
      latitude: 37.2654, longitude: -122.023, label: 'Court Club', timezone: null
    });
    assert.equal(weather.parseLatLon('San Jose, CA'), null);
    assert.equal(weather.parseLatLon('95.5, -121.8863'), null);
    assert.equal(weather.parseLatLon('37.3382, -185.0'), null);
    assert.equal(weather.parseLatLon('Courts (1, 2)'), null);
    assert.equal(weather.parseLatLon('2 4'), null);

    // 2. parseWeatherQuery preserves lat/long alongside day/time/best
    const now = new Date('2026-12-01T14:00:00-08:00');
    const q1 = weather.parseWeatherQuery('tomorrow 6pm-8pm 37.2654, -122.0230', now);
    assert.equal(q1.targetDateKey, '2026-12-02');
    assert.equal(q1.timeRange.startHourDecimal, 18);
    assert.equal(q1.timeRange.endHourDecimal, 20);
    assert.equal(q1.location, '37.2654, -122.0230');

    const q2 = weather.parseWeatherQuery('37.2654,-122.0230, tomorrow', now);
    assert.equal(q2.targetDateKey, '2026-12-02');
    assert.equal(q2.location, '37.2654,-122.0230');

    const q3 = weather.parseWeatherQuery('best 37.2654 -122.0230', now);
    assert.equal(q3.isBestWindows, true);
    assert.equal(q3.location, '37.2654 -122.0230');

    // 3. getForecast skips name-geocoding and calls Open-Meteo directly with exact coordinates
    const requestedUrls = [];
    global.fetch = async (url) => {
      requestedUrls.push(url);
      if (url.includes('geocoding-api.open-meteo.com') || url.includes('nominatim.openstreetmap.org')) {
        throw new Error('Geocoder should not be called for lat/long coordinates');
      }
      if (url.includes('air-quality-api.open-meteo.com')) {
        return { ok: true, json: async () => ({ hourly: { time: [], us_aqi: [] } }) };
      }
      return {
        ok: true,
        json: async () => ({
          timezone: 'America/Los_Angeles',
          daily: {
            time: ['2026-12-01'],
            temperature_2m_max: [66],
            temperature_2m_min: [49],
            precipitation_probability_max: [5],
            weather_code: [0],
            sunrise: ['2026-12-01T07:04'],
            sunset: ['2026-12-01T16:51']
          },
          hourly: {
            time: Array.from({ length: 24 }, (_, h) => `2026-12-01T${String(h).padStart(2, '0')}:00`),
            temperature_2m: Array.from({ length: 24 }, () => 60),
            apparent_temperature: Array.from({ length: 24 }, () => 59),
            precipitation_probability: Array.from({ length: 24 }, () => 5),
            precipitation: Array.from({ length: 24 }, () => 0),
            wind_speed_10m: Array.from({ length: 24 }, () => 5),
            wind_gusts_10m: Array.from({ length: 24 }, () => 9),
            wind_direction_10m: Array.from({ length: 24 }, () => 315),
            weather_code: Array.from({ length: 24 }, () => 0),
            cloud_cover: Array.from({ length: 24 }, () => 10)
          }
        })
      };
    };

    const coordForecast = await weather.getForecast('37.2654, -122.0230');
    assert.equal(requestedUrls.length, 1);
    assert.match(requestedUrls[0], /latitude=37\.2654&longitude=-122\.023/);
    assert.equal(coordForecast.label, '37.2654, -122.023');

    const labeledForecast = await weather.getForecast('SCVCC (37.2654, -122.0230)');
    assert.equal(labeledForecast.label, 'SCVCC');
    assert.equal(labeledForecast.latitude, 37.2654);
    assert.equal(labeledForecast.longitude, -122.023);

    // 4. Court config coordinates -> group fallback & !weather <courtName>
    const origCourtsExists = fs.existsSync(courtsConfig.COURTS_FILE);
    const origCourtsContent = origCourtsExists ? fs.readFileSync(courtsConfig.COURTS_FILE, 'utf-8') : null;
    const origGroupsExists = fs.existsSync(require('../lib/paths').GROUPS_FILE);
    const origGroupsContent = origGroupsExists ? fs.readFileSync(require('../lib/paths').GROUPS_FILE, 'utf-8') : null;

    try {
      courtsConfig.saveRawConfig({
        scvcc: {
          host: 'https://www.scvcc.com',
          location: '37.2654, -122.023',
          configs: [
            { name: 'SCVCC' },
            { name: 'BayClub', location: '37.3861, -121.9682' }
          ]
        },
        cuesta: {
          host: 'https://example.com',
          location: '37.3728, -122.0835',
          configs: [
            { name: 'AccountA' }
          ]
        }
      });

      assert.equal(courtsConfig.findWeatherLocationByCourtName('SCVCC'), 'SCVCC (37.2654, -122.023)');
      assert.equal(courtsConfig.findWeatherLocationByCourtName('BayClub'), 'BayClub (37.3861, -121.9682)');
      assert.equal(courtsConfig.findWeatherLocationByCourtName('AccountA'), 'AccountA (37.3728, -122.0835)');
      assert.equal(courtsConfig.findWeatherLocationByCourtName('cuesta'), 'cuesta (37.3728, -122.0835)');
      assert.equal(courtsConfig.findWeatherLocationByCourtName('NonExistent'), null);

      const dummyContext = {
        chatHistories: new Map(),
        groupMetadataCache: new Map(),
        messageStore: new Map(),
        activePolls: new Map(),
        latestPollIdByChat: new Map(),
        recurringPolls: new Map(),
        persistPolls: () => {},
        nameFor: (jid) => jid || 'Someone'
      };

      const cmdDirect = await routeCommand(null, '!weather 37.2654, -122.0230', 'chat@g.us', 'Alice', {}, dummyContext);
      assert.equal(Buffer.isBuffer(cmdDirect.image), true);
      assert.equal(cmdDirect.image.slice(0, 4).toString('hex'), '89504e47');

      const cmdByCourt = await routeCommand(null, '!weather BayClub', 'chat@g.us', 'Alice', {}, dummyContext);
      assert.equal(Buffer.isBuffer(cmdByCourt.image), true);
      assert.ok(requestedUrls.some((u) => u.includes('latitude=37.3861&longitude=-121.9682')));

      // Inherited via group's courtConfig when group doesn't override location
      const origGetGroupConfig = groupsConfig.getGroupConfig;
      try {
        groupsConfig.getGroupConfig = () => ({ name: 'Court Group', courtConfig: 'SCVCC' });
        assert.equal(groupsConfig.getWeatherLocation('courtgroup@g.us'), 'SCVCC (37.2654, -122.023)');
      } finally {
        groupsConfig.getGroupConfig = origGetGroupConfig;
      }

      // Real groups.json resolution + !setgroupconfig with unquoted lat, lon
      const rawGroups = groupsConfig.loadRawConfig() || { defaults: {}, groups: {} };
      const testGroupJid = '998877665544@g.us';
      rawGroups.groups = rawGroups.groups || {};
      rawGroups.groups[testGroupJid] = { name: 'LatLonTestGroup', courtBookingEnabled: true, courtConfig: 'SCVCC' };
      groupsConfig.saveRawConfig(rawGroups);

      assert.equal(groupsConfig.getWeatherLocation(testGroupJid), 'SCVCC (37.2654, -122.023)');
      assert.match(groupsConfig.formatGroupConfig(testGroupJid), /\*Weather Location:\* SCVCC \(37\.2654, -122\.023\)/);

      groupsConfig.updateGroupConfig(testGroupJid, { courtConfig: 'BayClub' });
      assert.equal(groupsConfig.getWeatherLocation(testGroupJid), 'BayClub (37.3861, -121.9682)');

      groupsConfig.updateGroupConfig(testGroupJid, { courtConfig: 'SCVCC' });
      assert.equal(groupsConfig.getWeatherLocation(testGroupJid), 'SCVCC (37.2654, -122.023)');

      const { handleGroupCommand } = require('../lib/commands/groupCommands');
      const superAdmins = [...groupsConfig.getSuperAdminLids()];
      if (superAdmins[0]) {
        const setRes = await handleGroupCommand({}, '!setgroupconfig LatLonTestGroup courtConfig=AccountA', 'dm@s.whatsapp.net', superAdmins[0]);
        assert.match(setRes, /\*Weather Location:\* AccountA \(37\.3728, -122\.0835\)/);
        assert.equal(groupsConfig.getWeatherLocation(testGroupJid), 'AccountA (37.3728, -122.0835)');
      }

      // 5. Court description labels coordinate & city locations in infographic and alerts
      courtsConfig.saveRawConfig({
        scvcc: {
          host: 'https://www.scvcc.com',
          description: 'Silver Creek Valley Country Club',
          location: '37.28121370579074, -121.76293163310936',
          configs: [
            { name: 'SCVCC' }
          ]
        }
      });
      assert.equal(courtsConfig.getCourtDescription('SCVCC'), 'Silver Creek Valley Country Club');
      assert.equal(courtsConfig.findCourtDescriptionByName('SCVCC'), 'Silver Creek Valley Country Club');
      assert.equal(courtsConfig.findWeatherLocationByCourtName('SCVCC'), 'Silver Creek Valley Country Club (37.28121, -121.76293)');

      groupsConfig.updateGroupConfig(testGroupJid, { courtConfig: 'SCVCC' });
      assert.equal(groupsConfig.getWeatherLocation(testGroupJid), 'Silver Creek Valley Country Club (37.28121, -121.76293)');
      assert.equal(groupsConfig.getWeatherLocationLabel(testGroupJid), 'Silver Creek Valley Country Club');

      const descReply = await weather.buildWeatherInfographicReply(null, { chatId: testGroupJid, returnSvg: true, loadSystemFonts: false });
      assert.equal(descReply.view.locationLabel, 'Silver Creek Valley Country Club');
      const descSvg = weather.renderWeatherInfographic(descReply.view, { returnSvg: true });
      assert.match(descSvg.svg, /Silver Creek Valley Country Club/);
    } finally {
      if (origCourtsExists) fs.writeFileSync(courtsConfig.COURTS_FILE, origCourtsContent, 'utf-8');
      else if (fs.existsSync(courtsConfig.COURTS_FILE)) fs.unlinkSync(courtsConfig.COURTS_FILE);
      courtsConfig.reloadConfig();

      if (origGroupsExists) fs.writeFileSync(require('../lib/paths').GROUPS_FILE, origGroupsContent, 'utf-8');
      else if (fs.existsSync(require('../lib/paths').GROUPS_FILE)) fs.unlinkSync(require('../lib/paths').GROUPS_FILE);
      groupsConfig.reloadConfig();
    }
  });

  it('falls back to NWS (US) and MET Norway (global) + Nominatim geocoding when Open-Meteo fails', async () => {
    // 1. Open-Meteo geocode & forecast fail -> Nominatim geocode + NWS hourly & grid fallback
    const usFetch = async (url) => {
      if (url.includes('geocoding-api.open-meteo.com')) {
        throw new Error('fetch failed');
      }
      if (url.includes('nominatim.openstreetmap.org')) {
        return {
          ok: true,
          json: async () => ([{
            lat: '37.3382',
            lon: '-121.8863',
            display_name: 'San Jose, Santa Clara County, California, United States',
            address: { city: 'San Jose', state: 'California', country: 'United States' }
          }])
        };
      }
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        const err = new Error('fetch failed');
        err.cause = { code: 'UND_ERR_CONNECT_TIMEOUT' };
        throw err;
      }
      if (url.includes('api.weather.gov/points/')) {
        return {
          ok: true,
          json: async () => ({
            properties: {
              timeZone: 'America/Los_Angeles',
              forecastHourly: 'https://api.weather.gov/gridpoints/MTR/99,82/forecast/hourly',
              forecastGridData: 'https://api.weather.gov/gridpoints/MTR/99,82'
            }
          })
        };
      }
      if (url.includes('/forecast/hourly')) {
        return {
          ok: true,
          json: async () => ({
            properties: {
              periods: [
                {
                  startTime: '2026-12-01T18:00:00-08:00',
                  temperature: 56,
                  temperatureUnit: 'F',
                  probabilityOfPrecipitation: { value: 20 },
                  dewpoint: { value: 10 },
                  relativeHumidity: { value: 78 },
                  windSpeed: '6 to 10 mph',
                  windDirection: 'NW',
                  shortForecast: 'Partly Cloudy'
                },
                {
                  startTime: '2026-12-01T19:00:00-08:00',
                  temperature: 54,
                  temperatureUnit: 'F',
                  probabilityOfPrecipitation: { value: 40 },
                  dewpoint: { value: 9.5 },
                  relativeHumidity: { value: 82 },
                  windSpeed: '9 mph',
                  windDirection: 'WNW',
                  shortForecast: 'Chance Light Rain'
                }
              ]
            }
          })
        };
      }
      if (url.includes('/gridpoints/MTR/99,82')) {
        return {
          ok: true,
          json: async () => ({
            properties: {
              quantitativePrecipitation: { values: [{ validTime: '2026-12-02T03:00:00+00:00/PT1H', value: 0.508 }] },
              windGust: { values: [{ validTime: '2026-12-02T03:00:00+00:00/PT1H', value: 24.14 }] },
              skyCover: { values: [{ validTime: '2026-12-02T03:00:00+00:00/PT1H', value: 75 }] },
              apparentTemperature: { values: [{ validTime: '2026-12-02T03:00:00+00:00/PT1H', value: 11.11 }] }
            }
          })
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const usForecast = await weather.getForecast('San Jose, CA', { fetchImpl: usFetch, timeoutMs: 200 });
    assert.equal(usForecast.sourceLabel, 'NWS Hourly Forecast');
    assert.equal(usForecast.label, 'San Jose, California, United States');
    assert.equal(usForecast.hourly.length, 2);
    assert.equal(usForecast.hourly[0].windMph, 8);
    assert.equal(usForecast.hourly[1].rainChance, 40);
    assert.equal(usForecast.hourly[1].precipIn, 0.02);
    assert.ok(usForecast.days[0].sunsetDecimal > 16);

    // 2. Open-Meteo fails & NWS returns 404 (international city) -> MET Norway fallback
    const intlFetch = async (url) => {
      if (url.includes('geocoding-api.open-meteo.com')) {
        return {
          ok: true,
          json: async () => ({
            results: [{ latitude: 43.6532, longitude: -79.3832, name: 'Toronto', admin1: 'Ontario', country: 'Canada', timezone: 'America/Toronto' }]
          })
        };
      }
      if (url.includes('api.open-meteo.com/v1/forecast')) {
        return { ok: false, status: 503 };
      }
      if (url.includes('api.weather.gov/points/')) {
        return { ok: false, status: 404 };
      }
      if (url.includes('api.met.no/weatherapi/locationforecast/')) {
        return {
          ok: true,
          json: async () => ({
            properties: {
              timeseries: [
                {
                  time: '2026-12-01T22:00:00Z',
                  data: {
                    instant: {
                      details: {
                        air_temperature: 5,
                        apparent_air_temperature: 2,
                        dew_point_temperature: 1,
                        relative_humidity: 75,
                        cloud_area_fraction: 40,
                        ultraviolet_index_clear_sky: 0.4,
                        wind_from_direction: 270,
                        wind_speed: 4,
                        wind_speed_of_gust: 7
                      }
                    },
                    next_1_hours: {
                      summary: { symbol_code: 'partlycloudy_night' },
                      details: { precipitation_amount: 0 }
                    }
                  }
                }
              ]
            }
          })
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    };

    const intlForecast = await weather.getForecast('Toronto', { fetchImpl: intlFetch, timeoutMs: 200 });
    assert.equal(intlForecast.sourceLabel, 'MET Norway Forecast');
    assert.equal(intlForecast.timezone, 'America/Toronto');
    assert.equal(intlForecast.hourly[0].temp, 41);
    assert.equal(intlForecast.hourly[0].windDirLabel, 'W');
  });

  it('uses group playDuration for poll, recurring, and single-time weather play windows (defaulting to 90 mins)', () => {
    const fs = require('node:fs');
    const { GROUPS_FILE } = require('../lib/paths');
    const origExists = fs.existsSync(GROUPS_FILE);
    const origContent = origExists ? fs.readFileSync(GROUPS_FILE, 'utf-8') : null;

    try {
      const groupJid = '120363000000077777@g.us';
      const otherJid = '120363000000088888@g.us';
      groupsConfig.saveRawConfig({
        defaults: {},
        groups: {
          [groupJid]: { name: 'TwoHourGroup', playDuration: 120 },
          [otherJid]: { name: 'DefaultDurationGroup' }
        }
      });

      const nowMs = new Date('2026-12-01T14:00:00-08:00').getTime();
      const forecast = createMockForecast();

      // 1. Poll with standard default bookingDuration: 90 in TwoHourGroup uses configured playDuration (120 mins)
      const activePolls = new Map([
        ['p_two_hr', {
          remoteJid: groupJid,
          title: 'Evening Hit',
          status: 'active',
          bookingDuration: 90,
          playAt: '2026-12-01T19:00:00-08:00'
        }],
        ['p_default_90', {
          remoteJid: otherJid,
          title: 'Default Hit',
          status: 'active',
          playAt: '2026-12-01T19:00:00-08:00'
        }]
      ]);

      const twoHrWindows = weather.extractPollPlayWindows(activePolls, groupJid, { nowMs });
      assert.equal(twoHrWindows.length, 1);
      assert.equal(twoHrWindows[0].durationMins, 120);
      assert.equal(twoHrWindows[0].timeLabel, '7:00 PM – 9:00 PM');

      const defaultWindows = weather.extractPollPlayWindows(activePolls, otherJid, { nowMs });
      assert.equal(defaultWindows.length, 1);
      assert.equal(defaultWindows[0].durationMins, 90);
      assert.equal(defaultWindows[0].timeLabel, '7:00 PM – 8:30 PM');

      // 2. Recurring uncreated window uses group playDuration (120 mins)
      const recurringPolls = new Map([
        ['rec_two_hr', {
          id: 'rec_two_hr',
          remoteJid: groupJid,
          title: 'Tue Night',
          matchHour: 18,
          matchMinute: 0,
          bookingDuration: 90,
          daysList: [2],
          enabled: true
        }]
      ]);
      const recWindows = weather.extractRecurringPlayWindows(recurringPolls, groupJid, {
        nowMs,
        forecastDateKeys: ['2026-12-01']
      });
      assert.equal(recWindows.length, 1);
      assert.equal(recWindows[0].durationMins, 120);
      assert.equal(recWindows[0].timeLabel, '6:00 PM – 8:00 PM');

      // 3. buildHourlyWeatherView highlights configured 150-min single-time query (!weather 6pm)
      groupsConfig.updateGroupConfig(groupJid, { playDuration: 150 });
      const parsedSingle = weather.parseWeatherQuery('6pm', new Date(nowMs));
      const singleView = weather.buildHourlyWeatherView(forecast, {
        chatId: groupJid,
        timeRange: parsedSingle.timeRange,
        nowMs
      });
      assert.equal(singleView.pollWindows[0].durationMins, 150);
      assert.equal(singleView.pollWindows[0].timeLabel, '6:00 PM – 8:30 PM');
      assert.deepEqual(singleView.hours.filter((h) => h.inPlayWindow).map((h) => h.hour), [18, 19, 20]);
    } finally {
      if (origExists) fs.writeFileSync(GROUPS_FILE, origContent, 'utf-8');
      else if (fs.existsSync(GROUPS_FILE)) fs.unlinkSync(GROUPS_FILE);
      groupsConfig.reloadConfig();
    }
  });
});
