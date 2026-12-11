/**
 * Production → daily dashboard adapters (`optimize-tui-daily-experience`,
 * task 3.1).
 *
 * The shell keeps computing its existing view models; these pure functions map
 * them onto the three approved components' models. Keeping the mapping in one
 * place has two consequences the tests rely on:
 *
 * - the production frame and a standalone render of the approved component are
 *   the same frame for the same input, so "production uses the approved
 *   component" is checkable instead of asserted;
 * - a field the daemon does not report stays `null` here instead of being
 *   filled with a plausible default.
 */

import type { ActionItem } from '../design/controls.js';
import type { OverviewModel } from '../design/pages/overview.js';
import type { ProxiesModel } from '../design/pages/proxies.js';
import type { ProfilesModel } from '../design/pages/profiles.js';
import type { ConnectionPageModel } from './models.js';
import type { DailyConnectionsModel } from '../design/daily/connections.js';
import type { DailyLogsModel } from '../design/daily/logs.js';
import type { DailyActivityModel } from '../design/daily/activity.js';
import type { DailySystemModel } from '../design/daily/system.js';
import type { ActivityPageModel, SystemPageModel } from './models.js';
import { actionLabel, groupKindText } from '../design/daily/labels.js';
import type { DailyOverviewModel } from '../design/daily/overview.js';
import type { DailyProxiesModel } from '../design/daily/proxies.js';
import type { DailyProfilesModel } from '../design/daily/profiles.js';
import type { ExitIpRecord } from '../v2/view-state.js';

export interface ActionLike {
  readonly id: string;
  readonly label: string;
  readonly accelerator: string | null;
  readonly enabled: boolean;
  readonly disabledReason: string | null;
}

/** One projection: the registry's ids and state, the Chinese label. */
export function toDailyActions(views: readonly ActionLike[]): ActionItem[] {
  return views.map((view) => ({
    id: view.id,
    label: actionLabel(view.id, view.label),
    accelerator: view.accelerator,
    enabled: view.enabled,
    disabledReason: view.enabled ? null : (view.disabledReason ?? '不可用'),
  }));
}

const ACTIVITY_STATES = new Set(['succeeded', 'failed', 'running', 'cancelled']);

function activityState(state: string): 'succeeded' | 'failed' | 'running' | 'cancelled' {
  if (ACTIVITY_STATES.has(state)) {
    return state as 'succeeded' | 'failed' | 'running' | 'cancelled';
  }
  // A queued operation is the only state that is not one of the four; it is
  // work in progress, not a success.
  return 'running';
}

export interface DailyCheckState {
  readonly status: 'idle' | 'checking' | 'done' | 'failed' | 'unsupported';
  readonly reason: string | null;
}

export interface OverviewViewInput {
  readonly now: string;
  readonly model: OverviewModel;
  /** When the daemon sampled the counters; `null` when it measures none. */
  readonly sampledAt: string | null;
  readonly check: DailyCheckState;
  /** The measured exit, including the region only its own source reported. */
  readonly exit: ExitIpRecord | null;
  readonly sampleStale: boolean;
}

/**
 * The measured exit, or — when there is none yet — the reason. `checking` and
 * `unsupported` are different sentences and both are shown: a screen that says
 * “不可得” while the check is running is as wrong as one that calls an old
 * value fresh.
 */
function egressView(input: OverviewViewInput): DailyOverviewModel['egress'] {
  const record = input.exit;
  const checking = input.check.status === 'checking';
  const region = record?.region ?? null;
  const unavailable =
    input.check.status === 'unsupported'
      ? '后台不支持强制新鲜检测，请升级后台'
      : input.check.status === 'failed'
        ? (input.check.reason ?? '检测失败')
        : null;
  return {
    ip: record === null ? null : input.model.egress?.ip ?? null,
    region:
      region === null
        ? null
        : {
            country: region.country ?? '',
            city: region.city,
            source: region.sourceId,
            approximate: region.approximate,
          },
    source: record?.sourceId ?? null,
    target: record?.target ?? null,
    checkedAt: record?.checkedAt ?? null,
    stale: record === null ? false : input.model.egress?.stale === true,
    sourcesDisagree: input.model.egress?.sourcesDisagree === true,
    checking,
    unavailableReason: unavailable,
  };
}

export function dailyOverviewView(input: OverviewViewInput): DailyOverviewModel {
  const model = input.model;
  return {
    now: input.now,
    profile: model.profile,
    daemon: model.daemon,
    core: model.core,
    mode: model.mode,
    tun: model.tun,
    ports: model.ports,
    traffic: {
      uploadBps: model.traffic.uploadBps,
      downloadBps: model.traffic.downloadBps,
      connections: model.traffic.connections,
      measured: model.traffic.measured,
      sampledAt: input.sampledAt,
      // Three missed periods at a five-second cadence: the daemon stopped
      // publishing, so the number on screen is a measurement, not "now".
      old:
        input.sampledAt !== null &&
        Number.isFinite(Date.parse(input.sampledAt)) &&
        Date.parse(input.now) - Date.parse(input.sampledAt) > 15_000,
    },
    quota: model.quota,
    refresh: model.refresh,
    proxy: model.proxy,
    egress: egressView(input),
    issues: model.issues.map((issue) => ({
      id: issue.id,
      tone: issue.tone,
      text: issue.text,
    })),
    activity: model.activity.map((entry) => ({
      kind: entry.kind,
      state: activityState(entry.state),
      at: entry.at,
    })),
    loading: model.loading === true,
    readError: model.loading === true ? null : input.sampleStale ? '读取失败，显示上次成功快照' : null,
  };
}

