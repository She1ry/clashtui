/**
 * v2 TUI workflows, actions and real Ink render baselines (10.4–10.8).
 */

import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';

import * as React from 'react';
import { render } from 'ink';

import {
  ActionBar,
  ActionRegistry,
  ActivityPage,
  ActivityWorkflow,
  AdaptiveShell,
  CommandPalette,
  ConfigWorkflow,
  ConnectionsWorkflow,
  InputRouter,
  LogsWorkflow,
  NodeWorkflow,
  NodesPage,
  OverviewPage,
  ProfilesPage,
  ScriptModal,
  ShellState,
  displayWidth,
  statusLabel,
} from '../dist/index.js';

function fakeClient() {
  const calls = [];
  const handlers = [];
  return {
    calls,
    on(method, path, handler) {
      handlers.push({ method, path, handler });
    },
    async status() {
      return { state: { revision: 3 }, daemon: { pendingOperations: 1 } };
    },
    async request(method, path, body) {
      calls.push({ method, path, body });
      for (const entry of [...handlers].reverse()) {
        if (entry.method === method && entry.path === path) {
          if (entry.handler instanceof Error) throw entry.handler;
          return entry.handler(body);
        }
      }
      throw new Error(`unexpected ${method} ${path}`);
    },
  };
}

test('config workflow keeps drafts, validates schedules and never applies on failure', async () => {
  const client = fakeClient();
  client.on('GET', '/v1/app/profiles/prof_a', () => ({
    profileId: 'prof_a',
    name: 'alpha',
    sourceKind: 'url',
    savedGenerationId: 'gen_a',
    active: 'applied',
    overrideKind: 'script',
    schedule: { enabled: true, nextDueAt: '2026-11-29T18:00:00.000Z' },
  }));
  const workflow = new ConfigWorkflow(client);
  const detail = await workflow.detail('prof_a');
  assert.equal(detail.ok, true);
  assert.equal(statusLabel(detail.data), 'applied');

  workflow.setScheduleDraft('299');
  const bad = workflow.validateScheduleDraft();
  assert.equal(bad.code, 'invalid_interval');
  workflow.setScheduleDraft('21600');
  client.on('POST', '/v1/app/profiles/prof_a/schedule', () => ({ state: 'succeeded' }));
  assert.equal((await workflow.saveSchedule('prof_a')).ok, true);
  assert.deepEqual(client.calls.at(-1).body, { intervalSeconds: 21600 });

  client.on('POST', '/v1/app/profiles/prof_a/overrides/import', () => ({ assetId: 'a'.repeat(64) }));
  await workflow.importScript('prof_a', Buffer.from('script'));
  assert.equal(workflow.scriptDraft.assetId, 'a'.repeat(64));
  assert.match(client.calls.at(-1).body.bytesBase64, /^[A-Za-z0-9+/=]+$/);

  client.on('POST', '/v1/app/profiles/prof_a/overrides/preview', (body) => ({
    fullyValidated: body.runScript === true,
    note: body.runScript ? 'script executed' : 'script not executed',
    restartRequired: false,
  }));
  await workflow.previewScript('prof_a', false);
  assert.equal(workflow.preview.fullyValidated, false);
  assert.match(workflow.preview.note, /not executed/);

  client.on('POST', '/v1/app/profiles/prof_a/overrides/bind', new Error('script exited 1'));
  const failed = await workflow.applyScript('prof_a');
  assert.equal(failed.ok, false);
  assert.equal(workflow.scriptDraft.assetId, 'a'.repeat(64), 'failure keeps the draft');
  client.on('POST', '/v1/app/profiles/prof_a/overrides/bind', () => ({ outcome: 'applied_confirmed' }));
  assert.equal((await workflow.applyScript('prof_a')).ok, true);
  assert.equal(workflow.scriptDraft, null);

  client.on('POST', '/v1/app/profiles/prof_a/use', () => ({ outcome: 'applied_confirmed' }));
  assert.equal((await workflow.switchProfile('prof_a')).ok, true);
});

