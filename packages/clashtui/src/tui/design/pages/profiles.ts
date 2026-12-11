/**
 * Fixed-data Profiles prototype (task 2.3).
 *
 * Wide screens show list and detail side by side; compact and narrow use a
 * list↔detail round trip (`detailOpen`). Three states are always distinguishable:
 *
 * - a draft (`draft: …`) and whether it was saved;
 * - the profile's own state: applied / saved_pending_start / saved;
 * - the activation plan: what `Use` would cost *before* it is pressed.
 *
 * The component has no save path. Esc and Cancel are page navigation here, and
 * the only thing that could persist a draft is the explicit `Save` action the
 * caller passes in.
 */

import * as React from 'react';

import { splitColumns, type FrameLayout } from '../../layout.js';
import type { TuiTokens } from '../tokens.js';
import {
  EmptyState,
  Line,
  SectionCard,
  SplitPane,
  StatusBadge,
  StatusStrip,
  Table,
  type NavigationItem,
} from '../primitives.js';
import {
  Button,
  ConfirmDialog,
  InlineFeedback,
  type ActionItem,
} from '../controls.js';
import {
  PageScreen,
  expiresText,
  fillBudget,
  formatBytes,
  quotaText,
  refreshText,
  shortDate,
  shortTime,
  type ScreenBanner,
} from './shared.js';

const h = React.createElement;

export type ProfileState =
  | 'applied'
  | 'unconfirmed'
  | 'saved_pending_start'
  | 'saved';

export type ActivationEffect = 'reload' | 'restart' | 'pending_start' | 'blocked' | 'unknown';

export interface ProfileRow {
  readonly profileId: string;
  readonly name: string;
  readonly sourceKind: 'url' | 'file';
  readonly state: ProfileState;
  /**
   * True only for the profile the daemon reports as active.
   *
   * `state === 'applied'` is that profile's own last apply outcome, so several
   * profiles can carry it at once after a switch; it never means "is active now".
   */
  readonly active: boolean;
  readonly revision: number;
}

export interface ProfileDetailModel extends ProfileRow {
  readonly savedGenerationId: string | null;
  readonly activeGenerationId: string | null;
  readonly quota: {
    readonly usedBytes: number | null;
    readonly totalBytes: number | null;
    readonly expiresAt: string | null;
  } | null;
  readonly refresh: {
    readonly lastAt: string | null;
    readonly nextAt: string | null;
    readonly ok: boolean;
    readonly message: string | null;
  } | null;
  readonly override: {
    readonly kind: 'plain' | 'script' | 'mixin';
    readonly bound: boolean;
    readonly assetId: string | null;
    readonly conventionalScript?: {
      readonly enabled: boolean;
      readonly file: string;
      readonly readable: boolean;
    } | null;
    readonly scriptApply?: {
      readonly profileId: string | null;
      readonly state: 'idle' | 'in_sync' | 'applied' | 'pending_restart' | 'pending_start' | 'failed';
      readonly digest: string | null;
      readonly stage: 'read' | 'build' | 'precheck' | 'apply' | 'conflict' | null;
      readonly code: string | null;
      readonly message: string | null;
      readonly updatedAt: string | null;
    } | null;
    readonly follow?: {
      readonly enabled: boolean;
      readonly path: string | null;
      readonly drifted: boolean;
      readonly unreadable: boolean;
    } | null;
  };
  readonly schedule: {
    readonly enabled: boolean;
    readonly intervalSeconds: number | null;
    readonly nextDueAt: string | null;
  };
  readonly activation: {
    readonly effect: ActivationEffect;
    readonly reasons: readonly string[];
    readonly targetGenerationId: string | null;
    readonly expectedRevision: number;
    /** The plan was computed against an older revision and must be re-read. */
    readonly stale: boolean;
  };
  readonly validation: { readonly ok: boolean; readonly message: string | null };
}

export interface ProfileDraft {
  readonly intervalSeconds: string;
  readonly saved: boolean;
  readonly valid: boolean;
  readonly message: string | null;
}

export interface ProfilesModel {
  readonly profiles: readonly ProfileRow[];
  readonly detail: ProfileDetailModel | null;
  readonly draft: ProfileDraft | null;
  readonly readError: string | null;
  readonly confirm: {
    readonly open: boolean;
    readonly title: string;
    readonly question: string;
    readonly impacts: readonly string[];
    readonly confirmLabel: string;
    readonly confirmFocused: boolean;
  } | null;
}

