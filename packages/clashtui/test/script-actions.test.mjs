/**
 * Script use cases: preview, enable/replace/disable/restore (task 4.4).
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OverrideService,
  ScriptActions,
  serializeStateV2,
  readStateV2,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const SOURCE = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-11-29T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const B = 'prof_222222222222222222222222';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-scripts-${label}-`));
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

function seed(root, { active = false } = {}) {
  mkdirSync(join(root, 'state'), { recursive: true });
  for (const [id, name] of [[A, 'alpha'], [B, 'beta']]) {
    const dir = join(root, 'profiles', id, 'sources', '1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'source.yaml'), SOURCE, { mode: 0o600 });
  }
  const state = {
    schemaVersion: 2,
    revision: 1,
    activeProfileId: active ? A : null,
    activeGenerationId: null,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles: { [A]: record(A, 'alpha'), [B]: record(B, 'beta') },
  };
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(state), {
    mode: 0o600,
  });
  return state;
}

function op(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function fakeRuntime() {
  const calls = { reload: 0, check: 0 };
  return {
    calls,
    check: async () => {
      calls.check += 1;
    },
    reload: async () => {
      calls.reload += 1;
    },
    health: async () => ({ apiHealthy: true, switchConfirmed: true }),
    isCoreRunning: async () => true,
  };
}

function actions(root, userConfigPath = join(root, 'isolated-user-config', 'clashtui.yaml')) {
  const overrides = new OverrideService(root, {
    now: () => new Date(NOW),
    userConfigPath,
  });
  return {
    overrides,
    scripts: new ScriptActions(root, {
      controller: {
        endpoint: '127.0.0.1:19090',
        secret: 'fixture-controller-secret',
        mixedPort: 7890,
      },
      overrides,
      now: () => new Date(NOW),
    }),
  };
}

const EFFECT = Buffer.from(
  [
    'const chunks = [];',
    'for await (const c of process.stdin) chunks.push(c);',
    'const r = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
    'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: { ...r.config, "log-level": "warning" } }));',
    '',
  ].join('\n'),
);

function writeScript(tag) {
  const path = join(tmpdir(), `clashtui-script-${tag}-${process.pid}.mjs`);
  return path;
}

test('preview executes the script in staging and never touches business files', async () => {
  const root = tempRoot('preview');
  seed(root);
  const { scripts } = actions(root);
  const before = readFileSync(join(root, 'state', 'current.json'), 'utf8');
  const generationsBefore = existsSync(join(root, 'generations'))
    ? readdirSync(join(root, 'generations')).length
    : 0;
  const preview = await scripts.preview({
    profileId: A,
    draft: { bytes: EFFECT },
  });
  assert.equal(preview.runsScript, true);
  assert.equal(preview.scriptExecuted, true);
  assert.equal(preview.summary.rules, 1);
  assert.match(preview.note, /trusted script was executed/);
  assert.equal(preview.validated, false);
  assert.equal(preview.fullyValidated, false);
  assert.equal(readFileSync(join(root, 'state', 'current.json'), 'utf8'), before);
  assert.equal(
    existsSync(join(root, 'generations'))
      ? readdirSync(join(root, 'generations')).length
      : 0,
    generationsBefore,
  );
  const staging = preview.stagingDirectory;
  assert.equal(existsSync(staging), true);
  preview.cleanup();
  assert.equal(existsSync(staging), false);
});

test('preview can skip execution and says the candidate is unverified', async () => {
  const root = tempRoot('preview-skip');
  seed(root);
  const { overrides, scripts } = actions(root);
  const imported = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: EFFECT,
  });
  await overrides.bind({
    profileId: A,
    kind: 'script',
    assetId: imported.assetId,
    expectedRevision: 1,
    operationId: op(1),
  });
  const preview = await scripts.preview({ profileId: A, runScript: false });
  assert.equal(preview.runsScript, true);
  assert.equal(preview.scriptExecuted, false);
  assert.equal(preview.fullyValidated, false);
  assert.match(preview.note, /NOT executed/);
  preview.cleanup();
});

test('invalid script output and timeouts fail without business writes', async () => {
  const root = tempRoot('preview-fail');
  seed(root);
  const { scripts } = actions(root);
  const before = readFileSync(join(root, 'state', 'current.json'), 'utf8');
  await assert.rejects(
    scripts.preview({
      profileId: A,
      draft: {
        bytes: Buffer.from(
          'const c=[];for await(const x of process.stdin)c.push(x);process.stdout.write("not json");',
        ),
      },
    }),
    /script override failed|script stdout/,
  );
  const marker = writeScript('marker');
  await assert.rejects(
    scripts.preview({
      profileId: A,
      draft: {
        bytes: Buffer.from(
          `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, 'ran');\nsetTimeout(() => {}, 5000);\n`,
        ),
      },
      scriptTimeoutMs: 100,
    }),
    /timed out/,
  );
  assert.equal(existsSync(marker), true, 'the script ran once');
  assert.equal(readFileSync(join(root, 'state', 'current.json'), 'utf8'), before);
});

test('enabling a script on the active profile publishes it transactionally', async () => {
  const root = tempRoot('active');
  seed(root, { active: true });
  const { overrides, scripts } = actions(root);
  const runtime = fakeRuntime();
  const imported = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: EFFECT,
  });
  const result = await scripts.applyBinding({
    profileId: A,
    binding: { kind: 'script', assetId: imported.assetId },
    expectedRevision: 1,
    operationId: op(2),
    runtime,
    expectedPointer: null,
  });
  assert.equal(result.publication.outcome, 'applied_confirmed');
  assert.equal(runtime.calls.reload, 1);
  assert.deepEqual(result.state.profiles[A].override, {
    kind: 'script',
    assetId: imported.assetId,
  });
  assert.equal(result.state.profiles[A].apply.kind, 'applied');
  const config = readFileSync(
    join(root, 'generations', result.generationId, 'config.yaml'),
    'utf8',
  );
  assert.match(config, /log-level: warning/);

  // Failure keeps the old binding, revision and pointer.
  const revision = result.state.revision;
  const pointerBefore = readFileSync(join(root, 'runtime', 'current'), 'utf8');
  await assert.rejects(
    scripts.applyBinding({
      profileId: A,
      binding: {
        kind: 'script',
        assetId: (await overrides.importAsset({
          profileId: A,
          kind: 'script',
          bytes: Buffer.from('process.stdout.write("bad");'),
        })).assetId,
      },
      expectedRevision: revision,
      operationId: op(3),
      runtime,
      expectedPointer: `../generations/${result.generationId}/config.yaml`,
    }),
    /script override failed|schemaVersion|JSON/,
  );
  assert.equal(readStateV2(join(root, 'state', 'current.json')).revision, revision);
  assert.deepEqual(
    readStateV2(join(root, 'state', 'current.json')).profiles[A].override,
    { kind: 'script', assetId: imported.assetId },
  );
  assert.equal(readFileSync(join(root, 'runtime', 'current'), 'utf8'), pointerBefore);
});

test('automatic sibling script edits apply, fail closed and defer restart-required candidates', async () => {
  const root = tempRoot('automatic-conventional');
  seed(root, { active: true });
  const configDir = join(root, 'user-config');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const userConfigPath = join(configDir, 'clashtui.yaml');
  writeFileSync(userConfigPath, 'schemaVersion: 1\n', { mode: 0o600 });
  const scriptPath = join(configDir, `${A}.js`);
  writeFileSync(scriptPath, EFFECT, { mode: 0o600 });
  const { scripts } = actions(root, userConfigPath);
  const runtime = fakeRuntime();
  let state = readStateV2(join(root, 'state', 'current.json'));

  const initial = await scripts.applyBinding({
    profileId: A,
    binding: state.profiles[A].override,
    expectedRevision: state.revision,
    operationId: op(8),
    runtime,
    mode: 'automatic',
    expectedPointer: null,
  });
  assert.equal(initial.publication.outcome, 'applied_confirmed');
  assert.equal(initial.state.profiles[A].override.kind, 'none');
  assert.match(readFileSync(join(root, 'generations', initial.generationId, 'config.yaml'), 'utf8'), /log-level: warning/);

  const pointerBeforeInvalidEdit = readlinkSync(join(root, 'runtime', 'current'));
  state = readStateV2(join(root, 'state', 'current.json'));
  writeFileSync(scriptPath, 'process.stdout.write("not json");\n', { mode: 0o600 });
  await assert.rejects(
    scripts.applyBinding({
      profileId: A,
      binding: state.profiles[A].override,
      expectedRevision: state.revision,
      operationId: op(9),
      runtime,
      mode: 'automatic',
      expectedPointer: pointerBeforeInvalidEdit,
    }),
    /script override failed|schemaVersion|JSON/,
  );
  assert.equal(readStateV2(join(root, 'state', 'current.json')).activeGenerationId, initial.generationId);
  assert.equal(readlinkSync(join(root, 'runtime', 'current')), pointerBeforeInvalidEdit);

  const changed = Buffer.from(
    [
      'const chunks = [];',
      'for await (const c of process.stdin) chunks.push(c);',
      'const r = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: { ...r.config, "log-level": "debug" } }));',
      '',
    ].join('\n'),
  );
  writeFileSync(scriptPath, changed, { mode: 0o600 });
  state = readStateV2(join(root, 'state', 'current.json'));
  const applied = await scripts.applyBinding({
    profileId: A,
    binding: state.profiles[A].override,
    expectedRevision: state.revision,
    operationId: op(10),
    runtime,
    mode: 'automatic',
    expectedPointer: readlinkSync(join(root, 'runtime', 'current')),
  });
  assert.equal(applied.publication.outcome, 'applied_confirmed');
  assert.match(readFileSync(join(root, 'generations', applied.generationId, 'config.yaml'), 'utf8'), /log-level: debug/);

  const restartScript = Buffer.from(
    [
      'const chunks = [];',
      'for await (const c of process.stdin) chunks.push(c);',
      'const r = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: { ...r.config, tun: { enable: true } } }));',
      '',
    ].join('\n'),
  );
  writeFileSync(scriptPath, restartScript, { mode: 0o600 });
  state = readStateV2(join(root, 'state', 'current.json'));
  const pointerBeforeRestart = readlinkSync(join(root, 'runtime', 'current'));
  const reloadsBeforeRestart = runtime.calls.reload;
  const pending = await scripts.applyBinding({
    profileId: A,
    binding: state.profiles[A].override,
    expectedRevision: state.revision,
    operationId: op(11),
    runtime,
    mode: 'automatic',
    expectedPointer: pointerBeforeRestart,
  });
  assert.equal(pending.publication.outcome, 'pending_restart');
  assert.equal(pending.state.activeGenerationId, applied.generationId);
  assert.equal(readlinkSync(join(root, 'runtime', 'current')), pointerBeforeRestart);
  assert.equal(runtime.calls.reload, reloadsBeforeRestart);

  unlinkSync(scriptPath);
  state = readStateV2(join(root, 'state', 'current.json'));
  const removed = await scripts.applyBinding({
    profileId: A,
    binding: state.profiles[A].override,
    expectedRevision: state.revision,
    operationId: op(12),
    runtime,
    mode: 'automatic',
    expectedPointer: pointerBeforeRestart,
  });
  assert.equal(removed.publication.outcome, 'applied_confirmed');
  assert.equal(removed.publication.state.activeGenerationId, removed.generationId);
  assert.equal(removed.publication.state.profiles[A].override.kind, 'none');
  assert.equal(removed.publication.state.profiles[A].saved.generationId, removed.generationId);
  assert.equal(
    JSON.parse(readFileSync(join(root, 'generations', removed.generationId, 'manifest.json'), 'utf8')).assets.script,
    null,
    'removal rebuilds without the conventional script',
  );
});

test('inactive profiles save bindings without reloading the active proxy', async () => {
  const root = tempRoot('inactive');
  seed(root, { active: true });
  const { overrides, scripts } = actions(root);
  const runtime = fakeRuntime();
  const imported = await overrides.importAsset({
    profileId: B,
    kind: 'script',
    bytes: EFFECT,
  });
  const applied = await scripts.applyBinding({
    profileId: B,
    binding: { kind: 'script', assetId: imported.assetId },
    expectedRevision: 1,
    operationId: op(4),
  });
  assert.equal(applied.publication, null);
  assert.equal(applied.saved.state.profiles[B].override.kind, 'script');
  assert.equal(applied.saved.state.activeProfileId, A);
  assert.equal(existsSync(join(root, 'runtime', 'current')), false);
  assert.equal(runtime.calls.reload, 0);

  const disabled = await scripts.disableScript({
    profileId: B,
    expectedRevision: applied.saved.state.revision,
    operationId: op(5),
  });
  assert.deepEqual(disabled.state.profiles[B].override, {
    kind: 'none',
    assetId: null,
  });
  assert.equal(
    existsSync(join(root, 'profiles', B, 'assets', 'scripts', imported.assetId)),
    true,
    'disabling keeps the managed asset',
  );
  const restored = await scripts.restoreScript({
    profileId: B,
    assetId: imported.assetId,
    expectedRevision: disabled.state.revision,
    operationId: op(6),
  });
  assert.deepEqual(restored.state.profiles[B].override, {
    kind: 'script',
    assetId: imported.assetId,
  });
});

test('preview re-imports a bound script into staging instead of pointing at the live file', async () => {
  // Regression: the staging instance refused a bound script whose entry lived in
  // the business instance ("script bundle entry must be inside the profile
  // managed assets directory"), so previewing an already-bound script failed.
  const root = tempRoot('preview-bound');
  seed(root);
  const { overrides, scripts } = actions(root);
  const imported = await overrides.importAsset({
    profileId: A,
    kind: 'script',
    bytes: EFFECT,
  });
  assert.match(imported.assetId, /^[0-9a-f]{64}$/);
  await scripts.applyBinding({
    profileId: A,
    binding: { kind: 'script', assetId: imported.assetId },
    expectedRevision: 1,
    operationId: op(7),
    runtime: fakeRuntime(),
    expectedPointer: null,
  });

  const preview = await scripts.preview({ profileId: A });
  assert.equal(preview.runsScript, true);
  assert.equal(preview.scriptExecuted, true);
  assert.equal(preview.summary.rules, 1);
  preview.cleanup();
});
