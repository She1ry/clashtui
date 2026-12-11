/**
 * Shared CLI test helpers.
 *
 * Every spawn scrubs the caller's environment (see `isolatedProcessEnv`), so a
 * test can never reach a real instance even by accident.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

const scratchDir = mkdtempSync(join(tmpdir(), 'clashtui-ts-test-'));

/**
 * Scrub anything that could point a child at the user's live instance. The
 * developer's shell may export CLASHTUI_INSTANCE or a proxy; inheriting either
 * silently turns a parity test into a production call.
 */
export function isolatedProcessEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('CLASHTUI_')) delete env[key];
    if (/^(https?_proxy|all_proxy|no_proxy)$/i.test(key)) delete env[key];
    if (/^XDG_(CONFIG|DATA|RUNTIME)_HOME$/.test(key)) delete env[key];
  }
  const home = mkdtempSync(join(scratchDir, 'home-'));
  return {
    ...env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local', 'share'),
    XDG_RUNTIME_DIR: join(home, '.runtime'),
    ...overrides,
  };
}

export function cli(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: isolatedProcessEnv({
      CLASHTUI_SCRATCH_DIR: scratchDir,
      ...extraEnv,
    }),
  });
  if (result.error !== undefined) throw result.error;
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    status: result.status,
  };
}
