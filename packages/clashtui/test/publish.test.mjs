/**
 * Journal-coordinated publication (implementation task 2.3).
 *
 * Every case uses a temporary instance root, a fake runtime and a generation
 * built from the two-airport fixture; no core, controller or service is
 * touched.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  PublishConflictError,
  buildGeneration,
  listPublishJournals,
  managedPointerPath,
  nodeAtomicIo,
  publishGeneration,
  readManagedPointer,
  readStateV2,
  serializeStateV2,
  sha256Hex,
  switchManagedPointer,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const NOW = '2026-11-29T12:00:00.000Z';
const PROFILE = MANIFEST.profiles[0];
const PROFILE_ID = PROFILE.profileId;

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-publish-${label}-`));
}

function bytesOf(relativePath) {
  return readFileSync(join(FIXTURE, relativePath));
}

function asset(relativePath) {
  const bytes = bytesOf(relativePath);
  return { bytes, digest: sha256Hex(bytes) };
}

function seedState(root, { revision = 1, activeGenerationId = null } = {}) {
  const apply =
    activeGenerationId === null
      ? { kind: 'saved' }
      : { kind: 'applied', generationId: activeGenerationId, appliedAt: NOW };
  const state = {
    schemaVersion: 2,
    revision,
    activeProfileId: activeGenerationId === null ? null : PROFILE_ID,
    activeGenerationId,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles: {
      [PROFILE_ID]: {
        profileId: PROFILE_ID,
        name: PROFILE.name,
        source: { kind: 'url', fingerprint: 'b'.repeat(64) },
        sourceRevision: 1,
        override: { kind: 'script', assetId: PROFILE.script === undefined ? null : 'c'.repeat(64) },
        settings: {},
        selections: {},
        schedule: {
          enabled: true,
          intervalSeconds: 21600,
          nextDueAt: null,
          lastAttemptAt: null,
          lastSuccessAt: null,
        },
        metadata: {
          quota: null,
          fetchedAt: NOW,
          etag: null,
          lastModified: null,
          lastApplyAt: null,
        },
        saved:
          activeGenerationId === null
            ? null
            : { generationId: activeGenerationId, revision: 1 },
        apply,
      },
    },
  };
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(state), {
    mode: 0o600,
  });
  return state;
}

let generationCounter = 0;
async function build(root, overrides = {}) {
  generationCounter += 1;
  const hex = generationCounter.toString(16).padStart(24, '0');
  return buildGeneration({
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: PROFILE_ID,
    profileName: PROFILE.name,
    sourceRevision: 1,
    sourceText: bytesOf(PROFILE.source).toString('utf8'),
    plain: asset(PROFILE.plainOverride),
    script: asset(PROFILE.script),
    mixin: asset(PROFILE.mixin),
    settings: JSON.parse(bytesOf(PROFILE.settings).toString('utf8')),
    generationId: `gen_${hex}`,
    now: NOW,
    ...overrides,
  });
}

function operationId(tag = 1) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function fakeRuntime(overrides = {}) {
  const calls = { check: [], reload: [], restart: [], health: [] };
  const runtime = {
    calls,
    check: async (path) => {
      calls.check.push(path);
    },
    reload: async (path) => {
      calls.reload.push(path);
    },
    restart: async () => {
      calls.restart.push(true);
    },
    health: async (fingerprint) => {
      calls.health.push(fingerprint);
      return { apiHealthy: true, switchConfirmed: true };
    },
    isCoreRunning: async () => true,
    ...overrides,
  };
  return runtime;
}

async function request(root, generation, options = {}) {
  const state = readStateV2(join(root, 'state', 'current.json'));
  return {
    instanceRoot: root,
    generation,
    operationId: operationId(1),
    expectedRevision: state.revision,
    expectedPointer: readManagedPointer(join(root, 'runtime', 'current')).target,
    mode: 'manual',
    requiresRestart: false,
    runtime: fakeRuntime(),
    now: NOW,
    ...options,
  };
}

function stateOf(root) {
  return readStateV2(join(root, 'state', 'current.json'));
}

function pointerOf(root) {
  return readManagedPointer(join(root, 'runtime', 'current')).target;
}

test('a confirmed publish switches the pointer and commits the state', async () => {
  const root = tempRoot('confirmed');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime();
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );

  assert.equal(result.outcome, 'applied_confirmed');
  assert.equal(result.committed, true);
  assert.equal(result.switchConfirmed, true);
  assert.equal(result.state.revision, 2);
  assert.equal(result.state.activeProfileId, PROFILE_ID);
  assert.equal(result.state.activeGenerationId, generation.generationId);
  assert.equal(result.state.lastCommittedOperationId, operationId(1));
  assert.equal(result.state.profiles[PROFILE_ID].apply.kind, 'applied');
  assert.deepEqual(result.state.profiles[PROFILE_ID].saved, {
    generationId: generation.generationId,
    revision: 2,
  });
  assert.equal(pointerOf(root), `../generations/${generation.generationId}/config.yaml`);
  assert.deepEqual(runtime.calls.check, [generation.configPath]);
  assert.deepEqual(runtime.calls.reload, [managedPointerPath(root)]);
  assert.deepEqual(runtime.calls.restart, []);
  assert.deepEqual(listPublishJournals(root), []);
  assert.deepEqual(readStateV2(join(root, 'state', 'current.json')), result.state);
});

test('the publisher reloads the managed pointer, never a generation path', async () => {
  // Regression: mihomo refuses `PUT /configs` with a path outside its home
  // directory ("path is not subpath of home directory or SAFE_PATHS"). Reloading
  // `generations/<id>/config.yaml` therefore failed every publish, and the failed
  // rollback left a journal that blocked all further writes.
  const root = tempRoot('pointer-reload');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime();
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );

  assert.equal(result.committed, true);
  assert.deepEqual(runtime.calls.reload, [managedPointerPath(root)]);
  assert.ok(
    !runtime.calls.reload.some((path) => path.includes('generations')),
    'a generation path is not addressable by the core',
  );
  assert.equal(
    readManagedPointer(managedPointerPath(root)).target,
    `../generations/${generation.generationId}/config.yaml`,
  );
});

test('a stale revision is refused before any journal or pointer change', async () => {
  const root = tempRoot('revision');
  seedState(root, { revision: 7 });
  const generation = await build(root);
  await assert.rejects(
    publishGeneration(
      await request(root, generation, { expectedRevision: 6 }),
    ),
    (error) =>
      error instanceof PublishConflictError && error.code === 'revision_conflict',
  );
  assert.equal(pointerOf(root), null);
  assert.deepEqual(listPublishJournals(root), []);
  assert.equal(stateOf(root).revision, 7);
});

test('an externally changed pointer is refused as a conflict', async () => {
  const root = tempRoot('pointer');
  seedState(root, { revision: 1 });
  const oldGeneration = await build(root);
  switchManagedPointer(root, oldGeneration.generationId);
  const generation = await build(root);
  await assert.rejects(
    publishGeneration(
      await request(root, generation, {
        expectedPointer: `../generations/${generation.generationId}/config.yaml`,
      }),
    ),
    (error) =>
      error instanceof PublishConflictError && error.code === 'live_pointer_changed',
  );
  assert.equal(
    pointerOf(root),
    `../generations/${oldGeneration.generationId}/config.yaml`,
  );
  assert.deepEqual(listPublishJournals(root), []);
});

test('a pre-check failure leaves pointer and state unchanged', async () => {
  const root = tempRoot('precheck');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime({
    check: async () => {
      throw new Error('mihomo -t rejected the config');
    },
  });
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );
  assert.equal(result.outcome, 'failed_unchanged');
  assert.equal(result.committed, false);
  assert.match(result.failure.message, /mihomo -t rejected/);
  assert.equal(pointerOf(root), null);
  assert.equal(stateOf(root).revision, 1);
  assert.deepEqual(runtime.calls.reload, []);
  assert.deepEqual(listPublishJournals(root), []);
});

test('a reload failure restores the previous pointer and reports limited recovery', async () => {
  const root = tempRoot('reload');
  seedState(root, { revision: 3 });
  const oldGeneration = await build(root);
  switchManagedPointer(root, oldGeneration.generationId);
  seedState(root, { revision: 3, activeGenerationId: oldGeneration.generationId });
  const generation = await build(root);
  const reloadCalls = [];
  const runtime = fakeRuntime({
    reload: async (path) => {
      reloadCalls.push({ path, target: pointerOf(root) });
      if (reloadCalls.length === 1) throw new Error('core refused the reload');
    },
  });
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );
  assert.equal(result.outcome, 'failed_disk_restored_runtime_unknown');
  assert.equal(result.committed, false);
  assert.equal(
    pointerOf(root),
    `../generations/${oldGeneration.generationId}/config.yaml`,
  );
  assert.equal(stateOf(root).revision, 3);
  assert.equal(reloadCalls.length, 2, 'new reload then old reload');
  assert.deepEqual(
    reloadCalls.map((call) => call.path),
    [managedPointerPath(root), managedPointerPath(root)],
    'both reloads address the pointer the core can read',
  );
  assert.equal(
    reloadCalls[0].target,
    `../generations/${generation.generationId}/config.yaml`,
    'the first reload follows the pointer switch to the candidate',
  );
  assert.equal(
    reloadCalls[1].target,
    `../generations/${oldGeneration.generationId}/config.yaml`,
    'the rollback reload follows the restored pointer',
  );
  assert.deepEqual(listPublishJournals(root), []);
});

test('an unrecoverable reload failure keeps the journal and blocks on recovery', async () => {
  const root = tempRoot('recovery');
  seedState(root, { revision: 3 });
  const oldGeneration = await build(root);
  switchManagedPointer(root, oldGeneration.generationId);
  seedState(root, { revision: 3, activeGenerationId: oldGeneration.generationId });
  const generation = await build(root);
  const runtime = fakeRuntime({
    reload: async () => {
      throw new Error('core is wedged');
    },
  });
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );
  assert.equal(result.outcome, 'failed_recovery_required');
  assert.equal(result.committed, false);
  const journals = listPublishJournals(root);
  assert.equal(journals.length, 1);
  assert.equal(journals[0].operationId, operationId(1));
  assert.equal(stateOf(root).revision, 3);
});

test('a state commit failure rolls back the pointer and preserves old state', async () => {
  const root = tempRoot('state-fail');
  seedState(root, { revision: 4 });
  const oldGeneration = await build(root);
  switchManagedPointer(root, oldGeneration.generationId);
  seedState(root, { revision: 4, activeGenerationId: oldGeneration.generationId });
  const generation = await build(root);

  const io = {
    ...nodeAtomicIo,
    rename: (from, to) => {
      if (to.endsWith('state/current.json')) {
        throw new Error('injected state write failure');
      }
      nodeAtomicIo.rename(from, to);
    },
  };
  const result = await publishGeneration(
    await request(root, generation, { io }),
  );
  assert.equal(result.outcome, 'failed_disk_restored_runtime_unknown');
  assert.match(result.failure.message, /state commit failed/);
  assert.equal(
    pointerOf(root),
    `../generations/${oldGeneration.generationId}/config.yaml`,
  );
  assert.equal(stateOf(root).revision, 4);
  assert.equal(stateOf(root).lastCommittedOperationId, null);
  assert.deepEqual(listPublishJournals(root), []);
});

test('a post-commit directory-sync failure is a durability warning, not a failure', async () => {
  const root = tempRoot('durability');
  seedState(root);
  const generation = await build(root);
  const stateDir = join(root, 'state');
  const io = {
    ...nodeAtomicIo,
    fsyncDirectory: (directory) => {
      if (directory === stateDir) throw new Error('injected sync failure');
      nodeAtomicIo.fsyncDirectory(directory);
    },
  };
  const result = await publishGeneration(
    await request(root, generation, { io }),
  );
  assert.equal(result.outcome, 'applied_confirmed');
  assert.equal(result.committed, true);
  assert.ok(
    result.durabilityWarnings.some((warning) =>
      /durability is unconfirmed/.test(warning),
    ),
  );
  assert.equal(
    stateOf(root).activeGenerationId,
    generation.generationId,
  );
});

test('a stopped core saves for the next start without reloading', async () => {
  const root = tempRoot('stopped');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime({ isCoreRunning: async () => false });
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );
  assert.equal(result.outcome, 'saved_pending_start');
  assert.equal(result.state.profiles[PROFILE_ID].apply.kind, 'saved_pending_start');
  assert.equal(pointerOf(root), `../generations/${generation.generationId}/config.yaml`);
  assert.deepEqual(runtime.calls.reload, []);
  assert.deepEqual(runtime.calls.restart, []);
  assert.deepEqual(runtime.calls.check, [generation.configPath]);
});

test('an automatic refresh needing a restart saves pending_restart and keeps the pointer', async () => {
  const root = tempRoot('pending-restart');
  seedState(root, { revision: 2 });
  const oldGeneration = await build(root);
  switchManagedPointer(root, oldGeneration.generationId);
  seedState(root, { revision: 2, activeGenerationId: oldGeneration.generationId });
  const generation = await build(root);
  const runtime = fakeRuntime();
  const result = await publishGeneration(
    await request(root, generation, {
      runtime,
      mode: 'automatic',
      requiresRestart: true,
    }),
  );
  assert.equal(result.outcome, 'pending_restart');
  assert.equal(result.restartRequired, true);
  assert.equal(
    result.state.profiles[PROFILE_ID].apply.kind,
    'pending_restart',
  );
  assert.deepEqual(result.state.profiles[PROFILE_ID].saved, {
    generationId: generation.generationId,
    revision: 3,
  });
  assert.equal(result.state.activeGenerationId, oldGeneration.generationId);
  assert.equal(
    pointerOf(root),
    `../generations/${oldGeneration.generationId}/config.yaml`,
  );
  assert.deepEqual(runtime.calls.reload, []);
  assert.deepEqual(runtime.calls.restart, []);
  assert.deepEqual(runtime.calls.check, []);
});

test('a manual restart requirement needs explicit confirmation', async () => {
  const root = tempRoot('restart-confirm');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime();
  const refused = await publishGeneration(
    await request(root, generation, { runtime, requiresRestart: true }),
  );
  assert.equal(refused.outcome, 'failed_unchanged');
  assert.match(refused.failure.message, /explicit restart confirmation/);
  assert.equal(pointerOf(root), null);
  assert.deepEqual(runtime.calls.restart, []);

  const accepted = await publishGeneration(
    await request(root, generation, {
      runtime,
      requiresRestart: true,
      allowRestart: true,
    }),
  );
  assert.equal(accepted.outcome, 'applied_confirmed');
  assert.deepEqual(runtime.calls.restart, [true]);
  assert.equal(pointerOf(root), `../generations/${generation.generationId}/config.yaml`);
});

test('an unconfirmed runtime result is persisted as unconfirmed', async () => {
  const root = tempRoot('unconfirmed');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime({
    health: async () => ({ apiHealthy: true, switchConfirmed: false }),
  });
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );
  assert.equal(result.outcome, 'applied_unconfirmed');
  assert.equal(result.switchConfirmed, false);
  const apply = result.state.profiles[PROFILE_ID].apply;
  assert.equal(apply.kind, 'unconfirmed');
  assert.ok(apply.matchedFields.includes('mixed-port'));
});

test('a second publish observes the new revision and replaces the pointer', async () => {
  const root = tempRoot('sequence');
  seedState(root);
  const first = await build(root);
  const firstResult = await publishGeneration(await request(root, first));
  assert.equal(firstResult.outcome, 'applied_confirmed');

  const second = await build(root);
  const secondResult = await publishGeneration(
    await request(root, second, { operationId: operationId(2) }),
  );
  assert.equal(secondResult.outcome, 'applied_confirmed');
  assert.equal(secondResult.state.revision, 3);
  assert.equal(
    pointerOf(root),
    `../generations/${second.generationId}/config.yaml`,
  );
  assert.equal(
    readFileSync(second.configPath, 'utf8'),
    second.configText,
  );
});

test('the journal records recovery material before the pointer moves', async () => {
  const root = tempRoot('journal-shape');
  seedState(root, { revision: 5 });
  const generation = await build(root);
  let observed = null;
  const runtime = fakeRuntime({
    check: async () => {
      const journals = listPublishJournals(root);
      assert.equal(journals.length, 1);
      observed = journals[0];
      assert.equal(observed.phase, 'prepared');
      assert.equal(observed.previousRevision, 5);
      assert.equal(observed.targetRevision, 6);
      assert.equal(observed.previousPointer, null);
      assert.equal(observed.plannedServiceAction, 'reload');
      assert.equal(
        existsSync(join(root, 'transactions', `${observed.operationId}.state.bak`)),
        true,
      );
    },
  });
  const result = await publishGeneration(
    await request(root, generation, { runtime }),
  );
  assert.equal(result.outcome, 'applied_confirmed');
  assert.ok(observed !== null);
  assert.equal(observed.phase, 'prepared');
});
