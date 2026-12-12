/**
 * Explicit new-instance setup and resumable progress (task 8.1).
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import YAML from 'yaml';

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
  const runtimeCurrent = join(root, 'runtime', 'current');
  const bootstrap = join(root, 'runtime', 'bootstrap.yaml');
  assert.equal(readlinkSync(runtimeCurrent), 'bootstrap.yaml');
  assert.equal(statSync(bootstrap).mode & 0o777, 0o600);
  const bootstrapConfig = YAML.parse(readFileSync(bootstrap, 'utf8'));
  assert.equal(bootstrapConfig['external-controller'], '127.0.0.1:19090');
  assert.equal(bootstrapConfig['mixed-port'], 7890);
  assert.match(bootstrapConfig.secret, /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(state).includes(bootstrapConfig.secret), false);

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
  assert.equal(readlinkSync(runtimeCurrent), 'bootstrap.yaml');
  assert.equal(YAML.parse(readFileSync(bootstrap, 'utf8')).secret, bootstrapConfig.secret);
  assert.equal(
    readStateV2(join(root, 'state', 'current.json')).revision,
    1,
    're-applying the plan does not reset or bump state',
  );
});

test('setup preserves a regular runtime/current file and replaces the reserved path with a bootstrap link', () => {
  const root = join(tempRoot('bad-runtime-pointer'), 'instance');
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  setup.apply(setup.planNew(planInput(root)));
  const current = join(root, 'runtime', 'current');
  unlinkSync(current);
  const original = 'mode: direct\nuser-owned: true\n';
  writeFileSync(current, original, { mode: 0o600 });

  const plan = setup.planNew(planInput(root));
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.steps.some((step) => step.includes('preserve the regular file')));
  assert.ok(plan.steps.some((step) => step.includes('current.mihomo-default.bak')));
  const applied = setup.apply(plan);
  assert.equal(applied.preservedRuntimeFile, join(root, 'runtime', 'current.mihomo-default.bak'));
  assert.equal(readFileSync(join(root, 'runtime', 'current.mihomo-default.bak'), 'utf8'), original);
  assert.equal(readlinkSync(current), 'bootstrap.yaml');
  assert.match(YAML.parse(readFileSync(join(root, 'runtime', 'bootstrap.yaml'), 'utf8')).secret, /^[0-9a-f]{64}$/);
});

test('setup blocks dangling and out-of-instance runtime links without changing them', () => {
  for (const kind of ['dangling', 'outside']) {
    const base = tempRoot(`runtime-${kind}`);
    const root = join(base, 'instance');
    const setup = new SetupService(root, { now: () => new Date(NOW) });
    setup.apply(setup.planNew(planInput(root)));
    const current = join(root, 'runtime', 'current');
    unlinkSync(current);
    const target = kind === 'dangling' ? 'missing.yaml' : join(base, 'outside.yaml');
    if (kind === 'outside') writeFileSync(target, 'external-controller: 127.0.0.1:19090\nsecret: x\n');
    symlinkSync(target, current);
    const originalLink = readlinkSync(current);

    const plan = setup.planNew(planInput(root));
    assert.ok(plan.blockers.length > 0, `${kind} link should block setup`);
    assert.throws(() => setup.apply(plan), (error) => error.code === 'target_not_empty');
    assert.equal(readlinkSync(current), originalLink);
  }
});

test('setup rejects a stale runtime backup path instead of silently choosing another file', () => {
  const root = join(tempRoot('runtime-backup-race'), 'instance');
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  setup.apply(setup.planNew(planInput(root)));
  const current = join(root, 'runtime', 'current');
  unlinkSync(current);
  const original = 'mode: direct\n';
  writeFileSync(current, original, { mode: 0o600 });
  const plan = setup.planNew(planInput(root));
  const plannedBackup = join(root, 'runtime', 'current.mihomo-default.bak');
  writeFileSync(plannedBackup, 'keep this file\n', { mode: 0o600 });

  assert.throws(() => setup.apply(plan), (error) => error.code === 'stale_plan');
  assert.equal(readFileSync(current, 'utf8'), original);
  assert.equal(readFileSync(plannedBackup, 'utf8'), 'keep this file\n');
});

test('setup adds a missing secret to a bootstrap link without printing it', () => {
  const root = join(tempRoot('bootstrap-secret'), 'instance');
  const setup = new SetupService(root, { now: () => new Date(NOW) });
  setup.apply(setup.planNew(planInput(root)));
  const bootstrap = join(root, 'runtime', 'bootstrap.yaml');
  const initial = YAML.parse(readFileSync(bootstrap, 'utf8'));
  delete initial.secret;
  writeFileSync(bootstrap, YAML.stringify(initial), { mode: 0o600 });

  const plan = setup.planNew(planInput(root));
  assert.deepEqual(plan.blockers, []);
  assert.ok(plan.steps.some((step) => step.includes('generate a private controller secret')));
  setup.apply(plan);
  const repaired = YAML.parse(readFileSync(bootstrap, 'utf8'));
  assert.match(repaired.secret, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(plan).includes(repaired.secret));
  assert.equal(readlinkSync(join(root, 'runtime', 'current')), 'bootstrap.yaml');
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
