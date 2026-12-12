/** Portable foreground supervision uses only isolated instance fixtures. */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  assertPrivateUserConfigFile,
  SetupService,
} from '../dist/index.js';
import { readControllerSecret } from '../dist/daemon/production.js';

const NOW = '2026-12-11T00:00:00.000Z';
const PACKAGE_DIR = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(PACKAGE_DIR, 'dist', 'cli.js');

async function waitFor(predicate, timeoutMs = 8_000, intervalMs = 20) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error('condition was not reached before timeout');
}

function createInstance(root, marker, suffix) {
  const suffixValue = Number.parseInt(suffix, 16);
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  setup.apply(setup.planNew({
    instanceId: `inst_${suffix.repeat(24)}`,
    user: 'fixture',
    backend: 'external',
    services: { manager: `manager-${suffix}`, core: `core-${suffix}` },
    endpoints: {
      controller: `127.0.0.1:${19090 + suffixValue}`,
      mixedPort: 7890 + suffixValue,
    },
  }));
  assert.match(readControllerSecret(root), /^[0-9a-f]{64}$/);
  mkdirSync(join(root, 'bin', 'versions', 'fixture'), { recursive: true, mode: 0o700 });
  symlinkSync('versions/fixture', join(root, 'bin', 'current'));
  writeFileSync(
    join(root, 'bin', 'versions', 'fixture', 'mihomo'),
    [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "const marker = process.env.CORE_MARKER;",
      "fs.appendFileSync(marker, `start ${process.pid}\\n`);",
      "process.on('SIGTERM', () => { fs.appendFileSync(marker, `stop ${process.pid}\\n`); process.exit(0); });",
      'setInterval(() => {}, 1000);',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );

  return marker;
}

function testEnvironment(home, instanceRoot, marker) {
  return {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, 'config'),
    XDG_DATA_HOME: join(home, 'data'),
    XDG_RUNTIME_DIR: '',
    INSTANCE_ROOT: instanceRoot,
    CORE_MARKER: marker,
  };
}