test('node workflow tests only on demand and keeps focus by object key', async () => {
  const client = fakeClient();
  const workflow = new NodeWorkflow(client);
  client.on('GET', '/v1/app/proxies', () => ({
    PROXY: { type: 'Selector', all: ['n2', 'n1'], now: 'n1' },
    n1: {},
  }));
  const loaded = await workflow.load();
  assert.equal(loaded.ok, true);
  assert.equal(client.calls.some((call) => call.path.endsWith('/test')), false);
  assert.deepEqual(workflow.targets().map((target) => target.name), ['n1', 'n2']);
  workflow.focus('PROXY/n2');
  workflow.sort = 'latency';
  assert.equal(workflow.targets().find((target) => target.key === 'PROXY/n2').name, 'n2');

  client.on('POST', '/v1/app/proxies/test', () => ({
    measurements: [
      { target: { key: 'PROXY/n1', name: 'n1' }, status: 'ok', delayMs: 20 },
      { target: { key: 'PROXY/n2', name: 'n2' }, status: 'timeout', delayMs: null },
    ],
  }));
  const rows = await workflow.test('gen_1');
  assert.equal(rows.ok, true);
  assert.equal(rows.data.find((row) => row.key === 'PROXY/n2').delayMs, null);
  assert.equal(workflow.isStale('gen_2'), true);
  assert.equal(workflow.isStale('gen_1'), false);
  assert.equal(client.calls.some((call) => call.path.endsWith('/select')), false);

  client.on('POST', '/v1/app/proxies/select', () => ({ verified: true }));
  assert.equal((await workflow.select()).ok, true);
  assert.deepEqual(client.calls.at(-1).body, { group: 'PROXY', node: 'n2' });
  assert.equal(client.calls.some((call) => call.path === '/v1/app/ip'), false);
  client.on('GET', '/v1/app/ip', () => ({ ip: '203.0.113.7' }));
  assert.equal((await workflow.checkExit()).ok, true);
});

test('activity is bounded, offline-safe and closing a detail does not cancel', async () => {
  const client = fakeClient();
  client.on('GET', '/v1/operations?limit=100', () => ({
    operations: Array.from({ length: 120 }, (_, index) => ({
      operationId: `op_${index}`,
      kind: 'profile.refresh',
      state: 'succeeded',
      stage: 'applying',
      acceptedAt: '2026-11-29T12:00:00.000Z',
      updatedAt: '2026-11-29T12:00:01.500Z',
    })),
  }));
  const workflow = new ActivityWorkflow(client, {
    limit: 100,
    now: () => new Date('2026-11-29T12:01:00.000Z'),
  });
  const loaded = await workflow.load();
  assert.equal(loaded.ok, true);
  assert.equal(workflow.items.length, 100);
  assert.equal(workflow.items[0].elapsedMs, 1500);
  workflow.focus(3);
  workflow.openDetail();
  workflow.closeDetail();
  assert.equal(workflow.detailOpen, false);
  assert.equal(client.calls.some((call) => call.path.includes('/cancel')), false);
  client.on('POST', '/v1/operations/op_1/cancel', () => ({ state: 'cancelled' }));
  workflow.focus(1);
  assert.equal((await workflow.cancel()).ok, true);

  client.on('GET', '/v1/operations?limit=100', new Error('offline'));
  const offline = await workflow.load();
  assert.equal(offline.ok, false);
  assert.equal(workflow.offline, true);
  assert.equal(workflow.items.length, 100, 'last snapshot is kept');
});

test('actions, search, shortcuts and modal routing share one entry point', async () => {
  let runs = 0;
  const registry = new ActionRegistry([
    {
      id: 'profile.refresh',
      label: 'Refresh profile',
      shortcut: 'r',
      enabled: true,
      run: () => {
        runs += 1;
      },
    },
    {
      id: 'profile.remove',
      label: 'Remove profile',
      enabled: false,
      disabledReason: 'profile is active',
      run: () => {
        runs += 1;
      },
    },
  ]);
  const blocked = await registry.invoke('profile.remove');
  assert.equal(blocked.invoked, false);
  assert.equal(blocked.reason, 'profile is active');
  assert.equal(registry.search('refresh').length, 1);
  assert.equal(runs, 0, 'search never executes');
  assert.equal((await registry.invokeShortcut('r')).invoked, true);
  assert.equal(runs, 1);
  assert.equal(registry.list().find((entry) => entry.id === 'profile.remove').disabledReason, 'profile is active');

  const router = new InputRouter('overview');
  assert.equal(router.routeKey({ input: 'j', key: {} }), 'pass');
  router.openModal('script', 'script-modal');
  assert.equal(router.focus.current, 'script-modal');
  assert.equal(router.routeKey({ input: 'x', key: {} }), 'handled');
  router.routeKey({ input: '', key: { escape: true } });
  assert.equal(router.modal, null);
  assert.equal(router.focus.current, 'overview');
  router.openSearch();
  router.routeKey({ input: 'r', key: {} });
  assert.equal(router.searchQuery, 'r');
  assert.equal(router.routeKey({ input: '', key: { escape: true } }), 'handled');
  assert.equal(router.searchOpen, false);
});

