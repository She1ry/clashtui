/**
 * Guided setup orchestration (spec: guided-installation "Privileged changes are
 * reviewed and confirmed", "Interrupted setup resumes from verified steps").
 *
 * Digest verification, candidate pre-check and rollback belong to
 * core-maintenance.test.mjs; this file injects a fake core so it can prove the
 * things only the coordinator decides: ordering, the confirmation gate, service
 * independence, resume-after-interruption and refusal handling.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { SetupCoordinator, SetupService, instancePaths } from '../dist/index.js';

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

const REQUEST = {
  user: 'tester',
  backend: 'systemd',
  managerService: 'clashtui-manager',
  coreService: 'mihomo-core',
  controllerPort: 19090,
  mixedPort: 7890,
  channel: 'stable',
  release: { tag: 'v1.19.34', prerelease: false, assets: [] },
};

function fakeCore(state = { installed: false, version: null }) {
  const installs = [];
  // The fake records what an install did, so a second pass can prove the
  // verified core is reused instead of downloaded again.
  const current = { ...state };
  return {
    installs,
    state: current,
    core: {
      status: () => ({
        version: current.version,
        channel: current.version === null ? null : 'stable',
        sha256: null,
        previousVersion: null,
        installedAt: null,
        binary: current.installed ? '/tmp/mihomo' : null,
        installed: current.installed,
        versions: current.installed ? [current.version] : [],
        journals: [],
      }),
      install: async (input) => {
        installs.push(input);
        current.installed = true;
        current.version = input.release.tag;
        return {
          outcome: 'installed',
          version: input.release.tag,
          previousVersion: null,
          failure: null,
          journalKept: true,
        };
      },
    },
  };
}

/** Coordinator wired to a temp target, a recorded runner and a fake core. */
function harness(options = {}) {
  const target = mkdtempSync(join(tmpdir(), 'clashtui-setup-'));
  const commands = [];
  const staged = [];
  let managerAttempts = 0;
  const core = options.core ?? fakeCore();
  const coordinator = new SetupCoordinator(options.target ?? join(target, 'default'), {
    now: () => new Date('2026-12-10T12:00:00.000Z'),
    env: { HOME: target, XDG_DATA_HOME: join(target, '.local/share') },
    host: options.host ?? SUPPORTED_HOST,
    newInstanceId: () => options.instanceId ?? 'inst_0123456789abcdef01234567',
    operationId: () => `op_${'a'.repeat(16)}_${'b'.repeat(24)}`,
    core: () => core.core,
    coreSource: options.noCoreSource
      ? undefined
      : async () => ({
          release: { tag: 'v1.19.34', prerelease: false, assets: [] },
          checksums: { 'mihomo-linux-amd64-v1.19.34.gz': 'a'.repeat(64) },
          download: async () => new Uint8Array(),
          ...(options.service === null
            ? {}
            : { service: options.service ?? { restart: async () => {}, health: async () => true } }),
        }),
    ownership: options.ownership ?? (async () => ({ kind: 'absent' })),
    portState: options.portState ?? (async () => 'free'),
    stage:
      options.stage ??
      ((name, text) => {
        staged.push({ name, text });
        return `/tmp/staged/${name}.service`;
      }),
    run:
      options.run ??
      (async (argv) => {
        commands.push(argv);
        if (options.refuseManagerOnce && argv.join(' ').includes('clashtui-manager')) {
          if (managerAttempts++ === 0) {
            return { code: 1, stdout: '', stderr: 'sudo: a password is required' };
          }
        }
        return { code: 0, stdout: '', stderr: '' };
      }),
  });
  return { target, root: options.target ?? join(target, 'default'), coordinator, commands, core, staged };
}

const request = (overrides = {}) => ({ ...REQUEST, ...overrides });

