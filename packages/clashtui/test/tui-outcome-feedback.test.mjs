/**
 * Action feedback wording: the verdict decides what the user reads.
 *
 * The regression this pins: `invokeAction` used the verdict's tone but always
 * printed the success copy, so an unverified or not-yet-applied switch rendered
 * as `fail: profile switched`.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyOutcome, outcomeFeedback } from '../dist/tui/v2/view-state.js';

const SUCCESS = 'profile switched';

function feedbackFor(body) {
  return outcomeFeedback(classifyOutcome(body), SUCCESS, 'Use profile');
}

test('an unverified change reports why instead of the success copy', () => {
  const verdict = classifyOutcome({ verified: false });
  assert.equal(verdict.tone, 'danger');

  const feedback = feedbackFor({ verified: false });
  assert.equal(feedback.tone, 'danger');
  assert.notEqual(feedback.text, SUCCESS, 'a failure may not reuse the success text');
  assert.match(feedback.text, /did not confirm/i);
});

test('a reported error wins over any success copy', () => {
  const feedback = feedbackFor({ error: { code: 'revision_conflict', message: 'plan changed' } });
  assert.equal(feedback.tone, 'danger');
  assert.match(feedback.text, /revision_conflict/);
  assert.doesNotMatch(feedback.text, /profile switched/);
});

test('saved-but-not-applied is a warning with a next step', () => {
  for (const state of ['saved_pending_start', 'pending_restart']) {
    const verdict = classifyOutcome({ state });
    assert.equal(verdict.tone, 'warning', state);
    assert.match(verdict.message ?? '', /restart or start/i, state);

    const feedback = feedbackFor({ state });
    assert.equal(feedback.tone, 'warning', state);
    assert.match(feedback.text, /restart or start/i, state);
    assert.doesNotMatch(feedback.text, /^fail:/, 'a saved change is not a failure');
    assert.doesNotMatch(feedback.text, /profile switched/, 'the success copy would be a lie');
  }
});

test('a state that starts with fail stays a failure', () => {
  const feedback = feedbackFor({ state: 'failed' });
  assert.equal(feedback.tone, 'danger');
  assert.match(feedback.text, /failed/);
});

test('a confirmed change keeps the success copy', () => {
  for (const body of [{}, { verified: true }, { state: 'applied' }]) {
    const verdict = classifyOutcome(body);
    assert.equal(verdict.tone, 'success');
    const feedback = outcomeFeedback(verdict, SUCCESS, 'Use profile');
    assert.equal(feedback.tone, 'success');
    assert.equal(feedback.text, SUCCESS);
  }
});

test('a non-success verdict without a message still names the action', () => {
  const feedback = outcomeFeedback({ tone: 'danger', message: null }, SUCCESS, 'Use profile');
  assert.equal(feedback.tone, 'danger');
  assert.match(feedback.text, /Use profile/);
  assert.match(feedback.text, /no reason reported/);
  assert.doesNotMatch(feedback.text, /profile switched/);
});