export interface ProxiesGroupView {
  readonly name: string;
  readonly kind: string;
  readonly count: number;
  readonly current: boolean;
  readonly focused: boolean;
}

export interface ProxiesViewInput {
  readonly model: ProxiesModel;
  readonly groups: readonly ProxiesGroupView[];
  readonly focusedNodeKey: string | null;
}

export function dailyProxiesView(input: ProxiesViewInput): DailyProxiesModel {
  const model = input.model;
  return {
    group: {
      name: model.group.name,
      type: model.group.type,
      currentKey: model.group.currentKey,
      currentName: model.group.currentName,
      manual: model.group.manual,
      nodeCount: model.group.nodeCount,
    },
    groups: input.groups,
    nodes: model.nodes.map((node) => ({
      key: node.key,
      name: node.name,
      delayMs: node.delayMs,
      status: node.status,
      checkedAt: node.checkedAt,
      stale: node.stale === true,
    })),
    focusedNodeKey: input.focusedNodeKey,
    testedAt: model.testedAt,
    stale: model.stale,
    error: model.error,
    round:
      model.round === null
        ? null
        : {
            state: model.round.state,
            scope: model.round.scope,
            elapsedMs: model.round.elapsedMs,
          },
    capability: model.capability,
    controls: model.controls,
    loading: false,
  };
}

export interface ConnectionsViewInput {
  readonly model: ConnectionPageModel;
  readonly detailOpen: boolean;
}

/**
 * A connection row keeps the four facts the page is built on. `null` is a
 * missing fact, not zero: a daemon that reports no counters must not look like
 * a connection that transferred nothing.
 */
export function dailyConnectionsView(input: ConnectionsViewInput): DailyConnectionsModel {
  const model = input.model;
  return {
    rows: model.rows.map((row) => ({
      key: row.key,
      target: row.host !== '' ? row.host : row.destination !== '' ? row.destination : null,
      rule: row.rule === '' ? null : row.rule,
      proxy: row.chains.length === 0 ? null : (row.chains.at(-1) ?? null),
      chain: row.chains,
      downloadBytes: row.trafficReported ? row.download : null,
      uploadBytes: row.trafficReported ? row.upload : null,
    })),
    total: model.total,
    filter: model.filter,
    focusedKey: model.selectedKey,
    loadedAt: model.loadedAt,
    stale: model.stale,
    error: model.error,
    loading: model.loading,
    detailOpen: input.detailOpen,
    readError: model.error !== null && model.rows.length > 0 ? model.error : null,
  };
}

export interface LogsViewInput {
  readonly model: {
    readonly rows: readonly { readonly time: string; readonly type: string; readonly payload: string }[];
    readonly filter: string;
    readonly paused: boolean;
    readonly following: boolean;
    readonly total: number;
    readonly offset: number;
    readonly loadedAt: string | null;
    readonly error: string | null;
    readonly streamError: string | null;
  };
  readonly viewCleared: boolean;
}

export function dailyLogsView(input: LogsViewInput): DailyLogsModel {
  const model = input.model;
  return {
    rows: model.rows,
    filter: model.filter,
    paused: model.paused,
    following: model.following,
    total: model.total,
    offset: model.offset,
    loadedAt: model.loadedAt,
    readError: model.error,
    streamError: model.streamError,
    viewCleared: input.viewCleared,
  };
}

export interface ActivityViewInput {
  readonly model: ActivityPageModel;
  /** `null` when the daemon did not report a retained total. */
  readonly total: number | null;
  readonly page: { readonly index: number; readonly hasNext: boolean; readonly hasPrevious: boolean };
  readonly loading: boolean;
}

/**
 * Newest first, always. The daemon's page order is an implementation detail;
 * the screen's promise is "the most recent first", so the sort happens here.
 */
export function dailyActivityView(input: ActivityViewInput): DailyActivityModel {
  // `Array.prototype.sort` is stable: equal timestamps keep the daemon's own
  // order instead of flipping rows the operator is looking at.
  const sorted = [...input.model.operations].sort((left, right) => {
    const at = Date.parse(right.acceptedAt) - Date.parse(left.acceptedAt);
    return Number.isFinite(at) ? at : 0;
  });
  return {
    rows: sorted,
    total: input.total,
    filter: input.model.filter,
    // The app's cursor may name the pre-sort first row; after sorting, that id
    // still exists, but a missing one must not leave the window on the oldest
    // operation. Fall back to the newest row the list actually shows.
    focusedId: sorted.some((row) => row.operationId === input.model.selectedId)
      ? input.model.selectedId
      : (sorted[0]?.operationId ?? null),
    detailOpen: input.model.detailOpen,
    loadedAt: input.model.loadedAt,
    readError: input.model.error,
    loading: input.loading,
    page: input.page,
  };
}

