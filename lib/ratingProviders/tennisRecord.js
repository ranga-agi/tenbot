/**
 * TennisRecord lookup module
 * Fetches estimated dynamic ratings or NTRP benchmark ratings from TennisRecord.com.
 * When multiple players match the same name, prioritizes players from San Jose, CA (or configured preferredLocation).
 *
 * Configurable SSL certificate validation check allows suspending certificate
 * verification when TennisRecord.com SSL certificates expire.
 *
 * Automatically handles TennisRecord's SHA-256 Proof-of-Work browser verification
 * challenge (/BrowserChallenge.ashx) and caches the resulting cookies in memory.
 *
 * Fully configurable via config/tennisrecord.json, config/groups.json, or environment variables.
 */

const https = require('https');
const http = require('http');
const crypto = require('crypto');
const tennisRecordConfig = require('./tennisRecordConfig');
const pollTime = require('../pollTime');
const ratingPacer = require('./ratingPacer');

const PROVIDER_ID = 'tennisrecord';

// In-memory cookie jar keyed by lowercase hostname -> Map(cookieName -> cookieValue)
const cookieJar = new Map();
// Deduplicate concurrent browser verification challenges per origin
const inFlightChallenges = new Map();

function setCertCheckSuspended(suspended) {
  const result = tennisRecordConfig.setCertCheckSuspended(suspended);
  console.log(`[tennisrecord] SSL certificate check ${result ? 'SUSPENDED (insecure allowed)' : 'RESUMED (strict verification)'}`);
  return result;
}

function getCertCheckSuspended() {
  return tennisRecordConfig.isCertCheckSuspended();
}

function suspendCertCheck() {
  return setCertCheckSuspended(true);
}