export interface ProfilesProps {
  readonly layout: FrameLayout;
  readonly tokens: TuiTokens;
  readonly model: ProfilesModel;
  readonly navigation: readonly NavigationItem[];
  readonly focusedNavId: string | null;
  readonly selectorOpen?: boolean;
  readonly banner?: ScreenBanner | null;
  readonly actions: readonly ActionItem[];
  readonly focusedActionId: string | null;
  readonly focusedProfileId: string | null;
  /** Compact/narrow round trip: true renders the detail instead of the list. */
  readonly detailOpen?: boolean;
  readonly feedback?: {
    readonly tone: 'success' | 'warning' | 'danger' | 'muted';
    readonly text: string;
  } | null;
}

function stateLabel(state: ProfileState): string {
  switch (state) {
    case 'applied':
      return 'applied';
    case 'unconfirmed':
      return 'unconfirmed';
    case 'saved_pending_start':
      return 'pending start';
    default:
      return 'saved';
  }
}

function stateTone(state: ProfileState): 'success' | 'warning' | 'muted' {
  if (state === 'applied') return 'success';
  if (state === 'unconfirmed' || state === 'saved_pending_start') return 'warning';
  return 'muted';
}

function effectTone(effect: ActivationEffect): 'success' | 'warning' | 'danger' | 'muted' {
  switch (effect) {
    case 'reload':
      return 'success';
    case 'pending_start':
    case 'restart':
      return 'warning';
    case 'blocked':
      return 'danger';
    default:
      return 'muted';
  }
}

function effectSentence(effect: ActivationEffect): string {
  switch (effect) {
    case 'reload':
      return 'Use switches this profile with a reload';
    case 'restart':
      return 'Use restarts the core';
    case 'pending_start':
      return 'Use saves it; it starts with the next service start';
    case 'blocked':
      return 'Use is blocked until the reason is resolved';
    default:
      return 'Use must be confirmed: the effect is unknown';
  }
}

interface Card {
  readonly rows: number;
  readonly node: React.ReactNode;
}

/** List pane: name, state and revision; bounded rows. */
function listPane(props: ProfilesProps, width: number, height: number): React.ReactElement {
  const { model } = props;
  if (model.profiles.length === 0) {
    return h(EmptyState, {
      title: 'no profiles yet',
      hint: 'import a profile from a URL or a local file',
      width,
    });
  }
  return h(Table<ProfileRow>, {
    width,
    height,
    columns: [
      { header: 'profile', width: Math.max(10, width - 22) },
      { header: 'state', width: 14 },
      { header: 'rev', width: 4, align: 'right' },
    ],
    rows: model.profiles,
    rowKey: (row) => row.profileId,
    cells: (row) => [row.name, stateLabel(row.state), String(row.revision)],
    focusedKey: props.focusedProfileId,
    activeKey: model.profiles.find((row) => row.active)?.profileId ?? null,
  });
}

function identityCard(
  detail: ProfileDetailModel,
  width: number,
  mode: FrameLayout['mode'],
): Card {
  const lines: React.ReactNode[] = [
    h(Line, { key: 'source', tone: 'muted', width: Math.max(1, width - 2) },
      `source: ${detail.sourceKind} · revision ${String(detail.revision)}`),
  ];
  if (mode === 'wide') {
    lines.push(
      h(Line, { key: 'saved', tone: 'muted', width: Math.max(1, width - 2) },
        `saved generation: ${detail.savedGenerationId ?? 'none'}`),
      h(Line, {
        key: 'active',
        tone: detail.activeGenerationId === null ? 'muted' : 'active',
        width: Math.max(1, width - 2),
      }, `active generation: ${detail.activeGenerationId ?? 'not applied'}`),
    );
  } else if (mode === 'compact') {
    lines.push(
      h(Line, {
        key: 'active',
        tone: detail.activeGenerationId === null ? 'muted' : 'active',
        width: Math.max(1, width - 2),
      }, `active generation: ${detail.activeGenerationId ?? 'not applied'}`),
    );
  }
  return {
    rows: 3 + lines.length,
    node: h(
      SectionCard,
      {
        title: `Profile ${detail.name}`,
        width,
        rows: 3 + lines.length,
        badge: h(StatusBadge, { tone: stateTone(detail.state), label: stateLabel(detail.state) }),
      },
      ...lines,
    ),
  };
}

function quotaCard(detail: ProfileDetailModel, width: number): Card {
  // Same vocabulary as Overview: a local file has no quota by definition (`n/a`),
  // a subscription that reports none is `not reported`. `unknown` is not a
  // statement about a quota at all.
  const source = detail.sourceKind;
  const quota = quotaText(detail.quota, source);
  const refresh = refreshText(detail.refresh, source);
  const lines = [
    h(Line, { key: 'quota', tone: 'text', width: Math.max(1, width - 2) }, `quota: ${quota}`),
    h(Line, { key: 'expires', tone: 'muted', width: Math.max(1, width - 2) },
      `expires: ${expiresText(detail.quota, source)}`),
    h(Line, {
      key: 'refresh',
      tone: detail.refresh === null ? 'muted' : detail.refresh.ok ? 'success' : 'danger',
      width: Math.max(1, width - 2),
    }, `refresh: ${refresh}`),
  ];
  return {
    rows: 3 + lines.length,
    node: h(SectionCard, { title: 'Quota & Refresh', width, rows: 3 + lines.length }, ...lines),
  };
}