export interface SystemViewInput {
  readonly model: SystemPageModel;
}

export function dailySystemView(input: SystemViewInput): DailySystemModel {
  const model = input.model;
  const state =
    model.core.state === 'running' ||
    model.core.state === 'stopped' ||
    model.core.state === 'recovering'
      ? model.core.state
      : 'unknown';
  return {
    core: { state, version: model.core.version },
    network: {
      mode: model.network.mode,
      tun: model.network.tun,
      mixedPort: model.network.mixedPort,
      exitIp: model.network.exitIp,
    },
    settings: {
      modeDraft: model.settings.modeDraft,
      modeSaved: model.settings.modeSaved,
      pendingRestart: model.settings.pendingRestart,
      revision: model.settings.revision,
      pendingOperations: model.settings.pendingOperations,
      diskUsedBytes: model.settings.diskUsedBytes,
      diskFreeBytes: model.settings.diskFreeBytes,
      loadedAt: model.settings.loadedAt,
    },
    service: model.service,
    instance: { backend: model.instance.backend, instanceId: model.instance.instanceId },
    doctor: model.doctor,
    problem: model.problem,
    loading: model.loading,
  };
}

export interface ProfilesViewInput {
  readonly model: ProfilesModel;
  readonly now: string;
  readonly detailOpen: boolean;
  readonly focusedProfileId: string | null;
}

function overrideText(detail: ProfilesModel['detail']): string | null {
  if (detail === null) return null;
  const override = detail.override;
  const conventionalScript = override.conventionalScript;
  if (!override.bound && !conventionalScript?.enabled) return '未绑定';
  const kind = override.kind === 'script' ? '脚本' : override.kind === 'mixin' ? 'mixin' : 'plain';
  const conventional = conventionalScript?.enabled
    ? ` · ${conventionalScript.file}${conventionalScript.readable ? '（已启用）' : '（不可读取）'}`
    : '';
  const follow =
    override.follow === null || override.follow === undefined
      ? ''
      : override.follow.enabled
        ? ` · 跟随源文件${override.follow.drifted ? '（已变更）' : ''}`
        : '';
  return `${kind} · 已绑定${conventional}${follow}`;
}

export function dailyProfilesView(input: ProfilesViewInput): DailyProfilesModel {
  const model = input.model;
  const detail = model.detail;
  return {
    now: input.now,
    profiles: model.profiles.map((row) => ({
      profileId: row.profileId,
      name: row.name,
      sourceKind: row.sourceKind,
      state: row.state,
    })),
    schedule:
      model.detail === null
        ? null
        : {
            intervalSeconds: model.detail.schedule.intervalSeconds,
            nextDueAt: model.detail.schedule.nextDueAt,
          },
    draft:
      model.draft === null
        ? null
        : {
            intervalSeconds: model.draft.intervalSeconds,
            saved: model.draft.saved,
            valid: model.draft.valid,
            message: model.draft.message,
          },
    focusedProfileId: input.focusedProfileId,
    detail:
      detail === null
        ? null
        : {
            profileId: detail.profileId,
            name: detail.name,
            sourceKind: detail.sourceKind,
            state: detail.state,
            quota: detail.quota,
            refresh:
              detail.refresh === null
                ? null
                : {
                    lastAt: detail.refresh.lastAt,
                    nextAt: detail.refresh.nextAt,
                    ok: detail.refresh.ok,
                  },
            overrideText: overrideText(detail),
            activation:
              detail.activation === null
                ? null
                : {
                    effect: detail.activation.effect,
                    reasons: detail.activation.reasons,
                    targetGenerationId: detail.activation.targetGenerationId,
                    expectedRevision: detail.activation.expectedRevision,
                    stale: detail.activation.stale,
                  },
            validation: detail.validation,
            generation:
              detail.savedGenerationId === null && detail.activeGenerationId === null
                ? null
                : {
                    id: detail.activeGenerationId ?? detail.savedGenerationId ?? '',
                    createdAt: null,
                  },
          },
    detailOpen: input.detailOpen,
    readError: model.readError,
    loading: false,
  };
}

/** Chinese nav labels for the three integrated pages. */
export function groupKindOf(type: string): string {
  return groupKindText(type);
}

/** Group rows for the proxies page from the shell's group table. */
export function proxiesGroups(input: {
  readonly groups: Readonly<Record<string, unknown>>;
  readonly current: string;
}): ProxiesGroupView[] {
  return Object.entries(input.groups).map(([name, raw]) => {
    const config = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const all = Array.isArray(config['all']) ? config['all'] : [];
    const type = typeof config['type'] === 'string' ? config['type'] : 'unknown';
    return {
      name,
      kind: groupKindText(type),
      count: all.length,
      current: name === input.current,
      focused: false,
    };
  });
}
