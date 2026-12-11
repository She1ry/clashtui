/** Production assembly reads and writes one owner-private user YAML file. */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  emptyStateV2,
  loadPreparedGeneration,
  parseUserConfig,
  readUserConfigReconciliation,
  readStateV2,
  readUserConfigFile,
  serializeInstance,
  serializeStateV2,
  writeUserConfigFile,
} from '../dist/index.js';
import { createProductionApplication } from '../dist/daemon/production.js';

const NOW = '2026-12-11T00:00:00.000Z';
const PROFILE = 'prof_0123456789abcdef01234567';
const INSTANCE = {
  schemaVersion: 2,
  instanceId: 'inst_0123456789abcdef01234567',
  user: 'fixture',
  backend: 'systemd',
  services: { manager: 'clashtui-manager', core: 'clashtui-core' },
  endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  createdAt: NOW,
};
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE = join(ROOT, 'tests/fixtures/two-airports/sources/alpha.yaml');

async function waitFor(predicate, timeoutMs = 3_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition was not reached before timeout');
}

test('production config reads and schedule writes use the assembled YAML path', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-user-config-assembly-'));
  const configPath = join(root, 'xdg', 'clashtui', 'clashtui.yaml');
  mkdirSync(join(root, 'xdg', 'clashtui'), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(root, 'xdg', 'clashtui', `${PROFILE}.js`),
    [
      'const chunks = [];',
      'for await (const chunk of process.stdin) chunks.push(chunk);',
      'const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));',
      'process.stdout.write(JSON.stringify({ schemaVersion: 1, config: { ...request.config, "log-level": "warning" } }));',
      '',
    ].join('\n'),
    { mode: 0o600 },
  );
  mkdirSync(join(root, 'state'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'runtime'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'bin', 'current'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'bin', 'current', 'mihomo'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  writeFileSync(join(root, 'instance.json'), serializeInstance(INSTANCE), { mode: 0o600 });
  writeFileSync(join(root, 'runtime', 'config.yaml'), 'secret: fixture-secret\n', { mode: 0o600 });
  symlinkSync('config.yaml', join(root, 'runtime', 'current'));
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2(emptyStateV2(NOW)),
    { mode: 0o600 },
  );

  let fetches = 0;
  const application = createProductionApplication(root, INSTANCE, {
    userConfigPath: configPath,
    now: () => new Date(NOW),
    fetchUrl: async (url) => {
      fetches += 1;
      return {
        text: readFileSync(SOURCE, 'utf8'),
        kind: 'url',
        location: url,
        fetchedAt: NOW,
        etag: null,
        lastModified: null,
        statusCode: 200,
        contentType: 'text/yaml',
        quota: null,
      };
    },
  });

  await application.start?.();
  try {
    const initial = await application.dispatch('GET', '/user-config', null);
    assert.equal(application.userConfigPath, configPath);
    assert.equal(initial.digest, readUserConfigFile(configPath).digest);
    assert.equal(initial.config.network.tun.enabled, false);

    const desired = parseUserConfig({
      ...readUserConfigFile(configPath).config,
      profiles: [{
        profileId: PROFILE,
        name: 'alpha',
        source: { kind: 'url', url: 'https://subscription.invalid/alpha' },
        schedule: { enabled: true, intervalSeconds: 21_600 },
        settings: {},
        selections: {},
      }],
    });
    const created = await application.dispatch('POST', '/user-config', {
      expectedDigest: initial.digest,
      config: desired,
    });
    assert.equal(created.state, 'succeeded', JSON.stringify(created));
    assert.equal(readUserConfigFile(configPath).config.profiles[0].profileId, PROFILE);
    const imported = readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE];
    assert.equal(
      loadPreparedGeneration(root, imported.saved.generationId).candidate['log-level'],
      'warning',
      'production reconciles the profile with the conventional script beside its YAML',
    );
    const overrideStatus = await application.dispatch('GET', `/profiles/${PROFILE}/overrides`, null);
    assert.deepEqual(overrideStatus.conventionalScript, {
      enabled: true,
      file: `${PROFILE}.js`,
      readable: true,
    });
    assert.equal(overrideStatus.scriptApply.state, 'idle');

    const stateBeforeSchedule = readStateV2(join(root, 'state', 'current.json'));
    const scheduled = await application.dispatch('POST', `/profiles/${PROFILE}/schedule`, {
      intervalSeconds: 600,
      expectedRevision: stateBeforeSchedule.revision,
    });
    assert.equal(scheduled.state, 'succeeded');
    assert.equal(readUserConfigFile(configPath).config.profiles[0].schedule.intervalSeconds, 600);
    assert.equal(
      readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE].schedule.intervalSeconds,
      600,
    );

    let currentState = readStateV2(join(root, 'state', 'current.json'));
    const disabled = await application.dispatch(
      'DELETE',
      `/profiles/${PROFILE}/schedule?expectedRevision=${currentState.revision}`,
      null,
    );
    assert.equal(disabled.state, 'succeeded');
    assert.deepEqual(readUserConfigFile(configPath).config.profiles[0].schedule, {
      enabled: false,
      intervalSeconds: null,
    });
    assert.deepEqual(
      readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE].schedule,
      {
        enabled: false,
        intervalSeconds: null,
        nextDueAt: null,
        lastAttemptAt: null,
        lastSuccessAt: NOW,
        failureCount: 0,
      },
    );

    currentState = readStateV2(join(root, 'state', 'current.json'));
    const reenabled = await application.dispatch('POST', `/profiles/${PROFILE}/schedule`, {
      intervalSeconds: 600,
      expectedRevision: currentState.revision,
    });
    assert.equal(reenabled.state, 'succeeded');

    const fetchesBeforeExternalEdit = fetches;
    const profileBeforeExternalEdit = readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE];
    const beforeExternalEdit = readUserConfigFile(configPath).config;
    writeUserConfigFile(configPath, parseUserConfig({
      ...beforeExternalEdit,
      profiles: beforeExternalEdit.profiles.map((profile) => profile.profileId !== PROFILE
        ? profile
        : { ...profile, schedule: { enabled: true, intervalSeconds: 900 } }),
    }));
    await waitFor(() =>
      readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE]?.schedule.intervalSeconds === 900,
    );
    const externalSchedule = readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE].schedule;
    assert.equal(externalSchedule.nextDueAt, '2026-12-11T00:15:00.000Z');
    assert.equal(externalSchedule.lastAttemptAt, null);
    assert.equal(externalSchedule.lastSuccessAt, NOW);
    assert.equal(externalSchedule.failureCount, 0);
    const profileAfterExternalEdit = readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE];
    assert.equal(profileAfterExternalEdit.sourceRevision, profileBeforeExternalEdit.sourceRevision);
    assert.equal(profileAfterExternalEdit.saved.generationId, profileBeforeExternalEdit.saved.generationId);
    assert.equal(fetches, fetchesBeforeExternalEdit, 'a valid interval edit updates the future due time without downloading');

    const validYaml = readFileSync(configPath, 'utf8');
    assert.match(validYaml, /intervalSeconds: 900/);
    writeFileSync(configPath, validYaml.replace('intervalSeconds: 900', 'intervalSeconds: 60'), { mode: 0o600 });
    await waitFor(() => readUserConfigReconciliation(root, { now: () => new Date(NOW) }).error?.code === 'invalid_config');
    const rejectedSchedule = readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE].schedule;
    assert.equal(rejectedSchedule.intervalSeconds, 900);
    assert.equal(rejectedSchedule.nextDueAt, '2026-12-11T00:15:00.000Z');
    assert.match(
      readUserConfigReconciliation(root, { now: () => new Date(NOW) }).error.message,
      /profiles\[0\]\.schedule\.intervalSeconds/,
    );
    assert.equal(fetches, fetchesBeforeExternalEdit, 'an invalid interval leaves the previous plan in place');

    // Restore valid policy so the regular user-config route can read it again.
    writeUserConfigFile(configPath, parseUserConfig({
      ...beforeExternalEdit,
      profiles: beforeExternalEdit.profiles.map((profile) => profile.profileId !== PROFILE
        ? profile
        : { ...profile, schedule: { enabled: true, intervalSeconds: 900 } }),
    }));
    await waitFor(() => readUserConfigReconciliation(root, { now: () => new Date(NOW) }).error === null);

    const reloaded = await application.dispatch('GET', '/user-config', null);
    assert.equal(reloaded.digest, readUserConfigFile(configPath).digest);
    assert.equal(reloaded.config.profiles[0].source.url, '<redacted>');
  } finally {
    await application.stop?.();
  }
});
