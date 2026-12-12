/**
 * First-run wizard (spec: guided-installation "First run enters setup",
 * "Privileged changes are reviewed and confirmed").
 *
 * The wizard is tested as a flow: scripted answers in, printed text and an exit
 * code out, and the real coordinator underneath, so the assertions cover what
 * the user actually sees *and* what the confirmation gate finally does to the
 * filesystem. Everything runs against a throwaway directory; nothing reaches a
 * real service manager because `run` is recorded, not executed.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { WIZARD_DEFAULTS, runWizard } from '../dist/index.js';

const SUPPORTED_HOST = {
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
  missing: [],
  supported: true,
};

const CORE_SOURCE = {
  release: { tag: 'v1.19.34', prerelease: false, assets: [] },
  checksums: { 'mihomo-linux-amd64-v1.19.34.gz': 'a'.repeat(64) },
  download: async () => new Uint8Array(),
  service: { restart: async () => {}, health: async () => true },
};

function fakeCore() {
  const installs = [];
  const state = { installed: false, version: null };
  return {
    installs,
    core: {
      status: () => ({
        version: state.version,
        channel: state.version === null ? null : 'stable',
        sha256: null,
        previousVersion: null,
        installedAt: null,
        binary: state.installed ? '/tmp/mihomo' : null,
        installed: state.installed,
        versions: state.installed ? [state.version] : [],
        journals: [],
      }),
      install: async (input) => {
        installs.push(input);
        state.installed = true;
        state.version = input.release.tag;
        return { outcome: 'installed', version: input.release.tag, previousVersion: null, failure: null, journalKept: true };
      },
    },
  };
}

/**
 * Wizard wired to a temp HOME and a scripted answer sheet. Answers are keyed by
 * the prompt they answer, so a test reads as the choices it makes, and any
 * prompt the flow reaches but the sheet does not answer is a hard failure.
 */
async function drive({
  answers = {},
  defaults,
  host = SUPPORTED_HOST,
  coreSource = async () => CORE_SOURCE,
  run,
  ownership = async () => ({ kind: 'absent' }),
  portState = async () => 'free',
  noRunUser = false,
  placeLegacy = [],
  outerStartupEntry = false,
  cliPath = '/opt/clashtui/bin/clashtui',
  onReady,
} = {}) {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-wizard-'));
  const startupPath = join(home, 'container-start.sh');
  const startupBytes = '#!/bin/sh\nexec /app/start-existing\n';
  if (outerStartupEntry) writeFileSync(startupPath, startupBytes, { mode: 0o700 });
  for (const name of placeLegacy) {
    mkdirSync(join(home, '.config/clashtui'), { recursive: true });
    writeFileSync(
      join(home, '.config/clashtui', name),
      name === 'config.yaml' ? 'profiles:\n  - keep: me\n' : 'cur_profile: keep\n',
      { mode: 0o600 },
    );
  }
  const hostReport = placeLegacy.length > 0
    ? { ...host, legacyFiles: placeLegacy.map((name) => join(home, '.config/clashtui', name)) }
    : host;
  const env = noRunUser
    ? { HOME: home, XDG_DATA_HOME: join(home, '.local/share') }
    : { HOME: home, XDG_DATA_HOME: join(home, '.local/share'), USER: 'tester', LOGNAME: 'tester' };
  const out = [];
  const asked = [];
  const commands = [];
  const core = fakeCore();
  const code = await runWizard({
    io: { stdout: (text) => out.push(text), stderr: (text) => out.push(text) },
    env,
    interactive: true,
    cliPath,
    host: hostReport,
    ask: async (question) => {
      asked.push(question);
      for (const [key, value] of Object.entries(answers)) {
        if (!question.includes(key)) continue;
        // A list answers the same prompt more than once, one entry per ask.
        if (Array.isArray(value)) {
          const next = value.shift();
          if (next === undefined) {
            throw new Error(`the wizard asked an unanswered question: ${question.trim()}`);
          }
          return next === null ? '' : next;
        }
        // An empty answer means "accept the printed default".
        return value === null ? '' : value;
      }
      throw new Error(`the wizard asked an unanswered question: ${question.trim()}`);
    },
    defaults,
    coreSource,
    ...(onReady === undefined ? {} : { onReady }),
    coordinatorDeps: {
      now: () => new Date('2026-12-10T12:00:00.000Z'),
      env,
      newInstanceId: () => 'inst_0123456789abcdef01234567',
      operationId: () => `op_${'a'.repeat(16)}_${'b'.repeat(24)}`,
      core: () => core.core,
      ownership,
      portState,
      stage: (name, text) => {
        if (!text) throw new Error(`${name} staged empty`);
        return `/tmp/staged-${name}.service`;
      },
      run:
        run ??
        (async (argv) => {
          commands.push(argv.join(' '));
          return { code: 0, stdout: '', stderr: '' };
        }),
    },
  });
  return { home, env, code, text: out.join(''), asked, commands, core, startupPath, startupBytes };
}

