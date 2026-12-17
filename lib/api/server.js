/**
 * HTTP API for the Tenbot companion iOS app.
 *
 * Lets the app list the bot's configured groups and their currently active
 * match polls/lineups, so a player can pick which match they're playing, and
 * record a finished match's score directly via POST /api/scores -- the same
 * recording path "!score" uses, minus the WhatsApp message itself, so a score
 * reported from the app does NOT get posted into the group; it only updates
 * ratings/stats/leaderboard, same as everything else the bot records.
 *
 * Meant to be reached over a private network (e.g. Tailscale) rather than the
 * open internet, since it binds to 0.0.0.0 by default.
 */

const http = require('http');
const crypto = require('crypto');
const express = require('express');

const groupsConfig = require('../groupsConfig');
const scores = require('../commands/player/scores');

/**
 * Which polls the app should be able to pick from. Deliberately broader than
 * lib/pollStore.js's isActivePollStatus (active/filled/stopped), which is what
 * WhatsApp's "!activepolls" uses -- that command considers a poll "done" once a
 * lineup is generated (status flips to 'resolved', see lib/commands/poll/matchups.js
 * and lib/commands/poll/voting.js), but that's exactly the moment a player needs to
 * pick it here to report a score, so 'resolved' has to stay included. Not shared with
 * isActivePollStatus on purpose -- this is a different consumer with a different
 * definition of "still relevant," not a bug fix to the WhatsApp command's behavior.
 */
function isPollSelectableInApp(status) {
  return status === 'active' || status === 'filled' || status === 'stopped' || status === 'resolved';
}

