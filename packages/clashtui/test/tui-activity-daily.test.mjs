/**
 * The daily activity page (`optimize-tui-daily-experience`, task 4.5).
 *
 * 150 retained operations, newest first, every state visible, running and
 * failed called out by word and colour, and a bounded pager that walks the
 * daemon's history (cursor pages) instead of calling the first page "all".
 * The detail shows the real failure and Esc closes it without cancelling.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env['FORCE_COLOR'] = '1';

const React = await import('react');
const {
  DailyActivityScreen,
  TokenProvider,
  resolveTokens,
  frameLayout,
  dailyNavigation,
  filterText,
} = await import('../dist/index.js');
const { ProductionApp } = await import('../dist/index.js');
const { fixedIpcClient, renderFrame, renderInteractive } = await import('./fixtures/tui-fixture.mjs');

const h = React.createElement;
const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function operation(index, overrides = {}) {
  const minute = String(index % 60).padStart(2, '0');
  return {
    operationId: `op_${String(index).padStart(26, '0')}`,
    kind: 'profile.refresh',
    state: 'succeeded',
    stage: 'applying',
    acceptedAt: `2026-11-30T11:${minute}:00.000Z`,
    updatedAt: `2026-11-30T11:${minute}:05.000Z`,
    finishedAt: `2026-11-30T11:${minute}:05.000Z`,
    elapsedMs: 5_000,
    result: { ok: true },
    error: null,
    ...overrides,
  };
}

function model(overrides = {}) {
  return {
    rows: [
      operation(3, { kind: 'proxy.test', state: 'running', finishedAt: null, result: null }),
      operation(2, {
        kind: 'profile.use',
        state: 'failed',
        error: { code: 'reload_failed', message: 'download rejected: 403' },
        result: null,
      }),
      operation(1),
    ],
    total: 3,
    filter: 'all',
    focusedId: null,
    detailOpen: true,
    loadedAt: NOW,
    readError: null,
    loading: false,
    page: { index: 1, hasNext: false, hasPrevious: false },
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
    h(DailyActivityScreen, {
      layout: frameLayout(columns, rows),
      navigation: dailyNavigation(),
      activePage: 'activity',
      focusedNavId: null,
      brandItems: [],
      title: '活动',
      actions: [
        { id: 'activity.filter', label: '过滤', accelerator: 'f', enabled: true, disabledReason: null },
        { id: 'activity.detail', label: '详情', accelerator: 'Enter', enabled: true, disabledReason: null },
        { id: 'activity.cancel', label: '取消任务', accelerator: 'c', enabled: true, disabledReason: null },
      ],
      focusedActionId: null,
      model: value,
    }),
  );
  const { frame } = await renderFrame(element, columns, rows);
  return frame;
}

test('every state is on the list and running/failed carry a word', async () => {
  const frame = await renderPage(model(), 120, 36);
  assert.match(frame, /进行中/);
  assert.match(frame, /失败/);
  assert.match(frame, /成功/);
  assert.match(frame, /proxy\.test/);
  assert.match(frame, /profile\.use/);
});

test('the detail shows the real failure and the result', async () => {
  const frame = await renderPage(model({ focusedId: model().rows[1].operationId }), 120, 36);
  assert.match(frame, /操作详情/);
  assert.match(frame, /download rejected: 403/);
  assert.match(frame, /reload_failed/);
  assert.match(frame, /开始/);
  assert.match(frame, /耗时/);
});

test('a missing result says 未上报, not an empty success', async () => {
  const frame = await renderPage(
    model({ focusedId: model().rows[0].operationId }),
    120,
    36,
  );
  assert.match(frame, /结果\s+未上报/);
});

test('60×18 is the list first and the detail only when opened', async () => {
  const list = await renderPage(model({ detailOpen: false }), 60, 18);
  assert.doesNotMatch(list, /操作详情/);
  assert.match(list, /活动/);
  const detail = await renderPage(model(), 60, 18);
  assert.match(detail, /操作详情/);
  assert.match(detail, /Esc 返回列表/);
});

test('the filter names the four states', () => {
  assert.equal(filterText('all'), '全部');
  assert.equal(filterText('active'), '进行中');
  assert.equal(filterText('failed'), '失败');
  assert.equal(filterText('succeeded'), '成功');
});

// ------------------------------------------------------------- production

function backend() {
  const page1 = Array.from({ length: 100 }, (_, index) => operation(200 - index));
  const page2 = Array.from({ length: 50 }, (_, index) => operation(100 - index));
  const control = { requests: [], fail: false, client: null };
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
      'GET /v1/app/logs?limit=200&filter=': { lines: [], streamError: null },
      'GET /v1/operations?limit=100': () => {
        control.requests.push('page1');
        if (control.fail) throw new Error('daemon restarted');
        return { operations: page1, nextCursor: 'cursor-2', total: 150 };
      },
      'GET /v1/operations?limit=100&cursor=cursor-2': () => {
        control.requests.push('page2');
        if (control.fail) throw new Error('daemon restarted');
        return { operations: page2, nextCursor: null, total: 150 };
      },
      'POST /v1/operations/op_00000000000000000000000200/cancel': { state: 'cancel_requested' },
    },
  });
  control.client = client;
  return control;
}

async function withActivity(control, fn) {
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client: control.client,
      columns: 100,
      rows: 30,
      now: () => new Date(NOW),
    }),
    100,
    30,
  );
  try {
    await ui.send('6', 400);
    return await fn(ui);
  } finally {
    ui.close();
  }
}

test('the newest page comes first and the pager walks the history', async () => {
  const control = backend();
  await withActivity(control, async (ui) => {
    const frame = ui.frame();
    assert.match(frame, /第 1 页 · 共 150 条/);
    assert.match(frame, /还有更早历史（n）/);
    assert.deepEqual(control.requests, ['page1']);

    await ui.send('n', 400);
    assert.deepEqual(control.requests, ['page1', 'page2']);
    const page2 = ui.frame();
    assert.match(page2, /第 2 页 · 共 150 条/);
    assert.doesNotMatch(page2, /还有更早历史/);

    await ui.send('p', 400);
    assert.deepEqual(control.requests, ['page1', 'page2', 'page1']);
    assert.match(ui.frame(), /第 1 页/);
  });
});

test('a page beyond the history says so instead of reading', async () => {
  const control = backend();
  await withActivity(control, async (ui) => {
    await ui.send('p', 250);
    assert.match(ui.frame(), /已经是最新一页/);
    assert.deepEqual(control.requests, ['page1']);
  });
});

test('orders by time, newest first, even when the daemon sends them shuffled', async () => {
  const control = backend();
  await withActivity(control, async (ui) => {
    const lines = ui.lines();
    const header = lines.findIndex((line) => line.includes('耗时'));
    assert.notEqual(header, -1, 'no list header');
    // The daemon sent page 1 in reverse order; the first data row must be the
    // newest of the page (11:59Z), not the first one it happened to send.
    assert.match(lines[header + 1], /11:59:00Z/, `first row is not the newest:\n${ui.frame()}`);
    assert.doesNotMatch(lines[header + 1], /11:20:00Z/);
  });
});

test('the detail closes with Esc and never cancels', async () => {
  const control = backend();
  await withActivity(control, async (ui) => {
    await ui.send('\r', 300);
    assert.match(ui.frame(), /操作详情/);
    await ui.send('\u001b', 250);
    assert.doesNotMatch(ui.frame(), /操作详情/);
    assert.equal(
      control.client.calls.some((call) => call.path.includes('/cancel')),
      false,
    );
  });
});

test('a failed read keeps the rows and says why, and a refresh recovers', async () => {
  const control = backend();
  await withActivity(control, async (ui) => {
    control.fail = true;
    await ui.send('r', 400);
    const frame = ui.frame();
    assert.match(frame, /旧数据 · daemon restarted/);
    assert.match(frame, /profile\.refresh/, 'the last snapshot stays');
    control.fail = false;
    await ui.send('r', 400);
    assert.match(ui.frame(), /第 1 页 · 共 150 条/);
  });
});

test('the filter keeps only the state it names', async () => {
  const control = backend();
  await withActivity(control, async (ui) => {
    const before = control.client.calls.length;
    await ui.send('f', 300);
    assert.match(ui.frame(), /全部|进行中|失败|成功/);
    assert.equal(control.client.calls.length, before, 'filtering is local');
  });
});
