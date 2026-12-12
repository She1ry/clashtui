/**
 * Production daemon assembly: controller-backed application, publisher runtime
 * and the background refresh scheduler.
 *
 * The daemon only assembles adapters; every business write still goes through
 * the application router's revision checks. Tests inject a fake application and
 * never reach this module.
 */

import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import YAML from 'yaml';

import type { InstanceRecord } from '../config/instance.js';
import { instancePaths } from '../config/instance.js';
import { newOperationEpoch, newOperationId } from '../config/ids.js';
import { readStateV2 } from '../config/state-v2.js';
import { resolveUserConfigPath, readUserConfigFile, type UserConfig } from '../config/user-config.js';
import {
  UserConfigReconciler,
  type UserConfigReconciliationResult,
} from '../application/user-config-reconciliation.js';
import { migrateInstanceUserConfig } from '../application/user-config-migration.js';
import { applyUserConfigToInstance } from '../application/user-config-runtime.js';
import {
  ConventionalScriptWatcher,
  type ConventionalScriptPlan,
} from '../application/conventional-script-watcher.js';
import { loadPreparedGeneration } from '../application/generation.js';
import { ScriptActions } from '../application/script-actions.js';
import { readPointerTarget } from '../application/publish.js';
import { ControllerClient } from '../controller/client.js';
import { createMihomoPublishRuntime } from '../application/runtime.js';
import { OverrideService } from '../application/overrides.js';
import { RefreshCoordinator, RefreshScheduler, RefreshService } from '../application/refresh.js';
import { BackgroundService } from '../service/background.js';
import { ForegroundManagedService, foregroundServiceStatus } from '../service/foreground.js';
import { createCoreCommand as createCoreMaintenanceCommand } from '../core/command.js';
import { createFetchReleaseHttp, createGithubReleaseSource } from '../core/releases.js';
import { ExitIpService } from '../application/exit-ip.js';
import { createApplicationRouter } from './app-router.js';
import { ControllerLogBuffer } from './log-buffer.js';
import type { DaemonApplication, TrafficSnapshot } from './application.js';
import { TrafficMeter } from './traffic.js';

export interface ProductionApplication extends DaemonApplication {
  start?(): Promise<void>;
  stop?(): Promise<void>;
  /** The user-owned configuration path selected by the production assembly. */
  readonly userConfigPath: string;
  /**
   * The `<core> -t` validator this daemon hands to the router and the scheduler.
   * It is exposed because both dependencies are optional: dropping it from the
   * assembly is silent (previews keep reporting `validated: false`), so the
   * wiring needs something an assembly test can assert.
   */
  readonly validate?: (configPath: string) => Promise<void> | void;
  /**
   * The one exit-IP service this daemon serves `/v1/app/ip` from. It is exposed
   * for the same reason as `validate`: an optional dependency that nothing wires
   * fails silently (a new service per request would also lose the cache, so
   * `?fresh=1` would look indistinguishable from a normal call).
   */
  readonly exitIp?: ExitIpService;
}

/** A core version string is short, printable and contains no whitespace. */
const CORE_VERSION_PATTERN = /^[0-9A-Za-z.+-]{1,32}$/;
/** Status is polled; never wait on the controller for longer than this. */
const CORE_VERSION_TIMEOUT_MS = 1_500;
/** A failed or successful read is reused briefly so polling cannot hammer it. */
const CORE_VERSION_TTL_MS = 5_000;

/**
 * Accept both the raw controller body (`{"meta":true,"version":"v1.19.29"}`)
 * and a bare version string. Anything unreadable or out of range becomes `null`,
 * which the UI reports as "not reported" rather than guessing a value.
 */
export function normalizeCoreVersion(raw: string | null): string | null {
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  let value = trimmed;
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const version =
        typeof parsed === 'object' && parsed !== null
          ? (parsed as { version?: unknown })['version']
          : undefined;
      if (typeof version !== 'string') return null;
      value = version;
    } catch {
      return null;
    }
  }
  return CORE_VERSION_PATTERN.test(value) ? value : null;
}

