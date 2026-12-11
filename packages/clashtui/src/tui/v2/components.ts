/** Fixed-data friendly v2 page components (tasks 10.4–10.8). */

import * as React from 'react';
import { Box, Text } from 'ink';

import {
  Card,
  StatusHint,
  ViewportList,
  focusMarker,
  selectionMarker,
  semanticStyle,
  truncateDisplay,
  viewport,
} from '../ui.js';
import type { ConnectionRow, LogRow, OperationView, ProfileDetail, LatencyRow } from './workflows.js';
/**
 * The pre-redesign components only read a label, one key and a disabled
 * reason. They declare that minimal shape so the richer `ActionView` (risk,
 * scope, invocation key, …) can be passed without the legacy code pretending
 * to understand the new contract.
 */
export interface LegacyActionView {
  readonly id: string;
  readonly label: string;
  readonly shortcut: string | null;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
}

type ListProps<T> = React.ComponentProps<typeof ViewportList<T>>;
function list<T>(props: ListProps<T>): React.ReactElement {
  return React.createElement(
    ViewportList as unknown as React.ComponentType<ListProps<T>>,
    props,
  );
}

/**
 * Bounded window with explicit above/below markers. Modals that list more than
 * one screen of rows (help, command search, details) use this instead of
 * rendering every row and letting the terminal scroll.
 */
function bounded<T>(
  items: readonly T[],
  selected: number,
  height: number,
  render: (item: T, index: number, focused: boolean) => React.ReactNode,
): React.ReactElement {
  const window = viewport(items, selected, height);
  const rows: React.ReactNode[] = [];
  if (window.hasAbove) {
    rows.push(
      React.createElement(
        Text,
        { key: 'above', ...semanticStyle('muted') },
        `↑ ${String(window.start)} more`,
      ),
    );
  }
  for (const [offset, item] of window.items.entries()) {
    const index = window.start + offset;
    rows.push(
      React.createElement(
        Box,
        { key: `row-${String(index)}` },
        render(item, index, index === window.selected),
      ),
    );
  }
  if (window.hasBelow) {
    rows.push(
      React.createElement(
        Text,
        { key: 'below', ...semanticStyle('muted') },
        `↓ ${String(items.length - window.end)} more`,
      ),
    );
  }
  return React.createElement(Box, { flexDirection: 'column' }, ...rows);
}

export function OverviewPage(props: {
  readonly activeName: string | null;
  readonly mode: string;
  readonly revision: number;
  readonly pending: number;
  readonly problem: string | null;
  readonly tun?: string | null;
  readonly mixedPort?: number | null;
  readonly exitIp?: string | null;
  readonly exitCheckedAt?: string | null;
  readonly exitStale?: boolean;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: 'Overview', focused: true },
    React.createElement(Text, null, `profile: ${props.activeName ?? 'none'}`),
    React.createElement(Text, null, `mode: ${props.mode} · revision ${String(props.revision)}`),
    ...(props.tun === undefined && props.mixedPort === undefined
      ? []
      : [
          React.createElement(
            Text,
            null,
            `tun: ${props.tun ?? 'unknown'} · mixed port: ${props.mixedPort === null || props.mixedPort === undefined ? 'unknown' : String(props.mixedPort)}`,
          ),
          React.createElement(
            Text,
            null,
            `exit IP: ${props.exitIp ?? 'not checked'}${
              props.exitCheckedAt === null || props.exitCheckedAt === undefined
                ? ''
                : ` · ${props.exitCheckedAt}`
            }`,
          ),
          props.exitStale === true
            ? React.createElement(StatusHint, {
                tone: 'warning',
                children: 'exit IP is stale · the config changed since this check',
              })
            : null,
        ]),
    React.createElement(Text, null, `pending operations: ${String(props.pending)}`),
    props.problem === null
      ? React.createElement(StatusHint, { tone: 'success', children: 'no blocking problem' })
      : React.createElement(StatusHint, { tone: 'warning', children: props.problem }),
  );
}

