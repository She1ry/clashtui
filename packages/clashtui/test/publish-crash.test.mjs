/**
 * Publish crash boundaries and startup recovery (implementation task 2.5).
 *
 * A real child process is SIGKILLed before/after the pointer switch, before/
 * after the state commit and before the journal clear. The parent then runs
 * startup recovery and asserts the exact disposition without re-running any
 * script or download.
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
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OperationStore,
  buildGeneration,
  listPublishJournals,
  readManagedPointer,
  readStateV2,
  recoverOnStartup,
  serializeStateV2,
  sha256Hex,
  switchManagedPointer,
} from '../dist/index.js';

const CHILD = fileURLToPath(
  new URL('fixtures/publish-crash-child.mjs', import.meta.url),
);
const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const PROFILE = MANIFEST.profiles[0];
const PROFILE_ID = PROFILE.profileId;
const NOW = '2026-11-29T12:00:00.000Z';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-crash-${label}-`));
}

function asset(relativePath) {
  const bytes = readFileSync(join(FIXTURE, relativePath));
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
        override: { kind: 'script', assetId: 'c'.repeat(64) },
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

let counter = 0;
async function build(root) {
  counter += 1;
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
    sourceText: readFileSync(join(FIXTURE, PROFILE.source), 'utf8'),
    plain: asset(PROFILE.plainOverride),
    script: asset(PROFILE.script),
    mixin: asset(PROFILE.mixin),
    settings: JSON.parse(readFileSync(join(FIXTURE, PROFILE.settings), 'utf8')),
    generationId: `gen_${counter.toString(16).padStart(24, '0')}`,
    now: NOW,
  });
}

function operationId(epoch, tag = 1) {
  return `op_${epoch}_${tag.toString(16).padStart(24, '0')}`;
}

function pointerOf(root) {
  return readManagedPointer(join(root, 'runtime', 'current')).target;
}

function stateOf(root) {
  return readStateV2(join(root, 'state', 'current.json'));
}

async function prepare(label) {
  const root = tempRoot(label);
  const oldGeneration = await build(root);
  switchManagedPointer(root, oldGeneration.generationId);
  seedState(root, { revision: 1, activeGenerationId: oldGeneration.generationId });
  const generation = await build(root);
  return { root, oldGeneration, generation };
}

function spawnChild(root, generation, operationIdValue, crashPoint, pointer, revision) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        CHILD,
        root,
        generation.generationId,
        operationIdValue,
        crashPoint,
        pointer === null ? '-' : Buffer.from(pointer, 'utf8').toString('base64'),
        String(revision),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

function recoveryRuntime() {
  const calls = { reload: [], isRunning: 0 };
  return {
    calls,
    isCoreRunning: async () => {
      calls.isRunning += 1;
      return true;
    },
    reload: async (path) => {
      calls.reload.push(path);
    },
  };
}

function assetFiles(root) {
  const directory = join(root, 'profiles', PROFILE_ID, 'assets');
  return existsSync(directory) ? readdirSync(directory).sort() : [];
}

for (const crashPoint of [
  'beforeJournal',
  'beforePointer',
  'afterPointer',
  'beforeStateCommit',
  'afterStateCommit',
  'beforeJournalClear',
]) {
  test(`crash at ${crashPoint} is reconciled without replaying`, async () => {
    const { root, oldGeneration, generation } = await prepare(crashPoint);
    const pointer = `../generations/${oldGeneration.generationId}/config.yaml`;
    const store = new OperationStore(root);
    const epoch = (await store.ensureEpoch()).epoch;
    const opId = operationId(epoch, 1);
    await store.accept({
      operationId: opId,
      kind: 'profile.apply',
      params: { profile: PROFILE_ID },
      expectedRevision: 1,
      subject: PROFILE_ID,
    });

    const assetsBefore = assetFiles(root);
    const generationsBefore = readdirSync(join(root, 'generations')).sort();

    const child = await spawnChild(
      root,
      generation,
      opId,
      crashPoint,
      pointer,
      1,
    );
    assert.equal(child.signal, 'SIGKILL', child.stderr);
    assert.equal(child.code, null);

    const journalsBeforeRecovery = listPublishJournals(root);
    const runtime = recoveryRuntime();
    const result = await recoverOnStartup(root, {
      runtime,
      operationStore: store,
      now: NOW,
    });

    // No script/download/generation work happened during recovery.
    assert.deepEqual(assetFiles(root), assetsBefore);
    assert.deepEqual(readdirSync(join(root, 'generations')).sort(), generationsBefore);

    if (crashPoint === 'beforeJournal') {
      assert.deepEqual(journalsBeforeRecovery, []);
      assert.equal(result.journals.length, 0);
      assert.deepEqual(result.operations, [
        { operationId: opId, action: 'interrupted' },
      ]);
      assert.equal(pointerOf(root), pointer);
      assert.equal((await store.query(opId)).record.state, 'interrupted');
      return;
    }

    assert.equal(journalsBeforeRecovery.length, 1);
    assert.equal(result.clean, true);
    assert.equal(result.journals.length, 1);
    const [reconciliation] = result.journals;

    if (crashPoint === 'beforePointer') {
      assert.equal(reconciliation.disposition, 'interrupted');
      assert.equal(pointerOf(root), pointer);
      assert.equal(stateOf(root).revision, 1);
      assert.equal((await store.query(opId)).record.state, 'interrupted');
    } else if (
      crashPoint === 'afterPointer' ||
      crashPoint === 'beforeStateCommit'
    ) {
      assert.equal(reconciliation.disposition, 'restored');
      assert.equal(pointerOf(root), pointer);
      assert.equal(stateOf(root).revision, 1);
      assert.equal(stateOf(root).activeGenerationId, oldGeneration.generationId);
      assert.deepEqual(runtime.calls.reload, [
        join(root, 'runtime', 'current'),
      ]);
      assert.equal((await store.query(opId)).record.state, 'interrupted');
    } else {
      // afterStateCommit / beforeJournalClear: the state is authoritative.
      assert.equal(reconciliation.disposition, 'committed');
      assert.equal(stateOf(root).revision, 2);
      assert.equal(stateOf(root).activeGenerationId, generation.generationId);
      assert.equal(
        pointerOf(root),
        `../generations/${generation.generationId}/config.yaml`,
      );
      const record = (await store.query(opId)).record;
      assert.equal(record.state, 'succeeded');
      assert.deepEqual(record.result, { recoveredFromCommit: true, apply: 'applied' });
    }
    assert.deepEqual(listPublishJournals(root), []);
    assert.equal(
      existsSync(join(root, 'transactions', `${opId}.state.bak`)),
      false,
    );
  });
}

test('recovery never runs the pre-check, restart or a script', async () => {
  const { root, oldGeneration, generation } = await prepare('no-side-effects');
  seedState(root, { revision: 1, activeGenerationId: oldGeneration.generationId });
  const pointer = `../generations/${oldGeneration.generationId}/config.yaml`;
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  await store.accept({
    operationId: operationId(epoch, 2),
    kind: 'profile.apply',
    params: { profile: PROFILE_ID },
    expectedRevision: 1,
    subject: PROFILE_ID,
  });
  const child = await spawnChild(
    root,
    generation,
    operationId(epoch, 2),
    'afterPointer',
    pointer,
    1,
  );
  assert.equal(child.signal, 'SIGKILL');

  const touched = [];
  const result = await recoverOnStartup(root, {
    operationStore: store,
    runtime: {
      isCoreRunning: async () => {
        touched.push('isCoreRunning');
        return true;
      },
      reload: async () => {
        touched.push('reload');
      },
    },
    now: NOW,
  });
  assert.equal(result.clean, true);
  assert.equal(result.journals[0].disposition, 'restored');
  assert.deepEqual(touched, ['isCoreRunning', 'reload']);
});
