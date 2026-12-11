/**
 * The daily logs page (`optimize-tui-daily-experience`, task 4.4).
 *
 * The viewport is the product here. While following, the window sits on the
 * newest line and the page re-reads the buffer every five seconds; moving up
 * pauses the follow *and keeps the lines that were on screen* — a log that
 * jumps when new lines arrive is worse than one that lags. Resuming returns to
 * the tail. `c` clears the local view only; the daemon keeps its history.
 */

import * as React from 'react';
import { Box, Text } from 'ink';
import { useTokens, tokenStyle, type TokenName } from '../tokens.js';
import type { FrameLayout } from '../../layout.js';
import { DailyScreen, type DailyPageBase } from './frame.js';
import { DailyCard, HintRow, Plain, WindowHint } from './primitives.js';
import { ABSENT, L, clock } from './labels.js';
import { displayWidth, ellipsizeDisplay, truncateDisplay } from '../../ui.js';

const h = React.createElement;

export interface DailyLogRow {
  readonly time: string;
  readonly type: string;
  readonly payload: string;
}

export interface DailyLogsModel {
  readonly rows: readonly DailyLogRow[];
  readonly filter: string;
  readonly paused: boolean;
  readonly following: boolean;
  /** Lines buffered right now vs. the daemon's retained count. */
  readonly total: number;
  /** Lines scrolled back from the tail while paused. */
  readonly offset: number;
  readonly loadedAt: string | null;
  readonly readError: string | null;
  readonly streamError: string | null;
  /** The operator cleared the local view; the daemon history is untouched. */
  readonly viewCleared: boolean;
}

export interface DailyLogsProps extends DailyPageBase {
  readonly model: DailyLogsModel;
}

const LEVELS: Readonly<Record<string, { text: string; tone: TokenName }>> = {
  error: { text: L.error, tone: 'danger' },
  warning: { text: '警告', tone: 'warning' },
  info: { text: '信息', tone: 'muted' },
  debug: { text: '调试', tone: 'disabled' },
};

function levelOf(type: string): { text: string; tone: TokenName } {
  return LEVELS[type.toLowerCase()] ?? { text: type === '' ? ABSENT.notReported : type, tone: 'text' };
}

interface LogColumns {
  readonly time: number;
  readonly level: number;
  readonly payload: number;
}

function columnsFor(width: number): LogColumns {
  const time = 9;
  const level = 5;
  return { time, level, payload: Math.max(8, width - time - level - 2) };
}

function padCell(text: string, width: number): string {
  if (displayWidth(text) > width) return truncateDisplay(text, width);
  return text + ' '.repeat(width - displayWidth(text));
}

/**
 * The window of rows on screen, from the tail backwards.
 *
 * `offset` counts lines scrolled back from the newest line, so offset 0 is the
 * tail and a paused page keeps asking for the same window until it is moved.
 */
export function logWindow(
  rows: readonly DailyLogRow[],
  offset: number,
  height: number,
): { readonly rows: readonly DailyLogRow[]; readonly above: number; readonly below: number } {
  const size = Math.max(1, Math.floor(height));
  if (rows.length === 0) return { rows: [], above: 0, below: 0 };
  // An offset past the oldest line clamps to the start instead of blanking.
  const back = Math.min(Math.max(0, offset), rows.length - 1);
  const end = Math.max(1, rows.length - back);
  const start = Math.max(0, end - size);
  return {
    rows: rows.slice(start, end),
    above: start,
    below: Math.max(0, rows.length - end),
  };
}

