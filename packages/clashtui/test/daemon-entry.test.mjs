/**
 * Daemon entry point: headless module graph and real process lifecycle
 * (tasks 3.1/3.5). The daemon must never import Ink/React or the TUI/CLI
 * modules, and a spawned daemon must serve exactly one explicit socket.
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  IpcClient,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';
import { isolatedProcessEnv } from './helpers.mjs';

const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const MAIN = join(DIST, 'daemon', 'main.js');
const NOW = '2026-11-29T12:00:00.000Z';

async function waitFor(predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

function moduleGraph(entry) {
  const files = new Set();
  const packages = new Set();
  const queue = [resolve(entry)];
  while (queue.length > 0) {
    const file = queue.shift();
    if (files.has(file)) continue;
    files.add(file);
    const text = readFileSync(file, 'utf8');
    const specifiers = [
      ...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g),
      ...text.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g),
      ...text.matchAll(/\bimport\s+['"]([^'"]+)['"]/g),
    ].map((match) => match[1]);
    for (const specifier of specifiers) {
      if (specifier.startsWith('.')) {
        queue.push(resolve(dirname(file), specifier));
      } else if (specifier.startsWith('node:')) {
        continue;
      } else {
        packages.add(specifier);
      }
    }
  }
  return { files: [...files], packages: [...packages] };
}

test('the daemon module graph does not load Ink, React, TUI or CLI code', () => {
  const graph = moduleGraph(MAIN);
  assert.ok(graph.files.length > 10);
  for (const name of graph.packages) {
    assert.ok(
      !['ink', 'react', 'ink-testing-library'].includes(name) &&
        !name.startsWith('ink/') &&
        !name.startsWith('react/'),
      `daemon must not depend on ${name}`,
    );
  }
  for (const file of graph.files) {
    const relativePath = relative(DIST, file);
    assert.ok(!relativePath.startsWith('tui/'), `daemon must not load ${relativePath}`);
    assert.ok(!relativePath.startsWith('cli/'), `daemon must not load ${relativePath}`);
    assert.ok(
      !relativePath.replaceAll('\\', '/').includes('/tui/'),
      `daemon must not load ${relativePath}`,
    );
  }
  const source = readFileSync(MAIN, 'utf8');
  assert.ok(source.startsWith('#!'), 'the daemon entry keeps a shebang');
});

function prepareInstance(root) {
  const instance = {
    schemaVersion: 2,
    instanceId: 'inst_0123456789abcdef01234567',
    user: 'ubuntu',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: NOW,
  };
  writeFileSync(join(root, 'instance.json'), serializeInstance(instance), {
    mode: 0o600,
  });
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 4,
      activeProfileId: null,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: {},
    }),
    { mode: 0o600 },
  );
  return instance;
}

test('a spawned daemon serves one explicit socket and exits cleanly on SIGTERM', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-entry-'));
  const runtime = mkdtempSync(join(tmpdir(), 'clashtui-entry-rt-'));
  const instance = prepareInstance(root);
  const child = spawn(process.execPath, [MAIN, `--config-dir=${root}`], {
    env: isolatedProcessEnv({ XDG_RUNTIME_DIR: runtime }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));

  try {
    const runtimeDir = join(runtime, 'clashtui', instance.instanceId);
    const socketPath = join(runtimeDir, 'control.sock');
    const tokenPath = join(runtimeDir, 'control.token');
    assert.equal(
      await waitFor(() => existsSync(socketPath) && existsSync(tokenPath)),
      true,
      stderr,
    );
    const token = readFileSync(tokenPath, 'utf8').trim();
    const client = new IpcClient({ socketPath, token });
    const handshake = await client.handshake();
    assert.equal(handshake.instanceId, instance.instanceId);
    assert.equal(handshake.stateRevision, 4);
    const status = await client.status();
    assert.equal(status.daemon.pid, child.pid);
    assert.equal(status.state.revision, 4);

    // The socket is the only listener: the runtime dir holds just the
    // control socket and token, and no default controller is contacted.
    assert.deepEqual(readdirSync(runtimeDir).sort(), [
      'control.sock',
      'control.token',
    ]);
  } finally {
    child.kill('SIGTERM');
    const code = await new Promise((resolve) => child.once('exit', resolve));
    assert.equal(code, 0);
  }

  const runtimeDir = join(runtime, 'clashtui', instance.instanceId);
  assert.equal(existsSync(join(runtimeDir, 'control.sock')), false);
  assert.match(stderr, /listening on/);
});

test('an invalid --config-dir exits with a usage error', async () => {
  const child = spawn(process.execPath, [MAIN, '--config-dir='], {
    env: isolatedProcessEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));
  const code = await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(code, 2);
  assert.match(stderr, /--config-dir=<DIR> requires a value/);
});

test('the daemon and its tests never hard-code a production controller endpoint', () => {
  const testDirectory = fileURLToPath(new URL('.', import.meta.url));
  const files = [
    join(testDirectory, 'daemon-ipc.test.mjs'),
    join(testDirectory, 'daemon-observations.test.mjs'),
    resolve(DIST, 'daemon', 'assembly.js'),
    resolve(DIST, 'daemon', 'server.js'),
    resolve(DIST, 'ipc', 'client.js'),
  ];
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\/)/.test(line))
      .join('\n');
    assert.ok(
      !text.includes('127.0.0.1:9090'),
      `${relative(DIST, file)} must not reference the live controller`,
    );
  }
});

test('the production application is assembled and mutations are durable operations', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-entry-app-'));
  const runtime = mkdtempSync(join(tmpdir(), 'clashtui-entry-app-rt-'));
  const instance = prepareInstance(root);
  const child = spawn(process.execPath, [MAIN, `--config-dir=${root}`], {
    env: isolatedProcessEnv({ XDG_RUNTIME_DIR: runtime }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => (stderr += chunk));
  try {
    const runtimeDir = join(runtime, 'clashtui', instance.instanceId);
    const socketPath = join(runtimeDir, 'control.sock');
    const tokenPath = join(runtimeDir, 'control.token');
    assert.equal(
      await waitFor(() => existsSync(socketPath) && existsSync(tokenPath)),
      true,
      stderr,
    );
    const token = readFileSync(tokenPath, 'utf8').trim();
    const client = new IpcClient({ socketPath, token });
    const listed = await client.request('GET', '/v1/app/profiles');
    assert.deepEqual(listed, [], 'the production router answers application reads');
    await assert.rejects(
      client.request('POST', '/v1/app/profiles', {
        name: 'bad/name',
        file: '/tmp/not-there',
      }),
      // A validation failure is the caller's problem, not an internal error.
      (error) => error.code === 'invalid_request',
    );
    const operations = await client.listOperations({ limit: 10 });
    assert.equal(operations.operations.length >= 1, true, stderr);
    assert.equal(operations.operations[0].kind, 'profile.import');
  } finally {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
});
