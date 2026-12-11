/**
 * Subscription downloader (migration task 3.5).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import {
  fetchSubscription,
  stripUserinfo,
} from '../dist/index.js';

async function server(handler) {
  const seen = [];
  const instance = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    handler(req, res);
  });
  await new Promise((resolve) => instance.listen(0, '127.0.0.1', resolve));
  const address = instance.address();
  return {
    url: `http://127.0.0.1:${address.port}`,
    seen,
    close: () => new Promise((resolve) => instance.close(resolve)),
  };
}

test('strips userinfo into a Basic header', () => {
  assert.deepEqual(stripUserinfo('https://user:pass@example.com/sub?x=1'), {
    url: 'https://example.com/sub?x=1',
    authorization: `Basic ${Buffer.from('user:pass').toString('base64')}`,
  });
  assert.deepEqual(stripUserinfo('https://user@example.com/sub'), {
    url: 'https://example.com/sub',
    authorization: `Basic ${Buffer.from('user:').toString('base64')}`,
  });
  assert.deepEqual(stripUserinfo('https://example.com/sub'), {
    url: 'https://example.com/sub',
    authorization: undefined,
  });
});

test('sends UA/auth, follows same-origin redirects and keeps auth', async () => {
  const fake = await server((req, res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, { Location: '/final' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/yaml' });
    res.end('proxies: []\n');
  });
  try {
    const body = await fetchSubscription({
      url: `http://user:pass@127.0.0.1:${new URL(fake.url).port}/redirect`,
      userAgent: 'test-agent',
    });
    assert.equal(body.toString(), 'proxies: []\n');
    const final = fake.seen.at(-1);
    assert.equal(final.url, '/final');
    assert.equal(final.headers['user-agent'], 'test-agent');
    assert.equal(
      final.headers.authorization,
      `Basic ${Buffer.from('user:pass').toString('base64')}`,
    );
  } finally {
    await fake.close();
  }
});

test('drops auth on a cross-origin redirect', async () => {
  const other = await server((req, res) => {
    res.writeHead(200);
    res.end('cross');
  });
  const first = await server((req, res) => {
    res.writeHead(302, { Location: `${other.url}/final` });
    res.end();
  });
  try {
    const body = await fetchSubscription({
      url: `http://user:pass@127.0.0.1:${new URL(first.url).port}/start`,
    });
    assert.equal(body.toString(), 'cross');
    assert.equal(other.seen[0].headers.authorization, undefined);
  } finally {
    await first.close();
    await other.close();
  }
});

test('rejects loops, missing locations, non-http redirects and bad statuses', async () => {
  const fake = await server((req, res) => {
    if (req.url === '/loop') {
      res.writeHead(302, { Location: '/loop' });
      res.end();
      return;
    }
    if (req.url === '/no-location') {
      res.writeHead(302);
      res.end();
      return;
    }
    if (req.url === '/ftp') {
      res.writeHead(302, { Location: 'ftp://example.com/x' });
      res.end();
      return;
    }
    res.writeHead(500);
    res.end('no');
  });
  try {
    const base = `http://127.0.0.1:${new URL(fake.url).port}`;
    await assert.rejects(
      fetchSubscription({ url: `${base}/loop` }),
      /too many redirects/,
    );
    await assert.rejects(
      fetchSubscription({ url: `${base}/no-location` }),
      /without Location/,
    );
    await assert.rejects(
      fetchSubscription({ url: `${base}/ftp` }),
      /non-HTTP scheme/,
    );
    await assert.rejects(
      fetchSubscription({ url: `${base}/bad` }),
      /HTTP 500 from 127\.0\.0\.1/,
    );
  } finally {
    await fake.close();
  }
});

test('enforces the body cap', async () => {
  const fake = await server((req, res) => {
    res.writeHead(200);
    res.end('x'.repeat(100));
  });
  try {
    await assert.rejects(
      fetchSubscription({
        url: `http://127.0.0.1:${new URL(fake.url).port}/big`,
        maxBytes: 10,
      }),
      /downloaded profile exceeds the safety limit/,
    );
  } finally {
    await fake.close();
  }
});

test('uses an explicit HTTP proxy only when requested', async () => {
  const proxy = await server((req, res) => {
    assert.match(req.url, /^http:\/\/example\.invalid\//);
    res.writeHead(200);
    res.end('via-proxy');
  });
  try {
    const proxyAddr = `http://127.0.0.1:${new URL(proxy.url).port}`;
    const body = await fetchSubscription({
      url: 'http://example.invalid/sub',
      withProxy: true,
      proxyAddr,
    });
    assert.equal(body.toString(), 'via-proxy');

    await assert.rejects(
      fetchSubscription({ url: 'http://example.invalid/sub', withProxy: true }),
      /no proxy address/,
    );
  } finally {
    await proxy.close();
  }
});
