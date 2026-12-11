/**
 * Sidecar extension settings (migration task 3.2).
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_TIMEOUT_MS,
  ExtensionError,
  defaultExtensionsSettings,
  extensionsTomlPath,
  loadExtensionsSettings,
  resolveExtensionPath,
  validateExtensionsSettings,
} from '../dist/index.js';

function tempFile(name, text) {
  const dir = mkdtempSync(join(tmpdir(), 'clashtui-ext-'));
  const path = join(dir, name);
  writeFileSync(path, text);
  return path;
}

test('missing and empty files mean all-disabled defaults', () => {
  const missing = loadExtensionsSettings('/definitely/not/here/extensions.toml');
  const defaults = defaultExtensionsSettings();
  assert.deepEqual(missing, defaults);
  assert.equal(missing.scriptOverride.enabled, false);
  assert.equal(missing.scriptOverride.runtime, 'node');
  assert.equal(missing.scriptOverride.timeoutMs, DEFAULT_TIMEOUT_MS);
  assert.equal(missing.scriptOverride.maxOutputBytes, DEFAULT_MAX_OUTPUT_BYTES);
  assert.equal(missing.mixin.enabled, false);
  assert.equal(missing.mixin.file, 'extensions/mixin.yaml');
  assert.equal(missing.snapshot.enabled, true);
  assert.equal(missing.snapshot.includeProfile, true);

  assert.deepEqual(loadExtensionsSettings(tempFile('empty.toml', '')), defaults);
});

test('parses an enabled sidecar and keeps defaults for missing fields', () => {
  const path = tempFile(
    'extensions.toml',
    `[script_override]
enabled = true
runtime = "node"
script = "~/.config/clashtui/extensions/override.mjs"
timeout_ms = 2500
max_output_bytes = 1048576

[mixin]
enabled = true
file = "my-mixin.yaml"

[snapshot]
enabled = false
include_profile = false
`,
  );
  const settings = loadExtensionsSettings(path);
  assert.equal(settings.scriptOverride.enabled, true);
  assert.equal(settings.scriptOverride.timeoutMs, 2500);
  assert.equal(settings.scriptOverride.maxOutputBytes, 1048576);
  assert.equal(settings.mixin.enabled, true);
  assert.equal(settings.mixin.file, 'my-mixin.yaml');
  assert.equal(settings.snapshot.enabled, false);
  assert.equal(settings.snapshot.includeProfile, false);
});

test('the shipped example sidecar parses as all-disabled defaults', () => {
  const text = readFileSync(
    new URL('../../../examples/extensions.toml', import.meta.url),
    'utf8',
  );
  const settings = loadExtensionsSettings(tempFile('example.toml', text));
  const defaults = defaultExtensionsSettings();
  assert.equal(settings.scriptOverride.enabled, defaults.scriptOverride.enabled);
  assert.equal(settings.mixin.enabled, defaults.mixin.enabled);
  assert.equal(settings.snapshot.enabled, defaults.snapshot.enabled);
});

test('unknown keys fail loudly at every level', () => {
  for (const body of [
    '[script_override]\nenable = true\n',
    '[mixin]\nenable = true\n',
    '[snapshot]\nenable = true\n',
    'unknown = 1\n',
  ]) {
    assert.throws(
      () => loadExtensionsSettings(tempFile('bad.toml', body)),
      (error) =>
        error instanceof ExtensionError && /unknown field/.test(error.message),
      body,
    );
  }
});

test('ranges and enabled-only runtime checks match the Rust rules', () => {
  assert.throws(
    () =>
      validateExtensionsSettings({
        ...defaultExtensionsSettings(),
        scriptOverride: {
          ...defaultExtensionsSettings().scriptOverride,
          timeoutMs: 0,
        },
      }),
    /timeout_ms must be between 1 and 120000/,
  );
  assert.throws(
    () =>
      validateExtensionsSettings({
        ...defaultExtensionsSettings(),
        scriptOverride: {
          ...defaultExtensionsSettings().scriptOverride,
          maxOutputBytes: 64 * 1024 * 1024 + 1,
        },
      }),
    /max_output_bytes must be between 1 and 67108864/,
  );
  assert.throws(
    () =>
      validateExtensionsSettings({
        ...defaultExtensionsSettings(),
        scriptOverride: {
          ...defaultExtensionsSettings().scriptOverride,
          enabled: true,
          runtime: './node',
        },
      }),
    /runtime must be "node" or an absolute path/,
  );
  // Disabled hooks may carry a relative runtime: Node is never resolved.
  validateExtensionsSettings({
    ...defaultExtensionsSettings(),
    scriptOverride: {
      ...defaultExtensionsSettings().scriptOverride,
      runtime: './node',
    },
  });
  assert.throws(
    () =>
      validateExtensionsSettings({
        ...defaultExtensionsSettings(),
        mixin: { enabled: true, file: '   ' },
      }),
    /\[mixin\] enabled but file path is empty/,
  );
});

test('path resolution expands ~ and resolves relative paths', () => {
  const root = '/cfg/clashtui';
  const env = { HOME: '/home/tester' };
  assert.equal(
    resolveExtensionPath('~/scripts/o.mjs', root, env),
    '/home/tester/scripts/o.mjs',
  );
  assert.equal(resolveExtensionPath('~/', root, env), '/home/tester');
  assert.equal(resolveExtensionPath('~', root, env), '/home/tester');
  assert.equal(
    resolveExtensionPath('override.mjs', root, env),
    '/cfg/clashtui/override.mjs',
  );
  assert.equal(resolveExtensionPath('/opt/o.mjs', root, env), '/opt/o.mjs');
  assert.equal(
    extensionsTomlPath('/cfg/clashtui'),
    '/cfg/clashtui/extensions/extensions.toml',
  );
});
