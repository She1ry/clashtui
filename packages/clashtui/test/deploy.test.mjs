/**
 * Locked deployment transaction (migration task 3.4).
 *
 * All side effects are injected: fake core check, fake reload, fake health.
 * No live proxy/controller/service is used.
 */

import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ApplyFailure,
  ApplyStatus,
  deployLockedBytes,
  fingerprintFromMapping,
  fingerprintMatches,
  hasComparableFields,
  isSuccessStatus,
} from '../dist/index.js';

const OLD = 'mode: rule\nmixed-port: 7890\n';
const NEW = 'mode: global\nmixed-port: 7890\nrules:\n  - MATCH,DIRECT\n';

function setup({ old = OLD, mode = 0o640 } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-deploy-'));
  const target = join(root, 'config.yaml');
  if (old !== undefined) {
    writeFileSync(target, old);
    chmodSync(target, mode);
  }
  return { root, target };
}

function tempFiles(root) {
  return readdirSync(root).filter((name) =>
    name.startsWith('.clashtui-candidate-'),
  );
}

function callbacks(overrides = {}) {
  const calls = { check: [], checkContent: '', reload: [], health: [] };
  const defaults = {
    check: (path) => {
      calls.check.push(path);
      calls.checkContent = readFileSync(path, 'utf8');
    },
    reload: (path) => {
      calls.reload.push(path);
    },
    health: (fingerprint) => {
      calls.health.push(fingerprint);
      return { apiHealthy: true, switchConfirmed: true };
    },
  };
  return {
    calls,
    callbacks: {
      ...defaults,
      ...overrides,
    },
  };
}

function fingerprint() {
  return fingerprintFromMapping({
    mode: 'global',
    'mixed-port': 7890,
  });
}

test('success commits the candidate, preserves mode and writes a private backup', async () => {
  const { root, target } = setup();
  const { calls, callbacks: cb } = callbacks();
  const outcome = await deployLockedBytes(NEW, target, fingerprint(), cb);

  assert.deepEqual(outcome, {
    status: ApplyStatus.AppliedConfirmed,
    switchConfirmed: true,
  });
  assert.equal(readFileSync(target, 'utf8'), NEW);
  assert.equal(statSync(target).mode & 0o777, 0o640);
  assert.equal(calls.check.length, 1);
  assert.equal(calls.checkContent, NEW);
  assert.deepEqual(calls.reload, [target]);
  assert.deepEqual(calls.health, [fingerprint()]);
  assert.equal(readFileSync(`${target}.bak`, 'utf8'), OLD);
  assert.equal(statSync(`${target}.bak`).mode & 0o777, 0o600);
  assert.deepEqual(tempFiles(root), []);
});

test('an unconfirmed switch is reported honestly', async () => {
  const { target } = setup();
  const { callbacks: cb } = callbacks({
    health: () => ({ apiHealthy: true, switchConfirmed: false }),
  });
  const outcome = await deployLockedBytes(NEW, target, fingerprint(), cb);
  assert.equal(outcome.status, ApplyStatus.AppliedUnconfirmed);
  assert.equal(outcome.switchConfirmed, false);
});

test('a live config that changed before the transaction is refused', async () => {
  const { root, target } = setup();
  const { calls, callbacks: cb } = callbacks();
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb, {
      expectedLive: Buffer.from('mode: external\n'),
    }),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedUnchanged &&
      /live config changed while the candidate was being prepared/.test(
        error.message,
      ),
  );
  assert.equal(readFileSync(target, 'utf8'), OLD);
  assert.equal(calls.check.length, 0);
  assert.deepEqual(tempFiles(root), []);
});

test('a writer that ignores the lock is detected before commit', async () => {
  const { root, target } = setup();
  const { callbacks: cb } = callbacks({
    check: () => {
      writeFileSync(target, 'mode: external\n');
    },
  });
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedUnchanged &&
      /changed between pre-check and commit/.test(error.message),
  );
  assert.equal(readFileSync(target, 'utf8'), 'mode: external\n');
  assert.equal(readFileSync(`${target}.bak`, 'utf8'), OLD);
  assert.deepEqual(tempFiles(root), []);
});

test('a pre-check failure leaves the live config untouched and no backup', async () => {
  const { root, target } = setup();
  const { callbacks: cb } = callbacks({
    check: () => {
      throw new Error('bad candidate');
    },
  });
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedUnchanged &&
      /config pre-check failed: bad candidate/.test(error.message),
  );
  assert.equal(readFileSync(target, 'utf8'), OLD);
  assert.equal(existsSync(`${target}.bak`), false);
  assert.deepEqual(tempFiles(root), []);
});

