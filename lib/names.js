/**
 * Persistent Name & Alias Registry (names.json)
 * ---------------------------------------------
 * Hybrid storage:
 * - data/names.json: Global player identities keyed by canonical ID (<id>@lid)
 *   {
 *     "12345678901234@lid": {
 *       "name": "Pramod",
 *       "fullName": "Pramod Immaneni",
 *       "pn": "xxxxxxx@s.whatsapp.net",
 *       "aliases": ["Pramod I", "PI"],
 *       "groups": ["120363...@g.us"]
 *     }
 *   }
 *
 * - data/names/<groupJid>.json: Per-group membership & group-scoped aliases
 *   {
 *     "12345678901234@lid": {
 *       "aliases": ["Coach"],
 *       "memberTag": "Team Captain"
 *     },
 *     "67890123456789@lid": {}
 *   }
 */

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./paths');
const NAMES_FILE = path.join(DATA_DIR, 'names.json');
const NAMES_GROUPS_DIR = path.join(DATA_DIR, 'names');

const INVISIBLE_FORMAT_CHARS_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

function cleanStr(s) {
  return typeof s === 'string'
    ? s.replace(INVISIBLE_FORMAT_CHARS_RE, '').replace(/[\u00A0\u202F\u2000-\u200A]/g, ' ').trim()
    : '';
}

function keyFor(s) {
  return cleanStr(s).replace(/\s+/g, ' ').toLowerCase();
}

function normalizeTagTimestampMs(rawTs) {
  if (rawTs === null || rawTs === undefined || rawTs === '') return null;
  let num;
  if (typeof rawTs === 'object' && typeof rawTs.toNumber === 'function') {
    num = rawTs.toNumber();
  } else if (typeof rawTs === 'object' && rawTs !== null && Number.isFinite(rawTs.low)) {
    num = (Number(rawTs.high || 0) * 4294967296) + (rawTs.low >>> 0);
  } else {
    num = Number(rawTs);
  }
  if (!Number.isFinite(num) || num <= 0) return null;
  return num < 1e12 ? num * 1000 : num;
}

function normalizeGroupJid(chatId) {
  const c = cleanStr(chatId);
  return c && c.endsWith('@g.us') ? c : null;
}

