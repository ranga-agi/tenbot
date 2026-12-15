/**
 * Read-only HTTP API for the Tenbot companion iOS app.
 *
 * Lets the app list the bot's configured groups and their currently active
 * match polls/lineups, so a player can pick which match they're playing. This
 * API is intentionally read-only -- the app still reports scores back the same
 * way a person would: by sending a "!score" formatted message into WhatsApp.
 *
 * Meant to be reached over a private network (e.g. Tailscale) rather than the
 * open internet, since it binds to 0.0.0.0 by default.
 */

const http = require('http');
const crypto = require('crypto');
const express = require('express');

const groupsConfig = require('../groupsConfig');
const { isActivePollStatus } = require('../pollStore');

function tokenMatches(provided, expected) {
  const providedBuf = Buffer.from(String(provided || ''));
  const expectedBuf = Buffer.from(String(expected || ''));
  if (providedBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function summarizePoll(pollId, state) {
  return {
    pollId,
    parentPollId: state.parentPollId || null,
    title: state.title || state.name || null,
    when: state.when || null,
    playAt: state.playAt || null,
    status: state.status || null,
    pollType: state.type || null,
    lineupType: state.lastSchedule?.type || null,
    size: state.size || null,
    lineup: state.lastSchedule || null
  };
}

function buildApp({ getActivePolls }) {
  const app = express();
  app.disable('x-powered-by');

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
    const polls = [...activePolls.entries()]
      .filter(([, state]) => state && state.remoteJid === chatId && isActivePollStatus(state.status))
      .map(([pollId, state]) => summarizePoll(pollId, state));
    res.json({ polls });
  });

  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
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
