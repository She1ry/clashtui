/**
 * Daily Overview (`optimize-tui-daily-experience`, task 1.2).
 *
 * Priority is the product decision, top to bottom: daemon/core state, the
 * egress actually measured, throughput, the node in effect, subscription and
 * quota, then what needs attention. At 120×36 all of that is on one screen and
 * the brand costs one row; at 80×24 the same sections pair up; at 60×18 the
 * body becomes three labeled blocks the user pages through, which is how the
 * fields stay reachable instead of being dropped.
 *
 * The page renders a view model. It cannot start a request, so opening it
 * cannot become a probe — the only egress check is the one the caller started.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import type { FrameLayout } from '../../layout.js';
import { DailyScreen, type DailyBanner, type DailyFeedback, type DailyPageBase } from './frame.js';
import {
  ABSENT,
  L,
  activityStateText,
  activityStateTone,
  clock,
  coreText,
  coreTone,
  daemonText,
  daemonTone,
  expires,
  modeText,
  quota,
  quotaRatio,
  rate,
  tunText,
} from './labels.js';
import {
  ActivityRow,
  BlockPager,
  DailyCard,
  FieldRow,
  HintRow,
  IssueRow,
  UsageBar,
} from './primitives.js';

const h = React.createElement;

export interface DailyEgressView {
  /** The measured address, or `null` when no check produced one in this session. */
  readonly ip: string | null;
  /** Only what the same source returned for *this* address; never guessed. */
  readonly region: {
    readonly country: string;
    readonly city: string | null;
    readonly source: string;
    readonly approximate: boolean;
  } | null;
  readonly source: string | null;
  readonly target: string | null;
  readonly checkedAt: string | null;
  readonly stale: boolean;
  readonly sourcesDisagree: boolean;
  /** No result yet because the startup check is still running. */
  readonly checking: boolean;
  /** Why there is no result, e.g. `后台不支持强制新鲜检测`. */
  readonly unavailableReason: string | null;
}

export interface DailyOverviewIssue {
  readonly id: string;
  readonly tone: 'success' | 'warning' | 'danger';
  readonly text: string;
}

export interface DailyOverviewModel {
  readonly now: string;
  readonly profile: {
    readonly name: string;
    /** The daemon's kind string; only `url`/`file` change how quota is read. */
    readonly sourceKind: string;
    readonly state: 'applied' | 'unconfirmed' | 'saved_pending_start' | 'saved' | 'default';
  } | null;
  readonly daemon: {
    readonly status: 'online' | 'offline' | 'recovering';
    readonly pendingOperations: number;
  };
  readonly core: {
    readonly state: 'running' | 'stopped' | 'recovering' | 'unknown';
    readonly version: string | null;
  };
  readonly mode: 'rule' | 'global' | 'direct' | 'unknown';
  /** `null` means the plan did not report TUN; it is not "disabled". */
  readonly tun: { readonly enabled: boolean | null; readonly stack: string | null };
  readonly ports: { readonly mixed: number | null };
  readonly traffic: {
    readonly uploadBps: number | null;
    readonly downloadBps: number | null;
    readonly connections: number;
    /** False when the daemon measures no traffic at all. */
    readonly measured: boolean;
    readonly sampledAt: string | null;
    /** The snapshot is older than a few sample periods; the values are old. */
    readonly old: boolean;
  };
  readonly quota: {
    readonly usedBytes: number | null;
    readonly totalBytes: number | null;
    readonly expiresAt: string | null;
  } | null;
  readonly refresh: {
    readonly lastAt: string | null;
    readonly nextAt: string | null;
    readonly ok: boolean;
  } | null;
  readonly proxy: {
    readonly group: string | null;
    readonly node: string | null;
    readonly delayMs: number | null;
    readonly testedAt: string | null;
    readonly stale: boolean;
  };
  readonly egress: DailyEgressView;
  readonly issues: readonly DailyOverviewIssue[];
  readonly activity: readonly {
    readonly kind: string;
    readonly state: 'succeeded' | 'failed' | 'running' | 'cancelled';
    readonly at: string;
  }[];
  /** True only before the first status read landed. */
  readonly loading?: boolean;
  /** A read failed; the previous numbers stay but are labelled. */
  readonly readError?: string | null;
}

export interface DailyOverviewProps extends DailyPageBase {
  readonly model: DailyOverviewModel;
  /** 0..2 at 60×18; the shell pages one block at a time. */
  readonly blockIndex?: number;
  readonly blockCount?: number;
}

/** How many content rows a block at this tier may use. */
export function overviewBodyRows(layout: FrameLayout): number {
  return Math.max(1, layout.regions.content - 1);
}

