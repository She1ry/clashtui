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
  ensureForegroundService,
  run,
  SetupService,
} from '../dist/index.js';
import { readControllerSecret } from '../dist/daemon/production.js';

const NOW = '2026-12-11T00:00:00.000Z';
const PACKAGE_DIR = fileURLToPath(new URL('../', import.meta.url));
const CLI = join(PACKAGE_DIR, 'dist', 'cli.js');
const DAEMON = join(PACKAGE_DIR, 'dist', 'daemon', 'main.js');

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

function startStandaloneManager(root, env) {
  const manager = spawn(process.execPath, [DAEMON, `--instance=${root}`], {
    cwd: root,
    env,
    stdio: 'ignore',
  });
  return manager;
}

function cliDaemonStatus(root, env) {
  return spawnSync(process.execPath, [CLI, `--instance=${root}`, 'daemon', 'status', '--json'], {
    encoding: 'utf8',
    env,
    timeout: 5_000,
  });
}

test('interactive external startup launches once, waits for both services, and keeps a private log', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-detached-start-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'instance');
  mkdirSync(root, { mode: 0o700 });
  const marker = join(base, 'core.log');
  createInstance(root, marker, '5');
  const env = testEnvironment(join(base, 'home'), root, marker);
  mkdirSync(env.HOME, { recursive: true, mode: 0o700 });
  let launcherPid = null;
  t.after(() => {
    if (launcherPid !== null && isAlive(launcherPid)) process.kill(-launcherPid, 'SIGTERM');
  });

  const [first, concurrent] = await Promise.all([
    ensureForegroundService(root, { cliEntry: CLI, env, timeoutMs: 8_000 }),
    ensureForegroundService(root, { cliEntry: CLI, env, timeoutMs: 8_000 }),
  ]);
  launcherPid = first.launcherPid;
  assert.equal(first.running, true);
  assert.equal(concurrent.launcherPid, first.launcherPid, 'concurrent TUI opens share the winning launcher');
  assert.notEqual(first.managerPid, null);
  assert.notEqual(first.corePid, null);
  await waitFor(() => markerPids(marker).length === 1);
  assert.deepEqual(markerPids(marker), [first.corePid]);

  const log = join(root, 'run', 'startup.log');
  assert.equal(assertPrivateUserConfigFile(log).mode & 0o077, 0);
  const second = await ensureForegroundService(root, { cliEntry: CLI, env, timeoutMs: 1_000 });
  assert.equal(second.launcherPid, first.launcherPid, 'a second TUI open reuses the ready launcher');
  assert.deepEqual(markerPids(marker), [first.corePid], 'a second TUI open does not start another core');

  await stopEntry({
    exitCode: null,
    signalCode: null,
    kill: (signal) => process.kill(-first.launcherPid, signal),
    once: (event, callback) => {
      if (event === 'exit') {
        const poll = setInterval(() => {
          if (!isAlive(first.launcherPid)) {
            clearInterval(poll);
            callback();
          }
        }, 20);
      }
    },
  });
  launcherPid = null;
  await waitFor(() => markerPids(marker, 'stop').includes(first.corePid));
});

test('interactive startup waits for a concurrent launcher to acquire ownership', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-competing-start-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'instance');
  mkdirSync(root, { mode: 0o700 });
  const marker = join(base, 'core.log');
  createInstance(root, marker, '6');
  const env = testEnvironment(join(base, 'home'), root, marker);
  mkdirSync(env.HOME, { recursive: true, mode: 0o700 });
  let competingLauncher = null;
  let launcherPid = null;
  t.after(() => {
    if (launcherPid !== null && isAlive(launcherPid)) process.kill(-launcherPid, 'SIGTERM');
  });

  const launchCompetitor = () => {
    const timer = setTimeout(() => {
      competingLauncher = spawn(process.execPath, [CLI, `--instance=${root}`, 'service', 'run'], {
        cwd: root,
        env,
        detached: true,
        stdio: 'ignore',
      });
      launcherPid = competingLauncher.pid ?? null;
    }, 200);
    t.after(() => clearTimeout(timer));
    return {
      pid: undefined,
      once(event, callback) {
        if (event === 'exit') setTimeout(() => callback(1, null), 0);
        return this;
      },
      unref() {},
    };
  };

  const ready = await ensureForegroundService(root, {
    cliEntry: CLI,
    env,
    spawn: launchCompetitor,
    timeoutMs: 8_000,
    pollMs: 25,
  });
  assert.equal(ready.running, true);
  assert.equal(ready.launcherPid, launcherPid);
  assert.notEqual(ready.managerPid, null);
  assert.notEqual(ready.corePid, null);
  await waitFor(() => markerPids(marker).length === 1);
  assert.deepEqual(markerPids(marker), [ready.corePid]);
});

test('interactive `clashtui` starts an external instance before opening the TUI', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-cli-autostart-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const root = join(home, '.local', 'share', 'clashtui', 'default');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  createInstance(root, join(base, 'core.log'), '7');
  const env = testEnvironment(home, root, join(base, 'core.log'));
  env.CLASHTUI_INSTANCE = root;
  const output = [];
  const order = [];
  const code = await run([], {
    stdout: (text) => output.push(text),
    stderr: (text) => output.push(text),
  }, {
    env,
    interactive: true,
    ensureExternalService: async (input) => {
      order.push('services');
      assert.equal(input.instanceRoot, root);
      assert.equal(input.cliEntry, process.argv[1]);
    },
    openTui: async (instanceRoot) => {
      order.push('tui');
      assert.equal(instanceRoot, root);
      return 0;
    },
  });
  assert.equal(code, 0, output.join(''));
  assert.deepEqual(order, ['services', 'tui']);
});

