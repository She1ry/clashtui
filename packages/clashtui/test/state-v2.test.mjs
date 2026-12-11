/**
 * V2 instance/state parsing, stable IDs, revisions and private paths
 * (implementation task 1.2).
 *
 * Every case asserts the fail-closed behavior: unknown versions, corrupt data
 * and path escapes are rejected, and a read never initializes a file or
 * directory.
 */

import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  InstanceError,
  JsonShapeError,
  MAX_CONTROL_SOCKET_PATH_BYTES,
  PRIVATE_DIR_MODE,
  StateV2Error,
  V2PathError,
  assertPrivateDir,
  assertRevision,
  bumpStateRevision,
  controlSocketPath,
  controlTokenPath,
  emptyStateV2,
  ensurePrivateDir,
  generationConfigPath,
  generationDir,
  generationManifestPath,
  instancePaths,
  isGenerationId,
  isInstanceId,
  isOperationId,
  isProfileId,
  newGenerationId,
  newInstanceId,
  newOperationEpoch,
  newOperationId,
  newProfileId,
  nextRevision,
  parseInstance,
  parseInstanceText,
  parseOperationId,
  parseStateV2,
  parseStateV2Text,
  profileAssetsDir,
  profileDir,
  profileSourceRevisionDir,
  profileSourcesDir,
  readInstance,
  readStateV2,
  resolveRuntimeDir,
  resolveWithin,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-v2-${label}-`));
}

const NOW = '2026-11-29T12:00:00.000Z';
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function validInstance() {
  return {
    schemaVersion: 2,
    instanceId: 'inst_0123456789abcdef01234567',
    user: 'ubuntu',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: NOW,
  };
}

function validProfile(overrides = {}) {
  return {
    profileId: 'prof_0123456789abcdef01234567',
    name: 'alpha',
    source: { kind: 'url', fingerprint: DIGEST_A },
    sourceRevision: 1,
    override: { kind: 'script', assetId: DIGEST_B },
    settings: { 'mixed-port': 7891, ipv6: false },
    selections: { PROXY: 'alpha-node-1' },
    schedule: {
      enabled: true,
      intervalSeconds: 21600,
      nextDueAt: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
      failureCount: 0,
    },
    metadata: {
      quota: { usedBytes: 1024, totalBytes: null, expiresAt: null },
      fetchedAt: NOW,
      etag: '"abc"',
      lastModified: null,
      lastApplyAt: null,
    },
    saved: { generationId: 'gen_0123456789abcdef01234567', revision: 1 },
    apply: {
      kind: 'applied',
      generationId: 'gen_0123456789abcdef01234567',
      appliedAt: NOW,
    },
    ...overrides,
  };
}

function validState(overrides = {}) {
  const profile = validProfile();
  return {
    schemaVersion: 2,
    revision: 3,
    activeProfileId: profile.profileId,
    activeGenerationId: 'gen_0123456789abcdef01234567',
    lastCommittedOperationId: `op_${'c'.repeat(16)}_${'d'.repeat(24)}`,
    updatedAt: NOW,
    profiles: { [profile.profileId]: profile },
    ...overrides,
  };
}

test('stable IDs are random, prefixed and validated by family', () => {
  const profileA = newProfileId();
  const profileB = newProfileId();
  assert.match(profileA, /^prof_[0-9a-f]{24}$/);
  assert.notEqual(profileA, profileB);
  assert.ok(isProfileId(profileA));
  assert.ok(!isProfileId(profileA.replace('prof_', 'inst_')));

  assert.ok(isInstanceId(newInstanceId()));
  assert.ok(isGenerationId(newGenerationId()));
  assert.ok(!isProfileId('alpha'), 'display names are not IDs');
  assert.ok(!isProfileId('prof_0123456789ABCDEF01234567'), 'uppercase is rejected');
  assert.ok(!isProfileId('prof_xyz'), 'prefix-only is rejected');

  const epoch = newOperationEpoch();
  const operationId = newOperationId(epoch);
  assert.ok(isOperationId(operationId));
  assert.deepEqual(parseOperationId(operationId)?.epoch, epoch);
  assert.equal(parseOperationId('alpha'), undefined);
  assert.ok(!isOperationId(`op_${'0'.repeat(15)}_${'1'.repeat(24)}`));
});

test('revisions are non-negative safe integers', () => {
  assert.equal(assertRevision(0, 'revision'), 0);
  assert.equal(nextRevision(41), 42);
  for (const value of [-1, 1.5, '1', null, Number.MAX_SAFE_INTEGER + 2]) {
    assert.throws(() => assertRevision(value, 'revision'));
  }
});

test('instance round-trips v2 and v3 and rejects unknown versions, keys and values', () => {
  const instance = validInstance();
  const text = serializeInstance(instance);
  assert.deepEqual(parseInstanceText(text), instance);
  assert.deepEqual(parseInstance(instance), instance);

  assert.throws(
    () => parseInstance({ ...instance, schemaVersion: 4 }),
    /unsupported instance schema version 4/,
  );
  const externalInstance = { ...instance, schemaVersion: 3, backend: 'external' };
  assert.deepEqual(parseInstance(externalInstance), externalInstance);
  assert.throws(
    () => parseInstance({ ...instance, backend: 'external' }),
    /expected one of systemd \| openrc/,
    'schema-v2 instances keep their native backend contract',
  );
  assert.throws(
    () => parseInstance({ ...instance, extra: true }),
    /unknown key/,
  );
  assert.throws(() => parseInstanceText('{not json'), JsonShapeError);
  assert.throws(
    () => parseInstance({ ...instance, endpoints: { ...instance.endpoints, controller: '0.0.0.0:19090' } }),
    /loopback/,
  );
  assert.throws(
    () => parseInstance({ ...instance, endpoints: { ...instance.endpoints, controller: '127.0.0.1:0' } }),
    /1\.\.65535/,
  );
  assert.throws(
    () => parseInstance({ ...instance, services: { manager: 'same', core: 'same' } }),
    /must be distinct/,
  );
  assert.throws(
    () => parseInstance({ ...instance, instanceId: 'alpha' }),
    /expected a instance ID/,
  );
  assert.throws(
    () => parseInstance({ ...instance, createdAt: '2026-11-29 12:00:00' }),
    /ISO-8601/,
  );
});

test('reading a missing instance returns undefined and creates nothing', () => {
  const root = tempDir('instance-missing');
  const paths = instancePaths(root);
  assert.equal(readInstance(paths.instanceFile), undefined);
  assert.equal(existsSync(paths.instanceFile), false);
  assert.deepEqual(readdirSync(root), [], 'the root must stay untouched');
  assert.equal(existsSync(paths.stateDir), false);
});

test('instance read errors are contextual, not silently empty', () => {
  const root = tempDir('instance-bad');
  const paths = instancePaths(root);
  writeFileSync(paths.instanceFile, '{"schemaVersion":2}');
  assert.throws(
    () => readInstance(paths.instanceFile),
    (error) =>
      error instanceof InstanceError &&
      error.message.includes(paths.instanceFile) &&
      /missing required|expected/.test(error.message),
  );
});

test('private directories are created 0700 and verified, never widened', () => {
  const root = tempDir('private');
  const privateDir = join(root, 'run');
  ensurePrivateDir(privateDir);
  assert.equal(statSync(privateDir).mode & 0o777, PRIVATE_DIR_MODE);
  assert.equal(assertPrivateDir(privateDir).isDirectory(), true);

  chmodSync(privateDir, 0o755);
  assert.throws(() => assertPrivateDir(privateDir), /expected 0700/);
  assert.throws(() => ensurePrivateDir(privateDir), /expected 0700/);
  assert.equal(statSync(privateDir).mode & 0o777, 0o755, 'never chmodded silently');

  const link = join(root, 'link');
  symlinkSync(privateDir, link);
  assert.throws(() => assertPrivateDir(link), /must not be a symlink/);

  const file = join(root, 'file');
  writeFileSync(file, 'x');
  assert.throws(() => assertPrivateDir(file), /not a directory/);

  chmodSync(privateDir, 0o700);
  assert.throws(
    () => assertPrivateDir(privateDir, { uid: process.getuid() + 1 }),
    /owned by uid/,
  );
});

test('path resolution refuses escapes and invalid IDs', () => {
  const root = tempDir('paths');
  assert.equal(resolveWithin(root, 'state', 'current.json'), join(root, 'state', 'current.json'));
  for (const segment of ['..', '.', '', '/etc', 'a/b', 'a\\b', 'a\u0000b']) {
    assert.throws(() => resolveWithin(root, segment), V2PathError);
  }
  assert.throws(() => resolveWithin('relative/root', 'x'), /must be absolute/);

  const paths = instancePaths(root);
  assert.equal(paths.instanceFile, join(root, 'instance.json'));
  assert.equal(paths.currentStateFile, join(root, 'state', 'current.json'));
  assert.equal(paths.migrationBackupsDir, join(root, 'backups', 'migration'));

  const profileId = newProfileId();
  assert.equal(profileDir(root, profileId), join(root, 'profiles', profileId));
  assert.equal(profileSourcesDir(root, profileId), join(root, 'profiles', profileId, 'sources'));
  assert.equal(
    profileSourceRevisionDir(root, profileId, 2),
    join(root, 'profiles', profileId, 'sources', '2'),
  );
  assert.equal(profileAssetsDir(root, profileId), join(root, 'profiles', profileId, 'assets'));
  assert.throws(() => profileDir(root, '../../etc'), /expected a profile ID/);
  assert.throws(() => profileSourceRevisionDir(root, profileId, -1), /non-negative/);

  const generationId = newGenerationId();
  assert.equal(generationDir(root, generationId), join(root, 'generations', generationId));
  assert.equal(
    generationManifestPath(root, generationId),
    join(root, 'generations', generationId, 'manifest.json'),
  );
  assert.equal(
    generationConfigPath(root, generationId),
    join(root, 'generations', generationId, 'config.yaml'),
  );
  assert.throws(() => generationDir(root, '../generations/x'), /expected a generation ID/);
});

test('runtime directory prefers XDG_RUNTIME_DIR and falls back privately', () => {
  const root = tempDir('runtime');
  const instanceId = newInstanceId();

  const fromXdg = resolveRuntimeDir({
    root,
    instanceId,
    env: { XDG_RUNTIME_DIR: '/run/user/1000' },
  });
  assert.deepEqual(fromXdg, {
    dir: `/run/user/1000/clashtui/${instanceId}`,
    source: 'xdg',
  });

  for (const env of [{}, { XDG_RUNTIME_DIR: '' }, { XDG_RUNTIME_DIR: 'run/user/1000' }]) {
    assert.deepEqual(resolveRuntimeDir({ root, instanceId, env }), {
      dir: join(root, 'run'),
      source: 'instance',
    });
  }

  assert.equal(controlSocketPath('/run/user/1000/clashtui/x'), '/run/user/1000/clashtui/x/control.sock');
  assert.equal(controlTokenPath('/run/user/1000/clashtui/x'), '/run/user/1000/clashtui/x/control.token');

  const tooLong = `/${'a'.repeat(MAX_CONTROL_SOCKET_PATH_BYTES)}`;
  assert.throws(
    () => controlSocketPath(tooLong),
    (error) =>
      error instanceof V2PathError &&
      /exceeds the 107-byte limit/.test(error.message) &&
      /will not widen permissions or fall back to TCP/.test(error.message),
  );
});

test('state round-trips through strict parsing', () => {
  const state = validState();
  const text = serializeStateV2(state);
  const parsed = parseStateV2Text(text);
  assert.deepEqual(parsed, state);
  assert.deepEqual(parseStateV2(JSON.parse(text)), state);

  const empty = emptyStateV2(NOW);
  assert.equal(empty.revision, 1);
  assert.deepEqual(empty.profiles, {});
  assert.equal(bumpStateRevision(empty, NOW).revision, 2);
});

test('state rejects unknown versions, keys and referential mismatches', () => {
  const state = validState();
  assert.throws(
    () => parseStateV2({ ...state, schemaVersion: 1 }),
    /unsupported state schema version 1/,
  );
  assert.throws(() => parseStateV2({ ...state, extra: 1 }), /unknown key/);
  assert.throws(
    () => parseStateV2({ ...state, activeProfileId: 'prof_ffffffffffffffffffffffff' }),
    /not a profile in this state/,
  );
  assert.throws(
    () =>
      parseStateV2({
        ...state,
        profiles: { prof_ffffffffffffffffffffffff: validProfile() },
      }),
    /does not match profileId/,
  );
  assert.throws(
    () => parseStateV2({ ...state, activeGenerationId: 'not-a-generation' }),
    /expected a generation ID/,
  );
  assert.throws(
    () => parseStateV2({ ...state, lastCommittedOperationId: 'op_bad' }),
    /expected an operation ID/,
  );
  assert.throws(
    () => parseStateV2({ ...state, revision: -1 }),
    /non-negative/,
  );
});

test('profile records reject invalid schedules, settings and overrides', () => {
  const profile = validProfile();

  const disabledWithDue = validProfile({
    schedule: {
      enabled: false,
      intervalSeconds: 21600,
      nextDueAt: NOW,
      lastAttemptAt: null,
      lastSuccessAt: null,
    },
  });
  assert.throws(
    () => parseStateV2(validState({ profiles: { [profile.profileId]: disabledWithDue } })),
    /disabled schedule must not carry a due time/,
  );

  for (const intervalSeconds of [0, 299, 604_801]) {
    const record = validProfile({
      schedule: {
        enabled: true,
        intervalSeconds,
        nextDueAt: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
      },
    });
    assert.throws(
      () => parseStateV2(validState({ profiles: { [profile.profileId]: record } })),
      /must be <=|must be >=/,
    );
  }

  const managed = validProfile({ settings: { 'external-controller': '0.0.0.0:9090' } });
  assert.throws(
    () => parseStateV2(validState({ profiles: { [profile.profileId]: managed } })),
    /instance-managed keys/,
  );

  const noAsset = validProfile({ override: { kind: 'script', assetId: null } });
  assert.throws(
    () => parseStateV2(validState({ profiles: { [profile.profileId]: noAsset } })),
    /requires a managed asset digest/,
  );

  const assetForNone = validProfile({ override: { kind: 'none', assetId: DIGEST_A } });
  assert.throws(
    () => parseStateV2(validState({ profiles: { [profile.profileId]: assetForNone } })),
    /must not reference an asset/,
  );

  const unknownQuota = validProfile({
    metadata: {
      quota: { usedBytes: null, totalBytes: null, expiresAt: null },
      fetchedAt: null,
      etag: null,
      lastModified: null,
      lastApplyAt: null,
    },
  });
  const parsed = parseStateV2(
    validState({ profiles: { [profile.profileId]: unknownQuota } }),
  );
  const quota = parsed.profiles[profile.profileId].metadata.quota;
  assert.deepEqual(quota, { usedBytes: null, totalBytes: null, expiresAt: null });
});

test('apply states are a closed set with required evidence', () => {
  const profile = validProfile();
  const unconfirmed = validProfile({
    apply: {
      kind: 'unconfirmed',
      generationId: 'gen_0123456789abcdef01234567',
      appliedAt: NOW,
      matchedFields: ['mixed-port'],
    },
  });
  assert.equal(
    parseStateV2(validState({ profiles: { [profile.profileId]: unconfirmed } })).profiles[
      profile.profileId
    ].apply.kind,
    'unconfirmed',
  );

  for (const apply of [
    { kind: 'unknown' },
    { kind: 'unconfirmed', generationId: 'gen_0123456789abcdef01234567', appliedAt: NOW },
    { kind: 'recovery_required', generationId: null, reason: '' },
    { kind: 'applied', generationId: 'gen_0123456789abcdef01234567' },
    { kind: 'saved', generationId: 'gen_0123456789abcdef01234567' },
  ]) {
    const record = validProfile({ apply });
    assert.throws(
      () => parseStateV2(validState({ profiles: { [profile.profileId]: record } })),
      JsonShapeError,
    );
  }

  const saved = validProfile({ apply: { kind: 'saved' }, saved: null });
  const parsed = parseStateV2(
    validState({
      activeProfileId: null,
      activeGenerationId: null,
      profiles: { [profile.profileId]: saved },
    }),
  );
  assert.equal(parsed.activeProfileId, null);
  assert.equal(parsed.profiles[profile.profileId].apply.kind, 'saved');
});

test('an applied profile requires an active generation in the state', () => {
  const profile = validProfile();
  assert.throws(
    () =>
      parseStateV2(
        validState({
          activeProfileId: profile.profileId,
          activeGenerationId: null,
          profiles: { [profile.profileId]: profile },
        }),
      ),
    /activeGenerationId is null/,
  );
});

test('reading a missing state returns undefined and creates nothing', () => {
  const root = tempDir('state-missing');
  const paths = instancePaths(root);
  assert.equal(readStateV2(paths.currentStateFile), undefined);
  assert.equal(existsSync(paths.currentStateFile), false);
  assert.equal(existsSync(paths.stateDir), false);
  assert.deepEqual(readdirSync(root), []);

  const invalid = join(root, 'invalid.json');
  writeFileSync(invalid, '{"schemaVersion":2,"revision":0}');
  assert.throws(
    () => readStateV2(invalid),
    (error) => error instanceof StateV2Error && error.message.includes(invalid),
  );
});
