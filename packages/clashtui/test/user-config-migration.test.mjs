import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  OverrideService,
  UserConfigMigrationError,
  ensureUserConfigFile,
  migrateInstanceUserConfig,
  serializeInstance,
  serializeStateV2,
  sourceFingerprint,
} from '../dist/index.js';

const PROFILE_ID = 'prof_0123456789abcdef01234567';
const GENERATION_ID = 'gen_0123456789abcdef01234567';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const NOW = '2026-12-11T12:00:00.000Z';
const SOURCE_URL = 'https://person:source-secret@example.invalid/sub?token=fixture-secret';
const SOURCE_TEXT = 'proxies: []\nproxy-groups: []\n';

function fixtureRoot() {
  return mkdtempSync(join(tmpdir(), 'clashtui-user-migration-'));
}

function configPathFor(root) {
  const directory = join(root, 'user-config', 'clashtui');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return join(directory, 'clashtui.yaml');
}

async function seedV2(root, options = {}) {
  mkdirSync(join(root, 'state'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'profiles', PROFILE_ID, 'sources', '1'), {
    recursive: true,
    mode: 0o700,
  });
  const instance = {
    schemaVersion: 2,
    instanceId: INSTANCE_ID,
    user: 'tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: NOW,
  };
  writeFileSync(join(root, 'instance.json'), serializeInstance(instance), { mode: 0o600 });

  const profile = {
    profileId: PROFILE_ID,
    name: 'primary',
    source: { kind: 'url', fingerprint: sourceFingerprint(SOURCE_URL) },
    sourceRevision: 1,
    override: { kind: 'none', assetId: null },
    settings: { 'mixed-port': 7891, mode: 'rule', tun: { enable: true } },
    selections: { PROXY: 'preferred-node' },
    schedule: {
      enabled: true,
      intervalSeconds: 21600,
      nextDueAt: '2026-12-11T18:00:00.000Z',
      lastAttemptAt: '2026-12-11T11:55:00.000Z',
      lastSuccessAt: '2026-12-11T11:56:00.000Z',
      failureCount: 0,
    },
    metadata: {
      quota: null,
      fetchedAt: '2026-12-11T11:56:00.000Z',
      etag: null,
      lastModified: null,
      lastApplyAt: '2026-12-11T11:57:00.000Z',
    },
    saved: { generationId: GENERATION_ID, revision: 1 },
    apply: { kind: 'applied', generationId: GENERATION_ID, appliedAt: '2026-12-11T11:57:00.000Z' },
  };
  const state = {
    schemaVersion: 2,
    revision: 1,
    activeProfileId: PROFILE_ID,
    activeGenerationId: GENERATION_ID,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles: { [PROFILE_ID]: profile },
  };
  const statePath = join(root, 'state', 'current.json');
  writeFileSync(statePath, serializeStateV2(state), { mode: 0o600 });
  writeFileSync(join(root, 'profiles', PROFILE_ID, 'sources', '1', 'source.yaml'), SOURCE_TEXT, { mode: 0o600 });
  writeFileSync(
    join(root, 'profiles', PROFILE_ID, 'sources', '1', 'source.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      kind: 'url',
      location: SOURCE_URL,
      fetchedAt: '2026-12-11T11:56:00.000Z',
      etag: null,
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
    }, null, 2)}\n`,
    { mode: 0o600 },
  );

  const overrides = new OverrideService(root);
  const script = options.bundle === true
    ? await overrides.importAsset({
        profileId: PROFILE_ID,
        kind: 'script',
        bytes: Buffer.from("import { adjust } from './helper.mjs';\nprocess.stdout.write(JSON.stringify({ config: adjust(request.config) }));\n"),
        entryName: 'entry.mjs',
        resources: [{ path: 'helper.mjs', bytes: Buffer.from('export function adjust(config) { return config; }\n') }],
      })
    : await overrides.importAsset({
        profileId: PROFILE_ID,
        kind: 'script',
        bytes: Buffer.from('process.stdout.write(JSON.stringify({ config: request.config }));\n'),
      });
  if (options.enabled !== false) {
    profile.override = { kind: 'script', assetId: script.assetId };
  }
  state.revision = 2;
  writeFileSync(statePath, serializeStateV2(state), { mode: 0o600 });
  return { script, statePath };
}

test('migration exports profile data and an enabled script bundle once without deleting sources', async () => {
  const root = fixtureRoot();
  try {
    const { script, statePath } = await seedV2(root, { bundle: true });
    const configPath = configPathFor(root);
    const configDir = join(root, 'user-config', 'clashtui');
    const retiredPath = join(configDir, 'config.yaml');
    const retiredBytes = Buffer.from('retired format stays untouched\n');
    writeFileSync(retiredPath, retiredBytes, { mode: 0o600 });
    const sourcePath = join(root, 'profiles', PROFILE_ID, 'sources', '1', 'source.yaml');
    const sourceBefore = readFileSync(sourcePath);
    const stateBefore = readFileSync(statePath);
    const assetPath = join(root, 'profiles', PROFILE_ID, 'assets', 'scripts', script.assetId, 'entry.mjs');
    const assetBefore = readFileSync(assetPath);

    const first = migrateInstanceUserConfig(root, configPath);
    assert.equal(first.created, true);
    assert.equal(first.migratedProfiles, 1);
    assert.deepEqual(first.copiedScripts, [PROFILE_ID]);
    assert.equal(first.config.activeProfileId, PROFILE_ID);
    assert.equal(first.config.profiles[0].name, 'primary');
    assert.deepEqual(first.config.profiles[0].source, { kind: 'url', url: SOURCE_URL });
    assert.deepEqual(first.config.profiles[0].schedule, { enabled: true, intervalSeconds: 21600 });
    assert.equal(first.config.profiles[0].settings['mixed-port'], 7891);
    assert.equal(first.config.profiles[0].settings.tun.enable, true);
    assert.deepEqual(first.config.profiles[0].selections, { PROXY: 'preferred-node' });
    assert.equal(first.config.network.ports.mixed, 7890);
    assert.equal(first.config.network.tun.enabled, true);

    const scriptPath = join(configDir, `${PROFILE_ID}.js`);
    const resourceDir = join(configDir, `.${PROFILE_ID}.scripts`);
    const helper = join(resourceDir, 'helper.mjs');
    assert.match(readFileSync(scriptPath, 'utf8'), new RegExp(`\\./\\.${PROFILE_ID}\\.scripts/helper\\.mjs`));
    assert.equal(readFileSync(helper, 'utf8'), 'export function adjust(config) { return config; }\n');
    assert.equal(statSync(scriptPath).mode & 0o777, 0o600);
    assert.equal(statSync(helper).mode & 0o777, 0o600);
    assert.equal(statSync(resourceDir).mode & 0o777, 0o700);
    assert.equal(readFileSync(retiredPath).equals(retiredBytes), true);
    assert.equal(readFileSync(sourcePath).equals(sourceBefore), true);
    assert.equal(readFileSync(statePath).equals(stateBefore), true);
    assert.equal(readFileSync(assetPath).equals(assetBefore), true);

    const yamlBefore = readFileSync(configPath);
    const scriptBefore = readFileSync(scriptPath);
    const yamlMtime = statSync(configPath).mtimeMs;
    const scriptMtime = statSync(scriptPath).mtimeMs;
    const second = migrateInstanceUserConfig(root, configPath);
    assert.equal(second.created, false);
    assert.equal(second.migratedProfiles, 0);
    assert.deepEqual(second.copiedScripts, []);
    assert.equal(readFileSync(configPath).equals(yamlBefore), true);
    assert.equal(readFileSync(scriptPath).equals(scriptBefore), true);
    assert.equal(statSync(configPath).mtimeMs, yamlMtime);
    assert.equal(statSync(scriptPath).mtimeMs, scriptMtime);
    assert.equal(readFileSync(retiredPath).equals(retiredBytes), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('migration reports a sibling-script conflict without overwriting user files or v2 sources', async () => {
  const root = fixtureRoot();
  try {
    const { statePath } = await seedV2(root);
    const configPath = configPathFor(root);
    const configDir = join(root, 'user-config', 'clashtui');
    const scriptPath = join(configDir, `${PROFILE_ID}.js`);
    const userBytes = Buffer.from('// user-owned script\n');
    writeFileSync(scriptPath, userBytes, { mode: 0o600 });
    const sourcePath = join(root, 'profiles', PROFILE_ID, 'sources', '1', 'source.yaml');
    const sourceBefore = readFileSync(sourcePath);
    const stateBefore = readFileSync(statePath);

    assert.throws(
      () => migrateInstanceUserConfig(root, configPath),
      (error) => error instanceof UserConfigMigrationError && error.code === 'destination_conflict',
    );
    assert.equal(readFileSync(scriptPath).equals(userBytes), true);
    assert.equal(readFileSync(sourcePath).equals(sourceBefore), true);
    assert.equal(readFileSync(statePath).equals(stateBefore), true);
    assert.throws(() => readFileSync(configPath), { code: 'ENOENT' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('disabled managed scripts stay in the instance and are not copied into user config', async () => {
  const root = fixtureRoot();
  try {
    const { script } = await seedV2(root, { enabled: false });
    const configPath = configPathFor(root);
    const configDir = join(root, 'user-config', 'clashtui');
    const result = migrateInstanceUserConfig(root, configPath);
    assert.deepEqual(result.copiedScripts, []);
    assert.equal(existsSync(join(configDir, `${PROFILE_ID}.js`)), false);
    assert.equal(
      existsSync(join(root, 'profiles', PROFILE_ID, 'assets', 'scripts', script.assetId, 'entry.mjs')),
      true,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('existing valid YAML wins over instance export and stays byte-identical', async () => {
  const root = fixtureRoot();
  try {
    await seedV2(root);
    const configPath = configPathFor(root);
    const created = ensureUserConfigFile(configPath);
    const before = readFileSync(configPath);
    const migrated = migrateInstanceUserConfig(root, configPath);
    assert.equal(migrated.created, false);
    assert.equal(migrated.digest, created.digest);
    assert.deepEqual(migrated.config.profiles, []);
    assert.equal(readFileSync(configPath).equals(before), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
