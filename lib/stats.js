/**
 * Persistence for the tennis group's availability and scores.
 *
 * Folder structure:
 *   - data/availability/<groupId>.json: Group-scoped availability (!free, !notfree, !clearfree).
 *   - data/scores/<groupId>.json: Group-scoped match scores and points (!score, !scores).
 *
 * Leaderboard rules:
 *   - Points system: 1 point per game won + 2 points per set won.
 *   - Tiebreaker: player with fewer games lost is ranked higher.
 *   - Leaderboard standings automatically reset at the beginning of each calendar month (in San Jose / Pacific time).
 *   - Scores are preserved according to the configurable calendar-month retention setting (`scoresRetentionMonths`, default 1); older matches are automatically pruned once the applicable leaderboard posts.
 *   - Matches can be queried by recent count, specific day, date range, or group.
 *   - Scores can be modified or deleted, cleanly reverting player rating impacts.
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
const AVAILABILITY_DIR = path.join(DATA_DIR, 'availability');
const SCORES_DIR = path.join(DATA_DIR, 'scores');
const LEADERBOARD_NOTIFICATIONS_FILE = path.join(DATA_DIR, 'leaderboard-notifications.json');

const TWO_WEEKS_MS = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_SCORES_RETENTION_MONTHS = 1;

let namesStore = null;
try {
  namesStore = require('./names');
} catch (_) {}

let ratings = null;
try {
  ratings = require('./ratings');
} catch (_) {}

let pollTime = null;
try {
  pollTime = require('./pollTime');
} catch (_) {}

let groupsConfig = null;
try {
  groupsConfig = require('./groupsConfig');
} catch (_) {}

let playerActivityMod = null;
function getPlayerActivityModule() {
  if (playerActivityMod === null) {
    try {
      playerActivityMod = require('./playerActivity');
    } catch (_) {
      playerActivityMod = false;
    }
  }
  return playerActivityMod || null;
}

function recordPlayersPlayedFromMatch(match, chatId = null) {
  const actMod = getPlayerActivityModule();
  if (!actMod || typeof actMod.recordPlayed !== 'function' || !match) return;
  const scopeChatId = match.chatId || chatId || null;
  if (scopeChatId && typeof scopeChatId === 'string') {
    const lower = scopeChatId.trim().toLowerCase();
    if (lower.endsWith('@s.whatsapp.net') || lower.endsWith('@lid')) return;
  }
  const rawWinners = Array.isArray(match.winners) && match.winners.length > 0 ? match.winners : splitPlayers(match.winner);
  const rawLosers = Array.isArray(match.losers) && match.losers.length > 0 ? match.losers : splitPlayers(match.loser);
  const rawPlayers = [...rawWinners, ...rawLosers];
  if (rawPlayers.length === 0) return;

  const dispSides = resolveMatchDisplaySides(match, scopeChatId);
  const dispWinners = Array.isArray(dispSides?.winners) ? dispSides.winners : [];
  const dispLosers = Array.isArray(dispSides?.losers) ? dispSides.losers : [];

  const seenTargets = new Set();
  const targets = [];
  rawPlayers.forEach((raw, idx) => {
    const cleanRaw = cleanPlayerName(raw);
    if (!cleanRaw) return;
    const dispName = idx < rawWinners.length ? dispWinners[idx] : dispLosers[idx - rawWinners.length];
    const canonicalOrRaw = isExplicitWhatsAppRef(cleanRaw) ? normalizeWaRef(cleanRaw) : cleanRaw;
    const dedupeKey = canonicalOrRaw.toLowerCase();
    if (seenTargets.has(dedupeKey)) return;
    seenTargets.add(dedupeKey);
    if (isExplicitWhatsAppRef(canonicalOrRaw) && dispName && dispName !== canonicalOrRaw) {
      targets.push({ id: canonicalOrRaw, name: dispName });
    } else {
      targets.push(canonicalOrRaw);
    }
  });
  if (targets.length === 0) return;
  actMod.recordPlayed(targets, match.date || Date.now(), scopeChatId);
}

function ensureDirectories() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(AVAILABILITY_DIR)) {
    fs.mkdirSync(AVAILABILITY_DIR, { recursive: true });
  }
  if (!fs.existsSync(SCORES_DIR)) {
    fs.mkdirSync(SCORES_DIR, { recursive: true });
  }
}

function sanitizeChatId(chatId) {
  if (!chatId || typeof chatId !== 'string') return 'default';
  return chatId.replace(/[/\\:*?"<>|]/g, '_').trim();
}

function getAvailabilityFilePath(chatId) {
  const safe = sanitizeChatId(chatId);
  return path.join(AVAILABILITY_DIR, `${safe}.json`);
}

function getScoresFilePath(chatId) {
  const safe = sanitizeChatId(chatId);
  return path.join(SCORES_DIR, `${safe}.json`);
}

function normalizeAndConvertFile(filePath) {
  if (!fs.existsSync(filePath)) return { list: [], converted: 0 };
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (parsed.matches || []);
    let converted = 0;
    for (const m of list) {
      if (m && typeof m === 'object' && m.format !== 'vs') {
        m.format = 'vs';
        converted++;
      }
    }
    if (converted > 0) {
      fs.writeFileSync(filePath, JSON.stringify(list, null, 2));
    }
    return { list, converted };
  } catch (err) {
    console.error(`⚠️ Failed to read ${filePath}:`, err.message);
    return { list: [], converted: 0 };
  }
}

function migrateDefMatchesToVs(chatId = null) {
  ensureDirectories();
  let totalConverted = 0;

  if (chatId) {
    totalConverted += normalizeAndConvertFile(getScoresFilePath(chatId)).converted;
  } else {
    try {
      const files = fs.readdirSync(SCORES_DIR).filter(f => f.endsWith('.json'));
      for (const file of files) {
        totalConverted += normalizeAndConvertFile(path.join(SCORES_DIR, file)).converted;
      }
    } catch (_) {}
  }

  if (totalConverted > 0) {
    console.log(`[stats] Converted ${totalConverted} def match(es) to vs format.`);
  }
  return totalConverted;
}

function parseScoreSetsFallback(scoreStr) {
  if (!scoreStr || typeof scoreStr !== 'string') return [];
  return scoreStr
    .trim()
    .replace(/^\((.+)\)$/, '$1')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map((s) => s.replace(/\s*[\(\[]\s*\d{1,2}\s*[\)\]]$/, '').split(/\s*[-–—:]\s*/).map(Number))
    .filter(([w, l]) => Number.isFinite(w) && Number.isFinite(l));
}

function resolveSlashSideForMigration(rawSideList, rawSideStr, chatId = null) {
  const rawEntries = (Array.isArray(rawSideList) && rawSideList.length > 0)
    ? rawSideList.map(cleanPlayerName).filter(Boolean)
    : (rawSideStr ? [cleanPlayerName(rawSideStr)].filter(Boolean) : []);

  const resolved = [];
  let splitFromSlash = false;

  for (const entry of rawEntries) {
    if (!entry.includes('/')) {
      resolved.push(entry);
      continue;
    }

    const wholeMatch = (namesStore && typeof namesStore.findIdByNameOrAlias === 'function')
      ? namesStore.findIdByNameOrAlias(entry, chatId)
      : null;
    if (wholeMatch && wholeMatch.entry?.name) {
      resolved.push(wholeMatch.entry.name);
      continue;
    }

    const parts = splitPlayers(entry);
    if (parts.length > 1) {
      splitFromSlash = true;
      for (const part of parts) {
        resolved.push(resolveCanonicalName(part, chatId));
      }
    } else {
      resolved.push(entry);
    }
  }

  return { names: resolved, splitFromSlash };
}

function migrateSlashMatchesInFile(filePath, explicitChatId = null) {
  if (!fs.existsSync(filePath)) return { migrated: 0, compositeSlashNames: [] };
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (parsed.matches || []);
    if (!Array.isArray(list) || list.length === 0) {
      return { migrated: 0, compositeSlashNames: [] };
    }

    const candidates = [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (!m || typeof m !== 'object') continue;
      const matchChatId = m.chatId || explicitChatId || null;

      const winRes = resolveSlashSideForMigration(m.winners, m.winner, matchChatId);
      const loseRes = resolveSlashSideForMigration(m.losers, m.loser, matchChatId);

      const newWinnerStr = winRes.names.join(' & ');
      const newLoserStr = loseRes.names.join(' & ');

      const hasDisplaySlashFix =
        (typeof m.winner === 'string' && m.winner.includes('/') && !winRes.splitFromSlash && winRes.names.length > 1 && m.winner !== newWinnerStr) ||
        (typeof m.loser === 'string' && m.loser.includes('/') && !loseRes.splitFromSlash && loseRes.names.length > 1 && m.loser !== newLoserStr);

      if (!winRes.splitFromSlash && !loseRes.splitFromSlash && !hasDisplaySlashFix) {
        continue;
      }

      if (winRes.names.length === 0 || loseRes.names.length === 0 || winRes.names.length !== loseRes.names.length) {
        continue;
      }

      const oldChanges = Array.isArray(m.ratingChanges) ? m.ratingChanges : [];
      const hasSlashRatingChanges = oldChanges.some((c) => c && typeof c.name === 'string' && c.name.includes('/'));

      candidates.push({
        match: m,
        index: i,
        matchChatId,
        newWinners: winRes.names,
        newLosers: loseRes.names,
        newWinnerStr,
        newLoserStr,
        needsRatingRecalc: winRes.splitFromSlash || loseRes.splitFromSlash || hasSlashRatingChanges
      });
    }

    if (candidates.length === 0) {
      return { migrated: 0, compositeSlashNames: [] };
    }

    candidates.sort((a, b) => {
      const da = a.match.date ? new Date(a.match.date).getTime() : 0;
      const db = b.match.date ? new Date(b.match.date).getTime() : 0;
      if (Number.isFinite(da) && Number.isFinite(db) && da !== db) return da - db;
      return a.index - b.index;
    });

    const compositeSlashNames = new Set();

    for (const c of candidates) {
      if (!c.needsRatingRecalc) continue;
      const oldChanges = Array.isArray(c.match.ratingChanges) ? c.match.ratingChanges : [];
      for (const rc of oldChanges) {
        if (rc && typeof rc.name === 'string' && rc.name.includes('/')) {
          compositeSlashNames.add(rc.name);
        }
      }
      if (ratings && typeof ratings.revertResult === 'function' && oldChanges.length > 0) {
        ratings.revertResult(oldChanges, c.matchChatId);
      }
    }

    for (const c of candidates) {
      const m = c.match;
      m.winners = c.newWinners;
      m.losers = c.newLosers;
      m.winner = c.newWinnerStr;
      m.loser = c.newLoserStr;
      m.format = 'vs';
      if (m.preMatchRatings && c.needsRatingRecalc) {
        delete m.preMatchRatings;
      }

      if (c.needsRatingRecalc) {
        const sets = (Array.isArray(m.sets) && m.sets.length > 0)
          ? m.sets.filter(([w, l]) => Number.isFinite(w) && Number.isFinite(l))
          : parseScoreSetsFallback(m.score);

        if (ratings && typeof ratings.applyResult === 'function' && sets.length > 0) {
          const { changes } = ratings.applyResult(m.winners, m.losers, sets, c.matchChatId);
          m.ratingChanges = changes.map((rc) => ({
            ...(rc.id ? { id: rc.id } : {}),
            name: rc.name,
            delta: typeof rc.delta === 'number' ? rc.delta : Number((rc.to - rc.from).toFixed(3)),
            ...(typeof rc.from === 'number' ? { from: rc.from } : {}),
            ...(typeof rc.to === 'number' ? { to: rc.to } : {})
          }));
        } else {
          m.ratingChanges = [];
        }
      }
    }

    fs.writeFileSync(filePath, JSON.stringify(list, null, 2));
    return { migrated: candidates.length, compositeSlashNames: [...compositeSlashNames] };
  } catch (err) {
    console.error(`⚠️ Failed to migrate slash scores in ${filePath}:`, err.message);
    return { migrated: 0, compositeSlashNames: [] };
  }
}

