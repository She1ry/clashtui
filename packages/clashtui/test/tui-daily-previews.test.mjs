/**
 * Daily preview artifact integrity (`optimize-tui-daily-experience`, task 1.4).
 *
 * The previews under `docs/ui-previews/optimize-tui-daily-experience/` are the
 * artifacts the user reviews. They must be traceable: each `.txt` has to equal
 * the golden the tests compare, the `.ansi` has to carry the SGR the real Ink
 * frame painted, the PNG/SVG have to exist, and the run that produced them has
 * to have made zero backend requests.
 *
 * This test reads committed files only; it never regenerates them and never
 * needs ImageMagick or a browser.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIR = `${ROOT}docs/ui-previews/optimize-tui-daily-experience`;
const GOLDEN_DIR = `${ROOT}packages/clashtui/test/fixtures/golden`;
const REVIEW = `${ROOT}docs/UI-DAILY-REVIEW.md`;

// Chalk decides its level at import time, so the live-render test loads the
// fixture dynamically after this assignment.
process.env['FORCE_COLOR'] = '1';

// Seven pages at three tiers. The first nine are the frames the user approved
// in section 1; the other twelve are the section-4 pages' baselines, whose
// review is recorded separately in the review document.
const BASELINES = [
  'overview',
  'proxies',
  'profiles',
  'connections',
  'logs',
  'activity',
  'system',
].flatMap((page) =>
  ['120x36', '80x24', '60x18'].map((size) => `daily-${page}-${size}-normal`),
);

function manifest() {
  return JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8'));
}

/**
 * Foreground codes that carry meaning: red..white and their bright variants.
 * `30`/`90` are excluded on purpose -- gray is the rule/border neutral, and an
 * all-gray frame is exactly the regression this guards against.
 */
const SEMANTIC_FG = new Set([31, 32, 33, 34, 35, 36, 37, 91, 92, 93, 94, 95, 96, 97]);

