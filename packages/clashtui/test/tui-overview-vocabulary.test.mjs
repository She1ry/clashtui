/**
 * The TUI separates four statements about the same row: the value is known,
 * the first read has not landed (`checking…`), the daemon could not obtain it
 * (`not reported`), or the thing does not exist for this profile (`n/a`).
 * `unknown` is reserved for a daemon that reports uncertainty.
 *
 * These cases pin the two rows that used to say `unknown` for structurally
 * different reasons, and the profile row marker that used to follow the wrong
 * profile.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  expiresValue,
  overviewModel,
  profileDetailView,
  profileRows,
  quotaValue,
  readStatus,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';

function statusOf(profiles, overrides = {}) {
  return readStatus({
    state: {
      revision: 7,
      activeProfileId: 'prof_active',
      activeGenerationId: 'gen_active',
      lastCommittedOperationId: null,
      updatedAt: NOW,
    },
    instance: { endpoints: { mixedPort: 7891 } },
    daemon: { pendingOperations: 0, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
    core: { state: 'running', version: 'v1.19.29' },
    profiles,
    ...overrides,
  });
}

test('the row marker follows the active profile, not the apply history', () => {
  const status = statusOf([
    { profileId: 'prof_old', name: 'old', apply: 'applied' },
    { profileId: 'prof_active', name: 'active', apply: 'applied' },
    { profileId: 'prof_saved', name: 'saved', apply: 'saved' },
  ]);
  const rows = profileRows(status);
  assert.deepEqual(
    rows.filter((row) => row.active).map((row) => row.profileId),
    ['prof_active'],
    'several profiles can be `applied`; only one is active',
  );
  assert.equal(rows[0].state, 'applied', 'the historical outcome is still shown');
});

test('the detail record never claims a running generation by itself', () => {
  // Two profiles can both say `applied` for their own reasons; only the shell's
  // status-derived override can name the generation that is actually running.
  const detail = profileDetailView({
    profileId: 'prof_old',
    name: 'old',
    sourceKind: 'url',
    sourceRevision: 3,
    active: 'applied',
    saved: { generationId: 'gen_old', revision: 3 },
  });
  assert.equal(detail.state, 'applied', 'its own outcome is honest');
  assert.equal(detail.savedGenerationId, 'gen_old');
  assert.equal(
    detail.activeGenerationId,
    null,
    'the record cannot know which generation runs; the shell supplies that',
  );
});

test('an unconfirmed switch is not reported as a plain applied one', () => {
  const status = statusOf([
    { profileId: 'prof_active', name: 'active', apply: 'unconfirmed' },
  ]);
  assert.equal(profileRows(status)[0].state, 'unconfirmed');

  const detail = profileDetailView({
    profileId: 'prof_active',
    name: 'active',
    sourceKind: 'url',
    sourceRevision: 2,
    active: 'unconfirmed',
    saved: { generationId: 'gen_active', revision: 2 },
  });
  assert.equal(detail.state, 'unconfirmed');
});

test('quota says n/a for a local file and not reported for a silent subscription', () => {
  const base = {
    usedBytes: null,
    totalBytes: null,
    expiresAt: null,
  };
  assert.equal(
    quotaValue({ profile: { sourceKind: 'file' }, quota: null }),
    'n/a (local file)',
    'a local file has no subscription quota',
  );
  assert.equal(
    quotaValue({ profile: { sourceKind: 'url' }, quota: null }),
    'not reported',
    'the daemon asked and the subscription carried none',
  );
  assert.equal(
    expiresValue({ profile: { sourceKind: 'file' }, quota: null }),
    'n/a (local file)',
  );
  assert.equal(
    expiresValue({
      profile: { sourceKind: 'url' },
      quota: { ...base, usedBytes: 1024, totalBytes: 2048 },
    }),
    'not reported',
    'a quota without an expiry date is not an unknown expiry',
  );
  assert.equal(
    quotaValue({
      profile: { sourceKind: 'url' },
      quota: { ...base, usedBytes: 1024, totalBytes: 2048 },
    }),
    '1.0 KiB / 2.0 KiB',
  );
});

test('a plan that does not describe TUN reports it as unavailable, not disabled', () => {
  const model = overviewModel({
    status: statusOf([{ profileId: 'prof_active', name: 'active', apply: 'applied' }]),
    statusLoaded: true,
    error: null,
    plan: null,
    mode: 'rule',
    connections: 0,
    detail: null,
    proxy: { group: null, node: null, delayMs: null, testedAt: null, stale: false },
    exit: null,
    activity: [],
    loadedAt: null,
  });
  assert.equal(model.tun.enabled, null);

  const planned = overviewModel({
    status: statusOf([{ profileId: 'prof_active', name: 'active', apply: 'applied' }]),
    statusLoaded: true,
    error: null,
    plan: {
      effect: 'reload',
      reasons: [],
      impacts: [],
      coreState: 'running',
      current: { mode: 'rule', mixedPort: 7891, httpPort: null, socksPort: null, tun: true },
      targetGenerationId: 'gen_active',
      expectedRevision: 7,
    },
    mode: 'rule',
    connections: 0,
    detail: null,
    proxy: { group: null, node: null, delayMs: null, testedAt: null, stale: false },
    exit: null,
    activity: [],
    loadedAt: null,
  });
  assert.equal(planned.tun.enabled, true);
});

test('traffic separates a rate, a pending sample and no measurement at all', () => {
  // No traffic in the snapshot: this daemon does not measure it. The rate rows
  // used to be hardcoded to null and printed `unknown`, which claims the daemon
  // was unsure about a number it never measured.
  const base = {
    statusLoaded: true,
    error: null,
    plan: null,
    mode: 'rule',
    connections: 0,
    detail: null,
    proxy: { group: null, node: null, delayMs: null, testedAt: null, stale: false },
    exit: null,
    activity: [],
    loadedAt: null,
  };
  const silent = statusOf([{ profileId: 'prof_active', name: 'active', apply: 'applied' }]);
  assert.equal(silent.traffic, null);
  const unmeasured = overviewModel({ ...base, status: silent });
  assert.equal(unmeasured.traffic.measured, false);
  assert.equal(unmeasured.traffic.downloadBps, null);

  // Present but one counter so far: a rate is not available yet, it is not absent.
  const pending = statusOf([{ profileId: 'prof_active', name: 'active', apply: 'applied' }], {
    traffic: { uploadBps: null, downloadBps: null, sampledAt: NOW },
  });
  const waiting = overviewModel({ ...base, status: pending });
  assert.equal(waiting.traffic.measured, true);
  assert.equal(waiting.traffic.downloadBps, null);

  const measured = statusOf([{ profileId: 'prof_active', name: 'active', apply: 'applied' }], {
    traffic: { uploadBps: 24_576, downloadBps: 1_310_720, sampledAt: NOW },
  });
  const live = overviewModel({ ...base, status: measured });
  assert.equal(live.traffic.measured, true);
  assert.equal(live.traffic.downloadBps, 1_310_720);
  assert.equal(live.traffic.uploadBps, 24_576);

  // A negative rate is not traffic; it must not be rendered as a number.
  const negative = statusOf([{ profileId: 'prof_active', name: 'active', apply: 'applied' }], {
    traffic: { uploadBps: -5, downloadBps: 1_310_720, sampledAt: NOW },
  });
  assert.equal(overviewModel({ ...base, status: negative }).traffic.uploadBps, null);
});
