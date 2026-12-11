/**
 * Production uses the approved components
 * (`optimize-tui-daily-experience`, task 3.1).
 *
 * The three integrated pages are rendered by the same components the user
 * approved. This test does not trust the import list: it drives the real
 * `ProductionApp` over a recording fake backend and checks that
 *
 * - the sections the approved frames are built from appear in the same order on
 *   every one of the three pages (same components, different data);
 * - the page keeps the seven-page shell and the digit routing;
 * - a dialog on an integrated page stays inside that shell (it used to drop
 *   back to the English modal chrome);
 * - the action bar is the registry's projection in Chinese, with the overflow
 *   control counting what it hides.
 *
 * The PTY tour (`test/tui-pty.py`) checks the same pages as real Ink output,
 * including `NO_COLOR` and the approved cyan brand.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function backend() {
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
      traffic: { uploadBps: 24_576, downloadBps: 1_310_720, sampledAt: NOW },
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
        saved: { generationId: GEN, revision: 3 },
        active: 'applied',
        overrideKind: 'script',
        schedule: { enabled: true, intervalSeconds: 21600, nextDueAt: NOW },
        metadata: {
          quota: { usedBytes: 32_212_254_720, totalBytes: 107_374_182_400, expiresAt: NOW },
        },
      },
      [`GET /v1/app/profiles/${PROFILE}/activation-plan`]: {
        effect: 'reload',
        reasons: [{ code: 'unchanged', message: 'nothing visible changes' }],
        impacts: [],
        coreState: 'running',
        current: { mode: 'rule', mixedPort: 7890, tun: false },
        targetGenerationId: GEN,
        expectedRevision: 4,
      },
      [`GET /v1/app/profiles/${PROFILE}/overrides`]: {
        binding: { kind: 'script', assetId: 'asset_1' },
        assets: [{ assetId: 'asset_1', kind: 'script', digest: 'ab'.repeat(32), sizeBytes: 12 }],
      },
      'GET /v1/app/proxies': {
        proxies: { PROXY: { type: 'Selector', now: 'Los Angeles 01', all: ['Los Angeles 01', 'Tokyo 01'] } },
      },
      'GET /v1/operations?limit=100': { operations: [] },
      'GET /v1/app/ip?fresh=1': {
        ip: '198.51.100.7',
        transport: 'proxy',
        consistent: true,
        provesProxyExit: true,
        sources: [{ sourceId: 'geo', target: 'geo.invalid', status: 'ok', ip: '198.51.100.7' }],
        regionStatus: 'reported',
        region: { country: '美国', city: '洛杉矶', sourceId: 'geo', approximate: true },
        fresh: true,
        cached: false,
      },
    },
  });
}

async function withApp(fn, options = {}) {
  const client = backend();
  const ui = await renderInteractive(
    React.createElement(ProductionApp, {
      client,
      capabilities: ['profiles.v1', 'exit-ip.fresh.v1'],
      now: () => new Date(NOW),
    }),
    options.columns ?? 120,
    options.rows ?? 36,
  );
  try {
    return await fn(ui, client);
  } finally {
    ui.close();
  }
}

function inOrder(frame, labels) {
  let cursor = -1;
  for (const label of labels) {
    const index = frame.indexOf(label, cursor + 1);
    assert.notEqual(index, -1, `${label} is missing (or out of order) in:\n${frame}`);
    cursor = index;
  }
}

test('the overview is the approved component: same sections in the same order', async () => {
  await withApp(async (ui) => {
    const frame = ui.frame();
    // Brand on one row, then the six sections and the activity feed, exactly as
    // the approved 120×36 baseline is built.
    inOrder(frame, [
      'ClashTui · 日常控制台',
      '运行状态',
      '出口',
      '流量',
      '当前节点',
      '订阅与额度',
      '提醒',
      '最近活动',
    ]);
    assert.match(frame, /后台\s+在线/);
    assert.match(frame, /IP\s+198\.51\.100\.7/);
    assert.match(frame, /地区\s+美国 · 洛杉矶 \(近似\)/);
    // Colour is asserted by the PTY tour: this harness is not a TTY, so the
    // frame carries no SGR at all.
  });
});

test('the proxies page is the approved component: groups, list, legend', async () => {
  await withApp(async (ui) => {
    await ui.send('2', 300);
    const frame = ui.frame();
    // One row carries `策略组` and the node caption; the two left-column cards
    // follow it.
    inOrder(frame, ['策略组', '名称', '组测速', '图例']);
    assert.match(frame, /分组\s+PROXY/);
    assert.match(frame, /Los Angeles 01/);
  });
});

test('the profiles page is the approved component: list, detail, draft, keys, cost', async () => {
  await withApp(async (ui) => {
    await ui.send('3', 350);
    const frame = ui.frame();
    inOrder(frame, ['配置列表', '配置详情', '草稿与计划', '操作说明', '切换影响']);
    assert.match(frame, /机场\s+alpha/);
    assert.match(frame, /覆写\s+脚本 · 已绑定/);
  });
});

test('a dialog on an integrated page stays inside the daily shell', async () => {
  await withApp(async (ui) => {
    await ui.send('3', 350);
    // `i` opens the script import field, which used to replace the whole screen
    // with the English modal chrome.
    await ui.send('i', 300);
    const frame = ui.frame();
    assert.match(frame, /ClashTui · 日常控制台/, 'the daily brand survives the dialog');
    assert.match(frame, /导航\s+配置|配置\s+/, 'the Chinese navigation survives the dialog');
    assert.doesNotMatch(frame, /1 Overview/, 'the English modal chrome must not come back');
    await ui.send('\u001b', 250);
  });
});

test('the action bar is the registry projection with a counted overflow', async () => {
  await withApp(async (ui) => {
    await ui.send('3', 350);
    const frame = ui.frame();
    // Labels come from the one action table; the ids are untouched.
    assert.match(frame, /\[ 使用此配置 u \]/);
    assert.match(frame, /\[ 添加订阅 a \]/);
    assert.match(frame, /更多 \d+ ▼/);
    // Nothing English is left on this page's bar.
    assert.doesNotMatch(frame, /\[ Use profile/);
    assert.doesNotMatch(frame, /\[ Edit interval/);
  }, { columns: 60, rows: 18 });
});