function writeEntry(root) {
  const entry = join(root, 'configured-entry.sh');
  writeFileSync(
    entry,
    [
      '#!/bin/sh',
      'node "$CLASHTUI_BIN" --instance="$INSTANCE_ROOT" service run &',
      'launcher=$!',
      "trap 'kill -TERM \"$launcher\" 2>/dev/null; wait \"$launcher\" 2>/dev/null; exit 0' TERM INT",
      'wait "$launcher"',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  return entry;
}

function spawnEntry(entry, env) {
  return spawn('/bin/sh', [entry], { env, stdio: 'ignore' });
}

function owner(root) {
  const path = join(root, 'run', 'foreground-owner.json');
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

function markerPids(path, action = 'start') {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith(`${action} `))
    .map((line) => Number(line.slice(action.length + 1)))
    .filter(Number.isInteger);
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stopEntry(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('configured entry did not stop')), 10_000);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function cliStatus(root, env) {
  return spawnSync(process.execPath, [CLI, `--instance=${root}`, 'status', '--json'], {
    encoding: 'utf8',
    env,
    timeout: 5_000,
  });
}

test('the configured shell entry owns one instance, survives CLI exit, and restarts cleanly', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-foreground-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));

  const rootA = join(base, 'instance-a');
  const rootB = join(base, 'instance-b');
  mkdirSync(rootA, { mode: 0o700 });
  mkdirSync(rootB, { mode: 0o700 });
  const markerA = join(base, 'core-a.log');
  const markerB = join(base, 'core-b.log');
  createInstance(rootA, markerA, '1');
  createInstance(rootB, markerB, '2');
  const entryA = writeEntry(base);
  const entryB = writeEntry(base);
  const envA = testEnvironment(join(base, 'home-a'), rootA, markerA);
  const envB = testEnvironment(join(base, 'home-b'), rootB, markerB);
  mkdirSync(envA.HOME, { recursive: true, mode: 0o700 });
  mkdirSync(envB.HOME, { recursive: true, mode: 0o700 });
  envA.CLASHTUI_BIN = CLI;
  envB.CLASHTUI_BIN = CLI;

  let shellA = spawnEntry(entryA, envA);
  let shellB = spawnEntry(entryB, envB);
  try {
    await waitFor(() => {
      const record = owner(rootA);
      return record !== null && record.managerPid !== null && record.corePid !== null;
    });
    await waitFor(() => {
      const record = owner(rootB);
      return record !== null && record.managerPid !== null && record.corePid !== null;
    });
    await waitFor(() => markerPids(markerA).length === 1 && markerPids(markerB).length === 1);
    // The owner record is written as soon as the manager process is spawned;
    // its IPC socket can become ready a little later on slower runners.
    await waitFor(() => {
      const ready = (root, env) => {
        const result = cliStatus(root, env);
        if (result.status !== 0) return false;
        try {
          return JSON.parse(result.stdout).ok === true;
        } catch {
          return false;
        }
      };
      return ready(rootA, envA) && ready(rootB, envB);
    }, 8_000, 100);

    const ownerA = owner(rootA);
    const ownerB = owner(rootB);
    assert.equal(ownerA.schemaVersion, 1);
    assert.equal(ownerA.instanceId, `inst_${'1'.repeat(24)}`);
    assert.equal(ownerA.launcherPid > 0, true);
    assert.equal(assertPrivateUserConfigFile(join(rootA, 'run', 'foreground-owner.json')).mode & 0o077, 0);

    const statusA = cliStatus(rootA, envA);
    assert.equal(statusA.status, 0, JSON.stringify({ error: statusA.error?.message, stderr: statusA.stderr, stdout: statusA.stdout }));
    assert.equal(JSON.parse(statusA.stdout).ok, true);
    const statusB = cliStatus(rootB, envB);
    assert.equal(statusB.status, 0, `${statusB.stderr}\n${statusB.stdout}`);
    assert.equal(JSON.parse(statusB.stdout).ok, true);
    const serviceStatus = spawnSync(process.execPath, [CLI, `--instance=${rootA}`, 'service', 'status', '--json'], {
      encoding: 'utf8',
      env: envA,
      timeout: 5_000,
    });
    assert.equal(serviceStatus.status, 0, `${serviceStatus.stderr}\n${serviceStatus.stdout}`);
    assert.equal(JSON.parse(serviceStatus.stdout).data.running, true);

    const duplicate = spawnSync(process.execPath, [CLI, `--instance=${rootA}`, 'service', 'run'], {
      encoding: 'utf8',
      env: { ...envA, CORE_MARKER: markerA },
      timeout: 5_000,
    });
    assert.notEqual(duplicate.status, 0, 'a second owner for the same instance should be refused');
    assert.equal(owner(rootA).managerPid, ownerA.managerPid);
    assert.equal(owner(rootA).corePid, ownerA.corePid);
    assert.deepEqual(markerPids(markerA), [ownerA.corePid], 'duplicate startup did not launch a second core');

    await stopEntry(shellA);
    shellA = null;
    await waitFor(() => !isAlive(ownerA.managerPid) && !isAlive(ownerA.corePid));
    await waitFor(() => owner(rootA) === null);
    await waitFor(() => markerPids(markerA, 'stop').includes(ownerA.corePid));

    assert.equal(isAlive(ownerB.managerPid), true);
    assert.equal(isAlive(ownerB.corePid), true);
    const stillServingB = cliStatus(rootB, envB);
    assert.equal(stillServingB.status, 0, `${stillServingB.stderr}\n${stillServingB.stdout}`);

    shellA = spawnEntry(entryA, envA);
    await waitFor(() => {
      const record = owner(rootA);
      return record !== null && record.managerPid !== null && record.managerPid !== ownerA.managerPid;
    });
    await waitFor(() => {
      const record = owner(rootA);
      return record !== null && record.corePid !== null && record.corePid !== ownerA.corePid;
    });
    const restarted = cliStatus(rootA, envA);
    assert.equal(restarted.status, 0, `${restarted.stderr}\n${restarted.stdout}`);
    assert.equal(JSON.parse(restarted.stdout).ok, true);
  } finally {
    if (shellA !== null) await stopEntry(shellA).catch(() => {});
    await stopEntry(shellB).catch(() => {});
  }
});

test('foreground startup refuses invalid runtime pointers without changing them or starting Mihomo', (t) => {
  for (const [kind, suffix] of [['regular', '3'], ['dangling', '4'], ['outside', '5']]) {
    const base = mkdtempSync(join(tmpdir(), `clashtui-foreground-${kind}-runtime-`));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const root = join(base, 'instance');
    mkdirSync(root, { mode: 0o700 });
    const marker = join(base, 'core.log');
    createInstance(root, marker, suffix);
    const current = join(root, 'runtime', 'current');
    unlinkSync(current);
    const original = kind === 'regular' ? 'mode: direct\n' : null;
    if (kind === 'regular') {
      writeFileSync(current, original, { mode: 0o600 });
    } else if (kind === 'dangling') {
      symlinkSync('missing.yaml', current);
    } else {
      const outside = join(base, 'outside.yaml');
      writeFileSync(outside, 'secret: preserved\n', { mode: 0o600 });
      symlinkSync(outside, current);
    }
    const originalLink = kind === 'regular' ? null : readlinkSync(current);

    const result = spawnSync(process.execPath, [CLI, `--instance=${root}`, 'service', 'run'], {
      encoding: 'utf8',
      env: testEnvironment(join(base, 'home'), root, marker),
      timeout: 5_000,
    });
    assert.notEqual(result.status, 0, `${kind} pointer unexpectedly launched`);
    const output = `${result.stdout}\n${result.stderr}`;
    assert.match(output, kind === 'regular'
      ? /runtime\/current is a regular file/
      : kind === 'dangling'
        ? /dangling or unreadable symlink/
        : /points outside the managed instance/);
    if (kind === 'regular') assert.equal(readFileSync(current, 'utf8'), original);
    else assert.equal(readlinkSync(current), originalLink);
    assert.equal(existsSync(marker), false, 'the core was not started');
    assert.equal(owner(root), null, 'no launcher ownership was registered');
  }
});
