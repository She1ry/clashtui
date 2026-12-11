/**
 * Activation impact classifier (task 4.1).
 *
 * Table-driven: the same candidate pair under every core state and generation
 * availability must always land on the documented effect. The important
 * property is that nothing degrades to `reload` when TUN cannot be compared or
 * the candidate was never validated.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  atLeastAsRisky,
  classifyActivation,
  planFromCandidates,
  summarizeCandidate,
} from '../dist/index.js';

const running = { kind: 'running' };
const BASE = {
  mode: 'rule',
  'mixed-port': 7890,
  port: 7891,
  'socks-port': 7892,
  tun: { enable: false },
};

function present(candidate, validated = true) {
  return { kind: 'present', candidate: summarizeCandidate(candidate, { validated }) };
}

test('the same candidate under a running core is a plain reload', () => {
  const plan = classifyActivation({
    active: present(BASE),
    target: present(structuredClone(BASE)),
    core: running.kind,
  });
  assert.equal(plan.effect, 'reload');
  assert.deepEqual(plan.impacts, []);
  assert.deepEqual(plan.reasons.map((entry) => entry.code), ['tun_unchanged', 'unchanged']);
});

test('changed ports reload but list every changed port', () => {
  const plan = classifyActivation({
    active: present(BASE),
    target: present({ ...BASE, 'mixed-port': 7990, 'socks-port': 7992 }),
    core: 'running',
  });
  assert.equal(plan.effect, 'reload');
  assert.deepEqual(plan.impacts, ['mixed port 7890 → 7990', 'socks port 7892 → 7992']);
  assert.equal(plan.reasons.some((entry) => entry.code === 'ports_changed'), true);
});

test('a mode change reloads and says what changes', () => {
  const plan = classifyActivation({
    active: present(BASE),
    target: present({ ...BASE, mode: 'global' }),
    core: 'running',
  });
  assert.equal(plan.effect, 'reload');
  assert.deepEqual(plan.impacts, ['mode rule → global']);
});

test('a TUN change always requires a restart', () => {
  for (const tun of [{ enable: true }, undefined, null, { enable: false, stack: 'gvisor' }]) {
    const plan = classifyActivation({
      active: present(BASE),
      target: present({ ...BASE, ...(tun === undefined ? { tun: undefined } : { tun }) }),
      core: 'running',
    });
    assert.equal(plan.effect, 'restart', JSON.stringify(tun));
    assert.equal(plan.reasons.some((entry) => entry.code === 'tun_changed'), true);
    assert.equal(plan.impacts.length > 0, true);
  }
});

test('a stopped core saves for the next start instead of restarting', () => {
  const plan = classifyActivation({
    active: present(BASE),
    target: present({ ...BASE, tun: { enable: true } }),
    core: 'stopped',
  });
  assert.equal(plan.effect, 'pending_start');
  assert.deepEqual(plan.reasons.map((entry) => entry.code), ['core_stopped']);
  assert.deepEqual(plan.impacts, []);
});

test('recovering blocks the switch and unknown core state is never a reload', () => {
  const recovering = classifyActivation({
    active: present(BASE),
    target: present(BASE),
    core: 'recovering',
  });
  assert.equal(recovering.effect, 'blocked');
  const unknown = classifyActivation({
    active: present(BASE),
    target: present(BASE),
    core: 'unknown',
  });
  assert.equal(unknown.effect, 'unknown');
  assert.equal(unknown.reasons[0].code, 'core_state_unknown');
});

test('missing, unreadable or absent active state escalates to unknown', () => {
  const cases = [
    { active: { kind: 'none' }, code: 'no_active_generation' },
    { active: { kind: 'unavailable', reason: 'missing' }, code: 'active_generation_missing' },
    { active: { kind: 'unavailable', reason: 'unreadable' }, code: 'active_generation_unreadable' },
  ];
  for (const entry of cases) {
    const plan = classifyActivation({
      active: entry.active,
      target: present(BASE),
      core: 'running',
    });
    assert.equal(plan.effect, 'unknown', entry.code);
    assert.equal(plan.reasons[0].code, entry.code);
  }
});

test('an unvalidated candidate is unknown, never a reload', () => {
  const plan = classifyActivation({
    active: present(BASE),
    target: present(BASE, false),
    core: 'running',
  });
  assert.equal(plan.effect, 'unknown');
  assert.equal(plan.reasons[0].code, 'candidate_unverified');
});

test('an invalid or missing target blocks before anything else', () => {
  for (const target of [
    { kind: 'invalid', reason: 'no_saved_generation' },
    { kind: 'invalid', reason: 'unreadable' },
    { kind: 'invalid', reason: 'invalid' },
  ]) {
    for (const core of ['running', 'stopped', 'recovering', 'unknown']) {
      const plan = classifyActivation({ active: present(BASE), target, core });
      assert.equal(plan.effect, 'blocked', `${target.reason} ${core}`);
    }
  }
});

test('the risk order is reload < pending_start < restart < unknown', () => {
  assert.equal(atLeastAsRisky('reload', 'reload'), true);
  assert.equal(atLeastAsRisky('pending_start', 'reload'), true);
  assert.equal(atLeastAsRisky('restart', 'pending_start'), true);
  assert.equal(atLeastAsRisky('unknown', 'restart'), true);
  assert.equal(atLeastAsRisky('reload', 'restart'), false);
  assert.equal(atLeastAsRisky('restart', 'unknown'), false);
});

test('planFromCandidates handles missing generations and unvalidated targets', () => {
  const missing = planFromCandidates({
    activeCandidate: null,
    targetCandidate: BASE,
    targetValidated: true,
    core: 'running',
  });
  assert.equal(missing.effect, 'unknown');
  const noTarget = planFromCandidates({
    activeCandidate: BASE,
    targetCandidate: null,
    targetValidated: true,
    core: 'running',
  });
  assert.equal(noTarget.effect, 'blocked');
  const unvalidated = planFromCandidates({
    activeCandidate: BASE,
    targetCandidate: BASE,
    targetValidated: false,
    core: 'running',
  });
  assert.equal(unvalidated.effect, 'unknown');
});

test('the classifier never echoes configuration bodies or secrets', () => {
  const active = { ...BASE, proxies: [{ name: 'secret-node', password: 'hunter2' }], secret: 'hunter2' };
  const target = { ...BASE, 'mixed-port': 7990, secret: 'hunter3' };
  const plan = classifyActivation({
    active: present(active),
    target: present(target),
    core: 'running',
  });
  const text = JSON.stringify(plan);
  assert.equal(text.includes('hunter2'), false);
  assert.equal(text.includes('hunter3'), false);
  assert.equal(text.includes('secret-node'), false);
});
