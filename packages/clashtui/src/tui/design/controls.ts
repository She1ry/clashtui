/**
 * Controls (task 1.5).
 *
 * A control is the primary entry point of an action: it is visible, focusable
 * and always carries an English label. Accelerators and the command palette
 * are accelerators *of the same action*, never the only way to reach it.
 *
 * None of these components import an IPC client, a controller or a state
 * writer. They receive data, focus and callbacks; the page decides what an
 * activation means.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import { padDisplay, truncateDisplay } from '../ui.js';
import {
  activeMark,
  focusMark,
  tokenStyle,
  useTokens,
  type TokenName,
} from './tokens.js';

const h = React.createElement;

/** Minimal projection of an action; the registry produces exactly this. */
export interface ActionItem {
  readonly id: string;
  readonly label: string;
  readonly accelerator: string | null;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly scope?: string;
  readonly risk?: 'immediate' | 'impact-aware' | 'destructive' | 'explicit-save';
}

function suffix(button: {
  readonly enabled: boolean;
  readonly disabledReason?: string | null | undefined;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
}): string {
  if (!button.enabled && button.disabledReason !== undefined && button.disabledReason !== null) {
    return ` (${button.disabledReason})`;
  }
  if (button.error !== undefined && button.error !== null) return ` (${button.error})`;
  if (button.loading === true) return ' …';
  return '';
}

/**
 * A button is one line: focus marker, label, accelerator and a visible reason
 * when it cannot run. Disabled buttons stay on screen; they are not removed.
 */
export function Button(props: {
  readonly label: string;
  readonly accelerator?: string | null;
  readonly focused?: boolean;
  readonly enabled?: boolean;
  readonly disabledReason?: string | null;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly width?: number;
}): React.ReactElement {
  const tokens = useTokens();
  const enabled = props.enabled ?? true;
  const label = `${focusMark(tokens, props.focused === true)} ${enabled ? '[' : '('} ${props.label}${
    props.accelerator === undefined || props.accelerator === null ? '' : ` ${props.accelerator}`
  } ${enabled ? ']' : ')'}${suffix({
    enabled,
    disabledReason: props.disabledReason,
    loading: props.loading,
    error: props.error,
  })}`;
  const tone: TokenName = !enabled
    ? 'disabled'
    : props.error !== undefined && props.error !== null
      ? 'danger'
      : props.focused === true
        ? 'focus'
        : 'text';
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, tone) },
    props.width === undefined ? label : truncateDisplay(label, props.width),
  );
}

export function ButtonGroup(props: {
  readonly buttons: readonly (ActionItem & { readonly focused: boolean })[];
  readonly width: number;
  readonly overflowHint?: string;
}): React.ReactElement {
  const tokens = useTokens();
  const rows: string[] = [];
  let current = '';
  for (const button of props.buttons) {
    const piece = `${focusMark(tokens, button.focused)} [${button.label}${
      button.accelerator === null ? '' : ` ${button.accelerator}`
    }]${suffix(button)}`;
    const candidate = current === '' ? piece : `${current} ${tokens.markers.separator} ${piece}`;
    if (current !== '' && candidate.length > props.width) {
      rows.push(current);
      current = piece;
    } else {
      current = candidate;
    }
  }
  if (current !== '') rows.push(current);
  if (props.overflowHint !== undefined && rows.length > 0) {
    rows[rows.length - 1] = `${rows[rows.length - 1] as string} · ${props.overflowHint}`;
  }
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' },
    ...rows.map((row, index) =>
      h(
        Text,
        {
          key: `row-${String(index)}`,
          wrap: 'truncate',
          ...tokenStyle(
            tokens,
            props.buttons.some((button) => button.focused) ? 'text' : 'muted',
          ),
        },
        truncateDisplay(row, props.width),
      ),
    ),
  );
}

export function TextField(props: {
  readonly label: string;
  readonly value: string;
  readonly focused?: boolean;
  readonly placeholder?: string;
  readonly error?: string | null;
  readonly masked?: boolean;
  readonly width: number;
  readonly hint?: string;
}): React.ReactElement {
  const tokens = useTokens();
  const shown = props.masked === true ? '•'.repeat(props.value.length) : props.value;
  const empty = props.value === '' && props.placeholder !== undefined;
  const body = empty ? (props.placeholder as string) : shown;
  const head = `${focusMark(tokens, props.focused === true)} ${props.label}: `;
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' },
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, props.focused === true ? 'focus' : 'muted') },
      truncateDisplay(head, props.width),
    ),
    h(
      Text,
      {
        wrap: 'truncate',
        ...tokenStyle(tokens, empty ? 'muted' : 'text'),
      },
      truncateDisplay(
        `${padDisplay(body, Math.max(1, props.width - 3))}${props.focused === true ? '▌' : ' '}`,
        props.width,
      ),
    ),
    ...(props.error === undefined || props.error === null
      ? []
      : [
          h(
            Text,
            { key: 'error', wrap: 'truncate', ...tokenStyle(tokens, 'danger') },
            truncateDisplay(props.error, props.width),
          ),
        ]),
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

