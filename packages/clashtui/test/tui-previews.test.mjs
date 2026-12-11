/**
 * Preview artifact integrity (task 2.6).
 *
 * The previews in `docs/ui-previews/redesign-tui-experience/` are review
 * artifacts, but they must be traceable: each `.txt` has to equal the golden
 * frame the tests compare, the manifest has to describe the files that are
 * actually on disk, and the run that produced them must have made zero backend
 * requests.
 *
 * This test reads committed files only; it never regenerates them.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIR = `${ROOT}docs/ui-previews/redesign-tui-experience`;

// The live-render assertion below runs outside a PTY, where chalk would disable
// color before Ink ever sees a style. Force it so the frame carries the SGR the
// real TUI emits; the NO_COLOR half is stripped at the token layer, not here.
process.env['FORCE_COLOR'] = '1';

function manifest() {
  return JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8'));
}

/**
 * Foreground codes that carry meaning: red..white and their bright variants.
 * `30`/`90` are excluded on purpose -- gray is the border/muted neutral, and an
 * all-gray frame is exactly the regression this guards against.
 */
const SEMANTIC_FG = new Set([31, 32, 33, 34, 35, 36, 37, 91, 92, 93, 94, 95, 96, 97]);

/** Count semantic foregrounds and build a full SGR histogram for diagnostics. */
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

const BASELINES = ['overview', 'proxies', 'profiles'].flatMap((page) =>
  ['120x36', '80x24', '60x18'].map((size) => `${page}-${size}-normal`),
);

test('the nine baseline previews exist in every artifact format', () => {
  for (const id of BASELINES) {
    for (const extension of ['ansi', 'txt', 'svg', 'png']) {
      assert.equal(existsSync(`${DIR}/${id}.${extension}`), true, `${id}.${extension}`);
    }
  }
});

test('every preview text equals its golden frame', () => {
  for (const id of BASELINES) {
    const preview = readFileSync(`${DIR}/${id}.txt`, 'utf8').replace(/\n$/, '');
    const golden = readFileSync(
      `${ROOT}packages/clashtui/test/fixtures/golden/${id}.txt`,
      'utf8',
    ).replace(/\n$/, '');
    assert.equal(preview, golden, `${id} drifted from its golden`);
  }
});

test('every colored preview paints semantic foregrounds and nocolor paints none', () => {
  for (const preview of manifest().previews) {
    const { semantic, histogram } = analyzeSgr(readFileSync(`${DIR}/${preview.id}.ansi`, 'utf8'));
    const detail = `${preview.id} (${preview.variant}) SGR histogram: ${histogramText(histogram)}`;
    if (preview.variant === 'nocolor') {
      assert.equal(semantic, 0, `a no-color frame must not paint color. ${detail}`);
    } else {
      assert.ok(semantic > 0, `a colored frame painted no semantic color. ${detail}`);
    }
  }
});

test('a live render keeps the palette, and NO_COLOR removes it', async () => {
  // The artifact assertions above guard the committed files; this one guards the
  // code, so dropping the `fg`->`color` projection fails npm test even before
  // anyone regenerates a preview.
  const { PAGE_IDS, scenarioElement } = await import('./fixtures/prototype-scenarios.mjs');
  const { renderFrame } = await import('./fixtures/tui-fixture.mjs');

  for (const page of PAGE_IDS) {
    const { element } = scenarioElement(page, 120, 36, 'normal');
    const frame = await renderFrame(element, 120, 36);
    const { semantic, histogram } = analyzeSgr(frame.raw);
    assert.ok(
      semantic > 0,
      `${page} painted no semantic color; the token style never reached Ink. SGR histogram: ${histogramText(histogram)}`,
    );
  }

  const mono = scenarioElement('overview', 80, 24, 'nocolor');
  const frame = await renderFrame(mono.element, 80, 24);
  const { semantic, histogram } = analyzeSgr(frame.raw);
  assert.equal(
    semantic,
    0,
    `a NO_COLOR render painted color. SGR histogram: ${histogramText(histogram)}`,
  );
});

test('the manifest describes the files on disk and proves a silent backend', () => {
  const data = manifest();
  assert.equal(data.backendRequests, 0, 'preview generation must make no request');
  assert.equal(data.fixedNow, '2026-11-30T12:00:00.000Z');
  assert.match(data.terminal, /TERM=xterm-256color/);
  assert.equal(data.previews.length >= 24, true);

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
    assert.equal(existsSync(`${DIR}/${preview.id}.ansi`), true, preview.id);
    assert.equal(existsSync(`${DIR}/${preview.id}.svg`), true, preview.id);
    assert.equal(existsSync(`${DIR}/${preview.id}.png`), true, preview.id);
    assert.equal(preview.page !== undefined, true);
    assert.equal(preview.variant !== undefined, true);
  }
  for (const id of BASELINES) assert.equal(ids.has(id), true, id);
});

test('the review document records the user approval and its scope', () => {
  const doc = readFileSync(`${ROOT}docs/UI-REDESIGN-REVIEW.md`, 'utf8');
  for (const id of BASELINES) {
    assert.match(doc, new RegExp(id), `${id} must be referenced`);
  }
  assert.match(doc, /backendRequests/);
  assert.match(doc, /Status: approved by the user on \d{4}-\d{2}-\d{2}/);
  const approval = doc.slice(doc.indexOf('## Approval'));
  assert.match(approval, /\| decision \| \*\*approved\*\* \|/);
  assert.match(approval, /\| date \| \d{4}-\d{2}-\d{2} \|/);
  assert.match(approval, /nine baseline frames/);
  assert.match(approval, /not\s+covered/i);
  for (const page of ['overview', 'proxies', 'profiles']) {
    assert.match(approval, new RegExp(page), page);
  }
  for (const size of ['120×36', '80×24', '60×18']) {
    assert.match(approval, new RegExp(size), size);
  }
});
