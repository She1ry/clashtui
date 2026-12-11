/**
 * Dense Chinese visual primitives (`optimize-tui-daily-experience`, task 1.1).
 *
 * These are the reusable pieces the three preview pages — and later the
 * production pages — are built from. They deliberately do **not** replace
 * `design/primitives.ts`: the approved English baselines keep rendering from
 * that module until the user approves these frames, so adding this file cannot
 * move an existing golden by a single cell.
 *
 * Rules this module owns instead of repeating per page:
 *
 * - every row counts terminal cells, so Chinese text, wide glyphs and emoji are
 *   clipped at the budget instead of wrapping;
 * - a label is short (`后台`, `地区`) and the value carries the state, so a
 *   missing value is a sentence with its reason, never a blank cell;
 * - focus (`>`, cyan) and the value in effect (`●`, blue) use different tokens
 *   *and* different markers;
 * - the proportional bar and the activity glyphs have ASCII fallbacks, so a
 *   `NO_COLOR`/non-UTF-8 terminal still shows the same ranking.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import { displayWidth, ellipsizeDisplay, padDisplay, truncateDisplay } from '../../ui.js';
import {
  activeMark,
  focusMark,
  tokenStyle,
  useTokens,
  type TokenName,
} from '../tokens.js';
import type { NavigationItem } from '../primitives.js';
import { ABSENT, L } from './labels.js';

const h = React.createElement;

/** One clipped line that never wraps. */
export function Plain(props: {
  readonly text: string;
  readonly tone?: TokenName;
  readonly bold?: boolean;
  readonly width?: number;
}): React.ReactElement {
  const tokens = useTokens();
  return h(
    Text,
    {
      wrap: 'truncate',
      ...tokenStyle(tokens, props.tone ?? 'text'),
      ...(props.bold === true ? { bold: true } : {}),
    },
    props.width === undefined ? props.text : truncateDisplay(props.text, props.width),
  );
}

/**
 * The brand row: product identity and the two facts a user checks first, all on
 * one line. The wide frame used to spend six rows on ASCII art; the daily
 * dashboard spends one and puts the space back into data.
 */
export function DailyBrand(props: {
  readonly width: number;
  readonly items: readonly { readonly label: string; readonly value: string; readonly tone?: TokenName }[];
}): React.ReactElement {
  const tokens = useTokens();
  const name = `${L.product} · ${L.productSuffix}`;
  const separator = ` ${tokens.markers.separator} `;
  const brandWidth = Math.min(displayWidth(name), props.width);
  const restWidth = Math.max(0, props.width - brandWidth - displayWidth(separator));
  const rest = props.items
    .map((item) => `${item.label} ${item.value}`)
    .join(separator);
  return h(
    Box,
    { flexDirection: 'row', height: 1, flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'brand'), bold: true },
      truncateDisplay(name, brandWidth),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      truncateDisplay(rest === '' ? '' : `${separator}${rest}`, restWidth),
    ),
  );
}

/** Page title plus a right-aligned freshness/scroll hint. */
export function PageHeader(props: {
  readonly width: number;
  readonly title: string;
  readonly hint?: string;
  readonly hintTone?: TokenName;
}): React.ReactElement {
  const tokens = useTokens();
  const right = props.hint ?? '';
  const rightWidth = Math.min(displayWidth(right), Math.max(0, props.width - 12));
  return h(
    Box,
    { flexDirection: 'row', height: 1, flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle'), bold: true },
      truncateDisplay(props.title, Math.max(1, props.width - rightWidth - 1)),
    ),
    h(Box, { flexGrow: 1, flexShrink: 1 }),
    ...(right === ''
      ? []
      : [
          h(
            Text,
            { key: 'hint', wrap: 'truncate', ...tokenStyle(tokens, props.hintTone ?? 'muted') },
            truncateDisplay(right, rightWidth),
          ),
        ]),
  );
}

/**
 * A label/value row. The label is muted, the value carries the state tone, and
 * a value that is not a measurement says which kind of absent it is.
 */