function activeConfigPath(instanceRoot: string): string | null {
  const current = join(instanceRoot, 'runtime', 'current');
  try {
    const stats = lstatSync(current);
    if (!stats.isSymbolicLink()) {
      throw new Error(
        `${current} is a regular file; runtime/current must be a symlink to a managed config`,
      );
    }
    const target = readlinkSync(current);
    return resolve(instanceRoot, 'runtime', target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function conventionalScriptPlan(
  instanceRoot: string,
  overrides: OverrideService,
): ConventionalScriptPlan {
  const state = readStateV2(instancePaths(instanceRoot).currentStateFile);
  if (state === undefined || state.activeProfileId === null) {
    return { kind: 'none', signature: 'no-active-profile' };
  }
  const profileId = state.activeProfileId;
  const profile = state.profiles[profileId];
  if (profile === undefined) {
    return {
      kind: 'failed',
      signature: `missing-profile:${profileId}:${String(state.revision)}`,
      profileId,
      digest: null,
      stage: 'read',
      code: 'profile_not_found',
      message: `active profile ${profileId} is missing from state`,
    };
  }

  let scriptSnapshot;
  try {
    scriptSnapshot = overrides.conventionalScriptSnapshot(profileId);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return {
      kind: 'failed',
      signature: `script-inspection-failed:${profileId}:${String(code ?? 'unknown')}`,
      profileId,
      digest: null,
      stage: 'read',
      code: typeof code === 'string' ? code : 'source_unreadable',
      message: error instanceof Error ? error.message : 'conventional script cannot be inspected',
    };
  }
  const signatureBase = {
    profileId,
    activeGenerationId: state.activeGenerationId,
    fileEnabled: scriptSnapshot.enabled,
    fileReadable: scriptSnapshot.readable,
    fileDigest: scriptSnapshot.digest,
  };
  if (!scriptSnapshot.readable) {
    return {
      kind: 'failed',
      signature: JSON.stringify(signatureBase),
      profileId,
      digest: null,
      stage: 'read',
      code: 'source_unreadable',
      message: scriptSnapshot.error ?? `conventional script ${scriptSnapshot.file} is unreadable`,
    };
  }

  let desiredScriptDigest: string | null;
  try {
    desiredScriptDigest = overrides.bindingInputs(profileId, profile.override).script?.digest ?? null;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return {
      kind: 'failed',
      signature: JSON.stringify({ ...signatureBase, bindingError: String(code ?? 'unknown') }),
      profileId,
      digest: scriptSnapshot.digest,
      stage: 'read',
      code: typeof code === 'string' ? code : 'asset_unreadable',
      message: error instanceof Error ? error.message : 'profile script binding cannot be read',
    };
  }

  let activeScriptDigest: string | null = null;
  if (state.activeGenerationId !== null) {
    try {
      activeScriptDigest = loadPreparedGeneration(
        instanceRoot,
        state.activeGenerationId,
      ).manifest.assets.script;
    } catch (error) {
      return {
        kind: 'failed',
        signature: JSON.stringify({ ...signatureBase, desiredScriptDigest, activeUnreadable: true }),
        profileId,
        digest: desiredScriptDigest,
        stage: 'apply',
        code: 'active_generation_unreadable',
        message: error instanceof Error ? error.message : 'active generation cannot be read',
      };
    }
  }
  const signature = JSON.stringify({
    ...signatureBase,
    desiredScriptDigest,
    activeScriptDigest,
  });
  return {
    kind: desiredScriptDigest === activeScriptDigest ? 'in_sync' : 'apply',
    signature,
    profileId,
    digest: desiredScriptDigest,
  };
}

/** Read the controller secret from the active generation, never from argv. */
export function readControllerSecret(instanceRoot: string): string | undefined {
  const configPath = activeConfigPath(instanceRoot);
  if (configPath === null || !existsSync(configPath)) return undefined;
  try {
    const value = YAML.parse(readFileSync(configPath, 'utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return undefined;
    }
    const secret = (value as Record<string, unknown>)['secret'];
    return typeof secret === 'string' && secret !== '' ? secret : undefined;
  } catch {
    return undefined;
  }
}

function activeProxyAddress(instanceRoot: string, fallbackPort: number): string | undefined {
  const state = readStateV2(instancePaths(instanceRoot).currentStateFile);
  if (state?.activeGenerationId !== null && state?.activeGenerationId !== undefined) {
    try {
      const candidate = loadPreparedGeneration(instanceRoot, state.activeGenerationId).candidate;
      const mixed = candidate['mixed-port'];
      if (typeof mixed === 'number' && mixed > 0) return `http://127.0.0.1:${String(mixed)}`;
      const http = candidate['port'];
      if (typeof http === 'number' && http > 0) return `http://127.0.0.1:${String(http)}`;
      return undefined;
    } catch {
      return undefined;
    }
  }
  return fallbackPort > 0 ? `http://127.0.0.1:${String(fallbackPort)}` : undefined;
}

export function createProductionApplication(
  instanceRoot: string,
  instance: InstanceRecord,
  options: {
    readonly runOperation?: import('./app-router.js').AppRouterDeps['runOperation'];
    readonly submit?: import('./app-router.js').AppRouterDeps['submit'];
    /** Tests supply a service backed by a fake source; production builds its own. */
    readonly exitIp?: ExitIpService;
    /** Isolated assembly seam; normal startup resolves XDG_CONFIG_HOME/HOME. */
    readonly userConfigPath?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly fetchUrl?: import('../application/profiles.js').ProfileServiceDeps['fetchUrl'];
    readonly now?: () => Date;
  } = {},
): ProductionApplication {
  const paths = instancePaths(instanceRoot);
  const userConfigPath = options.userConfigPath ?? resolveUserConfigPath({
    ...process.env,
    ...options.env,
  });
  const secret = readControllerSecret(instanceRoot) ?? '';
  const client = new ControllerClient({
    baseUrl: instance.endpoints.controller,
    ...(secret === '' ? {} : { secret }),
    timeoutMs: 5_000,
  });
  const coreService = instance.backend === 'external'
    ? new ForegroundManagedService(instanceRoot)
    : new BackgroundService({
        backend: instance.backend,
        serviceName: instance.services.core,
      });
  const coreIsRunning = async (): Promise<boolean> => {
    if (instance.backend === 'external') {
      return foregroundServiceStatus(instanceRoot).corePid !== null;
    }
    try {
      await coreService.control('status');
      return true;
    } catch {
      return false;
    }
  };
  const readCoreState = async (): Promise<'running' | 'stopped' | 'unknown'> => {
    if (instance.backend === 'external') {
      try {
        return foregroundServiceStatus(instanceRoot).corePid === null ? 'stopped' : 'running';
      } catch {
        return 'unknown';
      }
    }
    try {
      await coreService.control('status');
      return 'running';
    } catch (error) {
      return (error as { code?: string }).code === 'service_failed' ? 'stopped' : 'unknown';
    }
  };
  const runtime = createMihomoPublishRuntime({
    binPath: join(paths.binDir, 'current', 'mihomo'),
    configDir: join(instanceRoot, 'runtime'),
    client,
    isCoreRunning: coreIsRunning,
    restart: async () => {
      await coreService.control('restart');
    },
  });
  const overrides = new OverrideService(instanceRoot, { userConfigPath });
  // One validator, one source of truth: the publisher's pre-check is the same
  // `<core> -t` call. Handing it to the router and the scheduler makes
  // `override preview --run-script` a real check instead of a field that can
  // never be true, and lets an automatic refresh fail before it publishes. Both
  // dependencies are optional, so leaving them unset is silent — which is how
  // `validated: false` became permanent.
  const validate = runtime.check;
  const scriptOperationEpoch = newOperationEpoch();
  const scriptWatcher = new ConventionalScriptWatcher({
    userConfigPath,
    ...(options.now === undefined ? {} : { now: options.now }),
    inspect: () => conventionalScriptPlan(instanceRoot, overrides),
    apply: async (profileId) => {
      const state = readStateV2(instancePaths(instanceRoot).currentStateFile);
      if (state === undefined) throw new Error('authoritative state is missing');
      const profile = state.profiles[profileId];
      if (profile === undefined || state.activeProfileId !== profileId) {
        const error = new Error('active profile changed before the script candidate could be applied');
        Object.assign(error, { code: 'revision_conflict' });
        throw error;
      }
      const actions = new ScriptActions(instanceRoot, {
        controller: {
          endpoint: instance.endpoints.controller,
          secret,
          mixedPort: instance.endpoints.mixedPort,
        },
        overrides,
        validate,
        ...(options.now === undefined ? {} : { now: options.now }),
      });
      const result = await actions.applyBinding({
        profileId,
        binding: profile.override,
        expectedRevision: state.revision,
        operationId: newOperationId(scriptOperationEpoch),
        runtime,
        mode: 'automatic',
        expectedPointer: readPointerTarget(instanceRoot),
      });
      const publication = result.publication;
      const appliedScriptDigest = loadPreparedGeneration(
        instanceRoot,
        result.generationId,
      ).manifest.assets.script;
      if (publication === null) {
        return {
          state: 'failed' as const,
          digest: appliedScriptDigest,
          stage: 'conflict' as const,
          code: 'active_profile_changed',
          message: 'the profile stopped being active before the candidate could be applied',
        };
      }
      if (publication.outcome === 'pending_restart') {
        return {
          state: 'pending_restart' as const,
          digest: appliedScriptDigest,
          code: 'restart_required',
          message: 'script candidate is saved; a core restart is required to activate it',
        };
      }
      if (publication.outcome === 'saved_pending_start') {
        return {
          state: 'pending_start' as const,
          digest: appliedScriptDigest,
          code: 'core_stopped',
          message: 'script candidate is saved and will activate when the core starts',
        };
      }
      if (publication.failure !== null) {
        return {
          state: 'failed' as const,
          digest: appliedScriptDigest,
          stage: publication.failure.code === 'precheck_failed' ? 'precheck' as const : 'apply' as const,
          code: publication.failure.code,
          message: publication.failure.message,
        };
      }
      return {
        state: 'applied' as const,
        digest: appliedScriptDigest,
        message: publication.outcome === 'applied_confirmed'
          ? 'script candidate was applied and confirmed'
          : 'script candidate was applied; runtime confirmation is unavailable',
      };
    },
  });
  const refresh = new RefreshService(instanceRoot, {
    controller: {
      endpoint: instance.endpoints.controller,
      secret,
      mixedPort: instance.endpoints.mixedPort,
    },
    overrides,
  });
  const scheduler = new RefreshScheduler(instanceRoot, new RefreshCoordinator(refresh), {
    runtime,
    validate,
    tickMs: 60_000,
  });
  const logBuffer = new ControllerLogBuffer({
    controller: instance.endpoints.controller,
    ...(secret === '' ? {} : { secret }),
  });
  // Memoized core-version read; the dependency below fills it.
  let versionReadAt = 0;
  let versionValue: string | null = null;
const trafficMeter = new TrafficMeter();
const trafficProbe = async (): Promise<TrafficSnapshot | null> => {
  const nowMs = Date.now();
  if (!trafficMeter.shouldFetch(nowMs)) return trafficMeter.current();
  try {
    return trafficMeter.sample(await client.connections(), nowMs);
  } catch {
    // An unreachable controller is not zero traffic: keep the last measurement.
    return trafficMeter.current();
  }
};
  const coreCommand = createCoreMaintenanceCommand({
    instanceRoot,
    service: {
      restart: async () => {
        await coreService.control('restart');
      },
      health: async () => {
        try {
          await client.version();
          return true;
        } catch {
          return false;
        }
      },
    },
    releases: createGithubReleaseSource(createFetchReleaseHttp()),
    arch: process.arch,
  });
  const exitIp = options.exitIp ?? new ExitIpService({});
  const reconciler = new UserConfigReconciler(instanceRoot, {
    userConfigPath,
    ...(options.now === undefined ? {} : { now: options.now }),
    apply: async (config: UserConfig) => {
      await applyUserConfigToInstance(config, {
        instanceRoot,
        userConfigPath,
        controller: {
          endpoint: instance.endpoints.controller,
          secret,
          mixedPort: instance.endpoints.mixedPort,
        },
        runtime,
        validate,
        ...(options.fetchUrl === undefined ? {} : { fetchUrl: options.fetchUrl }),
        ...(options.now === undefined ? {} : { now: options.now }),
        coreState: readCoreState,
      });
    },
  });
  const userConfigGateway = {
    read: () => readUserConfigFile(userConfigPath),
    status: () => reconciler.status(),
    async save(expectedDigest: string, config: UserConfig) {
      const result = await reconciler.saveFromClient(expectedDigest, config);
      return { current: readUserConfigFile(userConfigPath), reconciliation: result.reconciliation };
    },
    async update(mutate: (current: UserConfig) => UserConfig) {
      const current = readUserConfigFile(userConfigPath);
      const result = await reconciler.saveFromClient(current.digest, mutate(current.config));
      return { current: readUserConfigFile(userConfigPath), reconciliation: result.reconciliation };
    },
  };
  const application = createApplicationRouter(instanceRoot, {
    controllerSecret: secret,
    runtime,
    validate,
    controllerClient: client,
    service: {
      control: async (operation) => {
        if (operation === 'install' || operation === 'remove') {
          if (instance.backend === 'external') {
            return (await new ForegroundManagedService(instanceRoot).control(operation)).stdout;
          }
          const nativeService = new BackgroundService({
            backend: instance.backend,
            serviceName: instance.services.core,
          });
          if (operation === 'install') {
            await nativeService.install({ allowAdministration: true });
          } else {
            await nativeService.remove({ allowAdministration: true });
          }
          return `${instance.services.core} ${operation} completed`;
        }
        const result = await coreService.control(operation as never);
        return result.stdout;
      },
    },
    coreState: readCoreState,
    coreVersion: async () => {
      const nowMs = Date.now();
      if (nowMs - versionReadAt < CORE_VERSION_TTL_MS) return versionValue;
      const deadline = new Promise<null>((resolve) => {
        const timer = setTimeout(() => {
          resolve(null);
        }, CORE_VERSION_TIMEOUT_MS);
        timer.unref?.();
      });
      try {
        const body = await Promise.race([client.version(), deadline]);
        versionValue = normalizeCoreVersion(body);
      } catch {
        versionValue = null;
      }
      versionReadAt = nowMs;
      return versionValue;
    },
    proxyAddr: () => activeProxyAddress(instanceRoot, instance.endpoints.mixedPort),
    // One instance for the daemon's lifetime: the cache is per proxy target and
    // `?fresh=1` bypasses it, which is only meaningful with a shared service.
    exitIp,
    core: {
      dispatch: async (operation: string, body: unknown) => {
        const result = await coreCommand.dispatch(operation, body);
        if (operation !== 'status' || typeof result !== 'object' || result === null) {
          return result;
        }
        // The filesystem can say what clashtui installed; only the controller can
        // say what is running, which is exactly what an operator needs when the
        // core was installed by hand.
        let runningVersion: string | null = null;
        try {
          runningVersion = normalizeCoreVersion(await client.version());
        } catch {
          runningVersion = null;
        }
        return { ...(result as Record<string, unknown>), runningVersion };
      },
    },
    logs: {
      snapshot: (limit, filter) => logBuffer.snapshot(limit, filter),
      streamError: () => logBuffer.streamError(),
      clear: () => logBuffer.clear(),
      setLevel: (level) => logBuffer.setLevel(level),
    },
    ...(options.runOperation === undefined
      ? {}
      : { runOperation: options.runOperation }),
    ...(options.submit === undefined ? {} : { submit: options.submit }),
    ...(options.now === undefined ? {} : { now: options.now }),
    userConfig: userConfigGateway,
    userConfigPath,
    scriptApplyStatus: (profileId) => scriptWatcher.status(profileId),
  });
  // The wrapper must carry the probe through: re-listing only `dispatch` here
  // would silently fall back to `unknown`/`null` in every status read.
  const coreStatus = application.coreStatus;
  const traffic = application.traffic;
  return {
    dispatch: application.dispatch,
    userConfigPath,
    ...(coreStatus === undefined ? {} : { coreStatus: () => coreStatus() }),
    validate,
    // Re-listed on purpose: the assembly test asserts the router and the daemon
    // share this instance, which is what makes the cache and `?fresh=1` real.
    exitIp,
    traffic: () => trafficProbe(),
    start: async () => {
      migrateInstanceUserConfig(instanceRoot, userConfigPath);
      const result = await reconciler.start();
      // A valid desired YAML file may be pending because the environment cannot
      // safely apply it. The daemon stays available and exposes sidecar status;
      // it never guesses that the prior generation was replaced.
      void result;
      scheduler.start();
      scriptWatcher.start();
    },
    stop: async () => {
      scheduler.stop();
      logBuffer.stop();
      await scriptWatcher.stop();
      await reconciler.stop();
    },
  };
}

/** Status information for the daemon without constructing a controller. */
export function productionStatus(instanceRoot: string): unknown {
  return readStateV2(instancePaths(instanceRoot).currentStateFile) ?? null;
}
