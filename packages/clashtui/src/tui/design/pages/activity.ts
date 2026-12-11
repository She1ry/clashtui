/**
 * Activity page (task 6.3).
 *
 * Durable operations with a state filter, a bounded detail view, explicit copy
 * and a Cancel action that exists only while the operation is cancellable.
 * Closing the detail never cancels; a terminal state is never overwritten by an
 * ordinary success notice.
 */

import * as React from 'react';
import { Box } from 'ink';

import { splitColumns, type FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import { EmptyState, Line, SectionCard, Table, type NavigationItem } from '../primitives.js';
import type { ActionItem } from '../controls.js';
import { Chrome } from './chrome.js';
import { shortTime, type ScreenBanner } from './shared.js';

const h = React.createElement;

export interface OperationRowView {
  readonly operationId: string;
  readonly kind: string;
  readonly state: string;
  readonly stage: string | null;
  readonly acceptedAt: string;
  readonly updatedAt: string;
  readonly elapsedMs: number;
  readonly error: { readonly code: string; readonly message: string } | null;
  readonly result: string | null;
  readonly finishedAt: string | null;
}

export type ActivityFilter = 'all' | 'active' | 'failed' | 'succeeded';

export interface ActivityModel {
  readonly operations: readonly OperationRowView[];
  readonly filter: ActivityFilter;
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  /** A running operation re-linked after reconnect. */
  readonly linkedId: string | null;
  readonly stale: boolean;
  readonly error: string | null;
  readonly loadedAt: string | null;
  readonly offset: number;
}

export interface ActivityProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: ActivityModel;
  readonly navigation: readonly NavigationItem[];
  readonly focusedNavId: string | null;
  readonly banner?: ScreenBanner | null;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly feedback?: {
    readonly tone: 'success' | 'warning' | 'danger' | 'muted';
    readonly text: string;
  } | null;
}

export function isCancellable(row: OperationRowView): boolean {
  return row.state === 'queued' || row.state === 'running';
}

export function matchesFilter(row: OperationRowView, filter: ActivityFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') return isCancellable(row);
  if (filter === 'failed') return row.state === 'failed';
  return row.state === 'succeeded';
}

function stateTone(state: string): 'success' | 'danger' | 'warning' | 'muted' {
  if (state === 'succeeded') return 'success';
  if (state === 'failed') return 'danger';
  if (state === 'running' || state === 'queued') return 'warning';
  return 'muted';
}

const COLUMNS = [
  { header: 'time', width: 11 },
  { header: 'kind', width: 18 },
  { header: 'state', width: 10 },
  { header: 'elapsed', width: 8, align: 'right' as const },
  { header: 'operation', width: 14 },
];

function elapsed(ms: number): string {
  if (ms < 1000) return `${String(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function detailLines(row: OperationRowView): readonly string[] {
  return [
    `state: ${row.state}`,
    `stage: ${row.stage ?? 'none'}`,
    `accepted: ${row.acceptedAt}`,
    `finished: ${row.finishedAt ?? 'running'}`,
    ...(row.error === null ? [] : [`error: ${row.error.code}: ${row.error.message}`]),
    ...(row.result === null ? [] : [`result: ${row.result}`]),
  ];
}

export function ActivityScreen(props: ActivityProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const content = layout.regions.content;
  const rows = model.operations.filter((row) => matchesFilter(row, model.filter));
  const selected = rows.find((row) => row.operationId === model.selectedId) ?? rows[0] ?? null;
  const detailOpen = model.detailOpen && selected !== null;
  const split = detailOpen ? splitColumns(layout) : null;
  const listWidth = split === null ? width : split.list;
  const detailWidth = split === null ? width : split.detail;

  const controls = [
    `filter: ${model.filter}`,
    `${String(rows.length)}/${String(model.operations.length)} operations`,
    model.linkedId === null ? null : `linked ${model.linkedId.slice(0, 12)}`,
    model.stale ? 'snapshot stale' : null,
    model.loadedAt === null || width < 70 ? null : `read ${shortTime(model.loadedAt)}`,
  ].filter((part): part is string => part !== null);
  const controlsText = controls.join(' · ');

  const list =
    rows.length === 0
      ? h(EmptyState, {
          title:
            model.operations.length === 0
              ? 'no operations yet'
              : `no ${model.filter === 'all' ? '' : `${model.filter} `}operation`,
          hint: 'profile, refresh and test actions land here',
          width: listWidth,
        })
      : h(Table<OperationRowView>, {
          width: listWidth,
          columns: COLUMNS,
          rows,
          rowKey: (row) => row.operationId,
          cells: (row) => [
            shortTime(row.acceptedAt),
            row.kind,
            row.state,
            elapsed(row.elapsedMs),
            `${row.operationId.slice(0, 12)}…`,
          ],
          focusedKey: selected?.operationId ?? null,
          activeKey: model.linkedId,
          // The state column carries the semantic role: a failed operation stays
          // red even while it is the focused row.
          cellTones: (row: OperationRowView) => [null, null, stateTone(row.state), null, null],
          height: Math.max(1, content - 3),
        });

  const detailLinesAll = selected === null ? [] : detailLines(selected);
  const detail =
    detailOpen && selected !== null
      ? h(
          SectionCard,
          {
            title: `${selected.kind} ${selected.operationId.slice(0, 10)}`,
            width: detailWidth,
            rows: Math.min(
              Math.max(3, content - 2),
              3 + Math.max(0, detailLinesAll.length - model.offset),
            ),
            focused: true,
            badge: h(
              Line,
              { key: 'state-badge', tone: stateTone(selected.state), width: 11 },
              isCancellable(selected) ? 'can cancel' : selected.state,
            ),
          },
          ...detailLinesAll
            .slice(model.offset)
            .map((line, index) =>
              h(
                Line,
                {
                  key: `${String(index)}-${line.slice(0, 12)}`,
                  tone: line.startsWith('error:') ? 'danger' : 'text',
                  width: Math.max(1, detailWidth - 4),
                },
                line,
              ),
            ),
        )
      : null;

  return h(
    Chrome,
    {
      layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: 'activity',
      focusedNavId: props.focusedNavId,
      banner: props.banner ?? null,
      status: [
        { label: 'daemon', value: model.error === null ? 'online' : 'offline' },
        { label: 'operations', value: String(model.operations.length) },
        { label: 'filter', value: model.filter },
      ],
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      feedback: props.feedback ?? null,
    },
    h(
      Box,
      { flexDirection: 'column', width, height: content, overflow: 'hidden' },
      h(Line, { tone: 'muted', width }, controlsText),
      model.error === null
        ? null
        : h(Line, { tone: 'danger', width }, `read failed: ${model.error}`),
      detailOpen && split !== null
        ? h(
            Box,
            { flexDirection: 'row', width, height: Math.max(1, content - 2), overflow: 'hidden' },
            h(Box, { flexDirection: 'column', width: listWidth, overflow: 'hidden' }, list),
            h(Box, { width: 1, flexShrink: 0 }, h(Line, { tone: 'border', width: 1 }, ' ')),
            h(Box, { flexDirection: 'column', width: detailWidth, overflow: 'hidden' }, detail),
          )
        : detailOpen
          ? h(
              Box,
              { key: 'stacked', flexDirection: 'column', width, height: Math.max(1, content - 2), overflow: 'hidden' },
              list,
              detail,
            )
          : list,
    ),
  );
}