function sanitizeChatId(chatId) {
  if (!chatId || typeof chatId !== 'string') return 'default';
  return chatId.replace(/[/\\:*?"<>|]/g, '_').trim();
}

function getGroupFilePath(chatId) {
  const cg = normalizeGroupJid(chatId);
  if (!cg) return null;
  return path.join(NAMES_GROUPS_DIR, `${sanitizeChatId(cg)}.json`);
}

function normalizeGroupsField(rawGroups) {
  const out = {};
  if (!rawGroups) return out;
  if (Array.isArray(rawGroups)) {
    for (const g of rawGroups) {
      const cg = normalizeGroupJid(g);
      if (cg && !out[cg]) {
        out[cg] = { aliases: [] };
      }
    }
    return out;
  }
  if (typeof rawGroups === 'object') {
    for (const [g, val] of Object.entries(rawGroups)) {
      const cg = normalizeGroupJid(g);
      if (!cg) continue;
      const rawAliases = Array.isArray(val?.aliases) ? val.aliases : (Array.isArray(val) ? val : []);
      const deduped = [];
      for (const a of rawAliases) {
        const ca = cleanStr(a);
        if (ca && !deduped.some((x) => keyFor(x) === keyFor(ca))) {
          deduped.push(ca);
        }
      }
      out[cg] = { aliases: deduped };
    }
  }
  return out;
}

function normalizeGroupIdsList(rawGroups) {
  const out = [];
  if (!rawGroups) return out;
  const items = Array.isArray(rawGroups)
    ? rawGroups
    : (typeof rawGroups === 'object' ? Object.keys(rawGroups) : []);
  for (const g of items) {
    const cg = normalizeGroupJid(g);
    if (cg && !out.includes(cg)) {
      out.push(cg);
    }
  }
  return out;
}

function ensureGroupInEntry(entry, chatId) {
  const cg = normalizeGroupJid(chatId);
  if (!entry || typeof entry !== 'object' || !cg) return false;
  let changed = false;
  if (!Array.isArray(entry.groups)) {
    entry.groups = normalizeGroupIdsList(entry.groups);
    changed = true;
  }
  if (!entry.groups.includes(cg)) {
    entry.groups.push(cg);
    changed = true;
  }
  return changed;
}

function removeGroupFromEntryObj(entry, chatId) {
  const cg = normalizeGroupJid(chatId);
  if (!entry || typeof entry !== 'object' || !cg) return false;
  if (!Array.isArray(entry.groups)) {
    entry.groups = normalizeGroupIdsList(entry.groups).filter((g) => g !== cg);
    return true;
  }
  const beforeLen = entry.groups.length;
  const filtered = entry.groups.filter((g) => normalizeGroupJid(g) !== cg);
  if (filtered.length !== beforeLen) {
    entry.groups = filtered;
    return true;
  }
  return false;
}

// In-memory per-group roster & group-alias stores: groupJid -> { [id]: { aliases?: string[], memberTag?: string, memberTagTimestamp?: number } }
const groupStores = new Map();

function normalizeGroupRosterEntry(val, displayName = '') {
  const rawAliases = Array.isArray(val?.aliases) ? val.aliases : (Array.isArray(val) ? val : []);
  const deduped = [];
  for (const a of rawAliases) {
    const ca = cleanStr(a);
    if (ca && (!displayName || keyFor(ca) !== keyFor(displayName)) && !deduped.some((x) => keyFor(x) === keyFor(ca))) {
      deduped.push(ca);
    }
  }
  const out = {};
  if (deduped.length > 0) out.aliases = deduped;
  const cleanTag = cleanStr(val?.memberTag);
  if (cleanTag && !isTenbot(cleanTag) && (!displayName || keyFor(cleanTag) !== keyFor(displayName))) {
    out.memberTag = cleanTag;
  }
  const tagTs = normalizeTagTimestampMs(val?.memberTagTimestamp);
  if (tagTs !== null) {
    out.memberTagTimestamp = tagTs;
  }
  return out;
}

function saveGroupStore(chatId) {
  const cg = normalizeGroupJid(chatId);
  if (!cg) return;
  const filePath = getGroupFilePath(cg);
  if (!filePath) return;
  const roster = groupStores.get(cg) || {};
  try {
    if (!fs.existsSync(NAMES_GROUPS_DIR)) {
      fs.mkdirSync(NAMES_GROUPS_DIR, { recursive: true });
    }
    fs.writeFileSync(filePath, JSON.stringify(roster, null, 2));
  } catch (err) {
    console.error(`⚠️ Failed to save group names for ${cg}:`, err.message);
  }
}

function deleteGroupStore(chatId) {
  const cg = normalizeGroupJid(chatId);
  if (!cg) return false;
  const existedInMem = groupStores.delete(cg);
  const filePath = getGroupFilePath(cg);
  let existedOnDisk = false;
  if (filePath && fs.existsSync(filePath)) {
    try {
      fs.unlinkSync(filePath);
      existedOnDisk = true;
    } catch (err) {
      console.error(`⚠️ Failed to delete group names file for ${cg}:`, err.message);
    }
  }
  return existedInMem || existedOnDisk;
}

function clearAllGroupStores() {
  groupStores.clear();
  try {
    if (fs.existsSync(NAMES_GROUPS_DIR)) {
      for (const file of fs.readdirSync(NAMES_GROUPS_DIR)) {
        if (file.endsWith('.json')) {
          try { fs.unlinkSync(path.join(NAMES_GROUPS_DIR, file)); } catch (_) {}
        }
      }
    }
  } catch (err) {
    console.error('⚠️ Failed to clear group names directory:', err.message);
  }
}

function ensureMemberInGroupStore(id, chatId, aliasesToMerge = [], displayName = '') {
  const cg = normalizeGroupJid(chatId);
  const cleanId = cleanStr(id);
  if (!cg || !cleanId || isTenbot(cleanId)) return false;
  let roster = groupStores.get(cg);
  let changed = false;
  if (!roster) {
    roster = {};
    groupStores.set(cg, roster);
    changed = true;
  }
  const effectiveName = displayName || store?.[cleanId]?.name || '';
  if (!roster[cleanId] || typeof roster[cleanId] !== 'object' || Array.isArray(roster[cleanId])) {
    roster[cleanId] = {};
    changed = true;
  }
  if (Array.isArray(aliasesToMerge) && aliasesToMerge.length > 0) {
    const current = Array.isArray(roster[cleanId].aliases) ? [...roster[cleanId].aliases] : [];
    const beforeLen = current.length;
    for (const a of aliasesToMerge) {
      const ca = cleanStr(a);
      if (ca && (!effectiveName || keyFor(ca) !== keyFor(effectiveName)) && !current.some((x) => keyFor(x) === keyFor(ca))) {
        current.push(ca);
      }
    }
    if (current.length !== beforeLen) {
      roster[cleanId].aliases = current;
      changed = true;
    }
  }
  if (Array.isArray(roster[cleanId].aliases) && roster[cleanId].aliases.length === 0) {
    delete roster[cleanId].aliases;
    changed = true;
  }
  return changed;
}

function deleteMemberFromGroupStore(id, chatId) {
  const cg = normalizeGroupJid(chatId);
  const cleanId = cleanStr(id);
  if (!cg || !cleanId) return false;
  const roster = groupStores.get(cg);
  if (roster && Object.prototype.hasOwnProperty.call(roster, cleanId)) {
    delete roster[cleanId];
    return true;
  }
  return false;
}

function migrateMemberIdInGroupStores(oldId, newId, displayName = '') {
  const cleanOld = cleanStr(oldId);
  const cleanNew = cleanStr(newId);
  if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;
  let namesChanged = false;
  for (const [cg, roster] of groupStores.entries()) {
    if (!roster || !Object.prototype.hasOwnProperty.call(roster, cleanOld)) continue;
    const oldData = roster[cleanOld];
    const aliases = Array.isArray(oldData?.aliases) ? oldData.aliases : [];
    ensureMemberInGroupStore(cleanNew, cg, aliases, displayName);
    const oldTag = cleanStr(oldData?.memberTag);
    const oldTs = normalizeTagTimestampMs(oldData?.memberTagTimestamp);
    const newEntry = roster[cleanNew];
    const newTs = normalizeTagTimestampMs(newEntry?.memberTagTimestamp);
    if (oldTag || oldTs !== null) {
      if (newTs === null || (oldTs !== null && oldTs >= newTs)) {
        if (oldTag && !isTenbot(oldTag)) {
          newEntry.memberTag = oldTag;
        } else {
          delete newEntry.memberTag;
        }
        if (oldTs !== null) {
          newEntry.memberTagTimestamp = oldTs;
        }
      }
    }
    delete roster[cleanOld];
    saveGroupStore(cg);
    if (store[cleanNew] && ensureGroupInEntry(store[cleanNew], cg)) {
      namesChanged = true;
    }
  }
  if (namesChanged) {
    save();
  }
}

function getGroupRosterEntry(entryOrId, chatId, optionalId = null) {
  const cg = normalizeGroupJid(chatId);
  if (!cg) return null;
  const targetId = cleanStr(optionalId) || (typeof entryOrId === 'string' ? cleanStr(entryOrId) : cleanStr(entryOrId?.id));
  if (targetId) {
    const roster = groupStores.get(cg);
    let gEntry = roster?.[targetId];
    if (!gEntry && roster) {
      const canon = resolveCanonicalId(targetId, store);
      if (canon && roster[canon]) gEntry = roster[canon];
    }
    if (gEntry && typeof gEntry === 'object') {
      return gEntry;
    }
  }
  if (entryOrId && typeof entryOrId === 'object' && entryOrId.groups && !Array.isArray(entryOrId.groups) && typeof entryOrId.groups === 'object') {
    const gEntry = entryOrId.groups[cg];
    if (gEntry && typeof gEntry === 'object') return gEntry;
  }
  return null;
}

function getGroupMemberTag(entryOrId, chatId, optionalId = null) {
  const gEntry = getGroupRosterEntry(entryOrId, chatId, optionalId);
  const tag = cleanStr(gEntry?.memberTag);
  return tag && !isTenbot(tag) ? tag : null;
}

function getGroupAliases(entryOrId, chatId, optionalId = null) {
  const gEntry = getGroupRosterEntry(entryOrId, chatId, optionalId);
  if (!gEntry) return [];
  const displayName = (typeof entryOrId === 'object' && entryOrId?.name)
    ? entryOrId.name
    : (() => {
        const targetId = cleanStr(optionalId) || (typeof entryOrId === 'string' ? cleanStr(entryOrId) : cleanStr(entryOrId?.id));
        return targetId ? getName(targetId) : null;
      })();
  const result = [];
  const pushUnique = (val) => {
    const a = cleanStr(val);
    if (a && (!displayName || keyFor(a) !== keyFor(displayName)) && !result.some((x) => keyFor(x) === keyFor(a))) {
      result.push(a);
    }
  };
  if (Array.isArray(gEntry.aliases)) {
    for (const a of gEntry.aliases) pushUnique(a);
  }
  const tag = cleanStr(gEntry.memberTag);
  if (tag && !isTenbot(tag)) pushUnique(tag);
  return result;
}

function getGroupKeysForId(id) {
  const cleanId = cleanStr(id);
  if (!cleanId) return [];
  const keys = [];
  for (const [cg, roster] of groupStores.entries()) {
    if (roster && Object.prototype.hasOwnProperty.call(roster, cleanId)) {
      keys.push(cg);
    }
  }
  return keys;
}

function buildComputedGroupsMapForId(id) {
  const cleanId = cleanStr(id);
  const out = {};
  if (!cleanId) return out;
  for (const [cg, roster] of groupStores.entries()) {
    if (roster && Object.prototype.hasOwnProperty.call(roster, cleanId)) {
      const gAliases = Array.isArray(roster[cleanId]?.aliases) ? [...roster[cleanId].aliases] : [];
      const memberTag = cleanStr(roster[cleanId]?.memberTag);
      out[cg] = {
        aliases: gAliases,
        ...(memberTag && !isTenbot(memberTag) ? { memberTag } : {})
      };
    }
  }
  const entry = store[cleanId];
  if (entry && Array.isArray(entry.groups)) {
    for (const rawG of entry.groups) {
      const cg = normalizeGroupJid(rawG);
      if (cg && !out[cg]) {
        out[cg] = { aliases: [] };
      }
    }
  }
  return out;
}

function getGroupRoster(chatId) {
  const cg = normalizeGroupJid(chatId);
  if (!cg) return null;
  return groupStores.get(cg) || null;
}

function isTenbot(idOrName) {
  if (!idOrName) return false;
  const s = String(idOrName).trim().toLowerCase().replace(/^@+/, "");
  return (
    s === "tenbot" ||
    s === "24104010813588@lid" ||
    s === "16693124812@s.whatsapp.net" ||
    s === "24104010813588" ||
    s === "16693124812"
  );
}

function loadFromDisk() {
  groupStores.clear();
  const dirtyGroups = new Set();

  try {
    if (fs.existsSync(NAMES_GROUPS_DIR)) {
      for (const file of fs.readdirSync(NAMES_GROUPS_DIR)) {
        if (!file.endsWith('.json')) continue;
        const rawGroup = file.slice(0, -'.json'.length);
        const cg = normalizeGroupJid(rawGroup);
        if (!cg) continue;
        try {
          const raw = fs.readFileSync(path.join(NAMES_GROUPS_DIR, file), 'utf-8');
          const parsedRoster = JSON.parse(raw);
          if (parsedRoster && typeof parsedRoster === 'object' && !Array.isArray(parsedRoster)) {
            const normalizedRoster = {};
            let fileChanged = false;
            for (const [mId, mVal] of Object.entries(parsedRoster)) {
              if (isTenbot(mId)) {
                fileChanged = true;
                continue;
              }
              const normEntry = normalizeGroupRosterEntry(mVal);
              if (mVal && Array.isArray(mVal.aliases) && mVal.aliases.length === 0) {
                fileChanged = true;
              }
              normalizedRoster[mId] = normEntry;
            }
            groupStores.set(cg, normalizedRoster);
            if (fileChanged) dirtyGroups.add(cg);
          }
        } catch (err) {
          console.error(`⚠️ Failed to read group names file ${file}:`, err.message);
        }
      }
    }
  } catch (err) {
    console.error('⚠️ Failed to scan group names directory:', err.message);
  }

  if (!fs.existsSync(NAMES_FILE)) {
    for (const cg of dirtyGroups) saveGroupStore(cg);
    return {};
  }
  try {
    const raw = fs.readFileSync(NAMES_FILE, 'utf-8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    let globalChanged = false;
    for (const [key, entry] of Object.entries(parsed)) {
      if (
        isTenbot(key) ||
        isTenbot(entry?.name) ||
        isTenbot(entry?.fullName) ||
        isTenbot(entry?.pn)
      ) {
        delete parsed[key];
        globalChanged = true;
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      const isLegacyObjectGroups =
        entry.groups !== undefined &&
        entry.groups !== null &&
        !Array.isArray(entry.groups) &&
        typeof entry.groups === 'object';
      const normalizedGroups = normalizeGroupIdsList(entry.groups);
      if (isLegacyObjectGroups) {
        const migrated = normalizeGroupsField(entry.groups);
        for (const [cg, gData] of Object.entries(migrated)) {
          if (ensureMemberInGroupStore(key, cg, gData.aliases || [], entry.name)) {
            dirtyGroups.add(cg);
          }
        }
        globalChanged = true;
      } else {
        for (const cg of normalizedGroups) {
          if (ensureMemberInGroupStore(key, cg, [], entry.name)) {
            dirtyGroups.add(cg);
          }
        }
      }
      for (const [cg, roster] of groupStores.entries()) {
        if (roster && Object.prototype.hasOwnProperty.call(roster, key) && !normalizedGroups.includes(cg)) {
          normalizedGroups.push(cg);
          globalChanged = true;
        }
      }
      if (
        !Array.isArray(entry.groups) ||
        entry.groups.length !== normalizedGroups.length ||
        entry.groups.some((val, idx) => val !== normalizedGroups[idx])
      ) {
        globalChanged = true;
      }
      entry.groups = normalizedGroups;
    }
    if (globalChanged) {
      try {
        if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(NAMES_FILE, JSON.stringify(parsed, null, 2));
      } catch (_) {}
    }
    for (const cg of dirtyGroups) {
      saveGroupStore(cg);
    }
    return parsed;
  } catch (err) {
    console.error('⚠️ Failed to read names.json:', err.message);
    return {};
  }
}

// In-memory store loaded once on startup
let store = loadFromDisk();

function load() {
  return store;
}

function reload() {
  store = loadFromDisk();
  return store;
}

function save(data = null) {
  if (data) {
    store = data;
    clearAllGroupStores();
    const dirtyGroups = new Set();
    for (const [id, entry] of Object.entries(store)) {
      if (!entry || typeof entry !== 'object') continue;
      const isLegacyObjectGroups =
        entry.groups !== undefined &&
        entry.groups !== null &&
        !Array.isArray(entry.groups) &&
        typeof entry.groups === 'object';
      const normalizedGroups = normalizeGroupIdsList(entry.groups);
      if (isLegacyObjectGroups) {
        const migrated = normalizeGroupsField(entry.groups);
        for (const [cg, gData] of Object.entries(migrated)) {
          if (ensureMemberInGroupStore(id, cg, gData.aliases || [], entry.name)) {
            dirtyGroups.add(cg);
          }
        }
      } else {
        for (const cg of normalizedGroups) {
          if (ensureMemberInGroupStore(id, cg, [], entry.name)) {
            dirtyGroups.add(cg);
          }
        }
      }
      entry.groups = normalizedGroups;
    }
    for (const cg of dirtyGroups) {
      saveGroupStore(cg);
    }
  } else if (!store || Object.keys(store).length === 0) {
    clearAllGroupStores();
  } else {
    for (const entry of Object.values(store)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry.groups)) {
        entry.groups = normalizeGroupIdsList(entry.groups);
      }
    }
  }
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(NAMES_FILE, JSON.stringify(store || {}, null, 2));
  } catch (err) {
    console.error('⚠️ Failed to save names.json:', err.message);
  }
}

/**
 * At startup, ensures any existing names entry missing fullName defaults fullName to name,
 * and cleans up duplicate top-level @s.whatsapp.net entries that correspond to an existing @lid entry.
 */

/**
 * Extracts first name and last name from a full name.
 * If fullName has at least 2 words, returns [firstName, lastName], else [].
 */
function extractFirstAndLastName(fullName) {
  const clean = cleanStr(fullName);
  if (!clean || !clean.includes(" ")) return [];
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length < 2) return [];
  const firstName = parts[0];
  const lastName = parts[parts.length - 1];
  return [firstName, lastName];
}

