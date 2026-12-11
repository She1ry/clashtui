/**
 * Latency, explicit selection, exit IP and read-only doctor (tasks 6.1–6.4).
 */

import assert from 'node:assert/strict';
import {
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

import {
  DoctorService,
  ExitIpError,
  ExitIpService,
  LatencyService,
  NodeSelectionError,
  NodeSelectionService,
  collectLatencyTargets,
  readStateV2,
  serializeInstance,
  serializeStateV2,
  writeSourceRevision,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';
const A = 'prof_111111111111111111111111';
const B = 'prof_222222222222222222222222';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const CONTROLLER = {
  endpoint: '127.0.0.1:19090',
  secret: 'fixture-controller-secret',
  mixedPort: 7890,
};

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-diag-${label}-`));
}

function record(profileId, name, overrides = {}) {
  return {
    profileId,
    name,
    source: { kind: 'url', fingerprint: 'b'.repeat(64) },
    sourceRevision: 1,
    override: { kind: 'none', assetId: null },
    settings: {},
    selections: {},
    schedule: {
      enabled: true,
      intervalSeconds: 21_600,
      nextDueAt: '2026-11-29T18:00:00.000Z',
      lastAttemptAt: NOW,
      lastSuccessAt: NOW,
      failureCount: 0,
    },
    metadata: {
      quota: null,
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      lastApplyAt: NOW,
    },
    saved: null,
    apply: { kind: 'saved' },
    ...overrides,
  };
}

function seed(root, { active = A, profiles = { [A]: record(A, 'alpha') } } = {}) {
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: INSTANCE_ID,
      user: 'tester',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'mihomo-core' },
      endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
      createdAt: NOW,
    }),
    { mode: 0o600 },
  );
  for (const [id, profile] of Object.entries(profiles)) {
    writeSourceRevision(root, id, profile.sourceRevision, {
      text: 'proxies: []\n',
      kind: 'url',
      location: `https://example.invalid/${id}`,
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
      quota: null,
    });
  }
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: active,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles,
    }),
    { mode: 0o600 },
  );
}

function op(tag) {
  return `op_${'a'.repeat(16)}_${tag.toString(16).padStart(24, '0')}`;
}

function snapshot(root) {
  const entries = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        entries.push(`dir ${path}`);
        walk(path);
      } else {
        entries.push(`file ${path} ${readFileSync(path, 'utf8')}`);
      }
    }
  };
  walk(root);
  return entries;
}

// ---------------------------------------------------------------- 6.1

test('latency targets keep provider identity and never mix duplicate names', () => {
  const targets = collectLatencyTargets(
    { alpha: {}, beta: {} },
    {
      providers: {
        p2: { proxies: [{ name: 'alpha' }] },
        p1: { proxies: [{ name: 'alpha' }] },
      },
    },
  );
  assert.deepEqual(
    targets.map((target) => [target.key, target.name, target.provider]),
    [
      ['inline/beta', 'beta', null],
      ['p2/alpha', 'alpha', 'p2'],
      ['p1/alpha', 'alpha', 'p1'],
    ].sort((left, right) => left[0].localeCompare(right[0])),
  );
});

test('latency tests are bounded, cancellable and never report timeout as zero', async () => {
  let active = 0;
  let peak = 0;
  const selects = [];
  const client = {
    selectProxy: async (...args) => selects.push(args),
    testProxyDelay: async (name) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (name === 'timeout') return undefined;
        if (name === 'boom') throw new Error('dial failed');
        return name === 'slow' ? 300 : 25;
      } finally {
        active -= 1;
      }
    },
  };
  const service = new LatencyService({
    client,
    now: () => new Date(NOW),
    random: () => '123',
  });
  const testRun = service.start({
    profileId: A,
    generationId: 'gen_0123456789abcdef01234567',
    concurrency: 2,
    targets: [
      { key: 'inline/fast', name: 'fast', provider: null },
      { key: 'p1/timeout', name: 'timeout', provider: 'p1' },
      { key: 'p1/boom', name: 'boom', provider: 'p1' },
      { key: 'p2/timeout', name: 'timeout', provider: 'p2' },
    ],
  });
  const report = await testRun.completion;
  assert.equal(report.id, 'lat_123');
  assert.equal(report.measurements.length, 4);
  assert.ok(peak <= 2, 'concurrency is bounded');
  const byKey = Object.fromEntries(
    report.measurements.map((entry) => [entry.target.key, entry]),
  );
  assert.equal(byKey['inline/fast'].status, 'ok');
  assert.equal(byKey['inline/fast'].delayMs, 25);
  assert.equal(byKey['p1/timeout'].status, 'timeout');
  assert.equal(byKey['p1/timeout'].delayMs, null);
  assert.equal(byKey['p2/timeout'].delayMs, null);
  assert.equal(byKey['p1/boom'].status, 'error');
  assert.equal(selects.length, 0, 'a latency test never selects a node');

  const pending = new LatencyService({
    client: { testProxyDelay: () => new Promise(() => {}) },
    now: () => new Date(NOW),
  }).start({
    profileId: A,
    targets: [{ key: 'inline/never', name: 'never', provider: null }],
    deadlineMs: 30,
  });
  pending.cancel();
  const cancelled = await pending.completion;
  assert.equal(cancelled.complete, false);
  assert.equal(cancelled.measurements[0].status, 'cancelled');
});

