/**
 * Reads set results out of ordinary chat messages, so people can report a
 * result the way they'd say it ("Mike & Sara beat John & Alex 6-4") instead of
 * having to remember the "!score" syntax.
 *
 * This runs against every message in the group, including ones not addressed to
 * the bot, so the bar for a match is deliberately high -- a false positive
 * silently moves people's ratings, which is worse than missing a report that
 * can be re-sent as a command. Three things keep it honest:
 *
 *   - Questions are ignored outright, so "did Mike beat John?" isn't a result.
 *   - Every name has to resolve to someone the bot already knows (a rated
 *     player, a poll player, the availability list). "Mike won the lottery"
 *     doesn't parse, and neither does a result about strangers.
 *   - Anything left over after the names has to be filler ("in the first set"),
 *     not arbitrary text.
 *
 * Scores are read winner-first, matching both the "!score" command and how
 * results are normally written down. A message naming a winner but no score at
 * all is taken as a 6-3 set, which is the group's convention for "we played a
 * set and this is who won".
 */

// Assumed score when someone reports a win without giving one.
const DEFAULT_SET = [6, 3];

// Words allowed to surround the names without invalidating the report, so
// "beat John in the first set" and "won our match today" still parse.
const FILLER_WORDS = new Set([
  'a', 'at', 'by', 'first', 'for', 'in', 'it', 'just', 'last', 'match', 'now',
  'of', 'on', 'one', 'out', 'second', 'set', 'sets', 'that', 'the',
  'their', 'third', 'this', 'today', 'tonight', 'up', 'yesterday',
  '1st', '2nd', '3rd'
]);

// "6-4", "6-4, 7-5", "(6-4 7-5)", "7-6(5)", "6:4", "6-6 (10-7 tiebreaker)" -- one or more, at the end of the message.
const TB_WORD = '(?:(?:super|match)[-\\s]*)?(?:tie[-\\s]?breakers?|tie[-\\s]?breaks?|tb)';
const INLINE_TB = `(?:\\s*[\\(\\[]\\s*(?:${TB_WORD}|(?:${TB_WORD}\\s*[:\\-]?\\s+)?\\d{1,2}(?:\\s*[-–—:]\\s*\\d{1,2})?(?:\\s+(?:in\\s+)?${TB_WORD})?)\\s*[\\)\\]]|\\s+${TB_WORD})`;
const SINGLE_SET = `(?:\\d{1,2}\\s*[-–—:]\\s*\\d{1,2}(?:${INLINE_TB})?|\\(\\s*(?:${TB_WORD}\\s*[:\\-]?\\s+)?\\d{1,2}\\s*[-–—:]\\s*\\d{1,2}(?:\\s+(?:in\\s+)?${TB_WORD})?\\s*\\))`;
// Sets can be separated by whitespace, a comma, or the word "and" ("7-5 and 6-4") --
// without the "and" branch, a trailing "and" before the last set gets left behind on
// the player-side text instead of being recognized as part of the score (see
// parseSide's own "and" handling, which exists for doubles team names like "Mike and
// John" and would then misinterpret the leftover score fragment as extra players).
const SET_SEPARATOR = `(?:[\\s,]+(?:and\\s+)?)`;
const SCORE_LIST = `${SINGLE_SET}(?:${SET_SEPARATOR}${SINGLE_SET})*[\\s,]*`;
const SCORE_TAIL = new RegExp(`((?:\\(\\s*${SCORE_LIST}\\)|${SCORE_LIST}))$`, 'i');
const SET_TOKEN_SOURCE = `(?:(\\d{1,2})\\s*[-–—:]\\s*(\\d{1,2})(?:\\s*[\\(\\[]\\s*([^\\)\\]]+?)\\s*[\\)\\]]|\\s+${TB_WORD})?|\\(\\s*(?:${TB_WORD}\\s*[:\\-]?\\s+)?(\\d{1,2})\\s*[-–—:]\\s*(\\d{1,2})(?:\\s+(?:in\\s+)?${TB_WORD})?\\s*\\))`;