test('planning creates nothing', async () => {
  const { target, coordinator } = harness();
  const before = readdirSync(target);

  const plan = await coordinator.plan(request());

  assert.deepEqual(readdirSync(target), before, 'planning wrote into the target');
  assert.equal(existsSync(join(target, 'default')), false);
  // The plan is concrete enough to review before anything happens.
  assert.equal(plan.target, join(target, 'default'));
  assert.equal(plan.user, 'tester');
  assert.deepEqual(plan.services, { manager: 'clashtui-manager', core: 'mihomo-core' });
  assert.deepEqual(plan.endpoints, { controller: '127.0.0.1:19090', mixedPort: 7890 });
  assert.equal(plan.core.version, 'v1.19.34');
  assert.equal(plan.core.channel, 'stable');
  assert.deepEqual(plan.blockers, []);
});

test('external startup mode omits native units and supplies the exact foreground command', async () => {
  const host = {
    ...SUPPORTED_HOST,
    systemd: false,
    openrc: false,
    serviceManager: 'external',
  };
  const { target, root, coordinator, commands, staged } = harness({ host, service: null });
  const plan = await coordinator.plan(request({ backend: 'external' }));

  assert.equal(plan.backend, 'external');
  assert.deepEqual(plan.units, []);
  assert.deepEqual(plan.privilegedCommands, []);
  assert.equal(plan.steps.find((step) => step.id === 'runtime').status, 'pending');
  assert.equal(plan.steps.find((step) => step.id === 'managerUnit').status, 'manual');
  assert.match(plan.steps.find((step) => step.id === 'managerUnit').detail, /did not start or register/);

  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: false,
  });
  assert.equal(result.complete, true);
  assert.equal(result.steps.find((step) => step.id === 'runtime').status, 'complete');
  assert.match(result.steps.find((step) => step.id === 'core').detail, /foreground launcher starts it/);
  assert.equal(result.steps.find((step) => step.id === 'managerUnit').status, 'manual');
  assert.equal(result.servicesRegistered, false, 'the outer startup entry is not edited or claimed as registered');
  assert.deepEqual(commands, []);
  assert.deepEqual(staged, []);
  const instance = JSON.parse(readFileSync(join(root, 'instance.json'), 'utf8'));
  assert.equal(instance.schemaVersion, 3);
  assert.equal(instance.backend, 'external');
  assert.ok(existsSync(target));
});

test('OpenRC setup renders and runs only OpenRC service commands', async () => {
  const host = {
    ...SUPPORTED_HOST,
    systemd: false,
    openrc: true,
    serviceManager: 'openrc',
  };
  const { coordinator, commands, staged } = harness({ host });
  const plan = await coordinator.plan(request({ backend: 'openrc' }));

  assert.equal(plan.backend, 'openrc');
  assert.equal(plan.units.length, 2);
  assert.ok(plan.units.every((unit) => unit.path.startsWith('/etc/init.d/')));
  assert.ok(plan.units.every((unit) => unit.text.startsWith('#!/sbin/openrc-run')));
  assert.ok(plan.privilegedCommands.some((argv) => argv.includes('rc-update')));
  assert.ok(plan.privilegedCommands.some((argv) => argv.includes('rc-service')));
  assert.ok(plan.privilegedCommands.every((argv) => !argv.includes('systemctl')));

  const result = await coordinator.apply(plan, { confirmed: true, allowAdministration: true });
  assert.equal(result.complete, true);
  assert.equal(result.servicesRegistered, true);
  assert.ok(commands.some((argv) => argv.join(' ').includes('rc-update add')));
  assert.ok(commands.some((line) => line.includes('rc-service') && line.includes('start')));
  assert.equal(staged.length, 2);
});

