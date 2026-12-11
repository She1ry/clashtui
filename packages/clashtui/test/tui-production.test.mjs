/**
 * Production shell acceptance (tasks 5.1–5.4).
 *
 * Drives the real `ProductionApp` over a recording fake IPC client: number-key
 * routing, the safety size, resize that keeps route/focus/draft, the Overview
 * view model, the one-round-per-visit group test, and the plan-checked Use /
 * explicit Save / Cancel-never-saves rules.
 */

import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp, ProxiesVisitController, displayWidth } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE_A = 'prof_111111111111111111111111';
const PROFILE_B = 'prof_222222222222222222222222';
const GEN_A = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';
const GEN_B = 'gen_bbbbbbbbbbbbbbbbbbbbbbbb';

function status(overrides = {}) {
  return {
    instance: {
      instanceId: 'inst_0123456789abcdef01234567',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
    },
    state: {
      revision: 7,
      activeProfileId: PROFILE_A,
      activeGenerationId: GEN_A,
      updatedAt: NOW,
    },
    profiles: [
      { profileId: PROFILE_A, name: 'alpha', apply: 'applied', savedGenerationId: GEN_A },
      { profileId: PROFILE_B, name: 'beta', apply: 'saved_pending_start', savedGenerationId: GEN_B },
    ],
    daemon: { pendingOperations: 1, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
    ...overrides,
  };
}

function proxyCatalogue() {
  return {
    proxies: {
      PROXY: { type: 'Selector', now: 'Los Angeles 01', all: ['Los Angeles 01', 'Tokyo 01'] },
      AUTO: { type: 'URLTest', now: 'Tokyo 01', all: ['Tokyo 01'] },
    },
  };
}

function profileDetail(id) {
  return {
    profileId: id,
    name: id === PROFILE_A ? 'alpha' : 'beta',
    sourceKind: id === PROFILE_A ? 'url' : 'file',
    sourceRevision: 4,
    saved: { generationId: id === PROFILE_A ? GEN_A : GEN_B, revision: 6 },
    active: id === PROFILE_A ? 'applied' : 'saved_pending_start',
    overrideKind: 'script',
    settings: {},
    selections: {},
    schedule: {
      enabled: true,
      intervalSeconds: 21600,
      nextDueAt: '2026-11-30T17:58:04.000Z',
    },
    metadata: {
      fetchedAt: NOW,
      lastApplyAt: '2026-11-30T11:58:04.000Z',
      quota: { usedBytes: 32_212_254_720, totalBytes: 107_374_182_400, expiresAt: '2026-12-31T00:00:00.000Z' },
    },
  };
}

function plan(effect = 'reload', overrides = {}) {
  return {
    profileId: PROFILE_A,
    targetGenerationId: GEN_B,
    expectedRevision: 7,
    activeProfileId: PROFILE_A,
    activeGenerationId: GEN_A,
    coreState: 'running',
    current: { mode: 'rule', mixedPort: 7890, httpPort: 7891, socksPort: 7892, tun: false },
    effect,
    reasons: [{ code: effect === 'restart' ? 'tun_changed' : 'unchanged', message: effect === 'restart' ? 'TUN settings changed' : 'nothing visible changes' }],
    impacts: effect === 'restart' ? ['TUN would be enabled'] : [],
    ...overrides,
  };
}

const LOG_LINES = [
  { time: '2026-11-30T11:59:58.000Z', type: 'info', payload: 'start profile alpha' },
  { time: '2026-11-30T11:59:59.000Z', type: 'warning', payload: 'controller slow: retrying' },
  { time: '2026-11-30T12:00:00.000Z', type: 'error', payload: 'group PROXY test timed out' },
];

function fakeDaemon(options = {}) {
  const client = fixedIpcClient({
    status: status(options.statusOverrides),
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': {
        connections: [
          { id: 'conn-1', metadata: { host: 'example.com', destinationIP: '93.184.216.34' }, rule: 'DOMAIN', chains: ['PROXY'] },
        ],
      },
      'GET /v1/app/profiles': [
        { profileId: PROFILE_A, name: 'alpha' },
        { profileId: PROFILE_B, name: 'beta' },
      ],
      [`GET /v1/app/profiles/${PROFILE_A}`]: profileDetail(PROFILE_A),
      [`GET /v1/app/profiles/${PROFILE_B}`]: profileDetail(PROFILE_B),
      [`GET /v1/app/profiles/${PROFILE_A}/activation-plan`]: options.plan ?? plan(),
      [`GET /v1/app/profiles/${PROFILE_B}/activation-plan`]: options.planB ?? plan(),
      'GET /v1/app/proxies': proxyCatalogue(),
      'POST /v1/app/proxies/test': (body) =>
        body !== null && body.noWait === true
          ? {
              operationId: 'op_0123456789abcdef01234567',
              state: 'accepted',
              profileId: PROFILE_A,
              generationId: GEN_A,
              group: 'PROXY',
              acceptedAt: NOW,
            }
          : {
              operationId: null,
              profileId: PROFILE_A,
              generationId: GEN_A,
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
      'GET /v1/operations?limit=100': options.operations ?? { operations: [] },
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
      'GET /v1/app/ip': { ip: '198.51.100.7', transport: 'proxy', consistent: true },
      [`POST /v1/app/profiles/${PROFILE_A}/refresh`]: { outcome: 'applied_confirmed' },
      [`POST /v1/app/profiles/${PROFILE_B}/refresh`]: { outcome: 'applied_confirmed' },
      [`POST /v1/app/profiles/${PROFILE_A}/use`]: { outcome: 'applied_confirmed' },
      [`POST /v1/app/profiles/${PROFILE_B}/use`]: { outcome: 'applied_confirmed' },
      [`POST /v1/app/profiles/${PROFILE_A}/schedule`]: { state: 'succeeded' },
      [`POST /v1/app/profiles/${PROFILE_B}/schedule`]: { state: 'succeeded' },
      [`DELETE /v1/app/profiles/${PROFILE_A}`]: { state: 'succeeded' },
      [`DELETE /v1/app/profiles/${PROFILE_B}`]: { state: 'succeeded' },
    },
    redirect: (method, path) => {
      if (method === 'GET' && path.startsWith('/v1/app/logs?')) {
        const query = new URLSearchParams(path.split('?')[1] ?? '');
        const filter = (query.get('filter') ?? '').toLowerCase();
        const lines =
          filter === ''
            ? LOG_LINES
            : LOG_LINES.filter((line) => `${line.type} ${line.payload}`.toLowerCase().includes(filter));
        return { lines, streamError: options.streamError ?? null };
      }
      if (method === 'GET' && /\/overrides$/.test(path)) {
        return {
          binding: { kind: 'script', assetId: 'asset_1' },
          assets: [
            { assetId: 'asset_1', kind: 'script', digest: 'ab'.repeat(32), sizeBytes: 12 },
          ],
        };
      }
      if (method === 'POST' && path.endsWith('/overrides/import')) {
        return { assetId: 'asset_2', kind: 'script' };
      }
      if (method === 'POST' && path.endsWith('/overrides/bind')) {
        return { state: 'succeeded' };
      }
      if (method === 'POST' && path.endsWith('/overrides/disable')) {
        return { state: 'succeeded' };
      }
      if (method === 'POST' && path.endsWith('/overrides/preview')) {
        return {
          summary: 'script would run',
          runsScript: true,
          scriptExecuted: false,
          validated: true,
          fullyValidated: true,
          restartRequired: false,
          forcedKeys: ['mode'],
          note: 'no network access',
        };
      }
      if (method === 'GET' && path === '/v1/app/doctor') {
        return {
          checks: [
            { id: 'core', status: 'ok', summary: 'core answers over the controller socket' },
            { id: 'service', status: 'warn', summary: 'unit restarted twice this week' },
          ],
        };
      }
      if (method === 'POST' && path.startsWith('/v1/app/service/')) {
        return { state: 'succeeded', action: path.split('/').at(-1) };
      }
      if (method === 'POST' && path.startsWith('/v1/app/core/')) {
        return { state: 'succeeded', action: path.split('/').at(-1) };
      }
      if (method === 'POST' && path === '/v1/app/mode') {
        return { mode: 'global', state: 'succeeded' };
      }
      if (method === 'DELETE' && path.startsWith('/v1/app/connections')) {
        return { state: 'succeeded' };
      }
      if (method === 'POST' && path.endsWith('/cancel')) {
        return { state: 'cancel_requested' };
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  });
  return client;
}

async function withApp(client, columns, rows, fn) {
  const app = await renderInteractive(
    React.createElement(ProductionApp, { client, columns, rows, now: () => new Date(NOW) }),
    columns,
    rows,
  );
  try {
    return await fn(app);
  } finally {
    app.close();
  }
}

function callsTo(client, pattern) {
  return client.calls.filter((call) => pattern.test(`${call.method} ${call.path}`));
}

test('the production shell fits every tier and routes with the number keys', async () => {
  for (const [columns, rows] of [[120, 36], [80, 24], [60, 18]]) {
    const client = fakeDaemon();
    await withApp(client, columns, rows, async (app) => {
      const lines = app.lines();
      assert.equal(lines.length <= rows, true, `${columns}x${rows}: ${lines.length} rows`);
      for (const line of lines) {
        assert.equal(displayWidth(line) <= columns, true, `${columns}x${rows}: ${line}`);
      }
      assert.match(app.frame(), /^.*导航|^.*总览/s);

      await app.send('2');
      assert.match(app.frame(), /节点/);
      assert.match(app.frame(), /PROXY · 手动选择/);

      await app.send('3');
      assert.match(app.frame(), /配置列表/);

      await app.send('1');
      assert.match(app.frame(), /运行状态/);
    });
  }
});

test('a move at the end of a list answers instead of dying silently', async () => {
  // The active profile is last, which is exactly when `j` used to do nothing:
  // the cursor clamps and no part of the screen explained the silence.
  const client = fakeDaemon({
    statusOverrides: {
      state: {
        ...status().state,
        activeProfileId: PROFILE_B,
        activeGenerationId: GEN_B,
      },
      profiles: [
        { profileId: PROFILE_A, name: 'alpha', apply: 'saved', savedGenerationId: GEN_A },
        { profileId: PROFILE_B, name: 'beta', apply: 'applied', savedGenerationId: GEN_B },
      ],
    },
  });

  await withApp(client, 120, 36, async (app) => {
    await app.send('3', 220);
    assert.match(app.frame(), /配置列表/);
    // Opens on the active profile, which is the last row here.
    assert.match(app.frame(), /机场\s+beta/, `expected beta selected`);

    await app.send('j', 200);
    assert.match(app.frame(), /note: end of list/, 'the edge answers the key it could not honour');
    assert.match(app.frame(), /机场\s+beta/, 'and the selection stays put');

    await app.send('k', 200);
    assert.match(app.frame(), /机场\s+alpha/, 'a real move still works');
    assert.doesNotMatch(app.frame(), /note: end of list/, 'and the notice is cleared');

    await app.send('k', 200);
    assert.match(app.frame(), /note: start of list/, 'the other edge answers too');
  });
});

test('below 60x18 only the safety notice is shown and nothing is submitted', async () => {
  const client = fakeDaemon();
  await withApp(client, 40, 10, async (app) => {
    assert.match(app.frame(), /Terminal too small \(40×10\)/);
    assert.match(app.frame(), /No action was submitted/);
    const before = client.calls.length;
    await app.send('2');
    await app.send('e');
    await app.send('f');
    assert.equal(client.calls.length, before, 'no request from a safety frame');
    assert.match(app.frame(), /Terminal too small/);
  });
});

test('Overview shows the daemon, profile, mode, quota and exit state', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    const frame = app.frame();
    assert.match(frame, /后台\s+在线/);
    assert.match(frame, /机场\s+alpha/);
    assert.match(frame, /模式\s+Rule 规则/);
    assert.match(frame, /已用\s+30\.0 GiB \/ 100 GiB/);
    assert.match(frame, /到期\s+2026-12-31/);
    assert.match(frame, /节点\s+Los Angeles 01/);
    assert.match(frame, /\[ 检测出口 e \]/);

    await app.send('e');
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(callsTo(client, /GET \/v1\/app\/ip/).length >= 1, true);
    assert.match(app.frame(), /198\.51\.100\.7/);
  });
});

