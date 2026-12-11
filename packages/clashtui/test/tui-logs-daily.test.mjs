/**
 * The daily logs page and its five-second follow
 * (`optimize-tui-daily-experience`, task 4.4).
 *
 * The window is the contract: following keeps the tail visible, moving up
 * pauses *and keeps the lines that were on screen* even when new lines arrive,
 * resuming returns to the tail, leaving the page stops the reads, a failed read
 * keeps the last snapshot, and `c` clears only the local view — the daemon's
 * history is never deleted.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env['FORCE_COLOR'] = '1';

const React = await import('react');
const {
  DailyLogsScreen,
  TokenProvider,
  resolveTokens,
  frameLayout,
  dailyNavigation,
  logWindow,
} = await import('../dist/index.js');
const { ProductionApp } = await import('../dist/index.js');
const { fixedIpcClient, renderFrame, renderInteractive } = await import('./fixtures/tui-fixture.mjs');

const h = React.createElement;
const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function lines(count = 3) {
  return Array.from({ length: count }, (_, index) => ({
    time: `2026-11-30T11:59:${String(50 + index).padStart(2, '0')}.000Z`,
    type: index === count - 1 ? 'error' : index === count - 2 ? 'warning' : 'info',
    payload: `line ${String(index + 1)} of the daemon log`,
  }));
}

function model(overrides = {}) {
  return {
    rows: lines(),
    filter: '',
    paused: false,
    following: true,
    total: 3,
    offset: 0,
    loadedAt: NOW,
    readError: null,
    streamError: null,
    viewCleared: false,
    ...overrides,
  };
}

async function renderPage(value, columns, rows, options = {}) {
  const tokens = resolveTokens({
    env: { TERM: 'xterm-256color', LANG: 'C.UTF-8' },
    isTty: true,
    preset: 'daily',
  });
  const element = h(
    TokenProvider,
    { tokens },
    h(DailyLogsScreen, {
      layout: frameLayout(columns, rows, { banner: options.banner === true }),
      navigation: dailyNavigation(),
      activePage: 'logs',
      focusedNavId: null,
      brandItems: [],
      title: '日志',
      actions: [
        { id: 'logs.pause', label: '暂停 / 跟随', accelerator: ' ', enabled: true, disabledReason: null },
        { id: 'logs.filter', label: '过滤', accelerator: '/', enabled: true, disabledReason: null },
        { id: 'logs.clear', label: '清空视图', accelerator: 'c', enabled: true, disabledReason: null },
      ],
      focusedActionId: null,
      model: value,
    }),
  );
  const { frame } = await renderFrame(element, columns, rows);
  return frame;
}

test('the page shows time, level and content at every tier', async () => {
  for (const [columns, rows] of [
    [120, 36],
    [80, 24],
    [60, 18],
  ]) {
    const frame = await renderPage(model(), columns, rows);
    assert.match(frame, /时间\s+级别\s+内容/);
    assert.match(frame, /line 3 of the daemon log/);
    assert.match(frame, /跟随中/);
  }
});

test('levels are words first and colors second', async () => {
  const frame = await renderPage(model(), 100, 30);
  assert.match(frame, /错误/);
  assert.match(frame, /警告/);
  assert.match(frame, /信息/);
  // The word survives a colour-less terminal; the SGR is the extra layer.
  const plain = await renderPage(model(), 100, 30);
  assert.doesNotMatch(plain, /\x1b\[[0-9;]*3[0-9]m/, 'this harness renders without colour');
});

test('the window counts from the tail and keeps its place when paused', () => {
  const rows = lines(10);
  const tail = logWindow(rows, 0, 3);
  assert.deepEqual(tail.rows.map((row) => row.payload), [
    'line 8 of the daemon log',
    'line 9 of the daemon log',
    'line 10 of the daemon log',
  ]);
  assert.equal(tail.below, 0);
  const back = logWindow(rows, 4, 3);
  assert.deepEqual(back.rows.map((row) => row.payload), [
    'line 4 of the daemon log',
    'line 5 of the daemon log',
    'line 6 of the daemon log',
  ]);
  assert.equal(back.below, 4);
  // An offset past the oldest line clamps to it instead of blanking the page.
  const clamped = logWindow(rows, 99, 3);
  assert.equal(clamped.rows.length, 1);
  assert.equal(clamped.rows[0].payload, 'line 1 of the daemon log');
});

test('empty, filtered and cleared states say different things', async () => {
  const empty = await renderPage(model({ rows: [], total: 0 }), 100, 30);
  assert.match(empty, /暂无日志/);
  const filtered = await renderPage(model({ rows: [], total: 0, filter: 'zzz' }), 100, 30);
  assert.match(filtered, /没有匹配「zzz」的日志/);
  const cleared = await renderPage(
    model({ rows: [], total: 0, viewCleared: true, paused: true, following: false }),
    100,
    30,
  );
  assert.match(cleared, /本地视图已清空，后台历史保留/);
});

test('a stream error becomes a banner, a read error keeps the snapshot', async () => {
  const stream = await renderPage(
    model({ streamError: 'controller log stream unavailable' }),
    100,
    30,
    { banner: true },
  );
  assert.match(stream, /日志流不可用：controller log stream unavailable/);
  const stale = await renderPage(model({ readError: 'read timed out' }), 100, 30);
  assert.match(stale, /旧数据 · read timed out/);
  assert.match(stale, /line 3 of the daemon log/, 'the snapshot survives a failed read');
});

// ------------------------------------------------------------- production

function backend() {
  const control = {
    reads: 0,
    lines: lines(5),
    fail: false,
    client: null,
    deletes: 0,
  };
  const client = fixedIpcClient({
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
      'GET /v1/app/proxies': { proxies: { PROXY: { type: 'Selector', now: 'A', all: ['A'] } } },
      'GET /v1/operations?limit=100': { operations: [] },
      'GET /v1/app/logs?limit=200&filter=': () => {
        control.reads += 1;
        if (control.fail) throw new Error('controller log stream timed out');
        return { lines: control.lines, streamError: null };
      },
    },
  });
  const request = client.request.bind(client);
  client.request = async (method, path, body) => {
    if (method === 'DELETE') control.deletes += 1;
    return request(method, path, body);
  };
  control.client = client;
  return control;
}

async function withLogs(control, fn, options = {}) {
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client: control.client,
      columns: 100,
      rows: 30,
      now: () => new Date(NOW),
      logsIntervalMs: options.intervalMs,
    }),
    100,
    30,
  );
  try {
    await ui.send('5', 350);
    return await fn(ui);
  } finally {
    ui.close();
  }
}

test('following reads every five seconds and stops when the page is left', async () => {
  const control = backend();
  await withLogs(
    control,
    async (ui) => {
      const first = control.reads;
      assert.equal(first >= 1, true, 'entering the page reads once');
      assert.match(ui.frame(), /跟随中/);
      // Prove the cadence is alive before leaving, so "no reads after leaving"
      // cannot pass just because the interval is longer than the test window.
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.equal(control.reads > first, true, 'the follow never ran');
      await ui.send('1', 250);
      const after = control.reads;
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(control.reads, after, 'the follow kept reading after the page was left');
    },
    { intervalMs: 120 },
  );
});

test('the follow is periodic with the configured cadence', async () => {
  const control = backend();
  await withLogs(
    control,
    async () => {
      const first = control.reads;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(control.reads >= first + 3, true, 'the follow did not repeat');
    },
    { intervalMs: 120 },
  );
});

test('moving up pauses and keeps the same lines when new ones arrive', async () => {
  const control = backend();
  // More lines than the window can show, so the anchor has to do real work.
  control.lines = lines(40);
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client: control.client,
      columns: 60,
      rows: 18,
      now: () => new Date(NOW),
      logsIntervalMs: 60_000,
    }),
    60,
    18,
  );
  try {
    await ui.send('5', 350);
    for (let press = 0; press < 30; press += 1) await ui.send('k', 40);
    assert.match(ui.frame(), /已暂停/);
    const paused = ui.frame();
    // `String.match` rather than the RegExp method: the isolation audit reads a
    // call of that method as a process spawn.
    const anchorLine = paused.replace(/\n/g, ' ').match(/line (\d+) of the daemon log/);
    assert.notEqual(anchorLine, null, `no log line on screen:\n${paused}`);
    const visible = anchorLine[0];

    // New lines arrive on the daemon while the operator reads history.
    control.lines = [
      ...control.lines,
      ...Array.from({ length: 5 }, (_, index) => ({
        time: `2026-11-30T12:00:${String(index).padStart(2, '0')}.000Z`,
        type: 'info',
        payload: `fresh line ${String(index + 1)}`,
      })),
    ];
    const before = control.reads;
    await ui.send('r', 400);
    assert.equal(control.reads > before, true, 'the manual refresh read once');
    const frame = ui.frame();
    assert.match(frame, /已暂停/, 'a manual refresh must not resume the follow');
    assert.match(frame, new RegExp(escapeRegExp(visible)), 'the window moved under the reader');
    assert.doesNotMatch(frame, /fresh line 5/, 'the new tail pushed the window');
  } finally {
    ui.close();
  }
});

test('resuming returns to the tail and restarts the follow', async () => {
  const control = backend();
  await withLogs(
    control,
    async (ui) => {
      await ui.send('k', 150);
      await ui.send('k', 150);
      assert.match(ui.frame(), /已暂停/);
      await ui.send(' ', 250);
      assert.match(ui.frame(), /跟随中/);
      assert.match(ui.frame(), /line 5 of the daemon log/, 'the tail is visible again');
      const before = control.reads;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(control.reads > before, true, 'the follow did not resume');
    },
    { intervalMs: 120 },
  );
});

test('a failed read keeps the lines and says why', async () => {
  const control = backend();
  await withLogs(
    control,
    async (ui) => {
      control.fail = true;
      await new Promise((resolve) => setTimeout(resolve, 400));
      const frame = ui.frame();
      assert.match(frame, /旧数据 · controller log stream timed out/);
      assert.match(frame, /line 5 of the daemon log/, 'the last snapshot is kept');
    },
    { intervalMs: 120 },
  );
});

test('clearing the view is local and the daemon keeps its history', async () => {
  const control = backend();
  await withLogs(control, async (ui) => {
    await ui.send('c', 300);
    assert.match(ui.frame(), /本地视图已清空，后台历史保留/);
    assert.equal(control.deletes, 0, 'clearing must never delete daemon history');
    // A manual read brings the daemon's lines back: they were never gone.
    await ui.send('r', 400);
    assert.match(ui.frame(), /line 5 of the daemon log/);
    assert.equal(control.deletes, 0);
  });
});
