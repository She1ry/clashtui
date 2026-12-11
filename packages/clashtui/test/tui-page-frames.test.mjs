/**
 * Full-frame baselines for the four migrated pages (task 7.1).
 *
 * Each page keeps one representative frame per tier in
 * `test/fixtures/golden/pages-*.txt`. `npm test` only compares; a baseline is
 * rewritten only by the explicit command below, which prints every changed
 * file so the diff can be reviewed as a whole cell frame.
 *
 *     CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-page-frames.test.mjs
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import * as React from 'react';

import {
  ActivityScreen,
  ConnectionsScreen,
  LogsScreen,
  SystemScreen,
  activityModel,
  connectionsModel,
  displayWidth,
  frameLayout,
  logsModel,
  resolveTokens,
  systemModel,
} from '../dist/index.js';
import { readStatus } from '../dist/tui/app/models.js';
import { renderFrame } from './fixtures/tui-fixture.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const GOLDEN_DIR = `${HERE}fixtures/golden`;
const UPDATE = process.env['CLASHTUI_UPDATE_GOLDEN'] === '1';
const NOW = '2026-11-30T12:00:00.000Z';
const written = [];

const TOKENS = resolveTokens({ env: {}, isTty: false });
const NAV = [
  { id: 'overview', label: 'Overview', index: 1 },
  { id: 'proxies', label: 'Proxies', index: 2 },
  { id: 'profiles', label: 'Profiles', index: 3 },
  { id: 'connections', label: 'Connections', index: 4 },
  { id: 'logs', label: 'Logs', index: 5 },
  { id: 'activity', label: 'Activity', index: 6 },
  { id: 'system', label: 'System', index: 7 },
];

const ACTIONS = [
  { id: 'page.refresh', label: 'Refresh', accelerator: 'r', enabled: true, disabledReason: null, risk: 'immediate', feedback: 'inline' },
  { id: 'page.help', label: 'Help', accelerator: '?', enabled: true, disabledReason: null, risk: 'immediate', feedback: 'inline' },
];

const STATUS = readStatus({
  instance: {
    instanceId: 'inst_0123456789abcdef01234567',
    backend: 'systemd',
    user: 'ubuntu',
    services: { manager: 'clashtui-manager', core: 'clashtui-core' },
    endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
  },
  state: { revision: 7, activeProfileId: 'prof_a', activeGenerationId: 'gen_a', updatedAt: NOW },
  profiles: [{ profileId: 'prof_a', name: 'alpha airport', apply: 'applied', savedGenerationId: 'gen_a' }],
  daemon: { pendingOperations: 0, runningOperations: 0 },
  recovery: { blocked: false, reason: null },
});

const CONNECTIONS = connectionsModel({
  rows: [
    { key: 'c1', host: 'api.example.com', destination: '93.184.216.34', rule: 'DOMAIN-SUFFIX', chains: ['PROXY', 'Los Angeles 01'], download: 4_096, upload: 2_048 },
    { key: 'c2', host: 'cdn.example.net', destination: '151.101.1.69', rule: 'GEOIP', chains: ['PROXY', 'Tokyo 01'], download: 1_048_576, upload: 262_144 },
    { key: 'c3', host: '', destination: '', rule: 'MATCH', chains: ['DIRECT'], download: 0, upload: 0 },
  ],
  filter: '',
  selectedKey: 'c2',
  detailOpen: true,
  loadedAt: NOW,
  stale: false,
  error: null,
  loading: false,
});

const LOGS = logsModel({
  rows: [
    { time: '2026-11-30T11:59:57.000Z', type: 'info', payload: 'start profile alpha airport · generation gen_a' },
    { time: '2026-11-30T11:59:58.000Z', type: 'warning', payload: 'controller slow: retrying in 250ms' },
    { time: '2026-11-30T11:59:59.000Z', type: 'error', payload: 'group PROXY probe timed out after 5000ms' },
    { time: '2026-11-30T12:00:00.000Z', type: 'info', payload: 'mode set to rule · 1 connection' },
  ],
  filter: '',
  paused: false,
  following: true,
  stale: false,
  error: null,
  streamError: null,
  loadedAt: NOW,
  offset: 0,
  total: 4,
});

const ACTIVITY = activityModel({
  payload: {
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
        acceptedAt: '2026-11-30T11:58:00.000Z',
        updatedAt: '2026-11-30T11:58:04.000Z',
        finishedAt: '2026-11-30T11:58:04.000Z',
        result: null,
        error: { code: 'refresh_failed', message: 'download rejected: 403' },
      },
    ],
  },
  filter: 'all',
  selectedId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
  detailOpen: true,
  linkedId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
  stale: false,
  error: null,
  loadedAt: NOW,
  offset: 0,
});

const SYSTEM = systemModel({
  status: STATUS,
  raw: {
    instance: {
      instanceId: 'inst_0123456789abcdef01234567',
      backend: 'systemd',
      user: 'ubuntu',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
    },
    recovery: { blocked: false, reason: null },
  },
  mode: 'rule',
  modeDraft: 'rule',
  modeSaved: true,
  plan: {
    effect: 'reload',
    reasons: [],
    impacts: [],
    coreState: 'running',
    current: { mode: 'rule', mixedPort: 7890, httpPort: 7891, socksPort: 7892, tun: false },
    targetGenerationId: 'gen_a',
    expectedRevision: 7,
  },
  exitIp: '198.51.100.7',
  doctor: [
    { id: 'core', status: 'ok', summary: 'core answers over the controller socket' },
    { id: 'service', status: 'warn', summary: 'unit restarted twice this week' },
    { id: 'network', status: 'ok', summary: 'loopback controller reachable' },
  ],
  problem: null,
  loading: false,
  loadedAt: NOW,
  diskUsedBytes: 32_212_254_720,
  diskFreeBytes: 107_374_182_400,
});

const PAGES = [
  { id: 'connections', page: 'connections', Screen: ConnectionsScreen, model: CONNECTIONS },
  { id: 'logs', page: 'logs', Screen: LogsScreen, model: LOGS },
  { id: 'activity', page: 'activity', Screen: ActivityScreen, model: ACTIVITY },
  { id: 'system', page: 'system', Screen: SystemScreen, model: SYSTEM },
];

const SIZES = [
  { name: '120x36', columns: 120, rows: 36 },
  { name: '80x24', columns: 80, rows: 24 },
  { name: '60x18', columns: 60, rows: 18 },
];

function goldenPath(id) {
  return `${GOLDEN_DIR}/${id}.txt`;
}

function compareGolden(id, frame) {
  const path = goldenPath(id);
  const body = `${frame}\n`;
  if (UPDATE) {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    let previous = null;
    try {
      previous = readFileSync(path, 'utf8');
    } catch {
      previous = null;
    }
    if (previous !== body) {
      writeFileSync(path, body);
      written.push(`${id} (${path})`);
    }
    return;
  }
  let expected;
  try {
    expected = readFileSync(path, 'utf8');
  } catch {
    assert.fail(
      `missing golden ${path}; run: CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-page-frames.test.mjs`,
    );
  }
  assert.equal(
    frame,
    expected.replace(/\n$/, ''),
    `frame drifted from ${id}; update explicitly if the change is intended`,
  );
}

test('the four migrated pages render one representative frame per tier', async () => {
  for (const page of PAGES) {
    for (const size of SIZES) {
      const layout = frameLayout(size.columns, size.rows, {});
      const frame = await renderFrame(
        React.createElement(page.Screen, {
          layout,
          tokens: TOKENS,
          model: page.model,
          navigation: NAV,
          focusedNavId: null,
          banner: null,
          actions: ACTIONS,
          focusedActionId: null,
          feedback: null,
        }),
        size.columns,
        size.rows,
      );
      assert.equal(frame.lines.length <= size.rows, true, `${page.id} ${size.name} rows`);
      for (const line of frame.lines) {
        assert.equal(
          displayWidth(line) <= size.columns,
          true,
          `${page.id} ${size.name}: ${line}`,
        );
      }
      compareGolden(`pages-${page.id}-${size.name}-normal`, frame.frame);
    }
  }
  if (UPDATE) {
    console.log(
      written.length === 0
        ? 'goldens unchanged'
        : `goldens updated:\n${written.map((entry) => `  - ${entry}`).join('\n')}`,
    );
  }
});

test('a normal test run never rewrites a baseline', () => {
  if (UPDATE) return;
  const path = goldenPath('pages-connections-120x36-normal');
  const before = readFileSync(path, 'utf8');
  compareGolden('pages-connections-120x36-normal', before.replace(/\n$/, ''));
  assert.equal(readFileSync(path, 'utf8'), before);
});
