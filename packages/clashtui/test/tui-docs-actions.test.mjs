/**
 * The TUI guide's action table is the registry
 * (`optimize-tui-daily-experience`, task 3.6).
 *
 * The guide documents the main entry points, the `更多` menu and every
 * accelerator. This test parses the machine-readable block out of
 * `docs/TUI-GUIDE.md` and compares it with the shipped registry, so a renamed
 * key, a moved page or an untranslated label fails the docs instead of shipping
 * a guide nobody can follow.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { ACTION_SPECS } from '../dist/tui/app/actions.js';
import { actionLabel } from '../dist/tui/design/daily/labels.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const GUIDE = readFileSync(`${ROOT}docs/TUI-GUIDE.md`, 'utf8');

const BEGIN = '<!-- action-table:begin -->';
const END = '<!-- action-table:end -->';

function documentedRows() {
  const start = GUIDE.indexOf(BEGIN);
  const end = GUIDE.indexOf(END);
  assert.notEqual(start, -1, 'the guide has no action table');
  assert.notEqual(end, -1, 'the guide action table is not closed');
  const block = GUIDE.slice(start + BEGIN.length, end);
  const rows = [];
  for (const line of block.split('\n')) {
    // `String.match` rather than the RegExp method: the isolation audit reads a
    // call of that method as a process spawn.
    const match = line
      .trim()
      .match(
        /^\|\s*`([^`]+)`\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*`([^`]+)`\s*\|$/,
      );
    if (match === null) continue;
    rows.push({
      id: match[1],
      pages: match[2].trim(),
      accelerator: match[3].trim(),
      label: match[4].trim(),
      english: match[5].trim(),
      risk: match[6],
    });
  }
  return rows;
}

/** `Space` and `—` are the table's spelling for a space and "no key". */
function normaliseKey(value) {
  if (value === '—') return null;
  return value.replace(/Space/g, ' ');
}

test('the documented action table covers the registry exactly once', () => {
  const rows = documentedRows();
  assert.equal(rows.length, ACTION_SPECS.length, 'the table and the registry differ in size');
  const seen = new Set();
  for (const row of rows) {
    assert.equal(seen.has(row.id), false, `duplicate row: ${row.id}`);
    seen.add(row.id);
    const spec = ACTION_SPECS.find((entry) => entry.id === row.id);
    assert.notEqual(spec, undefined, `documented action does not exist: ${row.id}`);
    assert.equal(
      normaliseKey(row.accelerator),
      spec.accelerator,
      `${row.id}: documented key differs from the registry`,
    );
    assert.equal(row.english, spec.label, `${row.id}: documented English label differs`);
    assert.equal(row.label, actionLabel(spec.id, spec.label), `${row.id}: label is not the shipped one`);
    assert.equal(row.risk, spec.risk, `${row.id}: documented risk differs`);
    const pages =
      spec.pages.length === 7 ? '全部' : spec.pages.join(', ');
    assert.equal(row.pages, pages, `${row.id}: documented page membership differs`);
  }
});

test('every action the guide names on a page row exists in the registry', () => {
  // The page table uses backticked keys; each one must be an accelerator of an
  // action on that page, so "documented key that does nothing" is impossible.
  const pageKeys = new Map([
    ['1', 'overview'],
    ['2', 'proxies'],
    ['3', 'profiles'],
    ['4', 'connections'],
    ['5', 'logs'],
    ['6', 'activity'],
    ['7', 'system'],
  ]);
  // Movement and activation belong to the focus model, not the action table.
  const movement = new Set(['j', 'k', 'j/k', 'k/j', 'h', 'l', 'Tab', 'Esc', 'Enter', 'space']);
  for (const [number, page] of pageKeys) {
    const row = GUIDE.split('\n').find((line) => line.startsWith(`| \`${number}\` |`));
    assert.notEqual(row, undefined, `the guide has no row for page ${number}`);
    const keys = [...row.matchAll(/`([^`]+)`/g)].map((match) => match[1]).filter((key) => key !== number);
    for (const key of keys) {
      if (/^[1-7]$/.test(key) || movement.has(key)) continue;
      // The guide names the space key in Chinese; the registry stores `' '`.
      const accelerator = key === '空格' || key === 'Space' ? ' ' : key;
      const owners = ACTION_SPECS.filter(
        (spec) => spec.pages.includes(page) && spec.accelerator === accelerator,
      );
      assert.notEqual(
        owners.length,
        0,
        `page ${number} (${page}) documents \`${key}\`, which no action on that page owns`,
      );
    }
  }
});

test('the guide documents the 更多 menu and the Chinese labels', () => {
  assert.match(GUIDE, /更多菜单与动作一致性/);
  assert.match(GUIDE, /可聚焦的 `更多 N` 控件/);
  assert.match(GUIDE, /`Enter` 打开/);
  assert.match(GUIDE, /`Esc` 关闭并把焦点还给/);
  assert.match(GUIDE, /语言（中文默认）/);
  // The three integrated pages speak Chinese in the page table.
  assert.match(GUIDE, /\| `1` \| 总览 \|/);
  assert.match(GUIDE, /\| `2` \| 节点 \|/);
  assert.match(GUIDE, /\| `3` \| 配置 \|/);
});
