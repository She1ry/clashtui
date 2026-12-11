/**
 * The defaults must really execute (repository rule: a probe that nothing wires
 * fails silently).
 *
 * `detectHost` and `SetupCoordinator` are normally driven through test seams, so
 * a production default that quietly reports "did not run" passes every unit test
 * while breaking every real machine: an always-failing npm probe made the shipped
 * wizard declare every host unsupported, and an always-failing ownership probe
 * made a foreign active unit look absent, so setup would have registered over it.
 * These cases run in a child process with fake executables on PATH and no seams
 * at all, which is the only way to exercise the defaults.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { isolatedProcessEnv } from './helpers.mjs';

const PACKAGE_DIR = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const DIST = join(PACKAGE_DIR, 'dist', 'index.js');

/** A bin directory whose npm and systemctl answer, so a stub default is visible. */
function fakeBin(systemctlBody) {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-default-probes-'));
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'npm'), '#!/bin/sh\nprintf "10.9.2\\n"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'systemctl'), systemctlBody, { mode: 0o755 });
  return { home, bin };
}

function inChild(home, script) {
  const run = spawnSync(process.execPath, ['-e', script], {
    encoding: 'utf8',
    env: {
      PATH: `${join(home, 'bin')}:/usr/bin:/bin`,
      HOME: home,
      XDG_DATA_HOME: join(home, '.local/share'),
      XDG_RUNTIME_DIR: home,
    },
    timeout: 60_000,
  });
  if (run.status !== 0) throw new Error(`child failed: ${run.stdout}${run.stderr}`);
  return run.stdout.trim();
}

test('the default host probe runs npm instead of assuming it is missing', () => {
  const { home } = fakeBin('#!/bin/sh\nprintf "LoadState=not-found\\n"\n');
  const out = inChild(
    home,
    `const m = await import(${JSON.stringify(DIST)});
     const r = await m.detectHost({});
     console.log(JSON.stringify({ npm: r.npmVersion, missing: r.missing, systemd: r.systemd }));`,
  );
  const report = JSON.parse(out);
  assert.equal(report.npm, '10.9.2', 'the default probe never executed the command it claims to run');
  assert.ok(!report.missing.includes('npm'), `npm was reported missing: ${report.missing.join(',')}`);
});

test('the default ownership probe sees a foreign active unit, so it cannot be adopted', () => {
  // A running mihomo-core.service with an empty UnitFileState: it was not enabled
  // by us, so adopting or overwriting it would be a guess.
  const script = `#!/bin/sh
case "$*" in
  *clashtui-manager*) printf "LoadState=not-found\\nActiveState=inactive\\nUnitFileState=\\nMainPID=0\\n" ;;
  *mihomo-core*) printf "LoadState=loaded\\nActiveState=active\\nUnitFileState=\\nMainPID=4242\\n" ;;
esac
`;
  const { home } = fakeBin(script);
  const target = join(home, '.local/share/clashtui/default');
  const out = inChild(
    home,
    `const m = await import(${JSON.stringify(DIST)});
     const host = { platform: 'linux', arch: 'amd64', nodeVersion: '24.0.0', nodeMajor: 24, npmVersion: '10.9.2',
       os: { id: 'ubuntu', idLike: ['debian'], prettyName: 'Ubuntu 24.04', versionId: '24.04' },
       systemd: true, openrc: false, serviceManager: 'systemd', existingInstances: [], legacyFiles: [], missing: [], supported: true };
     const coreState = { installed: true, version: 'v1.19.34' };
     const core = { status: () => ({ version: coreState.version, channel: 'stable', sha256: null, previousVersion: null,
         installedAt: null, binary: '/tmp/mihomo', installed: true, versions: [coreState.version], journals: [] }),
       install: async () => ({ outcome: 'installed', version: coreState.version, previousVersion: null, failure: null, journalKept: true }) };
     // No ownership and no run seam: the shipped defaults are what runs.
     const c = new m.SetupCoordinator(${JSON.stringify(target)}, { env: process.env, host, core: () => core });
     const plan = await c.plan({ user: 'tester', backend: 'systemd', managerService: 'clashtui-manager',
       coreService: 'mihomo-core', controllerPort: 19090, mixedPort: 7890, channel: 'stable' });
     console.log(JSON.stringify({ blockers: plan.blockers, coreUnit: plan.steps.find((s) => s.id === 'coreUnit').status }));`,
  );
  const plan = JSON.parse(out);
  assert.match(
    plan.blockers.join('\n'),
    /mihomo-core\.service ownership is ambiguous/,
    'a foreign running unit looked unowned to the default probe',
  );
  assert.equal(plan.coreUnit, 'blocked');
});

