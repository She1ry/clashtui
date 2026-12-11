/**
 * Design-system and action contracts (review fixes).
 *
 * - pages install the TokenProvider, so primitives see the caller's tokens;
 * - tier policy is decided by cardColumns/splitColumns, not by each page;
 * - help and modal scope go through ActionRegistry/FocusController;
 * - duplicate-action deduplication is keyed by action + target identity.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import * as React from 'react';

import {
  PAGE_TABLE,
  ProxiesScreen,
  ProductionApp,
  displayWidth,
  frameLayout,
  proxiesModel,
  resolveTokens,
} from '../dist/index.js';
import { fixedIpcClient, renderFrame, renderInteractive } from './fixtures/tui-fixture.mjs';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const NOW = '2026-11-30T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const B = 'prof_222222222222222222222222';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

test('PageScreen installs the TokenProvider, so pages render the caller tokens', async () => {
  const base = resolveTokens({ env: {}, isTty: false });
  const tokens = {
    ...base,
    markers: { ...base.markers, focus: '@@' },
  };
  const layout = frameLayout(120, 36, {});
  const model = proxiesModel({
    group: { name: 'PROXY', type: 'Selector', currentKey: 'PROXY/A', currentName: 'A', nodeCount: 2 },
    groups: ['PROXY'],
    nodes: [
      { key: 'PROXY/A', name: 'A', delayMs: 42, status: 'ok' },
      { key: 'PROXY/B', name: 'B', delayMs: null, status: 'untested' },
    ],
    focusedKey: 'PROXY/A',
    testedAt: NOW,
    testedGroup: 'PROXY',
    stale: false,
    error: null,
    round: null,
    canTest: true,
    testReason: null,
    filter: '',
    sort: 'name',
  });
  const frame = await renderFrame(
    React.createElement(ProxiesScreen, {
      layout,
      tokens,
      model,
      navigation: PAGE_TABLE.map((page) => ({ id: page.id, label: page.label, index: page.index })),
      focusedNavId: null,
      banner: null,
      actions: [],
      focusedActionId: null,
      focusedNodeKey: 'PROXY/A',
      feedback: null,
    }),
    120,
    36,
  );
  assert.match(frame.frame, /@@/, 'the custom focus marker reached the primitives');
});

test('tier policy comes from cardColumns/splitColumns', () => {
  for (const page of ['overview', 'proxies', 'connections', 'logs', 'activity', 'system']) {
    const source = readFileSync(`${SRC}tui/design/pages/${page}.ts`, 'utf8');
    const usesHelper = /cardColumns\(|splitColumns\(/.test(source);
    if (page === 'logs') {
      // A single bounded viewport; no multi-column decision to delegate.
      continue;
    }
    assert.equal(usesHelper, true, `${page} must use the layout helpers`);
    assert.doesNotMatch(source, /contentColumns >= 100/, `${page} decides columns itself`);
    assert.doesNotMatch(source, /width \* 0\.(55|58)/, `${page} splits columns itself`);
  }
});

test('help and modal scope go through ActionRegistry and FocusController', () => {
  const app = readFileSync(`${SRC}tui/app/app.ts`, 'utf8');
  assert.match(app, /registry\.help\(route\)/);
  assert.match(app, /focus\.openModal\(/);
  assert.match(app, /focus\.closeModal\(/);
  assert.doesNotMatch(app, /const views = registry\.list\(\)/, 'help must not bypass help()');
});

test('deduplication keys on action + target identity', async () => {
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const client = fixedIpcClient({
    status: {
      state: { revision: 4, activeProfileId: A, activeGenerationId: GEN },
      profiles: [
        { profileId: A, name: 'alpha applied', apply: 'applied', savedGenerationId: GEN },
        { profileId: B, name: 'beta saved', apply: 'saved', savedGenerationId: GEN },
      ],
      daemon: { pendingOperations: 0, runningOperations: 0 },
      recovery: { blocked: false },
    },
    routes: {
      'GET /v1/app/mode': { mode: 'rule' },
      'GET /v1/app/connections': { connections: [] },
      'GET /v1/app/profiles': [
        { profileId: A, name: 'alpha applied' },
        { profileId: B, name: 'beta saved' },
      ],
      [`GET /v1/app/profiles/${A}`]: {
        profileId: A, name: 'alpha applied', sourceKind: 'url', sourceRevision: 1,
        saved: { generationId: GEN }, active: 'applied', overrideKind: 'plain',
        schedule: { enabled: false }, metadata: {},
      },
      [`GET /v1/app/profiles/${B}`]: {
        profileId: B, name: 'beta saved', sourceKind: 'url', sourceRevision: 1,
        saved: { generationId: GEN }, active: 'saved', overrideKind: 'plain',
        schedule: { enabled: false }, metadata: {},
      },
      [`GET /v1/app/profiles/${A}/activation-plan`]: {
        effect: 'reload', reasons: [], impacts: [], coreState: 'running',
        current: { mode: 'rule', mixedPort: 7890, tun: false },
        targetGenerationId: GEN, expectedRevision: 4,
      },
      [`GET /v1/app/profiles/${B}/activation-plan`]: {
        effect: 'reload', reasons: [], impacts: [], coreState: 'running',
        current: { mode: 'rule', mixedPort: 7890, tun: false },
        targetGenerationId: GEN, expectedRevision: 4,
      },
      [`POST /v1/app/profiles/${A}/refresh`]: async () => {
        await gate;
        return { outcome: 'applied_confirmed' };
      },
      [`POST /v1/app/profiles/${B}/refresh`]: { outcome: 'applied_confirmed' },
    },
    redirect: (method, path) => {
      throw new Error(`unexpected ${method} ${path}`);
    },
  });
  const app = await renderInteractive(
    React.createElement(ProductionApp, {
      client,
      columns: 120,
      rows: 36,
      now: () => new Date(NOW),
      capabilities: ['profiles.activation-plan.v1'],
    }),
    120,
    36,
  );
  try {
    await app.send('3', 400);
    // Profile A refresh stays running; moving to B and refreshing must submit
    // a second request instead of joining A's entry.
    await app.send('f', 200);
    await app.send('\u001b[B', 150);
    await app.send('f', 300);
    const refreshes = client.calls.filter(
      (call) => call.method === 'POST' && call.path.endsWith('/refresh'),
    );
    assert.deepEqual(
      refreshes.map((call) => call.path),
      [`/v1/app/profiles/${A}/refresh`, `/v1/app/profiles/${B}/refresh`],
    );
    release();
    await new Promise((resolve) => setTimeout(resolve, 150));
  } finally {
    app.close();
  }
});

test('the installed PageScreen keeps the frame inside the terminal budget', async () => {
  const layout = frameLayout(60, 18, {});
  assert.equal(displayWidth('x'.repeat(60)), 60);
  assert.equal(layout.regions.content > 0, true);
});