function regionText(egress: DailyEgressView): string {
  // A check still running has no region *yet*; that is not "unavailable", and
  // the reason differs from a source that simply did not report one.
  if (egress.checking) return ABSENT.measuring;
  if (egress.region === null) {
    return egress.ip === null ? ABSENT.unavailable : `${ABSENT.unavailable} (来源未提供)`;
  }
  const place =
    egress.region.city === null
      ? egress.region.country
      : `${egress.region.country} · ${egress.region.city}`;
  return egress.region.approximate ? `${place} (近似)` : place;
}

function egressStatus(egress: DailyEgressView): {
  readonly text: string;
  readonly tone: 'success' | 'warning' | 'danger' | 'muted' | 'text';
} {
  if (egress.checking) return { text: '检测中', tone: 'warning' };
  if (egress.unavailableReason !== null) return { text: egress.unavailableReason, tone: 'muted' };
  if (egress.ip === null) return { text: ABSENT.unavailable, tone: 'muted' };
  if (egress.sourcesDisagree) return { text: '来源不一致', tone: 'warning' };
  if (egress.stale) return { text: L.stale, tone: 'warning' };
  return { text: L.effective, tone: 'success' };
}

// ------------------------------------------------------------------ sections

function statusSection(model: DailyOverviewModel, width: number): React.ReactElement {
  const inner = width;
  return h(
    DailyCard,
    { title: '运行状态', width, height: 6 },
    h(FieldRow, {
      width: inner,
      label: L.daemon,
      value:
        model.daemon.status === 'online'
          ? `${daemonText(model.daemon.status)} · ${L.pending} ${String(model.daemon.pendingOperations)}`
          : daemonText(model.daemon.status),
      tone: daemonTone(model.daemon.status),
    }),
    h(FieldRow, {
      width: inner,
      label: L.core,
      value: `${coreText(model.core.state)}${
        model.core.version === null ? '' : ` ${model.core.version}`
      }`,
      tone: coreTone(model.core.state),
    }),
    h(FieldRow, { width: inner, label: L.mode, value: modeText(model.mode), tone: 'active' }),
    h(FieldRow, {
      width: inner,
      label: L.tun,
      value: tunText(model.tun),
      tone: model.tun.enabled === null ? 'muted' : model.tun.enabled ? 'success' : 'warning',
    }),
    h(FieldRow, {
      width: inner,
      label: L.ports,
      value:
        model.ports.mixed === null ? ABSENT.notReported : `${String(model.ports.mixed)} (混合)`,
    }),
  );
}

function egressSection(model: DailyOverviewModel, width: number): React.ReactElement {
  const egress = model.egress;
  const status = egressStatus(egress);
  return h(
    DailyCard,
    { title: L.egress, width, height: 6 },
    h(FieldRow, {
      width,
      label: L.ip,
      value: egress.ip ?? (egress.checking ? ABSENT.measuring : ABSENT.unavailable),
      tone: egress.ip === null ? 'muted' : 'text',
    }),
    h(FieldRow, {
      width,
      label: L.region,
      value: regionText(egress),
      tone: egress.region === null ? 'muted' : 'text',
    }),
    h(FieldRow, {
      width,
      label: L.source,
      value: egress.source ?? ABSENT.notReported,
      tone: 'muted',
    }),
    h(FieldRow, {
      width,
      label: L.checked,
      value:
        egress.checkedAt === null
          ? egress.checking
            ? '进行中'
            : ABSENT.never
          : `${clock(egress.checkedAt)}${egress.stale ? ' · 旧数据' : ' · 本次启动'}`,
      tone: egress.stale ? 'warning' : 'muted',
    }),
    h(FieldRow, { width, label: L.status, value: status.text, tone: status.tone }),
  );
}

function trafficSection(model: DailyOverviewModel, width: number): React.ReactElement {
  const traffic = model.traffic;
  const download = !traffic.measured
    ? ABSENT.notReported
    : traffic.downloadBps === null
      ? ABSENT.measuring
      : rate(traffic.downloadBps);
  const upload = !traffic.measured
    ? ABSENT.notReported
    : traffic.uploadBps === null
      ? ABSENT.measuring
      : rate(traffic.uploadBps);
  return h(
    DailyCard,
    { title: '流量', width, height: 5 },
    h(FieldRow, {
      width,
      label: L.download,
      value: download,
      tone: traffic.measured && traffic.downloadBps !== null ? 'download' : 'muted',
    }),
    h(FieldRow, {
      width,
      label: L.upload,
      value: upload,
      tone: traffic.measured && traffic.uploadBps !== null ? 'upload' : 'muted',
    }),
    h(FieldRow, {
      width,
      label: L.connectionsCount,
      value: `${String(traffic.connections)} 条`,
    }),
    h(FieldRow, {
      width,
      label: L.sample,
      value:
        traffic.sampledAt === null
          ? ABSENT.notReported
          : `${clock(traffic.sampledAt)}${
              traffic.old ||
              (model.readError !== null && model.readError !== undefined)
                ? ' · 旧'
                : ''
            }`,
      tone:
        traffic.old || (model.readError !== null && model.readError !== undefined)
          ? 'warning'
          : 'muted',
    }),
  );
}

