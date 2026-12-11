/**
 * The daily connections page and its 60-second refresh
 * (`optimize-tui-daily-experience`, 4.1–4.3).
 *
 * 4.1 — the list is built around the target, the matched rule and the node that
 * carries the connection; the detail carries the full chain and the cumulative
 * bytes. A missing fact says `未上报` and never becomes `0 B`.
 * 4.2 — the page refreshes itself once a minute while it is open: one read at a
 * time, the cursor keeps its connection id, a snapshot that fails to refresh is
 * marked stale, and leaving the page stops the loop.
 * 4.3 — `x` closes only the focused connection and does it immediately; `X`
 * opens a confirmation with Cancel focused and submits nothing until confirmed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

process.env['FORCE_COLOR'] = '1';

const React = await import('react');
const { DailyConnectionsScreen, TokenProvider, resolveTokens, frameLayout, dailyNavigation, chainLines } =
  await import('../dist/index.js');
const { ProductionApp } = await import('../dist/index.js');
const { fixedIpcClient, renderFrame, renderInteractive } = await import('./fixtures/tui-fixture.mjs');

const h = React.createElement;
const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

// ---------------------------------------------------------------- 4.1 facts

function row(overrides = {}) {
  return {
    key: 'conn-1',
    target: 'example.com:443',
    rule: 'DOMAIN-SUFFIX',
    proxy: 'JP 东京 01',
    chain: ['PROXY', 'AUTO', 'JP 东京 01'],
    downloadBytes: 1_572_864,
    uploadBytes: 2048,
    ...overrides,
  };
}

function model(overrides = {}) {
  return {
    rows: [row()],
    total: 1,
    filter: '',
    focusedKey: 'conn-1',
    loadedAt: NOW,
    stale: false,
    error: null,
    loading: false,
    detailOpen: false,
    readError: null,
    ...overrides,
  };
}

async function renderPage(value, columns, rows, options = {}) {
  const tokens = resolveTokens({
    env: { TERM: 'xterm-256color', LANG: 'C.UTF-8' },
    isTty: true,
    preset: 'daily',
  });
  const layout = frameLayout(columns, rows);
  const element = h(
    TokenProvider,
    { tokens },
    h(DailyConnectionsScreen, {
      layout,
      navigation: dailyNavigation(),
      activePage: 'connections',
      focusedNavId: null,
      brandItems: [],
      title: '连接',
      // Component tests exercise the page, not the preview action table.
      actions: [
        { id: 'connections.detail', label: '详情', accelerator: 'Enter', enabled: true, disabledReason: null },
        { id: 'connections.close', label: '关闭连接', accelerator: 'x', enabled: true, disabledReason: null },
        { id: 'connections.close-all', label: '关闭全部', accelerator: 'X', enabled: true, disabledReason: null },
      ],
      focusedActionId: null,
      model: value,
    }),
  );
  const { frame } = await renderFrame(element, columns, rows, options);
  return frame;
}

test('the row shows the target, the rule, the node and cumulative traffic', async () => {
  const frame = await renderPage(model(), 120, 36);
  assert.match(frame, /example\.com:443/);
  assert.match(frame, /DOMAIN-SUFFIX/);
  assert.match(frame, /JP 东京 01/);
  // 1.5 MiB + 2 KiB in one cumulative cell.
  assert.match(frame, /1\.5 MiB/);
  // Wide mode shows the detail beside the list.
  assert.match(frame, /连接详情/);
  assert.match(frame, /下行\s+1\.5 MiB/);
  assert.match(frame, /上行\s+2\.0 KiB/);
});

test('a missing fact says 未上报 and never looks like zero', async () => {
  const frame = await renderPage(
    model({
      rows: [
        row({
          target: null,
          rule: null,
          proxy: null,
          chain: [],
          downloadBytes: null,
          uploadBytes: null,
        }),
      ],
    }),
    120,
    36,
  );
  assert.doesNotMatch(frame, /0 B/, 'a missing counter must not render as zero bytes');
  assert.match(frame, /未上报/);
  // The detail keeps the fields, each saying why it is empty.
  assert.match(frame, /链路\s+未上报/);
});

test('a long chain stays complete in the detail and costs one hop in the list', async () => {
  const chain = ['PROXY', '自动选择', '中转', 'load-balance', 'JP 东京 01 · 一个很长的节点名'];
  const frame = await renderPage(model({ rows: [row({ chain, proxy: chain.at(-1) })] }), 80, 24);
  assert.doesNotMatch(frame, /PROXY → 自动选择/, 'the list must not try to draw the chain');
  // Open the detail: every hop is reachable, wrapped over several lines.
  const opened = await renderPage(
    model({ rows: [row({ chain, proxy: chain.at(-1) })], detailOpen: true }),
    80,
    24,
  );
  assert.match(opened, /链路/);
  for (const hop of chain) assert.match(opened, new RegExp(escapeRegExp(hop)));
});

test('chain wrapping never exceeds the width it is given', () => {
  const chain = ['A', 'B', 'C', 'D', 'E'];
  const lines = chainLines(chain, 6);
  assert.equal(lines.length > 1, true);
  for (const line of lines) {
    assert.equal([...line].length <= 6, true, `${line} is wider than 6 cells`);
  }
});

test('the adapter keeps an unreported counter as null, not as zero', async () => {
  const { dailyConnectionsView } = await import('../dist/tui/app/daily-view.js');
  const view = dailyConnectionsView({
    detailOpen: false,
    model: {
      rows: [
        {
          key: 'conn-1',
          host: 'example.com',
          destination: '93.184.216.34',
          rule: 'DOMAIN',
          chains: ['PROXY', 'JP 东京 01'],
          download: 0,
          upload: 0,
          trafficReported: false,
        },
        {
          key: 'conn-2',
          host: 'other.example',
          destination: '',
          rule: '',
          chains: [],
          download: 0,
          upload: 2048,
          trafficReported: true,
        },
      ],
      total: 2,
      filter: '',
      selectedKey: 'conn-1',
      loadedAt: NOW,
      stale: false,
      error: null,
      loading: false,
    },
  });
  assert.equal(view.rows[0].downloadBytes, null);
  assert.equal(view.rows[0].uploadBytes, null);
  assert.equal(view.rows[0].proxy, 'JP 东京 01');
  // A reported counter keeps its zero; a missing rule/chain is null.
  assert.equal(view.rows[1].downloadBytes, 0);
  assert.equal(view.rows[1].uploadBytes, 2048);
  assert.equal(view.rows[1].rule, null);
  assert.equal(view.rows[1].proxy, null);
});

test('the compact tier is a list; Enter-sized detail is a separate frame', async () => {
  const compact = await renderPage(model(), 60, 18);
  assert.match(compact, /连接列表/);
  assert.doesNotMatch(compact, /连接详情/, '60×18 shows the list first');
  assert.match(compact, /连接列表 · 1 条/);
  assert.match(compact, /j\/k 移动 · Enter 详情 · x 关闭 · X 全部关闭/, 'the hint row survives');
  const detail = await renderPage(model({ detailOpen: true }), 60, 18);
  assert.match(detail, /连接详情/);
  assert.match(detail, /Esc 返回列表/);
  // The last detail row is inside the card's budget: a card that claims more
  // rows than the page has loses its bottom, not the hint row.
  assert.match(detail, /ID\s+conn-1/, `the detail card lost its last row:\n${detail}`);
});

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ------------------------------------------------------- 4.2/4.3 production

function backend() {
  const control = {
    calls: [],
    inFlight: 0,
    overlaps: 0,
    fail: false,
    delayMs: 0,
    rows: [
      {
        id: 'conn-1',
        metadata: { host: 'example.com', destinationIP: '93.184.216.34' },
        rule: 'DOMAIN',
        chains: ['PROXY', 'JP 东京 01'],
        download: 1_048_576,
        upload: 1024,
      },
      {
        id: 'conn-2',
        metadata: { host: 'other.example', destinationIP: '93.184.216.35' },
        rule: 'IP-CIDR',
        chains: ['PROXY', 'HK 香港 01'],
        download: 2048,
        upload: 0,
      },
    ],
    client: null,
    deletes: [],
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
      'GET /v1/app/connections': async () => {
        control.calls.push(Date.now());
        if (control.inFlight > 0) control.overlaps += 1;
        control.inFlight += 1;
        try {
          if (control.delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, control.delayMs));
          }
          if (control.fail) throw new Error('controller down');
          return { connections: control.rows };
        } finally {
          control.inFlight -= 1;
        }
      },
    },
  });
  // Deletions are recorded separately so a failing close can be simulated.
  const request = client.request.bind(client);
  client.request = async (method, path, body) => {
    if (method === 'DELETE') {
      control.deletes.push(path);
      if (control.failDelete) throw new Error('controller refused the close');
      if (path === '/v1/app/connections') return { state: 'succeeded' };
      return { state: 'succeeded' };
    }
    return request(method, path, body);
  };
  control.client = client;
  return control;
}

async function withConnections(control, fn, options = {}) {
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client: control.client,
      columns: 100,
      rows: 30,
      now: () => new Date(NOW),
      connectionsIntervalMs: options.intervalMs,
    }),
    100,
    30,
  );
  try {
    await ui.send('4', 350);
    return await fn(ui);
  } finally {
    ui.close();
  }
}

const reads = (control) => control.calls.length;

test('the refresh keeps the selected connection and marks a failed one stale', async () => {
  const control = backend();
  await withConnections(
    control,
    async (ui) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(reads(control) >= 1, true, 'entering the page reads once');
      const before = reads(control);

      // Move to the second connection, then let a refresh land.
      await ui.send('j', 200);
      assert.match(ui.frame(), />.*other\.example/);
      control.rows = control.rows.map((entry) => ({ ...entry, download: entry.download + 1000 }));
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(reads(control) > before, true, 'the refresh ran');
      assert.match(ui.frame(), />.*other\.example/, 'the cursor kept its connection id');

      // A failed read keeps the rows and says they are old.
      control.fail = true;
      await new Promise((resolve) => setTimeout(resolve, 400));
      const frame = ui.frame();
      assert.match(frame, /other\.example/, 'the snapshot survives a failed refresh');
      assert.match(frame, /旧数据 · controller down/);
      control.fail = false;
    },
    { intervalMs: 120 },
  );
});

test('the refresh never overlaps itself and stops when the page is left', async () => {
  const control = backend();
  control.delayMs = 300;
  await withConnections(
    control,
    async (ui) => {
      // The mount status read also counts the connections; let it finish before
      // measuring the page's own cadence.
      await new Promise((resolve) => setTimeout(resolve, 450));
      control.overlaps = 0;
      await new Promise((resolve) => setTimeout(resolve, 700));
      assert.equal(control.overlaps, 0, 'two connection refresh reads were in flight at once');
      await ui.send('1', 250);
      const after = reads(control);
      await new Promise((resolve) => setTimeout(resolve, 600));
      assert.equal(reads(control), after, 'the loop kept reading after the page was left');
    },
    { intervalMs: 120 },
  );
});

test('a refresh that loses the selection says so and never retargets a close', async () => {
  const control = backend();
  await withConnections(
    control,
    async (ui) => {
      await ui.send('j', 200);
      assert.match(ui.frame(), />.*other\.example/);
      // The selected connection goes away between two refreshes.
      control.rows = control.rows.filter((entry) => entry.id !== 'conn-2');
      await new Promise((resolve) => setTimeout(resolve, 400));
      const frame = ui.frame();
      assert.match(frame, /所选连接已关闭或消失/);
      assert.deepEqual(control.deletes, [], 'the refresh itself closes nothing');
      // The cursor follows the row the list actually shows (the marker and the
      // cursor may not disagree); an explicit close then acts on that row.
      assert.match(frame, />.*example\.com/);
      await ui.send('x', 300);
      assert.deepEqual(control.deletes, ['/v1/app/connections/conn-1']);
    },
    { intervalMs: 120 },
  );
});

test('x closes only the focused connection, without a confirmation', async () => {
  const control = backend();
  await withConnections(control, async (ui) => {
    await ui.send('j', 200);
    await ui.send('x', 350);
    assert.deepEqual(control.deletes, ['/v1/app/connections/conn-2']);
    assert.doesNotMatch(ui.frame(), /Close every active connection/);
    assert.match(ui.frame(), /ok: connection closed|connection closed/);
  });
});

test('a failed close reports the daemon reason instead of success', async () => {
  const control = backend();
  control.failDelete = true;
  await withConnections(control, async (ui) => {
    await ui.send('x', 350);
    assert.deepEqual(control.deletes, ['/v1/app/connections/conn-1']);
    const frame = ui.frame();
    assert.match(frame, /controller refused the close/);
    assert.doesNotMatch(frame, /ok: connection closed/);
  });
});

test('close-all confirms with Cancel focused and submits only once confirmed', async () => {
  const control = backend();
  await withConnections(control, async (ui) => {
    await ui.send('X', 300);
    assert.match(ui.frame(), /Close every active connection/);
    await ui.send('\u001b', 250);
    assert.deepEqual(control.deletes, [], 'Esc never closes anything');

    await ui.send('X', 300);
    await ui.send('\r', 350);
    assert.deepEqual(control.deletes, [], 'Enter on the focused Cancel does nothing');
    await ui.send('X', 300);
    await ui.send('j', 150);
    await ui.send('\r', 350);
    assert.deepEqual(control.deletes, ['/v1/app/connections'], 'confirming closes all once');
  });
});

test('two manual refreshes join one read instead of stacking', async () => {
  const control = backend();
  control.delayMs = 250;
  await withConnections(
    control,
    async (ui) => {
      // Let the entry read (and the mount status read) settle first.
      await new Promise((resolve) => setTimeout(resolve, 500));
      control.overlaps = 0;
      const before = reads(control);
      await ui.send('r', 60);
      await ui.send('r', 60);
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(control.overlaps, 0, 'a refresh stacked on the read in flight');
      assert.equal(reads(control) - before, 1, 'two refreshes must share one read');
    },
    { intervalMs: 60_000 },
  );
});
