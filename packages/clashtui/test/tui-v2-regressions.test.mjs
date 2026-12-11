/**
 * Regression tests for the reported acceptance defects (Standards + Spec).
 *
 * Every case here drives the same code the production TUI uses: the real
 * `V2App` over a fake IPC client, the real daemon router over a temporary
 * instance, and the real page components rendered through Ink. Nothing here
 * talks to a controller, a real network endpoint or the user's instance.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';

import * as React from 'react';
import { render } from 'ink';

import {
  buildGeneration,
  ActivityPage,
  ActivityWorkflow,
  AdaptiveShell,
  CommandPalette,
  ConfigWorkflow,
  ConnectionsWorkflow,
  ControllerLogBuffer,
  ApplicationError,
  OperationRunner,
  OperationStore,
  createOperationMiddleware,
  newOperationId,
  operationKind,
  HelpOverlay,
  LogsWorkflow,
  NodeWorkflow,
  OverviewPage,
  ShellState,
  V2App,
  classifyOutcome,
  clampIndex,
  createApplicationRouter,
  displayWidth,
  emptyStateV2,
  exitIpStale,
  filterRows,
  focusIndex,
  formatExitIp,
  layoutFor,
  readStateV2,
  serializeInstance,
  serializeStateV2,
  statusLabel,
  unwrapProxyMap,
} from '../dist/index.js';
import {
  ConnectionsPage as V2ConnectionsPage,
  LogsPage as V2LogsPage,
} from '../dist/tui/v2/components.js';
import { stripAnsi } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const PROFILE_A = 'prof_111111111111111111111111';
const PROFILE_B = 'prof_222222222222222222222222';

// ------------------------------------------------------------------ harness

function fakeClient(routes = {}) {
  const calls = [];
  const handlers = [];
  return {
    calls,
    on(method, path, handler) {
      handlers.push({ method, path, handler });
    },
    async status() {
      return { state: { revision: 3, activeProfileId: PROFILE_A }, daemon: { pendingOperations: 0 } };
    },
    async request(method, path, body) {
      calls.push({ method, path, body });
      for (const entry of [...handlers].reverse()) {
        if (entry.method === method && entry.path === path) {
          if (entry.handler instanceof Error) throw entry.handler;
          const reply = entry.handler(body);
          if (reply instanceof Error) throw reply;
          return reply;
        }
      }
      if (routes[`${method} ${path}`] !== undefined) {
        return routes[`${method} ${path}`];
      }
      return defaultReply(path);
    },
  };
}

function defaultReply(path) {
  if (path === '/v1/app/profiles') {
    return [
      {
        profileId: PROFILE_A,
        name: 'alpha',
        sourceKind: 'url',
        savedGenerationId: 'gen_a',
        active: 'applied',
        scheduleEnabled: false,
        nextDueAt: null,
      },
      {
        profileId: PROFILE_B,
        name: 'beta',
        sourceKind: 'file',
        savedGenerationId: 'gen_b',
        active: 'saved',
        scheduleEnabled: false,
        nextDueAt: null,
      },
    ];
  }
  if (path === '/v1/app/proxies') {
    return { proxies: { PROXY: { all: ['alpha', 'beta', 'net-1', 'net-2', 'net-3'], now: 'alpha' } } };
  }
  if (path.startsWith('/v1/operations')) return { operations: [] };
  if (path === '/v1/app/connections') return { connections: [] };
  if (path.startsWith('/v1/app/logs')) return { lines: [], streamError: null };
  if (path === '/v1/app/doctor') return { checks: [] };
  if (path === '/v1/app/mode') return { mode: 'rule' };
  if (path === '/v1/app/runtime') return { tun: { enable: true }, mixedPort: 7890 };
  return {};
}

class FrameOut extends Writable {
  constructor(columns, rows) {
    super();
    this.columns = columns;
    this.rows = rows;
    this.isTTY = false;
    this.chunks = [];
  }
  _write(chunk, _encoding, callback) {
    this.chunks.push(chunk.toString());
    callback();
  }
  /** Last complete frame Ink painted for a shell render. */
  last() {
    const painted = this.chunks.filter((chunk) => chunk.trim() !== '');
    for (let index = painted.length - 1; index >= 0; index -= 1) {
      if (painted[index].includes('clashtui · ')) return painted[index];
    }
    return painted.at(-1) ?? '';
  }
  all() {
    return this.chunks.join('');
  }
}

class FrameIn extends PassThrough {
  constructor() {
    super();
    this.isTTY = true;
    this.setRawMode = () => {};
  }
}

