/** Reconcile user YAML into validated saved generations and v2 state. */

import { dirname, resolve } from 'node:path';

import { generationConfigPath, instancePaths } from '../config/instance.js';
import { newOperationEpoch, newOperationId, type RandomBytes } from '../config/ids.js';
import type { JsonValue } from '../config/json.js';
import { readStateV2 } from '../config/state-v2.js';
import type { UserConfig, UserConfigProfile, UserConfigPortName, UserProfileSettings } from '../config/user-config.js';
import { inspectTunCapabilities, probePort } from '../setup/preflight.js';
import type { PortState, TunCapabilityReport } from '../setup/preflight.js';
import { classifyActivation, summarizeCandidate } from './activation.js';
import { loadPreparedGeneration } from './generation.js';
import { OverrideService } from './overrides.js';
import { ProfileService, readSourceRecord } from './profiles.js';
import { readPointerTarget } from './publish.js';
import { ScheduleService } from './schedule.js';
import { SettingsService } from './settings.js';
import { ScriptActions } from './script-actions.js';
import type { PublishRuntime } from './publish.js';

export interface UserConfigRuntimeOptions {
  readonly instanceRoot: string;
  readonly userConfigPath: string;
  readonly controller: {
    readonly endpoint: string;
    readonly secret: string;
    readonly mixedPort: number;
  };
  readonly runtime?: PublishRuntime;
  readonly validate?: (configPath: string) => Promise<void> | void;
  readonly coreState?: () => 'running' | 'stopped' | 'recovering' | 'unknown' | Promise<'running' | 'stopped' | 'recovering' | 'unknown'>;
  readonly fetchUrl?: ConstructorParameters<typeof ProfileService>[1]['fetchUrl'];
  readonly now?: () => Date;
  readonly random?: RandomBytes;
  readonly portProbe?: (port: number) => Promise<PortState>;
  readonly tunCapabilities?: () => TunCapabilityReport;
}

function operationFactory(random?: RandomBytes): () => string {
  const epoch = newOperationEpoch(random);
  return () => newOperationId(epoch, random);
}

