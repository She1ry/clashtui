/**
 * The production release source must be wired and usable (repository rule: an
 * optional dependency that nothing wires fails silently).
 *
 * `runWizard` takes `coreSource` as a parameter so tests can replace it, which
 * is exactly the shape that let the shipped entry path forget it: a fresh
 * machine then had no release to install and setup stopped before creating
 * anything. This file drives the real factory against a loopback release feed,
 * feeds it to the real wizard, and checks the built entry still passes one.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  createProductionCoreSource,
  GITHUB_MIRROR_BASE_ENV,
  githubMirrorBaseFromEnv,
  runWizard,
} from '../dist/index.js';

const PACKAGE_DIR = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

const HOST = {
  platform: 'linux',
  arch: 'amd64',
  nodeVersion: '22.11.0',
  nodeMajor: 22,
  npmVersion: '10.9.0',
  os: { id: 'ubuntu', idLike: ['debian'], prettyName: 'Ubuntu 24.04.1 LTS', versionId: '24.04' },
  systemd: true,
  openrc: false,
  serviceManager: 'systemd',
  existingInstances: [],
  legacyFiles: [],
  missing: [],
  supported: true,
};

/** A GitHub-shaped feed on loopback: one latest release, one digest, one asset. */
async function loopbackFeed({ githubMirror = false } = {}) {
  const asset = Buffer.from('fake mihomo archive');
  const digest = createHash('sha256').update(asset).digest('hex');
  const requests = [];
  const apiPath = githubMirror
    ? '/https://api.github.com/repos/MetaCubeX/mihomo/releases/latest'
    : '/repos/MetaCubeX/mihomo/releases/latest';
  const assetPath = githubMirror
    ? '/https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/mihomo-linux-amd64-v1.19.34.gz'
    : '/asset';
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    if (request.url === apiPath) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          tag_name: 'v1.19.34',
          prerelease: false,
          assets: [
            {
              name: 'mihomo-linux-amd64-v1.19.34.gz',
              browser_download_url: githubMirror
                ? 'https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/mihomo-linux-amd64-v1.19.34.gz'
                : `http://127.0.0.1:${String(port)}${assetPath}`,
              digest: `sha256:${digest}`,
            },
          ],
        }),
      );
      return;
    }
    if (request.url === assetPath) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(asset);
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    apiBase: `http://127.0.0.1:${String(port)}`,
    mirrorBase: `http://127.0.0.1:${String(port)}`,
    assetUrl: `http://127.0.0.1:${String(port)}/asset`,
    asset,
    digest,
    requests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test('GitHub mirror base is optional, normalized, and requires HTTPS off loopback', () => {
  assert.equal(githubMirrorBaseFromEnv({}), undefined);
  assert.equal(githubMirrorBaseFromEnv({ [GITHUB_MIRROR_BASE_ENV]: '  ' }), undefined);
  assert.equal(
    githubMirrorBaseFromEnv({ [GITHUB_MIRROR_BASE_ENV]: ' https://gh-proxy.org/ ' }),
    'https://gh-proxy.org',
  );
  assert.throws(
    () => githubMirrorBaseFromEnv({ [GITHUB_MIRROR_BASE_ENV]: 'http://mirror.example' }),
    /must use HTTPS/,
  );
});

test('the production source resolves a verified release from the feed', async () => {
  const feed = await loopbackFeed();
  try {
    const source = createProductionCoreSource('stable', { apiBase: feed.apiBase });
    const resolved = await source();

    assert.equal(resolved.release.tag, 'v1.19.34');
    assert.equal(resolved.release.prerelease, false);
    assert.deepEqual(resolved.checksums, { 'mihomo-linux-amd64-v1.19.34.gz': feed.digest });
    assert.equal(resolved.arch, process.arch);
    const bytes = await resolved.download(feed.assetUrl);
    assert.equal(Buffer.from(bytes).toString('utf8'), feed.asset.toString('utf8'));
    assert.ok(feed.requests.includes('/repos/MetaCubeX/mihomo/releases/latest'));
  } finally {
    await feed.close();
  }
});

