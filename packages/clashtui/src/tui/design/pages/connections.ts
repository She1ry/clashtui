/**
 * Connections page (task 6.1).
 *
 * A responsive table with a detail pane. The list keeps the object focus across
 * refreshes and sorts because the focus is a connection id, not a row index.
 * Closing one connection is immediate; closing everything always confirms with
 * Cancel focused. A failed refresh keeps the last snapshot and says so.
 */

import * as React from 'react';
import { Box } from 'ink';

import { splitColumns, type FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import { EmptyState, Line, SectionCard, Table, type NavigationItem } from '../primitives.js';
import type { ActionItem } from '../controls.js';
import { Chrome } from './chrome.js';
import {
  formatBytes,
  formatBytesForWidth,
  shortTime,
  type ScreenBanner,
} from './shared.js';

const h = React.createElement;

export interface ConnectionRowView {
  readonly key: string;
  readonly host: string;
  readonly destination: string;
  readonly rule: string;
  readonly chains: readonly string[];
  readonly download: number;
  readonly upload: number;
}

export interface ConnectionDetail {
  readonly key: string;
  readonly host: string;
  readonly destination: string;
  readonly rule: string;
  readonly chains: readonly string[];
  readonly download: number;
  readonly upload: number;
}

export interface ConnectionsModel {
  readonly rows: readonly ConnectionRowView[];
  readonly total: number;
  readonly selectedKey: string | null;
  readonly filter: string;
  readonly loadedAt: string | null;
  /** Rows are the last good snapshot; the newest read failed. */
  readonly stale: boolean;
  readonly error: string | null;
  readonly detail: ConnectionDetail | null;
  readonly detailOpen: boolean;
  /** Whether the last refresh is still in flight (loading state). */
  readonly loading: boolean;
}

export interface ConnectionsProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: ConnectionsModel;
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

const COLUMNS = [
  { header: 'host', width: 26 },
  { header: 'destination', width: 17 },
  { header: 'rule', width: 13 },
  { header: 'down', width: 8, minWidth: 5, align: 'right' as const },
  { header: 'up', width: 8, minWidth: 5, align: 'right' as const },
];

function detailFields(detail: ConnectionDetail): readonly { label: string; value: string }[] {
  return [
    { label: 'host', value: detail.host === '' ? 'unknown' : detail.host },
    { label: 'destination', value: detail.destination === '' ? 'unknown' : detail.destination },
    { label: 'rule', value: detail.rule === '' ? 'unknown' : detail.rule },
    { label: 'chains', value: detail.chains.join(' → ') },
    { label: 'download', value: formatBytes(detail.download) },
    { label: 'upload', value: formatBytes(detail.upload) },
  ];
}

export function ConnectionsScreen(props: ConnectionsProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const content = layout.regions.content;
  const wide = layout.mode === 'wide';
  const detailPanel = model.detailOpen && model.detail !== null;
  const split = detailPanel ? splitColumns(layout) : null;
  const tableWidth = split === null ? width : split.list;
  const detailWidth = split === null ? width : split.detail;

  const controls = [
    `filter: ${model.filter === '' ? 'none' : model.filter}`,
    `${String(model.rows.length)}/${String(model.total)} connections`,
    model.stale ? 'snapshot stale' : null,
    model.loading ? 'refreshing' : null,
    model.loadedAt === null || width < 70 ? null : `read ${shortTime(model.loadedAt)}`,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');

  const body =
    model.rows.length === 0
      ? model.loading
        ? h(EmptyState, {
            title: 'loading connections',
            hint: 'the first read has not answered yet',
            width: tableWidth,
          })
        : h(EmptyState, {
            title: model.filter === '' ? 'no active connections' : `no connection matches "${model.filter}"`,
            hint: 'open the filter with / to change it',
            width: tableWidth,
          })
      : h(Table<ConnectionRowView>, {
          width: tableWidth,
          columns: COLUMNS,
          rows: model.rows,
          rowKey: (row) => row.key,
          // mihomo reports cumulative bytes per connection, not a rate: a
          // per-second suffix made a long-lived 45 MB transfer read as
          // "360 Mbit/s". The unit has to survive a narrow column too.
          cellsForWidth: (row, widths) => [
            row.host === '' ? '(no host)' : row.host,
            row.destination === '' ? '-' : row.destination,
            row.rule === '' ? '-' : row.rule,
            formatBytesForWidth(row.download, widths[3] ?? 8),
            formatBytesForWidth(row.upload, widths[4] ?? 8),
          ],
          focusedKey: model.selectedKey,
          // Upload and download keep their own stable roles (the spec calls for
          // two distinct colors), independent of the focus colour.
          cellTones: () => [null, null, null, 'download', 'upload'] as const,
          height: Math.max(1, split !== null ? content - 3 : content - 4),
        });

  const detail = detailPanel
    ? h(
        SectionCard,
        {
          title: `Connection ${model.detail === null ? '' : model.detail.key.slice(0, 8)}`,
          width: detailWidth,
          rows: Math.min(
            Math.max(3, content - 3),
            detailFields(model.detail as ConnectionDetail).length + 3,
          ),
          focused: true,
        },
        ...detailFields(model.detail as ConnectionDetail).map((field) =>
          h(
            Line,
            { key: field.label, tone: 'text', width: Math.max(1, detailWidth - 4) },
            `${field.label}: ${field.value}`,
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
      activePage: 'connections',
      focusedNavId: props.focusedNavId,
      banner: props.banner ?? null,
      status: [
        { label: 'daemon', value: model.error === null ? 'online' : 'offline' },
        { label: 'connections', value: String(model.rows.length) },
        ...(model.stale ? [{ label: 'health', value: 'snapshot stale' }] : []),
      ],
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      feedback: props.feedback ?? null,
    },
    h(
      Box,
      { flexDirection: 'column', width, height: content, overflow: 'hidden' },
      h(Line, { tone: 'muted', width }, controls),
      model.error === null
        ? null
        : h(Line, { tone: 'danger', width }, `read failed: ${model.error}`),
      detailPanel && split !== null
        ? h(
            Box,
            { flexDirection: 'row', width, height: Math.max(1, content - 2), overflow: 'hidden' },
            h(Box, { flexDirection: 'column', width: tableWidth, overflow: 'hidden' }, body),
            h(Box, { width: 1, flexShrink: 0 }, h(Line, { tone: 'border', width: 1 }, ' ')),
            h(Box, { flexDirection: 'column', width: detailWidth, overflow: 'hidden' }, detail),
          )
        : detailPanel
          ? h(
              Box,
              { key: 'stacked', flexDirection: 'column', width, height: Math.max(1, content - 2), overflow: 'hidden' },
              body,
              detail,
            )
          : body,
    ),
  );
}