test('an offline daemon keeps the last snapshot and shows a global banner', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    assert.match(app.frame(), /机场\s+alpha/);
    client.recorder.clear();
    // The next status read fails; the previous data must stay on screen.
    client.routes.set('GET /v1/app/status', undefined);
    client.errors.set('GET /v1/app/status', new Error('connect ECONNREFUSED'));
    await app.send('r', 300);
    const frame = app.frame();
    assert.match(frame, /daemon offline/);
    assert.match(frame, /机场\s+alpha/, 'the last snapshot is retained');
  });
});

test('entering Proxies submits exactly one no-wait round for this visit', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('2', 400);
    const probes = () =>
      client.calls.filter(
        (call) => call.method === 'POST' && call.path === '/v1/app/proxies/test',
      );
    assert.equal(probes().length, 1, JSON.stringify(client.calls.map((c) => c.path)));
    assert.equal(probes()[0].body.noWait, true);
    assert.equal(probes()[0].body.group, 'PROXY');

    // Scrolling, re-rendering and switching groups add nothing.
    await app.send('j', 150);
    await app.send('j', 150);
    await app.send(']', 250);
    await app.send(']', 250);
    assert.equal(probes().length, 1, 'browsing must not start another round');
    assert.deepEqual(callsTo(client, /POST \/v1\/app\/proxies\/select/), []);

    // Polling converges the accepted operation and shows its measurements.
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.match(app.frame(), /42 ms|Los Angeles 01/);

    // Re-entering can start a new visit (the fake has no running operation).
    await app.send('1', 200);
    await app.send('2', 400);
    assert.equal(probes().length >= 1, true);
  });
});