const ACCEPT_ALL = {
  'Instance directory': null,
  'Run services as user': null,
  'Manager service name': null,
  'Mihomo service name': null,
  'Loopback controller port': null,
  'Mixed proxy port': null,
  'Proceed with these changes': 'y',
};

test('a piped first run reports instead of hanging on a prompt', async () => {
  const home = mkdtempSync(join(tmpdir(), 'clashtui-wizard-pipe-'));
  const out = [];
  const code = await runWizard({
    io: { stdout: (text) => out.push(text), stderr: (text) => out.push(text) },
    env: { HOME: home, XDG_DATA_HOME: join(home, '.local/share') },
    interactive: false,
    host: SUPPORTED_HOST,
  });

  assert.equal(code, 2);
  assert.match(out.join(''), /needs a terminal to review its plan/);
  assert.match(out.join(''), /Run `clashtui` interactively/);
  assert.deepEqual(readdirSync(home), [], 'a non-interactive run wrote into HOME');
});

test('an unsupported host is refused before a single question', async () => {
  const { code, text, asked, home } = await drive({
    host: { ...SUPPORTED_HOST, nodeVersion: '20.0.0', supported: false, missing: ['node'] },
    answers: {},
  });

  assert.equal(code, 2);
  assert.deepEqual(asked, [], 'the wizard interviewed a host it should have refused');
  assert.match(text, /outside the automated setup target/);
  assert.match(text, /missing: node/);
  assert.match(text, /Nothing was downloaded, created or registered/);
  assert.deepEqual(readdirSync(home), []);
});

test('missing runtime or architecture is refused before setup writes or release lookup', async () => {
  let coreLookups = 0;
  const { code, text, asked, home } = await drive({
    host: { ...SUPPORTED_HOST, supported: false, missing: ['architecture', 'node', 'npm'] },
    coreSource: async () => {
      coreLookups += 1;
      return CORE_SOURCE;
    },
    answers: {},
  });

  assert.equal(code, 2);
  assert.deepEqual(asked, []);
  assert.match(text, /missing: architecture/);
  assert.match(text, /missing: node/);
  assert.match(text, /missing: npm/);
  assert.equal(coreLookups, 0);
  assert.deepEqual(readdirSync(home), []);
});

test('the plan is shown in full — both units, every privileged command, no silent system change', async () => {
  const { code, text, asked } = await drive({ answers: ACCEPT_ALL });

  assert.equal(code, 0, text);
  assert.match(text, /host\s+Ubuntu 24\.04\.1 LTS \(amd64\)/);
  assert.match(text, /systemd\s+detected/);
  assert.match(text, /OpenRC\s+not detected/);
  assert.match(text, /Planned changes \(review before confirming\)/);
  assert.match(text, /Checking Mihomo stable release metadata and published checksums/);
  assert.match(text, /Resolved Mihomo release: v1\.19\.34/);
  assert.match(text, /Applying the confirmed setup plan/);
  assert.match(text, /Downloading, verifying and checking Mihomo v1\.19\.34/);
  const outputLines = text.split('\n');
  const preflightIndex = outputLines.findIndex((line) => line.includes('[complete] host preflight'));
  assert.ok(preflightIndex >= 0);
  assert.match(outputLines[preflightIndex + 1], /^\s+linux amd64/);
  assert.match(text, /services\s+clashtui-manager, mihomo-core \(independent\)/);
  assert.match(text, /endpoints\s+127\.0\.0\.1:19090 loopback, mixed 7890/);
  // Every privileged action is named before the confirmation is asked for.
  assert.match(text, /Commands that need administrator permission/);
  assert.match(text, /sudo install -m 0644 -o root -g root/);
  assert.match(text, /clashtui-manager\.service/);
  assert.match(text, /mihomo-core\.service/);
  assert.match(text, /sudo systemctl daemon-reload/);
  assert.match(text, /sudo systemctl enable/);
  assert.match(text, /TUN stays off; system proxy and shell settings are unchanged/);
  // The interview covers exactly the choices the plan needs, in order.
  assert.deepEqual(
    asked.map((q) => q.split(' [')[0].trim().replace(/\n/g, ' ')),
    [
      'Instance directory',
      'Run services as user',
      'Manager service name',
      'Mihomo service name',
      'Loopback controller port',
      'Mixed proxy port',
      'Proceed with these changes?',
    ],
  );
});

