/**
 * Action runtime isolation and global banners (task 4.5).
 *
 * A repeated invocation of the same action+target joins the running entry
 * instead of submitting again; different targets run in parallel; a failure
 * stays visible until it is resolved; an offline/recovery/pending-restart
 * snapshot produces a global banner on every page.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ActionRegistry,
  ActionRuntimeMap,
  globalBanners,
} from '../dist/index.js';

const NOW = '2026-11-30T12:00:00.000Z';

function registry() {
  let runs = 0;
  const actions = [
    { id: 'proxies.test-group', label: 'Test current group', scope: 'proxies', shortcut: 't', risk: 'immediate', target: 'PROXY', enabled: true },
    { id: 'proxies.test-group', label: 'Test AUTO group', scope: 'proxies', shortcut: null, risk: 'immediate', target: 'AUTO', enabled: true },
    { id: 'profile.refresh', label: 'Refresh profile', scope: 'profiles', shortcut: 'r', risk: 'immediate', target: 'prof_a', enabled: true },
  ];
  // Two specs with the same id are not allowed; give the second a distinct id
  // while keeping the same shape (target identity is what separates them).
  actions[1] = { ...actions[1], id: 'proxies.test-auto' };
  const instance = new ActionRegistry(
    actions.map((action) => ({
      ...action,
      feedback: 'inline',
      visible: true,
      run: () => {
        runs += 1;
      },
    })),
  );
  return { instance, runs: () => runs };
}

function view(instance, id) {
  return instance.list().find((entry) => entry.id === id);
}

test('a duplicate invocation joins the running entry instead of resubmitting', () => {
  const { instance } = registry();
  const runtime = new ActionRuntimeMap();
  const first = runtime.start({ action: view(instance, 'proxies.test-group'), at: NOW });
  assert.equal(first.joined, false);
  const second = runtime.start({ action: view(instance, 'proxies.test-group'), at: NOW });
  assert.equal(second.joined, true);
  assert.equal(second.runtime.invocationKey, first.runtime.invocationKey);
  assert.equal(runtime.running().length, 1);
});

test('different targets run in parallel', () => {
  const { instance } = registry();
  const runtime = new ActionRuntimeMap();
  runtime.start({ action: view(instance, 'proxies.test-group'), at: NOW });
  runtime.start({ action: view(instance, 'proxies.test-auto'), at: NOW });
  runtime.start({ action: view(instance, 'profile.refresh'), at: NOW });
  assert.equal(runtime.running().length, 3);
  const keys = runtime.running().map((entry) => entry.invocationKey);
  assert.deepEqual(new Set(keys).size, 3);
});

test('successes fade, failures persist until resolved', () => {
  const { instance } = registry();
  const runtime = new ActionRuntimeMap();
  const action = view(instance, 'profile.refresh');
  const started = runtime.start({ action, at: NOW });
  runtime.settle(started.runtime.invocationKey, 'failed', { error: 'daemon offline' });
  assert.equal(runtime.failures().length, 1);

  const other = runtime.start({
    action: { ...action, id: 'other', invocationKey: 'other::x' },
    at: NOW,
  });
  runtime.settle(other.runtime.invocationKey, 'succeeded');

  runtime.pruneSuccesses(Date.parse('2026-11-30T13:00:00.000Z'));
  assert.equal(runtime.failures().length, 1, 'a failure is not pruned');
  assert.equal(runtime.get('other::x'), undefined);

  // Retrying the same key re-uses the entry rather than creating a new one.
  const retry = runtime.start({ action, at: NOW });
  assert.equal(retry.joined, false);
  assert.equal(runtime.get(action.invocationKey).state, 'running');
  runtime.settle(action.invocationKey, 'succeeded');
  assert.equal(runtime.failures().length, 0);
  runtime.clear(action.invocationKey);
  assert.equal(runtime.get(action.invocationKey), undefined);
});

test('a healthy snapshot produces no global banner', () => {
  const snapshot = {
    error: null,
    status: {
      state: {
        profiles: {
          prof_a: { name: 'alpha', apply: { kind: 'applied' } },
          prof_b: { name: 'beta', apply: { kind: 'saved' } },
        },
      },
    },
  };
  assert.deepEqual(globalBanners(snapshot), []);
});

test('offline, recovery and pending restart become global banners', () => {
  const offline = globalBanners({
    error: { message: 'connect ECONNREFUSED' },
    status: { state: { profiles: {} } },
  });
  assert.equal(offline.length, 1);
  assert.equal(offline[0].code, 'daemon_offline');
  assert.equal(offline[0].tone, 'danger');

  const recovery = globalBanners({
    error: null,
    status: {
      state: {
        profiles: {
          prof_a: { name: 'alpha', apply: { kind: 'recovery_required', reason: 'crashed' } },
        },
      },
    },
  });
  assert.equal(recovery[0].code, 'recovery_required');
  assert.equal(recovery[0].tone, 'danger');
  assert.match(recovery[0].text, /alpha/);

  const pending = globalBanners({
    error: null,
    status: {
      state: {
        profiles: {
          prof_b: { name: 'beta', apply: { kind: 'pending_restart', generationId: 'gen_b' } },
        },
      },
    },
  });
  assert.equal(pending[0].code, 'pending_restart');
  assert.equal(pending[0].tone, 'warning');

  const unconfirmed = globalBanners({
    error: null,
    status: {
      state: {
        profiles: {
          prof_c: { name: 'gamma', apply: { kind: 'unconfirmed', generationId: 'gen_c' } },
        },
      },
    },
  });
  assert.equal(unconfirmed[0].code, 'unconfirmed');
});

test('several blocking states stay separate and ordered', () => {
  const banners = globalBanners({
    error: { message: 'timeout' },
    status: {
      state: {
        profiles: {
          prof_a: { name: 'alpha', apply: { kind: 'recovery_required', reason: 'x' } },
          prof_b: { name: 'beta', apply: { kind: 'pending_restart', generationId: 'g' } },
        },
      },
    },
  });
  assert.deepEqual(
    banners.map((banner) => banner.code),
    ['daemon_offline', 'recovery_required', 'pending_restart'],
  );
});
