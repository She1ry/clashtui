/**
 * Override preview must report a real core pre-check.
 *
 * `deps.validate` is optional on both the router and the refresh scheduler, so
 * production used to leave it unset: `override preview --run-script` returned
 * `validated: false` forever, even though `profile-overrides` requires the
 * preview to "generate and validate" the candidate. These tests pin the three
 * states apart — validator wired and passing, validator failing, and no
 * validator at all — plus the production assembly that must actually supply it.
 */

import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OverrideService,
  createApplicationRouter,
  readStateV2,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';
import { createProductionApplication } from '../dist/daemon/production.js';

const FIXTURE = fileURLToPath(new URL('../../../tests/fixtures/two-airports/', import.meta.url));
const SOURCE = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-12-01T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const INSTANCE = {
  schemaVersion: 2,
  instanceId: INSTANCE_ID,
  user: 'fixture',
  backend: 'systemd',
  services: { manager: 'clashtui-manager', core: 'clashtui-core' },
  endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  createdAt: NOW,
};

const SCRIPT = Buffer.from(
  [
    'const chunks = [];',
    'for await (const c of process.stdin) chunks.push(c);',
    'const r = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
    'const config = { ...r.config, "log-level": "warning" };',
    'process.stdout.write(JSON.stringify({ schemaVersion: 1, config }));',
    '',
  ].join('\n'),
);

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-preview-validation-${label}-`));
}

function profileRecord(override) {
  return {
    profileId: PROFILE,
    name: 'alpha',
    source: { kind: 'url', fingerprint: 'a'.repeat(64) },
    sourceRevision: 1,
    override,
    settings: {},
    selections: {},
    schedule: {
      enabled: false,
      intervalSeconds: null,
      nextDueAt: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      failureCount: 0,
    },
    metadata: {
      quota: null,
      fetchedAt: null,
      etag: null,
      lastModified: null,
      lastApplyAt: null,
    },
    saved: null,
    apply: { kind: 'saved' },
  };
}

function writeState(root, override) {
  mkdirSync(join(root, 'state'), { recursive: true });
  const state = {
    schemaVersion: 2,
    revision: 7,
    activeProfileId: null,
    activeGenerationId: null,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles: { [PROFILE]: profileRecord(override) },
  };
  const path = join(root, 'state', 'current.json');
  writeFileSync(path, serializeStateV2(state), { mode: 0o600 });
  return path;
}

function seed(root) {
  const sourceDir = join(root, 'profiles', PROFILE, 'sources', '1');
  mkdirSync(sourceDir, { recursive: true });
  writeFileSync(join(sourceDir, 'source.yaml'), SOURCE, { mode: 0o600 });
  writeFileSync(join(root, 'instance.json'), serializeInstance(INSTANCE));
  return writeState(root, { kind: 'none', assetId: null });
}

/** Import the script as a managed asset, then bind it without publishing. */
async function seedBoundScript(root) {
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const imported = await overrides.importAsset({
    profileId: PROFILE,
    kind: 'script',
    bytes: SCRIPT,
  });
  writeState(root, { kind: 'script', assetId: imported.assetId });
  return imported.assetId;
}

function router(root, options = {}) {
  return createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    ...options,
  });
}

function generationCount(root) {
  try {
    return readdirSync(join(root, 'generations')).length;
  } catch {
    return 0;
  }
}

test('a wired validator makes the preview report real core verification', async () => {
  const root = tempRoot('pass');
  const statePath = seed(root);
  await seedBoundScript(root);
  const before = readFileSync(statePath);
  const generationsBefore = generationCount(root);

  const checked = [];
  const application = router(root, {
    validate: (configPath) => {
      // The validator must receive an existing candidate file, otherwise
      // "validated: true" would only mean "a callback was called".
      assert.match(configPath, /config\.yaml$/);
      assert.equal(
        readFileSync(configPath, 'utf8').length > 0,
        true,
        'the candidate handed to the core check must exist and carry content',
      );
      checked.push(configPath);
    },
  });

  const preview = await application.dispatch(
    'POST',
    `/profiles/${PROFILE}/overrides/preview`,
    { runScript: true },
  );

  assert.equal(preview.runsScript, true);
  assert.equal(preview.scriptExecuted, true);
  assert.equal(preview.validated, true);
  assert.equal(preview.fullyValidated, true);
  assert.match(preview.note, /passed the core configuration check/);
  assert.equal(checked.length, 1, 'exactly one core pre-check per preview');
  assert.equal(preview.summary.rules > 0, true);

  // Still read-only: no state write, no generation, no binding change.
  assert.deepEqual(readFileSync(statePath), before);
  assert.equal(generationCount(root), generationsBefore);
  assert.equal(readStateV2(statePath).revision, 7);
});

test('a candidate the core rejects fails the preview instead of returning a summary', async () => {
  const root = tempRoot('reject');
  const statePath = seed(root);
  await seedBoundScript(root);
  const before = readFileSync(statePath);
  const generationsBefore = generationCount(root);

  const application = router(root, {
    validate: () => {
      throw new Error('mihomo -t rejected the candidate: invalid rule target');
    },
  });

  await assert.rejects(
    application.dispatch('POST', `/profiles/${PROFILE}/overrides/preview`, {
      runScript: true,
    }),
    /mihomo -t rejected the candidate: invalid rule target/,
  );

  // A failed preview leaves the business files byte-identical.
  assert.deepEqual(readFileSync(statePath), before);
  assert.equal(readStateV2(statePath).revision, 7);
  assert.equal(generationCount(root), generationsBefore);
});

test('without a validator the preview says so instead of implying a pass', async () => {
  const root = tempRoot('bare');
  seed(root);
  await seedBoundScript(root);

  const preview = await router(root).dispatch(
    'POST',
    `/profiles/${PROFILE}/overrides/preview`,
    { runScript: true },
  );

  assert.equal(preview.runsScript, true);
  assert.equal(preview.scriptExecuted, true);
  assert.equal(preview.validated, false, 'no callback means no verification');
  assert.equal(preview.fullyValidated, false);
  assert.match(preview.note, /no core configuration check was run/);
  assert.doesNotMatch(preview.note, /passed the core configuration check/);
});

test('skipping the script never claims a fully validated candidate', async () => {
  const root = tempRoot('skip');
  seed(root);
  await seedBoundScript(root);

  const preview = await router(root, {
    validate: () => {},
  }).dispatch('POST', `/profiles/${PROFILE}/overrides/preview`, { runScript: false });

  assert.equal(preview.scriptExecuted, false);
  assert.equal(preview.validated, true, 'the bound asset itself can be pre-checked');
  assert.equal(
    preview.fullyValidated,
    false,
    'a candidate whose script never ran is not fully validated',
  );
  assert.match(preview.note, /the script was NOT executed/);
});

test('the production assembly supplies the core validator it owns', async () => {
  // Regression: `validate` is optional on both the router and the scheduler, so
  // an unset dependency fails silently. The fake core proves the production
  // wiring really shells out to `<core> -t` rather than trusting a stub.
  const root = tempRoot('production');
  seed(root);
  await seedBoundScript(root);
  const marker = join(root, 'core-check-ran.txt');
  const binDir = join(root, 'bin', 'current');
  mkdirSync(binDir, { recursive: true });
  // The production controller reads its secret from the pointer, not from argv;
  // without it the candidate build fails before the check even runs.
  const runtimeDir = join(root, 'runtime');
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(
    join(runtimeDir, 'config.yaml'),
    'secret: fixture-controller-secret\nexternal-controller: 127.0.0.1:19090\n',
    { mode: 0o600 },
  );
  symlinkSync('config.yaml', join(runtimeDir, 'current'));
  const fakeCore = join(binDir, 'mihomo');
  writeFileSync(
    fakeCore,
    ['#!/bin/sh', `printf '%s\\n' "$@" >> ${JSON.stringify(marker)}`, 'exit 0', ''].join('\n'),
    { mode: 0o755 },
  );
  chmodSync(fakeCore, 0o755);

  const application = createProductionApplication(root, INSTANCE);
  try {
    assert.equal(
      typeof application.validate,
      'function',
      'the scheduler and the router would silently skip every core pre-check',
    );
    const preview = await application.dispatch(
      'POST',
      `/profiles/${PROFILE}/overrides/preview`,
      { runScript: true },
    );
    assert.equal(preview.validated, true);
    assert.equal(preview.fullyValidated, true);
    const invocation = readFileSync(marker, 'utf8');
    assert.match(invocation, /^-t$/m, 'the core check runs with -t');
    assert.match(invocation, /-f/m, 'the candidate path is passed explicitly');
  } finally {
    application.stop?.();
  }
});