// ---------------------------------------------------------------- 6.2

function controllerTable() {
  // Exactly what mihomo answers: the proxy map is nested under `proxies`.
  return {
    proxies: {
      PROXY: { type: 'Selector', all: ['n1', 'n2'], now: 'n1' },
      AUTO: { type: 'URLTest', all: ['n1', 'n2'], now: 'n1' },
      n1: { type: 'Shadowsocks', name: 'n1' },
      n2: { type: 'Shadowsocks', name: 'n2' },
    },
  };
}

test('explicit selection requires a manual group, verifies and persists it', async () => {
  const root = tempRoot('select');
  seed(root);
  let table = controllerTable();
  const calls = [];
  const client = {
    getProxies: async () => table,
    selectProxy: async (group, node) => {
      calls.push([group, node]);
      table = {
        proxies: {
          ...table.proxies,
          [group]: { ...table.proxies[group], now: node },
        },
      };
    },
  };
  const service = new NodeSelectionService(root, {
    client,
    now: () => new Date(NOW),
  });
  const result = await service.select({
    profileId: A,
    group: 'PROXY',
    node: 'n2',
    expectedRevision: 1,
    operationId: op(1),
  });
  assert.equal(result.verified, true);
  assert.deepEqual(calls, [['PROXY', 'n2']]);
  assert.equal(
    readStateV2(join(root, 'state', 'current.json')).profiles[A].selections.PROXY,
    'n2',
  );
  await assert.rejects(
    service.select({
      profileId: A,
      group: 'AUTO',
      node: 'n1',
      expectedRevision: 2,
      operationId: op(2),
    }),
    (error) =>
      error instanceof NodeSelectionError && error.code === 'not_selectable',
  );
  await assert.rejects(
    service.select({
      profileId: A,
      group: 'PROXY',
      node: 'missing',
      expectedRevision: 2,
      operationId: op(2),
    }),
    (error) => error instanceof NodeSelectionError && error.code === 'node_not_found',
  );
  assert.equal(calls.length, 1, 'rejected selections never reach the controller');
});

test('a config switch during selection rejects the late save', async () => {
  const root = tempRoot('select-stale');
  seed(root);
  let table = controllerTable();
  const client = {
    getProxies: async () => table,
    selectProxy: async (group, node) => {
      table = {
        proxies: {
          ...table.proxies,
          [group]: { ...table.proxies[group], now: node },
        },
      };
      // Another writer switches the active generation mid-request.
      const { commitStateChange } = await import('../dist/index.js');
      await commitStateChange({
        instanceRoot: root,
        expectedRevision: 1,
        operationId: op(9),
        change: (state) => ({
          profiles: state.profiles,
          activeGenerationId: 'gen_aaaaaaaaaaaaaaaaaaaaaaaa',
        }),
        now: NOW,
      });
    },
  };
  const service = new NodeSelectionService(root, {
    client,
    now: () => new Date(NOW),
  });
  await assert.rejects(
    service.select({
      profileId: A,
      group: 'PROXY',
      node: 'n2',
      expectedRevision: 1,
      operationId: op(1),
    }),
    (error) =>
      error instanceof NodeSelectionError && error.code === 'selection_stale',
  );
  assert.deepEqual(
    readStateV2(join(root, 'state', 'current.json')).profiles[A].selections,
    {},
    'the late selection is not written to the new config',
  );
});

test('an inactive profile saves its selection without touching the controller', async () => {
  const root = tempRoot('select-inactive');
  seed(root, {
    active: B,
    profiles: { [A]: record(A, 'alpha'), [B]: record(B, 'beta') },
  });
  let calls = 0;
  const service = new NodeSelectionService(root, {
    client: {
      getProxies: async () => {
        calls += 1;
        return controllerTable();
      },
      selectProxy: async () => {
        calls += 1;
      },
    },
    now: () => new Date(NOW),
  });
  const result = await service.select({
    profileId: A,
    group: 'PROXY',
    node: 'n2',
    expectedRevision: 1,
    operationId: op(1),
  });
  assert.equal(result.verified, false);
  assert.equal(calls, 0);
  assert.equal(
    readStateV2(join(root, 'state', 'current.json')).profiles[A].selections.PROXY,
    'n2',
  );
});

// ---------------------------------------------------------------- 6.3