export function ProfilesPage(props: {
  readonly profiles: readonly ProfileDetail[];
  readonly selected: number;
  readonly draft: string;
  readonly activeId: string | null;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: 'Profiles', focused: true },
    props.profiles.length === 0
      ? React.createElement(StatusHint, { tone: 'muted', children: 'no profiles loaded' })
      : list<ProfileDetail>({
          items: props.profiles,
          selected: props.selected,
          height: 8,
          render: (profile, _index, focused) =>
            React.createElement(
              Text,
              semanticStyle(profile.profileId === props.activeId ? 'accent' : 'normal'),
              `${focusMarker(focused)}${selectionMarker(profile.profileId === props.activeId)} ${profile.name}  ${profile.active}`,
            ),
        }),
    props.draft === ''
      ? React.createElement(Text, semanticStyle('muted'), 'schedule draft: none')
      : React.createElement(Text, semanticStyle('warning'), `schedule draft: ${props.draft} (unsaved)`),
  );
}

export function ScriptModal(props: {
  readonly profileName: string;
  readonly currentKind: string;
  readonly draftAsset: string | null;
  readonly previewNote: string | null;
  readonly fullyValidated: boolean;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: `Scripts · ${props.profileName}`, focused: true, width: 56 },
    React.createElement(Text, null, `current: ${props.currentKind}`),
    React.createElement(Text, null, `draft: ${props.draftAsset ?? 'none (not saved)'}`),
    React.createElement(StatusHint, {
      tone: props.fullyValidated ? 'success' : 'warning',
      children: props.previewNote ?? 'not previewed yet',
    }),
    React.createElement(
      Text,
      semanticStyle('muted'),
      'Esc closes without applying; only Apply changes the binding',
    ),
  );
}

export function NodesPage(props: {
  readonly group: string;
  readonly rows: readonly LatencyRow[];
  readonly focusedKey: string | null;
  readonly stale: boolean;
  readonly current?: string | null;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: `Nodes · ${props.group}`, focused: true },
    React.createElement(Text, semanticStyle('muted'), 'explicit test only; no automatic probe'),
    props.stale
      ? React.createElement(StatusHint, {
          tone: 'warning',
          children: 'results are from an older config',
        })
      : null,
    props.rows.length === 0
      ? React.createElement(StatusHint, { tone: 'muted', children: 'no nodes in this group' })
      : list<LatencyRow>({
          items: props.rows,
          selected: Math.max(0, props.rows.findIndex((row) => row.key === props.focusedKey)),
          height: 8,
          render: (row, _index, focused) =>
            React.createElement(
              Text,
              semanticStyle(
                row.status === 'ok'
                  ? 'normal'
                  : row.status === 'timeout'
                    ? 'warning'
                    : row.status === 'error'
                      ? 'danger'
                      : 'muted',
              ),
              `${focusMarker(focused)}${props.current === row.name ? '*' : ' '} ${truncateDisplay(row.name, 24).padEnd(24)} ${
                row.status === 'ok' ? `${String(row.delayMs)} ms` : row.status
              }`,
            ),
        }),
  );
}