export function SelectField(props: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly string[];
  readonly focused?: boolean;
  readonly disabledReason?: string | null;
  readonly width: number;
}): React.ReactElement {
  const tokens = useTokens();
  const index = Math.max(0, props.options.indexOf(props.value));
  const disabled = props.disabledReason !== undefined && props.disabledReason !== null;
  const line = `${focusMark(tokens, props.focused === true)} ${props.label}: < ${props.value} > ${String(index + 1)}/${String(
    Math.max(1, props.options.length),
  )}${disabled ? ` (${props.disabledReason as string})` : ''}`;
  return h(
    Text,
    {
      wrap: 'truncate',
      ...tokenStyle(
        tokens,
        disabled ? 'disabled' : props.focused === true ? 'focus' : 'text',
      ),
    },
    truncateDisplay(line, props.width),
  );
}

export function ToggleField(props: {
  readonly label: string;
  readonly value: boolean;
  readonly onLabel?: string;
  readonly offLabel?: string;
  readonly focused?: boolean;
  readonly disabledReason?: string | null;
  readonly width: number;
}): React.ReactElement {
  const tokens = useTokens();
  const disabled = props.disabledReason !== undefined && props.disabledReason !== null;
  const state = props.value ? (props.onLabel ?? 'on') : (props.offLabel ?? 'off');
  const line = `${focusMark(tokens, props.focused === true)} ${props.label}: [${state}]${
    disabled ? ` (${props.disabledReason as string})` : ''
  }`;
  return h(
    Text,
    {
      wrap: 'truncate',
      ...tokenStyle(
        tokens,
        disabled ? 'disabled' : props.focused === true ? 'focus' : 'text',
      ),
    },
    truncateDisplay(line, props.width),
  );
}

export function FormActions(props: {
  readonly width: number;
  readonly children?: React.ReactNode;
  readonly hint?: string;
}): React.ReactElement {
  const tokens = useTokens();
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0, overflow: 'hidden' },
    props.children,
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

/** Local result of the action that produced it; outlives success, never errors. */
export function InlineFeedback(props: {
  readonly tone: 'success' | 'warning' | 'danger' | 'muted';
  readonly text: string;
  readonly width: number;
  readonly persistent?: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const prefix =
    props.tone === 'success'
      ? 'ok'
      : props.tone === 'warning'
        ? 'warn'
        : props.tone === 'danger'
          ? 'fail'
          : 'note';
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone) },
    truncateDisplay(`${prefix}: ${props.text}`, props.width),
  );
}

/**
 * Cross-page blocking state. It renders on every page and cannot be dismissed
 * by closing an error detail: only the underlying state clearing removes it.
 */
export function GlobalBanner(props: {
  readonly tone: 'danger' | 'warning';
  readonly text: string;
  readonly width: number;
  readonly actionHint?: string;
}): React.ReactElement {
  const tokens = useTokens();
  const prefix = props.tone === 'danger' ? '✖' : '!';
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, props.tone), bold: true },
    truncateDisplay(
      `${prefix} ${props.text}${props.actionHint === undefined ? '' : ` — ${props.actionHint}`}`,
      props.width,
    ),
  );
}

export function ProgressBadge(props: {
  readonly label: string;
  readonly elapsedMs?: number;
  readonly cancellable?: boolean;
  readonly width?: number;
}): React.ReactElement {
  const tokens = useTokens();
  const seconds =
    props.elapsedMs === undefined ? null : `${String(Math.max(0, Math.floor(props.elapsedMs / 1000)))}s`;
  const text = `[ ${props.label}${seconds === null ? '' : ` ${seconds}`}${
    props.cancellable === true ? ` ${tokens.markers.separator} cancellable` : ''
  } ]`;
  return h(
    Text,
    { wrap: 'truncate', ...tokenStyle(tokens, 'warning') },
    props.width === undefined ? text : truncateDisplay(text, props.width),
  );
}

/**
 * Bounded, scrollable detail. Closing it is a UI action: it never cancels the
 * operation and never clears a global banner.
 */