function frameLines(frame) {
  const lines = frame.split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

async function settle(ms = 160) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function renderElement(element, columns, rows) {
  const stdout = new FrameOut(columns, rows);
  const stdin = new FrameIn();
  // debug mode keeps the frames plain and unthrottled, so a frame can be
  // inspected without a TTY. It never changes what the app renders.
  const instance = render(React.createElement(React.Fragment, null, element), {
    stdout,
    stderr: stdout,
    stdin,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await settle();
  // `node --test` exports FORCE_COLOR=1 into a test child when its own stdout
  // is a TTY, so the same frame carries SGR from a terminal and plain text from
  // a pipe. Frames are compared and measured as visible cells, never as escape
  // bytes (`displayWidth('\u001b[1m')` is not zero).
  const frame = () => stripAnsi(stdout.last());
  return {
    stdout,
    stdin,
    instance,
    frame,
    lines: () => frameLines(frame()),
    send: async (text, wait = 160) => {
      stdin.write(text);
      await settle(wait);
    },
    close: () => instance.unmount(),
  };
}

async function renderInShell(element, columns, rows) {
  return renderElement(
    React.createElement(
      AdaptiveShell,
      {
        state: new ShellState({ columns, rows, footerRows: 1 }),
        title: 'clashtui',
      },
      element,
    ),
    columns,
    rows,
  );
}

async function withApp(client, columns, rows, fn) {
  const harness = await renderElement(
    React.createElement(V2App, { client, columns, rows }),
    columns,
    rows,
  );
  try {
    return await fn(harness);
  } finally {
    harness.close();
  }
}

// ------------------------------------------------------- Standards: layout

test('the production shell never paints past the terminal height', async () => {
  for (const [columns, rows] of [[120, 36], [80, 24], [60, 18]]) {
    await withApp(fakeClient(), columns, rows, async (app) => {
      const lines = app.lines();
      assert.equal(
        lines.length <= rows,
        true,
        `${columns}x${rows} painted ${lines.length} rows:\n${lines.join('\n')}`,
      );
      assert.equal(lines.length >= rows - 1, true, 'the shell fills its row budget');
      for (const line of lines) {
        assert.equal(
          displayWidth(line) <= columns,
          true,
          `${columns}x${rows} line is ${displayWidth(line)} cells: ${JSON.stringify(line)}`,
        );
      }
      assert.match(app.frame(), /clashtui · profiles/);
      assert.match(app.frame(), /Refresh/);
      assert.match(app.frame(), /Help/);
    });
  }
});

test('footer rows are subtracted from the body budget in every layout', () => {
  const wide = layoutFor(120, 36);
  assert.equal(wide.footerRows, 3);
  assert.equal(wide.rows - wide.contentRows >= 5, true);
  const compact = layoutFor(80, 24);
  assert.equal(compact.rows - compact.contentRows >= 5, true);
  const single = layoutFor(60, 18);
  assert.equal(single.rows - single.contentRows >= 5, true);
  // A one-row terminal still gets a usable body instead of a negative budget.
  assert.equal(layoutFor(1, 1).contentRows >= 1, true);
  // The row budget is the same before and after a resize round trip.
  const resized = new ShellState({ columns: 120, rows: 36 }).resize(60, 18);
  assert.equal(resized.layout.rows - resized.layout.contentRows, 18 - 12);
});

test('help and command search render a bounded, scrollable window', async () => {
  const many = Array.from({ length: 40 }, (_, index) => ({
    id: `action-${String(index)}`,
    label: `Action ${String(index).padStart(2, '0')}`,
    shortcut: null,
    enabled: true,
    disabledReason: null,
  }));

  const first = await renderInShell(
    React.createElement(HelpOverlay, { actions: many, selected: 0, height: 5 }),
    60,
    18,
  );
  const firstLines = first.lines();
  first.close();
  assert.match(firstLines.join('\n'), /↓ 35 more/);
  assert.match(firstLines.join('\n'), /Action 00/);
  assert.doesNotMatch(firstLines.join('\n'), /Action 39/);
  assert.doesNotMatch(firstLines.join('\n'), /Action 07/, 'only the window is rendered');

  const scrolled = await renderInShell(
    React.createElement(HelpOverlay, { actions: many, selected: 39, height: 5 }),
    60,
    18,
  );
  const scrolledText = scrolled.lines().join('\n');
  scrolled.close();
  assert.match(scrolledText, /↑ 35 more/);
  assert.match(scrolledText, /Action 39/);
  assert.doesNotMatch(scrolledText, /Action 00/);

  const palette = await renderInShell(
    React.createElement(CommandPalette, {
      query: 'a',
      matches: many,
      selected: 0,
      height: 4,
    }),
    60,
    18,
  );
  const paletteLines = palette.lines();
  palette.close();
  assert.match(paletteLines.join('\n'), /↓ 36 more/);
  assert.match(paletteLines.join('\n'), /Action 00/);
  assert.doesNotMatch(paletteLines.join('\n'), /Action 39/);
});

test('the real help and command search scroll instead of closing on any key', async () => {
  await withApp(fakeClient(), 80, 24, async (app) => {
    await app.send('?', 200);
    const opened = app.frame();
    assert.match(opened, /Help/);
    assert.match(opened, /↓ \d+ more/, 'the action list is windowed');
    const lastBefore = /Go to system/.test(opened);

    // Scrolling must not dismiss the overlay.
    for (let step = 0; step < 12; step += 1) {
      await app.send('j', 40);
      assert.match(app.frame(), /Help/, 'help stays open while scrolling');
    }
    assert.match(app.frame(), /↑ \d+ more/);
    assert.equal(lastBefore || /Go to system/.test(app.frame()), true, 'later actions are reachable');

    await app.send('q', 200);
    assert.doesNotMatch(app.frame(), /Esc closes/, 'q closes help instead of quitting');

    await app.send('\u000b', 200);
    assert.match(app.frame(), /Command search/);
    await app.send('scr', 120);
    assert.match(app.frame(), /Command search/);
    await app.send('\u001b', 200);
    assert.doesNotMatch(app.frame(), /Command search/);
  });
});

// --------------------------------------------- Standards: focus, cancel, IO

test('filtering and sorting keep the same node focused', async () => {
  const client = fakeClient();
  client.on('POST', '/v1/app/proxies/select', () => ({ verified: true }));
  await withApp(client, 80, 24, async (app) => {
    await app.send('2');
    await app.send('/');
    await app.send('net', 60);
    await app.send('\r', 200);
    assert.match(app.frame(), /filter: net/);
    await app.send('j', 200);

    const before = app.lines().filter((line) => />\s+net-/.test(line));
    assert.equal(before.length, 1, 'exactly one focused node');
    assert.match(before[0], /net-2/);

    await app.send('o', 300);
    const after = app.lines().filter((line) => />\s+net-/.test(line));
    assert.equal(after.length, 1, 'the focused node stays visible after sorting');
    assert.match(after[0], /net-2/, 'the same object stays focused across the sort');

    // Enter after the sort must still select the node the user sees focused.
    await app.send('\r', 300);
    const selects = client.calls.filter((call) => call.path === '/v1/app/proxies/select');
    assert.equal(selects.length, 1, 'Enter sends the selection request');
    assert.deepEqual(selects[0].body, { group: 'PROXY', node: 'net-2' });
  });
});

test('the cursor is clamped to the list that is actually on screen', () => {
  assert.equal(clampIndex(7, 2), 1);
  assert.equal(clampIndex(-3, 2), 0);
  assert.equal(clampIndex(4, 0), 0);
  const rows = [{ name: 'a', key: 'g/a' }, { name: 'b', key: 'g/b' }];
  assert.equal(focusIndex(rows, 'g/b'), 1);
  assert.equal(focusIndex(rows, 'gone'), 0);
  assert.deepEqual(filterRows(rows, 'B').map((row) => row.name), ['b']);
});

test('switching pages restores that page cursor and Enter still acts', async () => {
  const client = fakeClient();
  client.on('GET', '/v1/operations?limit=100', () => ({
    operations: Array.from({ length: 8 }, (_, index) => ({
      operationId: `op_${String(index)}`,
      kind: 'profile.refresh',
      state: 'succeeded',
      stage: 'applying',
      acceptedAt: NOW,
      updatedAt: NOW,
    })),
  }));
  client.on('POST', `/v1/app/profiles/${PROFILE_B}/use`, () => ({ outcome: 'applied_confirmed' }));

  await withApp(client, 80, 24, async (app) => {
    await app.send('j', 200);
    await app.send('6', 200);
    await app.send('j', 60);
    await app.send('j', 60);
    await app.send('j', 200);
    await app.send('3', 200);
    await app.send('\r', 250);
    const uses = client.calls.filter((call) => call.path.endsWith('/use'));
    assert.equal(uses.length, 1, `expected one use request, saw ${JSON.stringify(client.calls.map((c) => c.path))}`);
    assert.equal(uses[0].path, `/v1/app/profiles/${PROFILE_B}/use`);
  });
});

test('cancelling an operation is accepted while another task is running', async () => {
  const client = fakeClient();
  client.on('GET', '/v1/operations?limit=100', () => ({
    operations: [
      {
        operationId: 'op_running',
        kind: 'profile.refresh',
        state: 'running',
        stage: 'applying',
        acceptedAt: NOW,
        updatedAt: NOW,
      },
    ],
  }));
  client.on('POST', `/v1/app/profiles/${PROFILE_A}/refresh`, () => new Promise(() => {}));
  client.on('POST', '/v1/operations/op_running/cancel', () => ({ state: 'cancelled' }));

  await withApp(client, 80, 24, async (app) => {
    await app.send('f', 200);
    assert.doesNotMatch(app.frame(), /refresh profile: /, 'the task is still running');
    await app.send('6', 200);
    await app.send('c', 300);
    const cancels = client.calls.filter((call) => call.path.endsWith('/cancel'));
    assert.equal(cancels.length, 1, 'the cancel request must not wait for the running task');
    assert.equal(cancels[0].method, 'POST');
  });
});

// --------------------------------------------------- Spec: honest outcomes

test('a resolved request with a failed outcome is not reported as success', async () => {
  assert.equal(classifyOutcome({ outcome: 'applied_confirmed' }).tone, 'success');
  assert.equal(classifyOutcome({ outcome: 'failed' }).tone, 'danger');
  assert.equal(classifyOutcome({ state: 'failed' }).tone, 'danger');
  assert.equal(classifyOutcome({ outcome: 'failed_unchanged' }).tone, 'danger');
  assert.equal(classifyOutcome({ verified: false }).tone, 'danger');
  assert.equal(classifyOutcome({ outcome: 'pending_restart' }).tone, 'warning');
  assert.equal(classifyOutcome('done').tone, 'success');

  const client = fakeClient();
  client.on('POST', `/v1/app/profiles/${PROFILE_A}/refresh`, () => ({
    outcome: 'failed',
    message: 'the controller rejected the candidate',
  }));

  await withApp(client, 80, 24, async (app) => {
    await app.send('f', 300);
    const output = app.stdout.all();
    assert.doesNotMatch(output, /refresh profile: ok/);
    assert.match(app.frame(), /refresh profile: the controller rejected the candidate/);
  });
});

test('stopping a script keeps the plain and mixin bindings', async () => {
  const root = tempRoot('overrides');
  seedInstance(root);
  const statePath = join(root, 'state', 'current.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  state.profiles = {
    [PROFILE_A]: {
      profileId: PROFILE_A,
      name: 'alpha',
      source: { kind: 'url', fingerprint: 'b'.repeat(64) },
      sourceRevision: 1,
      override: {
        kind: 'plain',
        assetId: 'a'.repeat(64),
        plainAssetId: 'a'.repeat(64),
        scriptAssetId: 'b'.repeat(64),
        mixinAssetId: 'c'.repeat(64),
      },
      settings: {},
      selections: {},
      schedule: {
        enabled: false,
        intervalSeconds: null,
        nextDueAt: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        failureCount: 0,
      },
      metadata: {
        quota: null,
        fetchedAt: NOW,
        etag: null,
        lastModified: null,
        lastApplyAt: null,
      },
      saved: null,
      apply: { kind: 'saved' },
    },
  };
  writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });

  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
  });
  await application.dispatch('POST', `/profiles/${PROFILE_A}/overrides/disable`, {
    kind: 'script',
  });
  const after = readStateV2(join(root, 'state', 'current.json'));
  const binding = after.profiles[PROFILE_A].override;
  assert.equal(binding.scriptAssetId ?? null, null, 'only the script slot is cleared');
  assert.equal(binding.kind, 'plain');
  assert.equal(binding.assetId, 'a'.repeat(64), 'the plain override stays bound');
  assert.equal(binding.mixinAssetId, 'c'.repeat(64), 'the mixin stays bound');

  // An explicit whole-binding reset is still available for the CLI.
  await application.dispatch('POST', `/profiles/${PROFILE_A}/overrides/bind`, { asset: null });
  const cleared = readStateV2(join(root, 'state', 'current.json')).profiles[PROFILE_A].override;
  assert.deepEqual(cleared, { kind: 'none', assetId: null });
});

