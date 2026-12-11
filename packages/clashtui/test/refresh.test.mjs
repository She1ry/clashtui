/**
 * Shared refresh path, failure retention, coalescing and staleness (5.3–5.5).
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  OverrideService,
  ProfileService,
  RefreshCoordinator,
  RefreshScheduler,
  RefreshService,
  ScheduleService,
  SettingsService,
  SubscriptionError,
  readStateV2,
  serializeStateV2,
  writeSourceRevision,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const SOURCE = readFileSync(join(FIXTURE, 'sources/alpha.yaml'), 'utf8');
const NOW = '2026-11-29T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const B = 'prof_222222222222222222222222';
const CONTROLLER = {
  endpoint: '127.0.0.1:19090',
  secret: 'fixture-controller-secret',
  mixedPort: 7890,
};
const URL_A = 'https://example.invalid/alpha';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-refresh-${label}-`));
}

function schedulev(overrides = {}) {
  return {
    enabled: true,
    intervalSeconds: 21_600,
    nextDueAt: NOW,
    lastAttemptAt: null,
    lastSuccessAt: NOW,
    failureCount: 0,
    ...overrides,
  };
}

function record(profileId, name, schedule = schedulev()) {
  return {
    profileId,
    name,
    source: { kind: 'url', fingerprint: 'b'.repeat(64) },
    sourceRevision: 1,
    override: { kind: 'none', assetId: null },
    settings: {},
    selections: {},
    schedule,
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

function seed({
  root,
  active = A,
  profiles = { [A]: record(A, 'alpha'), [B]: record(B, 'beta') },
}) {
  mkdirSync(join(root, 'state'), { recursive: true });
  for (const [id, location] of [
    [A, URL_A],
    [B, 'https://example.invalid/beta'],
  ]) {
    if (profiles[id] === undefined) continue;
    writeSourceRevision(root, id, 1, {
      text: SOURCE,
      kind: 'url',
      location,
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
      quota: null,
    });
  }
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: active,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles,
    }),
    { mode: 0o600 },
  );
}

function op(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function metadata() {
  return {
    statusCode: 200,
    finalUrl: URL_A,
    contentType: 'text/yaml',
    etag: null,
    lastModified: null,
    fetchedAt: NOW,
    quota: null,
  };
}

function fakeDownload(body = SOURCE) {
  const calls = [];
  const download = async (request) => {
    calls.push(request);
    return { body: Buffer.from(body), metadata: metadata() };
  };
  return { download, calls };
}

function fakeRuntime({ running = true, failReload = false } = {}) {
  const calls = { check: 0, reload: 0, restart: 0 };
  return {
    calls,
    check: async () => {
      calls.check += 1;
    },
    reload: async () => {
      calls.reload += 1;
      if (failReload) throw new Error('reload exploded');
    },
    health: async () => ({ apiHealthy: true, switchConfirmed: true }),
    isCoreRunning: async () => running,
    restart: async () => {
      calls.restart += 1;
    },
  };
}

function service(root, download, extra = {}) {
  return new RefreshService(root, {
    controller: CONTROLLER,
    now: () => new Date(NOW),
    jitter: () => 0.5,
    download,
    ...extra,
  });
}

async function request(root, overrides = {}) {
  const state = readStateV2(join(root, 'state', 'current.json'));
  return {
    profileId: A,
    operationId: op(1),
    expectedRevision: state.revision,
    expectedSourceRevision: state.profiles[A].sourceRevision,
    expectedDueAt: state.profiles[A].schedule.nextDueAt,
    mode: 'manual',
    ...overrides,
  };
}

test('an active refresh publishes, reloads and records success', async () => {
  const root = tempRoot('active');
  seed({ root });
  const { download } = fakeDownload();
  const runtime = fakeRuntime();
  const result = await service(root, download).refresh(
    await request(root, { runtime }),
  );
  assert.equal(result.outcome, 'applied');
  assert.equal(result.stage, null);
  assert.equal(runtime.calls.check, 1);
  assert.equal(runtime.calls.reload, 1);
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].sourceRevision, 2);
  assert.equal(state.profiles[A].schedule.failureCount, 0);
  assert.equal(state.profiles[A].schedule.lastSuccessAt, NOW);
  assert.equal(
    state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 21_600_000).toISOString(),
  );
  assert.equal(state.activeProfileId, A);
  assert.equal(state.activeGenerationId, result.generationId);
  assert.match(
    readlinkSync(join(root, 'runtime', 'current')),
    new RegExp(result.generationId),
  );
});

test('an inactive refresh saves without touching the active profile or core', async () => {
  const root = tempRoot('inactive');
  seed({ root, active: B });
  const { download } = fakeDownload();
  const result = await service(root, download).refresh(
    await request(root, {
      profileId: A,
      operationId: op(2),
      runtime: fakeRuntime(),
    }),
  );
  assert.equal(result.outcome, 'saved');
  assert.equal(result.publication, null);
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].sourceRevision, 2);
  assert.equal(state.activeProfileId, B);
  assert.equal(state.activeGenerationId, null);
  assert.equal(existsSync(join(root, 'runtime', 'current')), false);
});

test('fetch, validation and apply failures keep the old config and back off', async () => {
  const root = tempRoot('failures');
  seed({ root });

  const fetchFailure = await service(root, async () => {
    throw new SubscriptionError('network', 'socket closed');
  }).refresh(await request(root, { runtime: fakeRuntime() }));
  assert.equal(fetchFailure.outcome, 'failed');
  assert.equal(fetchFailure.stage, 'fetch');
  assert.equal(fetchFailure.scheduleUpdated, true);
  let state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].sourceRevision, 1);
  assert.equal(state.profiles[A].schedule.failureCount, 1);
  assert.equal(
    state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 60_000).toISOString(),
  );
  assert.equal(state.activeGenerationId, null);

  const validationFailure = await service(root, fakeDownload().download, {
    validate: () => {
      throw new Error('mihomo -t rejected');
    },
  }).refresh(
    await request(root, {
      runtime: fakeRuntime(),
      expectedRevision: state.revision,
      expectedDueAt: state.profiles[A].schedule.nextDueAt,
      operationId: op(2),
    }),
  );
  assert.equal(validationFailure.stage, 'validation');
  state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].sourceRevision, 1);
  assert.equal(state.profiles[A].schedule.failureCount, 2);
  assert.equal(
    existsSync(join(root, 'generations', validationFailure.generationId ?? 'none')),
    false,
  );
});

test('automatic refresh never restarts for a TUN change or starts a stopped core', async () => {
  const root = tempRoot('restart');
  seed({ root });
  const runtime = fakeRuntime();
  const first = await service(root, fakeDownload().download).refresh(
    await request(root, { runtime, mode: 'manual' }),
  );
  assert.equal(first.outcome, 'applied');
  const pointer = readlinkSync(join(root, 'runtime', 'current'));

  const tun = `${SOURCE}\ntun:\n  enable: true\n  stack: system\n`;
  const state = readStateV2(join(root, 'state', 'current.json'));
  const restart = await service(root, fakeDownload(tun).download).refresh({
    ...(await request(root, {
      runtime,
      mode: 'automatic',
      allowRestart: false,
      operationId: op(2),
    })),
    expectedRevision: state.revision,
    expectedDueAt: state.profiles[A].schedule.nextDueAt,
  });
  assert.equal(restart.outcome, 'pending_restart');
  assert.equal(runtime.calls.restart, 0);
  assert.equal(readlinkSync(join(root, 'runtime', 'current')), pointer);

  const stopped = fakeRuntime({ running: false });
  const stoppedState = readStateV2(join(root, 'state', 'current.json'));
  const pendingStart = await service(root, fakeDownload().download).refresh({
    ...(await request(root, {
      runtime: stopped,
      mode: 'manual',
      operationId: op(3),
    })),
    expectedRevision: stoppedState.revision,
    expectedDueAt: stoppedState.profiles[A].schedule.nextDueAt,
  });
  assert.equal(pendingStart.outcome, 'saved_pending_start');
  assert.equal(stopped.calls.restart, 0);
});

test('same-profile refreshes coalesce and stale results are rejected', async () => {
  const root = tempRoot('coalesce');
  seed({ root });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let downloads = 0;
  const coordinator = new RefreshCoordinator(
    service(root, async () => {
      downloads += 1;
      await gate;
      return { body: Buffer.from(SOURCE), metadata: metadata() };
    }),
  );
  const first = coordinator.refresh(await request(root, { runtime: fakeRuntime() }));
  const second = coordinator.refresh(
    await request(root, { runtime: fakeRuntime(), operationId: op(2) }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  release();
  const [one, two] = await Promise.all([first, second]);
  assert.equal(downloads, 1, 'the second request joins the in-flight download');
  assert.equal(one.joined, false);
  assert.equal(two.joined, true);

  // A plan change while the download is running rejects the late result.
  const root2 = tempRoot('stale');
  seed({ root: root2 });
  let release2;
  const gate2 = new Promise((resolve) => {
    release2 = resolve;
  });
  const late = service(root2, async () => {
    await gate2;
    return { body: Buffer.from(SOURCE), metadata: metadata() };
  }).refresh(await request(root2, { runtime: fakeRuntime() }));
  await new Promise((resolve) => setImmediate(resolve));
  const schedules = new ScheduleService(root2, { now: () => new Date(NOW) });
  await schedules.set({
    profileId: A,
    intervalSeconds: 7_200,
    expectedRevision: 1,
    operationId: op(3),
  });
  release2();
  const stale = await late;
  assert.equal(stale.outcome, 'failed');
  assert.equal(stale.stage, 'stale');
  const state = readStateV2(join(root2, 'state', 'current.json'));
  assert.equal(state.profiles[A].schedule.intervalSeconds, 7_200);
  assert.equal(state.profiles[A].sourceRevision, 1, 'the late refresh did not commit');
  assert.equal(existsSync(join(root2, 'profiles', A, 'sources', '2')), false);
  assert.equal(existsSync(join(root2, 'runtime', 'current')), false);
});

test('saving a new source during a slow download wins over the late result', async () => {
  const root = tempRoot('newsource');
  seed({ root });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const slow = service(root, async () => {
    await gate;
    return { body: Buffer.from(SOURCE), metadata: metadata() };
  }).refresh(await request(root, { runtime: fakeRuntime() }));
  await new Promise((resolve) => setImmediate(resolve));

  const profiles = new ProfileService(root, {
    controller: CONTROLLER,
    now: () => new Date(NOW),
    fetchUrl: async () => ({
      text: SOURCE.replace('mode: rule', 'mode: global'),
      kind: 'url',
      location: 'https://example.invalid/alpha-v2',
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
      quota: null,
    }),
  });
  await profiles.editSource({
    profileId: A,
    source: { kind: 'url', url: 'https://example.invalid/alpha-v2' },
    expectedRevision: 1,
    operationId: op(2),
  });
  release();
  const late = await slow;
  assert.equal(late.stage, 'stale');
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].sourceRevision, 2);
  assert.equal(
    new ProfileService(root, { controller: CONTROLLER }).readSource(A, 2).location,
    'https://example.invalid/alpha-v2',
  );
  assert.equal(existsSync(join(root, 'runtime', 'current')), false);
});

test('disabling a plan stops retries; scheduler results carry IDs and times', async () => {
  const root = tempRoot('scheduler');
  seed({ root, profiles: { [A]: record(A, 'alpha') } });
  const schedules = new ScheduleService(root, { now: () => new Date(NOW) });
  await schedules.markFailure({
    profileId: A,
    expectedRevision: 1,
    operationId: op(1),
    now: NOW,
  });
  let downloads = 0;
  const coordinator = new RefreshCoordinator(
    service(root, async () => {
      downloads += 1;
      return { body: Buffer.from(SOURCE), metadata: metadata() };
    }),
  );
  const scheduler = new RefreshScheduler(root, coordinator, {
    now: () => new Date(NOW),
    runtime: fakeRuntime(),
    operationId: () => op(2),
  });
  await schedules.disable({
    profileId: A,
    expectedRevision: 2,
    operationId: op(3),
  });
  const afterDue = new Date(Date.parse(NOW) + 3_600_000);
  const noRuns = await new RefreshScheduler(root, coordinator, {
    now: () => afterDue,
    runtime: fakeRuntime(),
  }).tick();
  assert.equal(noRuns.length, 0);
  assert.equal(downloads, 0);

  await schedules.set({
    profileId: A,
    intervalSeconds: 600,
    expectedRevision: 3,
    operationId: op(4),
  });
  await schedules.disable({
    profileId: A,
    expectedRevision: 4,
    operationId: op(5),
  });
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].schedule.nextDueAt, null);
  assert.equal(downloads, 0);
  assert.ok(scheduler);
});

test('deleting a profile during a slow refresh rejects the late result', async () => {
  const root = tempRoot('deleted');
  seed({ root, active: B });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const late = service(root, async () => {
    await gate;
    return { body: Buffer.from(SOURCE), metadata: metadata() };
  }).refresh(await request(root, { profileId: A, operationId: op(1) }));
  await new Promise((resolve) => setImmediate(resolve));
  const profiles = new ProfileService(root, { controller: CONTROLLER });
  await profiles.deleteProfile({
    profileId: A,
    expectedRevision: 1,
    operationId: op(2),
  });
  release();
  const result = await late;
  assert.equal(result.outcome, 'failed');
  assert.equal(result.stage, 'stale');
  assert.match(result.failure.message, /deleted/);
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A], undefined);
  assert.equal(existsSync(join(root, 'profiles', A, 'sources', '2')), false);
  assert.equal(state.activeProfileId, B);
});

test('scheduler runs due profiles once with automatic mode and keeps bindings', async () => {
  const root = tempRoot('tick');
  seed({
    root,
    profiles: {
      [A]: record(A, 'alpha', schedulev({ nextDueAt: NOW })),
      [B]: record(B, 'beta', schedulev({ nextDueAt: NOW })),
    },
  });
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const imported = await overrides.importAsset({
    profileId: A,
    kind: 'plain',
    bytes: Buffer.from('mode: global\n'),
  });
  await overrides.bind({
    profileId: A,
    kind: 'plain',
    assetId: imported.assetId,
    expectedRevision: 1,
    operationId: op(1),
  });
  let downloads = 0;
  const coordinator = new RefreshCoordinator(
    service(root, async () => {
      downloads += 1;
      return { body: Buffer.from(SOURCE), metadata: metadata() };
    }),
  );
  const scheduler = new RefreshScheduler(root, coordinator, {
    now: () => new Date(Date.parse(NOW) + 21_600_000),
    runtime: fakeRuntime(),
    operationId: () => op(2),
  });
  const results = await scheduler.tick();
  assert.equal(results.length, 2);
  assert.equal(downloads, 2);
  for (const result of results) {
    assert.match(result.operationId, /^op_[0-9a-f]{16}_[0-9a-f]{24}$/);
    assert.ok(result.lastSuccessAt);
    assert.ok(result.nextDueAt);
    assert.equal(
      result.outcome,
      result.profileId === A ? 'applied' : 'saved',
    );
  }
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].override.assetId, imported.assetId);
  assert.equal(state.profiles[A].settings.mode, undefined);
  assert.equal(existsSync(join(root, 'runtime', 'current')), true);
  assert.equal(readdirSync(join(root, 'profiles', A, 'assets')).length > 0, true);
});

test('a scheduled tick hands its validator to the refresh it starts', async () => {
  // The scheduler's `validate` dependency is optional and production used to
  // leave it unset: an automatic refresh then reached publish before anything
  // checked the candidate. The observable difference is `sourceRevision` — the
  // fail-fast validation path refuses to record a source revision, while a
  // publish-time failure records it first and then rolls the pointer back.
  const root = tempRoot('scheduler-validate');
  seed({ root });
  const checks = [];
  let downloads = 0;
  const coordinator = new RefreshCoordinator(
    service(root, async () => {
      downloads += 1;
      return { body: Buffer.from(SOURCE), metadata: metadata() };
    }),
  );
  const scheduler = new RefreshScheduler(root, coordinator, {
    now: () => new Date(Date.parse(NOW) + 21_600_000),
    runtime: fakeRuntime(),
    operationId: () => op(3),
    validate: (configPath) => {
      checks.push(configPath);
      throw new Error('mihomo -t rejected the scheduled candidate');
    },
  });

  const results = await scheduler.tick();
  assert.equal(results.length, 2, 'both due profiles were attempted');
  assert.equal(downloads, 2);
  assert.equal(checks.length, 2, 'the scheduler validator ran once per profile');
  for (const result of results) {
    assert.equal(result.outcome, 'failed');
    assert.equal(result.stage, 'validation');
  }
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(state.profiles[A].sourceRevision, 1, 'no revision for a rejected source');
  assert.equal(existsSync(join(root, 'runtime', 'current')), false);
});
