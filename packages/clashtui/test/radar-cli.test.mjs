/**
 * Script shells (tasks 6.1 - 6.2): --help must work offline, and the digest
 * must produce a month report from an offline fixture through the npm entry
 * point that CI uses.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { isolatedProcessEnv } from './helpers.mjs';

const PKG = new URL('..', import.meta.url).pathname;

// The model layer must stay off here: an offline fixture test that inherited
// RADAR_LLM from the developer's shell would call out to a real endpoint.
const ENV = { RADAR_LLM: '0' };

function npmRun(script, args, opts = {}) {
  return execFileSync('npm', ['run', '--silent', script, '--', ...args], {
    cwd: PKG,
    encoding: 'utf8',
    env: isolatedProcessEnv({ ...ENV, ...opts.env }),
    timeout: 60_000,
  });
}

function npmRunResult(script, args) {
  return spawnSync('npm', ['run', '--silent', script, '--', ...args], {
    cwd: PKG,
    encoding: 'utf8',
    env: isolatedProcessEnv(ENV),
    timeout: 60_000,
  });
}

const URL_KNOWN = 'https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.34';

function rawFixture() {
  return {
    spec: {
      slug: 'mihomo',
      repo: 'MetaCubeX/mihomo',
      why: 'kernel contract',
      keywords: ['tun'],
      watchPaths: [],
      quota: 5,
      staleAfterDays: 90,
    },
    fetchedAt: '2026-12-01T03:00:00.000Z',
    fullName: 'MetaCubeX/mihomo',
    archived: false,
    pushedAt: '2026-11-28T10:00:00Z',
    renamed: false,
    stale: false,
    releases: [
      {
        tag: 'v1.19.34',
        name: 'v1.19.34',
        publishedAt: '2026-12-11T07:01:35Z',
        url: URL_KNOWN,
        body: 'fix: auto route rules for tun',
        prerelease: false,
      },
    ],
    commits: [],
    errors: [],
  };
}

test('collect --help prints usage without any network call', () => {
  const out = execFileSync('node', ['scripts/radar/collect.mjs', '--help'], {
    cwd: PKG,
    encoding: 'utf8',
    env: isolatedProcessEnv(ENV),
  });
  assert.match(out, /用法/);
});

test('digest and verify run end to end on an offline fixture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radar-cli-'));
  try {
    const rawDir = join(dir, 'raw');
    await mkdir(rawDir, { recursive: true });
    await writeFile(join(rawDir, 'mihomo.json'), JSON.stringify(rawFixture(), null, 2));
    const outDir = join(dir, 'out');

    const digestOut = npmRun('radar:digest', ['--raw', rawDir, '--out', outDir, '--month', '2026-12']);
    assert.match(digestOut, /1 条/);

    const report = await readFile(join(outDir, '2026-12.md'), 'utf8');
    assert.match(report, /# 生态月报 2026-12/);
    assert.ok(report.includes(URL_KNOWN));
    assert.match(report, /R-2026-12-[0-9a-f]{6}/);

    const verifyOut = npmRun('radar:verify', ['--raw', rawDir, '--report', join(outDir, '2026-12.md')]);
    assert.match(verifyOut, /全部可在 raw 中核实/);

    // Both scripts accept the collect output directory as well as its raw/ child.
    const parentOut = npmRun('radar:verify', ['--raw', dir, '--report', join(outDir, '2026-12.md')]);
    assert.match(parentOut, /全部可在 raw 中核实/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('verify refuses a hand-edited explanation the collected record cannot carry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radar-cli-'));
  try {
    const rawDir = join(dir, 'raw');
    await mkdir(rawDir, { recursive: true });
    await writeFile(join(rawDir, 'mihomo.json'), JSON.stringify(rawFixture(), null, 2));
    const outDir = join(dir, 'out');
    npmRun('radar:digest', ['--raw', rawDir, '--out', outDir, '--month', '2026-12']);

    const report = join(outDir, '2026-12.md');
    const text = await readFile(report, 'utf8');
    // A real, collected link — and a version the record never mentions.
    await writeFile(
      report,
      text.replace('- 处置：', `- 解释：该版本 v9.9.9 破坏了本机路由（${URL_KNOWN}）\n- 处置：`),
      'utf8',
    );

    const result = npmRunResult('radar:verify', ['--raw', rawDir, '--report', report]);
    assert.equal(result.status, 1, 'an ungrounded sentence must not pass the gate');
    assert.match(result.stderr, /解释未通过原文校验（ungrounded_fact）/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