function activationCard(props: ProfilesProps, detail: ProfileDetailModel, width: number): Card {
  const plan = detail.activation;
  const useAction = props.actions.find((action) => action.id === 'profile.use');
  const lines: React.ReactNode[] = [
    h(Line, { key: 'effect', tone: effectTone(plan.effect), width: Math.max(1, width - 2) },
      effectSentence(plan.effect)),
    ...plan.reasons.slice(0, 3).map((reason, index) =>
      h(Line, { key: `reason-${String(index)}`, tone: 'warning', width: Math.max(1, width - 2) }, `! ${reason}`),
    ),
    h(Line, { key: 'identity', tone: 'muted', width: Math.max(1, width - 2) },
      `revision ${String(plan.expectedRevision)} · generation ${plan.targetGenerationId ?? 'none'}`),
  ];
  if (plan.stale) {
    lines.push(
      h(Line, { key: 'stale', tone: 'danger', width: Math.max(1, width - 2) },
        'plan is stale: re-read before Use'),
    );
  }
  lines.push(
    h(Button, {
      key: 'use',
      label: useAction?.label ?? 'Use profile',
      accelerator: useAction?.accelerator ?? null,
      focused: props.focusedActionId === 'profile.use',
      enabled: useAction?.enabled ?? true,
      disabledReason: useAction?.disabledReason ?? null,
      width: Math.max(1, width - 2),
    }),
  );
  return {
    rows: 3 + lines.length,
    node: h(
      SectionCard,
      {
        title: 'Activation plan',
        width,
        rows: 3 + lines.length,
        badge: h(StatusBadge, { tone: effectTone(plan.effect), label: plan.effect }),
      },
      ...lines,
    ),
  };
}

function overrideScheduleCard(props: ProfilesProps, detail: ProfileDetailModel, width: number): Card {
  const draft = props.model.draft;
  const saveAction = props.actions.find((action) => action.id === 'profile.save');
  const follow = detail.override.follow ?? null;
  // Only an enabled follow earns a row: with nothing to follow there is no drift
  // to report, and the approved layout stays exactly as reviewed.
  const followLine =
    follow === null || !follow.enabled
      ? null
      : follow.unreadable
        ? `follow: ${follow.path ?? '?'} (unreadable)`
        : follow.drifted
          ? `follow: ${follow.path ?? '?'} (changed)`
          : `follow: ${follow.path ?? '?'} (in sync)`;
  const conventionalScript = detail.override.conventionalScript ?? null;
  const conventionalScriptLine = conventionalScript?.enabled
    ? `script: ${conventionalScript.file} (${conventionalScript.readable ? 'enabled' : 'unreadable'})`
    : null;
  const scriptApply = detail.override.scriptApply ?? null;
  const scriptApplyLine = scriptApply === null || scriptApply.state === 'idle' || scriptApply.state === 'in_sync'
    ? null
    : scriptApply.state === 'pending_restart'
      ? 'script apply: pending core restart'
      : scriptApply.state === 'pending_start'
        ? 'script apply: pending core start'
        : scriptApply.state === 'failed'
          ? `script apply: failed at ${scriptApply.stage ?? 'apply'}${scriptApply.message === null ? '' : ` · ${scriptApply.message}`}`
          : 'script apply: applied';
  const lines: React.ReactNode[] = [
    h(Line, { key: 'override', tone: 'muted', width: Math.max(1, width - 2) },
      `override: ${detail.override.kind}${detail.override.bound ? ` (${detail.override.assetId ?? 'bound'})` : ' (not bound)'}`),
    ...(conventionalScriptLine === null
      ? []
      : [
          h(Line, {
            key: 'conventional-script',
            tone: conventionalScript?.readable ? 'muted' : 'warning',
            width: Math.max(1, width - 2),
          }, conventionalScriptLine),
        ]),
    ...(scriptApplyLine === null
      ? []
      : [
          h(Line, {
            key: 'script-apply',
            tone: scriptApply?.state === 'applied' ? 'muted' : 'warning',
            width: Math.max(1, width - 2),
          }, scriptApplyLine),
        ]),
    ...(followLine === null
      ? []
      : [
          h(Line, {
            key: 'follow',
            tone: follow !== null && (follow.drifted || follow.unreadable) ? 'warning' : 'muted',
            width: Math.max(1, width - 2),
          }, followLine),
        ]),
    h(Line, {
      key: 'schedule',
      tone: detail.schedule.enabled ? 'text' : 'muted',
      width: Math.max(1, width - 2),
    }, `schedule: ${detail.schedule.enabled ? `every ${String(detail.schedule.intervalSeconds ?? '?')}s` : 'disabled'} · next ${shortTime(detail.schedule.nextDueAt)}`),
  ];
  if (draft === null) {
    lines.push(h(Line, { key: 'nodraft', tone: 'muted', width: Math.max(1, width - 2) }, 'draft: none'));
  } else {
    lines.push(
      h(Line, {
        key: 'draft',
        tone: draft.valid ? 'warning' : 'danger',
        width: Math.max(1, width - 2),
      }, `draft: ${draft.intervalSeconds}s (${draft.saved ? 'saved, not applied' : 'unsaved'})`),
    );
    if (draft.message !== null) {
      lines.push(
        h(Line, { key: 'draftmsg', tone: draft.valid ? 'muted' : 'danger', width: Math.max(1, width - 2) },
          draft.message),
      );
    }
  }
  lines.push(
    h(Button, {
      key: 'save',
      label: saveAction?.label ?? 'Save schedule',
      accelerator: saveAction?.accelerator ?? null,
      focused: props.focusedActionId === 'profile.save',
      enabled: (saveAction?.enabled ?? true) && draft !== null && draft.valid,
      disabledReason:
        saveAction?.disabledReason ??
        (draft === null ? 'no draft to save' : draft.valid ? null : 'draft is invalid'),
      width: Math.max(1, width - 2),
    }),
    h(Line, { key: 'esc', tone: 'muted', width: Math.max(1, width - 2) },
      'Esc cancels and keeps the saved value'),
  );
  return {
    rows: 3 + lines.length,
    node: h(SectionCard, { title: 'Override & Schedule', width, rows: 3 + lines.length }, ...lines),
  };
}

