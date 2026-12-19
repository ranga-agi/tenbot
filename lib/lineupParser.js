/**
 * Lineup parser: detects and extracts manually published court lineups and rotations.
 *
 * Supports patterns like:
 *   Court 1: Mike & Sara vs John & Alex
 *   Court 2: Bob & David vs Alice & Eve
 *
 *   Court 6 - Mike - Sara vs John - Alex Court 1 - Bob - David vs Alice - Eve
 *
 *   C1: Alice / Bob vs Charlie / David
 *   C2: Eve / Frank vs Grace / Heidi
 *
 *   Court 2
 *   Eve & Bob vs Grace & Henry
 *
 *   Set 1:
 *   Court 1: Mike & Sara vs John & Alex
 *   SECOND SET -
 *   Court 1: Mike & Bob vs Sara & David
 */

const STOP_WORDS = new Set([
  'you', 'your', 'yours', 'me', 'my', 'mine', 'we', 'our', 'ours', 'us',
  'something', 'someone', 'anything', 'anyone', 'nothing', 'typing', 'answers',
  'tells', 'tell', 'need', 'clean', 'model', 'versus', 'versus.', 'with', 'from',
  'this', 'that', 'these', 'those', 'what', 'why', 'how', 'when', 'where',
  'have', 'has', 'had', 'been', 'being', 'will', 'would', 'could', 'should',
  'come', 'know', 'think', 'feel', 'look', 'looks', 'sure', 'true', 'false'
]);

const WORD_NUMBERS = {
  first: 1, '1st': 1, one: 1, '1': 1,
  second: 2, '2nd': 2, two: 2, '2': 2,
  third: 3, '3rd': 3, three: 3, '3': 3,
  fourth: 4, '4th': 4, four: 4, '4': 4,
  fifth: 5, '5th': 5, five: 5, '5': 5,
  sixth: 6, '6th': 6, six: 6, '6': 6,
  seventh: 7, '7th': 7, seven: 7, '7': 7,
  eighth: 8, '8th': 8, eight: 8, '8': 8
};

function isPlaceholderToken(token) {
  if (!token || typeof token !== 'string') return false;
  const clean = token.trim();
  if (!clean) return false;
  return /^(?:tbd|tba|unknown|open|sub|substitute|spot|\?+|_+)$/i.test(clean);
}

function isTimeOnlyLine(line) {
  if (!line || typeof line !== 'string') return false;
  const clean = line.trim();
  return /^(?:at\s+|@\s*)?\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b\.?$/i.test(clean);
}

