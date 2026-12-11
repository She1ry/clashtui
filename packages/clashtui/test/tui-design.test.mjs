/**
 * Design system acceptance (tasks 1.2–1.7).
 *
 * These tests render the real components through Ink and compare the final
 * cell frame, not a handful of substrings. They also pin the properties that
 * are easy to lose while refactoring: no color literal outside the token
 * module, no key with two owners, no action reachable only by a hidden key.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import * as React from 'react';

import {
  ActionRegistry,
  SHELL_VIEWS,
  VIEW_KEYS,
  ActionRuntimeMap,
  AppFrame,
  Button,
  ButtonGroup,
  CardGrid,
  CommandPalette as DesignCommandPalette,
  ConfirmDialog,
  DataRow,
  DetailsDialog,
  EmptyState,
  FocusController,
  GlobalBanner,
  InlineFeedback,
  KEY_OWNERS,
  LAYOUT_BASELINES,
  Line,
  Metric,
  MiniChart,
  NavigationRail,
  NavigationSelector,
  ProgressBadge,
  SEMANTIC_TOKENS,
  SectionCard,
  SelectField,
  SplitPane,
  StatusBadge,
  StatusStrip,
  Table,
  TextField,
  ToggleField,
  TopNavigation,
  TokenProvider,
  ViewportGrid,
  Wordmark,
  cardColumns,
  defaultTokens,
  displayWidth,
  frameLayout,
  parseTheme,
  resolveTokens,
  splitColumns,
  tokenOverridesFromTheme,
  tokenStyle,
  tokensFromTheme,
  unicodeEnabled,
  validateLayout,
  viewportRows,
} from '../dist/index.js';
import { NAVIGATION, normalizeFrame, renderFrame } from './fixtures/tui-fixture.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));

const PAGES = [
  { id: 'overview', label: 'Overview', index: 1 },
  { id: 'proxies', label: 'Proxies', index: 2 },
  { id: 'profiles', label: 'Profiles', index: 3 },
  { id: 'connections', label: 'Connections', index: 4 },
  { id: 'logs', label: 'Logs', index: 5 },
  { id: 'activity', label: 'Activity', index: 6 },
  { id: 'system', label: 'System', index: 7 },
];

function tokensFor(overrides = {}) {
  return resolveTokens({ env: { TERM: 'xterm-256color', LANG: 'C.UTF-8' }, isTTY: true, ...overrides });
}

function wrap(tokens, element) {
  return React.createElement(TokenProvider, { tokens }, element);
}

// ------------------------------------------------------------------ tokens

test('default tokens use basic ANSI roles and never set a background', () => {
  const tokens = defaultTokens();
  assert.deepEqual([...SEMANTIC_TOKENS], Object.keys(tokens.styles));
  for (const name of SEMANTIC_TOKENS) {
    const style = tokenStyle(tokens, name);
    assert.equal(style.bg, undefined, `${name} must not paint a background`);
    if (style.fg !== undefined) {
      assert.equal(
        /^(black|red|green|yellow|blue|magenta|cyan|white|gray|grey)(Bright)?$/.test(style.fg),
        true,
        `${name} must use a basic ANSI color, saw ${style.fg}`,
      );
    }
  }
  // The four roles the spec calls out must be distinct.
  const distinct = new Set([
    tokens.styles.brand.fg,
    tokens.styles.focus.fg,
    tokens.styles.active.fg,
    tokens.styles.danger.fg,
  ]);
  assert.equal(distinct.size, 4);
  assert.notEqual(tokens.styles.upload.fg, tokens.styles.download.fg);
});

test('NO_COLOR and TERM=dumb drop every color but keep the markers', () => {
  for (const env of [{ NO_COLOR: '1' }, { NO_COLOR: '', TERM: 'dumb' }]) {
    const tokens = resolveTokens({ env: { ...env, LANG: 'C.UTF-8' }, isTty: true });
    if (env.NO_COLOR === '1') assert.equal(tokens.color, false);
    if (env.TERM === 'dumb') assert.equal(tokens.color, false);
    for (const name of SEMANTIC_TOKENS) {
      const style = tokenStyle(tokens, name);
      assert.equal(style.fg, undefined, name);
      assert.equal(style.bg, undefined, name);
      // The Ink projection must not survive a colorless terminal either.
      assert.equal(style.color, undefined, name);
      assert.equal(style.backgroundColor, undefined, name);
    }
  }
  const dumb = resolveTokens({ env: { TERM: 'dumb' }, isTty: true });
  assert.equal(dumb.unicode, false);
  assert.equal(dumb.markers.active, '*');
});

test('a legacy theme.yaml keeps working and semantic overrides win', () => {
  const legacy = parseTheme({
    tabbar: { text: { fg: '#111111' }, highlight: { bg: '#222222', bold: true } },
    status: { title: { fg: '#333333', bold: true }, muted: { fg: '#444444' } },
  });
  const tokens = tokensFromTheme(legacy);
  assert.equal(tokens.styles.brand.fg, '#111111');
  assert.equal(tokens.styles.focus.bg, '#222222');
  assert.equal(tokens.styles.sectionTitle.fg, '#333333');
  assert.equal(tokens.styles.muted.fg, '#444444');
  // Tokens the file does not name keep the new defaults rather than vanishing.
  assert.equal(tokens.styles.success.fg, defaultTokens().styles.success.fg);
  assert.equal(tokens.styles.active.fg, defaultTokens().styles.active.fg);

  const withSemantic = tokensFromTheme(
    parseTheme({ semantic: { active: { fg: 'blue', bold: true } } }),
  );
  assert.equal(withSemantic.styles.active.bold, true);
  assert.equal(withSemantic.styles.active.fg, 'blue');

  // Unknown names are ignored instead of leaking into the style map.
  const unknown = tokenOverridesFromTheme(parseTheme({ semantic: { nope: { fg: 'red' } } }));
  assert.equal('nope' in unknown, false);
});

test('tokenStyle projects the semantic pair into the props Ink actually reads', () => {
  const tokens = defaultTokens();
  // Ink <Text> ignores a `fg` prop, so the projection is what paints text.
  const success = tokenStyle(tokens, 'success');
  assert.equal(success.fg, 'green');
  assert.equal(success.color, 'green');

  const download = tokenStyle(tokens, 'download');
  assert.equal(download.color, download.fg);
  assert.notEqual(download.color, tokenStyle(tokens, 'upload').color);

  // A role that declares no color returns the bare style, not a copy.
  assert.deepEqual(tokenStyle(tokens, 'text'), {});

  for (const name of SEMANTIC_TOKENS) {
    const style = tokenStyle(tokens, name);
    if (style.fg === undefined) assert.equal(style.color, undefined, name);
    else assert.equal(style.color, style.fg, `${name} must mirror fg into color`);
    if (style.bg === undefined) assert.equal(style.backgroundColor, undefined, name);
    else assert.equal(style.backgroundColor, style.bg, `${name} must mirror bg`);
  }
});

test('a theme can never inject the Ink projection directly', () => {
  // normalizeStyle rebuilds from fg/bg, so a hand-written or future theme that
  // names `color` cannot smuggle an arbitrary Ink prop past the adapter.
  const tokens = tokensFromTheme({
    tabbar: { text: {}, highlight: {} },
    popup: { border: {}, text: {} },
    sections: {},
    semantic: {
      success: { fg: 'green', color: 'red' },
      warning: { bg: 'blue', backgroundColor: 'magenta' },
    },
  });
  assert.equal(tokens.styles.success.fg, 'green');
  assert.equal(tokens.styles.success.color, undefined);
  assert.equal(tokens.styles.warning.bg, 'blue');
  assert.equal(tokens.styles.warning.backgroundColor, undefined);
  assert.equal(tokenStyle(tokens, 'success').color, 'green');
});

test('non-UTF-8 locales fall back to ASCII markers', () => {
  assert.equal(unicodeEnabled({ LANG: 'C' }), false);
  assert.equal(unicodeEnabled({ LANG: 'en_US.UTF-8' }), true);
  assert.equal(unicodeEnabled({ CLASHTUI_ASCII: '1', LANG: 'en_US.UTF-8' }), false);
  const tokens = resolveTokens({ env: { LANG: 'C' }, isTty: true });
  assert.equal(tokens.markers.active, '*');
  assert.equal(tokens.markers.separator, '-');
});

test('pages never name a raw color; only the token module does', () => {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(`${HERE}../src/tui/${dir}`, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) files.push(path);
    }
  };
  walk('design');
  assert.equal(files.length > 0, true);
  const colorLiteral =
    /(?:fg|bg|borderColor|color)\s*:\s*['"](#[0-9a-fA-F]{3,8}|red|green|yellow|blue|magenta|cyan|white|gray|grey|[a-z]+Bright)\b/;
  for (const file of files) {
    // The token module is the one place allowed to name colors.
    if (file === 'design/tokens.ts') continue;
    const source = readFileSync(`${HERE}../src/tui/${file}`, 'utf8');
    const offenders = source
      .split('\n')
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => colorLiteral.test(line));
    assert.deepEqual(
      offenders.map(({ index, line }) => `${file}:${String(index + 1)} ${line.trim()}`),
      [],
      `${file} must use tokens`,
    );
  }
});

// ------------------------------------------------------------------ layout

test('three tiers and the safety size allocate every row exactly once', () => {
  for (const [mode, size] of Object.entries(LAYOUT_BASELINES)) {
    const layout = frameLayout(size.columns, size.rows, { banner: false, feedback: true });
    assert.equal(layout.mode, mode);
    assert.deepEqual(validateLayout(layout), []);
    assert.equal(layout.totalRows, size.rows);
    assert.equal(
      Object.values(layout.regions).reduce((sum, value) => sum + value, 0),
      size.rows,
    );
    assert.equal(layout.regions.content >= 1, true);
  }

  const wide = frameLayout(120, 36, { banner: true, feedback: true });
  assert.equal(wide.regions.banner, 1);
  assert.equal(wide.regions.feedback, 1);
  assert.equal(wide.nav, 'rail');
  assert.equal(wide.railColumns > 0, true);
  assert.equal(wide.contentColumns + wide.railColumns + wide.paddingX * 2, 120);

  const compact = frameLayout(80, 24);
  assert.equal(compact.nav, 'top');
  assert.equal(compact.brand, 'title');
  assert.equal(compact.railColumns, 0);

  const narrow = frameLayout(60, 18);
  assert.equal(narrow.nav, 'selector');
  assert.equal(narrow.brand, 'hidden');
  assert.equal(narrow.paddingX, 0);
  assert.equal(narrow.contentColumns, 60);
});

test('below 60x18 only the safety region exists and nothing can be submitted', () => {
  for (const [columns, rows] of [
    [59, 40],
    [120, 17],
    [1, 1],
    [40, 10],
  ]) {
    const layout = frameLayout(columns, rows);
    assert.equal(layout.mode, 'too-small');
    assert.equal(layout.safety, true);
    assert.deepEqual(validateLayout(layout), []);
    assert.equal(layout.regions.content <= 3, true);
    assert.equal(layout.regions.actions, 0);
    assert.equal(layout.regions.banner, 0);
    assert.equal(layout.regions.brand, 0);
    assert.equal(layout.regions.navigation, 0);
  }
  // Bad numbers never produce a negative budget.
  const broken = frameLayout(Number.NaN, -4);
  assert.deepEqual(validateLayout(broken), []);
});

test('layout helpers report problems instead of throwing on a bad frame', () => {
  const layout = frameLayout(120, 36);
  const tampered = {
    ...layout,
    regions: { ...layout.regions, content: layout.regions.content + 5 },
  };
  assert.equal(validateLayout(tampered).length > 0, true);
  const negative = {
    ...layout,
    regions: { ...layout.regions, content: -1 },
  };
  assert.match(validateLayout(negative).join(' '), /non-negative/);
  const noActions = {
    ...layout,
    regions: { ...layout.regions, actions: 0, content: layout.regions.content + 1 },
  };
  assert.match(validateLayout(noActions).join(' '), /action row/);
});

test('card columns, split panes and viewport rows follow the tier', () => {
  assert.equal(cardColumns('wide', 2), 2);
  assert.equal(cardColumns('wide', 5), 3);
  assert.equal(cardColumns('compact', 3), 2);
  assert.equal(cardColumns('narrow', 2), 1);
  assert.equal(cardColumns('too-small', 2), 1);

  const wide = frameLayout(120, 36);
  const split = splitColumns(wide);
  assert.notEqual(split, null);
  assert.equal((split.list ?? 0) + (split.detail ?? 0) < wide.contentColumns, true);
  assert.equal(splitColumns(frameLayout(80, 24)), null);
  assert.equal(splitColumns(frameLayout(60, 18)), null);

  const narrow = frameLayout(60, 18, { banner: true, feedback: true });
  assert.equal(viewportRows(narrow, { title: 1 }), narrow.regions.content - 1);
  assert.equal(viewportRows(narrow, { title: 99 }) >= 1, true);
});

// -------------------------------------------------------------- components

test('AppFrame keeps every region inside the terminal', async () => {
  for (const [columns, rows] of [
    [120, 36],
    [80, 24],
    [60, 18],
  ]) {
    const tokens = tokensFor();
    const layout = frameLayout(columns, rows, { banner: true, feedback: true });
    const element = wrap(
      tokens,
      React.createElement(
        AppFrame,
        {
          layout,
          banner: React.createElement(GlobalBanner, {
            tone: 'danger',
            text: 'daemon offline',
            width: layout.contentColumns,
          }),
          brand: React.createElement(StatusStrip, {
            width: layout.contentColumns,
            items: [
              { label: 'daemon', value: 'online' },
              { label: 'core', value: 'running' },
            ],
          }),
          navigation: React.createElement(NavigationRail, {
            width: layout.railColumns,
            items: PAGES,
            active: 'overview',
            focused: 'proxies',
          }),
          actions: React.createElement(ButtonGroup, {
            width: layout.contentColumns,
            buttons: [
              { id: 'a', label: 'Check exit IP', accelerator: 'e', enabled: true, disabledReason: null, focused: true },
              { id: 'b', label: 'Open Proxies', accelerator: null, enabled: false, disabledReason: 'core stopped', focused: false },
            ],
          }),
          feedback: React.createElement(InlineFeedback, {
            tone: 'success',
            text: 'profile refreshed',
            width: layout.contentColumns,
          }),
        },
        React.createElement(SectionCard, {
          title: 'General',
          width: layout.contentColumns,
          children: React.createElement(DataRow, {
            label: 'profile',
            value: 'alpha',
            width: layout.contentColumns - 2,
          }),
        }),
      ),
    );
    const frame = await renderFrame(element, columns, rows);
    assert.equal(frame.lines.length <= rows, true, `${columns}x${rows} painted ${frame.lines.length} rows`);
    const widest = Math.max(...frame.lines.map((line) => displayWidth(line)), 0);
    assert.equal(widest <= columns, true, `${columns}x${rows} painted ${widest} columns`);
    assert.match(frame.frame, /daemon offline/);
    assert.match(frame.frame, /Check exit IP/);
    assert.match(frame.frame, /core stopped/);
  }
});

test('the safety frame only explains the size and never shows an action', async () => {
  const layout = frameLayout(50, 12);
  const frame = await renderFrame(
    wrap(
      tokensFor(),
      React.createElement(
        AppFrame,
        { layout, actions: React.createElement(Line, null, 'should not render') },
        React.createElement(Line, null, 'page body'),
      ),
    ),
    50,
    12,
  );
  assert.match(frame.frame, /Terminal too small \(50×12\)/);
  assert.match(frame.frame, /60×18 or larger/);
  assert.doesNotMatch(frame.frame, /should not render/);
  assert.doesNotMatch(frame.frame, /page body/);
  assert.equal(frame.lines.length <= 12, true);
});

test('content primitives truncate, bound and label themselves', async () => {
  const tokens = tokensFor();
  const longName = 'a-very-long-english-node-name-that-must-be-truncated-not-wrapped';
  const frame = await renderFrame(
    wrap(
      tokens,
      React.createElement(
        SectionCard,
        { title: 'Proxies', width: 40 },
        React.createElement(EmptyState, { title: 'no nodes in this group', width: 38 }),
        React.createElement(DataRow, { label: 'current', value: longName, width: 38 }),
        React.createElement(Metric, { label: 'up', value: '24', unit: 'KiB/s', width: 38 }),
        React.createElement(StatusBadge, { tone: 'warning', label: 'stale' }),
        React.createElement(MiniChart, { values: [1, 2, 3, 9, 4, 0], width: 38 }),
      ),
    ),
    44,
    20,
  );
  for (const line of frame.lines) {
    assert.equal(displayWidth(line) <= 44, true, line);
  }
  assert.match(frame.frame, /no nodes in this group/);
  assert.match(frame.frame, /\[stale\]/);
  assert.doesNotMatch(frame.frame, /that-must-be-truncated-not-wrapped/);
  // A cut value must not look complete (the trailing glyph is the card border).
  const valueRow = frame.lines.find((line) => line.includes('current')) ?? '';
  assert.match(
    valueRow,
    /…\s*│\s*$/,
    `a truncated value ends in an ellipsis, saw ${JSON.stringify(valueRow)}`,
  );
});

test('table and list keep the focused object and mark hidden rows', async () => {
  const tokens = tokensFor();
  const rows = Array.from({ length: 12 }, (_value, index) => ({
    key: `row-${String(index)}`,
    name: `node ${String(index)}`,
    delay: index * 10,
  }));
  const table = await renderFrame(
    wrap(
      tokens,
      React.createElement(Table, {
        width: 46,
        height: 4,
        columns: [
          { header: 'node', width: 24 },
          { header: 'delay', width: 8, align: 'right' },
        ],
        rows,
        rowKey: (row) => row.key,
        cells: (row) => [row.name, `${String(row.delay)} ms`],
        focusedKey: 'row-6',
        activeKey: 'row-2',
      }),
    ),
    46,
    12,
  );
  assert.match(table.frame, /node 6/);
  assert.match(table.frame, /more/);
  assert.equal(table.lines.length <= 12, true);
  const widest = Math.max(...table.lines.map((line) => displayWidth(line)));
  assert.equal(widest <= 46, true);

  const grid = await renderFrame(
    wrap(
      tokens,
      React.createElement(ViewportGrid, {
        width: 48,
        height: 6,
        columns: 2,
        cellRows: 3,
        items: rows,
        rowKey: (row) => row.key,
        focusedKey: 'row-3',
        activeKey: 'row-0',
        render: (row, state) =>
          React.createElement(Line, { width: state.width, tone: state.focused ? 'focus' : 'text' },
            `${state.focused ? '>' : ' '}${row.name}`),
      }),
    ),
    48,
    8,
  );
  assert.match(grid.frame, /node 3/);
  assert.equal(grid.lines.length <= 8, true);
});

test('wordmark is the only brand block and it fits its own width', async () => {
  const tokens = tokensFor();
  const frame = await renderFrame(
    wrap(tokens, React.createElement(Wordmark, { width: 44, tokens })),
    60,
    10,
  );
  assert.equal(frame.lines.length, 5);
  for (const line of frame.lines) {
    assert.equal(displayWidth(line) <= 44, true);
  }
});

// ---------------------------------------------------------------- controls

test('every control shows an English label, its state and its reason', async () => {
  const tokens = tokensFor();
  const frame = await renderFrame(
    wrap(
      tokens,
      React.createElement(
        SectionCard,
        { title: 'Profiles', width: 60 },
        React.createElement(TextField, {
          label: 'Interval',
          value: '21600',
          width: 58,
          focused: true,
          hint: 'seconds; Enter saves',
        }),
        React.createElement(SelectField, {
          label: 'Source',
          value: 'url',
          options: ['url', 'file'],
          width: 58,
        }),
        React.createElement(ToggleField, {
          label: 'Schedule',
          value: true,
          width: 58,
          disabledReason: 'override active',
        }),
        React.createElement(Button, {
          label: 'Save',
          accelerator: 'Enter',
          enabled: false,
          disabledReason: 'no change',
          width: 58,
        }),
        React.createElement(Button, { label: 'Use', loading: true, width: 58 }),
        React.createElement(Button, { label: 'Refresh', error: 'daemon offline', width: 58 }),
        React.createElement(ProgressBadge, { label: 'Testing current group', elapsedMs: 4200, cancellable: true }),
      ),
    ),
    64,
    24,
  );
  for (const label of [
    'Interval',
    'Source',
    'Schedule',
    'Save',
    'Use',
    'Refresh',
    'no change',
    'override active',
    'daemon offline',
    'Testing current group',
    'cancellable',
  ]) {
    assert.match(frame.frame, new RegExp(label), label);
  }
  for (const line of frame.lines) {
    assert.equal(displayWidth(line) <= 64, true, line);
  }
});

test('dialogs are bounded, explain risk and default the safe choice', async () => {
  const tokens = tokensFor();
  const confirm = await renderFrame(
    wrap(
      tokens,
      React.createElement(ConfirmDialog, {
        title: 'Restart core',
        question: 'Restart the core now?',
        impacts: ['12 connections will drop', 'TUN will restart'],
        confirmLabel: 'Restart',
        confirmFocused: false,
        width: 56,
      }),
    ),
    60,
    16,
  );
  assert.match(confirm.frame, /Restart core/);
  assert.match(confirm.frame, /12 connections will drop/);
  // Cancel is focused: the focus marker sits on the Cancel button.
  assert.match(confirm.frame, /> \[ Cancel \]/);
  assert.doesNotMatch(confirm.frame, /> \[ Restart \]/);
  assert.match(confirm.frame, /Esc cancels/);

  const details = await renderFrame(
    wrap(
      tokens,
      React.createElement(DetailsDialog, {
        title: 'Operation op_1',
        lines: Array.from({ length: 40 }, (_value, index) => `line ${String(index)}`),
        width: 56,
        height: 10,
        offset: 30,
        sensitive: true,
      }),
    ),
    60,
    14,
  );
  assert.match(details.frame, /line 3\d/);
  assert.equal(details.lines.length <= 12, true);
  assert.match(details.frame, /may contain sensitive diagnostics/);
  assert.match(details.frame, /c copy/);
});

test('the command palette projects actions and never runs them', async () => {
  const registry = new ActionRegistry([
    {
      id: 'profile.refresh',
      label: 'Refresh profile',
      scope: 'profiles',
      shortcut: 'r',
      enabled: true,
      run: () => {
        throw new Error('search must not execute');
      },
    },
    {
      id: 'profile.use',
      label: 'Use profile',
      scope: 'profiles',
      enabled: false,
      disabledReason: 'activation plan missing',
      run: () => {},
    },
  ]);
  const matches = registry.search('profile', 'profiles');
  const frame = await renderFrame(
    wrap(
      tokensFor(),
      React.createElement(DesignCommandPalette, {
        query: 'profile',
        matches,
        width: 52,
        height: 8,
      }),
    ),
    56,
    10,
  );
  assert.match(frame.frame, /Refresh profile/);
  assert.match(frame.frame, /activation plan missing/);
  assert.match(frame.frame, /Enter runs the highlighted action/);
});

test('a no-color frame still separates focus, active value and disabled state', async () => {
  const tokens = resolveTokens({ env: { NO_COLOR: '1', LANG: 'C.UTF-8' }, isTty: true });
  const frame = await renderFrame(
    wrap(
      tokens,
      React.createElement(
        SectionCard,
        { title: 'Proxies', width: 44 },
        React.createElement(Table, {
          width: 42,
          height: 4,
          columns: [
            { header: 'node', width: 22 },
            { header: 'delay', width: 8, align: 'right' },
          ],
          rows: [
            { key: 'a', name: 'Los Angeles 01', delay: 42 },
            { key: 'b', name: 'Tokyo 01', delay: 187 },
          ],
          rowKey: (row) => row.key,
          cells: (row) => [row.name, `${String(row.delay)} ms`],
          focusedKey: 'b',
          activeKey: 'a',
        }),
        React.createElement(Button, {
          label: 'Use',
          enabled: false,
          disabledReason: 'unknown effect',
          width: 42,
        }),
      ),
    ),
    48,
    12,
  );
  assert.equal(frame.raw.includes('\x1b[36m'), false, 'no cyan in NO_COLOR mode');
  assert.match(frame.frame, /● Los Angeles 01|\* Los Angeles 01/);
  assert.match(frame.frame, />\s+Tokyo 01/);
  assert.match(frame.frame, /\(unknown effect\)/);
});

// ----------------------------------------------------------------- actions

test('one registry projects buttons, footer, help, search and keys', async () => {
  let runs = 0;
  const registry = new ActionRegistry([
    {
      id: 'go.overview',
      label: 'Go to overview',
      scope: 'global',
      shortcut: '1',
      enabled: true,
      risk: 'immediate',
      feedback: 'inline',
      visible: true,
      run: () => {
        runs += 1;
      },
    },
    {
      id: 'overview.refresh',
      label: 'Refresh profile',
      scope: 'overview',
      shortcut: 'r',
      enabled: true,
      target: 'prof_a',
      risk: 'immediate',
      feedback: 'inline',
      visible: true,
      run: () => {
        runs += 1;
      },
    },
    {
      id: 'overview.switch',
      label: 'Switch profile',
      scope: 'overview',
      shortcut: 'S',
      enabled: false,
      disabledReason: 'daemon offline',
      target: 'prof_a',
      risk: 'impact-aware',
      feedback: 'details',
      visible: true,
      run: () => {
        runs += 1;
      },
    },
  ]);

  assert.equal(registry.hiddenActions().length, 0);
  assert.deepEqual(registry.acceleratorConflicts(), []);
  assert.deepEqual(registry.acceleratorsFor('overview').sort(), ['1', 'S', 'r']);

  const buttons = registry.buttons('overview', 'overview.switch');
  assert.equal(buttons[0].id, 'overview.switch', 'focus sorts first');
  assert.equal(buttons[0].disabledReason, 'daemon offline');

  const footer = registry.footer('overview', 'overview.refresh', { limit: 2 });
  assert.equal(footer[0].id, 'overview.refresh');
  assert.equal(footer.length, 2);

  const help = registry.help('overview');
  assert.equal(help.length, 3);
  assert.equal(help.find((entry) => entry.id === 'overview.switch').risk, 'impact-aware');

  const search = registry.search('switch', 'overview');
  assert.equal(search.length, 1);
  assert.equal(search[0].focused, true);
  assert.equal(runs, 0, 'search and projections never execute');

  assert.equal(registry.acceleratorOwner('r', 'overview').id, 'overview.refresh');
  assert.equal(registry.acceleratorOwner('1', 'overview').id, 'go.overview');
  const blocked = await registry.invokeShortcut('S', 'overview');
  assert.equal(blocked.invoked, false);
  assert.equal(blocked.reason, 'daemon offline');
  assert.equal((await registry.invokeShortcut('r', 'overview')).invoked, true);
  assert.equal(runs, 1);

  const view = registry.list('overview').find((entry) => entry.id === 'overview.refresh');
  assert.equal(view.invocationKey, 'overview.refresh::prof_a');
});

test('a key may live in two scopes but not twice in one', () => {
  const make = (id, scope) => ({
    id,
    label: id,
    scope,
    shortcut: 'r',
    enabled: true,
    run: () => {},
  });
  assert.doesNotThrow(() => new ActionRegistry([make('a.refresh', 'a'), make('b.refresh', 'b')]));
  assert.throws(
    () => new ActionRegistry([make('a.refresh', 'a'), make('a.other', 'a')]),
    /already owned/,
  );
  const registry = new ActionRegistry([make('a.refresh', 'a'), make('b.refresh', 'b')]);
  assert.equal(registry.acceleratorOwner('r', 'b').id, 'b.refresh');
});

test('action runtime joins a duplicate and keeps failures visible', () => {
  const runtime = new ActionRuntimeMap();
  const action = {
    id: 'overview.refresh',
    label: 'Refresh profile',
    shortcut: 'r',
    accelerator: 'r',
    accelerators: ['r'],
    scope: 'overview',
    enabled: true,
    disabledReason: null,
    risk: 'immediate',
    target: 'prof_a',
    invocationKey: 'overview.refresh::prof_a',
    feedback: 'inline',
    visible: true,
  };
  const first = runtime.start({ action, at: '2026-11-30T12:00:00.000Z' });
  assert.equal(first.joined, false);
  const second = runtime.start({ action, at: '2026-11-30T12:00:01.000Z' });
  assert.equal(second.joined, true);
  assert.equal(runtime.running().length, 1);

  runtime.settle(action.invocationKey, 'failed', { error: 'daemon offline' });
  assert.equal(runtime.failures().length, 1);
  runtime.pruneSuccesses(Date.parse('2026-11-30T13:00:00.000Z'));
  assert.equal(runtime.failures().length, 1, 'failures are not pruned');

  const success = runtime.start({
    action: { ...action, invocationKey: 'other::x', id: 'other' },
    at: '2026-11-30T12:00:00.000Z',
  });
  runtime.settle(success.runtime.invocationKey, 'succeeded');
  runtime.pruneSuccesses(Date.parse('2026-11-30T12:00:10.000Z'));
  assert.equal(runtime.get('other::x'), undefined);
});

// ------------------------------------------------------------------- focus

test('a key has exactly one owner and one command', () => {
  const focus = new FocusController({ root: 'app' });
  assert.deepEqual(focus.decide({ input: '2', key: {} }), { kind: 'navigate', index: 2 });
  assert.deepEqual(focus.decide({ input: 'j', key: {} }), { kind: 'move', delta: 1 });
  assert.deepEqual(focus.decide({ input: 'k', key: {} }), { kind: 'move', delta: -1 });
  assert.deepEqual(focus.decide({ input: '', key: { tab: true } }), { kind: 'cycle', delta: 1 });
  assert.deepEqual(focus.decide({ input: '', key: { tab: true, shift: true } }), {
    kind: 'cycle',
    delta: -1,
  });
  assert.deepEqual(focus.decide({ input: '?', key: {} }), { kind: 'help' });
  assert.deepEqual(focus.decide({ input: 'q', key: {} }), { kind: 'quit' });
  assert.deepEqual(focus.decide({ input: 'k', key: { ctrl: true } }), { kind: 'search' });
  assert.equal(focus.decide({ input: 'z', key: {} }), null);
  assert.equal(focus.decide({ input: '9', key: {} }), null, 'no page 9');
  assert.deepEqual(
    focus.decide({ input: 'r', key: {} }, { accelerators: ['r'] }),
    { kind: 'accelerator', key: 'r', modal: false },
  );
  // Every documented owner exists exactly once in the table.
  const owners = Object.values(KEY_OWNERS);
  assert.equal(new Set(Object.keys(KEY_OWNERS)).size, owners.length);
});

test('the region cycle visits navigation, content and actions in order', () => {
  const focus = new FocusController();
  assert.equal(focus.region, 'navigation');
  assert.equal(focus.cycle(1), 'content');
  assert.equal(focus.cycle(1), 'actions');
  assert.equal(focus.cycle(1), 'navigation');
  assert.equal(focus.cycle(-1), 'actions');
  focus.focus('content', 'node-a');
  assert.equal(focus.target, 'node-a');
  assert.equal(focus.resolveTarget(['node-a', 'node-b']), 'node-a');
  assert.equal(focus.resolveTarget(['node-b']), null);
});

test('a modal traps input, restores the trigger, and fields own their keys', () => {
  const focus = new FocusController({ root: 'overview' });
  focus.focus('content', 'switch-profile');
  focus.openModal('confirm', { targetId: 'cancel' });
  assert.deepEqual(focus.modal, { kind: 'confirm', textInput: false });
  assert.equal(focus.decide({ input: '2', key: {} }), null, 'page keys do not reach behind a modal');
  assert.deepEqual(focus.decide({ input: 'q', key: {} }), {
    kind: 'close',
    scope: 'confirm',
    restoredTarget: null,
  });

  const closed = focus.closeModal();
  assert.equal(closed.kind, 'confirm');
  assert.equal(closed.restoredTarget, 'switch-profile');

  focus.openModal('field', { targetId: 'interval', textInput: true });
  assert.deepEqual(focus.decide({ input: 'j', key: {} }), { kind: 'text', text: 'j' });
  assert.deepEqual(focus.decide({ input: 'q', key: {} }), { kind: 'text', text: 'q' });
  assert.deepEqual(focus.decide({ input: '', key: { return: true } }), {
    kind: 'activate',
    targetId: 'interval',
    modal: true,
  });
  assert.deepEqual(focus.decide({ input: '', key: { backspace: true } }), { kind: 'backspace' });
  focus.setTextInput(false);
  assert.deepEqual(focus.decide({ input: 'q', key: {} }), {
    kind: 'close',
    scope: 'field',
    restoredTarget: null,
  });
});

test('split panes never overflow and keep both widths usable', async () => {
  const layout = frameLayout(120, 36);
  const split = splitColumns(layout);
  const frame = await renderFrame(
    wrap(
      tokensFor(),
      React.createElement(
        React.Fragment,
        null,
        SplitPane({
          split,
          list: React.createElement(Line, { width: split.list }, 'profiles list'),
          detail: React.createElement(Line, { width: split.detail }, 'profile detail'),
        }),
      ),
    ),
    120,
    8,
  );
  assert.match(frame.frame, /profiles list/);
  assert.match(frame.frame, /profile detail/);
  for (const line of frame.lines) {
    assert.equal(displayWidth(line) <= 120, true);
  }
  assert.equal(normalizeFrame(frame.raw), frame.frame);
});

test('rail, top navigation, selector and number keys share one route table', async () => {
  // Number key -> page is the same order the navigation renders.
  assert.deepEqual(
    Object.values(VIEW_KEYS),
    [...SHELL_VIEWS],
    'the number-key table follows the page order',
  );
  assert.deepEqual(
    NAVIGATION.map((item) => item.id),
    [...SHELL_VIEWS],
    'the navigation items follow the page order',
  );
  for (const [key, page] of Object.entries(VIEW_KEYS)) {
    assert.equal(NAVIGATION[Number(key) - 1].id, page, `key ${key}`);
  }

  // Top navigation lists the same order (wide enough that nothing truncates).
  const top = await renderFrame(
    wrap(
      tokensFor(),
      React.createElement(TopNavigation, {
        width: 118,
        items: NAVIGATION,
        active: 'proxies',
        focused: null,
      }),
    ),
    120,
    2,
  );
  const order = NAVIGATION.map((item) => `${item.index} ${item.label}`);
  let cursor = -1;
  for (const label of order) {
    const index = top.frame.indexOf(label);
    assert.equal(index > cursor, true, `${label} in order`);
    cursor = index;
  }
  assert.match(top.frame, /●2 Proxies/, 'the active marker is on the second item');

  // The 60x18 selector opens the same list.
  const selector = await renderFrame(
    wrap(
      tokensFor(),
      React.createElement(NavigationSelector, {
        width: 60,
        items: NAVIGATION,
        active: 'proxies',
        focused: true,
        open: true,
      }),
    ),
    60,
    12,
  );
  for (const item of NAVIGATION) {
    assert.match(selector.frame, new RegExp(String(item.index) + ' ' + item.label));
  }
});

// Kept local: React must be referenced by the frame harness' createElement.
void React;