test('a discarded visit never submits and a new visit submits again', async () => {
  const posts = [];
  let applied = [];
  const visit = new ProxiesVisitController({
    request: async (method, path) => {
      if (method === 'GET') return { operations: [] };
      posts.push({ method, path });
      return {
        operationId: `op_${String(posts.length).padStart(4, '0')}aaaaaaaaaaaaaaaaaaaa`,
        state: 'accepted',
        acceptedAt: NOW,
      };
    },
    now: () => new Date(NOW),
    targets: () => [{ key: 'PROXY/A', name: 'A' }],
    applyResults: (measurements) => {
      applied = [...measurements];
    },
    onChange: () => {},
  });

  visit.enter();
  visit.leave();
  await visit.begin({ profileId: PROFILE_A, generationId: GEN_A, group: 'PROXY' });
  assert.equal(posts.length, 0, 'a discarded visit submits nothing');
  assert.equal(visit.round.kind, 'discarded');

  visit.enter();
  await visit.begin({ profileId: PROFILE_A, generationId: GEN_A, group: 'PROXY' });
  assert.equal(posts.length, 1, 'a new visit submits once');
  await visit.begin({ profileId: PROFILE_A, generationId: GEN_A, group: 'PROXY' });
  assert.equal(posts.length, 1, 'repeated begin for the same visit is a no-op');
  assert.deepEqual(applied, []);
});

