/**
 * Player Identity, Aliases, Full Names, Availability & Activity
 */

const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const stats = require('../../stats');
const ratings = require('../../ratings');
const namesStore = require('../../names');
const groupsConfig = require('../../groupsConfig');
const { isUserAdmin, getAdminGroupsForUser, getGroupMetadataCache } = require('../groupCommands');
const playerActivity = require('../../playerActivity');

function nameFor(jid) {
  if (!jid || jid === 'me') return 'Me';
  const clean = String(jid).replace(/^@+/, '').trim();
  const norm = jidNormalizedUser(clean) || clean;
  const registeredName = namesStore.getName(norm) || namesStore.getName(clean) || namesStore.getName(jid);
  if (registeredName) return registeredName;
  const pn = namesStore.getPnByLid(norm) || namesStore.getPnByLid(clean);
  const digits = (pn || norm || clean).split('@')[0].replace(/\D/g, '');
  if (digits.length >= 4) return `Player (${digits.slice(-4)})`;
  return digits ? `Player (${digits})` : 'Player';
}

function capitalize(str) {
  if (!str || typeof str !== 'string') return '';
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

function isLikelyJidOrMention(str) {
  const s = String(str || '').trim();
  return /^@?\d{6,}$/.test(s) || s.includes('@lid') || s.includes('@s.whatsapp.net');
}

function formatAmbiguousMatchesWarning(query, matches, actionHint = '') {
  const labels = matches.map((m) => {
    const display = m.entry?.fullName && m.entry.fullName !== m.entry.name
      ? `${m.entry.fullName} (display: ${m.entry.name})`
      : (m.entry?.name || m.id);
    const pnDigits = (m.entry?.pn || '').split('@')[0].replace(/\D/g, '');
    const last4 = pnDigits.length >= 4 ? ` [...${pnDigits.slice(-4)}]` : '';
    return `• ${display}${last4}`;
  });
  const suffix = actionHint ? `\n${actionHint}` : '';
  return `⚠️ Multiple players in this group match "${query}":\n${labels.join('\n')}\nPlease specify their full name or @mention.${suffix}`;
}

/**
 * Checks if a user has permission to set/add an alias (or profile field) for a given target player.
 */
async function canUserManagePlayerAlias(sock, chatId, senderJid, senderName, targetPlayer) {
  if (!targetPlayer) return false;
  const tKey = ratings.keyFor(targetPlayer);
  if (['me', 'myself', 'my', 'i'].includes(tKey)) return true;

  if (senderName && ratings.keyFor(senderName) === tKey) return true;

  if (senderJid) {
    const senderCanonical = nameFor(senderJid);
    if (senderCanonical && ratings.keyFor(senderCanonical) === tKey) return true;

    const match = namesStore.findIdByNameOrAlias(targetPlayer, chatId);
    if (match) {
      const normSender = jidNormalizedUser(senderJid);
      const pn = namesStore.getPnByLid(normSender) || (normSender?.endsWith('@s.whatsapp.net') ? normSender : null);
      const lid = namesStore.resolveCanonicalId(normSender) || (normSender?.endsWith('@lid') ? normSender : null);

      if (match.id === normSender || match.id === pn || match.id === lid) return true;
      if ((!lid || !match.id.endsWith('@lid')) && match.entry?.name && ratings.keyFor(match.entry.name) === ratings.keyFor(senderName)) {
        return true;
      }
    }
  }

  return await isUserAdmin(sock, chatId, senderJid);
}

function knownPlayers(chatId, activePolls = new Map()) {
  const byKey = new Map();
  const add = (name, canonicalName = null) => {
    const key = ratings.keyFor(name);
    const resolved = canonicalName ? String(canonicalName).trim() : String(name).trim();
    if (key && !byKey.has(key)) byKey.set(key, resolved);
  };

  const registeredEntries = namesStore.getAllEntries(chatId);
  // Register in the same priority order as findAllIdsByNameOrAlias:
  // group alias -> global alias -> full name -> last name -> first name -> display name
  for (const entry of registeredEntries) {
    for (const alias of entry.groupAliases || []) add(alias, entry.name);
  }
  for (const entry of registeredEntries) {
    for (const alias of entry.globalAliases || []) add(alias, entry.name);
  }
  for (const entry of registeredEntries) {
    if (entry.fullName) add(entry.fullName, entry.name);
  }
  const splitName = typeof namesStore.extractFirstAndLastName === 'function'
    ? namesStore.extractFirstAndLastName
    : () => [];
  for (const entry of registeredEntries) {
    const [, last] = splitName(entry.fullName || entry.name);
    if (last) add(last, entry.name);
  }
  for (const entry of registeredEntries) {
    const [first] = splitName(entry.fullName || entry.name);
    if (first) add(first, entry.name);
  }
  for (const entry of registeredEntries) {
    if (entry.name) add(entry.name, entry.name);
    for (const alias of entry.aliases || []) add(alias, entry.name);
  }
  const hasGroupScope = Boolean(chatId && typeof chatId === 'string' && chatId.endsWith('@g.us'));
  const hasRoster = hasGroupScope && typeof namesStore.hasGroupRoster === 'function'
    ? namesStore.hasGroupRoster(chatId)
    : false;
  for (const p of ratings.getAllRatings(hasGroupScope ? chatId : null)) {
    if (hasRoster && p.id && !(p.id.endsWith('@lid') || p.id.endsWith('@s.whatsapp.net')) && !(typeof namesStore.getEntry === 'function' && namesStore.getEntry(p.id))) {
      continue;
    }
    add(p.name, p.name);
  }
  for (const p of stats.getLeaderboard(hasGroupScope ? chatId : null)) add(p.name, p.name);
  for (const a of stats.getAvailability(chatId)) add(a.player, a.player);

  for (const [, pollState] of activePolls.entries()) {
    if (pollState.remoteJid === chatId) {
      if (pollState.creator?.name) add(pollState.creator.name);
      for (const name of pollState.lastPlayers || []) add(name);
      if (pollState.voteBuffer && pollState.voteBuffer instanceof Map) {
        for (const voterJid of pollState.voteBuffer.keys()) add(nameFor(voterJid));
      }
    }
  }

  return byKey;
}

// --- Full Name Handlers ---

function resolveMentionedTargetJid(targetPlayer, mentionedJids = []) {
  const cleanTarget = cleanMapInputStr(targetPlayer);
  if (!cleanTarget || !Array.isArray(mentionedJids) || mentionedJids.length === 0) return null;
  if (/^@\d{6,}$/.test(cleanTarget)) {
    const digits = cleanTarget.slice(1);
    const matchedMention = mentionedJids.find((j) => {
      const norm = jidNormalizedUser(j) || String(j);
      const jDigits = norm.split('@')[0].replace(/\D/g, '');
      if (jDigits === digits) return true;
      const pn = namesStore.getPnByLid(norm);
      return Boolean(pn && pn.split('@')[0].replace(/\D/g, '') === digits);
    });
    if (matchedMention) return jidNormalizedUser(matchedMention) || matchedMention;
  }
  if (cleanTarget.startsWith('@') && mentionedJids.length === 1) {
    return jidNormalizedUser(mentionedJids[0]) || mentionedJids[0];
  }
  return null;
}

async function handleSetFullName(sock, chatId, senderJid, senderName, playerName, fullName, { isSelf = false, mentionedJids = [] } = {}) {
  const cleanFull = cleanMapInputStr(fullName);
  if (!cleanFull) return 'Please provide a valid full name.';

  const effectiveSelf = Boolean(isSelf) || (playerName ? ['me', 'myself', 'my', 'i'].includes(ratings.keyFor(playerName)) : false);
  const rawTargetPlayer = stripSurroundingQuotes(playerName || '') || senderName || (senderJid ? nameFor(senderJid) : 'me');
  const mentionedTargetJid = !effectiveSelf ? resolveMentionedTargetJid(rawTargetPlayer, mentionedJids) : null;
  const lookupTarget = mentionedTargetJid || rawTargetPlayer;

  const canManage = await canUserManagePlayerAlias(sock, chatId, senderJid, senderName, effectiveSelf ? 'me' : lookupTarget);
  if (!canManage) {
    return '⚠️ Only group admins can update the full name for other players. You can set your own full name.';
  }

  let targetId = null;
  if (effectiveSelf && senderJid) {
    const jidMatch = namesStore.findIdByNameOrAlias(senderJid, chatId);
    targetId = jidMatch ? jidMatch.id : namesStore.resolveCanonicalId(jidNormalizedUser(senderJid));
  } else {
    if (!effectiveSelf && !isLikelyJidOrMention(lookupTarget)) {
      const primaryMatch = namesStore.findIdByNameOrAlias(lookupTarget, chatId);
      if (primaryMatch && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
        const allMatches = namesStore.findAllIdsByNameOrAlias(lookupTarget, chatId);
        if (allMatches.length > 1 && allMatches.some((m) => m.id === primaryMatch.id)) {
          return formatAmbiguousMatchesWarning(
            rawTargetPlayer,
            allMatches,
            `Example: !setfullname <Full Name> = ${cleanFull}`
          );
        }
      }
    }
    const match = namesStore.findIdByNameOrAlias(lookupTarget, chatId);
    if (match) {
      targetId = match.id;
    } else if (senderJid && effectiveSelf) {
      targetId = namesStore.resolveCanonicalId(jidNormalizedUser(senderJid));
    } else if (isLikelyJidOrMention(lookupTarget)) {
      const noAt = String(lookupTarget).replace(/^@+/, '').trim();
      targetId = namesStore.resolveCanonicalId(jidNormalizedUser(noAt) || noAt);
    } else {
      const groupScopeNote = chatId && chatId.endsWith('@g.us') ? ' in this group' : '';
      return `⚠️ No registered player matching "${rawTargetPlayer}" was found${groupScopeNote}. Run \`!resolvename ${rawTargetPlayer}\` to check how they are registered, \`!syncmembers\` to sync group members, or \`!setfullname @mention = ${cleanFull}\`.`;
    }
  }

  const updatedEntry = namesStore.setFullName(targetId, cleanFull);
  const resolvedDisplayName = updatedEntry?.name || rawTargetPlayer;

  const targetJidForRating = (targetId && String(targetId).includes('@'))
    ? targetId
    : (effectiveSelf ? senderJid : null);
  const trResult = await ratings.updateRatingFromFullName(targetId, cleanFull, { jid: targetJidForRating, sock, chatId });
  let ratingNote = '';
  if (trResult) {
    const assocNote = formatRatingAssociationNote(trResult.ratingAssociation);
    const resolvedProv = trResult.ratingProvider || ratings.inferProviderFromUrl(trResult.tennisRecordUrl) || (typeof ratings.getRatingProviderForPlayer === 'function' ? ratings.getRatingProviderForPlayer(targetId, chatId) : 'thetennisdesk');
    const providerLabel = typeof ratings.getProviderDisplayName === 'function' ? ratings.getProviderDisplayName(resolvedProv) : 'TennisRecord';
    if (trResult.skipped) {
      ratingNote = `${assocNote} (TennisRecord lookup skipped — disabled for this group.)`;
    } else if (trResult.preservedExistingRating) {
      const locStr = trResult.tennisRecordLocation ? ` (${trResult.tennisRecordLocation})` : '';
      const urlStr = trResult.tennisRecordUrl ? ` -> ${trResult.tennisRecordUrl}` : '';
      const baseAssoc = assocNote ? assocNote.replace(/\.$/, '') : ` Associated existing rating entry (${ratings.formatRating(trResult.rating)})`;
      ratingNote = `${baseAssoc}${locStr}${urlStr}.`;
    } else if (trResult.transient) {
      ratingNote = `${assocNote} ⚠️ Could not reach ${providerLabel} right now (${trResult.failureReason || 'temporary error'}). Kept rating at ${ratings.formatRating(trResult.rating)} (will retry automatically later).`;
    } else if (trResult.tennisRecord === false) {
      if (trResult.keptMigratedRating) {
        ratingNote = `${assocNote} ⚠️ ${providerLabel} profile not found or ambiguous in San Jose/nearby area; kept rating at ${ratings.formatRating(trResult.rating)}. Superadmin alerted.`;
      } else {
        const fallbackRating = typeof trResult.rating === 'number'
          ? trResult.rating
          : (typeof ratings.getDefaultRating === 'function' ? ratings.getDefaultRating(targetId, chatId) : ratings.INITIAL_RATING);
        ratingNote = `${assocNote} ⚠️ ${providerLabel} profile not found or ambiguous in San Jose/nearby area. Rating set to default ${ratings.formatRating(fallbackRating)}. Superadmin alerted.`;
      }
    } else {
      const locStr = trResult.tennisRecordLocation ? ` (${trResult.tennisRecordLocation})` : '';
      const urlStr = trResult.tennisRecordUrl ? ` -> ${trResult.tennisRecordUrl}` : '';
      if (trResult.keptMigratedRating) {
        ratingNote = ` Associated existing rating entry (${ratings.formatRating(trResult.rating)})${locStr}${urlStr}.`;
      } else if (trResult.snappedToTennisRecord) {
        ratingNote = ` Associated existing rating entry and updated to ${providerLabel} rating ${ratings.formatRating(trResult.rating)}${locStr}${urlStr}.`;
      } else {
        ratingNote = `${assocNote} Initial rating from ${providerLabel} set to ${ratings.formatRating(trResult.rating)}${locStr}${urlStr}.`;
      }
    }
  }

  return `✅ Updated full name for "${resolvedDisplayName}" to "${cleanFull}".${ratingNote}`;
}

function formatRatingAssociationNote(assoc) {
  if (!assoc) return '';
  if (assoc.migrated || assoc.adopted) {
    if (assoc.replacedExisting) {
      return ` Associated "${assoc.fromKey}" rating entry (${ratings.formatRating(assoc.rating)}).`;
    }
    return ` Associated existing rating entry (${ratings.formatRating(assoc.rating)}).`;
  }
  if (assoc.cleanedDuplicateKey) {
    return ` Merged duplicate "${assoc.cleanedDuplicateKey}" rating entry (kept ${ratings.formatRating(assoc.rating)}).`;
  }
  return '';
}

function parseFullNameCommand(text, defaultSenderName = null) {
  const raw = cleanMapInputStr(String(text || '').replace(/^!(?:setfullname|fullname)\s*/i, ''));
  if (!raw) return null;

  const symbolDelimMatch = raw.match(/^(.+?)\s*(?:=|->|:)\s*(.+)$/);
  if (symbolDelimMatch) {
    return {
      name: stripSurroundingQuotes(symbolDelimMatch[1]),
      fullName: stripSurroundingQuotes(symbolDelimMatch[2])
    };
  }

  if (/\bfor\b/i.test(raw)) {
    const forMatch = raw.match(/^(.+?)\s+\bfor\b\s+(.+)$/i);
    if (forMatch) {
      return {
        name: stripSurroundingQuotes(forMatch[2]),
        fullName: stripSurroundingQuotes(forMatch[1])
      };
    }
  }

  const delimMatch = raw.match(/^(.+?)\s+(?:as|to)\s+(.+)$/i);
  if (delimMatch) {
    return {
      name: stripSurroundingQuotes(delimMatch[1]),
      fullName: stripSurroundingQuotes(delimMatch[2])
    };
  }

  return { name: defaultSenderName || 'me', fullName: stripSurroundingQuotes(raw) };
}

const INVISIBLE_MAP_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function cleanMapInputStr(str) {
  return String(str || '')
    .replace(INVISIBLE_MAP_CHARS_RE, '')
    .replace(/[\u00A0\u202F\u2000-\u200A]/g, ' ')
    .trim();
}

function stripSurroundingQuotes(str) {
  const s = cleanMapInputStr(str);
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function normalizePhoneNumber(raw) {
  const s = cleanMapInputStr(raw)
    .replace(/^tel:\s*/i, '')
    .replace(/@(?:s\.whatsapp\.net|c\.us)\s*$/i, '')
    .trim();
  if (!s) return null;
  if (!/^\+?[\d\s().-]+$/.test(s)) return null;

  const hasPlus = s.startsWith('+');
  const hasDoubleZero = !hasPlus && s.startsWith('00');
  const digits = s.replace(/\D/g, '');
  if (!digits) return null;

  let e164Digits = null;
  if (hasPlus) {
    e164Digits = digits;
  } else if (hasDoubleZero && digits.length >= 9) {
    e164Digits = digits.slice(2);
  } else if (digits.length === 10) {
    // Default bare 10-digit numbers to US/NANP (+1)
    e164Digits = `1${digits}`;
  } else if (digits.length >= 11 && digits.length <= 15) {
    e164Digits = digits;
  } else {
    return null;
  }

  if (e164Digits.length < 7 || e164Digits.length > 15) return null;
  return {
    e164: `+${e164Digits}`,
    pnJid: `${e164Digits}@s.whatsapp.net`,
    digits: e164Digits
  };
}

function isValidMappedName(rawName) {
  const n = stripSurroundingQuotes(rawName);
  if (!n) return false;
  if (/^[\d\s+().-]+$/.test(n)) return false;
  if (ratings.isPlaceholder(n)) return false;
  if (namesStore.isTenbot(n)) return false;
  return true;
}

function parseMapLidLine(rawLine) {
  const line = cleanMapInputStr(rawLine).replace(/^[•*]\s+/, '').trim();
  if (!line) return null;

  const strictDelimMatch = line.match(/^(.+?)\s*(?:=|->|\||\t|:)\s*(.+)$/);
  if (strictDelimMatch) {
    const left = strictDelimMatch[1].trim();
    const right = strictDelimMatch[2].trim();
    const rightPhone = normalizePhoneNumber(right);
    if (rightPhone) {
      if (isValidMappedName(left)) {
        return { name: stripSurroundingQuotes(left), ...rightPhone };
      }
      return { error: `Invalid player name "${stripSurroundingQuotes(left)}" in "${cleanMapInputStr(rawLine)}".` };
    }
    const leftPhone = normalizePhoneNumber(left);
    if (leftPhone) {
      if (isValidMappedName(right)) {
        return { name: stripSurroundingQuotes(right), ...leftPhone };
      }
      return { error: `Invalid player name "${stripSurroundingQuotes(right)}" in "${cleanMapInputStr(rawLine)}".` };
    }
  }

  const lastCommaIdx = line.lastIndexOf(',');
  if (lastCommaIdx > 0) {
    const left = line.slice(0, lastCommaIdx).trim();
    const right = line.slice(lastCommaIdx + 1).trim();
    const rightPhone = normalizePhoneNumber(right);
    if (rightPhone) {
      if (isValidMappedName(left)) {
        return { name: stripSurroundingQuotes(left), ...rightPhone };
      }
      return { error: `Invalid player name "${stripSurroundingQuotes(left)}" in "${cleanMapInputStr(rawLine)}".` };
    }
    const firstCommaIdx = line.indexOf(',');
    const fLeft = line.slice(0, firstCommaIdx).trim();
    const fRight = line.slice(firstCommaIdx + 1).trim();
    const leftPhone = normalizePhoneNumber(fLeft);
    if (leftPhone) {
      if (isValidMappedName(fRight)) {
        return { name: stripSurroundingQuotes(fRight), ...leftPhone };
      }
      return { error: `Invalid player name "${stripSurroundingQuotes(fRight)}" in "${cleanMapInputStr(rawLine)}".` };
    }
  }

  const phoneTokenPattern = '(?:(?:\\+|00|\\(\\d{3}\\))\\s*\\d[\\d\\s().-]{5,}\\d|\\d{10,15}|\\d{3}[-.\\s]\\d{3}[-.\\s]\\d{4})';
  const trailingMatch = line.match(new RegExp(`^(.+?)\\s+(${phoneTokenPattern})\\s*$`));
  if (trailingMatch) {
    const phone = normalizePhoneNumber(trailingMatch[2]);
    if (phone && isValidMappedName(trailingMatch[1])) {
      return { name: stripSurroundingQuotes(trailingMatch[1]), ...phone };
    }
  }

  const leadingMatch = line.match(new RegExp(`^(${phoneTokenPattern})\\s+(.+?)\\s*$`));
  if (leadingMatch) {
    const phone = normalizePhoneNumber(leadingMatch[1]);
    if (phone && isValidMappedName(leadingMatch[2])) {
      return { name: stripSurroundingQuotes(leadingMatch[2]), ...phone };
    }
  }

  return { error: `Could not parse "${cleanMapInputStr(rawLine)}". Use "<Name> = <Phone>" (e.g. "John Doe = +14085551234").` };
}

function parseMapLidCommand(text) {
  const cleaned = cleanMapInputStr(text);
  const body = cleaned.replace(/^!(?:maplid|setlid|mapphone|linkphone)\b\s*/i, '').trim();
  if (!body) return null;

  const lines = body.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;

  const entries = [];
  const errors = [];
  for (const line of lines) {
    const parsed = parseMapLidLine(line);
    if (!parsed) continue;
    if (parsed.error) {
      errors.push(parsed.error);
    } else {
      entries.push(parsed);
    }
  }
  return { entries, errors };
}

async function resolvePhonesToLids(sock, uniquePhones, targetGroupId = null) {
  const byPn = new Map();

  const recordResult = (item) => {
    if (!item || !item.jid) return;
    const normPn = jidNormalizedUser(item.jid);
    const normLid = item.lid
      ? (String(item.lid).includes('@') ? jidNormalizedUser(item.lid) : `${String(item.lid).trim()}@lid`)
      : null;
    if (normPn) {
      byPn.set(normPn, {
        exists: item.exists !== false,
        pnJid: normPn,
        lid: normLid && normLid.endsWith('@lid') ? normLid : null
      });
    }
  };

  if (sock && typeof sock.onWhatsApp === 'function' && uniquePhones.length > 0) {
    try {
      const batchRes = await sock.onWhatsApp(...uniquePhones.map((p) => p.e164));
      if (Array.isArray(batchRes)) {
        for (const r of batchRes) recordResult(r);
      }
    } catch (err) {
      console.warn('[maplid] Batch sock.onWhatsApp lookup failed:', err.message);
    }

    if (uniquePhones.length > 1) {
      for (const p of uniquePhones) {
        if (!byPn.has(p.pnJid)) {
          try {
            const singleRes = await sock.onWhatsApp(p.e164);
            if (Array.isArray(singleRes) && singleRes.length > 0) {
              for (const r of singleRes) {
                recordResult(r);
                if (singleRes.length === 1 && !byPn.has(p.pnJid)) {
                  const normPn = jidNormalizedUser(r.jid) || p.pnJid;
                  const normLid = r.lid
                    ? (String(r.lid).includes('@') ? jidNormalizedUser(r.lid) : `${String(r.lid).trim()}@lid`)
                    : null;
                  byPn.set(p.pnJid, {
                    exists: r.exists !== false,
                    pnJid: normPn,
                    lid: normLid && normLid.endsWith('@lid') ? normLid : null
                  });
                }
              }
            }
          } catch (_) {}
        }
      }
    } else if (uniquePhones.length === 1 && !byPn.has(uniquePhones[0].pnJid) && byPn.size === 1) {
      const [onlyRes] = byPn.values();
      byPn.set(uniquePhones[0].pnJid, onlyRes);
    }
  }

  const metaCache = typeof getGroupMetadataCache === 'function' ? getGroupMetadataCache() : null;
  for (const p of uniquePhones) {
    const current = byPn.get(p.pnJid);
    if (current && current.lid) continue;
    if (current && current.exists === false) continue;

    const lookupPn = current?.pnJid || p.pnJid;
    let fallbackLid = namesStore.getLidByPn(lookupPn) || namesStore.getLidByPn(p.pnJid);
    if (!fallbackLid && metaCache) {
      const searchMetas = [];
      if (targetGroupId && metaCache.get(targetGroupId)) {
        searchMetas.push(metaCache.get(targetGroupId));
      }
      for (const [gId, gMeta] of metaCache.entries()) {
        if (gId !== targetGroupId) searchMetas.push(gMeta);
      }
      for (const gMeta of searchMetas) {
        if (!Array.isArray(gMeta?.participants)) continue;
        const found = gMeta.participants.find((part) => {
          const pJid = part?.jid ? jidNormalizedUser(part.jid) : null;
          const pId = part?.id ? jidNormalizedUser(part.id) : null;
          return pJid === lookupPn || pId === lookupPn || pJid === p.pnJid || pId === p.pnJid;
        });
        if (found?.lid) {
          fallbackLid = jidNormalizedUser(found.lid);
          break;
        }
      }
    }
    if (fallbackLid && fallbackLid.endsWith('@lid')) {
      byPn.set(p.pnJid, {
        exists: true,
        pnJid: lookupPn,
        lid: fallbackLid
      });
    }
  }

  return byPn;
}

function formatMapLidRatingNote(migration) {
  if (!migration) return '';
  if (migration.migrated) {
    if (migration.snappedToTennisRecord) {
      const locStr = migration.tennisRecordLocation ? ` (${migration.tennisRecordLocation})` : '';
      const providerLabel = typeof ratings.getProviderDisplayName === 'function'
        ? ratings.getProviderDisplayName(migration.ratingProvider || ratings.inferProviderFromUrl(migration.tennisRecordUrl) || 'tennisrecord')
        : 'TennisRecord';
      return ` Migrated existing rating entry to LID and updated to ${providerLabel} rating ${ratings.formatRating(migration.rating)}${locStr}.`;
    }
    return ` Migrated existing rating entry (${ratings.formatRating(migration.rating)}) to LID.`;
  }
  if (migration.cleanedDuplicateKey) {
    return ` Cleaned up duplicate "${migration.cleanedDuplicateKey}" rating entry (kept ${ratings.formatRating(migration.rating)}).`;
  }
  return '';
}

async function handleMapLid(sock, chatId, senderJid, commandText, context = {}) {
  const isSuper = groupsConfig.isSuperAdmin(senderJid);
  const callerAdminGroupIds = new Set();
  let isAdmin = isSuper;

  const targetGroupId = context?.targetGroupId && context.targetGroupId.endsWith('@g.us')
    ? context.targetGroupId
    : (chatId && chatId.endsWith('@g.us') ? chatId : null);

  if (!isSuper) {
    if (chatId && chatId.endsWith('@g.us')) {
      isAdmin = await isUserAdmin(sock, chatId, senderJid);
      if (isAdmin) callerAdminGroupIds.add(chatId);
    } else {
      const adminGroups = await getAdminGroupsForUser(sock, senderJid);
      for (const g of adminGroups) callerAdminGroupIds.add(g.id);
      if (targetGroupId) {
        isAdmin = callerAdminGroupIds.has(targetGroupId) || (await isUserAdmin(sock, targetGroupId, senderJid));
        if (isAdmin) callerAdminGroupIds.add(targetGroupId);
      } else {
        isAdmin = callerAdminGroupIds.size > 0;
      }
    }
  }

  if (!isAdmin) {
    return '⚠️ Only group admins or the bot superadmin can use !maplid.';
  }

  const parsed = parseMapLidCommand(commandText);
  if (!parsed || (parsed.entries.length === 0 && parsed.errors.length === 0)) {
    return (
      'Usage: `!maplid <Name> = <Phone>` (supports multi-line batches)\n' +
      'Examples:\n' +
      '• `!maplid John Doe = +14085551234`\n' +
      '• `!maplid John Doe (408) 555-1234`\n' +
      '• Multiple lines:\n' +
      '`!maplid`\n' +
      '`John Doe = +14085551234`\n' +
      '`Jane Smith = +14085559876`'
    );
  }

  const uniqueByPn = new Map();
  for (const e of parsed.entries) {
    if (!uniqueByPn.has(e.pnJid)) uniqueByPn.set(e.pnJid, e);
  }

  const resolvedMap = await resolvePhonesToLids(sock, [...uniqueByPn.values()], targetGroupId);
  const metaCache = typeof getGroupMetadataCache === 'function' ? getGroupMetadataCache() : null;
  const targetGroupMeta = targetGroupId && metaCache ? metaCache.get(targetGroupId) : null;

  const mapped = [];
  const failures = [...parsed.errors];

  for (const item of parsed.entries) {
    const res = resolvedMap.get(item.pnJid);
    if (!res || res.exists === false || !res.lid) {
      failures.push(`❌ Could not resolve a WhatsApp LID for "${item.name}" (${item.e164}). Verify the number and country code.`);
      continue;
    }

    const resolvedLid = res.lid;
    const resolvedPn = res.pnJid || item.pnJid;
    if (namesStore.isTenbot(resolvedLid) || namesStore.isTenbot(resolvedPn)) {
      failures.push(`❌ Refused to overwrite the bot's own identity (${item.e164}).`);
      continue;
    }

    if (!isSuper) {
      const playerGroups = typeof namesStore.getGroupsForPlayer === 'function'
        ? namesStore.getGroupsForPlayer(resolvedLid)
        : [];
      if (playerGroups.length > 0 && !playerGroups.some((g) => callerAdminGroupIds.has(g))) {
        failures.push(`❌ "${item.name}" (${resolvedLid}) belongs to another group you do not admin.`);
        continue;
      }
    }

    const prevEntry = typeof namesStore.getEntry === 'function' ? namesStore.getEntry(resolvedLid) : null;
    const prevName = prevEntry?.name || null;
    const prevFullName = prevEntry?.fullName || null;
    const shouldUpdateFullName =
      !prevFullName ||
      namesStore.keyFor(prevFullName) === 'player' ||
      (prevName && namesStore.keyFor(prevFullName) === namesStore.keyFor(prevName));

    namesStore.setMapping(resolvedLid, resolvedPn, item.name, shouldUpdateFullName ? item.name : null);

    if (targetGroupId && Array.isArray(targetGroupMeta?.participants)) {
      const inGroup = targetGroupMeta.participants.some((part) => {
        const pLid = part?.lid ? jidNormalizedUser(part.lid) : null;
        const pId = part?.id ? jidNormalizedUser(part.id) : null;
        const pJid = part?.jid ? jidNormalizedUser(part.jid) : null;
        return pLid === resolvedLid || pId === resolvedLid || pJid === resolvedPn || pId === resolvedPn;
      });
      if (inGroup && typeof namesStore.addGroupToEntry === 'function') {
        namesStore.addGroupToEntry(resolvedLid, targetGroupId);
      }
    }

    const ratingMigration = typeof ratings.migrateNamedRatingOnMapLid === 'function'
      ? await ratings.migrateNamedRatingOnMapLid(resolvedLid, item.name, {
          chatId: targetGroupId,
          fullName: shouldUpdateFullName ? item.name : prevFullName,
          prevName,
          sock
        })
      : null;

    mapped.push({
      name: item.name,
      e164: item.e164,
      lid: resolvedLid,
      prevName,
      ratingMigration
    });
  }

  if (mapped.length > 0 && typeof stats.migrateScoresToCanonicalIds === 'function') {
    stats.migrateScoresToCanonicalIds(targetGroupId || null);
  }

  if (mapped.length === 1 && failures.length === 0) {
    const m = mapped[0];
    const prevNote = m.prevName && m.prevName !== m.name ? ` (was "${m.prevName}")` : '';
    const ratingNote = formatMapLidRatingNote(m.ratingMigration);
    return `✅ Mapped *${m.name}* (${m.e164}) → \`${m.lid}\`${prevNote} and saved to names.json.${ratingNote}`;
  }

  const out = [];
  if (mapped.length > 0) {
    out.push(`✅ Mapped ${mapped.length} player(s) to LID in names.json:`);
    for (const m of mapped) {
      const prevNote = m.prevName && m.prevName !== m.name ? ` (was "${m.prevName}")` : '';
      const ratingNote = formatMapLidRatingNote(m.ratingMigration);
      out.push(`• *${m.name}* (${m.e164}) → \`${m.lid}\`${prevNote}${ratingNote}`);
    }
  }
  if (failures.length > 0) {
    if (out.length > 0) out.push('');
    out.push(...failures);
  }
  return out.join('\n');
}

// --- Alias Handlers ---

function parseAliasCommand(text, defaultSenderName = null) {
  const raw = text.replace(/^!(?:setalias|addalias|alias|deletealias|delalias|removealias|rmalias)\s*/i, '').trim();
  if (!raw) return null;

  if (/\bfor\b/i.test(raw)) {
    const forMatch = raw.match(/^(.+?)\s+\bfor\b\s+(.+)$/i);
    if (forMatch) {
      return { name: forMatch[2].trim(), alias: forMatch[1].trim() };
    }
  }

  const delimMatch = raw.match(/^(.+?)\s*(?:=|:|->|\bas\b|\bto\b)\s*(.+)$/i);
  if (delimMatch) {
    return { name: delimMatch[1].trim(), alias: delimMatch[2].trim() };
  }

  const singleQuoteMatch = raw.match(/^"([^"]+)"$/);
  if (singleQuoteMatch) {
    return { name: defaultSenderName || 'me', alias: singleQuoteMatch[1].trim() };
  }

  const quoteMatch = raw.match(/^"([^"]+)"\s+(.+)$/) || raw.match(/^(.+?)\s+"([^"]+)"$/);
  if (quoteMatch) {
    return { name: quoteMatch[1].trim(), alias: quoteMatch[2].trim() };
  }

  const spaceParts = raw.split(/\s+/);
  if (spaceParts.length >= 2) {
    const alias = spaceParts.pop();
    const name = spaceParts.join(' ');
    return { name, alias };
  }

  if (spaceParts.length === 1 && spaceParts[0]) {
    return { name: defaultSenderName || 'me', alias: spaceParts[0] };
  }

  return null;
}

function formatAliases(chatId = null) {
  const entries = namesStore.getAllEntries(chatId);
  if (entries.length === 0) {
    return 'No player aliases recorded yet. Use "!setalias <name> = <alias>" to add one.';
  }
  const lines = entries.map((e) => {
    const aliasStr = e.aliases && e.aliases.length > 0 ? ` (aliases: ${e.aliases.join(', ')})` : ' (no aliases)';
    return `• ${e.name}${aliasStr}`;
  });
  return `📋 Player Names & Aliases:\n${lines.join('\n')}`;
}

function formatAliasLine(entry) {
  const fullNameNote = entry.fullName && entry.fullName !== entry.name ? ` (full name: ${entry.fullName})` : '';
  const aliasStr = entry.aliases && entry.aliases.length > 0 ? ` (aliases: ${entry.aliases.join(', ')})` : ' (no aliases)';
  return `• ${entry.name}${fullNameNote}${aliasStr}`;
}

function handleAliasQuery({ query = null, sender = null, senderJid = null, chatId = null } = {}) {
  const effectiveChatId = chatId && chatId.endsWith('@g.us') ? chatId : null;
  const trimmedQuery = String(query || '').trim();

  if (trimmedQuery) {
    const primaryMatch = namesStore.findIdByNameOrAlias(trimmedQuery, effectiveChatId) ||
      (effectiveChatId ? namesStore.findIdByNameOrAlias(trimmedQuery, null) : null);
    let matches = primaryMatch ? [primaryMatch] : [];
    if (primaryMatch && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
      const scopedMatches = namesStore.findAllIdsByNameOrAlias(trimmedQuery, effectiveChatId);
      if (scopedMatches.length > 1 && scopedMatches.some((m) => m.id === primaryMatch.id)) {
        matches = scopedMatches;
      }
    }

    if (matches.length > 0 && matches[0].entry) {
      const allEntries = namesStore.getAllEntries(effectiveChatId);
      const lines = matches.map((match) => {
        const fullEntry = allEntries.find((e) => e.id === match.id) || {
          name: match.entry.name || trimmedQuery,
          fullName: match.entry.fullName,
          aliases: typeof namesStore.getEffectiveAliases === 'function'
            ? namesStore.getEffectiveAliases(match.entry, effectiveChatId, match.id)
            : (match.entry.aliases || [])
        };
        return formatAliasLine(fullEntry);
      });
      const header = matches.length === 1
        ? `📋 Aliases for "${matches[0].entry.name || trimmedQuery}":`
        : `📋 Aliases matching "${trimmedQuery}":`;
      return `${header}\n${lines.join('\n')}`;
    }

    return `No player or alias matching "${trimmedQuery}" was found. Run "!aliases" to see all players and aliases.`;
  }

  const candidates = [];
  if (senderJid) {
    const cleanJid = String(senderJid).replace(/^@+/, '').trim();
    const norm = jidNormalizedUser(cleanJid) || cleanJid;
    if (norm) candidates.push(norm);
    if (cleanJid && cleanJid !== norm) candidates.push(cleanJid);
    const lid = namesStore.resolveCanonicalId(norm || cleanJid);
    if (lid) candidates.push(lid);
    const pn = namesStore.getPnByLid(norm || cleanJid);
    if (pn) candidates.push(pn);
  }
  if (sender && sender !== 'Someone') {
    candidates.push(sender);
  }

  let match = null;
  for (const cand of candidates) {
    match = namesStore.findIdByNameOrAlias(cand, effectiveChatId) ||
      (effectiveChatId ? namesStore.findIdByNameOrAlias(cand, null) : null);
    if (match && match.entry) break;
  }

  if (match && match.entry) {
    const allEntries = namesStore.getAllEntries(effectiveChatId);
    const fullEntry = allEntries.find((e) => e.id === match.id) || {
      name: match.entry.name || sender || 'You',
      fullName: match.entry.fullName,
      aliases: typeof namesStore.getEffectiveAliases === 'function'
        ? namesStore.getEffectiveAliases(match.entry, effectiveChatId, match.id)
        : (match.entry.aliases || [])
    };
    return `📋 Aliases for "${fullEntry.name}":\n${formatAliasLine(fullEntry)}`;
  }

  const callerLabel = (sender && sender !== 'Someone') ? sender : (senderJid ? nameFor(senderJid) : 'you');
  return `No aliases recorded for "${callerLabel}". Use "!setalias <alias>" to add one.`;
}

function handleGetAliases({ player = null, alias = null, chatId = null } = {}) {
  const query = String(alias || player || '').trim();
  const effectiveChatId = chatId && chatId.endsWith('@g.us') ? chatId : null;

  if (!query) {
    const list = formatAliases(effectiveChatId);
    if (effectiveChatId && list.startsWith('No player aliases recorded yet')) {
      return formatAliases(null);
    }
    return list;
  }

  const primaryMatch = namesStore.findIdByNameOrAlias(query, effectiveChatId) ||
    (effectiveChatId ? namesStore.findIdByNameOrAlias(query, null) : null);
  let matches = primaryMatch ? [primaryMatch] : [];
  if (primaryMatch && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
    const scopedMatches = namesStore.findAllIdsByNameOrAlias(query, effectiveChatId);
    if (scopedMatches.length > 1 && scopedMatches.some((m) => m.id === primaryMatch.id)) {
      matches = scopedMatches;
    }
  }

  if (matches.length > 0 && matches[0].entry) {
    const allEntries = namesStore.getAllEntries(effectiveChatId);
    const lines = matches.map((match) => {
      const fullEntry = allEntries.find((e) => e.id === match.id) || {
        name: match.entry.name || query,
        fullName: match.entry.fullName,
        aliases: typeof namesStore.getEffectiveAliases === 'function'
          ? namesStore.getEffectiveAliases(match.entry, effectiveChatId, match.id)
          : (match.entry.aliases || [])
      };
      return formatAliasLine(fullEntry);
    });
    return `📋 Alias lookup for "${query}":\n${lines.join('\n')}`;
  }

  let allList = formatAliases(effectiveChatId);
  if (effectiveChatId && allList.startsWith('No player aliases recorded yet')) {
    allList = formatAliases(null);
  }
  return `No player or alias matching "${query}" was found.\n\n${allList}`;
}

async function handleAddAlias({ sock, chatId, senderJid, sender, playerName, aliasName, isTool = false, isGlobal = false, isSelf = false }) {
  const effectiveSelf = Boolean(isSelf) || (playerName ? ['me', 'myself', 'my', 'i'].includes(ratings.keyFor(playerName)) : false);
  const canManage = await canUserManagePlayerAlias(sock, chatId, senderJid, sender, effectiveSelf ? 'me' : playerName);
  if (!canManage) {
    return isTool
      ? '⚠️ Only group admins can add aliases for other players. You can add aliases for yourself.'
      : '⚠️ Only group admins can add aliases for other players. You can add aliases for yourself (e.g. "!setalias <your alias>").';
  }

  if (!effectiveSelf && !isLikelyJidOrMention(playerName)) {
    const primaryMatch = namesStore.findIdByNameOrAlias(playerName, chatId);
    if (primaryMatch && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
      const allMatches = namesStore.findAllIdsByNameOrAlias(playerName, chatId);
      if (allMatches.length > 1 && allMatches.some((m) => m.id === primaryMatch.id)) {
        return formatAmbiguousMatchesWarning(
          playerName,
          allMatches,
          `Example: !setalias <Full Name> = ${aliasName}`
        );
      }
    }
  }

  const optionalJid = effectiveSelf ? (isTool ? (['me', 'myself', 'my', 'i'].includes(ratings.keyFor(playerName)) ? senderJid : null) : senderJid) : null;
  const res = namesStore.addAliasForPlayer(playerName, aliasName, optionalJid, chatId, { global: Boolean(isGlobal) });
  if (res) {
    let assocNote = '';
    if (typeof ratings.associateNamedRatingForPlayer === 'function') {
      const targetRef = res.id || res.name || playerName;
      const assoc = ratings.associateNamedRatingForPlayer(targetRef, [aliasName], {
        chatId: res.scope === 'group' ? (res.groupId || chatId) : chatId,
        groupId: res.groupId || null,
        scope: res.scope || (isGlobal ? 'global' : null),
        lid: (res.id && String(res.id).endsWith('@lid')) ? res.id : null,
        jid: res.pn || null
      });
      assocNote = formatRatingAssociationNote(assoc);
    }
    const prefix = isTool ? '' : '✅ ';
    const scopeNote = res.scope === 'group' ? ' (this group only)' : (res.scope === 'global' ? ' (global)' : '');
    return `${prefix}Added alias "${aliasName}" for player "${res.name}"${scopeNote}. Current aliases: [${res.aliases.join(', ')}].${assocNote}`;
  }
  return `Could not add alias for "${playerName}".`;
}

async function handleDeleteAlias({ sock, chatId, senderJid, sender, targetPlayer, targetAlias, isTool = false, isGlobal = false }) {
  let resolvedPlayer = targetPlayer;
  let effectiveTargetPlayer = targetPlayer;
  const effectiveSelf = targetPlayer ? ['me', 'myself', 'my', 'i'].includes(ratings.keyFor(targetPlayer)) : false;

  if (targetPlayer && !effectiveSelf && !isLikelyJidOrMention(targetPlayer)) {
    const primaryMatch = namesStore.findIdByNameOrAlias(targetPlayer, chatId);
    if (primaryMatch && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
      const allMatches = namesStore.findAllIdsByNameOrAlias(targetPlayer, chatId);
      if (allMatches.length > 1 && allMatches.some((m) => m.id === primaryMatch.id)) {
        return formatAmbiguousMatchesWarning(
          targetPlayer,
          allMatches,
          `Example: !deletealias <Full Name> = ${targetAlias}`
        );
      }
    }
  }

  if (effectiveSelf && senderJid) {
    const jidMatch = namesStore.findIdByNameOrAlias(senderJid, chatId);
    if (jidMatch) {
      effectiveTargetPlayer = jidMatch.id;
      resolvedPlayer = jidMatch.entry?.name || targetPlayer;
    } else if (sender && sender !== 'Someone') {
      effectiveTargetPlayer = sender;
      resolvedPlayer = sender;
    }
  }

  if (!resolvedPlayer) {
    const primaryMatch = namesStore.findIdByNameOrAlias(targetAlias, chatId);
    if (primaryMatch && typeof namesStore.findAllIdsByNameOrAlias === 'function') {
      const allMatches = namesStore.findAllIdsByNameOrAlias(targetAlias, chatId);
      if (allMatches.length > 1 && allMatches.some((m) => m.id === primaryMatch.id)) {
        return formatAmbiguousMatchesWarning(
          targetAlias,
          allMatches,
          `Example: !deletealias <Full Name> = ${targetAlias}`
        );
      }
    }
    if (primaryMatch) resolvedPlayer = primaryMatch.id || primaryMatch.entry?.name;
  }

  const canManage = await canUserManagePlayerAlias(sock, chatId, senderJid, sender, resolvedPlayer || targetAlias);
  if (!canManage) {
    return isTool
      ? '⚠️ Only group admins can delete aliases for other players. You can delete aliases for yourself.'
      : '⚠️ Only group admins can delete aliases for other players. You can delete aliases for yourself (e.g. "!deletealias <your alias>").';
  }

  const res = namesStore.removeAliasForPlayer(effectiveTargetPlayer, targetAlias, chatId, { global: Boolean(isGlobal) });
  if (res) {
    const prefix = isTool ? '' : '✅ ';
    const scopeNote = res.scope === 'group' ? ' (this group)' : (res.scope === 'global' ? ' (global)' : '');
    return `${prefix}Removed alias "${res.removed}" from player "${res.name}"${scopeNote}. Current aliases: [${res.aliases.join(', ')}].`;
  }
  return `Alias "${targetAlias}" was not found.`;
}

// --- Availability Handlers ---

function formatAvailability(chatId = null) {
  const list = stats.getAvailability(chatId);
  if (list.length === 0) {
    return 'No one has marked themselves free yet. Use "!free <when>" to add yourself.';
  }
  const lines = list.map((a) => `• ${a.player} – ${a.when}`);
  return `Who's free:\n${lines.join('\n')}`;
}

// --- Activity Handlers ---

async function handlePlayerActivity(sock, chatId, sender, targetPlayer = null) {
  if (targetPlayer) {
    const act = playerActivity.getPlayerActivity(targetPlayer, chatId);
    if (!act || (!act.played && !act.voted && !act.messaged && !act.created)) {
      return `⚠️ No activity on record for "${targetPlayer}".`;
    }
    const nowMs = Date.now();
    const playedMs = act.matchTimeMs || playerActivity.toMs(act.played);
    const hasMatchTime = playedMs > 0;
    const isFuture = hasMatchTime && playedMs > nowMs;
    const matchLabel = isFuture ? 'Next Match' : 'Last Played';
    const matchStr = hasMatchTime ? playerActivity.formatActivityDate(act.played) : (isFuture ? 'None' : 'Never');
    const latestStr = act.latestTime
      ? `${playerActivity.formatActivityDate(act.latestTime)} (${capitalize(act.latestType)})`
      : 'Never';

    const lines = [
      `📊 *Activity for ${act.name}:*`,
      `• *Status:* ${capitalize(act.status || 'active')}`,
      `• *Latest Activity:* ${latestStr}`,
      '',
      '• *Details:*',
      `  └ *${matchLabel}:* ${matchStr}`,
      `  └ *Last Voted:* ${act.voted ? playerActivity.formatActivityDate(act.voted) : 'Never'}`,
      `  └ *Last Messaged:* ${act.messaged ? playerActivity.formatActivityDate(act.messaged) : 'Never'}`
    ];
    if (act.weekly && Object.keys(act.weekly).length > 0) {
      const weeklyList = Object.entries(act.weekly)
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 8);
      lines.push('• *Weekly Activity:*');
      for (const [w, counts] of weeklyList) {
        lines.push(`  └ ${w}: ${counts.lineups || 0} lineups, ${counts.votes || 0} votes, ${counts.messages || 0} messages`);
      }
    }
    return lines.join('\n');
  }

  const all = playerActivity.getAllActivity(chatId);
  if (all.length === 0) {
    return '📊 No player activity recorded yet.';
  }

  const lines = ['📊 *Player Activity Log:*'];
  const nowMs = Date.now();
  for (const p of all) {
    const pPlayedMs = p.matchTimeMs || playerActivity.toMs(p.played);
    const pIsFuture = pPlayedMs > nowMs;
    const pMatchLabel = pIsFuture ? 'Next Match' : 'Played';
    const latestStr = p.latestTime
      ? `${playerActivity.formatActivityDate(p.latestTime)} (${capitalize(p.latestType)})`
      : 'Never';
    const playedStr = p.played ? playerActivity.formatActivityDate(p.played) : '-';
    const votedStr = p.voted ? playerActivity.formatActivityDate(p.voted) : '-';
    const msgStr = p.messaged ? playerActivity.formatActivityDate(p.messaged) : '-';

    lines.push(`• *${p.name}*: ${latestStr}\n  └ ${pMatchLabel}: ${playedStr} | Voted: ${votedStr} | Messaged: ${msgStr}`);
  }
  return lines.join('\n');
}

