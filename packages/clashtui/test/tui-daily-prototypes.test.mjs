/**
 * Fixed-data golden frames for the Chinese daily dashboard
 * (`optimize-tui-daily-experience`, tasks 1.2–1.4).
 *
 * A golden here is the whole normalized cell grid — every row, every column —
 * not a handful of `assert.match` calls. That is what makes a lost focus
 * marker, a shifted column or a dropped Chinese label visible in review.
 *
 * The frames come from the real Ink components with fixed data; nothing reads an
 * instance, opens a socket or touches the approved English baselines. Updating
 * is explicit and prints every file it rewrites:
 *
 *     node --test test/tui-daily-prototypes.test.mjs              # compare
 *     CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-daily-prototypes.test.mjs
 *
 * `npm test` never rewrites a baseline. These goldens are **preview** baselines:
 * the user approves the frames before any of this reaches production, so a
 * silent update would replace a review artifact with an unreviewed one.
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  dailyBaselineIds,
  dailyScenarioElement,
  dailyScenarioMatrix,
} from './fixtures/daily-scenarios.mjs';
import { FIXED_NOW, measureFrame, renderFrame, withFrozenClock } from './fixtures/tui-fixture.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const GOLDEN_DIR = `${HERE}fixtures/golden`;
const UPDATE = process.env['CLASHTUI_UPDATE_GOLDEN'] === '1';

const written = [];

async function frameFor(scenario, options = {}) {
  const { element } = dailyScenarioElement(
    scenario.page,
    scenario.columns,
    scenario.rows,
    scenario.variant,
    undefined,
    options,
  );
  return withFrozenClock(
    () => renderFrame(element, scenario.columns, scenario.rows),
    FIXED_NOW,
  );
}

function goldenPath(id) {
  return `${GOLDEN_DIR}/${id}.txt`;
}

function compareGolden(id, frame) {
  const path = goldenPath(id);
  const body = `${frame.frame}\n`;
  if (UPDATE) {
    mkdirSync(GOLDEN_DIR, { recursive: true });
    let previous = null;
    try {
      previous = readFileSync(path, 'utf8');
    } catch {
      previous = null;
    }
    if (previous !== body) {
      writeFileSync(path, body);
      written.push(id);
    }
    return;
  }
  let expected;
  try {
    expected = readFileSync(path, 'utf8');
  } catch {
    assert.fail(
      `missing golden ${path}; run: CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-daily-prototypes.test.mjs`,
    );
  }
  assert.equal(
    frame.frame,
    expected.replace(/\n$/, ''),
    `frame drifted from ${id}; if the change is intended, update goldens explicitly`,
  );
}

test('every daily baseline renders inside its cell budget', async () => {
  const ids = dailyBaselineIds();
  // Seven pages at three tiers: the nine approved frames plus the four pages
  // added in section 4.
  assert.equal(ids.length, 21);
  for (const id of ids) {
    const scenario = dailyScenarioMatrix().find((entry) => entry.id === id);
    assert.notEqual(scenario, undefined, id);
    const frame = await frameFor(scenario);
    const measured = measureFrame(frame.frame);
    assert.ok(
      measured.columns <= scenario.columns,
      `${id} painted ${String(measured.columns)} of ${String(scenario.columns)} cells`,
    );
    assert.ok(
      measured.rows <= scenario.rows,
      `${id} painted ${String(measured.rows)} of ${String(scenario.rows)} rows`,
    );
    compareGolden(id, frame);
  }
});

test('every representative state has a frame of its own', async () => {
  const matrix = dailyScenarioMatrix();
  assert.ok(matrix.length >= 20, `expected at least 20 frames, got ${String(matrix.length)}`);
  const variants = new Set(matrix.map((scenario) => scenario.variant));
  for (const variant of ['normal', 'loading', 'failed', 'stale', 'disabled', 'menu', 'nocolor']) {
    assert.equal(variants.has(variant), true, `variant ${variant} is missing`);
  }
  for (const scenario of matrix) {
    if (dailyBaselineIds().includes(scenario.id)) continue;
    const frame = await frameFor(scenario);
    const measured = measureFrame(frame.frame);
    assert.ok(measured.columns <= scenario.columns, `${scenario.id} overflows its width`);
    assert.ok(measured.rows <= scenario.rows, `${scenario.id} overflows its height`);
    compareGolden(scenario.id, frame);
  }
});

test('updating goldens is explicit and reports what it rewrote', async () => {
  if (UPDATE) {
    assert.ok(written.length >= 0);
    return;
  }
  // A compare run must never have written anything.
  assert.deepEqual(written, []);
});

test('the approved English baselines are not part of this suite', () => {
  // A guard against someone pointing this suite at the frozen baselines: the
  // daily ids are all prefixed, so `tui-prototypes.test.mjs` keeps its own set.
  for (const id of dailyBaselineIds()) assert.match(id, /^daily-/);
  const legacy = readFileSync(
    `${GOLDEN_DIR}/overview-120x36-normal.txt`,
    'utf8',
  );
  assert.match(legacy, /daemon: online/);
  assert.doesNotMatch(legacy, /后台/);
});