test('no-init setup separates launcher, TUI, SSH-session and reboot instructions', async () => {
  const host = {
    ...SUPPORTED_HOST,
    systemd: false,
    openrc: false,
    serviceManager: 'external',
  };
  const cliPath = '/opt/clashtui/bin/clashtui';
  const opened = [];
  const { code, text, commands, home, startupPath, startupBytes } = await drive({
    answers: ACCEPT_ALL,
    host,
    outerStartupEntry: true,
    cliPath,
    onReady: async (instanceRoot) => { opened.push(instanceRoot); return 0; },
  });
  const target = join(home, '.local/share', 'clashtui', 'default');

  assert.equal(code, 0, text);
  assert.match(text, /foreground launcher/);
  const launcher = `${cliPath} --instance=${target} service run`;
  const tui = `${cliPath} --instance=${target}`;
  assert.ok(text.includes(launcher));
  assert.ok(text.includes(tui));
  assert.match(text, /start automatically for this session when the interface opens/);
  assert.match(text, /Starting services and opening ClashTui/);
  assert.doesNotMatch(text, /Terminal A|Terminal B|tmux|screen/);
  assert.match(text, /private controller secret/);
  assert.match(text, /For reboot startup, add this command/);
  assert.match(text, /Setup did not edit shell profiles or the environment startup entry/);
  assert.deepEqual(opened, [target], 'successful setup immediately enters the selected instance');
  assert.deepEqual(commands, [], 'no native service manager commands should run');
  assert.equal(readFileSync(startupPath, 'utf8'), startupBytes);
  const instance = JSON.parse(readFileSync(join(target, 'instance.json'), 'utf8'));
  assert.equal(instance.schemaVersion, 3);
  assert.equal(instance.backend, 'external');
});

test('OpenRC detection selects OpenRC units in the first-run plan', async () => {
  const host = {
    ...SUPPORTED_HOST,
    systemd: false,
    openrc: true,
    serviceManager: 'openrc',
  };
  const { code, text, commands, home } = await drive({ answers: ACCEPT_ALL, host });
  const instance = JSON.parse(
    readFileSync(join(home, '.local/share/clashtui/default/instance.json'), 'utf8'),
  );

  assert.equal(code, 0, text);
  assert.equal(instance.backend, 'openrc');
  assert.match(text, /\/etc\/init\.d\/clashtui-manager/);
  assert.ok(commands.some((command) => command.includes('rc-update add')));
  assert.ok(commands.some((command) => command.includes('rc-service') && command.includes('start')));
  assert.ok(commands.every((command) => !command.includes('systemctl')));
});

