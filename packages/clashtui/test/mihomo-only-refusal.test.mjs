/**
 * sing-box input is refused out loud (spec: mihomo-only-maintenance
 * "Unsupported core input").
 *
 * The scenario has three parts that a generic parse error would satisfy
 * accidentally and must not: the refusal names the input, nothing is converted
 * or read from an old record, and no empty configuration is published in its
 * place. So each case asserts the message *and* the absence of side effects.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  OverrideService,
  ProfileService,
  SING_BOX_REFUSAL,
  isSingBoxDocument,
  readStateV2,
  serializeStateV2,
} from '../dist/index.js';

const NOW = '2026-12-10T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const CONTROLLER = { endpoint: '127.0.0.1:19090', secret: 'fixture-secret', mixedPort: 7890 };

/** A real sing-box config, in the shape its own documentation uses. */
const SING_BOX = JSON.stringify(
  {
    log: { level: 'info', timestamp: true },
    dns: { servers: [{ address: 'local' }] },
    inbounds: [{ type: 'direct', tag: 'direct-in', listen: '127.0.0.1', listen_port: 7890 }],
    outbounds: [
      { type: 'shadowsocks', tag: 'exit', server: 'example.invalid', server_port: 8388 },
      { type: 'block', tag: 'block' },
    ],
    route: { final: 'exit', rules: [] },
  },
  null,
  2,
);

const MIHOMO = [
  'mixed-port: 7890',
  'proxies:',
  '  - { name: hk, type: ss, server: 127.0.0.1, port: 8388, cipher: aes-256-gcm, password: x }',
  'proxy-groups:',
  '  - { name: AUTO, type: url-test, proxies: [hk], url: "http://www.gstatic.com/generate_204", interval: 300 }',
  'dns:',
  '  nameserver: [223.5.5.5]',
].join('\n');

const op = (tag) => `op_${'a'.repeat(16)}_${tag.padStart(24, '0')}`;

function seedState(root, profiles = {}) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: Object.keys(profiles)[0] ?? null,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles,
    }),
    { mode: 0o600 },
  );
}

function profileRecord() {
  return {
    [A]: {
      profileId: A,
      name: 'alpha',
      source: { kind: 'url', fingerprint: 'b'.repeat(64) },
      sourceRevision: 1,
      override: { kind: 'none', assetId: null },
      settings: {},
      selections: {},
      schedule: {
        enabled: false,
        intervalSeconds: null,
        nextDueAt: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
      },
      metadata: { quota: null, fetchedAt: NOW, etag: null, lastModified: null, lastApplyAt: null },
      saved: null,
      apply: { kind: 'saved' },
    },
  };
}

test('the classifier separates sing-box from Mihomo', () => {
  assert.equal(isSingBoxDocument(JSON.parse(SING_BOX)), true);
  assert.equal(isSingBoxDocument({ inbounds: [], outbounds: [] }), true);
  assert.equal(isSingBoxDocument({ inbounds: [], outbounds: [], proxies: [{ name: 'x' }] }), false);
  assert.equal(isSingBoxDocument({ inbounds: [] }), false);
  assert.equal(isSingBoxDocument({ outbounds: [] }), false);
  assert.equal(isSingBoxDocument({ inbounds: {}, outbounds: {} }), false);
  assert.equal(isSingBoxDocument(null), false);
  assert.equal(isSingBoxDocument([{ inbounds: [], outbounds: [] }]), false);
  assert.equal(isSingBoxDocument('inbounds'), false);
  // The refusal text is one string shared by every entry point.
  assert.match(SING_BOX_REFUSAL, /runs Mihomo only/);
  assert.match(SING_BOX_REFUSAL, /nothing was converted/i);
});

test('a local sing-box file is refused on import, with nothing written', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-singbox-import-'));
  seedState(root);
  const file = join(root, 'sing-box.json');
  writeFileSync(file, SING_BOX, { mode: 0o600 });
  const runtime = { check: 0, reload: 0 };
  const profiles = new ProfileService(root, {
    controller: {
      ...CONTROLLER,
      runtime: {
        check: async () => {
          runtime.check += 1;
        },
        reload: async () => {
          runtime.reload += 1;
        },
      },
    },
    now: () => new Date(NOW),
  });

  await assert.rejects(
    () =>
      profiles.importProfile({
        name: 'old-box',
        source: { kind: 'file', path: file },
        expectedRevision: 1,
        operationId: op('1'),
      }),
    (error) => {
      assert.equal(error.code, 'invalid_config');
      assert.match(error.message, /sing-box configuration is not supported/);
      assert.match(error.message, /runs Mihomo only/);
      assert.match(error.message, /no empty configuration was used/);
      return true;
    },
  );

  // No profile, no revision bump, no published or empty configuration.
  const state = readStateV2(join(root, 'state', 'current.json'));
  assert.equal(Object.keys(state.profiles).length, 0);
  assert.equal(state.revision, 1, 'a refused import still advanced the state');
  assert.equal(runtime.check, 0, 'a refused import reached the core pre-check');
  assert.equal(runtime.reload, 0, 'a refused import reloaded the core');
  // The source file is untouched, and no half-built generation is left behind.
  assert.equal(readFileSync(file, 'utf8'), SING_BOX, 'the input file was modified');
  for (const dir of ['generations', 'profiles']) {
    const path = join(root, dir);
    assert.ok(!existsSync(path) || readdirSync(path).length === 0, `${dir} kept the refused import`);
  }
});

