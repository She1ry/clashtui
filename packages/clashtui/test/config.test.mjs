/**
 * Config-root resolution (spec: STORAGE-LAYOUT precedence).
 *
 * The direct config tree is retired, but the daemon still locates its instance
 * root through this resolver (`src/daemon/main.ts`), so the precedence rules
 * remain a shipped contract.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConfigDirError, resolveConfigDir } from '../dist/index.js';

test('config directory precedence matches the Rust resolver', () => {
  const base = {
    platform: 'linux',
    env: { HOME: '/home/u' },
    executableDir: '/opt/clashtui',
    isDirectory: () => false,
  };

  assert.equal(resolveConfigDir(base), '/home/u/.config/clashtui');
  assert.equal(
    resolveConfigDir({ ...base, env: { HOME: '/home/u', XDG_CONFIG_HOME: '/xdg' } }),
    '/xdg/clashtui',
  );
  assert.equal(
    resolveConfigDir({ ...base, env: { HOME: '/home/u', CLASHTUI_CONFIG_DIR: '/env' } }),
    '/env',
  );
  assert.equal(
    resolveConfigDir({ ...base, cliConfigDir: '/cli', env: { CLASHTUI_CONFIG_DIR: '/env' } }),
    '/cli',
  );
  assert.equal(
    resolveConfigDir({ ...base, isDirectory: (path) => path === '/opt/clashtui/data' }),
    '/opt/clashtui/data',
  );
  // The environment wins over a portable data directory.
  assert.equal(
    resolveConfigDir({
      ...base,
      env: { CLASHTUI_CONFIG_DIR: '/env' },
      isDirectory: () => true,
    }),
    '/env',
  );

  assert.equal(
    resolveConfigDir({
      platform: 'win32',
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
      executableDir: 'C:\\bin',
      isDirectory: () => false,
    }),
    'C:\\Users\\u\\AppData\\Roaming\\clashtui',
  );
  assert.equal(
    resolveConfigDir({
      platform: 'darwin',
      env: { HOME: '/Users/u' },
      executableDir: '/opt',
      isDirectory: () => false,
    }),
    '/Users/u/.config/clashtui',
  );

  assert.throws(() => resolveConfigDir({ ...base, env: {} }), ConfigDirError);
  assert.throws(
    () => resolveConfigDir({ ...base, platform: 'freebsd' }),
    ConfigDirError,
  );
  assert.throws(
    () => resolveConfigDir({ ...base, executableDir: '' }),
    ConfigDirError,
  );
});
