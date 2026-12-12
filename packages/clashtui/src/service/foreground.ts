/** Foreground supervisor for Linux environments without a native service manager. */

import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  readlinkSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { writeAtomicDetailed } from '../config/atomic.js';
import { acquireAdvisoryLock, LockError } from '../config/lock.js';
import {
  ensurePrivateDir,
  instancePaths,
  readInstance,
} from '../config/instance.js';
import { acquireSingletonLock } from '../config/publish-lock.js';

export const FOREGROUND_OWNER_FILE = 'foreground-owner.json';
export const FOREGROUND_LOCK_FILE = 'foreground.lock';
export const DEFAULT_FOREGROUND_RESTART_MS = 1_000;
export const DEFAULT_FOREGROUND_STOP_TIMEOUT_MS = 5_000;

export type ForegroundLauncherErrorCode =
  | 'unsupported_platform'
  | 'instance_missing'
  | 'core_missing'
  | 'runtime_config_invalid'
  | 'already_running'
  | 'ownership_failed'
  | 'owner_file_unsafe'
  | 'child_start_failed';

export class ForegroundLauncherError extends Error {
  readonly code: ForegroundLauncherErrorCode;

  constructor(
    code: ForegroundLauncherErrorCode,
    message: string,
    options?: { readonly cause?: unknown },
  ) {
    super(message, options);
    this.name = 'ForegroundLauncherError';
    this.code = code;
  }
}

export interface ForegroundOwnerRecord {
  readonly schemaVersion: 1;
  readonly instanceId: string;
  readonly launcherPid: number;
  readonly managerPid: number | null;
  readonly corePid: number | null;
  readonly startedAt: string;
}

export interface ForegroundServiceStatus {
  readonly running: boolean;
  readonly launcherPid: number | null;
  readonly managerPid: number | null;
  readonly corePid: number | null;
  readonly startedAt: string | null;
}

export interface ForegroundLauncherOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => Date;
  readonly spawn?: typeof spawn;
  readonly managerEntry?: string;
  readonly restartDelayMs?: number;
  readonly startupGraceMs?: number;
  readonly stopTimeoutMs?: number;
}

type ForegroundRole = 'manager' | 'core';

interface ChildExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly spawnError: Error | null;
}