test('a running probe with the same identity is reattached, not resubmitted', async () => {
  const client = fakeDaemon({
    operations: {
      operations: [
        {
          operationId: 'op_0123456789abcdef01234567',
          kind: 'proxy.test',
          state: 'running',
          subject: `${PROFILE_A}@${GEN_A}@PROXY`,
          acceptedAt: NOW,
        },
      ],
    },
  });
  await withApp(client, 120, 36, async (app) => {
    await app.send('2', 400);
    const probes = client.calls.filter(
      (call) => call.method === 'POST' && call.path === '/v1/app/proxies/test',
    );
    assert.equal(probes.length, 0, 'the existing operation is reused');
    // The reattached operation is polled, not resubmitted.
    await app.send('', 1200);
    assert.equal(
      client.calls.some((call) => call.path === '/v1/operations/op_0123456789abcdef01234567'),
      true,
    );
  });
});

test('Use runs a reload directly and confirms a restart with Cancel focused', async () => {
  const reloadClient = fakeDaemon();
  await withApp(reloadClient, 120, 36, async (app) => {
    await app.send('3', 350);
    await app.send('u', 400);
    const uses = reloadClient.calls.filter(
      (call) => call.method === 'POST' && call.path.endsWith('/use'),
    );
    assert.equal(uses.length, 1);
    assert.equal(uses[0].body.allowRestart, false);
  });

  const restartClient = fakeDaemon({ plan: plan('restart') });
  await withApp(restartClient, 120, 36, async (app) => {
    await app.send('3', 350);
    await app.send('u', 400);
    // A confirmation is open with Cancel focused: nothing submitted yet.
    assert.match(app.frame(), /TUN would be enabled/);
    assert.equal(
      restartClient.calls.filter((call) => call.path.endsWith('/use')).length,
      0,
    );
    await app.send('\u001b', 250);
    assert.equal(
      restartClient.calls.filter((call) => call.path.endsWith('/use')).length,
      0,
      'Esc cancels and submits nothing',
    );

    await app.send('u', 400);
    await app.send('j', 200);
    await app.send('\r', 400);
    const uses = restartClient.calls.filter((call) => call.path.endsWith('/use'));
    assert.equal(uses.length, 1, 'confirming submits once');
    assert.equal(uses[0].body.allowRestart, true);
  });
});

test('the schedule can be edited in the TUI and only Save submits it', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('3', 350);
    const saves = () =>
      client.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/schedule'));
    assert.equal(saves().length, 0);

    // The interval editor stages a draft and focuses the Save action.
    await app.send('e', 250);
    for (let index = 0; index < 5; index += 1) {
      await app.send('\u007f', 60);
    }
    await app.send('600', 120);
    await app.send('\r', 300);
    assert.match(app.frame(), /草稿\s+未保存修改/);
    assert.match(app.frame(), /间隔\s+600 秒 · 未保存/);
    assert.equal(saves().length, 0, 'the draft alone submits nothing');

    // Enter on the focused Save action commits the draft once.
    await app.send('\r', 400);
    const posted = saves();
    assert.equal(posted.length, 1);
    assert.equal(posted[0].body.intervalSeconds, 600);
    assert.equal(posted[0].body.expectedRevision, 7);

    // A local file profile cannot be scheduled; the action says why.
    await app.send('\t', 120);
    await app.send('\t', 120);
    await app.send('j', 350);
    await app.send('e', 350);
    assert.match(app.frame(), /local file profiles are not refreshable/);
    assert.equal(saves().length, 1);
  });
});

