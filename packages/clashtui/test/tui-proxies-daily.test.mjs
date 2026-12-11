/**
 * The compact node list on the daily proxies page
 * (`optimize-tui-daily-experience`, task 3.3).
 *
 * The visit controller already owns "one probe per visit"; this test proves the
 * daily list is wired to it and to the existing select action, at the compact
 * tier where the approved frame is just the list:
 *
 * - entering submits one no-wait round for the group that was current on entry;
 * - moving the cursor never selects and never starts a round;
 * - Enter selects exactly the focused node and the cursor keeps its identity
 *   across the reload that follows;
 * - switching groups submits nothing and shows the new group untested, even if
 *   the previous group's result arrives afterwards.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

const ROUND = {
  operationId: 'op_0123456789abcdef01234567',
  state: 'accepted',
  profileId: PROFILE,
  generationId: GEN,
  group: 'PROXY',
  acceptedAt: NOW,
};

function backend() {
  return fixedIpcClient({
    status: {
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
    },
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
      'GET /v1/app/proxies': {
        proxies: {
          PROXY: { type: 'Selector', now: 'Los Angeles 01', all: ['Los Angeles 01', 'Tokyo 01'] },
          AUTO: { type: 'URLTest', now: 'Tokyo 01', all: ['Tokyo 01'] },
        },
      },
      'POST /v1/app/proxies/test': (body) =>
        body !== null && body.noWait === true
          ? ROUND
          : {
              operationId: null,
              profileId: PROFILE,
              generationId: GEN,
              group: 'PROXY',
              startedAt: NOW,
              finishedAt: NOW,
              measurements: [
                { target: { key: 'PROXY/Los Angeles 01', name: 'Los Angeles 01' }, status: 'ok', delayMs: 42 },
                { target: { key: 'PROXY/Tokyo 01', name: 'Tokyo 01' }, status: 'ok', delayMs: 187 },
              ],
              complete: true,
              skipped: [],
            },
      'POST /v1/app/proxies/select': { verified: true },
      'GET /v1/operations?limit=100': { operations: [] },
      'GET /v1/operations/op_0123456789abcdef01234567': {
        operation: {
          operationId: 'op_0123456789abcdef01234567',
          state: 'succeeded',
          finishedAt: NOW,
          result: {
            measurements: [
              { target: { key: 'PROXY/Los Angeles 01', name: 'Los Angeles 01' }, status: 'ok', delayMs: 42 },
              { target: { key: 'PROXY/Tokyo 01', name: 'Tokyo 01' }, status: 'ok', delayMs: 187 },
            ],
          },
          error: null,
        },
      },
    },
  });
}

async function withProxies(fn) {
  const client = backend();
  const ui = await renderInteractive(
    React.createElement(ProductionApp, { client, columns: 60, rows: 18, now: () => new Date(NOW) }),
    60,
    18,
  );
  try {
    await ui.send('2', 400);
    return await fn(ui, client);
  } finally {
    ui.close();
  }
}

const probes = (client) =>
  client.calls.filter((call) => call.method === 'POST' && call.path === '/v1/app/proxies/test');
const selections = (client) =>
  client.calls.filter((call) => call.method === 'POST' && call.path === '/v1/app/proxies/select');

function focusedRow(ui) {
  return ui.lines().find((line) => /^>/.test(line)) ?? '';
}

test('entering the compact page submits one no-wait round and shows its results', async () => {
  await withProxies(async (ui, client) => {
    const sent = probes(client);
    assert.equal(sent.length, 1, JSON.stringify(client.calls.map((call) => call.path)));
    assert.equal(sent[0].body.noWait, true);
    assert.equal(sent[0].body.group, 'PROXY');

    // The list is the only thing on this tier: both nodes, untested.
    assert.match(ui.frame(), /Los Angeles 01/);
    assert.match(ui.frame(), /Tokyo 01/);
    assert.match(ui.frame(), /未测速/);

    // Polling converges the accepted operation into the list.
    await new Promise((resolve) => setTimeout(resolve, 1300));
    const frame = ui.frame();
    assert.match(frame, /42 ms/, `measurements never reached the list:\n${frame}`);
    assert.match(frame, /187 ms/);
  });
});

test('moving the cursor never selects; Enter selects the focused node', async () => {
  await withProxies(async (ui, client) => {
    assert.deepEqual(selections(client), []);
    await ui.send('j', 200);
    const focused = focusedRow(ui);
    assert.match(focused, /Tokyo 01/, `the cursor did not move:\n${ui.frame()}`);
    assert.deepEqual(selections(client), [], 'moving must not select');

    await ui.send('\r', 400);
    const chosen = selections(client);
    assert.equal(chosen.length, 1, JSON.stringify(client.calls.map((call) => call.path)));
    assert.deepEqual(chosen[0].body, { group: 'PROXY', node: 'Tokyo 01' });
  });
});

test('the cursor keeps its identity across the reload after a selection', async () => {
  await withProxies(async (ui, client) => {
    await ui.send('j', 200);
    assert.match(focusedRow(ui), /Tokyo 01/);
    const reads = client.calls.filter(
      (call) => call.method === 'GET' && call.path === '/v1/app/proxies',
    ).length;
    await ui.send('\r', 450);
    // The selection reloads the catalogue …
    const later = client.calls.filter(
      (call) => call.method === 'GET' && call.path === '/v1/app/proxies',
    ).length;
    assert.equal(later > reads, true, 'the catalogue was not reloaded');
    // … and the cursor is still the node that was chosen, not the group default.
    assert.match(focusedRow(ui), /Tokyo 01/, `the cursor jumped:\n${ui.frame()}`);
  });
});

test('switching groups submits nothing and shows the new group untested', async () => {
  await withProxies(async (ui, client) => {
    await new Promise((resolve) => setTimeout(resolve, 1300));
    assert.match(ui.frame(), /42 ms/);
    const before = probes(client).length;

    await ui.send(']', 400);
    assert.equal(probes(client).length, before, 'switching groups must not start a round');
    assert.deepEqual(selections(client), [], 'switching groups must not select');
    const frame = ui.frame();
    assert.match(frame, /AUTO · 自动选择/, `the group did not change:\n${frame}`);
    assert.match(frame, /未测速/, 'the new group must not inherit the old measurements');
    assert.doesNotMatch(frame, /42 ms/, 'a measurement from another group leaked in');
  });
});

test('a late result for the group left behind never marks the new group tested', async () => {
  await withProxies(async (ui, client) => {
    // Leave immediately: the visit is still pending when the group changes.
    await ui.send(']', 350);
    assert.match(ui.frame(), /AUTO · 自动选择/);
    await new Promise((resolve) => setTimeout(resolve, 1400));
    const frame = ui.frame();
    assert.doesNotMatch(frame, /42 ms|187 ms/, `stale measurements leaked:\n${frame}`);
    assert.match(frame, /未测速/);
    // Only the entry round was ever sent.
    assert.equal(probes(client).length, 1);
  });
});