function rowsSection(
  model: DailyLogsModel,
  columns: LogColumns,
  width: number,
  height: number,
): React.ReactElement {
  const tokens = useTokens();
  const window = logWindow(model.rows, model.offset, Math.max(1, height - 3));
  const hint =
    model.rows.length === 0
      ? model.viewCleared
        ? '本地视图已清空，后台历史保留（r 重新读取）'
        : model.filter === ''
          ? '暂无日志'
          : `没有匹配「${model.filter}」的日志`
      : null;
  return h(
    DailyCard,
    { title: `${L.pages.logs} · ${String(model.rows.length)} 行`, width, height },
    h(
      Plain,
      {
        width,
        tone: 'muted',
        text: `${padCell(L.time, columns.time)} ${padCell(L.level, columns.level)} ${padCell(
          L.content,
          columns.payload,
        )}`,
      },
    ),
    ...(hint === null
      ? window.rows.map((row, index) => {
          const level = levelOf(row.type);
          return h(
            Box,
            {
              key: `${String(index)}:${row.time}:${row.type}`,
              flexDirection: 'row',
              flexShrink: 0,
              overflow: 'hidden',
              width,
            },
            h(
              Text,
              { wrap: 'truncate', ...tokenStyle(tokens, 'muted') },
              `${padCell(clock(row.time), columns.time)} `,
            ),
            h(
              Text,
              { wrap: 'truncate', ...tokenStyle(tokens, level.tone) },
              `${padCell(level.text, columns.level)} `,
            ),
            h(
              Text,
              { wrap: 'truncate', ...tokenStyle(tokens, level.tone === 'text' ? 'text' : level.tone) },
              ellipsizeDisplay(row.payload, columns.payload),
            ),
          );
        })
      : [h(Plain, { key: 'hint', width, tone: 'muted', text: hint })]),
    ...(window.above > 0 || window.below > 0
      ? [
          h(WindowHint, {
            key: 'window',
            width,
            above: window.above,
            below: window.below,
            total: model.rows.length,
          }),
        ]
      : []),
  );
}

function statusLine(model: DailyLogsModel, width: number): React.ReactElement {
  const state = model.paused ? { text: L.pausedLogs, tone: 'warning' as const } : { text: L.following, tone: 'success' as const };
  const parts = [
    state.text,
    `${String(model.rows.length)}/${String(model.total)} 行`,
    model.filter === '' ? '过滤 无' : `过滤 ${model.filter}`,
    model.loadedAt === null ? ABSENT.never : `读取 ${clock(model.loadedAt)}`,
  ];
  return h(Plain, {
    width,
    tone: model.readError === null ? state.tone : 'warning',
    text: parts.join(` ${'·'} `),
  });
}

export function DailyLogsScreen(props: DailyLogsProps): React.ReactElement {
  const { layout, model } = props;
  const body = layout.regions.content;
  const columns = columnsFor(layout.contentColumns);
  const streamError = model.streamError;
  const banner =
    props.banner ??
    (streamError === null
      ? null
      : { tone: 'danger' as const, text: `日志流不可用：${streamError}` });

  const titleHint =
    model.readError !== null
      ? `${L.stale} · ${model.readError}`
      : model.paused
        ? '已暂停'
        : model.following
          ? '跟随中 · 每 5 秒'
          : ABSENT.unknown;

  return h(
    DailyScreen,
    {
      layout,
      navigation: props.navigation,
      activePage: props.activePage,
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      brandItems: [
        { label: L.mode, value: model.paused ? L.pausedLogs : L.following, tone: model.paused ? 'warning' : 'success' },
        { label: '行数', value: `${String(model.rows.length)}/${String(model.total)}` },
      ],
      title: L.pages.logs,
      titleHint,
      titleHintTone: model.readError !== null ? 'warning' : model.paused ? 'warning' : 'muted',
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      ...(props.more === undefined ? {} : { more: props.more }),
      ...(banner === null ? {} : { banner }),
      ...(props.feedback === undefined ? {} : { feedback: props.feedback }),
    },
    h(Box, { key: 'stack', flexDirection: 'column' }, rowsSection(model, columns, layout.contentColumns, Math.max(4, body - 2))),
    statusLine(model, layout.contentColumns),
    h(HintRow, {
      key: 'hints',
      width: layout.contentColumns,
      hints: model.paused ? ['j/k 滚动', '空格 恢复跟随', '/ 过滤', 'c 清空本地视图'] : ['空格 暂停', '/ 过滤', 'c 清空本地视图'],
    }),
  );
}