test('a plan lists both units separately and never a TUN or proxy change', async () => {
  const { coordinator } = harness();
  const plan = await coordinator.plan(request());

  const units = plan.steps.filter((step) => step.privileged);
  assert.deepEqual(units.map((step) => step.id), ['managerUnit', 'coreUnit']);
  const all = JSON.stringify(plan.privilegedCommands);
  assert.match(all, /clashtui-manager\.service/);
  assert.match(all, /mihomo-core\.service/);
  // Independent lifecycles: each unit is installed on its own row.
  const managerUnit = units.find((step) => step.id === 'managerUnit').commands;
  const coreUnit = units.find((step) => step.id === 'coreUnit').commands;
  assert.equal(
    managerUnit.some((argv) => argv.some((token) => token.includes('mihomo-core'))),
    false,
    'registering the manager also touches the core unit',
  );
  assert.equal(
    coreUnit.some((argv) => argv.some((token) => token.includes('clashtui-manager'))),
    false,
    'registering the core also touches the manager unit',
  );
  for (const forbidden of ['tun', 'system-proxy', 'gsettings', 'http_proxy', 'iptables']) {
    assert.ok(!all.toLowerCase().includes(forbidden), `plan contains a ${forbidden} action`);
  }
  // Stopping another service is never part of registration.
  assert.equal(
    plan.privilegedCommands.some((argv) => argv.includes('stop') || argv.includes('kill')),
    false,
    'registration stops or kills something',
  );
});

test('apply does nothing at all before confirmation', async () => {
  const { target, coordinator, commands, core } = harness();
  const plan = await coordinator.plan(request());

  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: false, allowAdministration: true }),
    (error) => error.code === 'confirmation_required',
  );

  assert.equal(existsSync(join(target, 'default')), false);
  assert.deepEqual(commands, []);
  assert.deepEqual(core.installs, []);
});

test('a confirmed plan runs instance, core and both units in order', async () => {
  const { target, coordinator, commands, core } = harness();
  const plan = await coordinator.plan(request());

  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  assert.equal(result.complete, true, JSON.stringify(result.steps));
  assert.deepEqual(result.unfinished, []);
  assert.equal(result.instanceReady, true);
  assert.equal(result.coreReady, true);
  assert.equal(result.servicesRegistered, true);

  // Real files, private modes.
  const root = join(target, 'default');
  assert.ok(existsSync(join(root, 'instance.json')));
  const state = JSON.parse(readFileSync(join(root, 'state', 'current.json'), 'utf8'));
  assert.equal(state.schemaVersion, 2);
  assert.equal(result.steps.find((step) => step.id === 'core').status, 'complete');
  assert.equal(core.installs.length, 1);
  assert.equal(core.installs[0].channel, 'stable');

  // The privileged sequence is exactly what the plan promised, in order.
  assert.deepEqual(
    commands.map((argv) => argv.slice(0, 3).join(' ')),
    [
      'sudo install -m',
      'sudo systemctl daemon-reload',
      'sudo systemctl enable',
      'sudo install -m',
      'sudo systemctl daemon-reload',
      'sudo systemctl enable',
    ],
  );
});

test('the staged unit is the rendered text, not a placeholder', async () => {
  const { coordinator, staged } = harness();
  const plan = await coordinator.plan(request());
  await coordinator.apply(plan, { confirmed: true, allowAdministration: true });

  assert.equal(staged.length, 2, 'only the two units should be staged');
  assert.deepEqual(staged.map((entry) => entry.name), ['clashtui-manager', 'mihomo-core']);
  for (const entry of staged) {
    assert.ok(entry.text.length > 0, `${entry.name} was staged empty`);
    assert.match(entry.text, /^\[Unit\]$/m);
    assert.match(entry.text, /^User=tester$/m, `${entry.name} unit does not pin the run user`);
    assert.match(entry.text, /^ExecStart=/m, `${entry.name} unit has no ExecStart`);
  }
  // The two roles stay independent, and each ExecStart can actually run.
  assert.notEqual(staged[0].text, staged[1].text);
  assert.match(staged[0].text, /ExecStart=.*main\.js.*--instance/m, 'manager ExecStart cannot start the daemon');
  assert.match(staged[1].text, /bin\/current\/mihomo/);
  for (const token of ['-d', '-f', 'runtime', 'runtime/current']) {
    assert.ok(staged[1].text.includes(token), `core ExecStart omits ${token}`);
  }
  assert.doesNotMatch(staged[0].text, /mihomo-core/);
  assert.doesNotMatch(staged[1].text, /clashtui-manager/);
});

