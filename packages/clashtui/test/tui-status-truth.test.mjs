/**
 * Status truthfulness: the TUI may not claim `unknown`/`none` for data it simply
 * has not read, and may not take core state from the activation plan when the
 * daemon's status already reports it.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';

import {
  OverviewScreen,
  SystemScreen,
  frameLayout,
  resolveTokens,
} from '../dist/index.js';
import {
  overviewModel,
  readStatus,
  systemModel,
} from '../dist/tui/app/models.js';
import { renderFrame } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const TOKENS = resolveTokens({ env: {}, isTty: false });
const NAV = [
  { id: 'overview', label: 'Overview', index: 1 },
  { id: 'system', label: 'System', index: 7 },
];
const ACTIONS = [
  {
    id: 'page.refresh',
    label: 'Refresh',
    accelerator: 'r',
    enabled: true,
    disabledReason: null,
    risk: 'immediate',
    feedback: 'inline',
  },
];

function payload(core) {
  return {
    instance: {
      instanceId: 'inst_0123456789abcdef01234567',
      backend: 'systemd',
      user: 'ubuntu',
      services: { manager: 'clashtui-manager', core: 'clashtui-core' },
      endpoints: { controller: '127.0.0.1:9090', mixedPort: 7890 },
    },
    state: { revision: 7, activeProfileId: 'prof_a', activeGenerationId: 'gen_a', updatedAt: NOW },
    profiles: [
      { profileId: 'prof_a', name: 'alpha airport', apply: 'applied', savedGenerationId: 'gen_a' },
    ],
    daemon: { pendingOperations: 0, runningOperations: 0 },
    recovery: { blocked: false, reason: null },
    ...(core === undefined ? {} : { core }),
  };
}

function overview(status, extra = {}) {
  return overviewModel({
    status,
    error: null,
    plan: null,
    mode: 'rule',
    connections: 12,
    detail: null,
    proxy: { group: 'PROXY', node: 'Los Angeles 01', delayMs: 42, testedAt: NOW, stale: false },
    exit: null,
    activity: [],
    loadedAt: NOW,
    ...extra,
  });
}

function system(status, extra = {}) {
  return systemModel({
    status,
    raw: payload(),
    mode: 'rule',
    modeDraft: 'rule',
    modeSaved: true,
    plan: null,
    exitIp: null,
    doctor: [],
    problem: null,
    loading: false,
    loadedAt: NOW,
    diskUsedBytes: null,
    diskFreeBytes: null,
    ...extra,
  });
}

async function render(Screen, model, columns = 120, rows = 36) {
  const frame = await renderFrame(
    React.createElement(Screen, {
      layout: frameLayout(columns, rows, {}),
      tokens: TOKENS,
      model,
      navigation: NAV,
      focusedNavId: null,
      banner: null,
      actions: ACTIONS,
      focusedActionId: null,
      feedback: null,
    }),
    columns,
    rows,
  );
  return frame.frame;
}

// ------------------------------------------------------------------ readStatus

test('readStatus separates "not reported" from a reported unknown', () => {
  const reported = readStatus(payload({ state: 'running', version: 'v1.19.29' }));
  assert.equal(reported.coreState, 'running');
  assert.equal(reported.coreVersion, 'v1.19.29');

  // An older daemon simply has no core field: that is null, not 'unknown'.
  const legacy = readStatus(payload());
  assert.equal(legacy.coreState, null);
  assert.equal(legacy.coreVersion, null);

  const uncertain = readStatus(payload({ state: 'unknown', version: null }));
  assert.equal(uncertain.coreState, 'unknown');
  assert.equal(uncertain.coreVersion, null);

  const nonsense = readStatus(payload({ state: 'melted', version: 42 }));
  assert.equal(nonsense.coreState, 'unknown');
  assert.equal(nonsense.coreVersion, null);
});

// ---------------------------------------------------------------- model inputs

test('core state and version come from status, not from the activation plan', () => {
  const status = readStatus(payload({ state: 'running', version: 'v1.19.29' }));
  const planSaysUnknown = overview(status, {
    plan: {
      effect: 'reload',
      reasons: [],
      impacts: [],
      coreState: 'unknown',
      current: null,
      targetGenerationId: 'gen_a',
      expectedRevision: 7,
    },
  });
  assert.equal(planSaysUnknown.core.state, 'running');
  assert.equal(planSaysUnknown.core.version, 'v1.19.29');

  const systemView = system(status, {
    plan: {
      effect: 'reload',
      reasons: [],
      impacts: [],
      coreState: 'unknown',
      current: null,
      targetGenerationId: 'gen_a',
      expectedRevision: 7,
    },
  });
  assert.equal(systemView.core.state, 'running');
  assert.equal(systemView.core.version, 'v1.19.29');
});

test('a daemon without the core field still shows the plan state, never a lie', () => {
  const legacy = readStatus(payload());
  const view = overview(legacy, {
    plan: {
      effect: 'reload',
      reasons: [],
      impacts: [],
      coreState: 'stopped',
      current: null,
      targetGenerationId: 'gen_a',
      expectedRevision: 7,
    },
  });
  assert.equal(view.core.state, 'stopped', 'the plan is a fallback, not the authority');
  assert.equal(view.core.version, null);
});

// -------------------------------------------------------------------- rendering

test('an unavailable version reads "not reported", not "unknown"', async () => {
  const status = readStatus(payload({ state: 'running', version: null }));
  const overFrame = await render(OverviewScreen, overview(status));
  assert.match(overFrame, /not reported/);
  assert.doesNotMatch(overFrame, /core: unknown/);

  const systemFrame = await render(SystemScreen, system(status));
  assert.match(systemFrame, /version: not reported/);
  assert.doesNotMatch(systemFrame, /version: unknown/);
});

test('the first frame claims neither unknown nor none while status is pending', async () => {
  const status = readStatus(null);
  const view = overview(status, { statusLoaded: false });
  assert.equal(view.loading, true);
  const frame = await render(OverviewScreen, view);
  assert.match(frame, /checking/);
  assert.doesNotMatch(frame, /core: unknown/);
  assert.doesNotMatch(frame, /profile: none/);
  // The strip derived `health: core unknown` from the same not-yet-read state.
  assert.doesNotMatch(frame, /health: core/);

  const systemFrame = await render(SystemScreen, system(status, { loading: true }));
  // An explicit loading marker is acceptable; a false negative is not.
  assert.match(systemFrame, /checking|loading/);
  assert.doesNotMatch(systemFrame, /version: unknown/);
});
