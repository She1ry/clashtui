import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ProfileService,
  UserConfigNetworkPreflightError,
  applyUserConfigToInstance,
  emptyStateV2,
  loadPreparedGeneration,
  parseUserConfig,
  readStateV2,
  serializeStateV2,
} from '../dist/index.js';

const PROFILE_ID = 'prof_0123456789abcdef01234567';
const NOW = '2026-12-11T12:00:00.000Z';
const URL = 'https://profile.invalid/sub';
const SOURCE = [
  'mixed-port: 7890',
  'mode: rule',
  'proxies: []',
  'proxy-groups: []',
  'rules: []',
  '',
].join('\n');
const CONTROLLER = { endpoint: '127.0.0.1:19090', secret: 'fixture-secret', mixedPort: 7890 };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-network-preflight-'));
  mkdirSync(join(root, 'state'), { mode: 0o700 });
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(emptyStateV2(NOW)), { mode: 0o600 });
  const userConfigDir = join(root, 'config', 'clashtui');
  mkdirSync(userConfigDir, { recursive: true, mode: 0o700 });
  const userConfigPath = join(userConfigDir, 'clashtui.yaml');
  return { root, userConfigPath, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function operationId(n) {
  return `op_${'a'.repeat(16)}_${n.toString(16).padStart(24, '0')}`;
}

function runtime() {
  return {
    checks: 0,
    reloads: 0,
    check: async () => {},
    reload: async () => {},
    health: async () => ({ apiHealthy: true, switchConfirmed: true }),
    isCoreRunning: async () => false,
  };
}

async function seedActiveProfile(root) {
  const service = new ProfileService(root, {
    controller: CONTROLLER,
    userConfigPath: join(root, 'config', 'clashtui.yaml'),
    now: () => new Date(NOW),
    fetchUrl: async () => ({
      text: SOURCE,
      kind: 'url',
      location: URL,
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
      quota: null,
    }),
  });
  const imported = await service.importProfile({
    name: 'primary',
    source: { kind: 'url', url: URL },
    expectedRevision: 1,
    operationId: operationId(1),
    profileId: PROFILE_ID,
  });
  const rt = runtime();
  const switched = await service.switchToSaved({
    profileId: PROFILE_ID,
    expectedRevision: imported.state.revision,
    operationId: operationId(2),
    runtime: rt,
    mode: 'manual',
    requiresRestart: false,
    expectedPointer: null,
  });
  return { state: switched.state, pointer: readlinkSync(join(root, 'runtime', 'current')) };
}

function desiredConfig() {
  return parseUserConfig({
    schemaVersion: 1,
    activeProfileId: PROFILE_ID,
    network: {
      ports: { mixed: 7890, http: null, socks: null, redir: null, tproxy: null },
      tun: { enabled: true },
    },
    profiles: [{
      profileId: PROFILE_ID,
      name: 'primary',
      source: { kind: 'url', url: URL },
      schedule: { enabled: false, intervalSeconds: null },
      settings: {},
      selections: {},
    }],
    ui: { language: 'zh' },
  });
}

test('missing TUN capability fails before changing state or the active runtime pointer', async () => {
  const f = fixture();
  try {
    const initial = await seedActiveProfile(f.root);
    const statePath = join(f.root, 'state', 'current.json');
    const stateBytes = readFileSync(statePath);
    const capabilityFailure = {
      platformSupported: true,
      deviceReady: false,
      networkAdmin: false,
      available: false,
      reasons: ['/dev/net/tun is missing', 'the process lacks CAP_NET_ADMIN in this environment'],
    };

    await assert.rejects(
      applyUserConfigToInstance(desiredConfig(), {
        instanceRoot: f.root,
        userConfigPath: f.userConfigPath,
        controller: CONTROLLER,
        runtime: runtime(),
        coreState: () => 'stopped',
        portProbe: async () => 'free',
        tunCapabilities: () => capabilityFailure,
      }),
      (error) => error instanceof UserConfigNetworkPreflightError &&
        error.code === 'tun_unavailable' && /CAP_NET_ADMIN/.test(error.message),
    );

    assert.equal(readFileSync(statePath).equals(stateBytes), true);
    assert.equal(readlinkSync(join(f.root, 'runtime', 'current')), initial.pointer);
    assert.equal(readStateV2(statePath).activeGenerationId, initial.state.activeGenerationId);
  } finally {
    f.cleanup();
  }
});

test('an occupied replacement port blocks YAML application before changing state', async () => {
  const f = fixture();
  try {
    const initial = await seedActiveProfile(f.root);
    const statePath = join(f.root, 'state', 'current.json');
    const stateBytes = readFileSync(statePath);
    const config = desiredConfig();
    config.network.tun.enabled = false;
    config.network.ports.mixed = 7891;

    await assert.rejects(
      applyUserConfigToInstance(config, {
        instanceRoot: f.root,
        userConfigPath: f.userConfigPath,
        controller: CONTROLLER,
        runtime: runtime(),
        coreState: () => 'running',
        portProbe: async () => 'occupied',
      }),
      (error) => error instanceof UserConfigNetworkPreflightError &&
        error.code === 'port_occupied' && /No process was stopped/.test(error.message),
    );

    assert.equal(readFileSync(statePath).equals(stateBytes), true);
    assert.equal(readlinkSync(join(f.root, 'runtime', 'current')), initial.pointer);
  } finally {
    f.cleanup();
  }
});

test('valid TUN capability saves a checked candidate as pending restart without replacing the live pointer', async () => {
  const f = fixture();
  try {
    const initial = await seedActiveProfile(f.root);
    let checks = 0;
    const rt = {
      check: async () => { checks += 1; },
      reload: async () => {},
      health: async () => ({ apiHealthy: true, switchConfirmed: true }),
      isCoreRunning: async () => true,
    };
    const before = readFileSync(join(f.root, 'state', 'current.json'));

    await applyUserConfigToInstance(desiredConfig(), {
      instanceRoot: f.root,
      userConfigPath: f.userConfigPath,
      controller: CONTROLLER,
      runtime: rt,
      coreState: () => 'running',
      portProbe: async () => 'free',
      tunCapabilities: () => ({
        platformSupported: true,
        deviceReady: true,
        networkAdmin: true,
        available: true,
        reasons: [],
      }),
      validate: async () => { checks += 1; },
    });

    const after = readStateV2(join(f.root, 'state', 'current.json'));
    assert.equal(after.profiles[PROFILE_ID].apply.kind, 'pending_restart');
    assert.notEqual(after.profiles[PROFILE_ID].saved.generationId, initial.state.activeGenerationId);
    assert.equal(after.activeGenerationId, initial.state.activeGenerationId);
    assert.equal(readlinkSync(join(f.root, 'runtime', 'current')), initial.pointer);
    const candidate = loadPreparedGeneration(f.root, after.profiles[PROFILE_ID].saved.generationId).candidate;
    assert.equal(candidate['mixed-port'], 7890);
    assert.equal(candidate.tun.enable, true);
    assert.equal(checks, 1, 'the candidate was validated before it was recorded');
    assert.ok(!readFileSync(join(f.root, 'state', 'current.json')).equals(before));
  } finally {
    f.cleanup();
  }
});