test('declining the privileged step keeps the user-level work and says what is unfinished', async () => {
  const { target, coordinator } = harness({
    run: async () => ({
      code: 1,
      stdout: '',
      stderr: 'sudo: a terminal is required to read the password',
    }),
  });
  const plan = await coordinator.plan(request());

  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  assert.equal(result.complete, false);
  assert.equal(result.instanceReady, true, 'the instance was thrown away');
  assert.equal(result.coreReady, true, 'the core was thrown away');
  assert.equal(result.servicesRegistered, false);
  const manager = result.steps.find((step) => step.id === 'managerUnit');
  assert.equal(manager.status, 'declined');
  assert.match(manager.detail, /administrator permission/);
  // The decline stops the sequence: the second unit was never attempted.
  assert.equal(result.steps.find((step) => step.id === 'coreUnit').status, 'pending');
  assert.deepEqual(result.unfinished, ['managerUnit', 'coreUnit']);
  assert.ok(existsSync(join(target, 'default', 'instance.json')));
});

test('an interrupted setup resumes by reusing verified steps', async () => {
  const { target, coordinator, core } = harness({ refuseManagerOnce: true,

  });

  const first = await coordinator.apply(await coordinator.plan(request()), {
    confirmed: true,
    allowAdministration: true,
  });
  assert.equal(first.complete, false);
  const instanceFile = join(target, 'default', 'instance.json');
  const instanceBytes = readFileSync(instanceFile, 'utf8');
  const coreCallsAfterFirst = core.installs.length;

  // Same coordinator, now allowed to administer: only the units remain.
  const second = await coordinator.apply(await coordinator.plan(request()), {
    confirmed: true,
    allowAdministration: true,
  });

  assert.equal(second.complete, true, JSON.stringify(second.steps));
  assert.equal(readFileSync(instanceFile, 'utf8'), instanceBytes, 'instance.json was rewritten');
  assert.equal(core.installs.length, coreCallsAfterFirst, 'the verified core was downloaded again');
  assert.equal(
    second.steps.find((step) => step.id === 'instance').detail,
    `reusing the verified instance at ${join(target, 'default')}`,
  );
});

test('a rerun in a new process adopts the recorded instance instead of demanding an empty target', async () => {
  const first = harness();
  const { root } = first;
  const a = await first.coordinator.apply(await first.coordinator.plan(request()), {
    confirmed: true,
    allowAdministration: true,
  });
  assert.equal(a.complete, true, JSON.stringify(a.steps));
  const instanceFile = join(root, 'instance.json');
  const instanceBytes = readFileSync(instanceFile, 'utf8');

  // A second process generates a different id; the directory decides, not the guess.
  const second = harness({ target: root, instanceId: 'inst_ffffffffffffffffffffffff' });
  const plan = await second.coordinator.plan(request());
  assert.equal(plan.steps.find((step) => step.id === 'instance').status, 'complete');
  assert.match(plan.steps.find((step) => step.id === 'instance').detail, /reusing the verified instance/);
  assert.deepEqual(plan.blockers, []);

  const b = await second.coordinator.apply(plan, { confirmed: true, allowAdministration: true });
  assert.equal(b.complete, true, JSON.stringify(b.steps));
  assert.equal(readFileSync(instanceFile, 'utf8'), instanceBytes, 'a rerun rewrote instance.json');
  assert.equal(
    JSON.parse(readFileSync(instanceFile, 'utf8')).instanceId,
    'inst_0123456789abcdef01234567',
    'the rerun adopted a new identity',
  );
});

