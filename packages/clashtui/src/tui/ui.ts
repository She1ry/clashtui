/**
 * Shared TUI semantics (task 10.2).
 *
 * The components here are intentionally small and data-driven: semantic tones,
 * text width that understands CJK/combining characters, a bounded viewport,
 * explicit focus ownership and a card/status/viewport primitive set. Focus and
 * value markers are separate so a cursor never implies a saved value.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import type { InkStyle } from './theme.js';

export type SemanticTone =
  | 'normal'
  | 'muted'
  | 'accent'
  | 'success'
  | 'warning'
  | 'danger';

const TONE_STYLES: Readonly<Record<SemanticTone, InkStyle>> = {
  normal: {},
  muted: { fg: '#808080' },
  accent: { fg: 'cyan' },
  success: { fg: 'green' },
  warning: { fg: 'yellow' },
  danger: { fg: 'red' },
};

/** Base-color/character fallback: no TTY or NO_COLOR keeps only bold. */
export function colorEnabled(
  env: Readonly<Record<string, string | undefined>>,
  isTty: boolean,
): boolean {
  if (!isTty) return false;
  if (env['NO_COLOR'] !== undefined && env['NO_COLOR'] !== '') return false;
  if (env['TERM'] === 'dumb') return false;
  return true;
}

export function semanticStyle(
  tone: SemanticTone,
  options: { readonly color?: boolean } = {},
): InkStyle {
  const style = TONE_STYLES[tone];
  if (options.color !== false) return style;
  return style.bold === true ? { bold: true } : {};
}

/** Terminal cells used by one code point (approximate but stable). */
function codePointWidth(code: number): number {
  if (code === 0) return 0;
  if (code < 32 || (code >= 0x7f && code < 0xa0)) return 0;
  if (
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe20 && code <= 0xfe2f)
  ) {
    return 0;
  }
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    width += codePointWidth(character.codePointAt(0) as number);
  }
  return width;
}

/** Truncate without splitting a wide character; never exceed `width` cells. */
export function truncateDisplay(text: string, width: number): string {
  if (width <= 0) return '';
  let result = '';
  let used = 0;
  for (const character of text) {
    const cells = codePointWidth(character.codePointAt(0) as number);
    if (used + cells > width) break;
    result += character;
    used += cells;
  }
  return result;
}

export function padDisplay(text: string, width: number): string {
  const clipped = truncateDisplay(text, width);
  return clipped + ' '.repeat(Math.max(0, width - displayWidth(clipped)));
}

/**
 * Truncate for display and mark the cut with `…`.
 *
 * A hard cut makes a value look complete: `controller reachable on 90` reads as
 * a fact when the real summary said `... on 9090`. Trimming the tail before the
 * ellipsis keeps `word …` from doubling a space.
 */
export function ellipsizeDisplay(text: string, width: number): string {
  if (width <= 0) return '';
  if (displayWidth(text) <= width) return text;
  if (width === 1) return '…';
  return `${truncateDisplay(text, width - 1).trimEnd()}…`;
}

export interface Viewport<T> {
  readonly items: readonly T[];
  readonly start: number;
  readonly end: number;
  readonly hasAbove: boolean;
  readonly hasBelow: boolean;
  readonly selected: number;
}

/** Bounded window around the selected index; only these rows are rendered. */
export function viewport<T>(
  items: readonly T[],
  selected: number,
  height: number,
): Viewport<T> {
  const rows = Math.max(1, Math.floor(height));
  if (items.length === 0) {
    return { items: [], start: 0, end: 0, hasAbove: false, hasBelow: false, selected: 0 };
  }
  const index = Math.min(items.length - 1, Math.max(0, Math.floor(selected)));
  const start = Math.min(
    Math.max(0, index - Math.floor(rows / 2)),
    Math.max(0, items.length - rows),
  );
  const end = Math.min(items.length, start + rows);
  return {
    items: items.slice(start, end),
    start,
    end,
    hasAbove: start > 0,
    hasBelow: end < items.length,
    selected: index,
  };
}

/** Focus stack with explicit restore; a modal pushes, closing pops/restores. */
export class FocusStack {
  private readonly stack: string[] = [];

  constructor(initial = 'root') {
    this.stack.push(initial);
  }

  get current(): string {
    return this.stack[this.stack.length - 1] as string;
  }

  get depth(): number {
    return this.stack.length;
  }

  push(id: string): void {
    if (id === '') throw new Error('focus id must not be empty');
    this.stack.push(id);
  }

  pop(): string {
    if (this.stack.length > 1) this.stack.pop();
    return this.current;
  }

  restore(id: string): void {
    const index = this.stack.lastIndexOf(id);
    if (index < 0) throw new Error(`focus owner ${id} is not on the stack`);
    this.stack.length = index + 1;
  }

  isFocused(id: string): boolean {
    return this.current === id;
  }
}

export function focusMarker(focused: boolean): string {
  return focused ? '>' : ' ';
}

/** Value state is distinct from focus: `*` means selected/saved, not cursor. */
export function selectionMarker(selected: boolean): string {
  return selected ? '*' : ' ';
}

export interface CardProps {
  readonly title: string;
  readonly focused?: boolean;
  readonly width?: number;
  readonly tone?: SemanticTone;
  readonly children?: React.ReactNode;
}

export function Card(props: CardProps): React.ReactElement {
  return React.createElement(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: props.tone === undefined ? undefined : semanticStyle(props.tone).fg,
      ...(props.width === undefined ? {} : { width: props.width }),
    },
    React.createElement(
      Text,
      { bold: true, ...(props.focused === true ? { color: 'cyan' } : {}) },
      `${focusMarker(props.focused === true)} ${props.title}`,
    ),
    props.children,
  );
}

export interface StatusHintProps {
  readonly tone: SemanticTone;
  readonly children: React.ReactNode;
}

export function StatusHint(props: StatusHintProps): React.ReactElement {
  return React.createElement(
    Text,
    semanticStyle(props.tone),
    props.children,
  );
}

export interface ViewportListProps<T> {
  readonly items: readonly T[];
  readonly selected: number;
  readonly height: number;
  readonly render: (item: T, index: number, focused: boolean) => React.ReactNode;
}

export function ViewportList<T>(
  props: ViewportListProps<T>,
): React.ReactElement {
  const window = viewport(props.items, props.selected, props.height);
  return React.createElement(
    Box,
    { flexDirection: 'column' },
    ...window.items.map((item, offset) => {
      const index = window.start + offset;
      return React.createElement(
        Box,
        { key: index },
        props.render(item, index, index === window.selected),
      );
    }),
  );
}
