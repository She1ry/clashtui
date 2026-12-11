/**
 * Forced-fresh exit checks (`optimize-tui-daily-experience`, task 2.2).
 *
 * `forceFresh` exists because the startup check claims “this run measured the
 * exit”. Two properties have to hold together:
 *
 * - a forced run actually asks the sources, every time, even with a valid cache;
 * - a normal run keeps the cache semantics it had before (one request per
 *   source per TTL) and a cached answer is never labelled fresh.
 *
 * The forced path is not a shortcut around the bounds: timeout, body limit and
 * the per-source fan-out are the same code as before.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ExitIpService } from '../dist/index.js';

const NOW = '2026-11-30T12:00:00.000Z';

function makeService(responses) {
  const calls = [];
  const request = async (input) => {
    calls.push(input);
    const value = responses[input.url];
    if (value instanceof Error) throw value;
    return {
      statusCode: 200,
      headers: {},
      body: Buffer.from(value?.body ?? '198.51.100.7'),
    };
  };
  const service = new ExitIpService({
    request,
    now: () => new Date(NOW),
    sources: [
      { id: 'one', url: 'https://one.invalid' },
      { id: 'two', url: 'https://two.invalid' },
    ],
  });
  return { service, calls };
}

test('two forced runs both reach the sources while the cache would still be valid', async () => {
  const { service, calls } = makeService({
    'https://one.invalid': { body: '{"ip":"198.51.100.7"}' },
    'https://two.invalid': { body: '198.51.100.7\n' },
  });

  const first = await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true });
  assert.equal(first.fresh, true);
  assert.equal(first.cached, false);
  assert.equal(calls.length, 2);

  const second = await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true });
  assert.equal(second.fresh, true);
  assert.equal(calls.length, 4, 'a forced run must not be answered from the cache');
  assert.equal(second.ip, '198.51.100.7');
});

test('a normal run keeps the existing cache semantics and is never labelled fresh', async () => {
  const { service, calls } = makeService({
    'https://one.invalid': { body: '{"ip":"198.51.100.7"}' },
    'https://two.invalid': { body: '198.51.100.7\n' },
  });

  await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true });
  assert.equal(calls.length, 2);

  const cached = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(calls.length, 2, 'a normal run reuses the cache');
  assert.equal(cached.cached, true);
  assert.equal(cached.fresh, false, 'a cache hit must not claim a fresh measurement');
  assert.equal(cached.ageMs, 0);

  const alreadyFresh = await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true });
  assert.equal(calls.length, 4);
  assert.equal(alreadyFresh.fresh, true);
});

test('a forced run keeps the timeout, the body limit and the source fan-out', async () => {
  const { service, calls } = makeService({
    'https://one.invalid': { body: '{"ip":"198.51.100.7"}' },
    'https://two.invalid': { body: '198.51.100.7\n' },
  });

  await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true, timeoutMs: 1234 });
  assert.equal(calls.length, 2, 'one request per source, no fan-out growth');
  for (const call of calls) {
    assert.equal(call.timeoutMs, 1234);
    assert.equal(call.maxBytes, 64 * 1024);
    assert.equal(call.proxy, 'http://127.0.0.1:7890');
  }
});

test('a failed forced run replaces the cache instead of leaving an older success', async () => {
  const calls = [];
  let fail = false;
  const request = async (input) => {
    calls.push(input.url);
    if (fail) throw new Error('proxy connect ECONNREFUSED');
    return { statusCode: 200, headers: {}, body: Buffer.from('{"ip":"198.51.100.7"}') };
  };
  const service = new ExitIpService({
    request,
    now: () => new Date(NOW),
    sources: [
      { id: 'one', url: 'https://one.invalid' },
      { id: 'two', url: 'https://two.invalid' },
    ],
  });

  const good = await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true });
  assert.equal(good.ip, '198.51.100.7');

  fail = true;
  const broken = await service.check({ proxyAddr: 'http://127.0.0.1:7890', forceFresh: true });
  assert.equal(broken.fresh, true);
  assert.equal(broken.ip, null, 'a failed forced run reports its own failure');
  assert.equal(broken.regionStatus, 'source_failed');

  // The next normal read must not resurrect the older success and call it
  // current: the failure is what the cache now holds.
  const after = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(after.cached, true);
  assert.equal(after.fresh, false);
  assert.equal(after.ip, null);
  assert.equal(after.sources.every((entry) => entry.status === 'request_failed'), true);
});

test('a forced run still refuses to probe without an explicit proxy', async () => {
  const { service, calls } = makeService({});
  await assert.rejects(
    service.check({ forceFresh: true }),
    (error) => error.code === 'proxy_missing',
  );
  assert.equal(calls.length, 0);
});