// ----------------------------------------------------------- Spec: proxies

test('profile detail reads the stored record, not a flat guess', async () => {
  const client = fakeClient();
  // Exactly what the daemon serves for one profile.
  client.on('GET', `/v1/app/profiles/${PROFILE_A}`, () => ({
    profileId: PROFILE_A,
    name: 'alpha',
    sourceKind: 'url',
    sourceRevision: 1,
    saved: { generationId: 'gen_a', revision: 2 },
    active: 'applied',
    overrideKind: 'script',
    settings: { 'mixed-port': 7891 },
    selections: {},
    schedule: {
      enabled: true,
      intervalSeconds: 21600,
      nextDueAt: '2026-12-01T00:00:00.000Z',
      lastAttemptAt: null,
      lastSuccessAt: null,
      failureCount: 0,
    },
    metadata: {},
  }));
  const workflow = new ConfigWorkflow(client);
  const detail = await workflow.detail(PROFILE_A);
  assert.equal(detail.ok, true);
  assert.equal(detail.data.savedGenerationId, 'gen_a');
  assert.equal(detail.data.scheduleEnabled, true);
  assert.equal(detail.data.nextDueAt, '2026-12-01T00:00:00.000Z');
  assert.equal(detail.data.overrideKind, 'script');
  assert.equal(statusLabel(detail.data), 'applied');
});

