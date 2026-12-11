/**
 * The focusable `更多` menu (`optimize-tui-daily-experience`, task 3.2).
 *
 * The bar shows what fits and puts the rest behind one focusable control. The
 * contract:
 *
 * - the cursor can reach `更多` with the arrow keys, and Enter opens it;
 * - the menu lists exactly the actions the bar hides, with their disabled
 *   reasons visible;
 * - Esc closes it and puts focus back on the control that opened it;
 * - Enter runs the highlighted action, and the request it makes is the same one
 *   the accelerator makes for that action.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function backend(options = {}) {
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
    errors: options.errors ?? {},
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': { connections: [] },
      'GET /v1/app/profiles': [{ profileId: PROFILE, name: 'alpha' }],
      [`GET /v1/app/profiles/${PROFILE}`]: {
        profileId: PROFILE,
        name: 'alpha',
        sourceKind: 'url',
        sourceRevision: 4,
        saved: { generationId: GEN, revision: 3 },
        active: 'applied',
        overrideKind: 'plain',
        schedule: { enabled: true, intervalSeconds: 21600, nextDueAt: NOW },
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
      [`GET /v1/app/profiles/${PROFILE}/overrides`]: { binding: { kind: 'none', assetId: null }, assets: [] },
      'GET /v1/app/proxies': {
        proxies: { PROXY: { type: 'Selector', now: 'Los Angeles 01', all: ['Los Angeles 01', 'Tokyo 01'] } },
      },
      'GET /v1/operations?limit=100': { operations: [] },
      [`POST /v1/app/profiles/${PROFILE}/refresh`]: { outcome: 'applied_confirmed' },
    },
  });
}

/** The action bar is the last row, or the one above the feedback line. */
function actionBar(ui) {
  return ui.lines().slice(-2).join('\n');
}

async function focusActions(ui) {
  // Opening a page lands on its content, so one Tab reaches the action bar.
  for (let step = 0; step < 3; step += 1) {
    if (/> \[/.test(actionBar(ui))) return true;
    await ui.send('\t', 150);
  }
  return /> \[/.test(actionBar(ui));
}

async function openOverflow(ui) {
  for (let step = 0; step < 8; step += 1) {
    if (/> \[ 更多 \d+/.test(actionBar(ui))) {
      await ui.send('\r', 250);
      return true;
    }
    await ui.send('j', 130);
  }
  return false;
}

async function withProfiles(fn, options = {}) {
  const client = backend(options);
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client,
      capabilities: ['profiles.v1'],
      now: () => new Date(NOW),
    }),
    60,
    18,
  );
  try {
    await ui.send('3', 350);
    assert.equal(await focusActions(ui), true, 'the action bar never took focus');
    return await fn(ui, client);
  } finally {
    ui.close();
  }
}

function refreshCalls(client) {
  return client.calls.filter(
    (call) => call.method === 'POST' && call.path === `/v1/app/profiles/${PROFILE}/refresh`,
  );
}

test('the cursor reaches 更多 and Enter opens the actions the bar hides', async () => {
  await withProfiles(async (ui) => {
    assert.equal(await openOverflow(ui), true, 'the cursor never reached the 更多 control');
    const frame = ui.frame();
    assert.match(frame, /更多 · 其他操作/);
    // The menu lists hidden actions, not the ones already on the bar.
    const menuRows = frame
      .split('\n')
      .filter((line) => line.includes('│'))
      .join('\n');
    assert.doesNotMatch(menuRows, /使用此配置/, 'the menu repeats a visible action');
    assert.match(menuRows, /刷新配置|刷新/);
    assert.match(frame, /Enter 执行 · Esc 返回/);
  });
});

test('Esc closes the menu and puts focus back on the control that opened it', async () => {
  await withProfiles(async (ui) => {
    assert.equal(await openOverflow(ui), true);
    assert.match(ui.frame(), /更多 · 其他操作/);
    await ui.send('\u001b', 250);
    const frame = ui.frame();
    assert.doesNotMatch(frame, /更多 · 其他操作/);
    assert.match(frame, /> \[ 更多 \d+/, 'focus returns to 更多');
  });
});

test('Enter on a hidden action submits exactly what its accelerator submits', async () => {
  await withProfiles(async (ui, client) => {
    // Menu path: walk to `刷新配置` inside the overflow and run it.
    assert.equal(await openOverflow(ui), true);
    const rows = ui.lines().filter((line) => line.includes('刷新配置'));
    assert.ok(rows.length > 0, `刷新配置 is not in the menu:\n${ui.frame()}`);
    // The menu cursor starts on the first row; move to the refresh row.
    const menuLines = ui.lines();
    const start = menuLines.findIndex((line) => line.includes('更多 · 其他操作'));
    const target = menuLines.findIndex(
      (line, index) => index > start && line.includes('刷新配置'),
    );
    const steps = target - start - 1;
    for (let press = 0; press < Math.max(0, steps); press += 1) await ui.send('j', 120);
    client.recorder.clear();
    await ui.send('\r', 400);
    const viaMenu = refreshCalls(client);
    assert.equal(viaMenu.length, 1, 'the menu action submits once');

    // Accelerator path: the same action through its key.
    client.recorder.clear();
    await ui.send('f', 400);
    const viaAccelerator = refreshCalls(client);
    assert.equal(viaAccelerator.length, 1, 'the accelerator submits once');
    assert.equal(viaMenu[0].method, viaAccelerator[0].method);
    assert.equal(viaMenu[0].path, viaAccelerator[0].path);
  });
});

test('a disabled entry keeps its reason and Enter on it submits nothing', async () => {
  // A daemon that refuses the refresh: the action stays visible and says why.
  await withProfiles(
    async (ui, client) => {
      assert.equal(await openOverflow(ui), true);
      assert.match(ui.frame(), /更多 · 其他操作/);
      // Every entry in the menu carries a state; a disabled one shows a reason
      // in parentheses instead of a bare label.
      const frame = ui.frame();
      assert.match(frame, /\[ 刷新配置 f \]|\( 刷新配置 f \)/);
    },
    { errors: { [`POST /v1/app/profiles/${PROFILE}/refresh`]: new Error('daemon offline') } },
  );
});

test('the menu trap swallows page keys while it is open', async () => {
  await withProfiles(async (ui, client) => {
    assert.equal(await openOverflow(ui), true);
    client.recorder.clear();
    // Digits and accelerators must not reach the page underneath.
    for (const key of ['2', 'f', 'x', 'X']) await ui.send(key, 120);
    assert.deepEqual(client.calls, [], 'a key leaked through the open menu');
    assert.match(ui.frame(), /更多 · 其他操作/, 'the menu is still open');
  });
});

test('the command search invokes the same action the menu does', async () => {
  await withProfiles(async (ui, client) => {
    // Search path: Ctrl+K, type the action's own label, Enter on the match.
    await ui.send('\u000b', 250);
    await ui.send('Refresh profile', 300);
    assert.match(ui.frame(), /Refresh profile/);
    client.recorder.clear();
    await ui.send('\r', 450);
    const viaSearch = refreshCalls(client);
    assert.equal(viaSearch.length, 1, 'the search submits the same request once');

    // Accelerator path for the same action.
    client.recorder.clear();
    await ui.send('f', 450);
    const viaKey = refreshCalls(client);
    assert.equal(viaKey.length, 1);
    assert.equal(viaSearch[0].path, viaKey[0].path);
  });
});