test('page components expose draft, stale and offline states', () => {
  const profiles = ProfilesPage({
    profiles: [
      {
        profileId: 'prof_a',
        name: 'alpha',
        sourceKind: 'url',
        savedGenerationId: 'gen_a',
        active: 'applied',
        overrideKind: 'script',
        scheduleEnabled: true,
        nextDueAt: null,
      },
    ],
    selected: 0,
    draft: '7200',
    activeId: 'prof_a',
  });
  assert.equal(profiles.type === undefined, false);
  const script = ScriptModal({
    profileName: 'alpha',
    currentKind: 'script',
    draftAsset: 'a'.repeat(64),
    previewNote: 'script not executed',
    fullyValidated: false,
  });
  assert.equal(script.props.children.length >= 4, true);
  const nodes = NodesPage({
    group: 'PROXY',
    rows: [{ key: 'a', name: 'alpha', delayMs: null, status: 'timeout' }],
    focusedKey: 'a',
    stale: true,
  });
  assert.equal(nodes.props.children.length, 3);
  const activity = ActivityPage({
    items: [
      {
        operationId: 'op_1',
        kind: 'refresh',
        state: 'running',
        stage: 'validating',
        acceptedAt: '2026-11-29T12:00:00.000Z',
        updatedAt: '2026-11-29T12:00:01.000Z',
        elapsedMs: 1000,
        failure: null,
      },
    ],
    selected: 0,
    detailOpen: true,
    offline: true,
  });
  assert.equal(activity.props.children.length, 3);
  const bar = ActionBar({
    actions: [
      {
        id: 'x',
        label: 'Remove',
        shortcut: null,
        enabled: false,
        disabledReason: 'active',
      },
    ],
  });
  const barChildren = Array.isArray(bar.props.children)
    ? bar.props.children
    : [bar.props.children];
  assert.match(barChildren[0].props.children, /active/);
  const palette = CommandPalette({
    query: 'ref',
    matches: [{ id: 'r', label: 'Refresh', shortcut: 'r', enabled: true, disabledReason: null }],
  });
  assert.equal(palette.props.children.length, 3);
});

// ---------------------------------------------------------------- 10.8

function frameHarness(columns, rows) {
  let output = '';
  class Out extends Writable {
    constructor() {
      super();
      this.columns = columns;
      this.rows = rows;
      this.isTTY = false;
    }
    _write(chunk, _encoding, callback) {
      output += chunk.toString();
      callback();
    }
  }
  const stdout = new Out();
  const stdin = new PassThrough();
  stdin.isTTY = false;
  stdin.setRawMode = () => {};
  return {
    stdout,
    stdin,
    frame: () => output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ''),
  };
}

async function renderFrame(element, columns, rows) {
  const harness = frameHarness(columns, rows);
  const instance = render(React.createElement(React.Fragment, null, element), {
    stdout: harness.stdout,
    stderr: harness.stdout,
    stdin: harness.stdin,
    debug: false,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 120));
  instance.unmount();
  return harness.frame();
}

