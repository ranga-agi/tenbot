/**
 * The Tennis Desk (thetennisdesk.com) dynamic rating provider.
 *
 * Uses The Tennis Desk's public player suggest API (`/api/pages/suggest?q=...`)
 * and server-rendered player profile pages (`/p/<id>`) to retrieve Desk levels
 * (2-decimal dynamic ratings on the NTRP scale), NTRP ratings, club/area, and
 * latest match dates.
 *
 * All outbound requests go through `ratingPacer` for serialization, jittered
 * spacing, and exponential cooldown backoff on rate limits / blocks.
 */

const https = require('https');
const http = require('http');
const tennisDeskConfig = require('./tennisDeskConfig');
const ratingPacer = require('./ratingPacer');

const DEFAULT_BASE_URL = 'https://thetennisdesk.com';
const DEFAULT_TIMEOUT_MS = 8000;
const PROVIDER_ID = 'thetennisdesk';

const BAY_AREA_DESK_SLUGS = new Set(tennisDeskConfig.DEFAULT_BAY_AREA_SLUGS);
const SOUTH_BAY_DESK_SLUGS = new Set(tennisDeskConfig.DEFAULT_SOUTH_BAY_SLUGS);
const OUTER_NORCAL_KEYWORDS = tennisDeskConfig.DEFAULT_OUTER_NORCAL_KEYWORDS;
const LOCAL_CLUB_CITY_KEYWORDS = tennisDeskConfig.DEFAULT_LOCAL_CLUB_KEYWORDS;

const MONTHS = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12
};

function getBaseUrl(options = {}) {
  if (options.baseUrl) {
    return tennisDeskConfig.normalizeUrl(options.baseUrl);
  }
  return tennisDeskConfig.getUrl();
}

function getTimeoutMs(options = {}) {
  if (Number.isFinite(options.timeout) && options.timeout > 0) return options.timeout;
  return tennisDeskConfig.getTimeout();
}

function getUserAgent() {
  return tennisDeskConfig.getUserAgent();
}

function sanitizeUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  try {
    return encodeURI(decodeURI(trimmed));
  } catch (e) {
    return encodeURI(trimmed);
  }
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&ndash;|&#8211;/gi, '-')
    .replace(/&mdash;|&#8212;/gi, '-')
    .replace(/&middot;|&#183;/gi, '·')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<[^>]+>/g, ' '));
}

function clampNtrpScale(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 1.0 || num > 7.0) return null;
  const rounded = Math.round(num * 100) / 100;
  return Math.max(2.5, Math.min(4.5, rounded));
}

