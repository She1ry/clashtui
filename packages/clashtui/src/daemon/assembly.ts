/**
 * Daemon assembly: singleton, private runtime directory, token, recovery,
 * operation store/runner and the IPC server.
 *
 * Starting a daemon is an explicit action. It never creates `instance.json`,
 * never starts from `status`, and never binds TCP. A missing/invalid instance
 * is an error, not an implicit setup.
 */

import { randomBytes } from 'node:crypto';
import { readFileSync, statSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

import { writeAtomicDetailed } from '../config/atomic.js';
import {
  PRIVATE_FILE_MODE,
  controlSocketPath,
  controlTokenPath,
  ensurePrivateDir,
  instancePaths,
  readInstance,
  resolveRuntimeDir,
  type InstanceRecord,
} from '../config/instance.js';
import type { HeldAdvisoryLock } from '../config/lock.js';
import {
  acquireSingletonLock,
  reclaimStaleSocket,
  type InstanceLockOptions,
} from '../config/publish-lock.js';
import { OperationStore } from '../operations/index.js';
import {
  recoverOnStartup,
  type MutationGate,
  type StartupRecoveryResult,
} from '../application/recovery.js';
import type { PublishRuntime } from '../application/publish.js';
import { PKG_VERSION } from '../version.js';
import {
  OperationRunner,
  type OperationRunnerOptions,
  type OperationTask,
} from './operations-runner.js';
import {
  ObservationHub,
  type ObservationSource,
} from './observations.js';
import { createDaemonServer, type DaemonServer } from './server.js';
import type { DaemonApplication } from './application.js';
import { createProductionApplication } from './production.js';
import { newOperationId } from '../config/ids.js';
import type { AppRouterDeps } from './app-router.js';
import { ApplicationError } from './application.js';

export class DaemonStartError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'DaemonStartError';
  }
}

export interface StartDaemonOptions {
  readonly instanceRoot: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional isolated path for the production user-config integration tests. */
  readonly userConfigPath?: string;
  readonly handlers?:
    | ReadonlyMap<string, OperationTask>
    | Readonly<Record<string, OperationTask>>;
  readonly observationSource?: ObservationSource;
  /** Business route dispatcher assembled by the caller. */
  readonly application?: DaemonApplication;
  /** Used only for journal reconciliation (pointer restore + old reload). */
  readonly recoveryRuntime?: Pick<PublishRuntime, 'reload' | 'isCoreRunning'>;
  readonly lockOptions?: InstanceLockOptions;
  readonly runnerOptions?: OperationRunnerOptions;
  readonly now?: () => Date;
  readonly daemonVersion?: string;
}

