/**
 * v2 CLI -> daemon application routes, envelopes and exit codes (9.2/9.3).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  ApplicationError,
  createApplicationRouter,
  emptyStateV2,
  readStateV2,
  run,
  serializeInstance,
  serializeStateV2,
  startDaemon,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';
const INSTANCE_ID = 'inst_0123456789abcdef01234567';
const PROFILE = 'prof_111111111111111111111111';

function tempDirs(label) {
  return {
    root: mkdtempSync(join(tmpdir(), `clashtui-cli-ipc-${label}-`)),
    runtime: mkdtempSync(join(tmpdir(), `clashtui-cli-ipc-rt-${label}-`)),
  };
}

function seed(root) {
  const instance = {
    schemaVersion: 2,
    instanceId: INSTANCE_ID,
    user: 'tester',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'mihomo-core' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: NOW,
  };
  writeFileSync(join(root, 'instance.json'), serializeInstance(instance), {
    mode: 0o600,
  });
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2(emptyStateV2(NOW)),
    { mode: 0o600 },
  );
  return instance;
}

function capture() {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    io: {
      stdout: (text) => {
        out.stdout += text;
      },
      stderr: (text) => {
        out.stderr += text;
      },
    },
  };
}

async function withDaemon(label, application, fn) {
  const { root, runtime } = tempDirs(label);
  seed(root);
  const daemon = await startDaemon({
    instanceRoot: root,
    env: { XDG_RUNTIME_DIR: runtime },
    now: () => new Date(NOW),
    application,
  });
  try {
    return await fn({ root, runtime, daemon });
  } finally {
    await daemon.stop();
  }
}

const envFor = (root, runtime) => ({
  CLASHTUI_INSTANCE: root,
  XDG_RUNTIME_DIR: runtime,
});

test('v2 reads and writes travel through the daemon application routes', async () => {
  const calls = [];
  const application = {
    async dispatch(method, path, body) {
      calls.push({ method, path, body });
      if (path === '/profiles/alpha') {
        return { profileId: PROFILE, name: 'alpha', source: 'url' };
      }
      if (path === `/profiles/${PROFILE}/settings` && method === 'POST') {
        return { saved: body, revision: 4 };
      }
      if (path === '/profiles' && method === 'GET') {
        return [{ profileId: PROFILE, name: 'alpha' }];
      }
      if (path === '/proxies/select') {
        return { group: body.group, node: body.node, verified: true };
      }
      if (path === '/proxies/test') {
        return { operationId: `op_${'a'.repeat(16)}_${'b'.repeat(24)}`, state: 'accepted' };
      }
      return {};
    },
  };
  await withDaemon('routes', application, async ({ root, runtime }) => {
    const env = envFor(root, runtime);
    const show = capture();
    assert.equal(
      await run(
        ['--instance=' + root, 'profile', 'show', '--name', 'alpha', '--json'],
        show.io,
        { env },
      ),
      0,
    );
    const shown = JSON.parse(show.out.stdout);
    assert.equal(shown.schemaVersion, 1);
    assert.equal(shown.ok, true);
    assert.equal(shown.data.name, 'alpha');

    const settings = capture();
    assert.equal(
      await run(
        [
          `--instance=${root}`,
          'settings',
          '--profile',
          PROFILE,
          '--json',
          'set',
          '--key',
          'mode',
          '--value',
          'global',
        ],
        settings.io,
        { env },
      ),
      0,
    );
    assert.equal(calls.some((call) => call.method === 'POST' && call.body.key === 'mode'), true);

    const accepted = capture();
    assert.equal(
      await run(
        ['--instance=' + root, 'proxy', '--json', 'test', '--group', 'PROXY'],
        accepted.io,
        { env },
      ),
      0,
    );
    assert.equal(JSON.parse(accepted.out.stdout).data.state, 'accepted');

    const status = capture();
    assert.equal(
      await run(['--instance=' + root, 'status', '--json'], status.io, { env }),
      0,
    );
    const statusJson = JSON.parse(status.out.stdout);
    assert.equal(statusJson.data.instance.instanceId, INSTANCE_ID);
  });
});

test('application errors become one JSON envelope and a business exit code', async () => {
  const application = {
    async dispatch(_method, path) {
      if (path === '/profiles/missing') {
        throw new ApplicationError('not_found', 'profile missing is not present');
      }
      return {};
    },
  };
  await withDaemon('errors', application, async ({ root, runtime }) => {
    const result = capture();
    const code = await run(
      ['--instance=' + root, 'profile', 'show', '--name', 'missing', '--json'],
      result.io,
      { env: envFor(root, runtime) },
    );
    assert.equal(code, 1);
    const envelope = JSON.parse(result.out.stdout);
    assert.equal(envelope.schemaVersion, 1);
    assert.equal(envelope.ok, false);
    assert.equal(envelope.error.code, 'not_found');
    assert.equal(result.out.stdout.trim().split('\n')[0], '{');
  });
});

test('a missing daemon exits 4 without any disk-write fallback', async () => {
  const { root, runtime } = tempDirs('unavailable');
  seed(root);
  const result = capture();
  const code = await run(
    ['--instance=' + root, 'status', '--json'],
    result.io,
    { env: envFor(root, runtime) },
  );
  assert.equal(code, 4);
  const envelope = JSON.parse(result.out.stdout);
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'daemon_unavailable');
});

test('operations list and unknown-operation queries use the daemon store', async () => {
  const application = { async dispatch() { return {}; } };
  await withDaemon('operations', application, async ({ root, runtime }) => {
    const env = envFor(root, runtime);
    const list = capture();
    assert.equal(
      await run(
        ['--instance=' + root, 'operations', '--json', 'list'],
        list.io,
        { env },
      ),
      0,
    );
    const listed = JSON.parse(list.out.stdout);
    assert.deepEqual(listed.data.operations, []);

    const unknown = capture();
    const code = await run(
      [
        '--instance=' + root,
        'operations',
        '--json',
        'show',
        '--id',
        `op_${'c'.repeat(16)}_${'d'.repeat(24)}`,
      ],
      unknown.io,
      { env },
    );
    assert.equal(code, 1);
    assert.equal(JSON.parse(unknown.out.stdout).error.code, 'operation_not_found');
  });
});


test('the production router serves profile, settings, schedule, override and doctor routes', async () => {
  const { root, runtime } = tempDirs('router');
  seed(root);
  const statePath = join(root, 'state', 'current.json');
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  state.profiles = {
    [PROFILE]: {
      profileId: PROFILE,
      name: 'alpha',
      source: { kind: 'url', fingerprint: 'b'.repeat(64) },
      sourceRevision: 1,
      override: { kind: 'none', assetId: null },
      settings: {},
      selections: {},
      schedule: {
        enabled: false,
        intervalSeconds: null,
        nextDueAt: null,
        lastAttemptAt: null,
        lastSuccessAt: null,
        failureCount: 0,
      },
      metadata: {
        quota: null,
        fetchedAt: NOW,
        etag: null,
        lastModified: null,
        lastApplyAt: null,
      },
      saved: null,
      apply: { kind: 'saved' },
    },
  };
  writeFileSync(statePath, JSON.stringify(state, null, 2), { mode: 0o600 });
  const application = createApplicationRouter(root, {
    controllerSecret: 'controller-secret',
    now: () => new Date(NOW),
  });
  const daemon = await startDaemon({
    instanceRoot: root,
    env: { XDG_RUNTIME_DIR: runtime },
    now: () => new Date(NOW),
    application,
  });
  try {
    const env = envFor(root, runtime);
    const runCommand = async (args) => {
      const captured = capture();
      const code = await run(args, captured.io, { env });
      return { code, ...captured.out };
    };

    const show = await runCommand([
      '--instance=' + root,
      'profile',
      'show',
      '--name',
      'alpha',
      '--json',
    ]);
    assert.equal(show.code, 0);
    assert.equal(JSON.parse(show.stdout).data.settings.mode, undefined);

    const set = await runCommand([
      '--instance=' + root,
      'settings',
      '--profile',
      PROFILE,
      '--json',
      'set',
      '--key',
      'mode',
      '--value',
      'global',
    ]);
    assert.equal(set.code, 0, set.stderr);
    assert.equal(readStateV2(statePath).profiles[PROFILE].settings.mode, 'global');

    const schedule = await runCommand([
      '--instance=' + root,
      'schedule',
      '--profile',
      PROFILE,
      '--json',
      'set',
      '--interval',
      '600',
    ]);
    assert.equal(schedule.code, 0, schedule.stderr);
    assert.equal(readStateV2(statePath).profiles[PROFILE].schedule.intervalSeconds, 600);

    // Regression: a DELETE edit sends `expectedRevision` as a query parameter.
    // A doubled "?" made the daemon read a parameter named "?expectedRevision"
    // and refuse every disable with "schedule disable requires expectedRevision".
    const disabled = await runCommand([
      '--instance=' + root,
      'schedule',
      '--profile',
      PROFILE,
      '--json',
      'disable',
    ]);
    assert.equal(disabled.code, 0, disabled.stderr);
    assert.equal(readStateV2(statePath).profiles[PROFILE].schedule.enabled, false);

    const plain = join(root, 'plain.yaml');
    writeFileSync(plain, 'mode: global\n');
    const imported = await runCommand([
      '--instance=' + root,
      'override',
      '--profile',
      PROFILE,
      '--json',
      'import',
      '--kind',
      'plain',
      '--file',
      plain,
    ]);
    assert.equal(imported.code, 0, imported.stderr);
    const asset = JSON.parse(imported.stdout).data.assetId;
    assert.match(asset, /^[0-9a-f]{64}$/);

    const list = await runCommand([
      '--instance=' + root,
      'override',
      '--profile',
      PROFILE,
      '--json',
      'list',
    ]);
    assert.equal(JSON.parse(list.stdout).data.assets.length > 0, true);

    const doctor = await runCommand([
      '--instance=' + root,
      'doctor',
      '--json',
    ]);
    assert.equal(doctor.code, 0);
    assert.equal(
      JSON.parse(doctor.stdout).data.checks.some((check) => check.id === 'state'),
      true,
    );

    const proxies = await runCommand([
      '--instance=' + root,
      'proxy',
      '--json',
      'list',
    ]);
    assert.equal(proxies.code, 4, 'missing controller capability is a permission/availability exit');
  } finally {
    await daemon.stop();
  }
});


test('mode, service and core commands use the application router', async () => {
  const { root, runtime } = tempDirs('mode-service');
  seed(root);
  const calls = [];
  let mode = 'rule';
  const application = createApplicationRouter(root, {
    controllerSecret: 'secret',
    now: () => new Date(NOW),
    controllerClient: {
      getProxies: async () => ({}),
      selectProxy: async () => {},
      testProxyDelay: async () => 10,
      getMode: async () => mode,
      setMode: async (next) => {
        calls.push(['setMode', next]);
        mode = next;
      },
    },
    service: {
      control: async (operation) => {
        calls.push(['service', operation]);
        return { service: operation, state: 'succeeded' };
      },
    },
    core: {
      dispatch: async (operation, body) => {
        calls.push(['core', operation, body]);
        return { core: operation, state: 'succeeded' };
      },
    },
  });
  const daemon = await startDaemon({
    instanceRoot: root,
    env: { XDG_RUNTIME_DIR: runtime },
    now: () => new Date(NOW),
    application,
  });
  try {
    const env = envFor(root, runtime);
    const runCommand = async (args) => {
      const captured = capture();
      const code = await run(args, captured.io, { env });
      return { code, ...captured.out };
    };
    const set = await runCommand(['--instance=' + root, 'mode', '--json', 'global']);
    assert.equal(set.code, 0, set.stderr);
    assert.deepEqual(calls[0], ['setMode', 'global']);
    const query = await runCommand(['--instance=' + root, 'mode', '--json']);
    assert.equal(JSON.parse(query.stdout).data.mode, 'global');

    const service = await runCommand(['--instance=' + root, 'service', 'start']);
    assert.equal(service.code, 0, service.stderr);
    assert.deepEqual(calls[1], ['service', 'start']);

    const core = await runCommand(['--instance=' + root, 'core', '--json', 'status']);
    assert.equal(core.code, 0, core.stderr);
    assert.equal(calls[2][0], 'core');
    assert.equal(calls[2][1], 'status');
  } finally {
    await daemon.stop();
  }
});

test('daemon start and stop drive the manager unit, never the core', async () => {
  // A manager cannot start or stop itself over its own control socket, so these
  // verbs run against the service backend instead of an IPC route. They used to
  // be posted to `/v1/app/daemon/stop|start`, which the daemon never served.
  const { root } = tempDirs('daemon-control');
  seed(root);
  const calls = [];
  const managerControl = async ({ instance, operation }) => {
    calls.push({
      manager: instance.services.manager,
      core: instance.services.core,
      operation,
    });
  };

  const stop = capture();
  assert.equal(
    await run(['--instance=' + root, 'daemon', 'stop'], stop.io, {
      managerControl,
    }),
    0,
    stop.out.stderr,
  );
  assert.match(stop.out.stdout, /clashtui-manager: stopped/);
  assert.match(stop.out.stdout, /core is untouched/);

  const start = capture();
  assert.equal(
    await run(['--instance=' + root, 'daemon', 'start'], start.io, {
      managerControl,
    }),
    0,
    start.out.stderr,
  );

  assert.deepEqual(calls, [
    { manager: 'clashtui-manager', core: 'mihomo-core', operation: 'stop' },
    { manager: 'clashtui-manager', core: 'mihomo-core', operation: 'start' },
  ]);
  assert.ok(
    calls.every((call) => call.manager === 'clashtui-manager'),
    'the core unit is never addressed',
  );
});

test('daemon stop refuses when the unit does not own the serving manager', async () => {
  // A manual manager answers on the socket while the unit is inactive. Stopping
  // an inactive unit succeeds without touching that process, and the command
  // used to print "stopped" anyway.
  const application = { async dispatch() { return {}; } };
  await withDaemon('daemon-control-mismatch', application, async ({ root, runtime }) => {
    const calls = [];
    const captured = capture();
    const code = await run(['--instance=' + root, 'daemon', 'stop'], captured.io, {
      env: envFor(root, runtime),
      managerMainPid: async () => null,
      managerControl: async ({ operation }) => {
        calls.push(operation);
      },
    });
    assert.equal(code, 4, 'a mismatched manager is not a success');
    assert.match(captured.out.stderr, /would leave that process running/);
    assert.match(captured.out.stderr, new RegExp(`pid ${String(process.pid)}`));
    assert.match(captured.out.stderr, /MainPID 0 \(not running\)/);
    assert.doesNotMatch(captured.out.stdout, /stopped/);
    assert.deepEqual(calls, [], 'the unit is never operated when it does not own the manager');
  });
});

test('daemon start accepts the manager the unit actually owns', async () => {
  const application = { async dispatch() { return {}; } };
  await withDaemon('daemon-control-own', application, async ({ root, runtime }) => {
    const calls = [];
    const captured = capture();
    const code = await run(
      ['--instance=' + root, 'daemon', 'start', '--json'],
      captured.io,
      {
        env: envFor(root, runtime),
        managerMainPid: async () => process.pid,
        managerControl: async ({ operation }) => {
          calls.push(operation);
        },
      },
    );
    assert.equal(code, 0, captured.out.stderr);
    const data = JSON.parse(captured.out.stdout).data;
    assert.equal(data.state, 'started');
    assert.equal(data.core, 'untouched');
    assert.equal(data.supervised, `pid ${String(process.pid)}`);
    assert.deepEqual(calls, ['start']);
  });
});

test('a manager control failure keeps its code and never claims success', async () => {
  const { root } = tempDirs('daemon-control-fail');
  seed(root);
  const captured = capture();
  const code = await run(['--instance=' + root, 'daemon', 'stop'], captured.io, {
    managerControl: async () => {
      const error = new Error('administrator permission is required to stop clashtui-manager');
      error.code = 'needs_administration';
      throw error;
    },
  });
  assert.equal(code, 4, 'needs_administration maps to the unavailable exit code');
  assert.match(captured.out.stderr, /administrator permission is required/);
  assert.doesNotMatch(captured.out.stdout, /stopped/);
});
