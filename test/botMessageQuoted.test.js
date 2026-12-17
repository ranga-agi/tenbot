process.env.NODE_ENV = 'test';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { generateWAMessageFromContent } = require('@whiskeysockets/baileys/lib/Utils/messages');

const {
  isValidQuotedMessage,
  sanitizeSendOptions,
  sendMessageAndRecord
} = require('../lib/botMessage');
const { buildQuotedPollMessage } = require('../lib/commands/poll/roster');
const { handleOnDemandCourtBooking } = require('../lib/commands/poll/courts');
const scvcc = require('../lib/scvcc');

describe('Quoted Message Guard & Baileys Compatibility', () => {
  it('validates quoted messages and strips invalid quoted payloads in sanitizeSendOptions and sendMessageAndRecord', async () => {
    assert.equal(isValidQuotedMessage(null), false);
    assert.equal(isValidQuotedMessage({ key: { remoteJid: 'g@g.us', id: 'm1' } }), false);
    assert.equal(isValidQuotedMessage({ key: { remoteJid: 'g@g.us', id: 'm1' }, message: {} }), false);
    assert.equal(isValidQuotedMessage({ key: { remoteJid: 'g@g.us', id: 'm1' }, message: { pollCreation: true } }), false);
    assert.equal(isValidQuotedMessage({ key: { remoteJid: 'g@g.us', id: 'm1' }, message: { conversation: 'hello' } }), true);
    assert.equal(
      isValidQuotedMessage({
        key: { remoteJid: 'g@g.us', id: 'p1' },
        message: { ephemeralMessage: { message: { pollCreationMessage: { name: 'Match' } } } }
      }),
      true
    );

    assert.equal(sanitizeSendOptions({ quoted: { key: { remoteJid: 'g@g.us', id: 'm1' } } }), undefined);
    assert.deepEqual(
      sanitizeSendOptions({ quoted: { key: { remoteJid: 'g@g.us', id: 'm1' } }, ephemeralExpiration: 3600 }),
      { ephemeralExpiration: 3600 }
    );

    const calls = [];
    const mockSock = {
      sendMessage: async (jid, content, opts) => {
        calls.push({ jid, content, opts });
        if (opts?.quoted) {
          generateWAMessageFromContent(jid, { extendedTextMessage: { text: content.text } }, {
            userJid: 'bot@s.whatsapp.net',
            quoted: opts.quoted
          });
        }
        return { key: { id: 'sent_1' } };
      }
    };

    await sendMessageAndRecord(
      mockSock,
      '120363000000000001@g.us',
      { text: 'Should not throw' },
      { quoted: { key: { remoteJid: '120363000000000001@g.us', id: 'voteMsg9' } } }
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts, undefined);
  });

  it('buildQuotedPollMessage returns undefined when messageStore lacks a valid message and returns { key, message } when present', () => {
    const pollState = { remoteJid: '120363000000000001@g.us', isManual: false, creator: { jid: 'alice@lid' } };
    assert.equal(buildQuotedPollMessage('poll_1', pollState, { messageStore: new Map() }), undefined);
    assert.equal(
      buildQuotedPollMessage('poll_1', pollState, {
        messageStore: new Map([['120363000000000001@g.us:poll_1', { invalidProp: true }]])
      }),
      undefined
    );

    const valid = buildQuotedPollMessage('poll_1', pollState, {
      messageStore: new Map([['120363000000000001@g.us:poll_1', { pollCreationMessage: { name: '7pm Tennis' } }]])
    });
    assert.ok(valid);
    assert.equal(valid.key.id, 'poll_1');
    assert.ok(valid.message.pollCreationMessage);
  });

  it('rebooking failure in handleOnDemandCourtBooking survives Baileys generateWAMessageFromContent without crashing', async () => {
    const origCheck = scvcc.checkCourtAvailability;
    const origBook = scvcc.bookCourt;
    scvcc.checkCourtAvailability = async () => ({
      slots: [{ time: '7:30pm', courts: [{ court: 'Court 1', status: 'unavailable' }] }]
    });
    scvcc.bookCourt = async () => ({
      success: false,
      message: 'Reservations for Court 1 on 12/16/2026 are not open at this time.'
    });

    const sent = [];
    const mockSock = {
      sendMessage: async (jid, content, opts) => {
        if (opts?.quoted) {
          generateWAMessageFromContent(jid, { extendedTextMessage: { text: content.text } }, {
            userJid: 'bot@s.whatsapp.net',
            quoted: opts.quoted
          });
        }
        sent.push({ jid, content, opts });
        return { key: { id: `sent_${sent.length}` } };
      }
    };

    try {
      const pollState = {
        remoteJid: '120363000000000001@g.us',
        when: 'Tonight 7:30pm',
        playAt: '2026-12-17T03:30:00.000Z',
        size: 8,
        slotLimit: 4,
        prebookedCourts: [{ court: 'Court 2', time: '7:30pm' }],
        releasedCourts: [{ court: 'Court 1', time: '7:30pm' }],
        onDemandBookingInProgress: false,
        invalidSlotVotesNotified: [],
        voteBuffer: new Map()
      };
      const aggregated = Array.from({ length: 5 }, (_, i) => ({
        name: `Player ${i + 1}`,
        voters: [`voter${i + 1}@s.whatsapp.net`]
      }));

      // 1. With triggeringVoteMsgKey (no stored message) and empty messageStore -> sends without quoted, no crash
      await handleOnDemandCourtBooking(mockSock, 'poll_rebook_no_msg', pollState, aggregated, { messageStore: new Map() }, {
        isRebooking: true,
        targetCourt: { court: 'Court 1', time: '7:30pm' },
        triggeringVoterJid: 'voter5@s.whatsapp.net',
        triggeringVoteMsgKey: { remoteJid: '120363000000000001@g.us', id: 'voteMsg5', fromMe: false }
      });
      const failNoticeNoMsg = sent.find((m) => m.content?.text && m.content.text.includes('Your vote will not be considered'));
      assert.ok(failNoticeNoMsg, 'Expected rebooking failure notice to be sent');
      assert.equal(failNoticeNoMsg.opts, undefined);

      // 2. With pollCreationMessage in messageStore -> falls back to quoting the poll creation message safely
      sent.length = 0;
      pollState.releasedCourts = [{ court: 'Court 1', time: '7:30pm' }];
      pollState.invalidSlotVotesNotified = [];
      pollState.status = 'active';
      pollState.fullNotified = false;
      const messageStore = new Map([
        ['120363000000000001@g.us:poll_rebook_with_msg', { pollCreationMessage: { name: 'Tonight 7:30pm', options: [{ optionName: 'Yes' }] } }]
      ]);
      await handleOnDemandCourtBooking(mockSock, 'poll_rebook_with_msg', pollState, aggregated, { messageStore }, {
        isRebooking: true,
        targetCourt: { court: 'Court 1', time: '7:30pm' },
        triggeringVoterJid: 'voter5@s.whatsapp.net',
        triggeringVoteMsgKey: { remoteJid: '120363000000000001@g.us', id: 'voteMsg5', fromMe: false }
      });
      const failNoticeWithMsg = sent.find((m) => m.content?.text && m.content.text.includes('Your vote will not be considered'));
      assert.ok(failNoticeWithMsg, 'Expected rebooking failure notice to be sent');
      assert.equal(failNoticeWithMsg.opts?.quoted?.key?.id, 'poll_rebook_with_msg');
      assert.ok(failNoticeWithMsg.opts?.quoted?.message?.pollCreationMessage);
    } finally {
      scvcc.checkCourtAvailability = origCheck;
      scvcc.bookCourt = origBook;
    }
  });
});