/**
 * Returns effective aliases for an entry, dynamically treating first name
 * and last name from entry's fullName as aliases without saving them into entry.aliases.
 * When chatId is provided, group-scoped aliases for that group are included first.
 */
function getEffectiveAliases(entry, chatId = null, id = null) {
  if (!entry) return [];
  const aliases = [];
  const pushUnique = (val) => {
    const a = cleanStr(val);
    if (a && keyFor(a) !== keyFor(entry.name) && !aliases.some((x) => keyFor(x) === keyFor(a))) {
      aliases.push(a);
    }
  };
  for (const ga of getGroupAliases(entry, chatId, id)) {
    pushUnique(ga);
  }
  if (Array.isArray(entry.aliases)) {
    for (const a of entry.aliases) {
      pushUnique(a);
    }
  }
  const [first, last] = extractFirstAndLastName(entry.fullName);
  for (const namePart of [first, last]) {
    pushUnique(namePart);
  }
  return aliases;
}

function defaultMissingFullNames() {
  let changed = false;

  for (const [key, entry] of Object.entries(store)) {
    if (key.endsWith('@s.whatsapp.net')) {
      let mappedLid = null;
      for (const [lid, lidEntry] of Object.entries(store)) {
        if (lid.endsWith('@lid') && (lidEntry.pn === key || (entry.name && lidEntry.name && keyFor(lidEntry.name) === keyFor(entry.name)))) {
          mappedLid = lid;
          break;
        }
      }
      if (mappedLid) {
        const lidEntry = store[mappedLid];
        if (!lidEntry.pn) lidEntry.pn = key;
        if (Array.isArray(entry.aliases)) {
          if (!Array.isArray(lidEntry.aliases)) lidEntry.aliases = [];
          for (const a of entry.aliases) {
            if (a && !lidEntry.aliases.includes(a)) lidEntry.aliases.push(a);
          }
        }
        if (entry.groups) {
          for (const g of normalizeGroupIdsList(entry.groups)) {
            ensureGroupInEntry(lidEntry, g);
          }
        }
        if (!Array.isArray(lidEntry.groups)) lidEntry.groups = [];
        migrateMemberIdInGroupStores(key, mappedLid, lidEntry.name);
        delete store[key];
        changed = true;
        console.log(`[names] Cleaned up duplicate @s.whatsapp.net entry "${key}" into "${mappedLid}" (${lidEntry.name})`);
      }
    }
  }

  for (const [id, entry] of Object.entries(store)) {
    if (entry && entry.name && (!entry.fullName || typeof entry.fullName !== 'string' || !entry.fullName.trim())) {
      entry.fullName = entry.name;
      changed = true;
    }
  }

  if (changed) {
    save();
  }
}

/**
 * Resolves an ID (such as a phone number JID @s.whatsapp.net) to its canonical Linked Identity (@lid).
 */
function resolveCanonicalId(id, customStore = null) {
  let cleanId = cleanStr(id);
  if (!cleanId) return null;
  cleanId = cleanId.replace(/^@+/, '').replace(/:\d+@/, '@');
  if (cleanId.endsWith('@lid')) {
    return cleanId; // already LID
  }
  const currentStore = customStore || store;
  if (cleanId.endsWith('@s.whatsapp.net')) {
    for (const [lid, entry] of Object.entries(currentStore)) {
      if (entry && entry.pn === cleanId) return lid;
    }
    return cleanId;
  }
  if (/^\d+$/.test(cleanId)) {
    const lidKey = `${cleanId}@lid`;
    if (currentStore[lidKey]) return lidKey;
    const pnKey = `${cleanId}@s.whatsapp.net`;
    for (const [lid, entry] of Object.entries(currentStore)) {
      if (entry && (entry.pn === pnKey || entry.pn === cleanId)) return lid;
    }
  }
  return cleanId;
}

/**
 * Returns the LID for a given phone number JID, if known.
 */
function getLidByPn(pn, customStore = null) {
  let cleanPn = cleanStr(pn);
  if (!cleanPn) return null;
  cleanPn = cleanPn.replace(/^@+/, '').replace(/:\d+@/, '@');
  const currentStore = customStore || store;
  for (const [lid, entry] of Object.entries(currentStore)) {
    if (entry && (entry.pn === cleanPn || (entry.pn && entry.pn.split('@')[0] === cleanPn))) return lid;
  }
  return null;
}

/**
 * Returns the phone number JID for a given LID, if known.
 */
function getPnByLid(lid, customStore = null) {
  let cleanLid = cleanStr(lid);
  if (!cleanLid) return null;
  cleanLid = cleanLid.replace(/^@+/, '').replace(/:\d+@/, '@');
  const currentStore = customStore || store;
  if (currentStore[cleanLid]?.pn) return currentStore[cleanLid].pn;
  if (/^\d+$/.test(cleanLid) && currentStore[`${cleanLid}@lid`]?.pn) {
    return currentStore[`${cleanLid}@lid`].pn;
  }
  return null;
}

/**
 * Gets the display name for a given ID (LID, PN, or raw ID).
 */
function getName(id) {
  if (!id) return null;
  const canonicalId = resolveCanonicalId(id, store);
  let rawId = cleanStr(id).replace(/^@+/, '').replace(/:\d+@/, '@');

  const entry = store[canonicalId] || store[rawId] || store[`${rawId}@lid`];
  if (entry && entry.name) return entry.name;

  if (rawId.endsWith('@s.whatsapp.net')) {
    for (const [, e] of Object.entries(store)) {
      if (e && e.pn === rawId && e.name) return e.name;
    }
  }

  return null;
}

/**
 * Gets the full stored entry object (plus resolved id key) for a given ID (LID or PN).
 */
function getEntry(id) {
  if (!id) return null;
  const canonicalId = resolveCanonicalId(id, store);
  const rawId = cleanStr(id).replace(/^@+/, '').replace(/:\d+@/, '@');
  const key = store[canonicalId] ? canonicalId : (store[rawId] ? rawId : (store[`${rawId}@lid`] ? `${rawId}@lid` : null));
  if (key && store[key]) {
    return { id: key, ...store[key] };
  }
  return null;
}

/**
 * Gets the full name for a given ID (LID, PN, or raw ID).
 */
function getFullName(id) {
  if (!id) return null;
  const canonicalId = resolveCanonicalId(id, store);
  let rawId = cleanStr(id).replace(/^@+/, '').replace(/:\d+@/, '@');

  const entry = store[canonicalId] || store[rawId] || store[`${rawId}@lid`];
  if (entry && entry.fullName) return entry.fullName;

  if (rawId.endsWith('@s.whatsapp.net')) {
    for (const [, e] of Object.entries(store)) {
      if (e && e.pn === rawId && e.fullName) return e.fullName;
    }
  }

  return entry?.name || null;
}

/**
 * Gets the name to use when displaying this player -- in ratings, leaderboards, and
 * lineups/matchups -- respecting the group's `displayNameStyle` setting
 * (lib/groupsConfig.js): 'whatsapp' (default, today's behavior) or 'fullname' (prefer
 * the player's full name, falling back to their WhatsApp name when unset).
 *
 * Lazily requires groupsConfig (not a top-level require) because groupsConfig.js
 * already requires this module in several places -- a top-level require here would
 * create a circular dependency. This mirrors the existing lazy-require pattern used
 * elsewhere in this codebase (e.g. lib/pollStore.js, lib/commands/poll/roster.js).
 */
function getDisplayName(id, chatId = null) {
  if (!id) return null;
  let groupsConfig = null;
  try { groupsConfig = require('./groupsConfig'); } catch (_) {}
  const style = groupsConfig && typeof groupsConfig.getDisplayNameStyle === 'function'
    ? groupsConfig.getDisplayNameStyle(chatId)
    : 'whatsapp';
  if (style === 'fullname') {
    return getFullName(id) || getName(id);
  }
  return getName(id);
}

/**
 * Sets or updates the full name for an ID.
 */
function setFullName(id, fullName) {
  const rawId = cleanStr(id);
  const cleanFull = cleanStr(fullName);
  if (!rawId) return null;
  if (isTenbot(cleanFull) || isTenbot(rawId)) return null;

  const canonicalId = resolveCanonicalId(rawId, store);
  const targetKey = store[canonicalId] ? canonicalId : (store[rawId] ? rawId : canonicalId);

  const existing = store[targetKey] || { name: cleanFull || 'Player', fullName: cleanFull || 'Player', pn: null, aliases: [], groups: [] };
  if (!Array.isArray(existing.groups)) existing.groups = normalizeGroupIdsList(existing.groups);
  existing.fullName = cleanFull || existing.name || 'Player';
  store[targetKey] = existing;
  save();
  return { ...existing, aliases: getEffectiveAliases(existing, null, targetKey) };
}

/**
 * Gets the aliases list for a given ID (LID or PN).
 */
