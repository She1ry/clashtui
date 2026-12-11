/**
 * The release ships one entry path (spec: management-interface "Single managed
 * entry path").
 *
 * This is the assembly-level gate for the legacy removal: it drives the built
 * CLI rather than any module, so it fails if a retired command is re-wired, if
 * help starts advertising a direct-write verb again, or if any path resumes
 * initialising an old config root.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CLI, isolatedProcessEnv } from './helpers.mjs';

/** Run the CLI against a private HOME so file creation is observable. */
function isolated(args) {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-managed-only-'));
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: isolatedProcessEnv({
      HOME: home,
      XDG_CONFIG_HOME: join(home, '.config'),
      XDG_DATA_HOME: join(home, '.local/share'),
    }),
  });
  if (result.error !== undefined) throw result.error;
  return {
    stdout: result.stdout,
    stderr: result.stderr,
    status: result.status,
    home,
  };
}

/** Every file the run left behind under its HOME, relative to it. */
function created(home) {
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found.push(relative(home, path));
    }
  };
  if (statSync(home).isDirectory()) walk(home);
  return found.sort();
}

test('help advertises no retired direct-write command', () => {
  const root = isolated(['--help']);
  const help = `${root.stdout}${root.stderr}`;
  assert.equal(root.status, 0);
  for (const gone of [
    'migrate',
    '--config-dir',
    'load-theme-realtime',
    'update <clashtui|mihomo>',
  ]) {
    assert.ok(!help.includes(gone), `help still mentions ${gone}`);
  }

  const profile = isolated(['profile', '--help']);
  const profileHelp = `${profile.stdout}${profile.stderr}`;
  const commands = profileHelp.slice(profileHelp.indexOf('Commands:'));
  assert.ok(!/^\s+select\b/m.test(commands), 'profile select is still listed');
  assert.ok(!/^\s+update\b/m.test(commands), 'profile update is still listed');
  for (const kept of ['list', 'show', 'use', 'add', 'remove', 'refresh']) {
    assert.match(commands, new RegExp(`^\\s+${kept}\\b`, 'm'), `profile ${kept} vanished`);
  }

  const service = isolated(['service', '--help']);
  const serviceCommands = service.stdout.slice(service.stdout.indexOf('Commands:'));
  assert.ok(!/^\s+restart\b/m.test(serviceCommands), 'service restart is still listed');
  assert.ok(!/^\s+stop\b/m.test(serviceCommands), 'service stop is still listed');
});

test('a retired command is refused by name and points at the managed entry', () => {
  const retired = [
    [['profile', 'select'], 'profile use'],
    [['profile', 'update'], 'profile refresh'],
    [['service', 'restart'], 'service start'],
    [['service', 'stop'], 'daemon stop'],
    [['update', 'clashtui'], '--version'],
    [['update', 'mihomo'], 'core update'],
    [['migrate', 'plan'], 'profile add'],
    [['migrate', 'apply'], 'profile add'],
    [['migrate', 'resume'], 'profile add'],
  ];
  for (const [args, replacement] of retired) {
    const run = isolated(args);
    const text = `${run.stdout}${run.stderr}`;
    assert.equal(run.status, 2, `${args.join(' ')} did not exit as a usage error`);
    assert.match(text, /was removed:/, `${args.join(' ')} did not say it was removed`);
    assert.ok(
      text.includes(replacement),
      `${args.join(' ')} did not name '${replacement}'`,
    );
    assert.deepEqual(created(run.home), [], `${args.join(' ')} wrote files`);
  }
});

test('--config-dir is refused instead of resolving a legacy root', () => {
  const run = isolated(['--config-dir', '/tmp/definitely-not-a-clashtui-root', 'profile', 'list']);
  assert.equal(run.status, 2);
  assert.match(`${run.stdout}${run.stderr}`, /'--config-dir' was removed/);
  assert.deepEqual(created(run.home), []);
});

test('with no managed instance the CLI offers setup and writes nothing', () => {
  const bare = isolated([]);
  assert.equal(bare.status, 2);
  assert.match(`${bare.stdout}${bare.stderr}`, /first-run setup needs a terminal/);
  assert.match(`${bare.stdout}${bare.stderr}`, /Run `clashtui` interactively/);
  assert.deepEqual(
    created(bare.home),
    [],
    'the entry path created files under HOME',
  );
  assert.ok(
    !existsSync(join(bare.home, '.config', 'clashtui', 'config.yaml')),
    'config.yaml was initialised',
  );
  assert.ok(
    !existsSync(join(bare.home, '.config', 'clashtui', 'clashtui.db')),
    'clashtui.db was created',
  );
  assert.ok(
    !existsSync(join(bare.home, '.local', 'share', 'clashtui')),
    'the instance directory was created before anything was confirmed',
  );

  for (const args of [['mode'], ['profile', 'list'], ['status'], ['core', 'status']]) {
    const run = isolated(args);
    assert.equal(run.status, 2, `${args.join(' ')} did not require an instance`);
    assert.match(`${run.stdout}${run.stderr}`, /--instance=<DIR> or CLASHTUI_INSTANCE/);
    assert.deepEqual(created(run.home), [], `${args.join(' ')} wrote files`);
  }
});

