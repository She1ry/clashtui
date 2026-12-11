/**
 * Core version normalization for the status snapshot.
 *
 * The daemon reads the controller `/version` body and must never leak it raw: an
 * unusable value becomes `null` so the TUI can say "not reported" instead of
 * printing a JSON blob or an unbounded string.
 */

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createProductionApplication, normalizeCoreVersion } from '../dist/daemon/production.js';

test('a controller version body becomes the bare version string', () => {
  assert.equal(
    normalizeCoreVersion('{"meta":true,"version":"v1.19.29"}'),
    'v1.19.29',
  );
  assert.equal(normalizeCoreVersion('v1.19.29-alpha+meta'), 'v1.19.29-alpha+meta');
  assert.equal(normalizeCoreVersion('  1.18.0  '), '1.18.0');
});

test('an unusable version becomes null instead of leaking the body', () => {
  // Not JSON, JSON without a version, non-string version, empty, null.
  assert.equal(normalizeCoreVersion('{"meta":true}'), null);
  assert.equal(normalizeCoreVersion('{"version":41}'), null);
  assert.equal(normalizeCoreVersion('not json at all'), null);
  assert.equal(normalizeCoreVersion('   '), null);
  assert.equal(normalizeCoreVersion(null), null);
});

test('the version is bounded and cannot carry control characters or spaces', () => {
  assert.equal(normalizeCoreVersion('v'.repeat(33)), null, 'over 32 characters');
  assert.equal(normalizeCoreVersion(`v1.19.29${'x'.repeat(40)}`), null);
  assert.equal(normalizeCoreVersion('v1.19.29\nsecond line'), null);
  assert.equal(normalizeCoreVersion('v1.19.29; rm -rf /'), null);
  assert.equal(normalizeCoreVersion('v1 19 29'), null);
  assert.equal(normalizeCoreVersion('v'.repeat(32)), 'v'.repeat(32), '32 is allowed');
});

test('the production wrapper carries the core status probe through', () => {
  // Regression: the wrapper rebuilds the application and once re-listed only
  // `dispatch`, so every status read silently fell back to unknown/null while
  // the activation plan still reported the real state.
  const root = mkdtempSync(join(tmpdir(), 'clashtui-core-status-wrapper-'));
  const application = createProductionApplication(root, {
    schemaVersion: 2,
    instanceId: 'inst_0123456789abcdef01234567',
    user: 'fixture',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'clashtui-core' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: '2026-11-29T12:00:00.000Z',
  });
  try {
    assert.equal(typeof application.dispatch, 'function');
    assert.equal(
      typeof application.coreStatus,
      'function',
      'the status snapshot would fall back to unknown/null without this probe',
    );
  } finally {
    application.stop?.();
  }
});