function getAliases(id, chatId = null) {
  if (!id) return [];
  const canonicalId = resolveCanonicalId(id, store);
  const rawId = cleanStr(id);
  const entry = store[canonicalId] || store[rawId];
  if (!entry) return [];
  return getEffectiveAliases(entry, chatId, store[canonicalId] ? canonicalId : rawId);
}

/**
 * Sets or updates the name, full name, phone number, and aliases for an ID (keyed by LID).
 * If full name is not provided, defaults to name.
 */
function setName(id, name, aliases = [], pn = null, fullName = null) {
  const rawId = cleanStr(id);
  const cleanName = cleanStr(name);
  const cleanFullName = cleanStr(fullName);
  const cleanPn = cleanStr(pn) || (rawId.endsWith('@s.whatsapp.net') ? rawId : null);
  if (isTenbot(cleanName) || isTenbot(cleanFullName) || isTenbot(rawId) || isTenbot(cleanPn)) {
    return null;
  }

  let canonicalId = rawId.endsWith('@lid') ? rawId : (cleanPn ? (getLidByPn(cleanPn, store) || rawId) : rawId);

  // If this was a PN and we found an existing LID entry, migrate
  let oldKeyToMigrate = null;
  let migratedFullName = '';
  let oldGroups = [];
  if (rawId !== canonicalId && store[rawId]) {
    const oldEntry = store[rawId];
    if (Array.isArray(oldEntry.aliases)) {
      aliases = [...aliases, ...oldEntry.aliases];
    }
    oldGroups = normalizeGroupIdsList(oldEntry.groups);
    if (!cleanFullName && oldEntry.fullName && (!cleanName || keyFor(oldEntry.fullName) !== keyFor(oldEntry.name))) {
      migratedFullName = cleanStr(oldEntry.fullName);
    }
    oldKeyToMigrate = rawId;
    delete store[rawId];
  }

  const effectiveName = cleanName || 'Player';
  const effectiveFullName = cleanFullName || migratedFullName || effectiveName;

  const existing = store[canonicalId] || {
    name: effectiveName,
    fullName: effectiveFullName,
    pn: cleanPn || null,
    aliases: [],
    groups: []
  };

  const prevName = existing.name;
  if (cleanName) existing.name = cleanName;
  if (cleanFullName) existing.fullName = cleanFullName;
  else if (!existing.fullName || (cleanName && prevName && keyFor(existing.fullName) === keyFor(prevName))) {
    existing.fullName = migratedFullName || cleanName || existing.name || 'Player';
  }

  if (cleanPn) existing.pn = cleanPn;
  if (!Array.isArray(existing.aliases)) existing.aliases = [];
  if (!Array.isArray(existing.groups)) existing.groups = normalizeGroupIdsList(existing.groups);
  for (const g of oldGroups) {
    ensureGroupInEntry(existing, g);
  }

  const toAdd = Array.isArray(aliases) ? aliases : [aliases];
  for (const alias of toAdd) {
    const a = cleanStr(alias);
    if (a && keyFor(a) !== keyFor(existing.name) && !existing.aliases.some((x) => keyFor(x) === keyFor(a))) {
      existing.aliases.push(a);
    }
  }

  syncEntryGroupsFromMemberships(canonicalId, existing);
  store[canonicalId] = existing;
  save();
  if (oldKeyToMigrate) {
    migrateMemberIdInGroupStores(oldKeyToMigrate, canonicalId, existing.name);
  }
  return { ...existing, aliases: getEffectiveAliases(existing, null, canonicalId) };
}

/**
 * Associates an LID with its Phone Number JID, optional display name, and optional full name.
 * If full name is not provided, defaults to name.
 */
function setMapping(lid, pn, name = null, fullName = null) {
  const cleanLid = cleanStr(lid);
  const cleanPn = cleanStr(pn);
  const cleanName = cleanStr(name);
  const cleanFullName = cleanStr(fullName);
  if (!cleanLid || !cleanPn) return;
  if (isTenbot(cleanName) || isTenbot(cleanFullName) || isTenbot(cleanLid) || isTenbot(cleanPn)) {
    return;
  }

  let existingAliases = [];
  let existingGroups = [];
  let existingName = cleanName;
  let existingFullName = cleanFullName;
  let oldPnToMigrate = null;

  if (store[cleanPn]) {
    existingAliases = store[cleanPn].aliases || [];
    existingGroups = normalizeGroupIdsList(store[cleanPn].groups);
    if (!existingName && store[cleanPn].name) existingName = store[cleanPn].name;
    if (!existingFullName && store[cleanPn].fullName && (!cleanName || keyFor(store[cleanPn].fullName) !== keyFor(store[cleanPn].name))) {
      existingFullName = store[cleanPn].fullName;
    }
    oldPnToMigrate = cleanPn;
    delete store[cleanPn];
  }

  const effectiveName = existingName || 'Player';
  const effectiveFullName = existingFullName || effectiveName;

  const entry = store[cleanLid] || {
    name: effectiveName,
    fullName: effectiveFullName,
    pn: cleanPn,
    aliases: [],
    groups: []
  };

  const prevName = entry.name;
  entry.pn = cleanPn;
  if (existingName) entry.name = existingName;
  if (existingFullName) entry.fullName = existingFullName;
  else if (!entry.fullName || (existingName && prevName && keyFor(entry.fullName) === keyFor(prevName))) {
    entry.fullName = existingName || entry.name || 'Player';
  }
  if (!Array.isArray(entry.aliases)) entry.aliases = [];
  if (!Array.isArray(entry.groups)) entry.groups = normalizeGroupIdsList(entry.groups);
  for (const g of existingGroups) {
    ensureGroupInEntry(entry, g);
  }

  for (const a of existingAliases) {
    if (a && keyFor(a) !== keyFor(entry.name) && !entry.aliases.some((x) => keyFor(x) === keyFor(a))) {
      entry.aliases.push(a);
    }
  }

  syncEntryGroupsFromMemberships(cleanLid, entry);
  store[cleanLid] = entry;
  save();
  if (oldPnToMigrate) {
    migrateMemberIdInGroupStores(oldPnToMigrate, cleanLid, entry.name);
  }
}

/**
 * Adds an alias to an existing ID entry.
 * When chatId is a group JID and options.global !== true, stores the alias in data/names/<chatId>.json.
 */
function addAlias(id, alias, chatId = null, options = {}) {
  const canonicalId = resolveCanonicalId(id, store);
  const a = cleanStr(alias);
  if (!canonicalId || !a) return false;

  const rawId = cleanStr(id);
  const targetKey = store[canonicalId] ? canonicalId : (store[rawId] ? rawId : null);
  if (!targetKey) return false;

  const entry = store[targetKey];
  const cleanGroup = options?.global !== true ? normalizeGroupJid(chatId) : null;

  if (cleanGroup) {
    if (keyFor(entry.name) === keyFor(a)) return false;
    ensureMemberInGroupStore(targetKey, cleanGroup, [], entry.name);
    const entryGroupAdded = ensureGroupInEntry(entry, cleanGroup);
    const roster = groupStores.get(cleanGroup);
    if (!Array.isArray(roster[targetKey].aliases)) roster[targetKey].aliases = [];
    const gAliases = roster[targetKey].aliases;
    if (!gAliases.some((x) => keyFor(x) === keyFor(a))) {
      gAliases.push(a);
      saveGroupStore(cleanGroup);
      if (entryGroupAdded) save();
      return true;
    }
    if (entryGroupAdded) save();
    return false;
  }

  if (!Array.isArray(entry.aliases)) {
    entry.aliases = [];
  }

  if (keyFor(entry.name) !== keyFor(a) && !entry.aliases.some((x) => keyFor(x) === keyFor(a))) {
    entry.aliases.push(a);
    save();
    return true;
  }
  return false;
}

/**
 * Removes an alias from an existing ID entry.
 */
function removeAlias(id, alias, chatId = null, options = {}) {
  const canonicalId = resolveCanonicalId(id, store);
  const a = cleanStr(alias);
  if (!canonicalId || !a) return false;

  const rawId = cleanStr(id);
  const targetKey = store[canonicalId] ? canonicalId : (store[rawId] ? rawId : null);
  if (!targetKey || !store[targetKey]) return false;

  const entry = store[targetKey];
  const aliasKey = keyFor(a);
  const cleanGroup = options?.global !== true ? normalizeGroupJid(chatId) : null;

  if (cleanGroup) {
    const roster = groupStores.get(cleanGroup);
    if (roster && roster[targetKey]) {
      let groupRemoved = false;
      if (Array.isArray(roster[targetKey].aliases)) {
        const beforeLen = roster[targetKey].aliases.length;
        roster[targetKey].aliases = roster[targetKey].aliases.filter((item) => keyFor(item) !== aliasKey);
        if (roster[targetKey].aliases.length !== beforeLen) {
          if (roster[targetKey].aliases.length === 0) {
            delete roster[targetKey].aliases;
          }
          groupRemoved = true;
        }
      }
      if (roster[targetKey].memberTag && keyFor(roster[targetKey].memberTag) === aliasKey) {
        delete roster[targetKey].memberTag;
        groupRemoved = true;
      }
      if (groupRemoved) {
        saveGroupStore(cleanGroup);
        return true;
      }
    }
  }

  if (options?.groupOnly || !Array.isArray(entry.aliases)) return false;
  const beforeLen = entry.aliases.length;
  entry.aliases = entry.aliases.filter((item) => keyFor(item) !== aliasKey);
  if (entry.aliases.length !== beforeLen) {
    save();
    return true;
  }
  return false;
}

/**
 * Removes an entire player entry from the registry by ID (LID/PN), display name, or alias.
 */
