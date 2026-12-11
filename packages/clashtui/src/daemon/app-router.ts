/**
 * Production application router for the daemon (tasks 9.2/9.3).
 *
 * Wires the application use cases to the authenticated `/v1/app/...` surface.
 * The router never serves a disk-write fallback and never touches the legacy
 * tree. Mutations generate an operation ID internally and use the same
 * revision-checked application services as the CLI/TUI.
 */

import { readFileSync } from 'node:fs';

import type { JsonValue } from '../config/json.js';
import { existsSync } from 'node:fs';
import { generationDir, instancePaths, readInstance } from '../config/instance.js';
import { readStateV2, type StateV2 } from '../config/state-v2.js';
import { loadPreparedGeneration } from '../application/generation.js';
import {
  classifyActivation,
  summarizeCandidate,
  type ActiveGeneration,
  type CoreState,
  type TargetGeneration,
} from '../application/activation.js';
import { newOperationEpoch, newOperationId, newProfileId } from '../config/ids.js';
import {
  parseUserConfig,
  redactUserConfig,
  type ReadUserConfigResult,
  type UserConfig,
} from '../config/user-config.js';
import type { UserConfigReconciliationResult } from '../application/user-config-reconciliation.js';
import { ProfileService } from '../application/profiles.js';
import { RefreshService } from '../application/refresh.js';
import { SettingsService } from '../application/settings.js';
import { ScheduleService } from '../application/schedule.js';
import { unwrapProxyMap } from '../controller/client.js';
import { OverrideService } from '../application/overrides.js';
import { ScriptActions } from '../application/script-actions.js';
import type { ConventionalScriptApplyStatus } from '../application/conventional-script-watcher.js';
import { NodeSelectionService } from '../application/node-selection.js';
import { DoctorService } from '../application/doctor.js';
import { ExitIpService } from '../application/exit-ip.js';
import { readPointerTarget, type PublishRuntime } from '../application/publish.js';
import type { OverrideAssetKind } from '../application/overrides.js';
import type { IpcErrorCode } from '../ipc/protocol.js';
import { ApplicationError, type DaemonApplication } from './application.js';

