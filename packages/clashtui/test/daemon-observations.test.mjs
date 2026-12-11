/**
 * Observer-driven streams and bounded per-client queues (task 3.4).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  BoundedEventQueue,
  IpcClient,
  ObservationHub,
  serializeInstance,
  serializeStateV2,
  startDaemon,
} from '../dist/index.js';

const NOW = '2026-11-29T12:00:00.000Z';

function countingSource() {
  const state = {
    starts: 0,
    stops: 0,
    topics: [],
    emit: undefined,
  };
  return {
    state,
    start(topics, emit) {
      state.starts += 1;
      state.topics.push([...topics].sort());
      state.emit = emit;
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        state.stops += 1;
      };
    },
  };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  return predicate();
}

function tempRoot(label) {
  return {
    root: mkdtempSync(join(tmpdir(), `clashtui-observe-${label}-`)),
    runtime: mkdtempSync(join(tmpdir(), `clashtui-observe-rt-${label}-`)),
  };
}

function seed(root) {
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
  mkdirSync(join(root, 'state'), { recursive: true });
  writeFileSync(
    join(root, 'state', 'current.json'),
    serializeStateV2({
      schemaVersion: 2,
      revision: 1,
      activeProfileId: null,
      activeGenerationId: null,
      lastCommittedOperationId: null,
      updatedAt: NOW,
      profiles: {},
    }),
    { mode: 0o600 },
  );
}

test('the observation hub starts only with a subscriber and stops with the last', () => {
  const source = countingSource();
  const hub = new ObservationHub(source);
  assert.equal(source.state.starts, 0);
  assert.deepEqual(hub.activeTopics, []);

  const first = hub.subscribe(['logs'], () => {});
  assert.equal(source.state.starts, 1);
  assert.deepEqual(hub.activeTopics, ['logs']);
  assert.deepEqual(source.state.topics, [['logs']]);

  const second = hub.subscribe(['connections'], () => {});
  assert.equal(source.state.starts, 2, 'union change restarts the source');
  assert.deepEqual(hub.activeTopics, ['connections', 'logs']);

  const received = [];
  const third = hub.subscribe(['traffic'], (event) => received.push(event));
  assert.equal(hub.subscriberCount, 3);
  source.state.emit({ topic: 'logs', at: NOW, data: { line: 'x' } });
  source.state.emit({ topic: 'traffic', at: NOW, data: { up: 1 } });
  assert.deepEqual(
    received.map((event) => event.topic),
    ['traffic'],
    'each subscriber only receives its topics',
  );

  first();
  second();
  third();
  assert.equal(hub.subscriberCount, 0);
  assert.equal(source.state.stops, source.state.starts);
});

test('the per-client event queue is bounded', () => {
  const queue = new BoundedEventQueue(3);
  assert.equal(queue.push('a'), true);
  assert.equal(queue.push('b'), true);
  assert.equal(queue.push('c'), true);
  assert.equal(queue.push('d'), false, 'a slow consumer is refused, not buffered');
  assert.equal(queue.size, 3);
  assert.equal(queue.shift(), 'a');
  assert.equal(queue.push('e'), true);
});

test('a client receives streamed events and disconnecting stops the source', async () => {
  const { root, runtime } = tempRoot('stream');
  seed(root);
  const source = countingSource();
  const daemon = await startDaemon({
    instanceRoot: root,
    userConfigPath: join(root, 'user-config', 'clashtui.yaml'),
    env: { XDG_RUNTIME_DIR: runtime },
    observationSource: source,
    now: () => new Date(NOW),
  });
  const client = new IpcClient({
    socketPath: daemon.socketPath,
    token: daemon.token,
  });
  try {
    const controller = new AbortController();
    const iterator = client
      .events(['logs', 'traffic'], { signal: controller.signal })
      [Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.value.topic, 'status');
    assert.deepEqual(first.value.data.subscribed, ['logs', 'traffic']);
    assert.equal(daemon.hub.subscriberCount, 1);
    assert.equal(source.state.starts, 1);

    source.state.emit({ topic: 'logs', at: NOW, data: { message: 'hello' } });
    const second = await iterator.next();
    assert.deepEqual(second.value, {
      topic: 'logs',
      at: NOW,
      data: { message: 'hello' },
    });

    source.state.emit({ topic: 'traffic', at: NOW, data: { up: 10 } });
    const third = await iterator.next();
    assert.equal(third.value.topic, 'traffic');

    controller.abort();
    await assert.rejects(iterator.next(), /aborted|not reachable/);
  } finally {
    await daemon.stop();
  }
  assert.equal(source.state.stops, source.state.starts);
  assert.equal(daemon.hub.subscriberCount, 0);
});

test('two clients observe independently and see each other\'s operations', async () => {
  const { root, runtime } = tempRoot('dual');
  seed(root);
  const source = countingSource();
  const daemon = await startDaemon({
    instanceRoot: root,
    userConfigPath: join(root, 'user-config', 'clashtui.yaml'),
    env: { XDG_RUNTIME_DIR: runtime },
    observationSource: source,
    handlers: {
      'test.quick': async () => ({ state: 'succeeded', result: { done: true } }),
    },
    now: () => new Date(NOW),
  });
  const clientA = new IpcClient({
    socketPath: daemon.socketPath,
    token: daemon.token,
  });
  const clientB = new IpcClient({
    socketPath: daemon.socketPath,
    token: daemon.token,
  });
  try {
    const epoch = daemon.operationEpoch;
    const id = `op_${epoch}_${'1'.repeat(24)}`;
    await clientA.submit({
      operationId: id,
      kind: 'test.quick',
      params: {},
      expectedRevision: 1,
    });
    const waited = await clientB.waitOperation(id, 5000);
    assert.equal(waited.operation.state, 'succeeded');

    const controllerA = new AbortController();
    const controllerB = new AbortController();
    const iteratorA = clientA
      .events(['logs'], { signal: controllerA.signal })
      [Symbol.asyncIterator]();
    const iteratorB = clientB
      .events(['logs'], { signal: controllerB.signal })
      [Symbol.asyncIterator]();
    await iteratorA.next();
    await iteratorB.next();
    assert.equal(daemon.hub.subscriberCount, 2);

    source.state.emit({ topic: 'logs', at: NOW, data: { message: 'both' } });
    assert.equal((await iteratorA.next()).value.data.message, 'both');
    assert.equal((await iteratorB.next()).value.data.message, 'both');

    controllerA.abort();
    await assert.rejects(iteratorA.next(), /aborted|not reachable/);
    assert.equal(
      await waitFor(() => daemon.hub.subscriberCount === 1),
      true,
      'the closed stream must unsubscribe',
    );
    assert.equal(source.state.stops, 0, 'one client remains, source keeps running');
  } finally {
    await daemon.stop();
  }
  assert.equal(source.state.stops, source.state.starts);
});
