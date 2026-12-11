#!/usr/bin/env node
/**
 * Commit boundary for the radar: the monthly commit may only touch
 * docs/radar/**. Anything else is a stray write from generation — report it
 * and fail before a commit exists, per design D7.
 *
 * Usage without arguments: inspect what is staged. With arguments: check the
 * given paths (lets the test run without touching the repo index).
 */

import { execFileSync } from 'node:child_process';

const ALLOWED_PREFIX = 'docs/radar/';

function stagedPaths() {
  return execFileSync('git', ['diff', '--cached', '--name-only'], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const paths = process.argv.slice(2);
const effective = paths.length > 0 ? paths : stagedPaths();

const stray = effective.filter((p) => !p.startsWith(ALLOWED_PREFIX));
if (stray.length > 0) {
  console.error(`commit-guard: 发现 ${ALLOWED_PREFIX} 之外的改动，拒绝提交：`);
  for (const p of stray) console.error(`  - ${p}`);
  process.exit(1);
}

if (effective.length === 0) {
  console.log('commit-guard: 无改动，跳过提交');
  process.exit(0);
}
console.log(`commit-guard: ${effective.length} 个路径全部位于 ${ALLOWED_PREFIX}`);
