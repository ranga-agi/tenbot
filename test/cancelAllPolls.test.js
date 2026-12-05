process.env.NODE_ENV = 'test';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const commands = require('../lib/commands');
const pollCommands = require('../lib/commands/poll');
const { helpText } = require('../lib/help');

function createMockSock() {
  const sent = [];
  return {
    sent,
    user: { id: 'bot@s.whatsapp.net', lid: 'bot@lid' },
    async sendMessage(jid, content) {
      sent.push({ jid, content });
      return { key: { remoteJid: jid, id: `msg_${sent.length}`, fromMe: true } };
    },
    async groupMetadata(jid) {
      return {
        id: jid,
        subject: jid === 'groupA@g.us' ? 'Group A' : 'Group B',
        participants: [
          { id: 'admin@s.whatsapp.net', lid: 'admin@lid', admin: 'admin' },
          { id: 'user@s.whatsapp.net', lid: 'user@lid', admin: null }
        ]
      };
    }
  };
}

function createContext() {
  let persistCalls = 0;
  return {
    activePolls: new Map(),
    recurringPolls: new Map(),
    messageStore: new Map(),
    latestPollIdByChat: new Map(),
    persistPolls: () => { persistCalls += 1; },
    getPersistCalls: () => persistCalls
  };
}

describe('!cancelallpolls / !deleteallpolls', () => {
  it('blocks non-admin users from running !cancelallpolls', async () => {
    const sock = createMockSock();
    const ctx = createContext();
    ctx.activePolls.set('p1', {
      remoteJid: 'groupA@g.us',
      status: 'active',
      name: 'Poll 1',
      creator: { name: 'User', jid: 'user@s.whatsapp.net' }
    });

    const msg = { key: { remoteJid: 'groupA@g.us', participant: 'user@s.whatsapp.net' } };
    const reply = await commands.routeCommand(sock, '!cancelallpolls', 'groupA@g.us', 'User', msg, ctx);

    assert.match(reply, /Only group admins/i);
    assert.equal(ctx.activePolls.size, 1);
    assert.equal(sock.sent.length, 0);
  });

  it('cancels, unpins, and deletes only the target group polls while preserving recurring schedules and other groups', async () => {
    const sock = createMockSock();
    const ctx = createContext();

    ctx.recurringPolls.set('rec_1', {
      id: 'rec_1',
      remoteJid: 'groupA@g.us',
      matchDisplay: '7:00 PM',
      pin: true,
      pinnedInstances: [{ pollId: 'pA1', remoteJid: 'groupA@g.us', messageKey: { remoteJid: 'groupA@g.us', id: 'pA1', fromMe: true } }]
    });

    ctx.activePolls.set('pA1', {
      remoteJid: 'groupA@g.us',
      status: 'active',
      name: 'Group A Poll 1',
      scheduleId: 'rec_1',
      pinned: true,
      messageKey: { remoteJid: 'groupA@g.us', id: 'pA1', fromMe: true }
    });
    ctx.activePolls.set('pA2', {
      remoteJid: 'groupA@g.us',
      status: 'filled',
      name: 'Group A Poll 2',
      pinned: false,
      messageKey: { remoteJid: 'groupA@g.us', id: 'pA2', fromMe: true }
    });
    ctx.activePolls.set('pB1', {
      remoteJid: 'groupB@g.us',
      status: 'active',
      name: 'Group B Poll 1',
      pinned: true,
      messageKey: { remoteJid: 'groupB@g.us', id: 'pB1', fromMe: true }
    });

    ctx.latestPollIdByChat.set('groupA@g.us', 'pA2');
    ctx.latestPollIdByChat.set('groupB@g.us', 'pB1');

    const msg = { key: { remoteJid: 'groupA@g.us', participant: 'admin@s.whatsapp.net' } };
    const reply = await commands.routeCommand(sock, '!cancelallpolls', 'groupA@g.us', 'Admin', msg, ctx);

    assert.match(reply, /Cancelled and deleted 2 poll\(s\) from storage and WhatsApp/);

    // Group A polls deleted, Group B untouched
    assert.equal(ctx.activePolls.has('pA1'), false);
    assert.equal(ctx.activePolls.has('pA2'), false);
    assert.equal(ctx.activePolls.has('pB1'), true);
    assert.equal(ctx.latestPollIdByChat.has('groupA@g.us'), false);
    assert.equal(ctx.latestPollIdByChat.get('groupB@g.us'), 'pB1');

    // Recurring schedule remains, pinnedInstances cleaned
    assert.equal(ctx.recurringPolls.has('rec_1'), true);
    assert.equal(ctx.recurringPolls.get('rec_1').pinnedInstances.length, 0);

    // Unpin happened before delete for pA1, and pA2 deleted, and nothing sent to groupB
    const groupASent = sock.sent.filter((s) => s.jid === 'groupA@g.us');
    const groupBSent = sock.sent.filter((s) => s.jid === 'groupB@g.us');
    assert.equal(groupBSent.length, 0);
    const unpinIdx = groupASent.findIndex((s) => s.content?.pin?.id === 'pA1' && s.content?.type === 2);
    const delA1Idx = groupASent.findIndex((s) => s.content?.delete?.id === 'pA1');
    const delA2Idx = groupASent.findIndex((s) => s.content?.delete?.id === 'pA2');
    assert.ok(unpinIdx >= 0);
    assert.ok(delA1Idx > unpinIdx);
    assert.ok(delA2Idx >= 0);
  });

  it('supports !deleteallpolls alias and handles multi-poll siblings without double-deleting', async () => {
    const sock = createMockSock();
    const ctx = createContext();

    ctx.activePolls.set('p1', {
      remoteJid: 'groupA@g.us',
      status: 'active',
      name: 'Multi Poll Part 1',
      siblingPollIds: ['p1', 'p2'],
      messageKey: { remoteJid: 'groupA@g.us', id: 'p1', fromMe: true }
    });
    ctx.activePolls.set('p2', {
      remoteJid: 'groupA@g.us',
      status: 'active',
      name: 'Multi Poll Part 2',
      siblingPollIds: ['p1', 'p2'],
      messageKey: { remoteJid: 'groupA@g.us', id: 'p2', fromMe: true }
    });

    const msg = { key: { remoteJid: 'groupA@g.us', participant: 'admin@s.whatsapp.net' } };
    const reply = await commands.routeCommand(sock, '!deleteallpolls', 'groupA@g.us', 'Admin', msg, ctx);

    assert.match(reply, /Cancelled and deleted 2 poll\(s\)/);
    assert.equal(ctx.activePolls.size, 0);
    const deletes = sock.sent.filter((s) => s.content?.delete).map((s) => s.content.delete.id);
    assert.deepEqual(deletes, ['p1', 'p2']);
  });

  it('supports cancel_all_polls via executeTool and help lookup', async () => {
    const sock = createMockSock();
    const ctx = createContext();
    ctx.activePolls.set('p1', {
      remoteJid: 'groupA@g.us',
      status: 'active',
      name: 'Poll 1',
      messageKey: { remoteJid: 'groupA@g.us', id: 'p1', fromMe: true }
    });

    const msg = { key: { remoteJid: 'groupA@g.us', participant: 'admin@s.whatsapp.net' } };
    const toolRes = await commands.executeTool(sock, 'groupA@g.us', 'Admin', { name: 'cancel_all_polls', input: {} }, msg, ctx);
    assert.match(toolRes, /Cancelled and deleted 1 poll\(s\)/);
    assert.equal(ctx.activePolls.size, 0);

    const h1 = helpText('cancelallpolls', false);
    const h2 = helpText('deleteallpolls', false);
    assert.match(h1, /!cancelallpolls/);
    assert.equal(h1, h2);
  });
});
