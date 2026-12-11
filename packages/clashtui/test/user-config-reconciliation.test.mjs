import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  UserConfigReconciler,
  UserConfigRevisionConflict,
  ensureUserConfigFile,
  readUserConfigReconciliation,
  writeUserConfigFile,
} from '../dist/index.js';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-user-reconcile-'));
  const instanceRoot = join(root, 'instance');
  const configDir = join(root, 'config', 'clashtui');
  mkdirSync(instanceRoot, { mode: 0o700 });
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const configPath = join(configDir, 'clashtui.yaml');
  ensureUserConfigFile(configPath);
  return {
    root,
    instanceRoot,
    configPath,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function changedPort(config, port) {
  return {
    ...structuredClone(config),
    network: {
      ...config.network,
      ports: { ...config.network.ports, mixed: port },
    },
  };
}

test('valid YAML edits reconcile once and persist observed and successful digests', async () => {
  const f = fixture();
  try {
    const applied = [];
    const reconciler = new UserConfigReconciler(f.instanceRoot, {
      userConfigPath: f.configPath,
      apply: (config, digest) => applied.push({ port: config.network.ports.mixed, digest }),
    });
    const initial = await reconciler.checkNow();
    assert.equal(initial.state, 'reconciled');
    assert.equal(applied.length, 1);

    const nextConfig = changedPort(initial.config, 7892);
    const written = writeUserConfigFile(f.configPath, nextConfig);
    const edited = await reconciler.checkNow();
    assert.equal(edited.state, 'reconciled');
    assert.equal(edited.digest, written.digest);
    assert.equal(applied.length, 2);
    assert.deepEqual(applied[1], { port: 7892, digest: written.digest });

    const unchanged = await reconciler.checkNow();
    assert.equal(unchanged.state, 'unchanged');
    assert.equal(applied.length, 2);
    const sidecar = readUserConfigReconciliation(f.instanceRoot);
    assert.equal(sidecar.observedDigest, written.digest);
    assert.equal(sidecar.reconciledDigest, written.digest);
    assert.equal(sidecar.error, null);
    assert.equal(statSync(reconciler.sidecarPath).mode & 0o777, 0o600);
  } finally {
    f.cleanup();
  }
});

test('invalid YAML records an error and leaves the previous applied runtime untouched', async () => {
  const f = fixture();
  try {
    const appliedPorts = [];
    const reconciler = new UserConfigReconciler(f.instanceRoot, {
      userConfigPath: f.configPath,
      apply: (config) => appliedPorts.push(config.network.ports.mixed),
    });
    const good = await reconciler.checkNow();
    assert.equal(good.state, 'reconciled');
    const invalid = 'schemaVersion: 1\nsource: "https://person:do-not-log@example.invalid/token\n';
    writeFileSync(f.configPath, invalid, { mode: 0o600 });

    const result = await reconciler.checkNow();
    assert.equal(result.state, 'invalid');
    assert.equal(appliedPorts.length, 1);
    assert.equal(result.record.reconciledDigest, good.digest);
    assert.notEqual(result.record.observedDigest, good.digest);
    assert.ok(result.record.error);
    assert.doesNotMatch(result.record.error.message, /do-not-log|example\.invalid/);
  } finally {
    f.cleanup();
  }
});

test('a stale TUI save reports a digest conflict and keeps the external edit', async () => {
  const f = fixture();
  try {
    const initial = ensureUserConfigFile(f.configPath);
    const staleDraft = changedPort(initial.config, 7891);
    const external = changedPort(initial.config, 7893);
    const externalWrite = writeUserConfigFile(f.configPath, external);
    const externalBytes = readFileSync(f.configPath);
    const reconciler = new UserConfigReconciler(f.instanceRoot, {
      userConfigPath: f.configPath,
      apply: () => undefined,
    });

    await assert.rejects(
      reconciler.saveFromClient(initial.digest, staleDraft),
      UserConfigRevisionConflict,
    );
    assert.equal(readFileSync(f.configPath).equals(externalBytes), true);
    assert.equal((await reconciler.checkNow()).digest, externalWrite.digest);
  } finally {
    f.cleanup();
  }
});

test('directory watcher observes atomic external replacement', async () => {
  const f = fixture();
  const reconciledDigest = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('watch did not reconcile the external edit')), 3000);
    f.resolveWatch = (digest) => {
      clearTimeout(timeout);
      resolve(digest);
    };
  });
  const reconciler = new UserConfigReconciler(f.instanceRoot, {
    userConfigPath: f.configPath,
    pollMs: 60_000,
    debounceMs: 20,
    apply: () => undefined,
    onStatus: (result) => {
      if (result.state === 'reconciled' && result.digest === f.expectedDigest) {
        f.resolveWatch(result.digest);
      }
    },
  });
  try {
    await reconciler.start();
    const initial = ensureUserConfigFile(f.configPath);
    f.expectedDigest = writeUserConfigFile(f.configPath, changedPort(initial.config, 7894)).digest;
    assert.equal(await reconciledDigest, f.expectedDigest);
  } finally {
    await reconciler.stop();
    f.cleanup();
  }
});
