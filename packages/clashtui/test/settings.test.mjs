/**
 * Sparse personal settings, precedence and node selections (task 4.5).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OverrideService,
  ScriptActions,
  SettingsError,
  SettingsService,
  buildGeneration,
  readStateV2,
  serializeStateV2,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const SOURCE = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-11-29T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const B = 'prof_222222222222222222222222';
const CONTROLLER = {
  endpoint: '127.0.0.1:19090',
  secret: 'fixture-controller-secret',
  mixedPort: 7890,
};

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-settings-${label}-`));
}

function record(profileId, name) {
  return {
    profileId,
    name,
    source: { kind: 'url', fingerprint: 'b'.repeat(64) },
    sourceRevision: 1,
    override: { kind: 'none', assetId: null },
    settings: {},
    selections: {},
    schedule: {
      enabled: false,
      intervalSeconds: null,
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
    saved: null,
    apply: { kind: 'saved' },
  };
}

function seed(root, active = null) {
  mkdirSync(join(root, 'state'), { recursive: true });
  for (const [id] of [[A], [B]]) {
    const dir = join(root, 'profiles', id, 'sources', '1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'source.yaml'), SOURCE, { mode: 0o600 });
  }
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: active,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: { [A]: record(A, 'alpha'), [B]: record(B, 'beta') },
    }),
    { mode: 0o600 },
  );
}

function op(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function stateOf(root) {
  return readStateV2(join(root, 'state', 'current.json'));
}

test('sparse settings save, stay sparse and reset to follow', async () => {
  const root = tempRoot('sparse');
  seed(root);
  const service = new SettingsService(root, { now: () => NOW });
  const saved = await service.update({
    profileId: A,
    patch: { mode: 'global', dns: { enable: true } },
    expectedRevision: 1,
    operationId: op(1),
  });
  assert.equal(saved.state.revision, 2);
  assert.deepEqual(service.read(A), { mode: 'global', dns: { enable: true } });
  assert.deepEqual(saved.state.profiles[B].settings, {});

  const updated = await service.update({
    profileId: A,
    patch: { mode: null, 'log-level': 'warning' },
    expectedRevision: 2,
    operationId: op(2),
  });
  assert.deepEqual(updated.state.profiles[A].settings, {
    dns: { enable: true },
    'log-level': 'warning',
  });
  assert.equal(
    Object.hasOwn(updated.state.profiles[A].settings, 'mode'),
    false,
    'reset deletes the field instead of writing a default',
  );

  await service.reset({
    profileId: A,
    keys: ['dns'],
    expectedRevision: 3,
    operationId: op(3),
  });
  assert.deepEqual(service.read(A), { 'log-level': 'warning' });

  for (const key of ['secret', 'external-controller', 'authentication']) {
    await assert.rejects(
      service.update({
        profileId: A,
        patch: { [key]: 'x' },
        expectedRevision: 4,
        operationId: op(4),
      }),
      (error) =>
        error instanceof SettingsError && error.code === 'managed_key',
    );
  }
  await assert.rejects(
    service.update({
      profileId: A,
      patch: { bad: (() => {}) },
      expectedRevision: 4,
      operationId: op(4),
    }),
    (error) => error instanceof SettingsError && error.code === 'invalid_settings',
  );
  await assert.rejects(
    service.update({
      profileId: A,
      patch: { mode: 'rule' },
      expectedRevision: 1,
      operationId: op(5),
    }),
    /revision_conflict|expected revision/,
  );
  assert.equal(stateOf(root).revision, 4, 'rejected updates never commit');
});

test('saved settings win over script output and survive rebuilds', async () => {
  const root = tempRoot('precedence');
  seed(root);
  const settings = new SettingsService(root, { now: () => NOW });
  await settings.update({
    profileId: A,
    patch: { mode: 'global' },
    expectedRevision: 1,
    operationId: op(1),
  });
  const state = stateOf(root);
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const scripts = new ScriptActions(root, {
    controller: CONTROLLER,
    overrides,
    now: () => new Date(NOW),
  });
  const draft = Buffer.from(
    [
      'const c = [];',
      'for await (const x of process.stdin) c.push(x);',
      'const r = JSON.parse(Buffer.concat(c).toString("utf8"));',
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: { ...r.config, mode: "rule", "external-controller": "0.0.0.0:9999" } }));',
      '',
    ].join('\n'),
  );
  const preview = await scripts.preview({ profileId: A, draft: { bytes: draft } });
  assert.equal(preview.settingOverrides.includes('mode'), true);
  assert.equal(
    preview.forcedKeys.includes('external-controller'),
    true,
    'a script cannot move the managed controller',
  );
  const first = await buildGeneration({
    instanceRoot: root,
    controller: CONTROLLER,
    profileId: A,
    profileName: state.profiles[A].name,
    sourceRevision: 1,
    sourceText: SOURCE,
    plain: null,
    script: null,
    mixin: null,
    settings: state.profiles[A].settings,
    now: NOW,
  });
  assert.equal(first.candidate.mode, 'global');
  // A refresh rebuilds the candidate from the persisted settings, so the saved
  // mode is still present (and the running config survives a core restart).
  const second = await buildGeneration({
    instanceRoot: root,
    controller: CONTROLLER,
    profileId: A,
    profileName: state.profiles[A].name,
    sourceRevision: 2,
    sourceText: SOURCE,
    plain: null,
    script: null,
    mixin: null,
    settings: readStateV2(join(root, 'state', 'current.json')).profiles[A]
      .settings,
    now: NOW,
  });
  assert.equal(second.candidate.mode, 'global');
  assert.deepEqual(second.manifest.settingOverrides, ['mode']);
  assert.equal(
    first.candidate['external-controller'],
    CONTROLLER.endpoint,
    'the instance endpoint is forced after settings',
  );
  await assert.rejects(
    scripts.preview({
      profileId: A,
      draft: {
        bytes: Buffer.from(
          'const c=[];for await(const x of process.stdin)c.push(x);const r=JSON.parse(Buffer.concat(c).toString("utf8"));process.stdout.write(JSON.stringify({schemaVersion:1,config:{...r.config,authentication:["bad"]}}));',
        ),
      },
    }),
    /authentication.*instance-managed/,
  );
});

test('per-profile selections persist independently and can be cleared', async () => {
  const root = tempRoot('selections');
  seed(root, A);
  const service = new SettingsService(root, { now: () => NOW });
  const one = await service.selectNode({
    profileId: A,
    group: 'Proxy',
    node: 'alpha-1',
    expectedRevision: 1,
    operationId: op(1),
  });
  const two = await service.selectNode({
    profileId: A,
    group: 'Auto',
    node: 'alpha-2',
    expectedRevision: 2,
    operationId: op(2),
  });
  assert.deepEqual(two.state.profiles[A].selections, {
    Proxy: 'alpha-1',
    Auto: 'alpha-2',
  });
  assert.deepEqual(two.state.profiles[B].selections, {});

  const cleared = await service.clearSelection({
    profileId: A,
    group: 'Proxy',
    expectedRevision: 3,
    operationId: op(3),
  });
  assert.deepEqual(cleared.state.profiles[A].selections, { Auto: 'alpha-2' });
  const all = await service.clearSelection({
    profileId: A,
    clearAll: true,
    expectedRevision: 4,
    operationId: op(4),
  });
  assert.deepEqual(all.state.profiles[A].selections, {});
  await assert.rejects(
    service.selectNode({
      profileId: A,
      group: 'Proxy',
      node: '  ',
      expectedRevision: 5,
      operationId: op(5),
    }),
    (error) => error instanceof SettingsError && error.code === 'invalid_selection',
  );
  assert.equal(one.state.profiles[A].selections.Proxy, 'alpha-1');
});