function normalizeNameTokens(name) {
  let clean = decodeHtmlEntities(String(name || ''))
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .trim();

  // Convert "Last, First Middle" into "First Middle Last"
  if (clean.includes(',')) {
    const commaParts = clean.split(',').map((s) => s.trim()).filter(Boolean);
    if (commaParts.length === 2) {
      clean = `${commaParts[1]} ${commaParts[0]}`;
    }
  }

  return clean
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Matches a candidate display label against the searched player name,
 * ignoring middle names/initials while rejecting spurious club-only hits
 * (e.g. "Alex Weinstein" for query "Alex Lee" when matchedAs === 'club').
 */
function isDeskNameMatch(candidateLabel, targetName) {
  const targetTokens = normalizeNameTokens(targetName);
  const candTokens = normalizeNameTokens(candidateLabel);
  if (targetTokens.length === 0 || candTokens.length === 0) return false;

  if (targetTokens.join(' ') === candTokens.join(' ')) return true;

  if (targetTokens.length === 1) {
    return candTokens[0] === targetTokens[0] || candTokens.includes(targetTokens[0]);
  }

  const targetFirst = targetTokens[0];
  const targetLast = targetTokens[targetTokens.length - 1];

  const hasFirst = candTokens.some((t) => t === targetFirst || (targetFirst.length >= 3 && t.startsWith(targetFirst)));
  const hasLast = candTokens.some((t) => t === targetLast);

  if (hasFirst && hasLast) {
    return true;
  }

  return false;
}

function formatAreaSlug(slug) {
  if (!slug) return null;
  return String(slug)
    .split('-')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function isPreferredDeskLocation(text, areaSlugs = []) {
  const lower = String(text || '').toLowerCase();
  const preferredCity = (tennisDeskConfig.getPreferredCity() || 'San Jose').toLowerCase();
  if (lower && (lower.includes(preferredCity) || lower.includes('silver creek') || lower.includes('scvcc'))) {
    return true;
  }
  const southBaySet = new Set(tennisDeskConfig.getSouthBaySlugs());
  return Array.isArray(areaSlugs) && areaSlugs.some((s) => southBaySet.has(String(s).toLowerCase()));
}

function isNearbyDeskArea(text, areaSlugs = []) {
  const lower = String(text || '').toLowerCase();
  const baySet = new Set(tennisDeskConfig.getBayAreaSlugs());
  if (Array.isArray(areaSlugs) && areaSlugs.some((s) => baySet.has(String(s).toLowerCase()))) {
    return true;
  }
  if (!lower) return false;
  if (tennisDeskConfig.getLocalClubKeywords().some((kw) => lower.includes(kw))) return true;
  const nearbyCities = tennisDeskConfig.getNearbyCities();
  return nearbyCities.some((city) => lower.includes(city));
}

function isOuterNorCalOnly(text, areaSlugs = []) {
  const baySet = new Set(tennisDeskConfig.getBayAreaSlugs());
  if (Array.isArray(areaSlugs) && areaSlugs.length > 0) {
    const hasBay = areaSlugs.some((s) => baySet.has(String(s).toLowerCase()));
    if (!hasBay) return true;
  }
  const lower = String(text || '').toLowerCase();
  if (!lower) return false;
  const hasLocal = tennisDeskConfig.getLocalClubKeywords().some((kw) => lower.includes(kw));
  if (hasLocal) return false;
  return tennisDeskConfig.getOuterNorcalKeywords().some((kw) => lower.includes(kw));
}

function rankSuggestCandidate(candidate, preferredKeywords = []) {
  const disambig = String(candidate?.disambiguator || '').toLowerCase();
  const preferredCity = (tennisDeskConfig.getPreferredCity() || 'San Jose').toLowerCase();
  let score = 0;

  if (candidate?.matchedAs === 'exact') score += 20;
  else if (candidate?.matchedAs === 'words') score += 15;
  else if (candidate?.matchedAs === 'prefix') score += 10;

  if (disambig.includes(preferredCity) || disambig.includes('silver creek') || disambig.includes('scvcc')) {
    score += 120;
  }
  for (const kw of preferredKeywords) {
    if (kw && disambig.includes(String(kw).toLowerCase())) {
      score += 80;
    }
  }
  for (const kw of tennisDeskConfig.getLocalClubKeywords()) {
    if (disambig.includes(kw)) {
      score += 40;
      break;
    }
  }

  const nearbyCities = tennisDeskConfig.getNearbyCities();
  if (nearbyCities.some((city) => disambig.includes(city))) {
    score += 30;
  }

  if (tennisDeskConfig.getOuterNorcalKeywords().some((kw) => disambig.includes(kw))) {
    score -= 60;
  }

  // Prefer active/recent years in disambiguator (e.g. 2026)
  const yearMatches = disambig.match(/\b(20\d{2})\b/g);
  if (yearMatches && yearMatches.length > 0) {
    const maxYear = Math.max(...yearMatches.map(Number));
    score += Math.max(0, maxYear - 2020);
  }

  return score;
}

function parseMonthDayYear(dateText, seasonYear = null, updatedText = null) {
  const clean = decodeHtmlEntities(dateText);
  if (!clean) return null;
  const m = clean.match(/\b([A-Za-z]+)\s+(\d{1,2})(?:,?\s*(\d{4}))?\b/);
  if (!m) return null;
  const monthNum = MONTHS[m[1].toLowerCase()];
  const dayNum = parseInt(m[2], 10);
  if (!monthNum || !dayNum || dayNum < 1 || dayNum > 31) return null;

  let yearNum = m[3] ? parseInt(m[3], 10) : (seasonYear ? parseInt(seasonYear, 10) : new Date().getFullYear());
  if (!Number.isFinite(yearNum) || yearNum < 2000) {
    yearNum = new Date().getFullYear();
  }

  // If no explicit year in match date, guard against Jan/Feb footer with December match
  if (!m[3] && updatedText) {
    const updMatch = decodeHtmlEntities(updatedText).match(/\b([A-Za-z]+)\s+(\d{1,2})\b/);
    if (updMatch) {
      const updMonth = MONTHS[updMatch[1].toLowerCase()];
      if (updMonth && monthNum > updMonth + 1) {
        yearNum -= 1;
      }
    }
  } else if (!m[3] && !seasonYear) {
    const now = new Date();
    if (monthNum > now.getMonth() + 2) {
      yearNum -= 1;
    }
  }

  const mm = String(monthNum).padStart(2, '0');
  const dd = String(dayNum).padStart(2, '0');
  return `${yearNum}-${mm}-${dd}`;
}

/**
 * Parses a server-rendered The Tennis Desk `/p/<id>` profile page HTML.
 */
function parsePlayerPageHtml(html, profileUrl = null) {
  if (!html || typeof html !== 'string') {
    return null;
  }

  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const playerName = h1Match ? stripTags(h1Match[1]) : null;
  const titleText = titleMatch ? stripTags(titleMatch[1]) : '';

  const isProfilePage =
    /data-sum=["']level["']/i.test(html) ||
    /The Tennis Desk/i.test(titleText) ||
    /class=["']club-link["']/i.test(html) ||
    /NTRP\s+rating/i.test(html);

  if (!isProfilePage) {
    return null;
  }

  // 1. Parse Desk level (primary 2-decimal dynamic rating)
  let dynamicRating = null;
  const levelCardMatch = html.match(/data-sum=["']level["'][^>]*>[\s\S]*?<dd[^>]*class=["'][^"']*sum-v[^"']*["'][^>]*>([\s\S]*?)<\/dd>/i);
  if (levelCardMatch) {
    const rawLevel = stripTags(levelCardMatch[1]);
    const numMatch = rawLevel.match(/(\d+(?:\.\d+)?)/);
    if (numMatch && !/no\s+desk\s+level/i.test(rawLevel)) {
      dynamicRating = clampNtrpScale(numMatch[1]);
    }
  }
  if (dynamicRating === null && titleText) {
    const titleLevel = titleText.match(/Desk\s+level\s+(\d+(?:\.\d+)?)/i);
    if (titleLevel) {
      dynamicRating = clampNtrpScale(titleLevel[1]);
    }
  }

  // 2. Parse NTRP benchmark rating fallback (e.g. "NTRP rating 3.5C" or "NTRP 3.5C")
  let ntrpRating = null;
  const metaMatch = html.match(/<p[^>]*class=["'][^"']*meta[^"']*["'][^>]*>([\s\S]*?)<\/p>/i);
  const metaText = metaMatch ? stripTags(metaMatch[1]) : '';
  const ntrpMetaMatch = metaText.match(/NTRP(?:\s+rating)?\s+(\d+(?:\.\d+)?)/i);
  if (ntrpMetaMatch) {
    ntrpRating = clampNtrpScale(ntrpMetaMatch[1]);
  } else if (titleText) {
    const ntrpTitleMatch = titleText.match(/NTRP\s+(\d+(?:\.\d+)?)/i);
    if (ntrpTitleMatch) {
      ntrpRating = clampNtrpScale(ntrpTitleMatch[1]);
    }
  }

  // 3. Extract club & area slugs
  let club = null;
  const clubMatch = html.match(/<a[^>]*class=["'][^"']*club-link[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
  if (clubMatch) {
    club = stripTags(clubMatch[1]) || null;
  } else {
    const descMatch = html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i);
    if (descMatch) {
      const atClub = decodeHtmlEntities(descMatch[1]).match(/\bat\s+([^·•.,]+)/i);
      if (atClub) club = atClub[1].trim();
    }
  }

  const areaSlugs = [];
  const seenSlugs = new Set();
  const leagueHrefRe = /href=["']\/l\/([a-z0-9-]+)\/(\d{4})\//gi;
  let lMatch;
  let latestLeagueYear = null;
  while ((lMatch = leagueHrefRe.exec(html)) !== null) {
    const slug = lMatch[1].toLowerCase();
    const yr = parseInt(lMatch[2], 10);
    if (!seenSlugs.has(slug)) {
      seenSlugs.add(slug);
      areaSlugs.push(slug);
    }
    if (Number.isFinite(yr) && (!latestLeagueYear || yr > latestLeagueYear)) {
      latestLeagueYear = yr;
    }
  }

  // 4. Extract season year and latest rated match date for dynamicRatingDate
  let seasonYear = latestLeagueYear;
  const recordYearMatch = html.match(/data-sum=["']record["'][^>]*>[\s\S]*?<dt[^>]*>(\d{4})\s+record<\/dt>/i);
  if (recordYearMatch) {
    seasonYear = parseInt(recordYearMatch[1], 10);
  }
  const updatedTextMatch = html.match(/Updated\s+([A-Za-z]+\s+\d{1,2})\.?/i);
  const updatedText = updatedTextMatch ? updatedTextMatch[1] : null;

  let dynamicRatingDate = null;
  if (dynamicRating !== null) {
    const firstDateMatch = html.match(/<ol[^>]*class=["'][^"']*lns[^"']*["'][^>]*>[\s\S]*?<a[^>]*class=["'][^"']*ln-date[^"']*["'][^>]*>([\s\S]*?)<\/a>/i) ||
      html.match(/<a[^>]*class=["'][^"']*ln-date[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    if (firstDateMatch) {
      dynamicRatingDate = parseMonthDayYear(firstDateMatch[1], seasonYear, updatedText);
    }
  }

  const rating = dynamicRating !== null ? dynamicRating : ntrpRating;
  const primaryAreaLabel = areaSlugs.length > 0 ? formatAreaSlug(areaSlugs[0]) : null;
  const location = club && primaryAreaLabel
    ? `${club} (${primaryAreaLabel})`
    : (club || primaryAreaLabel || null);

  return {
    playerName,
    rating,
    dynamicRating,
    ntrpRating,
    dynamicRatingDate,
    isDynamicRating: dynamicRating !== null,
    club,
    areaSlugs,
    location,
    profileUrl: sanitizeUrl(profileUrl)
  };
}

/**
 * Low-level HTTP/HTTPS GET helper with timeout & redirect handling.
 */
function fetchHttpRaw(url, options = {}, redirectsLeft = null) {
  const effectiveRedirects = redirectsLeft !== null ? redirectsLeft : tennisDeskConfig.getMaxRedirects();
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(url);
    } catch (err) {
      return reject(err);
    }

    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;
    const timeout = getTimeoutMs(options);

    const reqOptions = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: {
        'User-Agent': getUserAgent(),
        Accept: options.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        ...(options.headers || {})
      },
      timeout
    };

    const req = client.request(reqOptions, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && effectiveRedirects > 0) {
        const nextUrl = new URL(res.headers.location, url).toString();
        res.resume();
        return fetchHttpRaw(nextUrl, options, effectiveRedirects - 1).then(resolve, reject);
      }

      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          status: res.statusCode,
          headers: res.headers,
          url: urlObj.toString(),
          text: () => Promise.resolve(data)
        });
      });
    });

    req.on('error', (err) => reject(err));
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request to ${url} timed out after ${timeout}ms`));
    });
    req.end();
  });
}

async function pacedGet(url, options = {}) {
  const isLoopback = ratingPacer.isLoopbackUrl(url);
  return ratingPacer.schedule(PROVIDER_ID, () => fetchHttpRaw(url, options), {
    url,
    minGapMs: options.minGapMs !== undefined
      ? options.minGapMs
      : (isLoopback && !options.enforcePacing ? undefined : tennisDeskConfig.getMinGapMs()),
    jitterMs: options.jitterMs !== undefined
      ? options.jitterMs
      : (isLoopback && !options.enforcePacing ? undefined : tennisDeskConfig.getJitterMs()),
    enforcePacing: options.enforcePacing,
    bypassPacing: options.bypassPacing
  });
}

async function searchPlayers(cleanName, options = {}) {
  const baseUrl = getBaseUrl(options);
  const suggestUrl = `${baseUrl}/api/pages/suggest?q=${encodeURIComponent(cleanName)}`;
  console.log(`[tennisdesk] Searching The Tennis Desk for "${cleanName}" (${suggestUrl})...`);

  const res = await pacedGet(suggestUrl, {
    ...options,
    accept: 'application/json',
    headers: { Accept: 'application/json', ...(options.headers || {}) }
  });

  if (!res.ok) {
    const retryAfterMs = ratingPacer.parseRetryAfterMs(res.headers);
    const reason = (res.status === 429 || res.status === 403) ? 'rate_limited' : 'fetch_error';
    ratingPacer.recordFailure(PROVIDER_ID, reason, res.status, retryAfterMs);
    return {
      ok: false,
      transient: true,
      reason,
      status: res.status
    };
  }

  let payload;
  try {
    payload = JSON.parse(await res.text());
  } catch (err) {
    return {
      ok: false,
      transient: true,
      reason: 'unexpected_response',
      error: `Invalid JSON from suggest endpoint: ${err.message}`
    };
  }

  if (!payload || payload.unavailable) {
    ratingPacer.recordFailure(PROVIDER_ID, 'rate_limited', 503);
    return {
      ok: false,
      transient: true,
      reason: 'rate_limited'
    };
  }

  ratingPacer.recordSuccess(PROVIDER_ID);

  const people = Array.isArray(payload.people) ? payload.people : [];
  const preferredKeywords = Array.isArray(options.preferredKeywords) ? options.preferredKeywords : [];

  const matched = [];
  const seenHrefs = new Set();
  for (const item of people) {
    if (!item || !item.href || !/\/p\/\d+/i.test(item.href)) continue;
    if (item.kind && item.kind !== 'person') continue;
    const label = decodeHtmlEntities(item.label || '');
    if (!isDeskNameMatch(label, cleanName)) continue;
    if (seenHrefs.has(item.href)) continue;
    seenHrefs.add(item.href);

    matched.push({
      pName: label,
      href: item.href,
      disambiguator: decodeHtmlEntities(item.disambiguator || ''),
      matchedAs: item.matchedAs || null,
      rank: rankSuggestCandidate(item, preferredKeywords)
    });
  }

  matched.sort((a, b) => b.rank - a.rank);
  return { ok: true, candidates: matched };
}

async function fetchProfilePage(profileUrl, options = {}) {
  const cleanUrl = sanitizeUrl(profileUrl);
  const res = await pacedGet(cleanUrl, options);

  if (!res.ok) {
    if (res.status === 404) {
      return { ok: false, transient: false, reason: 'not_found', status: 404 };
    }
    const retryAfterMs = ratingPacer.parseRetryAfterMs(res.headers);
    const reason = (res.status === 429 || res.status === 403) ? 'rate_limited' : 'fetch_error';
    ratingPacer.recordFailure(PROVIDER_ID, reason, res.status, retryAfterMs);
    return { ok: false, transient: true, reason, status: res.status };
  }

  const html = await res.text();
  if (/player not found|page not found/i.test(html) && !/data-sum=["']level["']/i.test(html)) {
    return { ok: false, transient: false, reason: 'not_found' };
  }

  const parsed = parsePlayerPageHtml(html, cleanUrl);
  if (!parsed) {
    return { ok: false, transient: true, reason: 'unexpected_response' };
  }

  ratingPacer.recordSuccess(PROVIDER_ID);
  return { ok: true, profile: parsed };
}

/**
 * Fetches a player's rating, Desk level, dynamic rating date, club/area location,
 * and canonical profile URL from The Tennis Desk.
 */
async function fetchTennisDeskRating(playerName, directProfileUrl = null, options = {}) {
  if (!tennisDeskConfig.isEnabled()) {
    console.log(`[tennisdesk] The Tennis Desk lookups disabled by configuration.`);
    return {
      success: false,
      tennisRecord: false,
      disabled: true,
      provider: PROVIDER_ID,
      rating: null,
      profileUrl: null,
      location: null,
      reason: 'disabled'
    };
  }

  const cleanName = String(playerName || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .trim();

  if (!cleanName || /^player(?:\s+\d+)?$/i.test(cleanName) || /^(?:me|someone)$/i.test(cleanName)) {
    return {
      success: false,
      tennisRecord: false,
      provider: PROVIDER_ID,
      rating: null,
      profileUrl: null,
      location: null,
      reason: 'not_found'
    };
  }

  const cooldown = ratingPacer.getCooldownInfo(PROVIDER_ID);
  if (cooldown.inCooldown && !options.ignoreCooldown) {
    console.warn(`[tennisdesk] Skipping lookup for "${cleanName}" (${Math.ceil(cooldown.remainingMs / 1000)}s cooldown active).`);
    return {
      success: false,
      tennisRecord: false,
      provider: PROVIDER_ID,
      transient: true,
      rating: null,
      profileUrl: null,
      location: null,
      reason: 'rate_limited',
      error: `The Tennis Desk cooldown active (${Math.ceil(cooldown.remainingMs / 1000)}s remaining)`
    };
  }

  const baseUrl = getBaseUrl(options);
  const directUrl = (directProfileUrl && (/thetennisdesk\.com/i.test(directProfileUrl) || directProfileUrl.startsWith(baseUrl)))
    ? sanitizeUrl(directProfileUrl)
    : null;
  const coalesceKey = `${PROVIDER_ID}:${baseUrl}:${(directUrl || cleanName).toLowerCase()}`;

  return ratingPacer.coalesceLookup(coalesceKey, async () => {
    try {
      let chosenProfile = null;

      if (directUrl) {
        const directRes = await fetchProfilePage(directUrl, options);
        if (!directRes.ok) {
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            transient: Boolean(directRes.transient),
            rating: null,
            profileUrl: null,
            location: null,
            reason: directRes.reason || 'not_found',
            ...(directRes.status ? { status: directRes.status } : {})
          };
        }
        chosenProfile = directRes.profile;
      } else {
        const searchRes = await searchPlayers(cleanName, options);
        if (!searchRes.ok) {
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            transient: Boolean(searchRes.transient),
            rating: null,
            profileUrl: null,
            location: null,
            reason: searchRes.reason || 'fetch_error',
            ...(searchRes.status ? { status: searchRes.status } : {}),
            ...(searchRes.error ? { error: searchRes.error } : {})
          };
        }

        const candidates = searchRes.candidates || [];
        console.log(`[tennisdesk] Search completed for "${cleanName}": found ${candidates.length} candidate(s).`);
        if (candidates.length === 0) {
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            rating: null,
            profileUrl: null,
            location: null,
            reason: 'not_found'
          };
        }

        // Check obvious local/preferred candidates directly from suggest disambiguators first
        const preferredCity = (tennisDeskConfig.getPreferredCity() || 'San Jose').toLowerCase();
        const highDisambigMatches = candidates.filter((c) => {
          const d = (c.disambiguator || '').toLowerCase();
          return d.includes(preferredCity) || d.includes('silver creek') || d.includes('scvcc');
        });
        if (highDisambigMatches.length > 1) {
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            rating: null,
            profileUrl: null,
            location: tennisDeskConfig.getPreferredLocation() || `${tennisDeskConfig.getPreferredCity() || 'San Jose'}, CA`,
            reason: 'multiple_in_san_jose',
            details: {
              sanJoseCount: highDisambigMatches.length,
              candidates: highDisambigMatches.map((c) => ({ pName: c.pName, location: c.disambiguator || 'San Jose / South Bay' }))
            }
          };
        }

        let toInspect = [];
        if (highDisambigMatches.length === 1) {
          toInspect = [highDisambigMatches[0]];
        } else {
          // Inspect up to top 3 candidates ordered by local/Bay Area likelihood to verify league area slugs
          const nonOuter = candidates.filter((c) => !isOuterNorCalOnly(c.disambiguator, []));
          const pool = nonOuter.length > 0 ? nonOuter : candidates;
          toInspect = pool.slice(0, 3);
        }

        const inspected = [];
        for (const cand of toInspect) {
          const fullUrl = cand.href.startsWith('http')
            ? cand.href
            : `${baseUrl}${cand.href.startsWith('/') ? cand.href : `/${cand.href}`}`;
          const profRes = await fetchProfilePage(fullUrl, options);
          if (profRes.ok && profRes.profile) {
            inspected.push({ cand, profile: profRes.profile });
          } else if (profRes.transient) {
            return {
              success: false,
              tennisRecord: false,
              provider: PROVIDER_ID,
              transient: true,
              rating: null,
              profileUrl: null,
              location: null,
              reason: profRes.reason || 'fetch_error',
              ...(profRes.status ? { status: profRes.status } : {})
            };
          }
        }

        if (inspected.length === 0) {
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            rating: null,
            profileUrl: null,
            location: null,
            reason: 'not_found'
          };
        }

        const preferredProfiles = inspected.filter(({ profile }) =>
          isPreferredDeskLocation(profile.location || profile.club, profile.areaSlugs)
        );
        const nearbyProfiles = inspected.filter(({ profile }) =>
          isNearbyDeskArea(profile.location || profile.club, profile.areaSlugs)
        );

        if (preferredProfiles.length > 1) {
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            rating: null,
            profileUrl: null,
            location: tennisDeskConfig.getPreferredLocation() || `${tennisDeskConfig.getPreferredCity() || 'San Jose'}, CA`,
            reason: 'multiple_in_san_jose',
            details: {
              sanJoseCount: preferredProfiles.length,
              candidates: preferredProfiles.map(({ cand, profile }) => ({
                pName: profile.playerName || cand.pName,
                location: profile.location || cand.disambiguator || 'South Bay / Lower Peninsula'
              }))
            }
          };
        }

        if (nearbyProfiles.length === 0) {
          const locs = [...new Set(inspected.map(({ profile, cand }) => profile.location || cand.disambiguator).filter(Boolean))];
          return {
            success: false,
            tennisRecord: false,
            provider: PROVIDER_ID,
            rating: null,
            profileUrl: null,
            location: null,
            reason: 'not_in_area',
            details: { locations: locs }
          };
        }

        if (preferredProfiles.length === 1) {
          chosenProfile = preferredProfiles[0].profile;
        } else {
          // Among nearby Bay Area profiles, prefer profiles with a numeric/dynamic rating
          nearbyProfiles.sort((a, b) => {
            const aDyn = a.profile.isDynamicRating ? 1 : 0;
            const bDyn = b.profile.isDynamicRating ? 1 : 0;
            if (bDyn !== aDyn) return bDyn - aDyn;
            const aHas = a.profile.rating !== null ? 1 : 0;
            const bHas = b.profile.rating !== null ? 1 : 0;
            if (bHas !== aHas) return bHas - aHas;
            return (b.cand.rank || 0) - (a.cand.rank || 0);
          });
          chosenProfile = nearbyProfiles[0].profile;
        }
      }

      const ratingDesc = chosenProfile.rating !== null ? chosenProfile.rating : 'Unrated';
      const dateDesc = chosenProfile.dynamicRatingDate ? `, updated ${chosenProfile.dynamicRatingDate}` : '';
      console.log(
        `[tennisdesk] Successfully retrieved rating for "${cleanName}": ${ratingDesc}${dateDesc} ` +
        `(${chosenProfile.location || 'location unknown'}) -> ${chosenProfile.profileUrl}`
      );

      return {
        success: true,
        tennisRecord: true,
        provider: PROVIDER_ID,
        rating: chosenProfile.rating,
        dynamicRating: chosenProfile.dynamicRating,
        ntrpRating: chosenProfile.ntrpRating,
        dynamicRatingDate: chosenProfile.dynamicRatingDate,
        isDynamicRating: chosenProfile.isDynamicRating,
        profileUrl: chosenProfile.profileUrl,
        location: chosenProfile.location,
        club: chosenProfile.club || null,
        areaSlugs: chosenProfile.areaSlugs || []
      };
    } catch (err) {
      console.warn(`[tennisdesk] Lookup failed for "${cleanName}":`, err.message);
      return {
        success: false,
        tennisRecord: false,
        provider: PROVIDER_ID,
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'fetch_error',
        error: err.message
      };
    }
  });
}

module.exports = {
  PROVIDER_ID,
  DEFAULT_BASE_URL,
  BAY_AREA_DESK_SLUGS,
  SOUTH_BAY_DESK_SLUGS,
  fetchTennisDeskRating,
  searchPlayers,
  fetchProfilePage,
  parsePlayerPageHtml,
  parseMonthDayYear,
  isDeskNameMatch,
  isPreferredDeskLocation,
  isNearbyDeskArea,
  rankSuggestCandidate,
  config: tennisDeskConfig,
  getConfig: tennisDeskConfig.getConfig,
  reloadConfig: tennisDeskConfig.reloadConfig,
  updateConfig: tennisDeskConfig.updateConfig,
  saveConfig: tennisDeskConfig.saveConfig,
  formatConfig: tennisDeskConfig.formatConfig
};
