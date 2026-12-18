const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const ratingPacer = require('../lib/ratingProviders/ratingPacer');

describe('ratingPacer', () => {
  beforeEach(() => {
    ratingPacer.resetState();
  });

  afterEach(() => {
    ratingPacer.resetState();
  });

  it('serializes concurrent tasks per provider without overlap and paces gaps + jitter', async () => {
    let active = 0;
    let maxActive = 0;
    const starts = [];
    const ends = [];

    const runOne = (idx) =>
      ratingPacer.schedule(
        'thetennisdesk',
        async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          starts.push({ idx, t: Date.now() });
          await ratingPacer.sleep(10);
          ends.push({ idx, t: Date.now() });
          active--;
          return idx;
        },
        { minGapMs: 45, jitterMs: 10, random: () => 0.5 }
      );

    const results = await Promise.all([runOne(1), runOne(2), runOne(3)]);
    assert.deepEqual(results, [1, 2, 3]);
    assert.equal(maxActive, 1, 'Tasks for the same provider must execute strictly sequentially');
    assert.equal(starts[1].t - ends[0].t >= 40, true, `Expected >=40ms gap between task 1 end and task 2 start, got ${starts[1].t - ends[0].t}ms`);
    assert.equal(starts[2].t - ends[1].t >= 40, true, `Expected >=40ms gap between task 2 end and task 3 start, got ${starts[2].t - ends[1].t}ms`);
  });

  it('keeps different providers independent while bypassing delay on loopback unless enforcePacing is set', async () => {
    assert.equal(ratingPacer.computeEffectiveDelay('tennisrecord', { url: 'http://127.0.0.1:8080/test' }), 0);
    assert.equal(ratingPacer.computeEffectiveDelay('tennisrecord', { url: 'http://localhost:3000/test' }), 0);
    assert.ok(
      ratingPacer.computeEffectiveDelay('tennisrecord', { url: 'http://127.0.0.1:8080/test', enforcePacing: true, random: () => 0 }) >= 3000
    );
    assert.equal(
      ratingPacer.computeEffectiveDelay('thetennisdesk', { url: 'https://thetennisdesk.com/p/1', random: () => 0.9999 }),
      2100
    );
  });

  it('trips exponential cooldown on blocks/429, parses Retry-After, and resets on success', () => {
    const t0 = 1_700_000_000_000;

    // 1st browser_verification block on tennisrecord (blocksBeforeCooldown=2): no cooldown yet
    let info = ratingPacer.recordFailure('tennisrecord', 'browser_verification', 200, null, t0);
    assert.equal(info.inCooldown, false);
    assert.equal(info.consecutiveBlocks, 1);

    // 2nd consecutive block: 2m cooldown (120_000ms)
    info = ratingPacer.recordFailure('tennisrecord', 'browser_verification', 200, null, t0 + 1000);
    assert.equal(info.inCooldown, true);
    assert.equal(info.remainingMs, 2 * 60 * 1000);

    // 3rd consecutive block: 5m cooldown
    info = ratingPacer.recordFailure('tennisrecord', 'browser_verification', 200, null, t0 + 2000);
    assert.equal(info.inCooldown, true);
    assert.equal(info.remainingMs, 5 * 60 * 1000);

    // 4th consecutive block: 15m cooldown
    info = ratingPacer.recordFailure('tennisrecord', 'browser_verification', 200, null, t0 + 3000);
    assert.equal(info.remainingMs, 15 * 60 * 1000);

    // 5th consecutive block: 30m max cap
    info = ratingPacer.recordFailure('tennisrecord', 'browser_verification', 200, null, t0 + 4000);
    assert.equal(info.remainingMs, 30 * 60 * 1000);

    // Success clears cooldown and consecutiveBlocks
    ratingPacer.recordSuccess('tennisrecord');
    info = ratingPacer.getCooldownInfo('tennisrecord', t0 + 5000);
    assert.equal(info.inCooldown, false);
    assert.equal(info.consecutiveBlocks, 0);

    // HTTP 429 triggers immediate cooldown and honors Retry-After if larger than step
    const retryMs = ratingPacer.parseRetryAfterMs({ 'retry-after': '180' });
    assert.equal(retryMs, 180_000);
    const ttdInfo = ratingPacer.recordFailure('thetennisdesk', 'rate_limited', 429, retryMs, t0);
    assert.equal(ttdInfo.inCooldown, true);
    assert.equal(ttdInfo.remainingMs, 180_000);
  });

  it('deduplicates concurrent identical lookups via coalesceLookup', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      await ratingPacer.sleep(20);
      return { ok: true, count: calls };
    };

    const [a, b, c] = await Promise.all([
      ratingPacer.coalesceLookup('thetennisdesk:alice', fn),
      ratingPacer.coalesceLookup('thetennisdesk:alice', fn),
      ratingPacer.coalesceLookup('thetennisdesk:alice', fn)
    ]);

    assert.equal(calls, 1);
    assert.deepEqual(a, { ok: true, count: 1 });
    assert.deepEqual(b, { ok: true, count: 1 });
    assert.deepEqual(c, { ok: true, count: 1 });

    // After settling, next call runs fresh
    const d = await ratingPacer.coalesceLookup('thetennisdesk:alice', fn);
    assert.equal(calls, 2);
    assert.equal(d.count, 2);
  });
});
