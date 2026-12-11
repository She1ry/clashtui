/**
 * Group-test identity and no-wait submission (task 4.4).
 *
 * The result of a group probe must say which profile, generation and group it
 * belongs to, at the moment the probe started. A late result therefore never
 * looks like it belongs to a newer profile, a cancel keeps completed results,
 * and nothing in the path can auto-select a node.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  createApplicationRouter,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(new URL('../../../tests/fixtures/two-airports/', import.meta.url));
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GENERATION = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-group-${label}-`));
}

function seed(root, { activeGenerationId = GENERATION } = {}) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 4,
      activeProfileId: PROFILE,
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
          saved: { generationId: GENERATION, revision: 3 },
          apply: { kind: 'applied', generationId: GENERATION, appliedAt: NOW },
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

function fakeController({ delays = { 'Los Angeles 01': 42, 'Tokyo 01': 187 } } = {}) {
  const calls = { probe: [], select: [] };
  return {
    calls,
    async getProxies() {
      return {
        proxies: {
          PROXY: {
            type: 'Selector',
            now: 'Los Angeles 01',
            all: ['Los Angeles 01', 'Tokyo 01', 'REJECT'],
          },
          AUTO: { type: 'URLTest', now: 'Tokyo 01', all: ['Tokyo 01'] },
        },
      };
    },
    async testGroupDelay(group) {
      calls.probe.push(group);
      return delays;
    },
    async selectProxy(group, node) {
      calls.select.push(`${group}/${node}`);
    },
    async testProxyDelay() {
      throw new Error('provider nodes are not addressable per node');
    },
  };
}

function router(root, controller, options = {}) {
  return createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    controllerClient: controller,
    ...options,
  });
}

test('a synchronous group test reports its identity and never selects', async () => {
  const root = tempRoot('sync');
  seed(root);
  const controller = fakeController();
  const report = await router(root, controller).dispatch('POST', '/proxies/test', {
    group: 'PROXY',
  });
  assert.equal(report.profileId, PROFILE);
  assert.equal(report.generationId, GENERATION);
  assert.equal(report.group, 'PROXY');
  assert.equal(report.operationId, null);
  assert.equal(typeof report.startedAt, 'string');
  assert.equal(typeof report.finishedAt, 'string');
  assert.equal(report.measurements.length, 2);
  assert.deepEqual(report.measurements.map((entry) => entry.target.key), [
    'PROXY/Los Angeles 01',
    'PROXY/Tokyo 01',
  ]);
  assert.deepEqual(report.skipped, ['PROXY/REJECT']);
  assert.deepEqual(controller.calls.probe, ['PROXY']);
  assert.deepEqual(controller.calls.select, [], 'a probe never selects a node');
});

test('no-wait accepts first and returns the operation identity', async () => {
  const root = tempRoot('no-wait');
  seed(root);
  const controller = fakeController();
  const submitted = [];
  const queue = [];
  const application = router(root, controller, {
    submit: async (kind, params, task) => {
      submitted.push({ kind, params });
      queue.push(task);
      return { operationId: 'op_0123456789abcdef01234567' };
    },
  });
  const accepted = await application.dispatch('POST', '/proxies/test', {
    group: 'PROXY',
    noWait: true,
  });
  assert.equal(accepted.state, 'accepted');
  assert.equal(accepted.operationId, 'op_0123456789abcdef01234567');
  assert.equal(accepted.profileId, PROFILE);
  assert.equal(accepted.generationId, GENERATION);
  assert.equal(accepted.group, 'PROXY');
  assert.deepEqual(submitted[0], {
    kind: 'proxy.test',
    params: { group: 'PROXY', profileId: PROFILE, generationId: GENERATION },
  });
  assert.equal(controller.calls.probe.length, 0, 'accepting does not run the probe');

  // The enqueued task still reports the identity it was accepted with.
  const result = await queue[0]();
  assert.equal(result.profileId, PROFILE);
  assert.equal(result.generationId, GENERATION);
  assert.equal(result.operationId, null);
});

test('a late result keeps the identity it started with', async () => {
  const root = tempRoot('late');
  seed(root);
  const controller = fakeController();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const originalProbe = controller.testGroupDelay.bind(controller);
  controller.testGroupDelay = async (group) => {
    await gate;
    return originalProbe(group);
  };
  const application = router(root, controller);
  const pending = application.dispatch('POST', '/proxies/test', { group: 'PROXY' });

  // The active profile switches while the probe is in flight.
  const statePath = join(root, 'state', 'current.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  state.activeGenerationId = 'gen_bbbbbbbbbbbbbbbbbbbbbbbb';
  state.revision = 5;
  writeFileSync(statePath, serializeStateV2(state), { mode: 0o600 });

  release();
  const report = await pending;
  assert.equal(report.generationId, GENERATION, 'the report keeps the original generation');
  assert.equal(report.profileId, PROFILE);
  assert.notEqual(report.generationId, state.activeGenerationId);
});

test('a missing group is a typed not_found before probing', async () => {
  const root = tempRoot('missing');
  seed(root);
  const controller = fakeController();
  await assert.rejects(
    router(root, controller).dispatch('POST', '/proxies/test', { group: 'NOPE' }),
    (error) => {
      assert.equal(error.code, 'not_found');
      return true;
    },
  );
  assert.deepEqual(controller.calls.probe, [], 'no probe for an unknown group');
});

test('the test route exposes no automatic selection path', async () => {
  const root = tempRoot('no-select');
  seed(root);
  const controller = fakeController();
  await router(root, controller).dispatch('POST', '/proxies/test', { group: 'PROXY' });
  assert.equal(controller.calls.select.length, 0);
  // A probe result is data only: nothing in the response asks for a switch.
  const report = await router(root, controller).dispatch('POST', '/proxies/test', {
    group: 'PROXY',
  });
  assert.equal(/\bselect\b/.test(JSON.stringify(Object.keys(report))), false);
});