function removeEntry(idOrName) {
  if (!idOrName || isTenbot(idOrName)) return false;
  const clean = cleanStr(idOrName);
  const match = findIdByNameOrAlias(clean);
  const canonicalId = resolveCanonicalId(clean) || (match && match.id);

  let removed = false;
  const candidateKeys = new Set();
  if (clean) candidateKeys.add(clean.toLowerCase());
  if (canonicalId) candidateKeys.add(canonicalId.toLowerCase());
  if (match && match.id) candidateKeys.add(match.id.toLowerCase());
  if (match && match.entry?.pn) candidateKeys.add(match.entry.pn.toLowerCase());

  const cleanKey = keyFor(clean);
  const nameKey = match?.entry?.name ? keyFor(match.entry.name) : null;
  const fullNameKey = match?.entry?.fullName ? keyFor(match.entry.fullName) : null;

  for (const [k, v] of Object.entries(store)) {
    const kLower = k.toLowerCase().trim();
    const vPnLower = v?.pn ? v.pn.toLowerCase().trim() : null;
    const vNameKey = v?.name ? keyFor(v.name) : null;
    const vFullKey = v?.fullName ? keyFor(v.fullName) : null;

    if (
      candidateKeys.has(kLower) ||
      (vPnLower && candidateKeys.has(vPnLower)) ||
      (cleanKey && (kLower === cleanKey || vNameKey === cleanKey || vFullKey === cleanKey)) ||
      (nameKey && (vNameKey === nameKey || kLower === nameKey)) ||
      (fullNameKey && (vFullKey === fullNameKey || kLower === fullNameKey))
    ) {
      delete store[k];
      removed = true;
    }
  }

  // Also remove from all per-group roster files
  for (const [cg, roster] of groupStores.entries()) {
    let groupChanged = false;
    for (const mKey of Object.keys(roster)) {
      if (candidateKeys.has(mKey.toLowerCase()) || !store[mKey]) {
        if (candidateKeys.has(mKey.toLowerCase())) {
          delete roster[mKey];
          groupChanged = true;
        }
      }
    }
    if (groupChanged) saveGroupStore(cg);
  }

  // Also remove from all group memberships
  for (const [chatId] of groupMemberships.entries()) {
    removeGroupMember(chatId, clean);
    if (canonicalId) removeGroupMember(chatId, canonicalId);
    if (match?.entry?.pn) removeGroupMember(chatId, match.entry.pn);
  }

  if (removed) {
    save();
  }
  return removed;
}

/**
 * Finds an ID matching a display name, full name, phone number, or any alias (case-insensitive).
 * Returns { id, entry: { name, fullName, pn, aliases } } or null.
 */
// In-memory group membership registry: chatId -> Set of normalized participant identifiers
const groupMemberships = new Map();

function normalizeMemberId(id) {
  if (!id || typeof id !== "string") return "";
  return id.toLowerCase().trim();
}

function setGroupMembers(chatId, participants) {
  if (!chatId) return;
  const set = new Set();
  if (Array.isArray(participants)) {
    for (const p of participants) {
      const rawPn = p.id || p.jid;
      const rawLid = p.lid;
      if (rawPn) {
        set.add(normalizeMemberId(rawPn));
        const numOnly = rawPn.split("@")[0];
        if (numOnly) set.add(numOnly.toLowerCase());
      }
      if (rawLid) {
        set.add(normalizeMemberId(rawLid));
        const numOnly = rawLid.split("@")[0];
        if (numOnly) set.add(numOnly.toLowerCase());
      }
      const pName = p.name || p.notify || p.verifiedName;
      if (pName) {
        set.add(keyFor(pName));
      }
    }
  }
  groupMemberships.set(chatId, set);

  const cleanGroup = normalizeGroupJid(chatId);
  if (cleanGroup && Array.isArray(participants) && participants.length > 0) {
    let groupChanged = false;
    let namesChanged = false;
    const matchedIds = new Set();
    for (const [id, entry] of Object.entries(store)) {
      if (!entry || isTenbot(id) || isTenbot(entry.name)) continue;
      if (isEntryInGroup(entry, id, set)) {
        matchedIds.add(id);
        if (ensureMemberInGroupStore(id, cleanGroup, [], entry.name)) groupChanged = true;
        if (ensureGroupInEntry(entry, cleanGroup)) namesChanged = true;
      } else {
        if (removeGroupFromEntryObj(entry, cleanGroup)) namesChanged = true;
      }
    }
    const roster = groupStores.get(cleanGroup);
    if (roster) {
      for (const existingId of Object.keys(roster)) {
        if (!matchedIds.has(existingId)) {
          delete roster[existingId];
          groupChanged = true;
        }
      }
    }
    if (groupChanged) saveGroupStore(cleanGroup);
    if (namesChanged) save();
  }
}

function addGroupMember(chatId, participant) {
  if (!chatId || !participant) return;
  let set = groupMemberships.get(chatId);
  if (!set) {
    set = new Set();
    groupMemberships.set(chatId, set);
  }
  const rawPn = participant.id || participant.jid;
  const rawLid = participant.lid;
  if (rawPn) {
    set.add(normalizeMemberId(rawPn));
    const numOnly = rawPn.split("@")[0];
    if (numOnly) set.add(numOnly.toLowerCase());
  }
  if (rawLid) {
    set.add(normalizeMemberId(rawLid));
    const numOnly = rawLid.split("@")[0];
    if (numOnly) set.add(numOnly.toLowerCase());
  }
  const pName = participant.name || participant.notify || participant.verifiedName;
  if (pName) set.add(keyFor(pName));

  const cleanGroup = normalizeGroupJid(chatId);
  if (cleanGroup) {
    const candidates = [rawLid, rawPn].filter(Boolean);
    let groupChanged = false;
    let namesChanged = false;
    for (const cand of candidates) {
      const canon = resolveCanonicalId(cand, store);
      const key = (canon && store[canon]) ? canon : (store[cand] ? cand : null);
      if (key && store[key]) {
        if (ensureMemberInGroupStore(key, cleanGroup, [], store[key].name)) {
          groupChanged = true;
        }
        if (ensureGroupInEntry(store[key], cleanGroup)) {
          namesChanged = true;
        }
      }
    }
    if (groupChanged) saveGroupStore(cleanGroup);
    if (namesChanged) save();
  }
}

function removeGroupMember(chatId, idOrPn) {
  if (!chatId || !idOrPn) return;
  const set = groupMemberships.get(chatId);
  const norm = normalizeMemberId(idOrPn);
  if (set) {
    set.delete(norm);
    const numOnly = norm.split("@")[0];
    if (numOnly) set.delete(numOnly.toLowerCase());
  }

  const match = findIdByNameOrAlias(norm, chatId);
  const canon = resolveCanonicalId(norm) || (match && match.id);
  const lid = (canon && canon.endsWith('@lid')) ? canon : (getLidByPn(norm) || (norm.endsWith('@lid') ? norm : null));
  if (set && lid) {
    set.delete(normalizeMemberId(lid));
    const lidNum = lid.split("@")[0];
    if (lidNum) set.delete(lidNum.toLowerCase());
  }
  const pn = match?.entry?.pn || getPnByLid(norm) || (norm.endsWith('@s.whatsapp.net') ? norm : null);
  if (set && pn) {
    set.delete(normalizeMemberId(pn));
    const pnNum = pn.split("@")[0];
    if (pnNum) set.delete(pnNum.toLowerCase());
  }
  const name = match?.entry?.name || getName(norm) || (canon && getName(canon));
  if (set && name) set.delete(keyFor(name));
  const full = match?.entry?.fullName || getFullName(norm) || (canon && getFullName(canon));
  if (set && full) set.delete(keyFor(full));
  if (set && Array.isArray(match?.entry?.aliases)) {
    for (const a of match.entry.aliases) {
      if (a) set.delete(keyFor(a));
    }
  }

  const cleanGroup = normalizeGroupJid(chatId);
  if (cleanGroup) {
    let groupChanged = false;
    let namesChanged = false;
    const entryKeys = new Set([match?.id, canon, lid, pn, norm].filter(Boolean));
    for (const ek of entryKeys) {
      if (deleteMemberFromGroupStore(ek, cleanGroup)) {
        groupChanged = true;
      }
      if (store[ek] && removeGroupFromEntryObj(store[ek], cleanGroup)) {
        namesChanged = true;
      }
    }
    if (groupChanged) saveGroupStore(cleanGroup);
    if (namesChanged) save();
  }
}

function addGroupToEntry(idOrPn, chatId) {
  const cleanGroup = normalizeGroupJid(chatId);
  if (!cleanGroup || !idOrPn || isTenbot(idOrPn)) return false;
  const canon = resolveCanonicalId(idOrPn, store);
  const match = findIdByNameOrAlias(idOrPn, null);
  const targetKey = (canon && store[canon]) ? canon : ((match && store[match.id]) ? match.id : (store[idOrPn] ? idOrPn : null));
  if (!targetKey || !store[targetKey]) return false;
  const rosterChanged = ensureMemberInGroupStore(targetKey, cleanGroup, [], store[targetKey].name);
  const entryChanged = ensureGroupInEntry(store[targetKey], cleanGroup);
  if (rosterChanged) saveGroupStore(cleanGroup);
  if (entryChanged) save();
  return rosterChanged || entryChanged;
}

function removeGroupFromEntry(idOrPn, chatId) {
  const cleanGroup = normalizeGroupJid(chatId);
  if (!cleanGroup || !idOrPn) return false;
  const canon = resolveCanonicalId(idOrPn, store);
  const match = findIdByNameOrAlias(idOrPn, null);
  const targetKey = (canon && store[canon]) ? canon : ((match && store[match.id]) ? match.id : (store[idOrPn] ? idOrPn : null));
  if (!targetKey) return false;
  const rosterChanged = deleteMemberFromGroupStore(targetKey, cleanGroup);
  const entryChanged = store[targetKey] ? removeGroupFromEntryObj(store[targetKey], cleanGroup) : false;
  if (rosterChanged) saveGroupStore(cleanGroup);
  if (entryChanged) save();
  return rosterChanged || entryChanged;
}

