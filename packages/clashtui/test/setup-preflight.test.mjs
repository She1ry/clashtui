/**
 * Host preflight is read-only by contract (spec: guided-installation
 * "Unsupported hosts fail before mutation").
 *
 * Two kinds of evidence matter here: the classification itself, and the
 * absence of side effects. The "never mutates" cases therefore use the real
 * filesystem against a throwaway directory and assert the directory is still
 * empty afterwards, and they record every argv the detector tried to run.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  defaultInstancesDir,
  findLegacyArtifacts,
  legacyConfigRoot,
  describeMissing,
  detectHost,
  inspectTunCapabilities,
  normalizeArch,
  parseOsRelease,
  probePort,
  readOwnership,
} from '../dist/index.js';

const UBUNTU = [
  'NAME="Ubuntu"',
  'VERSION="24.04.1 LTS (Noble Numbat)"',
  'ID=ubuntu',
  'ID_LIKE=debian',
  'PRETTY_NAME="Ubuntu 24.04.1 LTS"',
  'VERSION_ID="24.04"',
].join('\n');

const GOOD = {
  platform: 'linux',
  arch: 'x64',
  nodeVersion: '22.11.0',
  osReleaseText: UBUNTU,
  systemd: true,
  openrc: false,
  npm: '10.9.0',
};

/** Detector wired to injected facts, recording every command it asks for. */
async function hostFrom(facts, extra = {}) {
  const commands = [];
  const report = await detectHost({
    platform: facts.platform ?? 'linux',
    arch: facts.arch ?? 'x64',
    nodeVersion: facts.nodeVersion ?? '22.11.0',
    env: facts.env ?? {},
    read: (path) => {
      if (path === '/etc/os-release') return facts.osReleaseText ?? '';
      throw new Error(`preflight read an unexpected file: ${path}`);
    },
    exists: (path) => {
      if (path === '/run/systemd/system') return facts.systemd;
      if (path === '/run/openrc/softlevel') return facts.openrc === true;
      return false;
    },
    run: async (argv) => {
      commands.push(argv.join(' '));
      if (argv[0] !== 'npm') return { code: 1, stdout: '' };
      // `npm: null` means npm is not runnable at all, not an empty version.
      if (facts.npm === null) return { code: 127, stdout: '' };
      return { code: 0, stdout: `${facts.npm}\n` };
    },
    ...extra,
  });
  return { report, commands };
}

test('a supported host reports no missing requirement', async () => {
  const { report, commands } = await hostFrom(GOOD);
  assert.equal(report.supported, true, describeMissing(report).join('; '));
  assert.deepEqual(report.missing, []);
  assert.equal(report.os.id, 'ubuntu');
  assert.equal(report.arch, 'amd64');
  assert.equal(report.nodeMajor, 22);
  assert.equal(report.npmVersion, '10.9.0');
  assert.equal(report.serviceManager, 'systemd');
  // Detection may ask for versions, never for a service action.
  assert.deepEqual(commands, ['npm --version']);
});

test('every unmet requirement is reported, not just the first', async () => {
  const { report } = await hostFrom({
    ...GOOD,
    platform: 'win32',
    osReleaseText: 'ID=fedora\nPRETTY_NAME="Fedora Linux 41 (Workstation Edition)"\n',
    arch: 'ppc64',
    nodeVersion: '20.18.0',
    systemd: false,
    npm: null,
  });
  assert.equal(report.supported, false);
  assert.deepEqual(report.missing, ['linux', 'architecture', 'node', 'npm']);
  const lines = describeMissing(report);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /expected Linux, found 'win32'/);
  assert.match(lines[1], /found 'ppc64'/);
  assert.match(lines[2], /expected 22 or newer, found 20\.18\.0/);
  assert.match(lines[3], /not runnable/);
});

test('an unreadable os-release does not invent a distro requirement', async () => {
  const { report } = await hostFrom(GOOD, {
    read: () => {
      throw new Error('EACCES');
    },
  });
  assert.equal(report.supported, true);
  assert.deepEqual(report.missing, []);
  assert.equal(report.os.id, '');
});

test('an unlisted Linux distro is accepted when runtime and architecture are supported', async () => {
  const { report } = await hostFrom({
    ...GOOD,
    osReleaseText: 'ID=fedora\nPRETTY_NAME="Fedora Linux 41"\n',
    systemd: false,
    openrc: false,
  });
  assert.equal(report.supported, true);
  assert.deepEqual(report.missing, []);
  assert.equal(report.serviceManager, 'external');
});

