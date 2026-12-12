/**
 * Independent services, background privilege boundary and core maintenance
 * (tasks 7.1–7.4).
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

import {
  BackgroundService,
  CoreMaintenance,
  CoreReleaseError,
  ServiceAdminError,
  extractCoreBinary,
  identifyCore,
  listCoreJournals,
  renderOpenRcService,
  renderSystemdUnit,
  selectCoreAsset,
  sudoersRules,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';
const OP = `op_${'a'.repeat(16)}_${'b'.repeat(24)}`;
const OP2 = `op_${'a'.repeat(16)}_${'c'.repeat(24)}`;

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-core-${label}-`));
}

function request(role, extra = {}) {
  return {
    role,
    serviceName: role === 'manager' ? 'clashtui-manager' : 'mihomo-core',
    user: 'alice',
    instanceRoot: '/srv/clashtui/instance',
    execPath: role === 'manager' ? '/usr/bin/node' : '/srv/clashtui/instance/bin/current/mihomo',
    args:
      role === 'manager'
        ? ['/usr/lib/clashtui/daemon.js', '--instance', '/srv/clashtui/instance']
        : ['-d', '/srv/clashtui/instance/runtime', '-f', '/srv/clashtui/instance/runtime/current'],
    ...extra,
  };
}

// ---------------------------------------------------------------- 7.1

test('systemd manager and core units are independent and fixed to the instance', () => {
  const manager = renderSystemdUnit(request('manager'));
  const core = renderSystemdUnit(request('core'));
  for (const [unit, label] of [
    [manager, 'manager'],
    [core, 'core'],
  ]) {
    assert.match(unit, /^\[Unit\]/);
    assert.match(unit, /^User=alice$/m);
    assert.match(unit, /^WorkingDirectory=\/srv\/clashtui\/instance$/m);
    assert.match(unit, /^WantedBy=multi-user\.target$/m);
    assert.match(unit, /^Type=simple$/m);
    assert.doesNotMatch(unit, /^ExecStart=.*[;&|]/m);
    assert.doesNotMatch(unit, new RegExp(`PartOf=|BindsTo=.*${label === 'manager' ? 'mihomo' : 'manager'}`));
  }
  assert.doesNotMatch(manager, /mihomo-core/);
  assert.doesNotMatch(core, /clashtui-manager/);
  assert.doesNotMatch(manager, /systemctl/);
  assert.match(core, /ExecStart="\/srv\/clashtui\/instance\/bin\/current\/mihomo"/);
  assert.match(manager, /ReadWritePaths=.*\/runtime/);
  assert.doesNotMatch(core, /ReadWritePaths=.*\/core(?:\s|$)/);
  assert.match(manager, /^ProtectHome=read-only$/m);
  assert.match(core, /^ProtectHome=read-only$/m);
  assert.doesNotMatch(manager, /^NoNewPrivileges=/m);
  assert.match(core, /^AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW$/m);
  assert.doesNotMatch(manager, /^AmbientCapabilities=/m);
});

test('systemd manager receives the user runtime directory and can bind its socket', () => {
  const manager = renderSystemdUnit(
    request('manager', { uid: 1000, runtimeDir: '/run/user/1000' }),
  );
  assert.match(manager, /^After=.*user-runtime-dir@1000\.service$/m);
  assert.match(manager, /^Wants=.*user-runtime-dir@1000\.service$/m);
  assert.match(manager, /^Environment=XDG_RUNTIME_DIR=\/run\/user\/1000$/m);
  assert.match(manager, /^ReadWritePaths=.*-\/run\/user\/1000\/clashtui$/m);
});

test('OpenRC units never call systemd and keep independent lifecycles', () => {
  const manager = renderOpenRcService(request('manager'));
  const core = renderOpenRcService(request('core'));
  for (const script of [manager, core]) {
    assert.match(script, /^#!\/sbin\/openrc-run/);
    assert.match(script, /command_user="alice"/);
    assert.match(script, /command_background="yes"/);
    assert.match(script, /depend\(\) \{/);
    assert.doesNotMatch(script, /systemctl|systemd|PartOf|BindsTo/);
    assert.match(script, /pidfile="\/srv\/clashtui\/instance\/run\//);
  }
  assert.doesNotMatch(manager, /mihomo-core/);
  assert.doesNotMatch(core, /clashtui-manager/);
});

// ---------------------------------------------------------------- 7.2

function fakeRunner({ failPermission = false, failOperation = false } = {}) {
  const calls = [];
  return {
    calls,
    runner: async (program, args) => {
      calls.push([program, ...args]);
      if (failPermission) {
        return {
          code: 1,
          stdout: '',
          stderr: 'sudo: a password is required',
          timedOut: false,
        };
      }
      if (failOperation) {
        return { code: 1, stdout: '', stderr: 'unit failed', timedOut: false };
      }
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    },
  };
}

test('background control uses fixed argv and sudo -n only', async () => {
  const { calls, runner } = fakeRunner();
  const service = new BackgroundService({
    backend: 'systemd',
    serviceName: 'mihomo-core',
    isRoot: () => false,
    runner,
  });
  await service.control('restart');
  assert.deepEqual(calls, [['sudo', '-n', 'systemctl', 'restart', 'mihomo-core.service']]);
  const { calls: rootCalls, runner: rootRunner } = fakeRunner();
  await new BackgroundService({
    backend: 'systemd',
    serviceName: 'mihomo-core',
    isRoot: () => true,
    runner: rootRunner,
  }).control('stop');
  assert.deepEqual(rootCalls, [['systemctl', 'stop', 'mihomo-core.service']]);
  const { calls: openrcCalls, runner: openrcRunner } = fakeRunner();
  await new BackgroundService({
    backend: 'openrc',
    serviceName: 'mihomo-core',
    isRoot: () => true,
    runner: openrcRunner,
  }).control('start');
  assert.deepEqual(openrcCalls, [['rc-service', 'mihomo-core', 'start']]);
});

test('missing privileges fail honestly and installation needs an explicit action', async () => {
  const { runner } = fakeRunner({ failPermission: true });
  const service = new BackgroundService({
    backend: 'systemd',
    serviceName: 'mihomo-core',
    isRoot: () => false,
    runner,
  });
  await assert.rejects(
    service.control('start'),
    (error) =>
      error instanceof ServiceAdminError && error.code === 'needs_administration',
  );
  const { calls, runner: okRunner } = fakeRunner();
  const installable = new BackgroundService({
    backend: 'systemd',
    serviceName: 'mihomo-core',
    isRoot: () => true,
    runner: okRunner,
  });
  await assert.rejects(
    installable.install({ allowAdministration: false }),
    (error) =>
      error instanceof ServiceAdminError && error.code === 'needs_administration',
  );
  assert.equal(calls.length, 0, 'no command runs without the explicit action');
  await installable.install({ allowAdministration: true });
  assert.deepEqual(calls, [
    ['systemctl', 'daemon-reload'],
    ['systemctl', 'enable', '--now', 'mihomo-core.service'],
  ]);
  assert.throws(
    () =>
      new BackgroundService({
        backend: 'systemd',
        serviceName: 'mihomo-core; reboot',
        isRoot: () => true,
        runner: okRunner,
      }),
    ServiceAdminError,
  );
  const rules = sudoersRules('systemd', 'mihomo-core');
  assert.equal(rules.length, 4);
  assert.equal(rules.every((rule) => rule.includes('NOPASSWD:')), true);
  assert.equal(rules.some((rule) => rule.includes('*')), false);
  assert.equal(rules[0].endsWith('systemctl start mihomo-core.service'), true);
});

// ---------------------------------------------------------------- 7.3

function release(tag = 'v1.19.0', extra = {}) {
  return {
    tag,
    prerelease: false,
    assets: [
      {
        name: `mihomo-linux-amd64-${tag}.gz`,
        url: `https://github.com/MetaCubeX/mihomo/releases/download/${tag}/amd64.gz`,
      },
      {
        name: `mihomo-linux-arm64-${tag}.gz`,
        url: `https://github.com/MetaCubeX/mihomo/releases/download/${tag}/arm64.gz`,
      },
    ],
    ...extra,
  };
}

function checksumsFor(info) {
  return Object.fromEntries(
    info.assets.map((asset) => [asset.name, 'a'.repeat(64)]),
  );
}

test('asset selection is architecture/channel exact and requires a digest', () => {
  const info = release();
  const selected = selectCoreAsset(info, {
    arch: 'x64',
    channel: 'stable',
    checksums: checksumsFor(info),
  });
  assert.equal(selected.version, '1.19.0');
  assert.equal(selected.arch, 'amd64');
  assert.equal(selected.assetName, 'mihomo-linux-amd64-v1.19.0.gz');

  assert.throws(
    () =>
      selectCoreAsset(
        {
          tag: 'v1.19.0',
          prerelease: false,
          assets: [info.assets[1]],
        },
        { arch: 'x64', channel: 'stable', checksums: checksumsFor(info) },
      ),
    (error) => error instanceof CoreReleaseError && error.code === 'wrong_arch',
  );
  assert.throws(
    () =>
      selectCoreAsset(release('v1.20.0-alpha.1', { prerelease: true }), {
        arch: 'x64',
        channel: 'stable',
        checksums: checksumsFor(info),
      }),
    (error) => error instanceof CoreReleaseError && error.code === 'alpha_not_allowed',
  );
  assert.equal(
    selectCoreAsset(release('v1.20.0-alpha.1', { prerelease: true }), {
      arch: 'x64',
      channel: 'alpha',
      checksums: { 'mihomo-linux-amd64-v1.20.0-alpha.1.gz': 'b'.repeat(64) },
    }).channel,
    'alpha',
  );
  assert.throws(
    () =>
      selectCoreAsset(info, { arch: 'x64', channel: 'stable', checksums: {} }),
    (error) => error instanceof CoreReleaseError && error.code === 'digest_missing',
  );
  assert.throws(
    () =>
      selectCoreAsset(release('nightly'), {
        arch: 'x64',
        channel: 'stable',
        checksums: {},
      }),
    (error) => error instanceof CoreReleaseError && error.code === 'invalid_version',
  );
  assert.throws(
    () => selectCoreAsset(info, { arch: 'riscv64', channel: 'stable', checksums: {} }),
    (error) => error instanceof CoreReleaseError && error.code === 'unsupported_arch',
  );
});

test('download verification enforces digest and both size bounds', () => {
  const binary = Buffer.from('#!/bin/sh\necho fake-core\n');
  const gz = gzipSync(binary);
  const digest = createHash('sha256').update(gz).digest('hex');
  const extracted = extractCoreBinary({ bytes: gz, expectedSha256: digest });
  assert.deepEqual(extracted, binary);
  assert.throws(
    () => extractCoreBinary({ bytes: gz, expectedSha256: 'f'.repeat(64) }),
    (error) => error instanceof CoreReleaseError && error.code === 'digest_mismatch',
  );
  assert.throws(
    () =>
      extractCoreBinary({
        bytes: gz,
        expectedSha256: digest,
        maxCompressedBytes: 2,
      }),
    (error) => error instanceof CoreReleaseError && error.code === 'archive_too_large',
  );
  const garbage = Buffer.from('not a gzip');
  assert.throws(
    () =>
      extractCoreBinary({
        bytes: garbage,
        expectedSha256: createHash('sha256').update(garbage).digest('hex'),
      }),
    (error) => error instanceof CoreReleaseError && error.code === 'invalid_archive',
  );
});

test('binary identity compares the real version and alpha state', async () => {
  const runner = (stdout) => async () => ({ exitCode: 0, stdout, stderr: '' });
  const identity = await identifyCore({
    runner: runner('Mihomo Meta v1.19.0 linux amd64 with go1.24\n'),
    binaryPath: '/tmp/core',
    expectedVersion: '1.19.0',
  });
  assert.equal(identity.version, '1.19.0');
  assert.equal(identity.alpha, false);
  await assert.rejects(
    identifyCore({
      runner: runner('Mihomo Meta v1.18.0 linux amd64\n'),
      binaryPath: '/tmp/core',
      expectedVersion: '1.19.0',
    }),
    (error) => error instanceof CoreReleaseError && error.code === 'identity_mismatch',
  );
  await assert.rejects(
    identifyCore({
      runner: async () => ({ exitCode: 1, stdout: '', stderr: 'not executable' }),
      binaryPath: '/tmp/core',
      expectedVersion: '1.19.0',
    }),
    CoreReleaseError,
  );
});

// ---------------------------------------------------------------- 7.4

function coreHarness(root) {
  const binary = Buffer.from('#!/bin/sh\necho fake-core\n');
  const gz = gzipSync(binary);
  const digest = createHash('sha256').update(gz).digest('hex');
  const info = release('v1.19.0');
  const health = { value: true, restarts: 0 };
  const service = {
    restart: async () => {
      health.restarts += 1;
    },
    health: async () => health.value,
  };
  const maintenance = new CoreMaintenance(root, {
    now: () => new Date(NOW),
    runner: async (program) => ({
      exitCode: 0,
      stdout: program.includes('1.20.0')
        ? 'Mihomo Meta v1.20.0\n'
        : 'Mihomo Meta v1.19.0\n',
      stderr: '',
    }),
    precheck: () => {},
  });
  return {
    binary,
    gz,
    digest,
    info,
    service,
    health,
    maintenance,
    checksums: {
      'mihomo-linux-amd64-v1.19.0.gz': digest,
      'mihomo-linux-arm64-v1.19.0.gz': 'c'.repeat(64),
    },
  };
}

test('a verified install switches bin/current, records state and clears its journal', async () => {
  const root = tempRoot('install');
  const harness = coreHarness(root);
  const result = await harness.maintenance.install({
    release: harness.info,
    channel: 'stable',
    checksums: harness.checksums,
    arch: 'x64',
    download: async () => harness.gz,
    service: harness.service,
    operationId: OP,
  });
  assert.equal(result.outcome, 'installed');
  assert.equal(result.version, '1.19.0');
  assert.equal(harness.health.restarts, 1);
  assert.equal(
    readlinkSync(join(root, 'bin', 'current')),
    join(root, 'bin', 'versions', '1.19.0'),
    'bin/current must point to the version directory used by services',
  );
  assert.equal(existsSync(join(root, 'bin', 'current', 'mihomo')), true);
  const state = JSON.parse(readFileSync(join(root, 'bin', 'state.json'), 'utf8'));
  assert.equal(state.version, '1.19.0');
  assert.equal(state.sha256, harness.digest);
  assert.deepEqual(listCoreJournals(root), []);
  assert.equal(
    readFileSync(join(root, 'bin', 'versions', '1.19.0', 'mihomo')).equals(harness.binary),
    true,
  );
});

test('a first-run install with no core unit yet verifies and switches without restarting anything', async () => {
  const root = tempRoot('deferred');
  const harness = coreHarness(root);
  const result = await harness.maintenance.install({
    release: harness.info,
    channel: 'stable',
    checksums: harness.checksums,
    arch: 'x64',
    download: async () => harness.gz,
    // Guided setup registers the core unit afterwards, so there is nothing to
    // restart here and no health to claim.
    service: null,
    operationId: OP,
  });

  assert.equal(result.outcome, 'installed');
  assert.equal(result.version, '1.19.0');
  assert.equal(harness.health.restarts, 0, 'an install with no service control restarted something');
  assert.equal(
    readlinkSync(join(root, 'bin', 'current')),
    join(root, 'bin', 'versions', '1.19.0'),
    'first-run install must publish the directory expected by service run',
  );
  assert.equal(existsSync(join(root, 'bin', 'current', 'mihomo')), true);
  assert.deepEqual(listCoreJournals(root), []);
});

test('invalid digests, identities and prechecks never replace the current core', async () => {
  const root = tempRoot('reject');
  const harness = coreHarness(root);
  const badDigest = await harness.maintenance.install({
    release: harness.info,
    channel: 'stable',
    checksums: { 'mihomo-linux-amd64-v1.19.0.gz': 'f'.repeat(64) },
    arch: 'x64',
    download: async () => harness.gz,
    service: harness.service,
    operationId: OP,
  });
  assert.equal(badDigest.outcome, 'failed_unchanged');
  assert.equal(badDigest.failure.code, 'digest_mismatch');
  assert.equal(existsSync(join(root, 'bin', 'current')), false);
  assert.equal(existsSync(join(root, 'bin', 'state.json')), false);
  assert.equal(harness.health.restarts, 0);

  const failing = new CoreMaintenance(root, {
    now: () => new Date(NOW),
    runner: async () => ({ exitCode: 0, stdout: 'Mihomo Meta v1.18.0\n', stderr: '' }),
  });
  const badIdentity = await failing.install({
    release: harness.info,
    channel: 'stable',
    checksums: harness.checksums,
    arch: 'x64',
    download: async () => harness.gz,
    service: harness.service,
    operationId: OP,
  });
  assert.equal(badIdentity.outcome, 'failed_unchanged');
  assert.equal(badIdentity.failure.code, 'identity_mismatch');
  assert.equal(existsSync(join(root, 'bin', 'versions', '1.19.0')), false);

  const badPrecheck = new CoreMaintenance(root, {
    now: () => new Date(NOW),
    runner: async () => ({ exitCode: 0, stdout: 'Mihomo Meta v1.19.0\n', stderr: '' }),
    precheck: () => {
      throw new Error('candidate config rejected');
    },
  });
  const rejected = await badPrecheck.install({
    release: harness.info,
    channel: 'stable',
    checksums: harness.checksums,
    arch: 'x64',
    download: async () => harness.gz,
    service: harness.service,
    operationId: OP,
  });
  assert.equal(rejected.outcome, 'failed_unchanged');
  assert.equal(existsSync(join(root, 'bin', 'current')), false);
});

test('a failed start restores the old bin/config pair; an uncertain restore keeps the journal', async () => {
  const root = tempRoot('restore');
  const harness = coreHarness(root);
  await harness.maintenance.install({
    release: harness.info,
    channel: 'stable',
    checksums: harness.checksums,
    arch: 'x64',
    download: async () => harness.gz,
    service: harness.service,
    operationId: OP,
  });
  const previousLink = readlinkSync(join(root, 'bin', 'current'));
  mkdirSync(join(root, 'runtime'), { recursive: true });
  symlinkSync('old-config.yaml', join(root, 'runtime', 'current'));
  let restarts = 0;
  const failing = {
    restart: async () => {
      restarts += 1;
      if (restarts === 1) {
        // The failed start must not leave a config pointer from the new pair.
        const temporary = join(root, 'runtime', 'current.tmp');
        symlinkSync('new-config.yaml', temporary);
        renameSync(temporary, join(root, 'runtime', 'current'));
      }
    },
    health: async () => restarts > 1,
  };
  const info2 = release('v1.20.0');
  const gz2 = gzipSync(Buffer.from('#!/bin/sh\necho v2\n'));
  const digest2 = createHash('sha256').update(gz2).digest('hex');
  const switched = await harness.maintenance.install({
    release: info2,
    channel: 'stable',
    checksums: { 'mihomo-linux-amd64-v1.20.0.gz': digest2 },
    arch: 'x64',
    download: async () => gz2,
    service: failing,
    operationId: OP2,
  });
  assert.equal(switched.outcome, 'failed_restored');
  assert.equal(readlinkSync(join(root, 'bin', 'current')), previousLink);
  assert.equal(
    readlinkSync(join(root, 'runtime', 'current')),
    'old-config.yaml',
    'the journal restores the previous config pointer too',
  );
  assert.deepEqual(listCoreJournals(root), []);
  assert.equal(
    JSON.parse(readFileSync(join(root, 'bin', 'state.json'), 'utf8')).version,
    '1.19.0',
  );

  const uncertain = await harness.maintenance.install({
    release: info2,
    channel: 'stable',
    checksums: { 'mihomo-linux-amd64-v1.20.0.gz': digest2 },
    arch: 'x64',
    download: async () => gz2,
    service: { restart: async () => {}, health: async () => false },
    operationId: `op_${'d'.repeat(16)}_${'e'.repeat(24)}`,
  });
  assert.equal(uncertain.outcome, 'failed_recovery_required');
  const journals = listCoreJournals(root);
  assert.equal(journals.length, 1);
  const recovered = await harness.maintenance.recoverOnStartup({
    service: { restart: async () => {}, health: async () => true },
  });
  assert.equal(recovered[0].outcome, 'failed_restored');
  assert.equal(readlinkSync(join(root, 'bin', 'current')), previousLink);
  assert.deepEqual(listCoreJournals(root), []);
});

test('rollback returns to the recorded previous version', async () => {
  const root = tempRoot('rollback');
  const harness = coreHarness(root);
  await harness.maintenance.install({
    release: harness.info,
    channel: 'stable',
    checksums: harness.checksums,
    arch: 'x64',
    download: async () => harness.gz,
    service: harness.service,
    operationId: OP,
  });
  const info2 = release('v1.20.0');
  const gz2 = gzipSync(Buffer.from('#!/bin/sh\necho v2\n'));
  const digest2 = createHash('sha256').update(gz2).digest('hex');
  await harness.maintenance.install({
    release: info2,
    channel: 'stable',
    checksums: { 'mihomo-linux-amd64-v1.20.0.gz': digest2 },
    arch: 'x64',
    download: async () => gz2,
    service: harness.service,
    operationId: OP2,
  });
  const rolled = await harness.maintenance.rollback({
    operationId: `op_${'f'.repeat(16)}_${'a'.repeat(24)}`,
    service: harness.service,
  });
  assert.equal(rolled.outcome, 'rolled_back');
  assert.equal(rolled.version, '1.19.0');
  assert.equal(
    readlinkSync(join(root, 'bin', 'current')),
    join(root, 'bin', 'versions', '1.19.0'),
    'rollback must restore a version directory that services can execute',
  );
  assert.equal(existsSync(join(root, 'bin', 'current', 'mihomo')), true);
  const state = JSON.parse(readFileSync(join(root, 'bin', 'state.json'), 'utf8'));
  assert.equal(state.version, '1.19.0');
  assert.equal(state.previousVersion, '1.20.0');
  assert.equal(readFileSync(join(root, 'bin', 'versions', '1.19.0', 'mihomo')).equals(harness.binary), true);
  assert.equal(harness.health.restarts > 0, true);
});

void mkdirSync;
void writeFileSync;
