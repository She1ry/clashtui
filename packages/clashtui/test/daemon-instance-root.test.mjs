/**
 * The manager unit and the daemon must agree (repository rule: an assembly
 * change needs an assembly-level test, because a wiring gap fails silently).
 *
 * Setup writes an `ExecStart=` into `clashtui-manager.service` and systemd runs
 * it verbatim. Unit tests that only read the staged text would pass even if the
 * daemon ignored the argument named there — which is exactly how a `--instance`
 * ExecStart against a daemon that understood only `--config-dir` would have
 * started the *retired* config root on every boot. So this file executes the
 * built daemon with the built unit's own arguments.
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { SetupCoordinator } from '../dist/index.js';
import { isolatedProcessEnv } from './helpers.mjs';

const PACKAGE_DIR = dirname(fileURLToPath(new URL('../package.json', import.meta.url)));
const DAEMON = join(PACKAGE_DIR, 'dist', 'daemon', 'main.js');

const HOST = {
  platform: 'linux',
  arch: 'amd64',
  nodeVersion: '22.11.0',
  nodeMajor: 22,
  npmVersion: '10.9.0',
  os: { id: 'ubuntu', idLike: ['debian'], prettyName: 'Ubuntu 24.04.1 LTS', versionId: '24.04' },
  systemd: true,
  openrc: false,
  serviceManager: 'systemd',
  existingInstances: [],
  legacyFiles: [],
  missing: [],
  supported: true,
};

/** A coordinator that stages real text and never runs a privileged command. */
async function stagedUnits(target) {
  const coreState = { installed: true, version: 'v1.19.34' };
  const core = {
    status: () => ({
      version: coreState.version,
      channel: 'stable',
      sha256: null,
      previousVersion: null,
      installedAt: null,
      binary: join(target, 'bin', 'current', 'mihomo'),
      installed: coreState.installed,
      versions: [coreState.version],
      journals: [],
    }),
    install: async () => ({
      outcome: 'installed',
      version: coreState.version,
      previousVersion: null,
      failure: null,
      journalKept: true,
    }),
  };
  const staged = new Map();
  const coordinator = new SetupCoordinator(target, {
    env: { HOME: target, XDG_DATA_HOME: join(target, 'state-parent') },
    host: HOST,
    newInstanceId: () => 'inst_0123456789abcdef01234567',
    operationId: () => `op_${'a'.repeat(16)}_${'b'.repeat(24)}`,
    core: () => core,
    ownership: async () => ({ kind: 'absent' }),
    portState: async () => 'free',
    stage: (name, text) => {
      const file = join(target, `staged-${name}.service`);
      staged.set(name, { file, text });
      return file;
    },
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
  });
  const plan = await coordinator.plan({
    user: 'tester',
    backend: 'systemd',
    managerService: 'clashtui-manager',
    coreService: 'mihomo-core',
    controllerPort: 19090,
    mixedPort: 7890,
    channel: 'stable',
    release: { tag: 'v1.19.34', prerelease: false, assets: [] },
  });
  await coordinator.apply(plan, { confirmed: true, allowAdministration: true });
  return staged;
}

/** `ExecStart=` of a unit, split the way systemd would split a quoted line. */
function execStart(text) {
  const line = text.split('\n').find((entry) => entry.startsWith('ExecStart='));
  assert.ok(line, `no ExecStart in:\n${text}`);
  const body = line.slice('ExecStart='.length);
  return [...body.matchAll(/"([^"]*)"|([^\s"]+)/g)].map((m) => m[1] ?? m[2]);
}

test('the staged manager unit points at a daemon entry that exists', async () => {
  const target = mkdtempSync(join(tmpdir(), 'clashtui-unit-entry-'));
  const staged = await stagedUnits(target);
  const manager = staged.get('clashtui-manager');
  assert.ok(manager, 'no manager unit was staged');

  const argv = execStart(manager.text);
  const interpreter = argv[0];
  const entry = argv[1];
  // The entry is resolved absolutely, and the file is really in the built tree.
  assert.ok(existsSync(DAEMON), `the built daemon is missing: ${DAEMON}`);
  assert.equal(
    entry,
    DAEMON,
    'the unit runs a path the build does not produce',
  );
  assert.ok(interpreter.startsWith('/'), `ExecStart interpreter is not absolute: ${interpreter}`);
});

