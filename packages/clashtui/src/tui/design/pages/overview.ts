/**
 * Fixed-data Overview prototype (task 2.1).
 *
 * Priority order is the product decision: state and egress, node testing and
 * selection, subscription/quota, whole-profile switching. The wide frame adds
 * the ClashTui wordmark; compact keeps one title row; narrow hides it. Secondary
 * detail is what gets dropped when the row budget runs out — never the blocking
 * banner, the current profile or the primary actions.
 */

import * as React from 'react';
import { Box } from 'ink';

import { cardColumns, type FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import {
  CardGrid,
  EmptyState,
  Line,
  SectionCard,
  StatusBadge,
  StatusStrip,
  Wordmark,
  type NavigationItem,
} from '../primitives.js';
import { InlineFeedback, type ActionItem } from '../controls.js';
import {
  PageScreen,
  fillBudget,
  coreVersionText,
  expiresText,
  formatBytes,
  formatRate,
  quotaText,
  shortDate,
  shortTime,
  yesNo,
  type Field,
  type ScreenBanner,
} from './shared.js';

const h = React.createElement;

/**
 * Three states, kept apart on purpose: a measured rate; "measuring…" when the
 * daemon measures but needs a second counter sample; "not reported" when no
 * traffic is measured at all (an older daemon, or the probe failed). Printing
 * `unknown` for the last two made the daemon look uncertain about a number it
 * never claimed.
 */
function trafficText(measured: boolean, rate: number | null): string {
  if (!measured) return 'not reported';
  if (rate === null) return 'measuring…';
  return formatRate(rate);
}

export interface OverviewModel {
  readonly profile: {
    readonly name: string;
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
  /**
   * True only before the first status read has landed. While loading the page
   * shows `checking…` instead of claiming `unknown`/`none`, which would be a
   * false negative about data that simply has not arrived yet.
   */
  readonly loading?: boolean;
  readonly mode: 'rule' | 'global' | 'direct' | 'unknown';
  /** `null` means the plan did not report TUN; it is not "disabled". */
  readonly tun: { readonly enabled: boolean | null; readonly stack: string | null };
  readonly ports: { readonly mixed: number | null };
  readonly traffic: {
    readonly uploadBps: number | null;
    readonly downloadBps: number | null;
    readonly connections: number;
    /** False when the daemon measures no traffic at all, so a rate is not "late". */
    readonly measured: boolean;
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
  readonly egress: {
    readonly ip: string | null;
    readonly checkedAt: string | null;
    readonly stale: boolean;
    readonly sourcesDisagree: boolean;
  } | null;
  readonly issues: readonly {
    readonly id: string;
    readonly tone: 'danger' | 'warning';
    readonly text: string;
  }[];
  readonly activity: readonly {
    readonly kind: string;
    readonly state: string;
    readonly at: string;
  }[];
}

export interface OverviewProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: OverviewModel;
  readonly navigation: readonly NavigationItem[];
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: ScreenBanner | null;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly feedback?: {
    readonly tone: 'success' | 'warning' | 'danger' | 'muted';
    readonly text: string;
  } | null;
}

type ProfileState = NonNullable<OverviewModel['profile']>['state'];

/** One vocabulary for the row and the table; the raw apply enum is internal. */
const PROFILE_STATE_LABEL: Record<ProfileState, string> = {
  applied: 'applied',
  unconfirmed: 'unconfirmed',
  saved_pending_start: 'pending start',
  saved: 'saved',
  default: 'not reported',
};

function profileTone(state: ProfileState | null): 'success' | 'warning' | 'muted' {
  if (state === null) return 'muted';
  if (state === 'applied') return 'success';
  if (state === 'unconfirmed' || state === 'saved_pending_start') return 'warning';
  return 'muted';
}

function generalFields(model: OverviewModel): readonly Field[] {
  const pending = model.daemon.pendingOperations;
  const checking = model.loading === true;
  return [
    {
      label: 'daemon',
      value: model.daemon.status,
      tone: model.daemon.status === 'online' ? 'success' : 'danger',
    },
    {
      label: 'core',
      value: checking
        ? 'checking…'
        : `${model.core.state}${model.core.version === null ? '' : ` ${model.core.version}`}`,
      tone: checking ? 'muted' : model.core.state === 'running' ? 'success' : 'warning',
    },
    { label: 'mode', value: checking ? 'checking…' : model.mode, tone: 'text' },
    {
      label: 'tun',
      value:
        model.tun.enabled === null
          ? 'not reported'
          : `${yesNo(model.tun.enabled)}${model.tun.stack === null ? '' : ` (${model.tun.stack})`}`,
      tone: model.tun.enabled === true ? 'active' : 'text',
    },
    {
      label: 'mixed port',
      value: model.ports.mixed === null ? 'not reported' : String(model.ports.mixed),
      tone: 'text',
    },
    {
      label: 'pending',
      value: `${String(pending)} operation${pending === 1 ? '' : 's'}`,
      tone: pending === 0 ? 'muted' : 'warning',
    },
  ];
}

function trafficFields(model: OverviewModel): readonly Field[] {
  const checking = model.loading === true;
  return [
    { label: 'connections', value: String(model.traffic.connections), tone: 'text' },
    {
      label: 'download',
      value: trafficText(model.traffic.measured, model.traffic.downloadBps),
      tone: 'download',
    },
    {
      label: 'upload',
      value: trafficText(model.traffic.measured, model.traffic.uploadBps),
      tone: 'upload',
    },
    {
      label: 'core',
      value: checking ? 'checking…' : coreVersionText(model.core.version),
      tone: 'muted',
    },
    {
      label: 'state',
      value: checking ? 'checking…' : model.core.state,
      tone: checking ? 'muted' : model.core.state === 'running' ? 'success' : 'warning',
    },
    { label: 'pending', value: String(model.daemon.pendingOperations), tone: 'muted' },
  ];
}

function sourceKindOf(model: OverviewModel): 'url' | 'file' | null {
  const kind = model.profile?.sourceKind;
  return kind === 'url' || kind === 'file' ? kind : null;
}

/**
 * Quota only exists for a subscription.
 *
 * A local file profile has none by definition (`n/a`), while a URL profile whose
 * subscription header carries no quota is `not reported`: the daemon asked and
 * got nothing, which is a different statement from "no such thing".
 */
export function quotaValue(model: OverviewModel): string {
  return quotaText(model.quota, sourceKindOf(model));
}

export function expiresValue(model: OverviewModel): string {
  return expiresText(model.quota, sourceKindOf(model));
}

function profileFields(model: OverviewModel): readonly Field[] {
  const profile = model.profile;
  const checking = model.loading === true;
  return [
    {
      label: 'profile',
      value: checking ? 'checking…' : profile === null ? 'none' : profile.name,
      tone: checking ? 'muted' : profileTone(profile?.state ?? null),
    },
    { label: 'source', value: checking ? 'checking…' : profile?.sourceKind ?? 'unknown', tone: 'muted' },
    {
      label: 'state',
      value:
        checking ? 'checking…' : profile === null ? 'none' : PROFILE_STATE_LABEL[profile.state],
      tone: checking ? 'muted' : profileTone(profile?.state ?? null),
    },
    { label: 'quota', value: quotaValue(model), tone: 'text' },
    {
      label: 'expires',
      value: expiresValue(model),
      tone: 'muted',
    },
    { label: 'refresh',
      value:
        model.refresh === null
          ? 'not reported'
          : `${model.refresh.ok ? 'ok' : 'failed'} ${shortTime(model.refresh.lastAt)} · next ${shortTime(model.refresh.nextAt)}`,
      tone: model.refresh === null ? 'muted' : model.refresh.ok ? 'success' : 'danger',
    },
  ];
}

function proxyFields(model: OverviewModel): readonly Field[] {
  const proxy = model.proxy;
  const egress = model.egress;
  return [
    { label: 'node', value: proxy.node ?? 'none', tone: 'active' },
    {
      label: 'latency',
      value:
        proxy.delayMs === null
          ? 'untested'
          : `${String(proxy.delayMs)} ms ${shortTime(proxy.testedAt)}${proxy.stale ? ' (stale)' : ''}`,
      tone: proxy.stale ? 'warning' : proxy.delayMs === null ? 'muted' : 'text',
    },
    { label: 'group', value: proxy.group ?? 'not reported', tone: 'muted' },
    {
      label: 'egress IP',
      value: egress === null || egress.ip === null ? 'not checked' : egress.ip,
      tone: egress?.sourcesDisagree === true ? 'warning' : 'text',
    },
    {
      label: 'checked',
      value:
        egress === null
          ? 'never'
          : `${shortTime(egress.checkedAt)}${egress.stale ? ' · stale' : ''}`,
      tone: egress?.stale === true ? 'warning' : 'muted',
    },
    {
      label: 'results',
      value: proxy.stale ? 'stale, older profile' : 'current',
      tone: proxy.stale ? 'warning' : 'success',
    },
    {
      label: 'sources',
      value: egress?.sourcesDisagree === true ? 'disagree' : 'agree',
      tone: egress?.sourcesDisagree === true ? 'warning' : 'muted',
    },
  ];
}

/**
 * One section with a fixed height. Wide screens get a bordered card (the grid
 * lines up); compact and narrow drop the border and keep the title plus the
 * highest-priority fields, because two border rows would cost more than a whole
 * additional field.
 */
function Section(props: {
  readonly title: string;
  readonly width: number;
  readonly rows: number;
  readonly fields: readonly Field[];
  readonly bordered: boolean;
  readonly badge?: React.ReactNode;
}): { readonly node: React.ReactNode; readonly rows: number } {
  const inner = props.bordered ? Math.max(1, props.width - 2) : props.width;
  const capacity = Math.max(0, props.bordered ? props.rows - 3 : props.rows - 1);
  const fields = props.fields.slice(0, capacity).map((field) =>
    h(Line, {
      key: field.label,
      tone: field.tone ?? 'text',
      width: inner,
    }, `${field.label}: ${field.value}`),
  );
  if (!props.bordered) {
    return {
      rows: props.rows,
      node: h(
        Box,
        { flexDirection: 'column', flexShrink: 0, overflow: 'hidden', width: props.width },
        h(
          Box,
          { flexDirection: 'row', flexShrink: 0 },
          h(Line, { tone: 'sectionTitle', width: inner, bold: true }, props.title),
          ...(props.badge === undefined ? [] : [props.badge]),
        ),
        ...fields,
      ),
    };
  }
  return {
    rows: props.rows,
    node: h(
      SectionCard,
      {
        title: props.title,
        width: props.width,
        rows: props.rows,
        ...(props.badge === undefined ? {} : { badge: props.badge }),
      },
      ...fields,
    ),
  };
}

export function OverviewScreen(props: OverviewProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const content = layout.regions.content;
  const wide = layout.mode === 'wide';
  const bordered = wide;
  // Tier policy lives in the layout module, not in the page.
  const columns = cardColumns(layout.mode, 2);
  const cardWidth = wide ? Math.max(24, Math.floor((width - 1) / 2)) : width;

  // The status strip is the one line that survives every tier, so an unhealthy
  // or stale state has to appear here — a dropped card must not hide it.
  const staleParts = [
    model.proxy.stale ? 'latency stale' : null,
    model.egress?.stale === true ? 'egress stale' : null,
  ].filter((part): part is string => part !== null);
  const health: string | null =
    // Before the first status read nothing is known, so the strip must not claim
    // a core problem it has no evidence for (it printed "health: core unknown"
    // next to "core: checking...").
    model.loading === true
      ? null
      : model.core.state !== 'running'
        ? `core ${model.core.state}`
        : model.refresh?.ok === false
          ? 'refresh failed'
          : staleParts.length === 0
            ? null
            : staleParts.join(', ');
  const statusItems = [
    { label: 'daemon', value: model.daemon.status },
    ...(health === null ? [] : [{ label: 'health', value: health }]),
    {
      label: 'core',
      value:
        model.loading === true
          ? 'checking…'
          : `${model.core.state}${model.core.version === null ? '' : ` ${model.core.version}`}`,
    },
    { label: 'mode', value: model.loading === true ? 'checking…' : model.mode },
    { label: 'profile', value: model.loading === true ? 'checking…' : model.profile?.name ?? 'none' },
    { label: 'node', value: model.proxy.node ?? 'none' },
  ];
  // Wide keeps the status strip in the brand row; compact folds the product name
  // into it; narrow has no brand row at all (the frame gives it zero rows).
  const brand = wide
    ? h(StatusStrip, { width, items: statusItems })
    : h(StatusStrip, { width, prefix: 'ClashTui', items: statusItems });

  const general = Section({
    title: 'General',
    width: cardWidth,
    rows: bordered ? 9 : 3,
    fields: generalFields(model),
    bordered,
  });
  const traffic = Section({
    title: 'Traffic & Core',
    width: cardWidth,
    rows: bordered ? 9 : 2,
    fields: trafficFields(model),
    bordered,
  });
  const subscription = Section({
    title: 'Profile & Quota',
    width: cardWidth,
    rows: bordered ? 9 : 3,
    fields: profileFields(model),
    bordered,
  });
  const proxy = Section({
    title: 'Proxy & Egress',
    width: cardWidth,
    rows: bordered ? 9 : 3,
    fields: proxyFields(model),
    bordered,
  });

  const issueLines = model.issues.length === 0
    ? [h(Line, { key: 'none', tone: 'success', width: Math.max(1, width - 2) }, 'no blocking issue')]
    : model.issues.slice(0, 2).map((issue) =>
        h(Line, { key: issue.id, tone: issue.tone, width: Math.max(1, width - 2) }, `! ${issue.text}`),
      );
  const activityLines = model.activity.slice(0, 2).map((entry, index) =>
    h(
      Line,
      { key: `activity-${String(index)}`, tone: 'muted', width: Math.max(1, width - 2) },
      `${shortTime(entry.at)} ${entry.kind} ${entry.state}`,
    ),
  );
  const issuesRows = 3 + issueLines.length + activityLines.length;
  const issues = bordered
    ? h(
        SectionCard,
        {
          title: 'Issues & Activity',
          width,
          rows: issuesRows,
          badge: h(StatusBadge, {
            tone: model.issues.length === 0 ? 'muted' : 'warning',
            label: model.issues.length === 0 ? 'clear' : `${String(model.issues.length)} open`,
          }),
        },
        ...issueLines,
        ...activityLines,
      )
    : h(
        Box,
        { flexDirection: 'column', flexShrink: 0, overflow: 'hidden', width },
        h(Line, { tone: 'sectionTitle', width, bold: true }, 'Issues & Activity'),
        ...issueLines,
        ...activityLines,
      );

  const blocks: { rows: number; node: React.ReactNode }[] = [];
  // 60×18 has no brand row, so a stale/unhealthy state gets its own content row
  // instead of disappearing with the status strip.
  if (layout.mode === 'narrow' && health !== null) {
    blocks.push({
      rows: 1,
      node: h(Line, { tone: 'warning', width }, `health: ${health}`),
    });
  }
  if (wide) blocks.push({ rows: 5, node: h(Wordmark, { width, tokens: props.tokens }) });
  if (wide) {
    blocks.push({
      rows: 9,
      node: h(CardGrid, {
        columns,
        width,
        cells: [general.node, traffic.node],
      }),
    });
    blocks.push({
      rows: 9,
      node: h(CardGrid, {
        columns,
        width,
        cells: [subscription.node, proxy.node],
      }),
    });
    blocks.push({ rows: issuesRows, node: issues });
  } else {
    blocks.push(
      { rows: general.rows, node: general.node },
      { rows: traffic.rows, node: traffic.node },
      { rows: subscription.rows, node: subscription.node },
      { rows: proxy.rows, node: proxy.node },
      { rows: 1 + issueLines.length + activityLines.length, node: issues },
    );
  }

  const filled = fillBudget(blocks, content);

  return h(
    PageScreen,
    {
      layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: 'overview',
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
      ? [
          h(
            Line,
            { key: 'dropped', tone: 'muted', width },
            `+${String(filled.dropped)} section(s) hidden; resize for more`,
          ),
        ]
      : []),
  );
}
