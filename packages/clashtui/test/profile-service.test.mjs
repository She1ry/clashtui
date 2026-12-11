/**
 * Full-profile source management (implementation task 4.2).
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
  ProfileService,
  loadPreparedGeneration,
  readManagedPointer,
  readStateV2,
  serializeStateV2,
  sourceFingerprint,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const SOURCE_ALPHA = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const SOURCE_BETA = readFileSync(join(FIXTURE, 'sources/beta.yaml'), 'utf8');
const NOW = '2026-11-29T12:00:00.000Z';
const CONTROLLER_SECRET = 'fixture-controller-secret';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-profiles-${label}-`));
}

function seedState(root, revision = 1, profiles = {}, activeProfileId = null) {
  mkdirSync(join(root, 'state'), { recursive: true });
  const state = {
    schemaVersion: 2,
    revision,
    activeProfileId,
    activeGenerationId: null,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles,
  };
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(state), {
    mode: 0o600,
  });
  return state;
}

function stateOf(root) {
  return readStateV2(join(root, 'state', 'current.json'));
}

function operationId(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function isolatedUserConfigPath(root) {
  return join(root, 'isolated-user-config', 'clashtui.yaml');
}

function fetched(text = SOURCE_ALPHA, overrides = {}) {
  return {
    text,
    kind: 'url',
    location: 'https://alpha.example.invalid/sub?token=SUPER-SECRET',
    fetchedAt: NOW,
    etag: '"etag-1"',
    lastModified: 'Sat, 29 Nov 2026 12:00:00 GMT',
    statusCode: 200,
    contentType: 'text/yaml',
    quota: {
      usedBytes: 30,
      totalBytes: 1000,
      expiresAt: new Date(1767225600 * 1000).toISOString(),
    },
    ...overrides,
  };
}

function service(root, fetchUrl, extra = {}) {
  return new ProfileService(root, {
    controller: {
      endpoint: '127.0.0.1:19090',
      secret: CONTROLLER_SECRET,
      mixedPort: 7890,
    },
    fetchUrl,
    now: () => new Date(NOW),
    userConfigPath: isolatedUserConfigPath(root),
    ...extra,
  });
}

function fakeRuntime() {
  const calls = { check: 0, reload: 0 };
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

const PROFILE_ID = 'prof_111111111111111111111111';
const PROFILE_ID_2 = 'prof_222222222222222222222222';
const GENERATION_ID = 'gen_111111111111111111111111';

test('a URL import registers a profile with private source and a generation', async () => {
  const root = tempRoot('import-url');
  seedState(root);
  let fetches = 0;
  const profiles = service(root, async () => {
    fetches += 1;
    return fetched();
  });

  const imported = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub?token=SUPER-SECRET' },
    expectedRevision: 1,
    operationId: operationId(1),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });
  assert.equal(fetches, 1);
  assert.equal(imported.profileId, PROFILE_ID);
  assert.equal(imported.state.revision, 2);
  const record = imported.state.profiles[PROFILE_ID];
  assert.ok(record !== undefined);
  assert.equal(record.name, 'alpha');
  assert.equal(record.sourceRevision, 1);
  assert.equal(
    record.source.fingerprint,
    sourceFingerprint('https://alpha.example.invalid/sub?token=SUPER-SECRET'),
  );
  assert.equal(record.schedule.enabled, true);
  assert.equal(record.schedule.intervalSeconds, 21600);
  assert.deepEqual(record.saved, { generationId: GENERATION_ID, revision: 2 });
  assert.deepEqual(record.apply, { kind: 'saved' });
  assert.deepEqual(record.metadata.quota, {
    usedBytes: 30,
    totalBytes: 1000,
    expiresAt: new Date(1767225600 * 1000).toISOString(),
  });
  assert.equal(record.metadata.etag, '"etag-1"');

  const sourceDir = join(root, 'profiles', PROFILE_ID, 'sources', '1');
  assert.equal(
    readFileSync(join(sourceDir, 'source.yaml'), 'utf8'),
    SOURCE_ALPHA,
  );
  const sourceRecord = JSON.parse(
    readFileSync(join(sourceDir, 'source.json'), 'utf8'),
  );
  assert.equal(
    sourceRecord.location,
    'https://alpha.example.invalid/sub?token=SUPER-SECRET',
  );
  assert.equal(statSync(join(sourceDir, 'source.yaml')).mode & 0o777, 0o600);
  assert.equal(statSync(join(sourceDir, 'source.json')).mode & 0o777, 0o600);
  assert.equal(
    statSync(join(root, 'generations', GENERATION_ID, 'manifest.json')).mode & 0o777,
    0o600,
  );

  const stateText = readFileSync(join(root, 'state', 'current.json'), 'utf8');
  assert.ok(!stateText.includes('SUPER-SECRET'));
  assert.ok(!stateText.includes(CONTROLLER_SECRET));

  // The saved generation is complete and can be re-attached without a fetch.
  const generation = loadPreparedGeneration(root, GENERATION_ID);
  assert.equal(generation.manifest.profileId, PROFILE_ID);
});

test('a conventional sibling script applies automatically when a profile is imported', async () => {
  const root = tempRoot('import-conventional-script');
  seedState(root);
  const configDir = join(root, 'user-config');
  mkdirSync(configDir, { mode: 0o700 });
  const userConfigPath = join(configDir, 'clashtui.yaml');
  writeFileSync(userConfigPath, 'schemaVersion: 1\n', { mode: 0o600 });
  const script = [
    'const chunks = [];',
    'for await (const chunk of process.stdin) chunks.push(chunk);',
    'const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
    'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: { ...request.config, "log-level": "warning" } }));',
    '',
  ].join('\n');
  writeFileSync(join(configDir, `${PROFILE_ID}.js`), script, { mode: 0o600 });
  const profiles = service(root, async () => fetched(), { userConfigPath });

  const imported = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub?token=SUPER-SECRET' },
    expectedRevision: 1,
    operationId: operationId(11),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });

  const generation = loadPreparedGeneration(root, imported.generationId);
  assert.equal(generation.candidate['log-level'], 'warning');
  assert.deepEqual(imported.state.profiles[PROFILE_ID].override, {
    kind: 'none',
    assetId: null,
  }, 'convention lookup applies by ID without replacing the managed binding');
});

test('a local import copies the source and defaults the schedule to off', async () => {
  const root = tempRoot('import-local');
  seedState(root);
  const profiles = service(root, async () => {
    throw new Error('must not fetch for a local source');
  }, {
    readLocalFile: () => SOURCE_BETA,
  });
  const imported = await profiles.importProfile({
    name: 'beta',
    source: { kind: 'file', path: '/tmp/beta.yaml' },
    expectedRevision: 1,
    operationId: operationId(2),
    profileId: PROFILE_ID_2,
    generationId: 'gen_222222222222222222222222',
  });
  const record = imported.state.profiles[PROFILE_ID_2];
  assert.equal(record.source.kind, 'file');
  assert.equal(record.schedule.enabled, false);
  assert.equal(record.schedule.intervalSeconds, null);
  assert.equal(record.metadata.quota, null);
  assert.equal(
    readFileSync(
      join(root, 'profiles', PROFILE_ID_2, 'sources', '1', 'source.yaml'),
      'utf8',
    ),
    SOURCE_BETA,
  );
});

test('a failed first import leaves no selectable profile or generation', async () => {
  const root = tempRoot('import-fail');
  seedState(root, 4);
  for (const fetchUrl of [
    async () => {
      throw new Error('network down');
    },
    async () => fetched('not: [valid'),
    async () => fetched('- just a list'),
  ]) {
    const profiles = service(root, fetchUrl);
    await assert.rejects(
      profiles.importProfile({
        name: 'alpha',
        source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
        expectedRevision: 4,
        operationId: operationId(3),
        profileId: PROFILE_ID,
        generationId: GENERATION_ID,
      }),
    );
    const state = stateOf(root);
    assert.equal(state.revision, 4);
    assert.deepEqual(state.profiles, {});
    assert.equal(existsSync(join(root, 'profiles', PROFILE_ID)), false);
    assert.equal(existsSync(join(root, 'generations', GENERATION_ID)), false);
  }
});

test('rename keeps identity, generation and schedule', async () => {
  const root = tempRoot('rename');
  seedState(root);
  const profiles = service(root, async () => fetched());
  const imported = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
    expectedRevision: 1,
    operationId: operationId(4),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });
  const renamed = await profiles.renameProfile({
    profileId: PROFILE_ID,
    name: 'alpha-renamed',
    expectedRevision: imported.state.revision,
    operationId: operationId(5),
  });
  const record = renamed.state.profiles[PROFILE_ID];
  assert.equal(record.name, 'alpha-renamed');
  assert.deepEqual(record.saved, {
    generationId: GENERATION_ID,
    revision: 2,
  });
  assert.equal(record.schedule.enabled, true);
  assert.equal(record.sourceRevision, 1);
});

test('the active profile cannot be deleted; an inactive one can', async () => {
  const root = tempRoot('delete');
  seedState(root);
  let current = SOURCE_ALPHA;
  const profiles = service(root, async () => fetched(current));
  const alpha = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
    expectedRevision: 1,
    operationId: operationId(6),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });
  const runtime = fakeRuntime();
  const switched = await profiles.switchToSaved({
    profileId: PROFILE_ID,
    expectedRevision: alpha.state.revision,
    operationId: operationId(7),
    runtime,
    mode: 'manual',
    requiresRestart: false,
    expectedPointer: null,
  });
  assert.equal(switched.outcome, 'applied_confirmed');
  assert.equal(
    readManagedPointer(join(root, 'runtime', 'current')).target,
    `../generations/${GENERATION_ID}/config.yaml`,
  );

  await assert.rejects(
    profiles.deleteProfile({
      profileId: PROFILE_ID,
      expectedRevision: switched.state.revision,
      operationId: operationId(8),
    }),
    (error) => error.code === 'profile_in_use',
  );

  current = SOURCE_BETA;
  const beta = await profiles.importProfile({
    name: 'beta',
    source: { kind: 'url', url: 'https://beta.example.invalid/sub' },
    expectedRevision: switched.state.revision,
    operationId: operationId(9),
    profileId: PROFILE_ID_2,
    generationId: 'gen_222222222222222222222222',
  });
  const deleted = await profiles.deleteProfile({
    profileId: PROFILE_ID_2,
    expectedRevision: beta.state.revision,
    operationId: operationId(10),
  });
  assert.equal(deleted.state.profiles[PROFILE_ID_2], undefined);
  assert.equal(deleted.state.profiles[PROFILE_ID].name, 'alpha');
  assert.equal(deleted.state.activeProfileId, PROFILE_ID);
});

test('editing a source adds a revision and does not silently change apply state', async () => {
  const root = tempRoot('edit');
  seedState(root);
  let text = SOURCE_ALPHA;
  const profiles = service(root, async () => fetched(text));
  const imported = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
    expectedRevision: 1,
    operationId: operationId(11),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });
  text = SOURCE_BETA;
  const edited = await profiles.editSource({
    profileId: PROFILE_ID,
    source: { kind: 'url', url: 'https://beta.example.invalid/sub' },
    expectedRevision: imported.state.revision,
    operationId: operationId(12),
  });
  const record = edited.state.profiles[PROFILE_ID];
  assert.equal(record.sourceRevision, 2);
  assert.equal(record.saved.generationId, edited.generationId);
  assert.deepEqual(record.apply, { kind: 'saved' });
  assert.equal(record.source.fingerprint, sourceFingerprint('https://beta.example.invalid/sub'));
  // The old revision stays checkable and untouched.
  assert.equal(
    readFileSync(
      join(root, 'profiles', PROFILE_ID, 'sources', '1', 'source.yaml'),
      'utf8',
    ),
    SOURCE_ALPHA,
  );
  assert.equal(
    readFileSync(
      join(root, 'profiles', PROFILE_ID, 'sources', '2', 'source.yaml'),
      'utf8',
    ),
    SOURCE_BETA,
  );

  // A stale revision (captured before the edit) is refused without changes.
  await assert.rejects(
    profiles.editSource({
      profileId: PROFILE_ID,
      source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
      expectedRevision: imported.state.revision,
      operationId: operationId(13),
    }),
    (error) => error.code === 'revision_conflict',
  );
  assert.equal(stateOf(root).revision, edited.state.revision);
  assert.equal(stateOf(root).profiles[PROFILE_ID].sourceRevision, 2);
});

test('a deleted profile is not resurrected by a late edit or cached switch', async () => {
  const root = tempRoot('no-resurrect');
  seedState(root);
  const profiles = service(root, async () => fetched(SOURCE_ALPHA));
  const imported = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
    expectedRevision: 1,
    operationId: operationId(14),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });
  const deleted = await profiles.deleteProfile({
    profileId: PROFILE_ID,
    expectedRevision: imported.state.revision,
    operationId: operationId(15),
  });
  await assert.rejects(
    profiles.editSource({
      profileId: PROFILE_ID,
      source: { kind: 'url', url: 'https://beta.example.invalid/sub' },
      expectedRevision: deleted.state.revision,
      operationId: operationId(16),
    }),
    (error) => error.code === 'profile_not_found',
  );
  await assert.rejects(
    profiles.switchToSaved({
      profileId: PROFILE_ID,
      expectedRevision: deleted.state.revision,
      operationId: operationId(17),
      runtime: fakeRuntime(),
      mode: 'manual',
      requiresRestart: false,
      expectedPointer: null,
    }),
    (error) => error.code === 'profile_not_found',
  );
  assert.deepEqual(stateOf(root).profiles, {});
});

test('switching from a complete cache performs no fetch', async () => {
  const root = tempRoot('cache-switch');
  seedState(root);
  let fetches = 0;
  const profiles = service(root, async () => {
    fetches += 1;
    return fetched();
  });
  const imported = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.example.invalid/sub' },
    expectedRevision: 1,
    operationId: operationId(18),
    profileId: PROFILE_ID,
    generationId: GENERATION_ID,
  });
  assert.equal(fetches, 1);
  const runtime = fakeRuntime();
  const switched = await profiles.switchToSaved({
    profileId: PROFILE_ID,
    expectedRevision: imported.state.revision,
    operationId: operationId(19),
    runtime,
    mode: 'manual',
    requiresRestart: false,
    expectedPointer: null,
  });
  assert.equal(switched.outcome, 'applied_confirmed');
  assert.equal(fetches, 1, 'cached switching never downloads');
  assert.equal(switched.state.activeGenerationId, GENERATION_ID);
  assert.equal(switched.state.profiles[PROFILE_ID].apply.kind, 'applied');
  assert.equal(runtime.calls.check, 1);
  assert.equal(runtime.calls.reload, 1);
});
