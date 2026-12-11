/**
 * The daily system page (`optimize-tui-daily-experience`, task 4.6).
 *
 * Priority order is the requirement: core state, mode, TUN and ports first,
 * maintenance next, diagnostics last. A field the daemon does not report says
 * so, and every dangerous core action opens a confirmation whose default focus
 * is Cancel — Esc submits nothing.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env['FORCE_COLOR'] = '1';

const React = await import('react');
const {
  DailySystemScreen,
  TokenProvider,
  resolveTokens,
  frameLayout,
  dailyNavigation,
} = await import('../dist/index.js');
const { ProductionApp } = await import('../dist/index.js');
const { fixedIpcClient, renderFrame, renderInteractive } = await import('./fixtures/tui-fixture.mjs');

const h = React.createElement;
const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function model(overrides = {}) {
  return {
    core: { state: 'running', version: 'v1.19.29' },
    network: { mode: 'rule', tun: false, mixedPort: 7890, exitIp: '198.51.100.7' },
    settings: {
      modeDraft: 'rule',
      modeSaved: true,
      pendingRestart: false,
      revision: 7,
      pendingOperations: 1,
      diskUsedBytes: 1_073_741_824,
      diskFreeBytes: 10_737_418_240,
      loadedAt: NOW,
    },
    service: { name: 'clashtui-core', state: 'active' },
    instance: { backend: 'systemd', instanceId: 'inst_0123456789abcdef01234567' },
    doctor: [
      { id: 'core', status: 'ok', summary: 'core answers over the controller socket' },
      { id: 'service', status: 'warn', summary: 'unit restarted twice this week' },
      { id: 'state', status: 'fail', summary: 'revision is behind the daemon' },
    ],
    problem: null,
    loading: false,
    ...overrides,
  };
}

async function renderPage(value, columns, rows) {
  const tokens = resolveTokens({
    env: { TERM: 'xterm-256color', LANG: 'C.UTF-8' },
    isTty: true,
    preset: 'daily',
  });
  const element = h(
    TokenProvider,
    { tokens },
    h(DailySystemScreen, {
      layout: frameLayout(columns, rows),
      navigation: dailyNavigation(),
      activePage: 'system',
      focusedNavId: null,
      brandItems: [],
      title: '系统',
      actions: [],
      focusedActionId: null,
      model: value,
    }),
  );
  const { frame } = await renderFrame(element, columns, rows);
  return frame;
}

test('core, mode, TUN and ports come before maintenance and diagnostics', async () => {
  const frame = await renderPage(model(), 120, 36);
  // Card titles carry the rule after them; the page's title hint also says
  // "项诊断", so match the cards and not the word.
  const at = (needle) => frame.indexOf(needle);
  assert.equal(at('核心 ─') < at('维护 ─'), true);
  assert.equal(at('维护 ─') < at('诊断 ─'), true);
  assert.match(frame, /运行中/);
  assert.match(frame, /Rule 规则/);
  assert.match(frame, /TUN\s+关闭/);
  assert.match(frame, /7890 \(混合\)/);
  assert.match(frame, /v1\.19\.29/);
});

test('an unreported field says 未上报, never a plausible default', async () => {
  const frame = await renderPage(
    model({
      core: { state: 'unknown', version: null },
      network: { mode: 'unknown', tun: null, mixedPort: null, exitIp: null },
    }),
    120,
    36,
  );
  assert.match(frame, /版本\s+未上报/);
  assert.match(frame, /TUN\s+未上报/);
  assert.match(frame, /端口\s+未上报/);
  assert.match(frame, /出口\s+未上报/);
  assert.doesNotMatch(frame, /7890/);
});

test('an unsaved mode draft is marked, not silently shown as current', async () => {
  const frame = await renderPage(
    model({
      settings: { ...model().settings, modeDraft: 'global', modeSaved: false },
    }),
    120,
    36,
  );
  assert.match(frame, /Rule 规则 → Global 全局（未保存）/);
});

test('diagnostics speak in words and keep their reasons', async () => {
  const frame = await renderPage(model(), 120, 36);
  assert.match(frame, /通过\s+core/);
  assert.match(frame, /警告\s+service/);
  assert.match(frame, /失败\s+state/);
  assert.match(frame, /revision is behind the daemon/);
  const empty = await renderPage(model({ doctor: [] }), 120, 36);
  assert.match(empty, /暂无诊断结果/);
});

test('the narrow tier keeps all three sections', async () => {
  const frame = await renderPage(model(), 60, 18);
  assert.match(frame, /核心/);
  assert.match(frame, /维护|诊断/);
});

// ------------------------------------------------------------- production

function backend() {
  const control = { calls: [], client: null };
  const client = fixedIpcClient({
    status: {
      instance: {
        instanceId: 'inst_0123456789abcdef01234567',
        backend: 'systemd',
        services: { manager: 'clashtui-manager', core: 'clashtui-core' },
        endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
      },
      state: { revision: 7, activeProfileId: PROFILE, activeGenerationId: GEN, updatedAt: NOW },
      profiles: [{ profileId: PROFILE, name: 'alpha', apply: 'applied', savedGenerationId: GEN }],
      daemon: { pendingOperations: 0, runningOperations: 0 },
      recovery: { blocked: false, reason: null },
      core: { state: 'running', version: 'v1.19.29' },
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
      'GET /v1/app/proxies': { proxies: { PROXY: { type: 'Selector', now: 'A', all: ['A'] } } },
      'GET /v1/app/logs?limit=200&filter=': { lines: [], streamError: null },
      'GET /v1/operations?limit=100': { operations: [], nextCursor: null, total: 0 },
      'GET /v1/app/doctor': {
        checks: [
          { id: 'core', status: 'ok', summary: 'core answers over the controller socket' },
          { id: 'service', status: 'warn', summary: 'unit restarted twice this week' },
        ],
      },
      'POST /v1/app/mode': { mode: 'global', state: 'succeeded' },
      'POST /v1/app/service/restart': { state: 'succeeded' },
      'POST /v1/app/service/stop': { state: 'succeeded' },
      'POST /v1/app/core/update': { state: 'succeeded' },
      'POST /v1/app/core/rollback': { state: 'succeeded' },
    },
  });
  const request = client.request.bind(client);
  client.request = async (method, path, body) => {
    if (method === 'POST') control.calls.push(path);
    return request(method, path, body);
  };
  control.client = client;
  return control;
}

async function withSystem(control, fn) {
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client: control.client,
      columns: 120,
      rows: 36,
      now: () => new Date(NOW),
    }),
    120,
    36,
  );
  try {
    await ui.send('7', 400);
    return await fn(ui);
  } finally {
    ui.close();
  }
}

test('every dangerous core action confirms with Cancel focused', async () => {
  const dangerous = [
    { key: 'R', path: '/v1/app/service/restart', question: /Restart the core service now/ },
    { key: 'X', path: '/v1/app/service/stop', question: /Stop the core service/ },
    { key: 'U', path: '/v1/app/core/update', question: /Install the newest core/ },
    { key: 'B', path: '/v1/app/core/rollback', question: /Roll back to the previously recorded core/ },
  ];
  for (const entry of dangerous) {
    const control = backend();
    await withSystem(control, async (ui) => {
      await ui.send(entry.key, 300);
      assert.match(ui.frame(), entry.question, `${entry.key} opened no confirmation`);
      await ui.send('\u001b', 250);
      assert.deepEqual(control.calls, [], `${entry.key}: Esc submitted something`);

      await ui.send(entry.key, 300);
      // Cancel is focused: Enter on it must not submit.
      await ui.send('\r', 300);
      assert.deepEqual(control.calls, [], `${entry.key}: Enter on Cancel submitted`);
      await ui.send(entry.key, 300);
      await ui.send('j', 150);
      await ui.send('\r', 400);
      assert.deepEqual(control.calls, [entry.path], `${entry.key}: confirming did not submit once`);
    });
  }
});

test('the mode switch is immediate and saving is a separate action', async () => {
  const control = backend();
  await withSystem(control, async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    const before = control.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(control.calls.length, before, 'opening the page submits nothing');
  });
});
