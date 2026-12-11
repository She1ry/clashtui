/**
 * Apply-state transitions (implementation task 2.4).
 *
 * The six persisted states are `saved`, `applied`, `saved_pending_start`,
 * `pending_restart`, `unconfirmed` and `recovery_required`. These tests pin
 * the transition rules: which state switches the active pointer, which one
 * keeps it, and what a "saved but not applied" commit does.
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
  buildGeneration,
  publishGeneration,
  readManagedPointer,
  readStateV2,
  recordSavedGeneration,
  serializeStateV2,
  sha256Hex,
  stateAfterPublish,
  stateWithRecoveryRequired,
  stateWithSavedGeneration,
  switchManagedPointer,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const PROFILE = MANIFEST.profiles[0];
const PROFILE_ID = PROFILE.profileId;
const NOW = '2026-11-29T12:00:00.000Z';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-apply-state-${label}-`));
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

function operationId(tag = 1) {
  return `op_${'d'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function fakeRuntime(overrides = {}) {
  return {
    check: async () => {},
    reload: async () => {},
    restart: async () => {},
    health: async () => ({ apiHealthy: true, switchConfirmed: true }),
    isCoreRunning: async () => true,
    ...overrides,
  };
}

test('the saved state keeps the active generation and pointer untouched', async () => {
  const root = tempRoot('saved');
  seedState(root, { revision: 2 });
  const generation = await build(root);
  const result = await recordSavedGeneration({
    instanceRoot: root,
    profileId: PROFILE_ID,
    generationId: generation.generationId,
    operationId: operationId(1),
    expectedRevision: 2,
    now: NOW,
  });
  assert.equal(result.state.revision, 3);
  assert.deepEqual(result.state.profiles[PROFILE_ID].apply, { kind: 'saved' });
  assert.deepEqual(result.state.profiles[PROFILE_ID].saved, {
    generationId: generation.generationId,
    revision: 3,
  });
  assert.equal(result.state.activeGenerationId, null);
  assert.equal(result.state.activeProfileId, null);
  assert.equal(result.state.lastCommittedOperationId, operationId(1));
  assert.equal(readManagedPointer(join(root, 'runtime', 'current')).target, null);
  assert.deepEqual(readStateV2(join(root, 'state', 'current.json')), result.state);
});

test('saved and recovery-required transitions are pure and validate the profile', () => {
  const state = seedState(tempRoot('pure'), { revision: 4 });
  const saved = stateWithSavedGeneration({
    state,
    profileId: PROFILE_ID,
    generationId: 'gen_0123456789abcdef01234567',
    operationId: operationId(2),
    now: NOW,
  });
  assert.equal(saved.revision, 5);
  assert.equal(saved.profiles[PROFILE_ID].apply.kind, 'saved');

  const recovery = stateWithRecoveryRequired({
    state: saved,
    profileId: PROFILE_ID,
    generationId: 'gen_0123456789abcdef01234567',
    reason: 'journal could not be reconciled',
    now: NOW,
  });
  assert.equal(recovery.revision, 6);
  assert.deepEqual(recovery.profiles[PROFILE_ID].apply, {
    kind: 'recovery_required',
    generationId: 'gen_0123456789abcdef01234567',
    reason: 'journal could not be reconciled',
  });
  assert.equal(recovery.activeGenerationId, state.activeGenerationId);
  assert.doesNotThrow(() => serializeStateV2(recovery));

  assert.throws(
    () =>
      stateWithSavedGeneration({
        state,
        profileId: 'prof_ffffffffffffffffffffffff',
        generationId: 'gen_0123456789abcdef01234567',
        operationId: operationId(4),
        now: NOW,
      }),
    /not present/,
  );
});

test('each committed outcome maps to its documented apply state', () => {
  const base = seedState(tempRoot('outcomes'), {
    revision: 1,
    activeGenerationId: 'gen_aaaaaaaaaaaaaaaaaaaaaaaa',
  });
  const cases = [
    ['applied_confirmed', 'applied', PROFILE_ID, 'gen_bbbbbbbbbbbbbbbbbbbbbbbb'],
    ['applied_unconfirmed', 'unconfirmed', PROFILE_ID, 'gen_bbbbbbbbbbbbbbbbbbbbbbbb'],
    ['saved_pending_start', 'saved_pending_start', PROFILE_ID, 'gen_bbbbbbbbbbbbbbbbbbbbbbbb'],
    ['pending_restart', 'pending_restart', PROFILE_ID, 'gen_aaaaaaaaaaaaaaaaaaaaaaaa'],
  ];
  for (const [outcome, kind, activeProfile, activeGeneration] of cases) {
    const next = stateAfterPublish({
      state: base,
      profileId: PROFILE_ID,
      generationId: 'gen_bbbbbbbbbbbbbbbbbbbbbbbb',
      operationId: operationId(5),
      outcome,
      now: NOW,
      matchedFields: ['mixed-port'],
    });
    assert.equal(next.revision, 2, outcome);
    assert.equal(next.profiles[PROFILE_ID].apply.kind, kind, outcome);
    assert.equal(next.activeProfileId, activeProfile, outcome);
    assert.equal(next.activeGenerationId, activeGeneration, outcome);
    assert.deepEqual(next.profiles[PROFILE_ID].saved, {
      generationId: 'gen_bbbbbbbbbbbbbbbbbbbbbbbb',
      revision: 2,
    });
  }
  assert.throws(
    () =>
      stateAfterPublish({
        state: base,
        profileId: PROFILE_ID,
        generationId: 'gen_bbbbbbbbbbbbbbbbbbbbbbbb',
        operationId: operationId(6),
        outcome: 'failed_unchanged',
        now: NOW,
        matchedFields: [],
      }),
    /not a persisted apply state|requires a committed outcome/,
  );
});

test('a stopped core only prepares the next start', async () => {
  const root = tempRoot('stopped');
  seedState(root);
  const generation = await build(root);
  const runtime = fakeRuntime({ isCoreRunning: async () => false });
  const result = await publishGeneration({
    instanceRoot: root,
    generation,
    operationId: operationId(7),
    expectedRevision: 1,
    expectedPointer: null,
    mode: 'manual',
    requiresRestart: false,
    runtime,
    now: NOW,
  });
  assert.equal(result.outcome, 'saved_pending_start');
  assert.equal(
    result.state.profiles[PROFILE_ID].apply.kind,
    'saved_pending_start',
  );
  assert.equal(
    readManagedPointer(join(root, 'runtime', 'current')).target,
    `../generations/${generation.generationId}/config.yaml`,
    'the pointer must select the new generation for the next start',
  );
  assert.equal(result.switchConfirmed, false);
});

test('an automatic restart requirement never moves the active pointer', async () => {
  const root = tempRoot('auto-restart');
  seedState(root, { revision: 1 });
  const active = await build(root);
  switchManagedPointer(root, active.generationId);
  seedState(root, { revision: 1, activeGenerationId: active.generationId });
  const candidate = await build(root);
  const result = await publishGeneration({
    instanceRoot: root,
    generation: candidate,
    operationId: operationId(8),
    expectedRevision: 1,
    expectedPointer: `../generations/${active.generationId}/config.yaml`,
    mode: 'automatic',
    requiresRestart: true,
    runtime: fakeRuntime(),
    now: NOW,
  });
  assert.equal(result.outcome, 'pending_restart');
  assert.equal(result.state.activeGenerationId, active.generationId);
  assert.equal(
    readManagedPointer(join(root, 'runtime', 'current')).target,
    `../generations/${active.generationId}/config.yaml`,
  );
  assert.equal(
    result.state.profiles[PROFILE_ID].apply.kind,
    'pending_restart',
  );
  assert.equal(
    existsSync(join(root, 'generations', candidate.generationId, 'manifest.json')),
    true,
    'the candidate stays available for an explicit restart',
  );
});