test('systemd and OpenRC are reported as independent service capabilities', async () => {
  const systemd = (await hostFrom({ ...GOOD, systemd: true, openrc: false })).report;
  const openrc = (await hostFrom({ ...GOOD, systemd: false, openrc: true })).report;
  const neither = (await hostFrom({ ...GOOD, systemd: false, openrc: false })).report;

  assert.deepEqual([systemd.systemd, systemd.openrc, systemd.serviceManager], [true, false, 'systemd']);
  assert.deepEqual([openrc.systemd, openrc.openrc, openrc.serviceManager], [false, true, 'openrc']);
  assert.deepEqual([neither.systemd, neither.openrc, neither.serviceManager], [false, false, 'external']);
  assert.equal(openrc.supported, true, 'OpenRC availability satisfies the native service capability');
  assert.equal(neither.supported, true, 'the foreground launcher does not require a native service manager');
});

test('os-release quoting and comments survive parsing', () => {
  const os = parseOsRelease(
    ['# comment', 'ID="debian"', "VERSION_ID='13'", 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"', 'HOME_URL="https://www.debian.org/"'].join('\n'),
  );
  assert.equal(os.id, 'debian');
  assert.equal(os.versionId, '13');
  assert.match(os.prettyName, /Debian GNU\/Linux 13/);
});

test('architecture names follow the release, not Node', () => {
  assert.equal(normalizeArch('x64'), 'amd64');
  assert.equal(normalizeArch('arm64'), 'arm64');
  assert.equal(normalizeArch('ia32'), 'ia32');
});

test('detecting a host creates nothing', async () => {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-preflight-'));
  const data = join(home, '.local/share');
  const before = readdirSync(home);

  const { report } = await hostFrom({ ...GOOD, env: { HOME: home, XDG_DATA_HOME: data } });

  assert.equal(report.supported, true);
  assert.equal(existsSync(data), false, 'preflight created the instance data directory');
  assert.deepEqual(readdirSync(home), before, 'preflight wrote into HOME');
});

test('existing managed instances are found without being touched', async () => {
  const data = mkdtempSync(join(tmpdir(), 'clashtui-preflight-instances-'));
  const owned = join(data, 'clashtui', 'default');
  const stray = join(data, 'clashtui', 'not-an-instance');
  mkdirSync(owned, { recursive: true });
  mkdirSync(stray, { recursive: true });
  writeFileSync(join(owned, 'keep.txt'), 'unchanged', { mode: 0o600 });
  const marker = join(stray, 'keep.txt');
  writeFileSync(marker, 'unchanged', { mode: 0o600 });
  const { serializeInstance } = await import('../dist/index.js');
  writeFileSync(
    join(owned, 'instance.json'),
    serializeInstance({
      schemaVersion: 2,
      instanceId: 'inst_0123456789abcdef01234567',
      user: 'tester',
      backend: 'systemd',
      services: { manager: 'clashtui-manager', core: 'mihomo-core' },
      endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
      createdAt: '2026-12-10T12:00:00.000Z',
    }),
    { mode: 0o600 },
  );

  const { report } = await hostFrom(GOOD, {
    env: { XDG_DATA_HOME: data },
    exists: (path) => (path === '/run/systemd/system' ? true : existsSync(path)),
    listDir: (path) => readdirSync(path, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name),
  });

  assert.deepEqual(report.existingInstances, [owned]);
  // A directory without instance.json is left alone, not initialised.
  assert.equal(readdirSync(stray).join(','), 'keep.txt');
  assert.equal(statSync(marker).mode & 0o777, 0o600);
});

test('the instances directory follows XDG_DATA_HOME then HOME', () => {
  assert.equal(defaultInstancesDir({ XDG_DATA_HOME: '/xdg' }), '/xdg/clashtui');
  assert.equal(defaultInstancesDir({ HOME: '/home/u' }), '/home/u/.local/share/clashtui');
  assert.equal(defaultInstancesDir({}), '');
});

test('the retired config root follows XDG_CONFIG_HOME then HOME', () => {
  assert.equal(legacyConfigRoot({ XDG_CONFIG_HOME: '/xdg' }), '/xdg/clashtui');
  assert.equal(legacyConfigRoot({ HOME: '/home/u' }), '/home/u/.config/clashtui');
  // A relative XDG path is not a root; HOME wins over guessing.
  assert.equal(legacyConfigRoot({ XDG_CONFIG_HOME: 'relative', HOME: '/home/u' }), '/home/u/.config/clashtui');
  assert.equal(legacyConfigRoot({}), '');
});

test('legacy artifacts are found in the old root and in a candidate directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-legacy-'));
  const old = join(root, '.config/clashtui');
  mkdirSync(old, { recursive: true });
  const marker = join(old, 'config.yaml');
  const database = join(old, 'clashtui.db');
  writeFileSync(marker, 'legacy: keep\n', { mode: 0o600 });
  writeFileSync(database, 'profiles: keep\n', { mode: 0o600 });
  const candidate = join(root, 'chosen');
  mkdirSync(candidate, { recursive: true });
  writeFileSync(join(candidate, 'clashtui.db'), 'old db\n');
  const managed = join(root, 'managed');
  mkdirSync(join(managed, 'state'), { recursive: true });
  writeFileSync(join(managed, 'instance.json'), '{}\n');
  const before = [readdirSync(old), readdirSync(candidate), readdirSync(managed)];

  const found = findLegacyArtifacts(
    { HOME: root, XDG_CONFIG_HOME: join(root, '.config') },
    { target: candidate },
  );

  assert.deepEqual(found, [marker, database, join(candidate, 'clashtui.db')]);
  // A schema-v2 instance shares no name with the retired runtime.
  assert.deepEqual(findLegacyArtifacts({ HOME: root, XDG_CONFIG_HOME: join(root, '.config') }, { target: managed }), [marker, database]);
  // Detection only lists names: the files, their bytes and their modes are untouched.
  assert.deepEqual([readdirSync(old), readdirSync(candidate), readdirSync(managed)], before);
  assert.equal(readFileSync(marker, 'utf8'), 'legacy: keep\n');
  assert.equal(statSync(marker).mode & 0o777, 0o600);
});

