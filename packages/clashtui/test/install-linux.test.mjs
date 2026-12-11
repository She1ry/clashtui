/** Linux installer dry-run contract (task 6.1). */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const script = fileURLToPath(new URL('../scripts/install-linux.mjs', import.meta.url));

test('installer dry-run prints the build/pack/install verification path', () => {
  const result = spawnSync(process.execPath, [script, '--dry-run'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /would build: npm run build/);
  assert.match(result.stdout, /would install: npm install --global --prefix/);
  assert.match(result.stdout, /would verify: .*bin\/clashtui --version/);
});