test('the default target is the canonical instance directory', async () => {
  const { code, home, text } = await drive({ answers: ACCEPT_ALL });
  const target = join(home, '.local/share', 'clashtui', 'default');

  assert.equal(code, 0, text);
  assert.match(text, new RegExp(`instance\\s+${target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.ok(existsSync(join(target, 'instance.json')), 'setup did not create the default instance');
  const instance = JSON.parse(readFileSync(join(target, 'instance.json'), 'utf8'));
  assert.equal(instance.schemaVersion, 3);
  assert.deepEqual(instance.services, { manager: 'clashtui-manager', core: 'mihomo-core' });
  assert.deepEqual(instance.endpoints, { controller: '127.0.0.1:19090', mixedPort: 7890 });
  assert.equal(instance.user, 'tester');
  // Handoff text points at the next real step, and admits the profile list is empty.
  assert.match(text, /Managed instance ready/);
  assert.match(text, /No subscription is configured yet/);
  assert.match(text, /add a subscription on the Profiles page/);
});

test('answering no changes nothing at all', async () => {
  const { code, text, commands, core, home } = await drive({
    answers: { ...ACCEPT_ALL, 'Proceed with these changes': 'n' },
  });

  assert.equal(code, 2);
  assert.match(text, /Declined\. Nothing was created, downloaded or registered/);
  assert.deepEqual(commands, [], 'a declined plan still ran a privileged command');
  assert.deepEqual(core.installs, [], 'a declined plan still downloaded a core');
  assert.deepEqual(readdirSync(home), [], 'a declined plan still wrote into HOME');
});

test('an unanswered confirmation defaults to no', async () => {
  const { code, home } = await drive({ answers: { ...ACCEPT_ALL, 'Proceed with these changes': '' } });
  assert.equal(code, 2);
  assert.deepEqual(readdirSync(home), []);
});

test('custom answers reach the plan instead of the defaults', async () => {
  const { code, text, home } = await drive({
    answers: {
      ...ACCEPT_ALL,
      'Mihomo service name': 'my-core',
      'Loopback controller port': '19099',
      'Mixed proxy port': '7899',
    },
  });

  assert.equal(code, 0, text);
  assert.match(text, /services\s+clashtui-manager, my-core \(independent\)/);
  assert.match(text, /127\.0\.0\.1:19099 loopback, mixed 7899/);
  assert.match(text, /my-core\.service/);
  assert.ok(existsSync(join(home, '.local/share/clashtui/default/instance.json')));
});

test('impossible answers stop the flow with nothing created', async () => {
  const cases = [
    { answers: { 'Manager service name': 'same', 'Mihomo service name': 'same', 'Run services as user': null, 'Instance directory': null, 'Loopback controller port': null, 'Mixed proxy port': null }, expect: /must have different names/ },
    { answers: { 'Mixed proxy port': '0', 'Instance directory': null, 'Run services as user': null, 'Manager service name': null, 'Mihomo service name': null, 'Loopback controller port': null }, expect: /Ports must be 1-65535/ },
    { answers: { 'Loopback controller port': 'not-a-port', 'Instance directory': null, 'Run services as user': null, 'Manager service name': null, 'Mihomo service name': null, 'Mixed proxy port': null }, expect: /Ports must be 1-65535/ },
    { answers: { 'Mixed proxy port': '70000', 'Instance directory': null, 'Run services as user': null, 'Manager service name': null, 'Mihomo service name': null, 'Loopback controller port': null }, expect: /Ports must be 1-65535/ },
  ];
  for (const { answers, expect } of cases) {
    const { code, text, home } = await drive({ answers });
    assertNoWrite(code, text, home, expect);
  }
  // With no USER/LOGNAME to fall back on, an empty answer has no default left.
  const noUser = await drive({ answers: { ...ACCEPT_ALL, 'Run services as user': '' }, noRunUser: true });
  assert.equal(noUser.code, 2);
  assert.match(noUser.text, /run user is required/i);
  assert.deepEqual(readdirSync(noUser.home), []);
});

function assertNoWrite(code, text, home, expect) {
  assert.equal(code, 2, `${expect} exited ${code}: ${text}`);
  assert.match(text, expect);
  assert.deepEqual(readdirSync(home), [], `${expect} left files behind`);
}

test('a target with no core and no verifiable release creates nothing', async () => {
  const { code, text, home, commands } = await drive({
    answers: ACCEPT_ALL,
    coreSource: async () => {
      throw new Error('registry unreachable');
    },
  });

  assert.equal(code, 2);
  assert.match(text, /Could not resolve a Mihomo release/);
  assert.match(text, /Checking Mihomo stable release metadata and published checksums/);
  assert.match(text, /CLASHTUI_GITHUB_MIRROR_BASE/);
  assert.match(text, /Nothing was created, downloaded or registered/);
  assert.match(text, /Check the source and run setup again/);
  assert.deepEqual(commands, []);
  assert.deepEqual(readdirSync(home), [], 'a host with no core still created the instance');
});

test('retired files elsewhere are announced and left exactly alone', async () => {
  const { code, text, home, asked } = await drive({
    answers: ACCEPT_ALL,
    host: SUPPORTED_HOST,
    placeLegacy: ['config.yaml', 'clashtui.db'],
  });
  const old = {
    'config.yaml': 'profiles:\n  - keep: me\n',
    'clashtui.db': 'cur_profile: keep\n',
  };

  assert.equal(code, 0, text);
  assert.match(text, /files from the retired runtime/);
  assert.match(text, /not read, imported, changed or deleted/);
  assert.match(text, /separate managed instance/);
  // The announced paths are the real ones, and the interview still happened.
  assert.ok(text.includes(join(home, '.config/clashtui/config.yaml')), text);
  assert.equal(asked.length, 7);
  for (const [name, content] of Object.entries(old)) {
    const path = join(home, '.config/clashtui', name);
    assert.equal(readFileSync(path, 'utf8'), content, `${name} was rewritten`);
    assert.equal(statSync(path).mode & 0o777, 0o600, `${name} permissions changed`);
  }
  // The new instance is its own directory: no old file moved in, none was reused.
  const target = join(home, '.local/share/clashtui', 'default');
  assert.ok(existsSync(join(target, 'instance.json')));
  assert.equal(existsSync(join(target, 'config.yaml')), false, 'legacy config landed in the instance');
  assert.equal(existsSync(join(target, 'clashtui.db')), false, 'legacy database landed in the instance');
});

test('a chosen directory holding retired files is refused, not adopted', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clashtui-wizard-legacy-target-'));
  const legacyFile = join(dir, 'clashtui.db');
  writeFileSync(legacyFile, 'cur_profile: keep\n', { mode: 0o600 });
  writeFileSync(join(dir, 'config.yaml'), 'legacy: yes\n', { mode: 0o600 });
  const home = mkdtempSync(join(tmpdir(), 'clashtui-wizard-legacy-home-'));
  const env = { HOME: home, XDG_DATA_HOME: join(home, '.local/share'), USER: 'tester' };
  const out = [];
  const asked = [];
  const commands = [];
  const code = await runWizard({
    io: { stdout: (t) => out.push(t), stderr: (t) => out.push(t) },
    env,
    interactive: true,
    host: SUPPORTED_HOST,
    ask: async (q) => {
      asked.push(q);
      if (q.includes('Instance directory')) return dir;
      return '';
    },
    coreSource: async () => CORE_SOURCE,
    coordinatorDeps: {
      now: () => new Date('2026-12-10T12:00:00.000Z'),
      env,
      newInstanceId: () => 'inst_0123456789abcdef01234567',
      operationId: () => `op_${'a'.repeat(16)}_${'b'.repeat(24)}`,
      core: () => fakeCore().core,
      ownership: async () => ({ kind: 'absent' }),
      portState: async () => 'free',
      stage: (name, text) => `/tmp/staged/${name}.service`,
      run: async (argv) => {
        commands.push(argv.join(' '));
        return { code: 0, stdout: '', stderr: '' };
      },
    },
  });

  const text = out.join('');
  assert.equal(code, 2, text);
  assert.match(text, /are inside the chosen instance directory/);
  assert.match(text, /cannot use that directory/);
  assert.match(text, /Nothing was created or registered/);
  // The refusal happens at the directory, before any further question or command.
  assert.deepEqual(asked.map((q) => q.split(' [')[0].replace(/\n/g, '').trim()), ['Instance directory']);
  assert.deepEqual(commands, []);
  assert.equal(existsSync(join(dir, 'instance.json')), false);
  assert.equal(readFileSync(legacyFile, 'utf8'), 'cur_profile: keep\n');
  assert.deepEqual(readdirSync(home), [], 'the refused setup wrote into HOME');
});

test('a port conflict is listed and keeping the same ports exits without touching anything', async () => {
  const { code, text, asked, commands, home } = await drive({
    answers: ACCEPT_ALL,
    portState: async (port) => (port === 7890 ? 'occupied' : 'free'),
  });

  assert.equal(code, 2, text);
  assert.match(text, /This host already uses a port this setup needs/);
  assert.match(text, /mixed port 7890/);
  assert.match(text, /Choose other ports, or answer nothing to exit/);
  assert.match(text, /The same ports were kept; nothing was changed/);
  assert.ok(
    !asked.some((q) => q.includes('Proceed')),
    'a blocked plan still asked for confirmation',
  );
  assert.deepEqual(commands, [], 'a blocked plan ran a privileged command');
  assert.deepEqual(readdirSync(home), [], 'a blocked plan wrote into HOME');
});

test('a port conflict can be resolved by choosing another port', async () => {
  const { code, text, home } = await drive({
    answers: {
      ...ACCEPT_ALL,
      'Loopback controller port': [null, '19091'],
      'Mixed proxy port': [null, '7891'],
    },
    portState: async (port) => (port === 7890 ? 'occupied' : 'free'),
  });

  assert.equal(code, 0, text);
  assert.match(text, /This host already uses a port this setup needs/);
  assert.match(text, /endpoints\s+127\.0\.0\.1:19091 loopback, mixed 7891/);
  const instance = JSON.parse(
    readFileSync(join(home, '.local/share/clashtui/default/instance.json'), 'utf8'),
  );
  assert.deepEqual(instance.endpoints, { controller: '127.0.0.1:19091', mixedPort: 7891 });
});

test('a port whose state cannot be read is a conflict, not a free port', async () => {
  const { code, text, commands, home } = await drive({
    answers: ACCEPT_ALL,
    portState: async () => 'unknown',
  });

  assert.equal(code, 2, text);
  assert.match(text, /could not be checked on this host/);
  assert.deepEqual(commands, []);
  assert.deepEqual(readdirSync(home), []);
});

test('a unit this setup cannot identify is reported and never asked to proceed', async () => {
  const { code, text, asked, commands, home } = await drive({
    answers: ACCEPT_ALL,
    ownership: async (unit) => ({ kind: 'unknown', reason: `systemctl show ${unit} exited 1` }),
  });

  assert.equal(code, 2, text);
  assert.match(text, /This setup cannot continue/);
  assert.match(text, /clashtui-manager\.service ownership could not be determined/);
  assert.ok(
    !asked.some((q) => q.includes('Proceed')),
    'a blocked plan still asked for confirmation',
  );
  assert.deepEqual(commands, [], 'a blocked plan ran a privileged command');
  assert.deepEqual(readdirSync(home), [], 'a blocked plan wrote into HOME');
});

test('a setup that stops partway keeps the user-level work and says what is left', async () => {
  let attempts = 0;
  const { code, text, home } = await drive({
    answers: ACCEPT_ALL,
    run: async (argv) => {
      if (argv.join(' ').includes('clashtui-manager')) {
        attempts += 1;
        return { code: 1, stdout: '', stderr: 'sudo: a password is required' };
      }
      return { code: 0, stdout: '', stderr: '' };
    },
  });

  assert.equal(code, 1);
  assert.match(text, /Setup stopped at: managerUnit, coreUnit/);
  assert.match(text, /Completed user-level work is kept/);
  assert.match(text, /Run setup again to continue from here/);
  const target = join(home, '.local/share/clashtui', 'default');
  assert.ok(existsSync(join(target, 'instance.json')), 'the unfinished setup discarded the instance');
  assert.equal(attempts, 1, 'the failure was retried inside the same run');
});

test('setup is idempotent: re-running on a finished host reuses the verified steps', async () => {
  const first = await drive({ answers: ACCEPT_ALL });
  assert.equal(first.code, 0, first.text);
  const target = join(first.home, '.local/share/clashtui', 'default');
  const instanceBytes = readFileSync(join(target, 'instance.json'), 'utf8');
  const installsAfterFirst = first.core.installs.length;

  // Same host, same answers: nothing is downloaded or rewritten a second time.
  const secondOut = [];
  const second = await runWizard({
    io: { stdout: (t) => secondOut.push(t), stderr: (t) => secondOut.push(t) },
    env: first.env,
    interactive: true,
    host: { ...SUPPORTED_HOST, existingInstances: [target] },
    ask: async (question) => {
      if (question.includes('Proceed')) return 'y';
      return '';
    },
    coordinatorDeps: {
      now: () => new Date('2026-12-10T12:05:00.000Z'),
      env: first.env,
      newInstanceId: () => 'inst_ffffffffffffffffffffffff',
      operationId: () => `op_${'c'.repeat(16)}_${'d'.repeat(24)}`,
      core: () => first.core.core,
      ownership: async () => ({ kind: 'absent' }),
      portState: async () => 'free',
      stage: (name, text) => `/tmp/staged-${name}-${text.length}.service`,
      run: async () => ({ code: 0, stdout: '', stderr: '' }),
    },
    coreSource: async () => CORE_SOURCE,
  });

  assert.equal(second, 0, secondOut.join(''));
  assert.equal(readFileSync(join(target, 'instance.json'), 'utf8'), instanceBytes, 'a rerun rewrote instance.json');
  assert.equal(first.core.installs.length, installsAfterFirst, 'a rerun downloaded the core again');
});

test('the printed defaults are the values the plan uses', async () => {
  const { text } = await drive({ answers: ACCEPT_ALL });
  for (const value of [
    WIZARD_DEFAULTS.managerService,
    WIZARD_DEFAULTS.coreService,
    String(WIZARD_DEFAULTS.controllerPort),
    String(WIZARD_DEFAULTS.mixedPort),
  ]) {
    assert.match(text, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${value} never appeared`);
  }
  assert.match(text, /core\s+v1\.19\.34 \(stable\)/);
});
