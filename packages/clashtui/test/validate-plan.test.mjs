/**
 * Read-only validation and plan summary (migration task 3.3).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ExtensionError,
  buildMihomoCandidate,
  configPaths,
  defaultExtensionsSettings,
  serializeMihomoProfile,
  validateCandidate,
} from '../dist/index.js';

function tempDir(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-${label}-`));
}

function fakeCore(body) {
  const dir = tempDir('core');
  const path = join(dir, 'core.sh');
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

const CANDIDATE = {
  mode: 'rule',
  'mixed-port': 7890,
  rules: ['MATCH,DIRECT'],
  proxies: [{ name: 'n', type: 'ss' }],
  'proxy-groups': [{ name: 'G', type: 'select', proxies: ['n'] }],
  tun: { enable: false },
};

test('validateCandidate runs the core shell-free in an isolated temp dir', async () => {
  const marker = tempDir('marker');
  const argsFile = join(marker, 'args.txt');
  const copyFile = join(marker, 'candidate.yaml');
  const pathFile = join(marker, 'path.txt');
  const core = fakeCore(
    `for last; do :; done\n` +
      `printf '%s\\n' "$@" > '${argsFile}'\n` +
      `printf '%s' "$last" > '${pathFile}'\n` +
      `cp "$last" '${copyFile}'`,
  );

  await validateCandidate(CANDIDATE, {
    binPath: core,
    configDir: '/tmp/core-config',
  });

  const args = readFileSync(argsFile, 'utf8').trim().split('\n');
  assert.deepEqual(args.slice(0, 4), ['-t', '-d', '/tmp/core-config', '-f']);
  const path = readFileSync(pathFile, 'utf8');
  assert.equal(path.startsWith('/tmp/clashtui-plan-'), true);
  assert.equal(existsSync(path), false, 'candidate temp file must be removed');
  assert.equal(existsSync(join(path, '..')), false);
  assert.equal(readFileSync(copyFile, 'utf8'), serializeMihomoProfile(CANDIDATE));
});

test('validation failures are bounded and diagnostic-gated', async () => {
  const core = fakeCore('echo "bad config" >&2; exit 1');
  await assert.rejects(
    validateCandidate(CANDIDATE, { binPath: core, configDir: '/tmp' }),
    (error) =>
      error instanceof ExtensionError &&
      /`mihomo -t` rejected the candidate config \(exit status: 1\); re-run with CLASHTUI_DIAGNOSTIC=1/.test(
        error.message,
      ),
  );
  await assert.rejects(
    validateCandidate(CANDIDATE, {
      binPath: core,
      configDir: '/tmp',
      environment: { CLASHTUI_DIAGNOSTIC: '1' },
    }),
    (error) =>
      error instanceof ExtensionError &&
      /exit status: 1\):\nbad config/.test(error.message),
  );
});

test('validation timeouts and spawn failures are reported', async () => {
  const core = fakeCore('sleep 5');
  await assert.rejects(
    validateCandidate(CANDIDATE, {
      binPath: core,
      configDir: '/tmp',
      timeoutMs: 200,
    }),
    /`mihomo -t` timed out after 200ms/,
  );
  await assert.rejects(
    validateCandidate(CANDIDATE, {
      binPath: '/definitely/not/a/core',
      configDir: '/tmp',
    }),
    /Failed to run `mihomo -t` .*Is the binary present and executable\?/,
  );
});

test('validation never touches the live config or DB', async () => {
  const root = tempDir('readonly');
  const live = join(root, 'config.yaml');
  const db = join(root, 'clashtui.db');
  writeFileSync(live, 'mode: global\n');
  writeFileSync(db, 'core_type: mihomo\n');
  const beforeLive = readFileSync(live);
  const beforeDb = readFileSync(db);
  const core = fakeCore('exit 0');

  await validateCandidate(CANDIDATE, {
    binPath: core,
    configDir: root,
  });

  assert.deepEqual(readFileSync(live), beforeLive);
  assert.deepEqual(readFileSync(db), beforeDb);
  assert.equal(existsSync(`${live}.bak`), false);
  assert.equal(existsSync(`${live}.lock`), false);
});
