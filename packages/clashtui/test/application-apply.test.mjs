/**
 * The injected apply use case (implementation task 2.1).
 *
 * Verifies the boundary preserves the existing failure classification and the
 * provider-rollback wrapping without a second deploy/reload implementation.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ApplyFailure,
  ApplyStatus,
  runMihomoApply,
} from '../dist/index.js';

function steps(overrides = {}) {
  return {
    build: async () => ({ 'mixed-port': 7890, rules: ['MATCH,DIRECT'] }),
    stage: async (candidate) => ({ ...candidate, 'log-level': 'warning' }),
    serialize: (candidate) => Buffer.from(JSON.stringify(candidate)),
    ...overrides,
  };
}

function ports(overrides = {}) {
  return {
    deploy: async () => ({ status: ApplyStatus.AppliedConfirmed, switchConfirmed: true }),
    persist: async () => {},
    recordOutcome: () => {},
    rollbackPreparation: () => undefined,
    ...overrides,
  };
}

test('success returns the staged candidate and records the deploy outcome', async () => {
  const requests = [];
  const result = await runMihomoApply(
    { profileName: 'alpha', fingerprintOf: () => ({ mode: 'rule' }), steps: steps() },
    ports({
      deploy: async (input) => {
        requests.push(input);
        return { status: ApplyStatus.AppliedUnconfirmed, switchConfirmed: false };
      },
      recordOutcome: (outcome) => requests.push({ recorded: outcome }),
    }),
  );
  assert.equal(result.status, ApplyStatus.AppliedUnconfirmed);
  assert.equal(result.switchConfirmed, false);
  assert.deepEqual(result.candidate, {
    'mixed-port': 7890,
    rules: ['MATCH,DIRECT'],
    'log-level': 'warning',
  });
  assert.deepEqual(requests[0].fingerprint, { mode: 'rule' });
  assert.equal(JSON.parse(requests[0].bytes.toString('utf8'))['log-level'], 'warning');
  assert.deepEqual(requests[1], {
    recorded: {
      status: ApplyStatus.AppliedUnconfirmed,
      switchConfirmed: false,
      candidate: result.candidate,
    },
  });
});

test('a deploy failure keeps its status, is rethrown and is recorded once', async () => {
  const recorded = [];
  const failure = new ApplyFailure(
    ApplyStatus.FailedUnchanged,
    'pre-check failed',
    undefined,
    undefined,
    true,
  );
  await assert.rejects(
    runMihomoApply(
      { profileName: 'alpha', fingerprintOf: () => ({}), steps: steps() },
      ports({
        deploy: async () => {
          throw failure;
        },
        recordOutcome: (outcome) => recorded.push(outcome),
      }),
    ),
    (error) => error === failure,
  );
  assert.deepEqual(recorded, [{ status: ApplyStatus.FailedUnchanged }]);
});

test('a failure before deploy aborts without recording a deploy outcome', async () => {
  const recorded = [];
  let deployed = false;
  await assert.rejects(
    runMihomoApply(
      {
        profileName: 'alpha',
        fingerprintOf: () => ({}),
        steps: steps({
          stage: async () => {
            throw new Error('script failed');
          },
        }),
      },
      ports({
        deploy: async () => {
          deployed = true;
          return { status: ApplyStatus.AppliedConfirmed, switchConfirmed: true };
        },
        recordOutcome: (outcome) => recorded.push(outcome),
      }),
    ),
    /script failed/,
  );
  assert.equal(deployed, false);
  assert.deepEqual(recorded, [], 'no deploy happened, so no deploy outcome is recorded');
});

test('a provider rollback problem is appended to the original failure', async () => {
  const failure = new ApplyFailure(
    ApplyStatus.FailedRecoveryRequired,
    'reload failed',
    '/tmp/config.yaml.bak',
    undefined,
    true,
  );
  await assert.rejects(
    runMihomoApply(
      { profileName: 'alpha', fingerprintOf: () => ({}), steps: steps() },
      ports({
        deploy: async () => {
          throw failure;
        },
        rollbackPreparation: () => ({ message: 'provider file is read-only' }),
      }),
    ),
    (error) =>
      /provider files could not be fully restored: provider file is read-only/.test(
        error.message,
      ) &&
      /reload failed/.test(error.message) &&
      error.cause === failure,
  );
});

test('the first failing step aborts before deploy and before persistence', async () => {
  let deployed = false;
  let persisted = false;
  await assert.rejects(
    runMihomoApply(
      {
        profileName: 'alpha',
        fingerprintOf: () => ({}),
        steps: steps({
          build: async () => {
            throw new Error('missing profile');
          },
        }),
      },
      ports({
        deploy: async () => {
          deployed = true;
          return { status: ApplyStatus.AppliedConfirmed, switchConfirmed: true };
        },
        persist: async () => {
          persisted = true;
        },
      }),
    ),
    /missing profile/,
  );
  assert.equal(deployed, false);
  assert.equal(persisted, false);
});
