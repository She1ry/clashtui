/**
 * Private atomic writes, backups and restore helpers (migration task 2.3).
 *
 * Failure injection uses the `AtomicIo` seam rather than monkey-patching
 * node:fs, so every test can assert both the error and the recovery state.
 */

import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  lstatSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  AtomicWriteError,
  backupPathFor,
  nodeAtomicIo,
  readFileSnapshot,
  restoreFileSnapshot,
  writeAtomic,
  writeAtomicDetailed,
  writePrivateBackup,
  writePrivateBackupDetailed,
} from '../dist/index.js';

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-atomic-${label}-`));
}

function tempEntries(root) {
  return readdirSync(root).filter((name) => name.includes('.tmp-'));
}

function failingIo(operation) {
  const io = { ...nodeAtomicIo };
  io[operation] = () => {
    throw new Error(`injected ${operation} failure`);
  };
  return io;
}

test('replacement preserves content, mode and leaves no temp file', () => {
  const root = tempDir('replace');
  const target = join(root, 'config.yaml');
  writeFileSync(target, 'old');
  chmodSync(target, 0o640);

  writeAtomic(target, 'new');
  assert.equal(readFileSync(target, 'utf8'), 'new');
  assert.equal(statSync(target).mode & 0o777, 0o640);
  assert.deepEqual(tempEntries(root), []);
});

test('new files are private by default and accept an explicit mode', () => {
  const root = tempDir('modes');
  const privateFile = join(root, 'private.yaml');
  writeAtomic(privateFile, 'x');
  assert.equal(statSync(privateFile).mode & 0o777, 0o600);

  const sharedFile = join(root, 'shared.yaml');
  writeAtomic(sharedFile, 'x', { defaultMode: 0o644 });
  assert.equal(statSync(sharedFile).mode & 0o777, 0o644);

  const forced = join(root, 'forced.yaml');
  writeAtomic(forced, 'x', { mode: 0o640 });
  assert.equal(statSync(forced).mode & 0o777, 0o640);
});

test('a symlinked target is written through without replacing the link', () => {
  const root = tempDir('symlink');
  const real = join(root, 'real.yaml');
  const link = join(root, 'link.yaml');
  writeFileSync(real, 'old');
  chmodSync(real, 0o640);
  symlinkSync(real, link);

  writeAtomic(link, 'new');
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(readFileSync(real, 'utf8'), 'new');
  assert.equal(statSync(real).mode & 0o777, 0o640);
  assert.deepEqual(tempEntries(root), []);
});

test('a broken symlink is rejected without being replaced', () => {
  const root = tempDir('broken-link');
  const link = join(root, 'link.yaml');
  symlinkSync(join(root, 'missing.yaml'), link);

  assert.throws(
    () => writeAtomic(link, 'x'),
    (error) =>
      error instanceof AtomicWriteError &&
      error.message.startsWith(`Failed to resolve symlink ${link}`),
  );
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.deepEqual(tempEntries(root), []);
});

test('write, chmod and rename failures leave the old bytes and clean up', () => {
  for (const [operation, snippet] of [
    ['write', 'Failed to write temp file'],
    ['fsync', 'Failed to write temp file'],
    ['chmod', 'Failed to set mode on temp file'],
    ['rename', 'Failed to atomically replace'],
  ]) {
    const root = tempDir(`fail-${operation}`);
    const target = join(root, 'config.yaml');
    writeFileSync(target, 'old');

    assert.throws(
      () => writeAtomic(target, 'new', { io: failingIo(operation) }),
      (error) =>
        error instanceof AtomicWriteError &&
        error.message.includes(snippet),
      operation,
    );
    assert.equal(readFileSync(target, 'utf8'), 'old', operation);
    assert.deepEqual(tempEntries(root), [], operation);
  }
});

test('an open failure leaves the target untouched', () => {
  const root = tempDir('fail-open');
  const target = join(root, 'config.yaml');
  writeFileSync(target, 'old');

  assert.throws(
    () => writeAtomic(target, 'new', { io: failingIo('openExclusive') }),
    (error) =>
      error instanceof AtomicWriteError &&
      error.message.includes('Failed to create temp file'),
  );
  assert.equal(readFileSync(target, 'utf8'), 'old');
  assert.deepEqual(tempEntries(root), []);
});

test('the file and its directory are synced before returning', () => {
  const calls = [];
  const io = {
    ...nodeAtomicIo,
    fsync: (descriptor) => {
      calls.push('fsync');
      nodeAtomicIo.fsync(descriptor);
    },
    fsyncDirectory: (path) => {
      calls.push('fsyncDirectory');
      nodeAtomicIo.fsyncDirectory(path);
    },
  };
  const root = tempDir('sync');
  writeAtomic(join(root, 'config.yaml'), 'x', { io });
  assert.deepEqual(calls, ['fsync', 'fsyncDirectory']);
});

test('backups are private, atomic and named <target>.bak', () => {
  const root = tempDir('backup');
  const target = join(root, 'config.yaml');
  writeFileSync(target, 'live');

  const backup = writePrivateBackup(target, 'old-bytes');
  assert.equal(backup, backupPathFor(target));
  assert.equal(readFileSync(backup, 'utf8'), 'old-bytes');
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.equal(readFileSync(target, 'utf8'), 'live');
  assert.deepEqual(tempEntries(root), []);

  // Replacing an existing backup is atomic too.
  writePrivateBackup(target, 'older-bytes');
  assert.equal(readFileSync(backup, 'utf8'), 'older-bytes');
  assert.deepEqual(tempEntries(root), []);
});

test('a backup creates its parent directory', () => {
  const root = tempDir('backup-dir');
  const target = join(root, 'nested', 'deeper', 'config.yaml');
  const backup = writePrivateBackup(target, 'bytes');
  assert.equal(existsSync(backup), true);
  assert.equal(backup, join(root, 'nested', 'deeper', 'config.yaml.bak'));
});

test('snapshots capture bytes and mode, and restore them', () => {
  const root = tempDir('snapshot');
  const target = join(root, 'config.yaml');
  writeFileSync(target, 'before');
  chmodSync(target, 0o640);

  const snapshot = readFileSnapshot(target);
  assert.ok(snapshot);
  assert.equal(snapshot.bytes.toString('utf8'), 'before');
  assert.equal(snapshot.mode, 0o640);

  writeFileSync(target, 'after');
  chmodSync(target, 0o600);
  restoreFileSnapshot(target, snapshot);
  assert.equal(readFileSync(target, 'utf8'), 'before');
  assert.equal(statSync(target).mode & 0o777, 0o640);
  assert.deepEqual(tempEntries(root), []);

  unlinkSync(target);
  restoreFileSnapshot(target, snapshot);
  assert.equal(readFileSync(target, 'utf8'), 'before');
  assert.equal(statSync(target).mode & 0o777, 0o640);
});

test('missing and non-regular snapshot targets are handled', () => {
  const root = tempDir('snapshot-errors');
  assert.equal(readFileSnapshot(join(root, 'missing.yaml')), undefined);

  mkdirSync(join(root, 'directory'));
  assert.throws(
    () => readFileSnapshot(join(root, 'directory')),
    (error) =>
      error instanceof AtomicWriteError &&
      error.message.includes('is not a regular file'),
  );
});

test('a directory target fails cleanly', () => {
  const root = tempDir('directory-target');
  const target = join(root, 'target');
  mkdirSync(target);

  assert.throws(
    () => writeAtomic(target, 'x'),
    (error) =>
      error instanceof AtomicWriteError &&
      error.message.includes('Failed to atomically replace'),
  );
  assert.equal(statSync(target).isDirectory(), true);
  assert.deepEqual(tempEntries(root), []);
});

test('binary data is written unchanged', () => {
  const root = tempDir('binary');
  const target = join(root, 'data.bin');
  const bytes = Uint8Array.from([0, 1, 2, 255]);
  writeAtomic(target, bytes);
  assert.deepEqual([...readFileSync(target)], [...bytes]);
});

// --- Post-commit durability classification (change task 1.3) ----------------

test('a directory-fsync failure after the rename is a warning, not a failed write', () => {
  const root = tempDir('durability-warning');
  const target = join(root, 'state.json');
  const io = failingIo('fsyncDirectory');

  const outcome = writeAtomicDetailed(target, 'new-bytes', { io });
  assert.equal(outcome.committed, true);
  assert.equal(typeof outcome.durabilityWarning, 'string');
  assert.match(outcome.durabilityWarning, /durability is unconfirmed/);
  assert.equal(readFileSync(target, 'utf8'), 'new-bytes');
  assert.deepEqual(tempEntries(root), []);

  // The compatibility wrapper still succeeds and swallows the warning.
  assert.equal(writeAtomic(target, 'compat', { io }), undefined);
  assert.equal(readFileSync(target, 'utf8'), 'compat');
});

test('a failure before the rename throws and never reports a warning', () => {
  const root = tempDir('durability-failure');
  const target = join(root, 'state.json');
  writeFileSync(target, 'old-bytes');
  for (const operation of ['write', 'chmod', 'rename']) {
    assert.throws(
      () => writeAtomicDetailed(target, 'new-bytes', { io: failingIo(operation) }),
      AtomicWriteError,
    );
    assert.equal(readFileSync(target, 'utf8'), 'old-bytes');
    assert.deepEqual(tempEntries(root), []);
  }
});

test('backup writes distinguish commit from durability', () => {
  const root = tempDir('backup-durability');
  const target = join(root, 'config.yaml');
  writeFileSync(target, 'live');
  const outcome = writePrivateBackupDetailed(target, 'backup-bytes', {
    io: failingIo('fsyncDirectory'),
  });
  assert.equal(outcome.path, `${target}.bak`);
  assert.equal(typeof outcome.durabilityWarning, 'string');
  assert.match(outcome.durabilityWarning, /durability is unconfirmed/);
  assert.equal(readFileSync(outcome.path, 'utf8'), 'backup-bytes');
  assert.equal(statSync(outcome.path).mode & 0o777, 0o600);
});
