/**
 * The daily activity page (`optimize-tui-daily-experience`, task 4.5).
 *
 * Newest first, every retained state visible, and the two states an operator
 * actually waits on — running and failed — carry a word and a colour rather
 * than only an icon. The list is one bounded page of the daemon's history; the
 * pager says so and can walk further back instead of calling the first page
 * "everything".
 */

import * as React from 'react';
import { Box } from 'ink';

import type { FrameLayout } from '../../layout.js';
import { DailyScreen, type DailyPageBase } from './frame.js';
import { DailyCard, FieldRow, HintRow, Plain, boundedRows, cellPad } from './primitives.js';
import { ABSENT, L, clock, durationText } from './labels.js';
import { displayWidth, truncateDisplay } from '../../ui.js';

const h = React.createElement;

export interface DailyOperationRow {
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

export interface DailyActivityModel {
  readonly rows: readonly DailyOperationRow[];
  /** Retained operations the daemon reported; `null` when it did not say. */
  readonly total: number | null;
  readonly filter: 'all' | 'active' | 'failed' | 'succeeded';
  readonly focusedId: string | null;
  readonly detailOpen: boolean;
  readonly loadedAt: string | null;
  readonly readError: string | null;
  readonly loading: boolean;
  readonly page: {
    /** 1-based page number within the history walk. */
    readonly index: number;
    readonly hasNext: boolean;
    readonly hasPrevious: boolean;
  };
}

export interface DailyActivityProps extends DailyPageBase {
  readonly model: DailyActivityModel;
}

const STATES: Readonly<Record<string, { text: string; tone: 'success' | 'warning' | 'danger' | 'muted' | 'text' }>> = {
  queued: { text: '排队中', tone: 'warning' },
  running: { text: '进行中', tone: 'warning' },
  succeeded: { text: '成功', tone: 'success' },
  failed: { text: '失败', tone: 'danger' },
  cancelled: { text: '已取消', tone: 'muted' },
};

function stateOf(state: string): { text: string; tone: 'success' | 'warning' | 'danger' | 'muted' | 'text' } {
  return STATES[state] ?? { text: state === '' ? ABSENT.unknown : state, tone: 'text' };
}

interface Columns {
  readonly marker: number;
  readonly kind: number;
  readonly started: number;
  readonly state: number;
  readonly elapsed: number;
}

function columnsFor(width: number): Columns {
  const marker = 2;
  const started = 9;
  const state = 6;
  const elapsed = 8;
  const kind = Math.max(10, width - marker - started - state - elapsed - 4);
  return { marker, kind, started, state, elapsed };
}

function headerRow(columns: Columns, width: number): React.ReactElement {
  return h(Plain, {
    width,
    tone: 'muted',
    text: `${' '.repeat(columns.marker)}${cellPad(L.kind, columns.kind)} ${cellPad(
      L.started,
      columns.started,
    )} ${cellPad(L.stateLabel, columns.state)} ${cellPad(L.elapsed, columns.elapsed)}`,
  });
}

function OperationRow(props: {
  readonly row: DailyOperationRow;
  readonly focused: boolean;
  readonly columns: Columns;
  readonly width: number;
}): React.ReactElement {
  const { row, focused, columns } = props;
  const state = stateOf(row.state);
  const marker = focused ? '> ' : '  ';
  const finished = row.finishedAt !== null;
  // A running operation has no duration yet: its elapsed time keeps growing, so
  // the column says "进行中" instead of pretending a final number.
  const elapsed = finished || row.state === 'failed' ? durationText(row.elapsedMs) : '—';
  return h(
    Plain,
    {
      width: props.width,
      tone: focused ? 'focus' : state.tone === 'text' ? 'text' : state.tone,
      text: `${marker}${cellPad(row.kind, columns.kind)} ${cellPad(
        clock(row.acceptedAt),
        columns.started,
      )} ${cellPad(state.text, columns.state)} ${cellPad(elapsed, columns.elapsed)}`,
    },
  );
}

function listSection(
  model: DailyActivityModel,
  columns: Columns,
  width: number,
  height: number,
): React.ReactElement {
  const focusedIndex = Math.max(
    0,
    model.rows.findIndex((row) => row.operationId === model.focusedId),
  );
  const windowed = boundedRows(
    model.rows,
    model.rows[focusedIndex]?.operationId ?? null,
    (row) => row.operationId,
    // The card's height counts its title row: header + rows + pager must fit.
    Math.max(1, height - 3),
  );
  const hint =
    model.rows.length === 0
      ? model.loading
        ? L.loading
        : model.filter === 'all'
          ? L.noOperations
          : `没有「${filterText(model.filter)}」的任务`
      : null;
  const pager = `第 ${String(model.page.index)} 页 · 共 ${
    model.total === null ? `${String(model.rows.length)}+` : String(model.total)
  } 条${model.page.hasNext ? ' · 还有更早历史（n）' : ''}`;
  return h(
    DailyCard,
    {
      title: `${L.pages.activity} · ${filterText(model.filter)}`,
      // The pager rides the title: a card's last row is the first thing a tight
      // budget clips, and "第 N 页 · 共 M 条" is a heading, not a row.
      suffix: pager,
      width,
      height,
    },
    hint === null ? headerRow(columns, width) : h(Plain, { width, tone: 'muted', text: hint }),
    ...(hint === null
      ? windowed.items.map((row) =>
          h(OperationRow, {
            key: row.operationId,
            row,
            focused: row.operationId === model.focusedId,
            columns,
            width,
          }),
        )
      : []),
  );
}

export function filterText(filter: DailyActivityModel['filter']): string {
  switch (filter) {
    case 'all':
      return '全部';
    case 'active':
      return '进行中';
    case 'failed':
      return '失败';
    case 'succeeded':
      return '成功';
  }
}

function detailSection(
  model: DailyActivityModel,
  width: number,
  height: number,
): React.ReactElement {
  const row = model.rows.find((entry) => entry.operationId === model.focusedId) ?? model.rows[0] ?? null;
  if (row === null) {
    return h(
      DailyCard,
      { title: L.operationDetail, width, height },
      h(Plain, { width, tone: 'muted', text: L.noSelection }),
    );
  }
  const state = stateOf(row.state);
  const valueWidth = Math.max(8, width - 8);
  const lines: { label: string; value: string; tone?: 'text' | 'muted' | 'danger' | 'success' | 'warning' }[] = [
    { label: L.kind, value: row.kind },
    { label: L.stateLabel, value: state.text, tone: state.tone === 'text' ? 'text' : state.tone },
    { label: L.started, value: clock(row.acceptedAt) },
    { label: L.updated, value: clock(row.updatedAt) },
    { label: L.elapsed, value: row.finishedAt === null && row.state !== 'failed' ? '—' : durationText(row.elapsedMs) },
    { label: L.stage, value: row.stage ?? ABSENT.notReported, tone: row.stage === null ? 'muted' : 'text' },
    {
      label: L.error,
      value: row.error === null ? L.none : row.error.message,
      tone: row.error === null ? 'muted' : 'danger',
    },
    ...(row.error === null
      ? []
      : [{ label: '错误码', value: row.error.code, tone: 'danger' as const }]),
    {
      label: L.result,
      value:
        row.result === null
          ? ABSENT.notReported
          : truncateDisplay(row.result.replace(/\s+/g, ' '), valueWidth * 3),
      tone: row.result === null ? 'muted' : 'muted',
    },
    { label: L.operationId, value: row.operationId, tone: 'muted' },
  ];
  return h(
    DailyCard,
    { title: L.operationDetail, width, height },
    ...lines.map((line) =>
      h(FieldRow, {
        key: line.label,
        width,
        label: line.label,
        value: line.value,
        tone: line.tone ?? 'text',
      }),
    ),
  );
}

export function DailyActivityScreen(props: DailyActivityProps): React.ReactElement {
  const { layout, model } = props;
  const body = layout.regions.content;
  const wide = layout.mode === 'wide';
  const showDetail = wide || model.detailOpen;
  const left = wide ? Math.max(48, Math.floor(layout.contentColumns * 0.6)) : layout.contentColumns;
  const right = wide ? layout.contentColumns - left : layout.contentColumns;
  const columns = columnsFor(left);
  // The hint row under the cards is part of the page, so the cards share
  // `body - 1`; a card taller than that loses its last line (the pager).
  const cardRows = Math.max(4, body - 1);
  // Narrow has one pane at a time: the detail owns the page so its failure and
  // result rows are reachable.
  const narrowDetail = layout.mode === 'narrow' && model.detailOpen;
  const listHeight = wide || !showDetail ? cardRows : Math.max(5, Math.floor(cardRows * 0.55));
  const detailHeight = wide || narrowDetail ? cardRows : Math.max(4, cardRows - listHeight - 1);
  const list = narrowDetail ? null : listSection(model, columns, left, listHeight);
  const detail = showDetail ? detailSection(model, right, detailHeight) : null;

  const titleHint =
    model.readError !== null
      ? `${L.stale} · ${model.readError}`
      : model.total === null
        ? `${String(model.rows.length)} 条`
        : `${String(model.rows.length)}/${String(model.total)} 条`;

  return h(
    DailyScreen,
    {
      layout,
      navigation: props.navigation,
      activePage: props.activePage,
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      brandItems: [
        { label: '页', value: String(model.page.index) },
        { label: '总数', value: model.total === null ? ABSENT.notReported : String(model.total) },
      ],
      title: L.pages.activity,
      titleHint,
      titleHintTone: model.readError !== null ? 'warning' : 'muted',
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
          : ['j/k 移动', 'Enter 详情', 'f 过滤', 'n/p 翻页'],
    }),
  );
}
