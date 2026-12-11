/**
 * Risk policy (task 4.7).
 *
 * Destructive actions always confirm with Cancel focused; an impact-aware
 * switch only runs when the plan proved a reload; an explicit save never runs
 * from Esc/Cancel; a disabled action never runs and says why.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ActionRegistry, decideRisk, runsImmediately } from '../dist/index.js';

const base = { label: 'Restart core', enabled: true, disabledReason: null };

test('immediate actions run, disabled actions never do', () => {
  assert.deepEqual(decideRisk({ ...base, risk: 'immediate' }), { kind: 'run' });
  const blocked = decideRisk({
    ...base,
    risk: 'immediate',
    enabled: false,
    disabledReason: 'core stopped',
  });
  assert.deepEqual(blocked, { kind: 'blocked', reason: 'core stopped' });
});

test('a proven reload switch runs, everything else confirms', () => {
  const action = { ...base, label: 'Use profile', risk: 'impact-aware' };
  assert.deepEqual(decideRisk(action, { activationEffect: 'reload' }), { kind: 'run' });

  for (const effect of ['restart', 'unknown', 'pending_start']) {
    const decision = decideRisk(action, {
      activationEffect: effect,
      impacts: ['mixed port 7890 → 7891'],
    });
    assert.equal(decision.kind, 'confirm', effect);
    assert.equal(decision.defaultFocus, 'cancel');
    assert.deepEqual(decision.impacts, ['mixed port 7890 → 7891']);
  }

  // No plan at all is never an immediate run.
  assert.equal(decideRisk(action).kind, 'confirm');
});

test('a blocked activation plan blocks the switch with its reasons', () => {
  const decision = decideRisk(
    { ...base, risk: 'impact-aware' },
    { activationEffect: 'blocked', reasons: ['the core is recovering'] },
  );
  assert.deepEqual(decision, { kind: 'blocked', reason: 'the core is recovering' });
});

test('destructive actions always confirm with Cancel focused', () => {
  for (const label of ['Remove profile', 'Restart core', 'Close all connections']) {
    const decision = decideRisk({ ...base, label, risk: 'destructive' }, {
      impacts: ['12 connections will drop'],
    });
    assert.equal(decision.kind, 'confirm');
    assert.equal(decision.defaultFocus, 'cancel');
    assert.match(decision.question, /cannot be undone/);
    assert.deepEqual(decision.impacts, ['12 connections will drop']);
  }
});

test('an explicit save only runs from the Save control', () => {
  const action = { ...base, label: 'Save schedule', risk: 'explicit-save' };
  assert.deepEqual(decideRisk(action), {
    kind: 'blocked',
    reason: 'use Save schedule to save',
  });
  assert.deepEqual(decideRisk(action, { saveRequested: true }), { kind: 'run' });
});

test('the registry exposes the same decision for an action id', () => {
  const registry = new ActionRegistry([
    {
      id: 'profile.use',
      label: 'Use profile',
      scope: 'profiles',
      risk: 'impact-aware',
      enabled: true,
      run: () => {},
    },
    {
      id: 'profile.remove',
      label: 'Remove profile',
      scope: 'profiles',
      risk: 'destructive',
      enabled: false,
      disabledReason: 'the active profile cannot be removed',
      run: () => {},
    },
  ]);
  assert.deepEqual(registry.plan('profile.use', { activationEffect: 'reload' }), { kind: 'run' });
  const confirm = registry.plan('profile.use', { activationEffect: 'restart' });
  assert.equal(confirm.kind, 'confirm');
  assert.equal(runsImmediately(confirm), false);
  const blocked = registry.plan('profile.remove');
  assert.equal(blocked.kind, 'blocked');
  assert.equal(registry.plan('nope'), null);
});