function analyzeSgr(text) {
  const histogram = new Map();
  let semantic = 0;
  for (const match of text.matchAll(/\x1b\[([0-9;]*)m/g)) {
    const params = (match[1] ?? '')
      .split(';')
      .filter((entry) => entry !== '')
      .map(Number);
    if (params.length === 0) params.push(0);
    for (let index = 0; index < params.length; index += 1) {
      const code = params[index];
      histogram.set(code, (histogram.get(code) ?? 0) + 1);
      if (SEMANTIC_FG.has(code)) semantic += 1;
      else if (code === 38) {
        const mode = params[index + 1];
        if (mode === 5) {
          semantic += 1;
          index += 2;
        } else if (mode === 2) {
          semantic += 1;
          index += 4;
        }
      }
    }
  }
  return { semantic, histogram };
}

function histogramText(histogram) {
  return [...histogram.entries()]
    .sort((left, right) => right[1] - left[1])
    .map(([code, count]) => `${String(code)}×${String(count)}`)
    .join(' ');
}

test('every baseline and representative state exists in every format', () => {
  assert.equal(BASELINES.length, 21);
  for (const id of BASELINES) {
    for (const extension of ['ansi', 'txt', 'svg', 'png']) {
      assert.equal(existsSync(`${DIR}/${id}.${extension}`), true, `${id}.${extension}`);
    }
  }
  const data = manifest();
  assert.ok(data.previews.length >= 20, `only ${String(data.previews.length)} previews`);
  for (const preview of data.previews) {
    for (const extension of ['ansi', 'txt', 'svg', 'png']) {
      assert.equal(existsSync(`${DIR}/${preview.id}.${extension}`), true, preview.id);
    }
  }
});

test('every preview text equals its golden frame', () => {
  for (const preview of manifest().previews) {
    const text = readFileSync(`${DIR}/${preview.id}.txt`, 'utf8').replace(/\n$/, '');
    const golden = readFileSync(`${GOLDEN_DIR}/${preview.id}.txt`, 'utf8').replace(/\n$/, '');
    assert.equal(text, golden, `${preview.id} drifted from its golden`);
  }
});

test('every colored preview paints semantic foregrounds and nocolor paints none', () => {
  for (const preview of manifest().previews) {
    const { semantic, histogram } = analyzeSgr(
      readFileSync(`${DIR}/${preview.id}.ansi`, 'utf8'),
    );
    const detail = `${preview.id} (${preview.variant}) SGR histogram: ${histogramText(histogram)}`;
    if (preview.variant === 'nocolor') {
      assert.equal(semantic, 0, `a no-color frame must not paint color. ${detail}`);
    } else {
      assert.ok(semantic > 0, `a colored frame painted no semantic color. ${detail}`);
    }
  }
});

test('the rendered text, not only the frame, carries the palette', () => {
  // The artifact test above judges the committed bytes; this one judges the
  // code, so dropping the `fg` -> `color` projection fails npm test even before
  // anyone regenerates a preview.
  return (async () => {
    const { dailyScenarioElement } = await import('./fixtures/daily-scenarios.mjs');
    const { renderFrame } = await import('./fixtures/tui-fixture.mjs');
    for (const page of ['overview', 'proxies', 'profiles']) {
      const { element } = dailyScenarioElement(page, 120, 36, 'normal');
      const frame = await renderFrame(element, 120, 36);
      const { semantic, histogram } = analyzeSgr(frame.raw);
      assert.ok(
        semantic > 0,
        `${page} painted no semantic color; the token style never reached Ink. SGR histogram: ${histogramText(histogram)}`,
      );
    }
    const mono = dailyScenarioElement('overview', 80, 24, 'nocolor');
    const frame = await renderFrame(mono.element, 80, 24);
    const { semantic, histogram } = analyzeSgr(frame.raw);
    assert.equal(
      semantic,
      0,
      `a NO_COLOR render painted color. SGR histogram: ${histogramText(histogram)}`,
    );
  })();
});

test('the manifest describes the files on disk and proves a silent backend', () => {
  const data = manifest();
  assert.equal(data.suite, 'daily');
  assert.equal(data.generatedFrom, 'test/fixtures/daily-scenarios.mjs');
  assert.equal(data.backendRequests, 0, 'preview generation must make no request');
  assert.equal(data.fixedNow, '2026-11-30T12:00:00.000Z');
  assert.match(data.terminal, /TERM=xterm-256color/);
  // A CJK-capable font is what makes the PNG review evidence readable.
  assert.match(data.font, /CJK/);

  const ids = new Set();
  for (const preview of data.previews) {
    assert.equal(ids.has(preview.id), false, `duplicate ${preview.id}`);
    ids.add(preview.id);
    const text = readFileSync(`${DIR}/${preview.id}.txt`);
    assert.equal(text.byteLength, preview.textBytes, preview.id);
    assert.equal(
      createHash('sha256').update(text).digest('hex'),
      preview.textSha256,
      preview.id,
    );
    assert.ok(preview.textBytes > 0, preview.id);
    assert.equal(preview.page !== undefined, true, preview.id);
    assert.equal(preview.variant !== undefined, true, preview.id);
    assert.ok(preview.columns >= 60 && preview.rows >= 18, preview.id);
  }
  for (const id of BASELINES) assert.equal(ids.has(id), true, id);
  for (const variant of ['loading', 'failed', 'stale', 'disabled', 'menu', 'nocolor']) {
    assert.equal(
      data.previews.some((preview) => preview.variant === variant),
      true,
      `variant ${variant} has no preview`,
    );
  }
});

test('the review document lists every baseline and states the approval honestly', () => {
  const doc = readFileSync(REVIEW, 'utf8');
  for (const id of BASELINES) {
    assert.match(doc, new RegExp(id), `${id} must be referenced`);
  }
  assert.match(doc, /backendRequests/);
  assert.match(doc, /## Approval/);
  const approval = doc.slice(doc.indexOf('## Approval'));
  // Until the user decides, the record says so; after it, it carries a date and
  // the exact scope. Neither state may be skipped or inferred.
  const pending = /\| decision \| \*\*pending\*\* \|/.test(approval);
  const approved =
    /\| decision \| \*\*approved\*\* \|/.test(approval) &&
    /\| date \| \d{4}-\d{2}-\d{2} \|/.test(approval);
  assert.equal(
    pending || approved,
    true,
    'the approval section must state either a pending decision or a dated approval',
  );
});

test('the approved English previews are untouched', () => {
  // The daily suite writes to its own directory; the redesign artifacts that a
  // human already approved must still describe the frames the legacy suite
  // renders.
  const legacy = `${ROOT}docs/ui-previews/redesign-tui-experience`;
  const data = JSON.parse(readFileSync(`${legacy}/manifest.json`, 'utf8'));
  assert.equal(data.generatedFrom, 'test/fixtures/prototype-scenarios.mjs');
  assert.equal(data.previews.length >= 24, true);
  assert.equal(
    readFileSync(`${legacy}/overview-120x36-normal.txt`, 'utf8'),
    readFileSync(`${GOLDEN_DIR}/overview-120x36-normal.txt`, 'utf8'),
  );
});