const WINNER_FIRST = /^(.+?)\s+(?:beat|beats|beaten|defeated|defeats|def\.?|d\.|downed|downs|thrashed|smashed|crushed|took\s+down|won\s+against|beat\s+out)\s+(.+)$/i;
const LOSER_FIRST = /^(.+?)\s+(?:lost\s+to|lose\s+to|loses\s+to|fell\s+to|went\s+down\s+to)\s+(.+)$/i;
const NEUTRAL = /^(.+?)\s+(?:vs\.?|versus|v\.?)\s+(.+)$/i;
const WIN_ONLY = /^(.+?)\s+(?:won|win|wins|took\s+it)\b(.*)$/i;

const SIDE_SEPARATOR = /\s*(?:&|\+|\/|,|[-–—]|\band\b|\bwith\b)\s*/i;

/** Drops leading/trailing filler words from a side, e.g. "John in the first set". */
function trimFiller(side) {
  const words = side.trim().split(/\s+/);
  while (words.length && FILLER_WORDS.has(words[0].toLowerCase())) words.shift();
  while (words.length && FILLER_WORDS.has(words[words.length - 1].toLowerCase())) words.pop();
  return words.join(' ');
}

/** True if the leftover text after the pattern is nothing but filler. */
function isOnlyFiller(text) {
  const words = (text || '').trim().split(/\s+/).filter(Boolean);
  return words.every((w) => FILLER_WORDS.has(w.replace(/[.!]+$/, '').toLowerCase()));
}

/**
 * Resolves a side to canonical player names, or null if any part of it isn't
 * someone the bot knows. Rejecting the whole side on one unknown name is what
 * stops ordinary sentences from being read as results.
 *
 * `resolveName` may return several names for one part, which is how "we"
 * becomes the sender's pairing.
 */
function resolveSide(side, resolveName) {
  const cleaned = trimFiller(side);
  if (!cleaned) return null;

  const wholeResolved = resolveName(cleaned);
  if (wholeResolved) {
    const wholeNames = Array.isArray(wholeResolved) ? wholeResolved : [wholeResolved];
    if (wholeNames.length > 0 && wholeNames.length <= 2) return wholeNames;
  }

  const parts = cleaned
    .split(SIDE_SEPARATOR)
    .map((part) => trimFiller(part))
    .filter(Boolean);

  if (parts.length === 0 || parts.length > 2) return null;

  const names = [];
  for (const part of parts) {
    const resolved = resolveName(part);
    if (!resolved) return null;
    names.push(...(Array.isArray(resolved) ? resolved : [resolved]));
  }

  return names.length > 0 && names.length <= 2 ? names : null;
}

function unwrapOuterScoreParens(score) {
  let s = String(score || '').trim();
  while (s.startsWith('(') && s.endsWith(')')) {
    let depth = 0;
    let closesAtEnd = true;
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') {
        depth--;
        if (depth === 0 && i < s.length - 1) {
          closesAtEnd = false;
          break;
        }
      }
    }
    if (!closesAtEnd || depth !== 0) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * Parses a trailing score into per-set game pairs, e.g. "6-4 4-6" or "(6-4, 7-5)" -> [[6,4],[7,5]].
 * Resolves tied-set tiebreakers like "6-6 (10-7 tiebreaker)" -> [[7,6]] (or [[6,7]] if 7-10)
 * and standalone match tiebreakers like "6-4 4-6 (10-7 tiebreaker)" -> [[6,4],[4,6],[10,7]].
 */