test('a reload failure restores the old file and reports recovery honestly', async () => {
  const { root, target } = setup();
  let reloads = 0;
  const { callbacks: cb } = callbacks({
    reload: () => {
      reloads += 1;
      if (reloads === 1) throw new Error('reload refused');
    },
    health: () => ({ apiHealthy: true, switchConfirmed: true }),
  });
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedDiskRestoredRuntimeUnknown &&
      /reload refused/.test(error.message) &&
      /disk: previous config restored; runtime: reloaded old config/.test(
        error.message,
      ) &&
      /field match: yes \(limited\)/.test(error.message),
  );
  assert.equal(readFileSync(target, 'utf8'), OLD);
  assert.equal(statSync(target).mode & 0o777, 0o640);
  assert.equal(reloads, 2);
  assert.deepEqual(tempFiles(root), []);
});

test('a failing rollback reload reports recovery required', async () => {
  const { target } = setup();
  let reloads = 0;
  const { callbacks: cb } = callbacks({
    reload: () => {
      reloads += 1;
      throw new Error('reload down');
    },
  });
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedRecoveryRequired &&
      /disk restored: yes; runtime reload: NOT ok/.test(error.message) &&
      /manual recovery may be needed/.test(error.message),
  );
  assert.equal(reloads, 2);
  assert.equal(readFileSync(target, 'utf8'), OLD);
});

test('a health failure rolls back and reports the old runtime status', async () => {
  const { target } = setup();
  let healthCalls = 0;
  const { callbacks: cb } = callbacks({
    health: () => {
      healthCalls += 1;
      if (healthCalls === 1) throw new Error('API unreachable');
      return { apiHealthy: true, switchConfirmed: true };
    },
  });
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedDiskRestoredRuntimeUnknown &&
      /API unreachable/.test(error.message),
  );
  assert.equal(healthCalls, 2);
  assert.equal(readFileSync(target, 'utf8'), OLD);
});

test('a persistence failure rolls back the live config', async () => {
  const { target } = setup();
  const { callbacks: cb } = callbacks();
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb, {
      persist: () => {
        throw new Error('db is read-only');
      },
    }),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedDiskRestoredRuntimeUnknown &&
      /database update failed after the new config was live: db is read-only/.test(
        error.message,
      ),
  );
  assert.equal(readFileSync(target, 'utf8'), OLD);
});

test('first install writes no backup and removes the file on failure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-deploy-first-'));
  const target = join(root, 'config.yaml');
  const { callbacks: okCb } = callbacks();
  const outcome = await deployLockedBytes(NEW, target, fingerprint(), okCb);
  assert.equal(outcome.status, ApplyStatus.AppliedConfirmed);
  assert.equal(readFileSync(target, 'utf8'), NEW);
  assert.equal(statSync(target).mode & 0o777, 0o644);
  assert.equal(existsSync(`${target}.bak`), false);

  const target2 = join(root, 'config2.yaml');
  let reloads = 0;
  const { callbacks: failCb } = callbacks({
    reload: () => {
      reloads += 1;
      throw new Error('reload down');
    },
  });
  await assert.rejects(
    deployLockedBytes(NEW, target2, fingerprint(), failCb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedRecoveryRequired,
  );
  assert.equal(existsSync(target2), false);
  assert.equal(reloads, 1);
});

test('a backup write failure leaves the live config untouched', async () => {
  const { root, target } = setup();
  mkdirSync(`${target}.bak`);
  const { callbacks: cb } = callbacks();
  await assert.rejects(
    deployLockedBytes(NEW, target, fingerprint(), cb),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedUnchanged &&
      /failed to write a private backup/.test(error.message),
  );
  assert.equal(readFileSync(target, 'utf8'), OLD);
  assert.deepEqual(tempFiles(root), []);
});

test('a symlinked live config is written through, with the backup beside the target', async () => {
  const { root, target } = setup();
  const link = join(root, 'link.yaml');
  symlinkSync(target, link);
  const { calls, callbacks: cb } = callbacks();
  const outcome = await deployLockedBytes(NEW, link, fingerprint(), cb);
  assert.equal(outcome.status, ApplyStatus.AppliedConfirmed);
  assert.equal(lstatSync(link).isSymbolicLink(), true);
  assert.equal(readFileSync(target, 'utf8'), NEW);
  assert.equal(readFileSync(`${target}.bak`, 'utf8'), OLD);
  assert.equal(existsSync(`${link}.bak`), false);
  assert.deepEqual(calls.reload, [link]);
});