async function handleLatestActivity(sock, chatId, sender, targetPlayer = null) {
  if (targetPlayer) {
    const act = playerActivity.getLatestActivity(targetPlayer, chatId);
    if (!act || !act.latestTime) {
      return `⚠️ No activity on record for "${targetPlayer}".`;
    }
    return `⏱️ *Latest Activity for ${act.name}:* ${playerActivity.formatActivityDate(act.latestTime)} (${capitalize(act.latestType)})`;
  }

  const all = playerActivity.getAllActivity(chatId);
  if (all.length === 0) {
    return '⏱️ No player activity recorded yet.';
  }

  const lines = ['⏱️ *Latest Player Activity:*'];
  for (const p of all) {
    const latestStr = p.latestTime
      ? `${playerActivity.formatActivityDate(p.latestTime)} (${capitalize(p.latestType)})`
      : 'Never';
    lines.push(`• *${p.name}:* ${latestStr}`);
  }
  return lines.join('\n');
}

async function handleInactivePlayers(sock, chatId, sender, rawPeriod = null) {
  const res = playerActivity.getInactivePlayers({
    groupJid: chatId,
    period: rawPeriod || null
  });

  const periodLabel = res.periodWeeks ? `${res.periodWeeks} week(s)` : `${res.periodDays} days`;

  if (res.inactiveCount === 0) {
    return `✅ No inactive players found (all ${res.totalPlayersCount} player(s) active within the last ${periodLabel}).`;
  }

  const refDateStr = res.referenceTime ? playerActivity.formatActivityDate(res.referenceTime) : 'now';
  const lines = [
    `💤 *Inactive Players* (No activity for > ${periodLabel} from latest activity on ${refDateStr}):`
  ];
  for (const p of res.inactivePlayers) {
    if (p.neverActive) {
      lines.push(`• *${p.name}*: Never active`);
    } else {
      const lastStr = playerActivity.formatActivityDate(p.latestTime);
      const daysStr = p.inactiveDays !== null ? `${p.inactiveDays} day(s) inactive` : '';
      lines.push(`• *${p.name}*: Last active ${lastStr} (${capitalize(p.latestType)}) — ${daysStr}`);
    }
  }
  lines.push(`\nTotal: ${res.inactiveCount} inactive player(s) out of ${res.totalPlayersCount} member(s).`);
  return lines.join('\n');
}