test('a rerun that changes a recorded value is blocked rather than rewritten', async () => {
  const first = harness();
  const { root } = first;
  await first.coordinator.apply(await first.coordinator.plan(request()), {
    confirmed: true,
    allowAdministration: true,
  });
  const instanceFile = join(root, 'instance.json');
  const instanceBytes = readFileSync(instanceFile, 'utf8');

  const second = harness({ target: root, instanceId: 'inst_ffffffffffffffffffffffff' });
  const plan = await second.coordinator.plan(request({ coreService: 'renamed-core', mixedPort: 7891 }));

  assert.match(plan.blockers.join('\n'), /already records core service 'mihomo-core'/);
  assert.match(plan.blockers.join('\n'), /mixed port 7890/);
  assert.match(plan.blockers.join('\n'), /choose another directory/);
  assert.equal(plan.steps.find((step) => step.id === 'instance').status, 'blocked');

  await assert.rejects(
    () => second.coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(second.commands, [], 'a blocked rerun ran a privileged command');
  assert.equal(readFileSync(instanceFile, 'utf8'), instanceBytes, 'a blocked rerun rewrote the instance');
});

test('a target holding retired-runtime files is blocked and its bytes stay untouched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clashtui-legacy-target-'));
  const legacy = {
    [join(dir, 'config.yaml')]: 'profiles:\n  - keep: me\n',
    [join(dir, 'clashtui.db')]: 'cur_profile: keep\n',
  };
  for (const [path, text] of Object.entries(legacy)) writeFileSync(path, text, { mode: 0o600 });
  mkdirSync(join(dir, 'mihomo'), { recursive: true });
  const { coordinator, commands, core } = harness({ target: dir });

  const plan = await coordinator.plan(request());
  assert.match(plan.blockers.join('\n'), /retired-runtime files/);
  assert.match(plan.blockers.join('\n'), /not imported, changed or deleted/);
  assert.equal(plan.steps.find((step) => step.id === 'instance').status, 'blocked');
  assert.match(plan.steps.find((step) => step.id === 'instance').detail, /retired-runtime files present/);

  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, [], 'a blocked target still ran a privileged command');
  assert.deepEqual(core.installs, [], 'a blocked target still downloaded a core');
  assert.equal(existsSync(join(dir, 'instance.json')), false, 'setup initialised a directory full of old data');
  for (const [path, text] of Object.entries(legacy)) {
    assert.equal(readFileSync(path, 'utf8'), text, `${path} was rewritten`);
    assert.equal(statSync(path).mode & 0o777, 0o600, `${path} permissions changed`);
  }
  assert.deepEqual(readdirSync(join(dir, 'mihomo')), [], 'the old mihomo tree was populated');
});

test('the commands setup actually runs touch only its own units and nothing else', async () => {
  const { coordinator, commands } = harness();
  const plan = await coordinator.plan(request());
  const result = await coordinator.apply(plan, { confirmed: true, allowAdministration: true });
  assert.equal(result.complete, true, JSON.stringify(result.steps));
  assert.ok(commands.length > 0, 'setup claimed success without running anything');

  const ownUnits = ['clashtui-manager.service', 'mihomo-core.service'];
  for (const argv of commands) {
    const line = argv.join(' ');
    assert.equal(argv[0], 'sudo', `a privileged step ran without sudo: ${line}`);
    // Only our two unit names may appear anywhere in a privileged command.
    for (const token of argv.slice(1)) {
      if (/\.service$/.test(token)) {
        // Both the staged copy and the installed unit are named after our own units.
        assert.ok(ownUnits.includes(basename(token)), `an unrelated unit was addressed: ${line}`);
      }
      if (token.startsWith('/etc/systemd/system/')) {
        assert.ok(
          ownUnits.some((unit) => token === join('/etc/systemd/system', unit)),
          `a unit file outside our two units was written: ${line}`,
        );
      }
    }
    // No lifecycle action against anything, and no host-level change at all.
    assert.equal(
      argv.some((token) => ['stop', 'kill', 'disable', 'mask', 'unmask', 'preset', 'revert', 'link', 'edit', 'set-property', 'daemon-reexec'].includes(token)),
      false,
      `setup changed a lifecycle it does not own: ${line}`,
    );
    for (const forbidden of ['tun', 'ip-proto', 'ip rule', 'iptables', 'gsettings', 'http_proxy', 'sysctl', 'nmcli', 'resolvectl']) {
      assert.ok(!line.toLowerCase().includes(forbidden), `setup touched host networking: ${line}`);
    }
    assert.ok(!/\b(rm|mv|rmdir|unlink|dd)\b/.test(line), `setup removed or moved something: ${line}`);
  }
  // Enabling our own units is the only systemctl verb used, plus daemon-reload.
  const verbs = new Set(commands.filter((argv) => argv.includes('systemctl')).map((argv) => argv[2]));
  assert.deepEqual([...verbs].sort(), ['daemon-reload', 'enable'], 'setup ran unexpected systemctl verbs');
});