function syncAllowedGroups(allowedGroupIds = []) {
  const allowedSet = new Set((allowedGroupIds || []).map(normalizeGroupJid).filter(Boolean));
  for (const chatId of [...groupMemberships.keys()]) {
    const cg = normalizeGroupJid(chatId);
    if (cg && !allowedSet.has(cg)) {
      groupMemberships.delete(chatId);
    }
  }
  for (const cg of [...groupStores.keys()]) {
    if (!allowedSet.has(cg)) {
      deleteGroupStore(cg);
    }
  }
  try {
    if (fs.existsSync(NAMES_GROUPS_DIR)) {
      for (const file of fs.readdirSync(NAMES_GROUPS_DIR)) {
        if (!file.endsWith('.json')) continue;
        const cg = normalizeGroupJid(file.slice(0, -'.json'.length));
        if (!cg || !allowedSet.has(cg)) {
          try { fs.unlinkSync(path.join(NAMES_GROUPS_DIR, file)); } catch (_) {}
        }
      }
    }
  } catch (_) {}
  let namesChanged = false;
  for (const entry of Object.values(store)) {
    if (!entry || typeof entry !== 'object') continue;
    const current = normalizeGroupIdsList(entry.groups);
    const filtered = current.filter((cg) => allowedSet.has(cg));
    if (!Array.isArray(entry.groups) || filtered.length !== current.length || entry.groups.length !== filtered.length) {
      entry.groups = filtered;
      namesChanged = true;
    }
  }
  if (namesChanged) {
    save();
  }
}

function getGroupsForPlayer(idOrName) {
  if (!idOrName) return [];
  const groups = new Set();
  const match = findIdByNameOrAlias(idOrName, null);
  const canon = resolveCanonicalId(idOrName, store);
  const candidateId = match?.id || (canon && store[canon] ? canon : cleanStr(idOrName));
  if (candidateId) {
    if (store[candidateId] && Array.isArray(store[candidateId].groups)) {
      for (const rawG of store[candidateId].groups) {
        const cg = normalizeGroupJid(rawG);
        if (cg) groups.add(cg);
      }
    }
    for (const cg of getGroupKeysForId(candidateId)) {
      groups.add(cg);
    }
  }
  for (const [chatId, set] of groupMemberships.entries()) {
    const cg = normalizeGroupJid(chatId);
    if (cg && set && set.size > 0 && isMemberOfGroup(chatId, idOrName, true)) {
      groups.add(cg);
    }
  }
  return [...groups];
}
function getAllGroupMemberships() {
  return groupMemberships;
}

function isMemberOfAnyGroup(idOrName) {
  if (groupMemberships.size === 0) return false;
  for (const [chatId, set] of groupMemberships.entries()) {
    if (set && set.size > 0 && isMemberOfGroup(chatId, idOrName, true)) return true;
  }
  return false;
}

function getGroupMembers(chatId) {
  if (!chatId) return null;
  return groupMemberships.get(chatId) || null;
}

function isMemberOfGroup(chatId, idOrName, strict = false) {
  if (!chatId) return true;
  const set = groupMemberships.get(chatId);
  if (!set) return !strict;
  if (set.size === 0) return false;
  const norm = normalizeMemberId(idOrName);
  const numOnly = norm.split("@")[0];
  const nameKey = keyFor(idOrName);
  return set.has(norm) || (numOnly && set.has(numOnly)) || set.has(nameKey);
}

function isEntryInGroup(entry, id, groupMemberSet) {
  if (!groupMemberSet || groupMemberSet.size === 0) return true;
  if (groupMemberSet.has(normalizeMemberId(id))) return true;
  if (id) {
    const numOnly = id.split("@")[0];
    if (numOnly && groupMemberSet.has(numOnly.toLowerCase())) return true;
  }
  if (entry.pn) {
    if (groupMemberSet.has(normalizeMemberId(entry.pn))) return true;
    const numOnly = entry.pn.split("@")[0];
    if (numOnly && groupMemberSet.has(numOnly.toLowerCase())) return true;
  }
  const entryHasJid = Boolean((id && id.includes('@')) || (entry.pn && entry.pn.includes('@')));
  let setHasJid = false;
  for (const m of groupMemberSet) {
    if (typeof m === 'string' && m.includes('@')) {
      setHasJid = true;
      break;
    }
  }
  if (!entryHasJid || !setHasJid) {
    if (entry.name && groupMemberSet.has(keyFor(entry.name))) return true;
    if (entry.fullName && groupMemberSet.has(keyFor(entry.fullName))) return true;
  }
  return false;
}

function hasGroupRoster(chatId) {
  if (!chatId) return false;
  const cleanGroup = normalizeGroupJid(chatId);
  if (!cleanGroup) {
    const memSet = groupMemberships.get(chatId);
    return Boolean(memSet && memSet.size > 0);
  }
  const memSet = groupMemberships.get(cleanGroup) || groupMemberships.get(chatId);
  if (memSet && memSet.size > 0) return true;
  const roster = groupStores.get(cleanGroup);
  if (roster && Object.keys(roster).length > 0) return true;
  for (const entry of Object.values(store)) {
    if (entry && Array.isArray(entry.groups) && entry.groups.some((g) => normalizeGroupJid(g) === cleanGroup)) {
      return true;
    }
  }
  return false;
}

function isEntryAllowedInChat(entry, id, chatId) {
  if (!chatId) return true;
  const cleanGroup = normalizeGroupJid(chatId);
  const groupSet = getGroupMembers(chatId) || (cleanGroup ? getGroupMembers(cleanGroup) : null);

  if (!cleanGroup) {
    if (groupSet && groupSet.size > 0) {
      return isEntryInGroup(entry || {}, id, groupSet);
    }
    return true;
  }

  const entryId = cleanStr(id);
  const entryPn = cleanStr(entry?.pn);
  const roster = groupStores.get(cleanGroup);
  const inRoster = Boolean(roster && ((entryId && roster[entryId]) || (entryPn && roster[entryPn])));
  const inEntryGroups = Array.isArray(entry?.groups) && entry.groups.some((g) => normalizeGroupJid(g) === cleanGroup);
  if (inRoster || inEntryGroups) {
    return true;
  }

  if (groupSet && groupSet.size > 0) {
    return isEntryInGroup(entry || {}, id, groupSet);
  }

  // Live groupSet is unavailable or empty: fall back to persisted rosters and explicit group exclusions
  if (hasGroupRoster(cleanGroup)) {
    return false;
  }

  const hasOtherGroupsInEntry = Array.isArray(entry?.groups) && entry.groups.some((g) => {
    const ng = normalizeGroupJid(g);
    return ng && ng !== cleanGroup;
  });
  const hasOtherGroupsInStores = entryId ? getGroupKeysForId(entryId).some((g) => g !== cleanGroup) : false;
  if (hasOtherGroupsInEntry || hasOtherGroupsInStores) {
    return false;
  }

  return true;
}

function isIdAllowedInChat(idOrRef, chatId) {
  if (!chatId) return true;
  if (!idOrRef) return false;
  const cleanId = cleanStr(idOrRef).replace(/^@+/, '').replace(/:\d+@/, '@');
  if (!cleanId) return false;
  const canon = resolveCanonicalId(cleanId, store);
  const lookupId = store[canon] ? canon : (store[cleanId] ? cleanId : (store[`${cleanId}@lid`] ? `${cleanId}@lid` : null));
  if (lookupId && store[lookupId]) {
    return isEntryAllowedInChat(store[lookupId], lookupId, chatId);
  }
  const syntheticEntry = {
    pn: cleanId.endsWith('@s.whatsapp.net') ? cleanId : null,
    groups: []
  };
  return isEntryAllowedInChat(syntheticEntry, canon || cleanId, chatId);
}

function syncEntryGroupsFromMemberships(id, entry) {
  if (!id || !entry || isTenbot(id) || isTenbot(entry.name)) return false;
  let namesChanged = false;
  for (const [chatId, set] of groupMemberships.entries()) {
    const cg = normalizeGroupJid(chatId);
    if (!cg || !set || set.size === 0) continue;
    if (isEntryInGroup(entry, id, set)) {
      if (ensureGroupInEntry(entry, cg)) namesChanged = true;
      if (ensureMemberInGroupStore(id, cg, [], entry.name)) {
        saveGroupStore(cg);
      }
    }
  }
  return namesChanged;
}