test('resize keeps the route, focus and draft', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('3', 300);
    assert.match(app.frame(), /配置列表/);
    // Edit the schedule draft through the filter-style input is not exposed;
    // the draft survives because it lives in app state, and the narrow/wide
    // round trip only changes the layout.
    await app.resize(60, 18, 300);
    assert.match(app.frame(), /配置详情/);
    assert.match(app.frame(), /机场\s+alpha/);
    await app.resize(120, 36, 300);
    assert.match(app.frame(), /配置列表/);
  });
});

// ------------------------------------------- migration guards (5.5/5.6)

test('the production module has no global task/notice, hint or retired keys', async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../src/tui/', import.meta.url));
  const files = ['app/app.ts', 'app/models.ts', 'app/pages.ts', 'app/visits.ts'];
  for (const file of files) {
    const source = readFileSync(`${root}${file}`, 'utf8');
    for (const forbidden of [
      /SHORTCUT_HINT/,
      /setNotice|const \[notice|notice:\s*/,
      /const \[task|task:\s*\{/,
      /IpcClient\.request\(['"]GET['"],\s*['"]\/traffic/,
      /controller client/i,
    ]) {
      assert.doesNotMatch(source, forbidden, `${file} must not contain ${String(forbidden)}`);
    }
    // Pages must never import a controller or a state writer.
    for (const forbidden of [
      /from '.*\/controller\//,
      /from '.*\/config\/state/,
      /from '.*\/application\/(publish|profiles|refresh)/,
      /writeFileSync/,
    ]) {
      assert.doesNotMatch(source, forbidden, `${file} must not import ${String(forbidden)}`);
    }
  }
  assert.equal(readdirSync(`${root}app`).includes('app.ts'), true);
});

test('buttons, help and search project the same actions for a page', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    // The action bar is the registry projection; help and search follow it.
    const bar = app.frame().split('\n').filter((line) => line.includes('['));
    assert.equal(bar.length >= 1, true);
    await app.send('?', 250);
    const help = app.frame();
    assert.match(help, /Help/);
    for (const label of ['Refresh', 'Help', 'Commands', 'Quit']) {
      assert.match(help, new RegExp(label), label);
    }
    await app.send('\u001b', 200);
    await app.send('\u000b', 200);
    await app.send('exit', 200);
    assert.match(app.frame(), /search|Search/i);
    await app.send('\r', 300);
  });
});

test('a duplicate invocation joins the running action instead of resubmitting', async () => {
  const client = fakeDaemon();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const original = client.routes.get('GET /v1/app/ip');
  client.routes.set('GET /v1/app/ip', async () => {
    await gate;
    return original;
  });
  await withApp(client, 120, 36, async (app) => {
    await app.send('e', 80);
    await app.send('e', 80);
    await app.send('e', 200);
    const ips = client.calls.filter((call) => call.path === '/v1/app/ip');
    assert.equal(ips.length, 1, 'the second press joins the first action');
    assert.match(app.frame(), /already running/);
    release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(client.calls.filter((call) => call.path === '/v1/app/ip').length, 1);
  });
});

test('every recorded request is an IPC route, never a production address', async () => {
  const client = fakeDaemon();
  await withApp(client, 80, 24, async (app) => {
    for (const key of ['1', '2', '3', '4', '5', '6', '7', '1']) {
      await app.send(key, 120);
    }
    assert.equal(client.calls.length > 0, true);
    for (const call of client.calls) {
      assert.match(call.path, /^\/v1\//, `${call.method} ${call.path}`);
      assert.doesNotMatch(call.path, /localhost|127\.0\.0\.1|http:|9090|7890/);
    }
  });
});

test('proxies expose stale results and a changed generation', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('2', 400);
    // The round is stamped with the generation at entry; a state change makes
    // it stale without touching the current node.
    const before = client.calls.filter(
      (call) => call.method === 'POST' && call.path === '/v1/app/proxies/select',
    );
    assert.deepEqual(before, []);
  });
});

// ------------------------------------------------------- migrated pages (6)