test('declining sudo attempts nothing further and never reaches for another unit', async () => {
  const seen = [];
  const { coordinator } = harness({
    run: async (argv) => {
      seen.push(argv.join(' '));
      return { code: 1, stdout: '', stderr: 'sudo: a terminal is required to read the password' };
    },
  });
  const plan = await coordinator.plan(request());
  const result = await coordinator.apply(plan, { confirmed: true, allowAdministration: true });

  assert.equal(result.complete, false);
  assert.deepEqual(result.unfinished, ['managerUnit', 'coreUnit']);
  assert.equal(seen.length, 1, `setup kept trying after a refusal: ${seen.join(' | ')}`);
  assert.match(seen[0], /clashtui-manager\.service/);
});

test('an ambiguous unit owner blocks the plan instead of adopting it', async () => {
  const { coordinator, commands } = harness({
    ownership: async (unit) =>
      unit === 'mihomo-core.service'
        ? {
            kind: 'known',
            ownership: {
              unit,
              loadState: 'loaded',
              activeState: 'active',
              unitFileState: '',
              mainPid: 4242,
              ambiguous: true,
              execStart: '/usr/bin/mihomo -d /srv/other -f /srv/other/config.yaml',
            },
          }
        : { kind: 'absent' },
  });

  const plan = await coordinator.plan(request());
  assert.match(
    plan.blockers.join('\n'),
    /mihomo-core\.service ownership is ambiguous/,
  );
  assert.equal(plan.steps.find((step) => step.id === 'coreUnit').status, 'blocked');

  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, [], 'a blocked plan still ran a command');
});

test('an occupied mixed port offers another port and never kills the owner', async () => {
  const { coordinator, commands } = harness({ portState: async () => 'occupied' });
  const plan = await coordinator.plan(request());

  assert.match(plan.blockers.join('\n'), /mixed port 7890/);
  assert.match(plan.blockers.join('\n'), /choose another port or exit/);
  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, []);
});

test('the controller port is probed as well as the mixed port', async () => {
  const { coordinator } = harness({
    portState: async (port) => (port === 19090 ? 'occupied' : 'free'),
  });
  const plan = await coordinator.plan(request());

  assert.match(plan.blockers.join('\n'), /controller port 19090/);
  assert.deepEqual(
    plan.conflicts.filter((conflict) => conflict.kind === 'port').map((conflict) => conflict.port),
    [19090],
  );
});

test('setup rechecks current-environment ports before its first write', async () => {
  let occupied = false;
  const { root, coordinator, commands, core, staged } = harness({
    portState: async () => occupied ? 'occupied' : 'free',
  });
  const plan = await coordinator.plan(request());
  assert.deepEqual(plan.blockers, []);
  occupied = true;

  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  assert.equal(result.complete, false);
  assert.equal(result.instanceReady, false);
  assert.match(result.steps.find((step) => step.id === 'preflight').detail, /now has a listener/);
  assert.equal(existsSync(root), false, 'a port conflict appeared after planning but before any instance write');
  assert.deepEqual(core.installs, [], 'a conflict must stop before downloading the core');
  assert.deepEqual(commands, [], 'a conflict must stop before service commands');
  assert.deepEqual(staged, [], 'a conflict must stop before staging units');
});

