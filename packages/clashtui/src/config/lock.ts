/**
 * Cross-process configuration lock.
 *
 * The Rust implementation calls `flock(LOCK_EX|LOCK_NB)` on
 * `<effective-live-config>.lock` (30 s timeout) and supports an inherited-lock
 * handoff: a parent (for example `examples/mihomo-cli`) opens fd 9 on the same
 * lock file, locks it, and sets `CLASHTUI_LOCK_HELD=1` +
 * `CLASHTUI_LOCK_PATH` for the child, which must not re-lock its parent.
 *
 * Node.js cannot call `flock(2)` directly, so this adapter uses the Linux
 * `flock` utility on an fd the Node process owns:
 *
 *  - fd 9 is passed to a short-lived blocking `flock -x 9` helper. The parent
 *    enforces the wait budget, so this also works with BusyBox `flock`.
 *    The helper locks the shared open file description, so when it exits the
 *    lock remains held by the Node process's fd. The lock file is never deleted
 *    (unlinking it would let two processes lock different inodes).
 *  - for an inherited handle, `fstat(9)` must match the lock file's dev/ino
 *    and `flock -x -n 9` must confirm the open file description actually holds
 *    the lock; a forged env var or a foreign fd is refused.
 *  - if the `flock` utility is unavailable, acquisition fails closed; a
 *    mutating operation must not run without the lock.
 */

import { spawn } from 'node:child_process';
import type { StdioOptions } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  ftruncateSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  writeSync,
} from 'node:fs';
import { dirname } from 'node:path';

/** Lock acquisition/validation failure. */
export class LockError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LockError';
  }
}

/** Options for `acquireConfigLock`. */
export interface LockOptions {
  /** Wait budget; defaults to 30 s like the Rust `LOCK_TIMEOUT`. */
  readonly timeoutMs?: number;
  /** `flock` executable name or absolute path; default `flock` (PATH). */
  readonly lockUtility?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Inherited lock descriptor; the protocol fixes this at 9. */
  readonly inheritedFd?: number;
}

