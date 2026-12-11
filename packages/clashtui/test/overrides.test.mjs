/**
 * Managed override assets and independent bindings (implementation task 4.3).
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OverrideService,
  buildGeneration,
  readStateV2,
  serializeStateV2,
  sha256Hex,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const SOURCE_ALPHA = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-11-29T12:00:00.000Z';
const PROFILE_A = 'prof_111111111111111111111111';
const PROFILE_B = 'prof_222222222222222222222222';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-overrides-${label}-`));
}

function profileRecord(profileId, name) {
  return {
    profileId,
    name,
    source: { kind: 'url', fingerprint: 'b'.repeat(64) },
    sourceRevision: 1,
    override: { kind: 'none', assetId: null },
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
    saved: null,
    apply: { kind: 'saved' },
  };
}

function seed(root, profiles = null) {
  mkdirSync(join(root, 'state'), { recursive: true });
  const state = {
    schemaVersion: 2,
    revision: 1,
    activeProfileId: null,
    activeGenerationId: null,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles: profiles ?? {
      [PROFILE_A]: profileRecord(PROFILE_A, 'alpha'),
      [PROFILE_B]: profileRecord(PROFILE_B, 'beta'),
    },
  };
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(state), {
    mode: 0o600,
  });
  return state;
}

function operationId(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function service(root, userConfigPath = join(root, 'isolated-user-config', 'clashtui.yaml')) {
  return new OverrideService(root, { now: () => new Date(NOW), userConfigPath });
}

test('plain and mixin assets are copied, validated and content-addressed', async () => {
  const root = tempRoot('basic');
  seed(root);
  const overrides = service(root);
  const plain = Buffer.from('dns:\n  enable: true\n');
  const plainAsset = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'plain',
    bytes: plain,
  });
  assert.equal(plainAsset.assetId, sha256Hex(plain));
  assert.equal(plainAsset.entryPath, null);
  assert.equal(
    readFileSync(
      join(root, 'profiles', PROFILE_A, 'assets', `${plainAsset.assetId}.yaml`),
      'utf8',
    ),
    plain.toString('utf8'),
  );
  assert.equal(
    statSync(
      join(root, 'profiles', PROFILE_A, 'assets', `${plainAsset.assetId}.yaml`),
    ).mode & 0o777,
    0o600,
  );

  const mixin = Buffer.from('append-rules:\n  - MATCH,DIRECT\n');
  const mixinAsset = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'mixin',
    bytes: mixin,
  });
  assert.equal(mixinAsset.record.kind, 'mixin');

  await assert.rejects(
    overrides.importAsset({
      profileId: PROFILE_A,
      kind: 'mixin',
      bytes: Buffer.from('unknown-key: true\n'),
    }),
    (error) => error.code === 'invalid_asset' && /not supported/.test(error.message),
  );
  await assert.rejects(
    overrides.importAsset({
      profileId: PROFILE_A,
      kind: 'plain',
      bytes: Buffer.from('external-controller: 0.0.0.0:9090\n'),
    }),
    (error) => error.code === 'invalid_asset' && /instance-managed/.test(error.message),
  );
  await assert.rejects(
    overrides.importAsset({
      profileId: PROFILE_A,
      kind: 'plain',
      bytes: Buffer.from('- not\n- a mapping\n'),
    }),
    (error) => error.code === 'invalid_asset',
  );
});

test('a script bundle preserves relative dependencies and refuses gaps', async () => {
  const root = tempRoot('script');
  seed(root);
  const overrides = service(root);
  const entry = Buffer.from(
    [
      "import { apply } from './helper.mjs';",
      'const chunks = [];',
      'for await (const chunk of process.stdin) chunks.push(chunk);',
      'const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: apply(request.config) }));',
      '',
    ].join('\n'),
  );
  const helper = Buffer.from(
    'export function apply(config) { return { ...config, "log-level": "warning" }; }\n',
  );
  const bundle = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'script',
    bytes: entry,
    entryName: 'entry.mjs',
    resources: [{ path: 'helper.mjs', bytes: helper }],
  });
  assert.equal(bundle.assetId.length, 64);
  assert.notEqual(bundle.assetId, sha256Hex(entry));
  assert.ok(bundle.entryPath.endsWith('/entry.mjs'));
  const stored = overrides.readAsset(PROFILE_A, bundle.assetId);
  assert.equal(
    readFileSync(join(stored.entryPath, '..', 'helper.mjs'), 'utf8'),
    helper.toString('utf8'),
  );
  assert.equal(stored.record.files.length, 2);

  await assert.rejects(
    overrides.importAsset({
      profileId: PROFILE_A,
      kind: 'script',
      bytes: Buffer.from("import x from './missing.mjs';\n"),
    }),
    (error) =>
      error.code === 'missing_dependency' && /missing\.mjs/.test(error.message),
  );
  await assert.rejects(
    overrides.importAsset({
      profileId: PROFILE_A,
      kind: 'script',
      bytes: entry,
      resources: [{ path: '../escape.mjs', bytes: helper }],
    }),
    (error) => error.code === 'invalid_asset',
  );
});

test('editing the original script file does not change the imported version', async () => {
  const root = tempRoot('immutable');
  seed(root);
  const overrides = service(root);
  const original = join(root, 'original.mjs');
  writeFileSync(original, 'const a = 1;\n');
  const imported = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'script',
    bytes: readFileSync(original),
  });
  writeFileSync(original, 'const a = 2;\n');
  const stored = overrides.readAsset(PROFILE_A, imported.assetId);
  assert.equal(readFileSync(stored.entryPath, 'utf8'), 'const a = 1;\n');
});

test('identical content is stored per profile with independent bindings', async () => {
  const root = tempRoot('independent');
  seed(root);
  const overrides = service(root);
  const script = Buffer.from('process.stdout.write("{}");\n');
  const a = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'script',
    bytes: script,
  });
  const b = await overrides.importAsset({
    profileId: PROFILE_B,
    kind: 'script',
    bytes: script,
  });
  assert.equal(a.assetId, b.assetId, 'same content has the same digest');
  assert.notEqual(a.entryPath, b.entryPath, 'but each profile has its own managed copy');

  const bound = await overrides.bind({
    profileId: PROFILE_A,
    kind: 'script',
    assetId: a.assetId,
    expectedRevision: 1,
    operationId: operationId(1),
  });
  assert.deepEqual(bound.state.profiles[PROFILE_A].override, {
    kind: 'script',
    assetId: a.assetId,
  });
  assert.deepEqual(bound.state.profiles[PROFILE_B].override, {
    kind: 'none',
    assetId: null,
  });

  await assert.rejects(
    overrides.bind({
      profileId: PROFILE_B,
      kind: 'mixin',
      assetId: b.assetId,
      expectedRevision: bound.state.revision,
      operationId: operationId(2),
    }),
    (error) => error.code === 'asset_kind_mismatch',
  );
  await assert.rejects(
    overrides.bind({
      profileId: PROFILE_B,
      kind: 'plain',
      assetId: 'f'.repeat(64),
      expectedRevision: bound.state.revision,
      operationId: operationId(3),
    }),
    (error) => error.code === 'asset_not_found',
  );

  const cleared = await overrides.bind({
    profileId: PROFILE_A,
    kind: 'none',
    assetId: null,
    expectedRevision: bound.state.revision,
    operationId: operationId(4),
  });
  assert.deepEqual(cleared.state.profiles[PROFILE_A].override, {
    kind: 'none',
    assetId: null,
  });
  assert.equal(
    existsSync(join(root, 'profiles', PROFILE_A, 'assets', 'scripts', a.assetId)),
    true,
    'disabling keeps the asset available for re-binding',
  );
});

test('script and mixin bindings coexist and keep both generator inputs', async () => {
  const root = tempRoot('combined');
  seed(root);
  const overrides = service(root);
  const script = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'script',
    bytes: Buffer.from('process.stdout.write("{}");\n'),
  });
  const mixin = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'mixin',
    bytes: Buffer.from('append-rules:\n  - MATCH,DIRECT\n'),
  });
  const boundScript = await overrides.bind({
    profileId: PROFILE_A,
    kind: 'script',
    assetId: script.assetId,
    expectedRevision: 1,
    operationId: operationId(1),
  });
  const boundMixin = await overrides.bind({
    profileId: PROFILE_A,
    kind: 'mixin',
    assetId: mixin.assetId,
    expectedRevision: boundScript.state.revision,
    operationId: operationId(2),
  });
  const binding = boundMixin.state.profiles[PROFILE_A].override;
  assert.equal(binding.kind, 'script');
  assert.equal(binding.assetId, script.assetId);
  assert.equal(binding.mixinAssetId, mixin.assetId);
  const inputs = overrides.bindingInputs(PROFILE_A, binding);
  assert.ok(inputs.script !== null, 'the script remains bound');
  assert.ok(inputs.mixin !== null, 'the mixin remains bound independently');
  assert.equal(inputs.plain, null);

  const rebound = await overrides.bind({
    profileId: PROFILE_A,
    kind: 'script',
    assetId: script.assetId,
    expectedRevision: boundMixin.state.revision,
    operationId: operationId(3),
  });
  assert.equal(rebound.state.profiles[PROFILE_A].override.mixinAssetId, mixin.assetId);
});

test('conventional scripts bind by stable profile ID and leave other slots and profiles intact', async () => {
  const root = tempRoot('conventional');
  seed(root);
  const configDir = join(root, 'user-config');
  mkdirSync(configDir, { mode: 0o700 });
  const userConfigPath = join(configDir, 'clashtui.yaml');
  writeFileSync(userConfigPath, 'schemaVersion: 1\n', { mode: 0o600 });
  const overrides = service(root, userConfigPath);

  const managedA = Buffer.from('process.stdout.write("managed A");\n');
  const managedB = Buffer.from('process.stdout.write("managed B");\n');
  const plainA = Buffer.from('dns:\n  enable: true\n');
  const mixinA = Buffer.from('append-rules:\n  - MATCH,DIRECT\n');
  const conventionalA = Buffer.from('process.stdout.write("conventional A");\n');
  const assetA = await overrides.importAsset({ profileId: PROFILE_A, kind: 'script', bytes: managedA });
  const assetB = await overrides.importAsset({ profileId: PROFILE_B, kind: 'script', bytes: managedB });
  const plain = await overrides.importAsset({ profileId: PROFILE_A, kind: 'plain', bytes: plainA });
  const mixin = await overrides.importAsset({ profileId: PROFILE_A, kind: 'mixin', bytes: mixinA });
  let state = (await overrides.bind({
    profileId: PROFILE_A,
    kind: 'script',
    assetId: assetA.assetId,
    expectedRevision: 1,
    operationId: operationId(1),
  })).state;
  state = (await overrides.bind({
    profileId: PROFILE_A,
    kind: 'plain',
    assetId: plain.assetId,
    expectedRevision: state.revision,
    operationId: operationId(2),
  })).state;
  state = (await overrides.bind({
    profileId: PROFILE_A,
    kind: 'mixin',
    assetId: mixin.assetId,
    expectedRevision: state.revision,
    operationId: operationId(3),
  })).state;
  state = (await overrides.bind({
    profileId: PROFILE_B,
    kind: 'script',
    assetId: assetB.assetId,
    expectedRevision: state.revision,
    operationId: operationId(4),
  })).state;

  writeFileSync(join(configDir, `${PROFILE_A}.js`), conventionalA, { mode: 0o600 });
  const inputsA = overrides.bindingInputs(PROFILE_A, state.profiles[PROFILE_A].override);
  assert.equal(inputsA.script.bytes.toString('utf8'), conventionalA.toString('utf8'));
  assert.equal(inputsA.plain.bytes.toString('utf8'), plainA.toString('utf8'));
  assert.equal(inputsA.mixin.bytes.toString('utf8'), mixinA.toString('utf8'));
  assert.deepEqual(overrides.conventionalScriptStatus(PROFILE_A), {
    enabled: true,
    file: `${PROFILE_A}.js`,
    readable: true,
  });

  const inputsB = overrides.bindingInputs(PROFILE_B, state.profiles[PROFILE_B].override);
  assert.equal(inputsB.script.bytes.toString('utf8'), managedB.toString('utf8'));
  assert.deepEqual(overrides.conventionalScriptStatus(PROFILE_B), {
    enabled: false,
    file: `${PROFILE_B}.js`,
    readable: true,
  });

  const unsafeBPath = join(configDir, `${PROFILE_B}.js`);
  writeFileSync(unsafeBPath, 'process.stdout.write("unsafe");\n', { mode: 0o644 });
  assert.throws(
    () => overrides.bindingInputs(PROFILE_B, state.profiles[PROFILE_B].override),
    (error) => error.code === 'source_unreadable',
  );
  assert.deepEqual(overrides.conventionalScriptStatus(PROFILE_B), {
    enabled: true,
    file: `${PROFILE_B}.js`,
    readable: false,
  });

  const renamed = {
    ...state,
    revision: state.revision + 1,
    profiles: {
      ...state.profiles,
      [PROFILE_A]: { ...state.profiles[PROFILE_A], name: 'renamed alpha' },
    },
  };
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(renamed), { mode: 0o600 });
  const renamedState = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(renamedState.profiles[PROFILE_A].name, 'renamed alpha');
  const renamedInputs = overrides.bindingInputs(
    renamedState.profiles[PROFILE_A].profileId,
    renamedState.profiles[PROFILE_A].override,
  );
  assert.equal(renamedInputs.script.bytes.toString('utf8'), conventionalA.toString('utf8'));
});

test('a bundle binding runs with its relative dependency in a generation', async () => {
  const root = tempRoot('generation');
  seed(root);
  const overrides = service(root);
  const entry = Buffer.from(
    [
      "import { apply } from './helper.mjs';",
      'const chunks = [];',
      'for await (const chunk of process.stdin) chunks.push(chunk);',
      'const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: apply(request.config) }));',
      '',
    ].join('\n'),
  );
  const helper = Buffer.from(
    'export function apply(config) { return { ...config, "log-level": "warning" }; }\n',
  );
  const bundle = await overrides.importAsset({
    profileId: PROFILE_A,
    kind: 'script',
    bytes: entry,
    resources: [{ path: 'helper.mjs', bytes: helper }],
  });
  const inputs = overrides.bindingInputs(PROFILE_A, {
    kind: 'script',
    assetId: bundle.assetId,
  });
  assert.ok(inputs.script !== null);
  const generation = await buildGeneration({
    instanceRoot: root,
    controller: {
      endpoint: '127.0.0.1:19090',
      secret: 'fixture-controller-secret',
      mixedPort: 7890,
    },
    profileId: PROFILE_A,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText: SOURCE_ALPHA,
    plain: inputs.plain,
    script: inputs.script,
    mixin: inputs.mixin,
    settings: {},
    generationId: 'gen_111111111111111111111111',
    now: NOW,
  });
  const parsed = JSON.parse(JSON.stringify(generation.candidate));
  assert.equal(parsed['log-level'], 'warning');
  assert.equal(generation.manifest.assets.script, bundle.assetId);
  assert.equal(
    readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE_A].override.kind,
    'none',
    'preparing a generation does not bind it',
  );
});
