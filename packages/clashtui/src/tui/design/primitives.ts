/**
 * Layout and content primitives (task 1.4).
 *
 * These components know about rows, cells and semantic roles — nothing about
 * IPC, workflows, controllers or state files. A page composes them; a test can
 * render one with fixed props and no fake backend at all.
 *
 * Rules enforced here rather than repeated per page:
 *
 * - every component that paints text truncates to its own cell budget, so a
 *   long English name or a wide CJK glyph can never push a row;
 * - lists and grids render a bounded window and say `↑`/`↓` when they hide
 *   rows (with an ASCII fallback);
 * - focus and the value in effect use different markers and different tokens;
 * - an empty region has an explicit `EmptyState` instead of blank space.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import { displayWidth, ellipsizeDisplay, padDisplay, truncateDisplay } from '../ui.js';
import type { FrameLayout } from '../layout.js';
import {
  activeMark,
  focusMark,
  tokenStyle,
  useTokens,
  type TokenName,
  type TuiTokens,
} from './tokens.js';

const h = React.createElement;

export type Tone = TokenName;

/** One-line text that never wraps and never exceeds `width` cells. */
export function Line(props: {
  readonly children?: React.ReactNode;
  readonly tone?: TokenName;
  readonly bold?: boolean;
  readonly width?: number;
}): React.ReactElement {
  const tokens = useTokens();
  const style = tokenStyle(tokens, props.tone ?? 'text');
  const text = typeof props.children === 'string' ? props.children : null;
  const clipped =
    text !== null && props.width !== undefined ? truncateDisplay(text, props.width) : text;
  return h(
    Text,
    {
      ...style,
      ...(props.bold === true ? { bold: true } : {}),
      wrap: 'truncate',
    },
    clipped ?? props.children,
  );
}