export function ActivityPage(props: {
  readonly items: readonly OperationView[];
  readonly selected: number;
  readonly detailOpen: boolean;
  readonly offline: boolean;
}): React.ReactElement {
  const selected = props.items[props.selected];
  return React.createElement(
    Card,
    { title: 'Activity', focused: true },
    props.offline
      ? React.createElement(StatusHint, {
          tone: 'danger',
          children: 'daemon offline · showing last snapshot',
        })
      : null,
    list<OperationView>({
      items: props.items,
      selected: props.selected,
      height: 8,
      render: (item, _index, focused) =>
        React.createElement(
          Text,
          semanticStyle(item.state === 'failed' ? 'danger' : 'normal'),
          `${focusMarker(focused)} ${item.kind} · ${item.state} · ${String(item.elapsedMs)}ms`,
        ),
    }),
    props.detailOpen && selected !== undefined
      ? (() => {
          const error = selected.error ?? null;
          const result = selected.result ?? null;
          const finished = selected.finishedAt ?? null;
          return React.createElement(
            Box,
            { flexDirection: 'column' },
            React.createElement(Text, null, `${selected.operationId} · ${selected.kind} · ${selected.state}`),
            React.createElement(Text, null, `stage: ${selected.stage ?? 'none'} · ${String(selected.elapsedMs)}ms`),
            React.createElement(
              Text,
              null,
              `started: ${selected.acceptedAt === '' ? 'unknown' : selected.acceptedAt} · ended: ${finished ?? 'running'}`,
            ),
            error !== null
              ? React.createElement(StatusHint, {
                  tone: 'danger',
                  children: `failed: ${error.code}: ${error.message}`,
                })
              : result === null
                ? React.createElement(StatusHint, { tone: 'muted', children: 'no result recorded yet' })
                : React.createElement(Text, semanticStyle('muted'), `result: ${result}`),
            React.createElement(Text, semanticStyle('muted'), 'closing this view never cancels the task'),
          );
        })()
      : null,
  );
}

export function ActionBar(props: {
  readonly actions: readonly LegacyActionView[];
  readonly width?: number;
}): React.ReactElement {
  const parts = props.actions.map(
    (action) =>
      `${action.shortcut === null ? '' : `[${action.shortcut}]`}${action.label}${
        action.enabled ? '' : ` (${action.disabledReason ?? 'disabled'})`
      }`,
  );
  // One line: a wrapping action bar would consume body rows.
  const line = props.width === undefined
    ? parts.join('  ')
    : truncateDisplay(parts.join('  '), props.width);
  return React.createElement(
    Box,
    { flexDirection: 'row', gap: 2 },
    React.createElement(Text, semanticStyle('normal'), line),
  );
}

export function HelpOverlay(props: {
  readonly actions: readonly LegacyActionView[];
  readonly selected?: number;
  readonly height?: number;
}): React.ReactElement {
  const selected = props.selected ?? 0;
  return React.createElement(
    Card,
    { title: 'Help', focused: true },
    bounded(props.actions, selected, props.height ?? 12, (action, _index, focused) =>
      React.createElement(
        Text,
        semanticStyle(focused ? 'accent' : 'normal'),
        `${focusMarker(focused)} ${action.shortcut ?? '—'}  ${action.label}${
          action.enabled ? '' : ` — ${action.disabledReason ?? 'disabled'}`
        }`,
      ),
    ),
    React.createElement(
      Text,
      semanticStyle('muted'),
      `j/k scroll · ${String(props.actions.length)} actions · Esc closes`,
    ),
  );
}

export function CommandPalette(props: {
  readonly query: string;
  readonly matches: readonly LegacyActionView[];
  readonly selected?: number;
  readonly height?: number;
}): React.ReactElement {
  const selected = props.selected ?? 0;
  return React.createElement(
    Card,
    { title: 'Command search', focused: true },
    React.createElement(Text, null, truncateDisplay(`> ${props.query}`, 72)),
    bounded(props.matches, selected, props.height ?? 10, (action, _index, focused) =>
      React.createElement(
        Text,
        semanticStyle(focused ? 'accent' : 'normal'),
        truncateDisplay(
          `${focusMarker(focused)} ${action.enabled ? ' ' : '!'} ${action.label}${
            action.enabled ? '' : ` (${action.disabledReason ?? 'disabled'})`
          }`,
          72,
        ),
      ),
    ),
    React.createElement(Text, semanticStyle('muted'), 'Enter runs the highlighted action; Esc closes'),
  );
}


export interface TuiDoctorCheck {
  readonly id: string;
  readonly status: string;
  readonly summary: string;
}

