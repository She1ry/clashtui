/**
 * Shared screen shell for the fixed-data prototypes (tasks 2.1–2.3).
 *
 * A page component receives a complete view model and renders it; it never
 * imports an IPC client, a workflow or a state writer. The production adapters
 * (phase 5) build these view models from `IpcViewModel` and pass the callbacks.
 *
 * `PageScreen` is the only place that decides how the five frame regions are
 * filled for a tier, so the three prototype pages cannot drift apart.
 */

import * as React from 'react';

import type { FrameLayout } from '../../layout.js';
import { TokenProvider, type TokenName, type TuiTokens } from '../tokens.js';
import { ButtonGroup, type ActionItem } from '../controls.js';
import { GlobalBanner } from '../controls.js';
import {
  AppFrame,
  NavigationRail,
  NavigationSelector,
  TopNavigation,
  type NavigationItem,
} from '../primitives.js';

const h = React.createElement;

export interface ScreenBanner {
  readonly tone: 'danger' | 'warning';
  readonly text: string;
  readonly actionHint?: string;
}

export interface ScreenProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly navigation: readonly NavigationItem[];
  readonly activePage: string;
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: ScreenBanner | null;
  readonly brand: React.ReactNode;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly feedback?: React.ReactNode;
  readonly children?: React.ReactNode;
}

export function PageScreen(props: ScreenProps): React.ReactElement {
  const { layout } = props;
  const nav = layout.nav;
  const width = layout.contentColumns;

  const navigation =
    nav === 'rail'
      ? h(NavigationRail, {
          width: layout.railColumns,
          items: props.navigation,
          active: props.activePage,
          focused: props.focusedNavId,
        })
      : nav === 'top'
        ? h(TopNavigation, {
            width: layout.contentColumns,
            items: props.navigation,
            active: props.activePage,
            focused: props.focusedNavId,
          })
        : h(NavigationSelector, {
            width: layout.contentColumns,
            items: props.navigation,
            active: props.activePage,
            focused: props.focusedNavId === 'navigation',
            open: props.selectorOpen === true,
          });

  return h(
    TokenProvider,
    { tokens: props.tokens },
    h(
    AppFrame,
    {
      layout,
      banner:
        props.banner === undefined || props.banner === null
          ? null
          : h(GlobalBanner, {
              tone: props.banner.tone,
              text: props.banner.text,
              width: layout.contentColumns,
              ...(props.banner.actionHint === undefined
                ? {}
                : { actionHint: props.banner.actionHint }),
            }),
      brand: props.brand,
      navigation,
      actions: (() => {
        const fitted = fitActions(props.actions, width);
        return h(ButtonGroup, {
          width,
          buttons: fitted.buttons.map((action) => ({
            ...action,
            focused: action.id === props.focusedActionId,
          })),
          ...(fitted.hidden === 0
            ? {}
            : { overflowHint: `+${String(fitted.hidden)} more · C-k search` }),
        });
      })(),
      feedback: props.feedback ?? null,
    },
    props.children,
    ),
  );
}

/** Compact way to describe a field line inside a card. */
export interface Field {
  readonly label: string;
  readonly value: string;
  readonly tone?: TokenName;
}

export function fieldsOf(value: string | null | undefined): string {
  return value === null || value === undefined || value === '' ? 'unknown' : value;
}

export function yesNo(value: boolean, on = 'enabled', off = 'disabled'): string {
  return value ? on : off;
}

/**
 * A kernel version the daemon could not obtain is **not reported**, which is a
 * different statement from `unknown`: nothing failed, the value simply is not
 * available. Never render the two the same way.
 */
export function coreVersionText(version: string | null): string {
  return version ?? 'not reported';
}

/** Bytes → `1.2 GiB`; the UI never renders raw byte counts. */
export function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'unknown';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let size = Math.max(0, value);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  const digits = size >= 100 || unit === 0 ? 0 : 1;
  return `${size.toFixed(digits)} ${units[unit]}`;
}

/**
 * Bytes for a column of known width: the long form when there is room, the
 * compact form in a normal cell, and unit-only form (`4M`, `438B`) when the
 * column is three or four cells. A bare `44.` never comes out of this.
 */
export function formatBytesForWidth(value: number | null | undefined, width: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  if (width >= 8) return formatBytes(value);
  if (width >= 5) return formatBytesCompact(value);
  const units = ['B', 'K', 'M', 'G', 'T'];
  let size = Math.max(0, value);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${String(Math.round(size))}${units[unit] as string}`;
}

/**
 * Bytes for a narrow table cell: `4.0M`, `256K`, `0B`.
 *
 * The connections table lives beside a detail card, so its numeric columns are a
 * few characters wide; the long form (`4.0 MiB`) was clipped to `4.0` and lost
 * its unit entirely. A cell keeps the unit here and the detail panel keeps the
 * long form.
 */
export function formatBytesCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '-';
  const units = ['B', 'K', 'M', 'G', 'T'];
  let size = Math.max(0, value);
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${String(Math.round(size))}B`;
  const digits = size >= 100 ? 0 : 1;
  return `${size.toFixed(digits)}${units[unit] as string}`;
}