test('an exit-IP report renders its address and caveats, never raw JSON', () => {
  assert.equal(formatExitIp({ ip: '203.0.113.7', transport: 'proxy', consistent: true }), '203.0.113.7');
  assert.equal(formatExitIp({ ip: null, transport: 'proxy' }), 'unknown');
  assert.equal(
    formatExitIp({ ip: '203.0.113.7', transport: 'direct', consistent: false }),
    '203.0.113.7 (direct, not the proxy, sources disagree)',
  );
  assert.equal(formatExitIp('nonsense'), 'unknown');
});

test('a mutation keeps its IPC error code through the operation queue', async () => {
  const root = tempRoot('ops-middleware');
  seedInstance(root);
  const store = new OperationStore(root, { now: () => new Date(NOW) });
  const { epoch } = await store.rotateEpoch();
  const runner = new OperationRunner(store, { pollMs: 5 });
  const middleware = createOperationMiddleware({
    runner,
    newOperationId: () => newOperationId(epoch),
  });

  // The durable record only holds a generic code, but the caller keeps `not_found`.
  await assert.rejects(
    () =>
      middleware('proxy.test', {}, async () => {
        throw new ApplicationError('not_found', 'proxy group NOPE is not present');
      }),
    (error) => error instanceof ApplicationError && error.code === 'not_found',
  );
  const listed = await store.list({ limit: 10 });
  assert.equal(listed.operations[0].state, 'failed');
  assert.match(listed.operations[0].error.message, /NOPE is not present/);

  const result = await middleware('proxy.test', {}, async () => ({ ok: 1 }));
  assert.deepEqual(result, { ok: 1 });
  runner.stop();
});

