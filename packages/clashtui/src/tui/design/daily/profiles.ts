/**
 * Daily Profiles (`optimize-tui-daily-experience`, task 1.3).
 *
 * Wide screens put the list and the detail side by side; compact and narrow use
 * a list↔detail round trip (`detailOpen`), so 60×18 never needs two panes. Four
 * statements are always kept apart, because collapsing them is how a "saved"
 * change starts reading as "in effect":
 *
 * - the profile's own state (`运行中`, `待下次启动`, `已保存`, `未启用`);
 * - what switching to it would cost, before anything is pressed;
 * - whether the generation validated;
 * - the draft, whether it was saved and why it is invalid.
 *
 * There is no save or import path in this component: it renders descriptors.
 */

import * as React from 'react';
import { Box, Text } from 'ink';

import { splitColumns, type FrameLayout } from '../../layout.js';
import { DailyScreen, type DailyBanner, type DailyFeedback, type DailyPageBase } from './frame.js';
import {
  ABSENT,
  L,
  clock,
  effectText,
  effectTone,
  expires,
  profileStateText,
  profileStateTone,
  quota,
  quotaRatio,
} from './labels.js';
import {
  DailyCard,
  FieldRow,
  HintRow,
  IssueRow,
  ProfileRow,
  UsageBar,
  WindowHint,
  boundedRows,
} from './primitives.js';

const h = React.createElement;

export interface DailyProfileRow {
  readonly profileId: string;
  readonly name: string;
  readonly sourceKind: 'url' | 'file';
  readonly state: 'applied' | 'unconfirmed' | 'saved_pending_start' | 'saved' | 'default';
}

export interface DailyProfileDetail {
  readonly profileId: string;
  readonly name: string;
  readonly sourceKind: 'url' | 'file';
  readonly state: 'applied' | 'unconfirmed' | 'saved_pending_start' | 'saved' | 'default';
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
  /** Already formatted: production knows the binding, not the script's counts. */
  readonly overrideText: string | null;
  readonly activation: {
    readonly effect: 'reload' | 'restart' | 'pending_start' | 'blocked' | 'unknown';
    readonly reasons: readonly string[];
    readonly targetGenerationId: string | null;
    readonly expectedRevision: number;
    readonly stale: boolean;
  } | null;
  readonly validation: { readonly ok: boolean; readonly message: string | null };
  readonly generation: {
    readonly id: string;
    /** `null` when the daemon did not report when the generation was built. */
    readonly createdAt: string | null;
  } | null;
}

export interface DailyProfilesModel {
  readonly now: string;
  readonly profiles: readonly DailyProfileRow[];
  /** The schedule in effect, or `null` when the daemon did not report one. */
  readonly schedule: {
    readonly intervalSeconds: number | null;
    readonly nextDueAt: string | null;
  } | null;
  /** The operator's unsaved edit, if there is one. */
  readonly draft: {
    readonly intervalSeconds: string;
    readonly saved: boolean;
    readonly valid: boolean;
    readonly message: string | null;
  } | null;
  readonly focusedProfileId: string | null;
  readonly detail: DailyProfileDetail | null;
  readonly detailOpen: boolean;
  /** A read failed; the previous rows stay with this label. */
  readonly readError: string | null;
  readonly loading?: boolean;
}

export interface DailyProfilesProps extends DailyPageBase {
  readonly model: DailyProfilesModel;
}

export function profilesBodyRows(layout: FrameLayout): number {
  return Math.max(1, layout.regions.content - 1);
}

function listSection(model: DailyProfilesModel, width: number, height: number): React.ReactElement {
  const rows = Math.max(1, height - 2);
  const window = boundedRows(model.profiles, model.focusedProfileId, (row) => row.profileId, rows);
  return h(
    DailyCard,
    { title: '配置列表', width, height },
    ...window.items.map((profile) =>
      h(ProfileRow, {
        key: profile.profileId,
        width,
        name: profile.name,
        sourceKind: profile.sourceKind,
        stateText: profileStateText(profile.state),
        stateTone: profileStateTone(profile.state),
        focused: profile.profileId === model.focusedProfileId,
        active: profile.state === 'applied',
      }),
    ),
    ...(model.profiles.length === 0
      ? [h(IssueRow, { key: 'empty', width, tone: 'muted', text: '还没有配置' })]
      : []),
    h(WindowHint, {
      width,
      above: window.above,
      below: window.below,
      total: model.profiles.length,
    }),
  );
}

