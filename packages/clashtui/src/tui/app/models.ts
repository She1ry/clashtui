/**
 * Production view models for the redesigned shell (tasks 5.1–5.4).
 *
 * Pure mapping: daemon replies go in, screen props come out. No request is
 * issued here, so a test can pin every mapping without a backend, and the app
 * decides when to read.
 */

import type { ActivationEffect, CoreState } from '../../application/activation.js';
import type { OverviewModel } from '../design/pages/overview.js';
import type { ProxiesModel, ProxyNodeView } from '../design/pages/proxies.js';
import type {
  ProfileDetailModel,
  ProfileDraft,
  ProfileRow,
  ProfileState,
  ProfilesModel,
} from '../design/pages/profiles.js';
import type { LatencyRow, ProfileDetail } from '../v2/workflows.js';
import type { TuiProfileSummary } from '../ipc-view-model.js';

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isoOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

// ------------------------------------------------------------------- status

export type ApplyKind =
  | 'saved'
  | 'applied'
  | 'saved_pending_start'
  | 'pending_restart'
  | 'unconfirmed'
  | 'recovery_required';

export interface StatusProfile {
  readonly profileId: string;
  readonly name: string;
  readonly apply: ApplyKind;
  readonly savedGenerationId: string | null;
}

export interface StatusRead {
  readonly revision: number;
  readonly activeProfileId: string | null;
  readonly activeGenerationId: string | null;
  readonly pendingOperations: number;
  readonly runningOperations: number;
  readonly recoveryBlocked: boolean;
  readonly recoveryReason: string | null;
  readonly mixedPort: number | null;
  /**
   * Core state from the daemon's read-only status. `null` means the daemon did
   * not report it (an older daemon); `'unknown'` means it reported uncertainty.
   * The two are different claims and must not collapse into one.
   */
  readonly coreState: CoreState | null;
  /** Kernel version, or `null` when the daemon could not obtain one. */
  readonly coreVersion: string | null;
  /**
   * Measured throughput, or `null` when the daemon measures none. Inside a
   * sample a `null` rate means "two counters are needed and only one exists
   * yet", which is a different statement from "nothing was measured".
   */
  readonly traffic: {
    readonly uploadBps: number | null;
    readonly downloadBps: number | null;
    /** When the daemon sampled the counters; `null` when it does not report it. */
    readonly sampledAt: string | null;
  } | null;
  /** Instance filesystem usage, or `null` when the daemon did not report it. */
  readonly disk: {
    readonly usedBytes: number;
    readonly freeBytes: number;
  } | null;
  readonly profiles: readonly StatusProfile[];
}

const APPLY_KINDS: readonly ApplyKind[] = [
  'saved',
  'applied',
  'saved_pending_start',
  'pending_restart',
  'unconfirmed',
  'recovery_required',
];

export function readStatus(status: unknown): StatusRead {
  const root = record(status) ?? {};
  const state = record(root['state']) ?? {};
  const daemon = record(root['daemon']) ?? {};
  const recovery = record(root['recovery']) ?? {};
  const instance = record(root['instance']) ?? {};
  const endpoints = record(instance['endpoints']) ?? {};
  const core = record(root['core']) ?? {};
  const profiles = Array.isArray(root['profiles'])
    ? root['profiles']
        .map((entry) => {
          const profile = record(entry);
          if (profile === null) return null;
          const id = text(profile['profileId']);
          const name = text(profile['name']);
          if (id === null || name === null) return null;
          const apply = text(profile['apply']);
          return {
            profileId: id,
            name,
            apply:
              apply !== null && (APPLY_KINDS as readonly string[]).includes(apply)
                ? (apply as ApplyKind)
                : 'saved',
            savedGenerationId: isoOrNull(profile['savedGenerationId']),
          };
        })
        .filter((entry): entry is StatusProfile => entry !== null)
    : [];
  return {
    revision: numberOrNull(state['revision']) ?? 0,
    activeProfileId: text(state['activeProfileId']),
    activeGenerationId: text(state['activeGenerationId']),
    pendingOperations: numberOrNull(daemon['pendingOperations']) ?? 0,
    runningOperations: numberOrNull(daemon['runningOperations']) ?? 0,
    recoveryBlocked: recovery['blocked'] === true,
    recoveryReason: text(recovery['reason']),
    mixedPort: numberOrNull(endpoints['mixedPort']),
    coreState: coreStateOf(core['state']),
    coreVersion: text(core['version']),
    traffic: trafficOf(root['traffic']),
    disk: diskOf(root['disk']),
    profiles,
  };
}

/**
 * A missing `core.state` is "this daemon does not report it" (`null`), while an
 * unrecognized value is a reported uncertainty (`'unknown'`). Collapsing the two
 * is what made an unavailable field look like a broken core.
 */
