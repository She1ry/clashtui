/**
 * Unrecoverable journals, the mutation gate and result-save recovery
 * (implementation task 2.5).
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
  OperationStore,
  PublishConflictError,
  RecoveryRequiredError,
  buildGeneration,
  listPublishJournals,
  publishGeneration,
  readManagedPointer,
  readStateV2,
  recoverOnStartup,
  reconcileJournals,
  serializeStateV2,
  sha256Hex,
  switchManagedPointer,
  writePublishJournal,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const PROFILE = MANIFEST.profiles[0];
const PROFILE_ID = PROFILE.profileId;
const NOW = '2026-11-29T12:00:00.000Z';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-recovery-${label}-`));
}

function asset(relativePath) {
  const bytes = readFileSync(join(FIXTURE, relativePath));
  return { bytes, digest: sha256Hex(bytes) };
}

function profileRecord(activeGenerationId) {
  return {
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
    apply:
      activeGenerationId === null
        ? { kind: 'saved' }
        : { kind: 'applied', generationId: activeGenerationId, appliedAt: NOW },
  };
}

function stateWith({
  revision = 1,
  activeGenerationId = null,
  lastCommittedOperationId = null,
  applyOverride = null,
} = {}) {
  const profile = profileRecord(activeGenerationId);
  if (applyOverride !== null) profile.apply = applyOverride;
  return {
    schemaVersion: 2,
    revision,
    activeProfileId: activeGenerationId === null ? null : PROFILE_ID,
    activeGenerationId,
    lastCommittedOperationId,
    updatedAt: NOW,
    profiles: { [PROFILE_ID]: profile },
  };
}

function writeState(root, state) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(state), {
    mode: 0o600,
  });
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

function journalFor(operationIdValue, generationId, overrides = {}) {
  return {
    schemaVersion: 1,
    operationId: operationIdValue,
    profileId: PROFILE_ID,
    generationId,
    previousGenerationId: null,
    previousPointer: null,
    previousRevision: 1,
    previousStatePresent: true,
    targetRevision: 2,
    previousStateBackup: `${operationIdValue}.state.bak`,
    phase: 'prepared',
    plannedServiceAction: 'reload',
    createdAt: NOW,
    ...overrides,
  };
}

test('an unresolved journal blocks new publishes until recovery runs', async () => {
  const root = tempRoot('gate');
  const generation = await build(root);
  const state = stateWith();
  writeState(root, state);
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const op = operationId(epoch, 1);
  writePublishJournal(root, journalFor(op, generation.generationId), serializeStateV2(state));

  // A stale "prepared" journal whose pointer was moved externally.
  switchManagedPointer(root, generation.generationId);
  const result = await reconcileJournals(root, { now: NOW });
  assert.equal(result.clean, false);
  assert.equal(result.reconciliations[0].disposition, 'recovery_required');
  const marked = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(marked.profiles[PROFILE_ID].apply.kind, 'recovery_required');
  assert.equal(marked.activeGenerationId, null, 'the active config is untouched');
  assert.equal(listPublishJournals(root).length, 1, 'journal is kept');

  const startup = await recoverOnStartup(root, { now: NOW });
  assert.equal(startup.clean, false);
  assert.equal(startup.gate.blocked, true);
  assert.throws(() => startup.gate.assertWritable(), RecoveryRequiredError);

  await assert.rejects(
    publishGeneration({
      instanceRoot: root,
      generation,
      operationId: operationId(epoch, 2),
      expectedRevision: marked.revision,
      expectedPointer: `../generations/${generation.generationId}/config.yaml`,
      mode: 'manual',
      requiresRestart: false,
      runtime: {
        check: async () => {},
        reload: async () => {},
        health: async () => ({ apiHealthy: true, switchConfirmed: true }),
        isCoreRunning: async () => true,
      },
      now: NOW,
    }),
    (error) =>
      error instanceof PublishConflictError &&
      error.code === 'recovery_required' &&
      /unresolved publish journal/.test(error.message),
  );
});

test('a committed journal without a matching state is not trusted', async () => {
  const root = tempRoot('journal-committed');
  const generation = await build(root);
  const state = stateWith();
  writeState(root, state);
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const op = operationId(epoch, 1);
  writePublishJournal(
    root,
    journalFor(op, generation.generationId, { phase: 'committed' }),
    serializeStateV2(state),
  );
  const result = await reconcileJournals(root, { now: NOW });
  assert.equal(result.clean, false);
  assert.equal(result.reconciliations[0].disposition, 'recovery_required');
  assert.match(result.reconciliations[0].message, /refusing to trust the journal/);
  assert.equal(listPublishJournals(root).length, 1);
});

test('a previous pointer that cannot be validated blocks recovery', async () => {
  const root = tempRoot('bad-pointer');
  const generation = await build(root);
  const state = stateWith();
  writeState(root, state);
  switchManagedPointer(root, generation.generationId);
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const op = operationId(epoch, 1);
  writePublishJournal(
    root,
    journalFor(op, generation.generationId, {
      phase: 'publishing',
      previousPointer: '../generations/gen_ffffffffffffffffffffffff/config.yaml',
    }),
    serializeStateV2(state),
  );
  const result = await reconcileJournals(root, { now: NOW });
  assert.equal(result.clean, false);
  assert.equal(result.reconciliations[0].disposition, 'recovery_required');
  assert.match(result.reconciliations[0].message, /failed to restore the previous runtime pointer/);
  assert.equal(
    readManagedPointer(join(root, 'runtime', 'current')).target,
    `../generations/${generation.generationId}/config.yaml`,
    'a failed restore must not delete the current pointer',
  );
});

test('a journal whose pointer never moved is interrupted, not restored', async () => {
  const root = tempRoot('never-moved');
  const generation = await build(root);
  const state = stateWith();
  writeState(root, state);
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const op = operationId(epoch, 1);
  await store.accept({
    operationId: op,
    kind: 'profile.apply',
    params: {},
    expectedRevision: 1,
    subject: PROFILE_ID,
  });
  writePublishJournal(
    root,
    journalFor(op, generation.generationId, { phase: 'publishing' }),
    serializeStateV2(state),
  );
  const result = await reconcileJournals(root, {
    operationStore: store,
    now: NOW,
  });
  assert.equal(result.clean, true);
  assert.equal(result.reconciliations[0].disposition, 'interrupted');
  assert.equal((await store.query(op)).record.state, 'interrupted');
  assert.deepEqual(listPublishJournals(root), []);
});

test('result-save recovery rebuilds committed work and interrupts the rest', async () => {
  const root = tempRoot('results');
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const committed = operationId(epoch, 1);
  const pending = operationId(epoch, 2);
  const generation = await build(root);
  for (const id of [committed, pending]) {
    await store.accept({
      operationId: id,
      kind: 'profile.apply',
      params: {},
      expectedRevision: 1,
      subject: PROFILE_ID,
    });
  }
  writeState(
    root,
    stateWith({
      revision: 2,
      activeGenerationId: generation.generationId,
      lastCommittedOperationId: committed,
    }),
  );

  const result = await recoverOnStartup(root, {
    operationStore: store,
    now: NOW,
  });
  assert.equal(result.clean, true);
  assert.deepEqual(
    [...result.operations].sort((a, b) =>
      a.operationId.localeCompare(b.operationId),
    ),
    [
      { operationId: committed, action: 'rebuilt_from_commit' },
      { operationId: pending, action: 'interrupted' },
    ],
  );
  const committedRecord = (await store.query(committed)).record;
  assert.equal(committedRecord.state, 'succeeded');
  assert.deepEqual(committedRecord.result, {
    recoveredFromCommit: true,
    apply: 'applied',
  });
  assert.equal((await store.query(pending)).record.state, 'interrupted');
  assert.equal(existsSync(join(root, 'transactions')), false);
});

test('a clean instance starts with an open gate', async () => {
  const root = tempRoot('clean');
  const result = await recoverOnStartup(root, {
    operationStore: new OperationStore(root),
    now: NOW,
  });
  assert.equal(result.clean, true);
  assert.deepEqual(result.journals, []);
  assert.deepEqual(result.operations, []);
  assert.equal(result.gate.blocked, false);
  assert.doesNotThrow(() => result.gate.assertWritable());
  assert.equal(existsSync(join(root, 'state')), false, 'reads create nothing');
});