function detailLines(
  detail: DailyProfileDetail,
  width: number,
  now: string,
  compact: boolean,
): React.ReactElement[] {
  const ratio =
    detail.quota === null
      ? null
      : quotaRatio(detail.quota.usedBytes, detail.quota.totalBytes);
  const percent = ratio === null ? ABSENT.unavailable : `${String(Math.round(ratio * 100))}%`;
  return [
    h(FieldRow, {
      key: 'name',
      width,
      label: L.profile,
      value: detail.name,
      tone: 'active',
    }),
    ...(compact
      ? []
      : [
          h(FieldRow, {
            key: 'source',
            width,
            label: L.sourceKind,
            value: detail.sourceKind === 'url' ? '订阅链接' : '本地文件',
            tone: 'muted',
          }),
        ]),
    h(FieldRow, {
      key: 'state',
      width,
      label: L.status,
      value: profileStateText(detail.state),
      tone: profileStateTone(detail.state),
    }),
    h(FieldRow, {
      key: 'used',
      width,
      label: L.used,
      value:
        detail.quota === null
          ? ABSENT.notReported
          : `${quota(detail.quota.usedBytes, detail.quota.totalBytes, detail.sourceKind)} · ${percent}`,
    }),
    ...(compact
      ? []
      : [
          h(
            Box,
            { key: 'bar', paddingLeft: 7, flexShrink: 0 },
            h(UsageBar, { width: Math.max(4, width - 7), ratio, ratioText: percent }),
          ),
        ]),
    h(FieldRow, {
      key: 'expires',
      width,
      label: L.expires,
      value:
        detail.quota === null ? ABSENT.notReported : expires(detail.quota.expiresAt, now),
      tone: 'warning',
    }),
    h(FieldRow, {
      key: 'refresh',
      width,
      label: L.refresh,
      value:
        detail.refresh === null
          ? ABSENT.notReported
          : `${detail.refresh.ok ? '成功' : '失败'} ${clock(detail.refresh.lastAt)} · ${L.nextRefresh} ${clock(detail.refresh.nextAt)}`,
      tone: detail.refresh === null ? 'muted' : detail.refresh.ok ? 'success' : 'danger',
    }),
    ...(compact
      ? []
      : [
          h(FieldRow, {
            key: 'override',
            width,
            label: L.override,
            value: detail.overrideText ?? L.none,
            tone: detail.overrideText === null ? 'muted' : 'text',
          }),
        ]),
    h(FieldRow, {
      key: 'validation',
      width,
      label: '验证',
      value: detail.validation.ok
        ? '已通过'
        : (detail.validation.message ?? '未通过'),
      tone: detail.validation.ok ? 'success' : 'danger',
    }),
    h(FieldRow, {
      key: 'generation',
      width,
      label: '版本',
      value:
        detail.generation === null
          ? ABSENT.notReported
          : detail.generation.createdAt === null
            ? detail.generation.id
            : `${detail.generation.id} · ${clock(detail.generation.createdAt)}`,
      tone: 'muted',
    }),
  ];
}

function detailSection(
  detail: DailyProfileDetail | null,
  model: DailyProfilesModel,
  width: number,
  height: number,
  compact = false,
): React.ReactElement {
  if (detail === null) {
    return h(
      DailyCard,
      { title: '配置详情', width, height },
      h(IssueRow, { width, tone: 'muted', text: '选择一个配置查看详情' }),
    );
  }
  const rows = detailLines(detail, width, model.now, compact).slice(
    0,
    Math.max(1, height - 1),
  );
  return h(DailyCard, { title: '配置详情', width, height }, ...rows);
}