test('a sing-box body served over a URL is refused the same way', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-singbox-url-'));
  seedState(root);
  const profiles = new ProfileService(root, {
    controller: CONTROLLER,
    fetchUrl: async () => ({
      text: SING_BOX,
      etag: '"box-1"',
      lastModified: null,
      statusCode: 200,
      contentType: 'application/json',
      quota: null,
    }),
    now: () => new Date(NOW),
  });

  await assert.rejects(
    () =>
      profiles.importProfile({
        name: 'served-box',
        source: { kind: 'url', url: 'https://example.invalid/sing-box.json' },
        expectedRevision: 1,
        operationId: op('2'),
      }),
    (error) => error.code === 'invalid_config' && /sing-box configuration is not supported/.test(error.message),
  );
  assert.equal(Object.keys(readStateV2(join(root, 'state', 'current.json')).profiles).length, 0);
});

test('a Mihomo source with the same keys is not refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-singbox-pass-'));
  seedState(root);
  const file = join(root, 'mihomo-with-stray-keys.yaml');
  // Provider-backed Mihomo config: no `proxies` list, plus stray legacy keys.
  writeFileSync(
    file,
    ['mixed-port: 7890', "proxy-providers: { p: { type: http, url: 'https://e.invalid/x', path: ./p.yaml } }"].join('\n'),
    { mode: 0o600 },
  );
  const profiles = new ProfileService(root, {
    controller: { ...CONTROLLER, runtime: { check: async () => {}, reload: async () => {} } },
    now: () => new Date(NOW),
  });
  const imported = await profiles.importProfile({
    name: 'providers-only',
    source: { kind: 'file', path: file },
    expectedRevision: 1,
    operationId: op('3'),
  });
  assert.ok(imported.profileId);
  assert.equal(Object.keys(readStateV2(join(root, 'state', 'current.json')).profiles).length, 1);
});

test('binding a sing-box document as a plain override is refused too', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-singbox-override-'));
  seedState(root, profileRecord());
  const dir = join(root, 'profiles', A, 'sources', '1');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'source.yaml'), MIHOMO, { mode: 0o600 });
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  const stateBefore = readFileSync(join(root, 'state', 'current.json'), 'utf8');

  await assert.rejects(
    () =>
      overrides.importAsset({
        profileId: A,
        kind: 'plain',
        bytes: Buffer.from(SING_BOX),
      }),
    (error) => {
      assert.equal(error.code, 'invalid_asset');
      assert.match(error.message, /sing-box configuration is not supported/);
      return true;
    },
  );
  assert.equal(readFileSync(join(root, 'state', 'current.json'), 'utf8'), stateBefore);
  const assets = join(root, 'profiles', A, 'assets');
  assert.ok(!existsSync(assets) || readdirSync(assets).length === 0, 'the refused asset was stored');

  // The same service still accepts a genuine Mihomo override.
  const accepted = await overrides.importAsset({
    profileId: A,
    kind: 'plain',
    bytes: Buffer.from('profile: { store-selected: true }\n'),
  });
  assert.ok(accepted.assetId);
});

test('the refusal travels to the CLI as invalid_request, never internal_error', () => {
  // The daemon maps domain codes onto the stable IPC vocabulary; an unmapped
  // code would degrade to internal_error and the user would read a mystery.
  const router = readFileSync(
    fileURLToPath(new URL('../dist/daemon/app-router.js', import.meta.url)),
    'utf8',
  );
  assert.match(router, /invalid_config:\s*'invalid_request'/);
  assert.match(router, /invalid_asset:\s*'invalid_request'/);
});

test('a sing-box mixin is refused with the same words, not a key whitelist error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-singbox-mixin-'));
  seedState(root, profileRecord());
  const overrides = new OverrideService(root, { now: () => new Date(NOW) });
  await assert.rejects(
    () =>
      overrides.importAsset({
        profileId: A,
        kind: 'mixin',
        bytes: Buffer.from(SING_BOX),
      }),
    (error) => /sing-box configuration is not supported/.test(error.message),
  );
});