function tokenMatches(provided, expected) {
  const providedBuf = Buffer.from(String(provided || ''));
  const expectedBuf = Buffer.from(String(expected || ''));
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Defensively reconstructs the lineup shape, dropping any set/court that isn't
 * well-formed instead of passing it through -- the iOS app's JSON models decode a
 * poll's whole lineup (and the whole active-polls list) in one go, so a single
 * malformed court entry (e.g. a missing teamA/teamB from some edge case upstream)
 * would otherwise silently break the entire list rather than just that one court.
 */
function sanitizeLineup(schedule) {
  if (!schedule || typeof schedule !== 'object') return null;
  const rawSets = Array.isArray(schedule.sets) ? schedule.sets : [];

  const sets = rawSets
    .map((set) => {
      const rawCourts = Array.isArray(set?.courts) ? set.courts : [];
      const courts = rawCourts
        .filter((court) => court
          && Array.isArray(court.teamA) && court.teamA.length > 0
          && Array.isArray(court.teamB) && court.teamB.length > 0)
        .map((court) => ({
          court: typeof court.court === 'string' ? court.court : String(court.court ?? '?'),
          teamA: court.teamA.filter((n) => typeof n === 'string'),
          teamB: court.teamB.filter((n) => typeof n === 'string')
        }));
      return { set: typeof set?.set === 'number' ? set.set : 0, courts };
    })
    .filter((set) => set.courts.length > 0);

  return {
    type: typeof schedule.type === 'string' ? schedule.type : null,
    sets
  };
}

function summarizePoll(pollId, state) {
  const lineup = sanitizeLineup(state.lastSchedule);
  return {
    pollId,
    parentPollId: state.parentPollId || null,
    title: state.title || state.name || null,
    when: state.when || null,
    playAt: state.playAt || null,
    status: state.status || null,
    pollType: state.type || null,
    lineupType: lineup?.type || null,
    size: state.size || null,
    lineup
  };
}

function buildApp({ getActivePolls }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json());

  app.get('/api/health', (req, res) => {
    res.json({ ok: true });
  });

  app.use((req, res, next) => {
    const expectedToken = process.env.MOBILE_API_TOKEN || '';
    if (!expectedToken) {
      res.status(503).json({ error: 'Mobile API token not configured on the bot (set MOBILE_API_TOKEN).' });
      return;
    }
    const header = req.headers.authorization || '';
    const provided = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
    if (!provided || !tokenMatches(provided, expectedToken)) {
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }
    next();
  });

  app.get('/api/groups', (req, res) => {
    res.json({ groups: groupsConfig.listConfiguredGroups() });
  });

  app.get('/api/active-polls', (req, res) => {
    const chatId = typeof req.query.chatId === 'string' ? req.query.chatId.trim() : '';
    if (!chatId) {
      res.status(400).json({ error: 'chatId query parameter is required' });
      return;
    }
    const activePolls = getActivePolls();
    const polls = [];
    for (const [pollId, state] of activePolls.entries()) {
      if (!state || state.remoteJid !== chatId || !isPollSelectableInApp(state.status)) continue;
      try {
        polls.push(summarizePoll(pollId, state));
      } catch (err) {
        // One malformed poll shouldn't take down the whole list for the app.
        console.error(`⚠️  Mobile API: failed to summarize poll ${pollId}, skipping it:`, err?.message);
      }
    }
    res.json({ polls });
  });

  app.post('/api/scores', (req, res) => {
    const body = req.body || {};
    const chatId = typeof body.chatId === 'string' ? body.chatId.trim() : '';
    const winners = body.winners;
    const losers = body.losers;
    const sets = body.sets;

    if (!chatId) {
      return res.status(400).json({ error: 'chatId is required' });
    }
    const isNameArray = (v) => Array.isArray(v) && v.length > 0 && v.every((n) => typeof n === 'string' && n.trim());
    if (!isNameArray(winners)) {
      return res.status(400).json({ error: 'winners must be a non-empty array of player names' });
    }
    if (!isNameArray(losers)) {
      return res.status(400).json({ error: 'losers must be a non-empty array of player names' });
    }
    const isSetArray = Array.isArray(sets) && sets.length > 0 && sets.every(
      (s) => Array.isArray(s) && s.length === 2 && Number.isInteger(s[0]) && Number.isInteger(s[1])
    );
    if (!isSetArray) {
      return res.status(400).json({ error: 'sets must be a non-empty array of [winnerGames, loserGames] pairs' });
    }

    try {
      const summary = scores.applyScoreReport({ winners, losers, sets, chatId });
      res.json({ ok: true, summary });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Failed to record score' });
    }
  });

  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // express.json() throws a SyntaxError (not passed to route handlers) on malformed
  // bodies; without this it'd fall through to Express's default HTML error page.
  app.use((err, req, res, next) => {
    res.status(400).json({ error: 'Invalid JSON body' });
  });

  return app;
}

let serverInstance = null;

/**
 * Starts the mobile API server once. Safe to call multiple times (no-op after the first).
 * `getActivePolls` is a closure so the server always reads the bot's live in-memory Map
 * rather than a stale snapshot taken at startup.
 */
function start({ getActivePolls, port, host } = {}) {
  if (serverInstance) return serverInstance;
  if (typeof getActivePolls !== 'function') {
    throw new Error('mobileApiServer.start requires a getActivePolls() function');
  }

  const resolvedPort = Number(port || process.env.MOBILE_API_PORT || 7890);
  const resolvedHost = host || process.env.MOBILE_API_HOST || '0.0.0.0';

  if (!process.env.MOBILE_API_TOKEN) {
    console.warn('⚠️  MOBILE_API_TOKEN not set -- the mobile API will reject all authenticated requests until it is set in .env.');
  }

  const app = buildApp({ getActivePolls });
  serverInstance = http.createServer(app);
  serverInstance.on('error', (err) => {
    console.error(`⚠️  Mobile API server error:`, err.message);
  });
  serverInstance.listen(resolvedPort, resolvedHost, () => {
    console.log(`📱 Mobile API listening on ${resolvedHost}:${resolvedPort}`);
  });
  return serverInstance;
}

function stop() {
  if (serverInstance) {
    serverInstance.close();
    serverInstance = null;
  }
}

module.exports = { start, stop, buildApp };