function impactSection(
  detail: DailyProfileDetail | null,
  model: DailyProfilesModel,
  width: number,
  height: number,
): React.ReactElement {
  const activation = detail?.activation ?? null;
  const lines: React.ReactElement[] = [
    h(FieldRow, {
      key: 'effect',
      width,
      label: '影响',
      value: activation === null ? ABSENT.notReported : effectText(activation.effect),
      tone: activation === null ? 'muted' : effectTone(activation.effect),
    }),
    h(FieldRow, {
      key: 'target',
      width,
      label: '目标',
      value: activation?.targetGenerationId ?? ABSENT.unavailable,
      tone: 'muted',
    }),
    h(FieldRow, {
      key: 'revision',
      width,
      label: '修订',
      value:
        activation === null
          ? ABSENT.unavailable
          : `revision ${String(activation.expectedRevision)}`,
      tone: 'muted',
    }),
    h(FieldRow, {
      key: 'plan',
      width,
      label: '计划',
      value:
        activation === null
          ? ABSENT.unavailable
          : activation.stale
            ? '已过期 · 需重新读取'
            : '当前',
      tone: activation === null ? 'muted' : activation.stale ? 'warning' : 'success',
    }),
    ...(activation === null
      ? []
      : activation.reasons.map((reason, index) =>
          h(IssueRow, {
            key: `reason-${String(index)}`,
            width,
            tone: activation.effect === 'blocked' ? 'danger' : 'warning',
            text: reason,
          }),
        )),
    ...(model.loading === true
      ? [h(IssueRow, { key: 'loading', width, tone: 'muted', text: '读取中' })]
      : []),
  ];
  return h(
    DailyCard,
    { title: '切换影响', width, height },
    ...lines.slice(0, Math.max(1, height - 1)),
  );
}

function draftSection(
  model: DailyProfilesModel,
  width: number,
  height: number,
): React.ReactElement {
  const schedule = model.schedule;
  const draft = model.draft;
  // An unsaved draft is what the operator just typed; showing the saved value
  // next to `未保存` would describe a number that is not on screen anywhere.
  const shownSeconds =
    draft !== null && !draft.saved && draft.intervalSeconds !== ''
      ? draft.intervalSeconds
      : schedule?.intervalSeconds === null || schedule === undefined || schedule === null
        ? null
        : String(schedule.intervalSeconds);
  const interval = shownSeconds === null ? ABSENT.notReported : `${shownSeconds} 秒`;
  // Saved-ness belongs to the edit, not to the schedule: 已保存 means "this
  // value is what the daemon holds", which is exactly what a draft can break.
  const intervalTone = draft === null || draft.saved ? ('success' as const) : ('warning' as const);
  const intervalSuffix = draft === null || draft.saved ? '已保存' : '未保存';
  const draftText =
    draft === null || draft.saved
      ? '无未保存修改'
      : draft.valid
        ? draft.intervalSeconds === ''
          ? '未保存修改（空值）'
          : `未保存修改 → ${draft.intervalSeconds} 秒`
        : `无效：${draft.message ?? '输入不合法'}`;
  const draftTone =
    draft === null || draft.saved ? ('muted' as const) : draft.valid ? ('warning' as const) : ('danger' as const);
  return h(
    DailyCard,
    { title: '草稿与计划', width, height },
    h(FieldRow, {
      width,
      label: '间隔',
      value: `${interval} · ${intervalSuffix}`,
      tone: intervalTone,
    }),
    h(FieldRow, { width, label: L.draft, value: draftText, tone: draftTone }),
    h(FieldRow, {
      width,
      label: '下次',
      value:
        schedule?.nextDueAt === null || schedule === null
          ? ABSENT.notReported
          : `${clock(schedule.nextDueAt)} · 后台调度`,
      tone: 'muted',
    }),
    h(HintRow, { width, hints: ['s 编辑计划', 'Esc 取消'] }),
  );
}