function exitRequest(responses) {
  const calls = [];
  const request = async (input) => {
    calls.push(input);
    const value = responses[input.url] ?? responses.default;
    if (value instanceof Error) throw value;
    return {
      statusCode: value.status ?? 200,
      headers: {},
      body: Buffer.from(value.body),
    };
  };
  return { request, calls };
}

test('exit IP requires agreement, uses the explicit proxy and caches by target', async () => {
  const { request, calls } = exitRequest({
    'https://one.invalid': { body: '{"ip":"203.0.113.7"}' },
    'https://two.invalid': { body: '203.0.113.7\n' },
  });
  const service = new ExitIpService({
    request,
    now: () => new Date(NOW),
    sources: [
      { id: 'one', url: 'https://one.invalid' },
      { id: 'two', url: 'https://two.invalid' },
    ],
  });
  const report = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(report.ip, '203.0.113.7');
  assert.equal(report.family, 4);
  assert.equal(report.consistent, true);
  assert.equal(report.provesProxyExit, true);
  assert.equal(report.transport, 'proxy');
  assert.equal(calls.every((call) => call.proxy === 'http://127.0.0.1:7890'), true);
  const cached = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(cached.cached, true);
  assert.equal(calls.length, 2, 'a cached result performs no requests');
  service.invalidate();
  await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(calls.length, 4);

  const disagreeing = new ExitIpService({
    request: exitRequest({
      'https://one.invalid': { body: '{"ip":"203.0.113.7"}' },
      'https://two.invalid': { body: '{"ip":"198.51.100.9"}' },
    }).request,
    now: () => new Date(NOW),
    sources: [
      { id: 'one', url: 'https://one.invalid' },
      { id: 'two', url: 'https://two.invalid' },
    ],
  });
  const conflict = await disagreeing.check({
    proxyAddr: 'http://127.0.0.1:7890',
  });
  assert.equal(conflict.consistent, false);
  assert.equal(conflict.ip, null);
  assert.equal(conflict.sources.every((entry) => entry.status === 'ok'), true);
});

test('exit failures never fall back to direct or report a fake address', async () => {
  const { request } = exitRequest({
    'https://one.invalid': new Error('proxy connect ECONNREFUSED'),
    'https://two.invalid': { body: '<html>blocked</html>' },
  });
  const service = new ExitIpService({
    request,
    now: () => new Date(NOW),
    sources: [
      { id: 'one', url: 'https://one.invalid' },
      { id: 'two', url: 'https://two.invalid' },
    ],
  });
  const report = await service.check({ proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(report.ip, null);
  assert.equal(report.consistent, null);
  assert.equal(report.sources[0].status, 'request_failed');
  assert.equal(report.sources[1].status, 'invalid_body');
  await assert.rejects(
    service.check({}),
    (error) => error instanceof ExitIpError && error.code === 'proxy_missing',
  );
  const direct = await service.check({ allowDirect: true });
  assert.equal(direct.transport, 'direct');
  assert.equal(direct.provesProxyExit, false);
  assert.equal(direct.ip, null);
});

// ---------------------------------------------------------------- 6.4

test('doctor is read-only, skips the network by default and labels TUN direct checks', async () => {
  const root = tempRoot('doctor');
  seed(root);
  const before = snapshot(root);
  const report = await new DoctorService(root, {
    now: () => new Date(NOW),
    client: { getMode: async () => 'rule' },
  }).run();
  assert.equal(report.readOnly, true);
  assert.equal(report.networkChecked, false);
  const network = report.checks.find((check) => check.id === 'network');
  assert.equal(network.status, 'skipped');
  assert.equal(report.checks.find((check) => check.id === 'controller').status, 'ok');
  assert.equal(report.checks.find((check) => check.id === 'recovery').status, 'ok');
  assert.deepEqual(snapshot(root), before, 'doctor never writes');

  let requests = 0;
  const exitIp = new ExitIpService({
    now: () => new Date(NOW),
    request: async () => {
      requests += 1;
      return {
        statusCode: 200,
        headers: {},
        body: Buffer.from('{"ip":"203.0.113.7"}'),
      };
    },
    sources: [{ id: 'one', url: 'https://one.invalid' }],
  });
  const tun = await new DoctorService(root, {
    now: () => new Date(NOW),
    exitIp,
  }).run({ network: true, allowDirect: true, tunEnabled: true });
  assert.equal(requests, 1);
  const tunCheck = tun.checks.find((check) => check.id === 'network');
  assert.equal(tunCheck.status, 'warn');
  assert.match(tunCheck.summary, /TUN.*not using an explicit proxy/);
  assert.equal(tun.exitIp.transport, 'direct');
  assert.equal(tun.exitIp.provesProxyExit, false);
  assert.deepEqual(snapshot(root), before, 'the network check still writes nothing');
});
