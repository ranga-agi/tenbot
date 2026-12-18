const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const tennisDesk = require('../lib/ratingProviders/tennisDesk');
const ratingPacer = require('../lib/ratingProviders/ratingPacer');

function makeProfileHtml({
  name = 'Alice Smith',
  deskLevel = '3.68',
  ntrp = '3.5C',
  club = 'Silver Creek Valley Country Club',
  leagueSlug = 'lower-peninsula',
  seasonYear = 2026,
  latestDate = 'Sep 18',
  updatedText = 'Updated Sep 20'
} = {}) {
  const deskDd = deskLevel === null ? 'No Desk level yet' : deskLevel;
  const titleLevel = deskLevel === null ? `NTRP ${ntrp}` : `Desk level ${deskLevel}`;
  return `<!DOCTYPE html>
<html>
<head>
  <title>${name} — ${titleLevel} · ${club} — The Tennis Desk</title>
  <meta name="description" content="${name} at ${club} · USTA NorCal tennis rating" />
</head>
<body>
  <header>
    <h1>${name}</h1>
    <p class="meta">NTRP rating ${ntrp} · <a class="club-link" href="/c/10">${club}</a></p>
  </header>
  <section class="summary">
    <div data-sum="level">
      <dt>Desk level</dt>
      <dd class="sum-v">${deskDd}</dd>
    </div>
    <div data-sum="record">
      <dt>${seasonYear} record</dt>
      <dd class="sum-v">10-2</dd>
    </div>
  </section>
  <p class="foot">${updatedText}.</p>
  <a href="/l/${leagueSlug}/${seasonYear}/adult-40">League ${seasonYear}</a>
  <ol class="lns">
    <li><a class="ln-date" href="/l/${leagueSlug}/${seasonYear}/m1">${latestDate}</a></li>
  </ol>
</body>
</html>`;
}