test('the daemon understands the instance argument the unit passes', async () => {
  const target = mkdtempSync(join(tmpdir(), 'clashtui-unit-run-'));
  const staged = await stagedUnits(target);
  const argv = execStart(staged.get('clashtui-manager').text);
  const instanceFlag = argv.find((token) => token.startsWith('--instance='));
  assert.ok(instanceFlag, `the unit does not select an instance: ${argv.join(' ')}`);

  // Run the built daemon with the unit's own arguments, but pointed at an empty
  // directory: the refusal must name that directory, never a platform default.
  const probe = join(target, 'some-other-instance');
  const run = spawnSync(process.execPath, [argv[1], `--instance=${probe}`], {
    encoding: 'utf8',
    timeout: 15_000,
    env: isolatedProcessEnv({ HOME: target, XDG_CONFIG_HOME: join(target, '.config') }),
  });
  assert.notEqual(run.status, 0, 'the daemon started from a directory with no instance.json');
  const output = `${run.stdout}${run.stderr}`;
  assert.match(output, new RegExp(`no instance.json under ${probe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(
    !output.includes(join(target, '.config', 'clashtui')),
    `the daemon ignored --instance and used the config default: ${output}`,
  );
});

test('CLASHTUI_INSTANCE selects the daemon root when no flag is given', () => {
  const probe = join(mkdtempSync(join(tmpdir(), 'clashtui-unit-env-')), 'instance');
  const run = spawnSync(process.execPath, [DAEMON], {
    encoding: 'utf8',
    timeout: 15_000,
    env: isolatedProcessEnv({
      CLASHTUI_INSTANCE: probe,
      HOME: dirname(probe),
      XDG_CONFIG_HOME: join(dirname(probe), '.config'),
    }),
  });
  assert.notEqual(run.status, 0);
  assert.match(`${run.stdout}${run.stderr}`, new RegExp(`no instance.json under ${probe.replace(/[.*+?^${}()/[\]\\]/g, '\\$&')}`));
});

test('the retired --config-dir still selects a root for an existing operator unit', () => {
  const probe = join(mkdtempSync(join(tmpdir(), 'clashtui-unit-flag-')), 'root');
  const run = spawnSync(process.execPath, [DAEMON, `--config-dir=${probe}`], {
    encoding: 'utf8',
    timeout: 15_000,
    env: isolatedProcessEnv({ CLASHTUI_INSTANCE: '', HOME: dirname(probe) }),
  });
  assert.match(`${run.stdout}${run.stderr}`, /no instance.json under/);
  assert.match(`${run.stdout}${run.stderr}`, new RegExp(probe.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('an argument the daemon does not know is refused, not ignored', () => {
  // A silently dropped flag is how a manager ends up serving the wrong instance.
  const probe = mkdtempSync(join(tmpdir(), 'clashtui-unit-unknown-'));
  for (const argv of [['--instance', probe], ['--turbo'], [`--instance=${probe}`, '--watch']]) {
    const run = spawnSync(process.execPath, [DAEMON, ...argv], {
      encoding: 'utf8',
      timeout: 15_000,
      env: isolatedProcessEnv(),
    });
    assert.equal(run.status, 2, `${argv.join(' ')}: ${run.stdout}${run.stderr}`);
    assert.match(`${run.stdout}${run.stderr}`, /unknown argument/);
  }
});

test('an empty instance value is refused instead of falling through', () => {
  for (const flag of ['--instance=', '--config-dir=']) {
    const run = spawnSync(process.execPath, [DAEMON, flag], {
      encoding: 'utf8',
      timeout: 15_000,
      env: isolatedProcessEnv(),
    });
    assert.equal(run.status, 2, `${flag}: ${run.stdout}${run.stderr}`);
    assert.match(`${run.stdout}${run.stderr}`, new RegExp(`${flag}<DIR> requires a value`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});
