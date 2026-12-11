/**
 * Pre-redesign regression baseline (task 1.1).
 *
 * The TUI redesign changes routing order, letter shortcuts, layout budgets and
 * the action/feedback model. Before touching any of that, this file records what
 * the current UI actually does, in a form that fails when it changes:
 *
 * - live modules (`SHELL_VIEWS`, `layoutFor`, `VIEW_KEYS`, `SHORTCUT_HINT`) are
 *   asserted directly;
 * - the `run.ts` action table and the `workflows.ts` request inventory are
 *   extracted from source and compared with the recorded contract, so a new
 *   action, shortcut or request cannot slip in unnoticed;
 * - the isolation helpers are proved to reject production configuration.
 *
 * Phase 4/5 (tasks 4.8, 5.5) must update this file together with the specs. It
 * is a change detector, not a permanent promise about the new UI.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  SHELL_VIEWS,
  SHORTCUT_HINT,
  VIEW_KEYS,
  layoutFor,
} from '../dist/index.js';
import {
  PRODUCTION_ENV_KEYS,
  assertIsolatedEnv,
  fixedIpcClient,
  isolatedEnv,
  isIsolatedValue,
} from './fixtures/tui-fixture.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const RUN_SOURCE = readFileSync(`${HERE}../src/tui/v2/run.ts`, 'utf8');
const WORKFLOWS_SOURCE = readFileSync(`${HERE}../src/tui/v2/workflows.ts`, 'utf8');

/** Recorded 2026-11-30, before the redesign. */
const BASELINE = {
  views: ['overview', 'proxies', 'profiles', 'connections', 'logs', 'activity', 'system'],
  numberKeys: {
    '1': 'overview',
    '2': 'proxies',
    '3': 'profiles',
    '4': 'connections',
    '5': 'logs',
    '6': 'activity',
    '7': 'system',
  },
  shortcutHint:
    '1-7 pages · j/k move · Enter action · / filter · o sort · t test · e exit IP · l log level · C-k commands (script/schedule) · ? help · q quit',
  layouts: {
    '120x36': { mode: 'wide', nav: 'sidebar', footerRows: 3, contentRows: 31 },
    '80x24': { mode: 'compact', nav: 'top', footerRows: 3, contentRows: 18 },
    '60x18': { mode: 'single', nav: 'compact', footerRows: 3, contentRows: 12 },
  },
  actions: {
    'go-overview': ['1'],
    'go-proxies': ['2'],
    'go-profiles': ['3'],
    'go-connections': ['4'],
    'go-logs': ['5'],
    'go-activity': ['6'],
    'go-system': ['7'],
    'profile-use': ['Enter'],
    'profile-refresh': ['f'],
    'profile-detail': ['d'],
    'schedule-set': [],
    'schedule-disable': [],
    'script-import': [],
    'script-list': [],
    'script-select': [],
    'script-preview': [],
    'script-apply': [],
    'script-disable': [],
    'node-select': ['Enter'],
    'node-test': ['t'],
    'node-filter': ['/'],
    'node-sort': ['o'],
    'node-group': [']'],
    'node-group-previous': ['['],
    'exit-ip': ['e'],
    'activity-detail': ['Enter'],
    'activity-detail-close': ['Esc'],
    'activity-cancel': ['c'],
    'connection-close': ['x', 'Enter'],
    'connection-close-all': ['X'],
    'logs-filter': ['/'],
    'logs-clear': ['c'],
    'logs-level': ['l'],
    mode: ['m'],
    refresh: ['r'],
    help: ['?'],
    commands: ['C-k'],
    quit: ['q'],
  },
  /**
   * Actions reachable only through a hidden letter shortcut (no button). The
   * schedule/script letters were retired in task 4.8; these daily actions keep
   * their key until the new screens provide visible buttons.
   */
  hiddenLetterOnly: ['f', 'd', 'X', 't', 'o', 'e', 'l', 'm', 'c', 'x'],
  routes: [
    'DELETE /v1/app/connections',
    'DELETE /v1/app/connections/:param',
    'DELETE /v1/app/logs',
    'DELETE /v1/app/profiles/:param/schedule',
    'GET /v1/app/connections',
    'GET /v1/app/ip',
    'GET /v1/app/logs',
    'GET /v1/app/profiles',
    'GET /v1/app/profiles/:param',
    'GET /v1/app/profiles/:param/overrides',
    'GET /v1/app/proxies',
    'GET /v1/operations?limit=100',
    'POST /v1/app/logs',
    'POST /v1/app/profiles/:param/overrides/bind',
    'POST /v1/app/profiles/:param/overrides/disable',
    'POST /v1/app/profiles/:param/overrides/import',
    'POST /v1/app/profiles/:param/overrides/preview',
    'POST /v1/app/profiles/:param/schedule',
    'POST /v1/app/profiles/:param/use',
    'POST /v1/app/proxies/select',
    'POST /v1/app/proxies/test',
    'POST /v1/operations/:param/cancel',
  ],
  /** Per-profile routes are templated; only their shapes are pinned. */
  profileRoutes: [
    '/v1/app/profiles/:id',
    '/v1/app/profiles/:id/use',
    '/v1/app/profiles/:id/schedule',
    '/v1/app/profiles/:id/overrides',
    '/v1/app/profiles/:id/overrides/preview',
  ],
};

