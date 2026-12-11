/**
 * Production callback wiring: fake core + fake controller (task 3.5).
 */

import assert from 'node:assert/strict';
import http from 'node:http';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ApplyStatus,
  ControllerClient,
  countsFromCandidate,
  createMihomoCallbacks,
  deployLockedBytes,
  fingerprintFromMapping,
  healthWithRetry,
  recordApplyOutcome,
} from '../dist/index.js';

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-runtime-${label}-`));
}

function fakeCore(exitCode = 0) {
  const directory = tempDir('core');
  const path = join(directory, 'core.sh');
  writeFileSync(path, `#!/bin/sh\nexit ${exitCode}\n`);
  chmodSync(path, 0o755);
  return path;
}

async function controller({ failVersion = 0, mode = 'Global', mixedPort = 7890 } = {}) {
  const requests = [];
  let versionFailures = 0;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      if (req.url === '/version') {
        if (versionFailures < failVersion) {
          versionFailures += 1;
          res.writeHead(500);
          res.end('no');
          return;
        }
        res.writeHead(200);
        res.end('v1');
        return;
      }
      if (req.url === '/configs' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ mode, mixed_port: mixedPort }));
        return;
      }
      if (req.url === '/configs?force=true' && req.method === 'PUT') {
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    client: new ControllerClient({
      baseUrl: `127.0.0.1:${server.address().port}`,
    }),
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('deploy succeeds with a fake core and a fake controller', async () => {
  const fake = await controller();
  const root = tempDir('deploy');
  const target = join(root, 'config.yaml');
  const old = 'mode: rule\nmixed-port: 7890\n';
  writeFileSync(target, old);

  try {
    const outcome = await deployLockedBytes(
      'mode: global\nmixed-port: 7890\n',
      target,
      fingerprintFromMapping({ mode: 'global', 'mixed-port': 7890 }),
      createMihomoCallbacks({
        binPath: fakeCore(0),
        configDir: root,
        client: fake.client,
      }),
    );
    assert.equal(outcome.status, ApplyStatus.AppliedConfirmed);
    assert.equal(outcome.switchConfirmed, true);
    assert.equal(readFileSync(target, 'utf8'), 'mode: global\nmixed-port: 7890\n');
    assert.ok(fake.requests.some((request) => request.url === '/configs?force=true'));
  } finally {
    await fake.close();
  }
});

test('a rejected core pre-check prevents the controller reload', async () => {
  const fake = await controller();
  const root = tempDir('reject');
  const target = join(root, 'config.yaml');
  writeFileSync(target, 'mode: rule\n');
  try {
    await assert.rejects(
      deployLockedBytes(
        'mode: global\n',
        target,
        fingerprintFromMapping({ mode: 'global' }),
        createMihomoCallbacks({
          binPath: fakeCore(1),
          configDir: root,
          client: fake.client,
        }),
      ),
      /config pre-check failed: `mihomo -t` rejected/,
    );
    assert.equal(readFileSync(target, 'utf8'), 'mode: rule\n');
    assert.equal(
      fake.requests.some((request) => request.url === '/configs?force=true'),
      false,
    );
  } finally {
    await fake.close();
  }
});

test('health retries transient controller failures and can be unconfirmed', async () => {
  const fake = await controller({ failVersion: 2, mode: 'Rule', mixedPort: 1 });
  try {
    const result = await healthWithRetry(
      fake.client,
      fingerprintFromMapping({ mode: 'Global', 'mixed-port': 7890 }),
      { timeoutMs: 1000, retryMs: 10 },
    );
    assert.equal(result.apiHealthy, true);
    assert.equal(result.switchConfirmed, false);
    assert.ok(fake.requests.filter((request) => request.url === '/version').length >= 3);
  } finally {
    await fake.close();
  }
});

test('health fails after the bounded timeout', async () => {
  const fake = await controller({ failVersion: 1000 });
  try {
    await assert.rejects(
      healthWithRetry(fake.client, fingerprintFromMapping({ mode: 'Global' }), {
        timeoutMs: 100,
        retryMs: 10,
      }),
      /runtime health check failed after 100ms/,
    );
  } finally {
    await fake.close();
  }
});

test('last-applied records counts but no config values', () => {
  const root = tempDir('snapshot');
  mkdirSync(join(root, 'extensions'), { recursive: true });
  const candidate = {
    proxies: [{ name: 'secret-node' }],
    'proxy-groups': [{ name: 'G' }],
    rules: ['MATCH,DIRECT'],
    'proxy-providers': { p: { url: 'https://secret.example/sub' } },
    'rule-providers': {},
  };
  assert.deepEqual(countsFromCandidate(candidate), {
    proxies: 1,
    proxyGroups: 1,
    rules: 1,
    proxyProviders: 1,
    ruleProviders: 0,
  });

  const error = recordApplyOutcome({
    configRoot: root,
    settings: { enabled: true, includeProfile: true },
    profile: 'real',
    status: ApplyStatus.AppliedConfirmed,
    switchConfirmed: true,
    candidate,
  });
  assert.equal(error, undefined);
  const text = readFileSync(join(root, 'extensions', 'last-applied.yaml'), 'utf8');
  assert.match(text, /status: applied_confirmed/);
  assert.match(text, /proxies: 1/);
  assert.doesNotMatch(text, /secret-node|secret\.example/);

  const failure = recordApplyOutcome({
    configRoot: root,
    settings: { enabled: true, includeProfile: true },
    profile: 'real',
    status: ApplyStatus.FailedUnchanged,
  });
  assert.equal(failure, undefined);
  assert.match(
    readFileSync(join(root, 'extensions', 'last-applied.yaml'), 'utf8'),
    /status: failed_unchanged/,
  );
  assert.equal(existsSync(join(root, 'extensions', 'last-applied.yaml')), true);
});
