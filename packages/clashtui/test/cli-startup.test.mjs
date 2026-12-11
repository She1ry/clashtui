/**
 * Startup side effects (spec: management-interface "Single managed entry path").
 *
 * These two cases hold the line the legacy removal depends on: an early-exit
 * command and a rejected launch must both leave the filesystem exactly as they
 * found it. Nothing here may create, repair or migrate a managed tree.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { cli } from './helpers.mjs';

test('shell completion never touches the filesystem', () => {
  const parent = mkdtempSync(join(tmpdir(), 'clashtui-startup-completion-'));
  const target = join(parent, 'missing');

  const result = cli(['--generate-shell-completion=bash'], {
    CLASHTUI_INSTANCE: target,
  });
  assert.equal(result.status, 0);
  assert.equal(existsSync(target), false, 'completion created an instance root');
  assert.match(result.stderr, /^Target Shell is bash\n/);
});

test('a pointer at a directory that is not an instance creates nothing', () => {
  const notAnInstance = mkdtempSync(join(tmpdir(), 'clashtui-startup-empty-'));

  const result = cli([], { CLASHTUI_INSTANCE: notAnInstance });

  // runAppTui refuses before writing: no instance.json means no managed tree.
  assert.equal(result.status, 2, result.stderr);
  assert.deepEqual(readdirSync(notAnInstance), []);
});
