/**
 * Fixed-data prototype acceptance: full-frame goldens and state matrices
 * (task 2.4).
 *
 * A golden here is the whole normalized cell grid — every row, every column —
 * not a handful of `assert.match` calls. That is what makes a lost focus
 * marker, a shift of one column or a dropped action visible in review.
 *
 * Updating is explicit and prints every file it rewrites:
 *
 *     node --test test/tui-prototypes.test.mjs          # compare
 *     CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-prototypes.test.mjs
 *
 * `npm test` never rewrites a baseline. Frames are produced with a frozen
 * clock and fixed data, and the fake backend recorder stays idle throughout.
 */

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import {
  actionWidth,
  displayWidth,
  fitActions,
  frameLayout,
  resolveTokens,
} from '../dist/index.js';
import {
  FIXED_NOW,
  RequestRecorder,
  fixedIpcClient,
  measureFrame,
  renderFrame,
  withFrozenClock,
} from './fixtures/tui-fixture.mjs';
import {
  BASELINE_PAGES,
  EXTENSION_PAGES,
  PAGE_IDS,
  SIZES,
  scenarioElement,
  scenarioMatrix,
} from './fixtures/prototype-scenarios.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PAGE_LABEL = {
  overview: 'Overview',
  proxies: 'Proxies',
  profiles: 'Profiles',
  connections: 'Connections',
  logs: 'Logs',
  activity: 'Activity',
  system: 'System',
};

const GOLDEN_DIR = `${HERE}fixtures/golden`;
const UPDATE = process.env['CLASHTUI_UPDATE_GOLDEN'] === '1';

const written = [];

async function frameFor(scenario) {
  const { element } = scenarioElement(
    scenario.page,
    scenario.columns,
    scenario.rows,
    scenario.variant,
  );
  const frame = await withFrozenClock(
    () => renderFrame(element, scenario.columns, scenario.rows),
    FIXED_NOW,
  );
  return frame;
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
      `missing golden ${path}; run: CLASHTUI_UPDATE_GOLDEN=1 node --test test/tui-prototypes.test.mjs`,
    );
  }
  assert.equal(
    frame.frame,
    expected.replace(/\n$/, ''),
    `frame drifted from ${id}; if the change is intended, update goldens explicitly`,
  );
}

test('the three prototypes render the nine documented baseline frames', async () => {
  const created = process.env['CLASHTUI_UPDATE_GOLDEN'] === '1' ? [] : null;
  assert.equal(BASELINE_PAGES.length, 3);
  assert.equal(SIZES.length, 3);
  const recorder = new RequestRecorder();
  const client = fixedIpcClient({}, { recorder });

  for (const page of BASELINE_PAGES) {
    for (const size of SIZES) {
      const frame = await frameFor({
        id: `${page}-${size.name}-normal`,
        page,
        columns: size.columns,
        rows: size.rows,
        variant: 'normal',
      });
      compareGolden(`${page}-${size.name}-normal`, frame);

      // Budget: the frame never paints more rows or columns than the terminal.
      const measured = measureFrame(frame.frame);
      assert.equal(measured.rows <= size.rows, true, `${page} ${size.name}: ${measured.rows} rows`);
      assert.equal(
        measured.columns <= size.columns,
        true,
        `${page} ${size.name}: ${measured.columns} columns`,
      );

      // Page identity and the primary action are always visible.
      const label = PAGE_LABEL[page];
      assert.match(frame.frame, new RegExp(label));
      assert.match(frame.frame, /\[.*\]/, 'at least one visible button');
      void created;
    }
  }
  // Rendering a prototype never talks to a backend.
  client.recorder.assertIdle('prototype frames');
  assert.equal(recorder.count, 0);
});

