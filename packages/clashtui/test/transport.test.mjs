/**
 * direct/proxy/auto transport selection and bounded fallback (task 5.2).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DownloadError,
  SubscriptionError,
  downloadSubscription,
} from '../dist/index.js';

const BODY = Buffer.from('proxies: []\n');
const METADATA = {
  statusCode: 200,
  finalUrl: 'https://example.invalid/sub',
  contentType: 'text/yaml',
  etag: null,
  lastModified: null,
  fetchedAt: '2026-11-29T12:00:00.000Z',
  quota: null,
};

function ok(options) {
  return { body: BODY, metadata: { ...METADATA, finalUrl: options.url } };
}

test('auto falls back to the proxy only for network/timeout failures', async () => {
  const calls = [];
  const outcome = await downloadSubscription(
    {
      url: 'https://example.invalid/sub',
      mode: 'auto',
      proxyAddr: 'socks5://127.0.0.1:1080',
    },
    {
      fetchDetailed: async (options) => {
        calls.push(options);
        if (options.proxyAddr === undefined) {
          throw new SubscriptionError('timeout', 'timed out after 20000ms');
        }
        return ok(options);
      },
    },
  );
  assert.equal(outcome.transport, 'proxy');
  assert.equal(outcome.fallback, true);
  assert.deepEqual(
    outcome.attempts.map((entry) => [entry.transport, entry.kind]),
    [
      ['direct', 'timeout'],
      ['proxy', null],
    ],
  );
  assert.equal(calls[0].proxyAddr, undefined);
  assert.equal(calls[0].withProxy, undefined);
  assert.equal(calls[1].proxyAddr, 'socks5://127.0.0.1:1080');
  assert.equal(calls[1].withProxy, true);

  const statusCalls = [];
  await assert.rejects(
    downloadSubscription(
      {
        url: 'https://example.invalid/sub',
        mode: 'auto',
        proxyAddr: 'socks5://127.0.0.1:1080',
      },
      {
        fetchDetailed: async (options) => {
          statusCalls.push(options);
          throw new SubscriptionError('http_status', 'HTTP 403 from example.invalid');
        },
      },
    ),
    (error) =>
      error instanceof DownloadError &&
      error.kind === 'http_status' &&
      error.attempts.length === 1,
  );
  assert.equal(statusCalls.length, 1, 'content/status errors never retry');
});

test('explicit proxy requires an address and auto degrades to direct', async () => {
  await assert.rejects(
    downloadSubscription({
      url: 'https://example.invalid/sub',
      mode: 'proxy',
    }),
    (error) =>
      error instanceof DownloadError &&
      error.kind === 'proxy_missing' &&
      error.attempts.length === 0,
  );
  const outcome = await downloadSubscription(
    { url: 'https://example.invalid/sub', mode: 'auto' },
    {
      fetchDetailed: async (options) => ok(options),
    },
  );
  assert.equal(outcome.transport, 'direct');
  assert.equal(outcome.attempts.length, 1);
});

test('an explicit proxy always marks the fetch as proxied', async () => {
  const calls = [];
  const outcome = await downloadSubscription(
    {
      url: 'https://example.invalid/sub',
      mode: 'proxy',
      proxyAddr: 'socks5://127.0.0.1:1080',
    },
    {
      fetchDetailed: async (options) => {
        calls.push(options);
        return ok(options);
      },
    },
  );
  assert.equal(outcome.transport, 'proxy');
  assert.equal(calls[0].withProxy, true);
  assert.equal(calls[0].proxyAddr, 'socks5://127.0.0.1:1080');
});

test('the overall deadline bounds every attempt', async () => {
  let clock = 0;
  const timeouts = [];
  await assert.rejects(
    downloadSubscription(
      {
        url: 'https://example.invalid/sub',
        mode: 'auto',
        proxyAddr: 'http://127.0.0.1:8080',
        timeoutMs: 800,
        deadlineMs: 1_000,
      },
      {
        now: () => clock,
        fetchDetailed: async (options) => {
          timeouts.push(options.timeoutMs);
          clock += 900;
          throw new SubscriptionError('network', 'socket closed');
        },
      },
    ),
    (error) => error instanceof DownloadError && error.kind === 'network',
  );
  assert.equal(timeouts[0], 800);
  assert.equal(timeouts[1], 100, 'the fallback only receives the remaining budget');
});

test('environment proxy variables are not consulted', async () => {
  const previous = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
  };
  process.env.HTTP_PROXY = 'http://203.0.113.1:3128';
  process.env.HTTPS_PROXY = 'http://203.0.113.1:3128';
  try {
    let seen;
    const outcome = await downloadSubscription(
      { url: 'https://example.invalid/sub', mode: 'direct' },
      {
        fetchDetailed: async (options) => {
          seen = options;
          return ok(options);
        },
      },
    );
    assert.equal(outcome.transport, 'direct');
    assert.equal(seen.proxyAddr, undefined);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