function keysSection(width: number, height: number): React.ReactElement {
  const rows: readonly { readonly key: string; readonly text: string }[] = [
    { key: '↵', text: '使用此配置' },
    { key: 'a', text: '添加订阅链接' },
    { key: 'r', text: '刷新当前配置' },
    { key: 's', text: '编辑刷新计划' },
    { key: 'Tab', text: '切换区域' },
    { key: 'Esc', text: '返回列表' },
  ];
  return h(
    DailyCard,
    { title: '操作说明', width, height },
    ...rows.slice(0, Math.max(1, height - 1)).map((row) =>
      h(FieldRow, { key: row.key, width, label: row.key, value: row.text, labelWidth: 4 }),
    ),
  );
}

export function DailyProfilesScreen(props: DailyProfilesProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const body = profilesBodyRows(layout);
  const applied = model.profiles.find((row) => row.state === 'applied')?.name ?? L.none;
  const titleHint =
    model.readError === null
      ? `${String(model.profiles.length)} 个配置 · ${applied} 运行中`
      : `${L.stale} · ${model.readError}`;
  const wide = layout.mode === 'wide';
  const showDetail = wide || model.detailOpen;
  const split = wide ? splitColumns(layout) : null;

  let content: React.ReactNode;
  if (wide) {
    const left = split === null ? Math.floor(width * 0.4) : Math.max(30, Math.min(40, split.list));
    const right = width - left - 1;
    const listHeight = Math.min(Math.max(4, model.profiles.length + 3), Math.max(6, body - 6));
    content = h(
      Box,
      { flexDirection: 'row', height: body, flexShrink: 0 },
      h(
        Box,
        { flexDirection: 'column', width: left, height: body, flexShrink: 0, overflow: 'hidden' },
        listSection(model, left, listHeight),
        h(Box, { height: 1, flexShrink: 0 }),
        draftSection(model, left, 6),
        h(Box, { height: 1, flexShrink: 0 }),
        keysSection(left, 7),
        h(Box, { flexGrow: 1 }),
        h(HintRow, { width: left, hints: ['↵ 使用', 'a 添加订阅', 'i 详情'] }),
      ),
      h(Box, { width: 1, flexShrink: 0 }, h(Text, null, ' ')),
      h(
        Box,
        { flexDirection: 'column', width: right, height: body, flexShrink: 0, overflow: 'hidden' },
        detailSection(model.detail, model, right, Math.min(body - 1, 11)),
        h(Box, { height: 1, flexShrink: 0 }),
        impactSection(model.detail, model, right, Math.min(10, Math.max(5, body - 13))),
        h(Box, { flexGrow: 1 }),
        h(HintRow, { width: right, hints: ['Tab 切区域', 'Esc 返回'] }),
      ),
    );
  } else if (showDetail) {
    content = h(
      Box,
      { flexDirection: 'column', height: body, flexShrink: 0 },
      detailSection(model.detail, model, width, Math.max(4, body - 6), true),
      impactSection(model.detail, model, width, Math.max(4, body - 8)),
    );
  } else {
    // Compact keeps the list↔detail round trip: the list fills what it needs,
    // the key table explains the visible actions, and the rest stays empty
    // instead of inventing rows.
    const listHeight = Math.min(body - 6, Math.max(4, model.profiles.length + 3));
    content = h(
      Box,
      { flexDirection: 'column', height: body, flexShrink: 0 },
      listSection(model, width, listHeight),
      h(Box, { height: 1, flexShrink: 0 }),
      keysSection(width, 7),
      h(Box, { flexGrow: 1 }),
      h(HintRow, { width, hints: ['i 详情', '↵ 使用', 'a 添加订阅'] }),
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
      brandItems: [
        { label: L.profile, value: applied, tone: 'muted' },
        { label: '数量', value: `${String(model.profiles.length)} 个`, tone: 'muted' },
      ],
      title: L.pages.profiles,
      titleHint,
      titleHintTone: model.readError === null ? 'muted' : 'warning',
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