/** Clip arbitrary children to a fixed cell width without wrapping. */
export function Clip(props: {
  readonly width: number;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  return h(
    Box,
    { width: Math.max(1, props.width), flexShrink: 0, overflow: 'hidden' },
    props.children,
  );
}

// ---------------------------------------------------------------- frame

export interface AppFrameNavigation {
  readonly items: readonly NavigationItem[];
  readonly active: string;
  readonly focused: string | null;
}

export interface NavigationItem {
  readonly id: string;
  readonly label: string;
  readonly index: number;
  readonly disabledReason?: string | null;
}

export function NavigationRail(props: {
  readonly width: number;
  readonly items: readonly NavigationItem[];
  readonly active: string;
  readonly focused: string | null;
}): React.ReactElement {
  const tokens = useTokens();
  const rows = props.items.map((item) => {
    const focused = item.id === props.focused;
    const active = item.id === props.active;
    const tone: TokenName = active ? 'active' : focused ? 'focus' : 'text';
    return h(
      Text,
      { key: item.id, wrap: 'truncate', ...tokenStyle(tokens, tone) },
      truncateDisplay(
        `${focusMark(tokens, focused)}${activeMark(tokens, active)} ${String(item.index)} ${item.label}`,
        props.width,
      ),
    );
  });
  return h(Box, { flexDirection: 'column', width: props.width, flexShrink: 0 }, ...rows);
}

export function TopNavigation(props: {
  readonly width: number;
  readonly items: readonly NavigationItem[];
  readonly active: string;
  readonly focused: string | null;
}): React.ReactElement {
  const tokens = useTokens();
  const parts = props.items.map((item) => {
    const marker = item.id === props.active ? tokens.markers.active : ' ';
    return `${marker}${String(item.index)} ${item.label}`;
  });
  const focused = props.items.find((item) => item.id === props.focused);
  const text = parts.join(` ${tokens.markers.separator} `);
  return h(Box, { flexDirection: 'column', height: 1, flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      {
        wrap: 'truncate',
        ...tokenStyle(tokens, focused === undefined ? 'muted' : 'focus'),
      },
      truncateDisplay(text, props.width),
    ),
  );
}

/**
 * The 60×18 navigation control: one focusable row that opens a modal list.
 * The modal is a normal focus scope, so printed keys never reach the page.
 */
export function NavigationSelector(props: {
  readonly width: number;
  readonly items: readonly NavigationItem[];
  readonly active: string;
  readonly focused: boolean;
  readonly open: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const active = props.items.find((item) => item.id === props.active);
  if (!props.open) {
    return h(
      Line,
      {
        tone: props.focused ? 'focus' : 'text',
        width: props.width,
      },
      `${focusMark(tokens, props.focused)} ${String(active?.index ?? 1)} ${active?.label ?? 'Overview'} ${tokens.markers.separator} Menu`,
    );
  }
  return h(
    Box,
    { flexDirection: 'column', borderStyle: 'round', borderColor: tokenStyle(tokens, 'border').fg, width: props.width },
    h(Text, { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle') }, 'Go to'),
    ...props.items.map((item) =>
      h(
        Text,
        { key: item.id, wrap: 'truncate', ...tokenStyle(tokens, item.id === props.active ? 'active' : 'text') },
        truncateDisplay(
          `${focusMark(tokens, item.id === props.active)} ${String(item.index)} ${item.label}${
            item.disabledReason === undefined || item.disabledReason === null
              ? ''
              : ` (${item.disabledReason})`
          }`,
          Math.max(1, props.width - 2),
        ),
      ),
    ),
  );
}

/**
 * The screen. Rows are a budget: each region gets a fixed height and clips, so
 * a page cannot push the action bar off screen by rendering one row too many.
 */
export function AppFrame(props: {
  readonly layout: FrameLayout;
  readonly banner?: React.ReactNode;
  readonly brand?: React.ReactNode;
  readonly navigation?: React.ReactNode;
  readonly actions?: React.ReactNode;
  readonly feedback?: React.ReactNode;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const tokens = useTokens();
  const { layout } = props;
  const pad = layout.paddingX;

  if (layout.safety) {
    return h(
      Box,
      {
        flexDirection: 'column',
        width: layout.columns,
        height: layout.rows,
        paddingX: 0,
        overflow: 'hidden',
        flexShrink: 0,
      },
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, 'warning') },
        truncateDisplay(
          `Terminal too small (${String(layout.columns)}×${String(layout.rows)})`,
          layout.columns,
        ),
      ),
      h(
        Text,
        { key: 'minimum', wrap: 'truncate', ...tokenStyle(tokens, 'text') },
        truncateDisplay('Resize to 60×18 or larger', layout.columns),
      ),
      h(
        Text,
        { key: 'safe', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        truncateDisplay('No action was submitted; q quits', layout.columns),
      ),
    );
  }

  const region = (key: string, rows: number, child: React.ReactNode): React.ReactElement | null =>
    rows <= 0
      ? null
      : h(
          Box,
          {
            key,
            flexDirection: 'column',
            height: rows,
            flexShrink: 0,
            overflow: 'hidden',
            width: layout.columns - pad * 2,
          },
          child,
        );

  const content = h(
    Box,
    {
      key: 'content',
      flexDirection: 'column',
      height: layout.regions.content,
      flexShrink: 0,
      overflow: 'hidden',
      width: layout.contentColumns,
    },
    props.children,
  );

  const body =
    layout.nav === 'rail'
      ? h(
          Box,
          {
            key: 'body',
            flexDirection: 'row',
            height: layout.regions.content,
            flexShrink: 0,
            width: layout.columns - pad * 2,
          },
          h(Box, { flexDirection: 'column', width: layout.railColumns, flexShrink: 0 }, props.navigation),
          content,
        )
      : content;

  return h(
    Box,
    {
      flexDirection: 'column',
      width: layout.columns,
      height: layout.rows,
      paddingX: pad,
      overflow: 'hidden',
      flexShrink: 0,
    },
    region('banner', layout.regions.banner, props.banner),
    region('brand', layout.regions.brand, props.brand),
    region('nav', layout.regions.navigation, props.navigation),
    body,
    region('actions', layout.regions.actions, props.actions),
    region('feedback', layout.regions.feedback, props.feedback),
  );
}

export function StatusStrip(props: {
  readonly width: number;
  readonly prefix?: string;
  readonly items: readonly { readonly label: string; readonly value: string; readonly tone?: TokenName }[];
}): React.ReactElement {
  const tokens = useTokens();
  const separator = ` ${tokens.markers.separator} `;
  const text = props.items
    .map((item) => `${item.label}: ${item.value}`)
    .join(separator);
  if (props.prefix === undefined) {
    return h(
      Box,
      { flexDirection: 'row', height: 1, flexShrink: 0, overflow: 'hidden' },
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        truncateDisplay(text, props.width),
      ),
    );
  }
  // Compact brand row: the product name stays visible on the same line as the
  // live status, so the brand never costs a separate row.
  const prefix = `${props.prefix}${separator}`;
  return h(
    Box,
    { flexDirection: 'row', height: 1, flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'brand'), bold: true },
      truncateDisplay(prefix, props.width),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      truncateDisplay(text, Math.max(0, props.width - displayWidth(prefix))),
    ),
  );
}