function proxySection(model: DailyOverviewModel, width: number): React.ReactElement {
  const proxy = model.proxy;
  const tone: 'success' | 'warning' | 'muted' =
    proxy.delayMs === null ? 'muted' : proxy.stale ? 'warning' : 'success';
  return h(
    DailyCard,
    { title: '当前节点', width, height: 5 },
    h(FieldRow, {
      width,
      label: L.group,
      value: proxy.group ?? ABSENT.notReported,
      tone: proxy.group === null ? 'muted' : 'text',
    }),
    h(FieldRow, {
      width,
      label: L.node,
      value: proxy.node ?? ABSENT.notReported,
      tone: 'active',
    }),
    h(FieldRow, {
      width,
      label: L.latency,
      value:
        proxy.delayMs === null
          ? L.untested
          : `${String(proxy.delayMs)} ms · ${clock(proxy.testedAt)}`,
      tone,
    }),
    h(FieldRow, {
      width,
      label: L.status,
      value:
        proxy.delayMs === null ? L.untested : proxy.stale ? L.staleResults : '已测速',
      tone,
    }),
  );
}

function quotaSection(
  model: DailyOverviewModel,
  width: number,
  height: number,
): React.ReactElement {
  const view = model.quota;
  const sourceKind =
    model.profile?.sourceKind === 'url'
      ? 'url'
      : model.profile?.sourceKind === 'file'
        ? 'file'
        : null;
  const ratio = view === null ? null : quotaRatio(view.usedBytes, view.totalBytes);
  const percent = ratio === null ? ABSENT.unavailable : `${String(Math.round(ratio * 100))}%`;
  const used =
    view === null ? ABSENT.notReported : quota(view.usedBytes, view.totalBytes, sourceKind);
  const withBar = height >= 6;
  const lines: React.ReactElement[] = [
    h(FieldRow, {
      key: 'profile',
      width,
      label: L.profile,
      value: model.profile?.name ?? ABSENT.notReported,
      tone: 'active',
    }),
    h(FieldRow, { key: 'used', width, label: L.used, value: used }),
    ...(withBar
      ? [
          h(
            Box,
            { key: 'bar', paddingLeft: 7, flexShrink: 0 },
            h(UsageBar, {
              width: Math.max(4, width - 7),
              ratio,
              ratioText: percent,
            }),
          ),
        ]
      : []),
    h(FieldRow, {
      key: 'expires',
      width,
      label: L.expires,
      value: view === null ? ABSENT.notReported : expires(view.expiresAt, model.now),
      tone: 'warning',
    }),
    h(FieldRow, {
      key: 'refresh',
      width,
      label: L.refresh,
      value:
        model.refresh === null
          ? ABSENT.notReported
          : width >= 40
            ? `${model.refresh.ok ? '成功' : '失败'} ${clock(model.refresh.lastAt)} · ${L.nextRefresh} ${clock(model.refresh.nextAt)}`
            : `${model.refresh.ok ? '成功' : '失败'} ${clock(model.refresh.lastAt)}`,
      tone: model.refresh === null ? 'muted' : model.refresh.ok ? 'success' : 'danger',
    }),
  ];
  return h(DailyCard, { title: '订阅与额度', width, height }, ...lines.slice(0, height - 1));
}

function issuesSection(
  model: DailyOverviewModel,
  width: number,
  height: number,
): React.ReactElement {
  const rows = Math.max(1, height - 1);
  const lines = model.issues.map((issue) =>
    h(IssueRow, { key: issue.id, width, tone: issue.tone, text: issue.text }),
  );
  const filled =
    lines.length === 0
      ? [h(IssueRow, { key: 'none', width, tone: 'success', text: L.noIssues })]
      : lines;
  return h(DailyCard, { title: L.issues, width, height }, ...filled.slice(0, rows));
}

function activitySection(
  model: DailyOverviewModel,
  width: number,
  height: number,
): React.ReactElement {
  const rows = Math.max(1, height - 1);
  return h(
    DailyCard,
    { title: L.activity, width, height },
    ...(model.activity.length === 0
      ? [h(IssueRow, { key: 'none', width, tone: 'muted', text: '暂无记录' })]
      : model.activity.slice(0, rows).map((entry) =>
          h(ActivityRow, {
            key: `${entry.kind}-${entry.at}`,
            width,
            at: entry.at,
            kind: entry.kind,
            stateText: activityStateText(entry.state),
            stateTone: activityStateTone(entry.state),
          }),
        )),
  );
}

