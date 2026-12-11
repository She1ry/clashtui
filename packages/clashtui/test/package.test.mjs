/** Release tarball shape and Node engine contract (task 6.2). */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('npm pack ships only dist, package metadata and docs', () => {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const [pack] = JSON.parse(output);
  const paths = pack.files.map((entry) => entry.path);
  assert.ok(paths.length > 0);
  for (const path of paths) {
    assert.ok(
      path === 'package.json' ||
        path === 'README.md' ||
        path === 'LICENSE' ||
        path.startsWith('dist/'),
      `unexpected packed file: ${path}`,
    );
  }
  assert.ok(paths.some((path) => path === 'dist/cli.js'));
  assert.ok(!paths.some((path) => path.startsWith('src/') || path.startsWith('test/')));
});

test('package metadata keeps the Node engine and executable entry point', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  assert.equal(pkg.bin.clashtui, './dist/cli.js');
  assert.match(pkg.engines.node, />=22/);
  assert.equal(pkg.private, false);
});
