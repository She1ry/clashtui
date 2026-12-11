/**
 * Daemon lifecycle, IPC v1 and operation coordination (tasks 3.1–3.3).
 *
 * Every case uses a temporary instance root and an explicit temporary
 * XDG_RUNTIME_DIR, so no test can reach a live socket, a real controller or
 * `127.0.0.1:9090`.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  IpcClient,
  IpcClientError,
  OperationFailure,
  OperationRunner,
  OperationStore,
  serializeInstance,
  serializeStateV2,
  startDaemon,
  writePublishJournal,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';
const PROFILE_ID = 'prof_0123456789abcdef01234567';

function tempRoot(label) {
  const root = mkdtempSync(join(tmpdir(), `clashtui-daemon-${label}-`));
  const runtime = mkdtempSync(join(tmpdir(), `clashtui-daemon-rt-${label}-`));
  return { root, runtime };
}

function seedInstance(root) {
  const instance = {
    schemaVersion: 2,
    instanceId: 'inst_0123456789abcdef01234567',
    user: 'ubuntu',
    backend: 'systemd',
    services: { manager: 'clashtui-manager', core: 'clashtui-mihomo' },
    endpoints: { controller: '127.0.0.1:19090', mixedPort: 7890 },
    createdAt: NOW,
  };
  writeFileSync(join(root, 'instance.json'), serializeInstance(instance), {
    mode: 0o600,
  });
  return instance;
}

function seedState(root, revision = 3) {
  const sourceUrl = 'https://alpha.invalid/sub';
  const sourceFingerprint = createHash('sha256').update(sourceUrl).digest('hex');
  const state = {
    schemaVersion: 2,
    revision,
    activeProfileId: null,
    activeGenerationId: null,
    lastCommittedOperationId: null,
    updatedAt: NOW,
    profiles: {
      [PROFILE_ID]: {
        profileId: PROFILE_ID,
        name: 'alpha',
        source: { kind: 'url', fingerprint: sourceFingerprint },
        sourceRevision: 1,
        override: { kind: 'none', assetId: null },
        settings: {},
        selections: {},
        schedule: {
          enabled: true,
          intervalSeconds: 21600,
          nextDueAt: null,
          lastAttemptAt: null,
          lastSuccessAt: null,
        },
        metadata: {
          quota: null,
          fetchedAt: null,
          etag: null,
          lastModified: null,
          lastApplyAt: null,
        },
        saved: null,
        apply: { kind: 'saved' },
      },
    },
  };
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(join(root, 'state', 'current.json'), serializeStateV2(state), {
    mode: 0o600,
  });
  const sourceDir = join(root, 'profiles', PROFILE_ID, 'sources', '1');
  mkdirSync(sourceDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(sourceDir, 'source.yaml'), 'proxies: []\n', { mode: 0o600 });
  writeFileSync(
    join(sourceDir, 'source.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'url',
      location: sourceUrl,
      fetchedAt: NOW,
      etag: null,
      lastModified: null,
      statusCode: 200,
      contentType: 'text/yaml',
    }),
    { mode: 0o600 },
  );
  return state;
}

function operationId(epoch, tag) {
  return `op_${epoch}_${tag.toString(16).padStart(24, '0')}`;
}

const GATE_JOURNAL_OPERATION = `op_${'b'.repeat(16)}_${'c'.repeat(24)}`;

function handlers(log = []) {
  return {
    'test.wait': async (context) => {
      log.push(`start:${context.operationId}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
      return { state: 'succeeded', result: { ok: true } };
    },
    'test.block': async (context) => {
      log.push(`block:${context.operationId}`);
      await context.report('fetching');
      await new Promise((resolve, reject) => {
        if (context.signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        const timer = setTimeout(() => reject(new Error('block timed out')), 5000);
        context.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
      return { state: 'succeeded' };
    },
    'test.commit': async (context) => {
      context.enterCommitting();
      await new Promise((resolve) => setTimeout(resolve, 250));
      return { state: 'succeeded', result: { committed: true } };
    },
    'test.fail': async () => {
      throw new Error('injected handler failure');
    },
  };
}

async function start(root, runtime, extra = {}) {
  const daemon = await startDaemon({
    instanceRoot: root,
    userConfigPath: join(root, 'user-config', 'clashtui.yaml'),
    env: { XDG_RUNTIME_DIR: runtime },
    handlers: handlers(),
    now: () => new Date(NOW),
    ...extra,
  });
  const client = new IpcClient({
    socketPath: daemon.socketPath,
    token: daemon.token,
  });
  return { daemon, client };
}

test('status reports the core state and version the application exposes', async () => {
  const { root, runtime } = tempRoot('core-status');
  seedInstance(root);
  seedState(root, 4);
  const application = {
    dispatch: async () => null,
    coreStatus: async () => ({ state: 'running', version: 'v1.19.29' }),
  };
  const { daemon, client } = await start(root, runtime, { application });
  try {
    const status = await client.status();
    assert.deepEqual(status.core, { state: 'running', version: 'v1.19.29' });
    // The rest of the snapshot is unaffected by the extra probe.
    assert.equal(status.state.revision, 4);
    assert.deepEqual(status.profiles.map((profile) => profile.name), ['alpha']);
  } finally {
    await daemon.stop();
  }
});

test('a failing or hanging core probe degrades status without failing it', async () => {
  const { root, runtime } = tempRoot('core-status-degrade');
  seedInstance(root);
  seedState(root, 5);
  let mode = 'throw';
  const application = {
    dispatch: async () => null,
    coreStatus: async () => {
      if (mode === 'throw') throw new Error('controller unreachable');
      return new Promise(() => {});
    },
  };
  const { daemon, client } = await start(root, runtime, { application });
  try {
    const thrown = await client.status();
    assert.deepEqual(thrown.core, { state: 'unknown', version: null });
    assert.equal(thrown.state.revision, 5);

    mode = 'hang';
    const started = Date.now();
    const hung = await client.status();
    const elapsed = Date.now() - started;
    assert.deepEqual(hung.core, { state: 'unknown', version: null });
    assert.deepEqual(hung.profiles.map((profile) => profile.name), ['alpha']);
    assert.ok(elapsed < 4_000, `status must stay bounded, saw ${String(elapsed)}ms`);
  } finally {
    await daemon.stop();
  }
});

test('daemon starts on a private Unix socket, handshakes and stops cleanly', async () => {
  const { root, runtime } = tempRoot('lifecycle');
  seedInstance(root);
  seedState(root, 3);
  // An explicit application stub keeps this lifecycle test independent of the
  // host: without one, `startDaemon` wires the production application and the
  // probe would ask the real service backend of whatever machine runs the test.
  const { daemon, client } = await start(root, runtime, {
    application: { dispatch: async () => null },
  });
  try {
    assert.equal(typeof daemon.server.httpServer.address(), 'string', 'no TCP listener');
    assert.equal(statSync(daemon.socketPath).mode & 0o077, 0);
    assert.equal(statSync(daemon.socketPath).isSocket(), true);
    assert.equal(statSync(daemon.tokenPath).mode & 0o777, 0o600);
    const handshake = await client.handshake();
    assert.equal(handshake.protocol, 1);
    assert.equal(handshake.instanceId, 'inst_0123456789abcdef01234567');
    assert.equal(handshake.stateRevision, 3);
    assert.match(handshake.operationEpoch, /^[0-9a-f]{16}$/);
    assert.ok(handshake.capabilities.includes('operations.v1'));
    assert.ok(handshake.capabilities.includes('core-status.v1'));
    // The startup exit check may only claim a measurement when the daemon says
    // it can force one; the capability is the contract for that.
    assert.ok(handshake.capabilities.includes('exit-ip.fresh.v1'));
    assert.ok(!JSON.stringify(handshake).includes(daemon.token));

    const status = await client.status();
    assert.equal(status.state.revision, 3);
    assert.equal(status.instance.endpoints.controller, '127.0.0.1:19090');
    assert.equal(status.recovery.blocked, false);
    // No application probe is wired into this bare daemon: the fields exist and
    // say "not available" rather than being absent.
    assert.deepEqual(status.core, { state: 'unknown', version: null });
    assert.ok(!JSON.stringify(status).includes('fixture-controller-secret'));
    assert.deepEqual(status.profiles.map((profile) => profile.name), ['alpha']);
  } finally {
    await daemon.stop();
  }
  assert.equal(existsSync(daemon.socketPath), false, 'graceful stop removes the socket');

  const restarted = await start(root, runtime);
  try {
    assert.equal(restarted.client !== undefined, true);
    const handshake = await restarted.client.handshake();
    assert.equal(handshake.stateRevision, 3);
    assert.equal(restarted.daemon.token, daemon.token, 'token persists for the runtime dir');
  } finally {
    await restarted.daemon.stop();
  }
});

test('a missing instance is refused without creating it', async () => {
  const { root, runtime } = tempRoot('uninitialized');
  await assert.rejects(
    startDaemon({ instanceRoot: root, env: { XDG_RUNTIME_DIR: runtime } }),
    /run an explicit setup/,
  );
  assert.equal(existsSync(join(root, 'instance.json')), false);
});

test('a second daemon for the same instance is refused', async () => {
  const { root, runtime } = tempRoot('singleton');
  seedInstance(root);
  seedState(root);
  const first = await start(root, runtime);
  try {
    await assert.rejects(
      startDaemon({
        instanceRoot: root,
        env: { XDG_RUNTIME_DIR: runtime },
        handlers: handlers(),
        lockOptions: { timeoutMs: 200 },
      }),
      /daemon singleton lock|timed out/,
    );
  } finally {
    await first.daemon.stop();
  }
});

test('authentication and protocol mismatches are refused', async () => {
  const { root, runtime } = tempRoot('auth');
  seedInstance(root);
  seedState(root);
  const { daemon } = await start(root, runtime);
  try {
    const wrong = new IpcClient({
      socketPath: daemon.socketPath,
      token: 'f'.repeat(64),
    });
    await assert.rejects(
      wrong.handshake(),
      (error) => error instanceof IpcClientError && error.code === 'unauthorized',
    );
    const wrongProtocol = new IpcClient({
      socketPath: daemon.socketPath,
      token: daemon.token,
      protocol: 2,
    });
    await assert.rejects(
      wrongProtocol.handshake(),
      (error) => error.code === 'protocol_mismatch',
    );
    const missing = new IpcClient({
      socketPath: join(tmpdir(), 'clashtui-does-not-exist.sock'),
      token: daemon.token,
    });
    await assert.rejects(
      missing.handshake(),
      (error) =>
        error.code === 'daemon_unavailable' && /no disk-write fallback/.test(error.message),
    );
  } finally {
    await daemon.stop();
  }
});

test('operations are accepted, deduplicated, waited on and replayed without re-running', async () => {
  const { root, runtime } = tempRoot('operations');
  seedInstance(root);
  seedState(root);
  const log = [];
  const { daemon, client } = await start(root, runtime, { handlers: handlers(log) });
  const epoch = daemon.operationEpoch;
  try {
    const id = operationId(epoch, 1);
    const accepted = await client.submit({
      operationId: id,
      kind: 'test.wait',
      params: { value: 1 },
      expectedRevision: 3,
      subject: PROFILE_ID,
    });
    assert.equal(accepted.accepted, true);
    assert.equal(accepted.operation.state, 'queued');
    const replay = await client.submit({
      operationId: id,
      kind: 'test.wait',
      params: { value: 1 },
      expectedRevision: 3,
      subject: PROFILE_ID,
    });
    assert.equal(replay.accepted, false);
    assert.equal(replay.operation.operationId, id);

    await assert.rejects(
      client.submit({
        operationId: id,
        kind: 'test.wait',
        params: { value: 2 },
        expectedRevision: 3,
      }),
      (error) => error.code === 'operation_conflict',
    );

    const waited = await client.waitOperation(id, 5000);
    assert.equal(waited.timedOut, false);
    assert.equal(waited.operation.state, 'succeeded');
    assert.deepEqual(waited.operation.result, { ok: true });
    assert.deepEqual(log, [`start:${id}`]);

    const fetched = await client.getOperation(id);
    assert.equal(fetched.operation.state, 'succeeded');

    const list = await client.listOperations({ limit: 10 });
    assert.equal(list.total, 1);
    assert.equal(list.nextCursor, null);
  } finally {
    await daemon.stop();
  }
});

test('an accepted operation survives client disconnects and a daemon restart', async () => {
  const { root, runtime } = tempRoot('reconnect');
  seedInstance(root);
  seedState(root);
  const log = [];
  const first = await start(root, runtime, { handlers: handlers(log) });
  const id = operationId(first.daemon.operationEpoch, 2);
  try {
    const accepted = await first.client.submit({
      operationId: id,
      kind: 'test.wait',
      params: {},
      expectedRevision: 3,
    });
    assert.equal(accepted.accepted, true);
  } finally {
    await first.daemon.stop();
  }

  // The operation completed (or was interrupted) without the client; a new
  // daemon must answer by ID without re-running it.
  const second = await start(root, runtime, { handlers: handlers(log) });
  try {
    const fetched = await second.client.getOperation(id);
    assert.equal(fetched.operation.operationId, id);
    assert.ok(
      ['succeeded', 'interrupted', 'cancelled'].includes(fetched.operation.state),
    );
    assert.equal(log.length, 1, 'the handler ran exactly once');
  } finally {
    await second.daemon.stop();
  }
});

test('cancellation stops preparation but not a commit in progress', async () => {
  const { root, runtime } = tempRoot('cancel');
  seedInstance(root);
  seedState(root);
  const { daemon, client } = await start(root, runtime, {
    handlers: handlers(),
    runnerOptions: { pollMs: 10 },
  });
  const epoch = daemon.operationEpoch;
  try {
    const preparing = operationId(epoch, 3);
    await client.submit({
      operationId: preparing,
      kind: 'test.block',
      params: {},
      expectedRevision: 3,
    });
    // Wait until the handler is running.
    let sawProgress = false;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const current = await client.getOperation(preparing);
      if (current.operation.stage === 'fetching') {
        assert.equal(current.operation.state, 'running');
        sawProgress = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(sawProgress, true, 'the handler progress stage is visible');
    const cancelled = await client.cancelOperation(preparing);
    assert.equal(cancelled.mode, 'cancelled');
    assert.equal(cancelled.operation.state, 'cancelled');

    const committing = operationId(epoch, 4);
    await client.submit({
      operationId: committing,
      kind: 'test.commit',
      params: {},
      expectedRevision: 3,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const finishing = await client.cancelOperation(committing);
    assert.equal(finishing.mode, 'finishing');
    const final = await client.waitOperation(committing, 5000);
    assert.equal(final.operation.state, 'succeeded');
  } finally {
    await daemon.stop();
  }
});

test('a full queue is refused without creating a record', async () => {
  const { root, runtime } = tempRoot('queue');
  seedInstance(root);
  seedState(root);
  const { daemon, client } = await start(root, runtime, {
    handlers: handlers(),
    runnerOptions: { concurrency: 1, maxQueue: 1 },
  });
  const epoch = daemon.operationEpoch;
  try {
    await client.submit({
      operationId: operationId(epoch, 5),
      kind: 'test.block',
      params: {},
      expectedRevision: 3,
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    await client.submit({
      operationId: operationId(epoch, 6),
      kind: 'test.block',
      params: {},
      expectedRevision: 3,
    });
    await assert.rejects(
      client.submit({
        operationId: operationId(epoch, 7),
        kind: 'test.block',
        params: {},
        expectedRevision: 3,
      }),
      (error) => error.code === 'queue_full',
    );
    const store = new OperationStore(root);
    assert.equal(
      (await store.query(operationId(epoch, 7))).kind,
      'not_found',
    );
  } finally {
    await daemon.stop();
  }
});

test('oversized bodies, unknown kinds and unknown operations use stable codes', async () => {
  const { root, runtime } = tempRoot('errors');
  seedInstance(root);
  seedState(root);
  const { daemon, client } = await start(root, runtime);
  const epoch = daemon.operationEpoch;
  try {
    await assert.rejects(
      client.submit({
        operationId: operationId(epoch, 8),
        kind: 'test.wait',
        params: { blob: 'x'.repeat(4 * 1024 * 1024 + 100) },
        expectedRevision: 3,
      }),
      (error) => error.code === 'message_too_large',
    );
    await assert.rejects(
      client.submit({
        operationId: operationId(epoch, 9),
        kind: 'no.such.kind',
        params: {},
        expectedRevision: null,
      }),
      (error) => error.code === 'unknown_method',
    );
    await assert.rejects(
      client.getOperation(operationId(epoch, 10)),
      (error) => error.code === 'operation_not_found',
    );
  } finally {
    await daemon.stop();
  }
});

test('a failed handler records a bounded failure and the operation query survives', async () => {
  const { root, runtime } = tempRoot('failure');
  seedInstance(root);
  seedState(root);
  const { daemon, client } = await start(root, runtime, { handlers: handlers() });
  const epoch = daemon.operationEpoch;
  try {
    const id = operationId(epoch, 11);
    await client.submit({
      operationId: id,
      kind: 'test.fail',
      params: {},
      expectedRevision: 3,
    });
    const waited = await client.waitOperation(id, 5000);
    assert.equal(waited.operation.state, 'failed');
    assert.equal(waited.operation.error.code, 'operation_failed');
    assert.match(waited.operation.error.message, /injected handler failure/);
  } finally {
    await daemon.stop();
  }
});

test('an unresolved journal blocks submissions until reconciliation', async () => {
  const { root, runtime } = tempRoot('gate');
  const instance = seedInstance(root);
  const state = seedState(root, 1);
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  writePublishJournal(
    root,
    {
      schemaVersion: 1,
      operationId: GATE_JOURNAL_OPERATION,
      profileId: PROFILE_ID,
      generationId: 'gen_0123456789abcdef01234567',
      previousGenerationId: null,
      previousPointer: '../generations/gen_0123456789abcdef01234567/config.yaml',
      previousRevision: 1,
      previousStatePresent: true,
      targetRevision: 2,
      previousStateBackup: `${GATE_JOURNAL_OPERATION}.state.bak`,
      phase: 'committed',
      plannedServiceAction: 'reload',
      createdAt: NOW,
    },
    serializeStateV2(state),
  );
  const { daemon, client } = await start(root, runtime, {
    handlers: handlers(),
  });
  try {
    const status = await client.status();
    assert.equal(status.recovery.blocked, true);
    assert.match(status.recovery.reason, /unresolved publish journal/);
    await assert.rejects(
      client.submit({
        operationId: operationId(daemon.operationEpoch, 13),
        kind: 'test.wait',
        params: {},
        expectedRevision: 1,
      }),
      (error) => error.code === 'recovery_required',
    );
  } finally {
    await daemon.stop();
  }
});

test('the operation runner reports queue-full without accepting a record', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clashtui-runner-'));
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const runner = new OperationRunner(store, { concurrency: 1, maxQueue: 1 });
  const block = async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { state: 'succeeded' };
  };
  await runner.submit(
    {
      operationId: operationId(epoch, 14),
      kind: 'test',
      params: {},
      expectedRevision: null,
    },
    block,
  );
  await runner.submit(
    {
      operationId: operationId(epoch, 15),
      kind: 'test',
      params: {},
      expectedRevision: null,
    },
    block,
  );
  await assert.rejects(
    runner.submit(
      {
        operationId: operationId(epoch, 16),
        kind: 'test',
        params: {},
        expectedRevision: null,
      },
      block,
    ),
    (error) => error instanceof OperationFailure && error.code === 'queue_full',
  );
  await runner.stop();
});
