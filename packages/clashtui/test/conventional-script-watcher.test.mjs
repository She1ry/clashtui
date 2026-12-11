import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { ConventionalScriptWatcher } from '../dist/index.js';

const PROFILE = 'prof_111111111111111111111111';

async function waitFor(predicate, timeoutMs = 1_500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition was not reached before timeout');
}

function plan(kind, signature, digest = null) {
  return { kind, signature, profileId: PROFILE, digest };
}

test('script reconciliation coalesces unchanged candidates and reports results', async () => {
  let current = plan('in_sync', 'generation-a', 'a'.repeat(64));
  const outcomes = [
    { state: 'applied', message: 'candidate applied' },
    { state: 'pending_restart', code: 'restart_required', message: 'restart required' },
    { state: 'pending_start', code: 'core_stopped', message: 'waiting for core start' },
  ];
  let applies = 0;
  const watcher = new ConventionalScriptWatcher({
    userConfigPath: '/tmp/clashtui-test/clashtui.yaml',
    inspect: () => current,
    apply: async () => {
      applies += 1;
      return outcomes.shift();
    },
  });

  assert.equal((await watcher.checkNow()).state, 'in_sync');
  current = plan('apply', 'script-b', 'b'.repeat(64));
  assert.equal((await watcher.checkNow()).state, 'applied');
  assert.equal((await watcher.checkNow()).state, 'applied');
  assert.equal(applies, 1, 'a failed or pending candidate is not retried every poll');

  current = plan('in_sync', 'generation-b', 'b'.repeat(64));
  assert.equal((await watcher.checkNow()).state, 'applied');

  current = {
    kind: 'failed',
    signature: 'precheck-failed',
    profileId: PROFILE,
    digest: 'c'.repeat(64),
    stage: 'precheck',
    code: 'precheck_failed',
    message: 'candidate did not validate',
  };
  assert.equal((await watcher.checkNow()).state, 'failed');
  assert.equal((await watcher.checkNow()).state, 'failed');

  current = plan('apply', 'script-c', 'c'.repeat(64));
  assert.equal((await watcher.checkNow()).state, 'pending_restart');
  assert.equal(applies, 2);

  current = plan('apply', 'script-d', 'd'.repeat(64));
  assert.equal((await watcher.checkNow()).state, 'pending_start');
  current = plan('in_sync', 'generation-d', 'd'.repeat(64));
  assert.equal((await watcher.checkNow()).state, 'pending_start');
  assert.equal(applies, 3);
});

test('the watcher observes sibling script changes and applies the active plan', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-script-watch-'));
  const configDir = join(root, 'config');
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const userConfigPath = join(configDir, 'clashtui.yaml');
  const scriptPath = join(configDir, `${PROFILE}.js`);
  writeFileSync(scriptPath, 'first', { mode: 0o600 });

  let current = plan('in_sync', 'first-generation', 'a'.repeat(64));
  let applies = 0;
  const watcher = new ConventionalScriptWatcher({
    userConfigPath,
    pollMs: 250,
    debounceMs: 0,
    inspect: () => current,
    apply: async () => {
      applies += 1;
      return { state: 'applied', digest: 'b'.repeat(64) };
    },
  });

  watcher.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    current = plan('apply', 'second-script', 'b'.repeat(64));
    writeFileSync(scriptPath, 'second', { mode: 0o600 });
    await waitFor(() => watcher.status(PROFILE).state === 'applied');
    assert.equal(applies, 1);
    assert.equal(watcher.status(PROFILE).state, 'applied');
  } finally {
    await watcher.stop();
  }
});