function diskOf(value: unknown): StatusRead['disk'] {
  const disk = record(value);
  if (disk === null) return null;
  const usedBytes = nonNegative(disk['usedBytes']);
  const freeBytes = nonNegative(disk['freeBytes']);
  if (usedBytes === null || freeBytes === null) return null;
  return { usedBytes, freeBytes };
}

function trafficOf(value: unknown): StatusRead['traffic'] {
  const traffic = record(value);
  if (traffic === null) return null;
  const sampledAt = traffic['sampledAt'];
  return {
    uploadBps: nonNegative(traffic['uploadBps']),
    downloadBps: nonNegative(traffic['downloadBps']),
    sampledAt: typeof sampledAt === 'string' && sampledAt !== '' ? sampledAt : null,
  };
}

function nonNegative(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value;
}

function coreStateOf(value: unknown): CoreState | null {
  const raw = text(value);
  if (raw === null) return null;
  return raw === 'running' || raw === 'stopped' || raw === 'recovering' || raw === 'unknown'
    ? raw
    : 'unknown';
}

/** Issues that belong in the global banner rather than a page notice. */
export function statusIssues(
  status: StatusRead,
  error: { readonly message: string } | null,
): readonly { readonly id: string; readonly tone: 'danger' | 'warning'; readonly text: string }[] {
  const issues: { id: string; tone: 'danger' | 'warning'; text: string }[] = [];
  if (error !== null) {
    issues.push({ id: 'offline', tone: 'danger', text: `daemon offline: ${error.message}` });
  }
  if (status.recoveryBlocked) {
    issues.push({
      id: 'recovery',
      tone: 'danger',
      text: `recovery required${status.recoveryReason === null ? '' : `: ${status.recoveryReason}`}`,
    });
  }
  for (const profile of status.profiles) {
    if (profile.apply === 'recovery_required') {
      issues.push({
        id: `recovery-${profile.profileId}`,
        tone: 'danger',
        text: `${profile.name} needs recovery`,
      });
    }
    if (profile.apply === 'pending_restart') {
      issues.push({
        id: `restart-${profile.profileId}`,
        tone: 'warning',
        text: `restart required to apply ${profile.name}`,
      });
    }
  }
  return issues;
}

// ----------------------------------------------------------------- overview

export interface PlanView {
  readonly effect: ActivationEffect;
  readonly reasons: readonly { readonly code: string; readonly message: string }[];
  readonly impacts: readonly string[];
  readonly coreState: 'running' | 'stopped' | 'recovering' | 'unknown';
  readonly current: {
    readonly mode: string | null;
    readonly mixedPort: number | null;
    readonly httpPort: number | null;
    readonly socksPort: number | null;
    readonly tun: boolean | null;
  } | null;
  readonly targetGenerationId: string | null;
  readonly expectedRevision: number;
}

export function planView(value: unknown): PlanView | null {
  const root = record(value);
  if (root === null) return null;
  const effect = text(root['effect']);
  const core = text(root['coreState']);
  const reasons = Array.isArray(root['reasons'])
    ? root['reasons'].map((entry) => {
        const reason = record(entry);
        return {
          code: text(reason?.['code']) ?? 'unknown',
          message: text(reason?.['message']) ?? '',
        };
      })
    : [];
  const current = record(root['current']);
  return {
    effect:
      effect === 'reload' ||
      effect === 'restart' ||
      effect === 'pending_start' ||
      effect === 'blocked' ||
      effect === 'unknown'
        ? effect
        : 'unknown',
    reasons,
    impacts: Array.isArray(root['impacts'])
      ? root['impacts'].filter((entry): entry is string => typeof entry === 'string')
      : [],
    coreState:
      core === 'running' || core === 'stopped' || core === 'recovering' ? core : 'unknown',
    current:
      current === null
        ? null
        : {
            mode: text(current['mode']),
            mixedPort: numberOrNull(current['mixedPort']),
            httpPort: numberOrNull(current['httpPort']),
            socksPort: numberOrNull(current['socksPort']),
            tun: current['tun'] === true ? true : current['tun'] === false ? false : null,
          },
    targetGenerationId: isoOrNull(root['targetGenerationId']),
    expectedRevision: numberOrNull(root['expectedRevision']) ?? 0,
  };
}

export interface ProfileQuota {
  readonly usedBytes: number | null;
  readonly totalBytes: number | null;
  readonly expiresAt: string | null;
}

export function quotaView(value: unknown): ProfileQuota | null {
  const root = record(value);
  if (root === null) return null;
  return {
    usedBytes: numberOrNull(root['usedBytes'] ?? root['used']),
    totalBytes: numberOrNull(root['totalBytes'] ?? root['total']),
    expiresAt: isoOrNull(root['expiresAt'] ?? root['expire']),
  };
}

