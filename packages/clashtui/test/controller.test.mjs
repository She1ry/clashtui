/**
 * Controller client and basic-info discovery (migration task 3.5).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';

import {
  ControllerClient,
  ControllerError,
  encodeControllerPath,
  normalizeController,
  parseMihomoBasicInfo,
  proxyAddress,
  requestRaw,
} from '../dist/index.js';

async function fakeController(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      });
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    baseUrl: `127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('normalizes controller addresses like the Rust client', () => {
  assert.equal(normalizeController('127.0.0.1:9090'), 'http://127.0.0.1:9090');
  assert.equal(
    normalizeController('https://127.0.0.1:9090'),
    'https://127.0.0.1:9090',
  );
  assert.equal(normalizeController('0.0.0.0:9090'), 'http://127.0.0.1:9090');
  assert.equal(normalizeController('[::1]:9090'), 'http://[::1]:9090');
  assert.throws(() => normalizeController(''), /is empty/);
  assert.throws(
    () => normalizeController('http://127.0.0.1:9090/configs'),
    /without a path/,
  );
  assert.throws(() => normalizeController('127.0.0.1:90 90'), /whitespace/);
});

test('basic info derives controller, secret, UA and proxy address', () => {
  const mihomo = parseMihomoBasicInfo({
    'external-controller': '0.0.0.0:9090',
    'mixed-port': 7890,
    secret: 's',
    'global-ua': 'ua',
  });
  assert.equal(mihomo.externalController, 'http://127.0.0.1:9090');
  assert.equal(mihomo.secret, 's');
  assert.equal(mihomo.globalUa, 'ua');
  assert.equal(proxyAddress(mihomo), 'http://127.0.0.1:7890');

  assert.equal(
    proxyAddress(parseMihomoBasicInfo({ 'external-controller': 'x:1', port: 8080 })),
    'http://127.0.0.1:8080',
  );
  assert.equal(
    proxyAddress(
      parseMihomoBasicInfo({ 'external-controller': 'x:1', 'socks-port': 1080 }),
    ),
    'socks5://127.0.0.1:1080',
  );
  assert.equal(proxyAddress(parseMihomoBasicInfo({ 'external-controller': 'x:1' })), undefined);


});

test('controller requests use auth, JSON and direct loopback transport', async () => {
  const fake = await fakeController((req, res, body) => {
    if (req.url === '/version') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('v1.2.3');
      return;
    }
    if (req.url === '/configs' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ mode: 'Rule', mixed_port: 7890 }));
      return;
    }
    if (req.url === '/configs?force=true' && req.method === 'PUT') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ body: JSON.parse(body) }));
      return;
    }
    if (req.url === '/configs' && req.method === 'PATCH') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/restart' && req.method === 'POST') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/proxies/G%2F1' && req.method === 'PUT') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/proxies') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ proxies: {} }));
      return;
    }
    if (req.url === '/providers/proxies') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ providers: {} }));
      return;
    }
    if (req.url === '/connections' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ connections: [] }));
      return;
    }
    if (req.url === '/connections' && req.method === 'DELETE') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const previous = process.env.HTTP_PROXY;
  process.env.HTTP_PROXY = 'http://127.0.0.1:1';
  try {
    const client = new ControllerClient({
      baseUrl: fake.baseUrl,
      secret: 'secret',
    });
    assert.equal(await client.version(), 'v1.2.3');
    assert.equal(await client.getMode(), 'Rule');
    const configs = await client.fetchConfigs();
    assert.equal(configs.mixed_port, 7890);

    await client.reload('/tmp/config.yaml');
    assert.deepEqual(JSON.parse(fake.requests.at(-1).body), {
      path: '/tmp/config.yaml',
      payload: '',
    });
    await client.setMode('Global');
    assert.deepEqual(JSON.parse(fake.requests.at(-1).body), { mode: 'Global' });
    await client.restart();
    assert.deepEqual(JSON.parse(fake.requests.at(-1).body), {
      path: '',
      payload: '',
    });
    await client.selectProxy('G/1', 'node');
    assert.deepEqual(JSON.parse(fake.requests.at(-1).body), { name: 'node' });
    assert.equal(fake.requests.at(-1).url, '/proxies/G%2F1');
    await client.getProxies();
    await client.getProviders();
    await client.getConnections();
    await client.closeConnections();

    for (const request of fake.requests) {
      assert.equal(request.headers.authorization, 'Bearer secret');
    }
    const patch = fake.requests.find((entry) => entry.method === 'PATCH');
    assert.equal(patch.headers['content-type'], 'application/json');
  } finally {
    if (previous === undefined) delete process.env.HTTP_PROXY;
    else process.env.HTTP_PROXY = previous;
    await fake.close();
  }
});

test('non-2xx and timeout responses become stable errors', async () => {
  const fake = await fakeController((req, res) => {
    if (req.url === '/slow') {
      setTimeout(() => {
        res.writeHead(200);
        res.end('late');
      }, 200);
      return;
    }
    res.writeHead(500);
    res.end('no');
  });
  try {
    const client = new ControllerClient({ baseUrl: fake.baseUrl });
    await assert.rejects(
      client.fetchConfigs(),
      (error) =>
        error instanceof ControllerError &&
        error.message === 'HTTP 500 from /configs',
    );
    await assert.rejects(
      requestRaw({
        url: `http://${fake.baseUrl}/slow`,
        method: 'GET',
        timeoutMs: 50,
      }),
      (error) => /timed out|ECONNRESET/.test(error.message),
    );
  } finally {
    await fake.close();
  }
});

test('garbage JSON is reported without dumping the body', async () => {
  const fake = await fakeController((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('not json secret-token');
  });
  try {
    await assert.rejects(
      new ControllerClient({ baseUrl: fake.baseUrl }).fetchConfigs(),
      (error) =>
        error instanceof ControllerError &&
        /Failed to parse \/configs response/.test(error.message) &&
        !error.message.includes('secret-token'),
    );
  } finally {
    await fake.close();
  }
});

test('path encoding matches the Rust encode_path', () => {
  assert.equal(encodeControllerPath('A b/名'), 'A%20b%2F%E5%90%8D');
  assert.equal(encodeControllerPath('a-_.~'), 'a-_.~');
});