/** A schema-v2 instance that no manager is running for. */
function seeded(home, name = 'default') {
  const root = join(home, '.local/share', 'clashtui', name);
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'instance.json'),
    [
      '{',
      '  "schemaVersion": 2,',
      '  "instanceId": "inst_0123456789abcdef01234567",',
      '  "user": "tester",',
      '  "backend": "systemd",',
      '  "services": { "manager": "clashtui-manager", "core": "mihomo-core" },',
      '  "endpoints": { "controller": "127.0.0.1:19090", "mixedPort": 7890 },',
      '  "createdAt": "2026-12-10T12:00:00.000Z"',
      '}',
    ].join('\n'),
  );
  return root;
}

test('a seeded instance opens the TUI path, not the wizard, and reports a stopped manager honestly', () => {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-post-setup-'));
  const env = isolatedProcessEnv({
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
  });
  const root = seeded(home);

  // Post-setup `clashtui` resolves the canonical instance by itself.
  const bare = spawnSync(process.execPath, [CLI], { encoding: 'utf8', env, input: '' });
  const bareOut = `${bare.stdout}${bare.stderr}`;
  assert.equal(bare.status, 1, bareOut);
  assert.match(bareOut, /manager for .*clashtui\/default is not running/);
  assert.match(bareOut, /daemon start/);
  // The failure is a stated reason, not a crash.
  assert.ok(!bareOut.includes('stack:'), bareOut);
  assert.ok(!/at (runAppTui|run) \(/.test(bareOut), 'a raw stack trace reached the user');
  assert.ok(!bareOut.includes('first-run setup'), 'a configured host was sent through setup again');

  // An explicit --instance still selects that instance, not the default one.
  const custom = seeded(home, 'other');
  const chosen = spawnSync(process.execPath, [CLI, `--instance=${custom}`], {
    encoding: 'utf8',
    env,
    input: '',
  });
  const chosenOut = `${chosen.stdout}${chosen.stderr}`;
  assert.equal(chosen.status, 1, chosenOut);
  assert.match(chosenOut, new RegExp(`manager for ${custom.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not running`));
  assert.ok(!chosenOut.includes(`${join(home, '.local/share/clashtui/default')}:`), 'the default leaked in');

  assert.deepEqual(
    created(home).filter((p) => !p.startsWith('.local/share/clashtui/')),
    [],
    'the TUI attempt wrote outside the instance directory',
  );
});

test('a directory that is not a managed instance is refused, per entry path, and writes nothing', () => {
  const stray = mkdtempSync(join(tmpdir(), 'clashtui-not-instance-'));
  const env = isolatedProcessEnv({ HOME: stray, XDG_DATA_HOME: join(stray, '.local/share') });
  const run = (args) =>
    spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env, input: '' });

  // The interface says the directory is not managed; it does not fall back to setup.
  const bare = run([`--instance=${stray}`]);
  assert.equal(bare.status, 2);
  assert.match(`${bare.stdout}${bare.stderr}`, /is not a managed instance; run setup first/);
  assert.ok(
    !`${bare.stdout}${bare.stderr}`.includes('first-run setup'),
    'an explicit directory was silently swapped for the wizard',
  );

  // A management command reports the same fact with the stable unavailable exit.
  for (const args of [['profile', 'list'], ['mode', 'global'], ['status']]) {
    const out = run([`--instance=${stray}`, ...args]);
    assert.equal(out.status, 4, `${args.join(' ')}: ${out.stdout}${out.stderr}`);
    assert.match(`${out.stdout}${out.stderr}`, /no managed instance at .* run an explicit setup first/);
  }

  // Nothing was initialised anywhere: no instance, no legacy config, no database.
  assert.deepEqual(
    created(stray).filter((p) => p.startsWith('.config') || p.endsWith('clashtui.db') || p === 'config.yaml'),
    [],
  );
  assert.ok(!existsSync(join(stray, 'config.yaml')));
  assert.ok(!existsSync(join(stray, 'clashtui.db')));
  assert.ok(!existsSync(join(stray, '.local/share/clashtui')), 'a stray directory was initialised as an instance');
});

test('the built package contains no legacy runtime module', () => {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const retiredDirs = ['migration', 'profile'];
  for (const dir of retiredDirs) {
    assert.ok(!existsSync(join(dist, dir)), `dist/${dir} is still built`);
  }
  for (const file of [
    join('config', 'schema.js'),
    join('config', 'state.js'),
    join('config', 'install.js'),
    join('config', 'index.js'),
    join('tui', 'index.js'),
    join('tui', 'files.js'),
    join('cli', 'commands', 'mode-service.js'),
    join('controller', 'index.js'),
    join('ipc', 'index.js'),
    join('service', 'index.js'),
  ]) {
    assert.ok(
      !existsSync(join(dist, ...file.split(sep))),
      `dist/${file} is still built`,
    );
  }
});
