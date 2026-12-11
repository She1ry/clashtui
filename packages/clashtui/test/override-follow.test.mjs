/**
 * Following a script source file (change follow-override-source).
 *
 * A profile can opt in to re-reading one absolute path before each generation.
 * The invariants pinned here: following is off unless enabled, a changed source
 * becomes a *managed* asset before it is used, the binding only moves once the
 * publish commits, and nothing is written by a preview.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OverrideService,
  RefreshCoordinator,
  RefreshService,
  createApplicationRouter,
  readStateV2,
  serializeStateV2,
  writeSourceRevision,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(new URL('../../../tests/fixtures/two-airports/', import.meta.url));
const SOURCE = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-12-01T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const B = 'prof_222222222222222222222222';
const CONTROLLER = {
  endpoint: '127.0.0.1:19090',
  secret: 'fixture-controller-secret',
  mixedPort: 7890,
};
const URL_A = 'https://example.invalid/alpha';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-follow-${label}-`));
}

function script(edit) {
  return Buffer.from(
    [
      'const chunks = [];',
      'for await (const c of process.stdin) chunks.push(c);',
      'const r = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      `const config = r.config; ${edit}`,
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config }));',
      '',
    ].join('\n'),
  );
}

const V1 = script('config["log-level"] = "warning";');
const V2 = script('config["log-level"] = "debug";');
// Appends one rule, so the candidate counts show which bytes were used.
const V3 = script('config.rules = [...(config.rules ?? []), "DOMAIN-SUFFIX,example.test,PROXY"];');
const BROKEN = Buffer.from(
  ['process.stdout.write("this is not a config object");', ''].join('\n'),
);

function record(override) {
  return {
    profileId: A,
    name: 'alpha',
    source: { kind: 'url', fingerprint: 'b'.repeat(64) },
    sourceRevision: 1,
    override,
    settings: {},
    selections: {},
    schedule: {
      enabled: true,
      intervalSeconds: 21_600,
      nextDueAt: NOW,
      lastAttemptAt: null,
      lastSuccessAt: NOW,
      failureCount: 0,
    },
    metadata: { quota: null, fetchedAt: NOW, etag: null, lastModified: null, lastApplyAt: null },
    saved: null,
    apply: { kind: 'saved' },
  };
}

function seed(root, override = { kind: 'none', assetId: null }) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeSourceRevision(root, A, 1, {
    text: SOURCE,
    kind: 'url',
    location: URL_A,
    fetchedAt: NOW,
    etag: null,
    lastModified: null,
    statusCode: 200,
    contentType: 'text/yaml',
    quota: null,
  });
  writeFileSync(
    join(root, 'instance.json'),
    JSON.stringify({
      schemaVersion: 2,
      instanceId: 'inst_0123456789abcdef01234567',
      user: 'fixture',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: CONTROLLER.endpoint, mixedPort: CONTROLLER.mixedPort },
      createdAt: NOW,
    }),
  );
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: A,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: { [A]: record(override) },
    }),
    { mode: 0o600 },
  );
}

const statePath = (root) => join(root, 'state', 'current.json');

/** The script slot of a profile's binding, however the record stores it. */
function scriptSlot(override) {
  return (
    override.scriptAssetId ??
    (override.kind === 'script' ? override.assetId : null)
  );
}
const stateOf = (root) => readStateV2(statePath(root));

function download(body = SOURCE) {
  return async () => ({
    body: Buffer.from(body),
    metadata: {
      statusCode: 200,
      finalUrl: URL_A,
      contentType: 'text/yaml',
      etag: null,
      lastModified: null,
      fetchedAt: NOW,
      quota: null,
    },
  });
}

function runtime() {
  return {
    check: async () => {},
    reload: async () => {},
    health: async () => ({ apiHealthy: true, switchConfirmed: true }),
    isCoreRunning: async () => true,
    restart: async () => {},
  };
}

function op(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

async function refresh(root, body = SOURCE) {
  const service = new RefreshService(root, {
    controller: CONTROLLER,
    now: () => new Date(NOW),
    jitter: () => 0.5,
    download: download(body),
  });
  const state = stateOf(root);
  return service.refresh({
    profileId: A,
    operationId: op(7),
    expectedRevision: state.revision,
    expectedSourceRevision: state.profiles[A].sourceRevision,
    runtime: runtime(),
    mode: 'manual',
  });
}

async function bindiScript(root, bytes = V1) {
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const imported = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes,
  });
  const state = stateOf(root);
  writeFileSync(
    statePath(root),
    serializeStateV2({
      ...state,
      profiles: {
        ...state.profiles,
        [A]: { ...state.profiles[A], override: { kind: 'script', assetId: imported.assetId } },
      },
    }),
    { mode: 0o600 },
  );
  return { overrides, assetId: imported.assetId };
}

function scriptAssets(root) {
  try {
    return readdirSync(join(root, 'profiles', A, 'assets', 'scripts')).sort();
  } catch {
    return [];
  }
}