export interface RunningDaemon {
  readonly instanceRoot: string;
  readonly socketPath: string;
  readonly tokenPath: string;
  readonly token: string;
  readonly instanceId: string;
  readonly operationEpoch: string;
  readonly startedAt: string;
  readonly store: OperationStore;
  readonly runner: OperationRunner;
  readonly gate: MutationGate;
  readonly hub: ObservationHub;
  readonly server: DaemonServer;
  readonly recovery: StartupRecoveryResult;
  stop(): Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readToken(path: string): string | undefined {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new DaemonStartError(
      `Failed to read the control token ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const token = text.trim();
  if (!/^[0-9a-f]{64}$/.test(token)) {
    throw new DaemonStartError(
      `control token ${path} is malformed; refusing to guess or overwrite it`,
    );
  }
  let info;
  try {
    info = statSync(path);
  } catch (error) {
    throw new DaemonStartError(
      `Failed to stat the control token ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if ((info.mode & 0o077) !== 0) {
    throw new DaemonStartError(
      `control token ${path} has mode ${(info.mode & 0o777).toString(8)}; expected 0600. Fix the permissions instead of sharing the token.`,
    );
  }
  return token;
}

function ensureToken(path: string): string {
  const existing = readToken(path);
  if (existing !== undefined) return existing;
  const token = randomBytes(32).toString('hex');
  writeAtomicDetailed(path, `${token}\n`, { defaultMode: PRIVATE_FILE_MODE });
  return token;
}

/**
 * Bounded identity label stored on an operation record, so a restarted client
 * can reconnect to a running probe and know which profile/generation it belongs
 * to. Never derived from a secret or a source URL.
 */
function subjectOf(params: unknown): string | null {
  if (typeof params !== 'object' || params === null) return null;
  const record = params as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof record['profileId'] === 'string' && record['profileId'] !== '') {
    parts.push(record['profileId']);
  }
  if (typeof record['generationId'] === 'string' && record['generationId'] !== '') {
    parts.push(record['generationId']);
  }
  if (typeof record['group'] === 'string' && record['group'] !== '') {
    parts.push(record['group'].slice(0, 48));
  }
  const label = parts.join('@');
  return label === '' ? null : label.slice(0, 128);
}

function handlerMap(
  handlers: StartDaemonOptions['handlers'],
): ReadonlyMap<string, OperationTask> {
  if (handlers === undefined) return new Map();
  if (handlers instanceof Map) return handlers;
  return new Map(Object.entries(handlers));
}

/**
 * Start the daemon for one instance.
 *
 * The caller owns the decision to start; this function acquires the daemon
 * singleton, reclaims only its own stale socket, then starts serving.
 */
/**
 * Route one mutation through the durable operation queue.
 *
 * The record only keeps a generic failure code (`OperationFailure` codes are a
 * narrower contract), so the original `ApplicationError` code is captured on
 * the way through and handed back to the client: a `not_found` stays a
 * `not_found` instead of degrading to `internal_error`.
 */
export function createOperationMiddleware(options: {
  readonly runner: OperationRunner;
  readonly newOperationId: () => string;
  readonly timeoutMs?: number;
}): NonNullable<AppRouterDeps['runOperation']> {
  return async (kind, params, task) => {
    const operationId = options.newOperationId();
    let failure: ApplicationError | undefined;
    await options.runner.submit(
      { operationId, kind, params, expectedRevision: null },
      async () => {
        try {
          return { state: 'succeeded', result: await task(operationId) };
        } catch (error) {
          if (error instanceof ApplicationError) failure = error;
          throw error;
        }
      },
    );
    const waited = await options.runner.wait(operationId, options.timeoutMs ?? 60_000);
    if (waited.timedOut) {
      throw new ApplicationError(
        'internal_error',
        `operation ${operationId} is still running`,
      );
    }
    if (waited.record.state === 'failed') {
      if (failure !== undefined) throw failure;
      throw new ApplicationError(
        'internal_error',
        waited.record.error?.message ?? `operation ${operationId} failed`,
      );
    }
    return (waited.record.result ?? null) as never;
  };
}

export async function startDaemon(
  options: StartDaemonOptions,
): Promise<RunningDaemon> {
  const instanceRoot = resolve(options.instanceRoot);
  const paths = instancePaths(instanceRoot);
  let instance: InstanceRecord | undefined;
  instance = readInstance(paths.instanceFile);
  if (instance === undefined) {
    throw new DaemonStartError(
      `no instance.json under ${instanceRoot}; run an explicit setup before starting the daemon`,
    );
  }
  let application = options.application;
  const now = options.now ?? (() => new Date());
  let singleton: HeldAdvisoryLock;
  try {
    singleton = await acquireSingletonLock(
      paths.locksDir,
      options.lockOptions ?? {},
    );
  } catch (error) {
    throw new DaemonStartError(
      `cannot start the daemon: ${messageOf(error)}`,
      { cause: error },
    );
  }
  let server: DaemonServer | undefined;
  const startedAt = now().toISOString();
  try {
    const runtime = resolveRuntimeDir({
      root: instanceRoot,
      instanceId: instance.instanceId,
      env: options.env ?? process.env,
    });
    ensurePrivateDir(runtime.dir);
    const socketPath = controlSocketPath(runtime.dir);
    reclaimStaleSocket(socketPath, { singleton });
    const tokenPath = controlTokenPath(runtime.dir);
    const token = ensureToken(tokenPath);

    const store = new OperationStore(instanceRoot, {
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const epochState = await store.rotateEpoch();
    await store.prune();
    const recovery = await recoverOnStartup(instanceRoot, {
      operationStore: store,
      ...(options.recoveryRuntime === undefined
        ? {}
        : { runtime: options.recoveryRuntime }),
      now: startedAt,
    });
    const runner = new OperationRunner(store, options.runnerOptions ?? {});
    if (application === undefined) {
      application = createProductionApplication(instanceRoot, instance, {
        ...(options.userConfigPath === undefined ? {} : { userConfigPath: options.userConfigPath }),
        ...(options.env === undefined ? {} : { env: options.env }),
        ...(options.now === undefined ? {} : { now: options.now }),
        runOperation: createOperationMiddleware({
          runner,
          newOperationId: () => newOperationId(epochState.epoch),
        }),
        // `--no-wait`: enqueue the caller's task and return its operation ID.
        // The durable record is the only thing that outlives the request.
        submit: async (kind, params, task) => {
          const result = await runner.submit(
            {
              operationId: newOperationId(epochState.epoch),
              kind,
              params,
              expectedRevision: null,
              subject: subjectOf(params),
            },
            async () => ({ state: 'succeeded', result: await task() }),
          );
          return { operationId: result.record.operationId };
        },
      });
    }
    const hub = new ObservationHub(options.observationSource);
    server = createDaemonServer({
      socketPath,
      token,
      instance,
      statePath: paths.currentStateFile,
      operationStore: store,
      runner,
      handlers: handlerMap(options.handlers),
      gate: recovery.gate,
      operationEpoch: epochState.epoch,
      daemonVersion: options.daemonVersion ?? PKG_VERSION,
      startedAt,
      observations: hub,
      ...(application === undefined ? {} : { application }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    try {
      await (application as { start?: () => Promise<void> | void } | undefined)?.start?.();
      await server.start();
    } catch (error) {
      await (application as { stop?: () => Promise<void> | void } | undefined)?.stop?.();
      await Promise.resolve(server.close()).catch(() => {});
      throw new DaemonStartError(
        `failed to initialize or bind the daemon at ${socketPath}: ${messageOf(error)}`,
        { cause: error },
      );
    }

    let stopping: Promise<void> | undefined;
    const runningServer = server;
    const stop = (): Promise<void> => {
      if (stopping !== undefined) return stopping;
      stopping = (async () => {
        await runningServer.close();
        await (application as { stop?: () => Promise<void> | void } | undefined)?.stop?.();
        await runner.stop();
        try {
          unlinkSync(socketPath);
        } catch {
          // A missing socket is already closed.
        }
        singleton.release();
      })();
      return stopping;
    };

    return {
      instanceRoot,
      socketPath,
      tokenPath,
      token,
      instanceId: instance.instanceId,
      operationEpoch: epochState.epoch,
      startedAt,
      store,
      runner,
      gate: recovery.gate,
      hub,
      server: runningServer,
      recovery,
      stop,
    };
  } catch (error) {
    if (server !== undefined) await server.close().catch(() => {});
    singleton.release();
    throw error;
  }
}