export function DetailsDialog(props: {
  readonly title: string;
  readonly lines: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly offset: number;
  readonly sensitive?: boolean;
  readonly copied?: 'unknown' | 'unavailable' | 'too_large' | null;
}): React.ReactElement {
  const tokens = useTokens();
  const inner = Math.max(1, props.width - 4);
  const visible = Math.max(1, props.height - 4);
  const start = Math.min(
    Math.max(0, Math.floor(props.offset)),
    Math.max(0, props.lines.length - visible),
  );
  const window = props.lines.slice(start, start + visible);
  return h(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: tokenStyle(tokens, 'focus').fg,
      width: props.width,
      height: props.height,
      flexShrink: 0,
      overflow: 'hidden',
    },
    h(
      Box,
      { flexDirection: 'row', flexShrink: 0 },
      h(Text, { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle') }, truncateDisplay(props.title, inner)),
      h(Box, { flexGrow: 1 }),
      h(
        Text,
        { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
        `${String(start + 1)}-${String(start + window.length)}/${String(props.lines.length)}`,
      ),
    ),
    ...window.map((line, index) =>
      h(
        Text,
        { key: `line-${String(start + index)}`, wrap: 'truncate', ...tokenStyle(tokens, 'text') },
        truncateDisplay(line, inner),
      ),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      truncateDisplay(
        `j/k scroll ${tokens.markers.separator} c copy ${tokens.markers.separator} Esc close${
          props.copied === 'unknown'
            ? ' · copy sent, unconfirmed by the terminal'
            : props.copied === 'unavailable'
              ? ' · no terminal clipboard'
              : props.copied === 'too_large'
                ? ' · too large to copy; narrow it first'
                : ''
        }`,
        inner,
      ),
    ),
    ...(props.sensitive === true
      ? [
          h(
            Text,
            { key: 'sensitive', wrap: 'truncate', ...tokenStyle(tokens, 'warning') },
            truncateDisplay('may contain sensitive diagnostics', inner),
          ),
        ]
      : []),
  );
}

/**
 * Confirmation layer for destructive actions. Focus starts on Cancel by
 * construction: the caller cannot open it with Confirm focused.
 */
export function ConfirmDialog(props: {
  readonly title: string;
  readonly question: string;
  readonly impacts?: readonly string[];
  readonly confirmLabel: string;
  readonly cancelLabel?: string;
  readonly confirmFocused: boolean;
  readonly width: number;
  readonly busy?: boolean;
}): React.ReactElement {
  const tokens = useTokens();
  const inner = Math.max(1, props.width - 4);
  const cancelLabel = props.cancelLabel ?? 'Cancel';
  return h(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: tokenStyle(tokens, 'warning').fg,
      width: props.width,
      flexShrink: 0,
      overflow: 'hidden',
    },
    h(Text, { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle') }, truncateDisplay(props.title, inner)),
    h(Text, { wrap: 'truncate', ...tokenStyle(tokens, 'text') }, truncateDisplay(props.question, inner)),
    ...(props.impacts ?? []).map((impact, index) =>
      h(
        Text,
        { key: `impact-${String(index)}`, wrap: 'truncate', ...tokenStyle(tokens, 'warning') },
        truncateDisplay(`! ${impact}`, inner),
      ),
    ),
    h(
      Text,
      {
        wrap: 'truncate',
        ...tokenStyle(tokens, props.confirmFocused ? 'danger' : 'focus'),
      },
      truncateDisplay(
        `${focusMark(tokens, !props.confirmFocused)} [ ${cancelLabel} ]  ${focusMark(tokens, props.confirmFocused)} [ ${props.confirmLabel} ]${
          props.busy === true ? ' working…' : ''
        }`,
        inner,
      ),
    ),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      truncateDisplay('Esc cancels and changes nothing', inner),
    ),
  );
}

/** Search over the same action projection; it never runs what it shows. */
export function CommandPalette(props: {
  readonly query: string;
  readonly matches: readonly (ActionItem & { readonly focused: boolean })[];
  readonly width: number;
  readonly height: number;
}): React.ReactElement {
  const tokens = useTokens();
  const inner = Math.max(1, props.width - 2);
  const visible = Math.max(1, props.height - 4);
  const focusedIndex = Math.max(
    0,
    props.matches.findIndex((item) => item.focused),
  );
  const start = Math.min(
    Math.max(0, focusedIndex - Math.floor(visible / 2)),
    Math.max(0, props.matches.length - visible),
  );
  const window = props.matches.slice(start, start + visible);
  return h(
    Box,
    {
      flexDirection: 'column',
      borderStyle: 'round',
      borderColor: tokenStyle(tokens, 'focus').fg,
      width: props.width,
      height: props.height,
      flexShrink: 0,
      overflow: 'hidden',
    },
    h(Text, { wrap: 'truncate', ...tokenStyle(tokens, 'sectionTitle') }, truncateDisplay('Search actions', inner)),
    h(Text, { wrap: 'truncate', ...tokenStyle(tokens, 'text') }, truncateDisplay(`> ${props.query}`, inner)),
    ...window.map((item) =>
      h(
        Text,
        {
          key: item.id,
          wrap: 'truncate',
          ...tokenStyle(
            tokens,
            !item.enabled ? 'disabled' : item.focused ? 'focus' : 'text',
          ),
        },
        truncateDisplay(
          `${focusMark(tokens, item.focused)} ${item.label}${item.accelerator === null ? '' : ` ${item.accelerator}`}${
            item.enabled
              ? ''
              : ` (${item.disabledReason ?? 'disabled'})`
          }`,
          inner,
        ),
      ),
    ),
    ...(props.matches.length === 0
      ? [h(Text, { key: 'none', wrap: 'truncate', ...tokenStyle(tokens, 'muted') }, 'no matching action')]
      : []),
    h(
      Text,
      { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
      truncateDisplay('Enter runs the highlighted action · Esc closes', inner),
    ),
  );
}

/** Table/list marker helper kept here so controls never invent their own. */
export function stateMarkers(tokens: ReturnType<typeof useTokens>, state: {
  readonly focused?: boolean;
  readonly active?: boolean;
}): string {
  return `${focusMark(tokens, state.focused === true)}${activeMark(tokens, state.active === true)}`;
}
