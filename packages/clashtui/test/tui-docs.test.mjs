/**
 * The design conventions document stays true to the shipped API (task 1.8).
 *
 * A convention nobody can find in the code is worse than no convention: this
 * test maps every API name and test path the document relies on to the built
 * `dist` exports and the repository, so renaming a component fails the docs.
 */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import * as api from '../dist/index.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DOC = readFileSync(`${ROOT}docs/UI-CONVENTIONS.md`, 'utf8');
const PKG = readFileSync(new URL('../package.json', import.meta.url), 'utf8');

/** Runtime API the document promises. */
const RUNTIME_API = [
  'SEMANTIC_TOKENS',
  'TokenProvider',
  'useTokens',
  'tokenStyle',
  'resolveTokens',
  'tokensFromTheme',
  'loadOptionalTheme',
  'loadTheme',
  'parseTheme',
  'frameLayout',
  'validateLayout',
  'cardColumns',
  'splitColumns',
  'viewportRows',
  'LAYOUT_BASELINES',
  'AppFrame',
  'NavigationRail',
  'TopNavigation',
  'NavigationSelector',
  'StatusStrip',
  'CardGrid',
  'SplitPane',
  'SectionCard',
  'DataRow',
  'StatusBadge',
  'Metric',
  'MiniChart',
  'Table',
  ['ViewportList', 'DesignViewportList'],
  'ViewportGrid',
  'EmptyState',
  'Wordmark',
  'Button',
  'ButtonGroup',
  'TextField',
  'SelectField',
  'ToggleField',
  'FormActions',
  'InlineFeedback',
  'GlobalBanner',
  'ProgressBadge',
  'DetailsDialog',
  'ConfirmDialog',
  ['CommandPalette', 'DesignCommandPalette'],
  'ActionRegistry',
  'ActionRuntimeMap',
  'FocusController',
  'KEY_OWNERS',
  'InputRouter',
  'displayWidth',
  'truncateDisplay',
  'padDisplay',
];

/** Files and test fixtures the document points at. */
const FILE_API = [
  'packages/clashtui/src/tui/design/tokens.ts',
  'packages/clashtui/src/tui/layout.ts',
  'packages/clashtui/src/tui/focus.ts',
  'packages/clashtui/src/tui/v2/actions.ts',
  'packages/clashtui/src/tui/v2/components.ts',
  'packages/clashtui/src/tui/ui.ts',
  'packages/clashtui/src/tui/shell.ts',
  'packages/clashtui/test/fixtures/tui-fixture.mjs',
  'packages/clashtui/test/tui-design.test.mjs',
  'packages/clashtui/test/tui-baseline.test.mjs',
];

test('every API named in UI-CONVENTIONS.md is exported by the package', () => {
  for (const entry of RUNTIME_API) {
    const [docName, exportName] = Array.isArray(entry) ? entry : [entry, entry];
    assert.equal(
      exportName in api,
      true,
      `docs mention ${docName}, dist does not export ${exportName}`,
    );
    assert.match(DOC, new RegExp(`\\b${docName}\\b`), `${docName} must be documented`);
  }
});

test('every file and test named in UI-CONVENTIONS.md exists', () => {
  for (const path of FILE_API) {
    assert.equal(existsSync(`${ROOT}${path}`), true, path);
  }
  // Directory-level references resolve too.
  assert.equal(existsSync(`${ROOT}packages/clashtui/src/tui/design`), true);
});

test('the conventions state the portability and dependency rules', () => {
  assert.match(DOC, /basic ANSI/i);
  assert.match(DOC, /NO_COLOR/);
  assert.match(DOC, /TERM=dumb/);
  assert.match(DOC, /Nerd Font/i);
  assert.match(DOC, /TrueColor/i);
  assert.match(DOC, /mouse/i);
  assert.match(DOC, /@inkjs\/ui` is \*\*not\*\* a runtime dependency/);
  // And the assumption holds: it is not in the dependency list.
  assert.doesNotMatch(PKG, /"@inkjs\/ui"/);
});

test('the three documented tiers match the live layout function', () => {
  for (const [mode, size] of Object.entries(api.LAYOUT_BASELINES)) {
    const layout = api.frameLayout(size.columns, size.rows);
    assert.equal(layout.mode, mode);
    assert.match(DOC, new RegExp(String(size.columns) + '×' + String(size.rows)));
  }
});