export function CardGrid(props: {
  readonly columns: number;
  readonly width: number;
  readonly gap?: number;
  readonly cells: readonly React.ReactNode[];
}): React.ReactElement {
  const gap = props.gap ?? 1;
  const columns = Math.max(1, Math.floor(props.columns));
  const cellWidth = Math.max(8, Math.floor((props.width - gap * (columns - 1)) / columns));
  const rows: React.ReactNode[] = [];
  for (let index = 0; index < props.cells.length; index += columns) {
    const slice = props.cells.slice(index, index + columns);
    rows.push(
      h(
        Box,
        { key: `row-${String(index)}`, flexDirection: 'row', flexShrink: 0 },
        ...slice.map((cell, cellIndex) =>
          h(
            Box,
            {
              key: `cell-${String(index + cellIndex)}`,
              width: cellWidth,
              marginRight: cellIndex === slice.length - 1 ? 0 : gap,
              flexShrink: 0,
              overflow: 'hidden',
            },
            cell,
          ),
        ),
      ),
    );
  }
  return h(Box, { flexDirection: 'column', flexShrink: 0 }, ...rows);
}

export function SplitPane(props: {
  readonly split: { readonly list: number; readonly detail: number };
  readonly list: React.ReactNode;
  readonly detail: React.ReactNode;
}): React.ReactElement {
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0 },
    h(Box, { flexDirection: 'column', width: props.split.list, flexShrink: 0, overflow: 'hidden' }, props.list),
    h(Box, { flexDirection: 'column', width: 1 }, h(Text, null, ' ')),
    h(Box, { flexDirection: 'column', width: props.split.detail, flexShrink: 0, overflow: 'hidden' }, props.detail),
  );
}

// -------------------------------------------------------------- content

export function SectionCard(props: {
  readonly title: string;
  readonly tone?: TokenName;
  readonly focused?: boolean;
  readonly width?: number;
  readonly rows?: number;
  readonly badge?: React.ReactNode;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const tokens = useTokens();
  const inner = props.width === undefined ? undefined : Math.max(1, props.width - 2);
  const title = props.focused === true
    ? `${focusMark(tokens, true)} ${props.title}`
    : props.title;
  return h(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: tokenStyle(tokens, props.focused === true ? 'focus' : 'border').fg,
      ...(props.width === undefined ? {} : { width: props.width }),
      ...(props.rows === undefined ? {} : { height: props.rows }),
      flexShrink: 0,
      overflow: 'hidden',
    },
    h(
      Box,
      { flexDirection: 'row', flexShrink: 0 },
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, props.focused === true ? 'focus' : (props.tone ?? 'sectionTitle')) },
        inner === undefined ? title : truncateDisplay(title, inner),
      ),
      ...(props.badge === undefined ? [] : [h(Box, { key: 'badge', flexGrow: 1 }), props.badge]),
    ),
    props.children,
  );
}

export function DataRow(props: {
  readonly label: string;
  readonly value: string;
  readonly tone?: TokenName;
  readonly width?: number;
  readonly labelWidth?: number;
}): React.ReactElement {
  const tokens = useTokens();
  const labelWidth = props.labelWidth ?? Math.min(14, Math.max(6, Math.floor((props.width ?? 40) * 0.4)));
  const valueWidth =
    props.width === undefined ? undefined : Math.max(1, props.width - labelWidth - 1);
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0 },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      padDisplay(`${props.label} `, labelWidth + 1),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'text') },
      valueWidth === undefined ? props.value : ellipsizeDisplay(props.value, valueWidth),
    ),
  );
}

