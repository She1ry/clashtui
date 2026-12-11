/**
 * The daily connections page (`optimize-tui-daily-experience`, 4.1–4.3).
 *
 * What a connection *is* decides the column order: the target, the rule that
 * matched, and the node that carries it. Cumulative traffic stays on the row so
 * a transfer can be spotted without opening anything; the full chain and the
 * per-direction bytes live in the detail, because a chain does not fit a
 * column and truncating it would hide the hop that matters.
 */

import * as React from 'react';
import { Box } from 'ink';

import type { FrameLayout } from '../../layout.js';
import { DailyCard, FieldRow, HintRow, Plain, WindowHint, boundedRows, cellPad } from './primitives.js';
import { displayWidth, truncateDisplay } from '../../ui.js';
import { DailyScreen, type DailyPageBase } from './frame.js';
import { ABSENT, L, bytes, clock } from './labels.js';

const h = React.createElement;

export interface DailyConnectionRow {
  readonly key: string;
  /** Domain or IP:port as reported; `null` when the daemon sent none. */
  readonly target: string | null;
  readonly rule: string | null;
  /** The last hop of the chain: the node that actually carries the traffic. */
  readonly proxy: string | null;
  /** Every hop, outermost first; empty when the daemon reported none. */
  readonly chain: readonly string[];
  readonly downloadBytes: number | null;
  readonly uploadBytes: number | null;
}

export interface DailyConnectionsModel {
  readonly rows: readonly DailyConnectionRow[];
  readonly total: number;
  readonly filter: string;
  readonly focusedKey: string | null;
  readonly loadedAt: string | null;
  /** The rows are the last good snapshot and the newest read failed. */
  readonly stale: boolean;
  readonly error: string | null;
  readonly loading: boolean;
  readonly detailOpen: boolean;
  readonly readError: string | null;
}

export interface DailyConnectionsProps extends DailyPageBase {
  readonly model: DailyConnectionsModel;
}

function totalBytes(row: DailyConnectionRow): number | null {
  if (row.downloadBytes === null && row.uploadBytes === null) return null;
  return (row.downloadBytes ?? 0) + (row.uploadBytes ?? 0);
}

interface Columns {
  readonly marker: number;
  readonly target: number;
  readonly rule: number;
  readonly proxy: number;
  readonly traffic: number;
}

/** Column budgets derived from the real width, so no cell is silently clipped. */
function columnsFor(width: number): Columns {
  const marker = 2;
  const traffic = 9;
  const proxy = Math.max(8, Math.min(14, Math.floor(width * 0.22)));
  const rule = Math.max(6, Math.min(12, Math.floor(width * 0.18)));
  const target = Math.max(10, width - marker - traffic - proxy - rule - 3);
  return { marker, target, rule, proxy, traffic };
}

function headRow(columns: Columns, width: number): React.ReactElement {
  return h(Plain, {
    tone: 'muted',
    width,
    text: `${' '.repeat(columns.marker)}${cellPad(L.target, columns.target)} ${cellPad(
      L.rule,
      columns.rule,
    )} ${cellPad(L.node, columns.proxy)} ${cellPad(L.cumulative, columns.traffic)}`,
  });
}

function ConnectionRow(props: {
  readonly row: DailyConnectionRow;
  readonly focused: boolean;
  readonly columns: Columns;
  readonly width: number;
}): React.ReactElement {
  const { row, focused, columns } = props;
  const traffic = totalBytes(row);
  const line = `${focused ? '>' : ' '} ${cellPad(row.target ?? ABSENT.notReported, columns.target)} ${cellPad(
    row.rule ?? ABSENT.notReported,
    columns.rule,
  )} ${cellPad(row.proxy ?? ABSENT.notReported, columns.proxy)} ${cellPad(
    traffic === null ? ABSENT.notReported : bytes(traffic),
    columns.traffic,
  )}`;
  return h(Plain, { tone: focused ? 'focus' : 'text', width: props.width, text: line });
}

/** Wrap a chain into the narrowest list of lines that fits `width`. */
export function chainLines(chain: readonly string[], width: number): string[] {
  if (chain.length === 0) return [ABSENT.notReported];
  const lines: string[] = [];
  let current = '';
  for (const hop of chain) {
    const next = current === '' ? hop : `${current} → ${hop}`;
    if ([...next].length <= width) {
      current = next;
      continue;
    }
    if (current !== '') lines.push(current);
    current = hop;
  }
  if (current !== '') lines.push(current);
  return lines;
}

function detailLines(
  row: DailyConnectionRow,
  width: number,
): { label: string; value: string; tone: 'text' | 'muted' | 'download' | 'upload' }[] {
  const lines: { label: string; value: string; tone: 'text' | 'muted' | 'download' | 'upload' }[] = [
    { label: L.target, value: row.target ?? ABSENT.notReported, tone: row.target === null ? 'muted' : 'text' },
    { label: L.rule, value: row.rule ?? ABSENT.notReported, tone: row.rule === null ? 'muted' : 'text' },
  ];
  chainLines(row.chain, Math.max(8, width - 9)).forEach((line, index) => {
    lines.push({
      label: index === 0 ? L.chain : '',
      value: line,
      tone: row.chain.length === 0 ? 'muted' : 'text',
    });
  });
  lines.push(
    {
      label: L.downTotal,
      value: row.downloadBytes === null ? ABSENT.notReported : bytes(row.downloadBytes),
      tone: row.downloadBytes === null ? 'muted' : 'download',
    },
    {
      label: L.upTotal,
      value: row.uploadBytes === null ? ABSENT.notReported : bytes(row.uploadBytes),
      tone: row.uploadBytes === null ? 'muted' : 'upload',
    },
    { label: L.id, value: row.key, tone: 'muted' },
  );
  return lines;
}

