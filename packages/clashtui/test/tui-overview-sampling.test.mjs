/**
 * The overview's local observation loop
 * (`optimize-tui-daily-experience`, task 3.5).
 *
 * While the overview is open the shell samples the daemon's own status:
 *
 * - once immediately, then every five seconds;
 * - never two reads at once, so a slow daemon cannot make the loop stack up;
 * - a failed read keeps the last snapshot on screen and marks it old;
 * - the loop stops when the page is left, and a late answer does not restart
 *   it;
 * - it never measures the public egress: the only exit check is the one that
 *   runs at launch.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function statusSnapshot(sampledAt = NOW) {
  return {
    instance: {
      instanceId: 'inst_0123456789abcdef01234567',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
    },
    state: { revision: 4, activeProfileId: PROFILE, activeGenerationId: GEN, updatedAt: NOW },
    profiles: [{ profileId: PROFILE, name: 'alpha', apply: 'applied', savedGenerationId: GEN }],
    daemon: { pendingOperations: 0, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
    traffic: { uploadBps: 24_576, downloadBps: 1_310_720, connections: 12, sampledAt },
  };
}

/**
 * A backend whose `status` read is controlled by the test: it records every
 * call and can be made slow or failing mid-run.
 */
function backend() {
  const control = {
    calls: [],
    inFlight: 0,
    overlaps: 0,
    delayMs: 0,
    fail: false,
  };
  const client = fixedIpcClient({
    status: statusSnapshot(),
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': { connections: [] },
      'GET /v1/app/profiles': [{ profileId: PROFILE, name: 'alpha' }],
      [`GET /v1/app/profiles/${PROFILE}`]: {
        profileId: PROFILE,
        name: 'alpha',
        sourceKind: 'url',
        sourceRevision: 4,
        saved: { generationId: GEN },
        active: 'applied',
        overrideKind: 'plain',
        schedule: { enabled: false },
        metadata: {},
      },
      [`GET /v1/app/profiles/${PROFILE}/activation-plan`]: {
        effect: 'reload',
        reasons: [],
        impacts: [],
        coreState: 'running',
        current: { mode: 'rule', mixedPort: 7890, tun: false },
        targetGenerationId: GEN,
        expectedRevision: 4,
      },
      'GET /v1/app/proxies': { proxies: { PROXY: { type: 'Selector', now: 'A', all: ['A'] } } },
      'GET /v1/operations?limit=100': { operations: [] },
    },
  });
  client.status = async () => {
    control.calls.push(Date.now());
    if (control.inFlight > 0) control.overlaps += 1;
    control.inFlight += 1;
    try {
      if (control.delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, control.delayMs));
      }
      if (control.fail) throw new Error('status read failed');
      return control.snapshot ?? statusSnapshot();
    } finally {
      control.inFlight -= 1;
    }
  };
  control.client = client;
  return control;
}

async function withOverview(control, fn, options = {}) {
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client: control.client,
      columns: 100,
      rows: 30,
      now: () => new Date(NOW),
      sampleIntervalMs: options.sampleIntervalMs,
    }),
    100,
    30,
  );
  try {
    return await fn(ui);
  } finally {
    ui.close();
  }
}

test('the first sample is immediate and the cadence is five seconds', async () => {
  const control = backend();
  await withOverview(control, async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(control.calls.length, 1, 'the page sampled on entry');
    await new Promise((resolve) => setTimeout(resolve, 5_600));
    assert.equal(control.calls.length, 2, 'the second sample came five seconds later');
    // The observation is local: no public measurement rides on the cadence.
    const exitCalls = control.client.calls.filter((call) => call.path.startsWith('/v1/app/ip'));
    assert.deepEqual(exitCalls, []);
  });
});

test('a slow sample never overlaps the next one', async () => {
  const control = backend();
  control.delayMs = 400;
  await withOverview(
    control,
    async (ui) => {
      // Four cadences' worth of time with reads that each take longer than one
      // cadence: the loop must serialise them instead of stacking.
      await new Promise((resolve) => setTimeout(resolve, 900));
      assert.equal(control.overlaps, 0, 'two status reads were in flight at once');
      assert.equal(control.calls.length >= 2, true);
      assert.match(ui.frame(), /12\.4 KiB\/s|1\.2 MiB\/s|下载/);
    },
    { sampleIntervalMs: 120 },
  );
});

test('a failed sample keeps the last snapshot and marks it old', async () => {
  const control = backend();
  await withOverview(
    control,
    async (ui) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.match(ui.frame(), /样本\s+12:00:00Z/);
      control.fail = true;
      await new Promise((resolve) => setTimeout(resolve, 500));
      const frame = ui.frame();
      assert.match(frame, /样本\s+12:00:00Z · 旧/, 'the kept sample is labelled old');
      assert.match(frame, /1\.3 MiB\/s|下载/, 'the last snapshot is still on screen');
    },
    { sampleIntervalMs: 120 },
  );
});

test('leaving the page stops the loop and a late answer does not revive it', async () => {
  const control = backend();
  control.delayMs = 300;
  await withOverview(
    control,
    async (ui) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const sampled = control.calls.length;
      assert.equal(sampled, 1);
      // Leave while the read is still in flight.
      await ui.send('2', 250);
      const after = control.calls.length;
      await new Promise((resolve) => setTimeout(resolve, 700));
      assert.equal(
        control.calls.length,
        after,
        'the loop kept reading the daemon after the page was left',
      );
      assert.match(ui.frame(), /节点/, 'the app moved on');
    },
    { sampleIntervalMs: 120 },
  );
});

test('an old sample is labelled old even when the read succeeds', async () => {
  const control = backend();
  // The daemon keeps answering, but its snapshot stopped advancing.
  control.snapshot = statusSnapshot('2026-11-30T11:59:30.000Z');
  await withOverview(
    control,
    async (ui) => {
      await new Promise((resolve) => setTimeout(resolve, 250));
      assert.match(ui.frame(), /样本\s+11:59:30Z · 旧/);
    },
    { sampleIntervalMs: 120 },
  );
});