export function StatusBadge(props: {
  readonly tone: 'success' | 'warning' | 'danger' | 'muted' | 'focus' | 'active';
  readonly label: string;
}): React.ReactElement {
  const tokens = useTokens();
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone) },
    `[${props.label}]`,
  );
}

export function Metric(props: {
  readonly label: string;
  readonly value: string;
  readonly unit?: string;
  readonly tone?: TokenName;
  readonly width?: number;
}): React.ReactElement {
  const tokens = useTokens();
  const text = `${props.label} ${props.value}${props.unit === undefined ? '' : ` ${props.unit}`}`;
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'text') },
    props.width === undefined ? text : truncateDisplay(text, props.width),
  );
}

const SPARK_UNICODE = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
const SPARK_ASCII = ['.', ':', '-', '=', '+', '*', '#', '@'] as const;

/** Sparkline over the last `width` samples; no color, no axis, one row. */
export function MiniChart(props: {
  readonly values: readonly number[];
  readonly width: number;
  readonly tone?: TokenName;
}): React.ReactElement {
  const tokens = useTokens();
  const glyphs = tokens.unicode ? SPARK_UNICODE : SPARK_ASCII;
  const samples = props.values.slice(Math.max(0, props.values.length - props.width));
  const max = Math.max(1, ...samples.map((value) => (Number.isFinite(value) ? value : 0)));
  const bars = samples
    .map((value) => {
      const safe = Number.isFinite(value) ? Math.max(0, value) : 0;
      const index = Math.min(glyphs.length - 1, Math.round((safe / max) * (glyphs.length - 1)));
      return glyphs[index] as string;
    })
    .join('');
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'download') },
    truncateDisplay(bars.padStart(props.width, ' '), props.width),
  );
}

export interface TableColumn {
  readonly header: string;
  readonly width: number;
  /** Floor for the fitted width; a numeric column must keep room for its unit. */
  readonly minWidth?: number;
  readonly align?: 'left' | 'right';
}

/**
 * Header + bounded rows. Column widths are fitted into `width` so a table can
 * never paint past its pane; the focused row keeps its object key.
 */