function migrateSlashRecordedMatches(chatId = null) {
  ensureDirectories();
  let totalMigrated = 0;
  const candidateCompositeNames = new Set();

  if (chatId) {
    const res = migrateSlashMatchesInFile(getScoresFilePath(chatId), chatId);
    totalMigrated += res.migrated;
    for (const n of res.compositeSlashNames) candidateCompositeNames.add(n);
  } else {
    try {
      const files = fs.readdirSync(SCORES_DIR).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const res = migrateSlashMatchesInFile(path.join(SCORES_DIR, file));
        totalMigrated += res.migrated;
        for (const n of res.compositeSlashNames) candidateCompositeNames.add(n);
      }
    } catch (_) {}
  }

  if (candidateCompositeNames.size > 0 && ratings && typeof ratings.removeRating === 'function') {
    const allRemainingMatches = loadGroupScores(null);
    const stillReferenced = new Set();
    for (const m of allRemainingMatches) {
      if (!m || !Array.isArray(m.ratingChanges)) continue;
      for (const rc of m.ratingChanges) {
        if (rc && typeof rc.name === 'string') {
          stillReferenced.add(rc.name.trim().toLowerCase());
        }
      }
    }
    for (const compName of candidateCompositeNames) {
      const isRegisteredPlayer = namesStore && typeof namesStore.findIdByNameOrAlias === 'function'
        ? Boolean(namesStore.findIdByNameOrAlias(compName))
        : false;
      if (!isRegisteredPlayer && !stillReferenced.has(compName.trim().toLowerCase())) {
        ratings.removeRating(compName);
      }
    }
  }

  if (totalMigrated > 0) {
    console.log(`[stats] Corrected ${totalMigrated} slash-separated score record(s) (A/B -> A & B).`);
  }
  return totalMigrated;
}

function migrateScoresFileToCanonicalIds(filePath, explicitChatId = null) {
  if (!fs.existsSync(filePath)) return 0;
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (parsed.matches || []);
    if (!Array.isArray(list) || list.length === 0) return 0;

    let migratedMatches = 0;
    for (const m of list) {
      if (!m || typeof m !== 'object') continue;
      const mChatId = m.chatId || explicitChatId || null;

      const origWinners = (Array.isArray(m.winners) && m.winners.length > 0)
        ? m.winners.map(cleanPlayerName).filter(Boolean)
        : splitPlayers(m.winner);
      const origLosers = (Array.isArray(m.losers) && m.losers.length > 0)
        ? m.losers.map(cleanPlayerName).filter(Boolean)
        : splitPlayers(m.loser);

      const newWinners = origWinners.map((w) => resolvePlayerIdForStorage(w, mChatId, { onlyIfUnambiguous: true }));
      const newLosers = origLosers.map((l) => resolvePlayerIdForStorage(l, mChatId, { onlyIfUnambiguous: true }));

      const updatedMatchPreview = { ...m, winners: newWinners, losers: newLosers };
      const displaySides = resolveMatchDisplaySides(updatedMatchPreview, mChatId);
      const newWinnerStr = displaySides.winner;
      const newLoserStr = displaySides.loser;

      let matchChanged = false;
      if (JSON.stringify(m.winners || []) !== JSON.stringify(newWinners)) {
        m.winners = newWinners;
        matchChanged = true;
      }
      if (JSON.stringify(m.losers || []) !== JSON.stringify(newLosers)) {
        m.losers = newLosers;
        matchChanged = true;
      }
      if (newWinnerStr && m.winner !== newWinnerStr) {
        m.winner = newWinnerStr;
        matchChanged = true;
      }
      if (newLoserStr && m.loser !== newLoserStr) {
        m.loser = newLoserStr;
        matchChanged = true;
      }

      if (Array.isArray(m.ratingChanges)) {
        for (const rc of m.ratingChanges) {
          if (!rc || typeof rc !== 'object') continue;
          const ref = rc.id || rc.name;
          if (!ref) continue;
          const resolved = resolvePlayerIdForStorage(ref, mChatId, { onlyIfUnambiguous: true });
          if (isExplicitWhatsAppRef(resolved)) {
            const normId = normalizeWaRef(resolved);
            if (rc.id !== normId) {
              rc.id = normId;
              matchChanged = true;
            }
            const fallbackRcName = (!isExplicitWhatsAppRef(rc.name) && !/^player\s*\(\d+\)$/i.test(String(rc.name || '')))
              ? rc.name
              : null;
            const disp = resolvePlayerDisplayName(normId, mChatId, fallbackRcName);
            if (disp && rc.name !== disp) {
              rc.name = disp;
              matchChanged = true;
            }
          }
        }
      }

      if (matchChanged) migratedMatches++;
    }

    if (migratedMatches > 0) {
      fs.writeFileSync(filePath, JSON.stringify(list, null, 2));
    }
    return migratedMatches;
  } catch (err) {
    console.error(`⚠️ Failed to migrate scores to canonical IDs in ${filePath}:`, err.message);
    return 0;
  }
}

function migrateScoresToCanonicalIds(chatId = null) {
  ensureDirectories();
  let totalMigrated = 0;

  if (chatId) {
    totalMigrated += migrateScoresFileToCanonicalIds(getScoresFilePath(chatId), chatId);
  } else {
    try {
      const files = fs.readdirSync(SCORES_DIR).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const inferredChatId = file.endsWith('@g.us.json') ? file.slice(0, -'.json'.length) : null;
        totalMigrated += migrateScoresFileToCanonicalIds(path.join(SCORES_DIR, file), inferredChatId);
      }
    } catch (_) {}
  }

  // Migrate any orphaned @<digits> mention keys in ratings.json to canonical @lid keys
  if (ratings && typeof ratings.load === 'function') {
    try {
      const rData = ratings.load();
      if (rData?.players) {
        let rDirty = false;
        for (const key of Object.keys(rData.players)) {
          if (/^@\d{6,}$/.test(key)) {
            const resolved = resolvePlayerIdForStorage(key, null, { onlyIfUnambiguous: false });
            const targetKey = isExplicitWhatsAppRef(resolved) ? normalizeWaRef(resolved) : null;
            if (targetKey && targetKey !== key) {
              if (!rData.players[targetKey]) {
                rData.players[targetKey] = rData.players[key];
              }
              delete rData.players[key];
              rDirty = true;
            }
          }
        }
        if (rDirty && typeof ratings.save === 'function') {
          ratings.save();
        }
      }
    } catch (_) {}
  }

  if (totalMigrated > 0) {
    console.log(`[stats] Migrated ${totalMigrated} score record(s) to canonical player IDs.`);
  }
  return totalMigrated;
}

function loadGroupScores(chatId = null) {
  ensureDirectories();

  if (chatId) {
    const filePath = getScoresFilePath(chatId);
    const { list } = normalizeAndConvertFile(filePath);
    return list;
  }

  // If chatId is null, return all matches across all group score files
  const allMatches = [];
  try {
    const files = fs.readdirSync(SCORES_DIR).filter(f => f.endsWith('.json'));
    for (const file of files) {
      const { list } = normalizeAndConvertFile(path.join(SCORES_DIR, file));
      allMatches.push(...list);
    }
  } catch (_) {}

  return allMatches;
}

function saveGroupScores(chatId, matches) {
  ensureDirectories();
  const filePath = getScoresFilePath(chatId);
  fs.writeFileSync(filePath, JSON.stringify(matches, null, 2));
}

