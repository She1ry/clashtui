/**
 * Subscription transport metadata and typed failures (implementation task 4.1).
 */

import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';

import {
  SubscriptionError,
  fetchSubscription,
  fetchSubscriptionDetailed,
  parseSubscriptionUserinfo,
} from '../dist/index.js';

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test('subscription-userinfo parses quota and expiry, missing stays unknown', () => {
  assert.deepEqual(
    parseSubscriptionUserinfo(
      'upload=1024; download=2048; total=1048576; expire=1767225600',
    ),
    {
      usedBytes: 3072,
      totalBytes: 1048576,
      expiresAt: new Date(1767225600 * 1000).toISOString(),
    },
  );
  assert.deepEqual(parseSubscriptionUserinfo('total=1000'), {
    usedBytes: null,
    totalBytes: 1000,
    expiresAt: null,
  });
  assert.deepEqual(parseSubscriptionUserinfo('expire=1767225600'), {
    usedBytes: null,
    totalBytes: null,
    expiresAt: new Date(1767225600 * 1000).toISOString(),
  });
  for (const header of [
    undefined,
    null,
    '',
    'garbage',
    'upload=x; download=y; total=z; expire=w',
    'upload=-1; download=2',
    'expire=0',
    'expire=not-a-number',
    'total=99999999999999999999999999',
  ]) {
    assert.equal(
      parseSubscriptionUserinfo(header),
      null,
      `header ${String(header)} must be unknown`,
    );
  }
  // A single side of the usage pair is not silently treated as zero.
  assert.deepEqual(parseSubscriptionUserinfo('download=5; total=10'), {
    usedBytes: null,
    totalBytes: 10,
    expiresAt: null,
  });
});

test('a successful fetch returns headers, quota and fetch time without leaking the URL on error', async () => {
  const server = await serve((_req, res) => {
    res.writeHead(200, {
      'content-type': 'text/yaml; charset=utf-8',
      etag: '"abc123"',
      'last-modified': 'Sat, 29 Nov 2026 12:00:00 GMT',
      'subscription-userinfo': 'upload=10; download=20; total=1000; expire=1767225600',
    });
    res.end('mixed-port: 7890\n');
  });
  try {
    const result = await fetchSubscriptionDetailed({
      url: `${server.url}/sub?token=SUPER-SECRET`,
      now: () => new Date('2026-11-29T12:00:00.000Z'),
    });
    assert.equal(result.body.toString('utf8'), 'mixed-port: 7890\n');
    assert.deepEqual(result.metadata, {
      statusCode: 200,
      finalUrl: `${server.url}/sub?token=SUPER-SECRET`,
      contentType: 'text/yaml; charset=utf-8',
      etag: '"abc123"',
      lastModified: 'Sat, 29 Nov 2026 12:00:00 GMT',
      quota: {
        usedBytes: 30,
        totalBytes: 1000,
        expiresAt: new Date(1767225600 * 1000).toISOString(),
      },
      fetchedAt: '2026-11-29T12:00:00.000Z',
    });
    // The compatibility wrapper still returns only the body.
    const body = await fetchSubscription({ url: `${server.url}/sub` });
    assert.equal(body.toString('utf8'), 'mixed-port: 7890\n');
  } finally {
    await server.close();
  }
});

test('missing quota metadata is unknown, never zero or unlimited', async () => {
  const server = await serve((_req, res) => {
    res.writeHead(200);
    res.end('x: 1\n');
  });
  try {
    const result = await fetchSubscriptionDetailed({ url: `${server.url}/sub` });
    assert.equal(result.metadata.quota, null);
    assert.equal(result.metadata.etag, null);
    assert.equal(result.metadata.lastModified, null);
  } finally {
    await server.close();
  }
});

test('HTTP failures are typed and messages stay host-only', async () => {
  const server = await serve((_req, res) => {
    res.writeHead(503);
    res.end('down');
  });
  try {
    await assert.rejects(
      fetchSubscriptionDetailed({ url: `${server.url}/sub?token=SUPER-SECRET` }),
      (error) => {
        assert.ok(error instanceof SubscriptionError);
        assert.equal(error.kind, 'http_status');
        assert.ok(!error.message.includes('SUPER-SECRET'));
        assert.ok(!error.message.includes('/sub'));
        assert.match(error.message, /HTTP 503 from 127\.0\.0\.1/);
        return true;
      },
    );
  } finally {
    await server.close();
  }
});

test('timeouts and oversized bodies get distinct failure classes', async () => {
  const hanging = await serve(() => {});
  try {
    await assert.rejects(
      fetchSubscriptionDetailed({ url: `${hanging.url}/sub`, timeoutMs: 50 }),
      (error) => error instanceof SubscriptionError && error.kind === 'timeout',
    );
  } finally {
    await hanging.close();
  }

  const large = await serve((_req, res) => {
    res.writeHead(200);
    res.end('x'.repeat(2048));
  });
  try {
    await assert.rejects(
      fetchSubscriptionDetailed({ url: `${large.url}/sub`, maxBytes: 64 }),
      (error) => error instanceof SubscriptionError && error.kind === 'too_large',
    );
  } finally {
    await large.close();
  }
});

test('cross-origin redirects drop authorization and report the final origin', async () => {
  let receivedAuth;
  const target = await serve((req, res) => {
    receivedAuth = req.headers.authorization;
    res.writeHead(200);
    res.end('ok');
  });
  const source = await serve((_req, res) => {
    res.writeHead(302, { location: `${target.url}/other` });
    res.end();
  });
  try {
    const result = await fetchSubscriptionDetailed({
      url: `http://user:pass@127.0.0.1:${new URL(source.url).port}/sub`,
    });
    assert.equal(receivedAuth, undefined, 'authorization is not forwarded across origins');
    assert.equal(result.metadata.finalUrl, `${target.url}/other`);
    assert.equal(result.body.toString('utf8'), 'ok');
  } finally {
    await source.close();
    await target.close();
  }
});

test('invalid URLs and a missing proxy configuration fail before any request', async () => {
  await assert.rejects(
    fetchSubscriptionDetailed({ url: 'not a url' }),
    (error) => error instanceof SubscriptionError && error.kind === 'invalid_url',
  );
  await assert.rejects(
    fetchSubscriptionDetailed({ url: 'ftp://example.invalid/x' }),
    (error) =>
      error instanceof SubscriptionError && error.kind === 'unsupported_scheme',
  );
  await assert.rejects(
    fetchSubscriptionDetailed({
      url: 'http://example.invalid/x',
      withProxy: true,
    }),
    (error) => error instanceof SubscriptionError && error.kind === 'proxy_missing',
  );
});