function detailPane(props: ProfilesProps, width: number, height: number): React.ReactElement {
  const { model, layout } = props;
  if (model.confirm !== null && model.confirm.open) {
    return h(ConfirmDialog, {
      title: model.confirm.title,
      question: model.confirm.question,
      impacts: model.confirm.impacts,
      confirmLabel: model.confirm.confirmLabel,
      confirmFocused: model.confirm.confirmFocused,
      width,
    });
  }
  if (model.detail === null) {
    return h(EmptyState, {
      title: 'select a profile to see its plan',
      hint: 'Enter opens the detail; Esc returns to the list',
      width,
    });
  }
  const detail = model.detail;
  const identity = identityCard(detail, width, layout.mode);
  const quota = quotaCard(detail, width);
  const activation = activationCard(props, detail, width);
  const override = overrideScheduleCard(props, detail, width);
  // The plan matters most on a small screen: quota and override can be dropped.
  const ordered =
    layout.mode === 'narrow'
      ? [identity, activation, override, quota]
      : layout.mode === 'compact'
        ? [identity, activation, quota, override]
        : [identity, quota, activation, override];
  const filled = fillBudget(
    ordered,
    Math.max(1, height - (layout.mode === 'wide' ? 0 : 1)),
  );
  return h(
    React.Fragment,
    null,
    ...(layout.mode === 'wide'
      ? []
      : [h(Line, { key: 'hint', tone: 'muted', width }, 'detail · Esc returns to the list')]),
    ...filled.nodes,
  );
}

export function ProfilesScreen(props: ProfilesProps): React.ReactElement {
  const { layout, model } = props;
  const width = layout.contentColumns;
  const content = layout.regions.content;
  const wide = layout.mode === 'wide';
  const split = splitColumns(layout);
  const detailOnly = !wide && props.detailOpen === true;

  const brand = wide
    ? h(StatusStrip, {
        width,
        items: [
          { label: 'profiles', value: String(model.profiles.length) },
          { label: 'active', value: model.profiles.find((row) => row.active)?.name ?? 'none' },
          { label: 'draft', value: model.draft === null ? 'none' : model.draft.saved ? 'saved' : 'unsaved' },
        ],
      })
    : h(StatusStrip, {
        width,
        prefix: 'Profiles',
        items: [
          { label: 'profiles', value: String(model.profiles.length) },
          { label: 'draft', value: model.draft === null ? 'none' : model.draft.saved ? 'saved' : 'unsaved' },
        ],
      });

  const body = split !== null
    ? h(SplitPane, {
        split,
        list: listPane(props, split.list, content),
        detail: detailPane(props, split.detail, content),
      })
    : detailOnly
      ? detailPane(props, width, content)
      : listPane(props, width, content);

  return h(
    PageScreen,
    {
      layout,
      tokens: props.tokens,
      navigation: props.navigation,
      activePage: 'profiles',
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
    body,
    ...(model.readError === null
      ? []
      : [h(Line, { key: 'read-error', tone: 'danger', width }, `read failed: ${model.readError}`)]),
  );
}
