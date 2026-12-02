const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const weather = require('../lib/weather');
const { routeCommand, executeTool } = require('../lib/commands/index');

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
  });

  it('parseWeatherQuery separates day/date queries from city names without mangling Sun Valley', () => {
    const now = new Date('2026-12-01T14:00:00-08:00');
    assert.deepEqual(weather.parseWeatherQuery('', now), {
      location: null,
      targetDateKey: null,
      dayQueryLabel: null
    });

    const tom = weather.parseWeatherQuery('tomorrow Sunnyvale', now);
    assert.equal(tom.location, 'Sunnyvale');
    assert.equal(tom.targetDateKey, '2026-12-02');

    const fri = weather.parseWeatherQuery('Friday', now);
    assert.equal(fri.location, null);
    assert.equal(fri.targetDateKey, '2026-12-04');

    const sunValley = weather.parseWeatherQuery('Sun Valley', now);
    assert.equal(sunValley.location, 'Sun Valley');
    assert.equal(sunValley.targetDateKey, null);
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
    assert.match(pollCmdRes.caption, /^✅ \*Play Window \(Evening Hit/);
    assert.doesNotMatch(pollCmdRes.caption, /Weather for|Sunset/i);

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
    assert.match(toolRes, /Hourly weather infographic image has been sent/);
  });
});
