/**
 * Cross-process config lock (migration task 2.4).
 *
 * The peer protocol is flock(2) on `<live-config>.lock`; available `flock`
 * utilities expose the same kernel primitive the Rust binary uses. These tests
 * cover contention, timeout diagnostics, the inherited fd-9 handoff, forged
 * handles, and missing-utility behavior without touching a real install.
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { LockError, acquireConfigLock } from '../dist/index.js';

const CHILD = fileURLToPath(
  new URL('fixtures/lock-child.mjs', import.meta.url),
);

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-lock-${label}-`));
}

function targetFile(root, name = 'config.yaml') {
  const target = join(root, name);
  writeFileSync(target, 'live-bytes');
  return target;
}

function bash(script, environment, options = {}) {
  return spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: { ...process.env, ...environment },
    ...options,
  });
}

/** Hold the lock from a foreign process; the process becomes `sleep 30`. */
function spawnHolder(lockPath, owner) {
  const script =
    'exec 9>>"$LOCK"; flock -x 9; printf "%s\\n" "$OWNER" > "$LOCK"; exec sleep 30';
  return spawn('bash', ['-c', script], {
    env: { ...process.env, LOCK: lockPath, OWNER: owner },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
}

async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return predicate();
}

function lockOwner(lockPath) {
  try {
    return readFileSync(lockPath, 'utf8').trim();
  } catch {
    return '';
  }
}

function busyboxOptionProbe(root) {
  const realFlock = (process.env.PATH ?? '')
    .split(delimiter)
    .map((dir) => join(dir, 'flock'))
    .find((path) => existsSync(path));
  assert.ok(realFlock, 'the host must provide flock for the lock tests');
  const utility = join(root, 'flock-with-busybox-options');
  const quoted = `'${realFlock.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    utility,
    `#!/bin/sh\nfor arg do\n  case "$arg" in\n    -w|-E) echo "flock: unrecognized option: $arg" >&2; exit 1 ;;\n  esac\ndone\nexec ${quoted} "$@"\n`,
    { mode: 0o755 },
  );
  return utility;
}

test('acquire creates <target>.lock, records the pid and captures the live bytes', async () => {
  const root = tempDir('create');
  const target = targetFile(root);
  const lock = await acquireConfigLock(target, { timeoutMs: 2000 });

  assert.equal(lock.owned, true);
  assert.equal(lock.path, `${target}.lock`);
  assert.equal(lockOwner(lock.path), `pid=${process.pid}`);
  assert.equal(lock.initialLive?.toString('utf8'), 'live-bytes');

  lock.release();
  // The lock file is never deleted: unlinking breaks mutual exclusion.
  assert.equal(existsSync(lock.path), true);
  const again = await acquireConfigLock(target, { timeoutMs: 2000 });
  again.release();
});

test('lock acquisition uses options available in BusyBox flock', async () => {
  const root = tempDir('busybox-options');
  const target = targetFile(root);
  const utility = busyboxOptionProbe(root);
  const lock = await acquireConfigLock(target, {
    timeoutMs: 2000,
    lockUtility: utility,
  });

  assert.equal(lock.owned, true);
  lock.release();
});

test('a second acquisition times out and reports the holder', async () => {
  const root = tempDir('same-process');
  const target = targetFile(root);
  const first = await acquireConfigLock(target, { timeoutMs: 2000 });
  try {
    await assert.rejects(
      acquireConfigLock(target, { timeoutMs: 250 }),
      (error) =>
        error instanceof LockError &&
        error.message.startsWith(
          `timed out after 250ms waiting for the config apply lock ${target}.lock`,
        ) &&
        error.message.includes(`(owner: pid=${process.pid}, diagnostic only)`),
    );
  } finally {
    first.release();
  }

  const after = await acquireConfigLock(target, { timeoutMs: 2000 });
  after.release();
});

