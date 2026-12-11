/**
 * Logs page (task 6.2).
 *
 * A bounded viewport over the manager's log snapshot. High-rate updates must
 * never steal the object focus or the scroll position: the view follows the
 * tail only while it is not paused, and a paused window is anchored by an
 * explicit offset. Browsing and filtering send no business request; clearing
 * only drops the local view.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import type { FrameLayout } from '../../layout.js';
import { tokenStyle, type TokenName, type TuiTokens } from '../tokens.js';
import { EmptyState, Line, type NavigationItem } from '../primitives.js';
import type { ActionItem } from '../controls.js';
import { Chrome } from './chrome.js';
import { shortTime, type ScreenBanner } from './shared.js';

const h = React.createElement;

export interface LogLineView {
  readonly time: string;
  readonly type: string;
  readonly payload: string;
}

export interface LogsModel {
  readonly rows: readonly LogLineView[];
  readonly filter: string;
  readonly paused: boolean;
  readonly following: boolean;
  /** The last read failed; rows above are the last good snapshot. */
  readonly stale: boolean;
  readonly error: string | null;
  readonly streamError: string | null;
  readonly loadedAt: string | null;
  /** Lines scrolled back from the tail while paused. */
  readonly offset: number;
  readonly total: number;
}

export interface LogsProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: LogsModel;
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

const MAX_PAYLOAD = 120;

const TIME_CELLS = 9;
const TYPE_CELLS = 7;
/** `HH:MM:SSZ` + space + 7-wide type + space. */
const PREFIX_CELLS = TIME_CELLS + 1 + TYPE_CELLS + 1;

/**
 * The level's own role. Only the type cell carries it: painting the whole line
 * made a red payload read as "this message failed" and turned a wall of
 * warnings into a wall of colour.
 */
function typeTone(type: string): TokenName {
  if (type === 'error') return 'danger';
  if (type === 'warning') return 'warning';
  if (type === 'debug') return 'muted';
  return 'text';
}

function lineText(row: LogLineView): string {
  const payload =
    row.payload.length <= MAX_PAYLOAD ? row.payload : `${row.payload.slice(0, MAX_PAYLOAD - 1)}…`;
  return `${shortTime(row.time)} ${row.type.padEnd(TYPE_CELLS).slice(0, TYPE_CELLS)} ${payload.replace(/\s+/g, ' ')}`;
}

/**
 * Split one line into its three cells, fitted to `width`. The payload keeps the
 * room the prefix leaves and ends in `…` when it is cut, so a truncated message
 * never looks complete.
 */
function lineCells(
  row: LogLineView,
  width: number,
): { readonly time: string; readonly type: string; readonly payload: string } {
  const time = shortTime(row.time).padEnd(TIME_CELLS).slice(0, TIME_CELLS);
  const type = row.type.padEnd(TYPE_CELLS).slice(0, TYPE_CELLS);
  const room = Math.max(0, width - PREFIX_CELLS);
  const payload = (row.payload.length <= MAX_PAYLOAD
    ? row.payload
    : `${row.payload.slice(0, MAX_PAYLOAD - 1)}…`
  ).replace(/\s+/g, ' ');
  const fitted =
    payload.length <= room
      ? payload
      : `${payload.slice(0, Math.max(0, room - 1))}${room === 0 ? '' : '…'}`;
  return { time: `${time} `, type: `${type} `, payload: fitted };
}

export function LogsScreen(props: LogsProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const content = layout.regions.content;
  const rowsHeight = Math.max(1, content - 3);
  const visible = model.rows.slice(
    0,
    Math.max(1, model.rows.length - (model.paused ? model.offset : 0)),
  );
  const window = visible.slice(Math.max(0, visible.length - rowsHeight));

  const controls = [
    model.filter === '' ? 'filter: none' : `filter: ${model.filter}`,
    `${String(model.rows.length)}/${String(model.total)} lines`,
    model.paused ? 'paused' : model.following ? 'following' : 'snapshot',
    model.offset === 0 ? null : `${String(model.offset)} back`,
    model.stale ? 'snapshot stale' : null,
    model.loadedAt === null ? null : `read ${shortTime(model.loadedAt)}`,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');

  return h(
    Chrome,
    {
      layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: 'logs',
      focusedNavId: props.focusedNavId,
      banner: props.banner ?? null,
      status: [
        { label: 'daemon', value: model.error === null ? 'online' : 'offline' },
        { label: 'logs', value: String(model.rows.length) },
        { label: 'mode', value: model.paused ? 'paused' : 'following' },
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
      model.streamError === null
        ? null
        : h(Line, { tone: 'warning', width }, `stream: ${model.streamError}`),
      model.rows.length === 0
        ? h(EmptyState, {
            title: model.filter === '' ? 'no log lines' : `no line matches "${model.filter}"`,
            hint: 'open the filter with / or clear it with c',
            width,
          })
        : h(
            Box,
            { flexDirection: 'column', width, height: rowsHeight, overflow: 'hidden' },
            ...window.map((row, index) => {
              const key = `${row.time}-${String(index)}`;
              // Too narrow to split: keep the single-tone line rather than lose text.
              if (width <= PREFIX_CELLS) {
                return h(Line, { key, tone: typeTone(row.type), width }, lineText(row));
              }
              const cells = lineCells(row, width);
              return h(
                Text,
                { key, wrap: 'truncate' },
                h(Text, { ...tokenStyle(props.tokens, 'muted') }, cells.time),
                h(Text, { ...tokenStyle(props.tokens, typeTone(row.type)) }, cells.type),
                h(Text, { ...tokenStyle(props.tokens, 'text') }, cells.payload),
              );
            }),
          ),
    ),
  );
}
