/**
 * Commit boundary guard (task 6.3).
 *
 * The guard is invoked with explicit paths in the test so it can be exercised
 * without staging anything in this working tree, which often hosts parallel
 * sessions. The workflow stages docs/radar only and calls it with no arguments.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

const GUARD = new URL('../scripts/radar/commit-guard.mjs', import.meta.url).pathname;

function run(paths) {
  try {
    const out = execFileSync('node', [GUARD, ...paths], { encoding: 'utf8' });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}

test('a pure docs/radar change passes', () => {
  const result = run(['docs/radar/2026-12.md', 'docs/radar/README.md']);
  assert.equal(result.code, 0);
});

test('one stray path fails the whole commit', () => {
  const result = run(['docs/radar/2026-12.md', 'package.json']);
  assert.notEqual(result.code, 0);
  assert.match(result.out, /package\.json/);
});

test('lookalike prefixes do not count as docs/radar', () => {
  const result = run(['docs/radar-notes.md']);
  assert.notEqual(result.code, 0);
});

test('an empty staged set passes with an explicit note', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(`${tmpdir()}/radar-guard-`);
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const result = (() => {
      try {
        return { code: 0, out: execFileSync('node', [GUARD], { cwd: dir, encoding: 'utf8' }) };
      } catch (error) {
        return { code: error.status, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
      }
    })();
    assert.equal(result.code, 0);
    assert.match(result.out, /无改动/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