test('a foreign holder is detected and named in the timeout', async () => {
  const root = tempDir('foreign');
  const target = targetFile(root);
  const lockPath = `${target}.lock`;
  const holder = spawnHolder(lockPath, 'pid=4242');
  try {
    assert.ok(await waitFor(() => lockOwner(lockPath) === 'pid=4242'));

    await assert.rejects(
      acquireConfigLock(target, { timeoutMs: 300 }),
      (error) =>
        error instanceof LockError &&
        error.message.includes('timed out after 300ms') &&
        error.message.includes('(owner: pid=4242, diagnostic only)') &&
        error.message.includes('do NOT delete the lock file'),
    );
  } finally {
    holder.kill('SIGKILL');
    await new Promise((resolve) => holder.once('close', resolve));
  }

  const after = await acquireConfigLock(target, { timeoutMs: 2000 });
  after.release();
});

test('a missing flock utility fails closed', async () => {
  const root = tempDir('missing-utility');
  const target = targetFile(root);

  await assert.rejects(
    acquireConfigLock(target, {
      timeoutMs: 100,
      lockUtility: '/definitely/not/flock',
    }),
    (error) =>
      error instanceof LockError &&
      error.message.includes("flock utility '/definitely/not/flock' not found") &&
      error.message.includes('refusing to perform a mutating config operation'),
  );

  // The failure must not leave a stale lock: a normal acquisition succeeds.
  const lock = await acquireConfigLock(target, { timeoutMs: 2000 });
  lock.release();
});

test('an inherited lock on fd 9 is accepted without relocking', () => {
  const root = tempDir('inherited');
  const target = targetFile(root);
  const lockPath = `${target}.lock`;

  const result = bash(
    'exec 9>>"$LOCK"; flock -x 9; CLASHTUI_LOCK_HELD=1 CLASHTUI_LOCK_PATH="$LOCK" exec "$NODE" "$CHILD" "$TARGET"',
    { LOCK: lockPath, CHILD, TARGET: target, NODE: process.execPath },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(
    result.stdout,
    /^OK inherited /,
    JSON.stringify({
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
    }),
  );
  assert.match(result.stdout, /initial=live-bytes/);
});

test('a forged flag with no open fd is refused', () => {
  const root = tempDir('forged-nofd');
  const target = targetFile(root);
  // The path check runs first (like the Rust implementation), so the lock
  // file must exist before the fd check can fail.
  writeFileSync(`${target}.lock`, '');
  const result = spawnSync(process.execPath, [CHILD, target], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      CLASHTUI_LOCK_HELD: '1',
      CLASHTUI_LOCK_PATH: `${target}.lock`,
    },
  });
  assert.equal(result.status, 3);
  // Node may already hold an internal fd at 9; either way the forged flag is
  // refused (bad fd or wrong file), never accepted.
  assert.match(
    result.stderr,
    /is not an open lock handle|points to a different file than/,
  );
});

test('a mismatched inherited lock path is refused', () => {
  const root = tempDir('mismatch');
  const target = targetFile(root);
  const lockPath = `${target}.lock`;
  const otherPath = join(root, 'other.lock');
  writeFileSync(otherPath, '');

  const result = bash(
    'exec 9>>"$LOCK"; flock -x 9; CLASHTUI_LOCK_HELD=1 CLASHTUI_LOCK_PATH="$OTHER" exec "$NODE" "$CHILD" "$TARGET"',
    {
      LOCK: lockPath,
      OTHER: otherPath,
      CHILD,
      TARGET: target,
      NODE: process.execPath,
    },
  );
  assert.equal(result.status, 3);
  assert.match(result.stderr, /CLASHTUI_LOCK_HELD is set for/);
  assert.match(result.stderr, /Refusing to skip locking/);
});

test('an fd pointing at another file is refused', () => {
  const root = tempDir('wrong-file');
  const target = targetFile(root);
  const lockPath = `${target}.lock`;
  writeFileSync(lockPath, '');
  const other = join(root, 'other.file');
  writeFileSync(other, '');

  const result = bash(
    'exec 9>>"$OTHER"; CLASHTUI_LOCK_HELD=1 CLASHTUI_LOCK_PATH="$LOCK" exec "$NODE" "$CHILD" "$TARGET"',
    {
      OTHER: other,
      LOCK: lockPath,
      CHILD,
      TARGET: target,
      NODE: process.execPath,
    },
  );
  assert.equal(result.status, 3);
  assert.match(result.stderr, /points to a different file than/);
});