test('operation kinds name the route instead of a single app.mutation label', () => {
  assert.equal(operationKind('POST', '/profiles'), 'profile.import');
  assert.equal(operationKind('DELETE', '/profiles/p1'), 'profile.delete');
  assert.equal(operationKind('POST', '/profiles/p1/refresh'), 'profile.refresh');
  assert.equal(operationKind('POST', '/profiles/p1/use'), 'profile.use');
  assert.equal(operationKind('POST', '/profiles/p1/overrides/disable'), 'profile.override.disable');
  assert.equal(operationKind('POST', '/proxies/test'), 'proxy.test');
  assert.equal(operationKind('POST', '/proxies/select'), 'proxy.select');
  assert.equal(operationKind('POST', '/mode'), 'mode.set');
  assert.equal(operationKind('DELETE', '/connections/c1'), 'connection.close');
  assert.equal(operationKind('DELETE', '/connections'), 'connection.close-all');
  assert.equal(operationKind('POST', '/service/restart'), 'service.restart');
  assert.equal(operationKind('POST', '/profile-import'), 'app.set');
});

test('domain failures reach the caller as typed IPC errors', async () => {
  const root = tempRoot('translate');
  seedInstance(root);
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    controllerClient: {
      getProxies: async () => ({ proxies: {} }),
      selectProxy: async () => {},
      testProxyDelay: async () => 1,
      getMode: async () => 'rule',
      setMode: async () => {},
    },
  });

  // No profile exists: NodeSelectionError('profile_not_found') must not become
  // internal_error on the way out.
  await assert.rejects(
    () => application.dispatch('POST', '/proxies/select', { group: 'PROXY', node: 'n1' }),
    (error) => error instanceof ApplicationError && error.code === 'not_found',
  );
  // An ApplicationError keeps its own code untouched.
  await assert.rejects(
    () => application.dispatch('POST', '/mode', { mode: 'bogus' }),
    (error) => error instanceof ApplicationError && error.code === 'invalid_request',
  );
});