export interface ProfileDetailView {
  readonly profileId: string;
  readonly name: string;
  readonly sourceKind: 'url' | 'file';
  readonly state: ProfileState;
  readonly revision: number;
  readonly savedGenerationId: string | null;
  readonly activeGenerationId: string | null;
  readonly quota: ProfileQuota | null;
  readonly refresh: {
    readonly lastAt: string | null;
    readonly nextAt: string | null;
    readonly ok: boolean;
    readonly message: string | null;
  } | null;
  readonly override: {
    readonly kind: 'plain' | 'script' | 'mixin' | 'none';
    readonly bound: boolean;
    readonly assetId: string | null;
    readonly conventionalScript?: ConventionalScriptStatus | null;
    readonly scriptApply?: ConventionalScriptApplyStatus | null;
    /** Followed source file, when the daemon reports one. */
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
  readonly validation: { readonly ok: boolean; readonly message: string | null };
}

function profileState(apply: string | null | undefined): ProfileState {
  // `unconfirmed` means the reload answered but the running config could not be
  // proven, so it must not be shown as a plain `applied`.
  if (apply === 'unconfirmed') return 'unconfirmed';
  if (apply === 'applied') return 'applied';
  if (apply === 'pending_restart' || apply === 'saved_pending_start') {
    return 'saved_pending_start';
  }
  return 'saved';
}

/**
 * Refresh history from the schedule record.
 *
 * `null` means there is no attempt to report — a local file profile never
 * refreshes, and a URL profile that was just added has not tried yet. Reporting
 * `ok` from the last *apply* (as this did) invented a successful download.
 */
function refreshOf(schedule: Record<string, unknown>): {
  readonly lastAt: string | null;
  readonly nextAt: string | null;
  readonly ok: boolean;
  readonly message: string | null;
} | null {
  const lastSuccessAt = isoOrNull(schedule['lastSuccessAt']);
  const lastAttemptAt = isoOrNull(schedule['lastAttemptAt']);
  const lastAt = lastSuccessAt ?? lastAttemptAt;
  if (lastAt === null) return null;
  const failureCount = numberOrNull(schedule['failureCount']) ?? 0;
  return {
    lastAt,
    nextAt: isoOrNull(schedule['nextDueAt']),
    ok: failureCount === 0,
    message: null,
  };
}

export function profileDetailView(value: unknown): ProfileDetailView | null {
  const root = record(value);
  if (root === null) return null;
  const id = text(root['profileId']);
  const name = text(root['name']);
  if (id === null || name === null) return null;
  const schedule = record(root['schedule']) ?? {};
  const metadata = record(root['metadata']) ?? {};
  const saved = record(root['saved']);
  const apply = text(root['active']);
  return {
    profileId: id,
    name,
    sourceKind: text(root['sourceKind']) === 'file' ? 'file' : 'url',
    state: profileState(apply),
    revision: numberOrNull(root['sourceRevision']) ?? 0,
    savedGenerationId: isoOrNull(saved?.['generationId']),
    // The stored record knows only this profile's own apply outcome, which every
    // switched-away profile keeps saying `applied`. It therefore cannot say which
    // generation is running: the shell fills this from the status it just read,
    // for the profile the daemon reports as active.
    activeGenerationId: null,
    quota: quotaView(metadata['quota']),
    // A refresh is a subscription download, which is not an apply: the apply
    // timestamp said "refreshed 02:24Z" for a profile that had never been
    // fetched. The schedule record is the only refresh history the daemon has.
    refresh: refreshOf(schedule),
    override: {
      kind:
        text(root['overrideKind']) === 'script'
          ? 'script'
          : text(root['overrideKind']) === 'mixin'
            ? 'mixin'
            : text(root['overrideKind']) === 'plain'
              ? 'plain'
              : 'none',
      bound:
        text(root['overrideKind']) !== undefined &&
        text(root['overrideKind']) !== 'none',
      assetId: null,
    },
    schedule: {
      enabled: schedule['enabled'] === true,
      intervalSeconds: numberOrNull(schedule['intervalSeconds']),
      nextDueAt: isoOrNull(schedule['nextDueAt']),
    },
    validation: {
      ok: apply !== 'recovery_required',
      message: apply === 'recovery_required' ? 'recovery required' : null,
    },
  };
}

export interface ExitRecord {
  readonly ip: string | null;
  readonly checkedAt: string | null;
  readonly stale: boolean;
  readonly sourcesDisagree: boolean;
}

export interface OverviewInput {
  readonly status: StatusRead;
  readonly error: { readonly message: string } | null;
  readonly plan: PlanView | null;
  readonly mode: string | null;
  readonly connections: number | null;
  readonly detail: ProfileDetailView | null;
  /**
   * False only until the first status read resolves. Absent means "already
   * loaded" so a fixture that does not care keeps the previous behaviour.
   */
  readonly statusLoaded?: boolean;
  readonly proxy: {
    readonly group: string | null;
    readonly node: string | null;
    readonly delayMs: number | null;
    readonly testedAt: string | null;
    readonly stale: boolean;
  };
  readonly exit: ExitRecord | null;
  readonly activity: readonly { readonly kind: string; readonly state: string; readonly at: string }[];
  readonly loadedAt: string | null;
}

export function overviewModel(input: OverviewInput): OverviewModel {
  const { status } = input;
  const active = status.profiles.find((profile) => profile.profileId === status.activeProfileId);
  const issues = statusIssues(status, input.error);
  const plan = input.plan;
  // Status is the authority; the activation plan only fills the gap for a daemon
  // that predates the core status field.
  const coreState = status.coreState ?? plan?.coreState ?? 'unknown';
  const loading = input.statusLoaded === false;
  return {
    loading,
    profile:
      active === undefined
        ? null
        : {
            name: active.name,
            sourceKind: input.detail?.sourceKind ?? 'url',
            state:
              active.apply === 'applied'
                ? 'applied'
                : active.apply === 'unconfirmed'
                  ? 'unconfirmed'
                  : active.apply === 'pending_restart' || active.apply === 'saved_pending_start'
                    ? 'saved_pending_start'
                    : active.apply === 'saved'
                      ? 'saved'
                      : 'default',
          },
    daemon: {
      status: input.error === null ? 'online' : 'offline',
      pendingOperations: status.pendingOperations,
    },
    core: {
      state:
        coreState === 'running' || coreState === 'stopped' || coreState === 'recovering'
          ? coreState
          : 'unknown',
      version: status.coreVersion,
    },
    mode:
      input.mode === 'rule' || input.mode === 'global' || input.mode === 'direct'
        ? input.mode
        : 'unknown',
    tun: {
      // `null` is "the plan did not report TUN", which must not read as disabled.
      enabled: plan?.current?.tun ?? null,
      stack: null,
    },
    ports: { mixed: plan?.current?.mixedPort ?? status.mixedPort },
    traffic: {
      // Only what the daemon measured: a hardcoded null read as "unknown" no
      // matter what the core was doing.
      uploadBps: status.traffic?.uploadBps ?? null,
      downloadBps: status.traffic?.downloadBps ?? null,
      connections: input.connections ?? 0,
      measured: status.traffic !== null,
    },
    quota: input.detail?.quota ?? null,
    refresh:
      input.detail?.refresh === null || input.detail?.refresh === undefined
        ? null
        : {
            lastAt: input.detail.refresh.lastAt,
            nextAt: input.detail.refresh.nextAt,
            ok: input.detail.refresh.ok,
          },
    proxy: input.proxy,
    egress: input.exit,
    issues,
    activity: input.activity,
  };
}

// ------------------------------------------------------------------ proxies

export function proxiesModel(input: {
  readonly group: {
    readonly name: string;
    readonly type: string;
    readonly currentKey: string | null;
    readonly currentName: string | null;
    readonly nodeCount: number;
  };
  readonly groups: readonly string[];
  readonly nodes: readonly LatencyRow[];
  readonly focusedKey: string | null;
  readonly testedAt: string | null;
  readonly testedGroup: string | null;
  readonly stale: boolean;
  readonly error: string | null;
  readonly round:
    | {
        readonly state: 'idle' | 'testing' | 'done' | 'cancelled';
        readonly scope: string;
        readonly elapsedMs: number | null;
      }
    | null;
  readonly canTest: boolean;
  readonly testReason: string | null;
  readonly filter: string;
  readonly sort: 'name' | 'latency';
}): ProxiesModel {
  const nodes: readonly ProxyNodeView[] = input.nodes.map((row) => ({
    key: row.key,
    name: row.name,
    delayMs: row.delayMs,
    status:
      row.status === 'ok' ||
      row.status === 'timeout' ||
      row.status === 'error' ||
      row.status === 'cancelled'
        ? row.status === 'cancelled'
          ? 'untested'
          : row.status
        : 'untested',
    checkedAt: row.status === 'ok' ? input.testedAt : null,
    stale: input.stale,
  }));
  const type = input.group.type;
  return {
    controls: { filter: input.filter, sort: input.sort === 'latency' ? 'delay' : 'name' },
    group: {
      name: input.group.name,
      type:
        type === 'Selector' || type === 'URLTest' || type === 'Fallback' || type === 'Direct'
          ? type
          : 'unknown',
      currentKey: input.group.currentKey,
      currentName: input.group.currentName,
      manual: type === 'Selector',
      nodeCount: input.group.nodeCount,
    },
    groups: input.groups,
    nodes,
    testedAt: input.testedGroup === input.group.name ? input.testedAt : null,
    stale: input.stale,
    error: input.error,
    round: input.round,
    capability: { canTest: input.canTest, reason: input.testReason },
  };
}

// ----------------------------------------------------------------- profiles

export function profileRows(status: StatusRead): readonly ProfileRow[] {
  return status.profiles.map((profile) => ({
    profileId: profile.profileId,
    name: profile.name,
    sourceKind: 'url',
    state: profileState(profile.apply),
    // The daemon's active profile is the only source for "active": every
    // switched-to profile keeps its own `applied` outcome in the list.
    active:
      status.activeProfileId !== null &&
      profile.profileId === status.activeProfileId,
    revision: status.revision,
  }));
}

export function profilesModel(input: {
  readonly status: StatusRead;
  readonly selectedId: string | null;
  readonly detail: ProfileDetailView | null;
  readonly plan: PlanView | null;
  readonly draft: ProfileDraft | null;
  readonly readError: string | null;
  readonly confirm: ProfilesModel['confirm'];
  /** Live binding from the overrides endpoint (the record view omits the asset id). */
  readonly binding?: {
    readonly kind: 'plain' | 'mixin' | 'script' | 'none';
    readonly assetId: string | null;
  } | null;
  /** Follow policy from the same endpoint; `null` while it has not been read. */
  readonly follow?: {
    readonly enabled: boolean;
    readonly path: string | null;
    readonly drifted: boolean;
    readonly unreadable: boolean;
  } | null;
  readonly conventionalScript?: ConventionalScriptStatus | null;
  readonly scriptApply?: ConventionalScriptApplyStatus | null;
}): ProfilesModel {
  const rows = profileRows(input.status);
  const selected = rows.find((row) => row.profileId === input.selectedId) ?? null;
  const detail = input.detail;
  const model: ProfileRow | null = selected;
  const detailModel: ProfileDetailModel | null =
    detail === null || model === null
      ? null
      : {
          ...model,
          name: detail.name,
          sourceKind: detail.sourceKind,
          savedGenerationId: detail.savedGenerationId,
          activeGenerationId: detail.activeGenerationId,
          quota: detail.quota,
          refresh: detail.refresh,
          override: {
            kind: input.conventionalScript?.enabled
              ? 'script'
              : input.binding === null || input.binding === undefined
                ? detail.override.kind === 'none'
                  ? 'plain'
                  : detail.override.kind
                : input.binding.kind === 'none'
                  ? 'plain'
                  : input.binding.kind,
            bound: input.conventionalScript?.enabled === true || (
              input.binding === null || input.binding === undefined
                ? detail.override.bound
                : input.binding.kind !== 'none'
            ),
            assetId: input.binding?.assetId ?? detail.override.assetId,
            follow: input.follow ?? null,
            conventionalScript: input.conventionalScript ?? null,
            scriptApply: input.scriptApply ?? null,
          },
          schedule: detail.schedule,
          activation: {
            effect: input.plan?.effect ?? 'unknown',
            reasons: input.plan?.reasons.map((reason) => reason.message) ?? [],
            targetGenerationId: input.plan?.targetGenerationId ?? detail.savedGenerationId,
            expectedRevision: input.plan?.expectedRevision ?? input.status.revision,
            stale:
              input.plan !== null && input.plan.expectedRevision !== input.status.revision,
          },
          validation: detail.validation,
        };
  return {
    profiles: rows,
    detail: detailModel,
    draft: input.draft,
    readError: input.readError,
    confirm: input.confirm,
  };
}

// -------------------------------------------------------------- legacy pages

export function connectionsRows(payload: unknown): readonly {
  readonly key: string;
  readonly host: string;
  readonly destination: string;
  readonly rule: string;
  readonly chains: readonly string[];
}[] {
  const root = record(payload);
  const list = Array.isArray(root?.['connections']) ? (root['connections'] as unknown[]) : [];
  return list.map((entry, index) => {
    const row = record(entry) ?? {};
    const metadata = record(row['metadata']) ?? {};
    const chains = Array.isArray(row['chains'])
      ? row['chains'].filter((item): item is string => typeof item === 'string')
      : [];
    return {
      key: text(row['id']) ?? `conn-${String(index)}`,
      host: text(metadata['host']) ?? text(row['host']) ?? '',
      destination: text(metadata['destinationIP']) ?? text(metadata['destination']) ?? '',
      rule: text(row['rule']) ?? '',
      chains,
    };
  });
}

export function operationRows(payload: unknown): readonly {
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
}[] {
  const root = record(payload);
  const list = Array.isArray(root?.['operations']) ? (root['operations'] as unknown[]) : [];
  return list.map((entry, index) => {
    const row = record(entry) ?? {};
    const error = record(row['error']);
    const acceptedAt = isoOrNull(row['acceptedAt']) ?? '';
    const updatedAt = isoOrNull(row['updatedAt']) ?? acceptedAt;
    const elapsed = Date.parse(updatedAt) - Date.parse(acceptedAt);
    return {
      operationId: text(row['operationId']) ?? `op-${String(index)}`,
      kind: text(row['kind']) ?? 'operation',
      state: text(row['state']) ?? 'unknown',
      stage: text(row['stage']),
      acceptedAt,
      updatedAt,
      elapsedMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0,
      error:
        error === null
          ? null
          : {
              code: text(error['code']) ?? 'error',
              message: text(error['message']) ?? 'failed',
            },
      result:
        row['result'] === null || row['result'] === undefined
          ? null
          : JSON.stringify(row['result']),
      finishedAt: isoOrNull(row['finishedAt']),
    };
  });
}

/** Profiles summary helper kept for the app's draft/selection logic. */
export function summaryOf(detail: TuiProfileSummary | ProfileDetail | null): string | null {
  if (detail === null) return null;
  return 'active' in detail && typeof detail.active === 'string' ? detail.active : null;
}

// -------------------------------------------------------------- connections

export interface ConnectionPageModel {
  readonly rows: readonly {
    readonly key: string;
    readonly host: string;
    /** False when neither cumulative counter was reported. */
    readonly trafficReported: boolean;
    readonly destination: string;
    readonly rule: string;
    readonly chains: readonly string[];
    readonly download: number;
    readonly upload: number;
  }[];
  readonly total: number;
  readonly selectedKey: string | null;
  readonly filter: string;
  readonly loadedAt: string | null;
  readonly stale: boolean;
  readonly error: string | null;
  readonly detail: {
    readonly key: string;
    readonly host: string;
    readonly destination: string;
    readonly rule: string;
    readonly chains: readonly string[];
    readonly download: number;
    readonly upload: number;
  } | null;
  readonly detailOpen: boolean;
  readonly loading: boolean;
}

export function connectionsModel(input: {
  readonly rows: readonly {
    id?: string;
    key?: string;
    host: string;
    destination: string;
    rule: string;
    chains: readonly string[];
    download?: number;
    upload?: number;
    trafficReported?: boolean;
  }[];
  readonly filter: string;
  readonly selectedKey: string | null;
  readonly detailOpen: boolean;
  readonly loadedAt: string | null;
  readonly stale: boolean;
  readonly error: string | null;
  readonly loading: boolean;
}): ConnectionPageModel {
  const mapped = input.rows.map((row, index) => ({
    key: row.key ?? row.id ?? `conn-${String(index)}`,
    host: row.host,
    destination: row.destination,
    rule: row.rule,
    chains: row.chains,
    download: row.download ?? 0,
    upload: row.upload ?? 0,
    trafficReported: row.trafficReported ?? true,
  }));
  const needle = input.filter.trim().toLowerCase();
  const rows =
    needle === ''
      ? mapped
      : mapped.filter((row) =>
          [row.host, row.destination, row.rule, ...row.chains]
            .join(' ')
            .toLowerCase()
            .includes(needle),
        );
  const selected = rows.find((row) => row.key === input.selectedKey) ?? rows[0] ?? null;
  return {
    rows,
    total: mapped.length,
    selectedKey: selected?.key ?? null,
    filter: input.filter,
    loadedAt: input.loadedAt,
    stale: input.stale,
    error: input.error,
    detail: input.detailOpen ? selected : null,
    detailOpen: input.detailOpen,
    loading: input.loading,
  };
}

// -------------------------------------------------------------------- logs

export function logsModel(input: {
  readonly rows: readonly { readonly time: string; readonly type: string; readonly payload: string }[];
  readonly filter: string;
  readonly paused: boolean;
  readonly following: boolean;
  readonly stale: boolean;
  readonly error: string | null;
  readonly streamError: string | null;
  readonly loadedAt: string | null;
  readonly offset: number;
  readonly total: number;
}): {
  rows: readonly { time: string; type: string; payload: string }[];
  filter: string;
  paused: boolean;
  following: boolean;
  stale: boolean;
  error: string | null;
  streamError: string | null;
  loadedAt: string | null;
  offset: number;
  total: number;
} {
  const needle = input.filter.trim().toLowerCase();
  const rows =
    needle === ''
      ? input.rows
      : input.rows.filter((row) =>
          `${row.time} ${row.type} ${row.payload}`.toLowerCase().includes(needle),
        );
  return {
    rows,
    filter: input.filter,
    paused: input.paused,
    following: input.following,
    stale: input.stale,
    error: input.error,
    streamError: input.streamError,
    loadedAt: input.loadedAt,
    offset: Math.min(input.offset, Math.max(0, rows.length - 1)),
    total: input.total,
  };
}

// ---------------------------------------------------------------- activity

export interface ActivityPageModel {
  readonly operations: ReturnType<typeof operationRows>;
  readonly filter: 'all' | 'active' | 'failed' | 'succeeded';
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  readonly linkedId: string | null;
  readonly stale: boolean;
  readonly error: string | null;
  readonly loadedAt: string | null;
  readonly offset: number;
}

export function activityModel(input: {
  readonly payload: unknown;
  readonly filter: ActivityPageModel['filter'];
  readonly selectedId: string | null;
  readonly detailOpen: boolean;
  readonly linkedId: string | null;
  readonly stale: boolean;
  readonly error: string | null;
  readonly loadedAt: string | null;
  readonly offset: number;
}): ActivityPageModel {
  return {
    operations: operationRows(input.payload),
    filter: input.filter,
    selectedId: input.selectedId,
    detailOpen: input.detailOpen,
    linkedId: input.linkedId,
    stale: input.stale,
    error: input.error,
    loadedAt: input.loadedAt,
    offset: input.offset,
  };
}

// ------------------------------------------------------------------ system

export interface SystemPageModel {
  readonly instance: {
    readonly instanceId: string;
    readonly backend: string;
    readonly user: string | null;
    readonly controller: string | null;
    readonly mixedPort: number | null;
  };
  readonly core: { readonly state: string; readonly version: string | null };
  readonly service: { readonly name: string; readonly state: string };
  readonly network: {
    readonly mode: 'rule' | 'global' | 'direct' | 'unknown';
    readonly tun: boolean | null;
    readonly mixedPort: number | null;
    readonly exitIp: string | null;
  };
  readonly doctor: readonly { readonly id: string; readonly status: string; readonly summary: string }[];
  readonly settings: {
    readonly modeDraft: 'rule' | 'global' | 'direct';
    readonly modeSaved: boolean;
    readonly pendingRestart: boolean;
    readonly revision: number;
    readonly pendingOperations: number;
    readonly diskUsedBytes: number | null;
    readonly diskFreeBytes: number | null;
    readonly loadedAt: string | null;
  };
  readonly problem: string | null;
  readonly loading: boolean;
}

export function doctorChecks(payload: unknown): readonly {
  readonly id: string;
  readonly status: string;
  readonly summary: string;
}[] {
  const root = record(payload);
  const checks = Array.isArray(root?.['checks']) ? (root['checks'] as unknown[]) : [];
  return checks
    .map((entry) => {
      const check = record(entry);
      if (check === null) return null;
      const id = text(check['id']);
      const status = text(check['status']);
      const summary = text(check['summary']);
      if (id === null || status === null || summary === null) return null;
      return { id, status, summary };
    })
    .filter((entry): entry is { id: string; status: string; summary: string } => entry !== null);
}

export function systemModel(input: {
  readonly status: StatusRead;
  readonly raw: unknown;
  readonly mode: 'rule' | 'global' | 'direct' | 'unknown';
  readonly modeDraft: 'rule' | 'global' | 'direct';
  readonly modeSaved: boolean;
  readonly plan: PlanView | null;
  readonly exitIp: string | null;
  readonly doctor: readonly { readonly id: string; readonly status: string; readonly summary: string }[];
  readonly problem: string | null;
  readonly loading: boolean;
  readonly loadedAt: string | null;
  readonly diskUsedBytes: number | null;
  readonly diskFreeBytes: number | null;
}): SystemPageModel {
  const root = record(input.raw) ?? {};
  const instance = record(root['instance']) ?? {};
  const endpoints = record(instance['endpoints']) ?? {};
  const services = record(instance['services']) ?? {};
  const recovery = record(root['recovery']) ?? {};
  return {
    instance: {
      instanceId: input.status.activeProfileId === null && text(instance['instanceId']) === null
        ? 'unknown'
        : text(instance['instanceId']) ?? 'unknown',
      backend: text(instance['backend']) ?? 'unknown',
      user: text(instance['user']),
      controller: text(endpoints['controller']),
      mixedPort: numberOrNull(endpoints['mixedPort']) ?? input.status.mixedPort,
    },
    core: {
      state: input.status.coreState ?? input.plan?.coreState ?? 'unknown',
      version: input.status.coreVersion,
    },
    service: {
      name: text(services['core']) ?? 'core',
      state: recovery['blocked'] === true ? 'blocked' : 'running',
    },
    network: {
      mode: input.mode,
      tun: input.plan?.current?.tun ?? null,
      mixedPort: input.plan?.current?.mixedPort ?? input.status.mixedPort,
      exitIp: input.exitIp,
    },
    doctor: input.doctor,
    settings: {
      modeDraft: input.modeDraft,
      modeSaved:
        input.modeSaved &&
        (input.mode === 'unknown' ? true : input.modeDraft === input.mode),
      pendingRestart: input.status.profiles.some(
        (profile) => profile.apply === 'pending_restart',
      ) ||
        input.plan?.effect === 'restart',
      revision: input.status.revision,
      pendingOperations: input.status.pendingOperations,
      diskUsedBytes: input.diskUsedBytes,
      diskFreeBytes: input.diskFreeBytes,
      loadedAt: input.loadedAt,
    },
    problem: input.problem,
    loading: input.loading,
  };
}

// ------------------------------------------------------------- overrides

export interface OverrideAssetView {
  readonly assetId: string;
  readonly kind: 'plain' | 'mixin' | 'script';
  readonly digest: string | null;
  readonly sizeBytes: number | null;
}

export interface ConventionalScriptStatus {
  readonly enabled: boolean;
  readonly file: string;
  readonly readable: boolean;
}

export interface ConventionalScriptApplyStatus {
  readonly profileId: string | null;
  readonly state: 'idle' | 'in_sync' | 'applied' | 'pending_restart' | 'pending_start' | 'failed';
  readonly digest: string | null;
  readonly stage: 'read' | 'build' | 'precheck' | 'apply' | 'conflict' | null;
  readonly code: string | null;
  readonly message: string | null;
  readonly updatedAt: string | null;
}

export function conventionalScriptApplyStatus(payload: unknown): ConventionalScriptApplyStatus | null {
  const root = record(payload);
  const status = record(root?.['scriptApply']);
  if (status === null) return null;
  const state = text(status['state']);
  if (
    state !== 'idle' && state !== 'in_sync' && state !== 'applied' &&
    state !== 'pending_restart' && state !== 'pending_start' && state !== 'failed'
  ) return null;
  const stage = text(status['stage']);
  if (
    stage !== null && stage !== 'read' && stage !== 'build' &&
    stage !== 'precheck' && stage !== 'apply' && stage !== 'conflict'
  ) return null;
  return {
    profileId: text(status['profileId']),
    state,
    digest: text(status['digest']),
    stage,
    code: text(status['code']),
    message: text(status['message']),
    updatedAt: text(status['updatedAt']),
  };
}

export function conventionalScriptStatus(payload: unknown): ConventionalScriptStatus | null {
  const root = record(payload);
  const script = record(root?.['conventionalScript']);
  if (script === null || typeof script['enabled'] !== 'boolean') return null;
  const file = text(script['file']);
  if (file === null || typeof script['readable'] !== 'boolean') return null;
  return {
    enabled: script['enabled'],
    file,
    readable: script['readable'],
  };
}

export function overrideAssets(payload: unknown): readonly OverrideAssetView[] {
  const root = record(payload);
  const assets = Array.isArray(root?.['assets']) ? (root['assets'] as unknown[]) : [];
  return assets
    .map((entry) => {
      const asset = record(entry);
      if (asset === null) return null;
      const assetId = text(asset['assetId']) ?? text(asset['id']);
      const kind = text(asset['kind']);
      if (assetId === null || kind === null) return null;
      if (kind !== 'plain' && kind !== 'mixin' && kind !== 'script') return null;
      return {
        assetId,
        kind,
        digest: text(asset['digest']),
        sizeBytes: numberOrNull(asset['sizeBytes']),
      };
    })
    .filter((entry): entry is OverrideAssetView => entry !== null);
}

export function overrideBinding(payload: unknown): {
  readonly kind: 'plain' | 'mixin' | 'script' | 'none';
  readonly assetId: string | null;
} {
  const root = record(payload);
  const binding = record(root?.['binding']);
  const kind = text(binding?.['kind']);
  return {
    kind:
      kind === 'plain' || kind === 'mixin' || kind === 'script'
        ? kind
        : 'none',
    assetId: text(binding?.['assetId']),
  };
}

export function overrideFollow(payload: unknown): {
  enabled: boolean;
  path: string | null;
  drifted: boolean;
  unreadable: boolean;
} {
  const follow = record(record(payload)?.['follow']);
  return {
    enabled: follow?.['enabled'] === true,
    path: text(follow?.['path']),
    drifted: follow?.['drifted'] === true,
    unreadable: follow?.['unreadable'] === true,
  };
}

// The preview verdict has one renderer so the CLI summary and this dialog
// cannot drift apart.
export { overridePreviewText } from '../../application/override-preview-text.js';