test('the mihomo/ directory of the old root is reported as retired', () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-legacy-tree-'));
  mkdirSync(join(root, '.config/clashtui/mihomo'), { recursive: true });
  const found = findLegacyArtifacts({ HOME: root, XDG_CONFIG_HOME: join(root, '.config') });
  assert.deepEqual(found, [join(root, '.config/clashtui/mihomo')]);
});

test('detecting a host reports retired files without touching them', async () => {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-legacy-host-'));
  const old = join(home, '.config/clashtui');
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, 'clashtui.db'), 'keep me\n', { mode: 0o600 });
  const before = readdirSync(home);

  const { report, commands } = await hostFrom(
    { ...GOOD, env: { HOME: home, XDG_CONFIG_HOME: join(home, '.config'), XDG_DATA_HOME: join(home, '.local/share') } },
    { exists: (path) => existsSync(path) },
  );

  assert.equal(report.supported, true, describeMissing(report).join('; '));
  assert.deepEqual(report.legacyFiles, [join(old, 'clashtui.db')]);
  // A legacy database is a fact about the host, never a reason to change it.
  assert.deepEqual(commands, ['npm --version']);
  assert.equal(readFileSync(join(old, 'clashtui.db'), 'utf8'), 'keep me\n');
  assert.deepEqual(readdirSync(home), before);
});