test('the controller proxy envelope is unwrapped exactly once', () => {
  const inner = { PROXY: { type: 'Selector', all: ['n1'], now: 'n1' } };
  assert.deepEqual(unwrapProxyMap({ proxies: inner }), inner);
  assert.deepEqual(unwrapProxyMap(inner), inner, 'a flat map passes through');
  assert.deepEqual(unwrapProxyMap({ proxies: null }), { proxies: null });
  assert.deepEqual(unwrapProxyMap({}), {});
});

test('group tests use the controller group probe and qualified keys', async () => {
  const root = tempRoot('proxies');
  seedInstance(root);
  const groupCalls = [];
  const proxyCalls = [];
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    controllerClient: {
      // The real controller nests the map under `proxies`; provider nodes are
      // not addressable as /proxies/<name>, only the group probe reaches them.
      getProxies: async () => ({
        proxies: {
          PROXY: { type: 'Selector', all: ['n1', 'n2', 'REJECT'], now: 'n1' },
          n1: { type: 'Shadowsocks' },
        },
      }),
      selectProxy: async () => {},
      testProxyDelay: async (name) => {
        proxyCalls.push(name);
        return undefined;
      },
      testGroupDelay: async (name, timeoutMs) => {
        groupCalls.push({ name, timeoutMs });
        return { n1: 24 };
      },
    },
  });

  const report = await application.dispatch('POST', '/proxies/test', { group: 'PROXY' });
  assert.deepEqual(groupCalls, [{ name: 'PROXY', timeoutMs: undefined }]);
  assert.deepEqual(proxyCalls, [], 'provider nodes are never probed one by one');
  assert.deepEqual(
    report.measurements.map((entry) => [entry.target.key, entry.status, entry.delayMs]),
    [
      ['PROXY/n1', 'ok', 24],
      ['PROXY/n2', 'timeout', null],
    ],
  );
  assert.deepEqual(report.skipped, ['PROXY/REJECT']);
  assert.equal(report.complete, false);

  await assert.rejects(
    () => application.dispatch('POST', '/proxies/test', { group: 'MISSING' }),
    (error) => error instanceof ApplicationError && error.code === 'not_found',
  );

  // `GET /proxies` keeps serving the controller envelope other readers expect.
  const listing = await application.dispatch('GET', '/proxies');
  assert.deepEqual(Object.keys(listing), ['proxies', 'mainGroup']);
  assert.equal(
    listing.mainGroup,
    null,
    'no applied generation means no main group; the client falls back explicitly',
  );

  // A core (or fake) that already answers with the flat map keeps working.
  const flatRoot = tempRoot('proxies-flat');
  seedInstance(flatRoot);
  const flat = createApplicationRouter(flatRoot, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    controllerClient: {
      getProxies: async () => ({
        PROXY: { type: 'Selector', all: ['n1'], now: 'n1' },
        n1: { type: 'Shadowsocks' },
      }),
      selectProxy: async () => {},
      testProxyDelay: async () => 7,
      testGroupDelay: async () => ({ n1: 7 }),
    },
  });
  const flatReport = await flat.dispatch('POST', '/proxies/test', { group: 'PROXY' });
  assert.deepEqual(
    flatReport.measurements.map((entry) => entry.target.key),
    ['PROXY/n1'],
  );
});

test('the node workflow matches measurements and rejects an empty report', async () => {
  const client = fakeClient();
  client.on('GET', '/v1/app/proxies', () => ({
    proxies: { PROXY: { all: ['n1', 'n2'], now: 'n1' } },
  }));
  const workflow = new NodeWorkflow(client);
  await workflow.load();

  // Legacy/other namespaces must still resolve to the node that was measured.
  client.on('POST', '/v1/app/proxies/test', () => ({
    measurements: [
      { target: { key: 'inline/n1', name: 'n1' }, status: 'ok', delayMs: 12 },
      { target: { key: 'inline/n2', name: 'n2' }, status: 'timeout', delayMs: null },
    ],
  }));
  const rows = await workflow.test('gen_1');
  assert.equal(rows.ok, true);
  assert.equal(rows.data.find((row) => row.key === 'PROXY/n1').delayMs, 12);
  assert.equal(rows.data.find((row) => row.key === 'PROXY/n2').status, 'timeout');

  client.on('POST', '/v1/app/proxies/test', () => ({ measurements: [] }));
  const empty = await workflow.test('gen_1');
  assert.equal(empty.ok, false);
  assert.match(empty.error.message, /no measurements/);

  client.on('POST', '/v1/app/proxies/select', () => ({ verified: false }));
  workflow.focus('PROXY/n2');
  const unverified = await workflow.select();
  assert.equal(unverified.ok, false);
  assert.match(unverified.error.message, /did not confirm/);
});