function parseSets(scoreText) {
  const inner = unwrapOuterScoreParens(scoreText);
  if (!inner) return [];

  const tokenRe = new RegExp(SET_TOKEN_SOURCE, 'gi');
  const sets = [];
  let match;
  while ((match = tokenRe.exec(inner)) !== null) {
    if (match[4] !== undefined && match[5] !== undefined) {
      const tbA = Number(match[4]);
      const tbB = Number(match[5]);
      if (!Number.isFinite(tbA) || !Number.isFinite(tbB)) continue;
      const prev = sets.length > 0 ? sets[sets.length - 1] : null;
      if (prev && prev[0] === prev[1] && prev[0] >= 4 && tbA !== tbB) {
        sets[sets.length - 1] = tbA > tbB ? [prev[0] + 1, prev[1]] : [prev[0], prev[1] + 1];
      } else {
        sets.push([tbA, tbB]);
      }
      continue;
    }

    const a = Number(match[1]);
    const b = Number(match[2]);
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue;

    const inline = match[3] ? match[3].trim() : '';
    const tbPair = inline ? inline.match(/(\d{1,2})\s*[-–—:]\s*(\d{1,2})/) : null;
    if (tbPair) {
      const tbA = Number(tbPair[1]);
      const tbB = Number(tbPair[2]);
      if (a === b && a >= 4 && tbA !== tbB) {
        sets.push(tbA > tbB ? [a + 1, b] : [a, b + 1]);
      } else if (Math.abs(a - b) === 1 && Math.max(a, b) >= 5) {
        sets.push([a, b]);
      } else {
        sets.push([a, b], [tbA, tbB]);
      }
    } else {
      sets.push([a, b]);
    }
  }
  return sets;
}

/** Which side won more sets, then more games; null if genuinely level. */
function leaderOf(sets) {
  let setsA = 0;
  let setsB = 0;
  let gamesA = 0;
  let gamesB = 0;

  for (const [a, b] of sets) {
    gamesA += a;
    gamesB += b;
    if (a !== b && Math.max(a, b) >= 4) {
      if (a > b) setsA++;
      else setsB++;
    }
  }

  if (setsA !== setsB) return setsA > setsB ? 'A' : 'B';
  if (gamesA !== gamesB) return gamesA > gamesB ? 'A' : 'B';
  return null;
}

function stripReportPrefix(line) {
  return line
    .trim()
    .replace(/^(?:[-•*]|\d+[.)])\s+/, '')
    .replace(/^(?:(?:court|ct|match)\s*\d+|c\d+|m\d+)\s*[:\-–—]\s*/i, '')
    .trim();
}

/**
 * Extracts one or more match score reports from free-form text.
 */
function parseScoreReports(text, { resolveName, findMatchup = () => null } = {}) {
  if (!text || typeof text !== 'string') return [];

  const trimmed = text.trim();
  if (!trimmed || trimmed.includes('?')) return []; // a question, not a result

  const direct = parseOneSentence(stripReportPrefix(trimmed), { resolveName, findMatchup });
  if (direct) return [direct];

  // "Great match! Mike & Sara beat John & Alex 6-4" or multi-line court reports --
  // try each sentence/line individually. Commas aren't split on: they separate a
  // score ("6-3, 6-2") and the players on a side.
  const sentences = trimmed.split(/[.!\n;]+/).map((s) => stripReportPrefix(s)).filter(Boolean);
  if (sentences.length < 2) return [];

  const results = [];
  for (const sentence of sentences) {
    const parsed = parseOneSentence(sentence, { resolveName, findMatchup });
    if (parsed) results.push(parsed);
  }
  return results;
}

/**
 * Attempts to read a result out of `text`.
 *
 * `resolveName(raw)` returns a known player's canonical display name (or names,
 * for something like "we") or null. `findMatchup(names, versus)` looks a side
 * up in the current session's draw and returns `{ team, opponents }`, which is
 * what lets a report skip the opponents ("we won") or a partner ("Mike beat
 * John & Alex"); it returns null when the draw doesn't settle it.
 *
 * Returns null when the message isn't a result report, otherwise
 * `{ winners, losers, sets, assumedScore, inferredOpponents }`.
 */