interface RunningChild {
  readonly role: ForegroundRole;
  readonly child: ChildProcess;
  readonly pid: number | null;
  readonly startedAt: number;
  readonly exited: Promise<ChildExit>;
  stopPromise?: Promise<void>;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertRuntimePointer(instanceRoot: string): void {
  const current = instancePaths(instanceRoot).runtimeCurrent;
  let stats;
  try {
    stats = lstatSync(current);
  } catch (error) {
    throw new ForegroundLauncherError(
      'runtime_config_invalid',
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? `runtime/current is missing; rerun setup to create the private bootstrap config at ${current}`
        : `cannot inspect runtime/current at ${current}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  if (!stats.isSymbolicLink()) {
    throw new ForegroundLauncherError(
      'runtime_config_invalid',
      `runtime/current is a regular file at ${current}; stop the core, preserve that file, then point runtime/current to a valid bootstrap.yaml containing a controller secret`,
    );
  }
  let target: string;
  try {
    target = realpathSync(resolve(dirname(current), readlinkSync(current)));
  } catch (error) {
    throw new ForegroundLauncherError(
      'runtime_config_invalid',
      `runtime/current is a dangling or unreadable symlink at ${current}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const relativeTarget = relative(instanceRoot, target);
  if (relativeTarget === '' || relativeTarget.startsWith('..') || isAbsolute(relativeTarget)) {
    throw new ForegroundLauncherError(
      'runtime_config_invalid',
      `runtime/current points outside the managed instance: ${target}`,
    );
  }
  try {
    if (!statSync(target).isFile()) throw new Error('target is not a regular file');
  } catch (error) {
    throw new ForegroundLauncherError(
      'runtime_config_invalid',
      `runtime/current does not point to an available config file: ${messageOf(error)}`,
      { cause: error },
    );
  }
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function ownerPath(instanceRoot: string): string {
  return join(instancePaths(instanceRoot).runDir, FOREGROUND_OWNER_FILE);
}

function verifyPrivateOwnerFile(path: string): void {
  let info;
  try {
    info = lstatSync(path);
  } catch (error) {
    if (isMissing(error)) return;
    throw new ForegroundLauncherError(
      'owner_file_unsafe',
      `cannot inspect foreground owner file ${path}: ${messageOf(error)}`,
      { cause: error },
    );
  }
  const uid = process.getuid?.();
  if (
    info.isSymbolicLink() ||
    !info.isFile() ||
    (info.mode & 0o077) !== 0 ||
    (uid !== undefined && info.uid !== uid)
  ) {
    throw new ForegroundLauncherError(
      'owner_file_unsafe',
      `foreground owner file ${path} must be a private file owned by the current user`,
    );
  }
}

function readOwner(path: string): ForegroundOwnerRecord | null {
  verifyPrivateOwnerFile(path);
  try {
    const value = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    if (
      value['schemaVersion'] !== 1 ||
      typeof value['instanceId'] !== 'string' ||
      typeof value['launcherPid'] !== 'number' ||
      (typeof value['managerPid'] !== 'number' && value['managerPid'] !== null) ||
      (typeof value['corePid'] !== 'number' && value['corePid'] !== null) ||
      typeof value['startedAt'] !== 'string'
    ) {
      return null;
    }
    return value as unknown as ForegroundOwnerRecord;
  } catch (error) {
    if (isMissing(error)) return null;
    return null;
  }
}

function pidIsAlive(pid: number | null): pid is number {
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function processArguments(pid: number): string[] {
  try {
    return readFileSync(`/proc/${String(pid)}/cmdline`)
      .toString('utf8')
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function ownsForegroundLock(instanceRoot: string, pid: number): boolean {
  const lockPath = join(instancePaths(instanceRoot).locksDir, FOREGROUND_LOCK_FILE);
  try {
    return readdirSync(`/proc/${String(pid)}/fd`).some((fd) => {
      try {
        const target = readlinkSync(`/proc/${String(pid)}/fd/${fd}`);
        return target === lockPath || resolve(target) === lockPath;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

function runsManagedCore(instanceRoot: string, pid: number): boolean {
  const expected = join(instancePaths(instanceRoot).binCurrent, 'mihomo');
  return processArguments(pid).includes(expected);
}

/** Read the private owner record for CLI/service status; PIDs remain diagnostic. */
export function foregroundServiceStatus(instanceRootInput: string): ForegroundServiceStatus {
  const instanceRoot = resolve(instanceRootInput);
  const instance = readInstance(instancePaths(instanceRoot).instanceFile);
  if (instance === undefined) {
    throw new ForegroundLauncherError(
      'instance_missing',
      `no managed instance at ${instanceRoot}; run setup first`,
    );
  }
  const record = readOwner(ownerPath(instanceRoot));
  if (
    record === null ||
    record.instanceId !== instance.instanceId ||
    !pidIsAlive(record.launcherPid) ||
    !ownsForegroundLock(instanceRoot, record.launcherPid)
  ) {
    return { running: false, launcherPid: null, managerPid: null, corePid: null, startedAt: null };
  }
  const managerArgs = record.managerPid === null ? [] : processArguments(record.managerPid);
  const managerIsManaged = managerArgs.includes(`--instance=${instanceRoot}`) &&
    managerArgs.some((argument) => argument.endsWith('/daemon/main.js'));
  const coreIsManaged = record.corePid !== null && pidIsAlive(record.corePid) &&
    runsManagedCore(instanceRoot, record.corePid);
  return {
    running: true,
    launcherPid: record.launcherPid,
    managerPid: managerIsManaged && pidIsAlive(record.managerPid) ? record.managerPid : null,
    corePid: coreIsManaged ? record.corePid : null,
    startedAt: record.startedAt,
  };
}

/** Ask the launcher to restart its owned core by letting its supervisor respawn it. */
export async function restartForegroundCore(
  instanceRootInput: string,
  timeoutMs = 15_000,
): Promise<ForegroundServiceStatus> {
  const instanceRoot = resolve(instanceRootInput);
  const before = foregroundServiceStatus(instanceRoot);
  if (!before.running || before.corePid === null) {
    throw Object.assign(
      new ForegroundLauncherError('child_start_failed', `the foreground core for ${instanceRoot} is not running`),
      { code: 'service_failed' },
    );
  }
  const oldPid = before.corePid;
  if (!ownsForegroundLock(instanceRoot, before.launcherPid as number) || !runsManagedCore(instanceRoot, oldPid)) {
    throw Object.assign(
      new ForegroundLauncherError('owner_file_unsafe', `foreground ownership for ${instanceRoot} could not be verified; refusing to signal pid ${String(oldPid)}`),
      { code: 'service_failed' },
    );
  }
  try {
    process.kill(oldPid, 'SIGTERM');
  } catch (error) {
    throw Object.assign(
      new ForegroundLauncherError('child_start_failed', `cannot signal the owned core pid ${String(oldPid)}: ${messageOf(error)}`, { cause: error }),
      { code: 'service_failed' },
    );
  }
  const deadline = Date.now() + timeoutMs;
  let killed = false;
  while (Date.now() < deadline) {
    const current = foregroundServiceStatus(instanceRoot);
    if (!current.running) break;
    if (current.corePid !== null && current.corePid !== oldPid) return current;
    if (!killed && Date.now() + 1_000 >= deadline && pidIsAlive(oldPid)) {
      const record = readOwner(ownerPath(instanceRoot));
      if (record?.launcherPid === current.launcherPid && record.corePid === oldPid) {
        try {
          process.kill(oldPid, 'SIGKILL');
        } catch {
          // The supervisor may have observed exit between the check and signal.
        }
      }
      killed = true;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw Object.assign(
    new ForegroundLauncherError('child_start_failed', `the foreground supervisor did not restart the core for ${instanceRoot} before the timeout`),
    { code: 'service_failed' },
  );
}

/** Service adapter used by the manager when an instance has no native unit backend. */
export class ForegroundManagedService {
  readonly instanceRoot: string;

  constructor(instanceRoot: string) {
    this.instanceRoot = resolve(instanceRoot);
  }

  async control(operation: string): Promise<{ readonly stdout: string }> {
    if (operation === 'status') {
      return { stdout: JSON.stringify(foregroundServiceStatus(this.instanceRoot)) };
    }
    if (operation === 'restart') {
      return { stdout: JSON.stringify(await restartForegroundCore(this.instanceRoot)) };
    }
    if (operation === 'start') {
      const status = foregroundServiceStatus(this.instanceRoot);
      if (status.running && status.corePid !== null) return { stdout: JSON.stringify(status) };
      throw Object.assign(
        new ForegroundLauncherError('child_start_failed', `start this external instance through its configured entry: clashtui service run --instance=${this.instanceRoot}`),
        { code: 'service_failed' },
      );
    }
    if (operation === 'install' || operation === 'remove') {
      return {
        stdout: operation === 'install'
          ? `No native unit was installed. Add clashtui service run --instance=${this.instanceRoot} to the environment's existing startup entry.`
          : `No native unit was removed. Remove clashtui service run --instance=${this.instanceRoot} from the environment's existing startup entry yourself.`,
      };
    }
    if (operation === 'stop') {
      throw Object.assign(
        new ForegroundLauncherError('child_start_failed', 'the external launcher supervises the manager and core together; send SIGTERM to its configured entry to stop both'),
        { code: 'service_failed' },
      );
    }
    throw Object.assign(
      new ForegroundLauncherError('child_start_failed', `unsupported foreground service operation ${JSON.stringify(operation)}`),
      { code: 'service_failed' },
    );
  }
}

function writeOwner(path: string, value: ForegroundOwnerRecord): void {
  verifyPrivateOwnerFile(path);
  writeAtomicDetailed(path, `${JSON.stringify(value, null, 2)}\n`, {
    mode: 0o600,
    rejectSymlink: true,
  });
}

function removeOwnOwner(path: string): void {
  const current = readOwner(path);
  if (current?.launcherPid !== process.pid) return;
  try {
    unlinkSync(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

function signalChild(child: RunningChild, signal: NodeJS.Signals): void {
  if (child.pid !== null && process.platform !== 'win32') {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    }
  }
  try {
    child.child.kill(signal);
  } catch {
    // The child may have exited while the signal was being sent.
  }
}

function waitForExitOrTimeout(child: RunningChild, timeoutMs: number): Promise<boolean> {
  return new Promise((resolveWait) => {
    const timer = setTimeout(() => resolveWait(false), timeoutMs);
    void child.exited.then(() => {
      clearTimeout(timer);
      resolveWait(true);
    });
  });
}

function waitForRestartOrStop(ms: number, stopped: Promise<void>): Promise<void> {
  return new Promise((resolveWait) => {
    const done = (): void => {
      clearTimeout(timer);
      resolveWait();
    };
    const timer = setTimeout(done, ms);
    void stopped.then(done);
  });
}

async function terminateChild(child: RunningChild, timeoutMs: number): Promise<void> {
  if (child.stopPromise !== undefined) return child.stopPromise;
  child.stopPromise = (async () => {
    signalChild(child, 'SIGTERM');
    const exited = await waitForExitOrTimeout(child, timeoutMs);
    if (!exited) {
      signalChild(child, 'SIGKILL');
      await child.exited;
    }
  })();
  return child.stopPromise;
}

function launchChild(
  role: ForegroundRole,
  program: string,
  args: readonly string[],
  instanceRoot: string,
  env: NodeJS.ProcessEnv,
  spawnProcess: typeof spawn,
): RunningChild {
  const startedAt = Date.now();
  const child = spawnProcess(program, [...args], {
    cwd: instanceRoot,
    env,
    detached: true,
    stdio: 'inherit',
  });
  let spawnError: Error | null = null;
  const exited = new Promise<ChildExit>((resolveExit) => {
    child.once('error', (error) => {
      spawnError = error;
    });
    child.once('close', (code, signal) => {
      resolveExit({ code, signal, spawnError });
    });
  });
  return {
    role,
    child,
    pid: child.pid ?? null,
    startedAt,
    exited,
  };
}

/**
 * Keep the manager daemon and Mihomo core alive independently of TUI/CLI
 * clients. The OS lock is authoritative ownership; the private owner file is
 * diagnostic and is removed only by the launcher that wrote it.
 */
export async function runForegroundLauncher(
  instanceRootInput: string,
  options: ForegroundLauncherOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'linux') {
    throw new ForegroundLauncherError(
      'unsupported_platform',
      'the foreground service launcher requires Linux',
    );
  }
  const instanceRoot = resolve(instanceRootInput);
  const paths = instancePaths(instanceRoot);
  const instance = readInstance(paths.instanceFile);
  if (instance === undefined) {
    throw new ForegroundLauncherError(
      'instance_missing',
      `no managed instance at ${instanceRoot}; run setup first`,
    );
  }
  assertRuntimePointer(instanceRoot);
  const coreProgram = join(paths.binCurrent, 'mihomo');
  if (!existsSync(coreProgram)) {
    throw new ForegroundLauncherError(
      'core_missing',
      `the managed core is unavailable at ${coreProgram}; install or restore it before starting this instance`,
    );
  }

  ensurePrivateDir(paths.locksDir);
  ensurePrivateDir(paths.runDir);
  const ownerFile = ownerPath(instanceRoot);
  verifyPrivateOwnerFile(ownerFile);

  const foregroundLockPath = join(paths.locksDir, FOREGROUND_LOCK_FILE);
  let ownerLock;
  try {
    ownerLock = await acquireAdvisoryLock(foregroundLockPath, {
      timeoutMs: 0,
      errorPrefix: 'foreground launcher lock',
      timeoutMessage: () => `another foreground launcher already owns ${instanceRoot}`,
    });
  } catch (error) {
    if (error instanceof LockError && messageOf(error).includes('another foreground launcher')) {
      throw new ForegroundLauncherError(
        'already_running',
        messageOf(error),
        { cause: error },
      );
    }
    throw new ForegroundLauncherError(
      'ownership_failed',
      `cannot acquire foreground ownership for ${instanceRoot}: ${messageOf(error)}`,
      { cause: error },
    );
  }

  const active = new Map<ForegroundRole, RunningChild>();
  const startedAt = (options.now ?? (() => new Date()))().toISOString();
  const env = { ...(options.env ?? process.env) };
  const restartDelayMs = Math.max(0, options.restartDelayMs ?? DEFAULT_FOREGROUND_RESTART_MS);
  const startupGraceMs = Math.max(0, options.startupGraceMs ?? 2_000);
  const stopTimeoutMs = Math.max(100, options.stopTimeoutMs ?? DEFAULT_FOREGROUND_STOP_TIMEOUT_MS);
  const spawnProcess = options.spawn ?? spawn;
  let stopping = false;
  let fatalError: ForegroundLauncherError | null = null;
  let stopResolve: (() => void) | undefined;
  const stopped = new Promise<void>((resolveStop) => {
    stopResolve = resolveStop;
  });
  let stopPromise: Promise<void> | undefined;

  const ownerRecord = (): ForegroundOwnerRecord => ({
    schemaVersion: 1,
    instanceId: instance.instanceId,
    launcherPid: process.pid,
    managerPid: active.get('manager')?.pid ?? null,
    corePid: active.get('core')?.pid ?? null,
    startedAt,
  });
  const refreshOwner = (): void => writeOwner(ownerFile, ownerRecord());
  const stop = (): Promise<void> => {
    if (stopPromise !== undefined) return stopPromise;
    stopping = true;
    stopResolve?.();
    stopPromise = Promise.all(
      [...active.values()].map((child) => terminateChild(child, stopTimeoutMs)),
    ).then(() => undefined);
    return stopPromise;
  };
  const onSignal = (): void => {
    void stop();
  };

  const daemonLock = await acquireSingletonLock(paths.locksDir, { timeoutMs: 0 }).catch((error: unknown) => {
    ownerLock.release();
    const alreadyRunning = error instanceof LockError && /timed out waiting/.test(messageOf(error));
    throw new ForegroundLauncherError(
      alreadyRunning ? 'already_running' : 'ownership_failed',
      alreadyRunning
        ? `the manager for ${instanceRoot} is already running or starting; refusing to launch a duplicate`
        : `cannot check manager ownership for ${instanceRoot}: ${messageOf(error)}`,
      { cause: error },
    );
  });
  daemonLock.release();

  const managerEntry = options.managerEntry ?? resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../daemon/main.js',
  );
  const commands: Readonly<Record<ForegroundRole, { program: string; args: readonly string[] }>> = {
    manager: {
      program: process.execPath,
      args: [managerEntry, `--instance=${instanceRoot}`],
    },
    core: {
      program: coreProgram,
      args: ['-d', paths.runtimeDir, '-f', paths.runtimeCurrent],
    },
  };

  const supervise = async (role: ForegroundRole): Promise<void> => {
    try {
      const command = commands[role];
      while (!stopping) {
        const running = launchChild(
          role,
          command.program,
          command.args,
          instanceRoot,
          env,
          spawnProcess,
        );
        active.set(role, running);
        refreshOwner();
        const result = await running.exited;
        if (active.get(role) === running) active.delete(role);
        refreshOwner();
        if (stopping) return;
        if (result.spawnError !== null || running.pid === null) {
          fatalError = new ForegroundLauncherError(
            'child_start_failed',
            `cannot start the ${role}: ${result.spawnError === null ? 'process did not receive a PID' : messageOf(result.spawnError)}`,
            { cause: result.spawnError ?? undefined },
          );
          await stop();
          return;
        }
        if (Date.now() - running.startedAt < startupGraceMs) {
          fatalError = new ForegroundLauncherError(
            'child_start_failed',
            `the ${role} exited during startup (code ${String(result.code)}, signal ${String(result.signal)})`,
          );
          await stop();
          return;
        }
        await waitForRestartOrStop(restartDelayMs, stopped);
      }
    } catch (error) {
      fatalError = error instanceof ForegroundLauncherError
        ? error
        : new ForegroundLauncherError(
            'ownership_failed',
            `foreground supervision failed for ${role}: ${messageOf(error)}`,
            { cause: error },
          );
      await stop();
    }
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  try {
    refreshOwner();
    await Promise.all([supervise('manager'), supervise('core')]);
    if (fatalError !== null) throw fatalError;
  } finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    await stop();
    await Promise.all([...active.values()].map((child) => terminateChild(child, stopTimeoutMs)));
    try {
      removeOwnOwner(ownerFile);
    } finally {
      ownerLock.release();
    }
  }
}