test('the configured GitHub mirror serves release metadata and the core asset', async () => {
  const feed = await loopbackFeed({ githubMirror: true });
  try {
    const source = createProductionCoreSource('stable', {
      env: { [GITHUB_MIRROR_BASE_ENV]: `${feed.mirrorBase}/` },
    });
    const resolved = await source();
    const asset = resolved.release.assets[0];
    assert.ok(asset, 'the release feed did not return its core asset');
    const bytes = await resolved.download(asset.url);

    assert.equal(resolved.release.tag, 'v1.19.34');
    assert.deepEqual(resolved.checksums, { 'mihomo-linux-amd64-v1.19.34.gz': feed.digest });
    assert.equal(Buffer.from(bytes).toString('utf8'), feed.asset.toString('utf8'));
    assert.ok(feed.requests.includes('/https://api.github.com/repos/MetaCubeX/mihomo/releases/latest'));
    assert.ok(feed.requests.includes(
      '/https://github.com/MetaCubeX/mihomo/releases/download/v1.19.34/mihomo-linux-amd64-v1.19.34.gz',
    ));
  } finally {
    await feed.close();
  }
});

test('a feed that answers an error stops the source instead of inventing a release', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(500);
    response.end('nope');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    await assert.rejects(
      () => createProductionCoreSource('stable', { apiBase: `http://127.0.0.1:${String(port)}` })(),
      (error) => /answered 500/.test(error.message),
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('the wizard installs from the production source', async () => {
  const feed = await loopbackFeed();
  const home = mkdtempSync(join(tmpdir(), 'clashtui-production-source-'));
  const env = { HOME: home, XDG_DATA_HOME: join(home, '.local/share'), USER: 'tester' };
  const out = [];
  const installs = [];
  const core = {
    status: () => ({
      version: null,
      channel: null,
      sha256: null,
      previousVersion: null,
      installedAt: null,
      binary: null,
      installed: false,
      versions: [],
      journals: [],
    }),
    install: async (input) => {
      installs.push(input);
      return {
        outcome: 'installed',
        version: input.release.tag,
        previousVersion: null,
        failure: null,
        journalKept: true,
      };
    },
  };
  try {
    const code = await runWizard({
      io: { stdout: (text) => out.push(text), stderr: (text) => out.push(text) },
      env,
      interactive: true,
      host: HOST,
      ask: async (question) => (question.includes('Proceed') ? 'y' : ''),
      coreSource: createProductionCoreSource('stable', { apiBase: feed.apiBase }),
      coordinatorDeps: {
        now: () => new Date('2026-12-10T12:00:00.000Z'),
        env,
        newInstanceId: () => 'inst_0123456789abcdef01234567',
        operationId: () => `op_${'a'.repeat(16)}_${'b'.repeat(24)}`,
        core: () => core,
        ownership: async () => ({ kind: 'absent' }),
        portState: async () => 'free',
        stage: (name, text) => {
          if (!text) throw new Error(`${name} staged empty`);
          return `/tmp/staged-${name}.service`;
        },
        run: async () => ({ code: 0, stdout: '', stderr: '' }),
      },
    });

    const text = out.join('');
    assert.equal(code, 0, text);
    assert.match(text, /core\s+v1\.19\.34 \(stable\)/, 'the plan did not carry the resolved release');
    assert.equal(installs.length, 1, 'the wizard never handed the release to the core step');
    assert.deepEqual(installs[0].checksums, { 'mihomo-linux-amd64-v1.19.34.gz': feed.digest });
  } finally {
    await feed.close();
  }
});

test('the built entry passes a release source into the wizard', () => {
  // A structural check on the build output, because the shipped first-run path
  // cannot reach the network inside a test: without this the wiring could be
  // dropped again and every other test would still pass.
  const entry = readFileSync(join(PACKAGE_DIR, 'dist', 'cli', 'run.js'), 'utf8');
  assert.match(entry, /createProductionCoreSource/, 'the CLI entry does not build a production release source');
  const call = /runWizard\(\{[\s\S]*?\}\)/.exec(entry);
  assert.ok(call, 'the CLI entry does not call runWizard');
  assert.match(call[0], /coreSource:/, 'the first-run wizard is called without a core source');
  assert.match(
    call[0],
    /createProductionCoreSource\('stable',\s*\{\s*env\s*\}\)/,
    'the production source does not receive the CLI environment for mirror selection',
  );
});
