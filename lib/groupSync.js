/**
 * Group Membership Synchronizer
 * -----------------------------
 * Keeps namesStore, ratings, and playerActivity synchronized with WhatsApp group membership.
 *
 * Handles:
 * - Real-time join events (action === 'add'): adds member to names, ratings, and activity.
 * - Real-time leave events (action === 'remove'): removes member from per-group activity for the left group,
 *   and from global names & ratings if they are no longer in any other allowed group.
 * - Full reconciliation (syncGroupMembership): adds current group members and prunes non-members
 *   across namesStore, ratings, and playerActivity.
 */

const { jidNormalizedUser } = require('@whiskeysockets/baileys');
const namesStore = require('./names');
const ratings = require('./ratings');
const playerActivity = require('./playerActivity');
const groupsConfig = require('./groupsConfig');
const groupCommands = require('./commands/groupCommands');

/**
 * Formats a rating for log output, tolerating missing values.
 */
function fmtRating(rating) {
  return (rating === null || rating === undefined || Number.isNaN(Number(rating)))
    ? 'n/a'
    : ratings.formatRating(rating);
}

/**
 * Builds a compact "id / pn / lid" descriptor for log lines.
 */
function describeIds({ id, pn, lid }) {
  const parts = [];
  if (id) parts.push(`id: ${id}`);
  if (pn && pn !== id) parts.push(`pn: ${pn}`);
  if (lid && lid !== id) parts.push(`lid: ${lid}`);
  return parts.join(', ') || 'no ids';
}

/**
 * Summarizes an activity entry's last-seen info for log output.
 */
function describeActivity(entry) {
  if (!entry) return 'no entry';
  const latest = playerActivity.computeLatest(entry.played, entry.voted, entry.messaged);
  const when = playerActivity.formatActivityDate(latest.time, { showTime: false });
  const weeks = entry.weekly ? Object.keys(entry.weekly).length : 0;
  return `status: ${entry.status || 'active'}, last ${latest.type || 'activity'}: ${when}, weeks tracked: ${weeks}`;
}

/**
 * Checks whether an identifier belongs to any allowed group currently tracked.
 * Optionally excludes a specific groupId that the member is leaving.
 */
