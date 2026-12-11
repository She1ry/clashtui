/**
 * Manual core maintenance wiring: the release feed and the command layer the
 * daemon dispatches `/core/*` to.
 *
 * Everything here is offline: the feed is a fake HTTP, the service is a stub,
 * and no real download, restart or install can happen.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  createCoreCommand,
  createGithubReleaseSource,
} from '../dist/index.js';

const TAG = 'v1.19.34';
const ASSET = `mihomo-linux-amd64-${TAG}.gz`;
const SHA = 'a'.repeat(64);
const DOWNLOAD_URL = `https://example.invalid/${ASSET}`;

function releaseFeed(overrides = {}) {
  return {
    tag_name: TAG,
    prerelease: false,
    assets: [
      {
        name: ASSET,
        browser_download_url: DOWNLOAD_URL,
        size: 1024,
        digest: `sha256:${SHA}`,
      },
      {
        name: 'mihomo-linux-amd64-compatible-v1.19.34.gz',
        browser_download_url: 'https://example.invalid/compatible.gz',
        digest: `sha256:${'b'.repeat(64)}`,
      },
      { name: 'notes.txt', browser_download_url: 'https://example.invalid/notes.txt' },
    ],
    ...overrides,
  };
}

function fakeHttp(payload) {
  const calls = [];
  return {
    calls,
    http: {
      json: async (url) => {
        calls.push({ kind: 'json', url });
        return typeof payload === 'function' ? payload(url) : payload;
      },
      bytes: async (url) => {
        calls.push({ kind: 'bytes', url });
        throw new Error('the feed must be resolved before any download');
      },
    },
  };
}

function instanceRoot() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-core-'));
  mkdirSync(join(root, 'bin', 'versions', '1.19.30'), { recursive: true });
  writeFileSync(
    join(root, 'bin', 'state.json'),
    `${JSON.stringify(
      {
        schemaVersion: 1,
        version: '1.19.30',
        channel: 'stable',
        sha256: 'c'.repeat(64),
        previousVersion: null,
        installedAt: '2026-11-30T00:00:00.000Z',
      },
      null,
      2,
    )}\n`,
  );
  mkdirSync(join(root, 'runtime'), { recursive: true });
  return root;
}

function stubService() {
  const calls = { restarts: 0 };
  return {
    calls,
    service: {
      restart: async () => {
        calls.restarts += 1;
      },
      health: async () => true,
    },
  };
}

test('a release feed yields assets and the digests GitHub reports', async () => {
  const { http, calls } = fakeHttp(releaseFeed());
  const source = createGithubReleaseSource(http);
  const resolved = await source.resolve('stable');
  assert.equal(resolved.release.tag, TAG);
  assert.equal(resolved.release.prerelease, false);
  assert.equal(resolved.release.assets.length, 3);
  assert.equal(resolved.checksums[ASSET], SHA);
  assert.equal(
    Object.prototype.hasOwnProperty.call(resolved.checksums, 'notes.txt'),
    false,
    'an asset without a digest has no checksum entry, it is not defaulted',
  );
  assert.match(calls[0].url, /releases\/latest$/);
});

test('the alpha channel scans prereleases and refuses to invent one', async () => {
  const prerelease = fakeHttp([
    { ...releaseFeed(), tag_name: 'v1.19.34', prerelease: false },
    { ...releaseFeed(), tag_name: 'v1.19.35-alpha.1', prerelease: true },
  ]);
  const resolved = await createGithubReleaseSource(prerelease.http).resolve('alpha');
  assert.equal(resolved.release.tag, 'v1.19.35-alpha.1');
  assert.equal(resolved.release.prerelease, true);

  const none = fakeHttp([{ ...releaseFeed(), prerelease: false }]);
  await assert.rejects(
    () => createGithubReleaseSource(none.http).resolve('alpha'),
    /no prerelease/,
  );
});

test('core status is filesystem-only and reports what is installed', async () => {
  const root = instanceRoot();
  const { calls, service } = stubService();
  const command = createCoreCommand({ instanceRoot: root, service });
  const status = await command.dispatch('status', undefined);
  assert.equal(status.version, '1.19.30');
  assert.equal(status.channel, 'stable');
  assert.deepEqual(status.versions, ['1.19.30']);
  assert.equal(status.previousVersion, null);
  assert.equal(status.installed, false, 'no bin/current link in this fixture');
  assert.deepEqual(status.journals, []);
  assert.equal(calls.restarts, 0, 'status never touches the service');
});

test('install/update refuse honestly when no release feed is assembled', async () => {
  const root = instanceRoot();
  const { service } = stubService();
  const command = createCoreCommand({ instanceRoot: root, service });
  for (const operation of ['install', 'update']) {
    const result = await command.dispatch(operation, { channel: 'stable' });
    assert.equal(result.outcome, 'failed_unchanged');
    assert.equal(result.failure.code, 'release_source_unavailable');
  }
  assert.equal(existsSync(join(root, 'bin', 'state.json')), true);
  assert.equal(
    JSON.parse(readFileSync(join(root, 'bin', 'state.json'), 'utf8')).version,
    '1.19.30',
    'a refused install changes nothing',
  );
});

test('update follows the recorded channel, install takes an explicit one', async () => {
  const root = instanceRoot();
  writeFileSync(
    join(root, 'bin', 'state.json'),
    `${JSON.stringify({
      schemaVersion: 1,
      version: '1.19.30',
      channel: 'alpha',
      sha256: 'c'.repeat(64),
      previousVersion: null,
      installedAt: '2026-11-30T00:00:00.000Z',
    })}\n`,
  );
  const seen = [];
  const releases = {
    resolve: async (channel) => {
      seen.push(channel);
      return { release: { tag: TAG, prerelease: false, assets: [] }, checksums: {} };
    },
    download: async () => {
      throw new Error('not reached');
    },
  };
  const { service } = stubService();
  const command = createCoreCommand({ instanceRoot: root, service, releases });

  // An installed alpha core must not silently become stable.
  const updated = await command.dispatch('update', undefined);
  assert.equal(seen.at(-1), 'alpha');
  assert.equal(updated.outcome, 'failed_unchanged');
  assert.equal(
    updated.failure.code,
    'no_linux_asset',
    'a release that cannot be selected is a refusal, not a crash',
  );

  await command.dispatch('install', { channel: 'stable' });
  assert.equal(seen.at(-1), 'stable');
  await assert.rejects(
    () => command.dispatch('install', { channel: 'beta' }),
    /unsupported core channel/,
  );
});

test('rollback without a recorded previous version fails without touching the core', async () => {
  const root = instanceRoot();
  const { calls, service } = stubService();
  const command = createCoreCommand({ instanceRoot: root, service });
  const result = await command.dispatch('rollback', undefined);
  assert.equal(result.outcome, 'failed_unchanged');
  assert.equal(result.failure.code, 'no_previous_version');
  assert.equal(calls.restarts, 0);
});

test('an unknown core operation is named instead of silently ignored', async () => {
  const root = instanceRoot();
  const { service } = stubService();
  const command = createCoreCommand({ instanceRoot: root, service });
  const result = await command.dispatch('uninstall', undefined);
  assert.equal(result.outcome, 'failed_unchanged');
  assert.equal(result.failure.code, 'unsupported_operation');
});

test('status resolves the binary below the current link, like the unit runs it', async () => {
  const root = instanceRoot();
  // systemd runs `.../bin/current/mihomo`, so `bin/current` names a directory.
  mkdirSync(join(root, 'bin', 'versions', '1.19.30'), { recursive: true });
  writeFileSync(join(root, 'bin', 'versions', '1.19.30', 'mihomo'), 'not really a binary');
  symlinkSync(join('versions', '1.19.30'), join(root, 'bin', 'current'));
  const { service } = stubService();
  const status = await createCoreCommand({ instanceRoot: root, service }).dispatch(
    'status',
    undefined,
  );
  assert.equal(status.installed, true);
  assert.equal(status.binary, join(root, 'bin', 'versions', '1.19.30', 'mihomo'));
});