test('real Ink baselines cover three sizes and the main states', async () => {
  const wide = await renderFrame(
    React.createElement(
      AdaptiveShell,
      { state: new ShellState({ columns: 120, rows: 36 }), title: 'clashtui' },
      React.createElement(OverviewPage, {
        activeName: 'alpha',
        mode: 'rule',
        revision: 4,
        pending: 1,
        problem: null,
      }),
    ),
    120,
    36,
  );
  assert.match(wide, /Overview/);
  assert.match(wide, /profile: alpha/);
  assert.match(wide, /revision 4/);
  for (const line of wide.split('\n')) {
    if (line.trim() === '') continue;
    assert.equal(displayWidth(line) <= 120, true, `wide line ${displayWidth(line)}`);
  }

  const compact = await renderFrame(
    React.createElement(NodesPage, {
      group: 'PROXY',
      rows: [
        { key: 'a', name: 'alpha', delayMs: 24, status: 'ok' },
        { key: 'b', name: 'beta', delayMs: null, status: 'timeout' },
      ],
      focusedKey: 'a',
      stale: true,
    }),
    80,
    24,
  );
  assert.match(compact, /explicit test only/);
  assert.match(compact, /24 ms/);
  assert.match(compact, /timeout/);
  assert.match(compact, /older config/);

  const single = await renderFrame(
    React.createElement(ActivityPage, {
      items: [
        {
          operationId: 'op_1',
          kind: 'refresh',
          state: 'running',
          stage: 'validating',
          acceptedAt: '2026-11-29T12:00:00.000Z',
          updatedAt: '2026-11-29T12:00:01.000Z',
          elapsedMs: 1000,
          failure: null,
        },
      ],
      selected: 0,
      detailOpen: true,
      offline: true,
    }),
    60,
    18,
  );
  assert.match(single, /daemon offline/);
  assert.match(single, /validating/);
  assert.match(single, /never cancels/);
  for (const line of single.split('\n')) {
    if (line.trim() === '') continue;
    assert.equal(displayWidth(line) <= 60, true, `single line ${displayWidth(line)}`);
  }

  const script = await renderFrame(
    React.createElement(ScriptModal, {
      profileName: 'alpha',
      currentKind: 'script',
      draftAsset: 'a'.repeat(64),
      previewNote: 'script was NOT executed',
      fullyValidated: false,
    }),
    60,
    18,
  );
  assert.match(script, /current: script/);
  assert.match(script, /NOT executed/);
  assert.match(script, /Esc closes/);
});


test('proxy workflow decodes the daemon envelope and keeps stable targets', async () => {
  const client = {
    async request(method, path) {
      assert.equal(method, 'GET');
      assert.equal(path, '/v1/app/proxies');
      return {
        proxies: {
          PROXY: { all: ['beta', 'alpha'], now: 'alpha' },
          GLOBAL: { all: ['DIRECT'] },
        },
      };
    },
  };
  const workflow = new NodeWorkflow(client);
  const groups = await workflow.load();
  assert.equal(groups.ok, true);
  assert.deepEqual(groups.data, ['GLOBAL', 'PROXY']);
  assert.equal(workflow.group, 'PROXY');
  assert.deepEqual(workflow.targets().map((target) => target.name), ['alpha', 'beta']);
  workflow.sort = 'latency';
  workflow.focus('PROXY/beta');
  assert.equal(workflow.targets()[1].key, 'PROXY/beta');
});

test('connection and log workflows use bounded daemon reads', async () => {
  const calls = [];
  const client = {
    async request(method, path, body) {
      calls.push({ method, path, body });
      if (path === '/v1/app/connections') {
        return {
          connections: [
            {
              id: 'c1',
              host: 'example.com',
              rule: 'MATCH',
              chains: ['PROXY'],
              download: 12,
              upload: 4,
            },
          ],
        };
      }
      if (path === '/v1/app/logs?limit=200&filter=') {
        return [{ time: '2026-11-29T12:00:00Z', type: 'info', payload: 'ready' }];
      }
      return { state: 'succeeded' };
    },
  };
  const connections = new ConnectionsWorkflow(client);
  const listed = await connections.load();
  assert.equal(listed.ok, true);
  assert.equal(connections.rows[0].host, 'example.com');
  connections.focus(0);
  const closed = await connections.closeSelected();
  assert.equal(closed.ok, true);
  assert.equal(calls.at(-1).path, '/v1/app/connections/c1');

  const logs = new LogsWorkflow(client);
  const lines = await logs.load('');
  assert.equal(lines.ok, true);
  assert.equal(logs.rows[0].payload, 'ready');
  await logs.clear();
  assert.equal(calls.at(-1).method, 'DELETE');
});