function equal(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const NETWORK_PORT_SETTINGS: Readonly<Record<UserConfigPortName, string>> = {
  mixed: 'mixed-port',
  http: 'port',
  socks: 'socks-port',
  redir: 'redir-port',
  tproxy: 'tproxy-port',
};

/** Profile settings take precedence over the shared network defaults. */
export function effectiveUserProfileSettings(
  config: UserConfig,
  profile: UserConfigProfile,
): UserProfileSettings {
  const result: Record<string, unknown> = { ...profile.settings };
  for (const [portName, settingName] of Object.entries(NETWORK_PORT_SETTINGS) as [UserConfigPortName, string][]) {
    const port = config.network.ports[portName];
    if (result[settingName] === undefined && port !== null) result[settingName] = port;
  }
  if (result['tun'] === undefined) result['tun'] = { enable: config.network.tun.enabled };
  return result as UserProfileSettings;
}

export class UserConfigNetworkPreflightError extends Error {
  readonly code: 'port_occupied' | 'port_unknown' | 'tun_unavailable';

  constructor(code: UserConfigNetworkPreflightError['code'], message: string) {
    super(message);
    this.name = 'UserConfigNetworkPreflightError';
    this.code = code;
  }
}

function mappingOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function candidatePortValues(candidate: unknown): readonly number[] {
  const mapping = mappingOf(candidate);
  if (mapping === null) return [];
  return ['mixed-port', 'port', 'socks-port', 'redir-port', 'tproxy-port']
    .map((key) => mapping[key])
    .filter((value): value is number => typeof value === 'number' && value > 0);
}

function candidateTunEnabled(candidate: unknown): boolean {
  const tun = mappingOf(mappingOf(candidate)?.['tun']);
  return tun?.['enable'] === true;
}

async function preflightUserConfigNetwork(
  config: UserConfig,
  options: UserConfigRuntimeOptions,
  state: NonNullable<ReturnType<typeof readStateV2>>,
): Promise<void> {
  const activeProfile = config.activeProfileId === null
    ? undefined
    : config.profiles.find((profile) => profile.profileId === config.activeProfileId);
  const desired = activeProfile === undefined
    ? null
    : effectiveUserProfileSettings(config, activeProfile);
  const desiredTunEnabled = desired?.tun?.enable ?? config.network.tun.enabled;
  let activeCandidate: unknown | null = null;
  if (state.activeGenerationId !== null) {
    try {
      activeCandidate = loadPreparedGeneration(options.instanceRoot, state.activeGenerationId).candidate;
    } catch {
      // Missing or unreadable current state cannot be treated as a capability pass.
    }
  }
  let coreRunning = false;
  if (options.coreState !== undefined) {
    try {
      coreRunning = (await options.coreState()) === 'running';
    } catch {
      coreRunning = false;
    }
  }

  if (desiredTunEnabled && !(coreRunning && candidateTunEnabled(activeCandidate))) {
    const capabilities = (options.tunCapabilities ?? inspectTunCapabilities)();
    if (!capabilities.available) {
      const detail = capabilities.reasons.join('; ') || 'required TUN capabilities are unavailable';
      throw new UserConfigNetworkPreflightError(
        'tun_unavailable',
        `cannot enable TUN in this Linux environment: ${detail}. Provide the device and CAP_NET_ADMIN to the container, or keep TUN disabled; the existing runtime was left unchanged`,
      );
    }
  }

  if (desired === null) return;
  const currentPorts = new Set(candidatePortValues(activeCandidate));
  const portProbe = options.portProbe ?? probePort;
  for (const [portName, settingName] of Object.entries(NETWORK_PORT_SETTINGS) as [UserConfigPortName, string][]) {
    const raw = (desired as Record<string, unknown>)[settingName];
    if (typeof raw !== 'number' || raw <= 0) continue;
    if (coreRunning && currentPorts.has(raw)) continue;
    const stateAtPort = await portProbe(raw);
    if (stateAtPort === 'free') continue;
    const code = stateAtPort === 'occupied' ? 'port_occupied' : 'port_unknown';
    const detail = stateAtPort === 'occupied'
      ? `port ${String(raw)} (${portName}) already has a listener in this Linux environment`
      : `port ${String(raw)} (${portName}) could not be checked in this Linux environment`;
    throw new UserConfigNetworkPreflightError(
      code,
      `${detail}; choose another port. No process was stopped and no host-wide or published-port setting was changed`,
    );
  }
}

/**
 * Reconcile desired profile identity/source/settings/schedule to state. Active
 * settings use the normal candidate publish path; restart-required changes are
 * saved as pending and keep the prior runtime in place.
 */
export async function applyUserConfigToInstance(
  config: UserConfig,
  options: UserConfigRuntimeOptions,
): Promise<void> {
  const operationId = operationFactory(options.random);
  const profiles = new ProfileService(options.instanceRoot, {
    controller: options.controller,
    userConfigPath: options.userConfigPath,
    ...(options.fetchUrl === undefined ? {} : { fetchUrl: options.fetchUrl }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.random === undefined ? {} : { random: options.random }),
  });
  const settings = new SettingsService(options.instanceRoot);
  const schedules = new ScheduleService(options.instanceRoot, {
    ...(options.now === undefined ? {} : { now: options.now }),
  });

  let state = readStateV2(instancePaths(options.instanceRoot).currentStateFile);
  if (state === undefined) throw new Error('authoritative state is missing');
  await preflightUserConfigNetwork(config, options, state);
  const overrides = new OverrideService(options.instanceRoot, {
    userConfigPath: options.userConfigPath,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const scriptActions = new ScriptActions(options.instanceRoot, {
    controller: options.controller,
    overrides,
    ...(options.validate === undefined ? {} : { validate: options.validate }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.random === undefined ? {} : { random: options.random }),
  });

  for (const desired of config.profiles) {
    let existing = state.profiles[desired.profileId];
    const sourceLocation = desired.source.kind === 'url'
      ? desired.source.url
      : desired.source.path.startsWith('/')
        ? desired.source.path
        : resolve(dirname(options.userConfigPath), desired.source.path);
    if (existing === undefined) {
      const source = desired.source.kind === 'url'
        ? desired.source
        : {
            kind: 'file' as const,
            path: sourceLocation,
          };
      await profiles.importProfile({
        profileId: desired.profileId,
        name: desired.name,
        source,
        expectedRevision: state.revision,
        operationId: operationId(),
      });
      state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
      existing = state.profiles[desired.profileId];
    } else {
      const source = readSourceRecord(options.instanceRoot, desired.profileId, existing.sourceRevision);
      if (source.kind !== desired.source.kind || source.location !== sourceLocation) {
        const nextSource = desired.source.kind === 'url'
          ? desired.source
          : { kind: 'file' as const, path: sourceLocation };
        await profiles.editSource({
          profileId: desired.profileId,
          source: nextSource,
          expectedRevision: state.revision,
          operationId: operationId(),
        });
        state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
        existing = state.profiles[desired.profileId]!;
      }
      if (existing.name !== desired.name) {
        await profiles.renameProfile({
          profileId: desired.profileId,
          name: desired.name,
          expectedRevision: state.revision,
          operationId: operationId(),
        });
        state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
        existing = state.profiles[desired.profileId]!;
      }
    }

    const currentSettings = existing?.settings ?? {};
    const desiredSettings = effectiveUserProfileSettings(config, desired);
    if (!equal(currentSettings, desiredSettings)) {
      const applied = await scriptActions.applySettings({
        profileId: desired.profileId,
        settings: desiredSettings as Readonly<Record<string, JsonValue>>,
        expectedRevision: state.revision,
        operationId: operationId(),
        ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
      });
      state = applied.state;
      existing = state.profiles[desired.profileId]!;
    }

    const currentSelections = existing?.selections ?? {};
    const removedSelections = Object.keys(currentSelections).filter((key) => !(key in desired.selections));
    for (const group of removedSelections) {
      await settings.clearSelection({
        profileId: desired.profileId,
        group,
        expectedRevision: state.revision,
        operationId: operationId(),
      });
      state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
    }
    for (const [group, node] of Object.entries(desired.selections)) {
      if (currentSelections[group] === node) continue;
      await settings.selectNode({
        profileId: desired.profileId,
        group,
        node,
        expectedRevision: state.revision,
        operationId: operationId(),
      });
      state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
    }

    const currentSchedule = schedules.read(desired.profileId);
    if (
      currentSchedule.enabled !== desired.schedule.enabled ||
      currentSchedule.intervalSeconds !== desired.schedule.intervalSeconds
    ) {
      const scheduleInput = {
        profileId: desired.profileId,
        expectedRevision: state.revision,
        operationId: operationId(),
      };
      if (desired.schedule.enabled && desired.schedule.intervalSeconds !== null) {
        await schedules.set({ ...scheduleInput, intervalSeconds: desired.schedule.intervalSeconds });
      } else {
        await schedules.disable(scheduleInput);
      }
      state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
    }
  }

  state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
  const currentActive = state.activeProfileId === null
    ? null
    : state.profiles[state.activeProfileId] ?? null;
  const activeSavedGenerationChanged = currentActive?.saved !== null &&
    currentActive?.saved !== undefined &&
    currentActive.saved.generationId !== state.activeGenerationId &&
    currentActive.apply.kind !== 'pending_restart';
  if (state.activeProfileId !== config.activeProfileId || activeSavedGenerationChanged) {
    const targetId = config.activeProfileId ?? state.activeProfileId;
    if (targetId === null) {
      if (state.activeProfileId !== null) {
        throw new Error('clearing the active profile requires selecting another saved profile first');
      }
    } else {
      if (options.runtime === undefined) throw new Error('active profile changes need the daemon runtime');
      const targetRecord = state.profiles[targetId];
      if (targetRecord?.saved === null || targetRecord === undefined) {
        throw new Error(`active profile ${targetId} has no saved generation`);
      }
      let targetCandidate: unknown;
      try {
        targetCandidate = loadPreparedGeneration(options.instanceRoot, targetRecord.saved.generationId).candidate;
      } catch {
        throw new Error(`saved generation for active profile ${targetId} is unreadable`);
      }
      const activeCandidate = state.activeGenerationId === null
        ? null
        : loadPreparedGeneration(options.instanceRoot, state.activeGenerationId).candidate;
      const core = options.coreState === undefined ? 'unknown' : await options.coreState();
      const plan = classifyActivation({
        active: activeCandidate === null
          ? { kind: 'none' }
          : { kind: 'present', candidate: summarizeCandidate(activeCandidate) },
        target: { kind: 'present', candidate: summarizeCandidate(targetCandidate) },
        core,
      });
      if (plan.effect !== 'reload' && plan.effect !== 'pending_start') {
        throw new Error(`active profile change was not applied: ${plan.effect}; ${plan.reasons.map((reason) => reason.message).join('; ')}`);
      }
      if (options.validate !== undefined) {
        await options.validate(generationConfigPath(options.instanceRoot, targetRecord.saved.generationId));
      }
      await profiles.switchToSaved({
        profileId: targetId,
        expectedRevision: state.revision,
        operationId: operationId(),
        runtime: options.runtime,
        mode: 'manual',
        requiresRestart: false,
        expectedPointer: readPointerTarget(options.instanceRoot),
      });
      state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
    }
  }

  for (const profileId of Object.keys(state.profiles)) {
    if (config.profiles.some((profile) => profile.profileId === profileId)) continue;
    if (state.activeProfileId === profileId) {
      throw new Error(`active profile ${profileId} cannot be removed until another profile is selected`);
    }
    await profiles.deleteProfile({
      profileId,
      expectedRevision: state.revision,
      operationId: operationId(),
    });
    state = readStateV2(instancePaths(options.instanceRoot).currentStateFile)!;
  }

  // Network/TUN and UI preferences are stored in YAML. Their environment
  // preflight and runtime application are supplied by the later install/apply
  // workflows; this projection only owns per-profile state.
}
