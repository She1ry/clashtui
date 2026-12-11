/**
 * Fixed-data Proxies prototype (task 2.2).
 *
 * The page never selects a node on its own: browsing, filtering, sorting and
 * changing groups are view state. Only an explicit action (`Select node`,
 * `Test current group`, …) is a request, and the component cannot make one —
 * it receives data and action descriptors, nothing else.
 *
 * Focus (`>`) and the node currently in effect (`●`) are different markers, and
 * latency results are attached to the group/profile identity that produced
 * them, so a stale result is labelled instead of looking fresh.
 */

import * as React from 'react';

import { cardColumns, type FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import {
  EmptyState,
  Line,
  SectionCard,
  StatusBadge,
  StatusStrip,
  Table,
  ViewportGrid,
  type NavigationItem,
} from '../primitives.js';
import { InlineFeedback, ProgressBadge, type ActionItem } from '../controls.js';
import {
  PageScreen,
  fillBudget,
  shortTime,
  type Field,
  type ScreenBanner,
} from './shared.js';

const h = React.createElement;

export type NodeStatus = 'ok' | 'timeout' | 'error' | 'testing' | 'untested' | 'disabled';

export interface ProxyNodeView {
  readonly key: string;
  readonly name: string;
  readonly delayMs: number | null;
  readonly status: NodeStatus;
  readonly checkedAt: string | null;
  /** Result belongs to an older profile/generation. */
  readonly stale?: boolean;
}

export interface ProxiesModel {
  readonly controls: {
    readonly filter: string;
    readonly sort: 'name' | 'delay';
  };
  readonly group: {
    readonly name: string;
    readonly type: 'Selector' | 'URLTest' | 'Fallback' | 'Direct' | 'unknown';
    /** Stable identity of the node in effect; markers compare this key. */
    readonly currentKey: string | null;
    readonly currentName: string | null;
    readonly manual: boolean;
    readonly nodeCount: number;
  };
  readonly groups: readonly string[];
  readonly nodes: readonly ProxyNodeView[];
  readonly testedAt: string | null;
  readonly stale: boolean;
  /** Last read failure; the previous rows stay on screen with this label. */
  readonly error: string | null;
  readonly round: {
    readonly state: 'idle' | 'testing' | 'done' | 'cancelled';
    readonly scope: string;
    readonly elapsedMs: number | null;
  } | null;
  readonly capability: { readonly canTest: boolean; readonly reason: string | null };
}

export interface ProxiesProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: ProxiesModel;
  readonly navigation: readonly NavigationItem[];
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: ScreenBanner | null;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly focusedNodeKey: string | null;
  readonly feedback?: {
    readonly tone: 'success' | 'warning' | 'danger' | 'muted';
    readonly text: string;
  } | null;
}

/**
 * One descriptor per node state. Text and tone used to be two parallel
 * switches, so adding a state meant editing both (and forgetting one).
 */
const STATUS: Readonly<
  Record<
    ProxyNodeView['status'],
    { readonly tone: 'success' | 'warning' | 'danger' | 'muted' | 'active' }
  >
> = {
  ok: { tone: 'success' },
  testing: { tone: 'warning' },
  timeout: { tone: 'warning' },
  error: { tone: 'danger' },
  disabled: { tone: 'danger' },
  untested: { tone: 'muted' },
};

function statusText(node: ProxyNodeView): string {
  if (node.status === 'ok') {
    return node.delayMs === null ? 'ok' : `${String(node.delayMs)} ms`;
  }
  if (node.status === 'testing') return 'testing…';
  return node.status === 'untested' ? 'untested' : node.status;
}

function statusTone(node: ProxyNodeView): 'success' | 'warning' | 'danger' | 'muted' | 'active' {
  if (node.stale === true) return 'warning';
  return STATUS[node.status].tone;
}

/** One line of basic controls; two lines at most when the filter or a reason is long. */
function controlFields(model: ProxiesModel): readonly Field[] {
  const round = model.round;
  return [
    { label: 'filter', value: model.controls.filter === '' ? 'none' : model.controls.filter, tone: 'text' },
    { label: 'sort', value: model.controls.sort, tone: 'muted' },
    {
      label: 'round',
      value:
        round === null
          ? 'idle'
          : `${round.state}${round.scope === '' ? '' : ` (${round.scope})`}`,
      tone: round === null || round.state !== 'testing' ? 'muted' : 'warning',
    },
    {
      label: 'test',
      value: model.capability.canTest ? 'available' : (model.capability.reason ?? 'unavailable'),
      tone: model.capability.canTest ? 'success' : 'danger',
    },
  ];
}

/** Wide: 2–3 equal node cards. */
function nodeCards(props: ProxiesProps, height: number): React.ReactElement {
  const { layout, model, tokens } = props;
  const columns = cardColumns(layout.mode, 2);
  return h(ViewportGrid<ProxyNodeView>, {
    width: layout.contentColumns,
    height,
    columns,
    cellRows: 4,
    items: model.nodes,
    rowKey: (node) => node.key,
    focusedKey: props.focusedNodeKey,
    activeKey: model.group.currentKey,
    render: (node, state) =>
      h(
        SectionCard,
        {
          title: `${node.key === model.group.currentKey ? `${tokens.markers.active} ` : ''}${node.name}`,
          width: state.width,
          rows: 4,
          focused: state.focused,
          badge: node.stale === true ? h(StatusBadge, { tone: 'warning', label: 'stale' }) : undefined,
        },
        h(
          Line,
          {
            tone: statusTone(node),
            width: Math.max(1, state.width - 2),
          },
          `${statusText(node)}${node.checkedAt === null ? '' : ` · ${shortTime(node.checkedAt)}`}`,
        ),
      ),
  });
}