test('fingerprints compare comparable fields only', () => {
  const fp = fingerprintFromMapping({
    mode: 'Global',
    'mixed-port': 7890,
    port: 1080,
    'socks-port': 1081,
  });
  assert.equal(hasComparableFields(fp), true);
  assert.equal(
    fingerprintMatches(fp, {
      mode: 'global',
      mixed_port: 7890,
      port: 1080,
      socks_port: 1081,
    }),
    true,
  );
  assert.equal(
    fingerprintMatches(fp, { mode: 'rule', mixed_port: 7890 }),
    false,
  );
  // Regression: the controller reports the keys with hyphens, and reading only
  // underscores made every reload look unconfirmed.
  assert.equal(
    fingerprintMatches(fp, {
      mode: 'global',
      'mixed-port': 7890,
      port: 1080,
      'socks-port': 1081,
    }),
    true,
    'mihomo answers /configs with hyphenated port keys',
  );
  assert.equal(
    fingerprintMatches(fp, { mode: 'global', 'mixed-port': 7891 }),
    false,
  );
  assert.equal(fingerprintMatches({}, { mode: 'rule' }), false);
  assert.equal(hasComparableFields(fingerprintFromMapping({})), false);
});

test('failure statuses expose the stable strings', () => {
  assert.equal(ApplyStatus.AppliedConfirmed, 'applied_confirmed');
  assert.equal(
    ApplyStatus.FailedDiskRestoredRuntimeUnknown,
    'failed_disk_restored_runtime_unknown',
  );
  assert.equal(isSuccessStatus(ApplyStatus.AppliedConfirmed), true);
  assert.equal(isSuccessStatus(ApplyStatus.FailedUnchanged), false);
  const failure = new ApplyFailure(
    ApplyStatus.FailedUnchanged,
    'cause',
    undefined,
    undefined,
    true,
  );
  assert.equal(
    failure.message,
    'config apply failed [failed_unchanged]: cause\n  disk: unchanged; runtime: unchanged; db: unchanged',
  );
});

test('the transaction composes with a fake core process and a fake reload service', async () => {
  const { root, target } = setup();
  const { parse } = await import('yaml');
  const { validateCandidate } = await import('../dist/index.js');

  const coreDir = mkdtempSync(join(tmpdir(), 'clashtui-deploy-core-'));
  const core = join(coreDir, 'core.sh');
  writeFileSync(core, '#!/bin/sh\nexit 0\n');
  chmodSync(core, 0o755);
  const marker = join(root, 'service.reloaded');
  const service = join(coreDir, 'service.sh');
  writeFileSync(service, `#!/bin/sh\nprintf '%s' "$1" > '${marker}'\nexit 0\n`);
  chmodSync(service, 0o755);

  const { spawnSync } = await import('node:child_process');
  const outcome = await deployLockedBytes(NEW, target, fingerprint(), {
    check: async (candidatePath) => {
      const mapping = parse(readFileSync(candidatePath, 'utf8'));
      await validateCandidate(mapping, { binPath: core, configDir: root });
    },
    reload: (path) => {
      const result = spawnSync(service, [path], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error('service reload failed');
    },
    health: () => {
      if (!existsSync(marker)) throw new Error('service did not reload');
      return { apiHealthy: true, switchConfirmed: true };
    },
  });
  assert.equal(outcome.status, ApplyStatus.AppliedConfirmed);
  assert.equal(readFileSync(marker, 'utf8'), target);
  assert.equal(readFileSync(target, 'utf8'), NEW);

  const rejectCore = join(coreDir, 'reject.sh');
  writeFileSync(rejectCore, '#!/bin/sh\necho "bad" >&2; exit 1\n');
  chmodSync(rejectCore, 0o755);
  await assert.rejects(
    deployLockedBytes(OLD, target, fingerprint(), {
      check: async (candidatePath) => {
        const mapping = parse(readFileSync(candidatePath, 'utf8'));
        await validateCandidate(mapping, { binPath: rejectCore, configDir: root });
      },
      reload: () => {},
      health: () => ({ apiHealthy: true, switchConfirmed: true }),
    }),
    (error) =>
      error instanceof ApplyFailure &&
      error.status === ApplyStatus.FailedUnchanged &&
      /config pre-check failed: `mihomo -t` rejected/.test(error.message),
  );
  assert.equal(readFileSync(target, 'utf8'), NEW);
});