function extractOpenSpotHint(text) {
  if (!text || typeof text !== 'string') return { cleaned: text, neededSpots: 0 };
  const openSpotRe = /(?:[-:,/(]|\s)\s*\(?(?:need(?:ing)?\s+(?:(\d+|one)|(?:a\s+)?(?:4th|fourth|partner|player|sub|one)(?:\s+more)?)|looking\s+for\s+(?:(\d+|one)|(?:a\s+)?(?:4th|fourth|partner|player|sub|one))|(\d+|one)\s+spots?\s+(?:open|left)|open\s+spot|\+\s*1)\)?\s*$/i;
  const match = text.match(openSpotRe);
  if (!match) return { cleaned: text, neededSpots: 0 };

  const numStr = (match[1] || match[2] || match[3] || '1').toLowerCase();
  const rawCount = numStr === 'one' ? 1 : (parseInt(numStr, 10) || 1);
  const neededSpots = Math.max(1, Math.min(2, rawCount));
  const cleaned = text.slice(0, match.index).replace(/[-:,/\s]+$/, '').trim();
  return { cleaned, neededSpots };
}

function extractSetNumber(line) {
  if (!line || typeof line !== 'string') return null;
  const clean = line.trim();

  // 1. "Second Set -", "2nd set", "1st round", "First rotation"
  const prefixMatch = clean.match(/^(first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|4th|5th|6th|7th|8th|\d+)\s+(?:set|round|rotation)[.:\-\u2013\u2014\s]*$/i);
  if (prefixMatch) {
    const raw = prefixMatch[1].toLowerCase();
    return WORD_NUMBERS[raw] || parseInt(raw, 10) || null;
  }

  // 2. "Set 2 -", "Set: 2", "Set #2", "Set two", "Set 2nd", "Round 2", "Rotation 3"
  const postfixMatch = clean.match(/^(?:set|round|rotation)\s*(?:#|no\.?|num\.?)?\s*(first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|4th|5th|6th|7th|8th|one|two|three|four|five|six|seven|eight|\d+)[.:\-\u2013\u2014\s]*$/i);
  if (postfixMatch) {
    const raw = postfixMatch[1].toLowerCase();
    return WORD_NUMBERS[raw] || parseInt(raw, 10) || null;
  }

  return null;
}

function isValidPlayerNameToken(token, roster = new Map()) {
  if (!token || typeof token !== 'string') return false;
  const clean = token.trim();
  if (isPlaceholderToken(clean)) return true;
  if (clean.length < 2) return false;
  const lower = clean.toLowerCase();
  if (STOP_WORDS.has(lower)) return false;
  if (/^\d+$/.test(clean)) return false;
  if (/^(?:am|pm)$/i.test(clean)) return false;
  // If player is explicitly known in the chat roster, accept immediately
  if (roster.has(lower) || roster.has(clean)) return true;
  // Valid name token: letters, hyphens, periods, or apostrophes
  return /^[A-Za-z\s'.-]+$/.test(clean);
}

/**
 * Splits raw message text into individual match/court segments.
 * Handles both multiline text and single-line messages where multiple court assignments are chained,
 * e.g. "Court 6 - Mike - Sara vs John - Alex Court 1 - Bob - David vs Alice - Eve"
 */
function segmentLineupText(text) {
  if (!text || typeof text !== 'string') return [];

  // First normalize Unicode dashes to standard ASCII dash
  const normalized = text.replace(/[\u2013\u2014]/g, '-');
  const rawLines = normalized.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  // Merge multiline "Alice & Bob\nvs\nCharlie & Dave" or "Alice & Bob vs\nCharlie & Dave"
  const mergedLines = [];
  for (let i = 0; i < rawLines.length; i++) {
    const cur = rawLines[i];
    if (
      mergedLines.length > 0 &&
      extractSetNumber(cur) === null &&
      extractSetNumber(mergedLines[mergedLines.length - 1]) === null
    ) {
      const prev = mergedLines[mergedLines.length - 1];
      if (/\b(?:vs\.?|v\.?|versus)\s*$/i.test(prev) || /^(?:vs\.?|v\.?|versus)\b/i.test(cur)) {
        mergedLines[mergedLines.length - 1] = `${prev} ${cur}`;
        continue;
      }
    }
    mergedLines.push(cur);
  }

  const segments = [];
  const courtSplitRegex = /(?=(?:\b(?:court|ct|match)\s*\d+\b|\b[cm]\s*\d+\b))/i;

  for (const line of mergedLines) {
    const setNum = extractSetNumber(line);
    if (setNum !== null) {
      segments.push({ isSetHeader: true, set: setNum, text: line });
      continue;
    }

    // Check if line contains multiple "Court X" phrases
    const parts = line.split(courtSplitRegex).map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      segments.push({ isSetHeader: false, set: null, text: part });
    }
  }

  return segments;
}

/**
 * Greedily splits a space-separated phrase into known roster player names (supporting multi-word names)
 * or explicit placeholder tokens. Returns null if not every word can be matched cleanly.
 */
function splitByKnownRosterWords(phrase, roster) {
  if (!phrase || !roster || roster.size === 0) return null;
  const words = phrase.split(/\s+/).map((w) => w.trim()).filter(Boolean);
  if (words.length < 2) return null;

  const matched = [];
  let idx = 0;
  while (idx < words.length) {
    let found = null;
    const maxWindow = Math.min(words.length, idx + 4);
    for (let end = maxWindow; end > idx; end--) {
      const candidate = words.slice(idx, end).join(' ');
      const lower = candidate.toLowerCase();
      if (roster.has(lower) || roster.has(candidate)) {
        found = roster.get(lower) || roster.get(candidate) || candidate;
        idx = end;
        break;
      }
      if (end === idx + 1 && isPlaceholderToken(candidate)) {
        found = candidate;
        idx = end;
        break;
      }
    }
    if (!found) return null;
    matched.push(found);
  }

  return (matched.length >= 2 && matched.length <= 4) ? matched : null;
}

/**
 * Parses user message text to determine if it is a manual match lineup.
 * Returns { type: 'singles'|'doubles', time: string|null, players: string[], hasExplicitPlaceholders: boolean, hasExplicitCourtNumbers: boolean, sets: Array<{ set: number, courts: Array<{ court: number, teamA: string[], teamB: string[] }> }> } or null.
 */
function parseLineup(text, knownPlayersList = []) {
  if (!text || typeof text !== 'string') return null;

  const roster = new Map();
  const playerList = (knownPlayersList instanceof Map)
    ? [...knownPlayersList.values()]
    : (Array.isArray(knownPlayersList) ? knownPlayersList : []);
  for (const p of playerList) {
    if (p && typeof p === 'string') {
      roster.set(p.toLowerCase(), p);
      const firstName = p.split(/\s+/)[0];
      if (firstName && firstName.length >= 2) {
        roster.set(firstName.toLowerCase(), p);
      }
    }
  }

  const segments = segmentLineupText(text);
  if (segments.length === 0) return null;

  const sets = [];
  let currentSetNumber = 1;
  let currentCourts = [];
  let courtCounter = 1;
  let pendingCourt = null;
  let hasExplicitPlaceholders = false;
  let hasExplicitCourtNumbers = false;

  for (const seg of segments) {
    if (seg.isSetHeader) {
      pendingCourt = null;
      if (currentCourts.length > 0) {
        sets.push({ set: currentSetNumber, courts: currentCourts.map(({ courtKey, ...rest }) => rest) });
        currentCourts = [];
      }
      currentSetNumber = seg.set;
      courtCounter = 1;
      continue;
    }

    const line = seg.text;
    if (isTimeOnlyLine(line)) {
      continue;
    }

    const vsMatch = line.match(/\b(?:vs\.?|v\.?|versus)\b/i);

    // Check for explicit court prefix on sideA (e.g. "Court 1:", "Ct 2 -", "C1:", "Match 1:")
    const courtPrefixRegex = /^(?:court|ct|match)\s*(\d+)\s*[:\-–—\s]*|^([cm])\s*(\d+)\s*[:\-–—\s]*/i;
    let explicitCourtNum = null;
    let cpMatch = null;
    let teamA = [];
    let teamB = [];
    let courtHadPlaceholder = false;

    const resolveSide = (raw) => {
      // Split on &, +, and, /, comma, or dash (-) with surrounding spaces or between words
      let tokens = raw.split(/\s*(?:&|\+|\band\b|\/|,|\s+-\s*|\s*-\s+)\s*/i).map((n) => n.trim()).filter(Boolean);
      if (tokens.length === 1 && tokens[0].includes('-') && !roster.has(tokens[0].toLowerCase())) {
        // Handle "Alice-Bob" without spaces
        const sub = tokens[0].split(/\s*-\s*/).map((n) => n.trim()).filter(Boolean);
        if (sub.length >= 2) tokens = sub;
      }
      if (tokens.length === 1 && !roster.has(tokens[0].toLowerCase())) {
        const rosterSplit = splitByKnownRosterWords(tokens[0], roster);
        if (rosterSplit) {
          tokens = rosterSplit;
        }
      }
      return tokens.map((n) => {
        if (isPlaceholderToken(n)) {
          courtHadPlaceholder = true;
          return 'TBD';
        }
        const key = n.toLowerCase();
        return roster.get(key) || n;
      });
    };

    if (vsMatch) {
      const vsIndex = vsMatch.index;
      let sideA = line.slice(0, vsIndex).trim();
      let sideB = line.slice(vsIndex + vsMatch[0].length).trim();

      cpMatch = sideA.match(courtPrefixRegex);
      if (cpMatch) {
        explicitCourtNum = cpMatch[1] || cpMatch[3];
        sideA = sideA.slice(cpMatch[0].length).trim();
      } else {
        const leadingNumMatch = sideA.match(/^(\d+)[.:\-)]\s*/);
        if (leadingNumMatch) {
          explicitCourtNum = leadingNumMatch[1];
          sideA = sideA.slice(leadingNumMatch[0].length).replace(/^-\s*/, '').trim();
        }
      }

      if (!explicitCourtNum && pendingCourt) {
        explicitCourtNum = pendingCourt.courtNum;
        cpMatch = pendingCourt.cpMatch;
      }
      pendingCourt = null;

      sideA = sideA.replace(/^(?:at\s+|@\s*)?\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\s*[:\-–—\s]*/i, '').trim();

      const cpMatchB = sideB.match(courtPrefixRegex);
      if (cpMatchB) {
        sideB = sideB.slice(cpMatchB[0].length).replace(/^-\s*/, '').trim();
      }

      const trailingCourtMatch = sideB.match(/(?:[-:,/(]|\s)\s*(?:(?:court|ct|match)\s*(\d+)|[cm]\s*(\d+))\b.*$/i);
      if (trailingCourtMatch) {
        if (!explicitCourtNum) {
          explicitCourtNum = trailingCourtMatch[1] || trailingCourtMatch[2] || null;
        }
        sideB = sideB.slice(0, trailingCourtMatch.index).trim();
      } else {
        sideB = sideB.replace(/(?:[-:,/(]|\s)\s*(?:at\s+|@\s*)?\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b.*$/i, "").trim();
      }

      const spotHintB = extractOpenSpotHint(sideB);
      sideB = spotHintB.cleaned;

      teamA = resolveSide(sideA);
      teamB = resolveSide(sideB);

      if (spotHintB.neededSpots > 0) {
        courtHadPlaceholder = true;
        for (let k = 0; k < spotHintB.neededSpots; k++) {
          if (teamB.length < 2 && teamB.length <= teamA.length) {
            teamB.push('TBD');
          } else if (teamA.length < 2) {
            teamA.push('TBD');
          }
        }
      }
    } else {
      let rest = line;
      cpMatch = rest.match(courtPrefixRegex);
      if (cpMatch) {
        explicitCourtNum = cpMatch[1] || cpMatch[3];
        rest = rest.slice(cpMatch[0].length).trim();
      } else {
        const leadingNumMatch = rest.match(/^(\d+)[.:\-)]\s*/);
        if (leadingNumMatch) {
          explicitCourtNum = leadingNumMatch[1];
          rest = rest.slice(leadingNumMatch[0].length).replace(/^-\s*/, '').trim();
        }
      }

      // Check for standalone court header line (e.g. "Court 2" or "Court 2 - 7pm" above the players line)
      const restWithoutTrailingTime = rest.replace(/^(?:at\s+|@\s*)?\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b.*$/i, '').trim();
      if (cpMatch && explicitCourtNum && !restWithoutTrailingTime) {
        pendingCourt = { courtNum: explicitCourtNum, cpMatch };
        continue;
      }

      if (!explicitCourtNum && pendingCourt) {
        explicitCourtNum = pendingCourt.courtNum;
        cpMatch = pendingCourt.cpMatch;
      }
      pendingCourt = null;

      rest = rest.replace(/^(?:at\s+|@\s*)?\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\s*[:\-–—\s]*/i, '').trim();

      const trailingCourtMatch = rest.match(/(?:[-:,/(]|\s)\s*(?:(?:court|ct|match)\s*(\d+)|[cm]\s*(\d+))\b.*$/i);
      if (trailingCourtMatch) {
        if (!explicitCourtNum) {
          explicitCourtNum = trailingCourtMatch[1] || trailingCourtMatch[2] || null;
        }
        rest = rest.slice(0, trailingCourtMatch.index).trim();
      } else {
        rest = rest.replace(/(?:[-:,/(]|\s)\s*(?:at\s+|@\s*)?\b\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm)\b.*$/i, "").trim();
      }

      const spotHint = extractOpenSpotHint(rest);
      rest = spotHint.cleaned;

      if (!explicitCourtNum && sets.length === 0 && !cpMatch) {
        continue;
      }

      const allTokens = resolveSide(rest);
      if (spotHint.neededSpots > 0) {
        courtHadPlaceholder = true;
        for (let k = 0; k < spotHint.neededSpots && allTokens.length < 4; k++) {
          allTokens.push('TBD');
        }
      }

      if (allTokens.length < 2 || allTokens.length > 4) continue;

      if (allTokens.length === 4) {
        teamA = [allTokens[0], allTokens[1]];
        teamB = [allTokens[2], allTokens[3]];
      } else if (allTokens.length === 3) {
        teamA = [allTokens[0], allTokens[1]];
        teamB = [allTokens[2]];
      } else if (allTokens.length === 2) {
        teamA = [allTokens[0]];
        teamB = [allTokens[1]];
      }
    }

    if (teamA.length === 0 || teamB.length === 0) continue;
    if (teamA.length > 2 || teamB.length > 2) continue;
    if (teamA.length + teamB.length < 2 || teamA.length + teamB.length > 4) continue;

    // Validate that all tokens on both sides look like valid player names (or placeholders)
    const allValidA = teamA.every((p) => isValidPlayerNameToken(p, roster));
    const allValidB = teamB.every((p) => isValidPlayerNameToken(p, roster));
    if (!allValidA || !allValidB) continue;

    // Ensure at least one real (non-placeholder) player is present on the court
    const realOnCourt = [...teamA, ...teamB].filter((p) => !isPlaceholderToken(p));
    if (realOnCourt.length === 0) continue;

    // If no explicit court or set header, require ALL non-placeholder players to be recognized in the roster
    if (!explicitCourtNum && sets.length === 0 && !cpMatch) {
      const allKnownPlayers = realOnCourt.every((p) =>
        roster.has(p.toLowerCase()) || roster.has(p)
      );
      if (!allKnownPlayers) {
        continue;
      }
    }

    if (courtHadPlaceholder) {
      hasExplicitPlaceholders = true;
    }
    if (explicitCourtNum) {
      hasExplicitCourtNumbers = true;
    }

    const isMPrefix = Boolean(cpMatch && /^m/i.test(cpMatch[0].trim()));
    const courtKey = cpMatch ? (isMPrefix ? `m_${explicitCourtNum}` : `c_${explicitCourtNum}`) : (explicitCourtNum ? `c_${explicitCourtNum}` : `auto_${courtCounter}`);
    const courtNum = explicitCourtNum ? parseInt(explicitCourtNum, 10) : courtCounter++;

    // If this court already exists in currentCourts, roll over to the next set
    if (explicitCourtNum && currentCourts.some((c) => c.courtKey === courtKey)) {
      sets.push({ set: currentSetNumber, courts: currentCourts.map(({ courtKey, ...rest }) => rest) });
      currentCourts = [];
      currentSetNumber = sets.length + 1;
      courtCounter = 1;
    }

    currentCourts.push({
      court: courtNum,
      courtKey,
      teamA,
      teamB
    });
  }

  if (currentCourts.length > 0) {
    sets.push({ set: currentSetNumber, courts: currentCourts.map(({ courtKey, ...rest }) => rest) });
  }

  if (sets.length === 0) return null;

  const realPlayers = new Set();
  let isSingles = true;

  for (const s of sets) {
    for (const c of s.courts) {
      if (c.teamA.length > 1 || c.teamB.length > 1) isSingles = false;
      c.teamA.forEach((p) => { if (!isPlaceholderToken(p)) realPlayers.add(p); });
      c.teamB.forEach((p) => { if (!isPlaceholderToken(p)) realPlayers.add(p); });
    }
  }

  if (realPlayers.size < (hasExplicitPlaceholders ? 1 : 2)) return null;

  const timeMatch = text.match(/\b(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm))\b/i) || text.match(/\b(\d{1,2}[:.]\d{2})\b/);
  const time = timeMatch ? timeMatch[1].trim() : null;

  return {
    type: (isSingles && realPlayers.size <= 2) ? 'singles' : 'doubles',
    time,
    players: [...realPlayers],
    hasExplicitPlaceholders,
    hasExplicitCourtNumbers,
    sets
  };
}

module.exports = {
  parseLineup,
  extractSetNumber,
  isPlaceholderToken
};
