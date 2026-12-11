/**
 * Summary-only last-applied record (migration task 3.5).
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

import {
  ApplyStatus,
  formatUtc,
  lastAppliedPath,
  writeLastApplied,
} from '../dist/index.js';

function root() {
  const directory = mkdtempSync(join(tmpdir(), 'clashtui-snapshot-'));
  mkdirSync(join(directory, 'extensions'), { recursive: true });
  return directory;
}

const SETTINGS = { enabled: true, includeProfile: true };
const COUNTS = {
  proxies: 12,
  proxyGroups: 5,
  rules: 40,
  proxyProviders: 2,
  ruleProviders: 1,
};

test('writes a private, value-free summary', () => {
  const directory = root();
  writeLastApplied({
    configRoot: directory,
    settings: SETTINGS,
    profile: 'real',
    status: ApplyStatus.AppliedConfirmed,
    switchConfirmed: true,
    counts: COUNTS,
    now: new Date('2026-01-02T03:04:05Z'),
  });

  const path = lastAppliedPath(directory);
  const text = readFileSync(path, 'utf8');
  assert.match(text, /^# 最近一次配置应用摘要/);
  const body = parse(text.slice(text.indexOf('\n') + 1));
  assert.deepEqual(body, {
    time: '2026-01-02T03:04:05Z',
    profile: 'real',
    status: 'applied_confirmed',
    switch_confirmed: true,
    counts: {
      proxies: 12,
      'proxy-groups': 5,
      rules: 40,
      'proxy-providers': 2,
      'rule-providers': 1,
    },
  });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(
    readdirSync(join(directory, 'extensions')).filter((name) =>
      name.startsWith('.'),
    ),
    [],
  );
  assert.doesNotMatch(text, /secret|token|server|password/);
});

test('include_profile=false omits the profile name', () => {
  const directory = root();
  writeLastApplied({
    configRoot: directory,
    settings: { enabled: true, includeProfile: false },
    profile: 'real',
    status: ApplyStatus.FailedUnchanged,
  });
  const body = parse(
    readFileSync(lastAppliedPath(directory), 'utf8').split('\n').slice(1).join('\n'),
  );
  assert.equal(body.profile, undefined);
  assert.equal(body.status, 'failed_unchanged');
  assert.equal(body.switch_confirmed, undefined);
  assert.equal(body.counts, undefined);
});

test('disabled settings and a missing extensions dir are no-ops', () => {
  const directory = root();
  writeLastApplied({
    configRoot: directory,
    settings: { enabled: false, includeProfile: true },
    status: ApplyStatus.AppliedConfirmed,
  });
  assert.equal(existsSync(lastAppliedPath(directory)), false);

  const bare = mkdtempSync(join(tmpdir(), 'clashtui-snapshot-bare-'));
  writeLastApplied({
    configRoot: bare,
    settings: SETTINGS,
    status: ApplyStatus.AppliedConfirmed,
  });
  assert.equal(existsSync(lastAppliedPath(bare)), false);
});

test('an existing summary is replaced atomically', () => {
  const directory = root();
  const path = lastAppliedPath(directory);
  writeFileSync(path, 'old secret content\n');
  writeLastApplied({
    configRoot: directory,
    settings: SETTINGS,
    status: ApplyStatus.AppliedUnconfirmed,
    switchConfirmed: false,
  });
  assert.doesNotMatch(readFileSync(path, 'utf8'), /old secret content/);
});

test('formatUtc uses a whole-second Z timestamp', () => {
  assert.equal(
    formatUtc(new Date('2026-11-29T06:07:08.123Z')),
    '2026-11-29T06:07:08Z',
  );
});
