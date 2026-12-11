/**
 * Plan-checked profile switching (task 4.3).
 *
 * `/use` may only commit the plan the client saw: the revision and the target
 * generation are re-checked, a restart (or an unknown effect) requires an
 * explicit `allowRestart: true`, and a stale plan is rejected with
 * `plan_conflict` so the client re-reads instead of guessing.
 *
 * A legacy request without the new fields keeps the pre-change behaviour.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import YAML from 'yaml';

import {
  buildGeneration,
  createApplicationRouter,
  readStateV2,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(new URL('../../../tests/fixtures/two-airports/', import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const ACTIVE_GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';
const TARGET_GEN = 'gen_bbbbbbbbbbbbbbbbbbbbbbbb';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const REVISION = 7;

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-use-${label}-`));
}

function sourceOf(name) {
  return readFileSync(join(FIXTURE, MANIFEST.profiles.find((p) => p.name === name).source), 'utf8');
}

async function build(root, name, generationId, mutate) {
  const candidate = YAML.parse(sourceOf(name));
  mutate?.(candidate);
  return buildGeneration({
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: PROFILE,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText: YAML.stringify(candidate),
    plain: null,
    script: null,
    mixin: null,
    settings: {},
    generationId,
    now: NOW,
  });
}

function seed(root, { activeGenerationId, savedGenerationId }) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: REVISION,
      activeProfileId: activeGenerationId === null ? null : PROFILE,
      activeGenerationId,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: {
        [PROFILE]: {
          profileId: PROFILE,
          name: 'alpha',
          source: { kind: 'url', fingerprint: 'a'.repeat(64) },
          sourceRevision: 1,
          override: { kind: 'none', assetId: null },
          settings: {},
          selections: {},
          schedule: { enabled: false, intervalSeconds: null, nextDueAt: null, lastAttemptAt: null, lastSuccessAt: null, failureCount: 0 },
          metadata: { quota: null, fetchedAt: null, etag: null, lastModified: null, lastApplyAt: null },
          saved:
            savedGenerationId === null
              ? null
              : { generationId: savedGenerationId, revision: REVISION - 1 },
          apply: { kind: 'saved' },
        },
      },
    }),
    { mode: 0o600 },
  );
  writeFileSync(
    join(root, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: INSTANCE_ID,
      user: 'ubuntu',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: {
        controller: MANIFEST.instance.controller,
        mixedPort: MANIFEST.instance.mixedPort,
      },
      createdAt: NOW,
    }),
  );
}

function fakeRuntime() {
  const calls = { check: [], reload: [], restart: [], health: [] };
  return {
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
  };
}

async function setup(label, { mutateTarget, coreState = () => 'running' } = {}) {
  const root = tempRoot(label);
  await build(root, 'alpha', ACTIVE_GEN);
  await build(root, 'alpha', TARGET_GEN, mutateTarget);
  seed(root, { activeGenerationId: ACTIVE_GEN, savedGenerationId: TARGET_GEN });
  const runtime = fakeRuntime();
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    coreState,
    runtime,
  });
  const plan = await application.dispatch('GET', `/profiles/${PROFILE}/activation-plan`, null);
  return { root, runtime, application, plan };
}

const use = (application, body) =>
  application.dispatch('POST', `/profiles/${PROFILE}/use`, body);

test('a reload plan is submitted without a restart', async () => {
  const { runtime, application, plan } = await setup('reload');
  assert.equal(plan.effect, 'reload');
  const result = await use(application, {
    expectedRevision: plan.expectedRevision,
    targetGenerationId: plan.targetGenerationId,
    allowRestart: false,
  });
  assert.equal(result.restartRequired, false);
  assert.equal(runtime.calls.restart.length, 0);
  assert.equal(runtime.calls.reload.length, 1);
});

test('a restart plan needs an explicit allowRestart and then restarts', async () => {
  const { runtime, application, plan } = await setup('restart', {
    mutateTarget: (candidate) => {
      candidate.tun = { enable: true, stack: 'gvisor' };
    },
  });
  assert.equal(plan.effect, 'restart');

  await assert.rejects(
    use(application, {
      expectedRevision: plan.expectedRevision,
      targetGenerationId: plan.targetGenerationId,
      allowRestart: false,
    }),
    (error) => {
      assert.equal(error.code, 'revision_conflict');
      assert.match(error.message, /confirmation_required: restart/);
      return true;
    },
  );
  assert.equal(runtime.calls.restart.length, 0, 'a rejected confirmation changes nothing');

  const result = await use(application, {
    expectedRevision: plan.expectedRevision,
    targetGenerationId: plan.targetGenerationId,
    allowRestart: true,
  });
  assert.equal(result.restartRequired, true);
  assert.equal(runtime.calls.restart.length, 1);
});

test('a stale revision or target generation is a plan_conflict', async () => {
  const { application, plan } = await setup('stale');
  await assert.rejects(
    use(application, {
      expectedRevision: plan.expectedRevision - 1,
      targetGenerationId: plan.targetGenerationId,
      allowRestart: false,
    }),
    (error) => {
      assert.equal(error.code, 'revision_conflict');
      assert.match(error.message, /plan_conflict: revision changed/);
      return true;
    },
  );
  await assert.rejects(
    use(application, {
      expectedRevision: plan.expectedRevision,
      targetGenerationId: 'gen_ffffffffffffffffffffffff',
      allowRestart: false,
    }),
    (error) => {
      assert.match(error.message, /plan_conflict: the saved generation changed/);
      return true;
    },
  );
});

test('a blocked plan is rejected instead of partially applying', async () => {
  const root = tempRoot('blocked');
  await build(root, 'alpha', ACTIVE_GEN);
  seed(root, { activeGenerationId: ACTIVE_GEN, savedGenerationId: null });
  const runtime = fakeRuntime();
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    coreState: () => 'running',
    runtime,
  });
  await assert.rejects(
    use(application, { expectedRevision: REVISION, targetGenerationId: null, allowRestart: true }),
    (error) => {
      assert.equal(error.code, 'revision_conflict');
      assert.match(error.message, /activation_blocked/);
      return true;
    },
  );
  assert.equal(runtime.calls.reload.length + runtime.calls.restart.length, 0);
});

test('a stopped core saves without restarting', async () => {
  const { runtime, application, plan } = await setup('stopped', {
    coreState: () => 'stopped',
  });
  assert.equal(plan.effect, 'pending_start');
  const result = await use(application, {
    expectedRevision: plan.expectedRevision,
    targetGenerationId: plan.targetGenerationId,
    allowRestart: false,
  });
  assert.equal(result.restartRequired, false);
  assert.equal(runtime.calls.restart.length, 0);
});

test('a legacy request without plan fields keeps the old behaviour', async () => {
  const { runtime, application } = await setup('legacy');
  const result = await use(application, {});
  assert.equal(result.restartRequired, false);
  assert.equal(runtime.calls.restart.length, 0);
  assert.equal(runtime.calls.reload.length, 1);
});

test('a missing profile is not_found before any publish step', async () => {
  const { runtime, application } = await setup('not-found');
  await assert.rejects(
    application.dispatch('POST', '/profiles/prof_ffffffffffffffffffffffff/use', {}),
    (error) => {
      assert.equal(error.code, 'not_found');
      return true;
    },
  );
  assert.equal(runtime.calls.reload.length + runtime.calls.restart.length, 0);
});

test('a successful plan-checked use advances the state revision', async () => {
  const { root, application, plan } = await setup('state');
  const before = readStateV2(join(root, 'state', 'current.json')).revision;
  await use(application, {
    expectedRevision: plan.expectedRevision,
    targetGenerationId: plan.targetGenerationId,
    allowRestart: false,
  });
  const after = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(after.revision > before, true);
  assert.equal(after.activeGenerationId, TARGET_GEN);
  assert.equal(createHash('sha256').update(String(after.revision)).digest('hex').length, 64);
});
