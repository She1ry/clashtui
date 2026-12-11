/**
 * The classic CLI must not be a direct business writer for a managed root.
 *
 * A config root containing `instance.json` belongs to its daemon: mode,
 * service and profile mutations are refused with a pointer to --instance, and
 * an unmanaged root keeps the classic behaviour.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { serializeInstance } from '../dist/index.js';
import { cli } from './helpers.mjs';

function managedRoot() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-managed-guard-'));
  writeFileSync(
    join(root, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: 'inst_0123456789abcdef01234567',
      user: 'ubuntu',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
      endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
      createdAt: '2026-11-29T12:00:00.000Z',
    }),
    { mode: 0o600 },
  );
  return root;
}

test('a retired direct write names the managed entry and touches nothing', () => {
  const root = managedRoot();
  for (const args of [
    [`--instance=${root}`, 'profile', 'select', '--name', 'x'],
    [`--instance=${root}`, 'service', 'restart'],
  ]) {
    const result = cli(args);
    assert.equal(result.status, 2, `${args.join(' ')}: ${result.stderr}`);
    assert.match(result.stderr, /was removed/);
    assert.match(result.stderr, /--instance=<DIR>/);
    assert.equal(existsSync(join(root, 'config.yaml')), false);
    assert.equal(existsSync(join(root, 'clashtui.db')), false);
    assert.equal(existsSync(join(root, 'state')), false);
  }
});

test('a managed mode command goes to the daemon, not the legacy config', () => {
  const root = managedRoot();
  const result = cli([`--instance=${root}`, 'mode', 'rule']);
  // It must not initialize or write the legacy config tree; with no daemon
  // listening the IPC attempt reports the daemon, not a config write.
  assert.equal(existsSync(join(root, 'config.yaml')), false);
  assert.equal(existsSync(join(root, 'state')), false);
  assert.equal(existsSync(join(root, 'instance.json')), true);
  assert.doesNotMatch(result.stderr, /Failed to load Config/);
  assert.equal(result.status !== 0, true);
});