/** Compact and narrow: one bounded row list with a fitted table. */
function nodeRows(props: ProxiesProps, height: number): React.ReactElement {
  const { layout, model, tokens } = props;
  const width = layout.contentColumns;
  const delayWidth = 9;
  const stateWidth = layout.mode === 'narrow' ? 0 : 10;
  const nodeWidth = Math.max(10, width - delayWidth - stateWidth - 4);
  return h(Table<ProxyNodeView>, {
    width,
    height,
    columns: [
      { header: 'node', width: nodeWidth },
      { header: 'delay', width: delayWidth, align: 'right' },
      ...(stateWidth === 0 ? [] : [{ header: 'state', width: stateWidth }]),
    ],
    rows: model.nodes,
    rowKey: (node) => node.key,
    // Table draws the focus and active markers itself, so the cell is plain.
    cells: (node) => [
      node.name,
      statusText(node),
      ...(stateWidth === 0 ? [] : [node.stale === true ? 'stale' : node.status]),
    ],
    focusedKey: props.focusedNodeKey,
    activeKey: model.group.currentKey,
  });
}

export function ProxiesScreen(props: ProxiesProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const wide = layout.mode === 'wide';

  const brand = wide
    ? h(StatusStrip, {
        width,
        items: [
          { label: 'group', value: model.group.name },
          { label: 'type', value: model.group.type },
          { label: 'nodes', value: String(model.group.nodeCount) },
          { label: 'tested', value: shortTime(model.testedAt) },
        ],
      })
    : h(StatusStrip, {
        width,
        prefix: 'Proxies',
        items: [
          { label: 'group', value: model.group.name },
          { label: 'tested', value: shortTime(model.testedAt) },
        ],
      });

  // Basic controls are one line: they are view state, not a card.
  const controls = controlFields(model)
    .map((field) => `${field.label}: ${field.value}`)
    .join(' · ');

  const roundLine =
    model.round === null
      ? h(Line, { key: 'round', tone: 'muted', width: Math.max(1, width - 2) },
          'round: no automatic round on this visit yet')
      : h(ProgressBadge, {
          label: model.round.state === 'testing' ? 'Testing current group' : `round ${model.round.state}`,
          ...(model.round.elapsedMs === null ? {} : { elapsedMs: model.round.elapsedMs }),
          cancellable: false,
          width: Math.max(1, width - 2),
        });

  const groupLines: React.ReactNode[] = [
    h(Line, { key: 'current', tone: 'active', width: Math.max(1, width - 2) }, `current: ${model.group.currentName ?? 'none'}`),
    roundLine,
  ];
  if (model.error !== null) {
    groupLines.push(
      h(Line, { key: 'error', tone: 'danger', width: Math.max(1, width - 2) }, `error: ${model.error}`),
    );
  }
  if (model.stale) {
    groupLines.push(
      h(
        Line,
        { key: 'stale', tone: 'warning', width: Math.max(1, width - 2) },
        `results are from an older profile · tested ${shortTime(model.testedAt)}`,
      ),
    );
  }

  const groupRows = 3 + groupLines.length;
  const group = h(
    SectionCard,
    {
      title: `Group ${model.group.name}`,
      width,
      rows: groupRows,
      badge: model.stale
        ? h(StatusBadge, { tone: 'warning', label: 'stale' })
        : model.error !== null
          ? h(StatusBadge, { tone: 'danger', label: 'read failed' })
          : undefined,
      ...(model.capability.canTest
        ? {}
        : { badge: h(StatusBadge, { tone: 'danger', label: 'tests disabled' }) }),
    },
    ...groupLines,
  );

  const listHeight = Math.max(3, layout.regions.content - 2 - groupRows);
  const list = wide
    ? nodeCards(props, listHeight)
    : model.nodes.length === 0
      ? h(EmptyState, {
          title: 'no nodes in this group',
          hint: 'pick another group or clear the filter',
          width,
        })
      : nodeRows(props, listHeight);

  const filled = fillBudget(
    [
      { rows: 1, node: controlsLine(controls, width) },
      { rows: groupRows, node: group },
      { rows: listHeight, node: list },
    ],
    layout.regions.content,
  );

  return h(
    PageScreen,
    {
      layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: 'proxies',
      focusedNavId: props.focusedNavId,
      ...(props.selectorOpen === undefined ? {} : { selectorOpen: props.selectorOpen }),
      banner: props.banner ?? null,
      brand,
      actions: props.actions,
      focusedActionId: props.focusedActionId,
      feedback:
        props.feedback === undefined || props.feedback === null
          ? null
          : h(InlineFeedback, {
              tone: props.feedback.tone,
              text: props.feedback.text,
              width,
            }),
    },
    ...filled.nodes,
    ...(filled.dropped > 0
      ? [h(Line, { key: 'dropped', tone: 'muted', width }, `+${String(filled.dropped)} section(s) hidden`)]
      : []),
  );
}

function controlsLine(text: string, width: number): React.ReactElement {
  return h(Line, { tone: 'muted', width }, text);
}