function parseScoreReport(text, { resolveName, findMatchup = () => null } = {}) {
  const reports = parseScoreReports(text, { resolveName, findMatchup });
  return reports.length > 0 ? reports[0] : null;
}

/**
 * Expands a lone name to the pairing it was drawn in, so "Mike beat John &
 * Alex" and "we won 6-2" line up against a two-player side. Only fires when
 * the sides are uneven and the draw picks out one team unambiguously.
 */
function balanceSides(winners, losers, findMatchup) {
  if (winners.length === losers.length) return [winners, losers];

  if (winners.length === 1 && losers.length === 2) {
    const found = findMatchup(winners, losers);
    return [found ? found.team : winners, losers];
  }
  if (losers.length === 1 && winners.length === 2) {
    const found = findMatchup(losers, winners);
    return [winners, found ? found.team : losers];
  }
  return [winners, losers];
}

/** Runs the patterns against a single sentence. See parseScoreReport. */
function parseOneSentence(trimmed, { resolveName, findMatchup }) {

  const scoreMatch = trimmed.match(SCORE_TAIL);
  const sets = scoreMatch ? parseSets(scoreMatch[1]) : [];
  if (scoreMatch && sets.length === 0) return null;

  const body = (scoreMatch ? trimmed.slice(0, scoreMatch.index) : trimmed)
    .replace(/(?:[:=.!,;]+|\s+[-–—]+)+\s*$/, '')
    .trim();
  if (!body) return null;

  const withScore = (winners, losers, inferredOpponents = false) => ({
    winners,
    losers,
    sets: sets.length ? sets : [DEFAULT_SET],
    format: 'vs',
    assumedScore: sets.length === 0,
    inferredOpponents
  });

  /** Both sides named: even them up if one is a lone player, then accept. */
  const twoSided = (rawWinners, rawLosers) => {
    const resolvedWinners = resolveSide(rawWinners, resolveName);
    const resolvedLosers = resolveSide(rawLosers, resolveName);
    if (!resolvedWinners || !resolvedLosers) return null;

    const [winners, losers] = balanceSides(resolvedWinners, resolvedLosers, findMatchup);
    return winners.length === losers.length ? withScore(winners, losers) : null;
  };

  // "Mike & Sara beat John & Alex"
  const winnerFirst = body.match(WINNER_FIRST);
  if (winnerFirst) return twoSided(winnerFirst[1], winnerFirst[2]);

  // "John & Alex lost to Mike & Sara" -- same thing, sides swapped.
  const loserFirst = body.match(LOSER_FIRST);
  if (loserFirst) return twoSided(loserFirst[2], loserFirst[1]);

  // "Mike & Sara vs John & Alex 6-4 4-6" -- record directly as vs; points & ratings are per set.
  const neutral = body.match(NEUTRAL);
  if (neutral) {
    if (sets.length === 0) return null; // require explicit scores for free-form "A vs B"

    const sideA = resolveSide(neutral[1], resolveName);
    const sideB = resolveSide(neutral[2], resolveName);
    if (!sideA || !sideB) return null;

    const [balancedA, balancedB] = balanceSides(sideA, sideB, findMatchup);
    if (balancedA.length !== balancedB.length) return null;

    return withScore(balancedA, balancedB);
  }

  // "Mike & Sara won" -- both the pairing and its opponents come from the draw.
  const winOnly = body.match(WIN_ONLY);
  if (winOnly && isOnlyFiller(winOnly[2])) {
    const side = resolveSide(winOnly[1], resolveName);
    if (!side) return null;

    const found = findMatchup(side);
    if (!found) return null;
    return withScore(found.team, found.opponents, true);
  }

  return null;
}

module.exports = { parseScoreReport, parseScoreReports, parseSets, leaderOf, DEFAULT_SET, SINGLE_SET, SCORE_LIST, SCORE_TAIL, SIDE_SEPARATOR };