export interface AppRouterDeps {
  readonly controllerSecret: string;
  readonly runtime?: PublishRuntime;
  readonly fetchUrl?: Parameters<typeof ProfileService.prototype.importProfile>[0] extends never
    ? never
    : ConstructorParameters<typeof ProfileService>[1]['fetchUrl'];
  readonly download?: ConstructorParameters<typeof RefreshService>[1]['download'];
  readonly validate?: (configPath: string) => Promise<void> | void;
  readonly controllerClient?: {
    getProxies(): Promise<Record<string, unknown>>;
    selectProxy(group: string, node: string): Promise<void>;
    testProxyDelay(name: string, timeoutMs?: number): Promise<number | undefined>;
    /** `/group/<name>/delay`: per-member delays in one request. */
    testGroupDelay?(name: string, timeoutMs?: number): Promise<Record<string, number>>;
    getMode?(): Promise<string>;
    setMode?(mode: string): Promise<void>;
    getConnections?(): Promise<Record<string, unknown>>;
    closeConnections?(): Promise<void>;
    closeConnection?(id: string): Promise<void>;
    fetchConfigs?(): Promise<Record<string, unknown>>;
  };
  /** Injected service controller for /service/* routes. */
  readonly service?: {
    control(operation: string): Promise<unknown>;
  };
  /** Injected core maintenance adapter for /core/* routes. */
  readonly core?: {
    dispatch(operation: string, body: unknown): Promise<unknown>;
  };
  /**
   * Observable core state for an activation plan. Production injects the
   * service adapter; tests inject a fixed value so no system command runs.
   */
  readonly coreState?: () => CoreState | Promise<CoreState>;
  /**
   * Read-only core version for the status snapshot. Production reads the
   * controller `/version`; it must resolve `null` instead of throwing.
   */
  readonly coreVersion?: () => string | null | Promise<string | null>;
  /**
   * Operation-runner submit used by --no-wait commands. The task is enqueued
   * and its operation ID returned; the caller never waits for it.
   */
  readonly submit?: (
    kind: string,
    params: unknown,
    task: () => Promise<JsonValue>,
  ) => Promise<{ readonly operationId: string }>;
  /** Accept, execute and wait for a mutation in the durable operation runner. */
  readonly runOperation?: (
    kind: string,
    params: unknown,
    task: (operationId: string) => Promise<JsonValue>,
  ) => Promise<JsonValue>;
  readonly proxyAddr?: string | (() => string | undefined);
  /** Bounded controller log buffer; the daemon owns the secret and stream. */
  readonly logs?: {
    snapshot(limit: number, filter: string): readonly unknown[];
    streamError(): string | null;
    clear(): void;
    setLevel(level: string): void;
  };
  /** Injected exit-IP checker so tests never touch the public network. */
  readonly exitIp?: import('../application/exit-ip.js').ExitIpService;
  readonly now?: () => Date;
  readonly random?: ConstructorParameters<typeof RefreshService>[1]['random'];
  readonly io?: ConstructorParameters<typeof RefreshService>[1]['io'];
  readonly lockOptions?: ConstructorParameters<typeof RefreshService>[1]['lockOptions'];
  readonly userConfigPath?: string;
  readonly scriptApplyStatus?: (profileId: string) => ConventionalScriptApplyStatus;
  /** Production's private YAML transaction; omitted only by isolated router tests. */
  readonly userConfig?: {
    read(): ReadUserConfigResult;
    update(
      mutate: (current: UserConfig) => UserConfig,
    ): Promise<{ readonly current: ReadUserConfigResult; readonly reconciliation: UserConfigReconciliationResult }>;
    save(
      expectedDigest: string,
      config: UserConfig,
    ): Promise<{ readonly current: ReadUserConfigResult; readonly reconciliation: UserConfigReconciliationResult }>;
    status(): unknown;
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function decodeValue(raw: unknown, key: string): JsonValue {
  if (typeof raw !== 'string') return raw as JsonValue;
  try {
    return JSON.parse(raw) as JsonValue;
  } catch {
    return raw;
  }
}

/**
 * Read-only activation plan for one profile (tasks 4.1/4.2). Loads prepared
 * generations, classifies the effect and returns only a bounded summary.
 */
async function activationPlanFor(
  instanceRoot: string,
  state: StateV2,
  id: string,
  deps: AppRouterDeps,
): Promise<{
  readonly profileId: string;
  readonly name: string | null;
  readonly targetGenerationId: string | null;
  readonly expectedRevision: number;
  readonly activeProfileId: string | null;
  readonly activeGenerationId: string | null;
  readonly coreState: CoreState;
  /** Bounded runtime summary of the active generation; null when unknown. */
  readonly current: {
    readonly mode: string | null;
    readonly mixedPort: number | null;
    readonly httpPort: number | null;
    readonly socksPort: number | null;
    readonly tun: boolean | null;
  } | null;
  readonly effect: string;
  readonly reasons: readonly { readonly code: string; readonly message: string }[];
  readonly impacts: readonly string[];
}> {
  const record = state.profiles[id];
  const savedGenerationId = record?.saved?.generationId ?? null;
  let target: TargetGeneration;
  if (savedGenerationId === null) {
    target = { kind: 'invalid', reason: 'no_saved_generation' };
  } else {
    try {
      target = {
        kind: 'present',
        candidate: summarizeCandidate(
          loadPreparedGeneration(instanceRoot, savedGenerationId).candidate,
        ),
      };
    } catch {
      target = { kind: 'invalid', reason: 'unreadable' };
    }
  }
  let active: ActiveGeneration;
  if (state.activeGenerationId === null) {
    active = { kind: 'none' };
  } else {
    try {
      active = {
        kind: 'present',
        candidate: summarizeCandidate(
          loadPreparedGeneration(instanceRoot, state.activeGenerationId).candidate,
        ),
      };
    } catch {
      active = {
        kind: 'unavailable',
        reason: existsSync(generationDir(instanceRoot, state.activeGenerationId))
          ? 'unreadable'
          : 'missing',
      };
    }
  }
  const core: CoreState = deps.coreState === undefined ? 'unknown' : await deps.coreState();
  const plan = classifyActivation({ active, target, core });
  const activeCandidate =
    active.kind === 'present' ? active.candidate : null;
  const current =
    activeCandidate === null
      ? null
      : {
          mode: activeCandidate.mode,
          mixedPort: activeCandidate.ports.mixed,
          httpPort: activeCandidate.ports.port,
          socksPort: activeCandidate.ports.socks,
          tun:
            typeof activeCandidate.tun === 'object' && activeCandidate.tun !== null
              ? (activeCandidate.tun as Record<string, unknown>)['enable'] === true
              : activeCandidate.tun === undefined
                ? null
                : null,
        };
  return {
    profileId: id,
    name: record?.name ?? null,
    targetGenerationId: savedGenerationId,
    expectedRevision: state.revision,
    activeProfileId: state.activeProfileId,
    activeGenerationId: state.activeGenerationId,
    coreState: core,
    current,
    effect: plan.effect,
    reasons: plan.reasons,
    impacts: plan.impacts,
  };
}

function profileId(raw: string, state: StateV2): string {
  if (raw === 'active') {
    if (state.activeProfileId === null) {
      throw new ApplicationError('invalid_request', 'no active profile is selected');
    }
    return state.activeProfileId;
  }
  const record = state.profiles[raw];
  if (record !== undefined) return record.profileId;
  const byName = Object.values(state.profiles).find((entry) => entry.name === raw);
  if (byName === undefined) {
    throw new ApplicationError('not_found', `profile ${raw} is not present`);
  }
  return byName.profileId;
}

/**
 * One bounded group probe (task 4.4). The report carries the identity it was
 * started with, so a late result never looks like it belongs to a newer
 * profile or generation.
 */
async function runGroupTest(
  deps: AppRouterDeps,
  group: string | undefined,
  identity: { readonly profileId: string; readonly generationId: string | null },
  operationId: string | null,
): Promise<Record<string, unknown>> {
  const client = deps.controllerClient;
  if (client === undefined) {
    throw new ApplicationError('needs_administration', 'no controller client is assembled');
  }
  const proxies = unwrapProxyMap(await client.getProxies());
  const names = group === undefined
    ? Object.keys(proxies).filter((name) => Array.isArray(entryOf(proxies, name)?.['all']))
    : [group];
  // Target keys must be `<group>/<node>`: the TUI, the CLI and the stored
  // measurements all identify a node that way.
  const skipped: string[] = [];
  const members = names.map((groupName) => {
    const entry = entryOf(proxies, groupName);
    if (entry === undefined) {
      throw new ApplicationError('not_found', `proxy group ${groupName} is not present`);
    }
    const all = Array.isArray(entry['all']) ? entry['all'] : [];
    const memberNames = all
      .filter((name): name is string => typeof name === 'string')
      .filter((name) => {
        // REJECT/PASS can never answer a delay test; report instead of failing.
        if (!UNTESTABLE_PROXIES.has(name)) return true;
        skipped.push(`${groupName}/${name}`);
        return false;
      });
    return { groupName, names: memberNames };
  });
  if (members.every((member) => member.names.length === 0)) {
    throw new ApplicationError(
      'invalid_request',
      group === undefined
        ? 'no proxy group exposes members to test'
        : `proxy group ${group} has no members to test`,
    );
  }
  const startedAt = new Date().toISOString();
  const measurements: {
    target: { key: string; name: string; provider: null };
    status: 'ok' | 'timeout';
    delayMs: number | null;
  }[] = [];
  for (const member of members) {
    // Provider nodes are not addressable as `/proxies/<name>` (404), so the
    // controller's own group probe is the only correct way to test a group.
    const delays = client.testGroupDelay === undefined
      ? {}
      : await client.testGroupDelay(member.groupName);
    for (const name of member.names) {
      const delay = delays[name];
      measurements.push({
        target: { key: `${member.groupName}/${name}`, name, provider: null },
        status: typeof delay === 'number' && delay > 0 ? 'ok' : 'timeout',
        delayMs: typeof delay === 'number' && delay > 0 ? delay : null,
      });
    }
  }
  return {
    operationId,
    profileId: identity.profileId,
    generationId: identity.generationId,
    group: group ?? null,
    startedAt,
    finishedAt: new Date().toISOString(),
    measurements,
    complete: measurements.every((entry) => entry.status === 'ok'),
    skipped,
  };
}

/** Built-in outbounds that never answer a delay test. */
const UNTESTABLE_PROXIES: ReadonlySet<string> = new Set([
  'REJECT',
  'REJECT-DROP',
  'PASS',
]);

/** Domain error codes that have an honest IPC equivalent. */
const DOMAIN_ERROR_CODES: Readonly<Record<string, IpcErrorCode>> = {
  profile_not_found: 'not_found',
  group_not_found: 'not_found',
  node_not_found: 'not_found',
  asset_not_found: 'not_found',
  no_saved_generation: 'not_found',
  not_selectable: 'invalid_request',
  invalid_asset: 'invalid_request',
  asset_kind_mismatch: 'invalid_request',
  binding_invalid: 'invalid_request',
  missing_dependency: 'invalid_request',
  invalid_name: 'invalid_request',
  invalid_source: 'invalid_request',
  invalid_config: 'invalid_request',
  invalid_interval: 'invalid_request',
  invalid_clock: 'invalid_request',
  invalid_settings: 'invalid_request',
  invalid_selection: 'invalid_request',
  managed_key: 'invalid_request',
  not_refreshable: 'invalid_request',
  proxy_missing: 'invalid_request',
  profile_in_use: 'invalid_transition',
  selection_unverified: 'outcome_unknown',
  selection_stale: 'revision_conflict',
  revision_conflict: 'revision_conflict',
  state_missing: 'storage_failed',
  runtime_required: 'needs_administration',
  apply_failed: 'outcome_unknown',
};

/**
 * The group a client should open by default: the target of the final `MATCH`
 * rule in the applied generation, else the first declared proxy group that the
 * controller actually reports. `null` when neither can be read, which is honest
 * — the caller can then fall back instead of inventing a group name.
 */
function mainProxyGroup(
  instanceRoot: string,
  activeGenerationId: string | null,
  raw: Record<string, unknown>,
): string | null {
  if (activeGenerationId === null) return null;
  let candidate: Record<string, unknown>;
  try {
    candidate = loadPreparedGeneration(instanceRoot, activeGenerationId).candidate;
  } catch {
    return null;
  }
  const proxies = unwrapProxyMap(raw);
  const present = (name: string): boolean =>
    Array.isArray(entryOf(proxies, name)?.['all']);
  const rules = Array.isArray(candidate['rules']) ? candidate['rules'] : [];
  for (const rule of [...rules].reverse()) {
    if (typeof rule !== 'string') continue;
    const parts = rule.split(',');
    if ((parts[0] ?? '').trim().toUpperCase() !== 'MATCH') continue;
    const target = (parts[1] ?? '').trim();
    if (target !== '' && present(target)) return target;
    break;
  }
  const groups = candidate['proxy-groups'];
  if (Array.isArray(groups)) {
    for (const entry of groups) {
      if (typeof entry !== 'object' || entry === null) continue;
      const name = (entry as Record<string, unknown>)['name'];
      if (typeof name === 'string' && present(name)) return name;
    }
  }
  return null;
}

/** One proxy entry, tolerating both the flat map and the `{proxies:{…}}` envelope. */
function entryOf(
  proxies: Record<string, unknown>,
  name: string,
): Record<string, unknown> | undefined {
  const value = proxies[name];
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Operation kind for one mutation route. The Activity view lists operations by
 * kind, so a fixed `app.mutation` label makes every row look the same.
 */
export function operationKind(method: string, path: string): string {
  const parts = (path.split('?')[0] ?? '').replace(/^\/+/, '').split('/');
  const verb = method === 'DELETE' ? 'delete' : method === 'POST' ? 'set' : method.toLowerCase();
  if (parts[0] === 'proxies') return parts[1] === undefined ? 'proxy.list' : `proxy.${parts[1]}`;
  if (parts[0] === 'profiles') {
    const action = parts[2];
    if (parts.length === 1) return method === 'POST' ? 'profile.import' : `profile.${verb}`;
    if (action === undefined) return `profile.${verb}`;
    if (action === 'overrides') return `profile.override.${parts[3] ?? 'read'}`;
    return `profile.${action}`;
  }
  if (parts[0] === 'mode') return 'mode.set';
  if (parts[0] === 'logs') return `logs.${verb}`;
  if (parts[0] === 'connections') return parts[1] === undefined ? 'connection.close-all' : 'connection.close';
  if (parts[0] === 'service') return `service.${parts[1] ?? 'control'}`;
  if (parts[0] === 'core') return `core.${parts[1] ?? 'maintain'}`;
  if (parts[0] === 'settings') return 'profile.settings';
  if (parts[0] === 'schedule') return 'profile.schedule';
  return `app.${verb}`;
}

/** Validated override slot for a scoped `disable`; unset means the legacy reset. */
function overrideSlot(value: unknown): 'plain' | 'script' | 'mixin' {
  if (value === undefined) return 'script';
  if (value === 'plain' || value === 'script' || value === 'mixin') return value;
  throw new ApplicationError('invalid_request', 'override disable kind must be plain, script or mixin');
}

export function createApplicationRouter(
  instanceRoot: string,
  deps: AppRouterDeps,
): DaemonApplication {
  const state = (): StateV2 => {
    const value = readStateV2(instancePaths(instanceRoot).currentStateFile);
    if (value === undefined) {
      throw new ApplicationError('storage_failed', 'authoritative state is missing');
    }
    return value;
  };
  const instance = () => {
    const value = readInstance(instancePaths(instanceRoot).instanceFile);
    if (value === undefined) {
      throw new ApplicationError('storage_failed', 'instance.json is missing');
    }
    return value;
  };
  const epoch = newOperationEpoch(deps.random);
  const operationId = (): string => newOperationId(epoch, deps.random);
  const updateUserConfig = async (
    mutate: (current: UserConfig) => UserConfig,
  ): Promise<ReadUserConfigResult> => {
    if (deps.userConfig === undefined) {
      throw new ApplicationError('needs_administration', 'user configuration is unavailable');
    }
    const result = await deps.userConfig.update(mutate);
    if (result.reconciliation.state === 'failed' || result.reconciliation.state === 'invalid') {
      throw new ApplicationError(
        'outcome_unknown',
        `user config was saved but could not be reconciled: ${result.reconciliation.error.message}`,
      );
    }
    return result.current;
  };
  const overrides = new OverrideService(instanceRoot, {
    ...(deps.now === undefined ? {} : { now: deps.now }),
    ...(deps.userConfigPath === undefined ? {} : { userConfigPath: deps.userConfigPath }),
  });
  const controller = () => {
    const record = instance();
    return {
      endpoint: record.endpoints.controller,
      secret: deps.controllerSecret,
      mixedPort: record.endpoints.mixedPort,
    };
  };
  const refreshService = () =>
    new RefreshService(instanceRoot, {
      controller: controller(),
      overrides,
      ...(deps.download === undefined ? {} : { download: deps.download }),
      ...(deps.validate === undefined ? {} : { validate: deps.validate }),
      ...(deps.now === undefined ? {} : { now: deps.now }),
      ...(deps.random === undefined ? {} : { random: deps.random }),
      ...(deps.io === undefined ? {} : { io: deps.io }),
      ...(deps.lockOptions === undefined ? {} : { lockOptions: deps.lockOptions }),
    });
  const scriptActions = () =>
    new ScriptActions(instanceRoot, {
      controller: controller(),
      overrides,
      ...(deps.now === undefined ? {} : { now: deps.now }),
      ...(deps.random === undefined ? {} : { random: deps.random }),
      ...(deps.io === undefined ? {} : { io: deps.io }),
      ...(deps.lockOptions === undefined ? {} : { lockOptions: deps.lockOptions }),
      ...(deps.validate === undefined ? {} : { validate: deps.validate }),
    });

  const profileView = (record: StateV2['profiles'][string]) => ({
    profileId: record.profileId,
    name: record.name,
    sourceKind: record.source.kind,
    sourceRevision: record.sourceRevision,
    saved: record.saved,
    active: record.apply.kind,
    overrideKind: record.override.kind,
    settings: record.settings,
    selections: record.selections,
    schedule: record.schedule,
    metadata: {
      fetchedAt: record.metadata.fetchedAt,
      lastApplyAt: record.metadata.lastApplyAt,
      quota: record.metadata.quota,
    },
  });

  const dispatchInternal = async (
    method: string,
    path: string,
    body: unknown,
    fixedOperationId?: string,
  ): Promise<JsonValue> => {
      const [rawPath, query] = path.split('?');
      const parts = (rawPath ?? '/').split('/').filter((entry) => entry !== '');
      const params = new URLSearchParams(query ?? '');
      const current = state();

      if (method === 'GET' && parts.length === 1 && parts[0] === 'user-config') {
        if (deps.userConfig === undefined) {
          throw new ApplicationError('needs_administration', 'user configuration is unavailable');
        }
        const loaded = deps.userConfig.read();
        return {
          config: redactUserConfig(loaded.config),
          digest: loaded.digest,
          reconciliation: deps.userConfig.status(),
        } as unknown as JsonValue;
      }
      if (method === 'POST' && parts.length === 1 && parts[0] === 'user-config') {
        if (deps.userConfig === undefined) {
          throw new ApplicationError('needs_administration', 'user configuration is unavailable');
        }
        const input = (body ?? {}) as Record<string, unknown>;
        if (typeof input['expectedDigest'] !== 'string') {
          throw new ApplicationError('invalid_request', 'user-config save requires expectedDigest');
        }
        let next: UserConfig;
        try {
          next = parseUserConfig(input['config']);
        } catch (error) {
          throw new ApplicationError('invalid_request', messageOf(error));
        }
        const saved = await deps.userConfig.save(input['expectedDigest'], next);
        const reconciliation = saved.reconciliation;
        return {
          config: redactUserConfig(saved.current.config),
          digest: saved.current.digest,
          state:
            reconciliation.state === 'reconciled' || reconciliation.state === 'unchanged'
              ? 'succeeded'
              : 'saved_pending',
          error: 'error' in reconciliation ? reconciliation.error : null,
          reconciliation: reconciliation.record,
        } as unknown as JsonValue;
      }

      if (method === 'GET' && parts.length === 1 && parts[0] === 'profiles') {
        return [...Object.values(current.profiles).map(profileView)] as unknown as JsonValue;
      }
      if (method === 'GET' && parts[0] === 'profiles' && parts.length === 2) {
        const id = profileId(parts[1] as string, current);
        return profileView(current.profiles[id]!) as unknown as JsonValue;
      }
      if (method === 'POST' && parts.length === 1 && parts[0] === 'profiles') {
        const input = (body ?? {}) as Record<string, unknown>;
        if (typeof input['name'] !== 'string') {
          throw new ApplicationError('invalid_request', 'profile add requires a name');
        }
        const source =
          typeof input['url'] === 'string'
            ? { kind: 'url' as const, url: input['url'] }
            : typeof input['file'] === 'string'
              ? { kind: 'file' as const, path: input['file'] }
              : null;
        if (source === null) {
          throw new ApplicationError('invalid_request', 'profile add requires url or file');
        }
        if (deps.userConfig !== undefined) {
          const id = newProfileId(deps.random);
          const intervalSeconds = source.kind === 'url' ? 21_600 : null;
          await updateUserConfig((config) => parseUserConfig({
            ...config,
            profiles: [
              ...config.profiles,
              {
                profileId: id,
                name: input['name'],
                source,
                schedule: {
                  enabled: intervalSeconds !== null,
                  intervalSeconds,
                },
                settings: {},
                selections: {},
              },
            ],
          }));
          const after = state();
          const imported = after.profiles[id];
          if (imported === undefined) {
            throw new ApplicationError('outcome_unknown', 'the user config was saved but the profile was not imported');
          }
          return {
            profileId: id,
            generationId: imported.saved?.generationId ?? null,
            revision: after.revision,
            state: 'succeeded',
          } as unknown as JsonValue;
        }
        const profiles = new ProfileService(instanceRoot, {
          controller: controller(),
          ...(deps.userConfigPath === undefined ? {} : { userConfigPath: deps.userConfigPath }),
          ...(deps.fetchUrl === undefined ? {} : { fetchUrl: deps.fetchUrl }),
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(deps.random === undefined ? {} : { random: deps.random }),
          ...(deps.io === undefined ? {} : { io: deps.io }),
          ...(deps.lockOptions === undefined ? {} : { lockOptions: deps.lockOptions }),
        });
        const imported = await profiles.importProfile({
          name: input['name'],
          source,
          expectedRevision: current.revision,
          operationId: fixedOperationId ?? operationId(),
        });
        return {
          profileId: imported.profileId,
          generationId: imported.generationId,
          revision: imported.state.revision,
          state: 'succeeded',
        } as unknown as JsonValue;
      }
      if (method === 'DELETE' && parts[0] === 'profiles' && parts.length === 2) {
        const id = profileId(parts[1] as string, current);
        if (deps.userConfig !== undefined) {
          if (current.activeProfileId === id) {
            throw new ApplicationError('invalid_transition', 'select another profile before removing the active profile');
          }
          await updateUserConfig((config) => parseUserConfig({
            ...config,
            profiles: config.profiles.filter((profile) => profile.profileId !== id),
          }));
          return { revision: state().revision, state: 'succeeded' } as unknown as JsonValue;
        }
        const profiles = new ProfileService(instanceRoot, {
          controller: controller(),
          ...(deps.userConfigPath === undefined ? {} : { userConfigPath: deps.userConfigPath }),
        });
        const deleted = await profiles.deleteProfile({ profileId: id, expectedRevision: current.revision, operationId: fixedOperationId ?? operationId() });
        return { revision: deleted.state.revision, state: 'succeeded' } as unknown as JsonValue;
      }
      if (method === 'GET' && parts[0] === 'profiles' && parts[2] === 'activation-plan') {
        const id = profileId(parts[1] as string, current);
        return (await activationPlanFor(instanceRoot, current, id, deps)) as unknown as JsonValue;
      }
      if (method === 'POST' && parts[0] === 'profiles' && parts[2] === 'use') {
        if (deps.runtime === undefined) {
          throw new ApplicationError('needs_administration', 'switching profiles needs the daemon runtime');
        }
        const id = profileId(parts[1] as string, current);
        const input = (body ?? {}) as Record<string, unknown>;
        const hasPlan =
          input['expectedRevision'] !== undefined ||
          input['targetGenerationId'] !== undefined ||
          input['allowRestart'] !== undefined;
        let requiresRestart = false;
        let allowRestart = true;
        if (hasPlan) {
          const plan = await activationPlanFor(instanceRoot, current, id, deps);
          const expectedRevision = input['expectedRevision'];
          const targetGenerationId = input['targetGenerationId'];
          if (typeof expectedRevision === 'number' && expectedRevision !== current.revision) {
            throw new ApplicationError(
              'revision_conflict',
              `plan_conflict: revision changed from ${String(expectedRevision)} to ${String(current.revision)}; re-read the plan`,
            );
          }
          if (
            typeof targetGenerationId === 'string' &&
            targetGenerationId !== plan.targetGenerationId
          ) {
            throw new ApplicationError(
              'revision_conflict',
              'plan_conflict: the saved generation changed; re-read the plan',
            );
          }
          if (plan.effect === 'blocked') {
            throw new ApplicationError(
              'revision_conflict',
              `activation_blocked: ${plan.reasons.map((entry) => entry.message).join('; ')}`,
            );
          }
          const confirmed = input['allowRestart'] === true;
          const needsConfirmation = plan.effect === 'restart' || plan.effect === 'unknown';
          if (needsConfirmation && !confirmed) {
            throw new ApplicationError(
              'revision_conflict',
              `confirmation_required: ${plan.effect}; ${plan.impacts.join('; ') || plan.reasons.map((entry) => entry.message).join('; ')}`,
            );
          }
          requiresRestart = needsConfirmation;
          allowRestart = confirmed;
        }
        const profiles = new ProfileService(instanceRoot, {
          controller: controller(),
          ...(deps.userConfigPath === undefined ? {} : { userConfigPath: deps.userConfigPath }),
        });
        const result = await profiles.switchToSaved({
          profileId: id,
          expectedRevision: current.revision,
          operationId: fixedOperationId ?? operationId(),
          runtime: deps.runtime,
          mode: 'manual',
          requiresRestart,
          allowRestart,
          expectedPointer: readPointerTarget(instanceRoot),
        });
        if (deps.userConfig !== undefined) {
          await updateUserConfig((config) => parseUserConfig({
            ...config,
            activeProfileId: id,
          }));
        }
        return result as unknown as JsonValue;
      }
      if (method === 'POST' && parts[0] === 'profiles' && parts[2] === 'refresh') {
        const id = profileId(parts[1] as string, current);
        const input = (body ?? {}) as Record<string, unknown>;
        const doRefresh = async (): Promise<JsonValue> =>
          (await refreshService().refresh({
            profileId: id,
            operationId: fixedOperationId ?? operationId(),
            expectedRevision: current.revision,
            ...(current.profiles[id]?.sourceRevision === undefined
              ? {}
              : { expectedSourceRevision: current.profiles[id]!.sourceRevision }),
            mode: 'manual',
            allowRestart: false,
            ...(deps.runtime === undefined ? {} : { runtime: deps.runtime }),
          })) as unknown as JsonValue;
        if (input['noWait'] === true && deps.submit !== undefined) {
          const acceptedAt = new Date().toISOString();
          const submitted = await deps.submit(
            'profile.refresh',
            { profileId: id, expectedRevision: current.revision },
            doRefresh,
          );
          return {
            operationId: submitted.operationId,
            state: 'accepted',
            profileId: id,
            expectedRevision: current.revision,
            acceptedAt,
          } as unknown as JsonValue;
        }
        return doRefresh();
      }
      if (parts[0] === 'profiles' && parts[2] === 'settings') {
        const settings = new SettingsService(instanceRoot);
        const id = profileId(parts[1] as string, current);
        if (method === 'GET' && parts.length === 3) {
          return settings.read(id) as unknown as JsonValue;
        }
        if (method === 'POST' && parts.length === 3) {
          const input = (body ?? {}) as Record<string, unknown>;
          if (typeof input['key'] !== 'string') {
            throw new ApplicationError('invalid_request', 'settings set requires key');
          }
          if (deps.userConfig !== undefined) {
            const key = input['key'];
            await updateUserConfig((config) => parseUserConfig({
              ...config,
              profiles: config.profiles.map((profile) => profile.profileId !== id
                ? profile
                : { ...profile, settings: { ...profile.settings, [key]: decodeValue(input['value'], key) } }),
            }));
            return { revision: state().revision, state: 'succeeded' } as unknown as JsonValue;
          }
          const result = await settings.update({
            profileId: id,
            patch: { [input['key']]: decodeValue(input['value'], input['key']) },
            expectedRevision: current.revision,
            operationId: fixedOperationId ?? operationId(),
          });
          return { revision: result.state.revision, state: 'succeeded' } as unknown as JsonValue;
        }
        if (method === 'DELETE' && parts.length === 4) {
          if (deps.userConfig !== undefined) {
            const key = decodeURIComponent(parts[3] as string);
            await updateUserConfig((config) => parseUserConfig({
              ...config,
              profiles: config.profiles.map((profile) => {
                if (profile.profileId !== id) return profile;
                const settings = { ...profile.settings } as Record<string, unknown>;
                delete settings[key];
                return { ...profile, settings };
              }),
            }));
            return { revision: state().revision, state: 'succeeded' } as unknown as JsonValue;
          }
          const result = await settings.reset({
            profileId: id,
            keys: [decodeURIComponent(parts[3] as string)],
            expectedRevision: current.revision,
            operationId: fixedOperationId ?? operationId(),
          });
          return { revision: result.state.revision, state: 'succeeded' } as unknown as JsonValue;
        }
      }
      if (parts[0] === 'profiles' && parts[2] === 'schedule') {
        const schedules = new ScheduleService(instanceRoot, {
          ...(deps.now === undefined ? {} : { now: deps.now }),
        });
        const id = profileId(parts[1] as string, current);
        if (method === 'GET') return schedules.read(id) as unknown as JsonValue;
        if (method === 'POST') {
          if (current.profiles[id]?.source.kind !== 'url') {
            // Only a remote subscription can be refreshed; scheduling a local
            // file would fail on every tick, so refuse it up front.
            throw new ApplicationError(
              'invalid_request',
              'schedule requires a URL subscription; local file profiles are not refreshable',
            );
          }
          const input = (body ?? {}) as Record<string, unknown>;
          const interval = input['intervalSeconds'];
          if (typeof interval !== 'number') {
            throw new ApplicationError('invalid_request', 'schedule set requires intervalSeconds');
          }
          const expectedRevision = input['expectedRevision'];
          if (typeof expectedRevision !== 'number') {
            // A schedule edit is bound to the revision it was edited from; the
            // daemon must not silently apply it on top of a newer state.
            throw new ApplicationError(
              'invalid_request',
              'schedule set requires expectedRevision',
            );
          }
          if (deps.userConfig !== undefined) {
            if (current.revision !== expectedRevision) {
              throw new ApplicationError('revision_conflict', `state revision changed from ${String(expectedRevision)} to ${String(current.revision)}`);
            }
            await updateUserConfig((config) => parseUserConfig({
              ...config,
              profiles: config.profiles.map((profile) => profile.profileId !== id
                ? profile
                : { ...profile, schedule: { enabled: true, intervalSeconds: interval } }),
            }));
            return { revision: state().revision, state: 'succeeded' } as unknown as JsonValue;
          }
          const result = await schedules.set({
            profileId: id,
            intervalSeconds: interval,
            expectedRevision,
            operationId: fixedOperationId ?? operationId(),
          });
          return { revision: result.state.revision, state: 'succeeded' } as unknown as JsonValue;
        }
        if (method === 'DELETE') {
          const rawRevision = params.get('expectedRevision');
          const expectedRevision =
            rawRevision === null ? Number.NaN : Number(rawRevision);
          if (!Number.isInteger(expectedRevision)) {
            throw new ApplicationError(
              'invalid_request',
              'schedule disable requires expectedRevision',
            );
          }
          if (deps.userConfig !== undefined) {
            if (current.revision !== expectedRevision) {
              throw new ApplicationError('revision_conflict', `state revision changed from ${String(expectedRevision)} to ${String(current.revision)}`);
            }
            await updateUserConfig((config) => parseUserConfig({
              ...config,
              profiles: config.profiles.map((profile) => profile.profileId !== id
                ? profile
                : { ...profile, schedule: { enabled: false, intervalSeconds: null } }),
            }));
            return { revision: state().revision, state: 'succeeded' } as unknown as JsonValue;
          }
          const result = await schedules.disable({
            profileId: id,
            expectedRevision,
            operationId: fixedOperationId ?? operationId(),
          });
          return { revision: result.state.revision, state: 'succeeded' } as unknown as JsonValue;
        }
      }
      if (parts[0] === 'profiles' && parts[2] === 'overrides') {
        const id = profileId(parts[1] as string, current);
        if (method === 'GET') {
          const binding = current.profiles[id]?.override;
          return {
            binding,
            assets: overrides.listAssetRecords(id),
            conventionalScript: overrides.conventionalScriptStatus(id),
            scriptApply: deps.scriptApplyStatus?.(id) ?? null,
            follow:
              binding === undefined
                ? undefined
                : overrides.followStatus(id, binding),
          } as unknown as JsonValue;
        }
        if (method === 'POST' && parts[3] === 'import') {
          const input = (body ?? {}) as Record<string, unknown>;
          const kind = input['kind'];
          if (kind !== 'plain' && kind !== 'mixin' && kind !== 'script') {
            throw new ApplicationError('invalid_request', 'override import requires a valid kind');
          }
          if (typeof input['bytesBase64'] !== 'string') {
            throw new ApplicationError('invalid_request', 'override import requires bytesBase64');
          }
          const originPath =
            typeof input['origin'] === 'string' && input['origin'] !== ''
              ? input['origin']
              : undefined;
          const imported = await overrides.importAsset({
            profileId: id,
            kind: kind as OverrideAssetKind,
            bytes: Buffer.from(input['bytesBase64'], 'base64'),
            ...(originPath === undefined ? {} : { origin: { path: originPath } }),
          });
          // An explicit `follow` opt-in: the imported copy is what is bound now,
          // and the next generation re-reads the recorded path.
          const follow =
            input['follow'] === true && originPath !== undefined
              ? overrides.setFollow({
                  profileId: id,
                  enabled: true,
                  path: originPath,
                  binding: current.profiles[id]?.override ?? { kind: 'none', assetId: null },
                })
              : null;
          return {
            ...(imported as unknown as Record<string, unknown>),
            ...(follow === null ? {} : { follow }),
          } as unknown as JsonValue;
        }
        if (method === 'POST' && parts[3] === 'preview') {
          const input = (body ?? {}) as Record<string, unknown>;
          let draft: { bytes: Uint8Array } | undefined;
          if (typeof input['asset'] === 'string') {
            const asset = overrides.readAsset(id, input['asset']);
            if (asset.record.kind !== 'script' || asset.entryPath === null) {
              throw new ApplicationError('invalid_request', 'preview asset must be a script with an entry');
            }
            draft = { bytes: readFileSync(asset.entryPath) };
          }
          const preview = await scriptActions().preview({
            profileId: id,
            runScript: input['runScript'] === true,
            ...(draft === undefined ? {} : { draft }),
          });
          const result = {
            summary: preview.summary,
            runsScript: preview.runsScript,
            scriptExecuted: preview.scriptExecuted,
            validated: preview.validated,
            fullyValidated: preview.fullyValidated,
            restartRequired: preview.restartRequired,
            forcedKeys: preview.forcedKeys,
            settingOverrides: preview.settingOverrides,
            sourceChanged: preview.sourceChanged,
            sourcePath: preview.sourcePath,
            note: preview.note,
          };
          preview.cleanup();
          return result as unknown as JsonValue;
        }
        if (method === 'POST' && parts[3] === 'follow') {
          const input = (body ?? {}) as Record<string, unknown>;
          if (typeof input['enabled'] !== 'boolean') {
            throw new ApplicationError('invalid_request', 'follow requires enabled: true|false');
          }
          const binding = current.profiles[id]?.override;
          if (binding === undefined) {
            throw new ApplicationError('invalid_request', 'profile record is missing');
          }
          const policy = overrides.setFollow({
            profileId: id,
            enabled: input['enabled'],
            ...(typeof input['path'] === 'string' && input['path'] !== ''
              ? { path: input['path'] }
              : {}),
            binding,
          });
          return {
            follow: overrides.followStatus(id, binding),
            ...(policy.script === null ? {} : { sourcePath: policy.script.path }),
          } as unknown as JsonValue;
        }
        if (method === 'POST' && (parts[3] === 'bind' || parts[3] === 'disable')) {
          const input = (body ?? {}) as Record<string, unknown>;
          const asset = parts[3] === 'disable' ? null : input['asset'];
          if (asset !== null && typeof asset !== 'string') {
            throw new ApplicationError('invalid_request', 'override bind requires asset');
          }
          // `disable` stops one slot and keeps the other override kinds intact;
          // a bare `{asset:null}` bind would silently drop them all.
          const disableSlot = parts[3] === 'disable' ? overrideSlot(input['kind']) : undefined;
          if (current.activeProfileId === id) {
            if (deps.runtime === undefined) {
              throw new ApplicationError('needs_administration', 'the active profile needs the daemon runtime');
            }
            const kind =
              asset === null ? 'none' : overrides.readAsset(id, asset).record.kind;
            const result = await scriptActions().applyBinding({
              profileId: id,
              binding: { kind, assetId: asset },
              ...(disableSlot === undefined ? {} : { disableSlot }),
              expectedRevision: current.revision,
              operationId: fixedOperationId ?? operationId(),
              runtime: deps.runtime,
              expectedPointer: readPointerTarget(instanceRoot),
            });
            return {
              outcome: result.publication?.outcome ?? 'saved',
              generationId: result.generationId,
            } as unknown as JsonValue;
          }
          const kind = asset === null ? 'none' : overrides.readAsset(id, asset).record.kind;
          const result = disableSlot === undefined
            ? await overrides.bind({
                profileId: id,
                kind,
                assetId: asset,
                expectedRevision: current.revision,
                operationId: fixedOperationId ?? operationId(),
              })
            : await overrides.disableSlot({
                profileId: id,
                slot: disableSlot,
                expectedRevision: current.revision,
                operationId: fixedOperationId ?? operationId(),
              });
          return { revision: result.state.revision, state: 'succeeded' } as unknown as JsonValue;
        }
      }
      if (method === 'GET' && parts[0] === 'runtime') {
        if (deps.controllerClient?.fetchConfigs === undefined) {
          throw new ApplicationError('needs_administration', 'no controller runtime reader is assembled');
        }
        const configs = await deps.controllerClient.fetchConfigs();
        const tun = configs['tun'];
        return {
          mode: typeof configs['mode'] === 'string' ? configs['mode'] : null,
          tun: typeof tun === 'object' && tun !== null ? tun : null,
          mixedPort: typeof configs['mixed-port'] === 'number' ? configs['mixed-port'] : null,
          allowLan: typeof configs['allow-lan'] === 'boolean' ? configs['allow-lan'] : null,
        } as unknown as JsonValue;
      }
      if (parts[0] === 'logs') {
        if (deps.logs === undefined) {
          throw new ApplicationError('needs_administration', 'no controller log buffer is assembled');
        }
        if (method === 'GET') {
          const limit = Number(params.get('limit') ?? '200');
          return {
            lines: deps.logs.snapshot(
              Number.isFinite(limit) ? limit : 200,
              params.get('filter') ?? '',
            ),
            streamError: deps.logs.streamError(),
          } as unknown as JsonValue;
        }
        if (method === 'DELETE') {
          deps.logs.clear();
          return { state: 'succeeded' } as unknown as JsonValue;
        }
        if (method === 'POST') {
          const input = (body ?? {}) as Record<string, unknown>;
          if (typeof input['level'] !== 'string') {
            throw new ApplicationError('invalid_request', 'log level requires level');
          }
          deps.logs.setLevel(input['level']);
          return { level: input['level'], state: 'succeeded' } as unknown as JsonValue;
        }
      }
      if (parts[0] === 'connections') {
        if (method === 'GET' && parts.length === 1) {
          if (deps.controllerClient?.getConnections === undefined) {
            throw new ApplicationError('needs_administration', 'no controller connection reader is assembled');
          }
          return (await deps.controllerClient.getConnections()) as unknown as JsonValue;
        }
        if (method === 'DELETE' && parts.length === 1) {
          if (deps.controllerClient?.closeConnections === undefined) {
            throw new ApplicationError('needs_administration', 'no controller connection closer is assembled');
          }
          await deps.controllerClient.closeConnections();
          return { state: 'succeeded' } as unknown as JsonValue;
        }
        if (method === 'DELETE' && parts.length === 2) {
          if (deps.controllerClient?.closeConnection === undefined) {
            throw new ApplicationError('needs_administration', 'no controller connection closer is assembled');
          }
          await deps.controllerClient.closeConnection(decodeURIComponent(parts[1] as string));
          return { state: 'succeeded' } as unknown as JsonValue;
        }
      }
      if (method === 'GET' && parts[0] === 'proxies' && parts.length === 1) {
        if (deps.controllerClient === undefined) {
          throw new ApplicationError('needs_administration', 'no controller client is assembled');
        }
        const proxies = await deps.controllerClient.getProxies();
        // The controller always exposes its built-in `GLOBAL` group (every node),
        // so a client that just picks the first group lands on a catalogue entry
        // nobody selected. The applied config knows the real exit group.
        const mainGroup = mainProxyGroup(instanceRoot, current.activeGenerationId, proxies);
        return { ...proxies, mainGroup } as unknown as JsonValue;
      }
      if (method === 'POST' && parts[0] === 'proxies' && parts[1] === 'select') {
        if (deps.controllerClient === undefined) {
          throw new ApplicationError('needs_administration', 'no controller client is assembled');
        }
        const input = (body ?? {}) as Record<string, unknown>;
        if (typeof input['group'] !== 'string' || typeof input['node'] !== 'string') {
          throw new ApplicationError('invalid_request', 'select requires group and node');
        }
        const selection = new NodeSelectionService(instanceRoot, {
          client: deps.controllerClient,
          ...(deps.now === undefined ? {} : { now: deps.now }),
        });
        const result = await selection.select({
          profileId: current.activeProfileId ?? '',
          group: input['group'],
          node: input['node'],
          expectedRevision: current.revision,
          operationId: fixedOperationId ?? operationId(),
        });
        if (deps.userConfig !== undefined && current.activeProfileId !== null) {
          await updateUserConfig((config) => parseUserConfig({
            ...config,
            profiles: config.profiles.map((profile) => profile.profileId !== current.activeProfileId
              ? profile
              : { ...profile, selections: { ...profile.selections, [input['group'] as string]: input['node'] as string } }),
          }));
        }
        return result as unknown as JsonValue;
      }
      if (method === 'POST' && parts[0] === 'proxies' && parts[1] === 'test') {
        if (deps.controllerClient === undefined) {
          throw new ApplicationError('needs_administration', 'no controller client is assembled');
        }
        const input = (body ?? {}) as Record<string, unknown>;
        const group = typeof input['group'] === 'string' ? input['group'] : undefined;
        // Identity is stamped once, from the state the request arrived in.
        const identity = {
          profileId: current.activeProfileId ?? '',
          generationId: current.activeGenerationId ?? null,
        };
        const run = async (operationId: string | null): Promise<JsonValue> =>
          (await runGroupTest(deps, group, identity, operationId)) as unknown as JsonValue;
        if (input['noWait'] === true && deps.submit !== undefined) {
          const acceptedAt = new Date().toISOString();
          const submitted = await deps.submit(
            'proxy.test',
            { group: group ?? null, ...identity },
            () => run(null),
          );
          return {
            operationId: submitted.operationId,
            state: 'accepted',
            group: group ?? null,
            profileId: identity.profileId,
            generationId: identity.generationId,
            acceptedAt,
          } as unknown as JsonValue;
        }
        return run(null);
      }
      if (parts[0] === 'mode') {
        if (deps.controllerClient?.getMode === undefined) {
          throw new ApplicationError('needs_administration', 'no controller client is assembled');
        }
        if (method === 'GET') {
          return { mode: await deps.controllerClient.getMode() } as unknown as JsonValue;
        }
        if (method === 'POST') {
          const input = (body ?? {}) as Record<string, unknown>;
          const mode = input['mode'];
          if (typeof mode !== 'string' || !['rule', 'direct', 'global'].includes(mode.toLowerCase())) {
            throw new ApplicationError('invalid_request', 'mode must be rule, direct or global');
          }
          if (deps.controllerClient.setMode === undefined) {
            throw new ApplicationError('needs_administration', 'this controller cannot set mode');
          }
          await deps.controllerClient.setMode(mode.toLowerCase());
          return { mode: mode.toLowerCase(), state: 'succeeded' } as unknown as JsonValue;
        }
      }
      if (method === 'POST' && parts[0] === 'service' && parts.length === 2) {
        if (deps.service === undefined) {
          throw new ApplicationError('needs_administration', 'no service controller is assembled');
        }
        return (await deps.service.control(parts[1] as string)) as unknown as JsonValue;
      }
      if (method === 'POST' && parts[0] === 'core' && parts.length === 2) {
        if (deps.core === undefined) {
          throw new ApplicationError('needs_administration', 'no core maintenance adapter is assembled');
        }
        return (await deps.core.dispatch(parts[1] as string, body)) as unknown as JsonValue;
      }
      if (method === 'GET' && parts[0] === 'doctor') {
        const proxyAddr = typeof deps.proxyAddr === 'function'
          ? deps.proxyAddr()
          : deps.proxyAddr;
        const doctor = new DoctorService(instanceRoot, {
          ...(deps.now === undefined ? {} : { now: deps.now }),
          ...(deps.controllerClient?.getMode === undefined
            ? {}
            : { client: { getMode: () => deps.controllerClient!.getMode!() } }),
          ...(deps.exitIp === undefined ? {} : { exitIp: deps.exitIp }),
        });
        return (await doctor.run({
          network: params.get('network') === '1',
          ...(proxyAddr === undefined ? {} : { proxyAddr }),
        })) as unknown as JsonValue;
      }
      if (method === 'GET' && parts[0] === 'ip') {
        const proxyAddr = typeof deps.proxyAddr === 'function'
          ? deps.proxyAddr()
          : deps.proxyAddr;
        const exitIp = deps.exitIp ?? new ExitIpService({
          ...(deps.now === undefined ? {} : { now: deps.now }),
        });
        return (await exitIp.check({
          ...(proxyAddr === undefined ? {} : { proxyAddr }),
          allowDirect: params.get('direct') === '1',
          // `?fresh=1` is the startup check's contract: ask the sources now and
          // never answer with a cached report that would be passed off as new.
          forceFresh: params.get('fresh') === '1',
        })) as unknown as JsonValue;
      }
      throw new ApplicationError(
        'not_found',
        `application has no route for ${method} ${path}`,
      );
  };

  /**
   * Domain services throw their own error classes; without this they reach the
   * client as `internal_error` and a caller cannot branch on them.
   */
  const translate = (error: unknown): unknown => {
    if (error instanceof ApplicationError) return error;
    const code = typeof (error as { code?: unknown }).code === 'string'
      ? (error as { code: string }).code
      : null;
    if (code === null || !(error instanceof Error)) return error;
    const mapped = DOMAIN_ERROR_CODES[code];
    return mapped === undefined ? error : new ApplicationError(mapped, error.message);
  };

  return {
    async dispatch(method, path, body): Promise<JsonValue> {
      const run = async (operationId?: string): Promise<JsonValue> => {
        try {
          return await dispatchInternal(method, path, body, operationId);
        } catch (error) {
          throw translate(error);
        }
      };
      if (method !== 'GET' && deps.runOperation !== undefined) {
        return deps.runOperation(operationKind(method, path), { method, path, body }, run);
      }
      return run();
    },
    /**
     * Status needs one read-only view of the core that never fails. Both halves
     * are probed independently so a controller that cannot answer only costs the
     * version, never the state.
     */
    async coreStatus() {
      let state: CoreState = 'unknown';
      if (deps.coreState !== undefined) {
        try {
          state = await deps.coreState();
        } catch {
          state = 'unknown';
        }
      }
      let version: string | null = null;
      if (deps.coreVersion !== undefined) {
        try {
          version = await deps.coreVersion();
        } catch {
          version = null;
        }
      }
      return { state, version };
    },
  } satisfies DaemonApplication;
}