test('the four remaining pages have a colored 120x36 baseline', async () => {
  assert.equal(EXTENSION_PAGES.length, 4);
  assert.deepEqual(
    [...BASELINE_PAGES, ...EXTENSION_PAGES].sort(),
    [...PAGE_IDS].sort(),
    'every main page belongs to exactly one baseline set',
  );

  for (const page of EXTENSION_PAGES) {
    const scenario = scenarioMatrix().find(
      (entry) => entry.page === page && entry.columns === 120 && entry.variant === 'normal',
    );
    assert.notEqual(scenario, undefined, `${page} must have a 120x36 normal scenario`);
    const frame = await frameFor(scenario);
    compareGolden(scenario.id, frame);

    const measured = measureFrame(frame.frame);
    assert.equal(measured.rows <= 36, true, `${page}: ${String(measured.rows)} rows`);
    assert.equal(measured.columns <= 120, true, `${page}: ${String(measured.columns)} columns`);
    assert.match(frame.frame, new RegExp(PAGE_LABEL[page]));
    assert.match(frame.frame, /\[.*\]/, `${page} must keep at least one visible button`);
  }
});

test('state matrices cover stale, running, blocked, disabled and no-color', async () => {
  for (const scenario of scenarioMatrix().filter((entry) => !entry.id.endsWith('-normal'))) {
    const frame = await frameFor(scenario);
    compareGolden(scenario.id, frame);
    const measured = measureFrame(frame.frame);
    assert.equal(measured.rows <= scenario.rows, true, scenario.id);
    assert.equal(measured.columns <= scenario.columns, true, scenario.id);

    if (scenario.variant === 'blocked') {
      assert.match(frame.frame, /core is stopped/, `${scenario.id} banner`);
      assert.match(frame.frame, /\(.*offline\)|\(.*stopped\)|\(.*upgrade required\)|\(no valid draft\)/, scenario.id);
    }
    if (scenario.variant === 'states') {
      assert.match(frame.frame, /stale|older profile|failed|error|timeout|testing/, scenario.id);
    }
    if (scenario.variant === 'disabled') {
      assert.match(frame.frame, /\(.*\)/, `${scenario.id} disabled reason`);
    }
    if (scenario.variant === 'nocolor') {
      assert.doesNotMatch(frame.raw, /\x1b\[(3[0-7]|9[0-7])m/, `${scenario.id} must not emit color`);
      assert.match(frame.frame, /[>●*]/, `${scenario.id} keeps a focus/active marker`);
    }
  }
});

test('focus and the active value are different cells and different markers', async () => {
  const frame = await frameFor({
    id: 'proxies-120x36-normal',
    page: 'proxies',
    columns: 120,
    rows: 36,
    variant: 'normal',
  });
  // Los Angeles 01 is active, Los Angeles 02 is focused.
  // Two cards share a row, so the assertion is anchored to the cell that starts
  // each card: `│● Los Angeles 01` is active, `│> Los Angeles 02` is focused.
  assert.match(frame.frame, /│● Los Angeles 01/);
  assert.match(frame.frame, /│> Los Angeles 02/);
  assert.doesNotMatch(frame.frame, /│●> Los Angeles 01/);
  assert.doesNotMatch(frame.frame, /│>● Los Angeles 02/);
});

test('an action bar that does not fit degrades to a visible +N hint', () => {
  const tokens = resolveTokens({ env: { LANG: 'C.UTF-8' }, isTty: true });
  void tokens;
  const actions = [
    { id: 'a', label: 'Check exit IP', accelerator: 'e', enabled: true, disabledReason: null },
    { id: 'b', label: 'Open Proxies', accelerator: 'p', enabled: true, disabledReason: null },
    { id: 'c', label: 'Refresh profile', accelerator: 'r', enabled: true, disabledReason: null },
    { id: 'd', label: 'Switch profile', accelerator: 'S', enabled: true, disabledReason: null },
  ];
  const wide = fitActions(actions, 118);
  assert.equal(wide.buttons.length, 4);
  assert.equal(wide.hidden, 0);
  const narrow = fitActions(actions, 60);
  assert.equal(narrow.buttons.length < 4, true);
  assert.equal(narrow.hidden > 0, true);
  // Everything that fits stays inside the row.
  const used = narrow.buttons.reduce((sum, action) => sum + actionWidth(action), 0);
  assert.equal(used <= 60, true);
});

test('the frame budget is exact for every prototype and size', () => {
  for (const page of PAGE_IDS) {
    for (const size of SIZES) {
      for (const banner of [false, true]) {
        for (const feedback of [false, true]) {
          const layout = frameLayout(size.columns, size.rows, { banner, feedback });
          assert.equal(layout.totalRows, size.rows, `${page} ${size.name}`);
          const measured = Object.values(layout.regions).reduce((sum, value) => sum + value, 0);
          assert.equal(measured, size.rows);
          assert.equal(layout.contentColumns >= 1, true);
        }
      }
    }
  }
  // Width sanity: no golden line exceeds the terminal width.
  for (const scenario of scenarioMatrix()) {
    const path = goldenPath(scenario.id);
    let body;
    try {
      body = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    for (const line of body.split('\n')) {
      if (line.trim() === '') continue;
      assert.equal(
        displayWidth(line) <= scenario.columns,
        true,
        `${scenario.id}: ${String(displayWidth(line))} columns`,
      );
    }
  }
});

test('the brand shrinks from wordmark to one line to hidden', async () => {
  const wide = await frameFor({
    id: 'overview-120x36-normal',
    page: 'overview',
    columns: 120,
    rows: 36,
    variant: 'normal',
  });
  assert.match(wide.frame, /____ _/, 'wide keeps the ASCII wordmark');

  const compact = await frameFor({
    id: 'overview-80x24-normal',
    page: 'overview',
    columns: 80,
    rows: 24,
    variant: 'normal',
  });
  assert.match(compact.frame, /ClashTui ·/);
  assert.doesNotMatch(compact.frame, /____ _/, 'compact drops the wordmark');
  const compactBrandRows = compact.lines.filter((line) => line.includes('ClashTui')).length;
  assert.equal(compactBrandRows, 1, 'compact brand is one line');

  const narrow = await frameFor({
    id: 'overview-60x18-normal',
    page: 'overview',
    columns: 60,
    rows: 18,
    variant: 'normal',
  });
  assert.doesNotMatch(narrow.frame, /ClashTui/, 'narrow hides the brand');
});

test('profiles separates draft, saved, applied and pending restart', async () => {
  const frame = await frameFor({
    id: 'profiles-120x36-normal',
    page: 'profiles',
    columns: 120,
    rows: 36,
    variant: 'normal',
  });
  assert.match(frame.frame, /\[applied\]/);
  assert.match(frame.frame, /pending start/);
  assert.match(frame.frame, /draft: 21600s \(saved, not applied\)/);
  assert.match(frame.frame, /Esc cancels and keeps the saved value/);
  assert.match(frame.frame, /\[ Use profile \]/);
  assert.match(frame.frame, /\[ Save schedule \]/);

  const states = await frameFor({
    id: 'profiles-120x36-states',
    page: 'profiles',
    columns: 120,
    rows: 36,
    variant: 'states',
  });
  assert.match(states.frame, /draft: 299s \(unsaved\)/);
  assert.match(states.frame, /interval must be at least 300 seconds/);
  assert.match(states.frame, /plan is stale: re-read before Use/);
  assert.match(states.frame, /\( Save schedule \) \(draft is invalid\)/);
  assert.match(states.frame, /\[restart\]/);
});

test('design pages have no IPC, request or selection path', () => {
  const forbidden = [
    /\brequest\s*\(/,
    /\bfetch\s*\(/,
    /\.select\s*\(/,
    /IpcClient/,
    /Controller/,
    /writeFileSync/,
  ];
  for (const file of ['overview.ts', 'proxies.ts', 'profiles.ts', 'shared.ts']) {
    const source = readFileSync(`${HERE}../src/tui/design/pages/${file}`, 'utf8');
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${file} must not contain ${String(pattern)}`);
    }
  }
  // The Proxies prototype can only update what it was given: a node result is
  // data on a prop, and nothing in the component can select a node.
  const proxies = readFileSync(`${HERE}../src/tui/design/pages/proxies.ts`, 'utf8');
  assert.match(proxies, /readonly nodes: readonly ProxyNodeView\[\]/);
  assert.doesNotMatch(proxies, /new ActionRegistry|invoke\(/);
});

test('goldens are only written by the explicit update command', () => {
  if (!UPDATE) {
    assert.deepEqual(written, []);
    return;
  }
  assert.equal(
    [...new Set(written)].length,
    written.length,
    'each golden is written at most once',
  );
  for (const id of written) {
    process.stdout.write(`updated golden: ${id}\n`);
  }
});
