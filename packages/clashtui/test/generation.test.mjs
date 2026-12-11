/**
 * Generation building (implementation task 2.2).
 *
 * Uses the fixed two-airport fixture so the expected effective configs are
 * checked against an independent reference, not against the builder itself.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { parse as parseYaml } from 'yaml';

import {
  GenerationError,
  buildGeneration,
  readGenerationManifest,
  sha256Hex,
  verifyGeneration,
} from '../dist/index.js';

const FIXTURE = fileURLToPath(
  new URL('../../../tests/fixtures/two-airports/', import.meta.url),
);
const MANIFEST = JSON.parse(readFileSync(join(FIXTURE, 'manifest.json'), 'utf8'));
const NOW = '2026-11-29T12:00:00.000Z';

const GENERATION_IDS = {
  alpha: 'gen_aaaaaaaaaaaaaaaaaaaaaaaa',
  beta: 'gen_bbbbbbbbbbbbbbbbbbbbbbbb',
};

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-generation-${label}-`));
}

function bytesOf(relativePath) {
  return readFileSync(join(FIXTURE, relativePath));
}

function digestOf(relativePath) {
  return sha256Hex(bytesOf(relativePath));
}

function profileFixture(name) {
  return MANIFEST.profiles.find((profile) => profile.name === name);
}

function asset(relativePath) {
  return { bytes: bytesOf(relativePath), digest: digestOf(relativePath) };
}

function buildFor(name, overrides = {}) {
  const profile = profileFixture(name);
  return buildGeneration({
    instanceRoot: overrides.instanceRoot ?? tempRoot(`build-${name}`),
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: profile.profileId,
    profileName: profile.name,
    sourceRevision: 1,
    sourceText: bytesOf(profile.source).toString('utf8'),
    plain: asset(profile.plainOverride),
    script: asset(profile.script),
    mixin: asset(profile.mixin),
    settings: JSON.parse(bytesOf(profile.settings).toString('utf8')),
    generationId: GENERATION_IDS[name],
    now: NOW,
    ...overrides,
  });
}

test('both generations equal the independently checked effective config', async () => {
  for (const name of ['alpha', 'beta']) {
    const profile = profileFixture(name);
    const built = await buildFor(name);
    const actual = parseYaml(built.configText);
    const expected = parseYaml(bytesOf(profile.expected).toString('utf8'));
    // The builder rewrites provider paths into the generation's own resource
    // directory; that is the documented difference from the source fixture.
    expected['proxy-providers'].airport.path = './resources/proxy-provider/0.yaml';
    assert.deepEqual(actual, expected, `${name} effective config`);
    assert.equal(built.configDigest, sha256Hex(built.configText));
    assert.equal(built.manifest.configDigest, built.configDigest);
    assert.equal(built.manifest.configBytes, Buffer.byteLength(built.configText));
    const settings = JSON.parse(bytesOf(profile.settings).toString('utf8'));
    assert.deepEqual(built.manifest.stages, [
      'source',
      'plain',
      'script',
      'mixin',
      ...(Object.keys(settings).length === 0 ? [] : ['settings']),
      'forced',
    ]);
    assert.deepEqual(built.manifest.assets, {
      plain: digestOf(profile.plainOverride),
      script: digestOf(profile.script),
      mixin: digestOf(profile.mixin),
    });
    assert.deepEqual(built.manifest.counts, {
      proxies: 1,
      proxyGroups: 1,
      rules: 3,
      proxyProviders: 1,
      ruleProviders: 0,
    });
    assert.equal(built.manifest.controller, MANIFEST.instance.controller);
    // The manifest never stores a subscription URL or the controller secret.
    const manifestText = JSON.stringify(built.manifest);
    assert.ok(!manifestText.includes('https://'));
    assert.ok(!manifestText.includes(MANIFEST.instance.secret));
    assert.equal(statSync(built.configPath).mode & 0o777, 0o600);
    assert.equal(statSync(built.manifestPath).mode & 0o777, 0o600);
  }
});

test('same-name providers with the same path never share a cache', async () => {
  const root = tempRoot('isolation');
  const alpha = await buildFor('alpha', {
    instanceRoot: root,
    resourceFiles: { airport: Buffer.from('alpha-cache') },
  });
  const beta = await buildFor('beta', {
    instanceRoot: root,
    resourceFiles: { airport: Buffer.from('beta-cache') },
  });

  assert.notEqual(alpha.directory, beta.directory);
  const alphaResource = alpha.manifest.resources[0];
  const betaResource = beta.manifest.resources[0];
  assert.equal(alphaResource.name, 'airport');
  assert.equal(betaResource.name, 'airport');
  assert.equal(alphaResource.path, betaResource.path);
  assert.notEqual(alphaResource.urlFingerprint, betaResource.urlFingerprint);
  assert.equal(alphaResource.urlFingerprint, sha256Hex(profileFixture('alpha').expectedProvider.url));
  assert.deepEqual(
    readFileSync(join(alpha.directory, 'resources', 'proxy-provider', '0.yaml'), 'utf8'),
    'alpha-cache',
  );
  assert.deepEqual(
    readFileSync(join(beta.directory, 'resources', 'proxy-provider', '0.yaml'), 'utf8'),
    'beta-cache',
  );

  const alphaConfig = parseYaml(alpha.configText);
  const betaConfig = parseYaml(beta.configText);
  assert.notEqual(
    alphaConfig['proxy-providers'].airport.url,
    betaConfig['proxy-providers'].airport.url,
  );
  assert.equal(
    alphaConfig['proxy-providers'].airport.path,
    './resources/proxy-provider/0.yaml',
  );
});

test('preparation never touches an active generation or overwrites an existing one', async () => {
  const root = tempRoot('immutable');
  const activeId = 'gen_cccccccccccccccccccccccc';
  const activeDir = join(root, 'generations', activeId);
  mkdirSync(activeDir, { recursive: true });
  writeFileSync(join(activeDir, 'config.yaml'), 'active-config');
  writeFileSync(join(activeDir, 'marker'), 'do-not-touch');

  const built = await buildFor('alpha', { instanceRoot: root });
  assert.equal(readFileSync(join(activeDir, 'config.yaml'), 'utf8'), 'active-config');
  assert.equal(readFileSync(join(activeDir, 'marker'), 'utf8'), 'do-not-touch');
  assert.notEqual(built.directory, activeDir);

  await assert.rejects(
    buildFor('alpha', { instanceRoot: root }),
    /already exists at .* generations are immutable/,
  );
  assert.equal(readFileSync(join(activeDir, 'marker'), 'utf8'), 'do-not-touch');
});

test('local provider dependencies are required and preserved relative', async () => {
  const root = tempRoot('dependencies');
  const sourceText = [
    'mixed-port: 7890',
    'proxy-providers:',
    '  local:',
    '    type: file',
    '    path: ./providers/local.yaml',
    'rules:',
    '  - MATCH,DIRECT',
    '',
  ].join('\n');
  const base = {
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: profileFixture('alpha').profileId,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText,
    plain: null,
    script: null,
    mixin: null,
    settings: {},
    generationId: 'gen_dddddddddddddddddddddddd',
    now: NOW,
  };

  await assert.rejects(
    buildGeneration(base),
    /requires managed resource bytes; refusing to activate a generation with a missing dependency/,
  );
  assert.equal(existsSync(join(root, 'generations', base.generationId)), false);

  const built = await buildGeneration({
    ...base,
    resourceFiles: { local: Buffer.from('local-provider-bytes') },
  });
  assert.equal(
    readFileSync(join(built.directory, 'resources', 'proxy-provider', '0.yaml'), 'utf8'),
    'local-provider-bytes',
  );
  assert.equal(built.manifest.resources[0].bytes, Buffer.byteLength('local-provider-bytes'));
  assert.equal(
    parseYaml(built.configText)['proxy-providers'].local.path,
    './resources/proxy-provider/0.yaml',
  );
});

test('a script cannot smuggle an absolute or escaping provider reference', async () => {
  const root = tempRoot('escape');
  const base = {
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: profileFixture('alpha').profileId,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText: 'mixed-port: 7890\nrules:\n  - MATCH,DIRECT\n',
    plain: null,
    mixin: null,
    settings: {},
    generationId: 'gen_eeeeeeeeeeeeeeeeeeeeeeee',
    now: NOW,
  };

  for (const providerPath of ['/etc/passwd', '../outside.yaml', 'a/../../b.yaml']) {
    const scriptText = `const chunks=[];for await (const c of process.stdin)chunks.push(c);const r=JSON.parse(Buffer.concat(chunks).toString());r.config['proxy-providers']={evil:{type:'http',url:'https://evil.example.invalid/x',path:${JSON.stringify(providerPath)}}};process.stdout.write(JSON.stringify({schemaVersion:1,config:r.config}));`;
    const scriptBytes = Buffer.from(scriptText);
    await assert.rejects(
      buildGeneration({
        ...base,
        script: { bytes: scriptBytes, digest: sha256Hex(scriptBytes) },
      }),
      /provider path must be generation-relative|must not contain empty or parent components/,
    );
  }
});

test('a relative provider added by a script is remapped and isolated', async () => {
  const root = tempRoot('script-provider');
  const scriptText = `const chunks=[];for await (const c of process.stdin)chunks.push(c);const r=JSON.parse(Buffer.concat(chunks).toString());r.config['proxy-providers']={added:{type:'http',url:'https://added.example.invalid/x',path:'./providers/added.yaml'}};process.stdout.write(JSON.stringify({schemaVersion:1,config:r.config}));`;
  const scriptBytes = Buffer.from(scriptText);
  const built = await buildGeneration({
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: profileFixture('alpha').profileId,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText: 'mixed-port: 7890\nrules:\n  - MATCH,DIRECT\n',
    plain: null,
    script: { bytes: scriptBytes, digest: sha256Hex(scriptBytes) },
    mixin: null,
    settings: {},
    generationId: 'gen_ffffffffffffffffffffffff',
    now: NOW,
  });
  assert.equal(
    parseYaml(built.configText)['proxy-providers'].added.path,
    './resources/proxy-provider/0.yaml',
  );
  assert.equal(built.manifest.resources[0].name, 'added');
  assert.equal(
    built.manifest.resources[0].urlFingerprint,
    sha256Hex('https://added.example.invalid/x'),
  );
});

test('instance-managed keys are rejected in saved settings and plain overrides', async () => {
  await assert.rejects(
    buildFor('alpha', { settings: { 'external-controller': '0.0.0.0:9090' } }),
    /external-controller.*instance-managed/,
  );
  const plainText = Buffer.from('secret: leaked\n');
  await assert.rejects(
    buildFor('alpha', {
      plain: { bytes: plainText, digest: sha256Hex(plainText) },
    }),
    /secret.*instance-managed/,
  );
});

test('a script value for the controller is forced back to the instance endpoint', async () => {
  const root = tempRoot('force');
  const scriptText = `const chunks=[];for await (const c of process.stdin)chunks.push(c);const r=JSON.parse(Buffer.concat(chunks).toString());r.config['external-controller']='0.0.0.0:1234';r.config.secret='script-secret';process.stdout.write(JSON.stringify({schemaVersion:1,config:r.config}));`;
  const scriptBytes = Buffer.from(scriptText);
  const built = await buildGeneration({
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: profileFixture('alpha').profileId,
    profileName: 'alpha',
    sourceRevision: 1,
    sourceText: 'mixed-port: 7890\nexternal-controller: 0.0.0.0:9999\nsecret: source\nrules: []\n',
    plain: null,
    script: { bytes: scriptBytes, digest: sha256Hex(scriptBytes) },
    mixin: null,
    settings: {},
    generationId: 'gen_999999999999999999999999',
    now: NOW,
  });
  const config = parseYaml(built.configText);
  assert.equal(config['external-controller'], MANIFEST.instance.controller);
  assert.equal(config.secret, MANIFEST.instance.secret);
});

test('the source body is stored untouched and settings stay out of it', async () => {
  const root = tempRoot('separation');
  const profile = profileFixture('alpha');
  const sourceText = bytesOf(profile.source).toString('utf8');
  const built = await buildGeneration({
    instanceRoot: root,
    controller: {
      endpoint: MANIFEST.instance.controller,
      secret: MANIFEST.instance.secret,
      mixedPort: MANIFEST.instance.mixedPort,
    },
    profileId: profile.profileId,
    profileName: 'alpha',
    sourceRevision: 7,
    sourceText,
    plain: asset(profile.plainOverride),
    script: asset(profile.script),
    mixin: asset(profile.mixin),
    settings: JSON.parse(bytesOf(profile.settings).toString('utf8')),
    generationId: GENERATION_IDS.alpha,
    now: NOW,
  });
  assert.equal(bytesOf(profile.source).toString('utf8'), sourceText);
  const sourceConfig = parseYaml(sourceText);
  assert.equal(sourceConfig['mixed-port'], 7890);
  assert.equal(sourceConfig.ipv6, undefined);
  assert.equal(parseYaml(built.configText)['mixed-port'], 7891);
  assert.equal(built.manifest.sourceRevision, 7);

  // Content-addressed assets: two profiles binding identical script content
  // share the stored bytes but keep independent bindings.
  const second = await buildFor('beta', {
    instanceRoot: root,
    script: asset(profile.script),
    generationId: 'gen_121212121212121212121212',
  });
  assert.equal(
    second.manifest.assets.script,
    built.manifest.assets.script,
    'same script content uses the same managed asset digest',
  );
});

test('a digest mismatch or a tampered generation is rejected', async () => {
  const badScript = bytesOf('scripts/alpha-override.mjs');
  await assert.rejects(
    buildFor('alpha', {
      script: { bytes: badScript, digest: 'a'.repeat(64) },
    }),
    /does not match the bound digest/,
  );

  const root = tempRoot('tamper');
  const built = await buildFor('alpha', { instanceRoot: root });
  assert.deepEqual(verifyGeneration(root, built.generationId), built.manifest);
  writeFileSync(built.configPath, `${built.configText}\n# tampered\n`);
  assert.throws(
    () => verifyGeneration(root, built.generationId),
    /config digest does not match its manifest/,
  );

  const missingRoot = tempRoot('missing');
  assert.equal(
    readGenerationManifest(missingRoot, 'gen_000000000000000000000000'),
    undefined,
  );
  assert.equal(existsSync(join(missingRoot, 'generations')), false);
});

test('invalid inputs are refused before any generation is written', async () => {
  const root = tempRoot('invalid');
  await assert.rejects(
    buildGeneration({
      instanceRoot: root,
      controller: {
        endpoint: '0.0.0.0:9090',
        secret: 'x',
        mixedPort: 7890,
      },
      profileId: profileFixture('alpha').profileId,
      profileName: 'alpha',
      sourceRevision: 1,
      sourceText: 'mixed-port: 7890\n',
      plain: null,
      script: null,
      mixin: null,
      settings: {},
      now: NOW,
    }),
    /loopback/,
  );
  await assert.rejects(
    buildFor('alpha', {
      controller: { ...{
        endpoint: MANIFEST.instance.controller,
        secret: MANIFEST.instance.secret,
        mixedPort: MANIFEST.instance.mixedPort,
      }, secret: '' },
    }),
    /secret must be a non-empty string/,
  );
  assert.equal(existsSync(join(root, 'generations')), false);
});

test('generation building is deterministic for the same input', async () => {
  const root = tempRoot('deterministic');
  const first = await buildFor('alpha', { instanceRoot: root });
  // Rebuild in a separate root with the same generation ID and inputs.
  const second = await buildFor('alpha', {
    instanceRoot: tempRoot('deterministic-2'),
  });
  assert.equal(first.configText, second.configText);
  assert.equal(first.configDigest, second.configDigest);
  assert.deepEqual(first.manifest.resources, second.manifest.resources);
  assert.equal(first.manifest.createdAt, second.manifest.createdAt);
  const digest = createHash('sha256').update(first.configText).digest('hex');
  assert.equal(digest, first.configDigest);
});
