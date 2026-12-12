process.env.NODE_ENV = 'test';
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

const pollCommands = require('../lib/commands/poll');
const groupsConfig = require('../lib/groupsConfig');
const namesStore = require('../lib/names');
const ratings = require('../lib/ratings');
const pairHistory = require('../lib/pairHistory');
const playerActivity = require('../lib/playerActivity');

const {
  createMatchPoll,
  processPollVoteEvent,
  handleSetPollSlots
} = pollCommands;

function hashOpt(name) {
  return crypto.createHash('sha256').update(name).digest();
}

describe('Poll Full Group Notifications', () => {
  const originals = {};
  const CHAT_ID = '120363403838804497@g.us';
  const ADMIN_JID = 'admin@s.whatsapp.net';
  const BOT_JID = 'bot@s.whatsapp.net';

  beforeEach(() => {
    originals.ensureRated = ratings.ensureRated;
    originals.recordDraw = pairHistory.recordDraw;
    originals.recordPlayed = playerActivity.recordPlayed;
    originals.recordVoted = playerActivity.recordVoted;
    originals.getName = namesStore.getName;
    originals.resolveCanonicalId = namesStore.resolveCanonicalId;
    originals.getPnByLid = namesStore.getPnByLid;
    originals.isTenbot = namesStore.isTenbot;
    originals.getGroupConfig = groupsConfig.getGroupConfig;
    originals.getLineupGeneration = groupsConfig.getLineupGeneration;
    originals.isSuperAdmin = groupsConfig.isSuperAdmin;

    ratings.ensureRated = async () => {};
    pairHistory.recordDraw = () => {};
    playerActivity.recordPlayed = () => {};
    playerActivity.recordVoted = () => {};
    groupsConfig.isSuperAdmin = (jid) => jid === ADMIN_JID;

    const testPlayers = new Map([
      [ADMIN_JID, 'Alice'],
      ['p1@s.whatsapp.net', 'Alice'],
      ['p2@s.whatsapp.net', 'Bob'],
      ['p3@s.whatsapp.net', 'Charlie'],
      ['p4@s.whatsapp.net', 'Dave'],
      ['p5@s.whatsapp.net', 'Eve'],
      ['p6@s.whatsapp.net', 'Frank'],
      ['p7@s.whatsapp.net', 'Grace'],
      ['p8@s.whatsapp.net', 'Heidi'],
      ['p9@s.whatsapp.net', 'Ivan']
    ]);

    namesStore.getName = (jid) => testPlayers.get(jid) || originals.getName(jid);
    namesStore.resolveCanonicalId = (jid) => jid;
    namesStore.getPnByLid = (jid) => jid;
    namesStore.isTenbot = () => false;
  });

  afterEach(() => {
    ratings.ensureRated = originals.ensureRated;
    pairHistory.recordDraw = originals.recordDraw;
    playerActivity.recordPlayed = originals.recordPlayed;
    playerActivity.recordVoted = originals.recordVoted;
    namesStore.getName = originals.getName;
    namesStore.resolveCanonicalId = originals.resolveCanonicalId;
    namesStore.getPnByLid = originals.getPnByLid;
    namesStore.isTenbot = originals.isTenbot;
    groupsConfig.getGroupConfig = originals.getGroupConfig;
    groupsConfig.getLineupGeneration = originals.getLineupGeneration;
    groupsConfig.isSuperAdmin = originals.isSuperAdmin;
  });

  function createMockSock(sentMessages) {
    let seq = 1;
    return {
      user: { id: BOT_JID },
      groupMetadata: async () => ({
        participants: [{ id: ADMIN_JID, admin: 'admin' }]
      }),
      sendMessage: async (jid, content, opts) => {
        const id = `msg_${seq++}`;
        const rec = { id, jid, content, opts };
        sentMessages.push(rec);
        return {
          key: { id, remoteJid: jid, fromMe: true },
          message: content.poll
            ? {
                pollCreationMessage: {
                  name: content.poll.name,
                  options: content.poll.values.map((v) => ({ optionName: v })),
                  selectableOptionsCount: content.poll.selectableCount ?? 1
                }
              }
            : content
        };
      }
    };
  }

  function createContext() {
    return {
      activePolls: new Map(),
      messageStore: new Map(),
      latestPollIdByChat: new Map(),
      recurringPolls: new Map(),
      persistPolls: () => {}
    };
  }

  it('sends quoted poll-full message with roster for fixed poll in lineupGeneration=none, avoids duplicate, and notifies on unvote+refill', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, 4, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'none' }
    );
    const pollId = res.pollId;
    const pollState = ctx.activePolls.get(pollId);

    // 2 votes (3/4 with creator Alice) -> NOT full yet
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 3')] } }
    ], ctx);
    assert.equal(pollState.status, 'active');
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 0);

    // 3rd vote (Dave -> Player 4) -> 4/4 spots filled!
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);

    assert.equal(pollState.status, 'filled');
    const fullMsgs = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgs.length, 1);
    assert.match(fullMsgs[0].content.text, /4\/4 spots/);
    assert.match(fullMsgs[0].content.text, /Alice, Bob, Charlie, Dave/);
    assert.equal(fullMsgs[0].opts?.quoted?.key?.id, pollId);
    assert.equal(fullMsgs[0].opts?.quoted?.key?.fromMe, true);
    assert.ok(fullMsgs[0].opts?.quoted?.message?.pollCreationMessage);

    // Swapping slots while still full must NOT send another notification
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1400, vote: { selectedOptions: [hashOpt('Player 2')] } }
    ], ctx);
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 1);

    // Dave unvotes -> drops to active
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1500, vote: { selectedOptions: [] } }
    ], ctx);
    assert.equal(pollState.status, 'active');
    const reopenMsgs = sent.filter((m) => m.content?.text && /Poll is no longer full/i.test(m.content.text));
    assert.equal(reopenMsgs.length, 1);
    assert.match(reopenMsgs[0].content.text, /Dave dropped out/);
    assert.match(reopenMsgs[0].content.text, /3\/4 spots, 1 spot open/);
    assert.match(reopenMsgs[0].content.text, /Alice, Charlie, Bob|Alice, Bob, Charlie/);
    assert.equal(reopenMsgs[0].opts?.quoted?.key?.id, pollId);
    assert.equal(reopenMsgs[0].opts?.quoted?.key?.fromMe, true);

    // Eve fills Player 4 -> notifies again with updated roster!
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1600, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);
    const fullMsgsAfterRefill = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgsAfterRefill.length, 2);
    assert.match(fullMsgsAfterRefill[1].content.text, /Alice, Charlie, Bob, Eve|Alice, Bob, Charlie, Eve/);
  });

  it('sends poll-full message in fallback mode before lead time and does NOT send in filled mode when matchups auto-post', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    // 1. fallback mode (tomorrow 7pm -> before 30m lead time)
    const fbRes = await createMatchPoll(
      sock, CHAT_ID, 4, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'fallback', lineupLeadTime: 30 }
    );
    await processPollVoteEvent(sock, { id: fbRes.pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);
    assert.equal(ctx.activePolls.get(fbRes.pollId).status, 'filled');
    const fbFull = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fbFull.length, 1);

    // 2. filled mode -> auto-posts matchups, NO separate "Poll is full" message
    sent.length = 0;
    const ctx2 = createContext();
    const autoRes = await createMatchPoll(
      sock, CHAT_ID, 4, 'Tomorrow 8pm', 'tomorrow', '8pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx2, { lineupGeneration: 'filled' }
    );
    await processPollVoteEvent(sock, { id: autoRes.pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 2000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 2100, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 2200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx2);
    assert.equal(ctx2.activePolls.get(autoRes.pollId).status, 'resolved');
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 0);
    assert.ok(sent.some((m) => (m.content?.image && /Matchups/i.test(m.content?.caption || '')) || (m.content?.text && /Set 1|vs/i.test(m.content.text))));
  });

  it('sends poll-full message for non-standard player count (e.g. 6 spots) even when lineupGeneration=filled', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, 6, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { isOptIn: true, type: 'opt_in', lineupGeneration: 'filled' }
    );
    const updates = [1, 2, 3, 4, 5, 6].map((i) => ({
      pollUpdateMessageKey: { participant: `p${i}@s.whatsapp.net` },
      senderTimestampMs: 1000 + i * 10,
      vote: { selectedOptions: [hashOpt('Yes')] }
    }));
    await processPollVoteEvent(sock, { id: res.pollId, remoteJid: CHAT_ID }, updates, ctx);

    assert.equal(ctx.activePolls.get(res.pollId).status, 'filled');
    const fullMsgs = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgs.length, 1);
    assert.match(fullMsgs[0].content.text, /6\/6 spots/);
    assert.match(fullMsgs[0].content.text, /Alice, Bob, Charlie, Dave, Eve, Frank/);
  });

  it('sends poll-full message for capped opt-in poll (once even with excess waitlist votes) and skips uncapped opt-in polls', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    // Capped opt-in poll (4 spots, none)
    const cappedRes = await createMatchPoll(
      sock, CHAT_ID, 4, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, false, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { isOptIn: true, type: 'opt_in', lineupGeneration: 'none' }
    );
    for (let i = 1; i <= 4; i++) {
      await processPollVoteEvent(sock, { id: cappedRes.pollId, remoteJid: CHAT_ID }, [
        { pollUpdateMessageKey: { participant: `p${i}@s.whatsapp.net` }, senderTimestampMs: 1000 + i * 100, vote: { selectedOptions: [hashOpt('Yes')] } }
      ], ctx);
    }
    const fullMsgs = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgs.length, 1);
    assert.match(fullMsgs[0].content.text, /4\/4 spots/);
    assert.match(fullMsgs[0].content.text, /Alice, Bob, Charlie, Dave/);
    assert.equal(fullMsgs[0].opts?.quoted?.key?.id, cappedRes.pollId);

    // 5th waitlist vote arrives -> only waitlist warning, NO duplicate Poll is full message
    await processPollVoteEvent(sock, { id: cappedRes.pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1600, vote: { selectedOptions: [hashOpt('Yes')] } }
    ], ctx);
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 1);
    assert.equal(sent.filter((m) => m.content?.text && /slot limit for this match poll/i.test(m.content.text)).length, 1);

    // Uncapped opt-in poll -> never triggers Poll is full
    const uncappedRes = await createMatchPoll(
      sock, CHAT_ID, null, 'Tomorrow 8pm', 'tomorrow', '8pm',
      'Alice', ADMIN_JID, false, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { isOptIn: true, type: 'opt_in', lineupGeneration: 'none' }
    );
    await processPollVoteEvent(sock, { id: uncappedRes.pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p1@s.whatsapp.net' }, senderTimestampMs: 2000, vote: { selectedOptions: [hashOpt('Yes')] } },
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 2100, vote: { selectedOptions: [hashOpt('Yes')] } }
    ], ctx);
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 1);
  });

  it('notifies each time a capped time slot fills in a multi-time poll when matchups are not auto-posted', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, null, 'Saturday 8am(4), 9:30am(2), 11am', 'Saturday', null,
      'Alice', ADMIN_JID, false, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'none', multiSessionMode: 'independent' }
    );
    const pollId = res.pollId;
    const hash8 = hashOpt('8 AM (4 spots)');
    const hash930 = hashOpt('9:30 AM (2 spots)');
    const hash11 = hashOpt('11 AM');

    // Fill 8 AM (4 spots)
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p1@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hash8, hash11] } },
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hash8] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hash8] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [hash8] } }
    ], ctx);

    const slotFullAfter8 = sent.filter((m) => m.content?.text && /slot is full/i.test(m.content.text));
    assert.equal(slotFullAfter8.length, 1);
    assert.match(slotFullAfter8[0].content.text, /8 AM.*slot is full.*\(4\/4 spots\): Alice, Bob, Charlie, Dave/i);
    assert.equal(slotFullAfter8[0].opts?.quoted?.key?.id, pollId);

    // Excess vote for 8 AM + fill 9:30 AM (2 spots)
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1400, vote: { selectedOptions: [hash8, hash930] } },
      { pollUpdateMessageKey: { participant: 'p6@s.whatsapp.net' }, senderTimestampMs: 1500, vote: { selectedOptions: [hash930] } }
    ], ctx);

    const slotFullAfter930 = sent.filter((m) => m.content?.text && /slot is full/i.test(m.content.text));
    assert.equal(slotFullAfter930.length, 2);
    assert.match(slotFullAfter930[1].content.text, /9:30 AM.*slot is full.*\(2\/2 spots\): Eve, Frank/i);
    // Uncapped 11 AM should not have emitted any slot full message
    assert.equal(slotFullAfter930.some((m) => /11 AM/i.test(m.content.text)), false);
  });

  it('notifies for manual polls once all slots are filled without conflicts (and resolves conflicts first)', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const pollId = 'manual_poll_1';
    const pollState = {
      name: 'Sunday Doubles',
      isManual: true,
      status: 'active',
      remoteJid: CHAT_ID,
      creator: { name: 'Alice', jid: ADMIN_JID },
      options: ['Player 2', 'Player 3', 'Player 4'],
      size: 4,
      type: 'manual',
      slotCheck: true,
      voteBuffer: new Map()
    };
    ctx.activePolls.set(pollId, pollState);
    ctx.messageStore.set(`${CHAT_ID}:${pollId}`, {
      pollCreationMessage: {
        name: 'Sunday Doubles',
        options: [{ optionName: 'Player 2' }, { optionName: 'Player 3' }, { optionName: 'Player 4' }]
      }
    });

    // Bob takes Player 2 & Player 3 (conflict), Charlie takes Player 4 -> filled, but conflicted -> defer full notice
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2'), hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);
    assert.equal(pollState.status, 'filled');
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 0);

    // Bob removes Player 3 and Dave takes Player 3 -> conflict cleared while filled -> now notify!
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [hashOpt('Player 3')] } }
    ], ctx);

    const fullMsgs = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgs.length, 1);
    assert.match(fullMsgs[0].content.text, /4\/4 spots/);
    assert.match(fullMsgs[0].content.text, /Alice, Bob, Dave, Charlie|Alice, Bob, Charlie, Dave/);
    assert.equal(fullMsgs[0].opts?.quoted?.key?.id, pollId);
    assert.equal(fullMsgs[0].opts?.quoted?.key?.fromMe, false);
  });

  it('notifies once when all parts of a multi-part spillover session fill in lineupGeneration=none', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, 12, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'none', maxOptionsPerPoll: 4 }
    );
    const part1Id = res.pollIds[0];
    const part2Id = res.pollIds[1];
    assert.equal(ctx.activePolls.size, 2);

    // Fill Part 1 (creator Alice + Bob, Charlie, Dave -> Spots 1-4) and Part 2 (Eve, Frank, Grace, Heidi -> Spots 5-8)
    await processPollVoteEvent(sock, { id: part1Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);

    await processPollVoteEvent(sock, { id: part2Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [hashOpt('Player 5')] } },
      { pollUpdateMessageKey: { participant: 'p6@s.whatsapp.net' }, senderTimestampMs: 1400, vote: { selectedOptions: [hashOpt('Player 6')] } },
      { pollUpdateMessageKey: { participant: 'p7@s.whatsapp.net' }, senderTimestampMs: 1500, vote: { selectedOptions: [hashOpt('Player 7')] } },
      { pollUpdateMessageKey: { participant: 'p8@s.whatsapp.net' }, senderTimestampMs: 1600, vote: { selectedOptions: [hashOpt('Player 8')] } }
    ], ctx);

    // Filling Parts 1 & 2 triggers spillover Part 3, NOT "Poll is full"
    assert.equal(ctx.activePolls.size, 3);
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 0);
    assert.ok(sent.some((m) => m.content?.text && /Opening Part 3\/3/i.test(m.content.text)));

    // Fill Part 3 (Ivan + 3 more -> Spots 9-12)
    const part3Id = [...ctx.activePolls.keys()].find((id) => id !== part1Id && id !== part2Id);
    await processPollVoteEvent(sock, { id: part3Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p9@s.whatsapp.net' }, senderTimestampMs: 2000, vote: { selectedOptions: [hashOpt('Player 9')] } },
      { pollUpdateMessageKey: { participant: 'p10@s.whatsapp.net' }, senderTimestampMs: 2100, vote: { selectedOptions: [hashOpt('Player 10')] } },
      { pollUpdateMessageKey: { participant: 'p11@s.whatsapp.net' }, senderTimestampMs: 2200, vote: { selectedOptions: [hashOpt('Player 11')] } },
      { pollUpdateMessageKey: { participant: 'p12@s.whatsapp.net' }, senderTimestampMs: 2300, vote: { selectedOptions: [hashOpt('Player 12')] } }
    ], ctx);

    const fullMsgs = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgs.length, 1);
    assert.match(fullMsgs[0].content.text, /12\/12 spots/);
    assert.match(fullMsgs[0].content.text, /Alice, Bob, Charlie, Dave, Eve, Frank, Grace, Heidi, Ivan/);
    assert.equal(fullMsgs[0].opts?.quoted?.key?.id, part3Id);
  });

  it('notifies once when !setslots caps an opt-in poll down to already-voted players in lineupGeneration=none', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, null, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, false, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { isOptIn: true, type: 'opt_in', lineupGeneration: 'none' }
    );
    const pollId = res.pollId;

    for (let i = 1; i <= 4; i++) {
      await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
        { pollUpdateMessageKey: { participant: `p${i}@s.whatsapp.net` }, senderTimestampMs: 1000 + i * 100, vote: { selectedOptions: [hashOpt('Yes')] } }
      ], ctx);
    }
    assert.equal(sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text)).length, 0);

    await handleSetPollSlots(sock, CHAT_ID, 'Alice', ADMIN_JID, pollId, '4', ctx);
    const fullMsgs = sent.filter((m) => m.content?.text && /Poll is full/i.test(m.content.text));
    assert.equal(fullMsgs.length, 1);
    assert.match(fullMsgs[0].content.text, /4\/4 spots/);
    assert.match(fullMsgs[0].content.text, /Alice, Bob, Charlie, Dave/);
  });

  it('reopens a resolved fixed poll when someone unvotes, alerts the group, and regenerates matchups on refill', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, 4, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'filled' }
    );
    const pollId = res.pollId;
    const pollState = ctx.activePolls.get(pollId);

    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);

    assert.equal(pollState.status, 'resolved');
    assert.ok(pollState.lastSchedule);
    const isMatchupMsg = (m) => Boolean((m.content?.image && /Matchups/i.test(m.content?.caption || '')) || (m.content?.text && /Set 1|vs/i.test(m.content.text)));
    const matchupMsgs1 = sent.filter(isMatchupMsg);
    assert.equal(matchupMsgs1.length, 1);

    // Dave unvotes -> reopens resolved poll to active and notifies group
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [] } }
    ], ctx);

    assert.equal(pollState.status, 'active');
    assert.equal(pollState.fullNotified, false);
    assert.equal(pollState.lastSchedule, null);
    const reopenMsgs = sent.filter((m) => m.content?.text && /Poll is no longer full/i.test(m.content.text));
    assert.equal(reopenMsgs.length, 1);
    assert.match(reopenMsgs[0].content.text, /Dave dropped out/);
    assert.match(reopenMsgs[0].content.text, /3\/4 spots, 1 spot open/);
    assert.match(reopenMsgs[0].content.text, /Alice, Bob, Charlie/);
    assert.equal(reopenMsgs[0].opts?.quoted?.key?.id, pollId);

    // Eve takes Player 4 -> re-generates matchups with Eve!
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1400, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);

    assert.equal(pollState.status, 'resolved');
    const matchupMsgs2 = sent.filter(isMatchupMsg);
    assert.equal(matchupMsgs2.length, 2);
    assert.ok(pollState.lastPlayers.includes('Eve'));
    assert.match(JSON.stringify(pollState.lastSchedule), /Eve/);
  });

  it('handles capped opt-in waitlist promotion quietly and notifies only when dropping below capacity', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, 4, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, false, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { isOptIn: true, type: 'opt_in', lineupGeneration: 'none' }
    );
    const pollId = res.pollId;
    const pollState = ctx.activePolls.get(pollId);

    for (let i = 1; i <= 5; i++) {
      await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
        { pollUpdateMessageKey: { participant: `p${i}@s.whatsapp.net` }, senderTimestampMs: 1000 + i * 50, vote: { selectedOptions: [hashOpt('Yes')] } }
      ], ctx);
    }
    assert.equal(pollState.status, 'filled');

    // Alice switches to No -> Eve promotes from waitlist -> still 4/4, NO reopen message
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p1@s.whatsapp.net' }, senderTimestampMs: 1500, vote: { selectedOptions: [hashOpt('No')] } }
    ], ctx);
    assert.equal(pollState.status, 'filled');
    assert.equal(sent.filter((m) => m.content?.text && /no longer full/i.test(m.content.text)).length, 0);

    // Bob switches to No -> drops to 3/4 -> sends reopen alert naming Bob
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1600, vote: { selectedOptions: [hashOpt('No')] } }
    ], ctx);
    assert.equal(pollState.status, 'active');
    const reopenMsgs = sent.filter((m) => m.content?.text && /Poll is no longer full/i.test(m.content.text));
    assert.equal(reopenMsgs.length, 1);
    assert.match(reopenMsgs[0].content.text, /Bob dropped out/);
    assert.match(reopenMsgs[0].content.text, /3\/4 spots, 1 spot open/);
    assert.match(reopenMsgs[0].content.text, /Charlie, Dave, Eve/);
  });

  it('reopens resolved multi-time slot on unvote or slot switch, alerts group, and regenerates on refill', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, null, 'Saturday 8am(4), 9:30am(2)', 'Saturday', null,
      'Alice', ADMIN_JID, false, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'filled', multiSessionMode: 'independent' }
    );
    const pollId = res.pollId;
    const pollState = ctx.activePolls.get(pollId);
    const hash8 = hashOpt('8 AM (4 spots)');
    const hash930 = hashOpt('9:30 AM (2 spots)');

    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p1@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hash8] } },
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hash8] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hash8] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [hash8] } }
    ], ctx);

    assert.equal(pollState.timeSlots[0].status, 'resolved');
    assert.equal(pollState.timeSlots[0].matchupsGenerated, true);

    // Dave switches from 8 AM to 9:30 AM -> 8 AM drops to 3/4 and sends slot reopen notice
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1400, vote: { selectedOptions: [hash930] } }
    ], ctx);

    assert.equal(pollState.timeSlots[0].status, 'active');
    assert.equal(pollState.timeSlots[0].matchupsGenerated, false);
    assert.equal(pollState.status, 'active');
    const reopenMsgs = sent.filter((m) => m.content?.text && /slot is no longer full/i.test(m.content.text));
    assert.equal(reopenMsgs.length, 1);
    assert.match(reopenMsgs[0].content.text, /8 AM.*slot is no longer full.*Dave dropped out.*3\/4 spots, 1 spot open.*Alice, Bob, Charlie/i);
    assert.equal(reopenMsgs[0].opts?.quoted?.key?.id, pollId);

    // Eve fills 8 AM -> matchups regenerated!
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1500, vote: { selectedOptions: [hash8] } }
    ], ctx);
    assert.equal(pollState.timeSlots[0].status, 'resolved');
    const matchups = sent.filter((m) => (m.content?.image && /Matchups/i.test(m.content?.caption || '')) || (m.content?.text && /Set 1|vs/i.test(m.content.text)));
    assert.equal(matchups.length, 2);
    assert.ok(pollState.timeSlots[0].lastPlayers.includes('Eve'));
    assert.match(JSON.stringify(pollState.timeSlots[0].lastSchedule), /Eve/);
  });

  it('notifies for manual polls when someone unvotes after full (and quotes with fromMe=false)', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const pollId = 'manual_reopen_1';
    const pollState = {
      name: 'Sunday Doubles',
      isManual: true,
      status: 'active',
      remoteJid: CHAT_ID,
      creator: { name: 'Alice', jid: ADMIN_JID },
      options: ['Player 2', 'Player 3', 'Player 4'],
      size: 4,
      type: 'manual',
      slotCheck: true,
      voteBuffer: new Map()
    };
    ctx.activePolls.set(pollId, pollState);
    ctx.messageStore.set(`${CHAT_ID}:${pollId}`, {
      pollCreationMessage: {
        name: 'Sunday Doubles',
        options: [{ optionName: 'Player 2' }, { optionName: 'Player 3' }, { optionName: 'Player 4' }]
      }
    });

    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);
    assert.equal(pollState.status, 'filled');

    // Dave unvotes -> reverts to active & sends reopen notice
    await processPollVoteEvent(sock, { id: pollId, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [] } }
    ], ctx);
    assert.equal(pollState.status, 'active');
    const reopenMsgs = sent.filter((m) => m.content?.text && /Poll is no longer full/i.test(m.content.text));
    assert.equal(reopenMsgs.length, 1);
    assert.match(reopenMsgs[0].content.text, /Dave dropped out/);
    assert.match(reopenMsgs[0].content.text, /3\/4 spots, 1 spot open/);
    assert.equal(reopenMsgs[0].opts?.quoted?.key?.id, pollId);
    assert.equal(reopenMsgs[0].opts?.quoted?.key?.fromMe, false);
  });

  it('does not notify if multi-part session was incomplete, and notifies when a filled 12-spot session loses a player', async () => {
    const sent = [];
    const sock = createMockSock(sent);
    const ctx = createContext();

    const res = await createMatchPoll(
      sock, CHAT_ID, 12, 'Tomorrow 7pm', 'tomorrow', '7pm',
      'Alice', ADMIN_JID, true, null, false, true,
      false, false, false, false, null, null, null, null, null, null, null,
      ctx, { lineupGeneration: 'filled', maxOptionsPerPoll: 4 }
    );
    const part1Id = res.pollIds[0];
    const part2Id = res.pollIds[1];

    // Fill Parts 1 & 2 -> opens Part 3 (session is 8/12, NOT full yet)
    await processPollVoteEvent(sock, { id: part1Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p2@s.whatsapp.net' }, senderTimestampMs: 1000, vote: { selectedOptions: [hashOpt('Player 2')] } },
      { pollUpdateMessageKey: { participant: 'p3@s.whatsapp.net' }, senderTimestampMs: 1100, vote: { selectedOptions: [hashOpt('Player 3')] } },
      { pollUpdateMessageKey: { participant: 'p4@s.whatsapp.net' }, senderTimestampMs: 1200, vote: { selectedOptions: [hashOpt('Player 4')] } }
    ], ctx);
    await processPollVoteEvent(sock, { id: part2Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p5@s.whatsapp.net' }, senderTimestampMs: 1300, vote: { selectedOptions: [hashOpt('Player 5')] } },
      { pollUpdateMessageKey: { participant: 'p6@s.whatsapp.net' }, senderTimestampMs: 1400, vote: { selectedOptions: [hashOpt('Player 6')] } },
      { pollUpdateMessageKey: { participant: 'p7@s.whatsapp.net' }, senderTimestampMs: 1500, vote: { selectedOptions: [hashOpt('Player 7')] } },
      { pollUpdateMessageKey: { participant: 'p8@s.whatsapp.net' }, senderTimestampMs: 1600, vote: { selectedOptions: [hashOpt('Player 8')] } }
    ], ctx);
    const part3Id = [...ctx.activePolls.keys()].find((id) => id !== part1Id && id !== part2Id);

    // Heidi unvotes from Part 2 while Part 3 is empty -> NO "Poll is no longer full" since 12/12 wasn't reached
    await processPollVoteEvent(sock, { id: part2Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p8@s.whatsapp.net' }, senderTimestampMs: 1700, vote: { selectedOptions: [] } }
    ], ctx);
    assert.equal(sent.filter((m) => m.content?.text && /no longer full/i.test(m.content.text)).length, 0);

    // Heidi rejoins Part 2 and Part 3 fills -> 12/12 resolved (matchups posted!)
    await processPollVoteEvent(sock, { id: part2Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p8@s.whatsapp.net' }, senderTimestampMs: 1800, vote: { selectedOptions: [hashOpt('Player 8')] } }
    ], ctx);
    await processPollVoteEvent(sock, { id: part3Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p9@s.whatsapp.net' }, senderTimestampMs: 2000, vote: { selectedOptions: [hashOpt('Player 9')] } },
      { pollUpdateMessageKey: { participant: 'p10@s.whatsapp.net' }, senderTimestampMs: 2100, vote: { selectedOptions: [hashOpt('Player 10')] } },
      { pollUpdateMessageKey: { participant: 'p11@s.whatsapp.net' }, senderTimestampMs: 2200, vote: { selectedOptions: [hashOpt('Player 11')] } },
      { pollUpdateMessageKey: { participant: 'p12@s.whatsapp.net' }, senderTimestampMs: 2300, vote: { selectedOptions: [hashOpt('Player 12')] } }
    ], ctx);
    assert.equal(ctx.activePolls.get(part1Id).status, 'resolved');
    assert.equal(ctx.activePolls.get(part3Id).status, 'resolved');

    // Player 12 unvotes from Part 3 -> Part 3 reverts to active, Parts 1 & 2 revert to filled, and sends 11/12 reopen alert!
    await processPollVoteEvent(sock, { id: part3Id, remoteJid: CHAT_ID }, [
      { pollUpdateMessageKey: { participant: 'p12@s.whatsapp.net' }, senderTimestampMs: 2400, vote: { selectedOptions: [] } }
    ], ctx);
    assert.equal(ctx.activePolls.get(part3Id).status, 'active');
    assert.equal(ctx.activePolls.get(part1Id).status, 'filled');
    assert.equal(ctx.activePolls.get(part2Id).status, 'filled');
    const reopenMsgs = sent.filter((m) => m.content?.text && /Poll is no longer full/i.test(m.content.text));
    assert.equal(reopenMsgs.length, 1);
    assert.match(reopenMsgs[0].content.text, /11\/12 spots, 1 spot open/);
  });
});