export function Table<T>(props: {
  readonly width: number;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly T[];
  readonly rowKey: (row: T) => string;
  readonly cells?: (row: T) => readonly string[];
  /**
   * Cells when the format depends on the fitted width — a byte count that must
   * keep its unit in a three-cell column. `widths` are the columns after fitting.
   */
  readonly cellsForWidth?: (
    row: T,
    widths: readonly number[],
  ) => readonly string[];
  /**
   * Optional per-cell role for the cells returned by `cells`. A `null` entry (or
   * omitting the prop) keeps the row tone, so a table can colour one semantic
   * column -- an operation state, an upload rate -- without repainting the row.
   */
  readonly cellTones?: (row: T) => readonly (TokenName | null)[];
  readonly focusedKey: string | null;
  readonly activeKey?: string | null;
  readonly height: number;
}): React.ReactElement {
  const tokens = useTokens();
  // Two marker cells plus a space are reserved for the row state, so the fitted
  // columns never push the last cell past the pane.
  const bodyWidth = Math.max(1, props.width - 3);
  const gaps = Math.max(0, props.columns.length - 1);
  const total = props.columns.reduce((sum, column) => sum + column.width, 0);
  const scale = total + gaps > bodyWidth ? Math.max(0, bodyWidth - gaps) / Math.max(1, total) : 1;
  const widths = props.columns.map((column) =>
    Math.max(column.minWidth ?? 3, Math.floor(column.width * scale)),
  );
  // Floors can push the row past the pane; give the space back from the widest
  // column that is still above its own floor, so a numeric column keeps its unit
  // instead of the last cell losing it.
  let excess = widths.reduce((sum, value) => sum + value, 0) - Math.max(1, bodyWidth - gaps);
  while (excess > 0) {
    let widest = -1;
    let widestValue = 0;
    widths.forEach((value, index) => {
      const floor = props.columns[index]?.minWidth ?? 3;
      if (value > floor && value > widestValue) {
        widest = index;
        widestValue = value;
      }
    });
    if (widest < 0) break;
    widths[widest] = widestValue - 1;
    excess -= 1;
  }
  const fittedCells = (cells: readonly string[]): readonly string[] =>
    cells.map((cell, index) => {
      const target = widths[index] ?? 3;
      const value = props.columns[index]?.align === 'right' ? cell.padStart(target) : cell;
      return padDisplay(truncateDisplay(value, target), target);
    });
  const rawCells = (row: T): readonly string[] =>
    props.cellsForWidth !== undefined
      ? props.cellsForWidth(row, widths)
      : (props.cells?.(row) ?? []);
  const fitted = (cells: readonly string[]): string => fittedCells(cells).join(' ');
  const header = h(
    Text,
    { key: 'header', wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle') },
    truncateDisplay(fitted(props.columns.map((column) => column.header)), bodyWidth),
  );
  const window = boundedSlice(props.rows, props.focusedKey, props.rowKey, props.height);
  const rows: React.ReactNode[] = [];
  if (window.hasAbove) {
    rows.push(
      h(Text, { key: 'above', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        `${tokens.markers.arrowUp} ${String(window.start)} more`),
    );
  }
  for (const row of window.items) {
    const key = props.rowKey(row);
    const focused = key === props.focusedKey;
    const active = props.activeKey !== undefined && key === props.activeKey;
    const tone: TokenName = active ? 'active' : focused ? 'focus' : 'text';
    const marks = `${focusMark(tokens, focused)}${activeMark(tokens, active)} `;
    const cellTones = props.cellTones?.(row);
    const body =
      cellTones === undefined
        ? truncateDisplay(`${marks}${fitted(rawCells(row))}`, props.width)
        : // Semantic cells keep their role even on the focused row, so a failed
          // operation never hides behind the focus colour.
          [
            h(Text, { key: 'marks' }, marks),
            ...fittedCells(rawCells(row)).flatMap((cell, index) => {
              const cellTone = cellTones[index] ?? null;
              const parts: React.ReactNode[] = [];
              if (index > 0) parts.push(h(Text, { key: `gap${String(index)}` }, ' '));
              parts.push(
                cellTone === null
                  ? h(Text, { key: `cell${String(index)}` }, cell)
                  : h(
                      Text,
                      { key: `cell${String(index)}`, ...tokenStyle(tokens, cellTone) },
                      cell,
                    ),
              );
              return parts;
            }),
          ];
    rows.push(h(Text, { key, wrap: 'truncate', ...tokenStyle(tokens, tone) }, body));
  }
  if (window.hasBelow) {
    rows.push(
      h(Text, { key: 'below', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        `${tokens.markers.arrowDown} ${String(props.rows.length - window.end)} more`),
    );
  }
  return h(Box, { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' }, header, ...rows);
}

export interface BoundedWindow<T> {
  readonly items: readonly T[];
  readonly start: number;
  readonly end: number;
  readonly hasAbove: boolean;
  readonly hasBelow: boolean;
}

/** Window around the focused object key, not an index that may have moved. */
export function boundedSlice<T>(
  items: readonly T[],
  focusedKey: string | null,
  keyOf: (item: T) => string,
  height: number,
): BoundedWindow<T> {
  const rows = Math.max(1, Math.floor(height));
  if (items.length === 0) {
    return { items: [], start: 0, end: 0, hasAbove: false, hasBelow: false };
  }
  const found = focusedKey === null ? -1 : items.findIndex((item) => keyOf(item) === focusedKey);
  const index = found < 0 ? 0 : found;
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
  };
}

export function ViewportList<T>(props: {
  readonly width: number;
  readonly height: number;
  readonly items: readonly T[];
  readonly focusedKey: string | null;
  readonly activeKey?: string | null;
  readonly rowKey: (item: T) => string;
  readonly render: (item: T, state: { readonly focused: boolean; readonly active: boolean }) => React.ReactNode;
}): React.ReactElement {
  const tokens = useTokens();
  const window = boundedSlice(props.items, props.focusedKey, props.rowKey, props.height);
  const rows: React.ReactNode[] = [];
  if (window.hasAbove) {
    rows.push(
      h(Text, { key: 'above', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        `${tokens.markers.arrowUp} ${String(window.start)} more`),
    );
  }
  for (const item of window.items) {
    const key = props.rowKey(item);
    rows.push(
      h(
        Box,
        { key, flexShrink: 0, overflow: 'hidden', width: props.width },
        props.render(item, {
          focused: key === props.focusedKey,
          active: props.activeKey !== undefined && key === props.activeKey,
        }),
      ),
    );
  }
  if (window.hasBelow) {
    rows.push(
      h(Text, { key: 'below', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        `${tokens.markers.arrowDown} ${String(props.items.length - window.end)} more`),
    );
  }
  return h(Box, { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' }, ...rows);
}

/** Grid viewport for wide node cards; falls back to list rows when compact. */
export function ViewportGrid<T>(props: {
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  readonly items: readonly T[];
  readonly focusedKey: string | null;
  readonly activeKey?: string | null;
  readonly rowKey: (item: T) => string;
  readonly cellRows: number;
  readonly render: (item: T, state: { readonly focused: boolean; readonly active: boolean; readonly width: number }) => React.ReactNode;
}): React.ReactElement {
  const columns = Math.max(1, Math.floor(props.columns));
  const cellRows = Math.max(1, Math.floor(props.cellRows));
  const visibleRows = Math.max(1, Math.floor(props.height / cellRows));
  const perPage = Math.max(1, columns * visibleRows);
  const window = boundedSlice(props.items, props.focusedKey, props.rowKey, perPage);
  const cellWidth = Math.max(8, Math.floor((props.width - (columns - 1)) / columns));
  const rows: React.ReactNode[] = [];
  for (let index = 0; index < window.items.length; index += columns) {
    const slice = window.items.slice(index, index + columns);
    rows.push(
      h(
        Box,
        { key: `grid-${String(index)}`, flexDirection: 'row', flexShrink: 0 },
        ...slice.map((item, cellIndex) => {
          const key = props.rowKey(item);
          return h(
            Box,
            {
              key,
              width: cellWidth,
              height: cellRows,
              marginRight: cellIndex === slice.length - 1 ? 0 : 1,
              flexShrink: 0,
              overflow: 'hidden',
            },
            props.render(item, {
              focused: key === props.focusedKey,
              active: props.activeKey !== undefined && key === props.activeKey,
              width: cellWidth,
            }),
          );
        }),
      ),
    );
  }
  return h(Box, { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' }, ...rows);
}

export function EmptyState(props: {
  readonly title: string;
  readonly hint?: string;
  readonly width: number;
  readonly tone?: TokenName;
}): React.ReactElement {
  const tokens = useTokens();
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'muted') },
      truncateDisplay(props.title, props.width),
    ),
    ...(props.hint === undefined
      ? []
      : [
          h(
            Text,
            { key: 'hint', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
            truncateDisplay(props.hint, props.width),
          ),
        ]),
  );
}

/** Brand wordmark for the wide Overview; the ASCII art is part of the brand. */
export const WORDMARK = [
  '  ____ _           _   _____              ',
  ' / ___| | __ _ ___| |_|_   _|   _ _ __    ',
  '| |   | |/ _` / __| __| | || | | | | |_  ',
  '| |___| | (_| \\__ \\ |_  | || |_| | || |_| ',
  ' \\____|_|\\__,_|___/\\__| |_| \\__,_|_|\\__| ',
] as const;

export function Wordmark(props: {
  readonly width: number;
  readonly tokens?: TuiTokens;
}): React.ReactElement {
  const tokens = props.tokens ?? useTokens();
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' },
    ...WORDMARK.map((line, index) =>
      h(
        Text,
        { key: `wordmark-${String(index)}`, wrap: 'truncate', ...tokenStyle(tokens, 'brand') },
        truncateDisplay(line, props.width),
      ),
    ),
  );
}

/** Width helper shared by pages that lay out two columns manually. */
export function cellsOf(text: string): number {
  return displayWidth(text);
}
