/**
 * Explicit new-instance setup and resumable progress (task 8.1).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  SetupError,
  SetupService,
  readStateV2,
  serializeInstance,
  readInstance,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-setup-${label}-`));
}

function planInput(root) {
  return {
    instanceId: INSTANCE_ID,
    user: 'tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'mihomo-core' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  };
}

test('status is read-only and never initializes an empty directory', () => {
  const root = join(tempRoot('empty'), 'instance');
  const status = new SetupService(root, { now: () => new Date(NOW) }).status();
  assert.equal(status.initialized, false);
  assert.equal(status.steps.find((step) => step.id === 'instance').status, 'missing');
  assert.equal(status.steps.find((step) => step.id === 'state').status, 'missing');
  assert.equal(existsSync(root), false);
  assert.equal(existsSync(join(root, 'instance.json')), false);
});

test('a new plan creates a complete instance and reuses it on re-planning', () => {
  const root = join(tempRoot('new'), 'instance');
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  const plan = setup.planNew(planInput(root));
  assert.equal(plan.kind, 'new');
  assert.equal(plan.blockers.length, 0);
  assert.equal(plan.steps.includes('create instance.json'), true);
  assert.equal(existsSync(root), false, 'planning must not create the target');

  const applied = setup.apply(plan);
  assert.equal(applied.created, true);
  const instance = readInstance(join(root, 'instance.json'));
  assert.equal(instance.instanceId, INSTANCE_ID);
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.revision, 1);
  assert.equal(state.profiles && Object.keys(state.profiles).length, 0);

  const status = setup.status();
  assert.equal(status.initialized, true);
  assert.equal(status.steps.find((step) => step.id === 'instance').status, 'complete');
  assert.equal(status.steps.find((step) => step.id === 'state').status, 'complete');

  const replanned = setup.planNew(planInput(root));
  assert.equal(replanned.steps.some((step) => step.startsWith('reuse the verified instance.json')), true);
  assert.equal(replanned.steps.some((step) => step.startsWith('reuse state')), true);
  const reused = setup.apply(replanned);
  assert.equal(reused.created, false);
  assert.equal(reused.reused, true);
  assert.equal(
    readStateV2(join(root, 'state', 'current.json')).revision,
    1,
    're-applying the plan does not reset or bump state',
  );
});

test('an interrupted setup resumes without overwriting verified pieces', () => {
  const root = join(tempRoot('resume'), 'instance');
  mkdirSync(root, { recursive: true });
  const instance = {
    schemaVersion: 2,
    instanceId: INSTANCE_ID,
    user: 'tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'mihomo-core' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: NOW,
  };
  writeFileSync(join(root, 'instance.json'), serializeInstance(instance), { mode: 0o600 });
  const before = readFileSync(join(root, 'instance.json'), 'utf8');
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  const plan = setup.planNew(planInput(root));
  assert.equal(plan.blockers.length, 0);
  assert.equal(plan.steps.some((step) => step.startsWith('create empty schema-v2 state')), true);
  setup.apply(plan);
  assert.equal(readFileSync(join(root, 'instance.json'), 'utf8'), before);
  assert.equal(readStateV2(join(root, 'state', 'current.json')).revision, 1);
});

test('an initialized target with another instance ID is refused', () => {
  const root = join(tempRoot('mismatch'), 'instance');
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  setup.apply(setup.planNew(planInput(root)));
  assert.throws(
    () =>
      new SetupService(root, { now: () => new Date(NOW) }).planNew({
        ...planInput(root),
        instanceId: 'inst_ffffffffffffffffffffffff',
      }),
    (error) =>
      error instanceof SetupError && error.code === 'already_initialized',
  );
});
