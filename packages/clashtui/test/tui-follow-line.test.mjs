/**
 * The Profiles card reports a followed source file (change
 * follow-override-source).
 *
 * Only an *enabled* follow earns a row, which is why the approved goldens stay
 * byte-identical: there is no drift to report when nothing is followed.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { renderFrame } from './fixtures/tui-fixture.mjs';
import { scenarioElement } from './fixtures/prototype-scenarios.mjs';

async function profileFrame(follow) {
  const { element } = scenarioElement('profiles', 120, 36, 'normal', (model) => {
    if (model.detail === null) throw new Error('fixture has no profile detail');
    model.detail.override.follow = follow;
  });
  return await renderFrame(element, 120, 36);
}

async function conventionalScriptFrame(conventionalScript) {
  const { element } = scenarioElement('profiles', 120, 36, 'normal', (model) => {
    if (model.detail === null) throw new Error('fixture has no profile detail');
    model.detail.override.conventionalScript = conventionalScript;
  });
  return await renderFrame(element, 120, 36);
}

async function scriptApplyFrame(scriptApply) {
  const { element } = scenarioElement('profiles', 120, 36, 'normal', (model) => {
    if (model.detail === null) throw new Error('fixture has no profile detail');
    model.detail.override.scriptApply = scriptApply;
  });
  return await renderFrame(element, 120, 36);
}

test('an enabled follow shows its path and state', async () => {
  const drifted = await profileFrame({
    enabled: true,
    path: '/home/me/override.mjs',
    drifted: true,
    unreadable: false,
  });
  assert.match(drifted.frame, /follow: \/home\/me\/override\.mjs \(changed\)/);

  const clean = await profileFrame({
    enabled: true,
    path: '/home/me/override.mjs',
    drifted: false,
    unreadable: false,
  });
  assert.match(clean.frame, /\(in sync\)/);

  const unreadable = await profileFrame({
    enabled: true,
    path: '/home/me/override.mjs',
    drifted: false,
    unreadable: true,
  });
  assert.match(unreadable.frame, /\(unreadable\)/);
});

test('the default card never grows a follow row', async () => {
  const plain = await profileFrame(null);
  assert.doesNotMatch(plain.frame, /follow:/);
});

test('an enabled conventional script shows its stable-ID filename and status', async () => {
  const enabled = await conventionalScriptFrame({
    enabled: true,
    file: 'prof_111111111111111111111111.js',
    readable: true,
  });
  assert.match(enabled.frame, /script: prof_111111111111111111111111\.js \(enabled\)/);

  const unreadable = await conventionalScriptFrame({
    enabled: true,
    file: 'prof_111111111111111111111111.js',
    readable: false,
  });
  assert.match(unreadable.frame, /script: prof_111111111111111111111111\.js \(unreadable\)/);
});

test('script watcher results show restart and failure stages', async () => {
  const pending = await scriptApplyFrame({
    profileId: 'prof_111111111111111111111111',
    state: 'pending_restart',
    digest: 'a'.repeat(64),
    stage: null,
    code: 'restart_required',
    message: 'restart needed',
    updatedAt: '2026-12-11T00:00:00.000Z',
  });
  assert.match(pending.frame, /script apply: pending core restart/);

  const failed = await scriptApplyFrame({
    profileId: 'prof_111111111111111111111111',
    state: 'failed',
    digest: 'b'.repeat(64),
    stage: 'precheck',
    code: 'precheck_failed',
    message: 'config pre-check failed',
    updatedAt: '2026-12-11T00:00:00.000Z',
  });
  assert.match(failed.frame, /script apply: failed at precheck/);
});
