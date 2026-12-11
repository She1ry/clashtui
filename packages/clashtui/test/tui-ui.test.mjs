/**
 * Shared TUI semantics: tones, width, viewport, focus and markers (task 10.2).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  Card,
  FocusStack,
  StatusHint,
  ViewportList,
  colorEnabled,
  displayWidth,
  focusMarker,
  padDisplay,
  selectionMarker,
  semanticStyle,
  truncateDisplay,
  viewport,
} from '../dist/index.js';

test('colors fall back without a TTY or with NO_COLOR/dumb terminals', () => {
  assert.equal(colorEnabled({}, false), false);
  assert.equal(colorEnabled({ NO_COLOR: '1' }, true), false);
  assert.equal(colorEnabled({ TERM: 'dumb' }, true), false);
  assert.equal(colorEnabled({ TERM: 'xterm-256color' }, true), true);
  assert.deepEqual(semanticStyle('danger', { color: false }), {});
  assert.deepEqual(semanticStyle('accent'), { fg: 'cyan' });
  assert.deepEqual(
    semanticStyle('muted', { color: false }),
    {},
    'no residual foreground color',
  );
});

test('display width handles CJK, combining marks and truncation', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('你好'), 4);
  assert.equal(displayWidth('e\u0301'), 1, 'combining accent takes no cell');
  assert.equal(displayWidth('🙂'), 2);
  assert.equal(truncateDisplay('你好世界', 5), '你好');
  assert.equal(displayWidth(truncateDisplay('你好世界', 5)) <= 5, true);
  assert.equal(padDisplay('你好', 6), '你好  ');
  assert.equal(displayWidth(padDisplay('你好', 6)), 6);
  assert.equal(truncateDisplay('你好', 1), '', 'never split a wide character');
});

test('the viewport is bounded and keeps the selection visible', () => {
  const items = Array.from({ length: 100 }, (_, index) => `row-${index}`);
  const middle = viewport(items, 50, 5);
  assert.equal(middle.items.length, 5);
  assert.equal(middle.start, 48);
  assert.equal(middle.end, 53);
  assert.equal(middle.hasAbove, true);
  assert.equal(middle.hasBelow, true);
  assert.equal(middle.items.includes('row-50'), true);

  const top = viewport(items, 0, 5);
  assert.equal(top.start, 0);
  assert.equal(top.hasAbove, false);
  const bottom = viewport(items, 99, 5);
  assert.equal(bottom.end, 100);
  assert.equal(bottom.hasBelow, false);
  assert.deepEqual(viewport([], 3, 5), {
    items: [],
    start: 0,
    end: 0,
    hasAbove: false,
    hasBelow: false,
    selected: 0,
  });
});

test('focus ownership is a stack and markers are separate from values', () => {
  const stack = new FocusStack('overview');
  stack.push('profile-detail');
  stack.push('script-modal');
  assert.equal(stack.current, 'script-modal');
  assert.equal(stack.isFocused('script-modal'), true);
  assert.equal(stack.pop(), 'profile-detail');
  stack.push('confirm');
  stack.restore('profile-detail');
  assert.equal(stack.current, 'profile-detail');
  assert.equal(stack.depth, 2);
  assert.throws(() => stack.restore('missing'));
  assert.equal(focusMarker(true), '>');
  assert.equal(focusMarker(false), ' ');
  assert.equal(selectionMarker(true), '*');
  assert.notEqual(focusMarker(true), selectionMarker(true));
});

test('card, status and viewport components expose bounded semantic props', () => {
  const card = Card({ title: 'Profiles', focused: true, width: 40 });
  assert.equal(card.type === undefined, false);
  const title = card.props.children[0];
  assert.equal(title.props.children, '> Profiles');
  assert.equal(card.props.width, 40);

  const hint = StatusHint({ tone: 'warning', children: 'needs restart' });
  assert.deepEqual(hint.props, { fg: 'yellow', children: 'needs restart' });

  const list = ViewportList({
    items: Array.from({ length: 10 }, (_, index) => index),
    selected: 4,
    height: 3,
    render: (item) => `${item}`,
  });
  assert.equal(list.props.children.length, 3);
});
