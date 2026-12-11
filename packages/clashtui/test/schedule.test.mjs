/**
 * Per-profile schedules: defaults, validation and catch-up (task 5.1).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  ProfileService,
  ScheduleError,
  ScheduleService,
  readStateV2,
  serializeStateV2,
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
const HOUR = 3_600_000;

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-schedule-${label}-`));
}

function schedule(overrides = {}) {
  return {
    enabled: false,
    intervalSeconds: null,
    nextDueAt: null,
    lastAttemptAt: null,
    lastSuccessAt: NOW,
    failureCount: 0,
    ...overrides,
  };
}

function record(profileId, name, scheduleValue = schedule()) {
  return {
    profileId,
    name,
    source: { kind: 'url', fingerprint: 'b'.repeat(64) },
    sourceRevision: 1,
    override: { kind: 'none', assetId: null },
    settings: {},
    selections: {},
    schedule: scheduleValue,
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

function seed(root, profiles = { [A]: record(A, 'alpha') }) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: null,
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

test('imports default remote schedules to six hours and local files to off', async () => {
  const root = tempRoot('defaults');
  seed(root, {});
  const service = new ProfileService(root, {
    controller: CONTROLLER,
    now: () => new Date(NOW),
    fetchUrl: async (url) => ({
      text: SOURCE,
      kind: 'url',
      location: url,
      fetchedAt: NOW,
      etag: 'etag-1',
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
      quota: null,
    }),
    readLocalFile: () => SOURCE,
  });
  const remote = await service.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://example.invalid/alpha' },
    operationId: op(1),
    expectedRevision: 1,
  });
  const local = await service.importProfile({
    name: 'local',
    source: { kind: 'file', path: '/tmp/local.yaml' },
    operationId: op(2),
    expectedRevision: 2,
  });
  const state = readStateV2(join(root, 'state', 'current.json'));
  const remoteSchedule = state.profiles[remote.profileId].schedule;
  assert.equal(remoteSchedule.enabled, true);
  assert.equal(remoteSchedule.intervalSeconds, 21_600);
  assert.equal(
    remoteSchedule.nextDueAt,
    new Date(Date.parse(NOW) + 6 * 3_600_000).toISOString(),
  );
  const localSchedule = state.profiles[local.profileId].schedule;
  assert.equal(localSchedule.enabled, false);
  assert.equal(localSchedule.intervalSeconds, null);
  assert.equal(localSchedule.nextDueAt, null);
});

test('schedules are independent, validated and disable clears the due time', async () => {
  const root = tempRoot('set');
  seed(root, {
    [A]: record(A, 'alpha', schedule({
      enabled: true,
      intervalSeconds: 21_600,
      nextDueAt: new Date(Date.parse(NOW) + 6 * HOUR).toISOString(),
    })),
    [B]: record(B, 'beta', schedule()),
  });
  const service = new ScheduleService(root, { now: () => new Date(NOW) });
  const short = await service.set({
    profileId: A,
    intervalSeconds: 3_600,
    expectedRevision: 1,
    operationId: op(1),
  });
  assert.equal(
    short.state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + HOUR).toISOString(),
  );
  const long = await service.set({
    profileId: B,
    intervalSeconds: 604_800,
    expectedRevision: 2,
    operationId: op(2),
  });
  assert.equal(
    long.state.profiles[B].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 604_800_000).toISOString(),
  );
  assert.equal(service.due(new Date(Date.parse(NOW) + 2 * HOUR).toISOString()).length, 1);
  assert.equal(
    service.due(new Date(Date.parse(NOW) + 2 * HOUR).toISOString())[0].profileId,
    A,
  );

  for (const invalid of [0, 299, 604_801, 1.5]) {
    await assert.rejects(
      service.set({
        profileId: A,
        intervalSeconds: invalid,
        expectedRevision: 3,
        operationId: op(3),
      }),
      (error) =>
        error instanceof ScheduleError && error.code === 'invalid_interval',
    );
  }
  const disabled = await service.disable({
    profileId: A,
    expectedRevision: 3,
    operationId: op(4),
  });
  assert.deepEqual(disabled.state.profiles[A].schedule, {
    enabled: false,
    intervalSeconds: null,
    nextDueAt: null,
    lastAttemptAt: null,
    lastSuccessAt: NOW,
    failureCount: 0,
  });
  assert.equal(service.due(new Date(Date.parse(NOW) + 2 * HOUR).toISOString()).length, 0);
  await assert.rejects(
    service.set({
      profileId: A,
      intervalSeconds: 3_600,
      expectedRevision: 1,
      operationId: op(5),
    }),
    /revision_conflict|expected revision/,
  );
});

test('restart catches up once, then waits for the next interval', async () => {
  const root = tempRoot('catchup');
  seed(root, {
    [A]: record(A, 'alpha', schedule({
      enabled: true,
      intervalSeconds: 3_600,
      nextDueAt: new Date(Date.parse(NOW) - 5 * HOUR).toISOString(),
    })),
  });
  const later = new Date(Date.parse(NOW) + HOUR).toISOString();
  const service = new ScheduleService(root, { now: () => new Date(later) });
  const due = service.due(later);
  assert.equal(due.length, 1, 'missed intervals collapse into one catch-up run');
  assert.equal(due[0].profileId, A);

  const success = await service.markSuccess({
    profileId: A,
    expectedRevision: 1,
    operationId: op(1),
    now: later,
  });
  assert.equal(success.state.profiles[A].schedule.lastSuccessAt, later);
  assert.equal(
    success.state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(later) + HOUR).toISOString(),
  );
  assert.equal(service.due(later).length, 0, 'the catch-up does not repeat');
});

test('failures back off with a bounded jitter and keep the interval', async () => {
  const root = tempRoot('backoff');
  seed(root, {
    [A]: record(A, 'alpha', schedule({
      enabled: true,
      intervalSeconds: 21_600,
      nextDueAt: NOW,
    })),
  });
  const service = new ScheduleService(root, {
    now: () => new Date(NOW),
    jitter: () => 0.5,
  });
  const first = await service.markFailure({
    profileId: A,
    expectedRevision: 1,
    operationId: op(1),
    now: NOW,
  });
  assert.equal(first.state.profiles[A].schedule.failureCount, 1);
  assert.equal(
    first.state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 60_000).toISOString(),
  );
  const second = await service.markFailure({
    profileId: A,
    expectedRevision: 2,
    operationId: op(2),
    now: NOW,
  });
  assert.equal(
    second.state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 120_000).toISOString(),
  );
  let state = second.state;
  for (let index = 2; index < 12; index += 1) {
    const next = await service.markFailure({
      profileId: A,
      expectedRevision: state.revision,
      operationId: op(index + 1),
      now: NOW,
    });
    state = next.state;
  }
  assert.equal(
    state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 60 * 60_000).toISOString(),
    'backoff caps at one hour',
  );
  assert.equal(state.profiles[A].schedule.intervalSeconds, 21_600);
  const success = await service.markSuccess({
    profileId: A,
    expectedRevision: state.revision,
    operationId: op(20),
    now: NOW,
  });
  assert.equal(success.state.profiles[A].schedule.failureCount, 0);
  assert.equal(
    success.state.profiles[A].schedule.nextDueAt,
    new Date(Date.parse(NOW) + 21_600_000).toISOString(),
  );
});
