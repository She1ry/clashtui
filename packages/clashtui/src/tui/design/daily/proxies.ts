/**
 * Daily Proxies (`optimize-tui-daily-experience`, task 1.3).
 *
 * One node per row: focus marker, the node in effect, name, delay, test state
 * and when it was tested. The list is bounded around the focused node, so a
 * group with 50 nodes shows `↑ N` / `↓ N` instead of wrapping or dropping rows.
 *
 * Moving the cursor is navigation; only `Enter` on the row is a selection
 * request, and the component cannot send one — it receives rows and action
 * descriptors. Testing the group is equally explicit: the header reports the
 * last round it was given, it never starts one.
 */

import * as React from 'react';
import { Box } from 'ink';

import type { FrameLayout } from '../../layout.js';
import { DailyScreen, type DailyBanner, type DailyFeedback, type DailyPageBase } from './frame.js';
import {
  ABSENT,
  L,
  clock,
  groupKindText,
  nodeStatusText,
  nodeStatusTone,
} from './labels.js';
import {
  DailyCard,
  FieldRow,
  GroupRow,
  HintRow,
  NodeHeader,
  NodeRow,
  Plain,
  WindowHint,
  boundedRows,
} from './primitives.js';

const h = React.createElement;

export interface DailyProxyNode {
  readonly key: string;
  readonly name: string;
  readonly delayMs: number | null;
  readonly status: 'ok' | 'timeout' | 'error' | 'testing' | 'untested' | 'disabled';
  readonly checkedAt: string | null;
  readonly stale?: boolean;
}

export interface DailyProxiesModel {
  readonly group: {
    readonly name: string;
    readonly type: 'Selector' | 'URLTest' | 'Fallback' | 'Direct' | 'unknown';
    readonly currentKey: string | null;
    readonly currentName: string | null;
    readonly manual: boolean;
    readonly nodeCount: number;
  };
  readonly groups: readonly {
    readonly name: string;
    readonly kind: string;
    readonly count: number;
    readonly current: boolean;
    readonly focused: boolean;
  }[];
  readonly nodes: readonly DailyProxyNode[];
  readonly focusedNodeKey: string | null;
  readonly testedAt: string | null;
  readonly stale: boolean;
  /** Last read failure; rows stay on screen with this label. */
  readonly error: string | null;
  readonly round: {
    readonly state: 'idle' | 'testing' | 'done' | 'cancelled';
    readonly scope: string;
    readonly elapsedMs: number | null;
  } | null;
  readonly capability: { readonly canTest: boolean; readonly reason: string | null };
  readonly controls: { readonly filter: string; readonly sort: 'name' | 'delay' };
  readonly loading?: boolean;
}

export interface DailyProxiesProps extends DailyPageBase {
  readonly model: DailyProxiesModel;
}

export function proxiesBodyRows(layout: FrameLayout): number {
  return Math.max(1, layout.regions.content - 1);
}

function groupKind(type: DailyProxiesModel['group']['type']): string {
  return groupKindText(type);
}

function roundText(model: DailyProxiesModel): {
  readonly text: string;
  readonly tone: 'success' | 'warning' | 'danger' | 'muted';
} {
  const round = model.round;
  if (round === null || round.state === 'idle') return { text: '未测速', tone: 'muted' };
  if (round.state === 'testing') {
    const seconds = round.elapsedMs === null ? '' : ` ${(round.elapsedMs / 1000).toFixed(1)}s`;
    return { text: `${L.testing}${seconds}`, tone: 'warning' };
  }
  if (round.state === 'cancelled') return { text: L.cancelled, tone: 'muted' };
  return { text: `${L.success} ${clock(model.testedAt)}`, tone: 'success' };
}

function testStatusSection(model: DailyProxiesModel, width: number): React.ReactElement {
  const round = roundText(model);
  const capability = model.capability.canTest
    ? { text: '可以测速', tone: 'success' as const }
    : { text: model.capability.reason ?? '不可测速', tone: 'muted' as const };
  return h(
    DailyCard,
    { title: L.testGroup, width, height: 5 },
    h(FieldRow, { width, label: L.group, value: model.group.name, tone: 'active' }),
    h(FieldRow, { width, label: '范围', value: model.round?.scope ?? ABSENT.never }),
    h(FieldRow, { width, label: L.status, value: round.text, tone: round.tone }),
    h(FieldRow, { width, label: '可测', value: capability.text, tone: capability.tone }),
  );
}

function groupsSection(model: DailyProxiesModel, width: number, height: number): React.ReactElement {
  const rows = Math.max(1, height - 1);
  return h(
    DailyCard,
    { title: L.groups, width, height },
    ...model.groups.slice(0, rows).map((group) =>
      h(GroupRow, {
        key: group.name,
        width,
        name: group.name,
        kind: group.kind,
        count: group.count,
        current: group.current,
        focused: group.focused,
      }),
    ),
  );
}

