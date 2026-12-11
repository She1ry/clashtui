/**
 * Profile content parsing and candidate assembly (migration task 3.1).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';

import {
  ProfileError,
  buildMihomoCandidate,
  configPaths,
  extractDomain,
  profileContentPath,
  readProfileContent,
} from '../dist/index.js';

function layout() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-profile-'));
  const paths = configPaths(root);
  mkdirSync(paths.mihomoProfiles, { recursive: true });
  return paths;
}

const MIHOMO_PROFILE = {
  name: 'real',
  dtype: { kind: 'file' },
};

test('reads and builds a Mihomo profile with top-level override replacement', async () => {
  const paths = layout();
  writeFileSync(
    join(paths.mihomoProfiles, 'real.yaml'),
    `mode: rule
proxies:
  - {name: existing, type: ss, server: hk.example.com, port: 443}
extra:
  'from-profile': true
clashtui:
  proxy_provider_groups: {}
`,
  );

  const candidate = await buildMihomoCandidate({
    paths,
    profile: MIHOMO_PROFILE,
    override: {
      mode: 'global',
      'mixed-port': 7890,
      extra: { 'from-override': true },
    },
    transform: (content) => {
      content.proxies.push({ name: 'added', type: 'direct' });
      return content;
    },
  });

  assert.equal(candidate.mode, 'global');
  assert.equal(candidate['mixed-port'], 7890);
  // Mihomo merge replaces the whole top-level value.
  assert.deepEqual(candidate.extra, { 'from-override': true });
  assert.deepEqual(
    candidate.proxies.map((proxy) => proxy.name),
    ['existing', 'added'],
  );
  assert.equal(candidate.clashtui, undefined);
});

test('missing or malformed Mihomo profiles fail with the Rust messages', async () => {
  const paths = layout();
  await assert.rejects(
    buildMihomoCandidate({
      paths,
      profile: { name: 'missing', dtype: { kind: 'file' } },
      override: {},
    }),
    (error) =>
      error instanceof ProfileError &&
      error.message ===
        'Profile missing is empty or not yet downloaded. Run update first.',
  );

  writeFileSync(join(paths.mihomoProfiles, 'bad.yaml'), '- not\n- a\n- mapping\n');
  await assert.rejects(
    buildMihomoCandidate({
      paths,
      profile: { name: 'bad', dtype: { kind: 'file' } },
      override: {},
    }),
    (error) =>
      error instanceof ProfileError && /expected a mapping/.test(error.message),
  );
});

test('profile paths follow the dtype/core selection', () => {
  const paths = layout();
  assert.equal(
    profileContentPath(paths, { name: 'a', dtype: { kind: 'file' } }),
    join(paths.mihomoProfiles, 'a.yaml'),
  );
  assert.equal(
    profileContentPath(paths, {
      name: 'c',
      dtype: { kind: 'url', url: 'https://example.com' },
      core: 'mihomo',
    }),
    join(paths.mihomoProfiles, 'c.yaml'),
  );
});

test('readProfileContent reports missing files without creating them', () => {
  const paths = layout();
  const read = readProfileContent(paths, {
    name: 'absent',
    dtype: { kind: 'file' },
  });
  assert.equal(read.exists, false);
  assert.equal(read.content, undefined);
});

test('extractDomain handles credentials, ports and paths', () => {
  assert.equal(
    extractDomain('https://user:pass@example.com:8443/sub?token=x'),
    'example.com:8443',
  );
  assert.equal(
    extractDomain('https://example.com/a/b?c=d'),
    'example.com',
  );
  assert.equal(extractDomain('socks5://host:1080'), 'host:1080');
  assert.equal(extractDomain('https://example.com'), 'example.com');
  assert.equal(extractDomain('not-a-url'), undefined);
});