// ------------------------------------------- Spec: connections, activity, IP

test('connection rows show the destination from the connection metadata', async () => {
  const client = {
    async request() {
      return {
        connections: [
          {
            id: 'c1',
            upload: 10,
            download: 20,
            chains: ['PROXY', 'node'],
            rule: 'DomainSuffix',
            rulePayload: 'example.com',
            metadata: {
              host: 'example.com',
              destinationIP: '198.51.100.7',
              network: 'tcp',
            },
          },
        ],
      };
    },
  };
  const workflow = new ConnectionsWorkflow(client);
  await workflow.load();
  assert.equal(workflow.rows[0].host, 'example.com');
  assert.equal(workflow.rows[0].destination, '198.51.100.7');

  const page = await renderInShell(
    React.createElement(V2ConnectionsPage, { rows: workflow.rows, selected: 0, offline: false }),
    80,
    24,
  );
  const text = page.lines().join('\n');
  page.close();
  assert.match(text, /example\.com → 198\.51\.100\.7/);

  // A connection with no sniffed host still shows its destination address.
  const ipOnly = {
    async request() {
      return {
        connections: [
          {
            id: 'c2',
            chains: ['PROXY'],
            metadata: { host: '', destinationIP: '203.0.113.205', network: 'tcp' },
          },
        ],
      };
    },
  };
  const second = new ConnectionsWorkflow(ipOnly);
  await second.load();
  assert.equal(second.rows[0].host, '203.0.113.205');
});

test('activity details keep the failure and the operation result', async () => {
  const client = fakeClient();
  client.on('GET', '/v1/operations?limit=100', () => ({
    operations: [
      {
        operationId: 'op_failed',
        kind: 'profile.apply',
        state: 'failed',
        stage: 'publishing',
        acceptedAt: NOW,
        updatedAt: '2026-11-30T12:00:04.000Z',
        finishedAt: '2026-11-30T12:00:04.000Z',
        result: { generationId: 'gen_x', applied: false },
        error: { code: 'publish_rejected', message: 'the controller refused the config' },
      },
    ],
  }));
  const workflow = new ActivityWorkflow(client);
  await workflow.load();
  const item = workflow.items[0];
  assert.equal(item.finishedAt, '2026-11-30T12:00:04.000Z');
  assert.equal(item.elapsedMs, 4000);
  assert.deepEqual(item.error, {
    code: 'publish_rejected',
    message: 'the controller refused the config',
  });
  assert.match(item.result, /gen_x/);

  const page = await renderInShell(
    React.createElement(ActivityPage, {
      items: [item],
      selected: 0,
      detailOpen: true,
      offline: false,
    }),
    80,
    24,
  );
  const text = page.lines().join('\n');
  page.close();
  assert.match(text, /publish_rejected/);
  assert.match(text, /the controller refused the config/);
  assert.match(text, /ended: 2026-11-30T12:00:04\.000Z/);

  // A succeeded operation has no error, so its result is the evidence on show.
  const success = await renderInShell(
    React.createElement(ActivityPage, {
      items: [{ ...item, state: 'succeeded', error: null, failure: null }],
      selected: 0,
      detailOpen: true,
      offline: false,
    }),
    80,
    24,
  );
  const successText = success.lines().join('\n');
  success.close();
  assert.match(successText, /gen_x/);
});

test('an exit-IP report is stale once the active config changes', async () => {
  const record = { value: '{"ip":"203.0.113.7"}', checkedAt: NOW, generationId: 'gen_a', revision: 3 };
  assert.equal(exitIpStale(record, 'gen_a', 3), false);
  assert.equal(exitIpStale(record, 'gen_b', 4), true);
  assert.equal(exitIpStale(null, 'gen_b', 4), false);

  const page = await renderInShell(
    React.createElement(OverviewPage, {
      activeName: 'alpha',
      mode: 'rule',
      revision: 5,
      pending: 0,
      problem: null,
      tun: 'on',
      mixedPort: 7890,
      exitIp: record.value,
      exitCheckedAt: record.checkedAt,
      exitStale: true,
    }),
    100,
    30,
  );
  const text = page.lines().join('\n');
  page.close();
  assert.match(text, /exit IP is stale/);
  assert.match(text, /the config changed since this check/);
});

// ------------------------------------------------------------ Spec: logs

