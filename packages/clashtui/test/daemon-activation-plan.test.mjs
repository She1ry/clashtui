/**
 * Read-only activation plan endpoint (task 4.2).
 *
 * The plan is built from generations that already exist on disk. The test
 * proves the boundary: no download, no script, no state write, no config body
 * or secret in the response, and no optimistic `reload` when the core state or
 * a generation cannot be inspected.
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
  DAEMON_CAPABILITIES,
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

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-plan-${label}-`));
}

function bytesOf(relativePath) {
  return readFileSync(join(FIXTURE, relativePath));
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function profileFixture(name) {
  return MANIFEST.profiles.find((profile) => profile.name === name);
}

function sourceOf(name) {
  return bytesOf(profileFixture(name).source).toString('utf8');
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

function seed(root, input) {
  const dir = join(root, 'state');
  mkdirSync(dir, { recursive: true });
  const state = {
    schemaVersion: 2,
    revision: 7,
    activeProfileId: input.activeGenerationId === null ? null : PROFILE,
    activeGenerationId: input.activeGenerationId,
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
          input.savedGenerationId === null
            ? null
            : { generationId: input.savedGenerationId, revision: 6 },
        apply: { kind: 'saved' },
      },
    },
  };
  writeFileSync(join(dir, 'current.json'), serializeStateV2(state), { mode: 0o600 });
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
  return join(dir, 'current.json');
}

function router(root, options = {}) {
  return createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    ...options,
  });
}

test('a running core with unchanged TUN reports reload and a bounded summary', async () => {
  const root = tempRoot('reload');
  const active = await build(root, 'alpha', ACTIVE_GEN);
  await build(root, 'alpha', TARGET_GEN);
  const statePath = seed(root, { activeGenerationId: ACTIVE_GEN, savedGenerationId: TARGET_GEN });
  const before = readFileSync(statePath);

  const application = router(root, { coreState: () => 'running' });
  const plan = await application.dispatch('GET', `/profiles/${PROFILE}/activation-plan`, null);

  assert.equal(plan.effect, 'reload');
  assert.equal(plan.profileId, PROFILE);
  assert.equal(plan.targetGenerationId, TARGET_GEN);
  assert.equal(plan.activeGenerationId, ACTIVE_GEN);
  assert.equal(plan.expectedRevision, 7);
  assert.equal(plan.coreState, 'running');
  assert.equal(plan.reasons.some((entry) => entry.code === 'unchanged'), true);
  assert.deepEqual(plan.impacts, []);

  // Bounded: no config body, no proxies, no secret.
  const text = JSON.stringify(plan);
  assert.equal(text.includes('proxy-groups'), false);
  assert.equal(text.includes(MANIFEST.instance.secret), false);
  assert.equal(text.includes('"proxies"'), false);
  assert.equal(JSON.stringify(plan).length < 2000, true);

  // Read-only: state is byte-identical and the active generation is untouched.
  assert.deepEqual(readFileSync(statePath), before);
  assert.equal(readStateV2(statePath).revision, 7);
  assert.equal(active.generationId, ACTIVE_GEN);
});

test('a TUN change reports restart with concrete impacts', async () => {
  const root = tempRoot('restart');
  await build(root, 'alpha', ACTIVE_GEN);
  await build(root, 'alpha', TARGET_GEN, (candidate) => {
    candidate.tun = { enable: true, stack: 'gvisor' };
  });
  seed(root, { activeGenerationId: ACTIVE_GEN, savedGenerationId: TARGET_GEN });
  const plan = await router(root, { coreState: () => 'running' }).dispatch(
    'GET',
    `/profiles/${PROFILE}/activation-plan`,
    null,
  );
  assert.equal(plan.effect, 'restart');
  assert.equal(plan.reasons.some((entry) => entry.code === 'tun_changed'), true);
  assert.match(plan.impacts.join(' '), /TUN/);
});

test('a stopped core reports pending_start and an unknown core never reloads', async () => {
  const root = tempRoot('core');
  await build(root, 'alpha', ACTIVE_GEN);
  await build(root, 'alpha', TARGET_GEN, (candidate) => {
    candidate.tun = { enable: true };
  });
  seed(root, { activeGenerationId: ACTIVE_GEN, savedGenerationId: TARGET_GEN });

  const stopped = await router(root, { coreState: () => 'stopped' }).dispatch(
    'GET',
    `/profiles/${PROFILE}/activation-plan`,
    null,
  );
  assert.equal(stopped.effect, 'pending_start');

  const unknown = await router(root, { coreState: () => 'unknown' }).dispatch(
    'GET',
    `/profiles/${PROFILE}/activation-plan`,
    null,
  );
  assert.equal(unknown.effect, 'unknown');

  // Without an injected probe the endpoint must not assume a running core.
  const missing = await router(root).dispatch('GET', `/profiles/${PROFILE}/activation-plan`, null);
  assert.equal(missing.effect, 'unknown');
  assert.equal(missing.coreState, 'unknown');
});

test('missing or unreadable generations escalate instead of pretending', async () => {
  // No saved generation at all.
  const none = tempRoot('none');
  await build(none, 'alpha', ACTIVE_GEN);
  seed(none, { activeGenerationId: ACTIVE_GEN, savedGenerationId: null });
  const blocked = await router(none, { coreState: () => 'running' }).dispatch(
    'GET',
    `/profiles/${PROFILE}/activation-plan`,
    null,
  );
  assert.equal(blocked.effect, 'blocked');
  assert.equal(blocked.targetGenerationId, null);

  // Saved generation directory deleted after being recorded.
  const broken = tempRoot('broken');
  await build(broken, 'alpha', ACTIVE_GEN);
  const built = await build(broken, 'alpha', TARGET_GEN);
  seed(broken, { activeGenerationId: ACTIVE_GEN, savedGenerationId: TARGET_GEN });
  // Corrupt the saved generation in place: the digest no longer matches.
  writeFileSync(built.configPath, 'mode: global\n', { mode: 0o600 });
  const unreadable = await router(broken, { coreState: () => 'running' }).dispatch(
    'GET',
    `/profiles/${PROFILE}/activation-plan`,
    null,
  );
  assert.equal(unreadable.effect, 'blocked');
  assert.match(JSON.stringify(unreadable.reasons), /cannot be read|not valid/);

  // Active generation missing while the state says it is active.
  const stale = tempRoot('stale');
  await build(stale, 'alpha', TARGET_GEN);
  seed(stale, { activeGenerationId: ACTIVE_GEN, savedGenerationId: TARGET_GEN });
  const unknown = await router(stale, { coreState: () => 'running' }).dispatch(
    'GET',
    `/profiles/${PROFILE}/activation-plan`,
    null,
  );
  assert.equal(unknown.effect, 'unknown');
  assert.equal(unknown.reasons[0].code, 'active_generation_missing');
  assert.equal(built.generationId, TARGET_GEN);
});

test('a missing profile is a typed not_found and never touches the network', async () => {
  const root = tempRoot('missing');
  await build(root, 'alpha', ACTIVE_GEN);
  seed(root, { activeGenerationId: ACTIVE_GEN, savedGenerationId: ACTIVE_GEN });

  let fetched = 0;
  const application = router(root, {
    coreState: () => 'running',
    fetchUrl: async () => {
      fetched += 1;
      throw new Error('the plan must never download');
    },
    download: async () => {
      fetched += 1;
      throw new Error('the plan must never download');
    },
  });
  await assert.rejects(
    application.dispatch('GET', '/profiles/prof_ffffffffffffffffffffffff/activation-plan', null),
    (error) => {
      assert.equal(error.code, 'not_found');
      return true;
    },
  );
  assert.equal(fetched, 0);
});

test('the daemon advertises the activation-plan capability', () => {
  assert.equal(DAEMON_CAPABILITIES.includes('profiles.activation-plan.v1'), true);
  assert.equal(DAEMON_CAPABILITIES.includes('profiles.v1'), true);
});
