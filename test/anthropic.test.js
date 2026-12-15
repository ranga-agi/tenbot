const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const origFetch = global.fetch;
const origApiKey = process.env.ANTHROPIC_API_KEY;
const origModelEnv = process.env.ANTHROPIC_MODEL;

afterEach(() => {
  global.fetch = origFetch;
  if (origApiKey === undefined) delete process.env.ANTHROPIC_API_KEY;
  else process.env.ANTHROPIC_API_KEY = origApiKey;
  if (origModelEnv === undefined) delete process.env.ANTHROPIC_MODEL;
  else process.env.ANTHROPIC_MODEL = origModelEnv;
});

function loadFreshAnthropic() {
  const modPath = require.resolve('../lib/anthropic');
  delete require.cache[modPath];
  return require('../lib/anthropic');
}

describe('lib/anthropic defaults and thinking config', () => {
  it('defaults DEFAULT_MODEL to claude-haiku-5-5 when ANTHROPIC_MODEL is unset', () => {
    delete process.env.ANTHROPIC_MODEL;
    const anthropic = loadFreshAnthropic();
    assert.equal(anthropic.DEFAULT_MODEL, 'claude-haiku-5-5');
  });

  it('sends claude-haiku-5-5 and thinking.type=disabled by default', async () => {
    delete process.env.ANTHROPIC_MODEL;
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const anthropic = loadFreshAnthropic();

    let capturedBody = null;
    global.fetch = async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          content: [{ type: 'text', text: 'Hello' }],
          usage: { input_tokens: 10, output_tokens: 5 }
        })
      };
    };

    const res = await anthropic.callAnthropicMessages({
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 1000
    });

    assert.equal(capturedBody.model, 'claude-haiku-5-5');
    assert.equal(capturedBody.max_tokens, 1000);
    assert.deepEqual(capturedBody.thinking, { type: 'disabled' });
    assert.equal(anthropic.extractTextFromResponse(res), 'Hello');
  });

  it('callAnthropicJson uses claude-haiku-5-5 and thinking.type=disabled', async () => {
    delete process.env.ANTHROPIC_MODEL;
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const anthropic = loadFreshAnthropic();

    let capturedBody = null;
    global.fetch = async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return {
        ok: true,
        json: async () => ({
          content: [{ type: 'text', text: '{"ok":true}' }]
        })
      };
    };

    const parsed = await anthropic.callAnthropicJson({
      prompt: 'return json',
      maxTokens: 300
    });

    assert.deepEqual(parsed, { ok: true });
    assert.equal(capturedBody.model, 'claude-haiku-5-5');
    assert.deepEqual(capturedBody.thinking, { type: 'disabled' });
  });

  it('avoids invalid thinking.type=disabled when overridden to models that disallow it', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key';
    const anthropic = loadFreshAnthropic();

    const payloads = [];
    global.fetch = async (url, init) => {
      payloads.push(JSON.parse(init.body));
      return {
        ok: true,
        json: async () => ({ content: [{ type: 'text', text: 'ok' }] })
      };
    };

    await anthropic.callAnthropicMessages({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'claude-sonnet-5-5'
    });
    await anthropic.callAnthropicMessages({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'claude-opus-5-5'
    });
    await anthropic.callAnthropicMessages({
      messages: [{ role: 'user', content: 'hi' }],
      thinking: null
    });

    assert.deepEqual(payloads[0].thinking, { type: 'between_tools' });
    assert.equal(payloads[1].thinking, undefined);
    assert.equal(payloads[2].thinking, undefined);
  });
});