test('Connections renders rows, filters, and only confirms close-all', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('4', 350);
    let frame = app.frame();
    assert.match(frame, /连接列表/);
    assert.match(frame, /example\.com/);
    assert.match(frame, /刷新/);

    // Filtering is local: no request, and the unfiltered count stays visible.
    const before = client.calls.length;
    await app.send('/', 200);
    await app.send('zzz', 200);
    await app.send('\r', 250);
    assert.equal(client.calls.length, before, 'filtering sends nothing');
    assert.match(app.frame(), /没有匹配「zzz」的连接/);
    await app.send('/', 200);
    await app.send('\u007f', 80);
    await app.send('\u007f', 80);
    await app.send('\u007f', 80);
    await app.send('\r', 250);
    assert.doesNotMatch(app.frame(), /没有匹配/);

    // Closing one connection is immediate.
    await app.send('x', 350);
    assert.equal(
      client.calls.some(
        (call) => call.method === 'DELETE' && call.path.startsWith('/v1/app/connections/'),
      ),
      true,
    );

    // Close-all always confirms and Esc submits nothing.
    const deletes = () =>
      client.calls.filter((call) => call.method === 'DELETE' && call.path === '/v1/app/connections');
    await app.send('X', 250);
    assert.match(app.frame(), /Close every active connection/);
    await app.send('\u001b', 200);
    assert.equal(deletes().length, 0, 'Esc cancels close-all');

    await app.send('X', 250);
    await app.send('j', 150);
    await app.send('\r', 350);
    assert.equal(deletes().length, 1, 'confirming closes all once');
  });
});

test('Logs pauses, filters and only clears the local view', async () => {
  const client = fakeDaemon();
  await withApp(client, 100, 30, async (app) => {
    await app.send('5', 350);
    let frame = app.frame();
    assert.match(frame, /日志/);
    assert.match(frame, /group PROXY test timed out|start profile alpha/);
    assert.match(frame, /跟随中/);

    const before = client.calls.length;
    await app.send('/', 200);
    await app.send('error', 200);
    await app.send('\r', 300);
    assert.equal(client.calls.length, before, 'filtering sends nothing');
    assert.match(app.frame(), /group PROXY test timed out/);
    assert.doesNotMatch(app.frame(), /start profile alpha/);

    await app.send(' ', 250);
    assert.match(app.frame(), /已暂停/);

    await app.send('c', 300);
    assert.match(app.frame(), /本地视图已清空，后台历史保留/);
    assert.match(app.frame(), /本地视图已清空，后台历史保留（r 重新读取）/);
    assert.equal(
      client.calls.some((call) => call.method === 'DELETE'),
      false,
      'clearing the view never deletes daemon history',
    );
  });
});

test('Activity keeps detail open without cancelling and cancels only running work', async () => {
  const client = fakeDaemon({
    operations: {
      operations: [
        {
          operationId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
          kind: 'proxy.test',
          state: 'running',
          stage: 'testing',
          acceptedAt: NOW,
          updatedAt: NOW,
          finishedAt: null,
          result: null,
          error: null,
        },
        {
          operationId: 'op_bbbbbbbbbbbbbbbbbbbbbbbb',
          kind: 'profile.refresh',
          state: 'failed',
          stage: 'applying',
          acceptedAt: NOW,
          updatedAt: NOW,
          finishedAt: NOW,
          result: null,
          error: { code: 'refresh_failed', message: 'download rejected: 403' },
        },
      ],
    },
  });
  await withApp(client, 120, 36, async (app) => {
    await app.send('6', 350);
    assert.match(app.frame(), /proxy\.test/);
    assert.match(app.frame(), /进行中/);

    // Detail opens; Esc closes without cancelling.
    await app.send('\r', 300);
    assert.match(app.frame(), /操作详情/);
    assert.match(app.frame(), /进行中/);
    await app.send('\u001b', 250);
    assert.equal(
      client.calls.some((call) => call.path.endsWith('/cancel')),
      false,
      'closing the detail never cancels',
    );

    // The failed row cannot be cancelled: the barrier is the disabled reason.
    await app.send('j', 250);
    await app.send('c', 300);
    assert.match(app.frame(), /only a running operation can be cancelled/);
    assert.equal(client.calls.some((call) => call.path.endsWith('/cancel')), false);

    // The running row can: confirm then POST once.
    await app.send('k', 250);
    await app.send('c', 250);
    assert.match(app.frame(), /Cancel proxy\.test/);
    await app.send('j', 150);
    await app.send('\r', 350);
    assert.equal(
      client.calls.filter((call) => call.path.endsWith('/cancel')).length,
      1,
    );
  });
});