/** `{ id: 'x', ..., shortcuts: ['a', 'b'] }` entries, in table order. */
function extractActions(source) {
  const found = {};
  const pattern = /\{\s*id:\s*'([^']+)',[\s\S]*?shortcuts:\s*\[((?:'[^']*'|[^\]])*)\]/g;
  for (const match of source.matchAll(pattern)) {
    const [, id, raw] = match;
    found[id] = [...raw.matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
  }
  return found;
}

/** `/v1/...` request targets with the method literal in the same call. */
function extractRoutes(source) {
  const routes = new Set();
  const pattern = /'(GET|POST|PUT|DELETE|PATCH)'[\s\S]{0,120}?[`'](\/v1\/[^`']*)[`']/g;
  for (const match of source.matchAll(pattern)) {
    const [, method, raw] = match;
    let path = raw.replace(/\$\{[^}]*\}/g, ':param');
    // A dynamic query string only identifies the route, not its parameters.
    if (path.includes(':param')) path = path.split('?')[0] ?? path;
    routes.add(`${method} ${path}`);
  }
  return [...routes].sort();
}

test('baseline: the seven-page order and number keys are pinned', () => {
  assert.deepEqual([...SHELL_VIEWS], BASELINE.views);
  assert.deepEqual({ ...VIEW_KEYS }, BASELINE.numberKeys);
  assert.equal(SHORTCUT_HINT, BASELINE.shortcutHint);
});

test('baseline: three layout tiers keep their row budgets', () => {
  for (const [size, expected] of Object.entries(BASELINE.layouts)) {
    const [columns, rows] = size.split('x').map(Number);
    const layout = layoutFor(columns, rows);
    assert.equal(layout.mode, expected.mode, size);
    assert.equal(layout.nav, expected.nav, size);
    assert.equal(layout.footerRows, expected.footerRows, size);
    assert.equal(layout.contentRows, expected.contentRows, size);
    // The shell owns the screen: content + chrome never exceed the terminal.
    assert.equal(layout.contentRows + layout.footerRows <= layout.rows, true, size);
  }
});

test('baseline: every action, shortcut and request route is recorded', () => {
  assert.deepEqual(extractActions(RUN_SOURCE), BASELINE.actions);
  assert.deepEqual(extractRoutes(WORKFLOWS_SOURCE), BASELINE.routes);
  for (const route of BASELINE.profileRoutes) {
    assert.match(
      WORKFLOWS_SOURCE,
      new RegExp(route.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(':id', '[^`\']+')),
      route,
    );
  }
  // These letters exist only as a hidden global shortcut; the redesign retires
  // or re-homes them behind visible controls (task 4.8).
  assert.deepEqual(
    BASELINE.hiddenLetterOnly,
    BASELINE.hiddenLetterOnly.filter((letter) =>
      Object.values(BASELINE.actions).some((keys) => keys.includes(letter)),
    ),
  );
});

test('baseline: the fixture rejects production environment and requests', async () => {
  const env = isolatedEnv({ CLASHTUI_TEST_SENTINEL: '1' });
  assert.equal(env['CLASHTUI_TEST_SENTINEL'], '1');
  assertIsolatedEnv(env);
  for (const key of PRODUCTION_ENV_KEYS) {
    assert.equal(env[key], undefined, key);
  }

  // Re-introducing a production instance root, socket, config dir or proxy must
  // be rejected instead of silently pointing a test at the user's instance.
  const leaks = [
    { CLASHTUI_INSTANCE: '/home/testuser/.config/clashtui-v2' },
    { CLASHTUI_CONFIG_DIR: '/home/testuser/.config/clashtui-mihomo' },
    { CLASHTUI_CONTROL_SOCKET: '/run/clashtui/control.sock' },
    { HTTPS_PROXY: 'http://127.0.0.1:7890' },
    { CLASHTUI_V2_FIXTURE_API: 'https://fixture.example.com' },
  ];
  for (const leak of leaks) {
    assert.throws(() => assertIsolatedEnv({ ...env, ...leak }), /must not be set|not isolated/);
  }
  assert.equal(isIsolatedValue('CLASHTUI_TEST_API', 'http://127.0.0.1:4321/'), true);
  assert.equal(isIsolatedValue('CLASHTUI_TEST_API', 'https://example.com/api'), false);

  // The fake IPC client records exactly what it answered.
  const client = fixedIpcClient({
    routes: { 'GET /v1/app/profiles': [] },
  });
  await client.status();
  await client.request('GET', '/v1/app/profiles');
  client.recorder.assertOnly(['GET /v1/app/status', 'GET /v1/app/profiles']);
  client.recorder.assertReadOnly();
  await assert.rejects(client.request('POST', '/v1/app/proxies/select'), /unexpected POST/);
  client.recorder.clear();
  client.recorder.assertIdle();
});