test('help and management commands never auto-start an external service', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-cli-readonly-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const root = join(home, '.local', 'share', 'clashtui', 'default');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  createInstance(root, join(base, 'core.log'), '8');
  const env = testEnvironment(home, root, join(base, 'core.log'));
  let starts = 0;
  const io = { stdout: () => {}, stderr: () => {} };
  const startup = {
    env,
    interactive: true,
    ensureExternalService: async () => { starts += 1; },
    openTui: async () => { starts += 1; return 0; },
  };
  assert.equal(await run(['--help'], io, startup), 0);
  for (const command of [['status'], ['doctor']]) {
    await run([`--instance=${root}`, ...command], io, startup);
  }
  assert.equal(starts, 0, 'read-only commands do not start services or enter the TUI');
});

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

test('service run replaces a verified orphan manager when its managed core is stopped', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-orphan-manager-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'instance');
  mkdirSync(root, { mode: 0o700 });
  const marker = join(base, 'core.log');
  createInstance(root, marker, '6');
  const env = testEnvironment(join(base, 'home'), root, marker);
  mkdirSync(env.HOME, { recursive: true, mode: 0o700 });

  let orphan = startStandaloneManager(root, env);
  let launcher = null;
  let core = null;
  try {
    await waitFor(() => {
      const status = cliStatus(root, env);
      if (status.status !== 0) return false;
      try {
        return JSON.parse(status.stdout).data.daemon.pid === orphan.pid;
      } catch {
        return false;
      }
    });

    launcher = spawn(process.execPath, [CLI, `--instance=${root}`, 'service', 'run'], {
      cwd: root,
      env,
      stdio: 'ignore',
    });
    await waitFor(() => {
      const record = owner(root);
      return record !== null && record.managerPid !== null && record.managerPid !== orphan.pid && record.corePid !== null;
    }, 10_000, 50);
    core = owner(root).corePid;
    await waitFor(() => !isAlive(orphan.pid));
    await waitFor(() => markerPids(marker).length === 1);
    assert.equal(markerPids(marker).length, 1, 'the replacement launcher starts exactly one core');
    assert.equal(cliStatus(root, env).status, 0, 'the recovered manager serves the instance');
  } finally {
    if (launcher !== null) await stopEntry(launcher).catch(() => {});
    if (orphan !== null) await stopEntry(orphan).catch(() => {});
    if (core !== null && isAlive(core)) process.kill(core, 'SIGTERM');
  }
});

test('service run leaves an unmanaged live core and orphan manager untouched', async (t) => {
  const base = mkdtempSync(join(tmpdir(), 'clashtui-orphan-core-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'instance');
  mkdirSync(root, { mode: 0o700 });
  const marker = join(base, 'core.log');
  createInstance(root, marker, '7');
  const env = testEnvironment(join(base, 'home'), root, marker);
  mkdirSync(env.HOME, { recursive: true, mode: 0o700 });

  const core = spawn(join(root, 'bin', 'current', 'mihomo'), [
    '-d', join(root, 'runtime'), '-f', join(root, 'runtime', 'current'),
  ], { cwd: root, env, stdio: 'ignore' });
  let manager = null;
  try {
    await waitFor(() => markerPids(marker).length === 1);

    const withoutManager = spawnSync(process.execPath, [CLI, `--instance=${root}`, 'service', 'run'], {
      encoding: 'utf8',
      env,
      timeout: 5_000,
    });
    assert.notEqual(withoutManager.status, 0);
    assert.match(withoutManager.stderr, /managed Mihomo pid .* already run outside a foreground launcher/);
    assert.equal(isAlive(core.pid), true, 'a live core is not signalled when no manager lock exists');
    assert.equal(owner(root), null, 'a live core prevents foreground ownership from being recorded');

    manager = startStandaloneManager(root, env);
    await waitFor(() => cliDaemonStatus(root, env).status === 0);

    const attempt = spawnSync(process.execPath, [CLI, `--instance=${root}`, 'service', 'run'], {
      encoding: 'utf8',
      env,
      timeout: 5_000,
    });
    assert.notEqual(attempt.status, 0);
    assert.match(attempt.stderr, /managed Mihomo pid .* still run outside a foreground launcher/);
    assert.equal(isAlive(manager.pid), true, 'the manager remains untouched when a core is live');
    assert.equal(isAlive(core.pid), true, 'the core remains untouched when its ownership is unmanaged');
    assert.equal(owner(root), null, 'the failed takeover does not record foreground ownership');

    await assert.rejects(
      ensureForegroundService(root, { cliEntry: CLI, env, timeoutMs: 6_000 }),
      (error) => {
        assert.match(error.message, /private log at .*run\/startup\.log/);
        return true;
      },
    );
    assert.equal(isAlive(manager.pid), true, 'auto-start failure also leaves the orphan manager untouched');
    assert.equal(isAlive(core.pid), true, 'auto-start failure also leaves the unmanaged core untouched');
    assert.match(readFileSync(join(root, 'run', 'startup.log'), 'utf8'), /still run outside a foreground launcher/);
  } finally {
    if (manager !== null) await stopEntry(manager).catch(() => {});
    await stopEntry(core).catch(() => {});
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
