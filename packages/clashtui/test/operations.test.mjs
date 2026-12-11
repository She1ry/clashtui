/**
 * Operation acceptance, dedup, epochs and retention (implementation task 1.4).
 *
 * The test drives the store directly; every record lives in a temporary
 * instance root and no daemon/controller/network is involved.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  AtomicWriteError,
  OperationFailure,
  OperationStore,
  emptyStateV2,
  nodeAtomicIo,
  operationRequestDigest,
  operationStorePaths,
} from '../dist/index.js';

function tempRoot(label) {
  return mkdtempSync(join(tmpdir(), `clashtui-ops-${label}-`));
}

function failingIo(operation) {
  const io = { ...nodeAtomicIo };
  io[operation] = () => {
    throw new Error(`injected ${operation} failure`);
  };
  return io;
}

function operationId(epoch) {
  return `op_${epoch}_${'a1b2c3d4e5f60718293a4b5c'}`;
}

function otherOperationId(epoch) {
  return `op_${epoch}_${'00112233445566778899aabb'}`;
}

const PROFILE_ID = 'prof_0123456789abcdef01234567';
const GENERATION_ID = 'gen_0123456789abcdef01234567';
const NOW = '2026-11-29T12:00:00.000Z';

function committedState(operationIdValue, applyKind = 'applied') {
  const base = emptyStateV2(NOW);
  const apply =
    applyKind === 'unconfirmed'
      ? {
          kind: 'unconfirmed',
          generationId: GENERATION_ID,
          appliedAt: NOW,
          matchedFields: ['mixed-port'],
        }
      : {
          kind: 'applied',
          generationId: GENERATION_ID,
          appliedAt: NOW,
        };
  return {
    ...base,
    revision: 5,
    activeProfileId: PROFILE_ID,
    activeGenerationId: GENERATION_ID,
    lastCommittedOperationId: operationIdValue,
    profiles: {
      [PROFILE_ID]: {
        profileId: PROFILE_ID,
        name: 'alpha',
        source: { kind: 'url', fingerprint: 'b'.repeat(64) },
        sourceRevision: 1,
        override: { kind: 'script', assetId: 'c'.repeat(64) },
        settings: { 'mixed-port': 7891 },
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
          fetchedAt: NOW,
          etag: null,
          lastModified: null,
          lastApplyAt: NOW,
        },
        saved: { generationId: GENERATION_ID, revision: 1 },
        apply,
      },
    },
  };
}

test('accept persists a queued record before returning and stores no secret', async () => {
  const root = tempRoot('accept');
  const store = new OperationStore(root);
  const paths = operationStorePaths(root);

  assert.equal(store.epoch(), undefined, 'reads do not initialize the registry');

  const epoch = (await store.ensureEpoch()).epoch;
  const id = operationId(epoch);
  const secret = 'https://alpha.example.invalid/sub?token=SUPER-SECRET';
  const accepted = await store.accept({
    operationId: id,
    kind: 'profile.apply',
    params: { url: secret, profile: PROFILE_ID },
    expectedRevision: 4,
    subject: PROFILE_ID,
  });

  assert.equal(accepted.kind, 'accepted');
  assert.equal(accepted.record.state, 'queued');
  assert.equal(accepted.record.stage, null);
  assert.equal(accepted.record.kind, 'profile.apply');
  assert.equal(accepted.record.subject, PROFILE_ID);
  assert.equal(accepted.record.acceptedAt, accepted.record.updatedAt);
  const text = readFileSync(join(paths.dir, `${id}.json`), 'utf8');
  assert.ok(!text.includes('SUPER-SECRET'), 'the request is not persisted');
  assert.ok(text.includes(accepted.record.requestDigest));
  assert.ok(existsSync(paths.epochFile));
  assert.ok(existsSync(paths.lockFile));
});

test('the same ID with the same request is idempotent, a different one conflicts', async () => {
  const root = tempRoot('dedup');
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const id = operationId(epoch);
  const request = {
    operationId: id,
    kind: 'profile.apply',
    params: { profile: PROFILE_ID, revision: 3 },
    expectedRevision: 3,
    subject: PROFILE_ID,
  };

  const first = await store.accept(request);
  const replay = await store.accept(request);
  assert.equal(replay.kind, 'existing');
  assert.deepEqual(replay.record, first.record);

  await assert.rejects(
    store.accept({ ...request, params: { profile: PROFILE_ID, revision: 4 } }),
    (error) =>
      error instanceof OperationFailure && error.code === 'operation_conflict',
  );
  await assert.rejects(
    store.accept({ ...request, kind: 'profile.refresh' }),
    (error) => error.code === 'operation_conflict',
  );

  const second = await store.accept({
    ...request,
    operationId: otherOperationId(epoch),
  });
  assert.equal(second.kind, 'accepted');
});

test('a retired epoch cannot accept an unknown ID but still answers its records', async () => {
  const root = tempRoot('epoch');
  const store = new OperationStore(root);
  const oldEpoch = (await store.ensureEpoch()).epoch;
  const oldId = operationId(oldEpoch);
  await store.accept({
    operationId: oldId,
    kind: 'profile.apply',
    params: { profile: PROFILE_ID },
    expectedRevision: null,
  });

  const { epoch: newEpoch, retired } = await store.rotateEpoch();
  assert.notEqual(newEpoch, oldEpoch);
  assert.deepEqual(retired, [oldEpoch]);

  const found = await store.query(oldId);
  assert.equal(found.kind, 'found');
  const replay = await store.accept({
    operationId: oldId,
    kind: 'profile.apply',
    params: { profile: PROFILE_ID },
    expectedRevision: null,
  });
  assert.equal(replay.kind, 'existing');

  await assert.rejects(
    store.accept({
      operationId: otherOperationId(oldEpoch),
      kind: 'profile.apply',
      params: { profile: PROFILE_ID },
      expectedRevision: null,
    }),
    (error) =>
      error instanceof OperationFailure && error.code === 'outcome_unknown',
  );

  const unknown = await store.query(otherOperationId(oldEpoch));
  assert.equal(unknown.kind, 'outcome_unknown');

  const fresh = await store.accept({
    operationId: otherOperationId(newEpoch),
    kind: 'profile.apply',
    params: { profile: PROFILE_ID },
    expectedRevision: null,
  });
  assert.equal(fresh.kind, 'accepted');
});

test('unknown epochs, malformed IDs and queries never create side effects', async () => {
  const root = tempRoot('unknown');
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const future = 'f'.repeat(16);
  assert.notEqual(future, epoch);

  await assert.rejects(
    store.accept({
      operationId: operationId(future),
      kind: 'profile.apply',
      params: {},
      expectedRevision: null,
    }),
    (error) => error instanceof OperationFailure && error.code === 'epoch_mismatch',
  );
  await assert.rejects(
    store.accept({
      operationId: 'alpha',
      kind: 'profile.apply',
      params: {},
      expectedRevision: null,
    }),
    (error) => error.code === 'invalid_operation_id',
  );
  await assert.rejects(store.query('alpha'), (error) => error.code === 'invalid_operation_id');

  assert.deepEqual(await store.query(operationId(epoch)), {
    kind: 'not_found',
    operationId: operationId(epoch),
  });
  assert.equal(
    existsSync(join(operationStorePaths(root).dir, `${operationId(epoch)}.json`)),
    false,
  );
});

test('lifecycle stages and terminal records are validated and immutable', async () => {
  const root = tempRoot('lifecycle');
  let clock = Date.parse(NOW);
  const store = new OperationStore(root, {
    now: () => new Date((clock += 1000)),
  });
  const epoch = (await store.ensureEpoch()).epoch;
  const id = operationId(epoch);
  await store.accept({
    operationId: id,
    kind: 'profile.apply',
    params: { profile: PROFILE_ID },
    expectedRevision: null,
  });

  await assert.rejects(
    store.update(id, { stage: 'fetching' }),
    (error) => error.code === 'invalid_transition',
  );

  const running = await store.update(id, {
    state: 'running',
    stage: 'validating',
  });
  assert.equal(running.stage, 'validating');
  assert.notEqual(running.updatedAt, running.acceptedAt);

  await assert.rejects(
    store.update(id, { state: 'succeeded', stage: 'applying' }),
    (error) => error.code === 'invalid_transition',
  );

  const finished = await store.finish(id, 'succeeded', { generation: GENERATION_ID });
  assert.equal(finished.state, 'succeeded');
  assert.equal(finished.stage, null);
  assert.ok(finished.finishedAt !== null);
  assert.deepEqual(finished.result, { generation: GENERATION_ID });

  await assert.rejects(
    store.update(id, { state: 'failed' }),
    (error) => error.code === 'invalid_transition',
  );
  await assert.rejects(store.fail(id, { code: 'x', message: 'y' }), /terminal/);

  const other = otherOperationId(epoch);
  await store.accept({
    operationId: other,
    kind: 'profile.refresh',
    params: {},
    expectedRevision: null,
  });
  const failed = await store.fail(other, { code: 'fetch_failed', message: 'timeout' });
  assert.equal(failed.state, 'failed');
  assert.deepEqual(failed.error, { code: 'fetch_failed', message: 'timeout' });

  const third = `op_${epoch}_${'d'.repeat(24)}`;
  await store.accept({
    operationId: third,
    kind: 'profile.remove',
    params: {},
    expectedRevision: null,
  });
  assert.equal((await store.cancel(third)).state, 'cancelled');

  const big = 'x'.repeat(65 * 1024);
  const bigId = `op_${epoch}_${'e'.repeat(24)}`;
  await store.accept({
    operationId: bigId,
    kind: 'profile.refresh',
    params: {},
    expectedRevision: null,
  });
  await assert.rejects(
    store.finish(bigId, 'succeeded', { payload: big }),
    (error) => error.code === 'invalid_transition',
  );
});

test('listing is newest-first, filterable and paginated', async () => {
  const root = tempRoot('list');
  let clock = Date.parse(NOW);
  const store = new OperationStore(root, { now: () => new Date((clock += 1000)) });
  const epoch = (await store.ensureEpoch()).epoch;
  const ids = [];
  for (let index = 0; index < 5; index += 1) {
    const id = `op_${epoch}_${index.toString(16).padStart(24, '0')}`;
    ids.push(id);
    await store.accept({
      operationId: id,
      kind: 'profile.apply',
      params: { index },
      expectedRevision: null,
    });
  }
  await store.finish(ids[0], 'succeeded');

  const page1 = await store.list({ limit: 3 });
  assert.equal(page1.operations.length, 3);
  assert.equal(page1.total, 5);
  assert.equal(page1.operations[0].operationId, ids[4]);
  assert.equal(page1.nextCursor, ids[2]);

  const page2 = await store.list({ limit: 3, cursor: page1.nextCursor });
  assert.deepEqual(
    page2.operations.map((record) => record.operationId),
    [ids[1], ids[0]],
  );
  assert.equal(page2.nextCursor, null);

  const succeeded = await store.list({ state: 'succeeded' });
  assert.deepEqual(
    succeeded.operations.map((record) => record.operationId),
    [ids[0]],
  );

  await assert.rejects(store.list({ limit: 0 }), /between 1 and 200/);
  await assert.rejects(store.list({ state: 'unknown' }), /unknown state/);
});

test('pruning bounds terminal history but never removes pending records', async () => {
  const root = tempRoot('prune');
  let clock = Date.parse(NOW);
  const store = new OperationStore(root, {
    now: () => new Date((clock += 1000)),
    maxRecords: 2,
  });
  const epoch = (await store.ensureEpoch()).epoch;
  const ids = [];
  for (let index = 0; index < 5; index += 1) {
    const id = `op_${epoch}_${index.toString(16).padStart(24, '0')}`;
    ids.push(id);
    await store.accept({
      operationId: id,
      kind: 'profile.apply',
      params: { index },
      expectedRevision: null,
    });
    if (index < 4) await store.finish(id, 'succeeded');
  }
  // ids[4] stays pending forever.
  const result = await store.prune();
  assert.equal(result.removed.length, 3);
  assert.deepEqual(result.removed, [ids[0], ids[1], ids[2]]);
  assert.equal(result.kept, 2);
  assert.equal((await store.query(ids[4])).kind, 'found');
  assert.equal((await store.query(ids[0])).kind, 'not_found');

  // Byte budget: keep only the pending record even with a tiny byte allowance.
  const tiny = new OperationStore(root, {
    now: () => new Date((clock += 1000)),
    maxRecords: 100,
    maxBytes: 1,
  });
  const bytes = await tiny.prune();
  assert.deepEqual(bytes.removed, [ids[3]]);
  assert.equal((await tiny.query(ids[4])).kind, 'found');

  // A record from a still-known (current) epoch is now `not_found`, not
  // accepted as new work with the same ID.
  const again = await tiny.accept({
    operationId: ids[4],
    kind: 'profile.apply',
    params: { index: 4 },
    expectedRevision: null,
  });
  assert.equal(again.kind, 'existing');
});

test('a lost terminal result is rebuilt from the committed state', async () => {
  const root = tempRoot('recover');
  const healthy = new OperationStore(root);
  const epoch = (await healthy.ensureEpoch()).epoch;
  const id = operationId(epoch);
  await healthy.accept({
    operationId: id,
    kind: 'profile.apply',
    params: { profile: PROFILE_ID },
    expectedRevision: 4,
    subject: PROFILE_ID,
  });

  const failing = new OperationStore(root, { io: failingIo('rename') });
  await assert.rejects(
    failing.finish(id, 'succeeded', { generation: GENERATION_ID }),
    AtomicWriteError,
  );
  assert.equal((await healthy.query(id)).record.state, 'queued');

  const recovered = await healthy.recoverFromCommit({
    operationId: id,
    state: committedState(id),
    profileId: PROFILE_ID,
  });
  assert.equal(recovered.state, 'succeeded');
  assert.equal(recovered.kind, 'profile.apply');
  assert.equal(recovered.requestDigest, (await healthy.query(id)).record.requestDigest);
  assert.deepEqual(recovered.result, { recoveredFromCommit: true, apply: 'applied' });
  assert.equal(recovered.finishedAt, NOW);

  const unconfirmed = await healthy.recoverFromCommit({
    operationId: id,
    state: committedState(id, 'unconfirmed'),
    profileId: PROFILE_ID,
  });
  assert.equal(unconfirmed.state, 'completed_unconfirmed');

  await assert.rejects(
    healthy.recoverFromCommit({
      operationId: otherOperationId(epoch),
      state: committedState(id),
      profileId: PROFILE_ID,
    }),
    (error) => error.code === 'not_committed',
  );
});

test('a fully missing acceptance record can be rebuilt from the commit point', async () => {
  const root = tempRoot('recover-missing');
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const id = operationId(epoch);

  const recovered = await store.recoverFromCommit({
    operationId: id,
    state: committedState(id),
    profileId: PROFILE_ID,
  });
  assert.equal(recovered.state, 'succeeded');
  assert.equal(recovered.kind, 'recovered');
  assert.equal(recovered.requestDigest, operationRequestDigest({
    kind: 'recovered',
    params: { operationId: id },
    expectedRevision: null,
    subject: PROFILE_ID,
  }));
  assert.equal((await store.query(id)).kind, 'found');
});

test('corrupt records are reported, never silently dropped', async () => {
  const root = tempRoot('corrupt');
  const store = new OperationStore(root);
  const epoch = (await store.ensureEpoch()).epoch;
  const id = operationId(epoch);
  await store.accept({
    operationId: id,
    kind: 'profile.apply',
    params: {},
    expectedRevision: null,
  });
  writeFileSync(join(operationStorePaths(root).dir, `${id}.json`), '{"schemaVersion":1}');
  await assert.rejects(
    store.query(id),
    (error) => error instanceof OperationFailure && error.code === 'storage_corrupt',
  );
});

test('the epoch history is bounded', async () => {
  const root = tempRoot('epoch-bound');
  const store = new OperationStore(root, { maxRetiredEpochs: 2 });
  const first = (await store.ensureEpoch()).epoch;
  const second = (await store.rotateEpoch()).epoch;
  const third = (await store.rotateEpoch()).epoch;
  const fourth = (await store.rotateEpoch()).epoch;
  const state = store.epoch();
  assert.equal(state.epoch, fourth);
  assert.deepEqual(state.retired, [third, second]);
  assert.ok(!state.retired.includes(first));

  await assert.rejects(
    store.accept({
      operationId: operationId(first),
      kind: 'profile.apply',
      params: {},
      expectedRevision: null,
    }),
    (error) => error.code === 'epoch_mismatch',
  );
});