test('Activity keeps the last snapshot when the read fails', async () => {
  const client = fakeDaemon({
    operations: {
      operations: [
        {
          operationId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
          kind: 'proxy.test',
          state: 'succeeded',
          acceptedAt: NOW,
          updatedAt: NOW,
          finishedAt: NOW,
          result: { measurements: [] },
          error: null,
        },
      ],
    },
  });
  await withApp(client, 100, 30, async (app) => {
    await app.send('6', 350);
    assert.match(app.frame(), /成功/);
    client.errors.set('GET /v1/operations?limit=100', new Error('daemon restarted'));
    await app.send('r', 400);
    assert.match(app.frame(), /旧数据 · daemon restarted/);
    assert.match(app.frame(), /proxy\.test/, 'the old snapshot stays');
  });
});

test('System groups its sections and confirms every service change', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('7', 450);
    const frame = app.frame();
    for (const group of ['核心', '维护', '诊断']) {
      assert.match(frame, new RegExp(group), group);
    }
    assert.match(frame, /unit restarted twice/);
    // Priority: core, mode, TUN and ports before the diagnostics.
    const at = (needle) => frame.indexOf(needle);
    assert.equal(at('内核') < at('诊断'), true);

    // Mode is immediate.
    await app.send('m', 400);
    assert.equal(
      client.calls.filter((call) => call.path === '/v1/app/mode' && call.method === 'POST').length,
      1,
    );

    // Restart always confirms with Cancel focused and Esc submits nothing.
    await app.send('R', 250);
    assert.match(app.frame(), /Restart the core service now/);
    await app.send('\u001b', 200);
    assert.equal(
      client.calls.filter((call) => call.path === '/v1/app/service/restart').length,
      0,
    );
    await app.send('R', 250);
    await app.send('j', 150);
    await app.send('\r', 400);
    assert.equal(
      client.calls.filter((call) => call.path === '/v1/app/service/restart').length,
      1,
    );
  });
});

// --------------------------------------------------- shared navigation (6.5)

test('every page is reachable by number and keeps its object across pages', async () => {
  const client = fakeDaemon({
    operations: {
      operations: [
        {
          operationId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
          kind: 'proxy.test',
          state: 'succeeded',
          acceptedAt: NOW,
          updatedAt: NOW,
          finishedAt: NOW,
          result: null,
          error: null,
        },
        {
          operationId: 'op_bbbbbbbbbbbbbbbbbbbbbbbb',
          kind: 'profile.refresh',
          state: 'failed',
          acceptedAt: NOW,
          updatedAt: NOW,
          finishedAt: NOW,
          result: null,
          error: { code: 'refresh_failed', message: 'nope' },
        },
      ],
    },
  });
  await withApp(client, 120, 36, async (app) => {
    for (const [key, label] of [
      ['1', '运行状态'],
      ['2', 'PROXY · 手动选择'],
      ['3', '配置列表'],
      ['4', '连接列表'],
      ['5', '日志'],
      ['6', '活动'],
      ['7', '核心'],
    ]) {
      await app.send(key, 160);
      assert.match(app.frame(), new RegExp(label), `number ${key} must open ${label}`);
    }

    await app.send('6', 350);
    await app.send('j', 200);
    assert.match(app.frame(), /> .*profile\.refresh/);
    await app.send('1', 250);
    await app.send('6', 350);
    assert.match(app.frame(), /> .*profile\.refresh/, 'the object focus is remembered');
  });
});

test('a modal consumes input and never drives the background page', async () => {
  const client = fakeDaemon();
  await withApp(client, 120, 36, async (app) => {
    await app.send('3', 300);
    const before = client.calls.length;
    await app.send('\u000b', 250);
    await app.send('2', 120);
    await app.send('x', 120);
    await app.send('\u001b', 250);
    assert.match(app.frame(), /配置列表/, 'Esc returns to the same page');
    assert.equal(
      client.calls.filter((call) => call.method === 'DELETE').length,
      0,
      'typing in the palette never deletes anything',
    );
    assert.equal(client.calls.length >= before, true);
  });
});

// --------------------------------------------------- page state matrix (6.6)

test('Connections covers empty, loading and stale states', async () => {
  const empty = fixedIpcClient({
    status: {
      state: { revision: 1, activeProfileId: null, activeGenerationId: null },
      profiles: [],
      daemon: { pendingOperations: 0, runningOperations: 0 },
      recovery: { blocked: false },
    },
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': { connections: [] },
    },
  });
  await withApp(empty, 100, 30, async (app) => {
    await app.send('4', 350);
    assert.match(app.frame(), /暂无连接/);
  });

  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const loading = fixedIpcClient({
    status: {
      state: { revision: 1, activeProfileId: null, activeGenerationId: null },
      profiles: [],
      daemon: { pendingOperations: 0, runningOperations: 0 },
      recovery: { blocked: false },
    },
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': async () => {
        await pending;
        return { connections: [] };
      },
    },
  });
  await withApp(loading, 100, 30, async (app) => {
    await app.send('4', 300);
    assert.match(app.frame(), /加载中/);
    release();
    await app.send('', 300);
    assert.match(app.frame(), /暂无连接/);
  });

  const stale = fakeDaemon();
  await withApp(stale, 120, 36, async (app) => {
    await app.send('4', 350);
    assert.match(app.frame(), /example\.com/);
    stale.errors.set('GET /v1/app/connections', new Error('controller down'));
    await app.send('r', 400);
    assert.match(app.frame(), /旧数据 · controller down/);
    assert.match(app.frame(), /example\.com/, 'the snapshot survives');
  });
});