function nodeList(
  model: DailyProxiesModel,
  width: number,
  rows: number,
  showTime: boolean,
): React.ReactElement {
  const window = boundedRows(model.nodes, model.focusedNodeKey, (node) => node.key, rows);
  return h(
    Box,
    { flexDirection: 'column', flexShrink: 0 },
    h(NodeHeader, { width, showTime }),
    ...window.items.map((node) =>
      h(NodeRow, {
        key: node.key,
        width,
        name: node.name,
        delayMs: node.delayMs,
        statusText: nodeStatusText(node.status),
        statusTone: nodeStatusTone(node.status),
        testedAt: node.checkedAt,
        focused: node.key === model.focusedNodeKey,
        active: node.key === model.group.currentKey,
        stale: node.stale === true,
        showTime,
      }),
    ),
    ...(model.nodes.length === 0
      ? [h(Plain, { key: 'empty', text: '该策略组没有节点', tone: 'muted', width })]
      : []),
    h(WindowHint, {
      width,
      above: window.above,
      below: window.below,
      total: model.nodes.length,
    }),
  );
}

function legendSection(width: number): React.ReactElement {
  return h(
    DailyCard,
    { title: '图例', width, height: 5 },
    h(FieldRow, { width, label: '正常', value: '延迟已测得', tone: 'success' }),
    h(FieldRow, { width, label: '超时', value: '请求无响应', tone: 'warning' }),
    h(FieldRow, { width, label: '错误', value: '连接或解析失败', tone: 'danger' }),
    h(FieldRow, { width, label: '未测', value: '本轮未测或不可测', tone: 'muted' }),
  );
}

export function DailyProxiesScreen(props: DailyProxiesProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const body = proxiesBodyRows(layout);
  const titleHint =
    model.error === null
      ? `${model.group.name} · ${groupKind(model.group.type)} · ${String(model.group.nodeCount)} 个节点`
      : `${L.stale} · ${model.error}`;
  const showTime = layout.mode !== 'narrow';
  // One row is the column caption, one is the `↑/↓` hint.
  const listRows = Math.max(2, body - 2);

  let content: React.ReactNode;
  if (layout.mode === 'wide') {
    const left = 26;
    const right = width - left - 1;
    const leftRows = Math.min(Math.max(4, model.groups.length + 1), Math.max(4, body - 7));
    content = h(
      Box,
      { flexDirection: 'row', height: body, flexShrink: 0 },
      h(
        Box,
        { flexDirection: 'column', width: left, height: body, flexShrink: 0, overflow: 'hidden' },
        groupsSection(model, left, leftRows),
        h(Box, { height: 1, flexShrink: 0 }),
        testStatusSection(model, left),
        h(Box, { height: 1, flexShrink: 0 }),
        legendSection(left),
        h(Box, { flexGrow: 1 }),
        h(HintRow, { width: left, hints: ['Tab 切组', 's 排序', '/ 过滤'] }),
      ),
      h(Box, { width: 1, flexShrink: 0 }, h(Plain, { text: ' ' })),
      h(
        Box,
        { flexDirection: 'column', width: right, height: body, flexShrink: 0, overflow: 'hidden' },
        nodeList(model, right, listRows, showTime),
        h(Box, { flexGrow: 1 }),
        h(HintRow, {
          width: right,
          hints: ['↵ 选择节点', 't 组测速', 'i 详情', 'Esc 返回'],
        }),
      ),
    );
  } else {
    content = nodeList(model, width, listRows, showTime);
  }

  return h(
    DailyScreen,
    {
      layout,
      navigation: props.navigation,
      activePage: props.activePage,
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      ...(props.banner === undefined ? {} : { banner: props.banner as DailyBanner | null }),
      brandItems:
        layout.mode === 'wide'
          ? [
              { label: L.group, value: model.group.name, tone: 'muted' },
              { label: '类型', value: groupKind(model.group.type), tone: 'muted' },
              {
                label: L.current,
                value: model.group.currentName ?? ABSENT.notReported,
                tone: 'muted',
              },
            ]
          : [
              { label: L.group, value: model.group.name, tone: 'muted' },
              { label: '类型', value: groupKind(model.group.type), tone: 'muted' },
            ],
      title: L.pages.proxies,
      titleHint,
      titleHintTone: model.error !== null ? 'warning' : model.stale ? 'warning' : 'muted',
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      ...(props.more === undefined ? {} : { more: props.more }),
      ...(props.feedback === undefined
        ? {}
        : { feedback: props.feedback as DailyFeedback | null }),
    },
    content,
  );
}