test('a port whose state cannot be read blocks the plan instead of counting as free', async () => {
  const { coordinator, commands } = harness({ portState: async () => 'unknown' });
  const plan = await coordinator.plan(request());

  assert.match(plan.blockers.join('\n'), /could not be checked on this host/);
  assert.equal(plan.conflicts.every((conflict) => conflict.state === 'unknown'), true);
  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, []);
});

test('an ownership probe that cannot answer blocks the plan instead of assuming the name is free', async () => {
  const { coordinator, commands } = harness({
    ownership: async (unit) => ({ kind: 'unknown', reason: `systemctl show ${unit} exited 1` }),
  });
  const plan = await coordinator.plan(request());

  assert.match(plan.blockers.join('\n'), /clashtui-manager\.service ownership could not be determined/);
  assert.match(plan.blockers.join('\n'), /mihomo-core\.service ownership could not be determined/);
  assert.equal(plan.conflicts.filter((conflict) => conflict.kind === 'service').length, 2);
  assert.equal(plan.steps.find((step) => step.id === 'managerUnit').status, 'blocked');
  assert.equal(plan.steps.find((step) => step.id === 'coreUnit').status, 'blocked');

  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, []);
});

test('an enabled and active unit that runs something else is never adopted', async () => {
  const { coordinator, commands } = harness({
    ownership: async (unit) => ({
      kind: 'known',
      ownership: {
        unit,
        loadState: 'loaded',
        activeState: 'active',
        unitFileState: 'enabled',
        mainPid: 4242,
        ambiguous: false,
        execStart: '/usr/bin/mihomo -d /srv/other -f /srv/other/config.yaml',
      },
    }),
  });
  const plan = await coordinator.plan(request());

  assert.match(plan.blockers.join('\n'), /already defined for something else/);
  assert.equal(plan.steps.find((step) => step.id === 'coreUnit').status, 'blocked');
  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, []);
});

test('an enabled and active unit that runs this instance completes the step and owns its ports', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-setup-own-'));
  const paths = instancePaths(root);
  const setup = new SetupService(root);
  setup.apply(setup.planNew({
    instanceId: 'inst_0123456789abcdef01234567',
    user: 'tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'mihomo-core' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  }));
  const managerExec = `${process.execPath} ${fileURLToPath(
    new URL('../dist/daemon/main.js', import.meta.url),
  )} --instance=${root}`;
  const coreExec = `${paths.binCurrent}/mihomo -d ${paths.runtimeDir} -f ${paths.runtimeCurrent}`;
  const { coordinator } = harness({
    target: root,
    // A rerun against a live instance: its own core holds both endpoints.
    portState: async () => 'occupied',
    ownership: async (unit) => ({
      kind: 'known',
      ownership: {
        unit,
        loadState: 'loaded',
        activeState: 'active',
        unitFileState: 'enabled',
        mainPid: 4242,
        ambiguous: false,
        execStart: unit.startsWith('clashtui-manager') ? managerExec : coreExec,
      },
    }),
  });

  const plan = await coordinator.plan(request());

  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.steps.find((step) => step.id === 'managerUnit').status, 'complete');
  assert.equal(plan.steps.find((step) => step.id === 'coreUnit').status, 'complete');
  assert.deepEqual(plan.conflicts, []);
});

test('setup blocks runtime pointer repair while this instance has active services', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-setup-active-runtime-'));
  const paths = instancePaths(root);
  const setup = new SetupService(root);
  setup.apply(setup.planNew({
    instanceId: 'inst_0123456789abcdef01234567',
    user: 'tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'mihomo-core' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
  }));
  const managerExec = `${process.execPath} ${fileURLToPath(new URL('../dist/daemon/main.js', import.meta.url))} --instance=${root}`;
  const coreExec = `${paths.binCurrent}/mihomo -d ${paths.runtimeDir} -f ${paths.runtimeCurrent}`;
  unlinkSync(paths.runtimeCurrent);
  const { coordinator, commands } = harness({
    target: root,
    ownership: async (unit) => ({
      kind: 'known',
      ownership: {
        unit,
        loadState: 'loaded',
        activeState: 'active',
        unitFileState: 'enabled',
        mainPid: 4242,
        ambiguous: false,
        execStart: unit.startsWith('clashtui-manager') ? managerExec : coreExec,
      },
    }),
  });

  const plan = await coordinator.plan(request());

  assert.ok(plan.blockers.some((detail) => detail.includes('stop this instance')));
  assert.equal(plan.steps.find((step) => step.id === 'runtime').status, 'blocked');
  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, []);
});

