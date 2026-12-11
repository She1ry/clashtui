/**
 * Instance singleton, publish gate and state locks (implementation task 1.3).
 *
 * Covers contention, the documented `publish → state` order, the missing
 * `flock` utility, stale-socket reclamation and the fact that the legacy
 * config-lock protocol is untouched.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  LockError,
  LockOrderError,
  PublishGate,
  acquireConfigLock,
  acquireSingletonLock,
  acquireStateLock,
  instanceLockPath,
  isLockHeld,
  reclaimStaleSocket,
} from '../dist/index.js';

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-locks-${label}-`));
}

function flockProbe(path) {
  return spawnSync('flock', ['-n', path, 'true'], { encoding: 'utf8' });
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

const MISSING_UTILITY = 'clashtui-no-such-flock-utility';

function assertMissingUtility(error) {
  return (
    error instanceof LockError &&
    /not found/.test(error.message) &&
    /refusing/.test(error.message)
  );
}

test('the daemon singleton excludes a second daemon and releases cleanly', async () => {
  const locks = tempDir('singleton');
  const first = await acquireSingletonLock(locks, { timeoutMs: 500 });
  try {
    assert.equal(isLockHeld(first), true);
    assert.equal(first.path, instanceLockPath(locks, 'daemon'));
    assert.notEqual(flockProbe(first.path).status, 0, 'a foreign flock must fail');

    await assert.rejects(
      acquireSingletonLock(locks, { timeoutMs: 150 }),
      /timed out waiting for the daemon singleton lock/,
    );
  } finally {
    first.release();
  }
  assert.equal(isLockHeld(first), false);

  const second = await acquireSingletonLock(locks, { timeoutMs: 500 });
  second.release();
});

test('the publish gate takes the state lock second and releases it', async () => {
  const locks = tempDir('publish');
  const gate = await PublishGate.open(locks, { timeoutMs: 500 });
  let observedHeld = false;
  try {
    assert.equal(gate.held, true);
    assert.equal(gate.path, instanceLockPath(locks, 'publish'));
    assert.notEqual(flockProbe(gate.path).status, 0, 'a second publish fails');

    await gate.withStateLock(async () => {
      const statePath = instanceLockPath(locks, 'state');
      observedHeld = flockProbe(statePath).status !== 0;
    });
    // The state lock is released before withStateLock resolves.
    const statePath = instanceLockPath(locks, 'state');
    assert.equal(await waitFor(() => flockProbe(statePath).status === 0), true);
  } finally {
    gate.release();
  }
  assert.equal(observedHeld, true, 'the state lock must be held inside');
  assert.equal(gate.held, false);
  await assert.rejects(gate.withStateLock(async () => {}), LockOrderError);

  const reopened = await PublishGate.open(locks, { timeoutMs: 500 });
  reopened.release();
});

test('the state lock refuses to be taken before the publish gate', async () => {
  const locks = tempDir('order');
  await assert.rejects(
    acquireStateLock(locks, { timeoutMs: 500 }),
    (error) =>
      error instanceof LockOrderError &&
      /acquire the configuration publish lock before the state lock/.test(
        error.message,
      ),
  );

  // The explicit read-only recovery escape hatch is named, not implicit.
  const recovery = await acquireStateLock(locks, {
    timeoutMs: 500,
    allowWithoutPublish: true,
  });
  recovery.release();
});

test('a present publish gate allows a standalone state lock', async () => {
  const locks = tempDir('order-open');
  const gate = await PublishGate.open(locks, { timeoutMs: 500 });
  try {
    const direct = await acquireStateLock(locks, { timeoutMs: 500 });
    direct.release();
  } finally {
    gate.release();
  }
});

test('every instance lock fails closed when the flock utility is missing', async () => {
  const locks = tempDir('missing-flock');
  await assert.rejects(
    acquireSingletonLock(locks, { lockUtility: MISSING_UTILITY }),
    assertMissingUtility,
  );
  await assert.rejects(
    PublishGate.open(locks, { lockUtility: MISSING_UTILITY }),
    assertMissingUtility,
  );
  await assert.rejects(
    acquireStateLock(locks, {
      lockUtility: MISSING_UTILITY,
      allowWithoutPublish: true,
    }),
    assertMissingUtility,
  );
});

test('a stale socket is reclaimed only while the singleton lock is held', async () => {
  const locks = tempDir('socket');
  const runtime = tempDir('socket-runtime');
  const socketPath = join(runtime, 'control.sock');

  // A daemon killed with SIGKILL leaves its socket path behind: create a real
  // Unix socket in a short-lived child, then kill it without cleanup.
  const child = spawn(
    process.execPath,
    [
      '-e',
      "const net=require('node:net');const s=net.createServer();s.listen(process.argv[1],()=>process.kill(process.pid,'SIGKILL'));",
      socketPath,
    ],
    { stdio: 'ignore' },
  );
  await new Promise((resolve) => child.once('exit', resolve));
  assert.equal(await waitFor(() => existsSync(socketPath)), true);

  const singleton = await acquireSingletonLock(locks, { timeoutMs: 500 });
  try {
    // A released descriptor is not proof of ownership.
    const fake = { path: instanceLockPath(locks, 'daemon'), fd: -1, release: () => {} };
    assert.throws(
      () => reclaimStaleSocket(socketPath, { singleton: fake }),
      /is not held/,
    );
    assert.equal(existsSync(socketPath), true, 'refused call must not delete');

    assert.deepEqual(reclaimStaleSocket(socketPath, { singleton }), {
      reclaimed: true,
      reason: 'stale',
    });
    assert.equal(existsSync(socketPath), false);
    assert.deepEqual(reclaimStaleSocket(socketPath, { singleton }), {
      reclaimed: false,
      reason: 'absent',
    });

    const notASocket = join(runtime, 'not-a-socket');
    writeFileSync(notASocket, 'user data');
    assert.throws(
      () => reclaimStaleSocket(notASocket, { singleton }),
      /Refusing to reclaim .* not a socket/,
    );
    assert.equal(existsSync(notASocket), true);
  } finally {
    singleton.release();
  }
});

test('instance locks create a private lock directory and stable file names', async () => {
  const root = tempDir('layout');
  const locks = join(root, 'locks');
  const gate = await PublishGate.open(locks, { timeoutMs: 500 });
  gate.release();
  assert.deepEqual(readdirSync(locks).sort(), ['publish.lock']);
  assert.equal(instanceLockPath(locks, 'state'), join(locks, 'state.lock'));
  assert.equal(instanceLockPath(locks, 'daemon'), join(locks, 'daemon.lock'));
  assert.throws(
    () => instanceLockPath(locks, 'nope'),
    /unknown instance lock kind/,
  );
});

test('the legacy inherited config lock still works alongside instance locks', async () => {
  const root = tempDir('legacy');
  const live = join(root, 'config.yaml');
  writeFileSync(live, 'live-bytes');
  const lock = await acquireConfigLock(live, { timeoutMs: 1000 });
  try {
    assert.equal(lock.owned, true);
    const handoff = lock.handoff();
    assert.equal(handoff.env['CLASHTUI_LOCK_HELD'], '1');
    assert.equal(handoff.env['CLASHTUI_LOCK_PATH'], `${live}.lock`);
    assert.equal(handoff.stdio[9], lock.fd);
  } finally {
    lock.release();
  }
});