test('an import records its origin, and follow needs one', async () => {
  const root = tempRoot('origin');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });

  const imported = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: V1,
    origin: { path: source },
  });
  assert.equal(imported.record.origin?.path, source);
  assert.equal(imported.record.origin?.importedAt, NOW);

  // Re-importing identical bytes keeps the recorded origin (assets are immutable).
  const again = await overrides.importAsset({ profileId: A, kind: 'script', bytes: V1 });
  assert.equal(again.record.origin?.path, source);

  // No recorded origin and no explicit path: refuse instead of guessing.
  const bare = await overrides.importAsset({ profileId: A, kind: 'script', bytes: V2 });
  writeFileSync(
    statePath(root),
    serializeStateV2({
      ...stateOf(root),
      profiles: {
        ...stateOf(root).profiles,
        [A]: {
          ...stateOf(root).profiles[A],
          override: { kind: 'script', assetId: bare.assetId },
        },
      },
    }),
    { mode: 0o600 },
  );
  assert.throws(
    () =>
      overrides.setFollow({
        profileId: A,
        enabled: true,
        binding: { kind: 'script', assetId: bare.assetId },
      }),
    /no follow source/,
  );

  // With the origin present the policy can be enabled without a path.
  overrides.setFollow({
    profileId: A,
    enabled: true,
    binding: { kind: 'script', assetId: imported.assetId },
  });
  const policy = overrides.readFollow(A);
  assert.equal(policy?.script?.enabled, true);
  assert.equal(policy?.script?.path, source);
});

test('follow is off unless enabled, and drift is visible without writing', async () => {
  const root = tempRoot('policy');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides, assetId } = await bindiScript(root);
  const binding = { kind: 'script', assetId };

  const off = overrides.followStatus(A, binding);
  assert.equal(off.enabled, false);
  assert.equal(off.drifted, false);

  overrides.setFollow({ profileId: A, enabled: true, path: source, binding });
  const clean = overrides.followStatus(A, binding);
  assert.equal(clean.enabled, true);
  assert.equal(clean.path, source);
  assert.equal(clean.drifted, false);
  assert.equal(clean.currentDigest, overrides.readAsset(A, assetId).record.entryDigest);

  const assetsBefore = scriptAssets(root);
  writeFileSync(source, V2);
  const drifted = overrides.followStatus(A, binding);
  assert.equal(drifted.drifted, true);
  assert.deepEqual(scriptAssets(root), assetsBefore, 'status must not import');
  assert.equal(stateOf(root).profiles[A].override.assetId, assetId);
});

test('resolveScriptInput imports changed content and leaves unchanged content alone', async () => {
  const root = tempRoot('resolve');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides, assetId } = await bindiScript(root, V1);
  overrides.setFollow({
    profileId: A,
    enabled: true,
    path: source,
    binding: { kind: 'script', assetId },
  });

  const unchanged = await overrides.resolveScriptInput(A, { kind: 'script', assetId });
  assert.equal(unchanged.drift.kind, 'none');
  assert.equal(unchanged.binding.assetId, assetId);
  assert.equal(unchanged.importedAssetId, null);

  writeFileSync(source, V2);
  const changed = await overrides.resolveScriptInput(A, { kind: 'script', assetId });
  assert.equal(changed.drift.kind, 'changed');
  assert.notEqual(changed.binding.assetId, assetId);
  assert.equal(changed.importedAssetId, changed.binding.assetId);
  assert.equal(
    overrides.readAsset(A, changed.binding.assetId).record.origin?.path,
    source,
    'the new asset records where it came from',
  );
  assert.ok(changed.inputs.script !== null);
  assert.match(
    Buffer.from(changed.inputs.script.bytes).toString('utf8'),
    /debug/,
    'the generation input is the changed source, not the old copy',
  );
});

test('a refresh commits the changed binding in one revision', async () => {
  const root = tempRoot('refresh');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides, assetId } = await bindiScript(root, V1);
  overrides.setFollow({
    profileId: A,
    enabled: true,
    path: source,
    binding: { kind: 'script', assetId },
  });

  writeFileSync(source, V2);
  const before = stateOf(root).revision;
  const result = await refresh(root);
  assert.equal(result.outcome, 'applied');
  const state = stateOf(root);
  assert.equal(state.revision, before + 1, 'the binding moves with the same commit');
  const bound = scriptSlot(state.profiles[A].override);
  assert.ok(bound !== null && bound !== assetId, 'the binding now points at the new asset');
  assert.equal(readStateV2(statePath(root)).profiles[A].saved?.generationId, result.generationId);
});

test('a failed follow refresh keeps the old binding and drops the new asset', async () => {
  const root = tempRoot('failure');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides, assetId } = await bindiScript(root, V1);
  overrides.setFollow({
    profileId: A,
    enabled: true,
    path: source,
    binding: { kind: 'script', assetId },
  });
  const pointerBefore = existsSync(join(root, 'runtime', 'current'));

  writeFileSync(source, BROKEN);
  const result = await refresh(root);
  assert.equal(result.outcome, 'failed');
  // The failure must carry a diagnostic, not a stringified record.
  assert.doesNotMatch(String(result.failure?.message ?? ''), /object Object/);
  const state = stateOf(root);
  assert.equal(state.profiles[A].override.assetId, assetId, 'binding unchanged');
  assert.equal(state.profiles[A].sourceRevision, 1, 'no source revision recorded');
  assert.equal(scriptAssets(root).includes(assetId), true, 'the bound asset always survives');
  assert.equal(
    scriptAssets(root).length,
    1,
    'the asset this run imported was discarded again',
  );
  assert.equal(existsSync(join(root, 'runtime', 'current')), pointerBefore);
});