test('an unsupported host reports the missing requirements and creates nothing', async () => {
  const { target, coordinator, commands, core } = harness({
    host: { ...SUPPORTED_HOST, platform: 'win32', arch: 'ppc64', supported: false, missing: ['linux', 'architecture'] },
  });

  const plan = await coordinator.plan(request());
  assert.equal(plan.steps.find((step) => step.id === 'preflight').status, 'blocked');
  assert.match(plan.steps.find((step) => step.id === 'preflight').detail, /unsupported: linux, architecture/);
  assert.ok(plan.blockers.some((line) => line.includes('requirement not met: linux')));

  await assert.rejects(
    () => coordinator.apply(plan, { confirmed: true, allowAdministration: true }),
    (error) => error.code === 'blocked',
  );
  assert.deepEqual(commands, [], 'an unsupported host still ran a command');
  assert.deepEqual(core.installs, [], 'an unsupported host still downloaded a core');
  assert.equal(existsSync(join(target, 'default')), false);
});

test('a failing core install keeps the existing binary and stops before services', async () => {
  const failingCore = {
    installs: [],
    core: {
      status: () => ({
      version: '1.18.0',
      channel: 'stable',
      sha256: null,
      previousVersion: null,
      installedAt: null,
      binary: '/tmp/mihomo',
      installed: true,
        versions: ['1.18.0'],
        journals: [],
      }),
      install: async () => ({
      outcome: 'failed_unchanged',
      version: null,
      previousVersion: '1.18.0',
        failure: { code: 'digest_mismatch', message: 'asset digest does not match the trusted value' },
        journalKept: true,
      }),
    },
  };
  const { coordinator, commands } = harness({ core: failingCore });
  // Force the core step to run even though a core is present.
  coordinator.plan = async (req) => {
    const plan = await SetupCoordinator.prototype.plan.call(coordinator, req);
    return {
      ...plan,
      steps: plan.steps.map((step) =>
        step.id === 'core' ? { ...step, status: 'pending' } : step,
      ),
    };
  };

  const plan = await coordinator.plan(request());
  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  assert.equal(result.complete, false);
  const coreStep = result.steps.find((step) => step.id === 'core');
  assert.equal(coreStep.status, 'failed');
  assert.match(coreStep.detail, /digest does not match/);
  assert.deepEqual(commands, [], 'services were registered after a failed core');
  assert.deepEqual(result.unfinished, ['core', 'managerUnit', 'coreUnit']);
});

test('no verified release source means no download and a blocked step', async () => {
  const { coordinator, core } = harness({ noCoreSource: true });
  const plan = await coordinator.plan(request());
  const result = await coordinator.apply(plan, {
    confirmed: true,
    allowAdministration: true,
  });

  assert.equal(result.coreReady, false);
  assert.equal(result.steps.find((step) => step.id === 'core').status, 'blocked');
  assert.deepEqual(core.installs, []);
  // The instance was still created, because that part is user-level and safe.
  assert.equal(result.instanceReady, true);
});