function findMatchesByTier(nameOrAlias, chatId = null) {
  const target = cleanStr(nameOrAlias);
  const cleanGroup = normalizeGroupJid(chatId);
  if (!target) return { query: '', chatId: cleanGroup, winningTier: null, matches: [], allTierMatches: [] };
  const targetNoAt = target.replace(/^@+/, '').replace(/:\d+@/, '@').trim();
  if (!targetNoAt) return { query: target, chatId: cleanGroup, winningTier: null, matches: [], allTierMatches: [] };
  if (isTenbot(targetNoAt) || isTenbot(target)) {
    return { query: target, chatId: cleanGroup, winningTier: null, matches: [], allTierMatches: [] };
  }
  const targetKey = keyFor(targetNoAt);

  // Filter store candidates scoped to chatId (live membership or persisted group rosters)
  const candidateEntries = [];
  for (const [id, entry] of Object.entries(store)) {
    if (!chatId || isEntryAllowedInChat(entry, id, chatId)) {
      candidateEntries.push([id, entry]);
    }
  }

  const allTierMatches = [];
  let winningTier = null;
  let winningMatches = [];

  const recordTier = (tier, tierMatches) => {
    if (!Array.isArray(tierMatches) || tierMatches.length === 0) return;
    allTierMatches.push({ tier, matches: tierMatches });
    if (!winningTier) {
      winningTier = tier;
      winningMatches = tierMatches;
    }
  };

  // 1. Check exact LID key match
  const exactKey = store[target] ? target : (store[targetNoAt] ? targetNoAt : null);
  if (exactKey && store[exactKey]) {
    if (!chatId || isEntryAllowedInChat(store[exactKey], exactKey, chatId)) {
      recordTier('id', [{ id: exactKey, entry: store[exactKey] }]);
    }
  }

  // 1b. Check if target is bare digits (or @digits mention) matching an LID
  if (/^\d+$/.test(targetNoAt)) {
    const lidKey = `${targetNoAt}@lid`;
    if (store[lidKey] && (!chatId || isEntryAllowedInChat(store[lidKey], lidKey, chatId))) {
      if (!winningTier) {
        recordTier('id', [{ id: lidKey, entry: store[lidKey] }]);
      }
    }
  }

  // 2. Check PN match
  const pnMatches = [];
  for (const [id, entry] of candidateEntries) {
    if (entry.pn && (entry.pn === targetNoAt || keyFor(entry.pn) === targetKey || entry.pn.split('@')[0] === targetNoAt)) {
      pnMatches.push({ id, entry });
    }
  }
  recordTier('pn', pnMatches);

  // 2b. Group alias match (when chatId is a group)
  if (cleanGroup) {
    const groupAliasMatches = [];
    for (const [id, entry] of candidateEntries) {
      const gAliases = getGroupAliases(entry, cleanGroup, id);
      if (gAliases.some((a) => keyFor(a) === targetKey)) {
        groupAliasMatches.push({ id, entry });
      }
    }
    recordTier('group_alias', groupAliasMatches);
  }

  // 3. Global alias match (explicit entry.aliases)
  const globalAliasMatches = [];
  for (const [id, entry] of candidateEntries) {
    const gAliases = Array.isArray(entry.aliases) ? entry.aliases : [];
    if (gAliases.some((a) => keyFor(a) === targetKey)) {
      globalAliasMatches.push({ id, entry });
    }
  }
  recordTier('global_alias', globalAliasMatches);

  // 4. Full name match (entry.fullName, falling back to entry.name only when fullName is unset)
  const fullNameMatches = [];
  for (const [id, entry] of candidateEntries) {
    const full = cleanStr(entry.fullName) || cleanStr(entry.name);
    if (full && keyFor(full) === targetKey) {
      fullNameMatches.push({ id, entry });
    }
  }
  recordTier('full_name', fullNameMatches);

  // 5. Last name match (from fullName, or name if fullName is unset)
  const lastNameMatches = [];
  for (const [id, entry] of candidateEntries) {
    const full = cleanStr(entry.fullName) || cleanStr(entry.name);
    const [, last] = extractFirstAndLastName(full);
    if (last && keyFor(last) === targetKey) {
      lastNameMatches.push({ id, entry });
    }
  }
  recordTier('last_name', lastNameMatches);

  // 6. First name match (from fullName, or name if fullName is unset)
  const firstNameMatches = [];
  for (const [id, entry] of candidateEntries) {
    const full = cleanStr(entry.fullName) || cleanStr(entry.name);
    const [first] = extractFirstAndLastName(full);
    if (first && keyFor(first) === targetKey) {
      firstNameMatches.push({ id, entry });
    }
  }
  recordTier('first_name', firstNameMatches);

  // 7. Display name fallback (e.g., short WhatsApp pushName distinct from fullName/first/last)
  const displayNameMatches = [];
  for (const [id, entry] of candidateEntries) {
    if (entry.name && keyFor(entry.name) === targetKey) {
      displayNameMatches.push({ id, entry });
    }
  }
  recordTier('display_name', displayNameMatches);

  return {
    query: target,
    chatId: cleanGroup,
    winningTier,
    matches: winningMatches,
    allTierMatches
  };
}

function findAllIdsByNameOrAlias(nameOrAlias, chatId = null) {
  return findMatchesByTier(nameOrAlias, chatId).matches;
}

function explainNameResolution(nameOrAlias, chatId = null) {
  return findMatchesByTier(nameOrAlias, chatId);
}

function findIdByNameOrAlias(nameOrAlias, chatId = null) {
  const matches = findAllIdsByNameOrAlias(nameOrAlias, chatId);
  return matches.length > 0 ? matches[0] : null;
}

/**
 * Adds an alias for a player identified by display name, full name, existing alias, or ID.
 * When chatId is a group JID and options.global !== true, stores the alias in data/names/<chatId>.json.
 */
function addAliasForPlayer(nameOrId, alias, optionalJid = null, chatId = null, options = {}) {
  const cleanTarget = cleanStr(nameOrId);
  const cleanAlias = cleanStr(alias);
  if (!cleanTarget || !cleanAlias) return null;

  const cleanGroup = options?.global !== true ? normalizeGroupJid(chatId) : null;
  let match = null;
  if (optionalJid) {
    match = findIdByNameOrAlias(optionalJid, chatId);
  }
  if (!match) {
    const nameMatches = findAllIdsByNameOrAlias(cleanTarget, chatId);
    if (optionalJid) {
      const optCanon = resolveCanonicalId(optionalJid, store);
      const compatible = nameMatches.find((m) =>
        m.id === optCanon || !m.id.endsWith('@lid') || !optCanon?.endsWith('@lid')
      );
      if (compatible && nameMatches.length === 1) {
        match = compatible;
      }
    } else if (nameMatches.length > 0) {
      match = nameMatches[0];
    }
  }

  if (match) {
    const existing = store[match.id];
    if (cleanGroup) {
      ensureMemberInGroupStore(match.id, cleanGroup, [], existing.name);
      const entryGroupAdded = ensureGroupInEntry(existing, cleanGroup);
      const roster = groupStores.get(cleanGroup);
      if (!Array.isArray(roster[match.id].aliases)) roster[match.id].aliases = [];
      const gAliases = roster[match.id].aliases;
      if (keyFor(existing.name) !== keyFor(cleanAlias) && !gAliases.some((x) => keyFor(x) === keyFor(cleanAlias))) {
        gAliases.push(cleanAlias);
      }
      saveGroupStore(cleanGroup);
      if (entryGroupAdded) save();
      return {
        id: match.id,
        name: existing.name,
        fullName: existing.fullName || existing.name || 'Player',
        aliases: getEffectiveAliases(existing, cleanGroup, match.id),
        groupAliases: getGroupAliases(existing, cleanGroup, match.id),
        globalAliases: Array.isArray(existing.aliases) ? [...existing.aliases] : [],
        scope: 'group',
        groupId: cleanGroup,
        pn: existing.pn || null
      };
    } else {
      if (!Array.isArray(existing.aliases)) existing.aliases = [];
      if (keyFor(existing.name) !== keyFor(cleanAlias) && !existing.aliases.some((x) => keyFor(x) === keyFor(cleanAlias))) {
        existing.aliases.push(cleanAlias);
        save();
      }
      return {
        id: match.id,
        name: existing.name,
        fullName: existing.fullName || existing.name || 'Player',
        aliases: getEffectiveAliases(existing, chatId, match.id),
        groupAliases: cleanGroup ? getGroupAliases(existing, cleanGroup, match.id) : [],
        globalAliases: [...existing.aliases],
        scope: 'global',
        groupId: null,
        pn: existing.pn || null
      };
    }
  }

  const primaryKey = resolveCanonicalId(optionalJid || cleanTarget, store);
  const newEntry = {
    name: cleanTarget,
    fullName: cleanTarget,
    pn: optionalJid && optionalJid.endsWith('@s.whatsapp.net') ? optionalJid : null,
    aliases: cleanGroup ? [] : [cleanAlias],
    groups: cleanGroup ? [cleanGroup] : []
  };
  store[primaryKey] = newEntry;
  save();
  if (cleanGroup) {
    ensureMemberInGroupStore(primaryKey, cleanGroup, [cleanAlias], cleanTarget);
    saveGroupStore(cleanGroup);
  }
  return {
    id: primaryKey,
    name: cleanTarget,
    fullName: cleanTarget,
    aliases: [cleanAlias],
    groupAliases: cleanGroup ? [cleanAlias] : [],
    globalAliases: cleanGroup ? [] : [cleanAlias],
    scope: cleanGroup ? 'group' : 'global',
    groupId: cleanGroup,
    pn: newEntry.pn
  };
}

/**
 * Removes an alias for a player identified by display name, full name, existing alias, or ID.
 */
function removeAliasForPlayer(nameOrId, alias, chatId = null, options = {}) {
  const cleanAlias = cleanStr(alias || nameOrId);
  const cleanTarget = alias ? cleanStr(nameOrId) : null;
  const aliasKey = keyFor(cleanAlias);
  const cleanGroup = options?.global !== true ? normalizeGroupJid(chatId) : null;

  if (!cleanAlias) return null;

  const tryRemoveGroupAlias = (id, entry) => {
    if (!entry) return null;
    if (!cleanGroup) return null;
    const roster = groupStores.get(cleanGroup);
    if (roster && roster[id]) {
      let groupRemoved = false;
      if (Array.isArray(roster[id].aliases)) {
        const beforeLen = roster[id].aliases.length;
        roster[id].aliases = roster[id].aliases.filter((a) => keyFor(a) !== aliasKey);
        if (roster[id].aliases.length !== beforeLen) {
          if (roster[id].aliases.length === 0) {
            delete roster[id].aliases;
          }
          groupRemoved = true;
        }
      }
      if (roster[id].memberTag && keyFor(roster[id].memberTag) === aliasKey) {
        delete roster[id].memberTag;
        groupRemoved = true;
      }
      if (groupRemoved) {
        saveGroupStore(cleanGroup);
        return {
          id,
          name: entry.name,
          fullName: entry.fullName || entry.name || 'Player',
          aliases: getEffectiveAliases(entry, cleanGroup, id),
          groupAliases: getGroupAliases(entry, cleanGroup, id),
          globalAliases: Array.isArray(entry.aliases) ? [...entry.aliases] : [],
          scope: 'group',
          groupId: cleanGroup,
          pn: entry.pn || null,
          removed: cleanAlias
        };
      }
    }
    return null;
  };

  const tryRemoveGlobalAlias = (id, entry) => {
    if (!entry) return null;
    if (!options?.groupOnly && Array.isArray(entry.aliases)) {
      const beforeLen = entry.aliases.length;
      entry.aliases = entry.aliases.filter((a) => keyFor(a) !== aliasKey);
      if (entry.aliases.length !== beforeLen) {
        save();
        return {
          id,
          name: entry.name,
          fullName: entry.fullName || entry.name || 'Player',
          aliases: getEffectiveAliases(entry, chatId, id),
          groupAliases: cleanGroup ? getGroupAliases(entry, cleanGroup, id) : [],
          globalAliases: [...entry.aliases],
          scope: 'global',
          groupId: null,
          pn: entry.pn || null,
          removed: cleanAlias
        };
      }
    }
    return null;
  };

  const tryRemoveFromEntry = (id, entry) => tryRemoveGroupAlias(id, entry) || tryRemoveGlobalAlias(id, entry);

  if (cleanTarget) {
    const match = findIdByNameOrAlias(cleanTarget, chatId);
    if (!match) return null;
    return tryRemoveFromEntry(match.id, store[match.id]);
  }

  // Search across candidate entries (scoped to chatId if group membership is available)
  if (cleanGroup) {
    for (const [id, entry] of Object.entries(store)) {
      if (chatId && !isEntryAllowedInChat(entry, id, chatId)) continue;
      const res = tryRemoveGroupAlias(id, entry);
      if (res) return res;
    }
  }
  if (!options?.groupOnly) {
    for (const [id, entry] of Object.entries(store)) {
      if (chatId && !isEntryAllowedInChat(entry, id, chatId)) continue;
      const res = tryRemoveGlobalAlias(id, entry);
      if (res) return res;
    }
  }

  return null;
}