function loadGroupAvailability(chatId = null) {
  ensureDirectories();

  if (chatId) {
    const filePath = getAvailabilityFilePath(chatId);
    if (fs.existsSync(filePath)) {
      try {
        const raw = fs.readFileSync(filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed : (parsed.availability || []);
      } catch (err) {
        console.error(`⚠️ Failed to read ${filePath}:`, err.message);
      }
    }
    return [];
  }

  const allAvail = [];
  try {
    const files = fs.readdirSync(AVAILABILITY_DIR).filter(f => f.endsWith('.json'));
    for (const file of files) {
      try {
        const raw = fs.readFileSync(path.join(AVAILABILITY_DIR, file), 'utf-8');
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : (parsed.availability || []);
        allAvail.push(...list);
      } catch (_) {}
    }
  } catch (_) {}

  return allAvail;
}

function saveGroupAvailability(chatId, availability) {
  ensureDirectories();
  const filePath = getAvailabilityFilePath(chatId);
  fs.writeFileSync(filePath, JSON.stringify(availability, null, 2));
}

const INVISIBLE_FORMAT_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function cleanPlayerName(name) {
  if (!name || typeof name !== 'string') return '';
  return name.replace(INVISIBLE_FORMAT_CHARS_RE, '').trim();
}

function normalizeWaRef(raw) {
  const clean = cleanPlayerName(raw);
  if (!clean) return '';
  return clean.replace(/^@+/, '').replace(/:\d+@/, '@').trim();
}

function isLid(val) {
  return /@lid$/i.test(normalizeWaRef(val));
}

function isPnJid(val) {
  return /@s\.whatsapp\.net$/i.test(normalizeWaRef(val));
}

function isAtDigitsMention(val) {
  return /^@\d{6,}$/.test(cleanPlayerName(val));
}

function isExplicitWhatsAppRef(val) {
  const clean = cleanPlayerName(val);
  if (!clean) return false;
  return isLid(clean) || isPnJid(clean) || isAtDigitsMention(clean);
}

function formatPlayerDigitsFallback(rawRef) {
  const norm = normalizeWaRef(rawRef);
  const pn = (namesStore && typeof namesStore.getPnByLid === 'function')
    ? (namesStore.getPnByLid(norm) || null)
    : null;
  const digits = (pn || norm || cleanPlayerName(rawRef)).split('@')[0].replace(/\D/g, '');
  if (digits.length >= 4) return `Player (${digits.slice(-4)})`;
  return digits ? `Player (${digits})` : 'Player';
}

function findMentionJidMatch(rawMention, mentionedJids = []) {
  if (!Array.isArray(mentionedJids) || mentionedJids.length === 0) return null;
  const normNoAt = normalizeWaRef(rawMention);
  const targetDigits = normNoAt.split('@')[0].replace(/\D/g, '');
  if (!targetDigits) return null;
  for (const jid of mentionedJids) {
    const normJid = normalizeWaRef(jid);
    if (!normJid) continue;
    const jidDigits = normJid.split('@')[0].replace(/\D/g, '');
    if (jidDigits === targetDigits) return normJid;
    if (namesStore && typeof namesStore.getPnByLid === 'function') {
      const pn = namesStore.getPnByLid(normJid);
      if (pn && pn.split('@')[0].replace(/\D/g, '') === targetDigits) return normJid;
    }
  }
  return null;
}

function resolvePlayerIdForStorage(raw, chatId = null, options = {}) {
  const trimmed = cleanPlayerName(raw);
  if (!trimmed) return '';

  const onlyIfUnambiguous = Boolean(options?.onlyIfUnambiguous);
  const mentionedJids = Array.isArray(options?.mentionedJids) ? options.mentionedJids : [];
  const norm = normalizeWaRef(trimmed);

  if (isLid(trimmed)) {
    return norm;
  }

  if (isPnJid(trimmed)) {
    if (namesStore) {
      if (typeof namesStore.resolveCanonicalId === 'function') {
        const canon = namesStore.resolveCanonicalId(norm);
        if (canon && isLid(canon)) return canon;
      }
      if (typeof namesStore.getLidByPn === 'function') {
        const lid = namesStore.getLidByPn(norm);
        if (lid && isLid(lid)) return lid;
      }
      if (typeof namesStore.findIdByNameOrAlias === 'function') {
        const found = namesStore.findIdByNameOrAlias(norm, chatId) || namesStore.findIdByNameOrAlias(norm, null);
        if (found?.id) {
          const canon = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(found.id) : found.id;
          if (isLid(canon)) return canon;
          if (isLid(found.id)) return found.id;
        }
      }
    }
    return norm;
  }

  if (isAtDigitsMention(trimmed)) {
    if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
      const found = namesStore.findIdByNameOrAlias(trimmed, chatId) || namesStore.findIdByNameOrAlias(trimmed, null);
      if (found?.id) {
        const canon = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(found.id) : found.id;
        if (canon && (isLid(canon) || isPnJid(canon))) return canon;
        return normalizeWaRef(found.id);
      }
    }
    const matchedMentionJid = findMentionJidMatch(trimmed, mentionedJids);
    if (matchedMentionJid) {
      if (namesStore && typeof namesStore.resolveCanonicalId === 'function') {
        const canon = namesStore.resolveCanonicalId(matchedMentionJid);
        if (canon && isLid(canon)) return canon;
      }
      return matchedMentionJid;
    }
    const digits = norm.replace(/\D/g, '');
    return digits ? `${digits}@lid` : trimmed;
  }

  if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
    const primary = namesStore.findIdByNameOrAlias(trimmed, chatId);
    if (primary && primary.id) {
      if (onlyIfUnambiguous && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
        const all = namesStore.findAllIdsByNameOrAlias(trimmed, chatId);
        if (Array.isArray(all) && all.length > 1 && all.some((m) => m.id === primary.id)) {
          return trimmed;
        }
      }
      const canon = typeof namesStore.resolveCanonicalId === 'function'
        ? namesStore.resolveCanonicalId(primary.id)
        : primary.id;
      if (canon && isLid(canon)) return canon;
      if (isLid(primary.id)) return primary.id;
      if (canon && isPnJid(canon)) return canon;
      if (primary.entry?.name) return primary.entry.name;
    }
  }

  return trimmed;
}

function resolvePlayerDisplayName(raw, chatId = null, fallbackName = null, ratingChanges = null) {
  const cleanRaw = cleanPlayerName(raw);
  if (!cleanRaw) return '';

  if (isExplicitWhatsAppRef(cleanRaw)) {
    const normRef = normalizeWaRef(cleanRaw);
    if (namesStore) {
      const byDisplay = (typeof namesStore.getDisplayName === 'function')
        ? (namesStore.getDisplayName(normRef, chatId) || namesStore.getDisplayName(cleanRaw, chatId))
        : null;
      if (byDisplay && !isExplicitWhatsAppRef(byDisplay)) return byDisplay;

      const byGet = (typeof namesStore.getName === 'function')
        ? (namesStore.getName(normRef) || namesStore.getName(cleanRaw))
        : null;
      if (byGet && !isExplicitWhatsAppRef(byGet)) return byGet;

      if (typeof namesStore.findIdByNameOrAlias === 'function') {
        const byFind = (chatId ? (namesStore.findIdByNameOrAlias(normRef, chatId) || namesStore.findIdByNameOrAlias(cleanRaw, chatId)) : null) ||
          namesStore.findIdByNameOrAlias(normRef, null) ||
          namesStore.findIdByNameOrAlias(cleanRaw, null);
        if (byFind?.id && typeof namesStore.getDisplayName === 'function') {
          const foundDisplay = namesStore.getDisplayName(byFind.id, chatId);
          if (foundDisplay && !isExplicitWhatsAppRef(foundDisplay)) return foundDisplay;
        }
        if (byFind?.entry?.name && !isExplicitWhatsAppRef(byFind.entry.name)) {
          return byFind.entry.name;
        }
      }
    }

    if (Array.isArray(ratingChanges)) {
      const normLower = normRef.toLowerCase();
      const rc = ratingChanges.find((c) => c && c.id && normalizeWaRef(c.id).toLowerCase() === normLower);
      if (rc?.name && !isExplicitWhatsAppRef(rc.name) && !/^player\s*\(\d+\)$/i.test(rc.name)) {
        return rc.name;
      }
    }

    if (fallbackName && !isExplicitWhatsAppRef(fallbackName) && !/^player\s*\(\d+\)$/i.test(fallbackName)) {
      return cleanPlayerName(fallbackName);
    }

    return formatPlayerDigitsFallback(normRef);
  }

  if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
    const match = namesStore.findIdByNameOrAlias(cleanRaw, chatId);
    if (match?.id && typeof namesStore.getDisplayName === 'function') {
      const byDisplay = namesStore.getDisplayName(match.id, chatId);
      if (byDisplay && !isExplicitWhatsAppRef(byDisplay)) return byDisplay;
    }
  }

  return resolveCanonicalName(cleanRaw, chatId);
}

function mWinnerOrEmpty(m) {
  return (m && typeof m.winner === 'string') ? m.winner : '';
}

function mLoserOrEmpty(m) {
  return (m && typeof m.loser === 'string') ? m.loser : '';
}

function resolveMatchDisplaySides(match, chatId = null) {
  if (!match || typeof match !== 'object') {
    return { winners: [], losers: [], winner: '', loser: '' };
  }
  const scopeChatId = match.chatId || chatId || null;
  const rawWinners = Array.isArray(match.winners) && match.winners.length > 0
    ? match.winners.map(cleanPlayerName).filter(Boolean)
    : splitPlayers(mWinnerOrEmpty(match));
  const rawLosers = Array.isArray(match.losers) && match.losers.length > 0
    ? match.losers.map(cleanPlayerName).filter(Boolean)
    : splitPlayers(mLoserOrEmpty(match));
  const fallbackWinners = splitPlayers(match.winner);
  const fallbackLosers = splitPlayers(match.loser);

  const winners = rawWinners.map((w, idx) =>
    resolvePlayerDisplayName(
      w,
      scopeChatId,
      fallbackWinners.length === rawWinners.length ? fallbackWinners[idx] : null,
      match.ratingChanges
    )
  );
  const losers = rawLosers.map((l, idx) =>
    resolvePlayerDisplayName(
      l,
      scopeChatId,
      fallbackLosers.length === rawLosers.length ? fallbackLosers[idx] : null,
      match.ratingChanges
    )
  );

  return {
    winners,
    losers,
    winner: winners.join(' & '),
    loser: losers.join(' & ')
  };
}

function splitPlayers(side) {
  if (!side) return [];
  if (Array.isArray(side)) {
    return side.map(cleanPlayerName).filter(Boolean);
  }
  if (typeof side !== 'string') return [];
  return side
    .split(/\s*(?:&|\+|\/|,|\band\b)\s*/i)
    .map(cleanPlayerName)
    .filter(Boolean);
}

function resolveCanonicalName(rawName, chatId = null) {
  if (!rawName) return '';
  const trimmed = cleanPlayerName(rawName);
  if (!trimmed) return '';
  if (isExplicitWhatsAppRef(trimmed)) {
    return resolvePlayerDisplayName(trimmed, chatId);
  }
  if (namesStore && typeof namesStore.findIdByNameOrAlias === 'function') {
    const match = namesStore.findIdByNameOrAlias(trimmed, chatId);
    if (match && match.entry?.name) {
      return match.entry.name;
    }
  }
  return trimmed;
}