const RESOLVE_TIER_LABELS = {
  id: 'Exact ID / LID',
  pn: 'Phone Number',
  group_alias: 'Group Alias',
  global_alias: 'Global Alias',
  full_name: 'Full Name',
  last_name: 'Last Name',
  first_name: 'First Name',
  display_name: 'Display Name'
};

function formatResolveTierLabel(tier) {
  return RESOLVE_TIER_LABELS[tier] || tier || 'Unknown';
}

function formatResolvedEntryLine(match, scopeChatId) {
  const { id, entry } = match;
  const disp = entry?.name || 'Player';
  const full = entry?.fullName && entry.fullName !== disp ? ` (${entry.fullName})` : '';
  const pnDigits = entry?.pn ? String(entry.pn).split('@')[0] : null;
  const groupAliases = scopeChatId && typeof namesStore.getGroupAliases === 'function'
    ? namesStore.getGroupAliases(entry, scopeChatId, id)
    : [];
  const globalAliases = Array.isArray(entry?.aliases) ? entry.aliases : [];
  const rated = typeof ratings.findPlayer === 'function'
    ? ratings.findPlayer(id, null, null, scopeChatId)
    : null;
  const ratingStr = rated?.entry && Number.isFinite(Number(rated.entry.rating))
    ? ratings.formatRating(rated.entry.rating)
    : 'Unrated';

  const details = [
    `ID: \`${id}\``,
    `Rating: ${ratingStr}`
  ];
  if (pnDigits) details.push(`Phone: ${pnDigits}`);
  if (groupAliases.length > 0) details.push(`Group aliases: ${groupAliases.join(', ')}`);
  if (globalAliases.length > 0) details.push(`Global aliases: ${globalAliases.join(', ')}`);
  if (!scopeChatId && typeof namesStore.getGroupsForPlayer === 'function') {
    const pGroups = namesStore.getGroupsForPlayer(id);
    if (pGroups.length > 0) {
      const groupNames = pGroups.map((g) => groupsConfig.getGroupConfig(g)?.name || g);
      details.push(`Groups: ${groupNames.join(', ')}`);
    } else {
      details.push('Groups: none');
    }
  }
  return `*${disp}*${full}\n   ${details.join(' • ')}`;
}

