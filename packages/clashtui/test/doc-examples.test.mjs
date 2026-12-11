/**
 * The v2 examples in docs/EXTENSION-HOOKS.md stay runnable (task 4.6).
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
  buildGeneration,
  readStateV2,
  serializeStateV2,
} from '../dist/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DOC = readFileSync(join(ROOT, 'docs/EXTENSION-HOOKS.md'), 'utf8');
const FIXTURE = join(ROOT, 'tests/fixtures/two-airports/');
const SOURCE = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-11-29T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const CONTROLLER = {
  endpoint: '127.0.0.1:19090',
  secret: 'fixture-controller-secret',
  mixedPort: 7890,
};

function example(name) {
  const match = DOC.match(
    new RegExp(
      `<!-- doc-example:${name} -->\\n\\x60\\x60\\x60[^\\n]*\\n([\\s\\S]*?)\\n\\x60\\x60\\x60\\n<!-- /doc-example:${name} -->`,
    ),
  );
  assert.ok(match, `missing doc example ${name}`);
  return match[1];
}

function seed() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-doc-examples-'));
  mkdirSync(join(root, 'state'), { recursive: true });
  const dir = join(root, 'profiles', A, 'sources', '1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'source.yaml'), SOURCE, { mode: 0o600 });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: A,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: {
        [A]: {
          profileId: A,
          name: 'alpha',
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
        },
      },
    }),
    { mode: 0o600 },
  );
  return root;
}

function op(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

async function build(root, plain, mixin, script) {
  const state = readStateV2(join(root, 'state', 'current.json'));
  return buildGeneration({
    instanceRoot: root,
    controller: CONTROLLER,
    profileId: A,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText: SOURCE,
    plain,
    script,
    mixin,
    settings: state.profiles[A].settings,
    now: NOW,
  });
}

test('documented plain, mixin and script examples import and compose', async () => {
  const root = seed();
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const plain = Buffer.from(example('plain'));
  const mixin = Buffer.from(example('mixin'));
  const script = Buffer.from(example('script'));
  const plainAsset = await overrides.importAsset({
    profileId: A,
    kind: 'plain',
    bytes: plain,
  });
  const mixinAsset = await overrides.importAsset({
    profileId: A,
    kind: 'mixin',
    bytes: mixin,
  });
  const first = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: script,
  });
  await overrides.bind({
    profileId: A,
    kind: 'script',
    assetId: first.assetId,
    expectedRevision: 1,
    operationId: op(1),
  });
  const generated = await build(
    root,
    { bytes: plain, digest: plainAsset.assetId },
    { bytes: mixin, digest: mixinAsset.assetId },
    {
      bytes: script,
      digest: first.assetId,
      entryPath: overrides.readAsset(A, first.assetId).entryPath,
    },
  );
  assert.equal(generated.candidate.mode, 'global');
  assert.equal(generated.candidate.dns.enable, true);
  assert.equal(generated.candidate['log-level'], 'warning');
  const rules = generated.candidate.rules;
  assert.deepEqual(rules[0], 'DOMAIN-SUFFIX,example.invalid,DIRECT');
  assert.equal(rules[rules.length - 1], 'DOMAIN-SUFFIX,script.invalid,DIRECT');
});

test('documented script can be switched to a new version and restored', async () => {
  const root = seed();
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const scripts = new ScriptActions(root, {
    controller: CONTROLLER,
    overrides,
    now: () => new Date(NOW),
  });
  const v1 = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: Buffer.from(example('script')),
  });
  const v2 = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: Buffer.from(
      example('script').replace('script.invalid', 'script-v2.invalid'),
    ),
  });
  await overrides.bind({
    profileId: A,
    kind: 'script',
    assetId: v1.assetId,
    expectedRevision: 1,
    operationId: op(1),
  });
  const switched = await scripts.applyBinding({
    profileId: A,
    binding: { kind: 'script', assetId: v2.assetId },
    expectedRevision: 2,
    operationId: op(2),
    expectedPointer: null,
    runtime: {
      check: async () => {},
      reload: async () => {},
      health: async () => ({ apiHealthy: true, switchConfirmed: true }),
      isCoreRunning: async () => false,
    },
  });
  assert.equal(
    switched.state.profiles[A].override.assetId,
    v2.assetId,
    'the new version is bound atomically',
  );
  const v2Config = readFileSync(
    join(root, 'generations', switched.generationId, 'config.yaml'),
    'utf8',
  );
  assert.match(v2Config, /script-v2\.invalid/);
  assert.doesNotMatch(v2Config, /DOMAIN-SUFFIX,script\.invalid/);

  const restored = await scripts.restoreScript({
    profileId: A,
    assetId: v1.assetId,
    expectedRevision: switched.state.revision,
    operationId: op(3),
    expectedPointer: `../generations/${switched.generationId}/config.yaml`,
    runtime: {
      check: async () => {},
      reload: async () => {},
      health: async () => ({ apiHealthy: true, switchConfirmed: true }),
      isCoreRunning: async () => false,
    },
  });
  assert.equal(restored.state.profiles[A].override.assetId, v1.assetId);
  const v1Config = readFileSync(
    join(root, 'generations', restored.generationId, 'config.yaml'),
    'utf8',
  );
  assert.match(v1Config, /DOMAIN-SUFFIX,script\.invalid/);
});