test('an inherited fd that does not hold the lock is refused', async () => {
  const root = tempDir('not-held');
  const target = targetFile(root);
  const lockPath = `${target}.lock`;
  const holder = spawnHolder(lockPath, 'pid=5252');
  try {
    assert.ok(await waitFor(() => lockOwner(lockPath) === 'pid=5252'));

    const result = bash(
      'exec 9>>"$LOCK"; CLASHTUI_LOCK_HELD=1 CLASHTUI_LOCK_PATH="$LOCK" exec "$NODE" "$CHILD" "$TARGET"',
      { LOCK: lockPath, CHILD, TARGET: target, NODE: process.execPath },
    );
    assert.equal(result.status, 3);
    assert.match(result.stderr, /does not hold the lock on/);
  } finally {
    holder.kill('SIGKILL');
    await new Promise((resolve) => holder.once('close', resolve));
  }
});

test('an inherited handle cannot skip validation when flock is missing', () => {
  const root = tempDir('inherited-missing-utility');
  const target = targetFile(root);
  const lockPath = `${target}.lock`;

  const result = bash(
    'exec 9>>"$LOCK"; flock -x 9; CLASHTUI_LOCK_HELD=1 CLASHTUI_LOCK_PATH="$LOCK" CLASHTUI_TEST_FLOCK=/definitely/not/flock exec "$NODE" "$CHILD" "$TARGET"',
    { LOCK: lockPath, CHILD, TARGET: target, NODE: process.execPath },
  );
  assert.equal(result.status, 3);
  assert.match(result.stderr, /cannot validate the inherited config lock/);
  assert.match(result.stderr, /refusing to skip locking/);
});

test('handoff passes fd 9 and the protocol env to a child', async () => {
  const root = tempDir('handoff');
  const target = targetFile(root);
  const lock = await acquireConfigLock(target, { timeoutMs: 2000 });
  try {
    const handoff = lock.handoff();
    const stdio = [...handoff.stdio];
    stdio[0] = 'ignore';
    stdio[1] = 'pipe';
    stdio[2] = 'pipe';

    const result = spawnSync(process.execPath, [CHILD, target], {
      encoding: 'utf8',
      env: { ...process.env, ...handoff.env },
      stdio,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^OK inherited /);

    // The parent still owns the lock while the child exits.
    await assert.rejects(
      acquireConfigLock(target, { timeoutMs: 200 }),
      LockError,
    );
  } finally {
    lock.release();
  }
});

test('a symlinked live config locks its resolved target', async () => {
  const root = tempDir('symlink');
  const real = targetFile(root, 'real.yaml');
  const link = join(root, 'config.yaml');
  symlinkSync(real, link);

  const lock = await acquireConfigLock(link, { timeoutMs: 2000 });
  try {
    assert.equal(lock.path, `${real}.lock`);
    assert.equal(lock.initialLive?.toString('utf8'), 'live-bytes');
  } finally {
    lock.release();
  }
});

test('a missing live config still locks and has no initial bytes', async () => {
  const root = tempDir('missing-live');
  const target = join(root, 'nested', 'config.yaml');
  const lock = await acquireConfigLock(target, { timeoutMs: 2000 });
  try {
    assert.equal(lock.initialLive, undefined);
    assert.equal(existsSync(`${target}.lock`), true);
  } finally {
    lock.release();
  }
});

test('Windows is rejected explicitly', async () => {
  const root = tempDir('windows');
  const target = targetFile(root);
  await assert.rejects(
    acquireConfigLock(target, { platform: 'win32', timeoutMs: 100 }),
    (error) =>
      error instanceof LockError && /not implemented on Windows/.test(error.message),
  );
});