describe('tennisDesk provider', () => {
  beforeEach(() => {
    ratingPacer.resetState('thetennisdesk');
  });

  afterEach(() => {
    ratingPacer.resetState('thetennisdesk');
  });

  it('parses Desk level, dynamicRatingDate, club, and areaSlugs from /p/<id> HTML', () => {
    const html = makeProfileHtml({
      name: 'Alice Player',
      deskLevel: '3.74',
      ntrp: '3.5C',
      club: 'Silver Creek Valley Country Club',
      leagueSlug: 'lower-peninsula',
      seasonYear: 2026,
      latestDate: 'Sep 18'
    });
    const parsed = tennisDesk.parsePlayerPageHtml(html, 'https://thetennisdesk.com/p/12345');
    assert.ok(parsed);
    assert.equal(parsed.playerName, 'Alice Player');
    assert.equal(parsed.rating, 3.74);
    assert.equal(parsed.dynamicRating, 3.74);
    assert.equal(parsed.ntrpRating, 3.5);
    assert.equal(parsed.isDynamicRating, true);
    assert.equal(parsed.dynamicRatingDate, '2026-09-18');
    assert.equal(parsed.club, 'Silver Creek Valley Country Club');
    assert.deepEqual(parsed.areaSlugs, ['lower-peninsula']);
    assert.equal(parsed.location, 'Silver Creek Valley Country Club (Lower Peninsula)');
  });

  it('falls back to NTRP rating when Desk level says "No Desk level yet"', () => {
    const html = makeProfileHtml({
      name: 'Bob Benchmark',
      deskLevel: null,
      ntrp: '4.0C',
      club: 'Cuesta Tennis Center',
      leagueSlug: 'south-bay',
      seasonYear: 2026
    });
    const parsed = tennisDesk.parsePlayerPageHtml(html, 'https://thetennisdesk.com/p/999');
    assert.ok(parsed);
    assert.equal(parsed.dynamicRating, null);
    assert.equal(parsed.ntrpRating, 4.0);
    assert.equal(parsed.rating, 4.0);
    assert.equal(parsed.isDynamicRating, false);
    assert.equal(parsed.dynamicRatingDate, null);
  });

  it('handles year rollover cleanly in parseMonthDayYear', () => {
    assert.equal(tennisDesk.parseMonthDayYear('Dec 18', 2026, 'Updated Jan 5'), '2025-12-18');
    assert.equal(tennisDesk.parseMonthDayYear('Feb 10', 2026, 'Updated Feb 12'), '2026-02-10');
  });

  it('matches player names accurately while rejecting spurious club-only hits', () => {
    assert.equal(tennisDesk.isDeskNameMatch('Alex Lee', 'Alex Lee'), true);
    assert.equal(tennisDesk.isDeskNameMatch('Alex K. Lee', 'Alex Lee'), true);
    assert.equal(tennisDesk.isDeskNameMatch('Lee, Alex', 'Alex Lee'), true);
    assert.equal(tennisDesk.isDeskNameMatch('Alex Weinstein', 'Alex Lee'), false);
    assert.equal(tennisDesk.isDeskNameMatch('Johnathan Smith', 'John Smith'), true);
  });

  it('fetches, prefers South Bay/SCVCC profile, detects ambiguity, out-of-area, not_found, and 429 cooldown via HTTP mock', async () => {
    let mode = 'scvcc_pick';
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/api/pages/suggest') {
        if (mode === 'rate_limit') {
          res.writeHead(429, { 'Retry-After': '120', 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Too many requests' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (mode === 'scvcc_pick') {
          res.end(
            JSON.stringify({
              people: [
                {
                  kind: 'person',
                  label: 'Alex Weinstein',
                  href: '/p/11',
                  disambiguator: 'Alex Lee Club · 2026',
                  matchedAs: 'club'
                },
                {
                  kind: 'person',
                  label: 'Alex Lee',
                  href: '/p/22',
                  disambiguator: 'Sacramento · 4.0',
                  matchedAs: 'exact'
                },
                {
                  kind: 'person',
                  label: 'Alex Lee',
                  href: '/p/33',
                  disambiguator: 'San Jose · Silver Creek Valley Country Club · 2026',
                  matchedAs: 'exact'
                }
              ]
            })
          );
          return;
        }
        if (mode === 'ambiguous_sj') {
          res.end(
            JSON.stringify({
              people: [
                { kind: 'person', label: 'Sam Patel', href: '/p/44', disambiguator: 'San Jose · 3.5', matchedAs: 'exact' },
                { kind: 'person', label: 'Sam Patel', href: '/p/45', disambiguator: 'San Jose · Silver Creek · 4.0', matchedAs: 'exact' }
              ]
            })
          );
          return;
        }
        if (mode === 'not_in_area') {
          res.end(
            JSON.stringify({
              people: [{ kind: 'person', label: 'Far Player', href: '/p/55', disambiguator: 'Sacramento · 4.0', matchedAs: 'exact' }]
            })
          );
          return;
        }
        if (mode === 'not_found') {
          res.end(JSON.stringify({ people: [] }));
          return;
        }
      }

      if (url.pathname === '/p/33') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(makeProfileHtml({ name: 'Alex Lee', deskLevel: '3.82', ntrp: '4.0C', club: 'Silver Creek Valley Country Club', leagueSlug: 'lower-peninsula', seasonYear: 2026, latestDate: 'Oct 10' }));
        return;
      }
      if (url.pathname === '/p/55') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(makeProfileHtml({ name: 'Far Player', deskLevel: '4.05', ntrp: '4.0C', club: 'Sacramento Spare Time', leagueSlug: 'sacramento', seasonYear: 2026 }));
        return;
      }

      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Filters out spurious club match and Sacramento match, picks SCVCC profile
      mode = 'scvcc_pick';
      const okRes = await tennisDesk.fetchTennisDeskRating('Alex Lee', null, { baseUrl });
      assert.equal(okRes.success, true);
      assert.equal(okRes.tennisRecord, true);
      assert.equal(okRes.provider, 'thetennisdesk');
      assert.equal(okRes.rating, 3.82);
      assert.equal(okRes.dynamicRating, 3.82);
      assert.equal(okRes.dynamicRatingDate, '2026-10-10');
      assert.equal(okRes.profileUrl, `${baseUrl}/p/33`);
      assert.match(okRes.location, /Silver Creek/);

      // 2. Direct profile URL lookup works too
      const directRes = await tennisDesk.fetchTennisDeskRating('Alex Lee', `${baseUrl}/p/33`, { baseUrl });
      assert.equal(directRes.success, true);
      assert.equal(directRes.rating, 3.82);

      // 3. Ambiguous in San Jose
      mode = 'ambiguous_sj';
      const ambRes = await tennisDesk.fetchTennisDeskRating('Sam Patel', null, { baseUrl });
      assert.equal(ambRes.success, false);
      assert.equal(ambRes.reason, 'multiple_in_san_jose');
      assert.equal(ambRes.details.sanJoseCount, 2);

      // 4. Not in Bay Area
      mode = 'not_in_area';
      const farRes = await tennisDesk.fetchTennisDeskRating('Far Player', null, { baseUrl });
      assert.equal(farRes.success, false);
      assert.equal(farRes.reason, 'not_in_area');
      assert.ok(farRes.details.locations.length >= 1);

      // 5. Not found
      mode = 'not_found';
      const nfRes = await tennisDesk.fetchTennisDeskRating('Nobody Here', null, { baseUrl });
      assert.equal(nfRes.success, false);
      assert.equal(nfRes.reason, 'not_found');

      // 6. 429 triggers cooldown so immediate subsequent lookup skips outbound HTTP cleanly
      mode = 'rate_limit';
      const rlRes = await tennisDesk.fetchTennisDeskRating('Limited Player', null, { baseUrl });
      assert.equal(rlRes.success, false);
      assert.equal(rlRes.transient, true);
      assert.equal(rlRes.reason, 'rate_limited');
      assert.equal(ratingPacer.getCooldownInfo('thetennisdesk').inCooldown, true);

      const skippedRes = await tennisDesk.fetchTennisDeskRating('Next Player', null, { baseUrl });
      assert.equal(skippedRes.success, false);
      assert.equal(skippedRes.transient, true);
      assert.equal(skippedRes.reason, 'rate_limited');
    } finally {
      server.close();
    }
  });
});
