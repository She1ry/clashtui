/**
 * Startup exit check in the production TUI
 * (`optimize-tui-daily-experience`, task 2.5).
 *
 * The contract, driven through the real `ProductionApp` over a recording fake
 * backend:
 *
 * - a launch with the capability fires exactly one `?fresh=1` check, and the
 *   answer becomes the recorded exit;
 * - a second launch fires its own (each TUI session needs a new measurement);
 * - page switches, resizes and re-renders never fire a second one;
 * - a result that arrives after the profile/generation changed keeps its old
 *   identity and is reported stale, not as the new profile's exit;
 * - nothing selects or tests a node as a side effect;
 * - the interface draws and stays navigable while the check is in flight;
 * - without the capability no check is started at all.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE_A = 'prof_111111111111111111111111';
const PROFILE_B = 'prof_222222222222222222222222';
const GEN_A = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';
const GEN_B = 'gen_bbbbbbbbbbbbbbbbbbbbbbbb';

function status(profileId, generationId, revision = 7) {
  return {
    instance: {
      instanceId: 'inst_0123456789abcdef01234567',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
    },
    state: {
      revision,
      activeProfileId: profileId,
      activeGenerationId: generationId,
      updatedAt: NOW,
    },
    profiles: [
      { profileId: PROFILE_A, name: 'alpha', apply: 'applied', savedGenerationId: GEN_A },
      { profileId: PROFILE_B, name: 'beta', apply: 'applied', savedGenerationId: GEN_B },
    ],
    daemon: { pendingOperations: 0, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
  };
}

function fakeBackend(options = {}) {
  const data = {
    status: status(PROFILE_A, GEN_A),
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/proxies': {
        proxies: {
          PROXY: { type: 'Selector', now: 'Los Angeles 01', all: ['Los Angeles 01', 'Tokyo 01'] },
        },
      },
      'GET /v1/app/profiles': [{ profileId: PROFILE_A, name: 'alpha' }],
      'GET /v1/operations?limit=100': { operations: [] },
      [`POST /v1/app/profiles/${PROFILE_A}/refresh`]: { outcome: 'applied_confirmed' },
      'GET /v1/app/ip?fresh=1': options.ip ?? {
        ip: '198.51.100.7',
        transport: 'proxy',
        consistent: true,
        provesProxyExit: true,
        sources: [{ sourceId: 'geo', target: 'geo.invalid', status: 'ok', ip: '198.51.100.7' }],
        regionStatus: 'reported',
        region: { country: '美国', city: '洛杉矶', sourceId: 'geo', approximate: true },
        fresh: true,
        cached: false,
      },
    },
  };
  const client = fixedIpcClient(data);
  return { client, data };
}

function app(client, capabilities = ['profiles.v1', 'exit-ip.fresh.v1']) {
  return React.createElement(ProductionApp, { client, capabilities });
}

function exitCalls(client) {
  return client.calls.filter((entry) => entry.path?.startsWith('/v1/app/ip'));
}

test('a launch fires one fresh check and shows the measured exit', async () => {
  const { client } = fakeBackend();
  const ui = await renderInteractive(app(client), 120, 36);
  try {
    const checks = exitCalls(client);
    assert.equal(checks.length, 1);
    assert.equal(checks[0].path, '/v1/app/ip?fresh=1');
    assert.match(ui.frame(), /IP\s+198\.51\.100\.7/);
  } finally {
    ui.close();
  }
});

test('a second launch checks again; page switches and resizes never do', async () => {
  const first = fakeBackend();
  const firstUi = await renderInteractive(app(first.client), 120, 36);
  try {
    assert.equal(exitCalls(first.client).length, 1);
    await firstUi.send('2');
    await firstUi.send('3');
    await firstUi.send('1');
    await firstUi.resize(100, 30);
    await firstUi.resize(120, 36);
    assert.equal(
      exitCalls(first.client).length,
      1,
      'navigation and resizing must not start another check',
    );
  } finally {
    firstUi.close();
  }

  const second = fakeBackend();
  const secondUi = await renderInteractive(app(second.client), 120, 36);
  try {
    // A new session needs its own measurement; a cached value from the previous
    // session is not this run's evidence.
    assert.equal(exitCalls(second.client).length, 1);
  } finally {
    secondUi.close();
  }
});

test('a late result keeps the identity it was started for and is marked stale', async () => {
  let resolveCheck;
  const pending = new Promise((resolve) => {
    resolveCheck = resolve;
  });
  const { client, data } = fakeBackend({ ip: () => pending });
  const ui = await renderInteractive(app(client), 120, 36);
  try {
    assert.equal(exitCalls(client).length, 1);
    // The profile changes while the check is in flight.
    data.status = status(PROFILE_B, GEN_B, 8);
    await ui.send('r');
    assert.doesNotMatch(ui.frame(), /旧数据/, 'nothing arrived yet');

    resolveCheck({
      ip: '198.51.100.7',
      transport: 'proxy',
      consistent: true,
      provesProxyExit: true,
      sources: [],
      regionStatus: 'not_reported',
      fresh: true,
      cached: false,
    });
    await ui.send('', 400);
    const frame = ui.frame();
    assert.match(frame, /IP\s+198\.51\.100\.7/, 'the value is kept');
    assert.match(
      frame,
      /检测\s+\d{2}:\d{2}:\d{2}Z · 旧数据/,
      'a result started for the previous generation must be labelled, not adopted',
    );
  } finally {
    ui.close();
  }
});

test('the check selects and tests no node', async () => {
  const { client } = fakeBackend();
  const ui = await renderInteractive(app(client), 120, 36);
  try {
    assert.equal(exitCalls(client).length, 1);
    const mutations = client.calls.filter(
      (entry) =>
        entry.method !== 'GET' &&
        (entry.path?.includes('/proxies/select') || entry.path?.includes('/proxies/test')),
    );
    assert.deepEqual(mutations, [], 'the startup check must not touch nodes');
  } finally {
    ui.close();
  }
});

test('the interface draws and stays navigable while the check is in flight', async () => {
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const { client } = fakeBackend({ ip: () => pending });
  const ui = await renderInteractive(app(client), 120, 36);
  try {
    const frame = ui.frame();
    assert.match(frame, /后台\s+在线/, 'the first frame must not wait for the probe');
    assert.match(frame, /机场\s+alpha/, 'the profile is visible while the check runs');
    await ui.send('2');
    assert.match(ui.frame(), /节点/, 'navigation works during the check');
  } finally {
    release({ ip: null, transport: 'proxy', consistent: null, sources: [] });
    ui.close();
  }
});

test('a daemon without the capability is never asked for a fresh check', async () => {
  const { client } = fakeBackend();
  const ui = await renderInteractive(app(client, ['profiles.v1', 'operations.v1']), 120, 36);
  try {
    assert.equal(
      exitCalls(client).length,
      0,
      'an unadvertised capability must not be assumed (a cached answer would look fresh)',
    );
    // The rest of the app still works.
    assert.match(ui.frame(), /后台\s+在线/);
    await ui.send('2');
    assert.match(ui.frame(), /节点/);
  } finally {
    ui.close();
  }
});

test('a failed check is recorded as a failure, not as an exit', async () => {
  const { client } = fakeBackend({
    ip: { error: { code: 'proxy_missing', message: 'proxy connect ECONNREFUSED' } },
  });
  const ui = await renderInteractive(app(client), 120, 36);
  try {
    assert.equal(exitCalls(client).length, 1);
    assert.match(ui.frame(), /IP\s+不可得/);
  } finally {
    ui.close();
  }
});