function isMemberOfAnyAllowedGroup(idOrPn, excludeGroupId = null) {
  if (!idOrPn) return false;
  const groupMemberships = namesStore.getAllGroupMemberships ? namesStore.getAllGroupMemberships() : null;
  if (!groupMemberships || groupMemberships.size === 0) return false;

  for (const [chatId, set] of groupMemberships.entries()) {
    if (excludeGroupId && chatId === excludeGroupId) continue;
    if (set && set.size > 0 && groupsConfig.isGroupAllowed(chatId)) {
      if (namesStore.isMemberOfGroup(chatId, idOrPn, true)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Handles participant updates (add / remove) for an allowed group.
 */
async function handleParticipantsUpdate(sock, { id, participants, action }, recordNameFn = null) {
  if (!id || !Array.isArray(participants) || participants.length === 0) return;

  // Only manage membership for allowed groups
  if (!groupsConfig.isGroupAllowed(id)) {
    return;
  }

  if (action === 'add') {
    // 1. Fetch fresh metadata from WhatsApp if sock is available
    let metadata = null;
    if (sock && typeof sock.groupMetadata === 'function') {
      try {
        metadata = await sock.groupMetadata(id);
        if (metadata) {
          groupCommands.getGroupMetadataCache().set(id, metadata);
        }
      } catch (err) {
        console.warn(`[group-sync] Could not fetch fresh metadata for ${id} on participant add:`, err.message);
      }
    }
    if (!metadata) {
      metadata = groupCommands.getGroupMetadataCache().get(id);
    }

    const groupParticipants = metadata?.participants || [];

    for (const p of participants) {
      const pJid = typeof p === 'string' ? p : (p.id || p.jid);
      if (!pJid || namesStore.isTenbot(pJid)) continue;

      const pObj = groupParticipants.find(
        (gp) => gp.id === pJid || gp.jid === pJid || gp.lid === pJid
      ) || (typeof p === 'object' ? p : { id: pJid });

      const rawPn = pObj.id || pObj.jid;
      const rawLid = pObj.lid;
      const pn = rawPn && rawPn.endsWith('@s.whatsapp.net') ? jidNormalizedUser(rawPn) : null;
      const lid = rawLid && rawLid.endsWith('@lid') ? jidNormalizedUser(rawLid) : (rawPn && rawPn.endsWith('@lid') ? jidNormalizedUser(rawPn) : null);
      const name = pObj.name || pObj.notify || pObj.verifiedName || null;

      // Add to in-memory group membership
      namesStore.addGroupMember(id, pObj);

      // Add to namesStore
      if (pn && lid && pn !== lid) {
        namesStore.setMapping(lid, pn, name);
      } else {
        namesStore.setName(lid || pn || pJid, name, [], pn);
      }
      if (typeof namesStore.addGroupToEntry === 'function') {
        namesStore.addGroupToEntry(lid || pn || pJid, id);
      }

      if (name && recordNameFn) {
        if (pn) recordNameFn(pn, name);
        if (lid) recordNameFn(lid, name);
      }

      const canonicalId = lid || pn || pJid;
      const resolvedName = name || namesStore.getName(canonicalId) || canonicalId;

      // Add to ratings
      let ratingInfo;
      const existingRating = ratings.findPlayer(resolvedName, canonicalId, null, id);
      if (!groupsConfig.isTennisRecordEnabled(id)) {
        ratingInfo = existingRating
          ? `kept existing ${fmtRating(existingRating.entry?.rating)} (key: ${existingRating.key})`
          : 'skipped (external rating lookups disabled for group)';
      } else if (!existingRating) {
        await ratings.ensureRated([{ name: resolvedName, jid: pn, lid }], { chatId: id });
        const addedRating = ratings.findPlayer(resolvedName, canonicalId, null, id);
        ratingInfo = addedRating
          ? `added ${fmtRating(addedRating.entry?.rating)} (key: ${addedRating.key}` +
            `${addedRating.entry?.tennisRecord === false ? ', no rating profile match' : ''}` +
            `${addedRating.entry?.tennisRecordLocation ? `, ${addedRating.entry.tennisRecordLocation}` : ''})`
          : 'not added (unnamed player)';
      } else {
        ratingInfo = `kept existing ${fmtRating(existingRating.entry?.rating)} (key: ${existingRating.key})`;
      }

      // Add to playerActivity
      const priorActivity = playerActivity.load(id)[canonicalId];
      const activityEntry = playerActivity.addPlayerActivity(canonicalId, id, resolvedName);
      const activityInfo = !activityEntry
        ? 'not added'
        : priorActivity
          ? `kept existing (${describeActivity(activityEntry)})`
          : `added (${describeActivity(activityEntry)})`;

      console.log(
        `[group-sync] + joined ${id}: "${resolvedName}" | names: ${describeIds({ id: canonicalId, pn, lid })}` +
        `${name ? '' : ' (no display name from WhatsApp)'} | ratings: ${ratingInfo} | activity: ${activityInfo}`
      );
    }
  } else if (action === 'remove') {
    // Invalidate cached metadata so subsequent checks don't see departed members
    groupCommands.getGroupMetadataCache().delete(id);

    for (const p of participants) {
      const pJid = typeof p === 'string' ? p : (p.id || p.jid);
      if (!pJid || namesStore.isTenbot(pJid)) continue;

      const resolvedName = namesStore.getName(pJid) || namesStore.getFullName(pJid);
      const canonicalId = namesStore.resolveCanonicalId(pJid);
      const lid = namesStore.getLidByPn(pJid) || (pJid.endsWith('@lid') ? pJid : null);
      const pn = namesStore.getPnByLid(pJid) || (pJid.endsWith('@s.whatsapp.net') ? pJid : null);

      // Remove from this group's membership in memory
      namesStore.removeGroupMember(id, pJid);
      if (canonicalId && canonicalId !== pJid) namesStore.removeGroupMember(id, canonicalId);
      if (lid && lid !== pJid) namesStore.removeGroupMember(id, lid);
      if (pn && pn !== pJid) namesStore.removeGroupMember(id, pn);

      // Check if player still belongs to any other allowed group
      const stillInAny =
        isMemberOfAnyAllowedGroup(pJid, id) ||
        (canonicalId && isMemberOfAnyAllowedGroup(canonicalId, id)) ||
        (lid && isMemberOfAnyAllowedGroup(lid, id)) ||
        (pn && isMemberOfAnyAllowedGroup(pn, id));

      // Always remove from per-group playerActivity for the group they left
      const groupActStore = playerActivity.load(id);
      const priorActivity = groupActStore[canonicalId || pJid]
        || (resolvedName ? groupActStore[resolvedName.toLowerCase()] : null);
      let activityRemoved = false;
      for (const key of [canonicalId, lid, pn, pJid, resolvedName]) {
        if (key && playerActivity.removePlayerActivity(key, id)) activityRemoved = true;
      }

      if (!stillInAny) {
        // Capture pre-removal details so the log can report what was actually dropped
        const priorRating = ratings.findPlayer(resolvedName || pJid, canonicalId || pJid, null, id);
        const priorRatingValue = priorRating?.entry?.rating;
        const priorNameEntry = namesStore.load()[canonicalId || pJid];

        // Remove from ratings
        let ratingsRemoved = false;
        for (const key of [canonicalId, lid, pn, pJid, resolvedName]) {
          if (key && ratings.removeRating(key, null, id)) ratingsRemoved = true;
        }

        // Remove from namesStore
        let namesRemoved = namesStore.removeEntry(pJid);
        for (const key of [canonicalId, lid, pn]) {
          if (key && namesStore.removeEntry(key)) namesRemoved = true;
        }

        console.log(
          `[group-sync] - left ${id}: "${resolvedName || pJid}" (not in any other allowed group) | ` +
          `names: ${namesRemoved ? `removed (${describeIds({ id: canonicalId || pJid, pn, lid })}` +
            `${priorNameEntry?.fullName && priorNameEntry.fullName !== priorNameEntry.name ? `, full: ${priorNameEntry.fullName}` : ''}` +
            `${priorNameEntry?.aliases?.length ? `, aliases: ${priorNameEntry.aliases.join(', ')}` : ''})` : 'no entry'} | ` +
          `ratings: ${ratingsRemoved ? `removed ${fmtRating(priorRatingValue)}${priorRating?.key ? ` (key: ${priorRating.key})` : ''}` : 'no entry'} | ` +
          `activity: ${activityRemoved ? `removed (${describeActivity(priorActivity)})` : 'no entry'}`
        );
      } else {
        console.log(`[group-sync] Member "${resolvedName || pJid}" left group ${id} (removed group activity; remains in another allowed group, kept in names/ratings).`);
      }
    }

    // Refresh metadata cache if sock available
    if (sock && typeof sock.groupMetadata === 'function') {
      try {
        const fresh = await sock.groupMetadata(id);
        if (fresh) groupCommands.getGroupMetadataCache().set(id, fresh);
      } catch (err) {}
    }
  }
}

/**
 * Performs a full reconciliation of namesStore, ratings, and playerActivity
 * against active WhatsApp group participants in all allowed groups.
 */
async function syncGroupMembership(sock, targetGroupId = null) {
  const result = {
    syncedGroups: [],
    totalMembers: 0,
    added: { names: 0, ratings: 0, activity: 0 },
    removed: { names: 0, ratings: 0, activity: 0 }
  };

  // Determine allowed groups to introspect
  const allowedGroupIds = [];
  const configuredAllowedGroupIds = new Set();
  const participatingGroupIds = new Set();
  let fetchAllSucceeded = false;
  const rawCfg = groupsConfig.loadRawConfig();
  if (rawCfg?.groups) {
    for (const [key, gVal] of Object.entries(rawCfg.groups)) {
      const jid = key.endsWith('@g.us') ? key : groupsConfig.getGroupJid(key);
      if (jid && groupsConfig.isGroupAllowed(jid, gVal?.name)) {
        configuredAllowedGroupIds.add(jid);
      }
    }
  }
  if (targetGroupId) {
    if (!groupsConfig.isGroupAllowed(targetGroupId)) {
      return { ...result, error: `Group "${targetGroupId}" is not in the allowed groups list.` };
    }
    allowedGroupIds.push(targetGroupId);
  } else {
    // 1. Fetch from sock if possible
    if (sock && typeof sock.groupFetchAllParticipating === 'function') {
      try {
        const allGroups = await sock.groupFetchAllParticipating();
        fetchAllSucceeded = true;
        for (const [gId, gMeta] of Object.entries(allGroups || {})) {
          participatingGroupIds.add(gId);
          if (groupsConfig.isGroupAllowed(gId, gMeta?.subject)) {
            allowedGroupIds.push(gId);
            groupCommands.getGroupMetadataCache().set(gId, gMeta);
          }
        }
      } catch (err) {
        console.warn('[group-sync] Could not fetch all participating groups:', err.message);
      }
    }

    // 2. Fallback to groups.json configured groups
    for (const jid of configuredAllowedGroupIds) {
      if (!allowedGroupIds.includes(jid)) {
        allowedGroupIds.push(jid);
      }
    }
  }

  if (allowedGroupIds.length === 0) {
    return { ...result, error: 'No allowed groups found to synchronize.' };
  }

  // Collect metadata and participants for each allowed group
  const allCurrentMembers = new Map(); // canonicalId -> { pn, lid, name, pObj }
  const memberGroups = new Map(); // canonicalId -> Set<groupJid>
  const allMemberIdentifiers = new Set();
  const groupMembersMap = new Map(); // groupJid -> { members: Map<canonicalId, info>, identifiers: Set<string> }
  const failedGroupIds = [];
  const priorTargetIdentifiers = new Set();
  if (targetGroupId) {
    const prevSet = typeof namesStore.getGroupMembers === 'function' ? namesStore.getGroupMembers(targetGroupId) : null;
    if (prevSet) {
      for (const ident of prevSet) priorTargetIdentifiers.add(String(ident).toLowerCase().trim());
    }
    const prevRoster = typeof namesStore.getGroupRoster === 'function' ? namesStore.getGroupRoster(targetGroupId) : null;
    if (prevRoster && typeof prevRoster === 'object') {
      for (const rKey of Object.keys(prevRoster)) {
        priorTargetIdentifiers.add(rKey.toLowerCase().trim());
        priorTargetIdentifiers.add(rKey.split('@')[0].toLowerCase().trim());
      }
    }
    const prevAct = playerActivity.load(targetGroupId) || {};
    for (const [aKey, aVal] of Object.entries(prevAct)) {
      priorTargetIdentifiers.add(aKey.toLowerCase().trim());
      priorTargetIdentifiers.add(aKey.split('@')[0].toLowerCase().trim());
      if (aVal?.name) priorTargetIdentifiers.add(aVal.name.toLowerCase().trim());
    }
  }

  for (const gId of allowedGroupIds) {
    let metadata = null;
    let fetchError = false;
    if (sock && typeof sock.groupMetadata === 'function') {
      try {
        metadata = await sock.groupMetadata(gId);
        if (metadata) {
          groupCommands.getGroupMetadataCache().set(gId, metadata);
        }
      } catch (err) {
        fetchError = true;
        console.warn(`[group-sync] Could not fetch groupMetadata for ${gId}:`, err.message);
      }
    }
    if (!metadata) {
      metadata = groupCommands.getGroupMetadataCache().get(gId);
    }

    if (!metadata || !Array.isArray(metadata.participants)) {
      if (fetchError || participatingGroupIds.has(gId) || !fetchAllSucceeded) {
        failedGroupIds.push(gId);
      }
      continue;
    }

    result.syncedGroups.push({ id: gId, subject: metadata.subject, memberCount: metadata.participants.length });
    namesStore.setGroupMembers(gId, metadata.participants);
    if (!groupMembersMap.has(gId)) {
      groupMembersMap.set(gId, { members: new Map(), identifiers: new Set() });
    }
    const gEntry = groupMembersMap.get(gId);

    for (const p of metadata.participants) {
      const rawPn = p.id || p.jid;
      const rawLid = p.lid;
      if (namesStore.isTenbot(rawPn) || namesStore.isTenbot(rawLid)) continue;

      const pn = rawPn && rawPn.endsWith('@s.whatsapp.net') ? jidNormalizedUser(rawPn) : null;
      const lid = rawLid && rawLid.endsWith('@lid') ? jidNormalizedUser(rawLid) : (rawPn && rawPn.endsWith('@lid') ? jidNormalizedUser(rawPn) : null);
      const name = p.name || p.notify || p.verifiedName || null;

      const canonical = lid || pn || rawPn;
      if (canonical) {
        const memberInfo = { pn, lid, name, pObj: p };
        allCurrentMembers.set(canonical, memberInfo);
        gEntry.members.set(canonical, memberInfo);
        if (!memberGroups.has(canonical)) memberGroups.set(canonical, new Set());
        memberGroups.get(canonical).add(gId);

        if (pn) {
          allMemberIdentifiers.add(pn.toLowerCase());
          allMemberIdentifiers.add(pn.split('@')[0]);
          gEntry.identifiers.add(pn.toLowerCase());
          gEntry.identifiers.add(pn.split('@')[0]);
        }
        if (lid) {
          allMemberIdentifiers.add(lid.toLowerCase());
          allMemberIdentifiers.add(lid.split('@')[0]);
          gEntry.identifiers.add(lid.toLowerCase());
          gEntry.identifiers.add(lid.split('@')[0]);
        }
        if (name) {
          allMemberIdentifiers.add(name.toLowerCase().trim());
          gEntry.identifiers.add(name.toLowerCase().trim());
        }
      }
    }
  }

  result.totalMembers = allCurrentMembers.size;

  // Safety guard: if 0 participants were fetched, abort to avoid wiping stores
  if (allCurrentMembers.size === 0) {
    console.warn('[group-sync] 0 participants found across allowed groups. Aborting store pruning.');
    return { ...result, error: 'No participants retrieved from WhatsApp groups.' };
  }

  // 1. Add missing group members to namesStore, ratings, and playerActivity
  let hasUnmappedLidWithoutPn = false;
  let hasUnnamedLid = false;
  for (const [canonical, info] of allCurrentMembers.entries()) {
    const { pn, lid, name } = info;

    // namesStore
    const hadNameEntry = !!namesStore.getName(canonical);
    if (pn && lid && pn !== lid) {
      namesStore.setMapping(lid, pn, name);
    } else if (!namesStore.getName(canonical) || (name && namesStore.getName(canonical) === 'Player')) {
      namesStore.setName(canonical, name, [], pn);
    }
    if (!hadNameEntry && namesStore.getName(canonical)) {
      result.added.names++;
      console.log(
        `[group-sync] + names: "${namesStore.getName(canonical)}" (${describeIds({ id: canonical, pn, lid })})` +
        `${name ? '' : ' -- no display name from WhatsApp, stored as placeholder'}`
      );
    }
    if (typeof namesStore.addGroupToEntry === 'function') {
      for (const gId of memberGroups.get(canonical) || []) {
        namesStore.addGroupToEntry(canonical, gId);
      }
    }

    const registeredName = namesStore.getName(canonical);
    const registeredFullName = namesStore.getFullName(canonical);
    const registeredAliases = namesStore.getAliases(canonical);
    const registeredPn = (!pn && typeof namesStore.getPnByLid === 'function') ? namesStore.getPnByLid(canonical) : null;

    if (!pn && !registeredPn) hasUnmappedLidWithoutPn = true;
    if (!name && (!registeredName || registeredName === 'Player' || ratings.isPlaceholder(registeredName))) {
      hasUnnamedLid = true;
    }

    if (registeredName) allMemberIdentifiers.add(registeredName.toLowerCase().trim());
    if (registeredFullName) allMemberIdentifiers.add(registeredFullName.toLowerCase().trim());
    for (const a of registeredAliases) allMemberIdentifiers.add(a.toLowerCase().trim());
    if (registeredPn) {
      allMemberIdentifiers.add(registeredPn.toLowerCase().trim());
      allMemberIdentifiers.add(registeredPn.split('@')[0].toLowerCase().trim());
    }

    const dispName = registeredName || name || canonical;

    // ratings
    const memberGroupIds = [...(memberGroups.get(canonical) || [])];
    const trEnabledForMember = memberGroupIds.length > 0
      ? memberGroupIds.some((gId) => groupsConfig.isTennisRecordEnabled(gId))
      : groupsConfig.isTennisRecordEnabled(targetGroupId || null);
    if (trEnabledForMember && !ratings.findPlayer(dispName, lid || pn, null, targetGroupId || memberGroupIds[0] || null)) {
      await ratings.ensureRated([{ name: dispName, jid: pn, lid }], targetGroupId ? { chatId: targetGroupId } : {});
      const addedRating = ratings.findPlayer(dispName, lid || pn, null, targetGroupId || memberGroupIds[0] || null);
      if (addedRating) {
        result.added.ratings++;
        console.log(
          `[group-sync] + ratings: "${dispName}" ${fmtRating(addedRating.entry?.rating)} (key: ${addedRating.key}` +
          `${addedRating.entry?.tennisRecord === false ? ', no rating profile match' : ''}` +
          `${addedRating.entry?.tennisRecordLocation ? `, ${addedRating.entry.tennisRecordLocation}` : ''})`
        );
      } else {
        console.log(`[group-sync] ~ ratings: skipped "${dispName}" (${describeIds({ id: canonical, pn, lid })}) -- no rating entry created`);
      }
    }

    // Populate per-group identifiers for all groups this member belongs to
    for (const gId of memberGroupIds) {
      const gEntry = groupMembersMap.get(gId);
      if (!gEntry) continue;
      if (registeredName) gEntry.identifiers.add(registeredName.toLowerCase().trim());
      if (registeredFullName) gEntry.identifiers.add(registeredFullName.toLowerCase().trim());
      for (const a of registeredAliases) gEntry.identifiers.add(a.toLowerCase().trim());
      for (const ga of namesStore.getAliases(canonical, gId)) gEntry.identifiers.add(ga.toLowerCase().trim());
      if (registeredPn) {
        gEntry.identifiers.add(registeredPn.toLowerCase().trim());
        gEntry.identifiers.add(registeredPn.split('@')[0].toLowerCase().trim());
      }
    }
  }

  // 1b. Add missing members to per-group playerActivity
  for (const [gId, gEntry] of groupMembersMap.entries()) {
    const actData = playerActivity.load(gId);
    for (const [canonical, info] of gEntry.members.entries()) {
      const { pn, lid, name } = info;
      const dispName = namesStore.getName(canonical) || name || canonical;
      const actKey = lid || pn || canonical;
      if (!actData[actKey] && (!pn || !actData[pn]) && (!lid || !actData[lid]) && !actData[dispName.toLowerCase()]) {
        const activityEntry = playerActivity.addPlayerActivity(actKey, gId, dispName);
        if (activityEntry) {
          result.added.activity++;
          console.log(`[group-sync] + activity (${gId}): "${activityEntry.name}" (key: ${actKey}, ${describeActivity(activityEntry)})`);
        } else {
          console.log(`[group-sync] ~ activity (${gId}): skipped "${dispName}" (key: ${actKey}) -- no activity entry created`);
        }
      }
    }
  }

  // Determine whether it is safe to prune global names.json / ratings.json
  let canPruneGlobalStores = failedGroupIds.length === 0;
  const otherAllowedGroupIds = [];
  if (targetGroupId) {
    const seenOther = new Set();
    for (const gId of configuredAllowedGroupIds) {
      if (gId !== targetGroupId && !seenOther.has(gId)) {
        seenOther.add(gId);
        otherAllowedGroupIds.push(gId);
      }
    }
    const allTrackedMemberships = typeof namesStore.getAllGroupMemberships === 'function'
      ? namesStore.getAllGroupMemberships()
      : null;
    if (allTrackedMemberships) {
      for (const [gId, set] of allTrackedMemberships.entries()) {
        if (gId !== targetGroupId && !seenOther.has(gId) && set && set.size > 0 && groupsConfig.isGroupAllowed(gId)) {
          seenOther.add(gId);
          otherAllowedGroupIds.push(gId);
        }
      }
    }
    if (otherAllowedGroupIds.length > 0) {
      const allOtherGroupsHaveKnownMembers = otherAllowedGroupIds.every((gId) => {
        const s = typeof namesStore.getGroupMembers === 'function' ? namesStore.getGroupMembers(gId) : null;
        return Boolean(s && s.size > 0);
      });
      if (!allOtherGroupsHaveKnownMembers) {
        canPruneGlobalStores = false;
        console.warn(
          `[group-sync] Single-group sync for ${targetGroupId}: skipping global names/ratings pruning because other allowed group(s) have not been synced in memory.`
        );
      }
    }
  } else if (failedGroupIds.length > 0) {
    console.warn(
      `[group-sync] Skipping global names/ratings pruning because metadata was unavailable for ${failedGroupIds.length} group(s): ${failedGroupIds.join(', ')}`
    );
  }

  // 2. Prune non-members from namesStore
  const namesData = namesStore.load();

  // Snapshot display names before pruning so the ratings/activity logs below
  // can still name the entries they drop (rating entries store no name field).
  const nameByKey = new Map();
  for (const [k, v] of Object.entries(namesData)) {
    if (v?.name) {
      nameByKey.set(k.toLowerCase(), v.name);
      if (v.pn) nameByKey.set(v.pn.toLowerCase(), v.name);
    }
  }

  const belongsToOtherAllowedGroup = (idOrKey, extraIdentifiers = []) => {
    if (!targetGroupId || otherAllowedGroupIds.length === 0) return false;
    const candidates = [idOrKey, ...extraIdentifiers].filter(Boolean);
    for (const cand of candidates) {
      if (isMemberOfAnyAllowedGroup(cand, targetGroupId)) return true;
    }
    if (typeof namesStore.getGroupsForPlayer === 'function') {
      for (const cand of candidates) {
        const playerGroups = namesStore.getGroupsForPlayer(cand);
        if (Array.isArray(playerGroups) && playerGroups.some((gId) => gId !== targetGroupId && groupsConfig.isGroupAllowed(gId))) {
          return true;
        }
      }
    }
    return false;
  };

  const wasInTargetGroup = (idOrKey, extraIdentifiers = []) => {
    if (!targetGroupId || otherAllowedGroupIds.length === 0) return true;
    const candidates = [idOrKey, ...extraIdentifiers].filter(Boolean);
    for (const cand of candidates) {
      const lower = String(cand).toLowerCase().trim();
      const digits = lower.split('@')[0];
      if (priorTargetIdentifiers.has(lower) || (digits && priorTargetIdentifiers.has(digits))) {
        return true;
      }
    }
    return false;
  };

  if (canPruneGlobalStores) {
    for (const [k, v] of Object.entries(namesData)) {
      if (namesStore.isTenbot(k) || namesStore.isTenbot(v?.name)) continue;
      if (!wasInTargetGroup(k, [v?.pn, v?.name, v?.fullName])) continue;
      const kLower = k.toLowerCase().trim();
      const kDigits = k.split('@')[0];
      const nameLower = v?.name ? v.name.toLowerCase().trim() : null;
      const fullLower = v?.fullName ? v.fullName.toLowerCase().trim() : null;
      const pnLower = v?.pn ? v.pn.toLowerCase().trim() : null;
      const pnDigits = v?.pn ? v.pn.split('@')[0] : null;

      if (hasUnmappedLidWithoutPn && kLower.endsWith('@s.whatsapp.net')) {
        const canonical = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(k, namesData) : null;
        if (!canonical || canonical === k) continue;
      }

      const isPresent =
        allMemberIdentifiers.has(kLower) ||
        allMemberIdentifiers.has(kDigits) ||
        (nameLower && allMemberIdentifiers.has(nameLower)) ||
        (fullLower && allMemberIdentifiers.has(fullLower)) ||
        (pnLower && allMemberIdentifiers.has(pnLower)) ||
        (pnDigits && allMemberIdentifiers.has(pnDigits)) ||
        belongsToOtherAllowedGroup(k, [v?.pn, v?.name, v?.fullName]);

      if (!isPresent) {
        console.log(
          `[group-sync] - names: "${v?.name || k}" (key: ${k}${v?.pn ? `, pn: ${v.pn}` : ''}` +
          `${v?.fullName && v.fullName !== v.name ? `, full: ${v.fullName}` : ''}` +
          `${v?.aliases?.length ? `, aliases: ${v.aliases.join(', ')}` : ''}) -- not in any synced group`
        );
        delete namesData[k];
        result.removed.names++;
      }
    }
    if (result.removed.names > 0) {
      namesStore.save();
    }
    if (!targetGroupId && typeof namesStore.syncAllowedGroups === 'function') {
      namesStore.syncAllowedGroups(allowedGroupIds);
    }
    if (!targetGroupId && typeof playerActivity.syncAllowedGroups === 'function') {
      playerActivity.syncAllowedGroups(allowedGroupIds);
    }

    // 3. Prune non-members from ratings
    const ratingsObj = ratings.load();
    for (const [k, p] of Object.entries(ratingsObj.players || {})) {
      if (ratings.isPlaceholder(k) || (p?.name && ratings.isPlaceholder(p.name))) continue;
      if (!wasInTargetGroup(k, [p?.name])) continue;
      const kLower = k.toLowerCase().trim();
      const kDigits = k.split('@')[0];
      const pNameLower = p?.name ? p.name.toLowerCase().trim() : null;
      const canonical = typeof namesStore.resolveCanonicalId === 'function' ? namesStore.resolveCanonicalId(k, namesData) : null;
      if (namesData[k] || (canonical && namesData[canonical])) {
        continue;
      }
      if (hasUnmappedLidWithoutPn && kLower.endsWith('@s.whatsapp.net')) {
        if (!canonical || canonical === k) continue;
      }
      if (hasUnnamedLid && !kLower.includes('@')) {
        continue;
      }

      const isPresent =
        allMemberIdentifiers.has(kLower) ||
        allMemberIdentifiers.has(kDigits) ||
        (pNameLower && allMemberIdentifiers.has(pNameLower)) ||
        belongsToOtherAllowedGroup(k, [p?.name, canonical]);

      if (!isPresent) {
        console.log(
          `[group-sync] - ratings: "${p?.name || nameByKey.get(kLower) || k}" ${fmtRating(p?.rating)} (key: ${k}` +
          `${p?.locallyModified ? ', locally modified' : ''}` +
          `${p?.updatedAt ? `, updated: ${p.updatedAt}` : ''}) -- not in any synced group`
        );
        delete ratingsObj.players[k];
        result.removed.ratings++;
      }
    }
    if (result.removed.ratings > 0) {
      ratings.save();
    }
  }

  // 4. Prune non-members from per-group playerActivity
  for (const [gId, gEntry] of groupMembersMap.entries()) {
    const actObj = playerActivity.load(gId);
    let groupPruned = false;
    for (const [k, entry] of Object.entries(actObj || {})) {
      if (playerActivity.isTenbot(k) || (entry?.name && playerActivity.isTenbot(entry.name))) continue;
      const kLower = k.toLowerCase().trim();
      const kDigits = k.split('@')[0];
      const entryNameLower = entry?.name ? entry.name.toLowerCase().trim() : null;

      const isPresent =
        gEntry.identifiers.has(kLower) ||
        gEntry.identifiers.has(kDigits) ||
        (entryNameLower && gEntry.identifiers.has(entryNameLower));

      if (!isPresent) {
        console.log(
          `[group-sync] - activity (${gId}): "${entry?.name || nameByKey.get(kLower) || k}" (key: ${k}, ${describeActivity(entry)}) -- not in synced group`
        );
        delete actObj[k];
        result.removed.activity++;
        groupPruned = true;
      }
    }
    if (groupPruned) {
      playerActivity.save(gId);
    }
  }

  console.log(
    `[group-sync] Sync complete across ${result.syncedGroups.length} group(s) ` +
    `[${result.syncedGroups.map((g) => `${g.subject || g.id}: ${g.memberCount}`).join(', ')}], ${result.totalMembers} member(s): ` +
    `Added: (names: ${result.added.names}, ratings: ${result.added.ratings}, activity: ${result.added.activity}), ` +
    `Removed: (names: ${result.removed.names}, ratings: ${result.removed.ratings}, activity: ${result.removed.activity})`
  );

  return result;
}

module.exports = {
  handleParticipantsUpdate,
  syncGroupMembership,
  isMemberOfAnyAllowedGroup
};
