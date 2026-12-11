/** Package entry points and the clean-prefix contract (tasks 11.3/11.4). */

import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';

const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

test('package ships the CLI and daemon entries with the required resources', () => {
  assert.equal(packageJson.bin.clashtui, './dist/cli.js');
  assert.equal(packageJson.bin['clashtui-daemon'], './dist/daemon/main.js');
  assert.equal(packageJson.files.includes('dist'), true);
  assert.equal(packageJson.files.includes('README.md'), true);
  assert.equal(packageJson.files.includes('LICENSE'), true);
  assert.match(packageJson.description, /Mihomo/);
  assert.equal(packageJson.keywords.some((word) => /sing-?box/i.test(word)), false);
});

test('daemon and CLI artifacts exist, are executable and import no Ink', () => {
  for (const relative of ['../dist/cli.js', '../dist/daemon/main.js']) {
    const path = new URL(relative, import.meta.url);
    assert.match(readFileSync(path, 'utf8').split('\n', 1)[0], /^#!\/usr\/bin\/env node$/);
    assert.equal((statSync(path).mode & 0o111) !== 0, true);
  }
  const daemon = readFileSync(new URL('../dist/daemon/main.js', import.meta.url), 'utf8');
  assert.doesNotMatch(daemon, /from ['"]ink['"]/);
  assert.doesNotMatch(daemon, /from ['"]react['"]/);
});
