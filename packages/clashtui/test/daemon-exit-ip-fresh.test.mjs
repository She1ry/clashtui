/**
 * Production wiring of the fresh exit check
 * (`optimize-tui-daily-experience`, task 2.3).
 *
 * The rule this file enforces comes from `docs/PITFALLS.md`: an optional
 * dependency that nothing wires fails silently, and the wrapper that re-lists
 * fields drops what it forgets. So the assertions run against
 * `createProductionApplication` — the same assembly the daemon starts — not
 * against the router with a hand-made dependency:
 *
 * - the handshake advertises `exit-ip.fresh.v1` (the client may branch on it);
 * - `?fresh=1` reaches the sources every time, through the explicit proxy;
 * - a normal call reuses the daemon's one service instance (cache semantics);
 * - the answer carries source, target, time and a region tied to that source.
 */

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { DAEMON_CAPABILITIES, ExitIpService } from '../dist/index.js';
// These modules are not part of the package entry point; import them the way the
// other assembly tests do.
import { createProductionApplication } from '../dist/daemon/production.js';
import { createApplicationRouter } from '../dist/daemon/app-router.js';
import { serializeInstance } from '../dist/config/instance.js';
import { serializeStateV2 } from '../dist/config/state-v2.js';

const NOW = '2026-12-01T12:00:00.000Z';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const INSTANCE = {
  schemaVersion: 2,
  instanceId: INSTANCE_ID,
  user: 'fixture',
  backend: 'systemd',
  services: { manager: 'clashtui-manager', core: 'clashtui-core' },
  endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  createdAt: NOW,
};

/** A minimal isolated instance directory the production assembly can read. */
function makeRoot() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-exit-fresh-'));
  mkdirSync(join(root, 'runtime'), { recursive: true, mode: 0o700 });
  mkdirSync(join(root, 'state'), { recursive: true, mode: 0o700 });
  writeFileSync(join(root, 'instance.json'), serializeInstance(INSTANCE));
  // The router refuses to answer application reads without authoritative state;
  // an empty profile map is enough for an exit-IP route.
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

function fakeService() {
  const calls = [];
  const service = new ExitIpService({
    now: () => new Date(NOW),
    sources: [
      { id: 'geo', url: 'https://geo.invalid/json' },
      { id: 'plain', url: 'https://plain.invalid' },
    ],
    request: async (input) => {
      calls.push(input);
      const body = input.url.includes('geo')
        ? '{"ip":"198.51.100.7","country":"美国","city":"洛杉矶"}'
        : '198.51.100.7\n';
      return { statusCode: 200, headers: {}, body: Buffer.from(body) };
    },
  });
  return { service, calls };
}

test('the handshake advertises the fresh exit-check capability', () => {
  assert.ok(
    DAEMON_CAPABILITIES.includes('exit-ip.fresh.v1'),
    'without the capability a client cannot tell a cached answer from a new run',
  );
});

test('the production assembly serves /ip from one shared service', async () => {
  const root = makeRoot();
  const { service, calls } = fakeService();
  const application = createProductionApplication(root, INSTANCE, { exitIp: service });
  try {
    assert.equal(
      application.exitIp,
      service,
      'the daemon must expose the service the router uses, not build another',
    );

    const first = await application.dispatch('GET', '/ip?fresh=1', null);
    assert.equal(calls.length, 2, 'a forced check asks both sources');
    assert.equal(first.ip, '198.51.100.7');
    assert.equal(first.fresh, true);
    assert.equal(first.cached, false);
    assert.equal(first.proxyAddr, 'http://127.0.0.1:7890', 'the explicit proxy is the mixed port');
    assert.equal(first.transport, 'proxy');
    assert.equal(first.provesProxyExit, true);
    assert.deepEqual(
      first.sources.map((entry) => [entry.sourceId, entry.target, entry.checkedAt]),
      [
        ['geo', 'geo.invalid', NOW],
        ['plain', 'plain.invalid', NOW],
      ],
    );
    assert.equal(first.regionStatus, 'reported');
    assert.equal(first.region.sourceId, 'geo');
    assert.equal(first.region.city, '洛杉矶');
    assert.equal(calls.every((call) => call.proxy === 'http://127.0.0.1:7890'), true);

    const forcedAgain = await application.dispatch('GET', '/ip?fresh=1', null);
    assert.equal(calls.length, 4, 'the second forced check is another real run');
    assert.equal(forcedAgain.fresh, true);

    const cached = await application.dispatch('GET', '/ip', null);
    assert.equal(calls.length, 4, 'a normal read is answered from the daemon cache');
    assert.equal(cached.cached, true);
    assert.equal(cached.fresh, false);
    assert.equal(cached.ip, '198.51.100.7');

    // The assembly always supplies the mixed port, so every answer is a proxy
    // measurement. A direct control is not reachable from a configured daemon,
    // which is the safe direction: nothing can pass a direct result off as the
    // proxy exit.
    const withDirectFlag = await application.dispatch('GET', '/ip?direct=1&fresh=1', null);
    assert.equal(withDirectFlag.transport, 'proxy');
    assert.equal(withDirectFlag.provesProxyExit, true);
  } finally {
    application.stop?.();
  }
});

test('without an injected service the assembly still builds one', async () => {
  const root = makeRoot();
  const application = createProductionApplication(root, INSTANCE);
  try {
    assert.equal(
      application.exitIp instanceof ExitIpService,
      true,
      'the router must not be left to construct a throwaway service per request',
    );
  } finally {
    application.stop?.();
  }
});

test('the router resolves a changing proxy target for each request', async () => {
  const root = makeRoot();
  const { service, calls } = fakeService();
  let proxyAddr = 'http://127.0.0.1:7890';
  const application = createApplicationRouter(root, {
    controllerSecret: '',
    proxyAddr: () => proxyAddr,
    exitIp: service,
    now: () => new Date(NOW),
  });
  try {
    const first = await application.dispatch('GET', '/ip?fresh=1', null);
    assert.equal(first.proxyAddr, 'http://127.0.0.1:7890');
    proxyAddr = 'http://127.0.0.1:7891';
    const second = await application.dispatch('GET', '/ip?fresh=1', null);
    assert.equal(second.proxyAddr, 'http://127.0.0.1:7891');
    assert.deepEqual(calls.map((call) => call.proxy), [
      'http://127.0.0.1:7890',
      'http://127.0.0.1:7890',
      'http://127.0.0.1:7891',
      'http://127.0.0.1:7891',
    ]);
  } finally {
    application.stop?.();
  }
});
