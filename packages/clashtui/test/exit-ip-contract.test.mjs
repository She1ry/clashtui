/**
 * Exit-check contract at the IPC and service boundary
 * (`optimize-tui-daily-experience`, task 2.4).
 *
 * Four failure shapes have to stay distinguishable, because the UI tells the
 * user a different story for each:
 *
 * 1. an old daemon that cannot force a fresh check — the client must not ask
 *    for one and must not call a cached answer fresh;
 * 2. an unreachable proxy — every source fails, and nothing falls back to a
 *    direct measurement;
 * 3. sources that disagree — each address is kept, and no single region is
 *    invented for "the" exit;
 * 4. a diagnostic or status read with no explicit network opt-in — provably
 *    silent, with a service that would have counted a call.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  EXIT_FRESH_CAPABILITY,
  ExitIpService,
  DoctorService,
  exitCheckPath,
  exitFreshSupport,
  serializeInstance,
  serializeStateV2,
} from '../dist/index.js';
import { createProductionApplication } from '../dist/daemon/production.js';

const NOW = '2026-12-01T12:00:00.000Z';
const INSTANCE = {
  schemaVersion: 2,
  instanceId: 'inst_0123456789abcdef01234567',
  user: 'fixture',
  backend: 'systemd',
  services: { manager: 'clashtui-manager', core: 'clashtui-core' },
  endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  createdAt: NOW,
};

function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-exit-contract-'));
  mkdirSync(join(root, 'runtime'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'state'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'instance.json'), serializeInstance(INSTANCE));
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: null,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: {},
    }),
    { mode: 0o600 },
  );
  return root;
}

function serviceWith(responses) {
  const calls = [];
  const service = new ExitIpService({
    now: () => new Date(NOW),
    sources: [
      { id: 'one', url: 'https://one.invalid' },
      { id: 'two', url: 'https://two.invalid' },
    ],
    request: async (input) => {
      calls.push(input);
      const value = responses[input.url];
      if (value instanceof Error) throw value;
      return { statusCode: 200, headers: {}, body: Buffer.from(value.body) };
    },
  });
  return { service, calls };
}

test('an old daemon is unsupported, and the client does not ask for a fresh run', () => {
  const old = ['profiles.v1', 'schedule.v1', 'operations.v1', 'observe.v1'];
  assert.equal(exitFreshSupport(old), 'unsupported');
  assert.equal(exitFreshSupport(undefined), 'unsupported');
  assert.equal(exitFreshSupport([]), 'unsupported');
  assert.equal(exitCheckPath('unsupported'), '/v1/app/ip');

  const current = [...old, EXIT_FRESH_CAPABILITY];
  assert.equal(exitFreshSupport(current), 'fresh');
  assert.equal(exitCheckPath('fresh'), '/v1/app/ip?fresh=1');
});

test('an unreachable proxy fails every source and never falls back to direct', async () => {
  const root = makeRoot();
  const { service, calls } = serviceWith({
    'https://one.invalid': new Error('proxy connect ECONNREFUSED 127.0.0.1:7890'),
    'https://two.invalid': new Error('proxy connect ECONNREFUSED 127.0.0.1:7890'),
  });
  const application = createProductionApplication(root, INSTANCE, { exitIp: service });
  try {
    const report = await application.dispatch('GET', '/ip?fresh=1', null);
    assert.equal(report.fresh, true);
    assert.equal(report.cached, false);
    assert.equal(report.ip, null);
    assert.equal(report.region, null);
    assert.equal(report.regionStatus, 'source_failed');
    assert.equal(report.provesProxyExit, true);
    assert.equal(
      report.sources.every((entry) => entry.status === 'request_failed'),
      true,
    );
    assert.equal(
      calls.every((call) => call.proxy === 'http://127.0.0.1:7890'),
      true,
      'a failed proxy check must not retry direct',
    );
    assert.equal(
      calls.some((call) => call.proxy === undefined),
      false,
      'no request may leave without the explicit proxy',
    );

    // The failure is now what the cache holds; a plain read must not resurrect
    // an older success or claim freshness.
    const plain = await application.dispatch('GET', '/ip', null);
    assert.equal(plain.cached, true);
    assert.equal(plain.fresh, false);
    assert.equal(plain.ip, null);
  } finally {
    application.stop?.();
  }
});

test('disagreeing sources keep both addresses and invent no single region', async () => {
  const root = makeRoot();
  const { service } = serviceWith({
    'https://one.invalid': { body: '{"ip":"198.51.100.7","country":"美国","city":"洛杉矶"}' },
    'https://two.invalid': { body: '{"ip":"203.0.113.9","country":"日本","city":"东京"}' },
  });
  const application = createProductionApplication(root, INSTANCE, { exitIp: service });
  try {
    const report = await application.dispatch('GET', '/ip?fresh=1', null);
    assert.equal(report.consistent, false);
    assert.equal(report.ip, null);
    assert.equal(report.region, null);
    assert.equal(report.regionStatus, 'disagreeing');
    assert.deepEqual(
      report.sources.map((entry) => [entry.ip, entry.region?.city ?? null]),
      [
        ['198.51.100.7', '洛杉矶'],
        ['203.0.113.9', '东京'],
      ],
      'each source keeps its own address and its own place',
    );
  } finally {
    application.stop?.();
  }
});

test('a default doctor run and a status read never touch the exit sources', async () => {
  const root = makeRoot();
  const { service, calls } = serviceWith({
    'https://one.invalid': { body: '{"ip":"198.51.100.7"}' },
    'https://two.invalid': { body: '198.51.100.7' },
  });

  // The service is wired and would count a call; nothing may ask it.
  const doctor = await new DoctorService(root, {
    now: () => new Date(NOW),
    exitIp: service,
  }).run();
  assert.equal(doctor.networkChecked, false);
  assert.equal(doctor.exitIp, null);
  assert.equal(calls.length, 0, 'a default diagnostic must not contact the public network');

  const application = createProductionApplication(root, INSTANCE, { exitIp: service });
  try {
    // A state-only read: `/runtime` would ask the controller, and a test must
    // not touch whatever happens to listen on that port.
    const profiles = await application.dispatch('GET', '/profiles', null);
    assert.notEqual(profiles, null, 'a state read answers without asking the controller');
    assert.equal(calls.length, 0, 'a normal status read must not probe the exit');
  } finally {
    application.stop?.();
  }

  // Only an explicit network diagnostic, with its proxy, is allowed to ask.
  const network = await new DoctorService(root, {
    now: () => new Date(NOW),
    exitIp: service,
  }).run({ network: true, proxyAddr: 'http://127.0.0.1:7890' });
  assert.equal(network.networkChecked, true);
  assert.equal(calls.length, 2);
  assert.equal(calls.every((call) => call.proxy === 'http://127.0.0.1:7890'), true);
});