test('an unreadable source fails loudly instead of falling back', async () => {
  const root = tempRoot('unreadable');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides } = await bindiScript(root);
  const state = stateOf(root);
  overrides.setFollow({
    profileId: A,
    enabled: true,
    path: source,
    binding: state.profiles[A].override,
  });
  rmSync(source);
  const result = await refresh(root);
  assert.equal(result.outcome, 'failed');
  assert.match(String(result.failure?.message ?? ''), /not readable/);
  assert.equal(stateOf(root).profiles[A].sourceRevision, 1);
});

test('a preview reports drift without importing the source', async () => {
  const root = tempRoot('preview');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides, assetId } = await bindiScript(root, V1);
  overrides.setFollow({
    profileId: A,
    enabled: true,
    path: source,
    binding: { kind: 'script', assetId },
  });
  const assetsBefore = scriptAssets(root);
  const followBefore = readFileSync(join(root, 'profiles', A, 'assets', 'follow.json'), 'utf8');
  const stateBefore = readFileSync(statePath(root), 'utf8');

  const application = createApplicationRouter(root, {
    controllerSecret: CONTROLLER.secret,
    now: () => new Date(NOW),
    validate: () => {},
  });
  const clean = await application.dispatch('POST', `/profiles/${A}/overrides/preview`, {
    runScript: true,
  });
  assert.equal(clean.sourceChanged, false);
  assert.equal(clean.sourcePath, source);

  writeFileSync(source, V3);
  const preview = await application.dispatch('POST', `/profiles/${A}/overrides/preview`, {
    runScript: true,
  });
  assert.equal(preview.sourceChanged, true);
  assert.equal(preview.sourcePath, source);
  assert.equal(
    preview.summary.rules,
    clean.summary.rules + 1,
    'the candidate came from the edited file, not the bound copy',
  );
  assert.deepEqual(scriptAssets(root), assetsBefore, 'preview imported nothing');
  assert.equal(
    readFileSync(join(root, 'profiles', A, 'assets', 'follow.json'), 'utf8'),
    followBefore,
  );
  assert.equal(readFileSync(statePath(root), 'utf8'), stateBefore);
});

test('follow assets stay bounded and the bound asset is never pruned', async () => {
  const root = tempRoot('prune');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides } = await bindiScript(root, V1);
  const state = stateOf(root);
  overrides.setFollow({
    profileId: A,
    enabled: true,
    path: source,
    binding: state.profiles[A].override,
  });

  for (const body of [V2, V1, V2, V1]) {
    writeFileSync(source, body);
    const result = await refresh(root);
    assert.equal(result.outcome, 'applied');
  }
  const assets = scriptAssets(root);
  assert.ok(assets.length <= 2, `follow assets must stay bounded, got ${assets.length}`);
  const bound = scriptSlot(stateOf(root).profiles[A].override);
  assert.equal(assets.includes(bound), true, 'the bound asset is still present');
});

test('unfollowing freezes the bound copy and the router exposes the state', async () => {
  const root = tempRoot('router');
  seed(root);
  const source = join(root, 'override.mjs');
  writeFileSync(source, V1);
  const { overrides, assetId } = await bindiScript(root, V1);
  const application = createApplicationRouter(root, {
    controllerSecret: CONTROLLER.secret,
    now: () => new Date(NOW),
  });

  const enabled = await application.dispatch('POST', `/profiles/${A}/overrides/follow`, {
    enabled: true,
    path: source,
  });
  assert.equal(enabled.follow.enabled, true);
  assert.equal(enabled.follow.path, source);
  assert.equal(enabled.follow.drifted, false);

  const listed = await application.dispatch('GET', `/profiles/${A}/overrides`, null);
  assert.equal(listed.follow.enabled, true);
  assert.equal(listed.binding.assetId, assetId);

  writeFileSync(source, V2);
  const drifted = await application.dispatch('GET', `/profiles/${A}/overrides`, null);
  assert.equal(drifted.follow.drifted, true);

  await application.dispatch('POST', `/profiles/${A}/overrides/follow`, { enabled: false });
  writeFileSync(source, V1);
  const frozen = await application.dispatch('GET', `/profiles/${A}/overrides`, null);
  assert.equal(frozen.follow.enabled, false);
  assert.equal(frozen.follow.drifted, false);

  // An unfollowed profile keeps using its bound copy even after an edit.
  writeFileSync(source, V2);
  const result = await refresh(root);
  assert.equal(result.outcome, 'applied');
  assert.equal(scriptSlot(stateOf(root).profiles[A].override), assetId);
  assert.equal(readdirSync(join(root, 'profiles', A, 'assets')).length > 0, true);
});
