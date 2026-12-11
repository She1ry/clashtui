/**
 * Documented v2 CLI workflows against an explicit fake daemon (task 9.5).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  ExitIpService,
  ProfileService,
  createApplicationRouter,
  emptyStateV2,
  readStateV2,
  run,
  serializeInstance,
  serializeStateV2,
  startDaemon,
} from '../dist/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const FIXTURE = join(ROOT, 'tests/fixtures/two-airports');
const NOW = '2026-11-29T12:00:00.000Z';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const CONTROLLER = {
  endpoint: '127.0.0.1:19090',
  secret: 'fixture-controller-secret',
  mixedPort: 7890,
};
const OPS = [
  `op_${'a'.repeat(16)}_${'1'.repeat(24)}`,
  `op_${'a'.repeat(16)}_${'2'.repeat(24)}`,
  `op_${'a'.repeat(16)}_${'3'.repeat(24)}`,
];

function tempDirs(label) {
  return {
    root: mkdtempSync(join(tmpdir(), `clashtui-e2e-${label}-`)),
    runtime: mkdtempSync(join(tmpdir(), `clashtui-e2e-rt-${label}-`)),
  };
}

function seed(root) {
  writeFileSync(
    join(root, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: INSTANCE_ID,
      user: 'tester',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'mihomo-core' },
      endpoints: {
        controller: CONTROLLER.endpoint,
        mixedPort: CONTROLLER.mixedPort,
      },
      createdAt: NOW,
    }),
    { mode: 0o600 },
  );
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2(emptyStateV2(NOW)),
    { mode: 0o600 },
  );
}

function fetchUrlFor() {
  return async (url) => ({
    text: readFileSync(
      join(FIXTURE, 'sources', url.includes('beta') ? 'beta.yaml' : 'alpha.yaml'),
      'utf8',
    ),
    kind: 'url',
    location: url,
    fetchedAt: NOW,
    etag: null,
    lastModified: null,
    statusCode: 200,
    contentType: 'text/yaml',
    quota: null,
  });
}

function capture() {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    io: {
      stdout: (text) => {
        out.stdout += text;
      },
      stderr: (text) => {
        out.stderr += text;
      },
    },
  };
}

test('documented switch, script update, speed and exit commands work end to end', async () => {
  const { root, runtime } = tempDirs('workflows');
  seed(root);
  const fetchUrl = fetchUrlFor();
  const profiles = new ProfileService(root, {
    controller: CONTROLLER,
    fetchUrl,
    now: () => new Date(NOW),
  });
  const first = await profiles.importProfile({
    name: 'alpha',
    source: { kind: 'url', url: 'https://alpha.invalid/sub' },
    expectedRevision: 1,
    operationId: OPS[0],
  });
  const second = await profiles.importProfile({
    name: 'beta',
    source: { kind: 'url', url: 'https://beta.invalid/sub' },
    expectedRevision: 2,
    operationId: OPS[1],
  });
  assert.notEqual(first.profileId, second.profileId);

  const runtimeCalls = { reload: 0 };
  const publishRuntime = {
    check: async () => {},
    reload: async () => {
      runtimeCalls.reload += 1;
    },
    health: async () => ({ apiHealthy: true, switchConfirmed: true }),
    isCoreRunning: async () => true,
  };
  const selectCalls = [];
  const controllerClient = {
    getProxies: async () => ({
      PROXY: { type: 'Selector', all: ['n1', 'n2'], now: 'n1' },
      n1: { type: 'Shadowsocks' },
      n2: { type: 'Shadowsocks' },
    }),
    selectProxy: async (...args) => selectCalls.push(args),
    testProxyDelay: async (name) => (name === 'n1' ? 24 : undefined),
    // Group probes reach provider-backed members, which /proxies/<name> cannot.
    testGroupDelay: async () => ({ n1: 24 }),
  };
  const exitIp = new ExitIpService({
    now: () => new Date(NOW),
    sources: [{ id: 'one', url: 'https://one.invalid' }],
    request: async () => ({
      statusCode: 200,
      headers: {},
      body: Buffer.from('{"ip":"203.0.113.7"}'),
    }),
  });
  const application = createApplicationRouter(root, {
    controllerSecret: CONTROLLER.secret,
    runtime: publishRuntime,
    fetchUrl,
    controllerClient,
    proxyAddr: 'http://127.0.0.1:7890',
    exitIp,
    now: () => new Date(NOW),
  });
  const daemon = await startDaemon({
    instanceRoot: root,
    env: { XDG_RUNTIME_DIR: runtime },
    now: () => new Date(NOW),
    application,
  });
  try {
    const env = { CLASHTUI_INSTANCE: root, XDG_RUNTIME_DIR: runtime };
    const runCommand = async (args) => {
      const captured = capture();
      const code = await run(args, captured.io, { env });
      return { code, ...captured.out };
    };

    const list = await runCommand(['--instance=' + root, 'profile', 'list', '--json']);
    assert.equal(list.code, 0, list.stderr);
    assert.deepEqual(
      JSON.parse(list.stdout).data.map((profile) => profile.name).sort(),
      ['alpha', 'beta'],
    );

    const useAlpha = await runCommand([
      '--instance=' + root,
      'profile',
      'use',
      '--name',
      'alpha',
      '--json',
    ]);
    assert.equal(useAlpha.code, 0, useAlpha.stderr);
    assert.equal(readStateV2(join(root, 'state', 'current.json')).activeProfileId, first.profileId);

    const useBeta = await runCommand([
      '--instance=' + root,
      'profile',
      'use',
      '--name',
      'beta',
      '--json',
    ]);
    assert.equal(useBeta.code, 0, useBeta.stderr);
    const stateAfterSwitch = readStateV2(join(root, 'state', 'current.json'));
    assert.equal(stateAfterSwitch.activeProfileId, second.profileId);
    assert.ok(runtimeCalls.reload >= 2);

    const scriptPath = join(root, 'hook.mjs');
    writeFileSync(
      scriptPath,
      "const c=[];for await(const x of process.stdin)c.push(x);const r=JSON.parse(Buffer.concat(c).toString('utf8'));process.stdout.write(JSON.stringify({schemaVersion:1,config:{...r.config,'log-level':'warning'}}));\n",
    );
    const imported = await runCommand([
      '--instance=' + root,
      'override',
      '--profile',
      second.profileId,
      '--json',
      'import',
      '--kind',
      'script',
      '--file',
      scriptPath,
    ]);
    assert.equal(imported.code, 0, imported.stderr);
    const assetId = JSON.parse(imported.stdout).data.assetId;
    const bound = await runCommand([
      '--instance=' + root,
      'override',
      '--profile',
      second.profileId,
      '--json',
      'use',
      '--asset',
      assetId,
    ]);
    assert.equal(bound.code, 0, bound.stderr);
    const stateAfterScript = readStateV2(join(root, 'state', 'current.json'));
    assert.deepEqual(stateAfterScript.profiles[second.profileId].override, {
      kind: 'script',
      assetId,
    });
    assert.match(
      readFileSync(
        join(
          root,
          'generations',
          stateAfterScript.profiles[second.profileId].saved.generationId,
          'config.yaml',
        ),
        'utf8',
      ),
      /log-level: warning/,
    );

    const speed = await runCommand([
      '--instance=' + root,
      'proxy',
      '--json',
      'test',
      '--group',
      'PROXY',
    ]);
    assert.equal(speed.code, 0, speed.stderr);
    const measurements = JSON.parse(speed.stdout).data.measurements;
    const n1 = measurements.find((entry) => entry.target.name === 'n1');
    const n2 = measurements.find((entry) => entry.target.name === 'n2');
    assert.equal(n1.status, 'ok');
    assert.equal(n1.delayMs, 24);
    assert.equal(n2.status, 'timeout');
    assert.equal(n2.delayMs, null);
    assert.equal(selectCalls.length, 0, 'a speed test never selects a node');

    const ip = await runCommand(['--instance=' + root, 'ip', '--json']);
    assert.equal(ip.code, 0, ip.stderr);
    assert.equal(JSON.parse(ip.stdout).data.ip, '203.0.113.7');
  } finally {
    await daemon.stop();
  }
});

test('CLI-USAGE documents these workflows', () => {
  const docs = readFileSync(join(ROOT, 'docs/CLI-USAGE.md'), 'utf8');
  for (const command of [
    'profile use --name alpha',
    'override --profile <ID> --json import',
    'proxy --json test --group PROXY',
    'ip --json',
    '--no-wait',
  ]) {
    assert.match(docs, new RegExp(command.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
