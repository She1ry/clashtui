/**
 * Declarative mixin stage (migration task 3.2). Mirrors the Rust unit tests.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { ExtensionError, applyMixin } from '../dist/index.js';

function mixinFile(body) {
  const dir = mkdtempSync(join(tmpdir(), 'clashtui-mixin-'));
  const path = join(dir, 'mixin.yaml');
  writeFileSync(path, body);
  return path;
}

function settings(path) {
  return { enabled: true, file: path };
}

function run(candidate, body) {
  return applyMixin(candidate, settings(mixinFile(body)), '/tmp');
}

test('a missing mixin file is a no-op', () => {
  const base = { rules: ['MATCH,DIRECT'] };
  assert.deepEqual(
    applyMixin(base, settings('/definitely/not/here.yaml'), '/tmp'),
    base,
  );
});

test('prepend-rules and append-rules keep order', () => {
  const result = run(
    { rules: ['MATCH,PROXY'] },
    `prepend-rules:
  - DOMAIN,example.com,DIRECT
append-rules:
  - DOMAIN,other.com,DIRECT
`,
  );
  assert.deepEqual(result.rules, [
    'DOMAIN,example.com,DIRECT',
    'MATCH,PROXY',
    'DOMAIN,other.com,DIRECT',
  ]);
});

test('set overwrites and fill-if-absent preserves existing values', () => {
  const result = run(
    { 'log-level': 'warning', 'allow-lan': true },
    `set:
  allow-lan: false
fill-if-absent:
  log-level: debug
  dns:
    enable: true
`,
  );
  assert.equal(result['log-level'], 'warning');
  assert.equal(result['allow-lan'], false);
  assert.deepEqual(result.dns, { enable: true });
});

test('inject-node deduplicates and prepends', () => {
  const result = run(
    {
      'proxy-groups': [
        { name: 'PROXY', type: 'select', proxies: ['old'] },
        { name: 'OTHER', type: 'select', proxies: [] },
      ],
    },
    `inject-node:
  PROXY: ["a", "b", "old", "a"]
`,
  );
  assert.deepEqual(result['proxy-groups'][0].proxies, ['a', 'b', 'old']);
  assert.deepEqual(result['proxy-groups'][1].proxies, []);
});

test('unknown keys, wrong types and missing groups are errors', () => {
  assert.throws(
    () => run({}, 'enable: true\n'),
    (error) =>
      error instanceof ExtensionError && /unknown mixin key "enable"/.test(error.message),
  );
  assert.throws(
    () => run({}, 'set: [1, 2]\n'),
    /mixin key "set" must be a YAML mapping/,
  );
  assert.throws(
    () => run({}, 'inject-node:\n  NOPE: ["x"]\n'),
    /proxy-group "NOPE" not found/,
  );
  assert.throws(
    () => run({ rules: 'MATCH,DIRECT' }, 'append-rules: ["X,Y,Z"]\n'),
    /config key 'rules' is not a list/,
  );
  assert.throws(
    () => run({ 'proxy-groups': 'x' }, 'inject-node:\n  P: ["a"]\n'),
    /config key 'proxy-groups' is not a list/,
  );
});

test('a comment-only file is not a valid mixin mapping', () => {
  const example = readFileSync(
    new URL('../../../examples/mixin.yaml', import.meta.url),
    'utf8',
  );
  assert.throws(
    () => run({}, example),
    /must be a YAML mapping/,
  );
});

test('the five supported keys are the complete set', () => {
  const result = run(
    {},
    `prepend-rules: []
append-rules: []
set: {}
fill-if-absent: {}
inject-node: {}
`,
  );
  assert.deepEqual(result, {
    rules: [],
    'proxy-groups': [],
  });
});