export function InfoPage(props: {
  readonly title: string;
  readonly lines: readonly string[];
  readonly selected?: number;
  readonly height?: number;
}): React.ReactElement {
  const selected = props.selected ?? 0;
  return React.createElement(
    Card,
    { title: props.title, focused: true },
    bounded(props.lines, selected, props.height ?? 12, (line, _index, focused) =>
      React.createElement(
        Text,
        semanticStyle(focused ? 'accent' : 'normal'),
        truncateDisplay(`${focusMarker(focused)} ${line}`, 72),
      ),
    ),
  );
}

export function DoctorPage(props: {
  readonly checks: readonly TuiDoctorCheck[];
  readonly problem: string | null;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: 'System', focused: true },
    props.problem === null
      ? null
      : React.createElement(StatusHint, { tone: 'danger', children: props.problem }),
    props.checks.length === 0
      ? React.createElement(StatusHint, { tone: 'muted', children: 'doctor has not reported yet' })
      : list<TuiDoctorCheck>({
          items: props.checks,
          selected: 0,
          height: 10,
          render: (check) =>
            React.createElement(
              Text,
              semanticStyle(
                check.status === 'ok'
                  ? 'normal'
                  : check.status === 'warn'
                    ? 'warning'
                    : check.status === 'error'
                      ? 'danger'
                      : 'muted',
              ),
              `${truncateDisplay(check.id, 16).padEnd(16)} ${check.status}  ${check.summary}`,
            ),
        }),
  );
}


export function InputPage(props: {
  readonly title: string;
  readonly prompt: string;
  readonly value: string;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: props.title, focused: true },
    React.createElement(Text, null, props.prompt),
    React.createElement(Text, semanticStyle('accent'), `> ${props.value}█`),
    React.createElement(Text, semanticStyle('muted'), 'Enter confirms; Esc cancels'),
  );
}

export function ConnectionsPage(props: {
  readonly rows: readonly ConnectionRow[];
  readonly selected: number;
  readonly offline: boolean;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: 'Connections', focused: true },
    props.offline
      ? React.createElement(StatusHint, { tone: 'danger', children: 'daemon offline · showing last snapshot' })
      : null,
    props.rows.length === 0
      ? React.createElement(StatusHint, { tone: 'muted', children: 'no active connections' })
      : list<ConnectionRow>({
          items: props.rows,
          selected: props.selected,
          height: 10,
          render: (row, _index, focused) => {
            const target =
              row.destination === '' || row.destination === row.host
                ? row.host
                : `${row.host} → ${row.destination}`;
            return React.createElement(
              Text,
              semanticStyle(focused ? 'accent' : 'normal'),
              `${focusMarker(focused)} ${truncateDisplay(target, 44).padEnd(44)} ${truncateDisplay(row.rule, 14).padEnd(14)} ${row.chains.join(' ← ')}`,
            );
          },
        }),
  );
}


export function LogsPage(props: {
  readonly rows: readonly LogRow[];
  readonly selected: number;
  readonly filter: string;
  readonly offline: boolean;
  readonly problem?: string | null;
}): React.ReactElement {
  return React.createElement(
    Card,
    { title: `Logs${props.filter === '' ? '' : ` · filter: ${props.filter}`}`, focused: true },
    props.offline
      ? React.createElement(StatusHint, { tone: 'danger', children: 'daemon offline · showing last snapshot' })
      : null,
    props.problem === undefined || props.problem === null
      ? null
      : React.createElement(StatusHint, {
          tone: 'warning',
          children: `log stream: ${props.problem} · showing last snapshot`,
        }),
    props.rows.length === 0
      ? React.createElement(StatusHint, { tone: 'muted', children: 'no log lines buffered yet' })
      : list<LogRow>({
          items: props.rows,
          selected: props.selected,
          height: 10,
          render: (row, _index, focused) =>
            React.createElement(
              Text,
              semanticStyle(focused ? 'accent' : 'normal'),
              `${focusMarker(focused)} ${truncateDisplay(row.time, 20)} ${truncateDisplay(row.type, 8)} ${truncateDisplay(row.payload, 70)}`,
            ),
        }),
  );
}