test('the default port probe blocks a plan whose port already has a listener', () => {
  const { home } = fakeBin('#!/bin/sh\nprintf "LoadState=not-found\\n"\n');
  const target = join(home, '.local/share/clashtui/default');
  const out = inChild(
    home,
    `const { createServer } = await import('node:net');
     const m = await import(${JSON.stringify(DIST)});
     const host = { platform: 'linux', arch: 'amd64', nodeVersion: '24.0.0', nodeMajor: 24, npmVersion: '10.9.2',
       os: { id: 'ubuntu', idLike: ['debian'], prettyName: 'Ubuntu 24.04', versionId: '24.04' },
       systemd: true, openrc: false, serviceManager: 'systemd', existingInstances: [], legacyFiles: [], missing: [], supported: true };
     const coreState = { installed: true, version: 'v1.19.34' };
     const core = { status: () => ({ version: coreState.version, channel: 'stable', sha256: null, previousVersion: null,
         installedAt: null, binary: '/tmp/mihomo', installed: true, versions: [coreState.version], journals: [] }),
       install: async () => ({ outcome: 'installed', version: coreState.version, previousVersion: null, failure: null, journalKept: true }) };
     const server = createServer();
     await new Promise((resolve) => server.listen(0, resolve));
     const port = server.address().port;
     // No portState seam: the shipped default has to see the listener itself.
     const c = new m.SetupCoordinator(${JSON.stringify(target)}, { env: process.env, host, core: () => core });
     const plan = await c.plan({ user: 'tester', backend: 'systemd', managerService: 'clashtui-manager',
       coreService: 'mihomo-core', controllerPort: 19090, mixedPort: port, channel: 'stable' });
     server.close();
     console.log(JSON.stringify({ blockers: plan.blockers, conflicts: plan.conflicts }));`,
  );
  const plan = JSON.parse(out);
  assert.match(
    plan.blockers.join('\n'),
    /mixed port \d+ already has a listener/,
    'the default port probe reported an occupied port as free',
  );
  assert.equal(plan.conflicts.some((conflict) => conflict.kind === 'port' && conflict.state === 'occupied'), true);
});

test('runCommand reports a non-zero exit instead of swallowing it', () => {
  const { home } = fakeBin('#!/bin/sh\nexit 3\n');
  const out = inChild(
    home,
    `const m = await import(${JSON.stringify(DIST)});
     const ok = await m.runCommand(['sh', '-c', 'printf hi']);
     const bad = await m.runCommand(['sh', '-c', 'exit 7']);
     const gone = await m.runCommand(['definitely-not-installed-xyz']);
     console.log(JSON.stringify({ ok, bad, goneCode: gone.code }));`,
  );
  const result = JSON.parse(out);
  assert.equal(result.ok.code, 0);
  assert.equal(result.ok.stdout, 'hi');
  assert.equal(result.bad.code, 7, 'a failing command looked like a success');
  assert.equal(result.goneCode, null, 'a missing program must not report success');
});

test('no CLI route targets a command the daemon does not implement', () => {
  // A model entry with no handler is a promise the product cannot keep: the
  // `setup new` verb was advertised in help while routing to an unimplemented
  // daemon route, so it could only ever fail.
  const cli = spawnSync(process.execPath, [join(PACKAGE_DIR, 'dist', 'cli.js'), '--help'], {
    encoding: 'utf8',
    env: isolatedProcessEnv({ CLASHTUI_INSTANCE: '' }),
    timeout: 60_000,
  });
  assert.equal(cli.status, 0, cli.stderr);
  const commands = cli.stdout.slice(cli.stdout.indexOf('Commands:'));
  assert.ok(!/^\s+setup\b/m.test(commands), 'help advertises a setup verb that cannot run');
  const model = spawnSync(process.execPath, [join(PACKAGE_DIR, 'dist', 'cli.js'), 'setup', 'new'], {
    encoding: 'utf8',
    env: isolatedProcessEnv(),
    timeout: 60_000,
  });
  assert.notEqual(model.status, 0);
  assert.match(`${model.stdout}${model.stderr}`, /unrecognized subcommand 'setup'/);
});