test('service ownership distinguishes ours, absent, unknown and ambiguous', async () => {
  const runFor = (stdout, code = 0) => async () => ({ code, stdout });

  const ours = await readOwnership('mihomo-core', runFor(
    'LoadState=loaded\nActiveState=active\nUnitFileState=enabled\nMainPID=4242\nExecStart={ path=/usr/bin/mihomo ; argv[]=/usr/bin/mihomo -d /var/lib/clashtui/runtime ; }\n',
  ));
  assert.equal(ours.kind, 'known');
  assert.equal(ours.ownership.ambiguous, false);
  assert.equal(ours.ownership.mainPid, 4242);
  assert.match(ours.ownership.execStart, /\/usr\/bin\/mihomo -d \/var\/lib\/clashtui\/runtime/);

  const absent = await readOwnership('mihomo-core', runFor('LoadState=not-found\n'));
  assert.equal(absent.kind, 'absent');

  // A probe that failed, answered with nothing or threw says nothing about the
  // name; treating any of those as "free" would let setup register over an owner.
  const failed = await readOwnership('mihomo-core', runFor('', 1));
  assert.equal(failed.kind, 'unknown');
  assert.match(failed.reason, /exited 1/);
  assert.equal((await readOwnership('mihomo-core', runFor(''))).kind, 'unknown');
  assert.equal(
    (await readOwnership('mihomo-core', async () => {
      throw new Error('systemctl is not installed');
    })).kind,
    'unknown',
  );

  const unmanaged = await readOwnership('mihomo-core', runFor(
    'LoadState=loaded\nActiveState=active\nUnitFileState=\nMainPID=99\n',
  ));
  assert.equal(unmanaged.kind, 'known');
  assert.equal(unmanaged.ownership.ambiguous, true, 'a running unit with no enablement state must not be adopted');

  const masked = await readOwnership('mihomo-core', runFor(
    'LoadState=masked\nActiveState=inactive\nUnitFileState=masked\nMainPID=0\n',
  ));
  assert.equal(masked.kind, 'known');
  assert.equal(masked.ownership.ambiguous, true);

  const staticUnit = await readOwnership('mihomo-core', runFor(
    'LoadState=loaded\nActiveState=active\nUnitFileState=static\nMainPID=7\n',
  ));
  assert.equal(staticUnit.kind, 'known');
  assert.equal(staticUnit.ownership.ambiguous, false);
  // A unit that reports no ExecStart cannot be attributed to this instance.
  assert.equal(staticUnit.ownership.execStart, '');
});

test('a port probe reports a listener as occupied and an unusable port as unknown', async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  try {
    assert.equal(await probePort(port), 'occupied');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  assert.equal(await probePort(port), 'free');
  // Out-of-range and non-integer ports are not answers either.
  assert.equal(await probePort(0), 'unknown');
  assert.equal(await probePort(70000), 'unknown');
  assert.equal(await probePort(1.5), 'unknown');
});

test('TUN preflight requires the device, access, and CAP_NET_ADMIN without changing host state', () => {
  const missingDevice = inspectTunCapabilities({
    platform: 'linux',
    deviceIsCharacter: () => false,
    capabilityStatus: () => 'CapEff:\t0000000000001000\n',
  });
  assert.equal(missingDevice.available, false);
  assert.equal(missingDevice.deviceReady, false);
  assert.equal(missingDevice.networkAdmin, true);

  const missingCapability = inspectTunCapabilities({
    platform: 'linux',
    deviceIsCharacter: () => true,
    deviceReadableWritable: () => true,
    capabilityStatus: () => 'CapEff:\t0000000000000000\n',
  });
  assert.equal(missingCapability.available, false);
  assert.equal(missingCapability.deviceReady, true);
  assert.equal(missingCapability.networkAdmin, false);
  assert.match(missingCapability.reasons.join('; '), /CAP_NET_ADMIN/);

  const ready = inspectTunCapabilities({
    platform: 'linux',
    deviceIsCharacter: () => true,
    deviceReadableWritable: () => true,
    capabilityStatus: () => 'CapEff:\t0000000000001000\n',
  });
  assert.equal(ready.available, true);

  const unknownCapability = inspectTunCapabilities({
    platform: 'linux',
    deviceIsCharacter: () => true,
    deviceReadableWritable: () => true,
    capabilityStatus: () => 'status unavailable\n',
  });
  assert.equal(unknownCapability.networkAdmin, null);
  assert.equal(unknownCapability.available, false, 'unknown must fail closed');
});

test('preflight only ever issues read commands', async () => {
  const seen = [];
  await hostFrom(GOOD, {
    run: async (argv) => {
      seen.push(argv.join(' '));
      return { code: 0, stdout: '10.9.0\n' };
    },
  });
  for (const line of seen) {
    const [program, verb] = line.split(' ');
    assert.ok(['npm', 'systemctl'].includes(program), `unexpected program ${program}`);
    if (program === 'systemctl') {
      assert.equal(verb, 'show', `preflight ran a mutating systemctl verb: ${line}`);
    }
    if (program === 'npm') {
      assert.equal(verb, '--version', `preflight ran a mutating npm verb: ${line}`);
    }
  }
});