/** A subscription quota, or why it is not a number. */
export function quotaText(
  quota: {
    readonly usedBytes: number | null;
    readonly totalBytes: number | null;
    readonly expiresAt: string | null;
  } | null,
  sourceKind: 'url' | 'file' | null,
): string {
  if (quota === null) {
    return sourceKind === 'file' ? 'n/a (local file)' : 'not reported';
  }
  if (quota.totalBytes === null) return `${formatBytes(quota.usedBytes)} used`;
  return `${formatBytes(quota.usedBytes)} / ${formatBytes(quota.totalBytes)}`;
}

/** An expiry date, or why there is none. */
export function expiresText(
  quota: {
    readonly usedBytes: number | null;
    readonly totalBytes: number | null;
    readonly expiresAt: string | null;
  } | null,
  sourceKind: 'url' | 'file' | null,
): string {
  if (quota === null) {
    return sourceKind === 'file' ? 'n/a (local file)' : 'not reported';
  }
  if (quota.expiresAt === null) return 'not reported';
  return shortDate(quota.expiresAt);
}

/** The last refresh outcome, or why there is none. */
export function refreshText(
  refresh: {
    readonly lastAt: string | null;
    readonly nextAt: string | null;
    readonly ok: boolean;
  } | null,
  sourceKind: 'url' | 'file' | null,
): string {
  if (refresh === null) {
    return sourceKind === 'file' ? 'n/a (local file)' : 'not reported';
  }
  return `${refresh.ok ? 'ok' : 'failed'} ${shortTime(refresh.lastAt)} · next ${shortTime(refresh.nextAt)}`;
}

/** Bits per second → `1.3 Mbit/s`. */
export function formatRate(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'unknown';
  const bits = Math.max(0, value) * 8;
  const units = ['bit/s', 'Kbit/s', 'Mbit/s', 'Gbit/s'];
  let size = bits;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1) {
    size /= 1000;
    unit += 1;
  }
  return `${size < 10 ? size.toFixed(1) : size.toFixed(0)} ${units[unit]}`;
}

/** `2026-11-30T11:58:04.000Z` → `12:00:14Z`, stable and locale-free. */
export function shortTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'never';
  const match = /T(\d{2}:\d{2}(?::\d{2})?)/.exec(value);
  return match === null ? value : `${match[1] as string}Z`;
}

export function relativeMinutes(from: string, to: string): string {
  const delta = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(delta)) return 'unknown';
  const minutes = Math.round(delta / 60_000);
  if (minutes === 0) return 'now';
  return minutes > 0 ? `in ${String(minutes)}m` : `${String(-minutes)}m ago`;
}

/** Rendered width of one button, markers included. */
export function actionWidth(action: ActionItem): number {
  const label = `${action.enabled ? '[' : '('} ${action.label}${
    action.accelerator === null ? '' : ` ${action.accelerator}`
  } ${action.enabled ? ']' : ')'}${action.enabled ? '' : ` (${action.disabledReason ?? 'disabled'})`}`;
  return label.length + 4;
}

/**
 * Keep the action bar to one row: take actions while they fit, and leave room
 * for the `+N more` hint. The full list stays reachable from the help overlay
 * and command search, which project the same registry.
 */
export function fitActions(
  actions: readonly ActionItem[],
  width: number,
): { readonly buttons: readonly ActionItem[]; readonly hidden: number } {
  const reserved = 22;
  const budget = Math.max(0, width - reserved);
  const buttons: ActionItem[] = [];
  let used = 0;
  for (const action of actions) {
    const size = actionWidth(action);
    if (buttons.length > 0 && used + size > budget) break;
    buttons.push(action);
    used += size;
  }
  return { buttons, hidden: Math.max(0, actions.length - buttons.length) };
}

/**
 * Row budget helper: render blocks in priority order and stop before exceeding
 * the content region. Returns the rendered nodes and the rows left over, so a
 * test can assert that primary information never gets pushed out.
 */
export function fillBudget(
  blocks: readonly { readonly rows: number; readonly node: React.ReactNode }[],
  rows: number,
): { readonly nodes: readonly React.ReactNode[]; readonly used: number; readonly dropped: number } {
  const nodes: React.ReactNode[] = [];
  let used = 0;
  let dropped = 0;
  for (const block of blocks) {
    if (used + block.rows > rows) {
      dropped += 1;
      continue;
    }
    nodes.push(block.node);
    used += block.rows;
  }
  return { nodes, used, dropped };
}

/** `2026-12-31T00:00:00.000Z` → `2026-12-31`; expiry dates are day-granular. */
export function shortDate(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return 'never';
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(value);
  return match === null ? value : (match[1] as string);
}