function generateMatchId() {
  return `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Returns San Jose wall-clock parts for a given Date/timestamp.
 */
function getSjParts(date = new Date()) {
  if (pollTime && typeof pollTime.getSanJoseParts === 'function') {
    return pollTime.getSanJoseParts(date);
  }
  const d = date instanceof Date ? date : new Date(date);
  return {
    year: d.getFullYear(),
    month: d.getMonth(),
    day: d.getDate(),
    hour: d.getHours(),
    minute: d.getMinutes(),
    second: d.getSeconds()
  };
}

/**
 * Returns the configured scores retention window in calendar months (default 1).
 */
function getRetentionMonths(chatId = null) {
  if (groupsConfig && typeof groupsConfig.getScoresRetentionMonths === 'function') {
    return groupsConfig.getScoresRetentionMonths(chatId);
  }
  return DEFAULT_SCORES_RETENTION_MONTHS;
}

/**
 * Determines whether a timestamp (ms) should be kept under a calendar-month retention window:
 * - retentionMonths <= 0: keep no scores (false).
 * - Current running month (monthsAgo <= 0): always keep.
 * - Strictly newer than retentionMonths back (monthsAgo < retentionMonths): always keep.
 * - Exactly retentionMonths back (monthsAgo === retentionMonths): keep until the previous
 *   calendar month's leaderboard (prevInfo.monthKey) has been posted.
 * - Older than retentionMonths back: prune (false).
 */
function shouldRetainTimestampByCalendarMonths(
  timestampMs,
  retentionMonths = DEFAULT_SCORES_RETENTION_MONTHS,
  prevInfo = null,
  lastPublishedMonthKey = null
) {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return false;
  if (!Number.isFinite(retentionMonths) || retentionMonths <= 0) return false;

  const info = prevInfo || getPreviousMonthInfo();
  const mParts = getSjParts(new Date(timestampMs));
  const monthsAgo = (info.currentYear - mParts.year) * 12 + (info.currentMonth - mParts.month);

  if (monthsAgo <= 0) {
    return true;
  }
  if (monthsAgo < retentionMonths) {
    return true;
  }
  if (monthsAgo === retentionMonths) {
    return lastPublishedMonthKey !== info.monthKey;
  }
  return false;
}

/**
 * Convenience helper evaluating whether a timestamp should be retained for a given chatId
 * at nowMs using that group's scoresRetentionMonths setting and published leaderboard state.
 */
function shouldRetainTimestampByScorePolicy(timestampMs, chatId = null, nowMs = Date.now()) {
  const retentionMonths = getRetentionMonths(chatId);
  if (retentionMonths <= 0) return false;
  const prevInfo = getPreviousMonthInfo(new Date(nowMs));
  const notificationsState = loadLeaderboardNotificationsState();
  const lastPublished = chatId
    ? (notificationsState[chatId] || notificationsState[sanitizeChatId(chatId)] || null)
    : null;
  return shouldRetainTimestampByCalendarMonths(timestampMs, retentionMonths, prevInfo, lastPublished);
}

/**
 * Determines whether a match should be kept under the configurable calendar-month retention policy
 * (or an explicit custom maxAgeMs override if provided).
 */
function shouldRetainMatch(match, prevInfo, lastPublishedMonthKey, maxAgeMs = null, nowMs = Date.now(), retentionMonths = DEFAULT_SCORES_RETENTION_MONTHS) {
  const ts = match && match.date ? new Date(match.date).getTime() : 0;
  if (!Number.isFinite(ts) || ts <= 0) return false;

  if (typeof maxAgeMs === 'number' && Number.isFinite(maxAgeMs)) {
    return ts >= (nowMs - maxAgeMs);
  }

  return shouldRetainTimestampByCalendarMonths(ts, retentionMonths, prevInfo, lastPublishedMonthKey);
}

/**
 * Prunes expired matches after the previous calendar month's leaderboard has been reset/published
 * (or older than maxAgeMs if an explicit numeric maxAgeMs override is provided).
 */
function pruneExpiredMatches(maxAgeMs = null, now = Date.now(), chatId = null) {
  ensureDirectories();
  const nowMs = now instanceof Date ? now.getTime() : (Number.isFinite(Number(now)) ? Number(now) : Date.now());
  const prevInfo = getPreviousMonthInfo(new Date(nowMs));
  const notificationsState = loadLeaderboardNotificationsState();
  const explicitMaxAge = (typeof maxAgeMs === 'number' && Number.isFinite(maxAgeMs)) ? maxAgeMs : null;
  let totalPruned = 0;

  const resolveLastPublished = (fallbackGid, match) => {
    const mCid = (match && match.chatId) || null;
    return (
      (mCid && (notificationsState[mCid] || notificationsState[sanitizeChatId(mCid)])) ||
      (fallbackGid && (notificationsState[fallbackGid] || notificationsState[sanitizeChatId(fallbackGid)])) ||
      null
    );
  };

  if (chatId) {
    const matches = loadGroupScores(chatId);
    const initialCount = matches.length;
    const remaining = matches.filter((m) => {
      const lastPublished = resolveLastPublished(chatId, m);
      const retentionMonths = getRetentionMonths((m && m.chatId) || chatId);
      return shouldRetainMatch(m, prevInfo, lastPublished, explicitMaxAge, nowMs, retentionMonths);
    });
    if (remaining.length !== initialCount) {
      saveGroupScores(chatId, remaining);
      totalPruned += (initialCount - remaining.length);
    }
  } else {
    try {
      const files = fs.readdirSync(SCORES_DIR).filter(f => f.endsWith('.json'));
      for (const file of files) {
        const gid = file.slice(0, -5);
        const matches = loadGroupScores(gid);
        const initialCount = matches.length;
        const remaining = matches.filter((m) => {
          const lastPublished = resolveLastPublished(gid, m);
          const retentionMonths = getRetentionMonths((m && m.chatId) || gid);
          return shouldRetainMatch(m, prevInfo, lastPublished, explicitMaxAge, nowMs, retentionMonths);
        });
        if (remaining.length !== initialCount) {
          saveGroupScores(gid, remaining);
          totalPruned += (initialCount - remaining.length);
        }
      }
    } catch (_) {}
  }

  if (totalPruned > 0) {
    const reason = explicitMaxAge !== null
      ? `older than ${Math.round(explicitMaxAge / (24 * 60 * 60 * 1000))} day(s)`
      : 'past scores retention window';
    console.log(`[stats] Pruned ${totalPruned} expired match(es) ${reason}.`);
  }
  return totalPruned;
}

// ---- Availability ----

/** Add or update a player's availability entry (one active entry per player per group). */
function setAvailable(player, when, chatId = null) {
  ensureDirectories();
  const list = loadGroupAvailability(chatId);
  const existingIndex = list.findIndex(
    (a) => a.player.toLowerCase() === player.toLowerCase()
  );
  const entry = { player, when, addedAt: new Date().toISOString() };
  if (chatId) entry.chatId = chatId;
  if (existingIndex >= 0) {
    list[existingIndex] = entry;
  } else {
    list.push(entry);
  }
  saveGroupAvailability(chatId, list);
  return list;
}

function removeAvailable(player, chatId = null) {
  ensureDirectories();
  if (chatId) {
    const list = loadGroupAvailability(chatId).filter(
      (a) => a.player.toLowerCase() !== player.toLowerCase()
    );
    saveGroupAvailability(chatId, list);
    return list;
  }
  const files = fs.readdirSync(AVAILABILITY_DIR).filter(f => f.endsWith('.json'));
  for (const f of files) {
    const gid = f.slice(0, -5);
    const list = loadGroupAvailability(gid).filter(
      (a) => a.player.toLowerCase() !== player.toLowerCase()
    );
    saveGroupAvailability(gid, list);
  }
  return [];
}

function clearAvailability(chatId = null) {
  ensureDirectories();
  if (chatId) {
    saveGroupAvailability(chatId, []);
    return;
  }
  const files = fs.readdirSync(AVAILABILITY_DIR).filter(f => f.endsWith('.json'));
  for (const f of files) {
    const gid = f.slice(0, -5);
    saveGroupAvailability(gid, []);
  }
}

function getAvailability(chatId = null) {
  return loadGroupAvailability(chatId);
}

// ---- Match results / leaderboard ----

function recordMatch(winner, loser, score, extra = {}) {
  const chatId = extra.chatId || null;
  pruneExpiredMatches(null, Date.now(), chatId);

  const matches = loadGroupScores(chatId);
  if (getRetentionMonths(chatId) <= 0) {
    if (matches.length > 0) {
      saveGroupScores(chatId, []);
    }
    return [];
  }

  const rawWinners = Array.isArray(extra.winners)
    ? extra.winners.map(cleanPlayerName).filter(Boolean)
    : (Array.isArray(winner) ? winner.map(cleanPlayerName).filter(Boolean) : splitPlayers(winner));
  const rawLosers = Array.isArray(extra.losers)
    ? extra.losers.map(cleanPlayerName).filter(Boolean)
    : (Array.isArray(loser) ? loser.map(cleanPlayerName).filter(Boolean) : splitPlayers(loser));

  const resolveOpts = { mentionedJids: Array.isArray(extra.mentionedJids) ? extra.mentionedJids : [] };
  const winnersList = extra.skipIdResolution
    ? rawWinners
    : rawWinners.map((w) => resolvePlayerIdForStorage(w, chatId, resolveOpts));
  const losersList = extra.skipIdResolution
    ? rawLosers
    : rawLosers.map((l) => resolvePlayerIdForStorage(l, chatId, resolveOpts));

  const displaySides = resolveMatchDisplaySides({
    winners: winnersList,
    losers: losersList,
    winner: Array.isArray(extra.winnerNames) ? extra.winnerNames.join(' & ') : (Array.isArray(winner) ? winner.join(' & ') : String(winner)),
    loser: Array.isArray(extra.loserNames) ? extra.loserNames.join(' & ') : (Array.isArray(loser) ? loser.join(' & ') : String(loser)),
    ratingChanges: extra.ratingChanges,
    chatId
  }, chatId);

  const winnerStr = Array.isArray(extra.winnerNames) && extra.winnerNames.length > 0
    ? extra.winnerNames.join(' & ')
    : (displaySides.winner || (Array.isArray(winner) ? winner.join(' & ') : String(winner)));
  const loserStr = Array.isArray(extra.loserNames) && extra.loserNames.length > 0
    ? extra.loserNames.join(' & ')
    : (displaySides.loser || (Array.isArray(loser) ? loser.join(' & ') : String(loser)));

  const entry = {
    id: extra.id || generateMatchId(),
    winner: winnerStr,
    loser: loserStr,
    winners: winnersList,
    losers: losersList,
    score,
    sets: extra.sets || [],
    format: 'vs',
    ratingChanges: extra.ratingChanges || [],
    date: extra.date || new Date().toISOString()
  };
  if (chatId) {
    entry.chatId = chatId;
  }
  if (extra.preMatchRatings && typeof extra.preMatchRatings === 'object') {
    entry.preMatchRatings = extra.preMatchRatings;
  }

  matches.push(entry);
  saveGroupScores(chatId, matches);
  if (!extra.skipActivityRecording) {
    recordPlayersPlayedFromMatch(entry, chatId);
  }
  return matches;
}

const LEADERBOARD_PRIOR_SETS = 4;
const LEADERBOARD_PRIOR_POINTS_PER_SET = 4;
const DEFAULT_LEADERBOARD_MIN_SETS = 5;
const ELO_SENSITIVITY = 1.5;
const SCALED_RATING_SLOPE = 0.25;
const SCALED_FACTOR_MIN = 0.70;
const SCALED_FACTOR_MAX = 1.30;

function roundPoints(val) {
  return Math.round(val * 100) / 100;
}

function formatLeaderboardPoints(val) {
  if (!Number.isFinite(val)) return '0';
  const rounded = roundPoints(val);
  if (Math.abs(rounded - Math.round(rounded)) < 1e-9) {
    return String(Math.round(rounded));
  }
  return rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function normalizeScoringModeLocal(rawMode) {
  if (groupsConfig && typeof groupsConfig.normalizeLeaderboardScoring === 'function') {
    return groupsConfig.normalizeLeaderboardScoring(rawMode, 'raw');
  }
  if (!rawMode) return 'raw';
  const s = String(rawMode).trim().toLowerCase().replace(/[\s]+/g, '_');
  if (['scaled', 'rating_scaled', 'rating-scaled', 'multiplier', 'weighted', 'approach2', 'approach_2', 'approach-2', 'option2', 'option_2', 'option-2', '2'].includes(s)) {
    return 'scaled';
  }
  if (['elo', 'expected', 'rating_adjusted', 'rating-adjusted', 'performance', 'elo_adjusted', 'elo-adjusted', 'approach1', 'approach_1', 'approach-1', 'option1', 'option_1', 'option-1', '1'].includes(s)) {
    return 'elo';
  }
  return 'raw';
}

function resolveLeaderboardScoringMode(chatId = null, options = {}) {
  if (options && options.scoringMode !== undefined && options.scoringMode !== null) {
    return normalizeScoringModeLocal(options.scoringMode);
  }
  if (groupsConfig) {
    if (typeof groupsConfig.getLeaderboardScoringMode === 'function') {
      return groupsConfig.getLeaderboardScoringMode(chatId);
    }
    if (typeof groupsConfig.getGroupConfig === 'function') {
      const cfg = groupsConfig.getGroupConfig(chatId);
      return normalizeScoringModeLocal(cfg?.leaderboardScoring ?? cfg?.scoringMode);
    }
  }
  return 'raw';
}

function normalizeLeaderboardMinSetsLocal(val, fallback = DEFAULT_LEADERBOARD_MIN_SETS) {
  if (groupsConfig && typeof groupsConfig.normalizeLeaderboardMinSets === 'function') {
    return groupsConfig.normalizeLeaderboardMinSets(val, fallback);
  }
  if (val === undefined || val === null || typeof val === 'boolean') return fallback;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || !Number.isInteger(val) || val < 0 || val > 100) return fallback;
    return val;
  }
  const str = String(val).trim().toLowerCase();
  if (!str) return fallback;
  if (['off', 'none', 'disable', 'disabled', 'unlimited', 'any'].includes(str)) return 0;
  const m = str.match(/^(\d+)(?:\s*(?:sets?|s))?$/);
  if (m) {
    const n = parseInt(m[1], 10);
    if (n >= 0 && n <= 100) return n;
  }
  return fallback;
}

function resolveLeaderboardMinSets(chatId = null, options = {}) {
  const explicit = options?.minSets ?? options?.leaderboardMinSets ?? options?.leaderboardMinSet;
  if (explicit !== undefined && explicit !== null) {
    return normalizeLeaderboardMinSetsLocal(explicit, DEFAULT_LEADERBOARD_MIN_SETS);
  }
  if (groupsConfig) {
    if (typeof groupsConfig.getLeaderboardMinSets === 'function') {
      return groupsConfig.getLeaderboardMinSets(chatId);
    }
    if (typeof groupsConfig.getGroupConfig === 'function') {
      const cfg = groupsConfig.getGroupConfig(chatId);
      const raw = cfg?.leaderboardMinSets ?? cfg?.leaderboardMinSet;
      if (raw !== undefined && raw !== null) {
        return normalizeLeaderboardMinSetsLocal(raw, DEFAULT_LEADERBOARD_MIN_SETS);
      }
    }
  }
  return DEFAULT_LEADERBOARD_MIN_SETS;
}

/**
 * Resolves pre-match team ratings (on doubles-equivalent scale: 2 * avgPlayerRating)
 * for every match in `matches`.
 * - Prefers stored `preMatchRatings` or `ratingChanges[].from` when present.
 * - For legacy matches without `from`, reconstructs ratings backwards from newest to oldest
 *   starting from current `ratings.getRating(...)` minus recorded `ratingChanges[].delta`.
 */
function resolvePreMatchTeamRatings(matches, chatId = null) {
  const result = new Map();
  if (!Array.isArray(matches) || matches.length === 0) return result;

  const minRating = ratings && typeof ratings.MIN_RATING === 'number' ? ratings.MIN_RATING : 2.5;
  const maxRating = ratings && typeof ratings.MAX_RATING === 'number' ? ratings.MAX_RATING : 4.5;
  const fallbackInitialRating = ratings && typeof ratings.INITIAL_RATING === 'number' ? ratings.INITIAL_RATING : 3.0;
  const defaultRatingForChat = (targetChatId = chatId) => (
    ratings && typeof ratings.getDefaultRating === 'function'
      ? ratings.getDefaultRating(null, targetChatId)
      : fallbackInitialRating
  );
  const clampRating = (r) => Math.round(Math.max(minRating, Math.min(maxRating, r)) * 1000) / 1000;

  const running = new Map();
  const identityKeyFor = (rawOrId, matchChatId = chatId) => {
    const resolvedId = resolvePlayerIdForStorage(rawOrId, matchChatId, { onlyIfUnambiguous: false });
    if (isExplicitWhatsAppRef(resolvedId)) {
      return normalizeWaRef(resolvedId).toLowerCase();
    }
    return resolveCanonicalName(rawOrId, matchChatId).toLowerCase();
  };

  const getRunning = (rawName, matchChatId = chatId) => {
    const key = identityKeyFor(rawName, matchChatId);
    const canonical = resolveCanonicalName(rawName, matchChatId);
    const chatDefault = defaultRatingForChat(matchChatId);
    if (!key) return chatDefault;
    if (!running.has(key)) {
      let current = chatDefault;
      if (ratings && typeof ratings.getRating === 'function') {
        const lookupId = isExplicitWhatsAppRef(rawName) ? normalizeWaRef(rawName) : canonical;
        const val = ratings.getRating(lookupId, null, matchChatId) ?? ratings.getRating(rawName, null, matchChatId);
        if (typeof val === 'number' && Number.isFinite(val)) {
          current = val;
        }
      }
      running.set(key, current);
    }
    return running.get(key);
  };

  const ordered = matches
    .map((m, idx) => ({
      m,
      idx,
      ts: m?.date ? new Date(m.date).getTime() : 0
    }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.ts) ? a.ts : 0;
      const tb = Number.isFinite(b.ts) ? b.ts : 0;
      if (tb !== ta) return tb - ta;
      return b.idx - a.idx;
    });

  for (const { m } of ordered) {
    if (!m || typeof m !== 'object') continue;

    const sideA = Array.isArray(m.winners) && m.winners.length > 0
      ? m.winners.map(cleanPlayerName).filter(Boolean)
      : splitPlayers(m.winner);
    const sideB = Array.isArray(m.losers) && m.losers.length > 0
      ? m.losers.map(cleanPlayerName).filter(Boolean)
      : splitPlayers(m.loser);

    const rcMap = new Map();
    if (Array.isArray(m.ratingChanges)) {
      for (const rc of m.ratingChanges) {
        const ref = rc?.id || rc?.name;
        if (!ref) continue;
        const k = identityKeyFor(ref, m.chatId || chatId);
        if (k) rcMap.set(k, rc);
      }
    }

    const prePlayerRating = (rawName) => {
      const k = identityKeyFor(rawName, m.chatId || chatId);
      const rc = rcMap.get(k);
      if (rc && typeof rc.from === 'number' && Number.isFinite(rc.from)) {
        return rc.from;
      }
      const cur = getRunning(rawName, m.chatId || chatId);
      if (rc && typeof rc.delta === 'number' && Number.isFinite(rc.delta)) {
        return clampRating(cur - rc.delta);
      }
      return cur;
    };

    const avgSide = (players) => {
      if (!players || players.length === 0) return defaultRatingForChat(m.chatId || chatId);
      const total = players.reduce((acc, p) => acc + prePlayerRating(p), 0);
      return total / players.length;
    };

    let ratingA = roundPoints(avgSide(sideA) * 2);
    let ratingB = roundPoints(avgSide(sideB) * 2);

    if (
      m.preMatchRatings &&
      typeof m.preMatchRatings.a === 'number' && Number.isFinite(m.preMatchRatings.a) &&
      typeof m.preMatchRatings.b === 'number' && Number.isFinite(m.preMatchRatings.b)
    ) {
      ratingA = m.preMatchRatings.a;
      ratingB = m.preMatchRatings.b;
    }

    result.set(m, { ratingA, ratingB });

    for (const [k, rc] of rcMap.entries()) {
      if (typeof rc.from === 'number' && Number.isFinite(rc.from)) {
        running.set(k, rc.from);
      } else if (typeof rc.delta === 'number' && Number.isFinite(rc.delta)) {
        const cur = getRunning(rc.id || rc.name, m.chatId || chatId);
        running.set(k, clampRating(cur - rc.delta));
      }
    }
  }

  return result;
}

/**
 * Determines the winner of a single set [aGames, bGames].
 * If a set isn't completed, the team with more game wins wins the set as long as
 * they have at least 4 games won. Tied sets or sets under 4 games return null.
 */
function evaluateSetWinner(aGames, bGames) {
  if (!Number.isFinite(aGames) || !Number.isFinite(bGames)) return null;
  if (aGames === bGames) return null;
  if (Math.max(aGames, bGames) < 4) return null;
  return aGames > bGames ? 'A' : 'B';
}

/**
 * Scores a single set [aGames, bGames] on a symmetric 0–16 margin scale.
 * Modes:
 *   - 'raw'    (default): winner = 10 + min(6, margin), loser = max(0, 6 - margin).
 *   - 'scaled' (Approach 2): raw * clamp(1 + (oppRating - teamRating) * 0.25, 0.70, 1.30), clamped to [0, 16].
 *   - 'elo'    (Approach 1): clamp(8 + 16 * (raw/16 - 1/(1 + 10^((oppRating - teamRating)/1.5))), 0, 16).
 * Undecided sets (< 4 games or tied) yield 0 points for each side.
 */
function scoreSetPoints(aGames, bGames, options = {}) {
  const winner = evaluateSetWinner(aGames, bGames);
  if (!winner) return { a: 0, b: 0, decided: false };
  const margin = Math.min(6, Math.abs(aGames - bGames));
  const winPts = 10 + margin;
  const losePts = Math.max(0, 6 - margin);
  const rawA = winner === 'A' ? winPts : losePts;
  const rawB = winner === 'B' ? winPts : losePts;

  const mode = normalizeScoringModeLocal(options?.mode);
  const ratingA = Number(options?.ratingA);
  const ratingB = Number(options?.ratingB);
  const hasRatings = Number.isFinite(ratingA) && Number.isFinite(ratingB);

  if (mode === 'raw' || !hasRatings) {
    return { a: rawA, b: rawB, decided: true };
  }

  if (mode === 'scaled') {
    const clampFactor = (f) => Math.max(SCALED_FACTOR_MIN, Math.min(SCALED_FACTOR_MAX, f));
    const factorA = clampFactor(1 + (ratingB - ratingA) * SCALED_RATING_SLOPE);
    const factorB = clampFactor(1 + (ratingA - ratingB) * SCALED_RATING_SLOPE);
    const a = roundPoints(Math.max(0, Math.min(16, rawA * factorA)));
    const b = roundPoints(Math.max(0, Math.min(16, rawB * factorB)));
    return { a, b, decided: true };
  }

  if (mode === 'elo') {
    const actualA = rawA / 16;
    const actualB = 1 - actualA;
    const expectedA = 1 / (1 + Math.pow(10, (ratingB - ratingA) / ELO_SENSITIVITY));
    const expectedB = 1 - expectedA;
    const a = roundPoints(Math.max(0, Math.min(16, 8 + 16 * (actualA - expectedA))));
    const b = roundPoints(Math.max(0, Math.min(16, 8 + 16 * (actualB - expectedB))));
    return { a, b, decided: true };
  }

  return { a: rawA, b: rawB, decided: true };
}

/**
 * Calculates individual player rankings across recorded matches using the points system:
 * - Symmetric per-set points: Win = 10 + min(6, margin), Loss = max(0, 6 - min(6, margin)).
 * - Conservative smoothed average per set: (points + 16) / (decidedSets + 4),
 *   starting players with 4 ghost sets at 4.0 pts/set so small sample sizes don't jump ahead.
 * - Tiebreaker 1: Higher total points (points DESC).
 * - Tiebreaker 2: Higher game differential (gamesWon - gamesLost DESC).
 * - Tiebreaker 3: Fewer games lost (gamesLost ASC).
 * - By default, tallies matches within the current calendar month (in San Jose / Pacific time)
 *   so the leaderboard automatically resets on the 1st of each month.
 * - Set options.allTime = true to calculate all-time standings across all retained scores (since last monthly reset).
 * - Credits each individual player in singles and doubles with points, games, and sets.
 */
function getLeaderboard(chatId = null, options = {}) {
  const now = options.now || new Date();
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (!options.skipPrune) {
    pruneExpiredMatches(null, nowMs, chatId);
  }

  const matches = loadGroupScores(chatId);
  const scoringMode = resolveLeaderboardScoringMode(chatId, options);
  const minSets = resolveLeaderboardMinSets(chatId, options);
  const preRatingsMap = scoringMode !== 'raw' ? resolvePreMatchTeamRatings(matches, chatId) : null;
  const stats = new Map(); // nameKey -> { name, points, gamesWon, gamesLost, setsWon, setsLost, wins, losses, matches, winRate }
  const nowParts = getSjParts(now);
  const currentYear = Number.isInteger(options.year) ? options.year : nowParts.year;
  const currentMonth = Number.isInteger(options.month) ? options.month : nowParts.month; // 0-indexed

  const isAllTime = options.allTime === true || options.scope === 'all';

  const getStats = (rawPlayer, match = null, fallbackName = null) => {
    const scopeChatId = match?.chatId || chatId || null;
    const resolvedId = resolvePlayerIdForStorage(rawPlayer, scopeChatId, { onlyIfUnambiguous: false });
    const isCanonId = isExplicitWhatsAppRef(resolvedId);
    const normId = isCanonId ? normalizeWaRef(resolvedId) : null;
    const displayName = resolvePlayerDisplayName(rawPlayer, scopeChatId, fallbackName, match?.ratingChanges);
    const key = isCanonId ? normId.toLowerCase() : displayName.toLowerCase();
    if (!stats.has(key)) {
      stats.set(key, {
        ...(isCanonId ? { id: normId } : {}),
        name: displayName,
        score: LEADERBOARD_PRIOR_POINTS_PER_SET,
        points: 0,
        gamesWon: 0,
        gamesLost: 0,
        setsWon: 0,
        setsLost: 0,
        wins: 0,
        losses: 0,
        matches: 0,
        winRate: 0
      });
    } else if (isCanonId && !stats.get(key).id) {
      stats.get(key).id = normId;
    }
    return stats.get(key);
  };

  for (const m of matches) {
    if (chatId && m.chatId && m.chatId !== chatId) {
      continue;
    }

    // Monthly calendar reset: only include matches within current calendar month
    if (!isAllTime) {
      const matchDate = m.date ? new Date(m.date) : null;
      if (!matchDate || Number.isNaN(matchDate.getTime())) {
        continue;
      }
      const mParts = getSjParts(matchDate);
      if (mParts.year !== currentYear || mParts.month !== currentMonth) {
        continue; // Prior calendar month
      }
    }

    const winners = Array.isArray(m.winners) && m.winners.length > 0
      ? m.winners.map(cleanPlayerName).filter(Boolean)
      : splitPlayers(m.winner);
    const losers = Array.isArray(m.losers) && m.losers.length > 0
      ? m.losers.map(cleanPlayerName).filter(Boolean)
      : splitPlayers(m.loser);
    const fallbackWinners = splitPlayers(m.winner);
    const fallbackLosers = splitPlayers(m.loser);

    // Parse sets: e.g. [[6, 4], [6, 2]]
    let parsedSets = [];
    if (Array.isArray(m.sets) && m.sets.length > 0) {
      parsedSets = m.sets.filter(([w, l]) => Number.isFinite(w) && Number.isFinite(l));
    }
    if (parsedSets.length === 0 && typeof m.score === 'string') {
      parsedSets = m.score
        .trim()
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((s) => s.replace(/\s*[\(\[]\s*\d{1,2}\s*[\)\]]$/, '').split(/\s*[-–—:]\s*/).map(Number))
        .filter(([w, l]) => Number.isFinite(w) && Number.isFinite(l));
    }

    let winnerGames = 0;
    let loserGames = 0;
    let winnerSets = 0;
    let loserSets = 0;
    let winnerPoints = 0;
    let loserPoints = 0;

    const preRatings = preRatingsMap ? preRatingsMap.get(m) : null;
    for (const [wGames, lGames] of parsedSets) {
      winnerGames += wGames;
      loserGames += lGames;
      const setPts = scoreSetPoints(wGames, lGames, {
        mode: scoringMode,
        ratingA: preRatings?.ratingA,
        ratingB: preRatings?.ratingB
      });
      if (setPts.decided) {
        winnerPoints += setPts.a;
        loserPoints += setPts.b;
        if (setPts.a > setPts.b) {
          winnerSets += 1;
        } else {
          loserSets += 1;
        }
      }
    }

    // Fallback if score had no parseable numeric games
    if (parsedSets.length === 0) {
      winnerSets = 1;
      loserSets = 0;
      const fallbackPts = scoreSetPoints(6, 3, {
        mode: scoringMode,
        ratingA: preRatings?.ratingA,
        ratingB: preRatings?.ratingB
      });
      winnerPoints = fallbackPts.a;
      loserPoints = fallbackPts.b;
    }

    for (let wi = 0; wi < winners.length; wi++) {
      const s = getStats(winners[wi], m, fallbackWinners.length === winners.length ? fallbackWinners[wi] : null);
      s.wins += winnerSets;
      s.losses += loserSets;
      s.matches += 1;
      s.points += winnerPoints;
      s.gamesWon += winnerGames;
      s.gamesLost += loserGames;
      s.setsWon += winnerSets;
      s.setsLost += loserSets;
    }
    for (let li = 0; li < losers.length; li++) {
      const s = getStats(losers[li], m, fallbackLosers.length === losers.length ? fallbackLosers[li] : null);
      s.wins += loserSets;
      s.losses += winnerSets;
      s.matches += 1;
      s.points += loserPoints;
      s.gamesWon += loserGames;
      s.gamesLost += winnerGames;
      s.setsWon += loserSets;
      s.setsLost += winnerSets;
    }
  }

  for (const entry of stats.values()) {
    entry.points = roundPoints(entry.points);
    const decidedSets = entry.wins + entry.losses;
    entry.winRate = decidedSets > 0 ? entry.wins / decidedSets : 0;
    entry._rawScore = (entry.points + (LEADERBOARD_PRIOR_SETS * LEADERBOARD_PRIOR_POINTS_PER_SET)) / (decidedSets + LEADERBOARD_PRIOR_SETS);
    entry.score = Number(entry._rawScore.toFixed(2));
    entry.qualified = minSets <= 0 || decidedSets >= minSets;
    entry.minSets = minSets;
  }

  return [...stats.values()].sort((a, b) => {
    // 0. Qualification threshold: players with >= minSets decided sets rank ahead of provisional (< minSets) players
    if (minSets > 0 && Boolean(a.qualified) !== Boolean(b.qualified)) {
      return a.qualified ? -1 : 1;
    }
    // 1. Conservative smoothed average score per set (DESC)
    if (Math.abs(b._rawScore - a._rawScore) > 1e-9) return b._rawScore - a._rawScore;
    // 2. Total points (DESC)
    if (Math.abs(b.points - a.points) > 1e-9) return b.points - a.points;
    // 3. Game differential (DESC)
    const diffA = a.gamesWon - a.gamesLost;
    const diffB = b.gamesWon - b.gamesLost;
    if (diffB !== diffA) return diffB - diffA;
    // 4. Fewer games lost (ASC)
    if (a.gamesLost !== b.gamesLost) return a.gamesLost - b.gamesLost;
    // 5. More games won (DESC)
    if (b.gamesWon !== a.gamesWon) return b.gamesWon - a.gamesWon;
    // 6. Sets won (DESC)
    if (b.setsWon !== a.setsWon) return b.setsWon - a.setsWon;
    // 7. Match wins (DESC)
    if (b.wins !== a.wins) return b.wins - a.wins;
    // 8. Win rate (DESC)
    if (b.winRate !== a.winRate) return b.winRate - a.winRate;
    // 9. Alphabetical by player name
    return a.name.localeCompare(b.name);
  });
}

function getPreviousMonthInfo(now = new Date()) {
  const sj = getSjParts(now);
  const currentYear = sj.year;
  const currentMonth = sj.month; // 0-indexed
  const year = currentMonth === 0 ? currentYear - 1 : currentYear;
  const month = currentMonth === 0 ? 11 : currentMonth - 1;
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  return { year, month, monthKey, currentYear, currentMonth };
}

function loadLeaderboardNotificationsState() {
  ensureDirectories();
  try {
    if (!fs.existsSync(LEADERBOARD_NOTIFICATIONS_FILE)) return {};
    const raw = fs.readFileSync(LEADERBOARD_NOTIFICATIONS_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (err) {
    console.error('⚠️ Failed to read leaderboard-notifications.json:', err.message);
    return {};
  }
}

function getLastPublishedLeaderboardMonth(chatId) {
  if (!chatId) return null;
  const state = loadLeaderboardNotificationsState();
  return state[chatId] || null;
}

function markLeaderboardMonthPublished(chatId, monthKey) {
  if (!chatId || !monthKey) return;
  ensureDirectories();
  const state = loadLeaderboardNotificationsState();
  state[chatId] = monthKey;
  fs.writeFileSync(LEADERBOARD_NOTIFICATIONS_FILE, JSON.stringify(state, null, 2));
}

function getRecentMatches(limit = 5, chatId = null) {
  pruneExpiredMatches(null, Date.now(), chatId);
  const matches = loadGroupScores(chatId);
  return matches.slice(-limit).reverse();
}

/**
 * Searches and filters match scores by date range, day, or player.
 * Matches are returned sorted newest to oldest.
 */
function getScores(filter = {}, options = {}) {
  const chatId = filter.chatId || null;
  pruneExpiredMatches(null, Date.now(), chatId);
  let list = loadGroupScores(chatId);

  if (filter.startDate) {
    const startMs = typeof filter.startDate === 'number'
      ? filter.startDate
      : new Date(filter.startDate).getTime();
    if (Number.isFinite(startMs)) {
      list = list.filter((m) => new Date(m.date).getTime() >= startMs);
    }
  }

  if (filter.endDate) {
    const endMs = typeof filter.endDate === 'number'
      ? filter.endDate
      : new Date(filter.endDate).getTime();
    if (Number.isFinite(endMs)) {
      list = list.filter((m) => new Date(m.date).getTime() <= endMs);
    }
  }

  if (filter.player || filter.playerId) {
    const pKey = filter.player ? cleanPlayerName(filter.player).toLowerCase() : '';
    const explicitFilterId = filter.playerId
      ? normalizeWaRef(filter.playerId).toLowerCase()
      : (filter.player && isExplicitWhatsAppRef(filter.player) ? normalizeWaRef(filter.player).toLowerCase() : '');
    const resolvedFilterId = explicitFilterId || (() => {
      if (!filter.player || !namesStore || typeof namesStore.findIdByNameOrAlias !== 'function') return '';
      const found = namesStore.findIdByNameOrAlias(filter.player, chatId);
      if (found?.id && isExplicitWhatsAppRef(found.id)) {
        const canon = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(found.id) : found.id;
        return normalizeWaRef(canon || found.id).toLowerCase();
      }
      return '';
    })();

    list = list.filter((m) => {
      const mScopeChat = m.chatId || chatId || null;
      const storedPlayers = [
        ...(Array.isArray(m.winners) ? m.winners : splitPlayers(m.winner)),
        ...(Array.isArray(m.losers) ? m.losers : splitPlayers(m.loser))
      ].map(cleanPlayerName).filter(Boolean);
      const { winners: dispW, losers: dispL } = resolveMatchDisplaySides(m, mScopeChat);
      const allTerms = new Set();
      for (const sp of storedPlayers) {
        allTerms.add(sp.toLowerCase());
        const normSp = normalizeWaRef(sp).toLowerCase();
        if (normSp) allTerms.add(normSp);
      }
      for (const dp of [...dispW, ...dispL]) {
        if (dp) allTerms.add(dp.toLowerCase());
      }
      if (resolvedFilterId && allTerms.has(resolvedFilterId)) return true;
      if (pKey) {
        for (const t of allTerms) {
          if (t === pKey || t.includes(pKey)) return true;
        }
      }
      return false;
    });
  }

  // Sort descending by date (most recent first)
  list.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  if (typeof options.limit === 'number' && options.limit > 0) {
    list = list.slice(0, options.limit);
  }

  return list;
}

/**
 * Resolves a match by its unique ID (e.g. m_...) or by its 1-based index (#1, 1).
 * When using index, resolves against the list of matches sorted newest to oldest.
 */
function findMatchByIdOrIndex(identifier, matchesList = null, chatId = null) {
  if (!identifier) return null;
  const str = String(identifier).trim();
  const list = matchesList || loadGroupScores(chatId);

  // Check if it's #N or N
  const idxMatch = str.match(/^#?(\d+)$/);
  if (idxMatch) {
    const idx = parseInt(idxMatch[1], 10);
    // Sort newest to oldest so #1 is the newest match
    const sorted = [...list].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
    if (idx >= 1 && idx <= sorted.length) {
      return sorted[idx - 1];
    }
  }

  // Check exact ID match or end of ID match
  const cleanId = str.toLowerCase();
  return list.find((m) => {
    if (!m.id) return false;
    const mid = m.id.toLowerCase();
    return mid === cleanId || mid.endsWith(`_${cleanId}`) || mid.endsWith(cleanId);
  }) || null;
}

/**
 * Deletes a recorded match score and reverts its rating adjustments.
 */
function deleteMatch(idOrIndex, chatId = null) {
  const match = findMatchByIdOrIndex(idOrIndex, null, chatId);
  if (!match) return null;

  // Revert rating changes if present
  const matchChatId = match.chatId || chatId || null;
  if (ratings && typeof ratings.revertResult === 'function' && Array.isArray(match.ratingChanges) && match.ratingChanges.length > 0) {
    ratings.revertResult(match.ratingChanges, matchChatId);
  }

  const matches = loadGroupScores(matchChatId);
  const updated = matches.filter((m) => m.id !== match.id);
  saveGroupScores(matchChatId, updated);
  return match;
}

/**
 * Modifies an existing recorded match score.
 * Reverts previous rating adjustments, updates data, and applies new rating adjustments if sets/scores changed.
 */
function updateMatch(idOrIndex, updates = {}, chatId = null) {
  const match = findMatchByIdOrIndex(idOrIndex, null, chatId);
  if (!match) return null;

  const matchChatId = match.chatId || chatId || null;
  // Revert previous rating adjustments
  if (ratings && typeof ratings.revertResult === 'function' && Array.isArray(match.ratingChanges) && match.ratingChanges.length > 0) {
    ratings.revertResult(match.ratingChanges, matchChatId);
  }

  if (updates.winner) match.winner = updates.winner;
  if (updates.loser) match.loser = updates.loser;
  if (Array.isArray(updates.winners)) {
    match.winners = updates.skipIdResolution
      ? updates.winners.map(cleanPlayerName).filter(Boolean)
      : updates.winners.map((w) => resolvePlayerIdForStorage(w, matchChatId, { mentionedJids: updates.mentionedJids || [] }));
  }
  if (Array.isArray(updates.losers)) {
    match.losers = updates.skipIdResolution
      ? updates.losers.map(cleanPlayerName).filter(Boolean)
      : updates.losers.map((l) => resolvePlayerIdForStorage(l, matchChatId, { mentionedJids: updates.mentionedJids || [] }));
  }
  if ((Array.isArray(updates.winners) && !updates.winner) || (Array.isArray(updates.losers) && !updates.loser)) {
    const disp = resolveMatchDisplaySides(match, matchChatId);
    if (!updates.winner && disp.winner) match.winner = disp.winner;
    if (!updates.loser && disp.loser) match.loser = disp.loser;
  }
  if (updates.score) match.score = updates.score;
  if (Array.isArray(updates.sets)) match.sets = updates.sets;
  match.format = 'vs';

  // Recalculate rating adjustments if sets are available
  if (ratings && typeof ratings.applyResult === 'function' && Array.isArray(match.sets) && match.sets.length > 0) {
    const dispSides = resolveMatchDisplaySides(match, matchChatId);
    const displayNames = new Map();
    (match.winners || []).forEach((id, i) => {
      if (dispSides.winners[i]) displayNames.set(id, dispSides.winners[i]);
    });
    (match.losers || []).forEach((id, i) => {
      if (dispSides.losers[i]) displayNames.set(id, dispSides.losers[i]);
    });
    const { changes } = ratings.applyResult(match.winners, match.losers, match.sets, matchChatId, { displayNames });
    match.ratingChanges = changes.map((c) => ({
      ...(c.id ? { id: c.id } : {}),
      name: c.name,
      delta: typeof c.delta === "number" ? c.delta : Number((c.to - c.from).toFixed(3)),
      ...(typeof c.from === "number" ? { from: c.from } : {}),
      ...(typeof c.to === "number" ? { to: c.to } : {})
    }));
  } else if (Array.isArray(updates.ratingChanges)) {
    match.ratingChanges = updates.ratingChanges;
  }
  if (updates.preMatchRatings && typeof updates.preMatchRatings === 'object') {
    match.preMatchRatings = updates.preMatchRatings;
  }

  const matches = loadGroupScores(matchChatId);
  const idx = matches.findIndex((m) => m.id === match.id);
  if (idx >= 0) {
    matches[idx] = match;
  }
  saveGroupScores(matchChatId, matches);
  if (!updates.skipActivityRecording && (Array.isArray(updates.winners) || Array.isArray(updates.losers))) {
    recordPlayersPlayedFromMatch(match, matchChatId);
  }
  return match;
}

/**
 * Parses user input into date filters for score lookups.
 * Supports:
 *   - "today", "yesterday"
 *   - Days of the week ("mon", "monday", "tue", etc.)
 *   - Specific date ("2026-11-15", "11/15", "Nov 15")
 *   - Date range ("11/10 to 11/15", "11/10 - 11/15", "from 11/10 to 11/15")
 *   - Periods ("last 7 days", "7d", "week", "this month", "month")
 *   - Limits ("5", "recent 10")
 */
function parseDateQuery(queryText, now = new Date()) {
  if (!queryText || typeof queryText !== 'string') {
    return { type: 'recent', limit: 6, label: 'Recent' };
  }

  const raw = queryText.trim().toLowerCase();
  if (!raw || raw === 'recent') {
    return { type: 'recent', limit: 6, label: 'Recent' };
  }

  // Simple number limit: e.g. "5", "recent 5", "limit 15"
  const limitMatch = raw.match(/^(?:recent\s+|limit\s+)?(\d+)$/);
  if (limitMatch) {
    const limit = Math.max(1, Math.min(50, parseInt(limitMatch[1], 10)));
    return { type: 'recent', limit, label: `Last ${limit}` };
  }

  const nowMs = now.getTime();
  const sj = getSjParts(now);

  if (raw === 'today') {
    const start = new Date(sj.year, sj.month, sj.day, 0, 0, 0, 0).getTime();
    const end = new Date(sj.year, sj.month, sj.day, 23, 59, 59, 999).getTime();
    return { type: 'day', startDate: start, endDate: end, label: 'Today' };
  }

  if (raw === 'yesterday') {
    const prevDate = new Date(sj.year, sj.month, sj.day - 1);
    const pSj = getSjParts(prevDate);
    const start = new Date(pSj.year, pSj.month, pSj.day, 0, 0, 0, 0).getTime();
    const end = new Date(pSj.year, pSj.month, pSj.day, 23, 59, 59, 999).getTime();
    return { type: 'day', startDate: start, endDate: end, label: 'Yesterday' };
  }

  if (['week', 'last 7 days', '7 days', '7d', 'past week'].includes(raw)) {
    const start = nowMs - 7 * 24 * 60 * 60 * 1000;
    return { type: 'range', startDate: start, endDate: nowMs, label: 'Last 7 Days' };
  }

  if (['this month', 'month', 'current month'].includes(raw)) {
    const start = new Date(sj.year, sj.month, 1, 0, 0, 0, 0).getTime();
    return { type: 'range', startDate: start, endDate: nowMs, label: 'This Month' };
  }

  if (['all', 'alltime', 'all time', 'everything'].includes(raw)) {
    return { type: 'all', startDate: null, endDate: null, label: 'All Retained Scores' };
  }

  // Day of week (e.g. monday, tuesday, etc.)
  const dayNames = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  if (dayNames[raw] !== undefined) {
    const targetDay = dayNames[raw];
    const currentDay = now.getDay();
    let diffDays = (currentDay - targetDay + 7) % 7;
    if (diffDays === 0) diffDays = 0; // Today if matches, or 7 days ago
    const targetDate = new Date(sj.year, sj.month, sj.day - diffDays);
    const tSj = getSjParts(targetDate);
    const start = new Date(tSj.year, tSj.month, tSj.day, 0, 0, 0, 0).getTime();
    const end = new Date(tSj.year, tSj.month, tSj.day, 23, 59, 59, 999).getTime();
    const capDay = raw.charAt(0).toUpperCase() + raw.slice(1);
    return { type: 'day', startDate: start, endDate: end, label: capDay };
  }

  // Date range: e.g. "11/10 to 11/15", "11/10 - 11/15", "from 11/10 to 11/15"
  const rangeMatch = raw.match(/^(?:from\s+)?(.+?)\s*(?:to|–|—|-)\s*(.+)$/i);
  if (rangeMatch) {
    const d1 = parseSingleDate(rangeMatch[1], sj.year);
    const d2 = parseSingleDate(rangeMatch[2], sj.year);
    if (d1 && d2) {
      const start = new Date(d1.year, d1.month, d1.day, 0, 0, 0, 0).getTime();
      const end = new Date(d2.year, d2.month, d2.day, 23, 59, 59, 999).getTime();
      return { type: 'range', startDate: Math.min(start, end), endDate: Math.max(start, end), label: `${d1.formatted} – ${d2.formatted}` };
    }
  }

  // Single date: "2026-11-15", "11/15", "Nov 15"
  const single = parseSingleDate(raw, sj.year);
  if (single) {
    const start = new Date(single.year, single.month, single.day, 0, 0, 0, 0).getTime();
    const end = new Date(single.year, single.month, single.day, 23, 59, 59, 999).getTime();
    return { type: 'day', startDate: start, endDate: end, label: single.formatted };
  }

  // Fallback: check if it matches a player name query (e.g. "Alice")
  return { type: 'player', player: queryText.trim(), label: `Player: ${queryText.trim()}` };
}

function parseSingleDate(str, defaultYear) {
  if (!str) return null;
  const s = str.trim();

  // YYYY-MM-DD
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const y = parseInt(isoMatch[1], 10);
    const m = parseInt(isoMatch[2], 10) - 1;
    const d = parseInt(isoMatch[3], 10);
    return { year: y, month: m, day: d, formatted: `${m + 1}/${d}` };
  }

  // MM/DD or MM/DD/YYYY
  const slashMatch = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (slashMatch) {
    let y = defaultYear;
    if (slashMatch[3]) {
      const parsedY = parseInt(slashMatch[3], 10);
      y = parsedY < 100 ? 2000 + parsedY : parsedY;
    }
    const m = parseInt(slashMatch[1], 10) - 1;
    const d = parseInt(slashMatch[2], 10);
    return { year: y, month: m, day: d, formatted: `${m + 1}/${d}` };
  }

  // Month Day: e.g. "Nov 15", "November 15"
  const monthNames = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, september: 8,
    oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
  };
  const wordMatch = s.match(/^([a-z]+)\s*(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?$/i);
  if (wordMatch && monthNames[wordMatch[1].toLowerCase()] !== undefined) {
    const m = monthNames[wordMatch[1].toLowerCase()];
    const d = parseInt(wordMatch[2], 10);
    const y = wordMatch[3] ? parseInt(wordMatch[3], 10) : defaultYear;
    return { year: y, month: m, day: d, formatted: `${m + 1}/${d}` };
  }

  return null;
}

function formatMatchDate(isoDate) {
  if (!isoDate) return '-';
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return '-';
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'short',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  }).format(d);
}

function formatScoresList(matches, headerTitle = null, chatId = null) {
  if (!matches || matches.length === 0) {
    return '📋 No match scores found for that period (scores are kept until the next monthly leaderboard reset).';
  }

  const lines = matches.map((m, i) => {
    const dateStr = formatMatchDate(m.date);
    const scoreStr = m.score ? ` (${m.score})` : '';
    const idStr = m.id ? ` \`${m.id}\`` : '';
    const { winner, loser } = resolveMatchDisplaySides(m, m.chatId || chatId || null);
    return `#${i + 1} [${dateStr}] *${winner || m.winner}* vs *${loser || m.loser}*${scoreStr}${idStr}`;
  });

  const header = headerTitle
    ? `🎾 *Match Scores — ${headerTitle} (${matches.length}):*\n\n`
    : `🎾 *Recent Match Scores (${matches.length}):*\n\n`;

  const footer = `\n\n_Tip: Use \`!editscore <#|ID> <score>\` or \`!deletescore <#|ID>\` to update or remove a score._`;

  return `${header}${lines.join('\n\n')}${footer}`;
}