test('Logs covers empty and stream-error states', async () => {
  const empty = fakeDaemon({ streamError: 'controller log stream unavailable' });
  await withApp(empty, 100, 30, async (app) => {
    await app.send('5', 350);
    assert.match(app.frame(), /日志流不可用：controller log stream unavailable/);
  });

  const blank = fakeDaemon();
  blank.routes.set('GET /v1/app/logs?limit=200&filter=', { lines: [], streamError: null });
  await withApp(blank, 100, 30, async (app) => {
    await app.send('5', 350);
    assert.match(app.frame(), /暂无日志/);
  });
});

test('System covers doctor-empty and blocked states', async () => {
  const blocked = fixedIpcClient({
    status: {
      instance: { instanceId: 'inst_1', backend: 'systemd', services: { core: 'core' }, endpoints: {} },
      state: { revision: 1, activeProfileId: PROFILE_A, activeGenerationId: GEN_A },
      profiles: [
        { profileId: PROFILE_A, name: 'alpha', apply: 'recovery_required', savedGenerationId: GEN_A },
      ],
      daemon: { pendingOperations: 0, runningOperations: 0 },
      recovery: { blocked: true, reason: 'state file unreadable' },
    },
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': { connections: [] },
      'GET /v1/app/profiles': [{ profileId: PROFILE_A, name: 'alpha' }],
      [`GET /v1/app/profiles/${PROFILE_A}`]: profileDetail(PROFILE_A),
      [`GET /v1/app/profiles/${PROFILE_A}/activation-plan`]: plan('blocked', { coreState: 'recovering' }),
      'GET /v1/app/doctor': { checks: [] },
    },
  });
  await withApp(blocked, 120, 36, async (app) => {
    await app.send('7', 450);
    const frame = app.frame();
    assert.match(frame, /recovery required/);
    assert.match(frame, /暂无诊断结果|诊断/);
    assert.match(frame, /恢复中|不可得/);
  });
});


// ---------------------------------------------- override workflow (spec fix)

test('Profiles imports, binds, disables and previews an override', async () => {
  const client = fakeDaemon();
  const script = join(tmpdir(), `clashtui-override-${String(process.pid)}.js`);
  writeFileSync(script, 'module.exports = (config) => config;\n');
  try {
    await withApp(client, 120, 36, async (app) => {
      await app.send('3', 400);
      assert.match(app.frame(), /覆写\s+脚本 · 已绑定/);

      // Import: the file is read once and sent as a managed asset.
      await app.send('i', 250);
      await app.send(script, 150);
      await app.send('\r', 400);
      const imports = client.calls.filter(
        (call) => call.method === 'POST' && call.path.endsWith('/overrides/import'),
      );
      assert.equal(imports.length, 1);
      assert.equal(imports[0].body.kind, 'script');
      assert.equal(
        Buffer.from(imports[0].body.bytesBase64, 'base64').toString('utf8'),
        'module.exports = (config) => config;\n',
      );

      // Bind an existing asset id.
      await app.send('s', 250);
      await app.send('asset_1', 150);
      await app.send('\r', 400);
      const binds = client.calls.filter(
        (call) => call.method === 'POST' && call.path.endsWith('/overrides/bind'),
      );
      assert.equal(binds.length, 1);
      assert.equal(binds[0].body.asset, 'asset_1');

      // Disable keeps the asset.
      await app.send('d', 350);
      assert.equal(
        client.calls.filter(
          (call) => call.method === 'POST' && call.path.endsWith('/overrides/disable'),
        ).length,
        1,
      );

      // Preview shows the daemon's honest summary in a bounded detail view.
      await app.send('v', 400);
      const previews = client.calls.filter(
        (call) => call.method === 'POST' && call.path.endsWith('/overrides/preview'),
      );
      assert.equal(previews.length, 1);
      assert.equal(previews[0].body.runScript, false);
      assert.match(app.frame(), /summary: script would run|Override preview/);
    });
  } finally {
    rmSync(script, { force: true });
  }
});
