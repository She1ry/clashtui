/**
 * Instance-scoped locks above the legacy config/database locks.
 *
 * Three stable lock files live under `<instance>/locks/` and are never
 * generation-scoped:
 *
 *  - `daemon.lock`  — daemon singleton. Held for the daemon's whole lifetime;
 *                     only its holder may judge and reclaim a stale control
 *                     socket. A PID file or an existing socket is never proof
 *                     that another process is alive.
 *  - `publish.lock` — configuration publish gate. Taken first.
 *  - `state.lock`   — authoritative state mutation. Taken second, while the
 *                     publish gate is held (`publish → state`).
 *
 * The legacy order (`config/deploy` first, database second) is unchanged; the
 * database lock is not used by the v2 publish path.
 */

import { fstatSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';

import { PRIVATE_DIR_MODE, resolveWithin } from './instance.js';
import {
  LockError,
  acquireAdvisoryLock,
  type HeldAdvisoryLock,
} from './lock.js';

/** Stable lock names below `<instance>/locks/`. */
export const INSTANCE_LOCK_FILES = {
  daemon: 'daemon.lock',
  publish: 'publish.lock',
  state: 'state.lock',
} as const;

export type InstanceLockKind = keyof typeof INSTANCE_LOCK_FILES;

/** Lock-order violation: the state lock was taken before the publish gate. */
export class LockOrderError extends LockError {
  constructor(message: string) {
    super(message);
    this.name = 'LockOrderError';
  }
}

export interface InstanceLockOptions {
  /** Wait budget; defaults to the shared 30 s config-lock budget. */
  readonly timeoutMs?: number;
  /** `flock` executable name or absolute path; default `flock` (PATH). */
  readonly lockUtility?: string;
  readonly platform?: NodeJS.Platform;
}

export interface StateLockOptions extends InstanceLockOptions {
  /**
   * Allow taking the state lock without the publish gate.
   *
   * Reserved for read-only maintenance that cannot publish (for example
   * rebuilding an operation result from committed state). Normal mutation
   * always uses `PublishGate.withStateLock`.
   */
  readonly allowWithoutPublish?: boolean;
}

/** Absolute stable lock path for one instance lock file. */
export function instanceLockPath(
  locksDir: string,
  kind: InstanceLockKind,
): string {
  const name = (INSTANCE_LOCK_FILES as Record<string, string | undefined>)[kind];
  if (name === undefined) {
    throw new LockError(
      `unknown instance lock kind ${JSON.stringify(kind)}; expected one of ${Object.keys(INSTANCE_LOCK_FILES).join(', ')}`,
    );
  }
  return resolveWithin(locksDir, name);
}

function ensureLocksDir(locksDir: string): void {
  try {
    mkdirSync(locksDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  } catch (error) {
    throw new LockError(
      `Failed to create instance lock directory ${locksDir}: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function advisoryOptions(
  options: InstanceLockOptions,
  errorPrefix: string,
  timeoutMessage: (lockPath: string, owner: string | undefined) => string,
): Parameters<typeof acquireAdvisoryLock>[1] {
  return {
    errorPrefix,
    timeoutMessage,
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.lockUtility === undefined
      ? {}
      : { lockUtility: options.lockUtility }),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
  };
}

/**
 * Acquire the daemon singleton lock.
 *
 * Held for the daemon's lifetime. Exclusivity between two daemons is the
 * `flock`, not a PID file: a crashed predecessor releases it automatically,
 * and a live one makes this call fail (fail closed, never kill by PID).
 */
export async function acquireSingletonLock(
  locksDir: string,
  options: InstanceLockOptions = {},
): Promise<HeldAdvisoryLock> {
  ensureLocksDir(locksDir);
  const path = instanceLockPath(locksDir, 'daemon');
  return acquireAdvisoryLock(
    path,
    advisoryOptions(options, 'daemon singleton lock', (lockPath) =>
      `timed out waiting for the daemon singleton lock ${lockPath}. ` +
        'Another clashtui daemon owns this instance; stop it explicitly instead of deleting the lock or killing a PID.',
    ),
  );
}

/** True while the descriptor behind `lock` is still open. */
export function isLockHeld(lock: HeldAdvisoryLock): boolean {
  try {
    fstatSync(lock.fd);
    return true;
  } catch {
    return false;
  }
}

function assertHeld(lock: HeldAdvisoryLock, label: string): void {
  if (!isLockHeld(lock)) {
    throw new LockError(
      `${label} is not held (its descriptor is closed); refusing to continue`,
    );
  }
}

/** Publish locks currently held by this process, keyed by lock directory. */
const heldPublishLocks = new Set<string>();

/**
 * The configuration publish gate.
 *
 * `open()` acquires the stable publish flock; `withStateLock()` then takes the
 * state lock in the documented order and releases it before returning. Release
 * the gate only after the whole publish (journal, pointer, state commit,
 * result) is finished.
 */
export class PublishGate {
  private readonly directory: string;
  private readonly options: InstanceLockOptions;
  private readonly publish: HeldAdvisoryLock;
  private released = false;

  private constructor(
    directory: string,
    options: InstanceLockOptions,
    publish: HeldAdvisoryLock,
  ) {
    this.directory = directory;
    this.options = options;
    this.publish = publish;
  }

  static async open(
    locksDir: string,
    options: InstanceLockOptions = {},
  ): Promise<PublishGate> {
    ensureLocksDir(locksDir);
    const directory = resolve(locksDir);
    const path = instanceLockPath(directory, 'publish');
    const publish = await acquireAdvisoryLock(
      path,
      advisoryOptions(options, 'configuration publish lock', (lockPath) =>
        `timed out waiting for the configuration publish lock ${lockPath}. ` +
          'Another operation is preparing or committing a configuration for this instance; wait for it to finish.',
      ),
    );
    heldPublishLocks.add(directory);
    return new PublishGate(directory, options, publish);
  }

  get path(): string {
    return this.publish.path;
  }

  get held(): boolean {
    return !this.released && isLockHeld(this.publish);
  }

  /** Run `action` while holding the state lock (publish gate already held). */
  async withStateLock<T>(
    action: (stateLock: HeldAdvisoryLock) => T | Promise<T>,
  ): Promise<T> {
    if (!this.held) {
      throw new LockOrderError(
        'the configuration publish gate was released; cannot take the state lock',
      );
    }
    const stateLock = await acquireStateLock(this.directory, this.options);
    try {
      return await action(stateLock);
    } finally {
      stateLock.release();
    }
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    heldPublishLocks.delete(this.directory);
    this.publish.release();
  }
}

/**
 * Acquire the authoritative state lock.
 *
 * By default the publish gate for the same lock directory must already be held
 * by this process; a state mutation that skipped it could interleave with a
 * generation publish.
 */
export async function acquireStateLock(
  locksDir: string,
  options: StateLockOptions = {},
): Promise<HeldAdvisoryLock> {
  ensureLocksDir(locksDir);
  const directory = resolve(locksDir);
  if (options.allowWithoutPublish !== true && !heldPublishLocks.has(directory)) {
    throw new LockOrderError(
      `lock order violation: acquire the configuration publish lock before the state lock (${directory}). ` +
        'The order is publish → state; only explicit read-only recovery may bypass the gate.',
    );
  }
  const path = instanceLockPath(directory, 'state');
  return acquireAdvisoryLock(
    path,
    advisoryOptions(options, 'instance state lock', (lockPath) =>
      `timed out waiting for the instance state lock ${lockPath}. ` +
        'Another process is committing instance state; wait for it to finish.',
    ),
  );
}

/** Result of `reclaimStaleSocket`. */
export interface ReclaimSocketResult {
  readonly reclaimed: boolean;
  readonly reason: 'absent' | 'stale';
}

/**
 * Remove a control socket left behind by a dead daemon.
 *
 * Requires the singleton lock: only its holder knows the previous daemon is
 * gone (the flock was released by process death). A path that exists but is
 * not a socket is never deleted — it may be user data or a mount point.
 */
export function reclaimStaleSocket(
  socketPath: string,
  options: { readonly singleton: HeldAdvisoryLock },
): ReclaimSocketResult {
  assertHeld(options.singleton, 'daemon singleton lock');
  let info;
  try {
    info = lstatSync(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { reclaimed: false, reason: 'absent' };
    }
    throw new LockError(
      `Failed to inspect control socket ${socketPath}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (!info.isSocket()) {
    throw new LockError(
      `Refusing to reclaim ${socketPath}: it is not a socket. ` +
        'Only a stale Unix socket is removed; a file or directory is left untouched.',
    );
  }
  try {
    unlinkSync(socketPath);
  } catch (error) {
    throw new LockError(
      `Failed to remove stale control socket ${socketPath}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  return { reclaimed: true, reason: 'stale' };
}