function resumeCertCheck() {
  return setCertCheckSuspended(false);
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

function updateCookiesFromHeaders(hostname, headers = {}) {
  if (!hostname || !headers) return;
  const setCookie = headers['set-cookie'];
  if (!setCookie) return;
  const cookieList = Array.isArray(setCookie) ? setCookie : [setCookie];
  const hostKey = hostname.toLowerCase();
  let hostCookies = cookieJar.get(hostKey);
  if (!hostCookies) {
    hostCookies = new Map();
    cookieJar.set(hostKey, hostCookies);
  }
  for (const raw of cookieList) {
    if (!raw || typeof raw !== 'string') continue;
    const firstPart = raw.split(';')[0].trim();
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = firstPart.slice(0, eqIdx).trim();
    const value = firstPart.slice(eqIdx + 1).trim();
    if (!name) continue;
    if (!value) {
      hostCookies.delete(name);
    } else {
      hostCookies.set(name, value);
    }
  }
}

function getCookieHeader(hostname, existingHeader = null) {
  const merged = new Map();
  const hostCookies = hostname ? cookieJar.get(hostname.toLowerCase()) : null;
  if (hostCookies) {
    for (const [k, v] of hostCookies.entries()) {
      merged.set(k, v);
    }
  }
  if (existingHeader && typeof existingHeader === 'string') {
    for (const part of existingHeader.split(';')) {
      const trimmed = part.trim();
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        merged.set(trimmed.slice(0, eqIdx).trim(), trimmed.slice(eqIdx + 1).trim());
      }
    }
  }
  if (merged.size === 0) return null;
  return Array.from(merged.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
}

function clearBrowserCookies(hostname = null) {
  if (hostname) {
    cookieJar.delete(String(hostname).toLowerCase());
  } else {
    cookieJar.clear();
  }
}

function isBrowserVerificationPage(html) {
  if (!html || typeof html !== 'string') return false;
  return (
    /BrowserChallenge\.ashx/i.test(html) ||
    /javascript\/browser-protection\.js/i.test(html) ||
    (/<title>\s*Browser Verification\s*<\/title>/i.test(html) && /Checking your browser/i.test(html))
  );
}

function solvePoWChallenge(token, maxAttempts = 10000000) {
  if (!token || typeof token !== 'string') return null;
  for (let counter = 0; counter < maxAttempts; counter++) {
    const hash = crypto.createHash('sha256').update(`${token}:${counter}`).digest();
    if (hash[0] === 0 && (hash[1] & 0xF0) === 0) {
      return counter;
    }
  }
  return null;
}

/**
 * Low-level HTTP/HTTPS request helper supporting configurable rejectUnauthorized,
 * redirect following, and in-memory cookie jar propagation.
 */
function fetchHttpRaw(url, options = {}, maxRedirects = null) {
  const effectiveMaxRedirects = maxRedirects !== null ? maxRedirects : tennisRecordConfig.getMaxRedirects();
  return new Promise((resolve, reject) => {
    let urlObj;
    try {
      urlObj = new URL(url);
    } catch (err) {
      return reject(err);
    }

    const isHttps = urlObj.protocol === 'https:';
    const client = isHttps ? https : http;

    const timeout = options.timeout || tennisRecordConfig.getTimeout();
    const baseHeaders = { ...(options.headers || {}) };
    const existingCookie = baseHeaders.Cookie || baseHeaders.cookie || null;
    delete baseHeaders.Cookie;
    delete baseHeaders.cookie;
    const cookieHeader = getCookieHeader(urlObj.hostname, existingCookie);

    const reqOptions = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: {
        'User-Agent': tennisRecordConfig.getUserAgent(),
        ...baseHeaders,
        ...(cookieHeader ? { Cookie: cookieHeader } : {})
      },
      timeout
    };

    if (isHttps) {
      reqOptions.rejectUnauthorized = !tennisRecordConfig.isCertCheckSuspended();
    }

    const req = client.request(reqOptions, (res) => {
      updateCookiesFromHeaders(urlObj.hostname, res.headers);

      // Handle redirects
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && effectiveMaxRedirects > 0) {
        const nextUrl = new URL(res.headers.location, url).toString();
        res.resume();
        const nextOptions = { ...options };
        if (reqOptions.method === 'POST' && [301, 302, 303].includes(res.statusCode)) {
          nextOptions.method = 'GET';
          delete nextOptions.body;
          if (nextOptions.headers) {
            const cleanHeaders = { ...nextOptions.headers };
            delete cleanHeaders['Content-Type'];
            delete cleanHeaders['content-type'];
            delete cleanHeaders['Content-Length'];
            delete cleanHeaders['content-length'];
            nextOptions.headers = cleanHeaders;
          }
        }
        return fetchHttpRaw(nextUrl, nextOptions, effectiveMaxRedirects - 1).then(resolve, reject);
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

    req.on('error', (err) => {
      reject(err);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request to ${url} timed out after ${reqOptions.timeout}ms`));
    });

    if (options.body) {
      req.write(options.body);
    }
    req.end();
  });
}

async function solveBrowserChallenge(originUrl, options = {}) {
  const urlObj = new URL(originUrl);
  const origin = urlObj.origin;
  const hostname = urlObj.hostname.toLowerCase();

  if (inFlightChallenges.has(origin)) {
    return inFlightChallenges.get(origin);
  }

  const promise = (async () => {
    try {
      // Clear stale cookies for this host so expired BrowserVerified cookies don't interfere
      clearBrowserCookies(hostname);

      const challengeUrl = `${origin}/BrowserChallenge.ashx?action=challenge`;
      const challengeRes = await fetchHttpRaw(challengeUrl, {
        method: 'GET',
        timeout: options.timeout,
        headers: {
          Accept: 'application/json'
        }
      });

      if (!challengeRes.ok) {
        const err = new Error(`Could not obtain browser challenge (HTTP ${challengeRes.status}).`);
        err.isBrowserChallengeError = true;
        throw err;
      }

      let challengeData;
      try {
        challengeData = JSON.parse(await challengeRes.text());
      } catch (parseErr) {
        const err = new Error(`Invalid browser challenge JSON: ${parseErr.message}`);
        err.isBrowserChallengeError = true;
        throw err;
      }

      const token = challengeData?.token;
      if (!token) {
        const err = new Error('Browser challenge response missing token.');
        err.isBrowserChallengeError = true;
        throw err;
      }

      const startedAt = Date.now();
      const counter = solvePoWChallenge(token);
      if (counter === null) {
        const err = new Error('Browser PoW challenge could not be solved within max attempts.');
        err.isBrowserChallengeError = true;
        throw err;
      }

      const verifyUrl = `${origin}/BrowserChallenge.ashx?action=verify`;
      const verifyRes = await fetchHttpRaw(verifyUrl, {
        method: 'POST',
        timeout: options.timeout,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Origin: origin,
          Referer: `${origin}/`
        },
        body: JSON.stringify({ token, counter })
      });

      if (!verifyRes.ok) {
        const err = new Error(`Browser verification POST failed (HTTP ${verifyRes.status}).`);
        err.isBrowserChallengeError = true;
        throw err;
      }

      let verifyData;
      try {
        verifyData = JSON.parse(await verifyRes.text());
      } catch (parseErr) {
        const err = new Error(`Invalid browser verification JSON: ${parseErr.message}`);
        err.isBrowserChallengeError = true;
        throw err;
      }

      if (!verifyData || verifyData.verified !== true) {
        const err = new Error('Browser verification was rejected by server.');
        err.isBrowserChallengeError = true;
        throw err;
      }

      console.log(`[tennisrecord] Browser verification solved in ${Date.now() - startedAt}ms (counter=${counter}) for ${origin}`);
      return true;
    } finally {
      inFlightChallenges.delete(origin);
    }
  })();

  inFlightChallenges.set(origin, promise);
  return promise;
}

/**
 * High-level HTTP/HTTPS request helper that automatically solves TennisRecord's
 * browser verification challenge when encountered and retries the request.
 */
async function fetchHttp(url, options = {}, maxRedirects = null) {
  const effectiveMaxRedirects = maxRedirects !== null ? maxRedirects : tennisRecordConfig.getMaxRedirects();
  const res = await fetchHttpRaw(url, options, effectiveMaxRedirects);
  const body = await res.text();

  if (isBrowserVerificationPage(body) && !options._challengeRetried) {
    const resolvedUrl = res.url || url;
    const origin = new URL(resolvedUrl).origin;
    console.log(`[tennisrecord] Browser verification challenge detected for ${resolvedUrl} -- solving PoW challenge...`);
    await solveBrowserChallenge(origin, { timeout: options.timeout });
    return fetchHttp(resolvedUrl, { ...options, _challengeRetried: true }, effectiveMaxRedirects);
  }

  return res;
}

function parseTennisRecordDateKey(rawDate) {
  if (!rawDate) return null;
  if (rawDate instanceof Date) {
    return Number.isNaN(rawDate.getTime()) ? null : pollTime.getSanJoseDateKey(rawDate);
  }
  const str = String(rawDate).trim();
  if (!str || /^-+$/.test(str)) return null;

  const usMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (usMatch) {
    const month = parseInt(usMatch[1], 10);
    const day = parseInt(usMatch[2], 10);
    const year = parseInt(usMatch[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
    return null;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    return str;
  }

  const parsed = new Date(str);
  if (!Number.isNaN(parsed.getTime())) {
    return pollTime.getSanJoseDateKey(parsed);
  }
  return null;
}

function parseProfileRatingDetails(html) {
  if (!html) return { rating: null, dynamicRating: null, dynamicRatingDate: null, isDynamicRating: false };
  if (!html.includes('Player Profile') || html.includes('No Player Found')) {
    return { rating: null, dynamicRating: null, dynamicRatingDate: null, isDynamicRating: false };
  }

  // 1. Try to extract Estimated Dynamic Rating (e.g. 3.4950) and its update date (e.g. 11/5/2026)
  const dynamicCellMatch = html.match(/Estimated Dynamic Rating\s*<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/i);
  if (dynamicCellMatch) {
    const cellHtml = dynamicCellMatch[1];
    const dynamicValMatch = cellHtml.match(/^\s*(?:<[^>]+>\s*)*([0-9]+(?:\.[0-9]+)?)/i);
    if (dynamicValMatch && parseFloat(dynamicValMatch[1]) > 0) {
      const val = Math.round(parseFloat(dynamicValMatch[1]) * 100) / 100;
      const dateMatch = cellHtml.match(/(\d{1,2}\/\d{1,2}\/\d{4})/);
      const dynamicRatingDate = dateMatch ? parseTennisRecordDateKey(dateMatch[1]) : null;
      return {
        rating: val,
        dynamicRating: val,
        dynamicRatingDate,
        isDynamicRating: true
      };
    }
  }

  // 2. Fall back to NTRP benchmark rating (e.g. "3.5 S", "4.0 C", etc.)
  const ntrpMatch = html.match(/<span style="font-weight:bold;">\s*([2-7]\.[05]|[2-7]\.\d+)\s*[A-Za-z]*/i);
  if (ntrpMatch && parseFloat(ntrpMatch[1]) > 0) {
    const val = Math.round(parseFloat(ntrpMatch[1]) * 100) / 100;
    return {
      rating: val,
      dynamicRating: null,
      dynamicRatingDate: null,
      isDynamicRating: false
    };
  }

  return { rating: null, dynamicRating: null, dynamicRatingDate: null, isDynamicRating: false };
}

function parseProfileRating(html) {
  return parseProfileRatingDetails(html).rating;
}

function parseProfileLocation(html) {
  if (!html) return null;
  const locMatch = html.match(/Location\s*<\/td>\s*<td[^>]*>\s*(?:<[^>]+>)*([^<]+)/i) ||
                   html.match(/City\s*,\s*State\s*<\/td>\s*<td[^>]*>\s*(?:<[^>]+>)*([^<]+)/i) ||
                   html.match(/Area\s*<\/td>\s*<td[^>]*>\s*(?:<[^>]+>)*([^<]+)/i);
  if (locMatch && locMatch[1]) {
    const clean = locMatch[1].replace(/&nbsp;/g, ' ').trim();
    if (clean && clean !== '----') return clean;
  }
  return null;
}

function getNearbyCitiesRegex() {
  const cities = tennisRecordConfig.getNearbyCities();
  return new RegExp(`\\b(${cities.join('|')})\\b`, 'i');
}

function isSanJoseLocation(location = '') {
  const loc = String(location).trim().toLowerCase();
  if (!loc) return false;
  const preferredCity = tennisRecordConfig.getPreferredCity().toLowerCase();
  return loc.includes(preferredCity);
}

function isSanJoseOrNearbyLocation(location = '') {
  const loc = String(location).trim().toLowerCase();
  if (!loc) return false;
  return rankLocation(loc) >= 100;
}

function rankLocation(location = '') {
  const loc = String(location).trim().toLowerCase();
  if (!loc) return 0;

  const preferredCity = tennisRecordConfig.getPreferredCity().toLowerCase();
  const nearbyRegex = getNearbyCitiesRegex();

  // Highest priority: Preferred city (e.g. San Jose, CA)
  if (loc.includes(preferredCity) && (loc.includes('ca') || loc.includes('california'))) return 1000;
  if (loc.includes(preferredCity)) return 500;

  // Next: Nearby South Bay / Bay Area, CA cities
  if (nearbyRegex.test(loc) && (/\bca\b/i.test(loc) || loc.includes('california'))) {
    return 200;
  }
  if (nearbyRegex.test(loc)) {
    return 100;
  }

  // California general
  if (/\bca\b/i.test(loc) || loc.includes('california')) return 50;

  return 10;
}

/**
 * Searches TennisRecord for a player's rating.
 * If multiple players match the name, prioritizes the player from San Jose, CA (or preferredLocation).
 * If directProfileUrl is supplied, fetches directly from that profile page.
 * Returns an object { success, tennisRecord, rating, profileUrl, location, reason, transient, details } or null.
 */
function pacedFetchHttp(url, fetchOpts = {}, pacingOpts = {}) {
  return ratingPacer.schedule(PROVIDER_ID, () => fetchHttp(url, fetchOpts), {
    url,
    minGapMs: pacingOpts.minGapMs,
    jitterMs: pacingOpts.jitterMs,
    enforcePacing: pacingOpts.enforcePacing,
    bypassPacing: pacingOpts.bypassPacing
  });
}

async function fetchTennisRecordRating(name, directProfileUrl = null, options = {}) {
  if (!name || typeof name !== 'string') return null;

  if (!tennisRecordConfig.isEnabled()) {
    console.log(`[tennisrecord] TennisRecord lookups disabled by configuration.`);
    return {
      success: false,
      tennisRecord: false,
      disabled: true,
      rating: null,
      profileUrl: null,
      location: null,
      reason: 'disabled'
    };
  }

  // Clean name from digits, parentheticals, guest tags
  const cleanName = name
    .replace(/\([^)]*\)/g, '')
    .replace(/#\d+/g, '')
    .trim();

  const directNote = directProfileUrl ? ` (direct profile URL: ${directProfileUrl})` : '';
  console.log(`[tennisrecord] Fetching rating for "${cleanName}"${directNote}...`);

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
    console.warn(`[tennisrecord] Skipping lookup for "${cleanName}" (${Math.ceil(cooldown.remainingMs / 1000)}s cooldown active).`);
    return {
      success: false,
      tennisRecord: false,
      provider: PROVIDER_ID,
      transient: true,
      rating: null,
      profileUrl: null,
      location: null,
      reason: 'rate_limited',
      error: `TennisRecord cooldown active (${Math.ceil(cooldown.remainingMs / 1000)}s remaining)`
    };
  }

  const parts = cleanName.split(/\s+/);
  const firstName = parts[0] || '';
  const lastName = parts.slice(1).join(' ') || '';
  const baseUrl = tennisRecordConfig.getUrl();
  const coalesceKey = `${PROVIDER_ID}:${baseUrl}:${(sanitizeUrl(directProfileUrl) || cleanName).toLowerCase()}`;

  return ratingPacer.coalesceLookup(coalesceKey, async () => {
  try {
    let targetProfileUrl = sanitizeUrl(directProfileUrl);
    let selectedLocation = null;

    // Search search.aspx if no direct profile URL was supplied
    if (!targetProfileUrl && firstName) {
      let searchRes;
      try {
        const params = new URLSearchParams();
        params.append('firstname', firstName);
        params.append('lastname', lastName);

        const searchUrl = tennisRecordConfig.getSearchUrl();
        console.log(`[tennisrecord] Searching TennisRecord for "${cleanName}" (${searchUrl})...`);
        searchRes = await pacedFetchHttp(searchUrl, {
          method: 'POST',
          headers: {
            'User-Agent': tennisRecordConfig.getUserAgent(),
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: params.toString()
        }, options);
      } catch (searchErr) {
        const reason = searchErr.isBrowserChallengeError ? 'browser_verification' : 'fetch_error';
        ratingPacer.recordFailure(PROVIDER_ID, reason);
        console.warn(`[tennisrecord] Search error for "${cleanName}":`, searchErr.message);
        return {
          success: false,
          tennisRecord: false,
          provider: PROVIDER_ID,
          transient: true,
          rating: null,
          profileUrl: null,
          location: null,
          reason,
          error: searchErr.message
        };
      }

      if (!searchRes.ok) {
        const errBody = await searchRes.text();
        const reason = searchRes.status === 429
          ? 'rate_limited'
          : (isBrowserVerificationPage(errBody) ? 'browser_verification' : 'fetch_error');
        ratingPacer.recordFailure(PROVIDER_ID, reason, searchRes.status, ratingPacer.parseRetryAfterMs(searchRes.headers));
        console.warn(`[tennisrecord] Search HTTP ${searchRes.status} for "${cleanName}" (${reason}).`);
        return {
          success: false,
          tennisRecord: false,
          provider: PROVIDER_ID,
          transient: true,
          rating: null,
          profileUrl: null,
          location: null,
          reason,
          status: searchRes.status
        };
      }

      const searchHtml = await searchRes.text();
      if (isBrowserVerificationPage(searchHtml)) {
        ratingPacer.recordFailure(PROVIDER_ID, 'browser_verification');
        console.warn(`[tennisrecord] Search blocked by browser verification for "${cleanName}".`);
        return {
          success: false,
          tennisRecord: false,
          provider: PROVIDER_ID,
          transient: true,
          rating: null,
          profileUrl: null,
          location: null,
          reason: 'browser_verification'
        };
      }

      const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let match;
      const candidates = [];
      const seenHrefs = new Set();

      while ((match = rowRegex.exec(searchHtml)) !== null) {
        const rowHtml = match[1];
        const linkMatch = rowHtml.match(/<a[^>]+href=["']([^"']*profile\.aspx[^"']*)["'][^>]*>(.*?)<\/a>/i);
        if (linkMatch) {
          const href = linkMatch[1];
          if (seenHrefs.has(href)) continue;
          seenHrefs.add(href);

          const pName = linkMatch[2].replace(/<[^>]+>/g, '').trim();
          const tdMatches = [...rowHtml.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((td) => td[1].replace(/<[^>]+>/g, '').trim());
          const location = tdMatches[1] || '';
          const ratingStr = tdMatches[3] || '';

          const cleanLower = cleanName.toLowerCase();
          const pLower = pName.toLowerCase();

          // Exact name match or contains both first & last
          const isNameMatch = pLower === cleanLower ||
            (lastName && pLower.includes(firstName.toLowerCase()) && pLower.includes(lastName.toLowerCase())) ||
            (!lastName && pLower.startsWith(cleanLower));

          if (isNameMatch) {
            candidates.push({
              href,
              pName,
              location,
              ratingStr,
              rank: rankLocation(location)
            });
          }
        }
      }

      console.log(`[tennisrecord] Search completed for "${cleanName}": found ${candidates.length} candidate(s).`);

      // Condition 1: Tennis record URL not found (or unexpected non-search page)
      if (candidates.length === 0) {
        const looksLikeSearchPage = /firstname/i.test(searchHtml) || /no\s*(?:player|match|result)/i.test(searchHtml);
        if (!looksLikeSearchPage) {
          console.warn(`[tennisrecord] Unexpected search response for "${cleanName}" (missing search markers).`);
          return {
            success: false,
            tennisRecord: false,
            transient: true,
            rating: null,
            profileUrl: null,
            location: null,
            reason: 'unexpected_response'
          };
        }
        ratingPacer.recordSuccess(PROVIDER_ID);
        console.warn(`[tennisrecord] No matching players found on TennisRecord for "${cleanName}".`);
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

      const preferredCity = tennisRecordConfig.getPreferredCity();
      const preferredLocMatches = candidates.filter((c) => isSanJoseLocation(c.location));
      const nearbyMatches = candidates.filter((c) => isSanJoseOrNearbyLocation(c.location));

      // Condition 3: Multiple players with same name found in preferred city
      if (preferredLocMatches.length > 1) {
        ratingPacer.recordSuccess(PROVIDER_ID);
        console.warn(`[tennisrecord] Multiple players (${preferredLocMatches.length}) found in ${preferredCity} for "${cleanName}".`);
        return {
          success: false,
          tennisRecord: false,
          provider: PROVIDER_ID,
          rating: null,
          profileUrl: null,
          location: `${preferredCity}, CA`,
          reason: 'multiple_in_san_jose',
          details: {
            sanJoseCount: preferredLocMatches.length,
            candidates: preferredLocMatches
          }
        };
      }

      // Condition 2: Player with name not found within preferred city or nearby areas
      if (nearbyMatches.length === 0) {
        ratingPacer.recordSuccess(PROVIDER_ID);
        console.warn(`[tennisrecord] Player "${cleanName}" not found within ${preferredCity} or nearby areas. Candidates found: ${candidates.map((c) => c.location).join(', ')}`);
        return {
          success: false,
          tennisRecord: false,
          provider: PROVIDER_ID,
          rating: null,
          profileUrl: null,
          location: null,
          reason: 'not_in_area',
          details: {
            locations: [...new Set(candidates.map((c) => c.location).filter(Boolean))]
          }
        };
      }

      // Pick single preferred city match or highest-ranked nearby Bay Area match
      let chosen = null;
      if (preferredLocMatches.length === 1) {
        chosen = preferredLocMatches[0];
      } else {
        nearbyMatches.sort((a, b) => {
          if (b.rank !== a.rank) return b.rank - a.rank;
          const aHasRating = a.ratingStr && a.ratingStr !== '----' ? 1 : 0;
          const bHasRating = b.ratingStr && b.ratingStr !== '----' ? 1 : 0;
          return bHasRating - aHasRating;
        });
        chosen = nearbyMatches[0];
      }

      if (chosen?.href) {
        const path = chosen.href.startsWith('/') ? chosen.href : `/${chosen.href}`;
        const baseUrl = tennisRecordConfig.getUrl();
        targetProfileUrl = sanitizeUrl(`${baseUrl}${path}`);
        selectedLocation = chosen.location || null;
        console.log(`[tennisrecord] Selected profile for "${cleanName}": "${chosen.pName}" (${chosen.location || 'Unknown location'}) -> ${targetProfileUrl}`);
      }
    }

    if (!targetProfileUrl) {
      return {
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'not_found'
      };
    }

    console.log(`[tennisrecord] Fetching profile page for "${cleanName}" from ${targetProfileUrl}...`);
    const res = await pacedFetchHttp(targetProfileUrl, {
      headers: {
        'User-Agent': tennisRecordConfig.getUserAgent()
      }
    }, options);

    if (!res.ok) {
      const errHtml = await res.text();
      if (res.status === 404 || errHtml.includes('No Player Found')) {
        ratingPacer.recordSuccess(PROVIDER_ID);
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
      const reason = res.status === 429
        ? 'rate_limited'
        : (isBrowserVerificationPage(errHtml) ? 'browser_verification' : 'fetch_error');
      ratingPacer.recordFailure(PROVIDER_ID, reason, res.status, ratingPacer.parseRetryAfterMs(res.headers));
      console.warn(`[tennisrecord] Profile HTTP ${res.status} for "${cleanName}" (${reason}).`);
      return {
        success: false,
        tennisRecord: false,
        provider: PROVIDER_ID,
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason,
        status: res.status
      };
    }

    const html = await res.text();
    if (isBrowserVerificationPage(html)) {
      ratingPacer.recordFailure(PROVIDER_ID, 'browser_verification');
      console.warn(`[tennisrecord] Profile page blocked by browser verification for "${cleanName}".`);
      return {
        success: false,
        tennisRecord: false,
        provider: PROVIDER_ID,
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'browser_verification'
      };
    }

    if (html.includes('No Player Found')) {
      return {
        success: false,
        tennisRecord: false,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'not_found'
      };
    }

    if (!html.includes('Player Profile') && !parseProfileRating(html)) {
      console.warn(`[tennisrecord] Unexpected profile HTML for "${cleanName}" (missing "Player Profile" marker).`);
      return {
        success: false,
        tennisRecord: false,
        transient: true,
        rating: null,
        profileUrl: null,
        location: null,
        reason: 'unexpected_response'
      };
    }

    const ratingDetails = parseProfileRatingDetails(html);
    const rating = ratingDetails.rating;
    const profileLoc = parseProfileLocation(html);
    const ratingDesc = rating !== null ? rating : 'Unrated';
    const dateDesc = ratingDetails.dynamicRatingDate ? `, updated ${ratingDetails.dynamicRatingDate}` : '';
    console.log(`[tennisrecord] Successfully retrieved rating for "${cleanName}": ${ratingDesc}${dateDesc} (${selectedLocation || profileLoc || 'location unknown'}) -> ${targetProfileUrl}`);

    ratingPacer.recordSuccess(PROVIDER_ID);
    return {
      success: true,
      tennisRecord: true,
      provider: PROVIDER_ID,
      rating,
      dynamicRating: ratingDetails.dynamicRating,
      dynamicRatingDate: ratingDetails.dynamicRatingDate,
      isDynamicRating: ratingDetails.isDynamicRating,
      profileUrl: targetProfileUrl,
      location: selectedLocation || profileLoc
    };
  } catch (err) {
    const reason = err.isBrowserChallengeError ? 'browser_verification' : 'fetch_error';
    ratingPacer.recordFailure(PROVIDER_ID, reason);
    console.warn(`[tennisrecord] Lookup failed for "${cleanName}":`, err.message);
    return {
      success: false,
      tennisRecord: false,
      provider: PROVIDER_ID,
      transient: true,
      rating: null,
      profileUrl: null,
      location: null,
      reason,
      error: err.message
    };
  }
  });
}

module.exports = {
  fetchTennisRecordRating,
  parseProfileRating,
  parseProfileRatingDetails,
  parseTennisRecordDateKey,
  rankLocation,
  isSanJoseLocation,
  isSanJoseOrNearbyLocation,
  isBrowserVerificationPage,
  solvePoWChallenge,
  clearBrowserCookies,
  setCertCheckSuspended,
  getCertCheckSuspended,
  suspendCertCheck,
  resumeCertCheck,
  config: tennisRecordConfig,
  getConfig: tennisRecordConfig.getConfig,
  reloadConfig: tennisRecordConfig.reloadConfig,
  updateConfig: tennisRecordConfig.updateConfig,
  saveConfig: tennisRecordConfig.saveConfig,
  formatConfig: tennisRecordConfig.formatConfig
};
