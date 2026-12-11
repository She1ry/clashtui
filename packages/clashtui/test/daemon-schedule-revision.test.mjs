/**
 * Schedule edits are bound to the revision they were based on (spec fix).
 *
 * A stale edit must be rejected with revision_conflict instead of silently
 * applying on top of newer state, and the daemon must not invent the revision.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  IpcClient,
  serializeInstance,
  serializeStateV2,
  startDaemon,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';
const PROFILE = 'prof_0123456789abcdef01234567';

function seed(sourceKind = 'url') {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-schedule-'));
  const runtime = mkdtempSync(join(tmpdir(), 'clashtui-schedule-rt-'));
  const sourceLocation = sourceKind === 'url' ? 'https://alpha.invalid/sub' : '/tmp/alpha.yaml';
  const sourceFingerprint = createHash('sha256').update(sourceLocation).digest('hex');
  writeFileSync(
    join(root, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: 'inst_0123456789abcdef01234567',
      user: 'ubuntu',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
      endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
      createdAt: NOW,
    }),
    { mode: 0o600 },
  );
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 3,
      activeProfileId: null,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: {
        [PROFILE]: {
          profileId: PROFILE,
          name: 'alpha',
          source:
            sourceKind === 'url'
              ? { kind: 'url', fingerprint: sourceFingerprint }
              : { kind: 'file', fingerprint: sourceFingerprint },
          sourceRevision: 1,
          override: { kind: 'none', assetId: null },
          // A current schema profile records the default TUN-off setting; the
          // schedule revision tests should not need to regenerate a core
          // candidate from this intentionally minimal source fixture.
          settings: { 'mixed-port': 7890, tun: { enable: false } },
          selections: {},
          schedule: {
            enabled: sourceKind === 'url',
            intervalSeconds: sourceKind === 'url' ? 21600 : null,
            nextDueAt: null,
            lastAttemptAt: null,
            lastSuccessAt: null,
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
        },
      },
    }),
    { mode: 0o600 },
  );
  const sourceDir = join(root, 'profiles', PROFILE, 'sources', '1');
  mkdirSync(sourceDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(sourceDir, 'source.yaml'), 'proxies: []\n', { mode: 0o600 });
  writeFileSync(
    join(sourceDir, 'source.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: sourceKind,
      location: sourceLocation,
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      statusCode: sourceKind === 'url' ? 200 : null,
      contentType: sourceKind === 'url' ? 'text/yaml' : null,
    }),
    { mode: 0o600 },
  );
  return { root, runtime };
}

async function withDaemon(fn, sourceKind = 'url') {
  const { root, runtime } = seed(sourceKind);
  const daemon = await startDaemon({
    instanceRoot: root,
    userConfigPath: join(root, 'user-config', 'clashtui.yaml'),
    env: { XDG_RUNTIME_DIR: runtime },
    handlers: {},
    now: () => new Date(NOW),
  });
  const client = new IpcClient({ socketPath: daemon.socketPath, token: daemon.token });
  try {
    return await fn(client, root);
  } finally {
    await daemon.stop();
  }
}

test('a schedule edit without expectedRevision is refused', async () => {
  await withDaemon(async (client) => {
    await assert.rejects(
      client.request('POST', `/v1/app/profiles/${PROFILE}/schedule`, {
        intervalSeconds: 600,
      }),
      (error) => error.code === 'invalid_request',
    );
  });
});

test('a stale schedule edit is rejected with revision_conflict', async () => {
  await withDaemon(async (client) => {
    await assert.rejects(
      client.request('POST', `/v1/app/profiles/${PROFILE}/schedule`, {
        intervalSeconds: 600,
        expectedRevision: 2,
      }),
      (error) => error.code === 'revision_conflict',
    );
  });
});

test('a current schedule edit succeeds and bumps the revision', async () => {
  await withDaemon(async (client) => {
    const result = await client.request('POST', `/v1/app/profiles/${PROFILE}/schedule`, {
      intervalSeconds: 600,
      expectedRevision: 3,
    });
    assert.equal(result.state, 'succeeded');
    assert.equal(result.revision, 4);
  });
});

test('disabling a schedule requires the current revision', async () => {
  await withDaemon(async (client) => {
    await assert.rejects(
      client.request('DELETE', `/v1/app/profiles/${PROFILE}/schedule`),
      (error) => error.code === 'invalid_request',
    );
    await assert.rejects(
      client.request('DELETE', `/v1/app/profiles/${PROFILE}/schedule?expectedRevision=1`),
      (error) => error.code === 'revision_conflict',
    );
    const result = await client.request(
      'DELETE',
      `/v1/app/profiles/${PROFILE}/schedule?expectedRevision=3`,
    );
    assert.equal(result.state, 'succeeded');
  });
});


test('a local file profile cannot be scheduled', async () => {
  await withDaemon(
    async (client) => {
      await assert.rejects(
        client.request('POST', `/v1/app/profiles/${PROFILE}/schedule`, {
          intervalSeconds: 600,
          expectedRevision: 3,
        }),
        (error) =>
          error.code === 'invalid_request' &&
          /URL subscription/.test(error.message),
      );
    },
    'file',
  );
});
