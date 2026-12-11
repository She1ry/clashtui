/**
 * Logs level colouring: the level's role belongs to the type cell, not the line.
 *
 * Painting the whole line made a red payload read as "this message failed" and
 * turned a wall of warnings into a wall of colour.
 *
 * This file renders outside a PTY, where chalk would disable colour, so it forces
 * it before the design system is imported.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';

process.env['FORCE_COLOR'] = '1';

const { LogsScreen, frameLayout, resolveTokens, logsModel } = await import('../dist/index.js');
const { renderFrame } = await import('./fixtures/tui-fixture.mjs');

const TOKENS = resolveTokens({ env: { TERM: 'xterm-256color', LANG: 'C.UTF-8' }, isTty: true });
const NAV = [{ id: 'logs', label: 'Logs', index: 5 }];
const ACTIONS = [
  {
    id: 'logs.pause',
    label: 'Pause stream',
    accelerator: ' ',
    enabled: true,
    disabledReason: null,
    risk: 'immediate',
    feedback: 'inline',
  },
];

const MODEL = logsModel({
  rows: [
    { time: '2026-12-01T04:00:00.000Z', type: 'error', payload: 'group PROXY probe timed out' },
    { time: '2026-12-01T04:00:01.000Z', type: 'warning', payload: 'controller slow, retrying' },
    { time: '2026-12-01T04:00:02.000Z', type: 'info', payload: 'mode set to rule' },
    { time: '2026-12-01T04:00:03.000Z', type: 'debug', payload: 'dial 104.18.32.47:443' },
  ],
  filter: '',
  paused: false,
  following: true,
  stale: false,
  error: null,
  streamError: null,
  loadedAt: '2026-12-01T04:00:04.000Z',
  offset: 0,
  total: 4,
});

/** Every SGR foreground span, as `{ code, text }`. */
function spans(raw) {
  const found = [];
  const pattern = /\x1b\[(3[0-7]|9[0-7])m([^\x1b]*)\x1b\[39m/g;
  for (const match of raw.matchAll(pattern)) {
    found.push({ code: match[1], text: match[2] });
  }
  return found;
}

async function render() {
  const frame = await renderFrame(
    React.createElement(LogsScreen, {
      layout: frameLayout(120, 36, {}),
      tokens: TOKENS,
      model: MODEL,
      navigation: NAV,
      focusedNavId: null,
      banner: null,
      actions: ACTIONS,
      focusedActionId: null,
      feedback: null,
    }),
    120,
    36,
  );
  return frame.raw;
}

test('the level colours the type cell and stops before the payload', async () => {
  const raw = await render();
  const coloured = spans(raw);

  // 31 red / 33 yellow / 0 untouched: look at what each span actually covers.
  // The frame is written more than once, so compare the distinct spans.
  const red = [...new Set(coloured.filter((s) => s.code === '31').map((s) => s.text))];
  const yellow = [...new Set(coloured.filter((s) => s.code === '33').map((s) => s.text))];
  assert.deepEqual(red.map((text) => text.trim()), ['error'], 'a failed line colours its type cell only');
  assert.deepEqual(yellow.map((text) => text.trim()), ['warning'], 'a warning colours its type cell only');

  for (const text of [...red, ...yellow]) {
    assert.doesNotMatch(text, /probe timed out|controller slow/, 'the payload stays plain');
    assert.equal(text.trim().length <= 7, true, 'only the seven-cell type column is coloured');
  }
});

test('info and debug do not shout', async () => {
  const raw = await render();
  const coloured = spans(raw).map((span) => span.text);
  assert.equal(
    coloured.some((text) => text.includes('mode set to rule')),
    false,
    'info is body text',
  );
  assert.equal(
    coloured.some((text) => text.includes('dial 104.18.32.47')),
    false,
    'debug is body text',
  );
});

test('a truncated payload ends in an ellipsis instead of a hard cut', async () => {
  const long = logsModel({
    rows: [
      {
        time: '2026-12-01T04:00:00.000Z',
        type: 'info',
        payload: `start profile alpha airport · generation ${'g'.repeat(40)}`,
      },
    ],
    filter: '',
    paused: false,
    following: true,
    stale: false,
    error: null,
    streamError: null,
    loadedAt: null,
    offset: 0,
    total: 1,
  });
  const frame = await renderFrame(
    React.createElement(LogsScreen, {
      layout: frameLayout(60, 18, {}),
      tokens: TOKENS,
      model: long,
      navigation: NAV,
      focusedNavId: null,
      banner: null,
      actions: ACTIONS,
      focusedActionId: null,
      feedback: null,
    }),
    60,
    18,
  );
  const line = frame.lines.find((entry) => entry.includes('start profile'));
  assert.match(line ?? '', /…\s*$/, `expected an ellipsis, saw ${JSON.stringify(line)}`);
});