test('log stream failures are reported instead of an empty list', async () => {
  const client = fakeClient({});
  client.on('GET', '/v1/app/logs?limit=200&filter=', () => ({
    lines: [{ time: NOW, type: 'info', payload: 'ready' }],
    streamError: 'controller refused the log stream',
  }));
  const workflow = new LogsWorkflow(client);
  const loaded = await workflow.load('');
  assert.equal(loaded.ok, true);
  assert.equal(workflow.streamError, 'controller refused the log stream');
  assert.equal(workflow.rows.length, 1);

  client.on('GET', '/v1/app/logs?limit=200&filter=', () => new Error('daemon offline'));
  const failed = await workflow.load('');
  assert.equal(failed.ok, false);
  assert.equal(workflow.rows.length, 1, 'the last good snapshot is kept');
  assert.match(workflow.readError, /daemon offline/);

  const page = await renderInShell(
    React.createElement(V2LogsPage, {
      rows: workflow.rows,
      selected: 0,
      filter: '',
      offline: false,
      problem: workflow.readError,
    }),
    80,
    24,
  );
  const text = page.lines().join('\n');
  page.close();
  assert.match(text, /log stream: daemon offline/);

  const root = tempRoot('logs');
  seedInstance(root);
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    logs: {
      snapshot: () => [{ time: NOW, type: 'warning', payload: 'buffered' }],
      streamError: () => 'controller refused the log stream',
      clear: () => {},
      setLevel: () => {},
    },
  });
  const reply = await application.dispatch('GET', '/logs');
  assert.deepEqual(reply, {
    lines: [{ time: NOW, type: 'warning', payload: 'buffered' }],
    streamError: 'controller refused the log stream',
  });
});

test('the manager log buffer records why its stream is broken', () => {
  let report = () => {};
  const buffer = new ControllerLogBuffer({
    controller: '127.0.0.1:19090',
    createStream: (options) => {
      report = () => options.onError?.(new Error('controller refused the log stream'));
      return { start: () => {}, stop: () => {}, setLevel: () => {} };
    },
  });
  assert.deepEqual(buffer.snapshot(10, ''), []);
  assert.equal(buffer.streamError(), null);
  report();
  assert.equal(buffer.streamError(), 'controller refused the log stream');
  buffer.stop();
});

// ------------------------------------------------------------------ helpers

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-v2-regress-${label}-`));
}

function seedInstance(root) {
  writeFileSync(
    join(root, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: INSTANCE_ID,
      user: 'tester',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'mihomo-core' },
      endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
      createdAt: NOW,
    }),
    { mode: 0o600 },
  );
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2(emptyStateV2(NOW)),
    { mode: 0o600 },
  );
}

test('the main group is the MATCH target, never the built-in GLOBAL group', async () => {
  // The controller always reports `GLOBAL` (every node), so a client that picks
  // the first group by name opened Proxies on a catalogue nobody selects and
  // probed all 80 nodes instead of the real exit group.
  const root = tempRoot('main-group');
  seedInstance(root);
  const state = readStateV2(join(root, 'state', 'current.json'));
  const generationId = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';
  // Built through the real builder: a hand-written config would bypass the
  // manifest the applied-generation reader verifies.
  await buildGeneration({
    instanceRoot: root,
    controller: { endpoint: '127.0.0.1:19090', secret: 'controller-secret', mixedPort: 7890 },
    profileId: 'prof_210fcefc7e49de16c4e1f2a7',
    profileName: 'xueshanlink',
    sourceRevision: 1,
    sourceText: [
      'mixed-port: 7890',
      'proxy-groups:',
      '  - {name: 雪山·Link, type: select, proxies: [自动选择]}',
      '  - {name: 自动选择, type: url-test, proxies: [n1]}',
      'rules:',
      '  - DOMAIN-SUFFIX,example.com,自动选择',
      '  - MATCH,雪山·Link',
      '',
    ].join('\n'),
    plain: null,
    script: null,
    mixin: null,
    settings: {},
    generationId,
    now: NOW,
  });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      ...state,
      revision: state.revision + 1,
      activeGenerationId: generationId,
    }),
  );
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
    controllerClient: {
      getProxies: async () => ({
        proxies: {
          GLOBAL: { type: 'Selector', all: ['n1'], now: 'n1' },
          雪山·Link: { type: 'Selector', all: ['自动选择'], now: '自动选择' },
          自动选择: { type: 'URLTest', all: ['n1'], now: 'n1' },
        },
      }),
      selectProxy: async () => {},
      testProxyDelay: async () => undefined,
      testGroupDelay: async () => ({ n1: 24 }),
    },
  });

  const listing = await application.dispatch('GET', '/proxies');
  assert.equal(listing.mainGroup, '雪山·Link', 'the final MATCH target wins over GLOBAL');
});