// ------------------------------------------------------------------- layout

/** Two columns with one blank cell between them. */
function columns(
  left: React.ReactNode,
  right: React.ReactNode,
  leftWidth: number,
  rightWidth: number,
  gap = 1,
): React.ReactElement {
  return h(
    Box,
    { flexDirection: 'row', flexShrink: 0 },
    h(
      Box,
      { flexDirection: 'column', width: leftWidth, flexShrink: 0, overflow: 'hidden' },
      left,
    ),
    h(Box, { width: gap, flexShrink: 0 }, h(Text, null, ' ')),
    h(
      Box,
      { flexDirection: 'column', width: rightWidth, flexShrink: 0, overflow: 'hidden' },
      right,
    ),
  );
}

function spacer(): React.ReactElement {
  return h(Box, { height: 1, flexShrink: 0 });
}

function titleHint(model: DailyOverviewModel): {
  readonly text: string;
  readonly tone: 'muted' | 'warning' | 'danger';
} {
  if (model.loading === true) return { text: '读取中', tone: 'muted' };
  if (model.readError !== null && model.readError !== undefined) {
    return { text: model.readError, tone: 'warning' };
  }
  return { text: `${clock(model.traffic.sampledAt)} · 每 5 秒刷新`, tone: 'muted' };
}

export interface DailyBrandItem {
  readonly label: string;
  readonly value: string;
  readonly tone?: 'success' | 'warning' | 'danger' | 'muted';
}

function brandItems(model: DailyOverviewModel): DailyBrandItem[] {
  const state =
    model.daemon.status === 'online' && model.core.state === 'running'
      ? 'success'
      : model.daemon.status === 'offline' || model.core.state === 'stopped'
        ? 'danger'
        : 'warning';
  return [
    { label: L.profile, value: model.profile?.name ?? L.notConfigured, tone: 'muted' },
    { label: L.mode, value: modeText(model.mode), tone: 'muted' },
    { label: L.core, value: coreText(model.core.state), tone: state },
  ];
}

export function DailyOverviewScreen(props: DailyOverviewProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const body = overviewBodyRows(layout);
  const hint = titleHint(model);
  let content: React.ReactNode;

  if (layout.mode === 'wide') {
    const gap = 3;
    const left = Math.floor((width - gap) / 2);
    const right = width - left - gap;
    const activityHeight = Math.max(4, body - 6 - 5 - 6 - 3);
    content = h(
      Box,
      { flexDirection: 'column', height: body, flexShrink: 0 },
      columns(statusSection(model, left), egressSection(model, right), left, right, gap),
      spacer(),
      columns(trafficSection(model, left), proxySection(model, right), left, right, gap),
      spacer(),
      columns(quotaSection(model, left, 6), issuesSection(model, right, 6), left, right, gap),
      spacer(),
      activitySection(model, width, activityHeight),
    );
  } else if (layout.mode === 'compact') {
    const gap = 2;
    const left = Math.floor((width - gap) / 2);
    const right = width - left - gap;
    content = h(
      Box,
      { flexDirection: 'column', height: body, flexShrink: 0 },
      columns(statusSection(model, left), egressSection(model, right), left, right, gap),
      spacer(),
      columns(trafficSection(model, left), proxySection(model, right), left, right, gap),
      spacer(),
      columns(quotaSection(model, left, 6), issuesSection(model, right, 6), left, right, gap),
    );
  } else {
    const sections: React.ReactNode[] = [
      h(
        Box,
        { key: 's0', flexDirection: 'column', flexShrink: 0 },
        statusSection(model, width),
        egressSection(model, width),
      ),
      h(
        Box,
        { key: 's1', flexDirection: 'column', flexShrink: 0 },
        trafficSection(model, width),
        proxySection(model, width),
        h(HintRow, { width, hints: ['Tab 切块', 'e 检测出口'] }),
      ),
      h(
        Box,
        { key: 's2', flexDirection: 'column', flexShrink: 0 },
        quotaSection(model, width, 6),
        issuesSection(model, width, Math.max(4, body - 7)),
      ),
    ];
    const index = Math.max(0, Math.min(sections.length - 1, props.blockIndex ?? 0));
    content = h(
      BlockPager,
      { width, index, total: props.blockCount ?? sections.length },
      sections[index],
    );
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
      brandItems: brandItems(model),
      title: L.pages.overview,
      titleHint: hint.text,
      titleHintTone: hint.tone,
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
