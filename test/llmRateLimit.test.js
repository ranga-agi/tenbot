const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tenbot-llm-limit-'));
const tempConfigDir = path.join(tempRoot, 'config');
const tempDataDir = path.join(tempRoot, 'data');
fs.mkdirSync(tempConfigDir, { recursive: true });
fs.mkdirSync(tempDataDir, { recursive: true });

process.env.CONFIG_DIR = tempConfigDir;
process.env.DATA_DIR = tempDataDir;

const { GROUPS_FILE } = require('../lib/paths');
const groupsConfig = require('../lib/groupsConfig');
const llmRateLimit = require('../lib/llmRateLimit');
const anthropic = require('../lib/anthropic');
const lineupCommands = require('../lib/commands/lineupCommands');
const pollCommands = require('../lib/commands/poll');
const { getResponse, resolveLlmQuotaGroupId } = require('../index');

after(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('Per-group daily LLM call limit', () => {
  it('tracks usage per group in llm-usage.json and resets on the next Pacific Time day', () => {
    assert.equal(GROUPS_FILE, path.join(tempConfigDir, 'groups.json'));
    assert.equal(llmRateLimit.getUsageFilePath(), path.join(tempDataDir, 'llm-usage.json'));

    const groupA = '120363000000111111@g.us';
    const groupB = '120363000000111112@g.us';

    groupsConfig.saveRawConfig({
      defaults: { sport: 'tennis' },
      groups: {
        [groupA]: { name: 'Limited Group A', maxLlmCallsPerDay: 2, courtBookingEnabled: false },
        [groupB]: { name: 'Unlimited Group B' }
      }
    });
    llmRateLimit.resetDailyUsage();

    // Day 1 in San Jose (Pacific Time): 2026-12-09 10:00 AM PST
    const day1Ms = Date.parse('2026-12-09T18:00:00Z');
    // Day 2 in San Jose (Pacific Time): 2026-12-10 00:05 AM PST
    const day2Ms = Date.parse('2026-12-10T08:05:00Z');

    const initA = llmRateLimit.getDailyUsage(groupA, day1Ms);
    assert.equal(initA.limit, 2);
    assert.equal(initA.count, 0);
    assert.equal(initA.remaining, 2);
    assert.equal(initA.allowed, true);

    const first = llmRateLimit.tryConsumeLlmCall(groupA, { now: day1Ms });
    assert.equal(first.consumed, true);
    assert.equal(first.count, 1);
    assert.equal(first.remaining, 1);

    const second = llmRateLimit.tryConsumeLlmCall(groupA, { now: day1Ms + 60000 });
    assert.equal(second.consumed, true);
    assert.equal(second.count, 2);
    assert.equal(second.remaining, 0);
    assert.equal(second.allowed, false);

    // Third attempt on Day 1 is rejected
    const third = llmRateLimit.tryConsumeLlmCall(groupA, { now: day1Ms + 120000 });
    assert.equal(third.consumed, false);
    assert.equal(third.count, 2);
    assert.equal(third.allowed, false);

    // Group B remains unaffected & unlimited
    const usageB = llmRateLimit.tryConsumeLlmCall(groupB, { now: day1Ms });
    assert.equal(usageB.consumed, true);
    assert.equal(usageB.limit, null);
    assert.equal(usageB.remaining, Infinity);

    // Day 2 resets count to 0 automatically
    const nextDayStatus = llmRateLimit.getDailyUsage(groupA, day2Ms);
    assert.equal(nextDayStatus.count, 0);
    assert.equal(nextDayStatus.remaining, 2);
    assert.equal(nextDayStatus.allowed, true);

    const nextDayConsume = llmRateLimit.tryConsumeLlmCall(groupA, { now: day2Ms });
    assert.equal(nextDayConsume.consumed, true);
    assert.equal(nextDayConsume.count, 1);
  });

  it('enforces maxLlmCallsPerDay in getResponse/callClaude, suppresses unaddressed quote spam, and keeps !commands working', async () => {
    const origCallMessages = anthropic.callAnthropicMessages;

    const groupNoCourts = '120363000000222221@g.us';
    const groupDisabled = '120363000000222222@g.us';

    try {
      groupsConfig.saveRawConfig({
        defaults: { sport: 'tennis' },
        groups: {
          [groupNoCourts]: {
            name: 'Casual Limited Group',
            courtBookingEnabled: false,
            tennisRecordEnabled: false,
            maxLlmCallsPerDay: 2
          },
          [groupDisabled]: {
            name: 'LLM Disabled Group',
            courtBookingEnabled: true,
            maxLlmCallsPerDay: 0
          }
        }
      });
      llmRateLimit.resetDailyUsage();

      let apiCalls = 0;
      anthropic.callAnthropicMessages = async ({ messages }) => {
        apiCalls++;
        const last = messages[messages.length - 1]?.content;
        const text = typeof last === 'string' ? last : '';
        if (text.includes('trigger tool')) {
          return {
            content: [{ type: 'tool_use', id: 'tool_1', name: 'get_leaderboard', input: {} }],
            usage: { input_tokens: 100, output_tokens: 20 }
          };
        }
        return {
          content: [{ type: 'text', text: `Reply #${apiCalls}` }],
          usage: { input_tokens: 50, output_tokens: 15 }
        };
      };

      const sock = { user: { id: '16693124812@s.whatsapp.net', lid: '24104010813588@lid' } };
      const ctx = {
        activePolls: new Map(),
        latestPollIdByChat: new Map(),
        messageStore: new Map(),
        recurringPolls: new Map()
      };

      // 1. First @tenbot call triggers 1 tool round + 1 synthesis = 2 API calls (hits limit=2 cleanly)
      const msg1 = { key: { remoteJid: groupNoCourts, id: 'm1', participant: '111@s.whatsapp.net' } };
      const res1 = await getResponse(sock, '@tenbot please trigger tool', groupNoCourts, 'Alice', msg1, ctx);
      assert.equal(res1, 'Reply #2');
      assert.equal(apiCalls, 2);

      const afterFirst = llmRateLimit.getDailyUsage(groupNoCourts);
      assert.equal(afterFirst.count, 2);
      assert.equal(afterFirst.allowed, false);
      assert.equal(afterFirst.inputTokens, 150);
      assert.equal(afterFirst.outputTokens, 35);

      // 2. Subsequent explicit @tenbot call is blocked without calling Anthropic
      const msg2 = { key: { remoteJid: groupNoCourts, id: 'm2', participant: '111@s.whatsapp.net' } };
      const res2 = await getResponse(sock, '@tenbot hello again?', groupNoCourts, 'Alice', msg2, ctx);
      assert.equal(apiCalls, 2);
      assert.match(res2, /reached its daily AI assistant limit \(2\/2 LLM calls used today\)/);
      assert.equal(res2.includes('!courts'), false);

      // 3. Unaddressed quoted reply to bot is silently suppressed (no group spam)
      ctx.activePolls.set('bot_poll_1', { remoteJid: groupNoCourts, name: 'Tomorrow 7pm', isManual: false });
      const quoteMsg = {
        key: { remoteJid: groupNoCourts, id: 'm3', participant: '111@s.whatsapp.net' },
        message: { extendedTextMessage: { text: 'Who is playing?', contextInfo: { stanzaId: 'bot_poll_1' } } }
      };
      const res3 = await getResponse(sock, 'Who is playing?', groupNoCourts, 'Alice', quoteMsg, ctx);
      assert.equal(res3, null);
      assert.equal(apiCalls, 2);

      // 4. Deterministic !commands still work normally
      const pingRes = await getResponse(sock, '!ping', groupNoCourts, 'Alice', msg2, ctx);
      assert.equal(pingRes, 'pong 🏓');

      // 5. Group with maxLlmCallsPerDay=0 blocks immediately and includes !courts when courtBookingEnabled is true
      const msgDisabled = { key: { remoteJid: groupDisabled, id: 'm4', participant: '222@s.whatsapp.net' } };
      const disabledRes = await getResponse(sock, '@tenbot hello', groupDisabled, 'Bob', msgDisabled, ctx);
      assert.equal(apiCalls, 2);
      assert.match(disabledRes, /daily LLM call limit is set to 0/);
      assert.match(disabledRes, /!courts/);

      // 6. DM --group resolution targets the specified group for quota
      const resolvedDmGroup = await resolveLlmQuotaGroupId(sock, '333@s.whatsapp.net', '333@s.whatsapp.net', 'what is going on --group="Casual Limited Group"', ctx);
      assert.equal(resolvedDmGroup, groupNoCourts);
      const dmBlockedRes = await getResponse(
        sock,
        '@tenbot can you summarize what happened yesterday --group="Casual Limited Group"',
        '333@s.whatsapp.net',
        'Charlie',
        { key: { remoteJid: '333@s.whatsapp.net', id: 'dm1' } },
        ctx
      );
      assert.equal(apiCalls, 2);
      assert.match(dmBlockedRes, /2\/2 LLM calls used today/);
    } finally {
      anthropic.callAnthropicMessages = origCallMessages;
    }
  });

  it('skips passive/helper LLM calls (parseLineupWithLLM, checkCourtCancellationWithLLM, interpretManualPollWithLLM) once daily limit is reached', async () => {
    const origIsConfigured = anthropic.isAnthropicConfigured;
    const origCallJson = anthropic.callAnthropicJson;

    const groupId = '120363000000333331@g.us';

    try {
      groupsConfig.saveRawConfig({
        defaults: { sport: 'tennis' },
        groups: {
          [groupId]: { name: 'Helper Limit Group', maxLlmCallsPerDay: 1 }
        }
      });
      llmRateLimit.resetDailyUsage();

      let jsonCalls = 0;
      anthropic.isAnthropicConfigured = () => true;
      anthropic.callAnthropicJson = async () => {
        jsonCalls++;
        return {
          isMatchScheduling: true,
          dayWord: 'tomorrow',
          timeWord: '7pm',
          when: 'Tomorrow 7pm',
          type: 'manual',
          size: 4,
          slotCheck: true,
          namedPlayers: []
        };
      };

      // First call consumes 1/1
      const poll1 = await pollCommands.interpretManualPollWithLLM('Tennis 7pm', ['Player 1', 'Player 2', 'Player 3', 'Player 4'], 'Alice', groupId);
      assert.equal(jsonCalls, 1);
      assert.equal(poll1.isMatchScheduling, true);

      // Second call falls back deterministically without calling Anthropic
      const poll2 = await pollCommands.interpretManualPollWithLLM('Tennis Tomorrow 7pm', ['Player 1', 'Player 2', 'Player 3', 'Player 4'], 'Alice', groupId);
      assert.equal(jsonCalls, 1);
      assert.equal(poll2.isMatchScheduling, true);
      assert.equal(poll2.slotCheck, true);

      // parseLineupWithLLM skips LLM cleanly
      const lineupRes = await lineupCommands.parseLineupWithLLM('Court 1 Alice Bob Charlie Dave', groupId, new Map(), 'Alice');
      assert.equal(lineupRes, null);
      assert.equal(jsonCalls, 1);

      // checkCourtCancellationWithLLM skips LLM cleanly
      const activePolls = new Map([['p1', { remoteJid: groupId, status: 'active', name: '7pm' }]]);
      const cancelRes = await lineupCommands.checkCourtCancellationWithLLM('Cancelled the court for 7pm', 'Alice', groupId, activePolls);
      assert.equal(cancelRes, null);
      assert.equal(jsonCalls, 1);
    } finally {
      anthropic.isAnthropicConfigured = origIsConfigured;
      anthropic.callAnthropicJson = origCallJson;
    }
  });
});