module.exports = {
  setAvailable,
  removeAvailable,
  clearAvailability,
  getAvailability,
  recordMatch,
  getLeaderboard,
  evaluateSetWinner,
  scoreSetPoints,
  resolveLeaderboardScoringMode,
  resolveLeaderboardMinSets,
  DEFAULT_LEADERBOARD_MIN_SETS,
  resolvePreMatchTeamRatings,
  formatLeaderboardPoints,
  LEADERBOARD_PRIOR_SETS,
  LEADERBOARD_PRIOR_POINTS_PER_SET,
  LEADERBOARD_NOTIFICATIONS_FILE,
  getSanJoseParts: getSjParts,
  getPreviousMonthInfo,
  getLastPublishedLeaderboardMonth,
  markLeaderboardMonthPublished,
  migrateDefMatchesToVs,
  migrateSlashRecordedMatches,
  migrateScoresToCanonicalIds,
  getRecentMatches,
  getScores,
  findMatchByIdOrIndex,
  deleteMatch,
  updateMatch,
  pruneExpiredMatches,
  getRetentionMonths,
  shouldRetainTimestampByCalendarMonths,
  shouldRetainTimestampByScorePolicy,
  DEFAULT_SCORES_RETENTION_MONTHS,
  parseDateQuery,
  formatMatchDate,
  formatScoresList,
  splitPlayers,
  resolveCanonicalName,
  resolvePlayerIdForStorage,
  resolvePlayerDisplayName,
  resolveMatchDisplaySides,
  normalizeWaRef,
  isLid,
  isPnJid,
  isAtDigitsMention,
  isExplicitWhatsAppRef,
  sanitizeChatId,
  getScoresFilePath,
  getAvailabilityFilePath,
  loadGroupScores,
  saveGroupScores,
  loadGroupAvailability,
  saveGroupAvailability,
  TWO_WEEKS_MS,
  DATA_DIR,
  AVAILABILITY_DIR,
  SCORES_DIR
};