/**
 * Sets, updates, or clears a member's WhatsApp group member tag (scoped strictly to chatId).
 * Preserves manually added group/global aliases and ignores older/stale tag updates.
 */
function setGroupMemberTag(id, chatId, memberTag, options = {}) {
  const cleanGroup = normalizeGroupJid(chatId);
  const rawId = cleanStr(id).replace(/^@+/, '').replace(/:\d+@/, '@');
  const cleanPn = cleanStr(options?.pn).replace(/^@+/, '').replace(/:\d+@/, '@') ||
    (rawId.endsWith('@s.whatsapp.net') ? rawId : '');
  if (!cleanGroup || !rawId || isTenbot(rawId) || (cleanPn && isTenbot(cleanPn))) {
    return { changed: false };
  }

  const cleanTag = cleanStr(memberTag);
  if (cleanTag && isTenbot(cleanTag)) {
    return { changed: false };
  }

  let targetKey = rawId.endsWith('@lid')
    ? rawId
    : (cleanPn ? (getLidByPn(cleanPn, store) || resolveCanonicalId(rawId, store)) : resolveCanonicalId(rawId, store));
  if (!targetKey || isTenbot(targetKey)) {
    return { changed: false };
  }

  if (!store[targetKey]) {
    if (store[rawId]) {
      targetKey = rawId;
    } else if (!cleanTag) {
      const existingRoster = groupStores.get(cleanGroup);
      if (!existingRoster || (!existingRoster[targetKey] && !existingRoster[rawId])) {
        return { changed: false };
      }
    } else {
      const fallbackName = cleanStr(options?.pushName);
      setName(targetKey, (!fallbackName || isTenbot(fallbackName)) ? null : fallbackName, [], cleanPn || null);
    }
  } else if (cleanPn && targetKey.endsWith('@lid') && !store[targetKey].pn) {
    store[targetKey].pn = cleanPn;
    save();
  }

  const entry = store[targetKey];
  ensureMemberInGroupStore(targetKey, cleanGroup, [], entry?.name || '');
  if (entry && ensureGroupInEntry(entry, cleanGroup)) {
    save();
  }
  const roster = groupStores.get(cleanGroup);
  const gEntry = roster[targetKey];
  if (!gEntry) return { changed: false };

  const incomingTs = normalizeTagTimestampMs(
    options?.labelTimestamp ?? options?.timestamp ?? options?.messageTimestamp
  );
  const existingTs = normalizeTagTimestampMs(gEntry.memberTagTimestamp);
  const isChangeEvent = Boolean(options?.isChangeEvent);

  if (incomingTs !== null && existingTs !== null && incomingTs < existingTs) {
    return {
      changed: false,
      stale: true,
      id: targetKey,
      groupId: cleanGroup,
      memberTag: cleanStr(gEntry.memberTag) || null
    };
  }
  if (!isChangeEvent && !cleanStr(gEntry.memberTag) && existingTs !== null && (incomingTs === null || incomingTs <= existingTs)) {
    return {
      changed: false,
      stale: true,
      id: targetKey,
      groupId: cleanGroup,
      memberTag: null
    };
  }

  const prevTag = cleanStr(gEntry.memberTag) || null;
  let changed = false;
  if (cleanTag) {
    if (prevTag !== cleanTag) {
      gEntry.memberTag = cleanTag;
      changed = true;
    }
  } else if (prevTag) {
    delete gEntry.memberTag;
    changed = true;
  }

  const tsUpdated = incomingTs !== null && (existingTs === null || incomingTs > existingTs);
  if (tsUpdated) {
    gEntry.memberTagTimestamp = incomingTs;
  }

  if (changed || tsUpdated) {
    saveGroupStore(cleanGroup);
  }

  return {
    changed,
    id: targetKey,
    groupId: cleanGroup,
    previousTag: prevTag,
    memberTag: cleanTag || null
  };
}

/**
 * Returns all registered name entries as an array: [{ id, name, fullName, pn, aliases }]
 */
/**
 * Resolves any name, canonical display name, alias, JID, or phone number to the player's full name.
 * If names.json has a fullName with multiple words, returns it.
 * If fullName is missing or single word, checks ratings.json for tennisRecordUrl playername.
 * If not found, returns the cleaned original name.
 */
function resolveFullName(nameOrAlias, chatId = null) {
  if (!nameOrAlias || typeof nameOrAlias !== 'string') return nameOrAlias;
  const clean = nameOrAlias.trim();
  if (!clean) return clean;

  const match = findIdByNameOrAlias(clean, chatId);
  if (match) {
    const entry = match.entry;
    if (entry) {
      if (entry.fullName && entry.fullName.trim().includes(' ')) {
        return entry.fullName.trim();
      }
      // Check ratings.json for tennisRecordUrl playername
      try {
        const ratingsFile = path.join(DATA_DIR, 'ratings.json');
        if (fs.existsSync(ratingsFile)) {
          const ratingsData = JSON.parse(fs.readFileSync(ratingsFile, 'utf8'));
          const r = ratingsData.players && (ratingsData.players[match.id] || (entry.pn && ratingsData.players[entry.pn]));
          if (r && r.tennisRecordUrl) {
            const pMatch = r.tennisRecordUrl.match(/playername=([^&]+)/i);
            if (pMatch) {
              const decoded = decodeURIComponent(pMatch[1].replace(/\+/g, ' ')).trim();
              if (decoded.includes(' ')) {
                return decoded;
              }
            }
          }
        }
      } catch (e) {}

      return entry.fullName || entry.name || clean;
    }
  }

  // Check if clean matches any tennisRecordUrl playername directly
  try {
    const ratingsFile = path.join(DATA_DIR, 'ratings.json');
    if (fs.existsSync(ratingsFile)) {
      const ratingsData = JSON.parse(fs.readFileSync(ratingsFile, 'utf8'));
      for (const [, r] of Object.entries(ratingsData.players || {})) {
        if (r && r.tennisRecordUrl) {
          const pMatch = r.tennisRecordUrl.match(/playername=([^&]+)/i);
          if (pMatch) {
            const decoded = decodeURIComponent(pMatch[1].replace(/\+/g, ' ')).trim();
            if (keyFor(decoded) === keyFor(clean) || keyFor(decoded).startsWith(keyFor(clean) + ' ')) {
              return decoded;
            }
          }
        }
      }
    }
  } catch (e) {}

  return clean;
}

function getAllEntries(chatId = null) {
  const cleanGroup = normalizeGroupJid(chatId);
  const entries = [];
  for (const [id, entry] of Object.entries(store)) {
    if (isTenbot(id) || isTenbot(entry?.name) || isTenbot(entry?.fullName) || isTenbot(entry?.pn)) {
      continue;
    }
    if (chatId && !isEntryAllowedInChat(entry, id, chatId)) {
      continue;
    }
    const memberTag = cleanGroup ? getGroupMemberTag(entry, cleanGroup, id) : null;
    entries.push({
      id,
      name: entry.name,
      fullName: entry.fullName || entry.name || 'Player',
      pn: entry.pn || null,
      aliases: getEffectiveAliases(entry, cleanGroup, id),
      globalAliases: Array.isArray(entry.aliases) ? [...entry.aliases] : [],
      ...(cleanGroup ? { groupAliases: getGroupAliases(entry, cleanGroup, id) } : {}),
      ...(memberTag ? { memberTag } : {}),
      groups: buildComputedGroupsMapForId(id)
    });
  }
  return entries;
}

module.exports = {
  load,
  reload,
  save,
  getName,
  getEntry,
  getFullName,
  getDisplayName,
  setFullName,
  getAliases,
  getPnByLid,
  getLidByPn,
  setName,
  setMapping,
  addAlias,
  removeAlias,
  addAliasForPlayer,
  removeAliasForPlayer,
  findIdByNameOrAlias,
  findAllIdsByNameOrAlias,
  explainNameResolution,
  defaultMissingFullNames,
  getAllEntries,
  setGroupMembers,
  addGroupMember,
  removeEntry,
  removeName: removeEntry,
  removeGroupMember,
  addGroupToEntry,
  removeGroupFromEntry,
  syncAllowedGroups,
  getGroupsForPlayer,
  getGroupMembers,
  getGroupRoster,
  getAllGroupMemberships,
  isMemberOfAnyGroup,
  isMemberOfGroup,
  hasGroupRoster,
  isEntryAllowedInChat,
  isIdAllowedInChat,
  resolveCanonicalId,
  resolveFullName,
  extractFirstAndLastName,
  getEffectiveAliases,
  getGroupAliases,
  getGroupMemberTag,
  setGroupMemberTag,
  keyFor,
  DATA_DIR,
  NAMES_FILE,
  NAMES_GROUPS_DIR,
  getGroupFilePath,
  isTenbot
};