export function FieldRow(props: {
  readonly width: number;
  readonly label: string;
  readonly value: string;
  readonly tone?: TokenName;
  readonly labelWidth?: number;
  readonly focused?: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const labelWidth = props.labelWidth ?? 6;
  const marker = props.focused === true ? focusMark(tokens, true) : ' ';
  const valueWidth = Math.max(
    1,
    props.width - labelWidth - displayWidth(marker) - 1,
  );
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0, overflow: 'hidden', width: props.width },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.focused === true ? 'focus' : 'muted') },
      `${marker}${padDisplay(props.label, labelWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'text') },
      ellipsizeDisplay(props.value, valueWidth),
    ),
  );
}

const BAR_FULL = '█';
const BAR_EMPTY = '░';
const BAR_FULL_ASCII = '#';
const BAR_EMPTY_ASCII = '-';

/** Proportional usage bar with the percentage next to it. */
export function UsageBar(props: {
  readonly width: number;
  readonly ratio: number | null;
  readonly ratioText: string;
  readonly tone?: TokenName;
}): React.ReactElement {
  const tokens = useTokens();
  const full = tokens.unicode ? BAR_FULL : BAR_FULL_ASCII;
  const empty = tokens.unicode ? BAR_EMPTY : BAR_EMPTY_ASCII;
  const textWidth = displayWidth(props.ratioText);
  const cells = Math.max(1, props.width - textWidth - 1);
  if (props.ratio === null) {
    return h(
      Box,
      { flexDirection: 'row', flexShrink: 0 },
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        `${empty.repeat(cells)} ${props.ratioText}`,
      ),
    );
  }
  const filled = Math.min(cells, Math.max(0, Math.round(props.ratio * cells)));
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'download') },
      full.repeat(filled),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'disabled') },
      empty.repeat(Math.max(0, cells - filled)),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      ` ${props.ratioText}`,
    ),
  );
}

/** One node of the compact list: markers, name, delay, state, test time. */
export function NodeRow(props: {
  readonly width: number;
  readonly name: string;
  readonly delayMs: number | null;
  readonly statusText: string;
  readonly statusTone: TokenName;
  readonly testedAt: string | null;
  readonly focused: boolean;
  readonly active: boolean;
  readonly stale?: boolean;
  readonly showTime?: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const markers = `${focusMark(tokens, props.focused)}${activeMark(tokens, props.active)}`;
  const full = props.showTime !== false;
  const delayWidth = 7;
  const statusWidth = 6;
  const timeWidth = full ? 9 : 0;
  const nameWidth = Math.max(
    6,
    props.width - displayWidth(markers) - delayWidth - statusWidth - timeWidth - 3,
  );
  const delay = props.delayMs === null ? '—' : `${String(props.delayMs)} ms`;
  const time =
    props.testedAt === null
      ? ABSENT.never
      : props.stale === true
        ? `旧 ${props.testedAt.replace(/^.*T/, '').slice(0, 8)}`
        : props.testedAt.replace(/^.*T/, '').slice(0, 8);
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0, overflow: 'hidden', width: props.width },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.focused ? 'focus' : props.active ? 'active' : 'text') },
      markers,
    ),
    h(
      Text,
      {
        wrap: 'truncate',
        ...tokenStyle(tokens, props.focused ? 'focus' : props.active ? 'active' : 'text'),
      },
      `${padDisplay(` ${props.name}`, nameWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.delayMs === null ? 'muted' : 'text') },
      `${padDisplay(delay, delayWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.statusTone) },
      `${padDisplay(props.statusText, statusWidth)} `,
    ),
    ...(full
      ? [
          h(
            Text,
            {
              key: 'time',
              wrap: 'truncate',
              ...tokenStyle(tokens, props.stale === true ? 'warning' : 'muted'),
            },
            truncateDisplay(time, timeWidth),
          ),
        ]
      : []),
  );
}

/** Column captions for the node list, aligned with `NodeRow`. */
export function NodeHeader(props: {
  readonly width: number;
  readonly showTime?: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const full = props.showTime !== false;
  const delayWidth = 7;
  const statusWidth = 6;
  const timeWidth = full ? 9 : 0;
  const nameWidth = Math.max(
    6,
    props.width - 2 - delayWidth - statusWidth - timeWidth - 3,
  );
  const text = `  ${padDisplay('名称', nameWidth)} ${padDisplay(L.latency, delayWidth)} ${padDisplay(
    L.status,
    statusWidth,
  )}${full ? ` ${padDisplay(L.testedAt, timeWidth)}` : ''}`;
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
    truncateDisplay(text, props.width),
  );
}

/** Group selector row: marker, name, kind, node count. */
export function GroupRow(props: {
  readonly width: number;
  readonly name: string;
  readonly kind: string;
  readonly count: number;
  readonly current: boolean;
  readonly focused: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const markers = `${focusMark(tokens, props.focused)}${activeMark(tokens, props.current)}`;
  const countWidth = 4;
  const kindWidth = 8;
  const nameWidth = Math.max(4, props.width - 2 - kindWidth - countWidth - 2);
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0, overflow: 'hidden', width: props.width },
    h(
      Text,
      {
        wrap: 'truncate',
        ...tokenStyle(tokens, props.focused ? 'focus' : props.current ? 'active' : 'text'),
      },
      markers,
    ),
    h(
      Text,
      {
        wrap: 'truncate',
        ...tokenStyle(tokens, props.focused ? 'focus' : props.current ? 'active' : 'text'),
      },
      `${padDisplay(` ${props.name}`, nameWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      `${padDisplay(props.kind, kindWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      String(props.count).padStart(countWidth, ' '),
    ),
  );
}

/** One activity line: time, verb, state. */
export function ActivityRow(props: {
  readonly width: number;
  readonly at: string;
  readonly kind: string;
  readonly stateText: string;
  readonly stateTone: TokenName;
  readonly focused?: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const time = props.at.replace(/^.*T/, '').slice(0, 8);
  const stateWidth = 6;
  const timeWidth = 9;
  const marker = props.focused === true ? focusMark(tokens, true) : ' ';
  const kindWidth = Math.min(
    24,
    Math.max(8, props.width - timeWidth - stateWidth - displayWidth(marker) - 2),
  );
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0, overflow: 'hidden', width: props.width },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      `${marker}${padDisplay(time, timeWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.focused === true ? 'focus' : 'text') },
      `${padDisplay(props.kind, kindWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.stateTone) },
      truncateDisplay(props.stateText, stateWidth),
    ),
  );
}

/** An issue line: severity glyph plus the statement. */
export function IssueRow(props: {
  readonly width: number;
  readonly tone: 'success' | 'warning' | 'danger' | 'muted';
  readonly text: string;
}): React.ReactElement {
  const tokens = useTokens();
  const glyph = props.tone === 'danger' ? '✖' : props.tone === 'warning' ? '!' : props.tone === 'success' ? '✓' : '·';
  const ascii = props.tone === 'danger' ? 'x' : props.tone === 'warning' ? '!' : props.tone === 'success' ? '+' : '-';
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone) },
    truncateDisplay(
      `${tokens.unicode ? glyph : ascii} ${props.text}`,
      props.width,
    ),
  );
}

/** Section title inside a dense card. */
export function CardTitle(props: {
  readonly text: string;
  readonly tone?: TokenName;
  readonly focused?: boolean;
  readonly suffix?: string;
  readonly width?: number;
}): React.ReactElement {
  const tokens = useTokens();
  const mark = props.focused === true ? `${focusMark(tokens, true)} ` : '';
  const body = `${mark}${props.text}${props.suffix === undefined ? '' : `  ${props.suffix}`}`;
  return h(
    Text,
    {
      wrap: 'truncate',
      ...tokenStyle(tokens, props.focused === true ? 'focus' : (props.tone ?? 'sectionTitle')),
      bold: true,
    },
    props.width === undefined ? body : truncateDisplay(body, props.width),
  );
}

/** Visible "+N 更多" control; focusable, and it never hides the disabled reason. */
export function MoreButton(props: {
  readonly width?: number;
  readonly hidden: number;
  readonly focused: boolean;
  readonly open: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const label = `${focusMark(tokens, props.focused)} [ ${L.more} ${String(props.hidden)} ${
    props.open ? '▲' : '▼'
  } ]`;
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.focused ? 'focus' : 'text') },
    props.width === undefined ? label : truncateDisplay(label, props.width),
  );
}

/**
 * Bounded multi-block area: renders the block at `offset` and says how many
 * blocks exist. This is how 60×18 keeps every field reachable instead of
 * dropping the ones that do not fit.
 */
export function BlockPager(props: {
  readonly width: number;
  readonly index: number;
  readonly total: number;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const tokens = useTokens();
  const up = tokens.markers.arrowUp;
  const down = tokens.markers.arrowDown;
  const hint =
    props.total <= 1
      ? ''
      : `${L.block} ${String(props.index + 1)}/${String(props.total)} ${
          props.index < props.total - 1 ? down : up
        }`;
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' },
    props.children,
    ...(hint === ''
      ? []
      : [
          h(
            Text,
            { key: 'pager', wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
            truncateDisplay(hint, props.width),
          ),
        ]),
  );
}

/** `↑ N` / `↓ N` hints for a bounded list window. */
export function WindowHint(props: {
  readonly width: number;
  readonly above: number;
  readonly below: number;
  readonly total: number;
}): React.ReactElement {
  const tokens = useTokens();
  const parts: string[] = [];
  if (props.above > 0) parts.push(`${tokens.markers.arrowUp} ${String(props.above)}`);
  if (props.below > 0) parts.push(`${tokens.markers.arrowDown} ${String(props.below)}`);
  const text =
    parts.length === 0
      ? `共 ${String(props.total)} 项`
      : `${parts.join(' ')} · 共 ${String(props.total)} 项`;
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
    truncateDisplay(text, props.width),
  );
}

/** A one-line command hint row (`Enter 执行 · Esc 返回`). */
export function HintRow(props: {
  readonly width: number;
  readonly hints: readonly string[];
  readonly tone?: TokenName;
}): React.ReactElement {
  const tokens = useTokens();
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone ?? 'muted') },
    truncateDisplay(props.hints.join(` ${tokens.markers.separator} `), props.width),
  );
}

/**
 * A dense section: one title row with a rule to the edge, then its fields.
 *
 * The bordered card costs three rows before content (top border, title, bottom
 * border); at 120×36 six of them cost eighteen. This keeps the title and the
 * rule, drops the box, and spends the rows on data instead. A focused section
 * gets the `>` marker and the focus token on both the title and the rule.
 */
export function DailyCard(props: {
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly focused?: boolean;
  readonly tone?: TokenName;
  readonly suffix?: string;
  readonly children?: React.ReactNode;
}): React.ReactElement {
  const tokens = useTokens();
  const rule = tokens.unicode ? '─' : '-';
  const mark = props.focused === true ? `${focusMark(tokens, true)} ` : '';
  const suffix = props.suffix === undefined ? '' : `  ${props.suffix}`;
  const title = `${mark}${props.title}${suffix}`;
  const titleWidth = displayWidth(title);
  const ruleWidth = Math.max(0, props.width - titleWidth - 1);
  return h(
    Box,
    { flexDirection: 'column', width: props.width, height: props.height, flexShrink: 0, overflow: 'hidden' },
    h(
      Box,
      { flexDirection: 'row', height: 1, flexShrink: 0, overflow: 'hidden' },
      h(
        Text,
        {
          wrap: 'truncate',
          ...tokenStyle(tokens, props.focused === true ? 'focus' : (props.tone ?? 'sectionTitle')),
          bold: true,
        },
        truncateDisplay(title, Math.max(1, props.width - 1)),
      ),
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, props.focused === true ? 'focus' : 'border') },
        ` ${rule.repeat(ruleWidth)}`,
      ),
    ),
    ...(props.children === undefined ? [] : [props.children]),
  );
}

/**
 * Pad or clip one table cell to exactly `width` terminal cells.
 *
 * Clipping keeps an ellipsis: a review reader must be able to tell "the value is
 * longer than the column" from "the value is this short". Wide characters count
 * as two cells, so a CJK name and an ASCII host occupy what they really cost.
 */
export function cellPad(text: string, width: number): string {
  const visible = displayWidth(text);
  const clipped = visible > width ? ellipsizeDisplay(text, width) : text;
  return clipped + ' '.repeat(Math.max(0, width - displayWidth(clipped)));
}

/**
 * Window around the focused object with how many rows are hidden on each side.
 *
 * Same contract as `boundedSlice` in `design/primitives.ts`, kept here because
 * the daily list also reports the hidden counts as `↑ N` / `↓ N` hints and the
 * two modules must not drift while the English baselines stay frozen.
 */
export function boundedRows<T>(
  items: readonly T[],
  focusedKey: string | null,
  keyOf: (item: T) => string,
  height: number,
): { readonly items: readonly T[]; readonly above: number; readonly below: number } {
  const rows = Math.max(1, Math.floor(height));
  if (items.length === 0) return { items: [], above: 0, below: 0 };
  const found = focusedKey === null ? -1 : items.findIndex((item) => keyOf(item) === focusedKey);
  const index = found < 0 ? 0 : found;
  const start = Math.min(
    Math.max(0, index - Math.floor(rows / 2)),
    Math.max(0, items.length - rows),
  );
  const end = Math.min(items.length, start + rows);
  return { items: items.slice(start, end), above: start, below: items.length - end };
}

/** One profile row: focus marker, the profile in effect, name, state. */
export function ProfileRow(props: {
  readonly width: number;
  readonly name: string;
  readonly stateText: string;
  readonly stateTone: TokenName;
  readonly focused: boolean;
  readonly active: boolean;
  readonly sourceKind: 'url' | 'file';
}): React.ReactElement {
  const tokens = useTokens();
  const markers = `${focusMark(tokens, props.focused)}${activeMark(tokens, props.active)}`;
  const stateWidth = 10;
  const sourceWidth = 4;
  const nameWidth = Math.max(4, props.width - 2 - stateWidth - sourceWidth - 3);
  const source = props.sourceKind === 'url' ? '订阅' : '文件';
  const tone: TokenName = props.focused ? 'focus' : props.active ? 'active' : 'text';
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0, overflow: 'hidden', width: props.width },
    h(Text, { wrap: 'truncate', ...tokenStyle(tokens, tone) }, markers),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, tone) },
      `${padDisplay(` ${props.name}`, nameWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      `${padDisplay(source, sourceWidth)} `,
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.stateTone) },
      truncateDisplay(props.stateText, stateWidth),
    ),
  );
}

/**
 * The 60×18 navigation control, in Chinese: one focusable row that opens the
 * page list. The legacy selector is part of the frozen English baselines, so
 * this module owns its own copy rather than changing that one.
 */
export function DailyNavigationSelector(props: {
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
      Box,
      { height: 1, flexShrink: 0, overflow: 'hidden', width: props.width },
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, props.focused ? 'focus' : 'text') },
        truncateDisplay(
          `${focusMark(tokens, props.focused)} ${String(active?.index ?? 1)} ${
            active?.label ?? L.pages.overview
          } ${tokens.markers.separator} 菜单`,
          props.width,
        ),
      ),
    );
  }
  return h(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: tokenStyle(tokens, 'border').fg,
      width: Math.min(props.width, 32),
      flexShrink: 0,
    },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle'), bold: true },
      '跳到页面',
    ),
    ...props.items.map((item) =>
      h(
        Text,
        {
          key: item.id,
          wrap: 'truncate',
          ...tokenStyle(tokens, item.id === props.active ? 'active' : 'text'),
        },
        truncateDisplay(
          `${focusMark(tokens, item.id === props.active)} ${String(item.index)} ${item.label}`,
          Math.max(1, Math.min(props.width, 32) - 2),
        ),
      ),
    ),
  );
}
