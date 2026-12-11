/**
 * Input and risk matrix (task 7.2).
 *
 * One keyboard walk over the production shell: region cycling, movement,
 * activation, dismissal, page keys, help, search, quit, retired keys, a modal
 * trap and a disabled action. Every assertion is about *one* owner per key in a
 * given scope; browsing keys must never submit a request.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as React from 'react';

import { ProductionApp } from '../dist/index.js';
import { fixedIpcClient, renderInteractive } from './fixtures/tui-fixture.mjs';

const NOW = '2026-11-30T12:00:00.000Z';
const PROFILE = 'prof_111111111111111111111111';
const GEN = 'gen_aaaaaaaaaaaaaaaaaaaaaaaa';

function client() {
  return fixedIpcClient({
    status: {
      instance: {
        instanceId: 'inst_0123456789abcdef01234567',
        backend: 'systemd',
        services: { manager: 'm', core: 'c' },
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
      'GET /v1/app/proxies': {
        proxies: { PROXY: { type: 'Selector', now: 'A', all: ['A', 'B'] } },
      },
      'POST /v1/app/proxies/test': {
        operationId: 'op_0123456789abcdef01234567',
        state: 'accepted',
        profileId: PROFILE,
        generationId: GEN,
        group: 'PROXY',
        acceptedAt: NOW,
      },
      'GET /v1/operations?limit=100': { operations: [] },
      'GET /v1/app/ip': { ip: '198.51.100.7', consistent: true },
    },
    redirect: (method, path) => {
      if (method === 'GET' && path.startsWith('/v1/app/logs?')) return { lines: [] };
      if (method === 'GET' && path === '/v1/app/doctor') return { checks: [] };
      throw new Error(`unexpected ${method} ${path}`);
    },
  });
}

async function withApp(ipc, fn, options = {}) {
  const app = await renderInteractive(
    React.createElement(ProductionApp, {
      client: ipc,
      columns: options.columns ?? 120,
      rows: options.rows ?? 36,
      now: () => new Date(NOW),
      onQuit: options.onQuit,
    }),
    options.columns ?? 120,
    options.rows ?? 36,
  );
  try {
    return await fn(app);
  } finally {
    app.close();
  }
}

function posts(ipc) {
  return ipc.calls.filter((call) => call.method !== 'GET');
}

test('region cycling, movement, activation and dismissal', async () => {
  const ipc = client();
  let quit = 0;
  await withApp(ipc, async (app) => {
    // Content is the initial region: j moves the overview selection (no request).
    const before = ipc.calls.length;
    await app.send('j', 120);
    await app.send('k', 120);
    assert.equal(ipc.calls.length, before, 'browsing never submits');

    // The shell starts on the navigation region: j moves the page cursor and
    // Enter opens the focused page. (The previous assertion matched the English
    // overview's `group: PROXY` card, so it never checked navigation at all.)
    await app.send('j', 150);
    await app.send('\r', 300);
    assert.match(app.frame(), /PROXY · 手动选择/, 'Enter on the rail opens the focused page');

    // Shift+Tab walks back to the action bar; Enter invokes the focused action.
    // Return to the overview first: the proxies page opens with `Select node`
    // focused, and that action really is a write.
    await app.send('1', 250);
    await app.send('\u001b[Z', 150);
    await app.send('\u001b[Z', 150);
    const postsBefore = posts(ipc).length;
    await app.send('\r', 350);
    assert.equal(posts(ipc).length, postsBefore, 'the focused action on this page is a read');

    // ? opens help, Esc closes it.
    await app.send('?', 250);
    assert.match(app.frame(), /Help/);
    await app.send('\u001b', 200);
    assert.doesNotMatch(app.frame(), /^ Help$/m);

    // Ctrl+K opens the search; typing does not leak to the page.
    await app.send('\u000b', 250);
    await app.send('exit', 250);
    assert.match(app.frame(), /exit/);
    await app.send('\u001b', 200);
    assert.match(app.frame(), /运行状态/);
  }, { onQuit: () => { quit += 1; } });
  assert.equal(quit, 0);
});

test('page keys, help, search invocation and quit', async () => {
  const ipc = client();
  let quit = 0;
  await withApp(ipc, async (app) => {
    for (const [key, label] of [
      ['1', '运行状态'],
      ['2', 'PROXY · 手动选择'],
      ['3', '配置列表'],
      ['4', '连接列表'],
      ['5', '暂无日志'],
      ['6', '暂无任务记录'],
      ['7', '核心 [─-]'],
    ]) {
      await app.send(key, 150);
      assert.match(app.frame(), new RegExp(label));
    }
    await app.send('1', 200);
    await app.send('\u000b', 200);
    await app.send('exit', 200);
    await app.send('\r', 400);
    assert.equal(ipc.calls.some((call) => call.path === '/v1/app/ip'), true, 'search runs one action');
    await app.send('q', 250);
  }, { onQuit: () => { quit += 1; } });
  assert.equal(quit, 1, 'q quits exactly once');
});

test('retired letter keys do nothing on the redesigned pages', async () => {
  const ipc = client();
  await withApp(ipc, async (app) => {
    await app.send('3', 350);
    const before = ipc.calls.length;
    for (const key of ['s', 'i', 'v', 'a', 'L']) {
      await app.send(key, 120);
    }
    assert.equal(ipc.calls.length, before, 'retired keys never submit');
    assert.match(app.frame(), /配置\n|配置列表/);
    assert.doesNotMatch(app.frame(), /Help/);
  });
});

test('modal trap: no key reaches the page underneath', async () => {
  const ipc = client();
  await withApp(ipc, async (app) => {
    await app.send('3', 300);
    await app.send('\u000b', 200);
    const before = ipc.calls.length;
    // Digits and destructive accelerators are typed into the palette query.
    for (const key of ['4', 'x', 'X', 'r']) {
      await app.send(key, 100);
    }
    assert.equal(ipc.calls.length, before, 'no action runs behind the modal');
    await app.send('\u001b', 200);
    assert.match(app.frame(), /配置列表/);
    assert.equal(
      ipc.calls.filter((call) => call.method === 'DELETE').length,
      0,
      'typing X never removes a profile',
    );
  });
});

test('a disabled action reports its reason and does not run', async () => {
  const ipc = client();
  ipc.routes.set('GET /v1/operations?limit=100', {
    operations: [
      {
        operationId: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
        kind: 'profile.refresh',
        state: 'succeeded',
        acceptedAt: NOW,
        updatedAt: NOW,
        finishedAt: NOW,
        result: null,
        error: null,
      },
    ],
  });
  await withApp(ipc, async (app) => {
    await app.send('6', 400);
    await app.send('c', 300);
    assert.match(app.frame(), /only a running operation can be cancelled/);
    assert.equal(ipc.calls.some((call) => call.path.endsWith('/cancel')), false);
  });
});