function listSection(
  model: DailyConnectionsModel,
  columns: Columns,
  width: number,
  height: number,
): React.ReactElement {
  const focusedIndex = Math.max(
    0,
    model.rows.findIndex((row) => row.key === model.focusedKey),
  );
  const windowed = boundedRows(
    model.rows,
    model.rows[focusedIndex]?.key ?? null,
    (row) => row.key,
    Math.max(1, height - 2),
  );
  const visible = windowed.items;
  const start = windowed.above;
  const end = model.rows.length - windowed.below;
  const hint =
    model.loading && model.rows.length === 0
      ? L.loading
      : model.rows.length === 0
        ? model.filter === ''
          ? L.noConnections
          : `没有匹配「${model.filter}」的连接`
        : null;
  return h(
    DailyCard,
    {
      title: `${L.connectionsList} · ${String(model.rows.length)} 条`,
      width,
      height,
    },
    hint === null
      ? headRow(columns, width)
      : h(Plain, { tone: 'muted', width, text: hint }),
    ...(hint === null
      ? visible.map((row) =>
          h(ConnectionRow, {
            key: row.key,
            row,
            focused: row.key === model.focusedKey,
            columns,
            width,
          }),
        )
      : []),
    ...(start > 0 || end < model.rows.length
      ? [
          h(WindowHint, {
            key: 'window',
            width,
            above: start,
            below: model.rows.length - end,
            total: model.rows.length,
          }),
        ]
      : []),
  );
}

function detailSection(
  model: DailyConnectionsModel,
  width: number,
  height: number,
): React.ReactElement {
  const row = model.rows.find((entry) => entry.key === model.focusedKey) ?? model.rows[0] ?? null;
  if (row === null) {
    return h(
      DailyCard,
      { title: L.connectionDetail, width, height },
      h(Plain, { tone: 'muted', width, text: L.noSelection }),
    );
  }
  return h(
    DailyCard,
    { title: L.connectionDetail, width, height },
    ...detailLines(row, width).map((line, index) =>
      h(FieldRow, {
        key: `${line.label}:${String(index)}`,
        width,
        label: line.label,
        value: line.value,
        tone: line.tone,
      }),
    ),
  );
}

function pageBrandItems(model: DailyConnectionsModel): {
  label: string;
  value: string;
  tone?: 'text' | 'muted' | 'warning' | 'danger';
}[] {
  return [
    {
      label: L.totalConnections,
      value: `${String(model.total)} 条`,
    },
    {
      label: L.lastRefresh,
      value: model.loadedAt === null ? ABSENT.never : clock(model.loadedAt),
      tone: model.stale ? 'warning' : 'text',
    },
  ];
}

export function DailyConnectionsScreen(props: DailyConnectionsProps): React.ReactElement {
  const { layout, model } = props;
  const body = layout.regions.content;
  const wide = layout.mode === 'wide';
  const showDetail = wide || model.detailOpen;
  const left = wide ? leftWidth(layout) : layout.contentColumns;
  const right = wide ? layout.contentColumns - left : layout.contentColumns;
  const columns = columnsFor(left);

  // The hint row under the cards belongs to the page, so the cards share
  // `body - 1`; one row more and the last card row is clipped.
  const cardRows = Math.max(4, body - 1);
  // Narrow has one pane at a time: the detail is the whole page, not a squeezed
  // half, so its last rows (chain, counters, id) are reachable.
  const narrowDetail = layout.mode === 'narrow' && model.detailOpen;
  const listHeight = wide || !showDetail ? cardRows : Math.max(5, Math.floor(cardRows * 0.55));
  const detailHeight = wide || narrowDetail ? cardRows : Math.max(4, cardRows - listHeight - 1);

  const list = narrowDetail ? null : listSection(model, columns, left, listHeight);
  const detail = showDetail ? detailSection(model, right, detailHeight) : null;

  const titleHint =
    model.error !== null && model.rows.length > 0
      ? `${L.stale} · ${model.error}`
      : model.error !== null
        ? model.error
        : model.filter === ''
          ? `${String(model.rows.length)} 条`
          : `过滤「${model.filter}」· ${String(model.rows.length)} 条`;

  return h(
    DailyScreen,
    {
      layout,
      navigation: props.navigation,
      activePage: props.activePage,
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      brandItems: pageBrandItems(model),
      title: L.pages.connections,
      titleHint,
      titleHintTone:
        model.error !== null ? 'danger' : model.stale ? 'warning' : 'muted',
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      ...(props.more === undefined ? {} : { more: props.more }),
      ...(props.banner === undefined ? {} : { banner: props.banner }),
      ...(props.feedback === undefined ? {} : { feedback: props.feedback }),
    },
    wide
      ? h(
          Box,
          { key: 'columns', flexDirection: 'row', width: layout.contentColumns },
          h(Box, { key: 'left', flexDirection: 'column', width: left }, list),
          h(Box, { key: 'right', flexDirection: 'column', width: right }, detail),
        )
      : h(
          Box,
          { key: 'stack', flexDirection: 'column' },
          ...(list === null ? [] : [list]),
          ...(detail === null ? [] : [detail]),
        ),
    h(HintRow, {
      key: 'hints',
      width: layout.contentColumns,
      hints:
        layout.mode === 'narrow' && showDetail
          ? ['Esc 返回列表']
          : ['j/k 移动', 'Enter 详情', 'x 关闭', 'X 全部关闭'],
    }),
  );
}

function leftWidth(layout: FrameLayout): number {
  // The detail needs room for a chain hop and a byte count; the list keeps the
  // target readable.
  return Math.max(40, Math.min(layout.contentColumns - 32, Math.floor(layout.contentColumns * 0.58)));
}