/** Environment and stdio for handing the lock to a child process. */
export interface LockHandoff {
  readonly env: Readonly<Record<string, string>>;
  /** Child fd 9 is the lock; replace indices 0-2 with the child's stdio. */
  readonly stdio: StdioOptions;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const INHERITED_FD = 9;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function tryRealpath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Resolve only a symlinked live file; parents are left canonicalization-free. */
function effectiveTarget(target: string): string {
  let info;
  try {
    info = lstatSync(target);
  } catch {
    return target;
  }
  if (!info.isSymbolicLink()) return target;
  try {
    return realpathSync(target);
  } catch (error) {
    throw new LockError(
      `Failed to resolve symlinked config path ${target}: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

function lockOwner(path: string): string | undefined {
  try {
    const text = readFileSync(path, 'utf8').trim();
    return text === '' ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Mirrors `Debug` for std Duration: `300ms`, `30s`, `1.5s`. */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${(ms / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}s`;
}

function timeoutMessage(
  timeoutMs: number,
  path: string,
  owner: string | undefined,
): string {
  const ownerText =
    owner === undefined ? '' : ` (owner: ${owner}, diagnostic only)`;
  return (
    `timed out after ${formatDuration(timeoutMs)} waiting for the config apply lock ${path}${ownerText}. ` +
    'Another clashtui / mihomo-cli operation is still running. Wait for it to finish; ' +
    'do NOT delete the lock file while its holder is alive.'
  );
}

interface FlockResult {
  readonly code: number | null;
  readonly timedOut: boolean;
  readonly stderr: string;
}

function runFlock(
  utility: string,
  args: readonly string[],
  lockFd: number,
  guardMs: number,
): Promise<FlockResult> {
  return new Promise((resolve, reject) => {
    const stdio: Array<'ignore' | 'pipe' | number> = [
      'ignore',
      'ignore',
      'pipe',
      'ignore',
      'ignore',
      'ignore',
      'ignore',
      'ignore',
      'ignore',
      lockFd,
    ];
    let child;
    try {
      child = spawn(utility, [...args], { stdio });
    } catch (error) {
      reject(error);
      return;
    }
    let stderr = '';
    let timedOut = false;
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const guard = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, guardMs);
    child.on('error', (error) => {
      clearTimeout(guard);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(guard);
      resolve({ code, stderr, timedOut });
    });
  });
}

function missingUtility(utility: string, inherited: boolean): LockError {
  return new LockError(
    inherited
      ? `flock utility '${utility}' not found; cannot validate the inherited config lock; refusing to skip locking`
      : `flock utility '${utility}' not found; refusing to perform a mutating config operation without the cross-process lock (install util-linux or ensure flock is on PATH)`,
  );
}

async function validateInheritedLock(
  lockPath: string,
  options: {
    readonly utility: string;
    readonly fd: number;
    readonly timeoutMs: number;
    readonly env: Readonly<Record<string, string | undefined>>;
  },
): Promise<void> {
  const raw = options.env['CLASHTUI_LOCK_PATH'] ?? '';
  if (raw === '') {
    throw new LockError(
      'CLASHTUI_LOCK_HELD=1 but CLASHTUI_LOCK_PATH is empty; refusing to skip locking',
    );
  }
  const expected = tryRealpath(lockPath);
  const got = tryRealpath(raw);
  if (got !== expected) {
    throw new LockError(
      `CLASHTUI_LOCK_HELD is set for ${got} but this apply uses ${expected}. Refusing to skip locking: ` +
        'the inherited lock would not protect this config.',
    );
  }

  let descriptorStat;
  try {
    descriptorStat = fstatSync(options.fd, { bigint: true });
  } catch (error) {
    throw new LockError(
      `CLASHTUI_LOCK_HELD=1 but fd ${options.fd} is not an open lock handle (fstat: ${messageOf(error)}); ` +
        'refusing to skip locking',
    );
  }
  let fileStat;
  try {
    fileStat = statSync(expected, { bigint: true });
  } catch (error) {
    throw new LockError(
      `Cannot stat inherited lock file ${expected}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (descriptorStat.dev !== fileStat.dev || descriptorStat.ino !== fileStat.ino) {
    throw new LockError(
      `CLASHTUI_LOCK_HELD=1 but fd ${options.fd} points to a different file than ${expected}. ` +
        'Refusing to skip locking.',
    );
  }

  // The environment/file check alone is not proof. Confirm the shared open
  // file description actually holds the lock; if it does not, this either
  // acquires it (safe: our fd keeps it) or fails because another process
  // holds it.
  let result: FlockResult;
  try {
    result = await runFlock(
      options.utility,
      ['-x', '-n', String(INHERITED_FD)],
      options.fd,
      Math.max(options.timeoutMs, 5_000),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw missingUtility(options.utility, true);
    }
    throw new LockError(`Failed to run flock: ${messageOf(error)}`, {
      cause: error,
    });
  }
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    throw new LockError(
      `CLASHTUI_LOCK_HELD=1 but fd ${options.fd} does not hold the lock on ${expected}` +
        `${detail === '' ? '' : ` (${detail})`}; refusing to skip locking`,
    );
  }
}

/** Options for the generic advisory lock used by the DB store. */
export interface AdvisoryLockOptions {
  readonly timeoutMs?: number;
  readonly lockUtility?: string;
  readonly platform?: NodeJS.Platform;
  /** Label used in open errors, e.g. `config apply lock` / `database lock`. */
  readonly errorPrefix?: string;
  /** Custom timeout error; defaults to the config-lock message. */
  readonly timeoutMessage?: (
    lockPath: string,
    owner: string | undefined,
  ) => string;
}

/** A held advisory `flock` on an already-resolved lock path. */
export interface HeldAdvisoryLock {
  readonly path: string;
  readonly fd: number;
  release: () => void;
}

/**
 * Acquire an exclusive `flock` on `lockPath` using a descriptor owned by this
 * process. Used directly for the state database (which never uses the
 * config-lock inheritance protocol).
 */
export async function acquireAdvisoryLock(
  lockPath: string,
  options: AdvisoryLockOptions = {},
): Promise<HeldAdvisoryLock> {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    throw new LockError(
      'flock-based locking is not implemented on Windows',
    );
  }
  const utility = options.lockUtility ?? 'flock';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const prefix = options.errorPrefix ?? 'lock';
  const nonBlocking = timeoutMs === 0;

  let fd: number;
  try {
    fd = openSync(lockPath, constants.O_RDWR | constants.O_CREAT, 0o666);
  } catch (error) {
    throw new LockError(
      `Failed to open ${prefix} ${lockPath}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try {
      closeSync(fd);
    } catch {
      // Ignore.
    }
  };

  let result: FlockResult;
  try {
    result = await runFlock(
      utility,
      ['-x', ...(nonBlocking ? ['-n'] : []), String(INHERITED_FD)],
      fd,
      Math.max(timeoutMs, 5_000),
    );
  } catch (error) {
    release();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw missingUtility(utility, false);
    }
    throw new LockError(`Failed to run flock: ${messageOf(error)}`, {
      cause: error,
    });
  }

  if (
    result.timedOut ||
    (nonBlocking && result.code === 1 && result.stderr.trim() === '')
  ) {
    const owner = lockOwner(lockPath);
    release();
    const message =
      options.timeoutMessage === undefined
        ? timeoutMessage(timeoutMs, lockPath, owner)
        : options.timeoutMessage(lockPath, owner);
    throw new LockError(message);
  }
  if (result.code !== 0) {
    const detail = result.stderr.trim();
    release();
    throw new LockError(
      `flock failed with exit code ${String(result.code)}${detail === '' ? '' : `: ${detail}`}`,
    );
  }

  // Diagnostic only; the flock is what provides exclusion.
  try {
    ftruncateSync(fd, 0);
    writeSync(fd, Buffer.from(`pid=${process.pid}\n`));
  } catch {
    // Ignore: the lock is already held.
  }

  return { path: lockPath, fd, release };
}

/** A held configuration lock. */
export class ConfigLock {
  readonly path: string;
  readonly fd: number;
  /** `true` when this object owns the fd; inherited locks belong to the parent. */
  readonly owned: boolean;
  /** Bytes of the live config captured after the lock was acquired. */
  readonly initialLive: Buffer | undefined;
  private readonly held: HeldAdvisoryLock | undefined;
  private released = false;

  constructor(
    path: string,
    fd: number,
    owned: boolean,
    initialLive: Buffer | undefined,
    held?: HeldAdvisoryLock,
  ) {
    this.path = path;
    this.fd = fd;
    this.owned = owned;
    this.initialLive = initialLive;
    this.held = held;
  }

  /** Release the lock. Inherited locks are left to the parent. */
  release(): void {
    if (!this.owned || this.released) return;
    this.released = true;
    this.held?.release();
  }

  /**
   * Prepare env/stdio for handing the lock to a child that understands the
   * `CLASHTUI_LOCK_HELD` protocol. The child must inherit fd 9.
   */
  handoff(): LockHandoff {
    if (this.released) {
      throw new LockError('cannot hand off a released config lock');
    }
    return {
      env: {
        CLASHTUI_LOCK_HELD: '1',
        CLASHTUI_LOCK_PATH: this.path,
      },
      stdio: [
        'ignore',
        'ignore',
        'ignore',
        'ignore',
        'ignore',
        'ignore',
        'ignore',
        'ignore',
        'ignore',
        this.fd,
      ],
    };
  }
}

/**
 * Acquire the config-apply lock for `target`.
 *
 * `target` is the live config file; the lock is `<effective-target>.lock`.
 * Throws `LockError` on timeout, an unavailable utility, or an invalid
 * inherited handle.
 */
export async function acquireConfigLock(
  target: string,
  options: LockOptions = {},
): Promise<ConfigLock> {
  const platform = options.platform ?? process.platform;
  if (platform === 'win32') {
    throw new LockError(
      'flock-based config locking is not implemented on Windows',
    );
  }
  const env = options.env ?? process.env;
  const utility = options.lockUtility ?? 'flock';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const inheritedFd = options.inheritedFd ?? INHERITED_FD;

  const effective = effectiveTarget(target);
  const parent = dirname(effective);
  try {
    mkdirSync(parent, { recursive: true });
  } catch (error) {
    throw new LockError(
      `Failed to create config dir ${parent}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const lockPath = `${effective}.lock`;

  let fd: number;
  let owned: boolean;

  if (env['CLASHTUI_LOCK_HELD'] === '1') {
    await validateInheritedLock(lockPath, {
      utility,
      fd: inheritedFd,
      timeoutMs,
      env,
    });
    fd = inheritedFd;
    owned = false;
  } else {
    const held = await acquireAdvisoryLock(lockPath, {
      timeoutMs,
      lockUtility: utility,
      platform,
      errorPrefix: 'config apply lock',
      timeoutMessage: (path, owner) => timeoutMessage(timeoutMs, path, owner),
    });
    fd = held.fd;
    owned = true;

    let initialLive: Buffer | undefined;
    try {
      initialLive = readFileSync(effective);
    } catch {
      initialLive = undefined;
    }
    return new ConfigLock(lockPath, fd, owned, initialLive, held);
  }

  let initialLive: Buffer | undefined;
  try {
    initialLive = readFileSync(effective);
  } catch {
    initialLive = undefined;
  }

  return new ConfigLock(lockPath, fd, owned, initialLive);
}