async function handleResolveName({
  sock = null,
  chatId = null,
  targetGroupId = null,
  groupName = null,
  groupQuery = null,
  explicitContextTarget = false,
  isGlobal = false,
  senderJid = null,
  query = '',
  mentionedJids = []
} = {}) {
  const isSuper = groupsConfig.isSuperAdmin(senderJid);
  const isGroupChat = Boolean(chatId && chatId.endsWith('@g.us'));

  if (isGlobal && !isSuper) {
    return '⚠️ Only the bot superadmin can run global !resolvename across all groups.';
  }

  let scopeChatId = null;
  let scopeLabel = 'All groups (global)';

  if (isGlobal) {
    scopeChatId = null;
    scopeLabel = 'All groups (global)';
  } else if (isGroupChat) {
    const isAdmin = isSuper || (await isUserAdmin(sock, chatId, senderJid));
    if (!isAdmin) {
      return '⚠️ Only group admins or the bot superadmin can use !resolvename.';
    }
    scopeChatId = chatId;
    scopeLabel = groupName || groupsConfig.getGroupConfig(chatId)?.name || chatId;
  } else if (groupQuery) {
    if (!targetGroupId || !targetGroupId.endsWith('@g.us')) {
      return `⚠️ Group "${groupQuery}" was not found or is not in the allowed list.`;
    }
    const isAdmin = isSuper || (await isUserAdmin(sock, targetGroupId, senderJid));
    if (!isAdmin) {
      return `⚠️ Only group admins or the bot superadmin can resolve player names for "${groupName || targetGroupId}".`;
    }
    scopeChatId = targetGroupId;
    scopeLabel = groupName || groupsConfig.getGroupConfig(targetGroupId)?.name || targetGroupId;
  } else if (isSuper) {
    if (explicitContextTarget && targetGroupId && targetGroupId.endsWith('@g.us')) {
      scopeChatId = targetGroupId;
      scopeLabel = groupName || groupsConfig.getGroupConfig(targetGroupId)?.name || targetGroupId;
    } else {
      scopeChatId = null;
      scopeLabel = 'All groups (global)';
    }
  } else {
    const adminGroups = sock ? await getAdminGroupsForUser(sock, senderJid) : [];
    if (adminGroups.length === 0) {
      if (targetGroupId && targetGroupId.endsWith('@g.us') && (await isUserAdmin(sock, targetGroupId, senderJid))) {
        scopeChatId = targetGroupId;
        scopeLabel = groupName || groupsConfig.getGroupConfig(targetGroupId)?.name || targetGroupId;
      } else {
        return '⚠️ Only group admins or the bot superadmin can use !resolvename.';
      }
    } else if (adminGroups.length === 1) {
      scopeChatId = adminGroups[0].id;
      scopeLabel = adminGroups[0].name || groupsConfig.getGroupConfig(adminGroups[0].id)?.name || adminGroups[0].id;
    } else {
      return '⚠️ You admin multiple groups. Specify one with `--group="<groupName>"`.';
    }
  }

  const cleanQuery = String(query || '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '')
    .trim()
    .replace(/^["'](.+)["']$/, '$1')
    .trim();

  if (!cleanQuery) {
    return (
      'Usage: `!resolvename <name | @mention | phone | lid>` (Admin/Superadmin only)\n' +
      'Examples:\n' +
      '• `!resolvename Alan`\n' +
      '• `!resolvename Alan Smith`\n' +
      '• `!resolvename Alan --group="Evening Tennis"`'
    );
  }

  let lookupQuery = cleanQuery;
  if (/^@\d{6,}$/.test(cleanQuery) && Array.isArray(mentionedJids) && mentionedJids.length > 0) {
    const digits = cleanQuery.slice(1);
    const matchedMention = mentionedJids.find((j) => {
      const norm = jidNormalizedUser(j) || String(j);
      const jDigits = norm.split('@')[0].replace(/\D/g, '');
      if (jDigits === digits) return true;
      const pn = namesStore.getPnByLid(norm);
      return Boolean(pn && pn.split('@')[0].replace(/\D/g, '') === digits);
    });
    if (matchedMention) lookupQuery = jidNormalizedUser(matchedMention) || matchedMention;
  }

  const info = typeof namesStore.explainNameResolution === 'function'
    ? namesStore.explainNameResolution(lookupQuery, scopeChatId)
    : (() => {
        const matches = namesStore.findAllIdsByNameOrAlias(lookupQuery, scopeChatId);
        return { query: lookupQuery, chatId: scopeChatId, winningTier: matches.length ? 'match' : null, matches, allTierMatches: [] };
      })();

  if (!info || !info.matches || info.matches.length === 0) {
    const out = [
      `🔍 *Name Resolution for "${cleanQuery}"* (${scopeLabel})`,
      `❌ No registered player matches "${cleanQuery}" in ${scopeChatId ? 'this group' : 'names.json'}.`
    ];
    if (scopeChatId) {
      out.push(`Scores or commands using "${cleanQuery}" will treat it as an unlinked guest name.`);
    }
    return out.join('\n');
  }

  const lines = [`🔍 *Name Resolution for "${cleanQuery}"* (${scopeLabel})`];
  const primary = info.matches[0];
  const tierLabel = formatResolveTierLabel(info.winningTier);
  lines.push(`✅ *Resolves to:* ${formatResolvedEntryLine(primary, scopeChatId)}`);
  lines.push(`   Matched via: *${tierLabel}*`);

  if (info.matches.length > 1) {
    lines.push(`\n⚠️ *Ambiguous at "${tierLabel}" (${info.matches.length} ties):*`);
    lines.push('Score commands pick #1; `!setalias` / `!setfullname` will warn until disambiguated.');
    info.matches.forEach((m, idx) => {
      lines.push(`${idx + 1}. ${formatResolvedEntryLine(m, scopeChatId)}`);
    });
  }

  const seenIds = new Set(info.matches.map((m) => m.id));
  const lowerTierItems = [];
  for (const tierGroup of info.allTierMatches || []) {
    if (tierGroup.tier === info.winningTier) continue;
    for (const m of tierGroup.matches || []) {
      if (!seenIds.has(m.id)) {
        seenIds.add(m.id);
        lowerTierItems.push({ tier: tierGroup.tier, match: m });
      }
    }
  }

  if (lowerTierItems.length > 0) {
    lines.push(`\n📋 *Lower-priority matches (overridden by ${tierLabel}):*`);
    for (const item of lowerTierItems) {
      const { id, entry } = item.match;
      const disp = entry?.name || 'Player';
      const full = entry?.fullName && entry.fullName !== disp ? ` (${entry.fullName})` : '';
      lines.push(`• *${disp}*${full} [\`${id}\`] — via *${formatResolveTierLabel(item.tier)}*`);
    }
  }

  return lines.join('\n');
}

module.exports = {
  nameFor,
  capitalize,
  canUserManagePlayerAlias,
  knownPlayers,
  handleSetFullName,
  parseFullNameCommand,
  normalizePhoneNumber,
  parseMapLidLine,
  parseMapLidCommand,
  handleMapLid,
  handleResolveName,
  parseAliasCommand,
  formatAliases,
  handleAliasQuery,
  handleGetAliases,
  handleAddAlias,
  handleDeleteAlias,
  formatAvailability,
  handlePlayerActivity,
  handleLatestActivity,
  handleInactivePlayers
};
